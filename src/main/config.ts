import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  CAPABILITIES,
  DEFAULT_CAPABILITIES,
  GOAL_REASONING_LEVELS,
  WRITE_CAPABILITIES,
  type Capabilities,
  type CompactionSettings,
  type Config,
  type GoalSettings,
  type MultiAgentSettings,
  type Root,
  type SessionSettings,
  type SleepWakeSettings
} from '../shared/types.js';
import {
  DEFAULT_GOAL_OBJECTIVE_SYSTEM_PROMPT,
  DEFAULT_GOAL_SYSTEM_PROMPT,
  MAX_GOAL_SYSTEM_PROMPT_CHARS,
  SUPERSEDED_GOAL_SYSTEM_PROMPTS
} from '../shared/goal.js';
import { logError } from './logger.js';
import { RESERVED_ROOT_NAMES } from './sandbox.js';
import { capabilitiesForPlatform } from './platform.js';

const DEFAULT_CONTEXT_WINDOW = 400_000;
const DEFAULT_SESSIONS: SessionSettings = {
  record: true,
  retainDays: 30,
  advisoryTokens: DEFAULT_CONTEXT_WINDOW,
  limitTokens: Math.round((DEFAULT_CONTEXT_WINDOW * 4) / 3)
};

const OLD_TOKEN_DEFAULTS = [
  { advisoryTokens: 180_000, limitTokens: 200_000 },
  { advisoryTokens: 300_000, limitTokens: 400_000 }
];
const DEFAULT_COMPACTION: CompactionSettings = {
  auto: true,
  autoTokens: DEFAULT_SESSIONS.advisoryTokens
};
export const DEFAULT_GOAL_MODEL = '~deepseek/deepseek-v4-flash-latest';
const DEFAULT_GOAL: GoalSettings = {
  enabled: false,
  model: DEFAULT_GOAL_MODEL,
  reasoning: 'default',
  prompt: DEFAULT_GOAL_SYSTEM_PROMPT,
  objectivePrompt: DEFAULT_GOAL_OBJECTIVE_SYSTEM_PROMPT
};
const DEFAULT_MULTI_AGENT: MultiAgentSettings = { enabled: false };
export const DEFAULT_SLEEP_WAKE: SleepWakeSettings = {
  enabled: false,
  graceMs: 5_000,
  quietMs: 4 * 60_000,
  fallbackWakeMs: 15 * 60_000,
  correlationWindowMs: 30_000
};
const ALL_FIRST_LAUNCH_CAPABILITIES: Capabilities = Object.fromEntries(
  CAPABILITIES.map((capability) => [capability, true])
) as Capabilities;
const FIRST_LAUNCH_MULTI_AGENT: MultiAgentSettings = { enabled: true };

const rootSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, 'Root names are lowercase letters, digits, dot, dash, underscore'),
  path: z.string().min(2).max(4096)
});

function uniqueStoredRoots(roots: Root[]): Root[] {
  const used = new Set<string>();
  const nextFree = (wanted: string): string => {
    const reserved = RESERVED_ROOT_NAMES.has(wanted);
    const base = reserved ? `${wanted}-folder` : wanted;
    let candidate = base.slice(0, 32);
    for (let suffix = 2; RESERVED_ROOT_NAMES.has(candidate) || used.has(candidate); suffix++) {
      const tail = `-${suffix}`;
      candidate = `${base.slice(0, Math.max(1, 32 - tail.length))}${tail}`;
    }
    return candidate;
  };
  return roots.map((root) => {
    const name = nextFree(root.name);
    used.add(name);
    return name === root.name ? root : { ...root, name };
  });
}

function migrateCapabilities(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const caps = { ...(value as Record<string, unknown>) };
  if (caps['powershell'] === true) caps['command'] = true;
  delete caps['powershell'];
  delete caps['deleteFolder'];
  return caps;
}

const capabilitiesSchema = z
  .preprocess(
    migrateCapabilities,
    z.object(
      Object.fromEntries(CAPABILITIES.map((c) => [c, z.boolean().optional()])) as Record<
        (typeof CAPABILITIES)[number],
        z.ZodOptional<z.ZodBoolean>
      >
    )
  )
  .transform((caps) => ({ ...DEFAULT_CAPABILITIES, ...caps }) as Capabilities);

const configSchema = z.object({
  roots: z
    .array(rootSchema)
    .max(32)
    .transform(uniqueStoredRoots),
  capabilities: capabilitiesSchema,
  readOnly: z.boolean(),
  tunnel: z.object({
    kind: z.enum(['openai', 'cloudflared', 'manual']),
    tunnelId: z.string().max(128),
    desktopTunnelId: z.string().max(128).optional().default(''),
    connectorName: z.string().max(64).optional().default(''),
    binaryPath: z.string().max(4096)
  }),
  ui: z.object({
    minimizeToTray: z.boolean(),
    autoConnect: z.boolean(),
    privacyScreenshots: z.boolean().optional().default(false),
    theme: z.enum(['light', 'dark']).optional().default('dark')
  }),
  sessions: z
    .object({
      record: z.boolean().optional().default(DEFAULT_SESSIONS.record),
      retainDays: z.number().int().min(0).max(3650).optional().default(DEFAULT_SESSIONS.retainDays),
      advisoryTokens: z
        .number()
        .int()
        .min(10_000)
        .max(4_000_000)
        .optional()
        .default(DEFAULT_SESSIONS.advisoryTokens),
      limitTokens: z.number().int().min(10_000).max(4_000_000).optional().default(DEFAULT_SESSIONS.limitTokens)
    })
    .optional()
    .default({ ...DEFAULT_SESSIONS }),
  compaction: z
    .object({
      auto: z.boolean().optional().default(DEFAULT_COMPACTION.auto),
      autoTokens: z
        .number()
        .int()
        .min(10_000)
        .max(4_000_000)
        .optional()
        .default(DEFAULT_COMPACTION.autoTokens)
    })
    .optional()
    .default({ ...DEFAULT_COMPACTION }),
  browserChat: z
    .object({ interfaceDir: z.string().min(1), libraryRoot: z.string().min(1), chrome: z.string().min(1) })
    .nullable()
    .optional()
    .default(null),
  multiAgent: z
    .object({
      enabled: z.boolean().optional().default(DEFAULT_MULTI_AGENT.enabled)
    })
    .optional()
    .default({ ...DEFAULT_MULTI_AGENT }),
  autoContinue: z.boolean().optional().default(false),
  requirePreProvisionedWorkstreams: z.boolean().optional().default(false),
  sleepWake: z
    .object({
      enabled: z.boolean().optional().default(DEFAULT_SLEEP_WAKE.enabled),
      graceMs: z.number().int().min(1_000).max(60_000).optional().default(DEFAULT_SLEEP_WAKE.graceMs),
      quietMs: z.number().int().min(90_000).max(60 * 60_000).optional().default(DEFAULT_SLEEP_WAKE.quietMs),
      fallbackWakeMs: z
        .number()
        .int()
        .min(60_000)
        .max(24 * 60 * 60_000)
        .optional()
        .default(DEFAULT_SLEEP_WAKE.fallbackWakeMs),
      correlationWindowMs: z
        .number()
        .int()
        .min(5_000)
        .max(120_000)
        .optional()
        .default(DEFAULT_SLEEP_WAKE.correlationWindowMs)
    })
    .optional()
    .default({ ...DEFAULT_SLEEP_WAKE }),
  goal: z
    .object({
      enabled: z.boolean().optional().default(DEFAULT_GOAL.enabled),
      model: z
        .string()
        .max(160)
        .optional()
        .default(DEFAULT_GOAL.model)
        .transform((model) => (model.trim() === '' ? DEFAULT_GOAL.model : model.trim())),
      reasoning: z
        .enum(GOAL_REASONING_LEVELS)
        .optional()
        .default(DEFAULT_GOAL.reasoning)
        .catch(DEFAULT_GOAL.reasoning),
      prompt: z
        .string()
        .max(MAX_GOAL_SYSTEM_PROMPT_CHARS)
        .optional()
        .default(DEFAULT_GOAL.prompt)
        .transform((prompt) => (prompt.trim() === '' ? DEFAULT_GOAL.prompt : prompt.trim()))
        .catch(DEFAULT_GOAL.prompt),
      objectivePrompt: z
        .string()
        .max(MAX_GOAL_SYSTEM_PROMPT_CHARS)
        .optional()
        .default(DEFAULT_GOAL.objectivePrompt)
        .transform((prompt) =>
          prompt.trim() === '' ? DEFAULT_GOAL.objectivePrompt : prompt.trim()
        )
        .catch(DEFAULT_GOAL.objectivePrompt)
    })
    .optional()
    .default({ ...DEFAULT_GOAL })
});

export function defaultConfig(platform: NodeJS.Platform = process.platform): Config {
  return {
    roots: [],
    browserChat: null,
    capabilities: capabilitiesForPlatform({ ...ALL_FIRST_LAUNCH_CAPABILITIES }, platform),
    readOnly: false,
    tunnel: { kind: 'openai', tunnelId: '', desktopTunnelId: '', connectorName: '', binaryPath: '' },
    ui: { minimizeToTray: true, autoConnect: false, privacyScreenshots: false, theme: 'dark' },
    sessions: { ...DEFAULT_SESSIONS },
    compaction: { ...DEFAULT_COMPACTION },
    multiAgent: { ...FIRST_LAUNCH_MULTI_AGENT },
    goal: { ...DEFAULT_GOAL },
    autoContinue: false,
    requirePreProvisionedWorkstreams: false,
    sleepWake: { ...DEFAULT_SLEEP_WAKE }
  };
}

function conservativeRecoveryConfig(): Config {
  return {
    ...defaultConfig(),
    capabilities: { ...DEFAULT_CAPABILITIES },
    readOnly: true,
    multiAgent: { ...DEFAULT_MULTI_AGENT },
    goal: { ...DEFAULT_GOAL },
    autoContinue: false,
    requirePreProvisionedWorkstreams: false,
    sleepWake: { ...DEFAULT_SLEEP_WAKE }
  };
}

function enforceFeatureDependencies(config: Config): Config {
  if (config.sessions.record || !config.goal.enabled) return config;
  return { ...config, goal: { ...config.goal, enabled: false } };
}

function adoptCurrentGoalPrompt(config: Config): Config {
  if (!SUPERSEDED_GOAL_SYSTEM_PROMPTS.includes(config.goal.prompt)) return config;
  return { ...config, goal: { ...config.goal, prompt: DEFAULT_GOAL_SYSTEM_PROMPT } };
}

let configPath = '';
let current: Config = defaultConfig();
let mutationQueue: Promise<void> = Promise.resolve();

export function initConfigPath(userDataDir: string): void {
  configPath = path.join(userDataDir, 'config.json');
}

export async function loadConfig(): Promise<Config> {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = configSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      logError('Settings file was invalid and has been reset to defaults');
      current = conservativeRecoveryConfig();
    } else {
      current = enforceFeatureDependencies(
        adoptCurrentGoalPrompt(adoptWiderWindow(adoptAutoCompaction(recalibrateTokens(parsed.data))))
      );
      const seen = new Set<string>();
      current.roots = current.roots.filter((r) => {
        const key = r.name.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logError(`Could not read settings: ${(err as Error).message}`);
      current = conservativeRecoveryConfig();
    } else {
      current = defaultConfig();
    }
  }
  return current;
}

function recalibrateTokens(config: Config): Config {
  const { advisoryTokens, limitTokens } = config.sessions;
  const untouched = OLD_TOKEN_DEFAULTS.some(
    (old) => advisoryTokens === old.advisoryTokens && limitTokens === old.limitTokens
  );
  if (!untouched) {
    return config;
  }
  return {
    ...config,
    sessions: {
      ...config.sessions,
      advisoryTokens: DEFAULT_SESSIONS.advisoryTokens,
      limitTokens: DEFAULT_SESSIONS.limitTokens
    }
  };
}

const OLD_AUTO_DEFAULTS = { auto: false, autoTokens: 300_000 };

function adoptAutoCompaction(config: Config): Config {
  const { auto, autoTokens } = config.compaction;
  if (auto !== OLD_AUTO_DEFAULTS.auto || autoTokens !== OLD_AUTO_DEFAULTS.autoTokens) return config;
  return {
    ...config,
    compaction: { ...config.compaction, auto: DEFAULT_COMPACTION.auto, autoTokens: DEFAULT_COMPACTION.autoTokens }
  };
}

const SUPERSEDED_AUTO_DEFAULTS = { auto: true, autoTokens: 300_000 };

function adoptWiderWindow(config: Config): Config {
  const { auto, autoTokens } = config.compaction;
  if (auto !== SUPERSEDED_AUTO_DEFAULTS.auto || autoTokens !== SUPERSEDED_AUTO_DEFAULTS.autoTokens) return config;
  return {
    ...config,
    compaction: { ...config.compaction, autoTokens: DEFAULT_COMPACTION.autoTokens }
  };
}

export function getConfig(): Config {
  return current;
}

export function effectiveCapabilities(config: Config, platform: NodeJS.Platform = process.platform): Capabilities {
  const live = capabilitiesForPlatform(config.capabilities, platform);
  if (!config.readOnly) return live;
  const capped = { ...live };
  for (const capability of WRITE_CAPABILITIES) capped[capability] = false;
  return capped;
}

async function persistConfig(next: Config): Promise<Config> {
  const parsed = enforceFeatureDependencies(configSchema.parse(next));
  const tmp = `${configPath}.tmp`;
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(parsed, null, 2), 'utf8');
  await fs.rename(tmp, configPath);
  current = parsed;
  return current;
}

export function updateConfig(
  update: (latest: Config) => Config | Promise<Config>
): Promise<Config> {
  const operation = mutationQueue.then(async () => persistConfig(await update(current)));
  mutationQueue = operation.then(
    () => undefined,
    () => undefined
  );
  return operation;
}

export function saveConfig(next: Config): Promise<Config> {
  return updateConfig(() => next);
}
