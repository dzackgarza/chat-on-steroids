import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Root } from "../shared/types.js";
import { durableRoot } from "./durable.js";
import { SandboxError, isContained, resolvePath, splitVirtualPath, type Resolved } from "./sandbox.js";
import { globToRegExp } from "./search.js";

export const isolationModeSchema = z.literal("bwrap");
export const isolationCleanupSchema = z.enum(["on_finish", "retain"]);

const isolationCopyEntrySchema = z
  .object({
    source: z.string().min(1).max(4096),
    dest: z.string().min(1).max(4096),
    exclude: z.array(z.string().min(1).max(512)).max(100).default([]),
  })
  .strict();

const isolationRoBindSchema = z
  .object({
    source: z.string().min(1).max(4096),
    dest: z.string().min(1).max(4096),
  })
  .strict();

export const isolationSpecSchema = z
  .object({
    mode: isolationModeSchema,
    readOnly: z.boolean().default(true),
    copy: z.array(isolationCopyEntrySchema).min(1).max(32),
    roBinds: z.array(isolationRoBindSchema).max(32).default([]),
    cleanup: isolationCleanupSchema.default("on_finish"),
    allowCooperativeMode: z.boolean().default(false),
  })
  .strict();

export type IsolationSpec = z.infer<typeof isolationSpecSchema>;

export type IsolationErrorCode =
  | "invalid_isolation_spec"
  | "invalid_isolation_source"
  | "invalid_isolation_dest"
  | "symlink_escape"
  | "isolation_unavailable"
  | "strict_admission_required"
  | "mutually_exclusive_workspace_isolation"
  | "isolated_read_only"
  | "isolated_session_denied"
  | "isolated_spawn_denied"
  | "workstream_start_disabled"
  | "invalid_claim_token";

export class IsolationError extends Error {
  readonly code: IsolationErrorCode;

  constructor(code: IsolationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "IsolationError";
    this.code = code;
  }
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error }),
  );
}

export type IsolationState =
  | "provisioning"
  | "active"
  | "retained"
  | "cleaned"
  | "failed";

export type IsolationEnforcement = "strict" | "cooperative";

export type IsolationCause =
  | "app_state"
  | "materialization"
  | "copy"
  | "bwrap_probe"
  | "cleanup"
  | "recovery"
  | "startup_reap";

export interface IsolatedWorkspaceRecord {
  state: IsolationState;
  enforcement: IsolationEnforcement;
  rootPath: string;
  workspacePath: string;
  readOnly: boolean;
  roBindDests: string[];
  spec: IsolationSpec;
  createdAt: number;
  updatedAt: number;
  cleanedAt: number | null;
  stageStartedAt: number;
}

export interface IsolationTransition {
  at: number;
  workstream: string;
  run: string | null;
  from: IsolationState | null;
  to: IsolationState;
  source: "isolation";
  cause: IsolationCause;
  facts: Record<string, unknown>;
  stageMs: number;
}

export const isolationStateSchema = z.enum([
  "provisioning",
  "active",
  "retained",
  "cleaned",
  "failed",
]);

export const isolationEnforcementSchema = z.enum(["strict", "cooperative"]);

export const isolatedWorkspaceRecordSchema = z
  .object({
    state: isolationStateSchema,
    enforcement: isolationEnforcementSchema,
    rootPath: z.string().min(1).max(4096),
    workspacePath: z.string().min(1).max(4096),
    readOnly: z.boolean(),
    roBindDests: z.array(z.string().min(1).max(4096)),
    spec: isolationSpecSchema,
    createdAt: z.number(),
    updatedAt: z.number(),
    cleanedAt: z.number().nullable(),
    stageStartedAt: z.number(),
  })
  .strict();

const ALLOWED_STATE_TRANSITIONS: Readonly<
  Record<IsolationState, readonly IsolationState[]>
> = {
  provisioning: ["active", "failed"],
  active: ["retained", "cleaned"],
  retained: ["cleaned"],
  cleaned: [],
  failed: [],
};

export function parseIsolationSpec(input: unknown): IsolationSpec {
  const parsed = isolationSpecSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "isolation"}: ${issue.message}`)
      .join("; ");
    throw new IsolationError("invalid_isolation_spec", detail);
  }
  return parsed.data;
}

export function assertWorkspaceIsolationExclusive(
  workspace: unknown,
  isolation: unknown,
): void {
  const hasWorkspace = workspace !== undefined && workspace !== null;
  const hasIsolation = isolation !== undefined && isolation !== null;
  if (hasWorkspace && hasIsolation) {
    throw new IsolationError(
      "mutually_exclusive_workspace_isolation",
      "workspace and isolation cannot both be supplied",
    );
  }
}

function destSegments(dest: string): string[] {
  if (
    dest.length === 0 ||
    dest.startsWith("/") ||
    dest.includes("\\") ||
    dest.includes("\0")
  ) {
    throw new IsolationError(
      "invalid_isolation_dest",
      `${JSON.stringify(dest)} must be a normalized relative path`,
    );
  }
  const segments = dest.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new IsolationError(
        "invalid_isolation_dest",
        `${JSON.stringify(dest)} contains an invalid path segment`,
      );
    }
  }
  return segments;
}

function overlaps(left: readonly string[], right: readonly string[]): boolean {
  const shorter = Math.min(left.length, right.length);
  for (let index = 0; index < shorter; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function validateDestinations(spec: IsolationSpec): void {
  const dests = [
    ...spec.copy.map((entry) => entry.dest),
    ...spec.roBinds.map((entry) => entry.dest),
  ];
  const parsed = dests.map((dest) => destSegments(dest));
  for (let left = 0; left < parsed.length; left += 1) {
    for (let right = left + 1; right < parsed.length; right += 1) {
      if (overlaps(parsed[left]!, parsed[right]!)) {
        throw new IsolationError(
          "invalid_isolation_dest",
          `${dests[left]} overlaps ${dests[right]}`,
        );
      }
    }
  }
}

async function canonicalDirectorySource(
  roots: readonly Root[],
  source: string,
): Promise<string> {
  const resolvedResult = await settle(resolvePath(roots, source));
  if (!resolvedResult.ok) {
    const error = resolvedResult.error;
    throw new IsolationError(
      "invalid_isolation_source",
      `${source}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const resolved = resolvedResult.value;
  const statResult = await settle(fs.stat(resolved.real));
  if (!statResult.ok) {
    throw new IsolationError(
      "invalid_isolation_source",
      `${source} does not exist`,
    );
  }
  const stat = statResult.value;
  if (!stat.isDirectory()) {
    throw new IsolationError(
      "invalid_isolation_source",
      `${source} is not an existing directory`,
    );
  }
  return resolved.real;
}

export async function validateIsolationSpec(
  input: unknown,
  roots: readonly Root[],
): Promise<IsolationSpec> {
  const spec = parseIsolationSpec(input);
  validateDestinations(spec);
  for (const entry of [...spec.copy, ...spec.roBinds]) {
    await canonicalDirectorySource(roots, entry.source);
  }
  return spec;
}

export function isolationExcludeMatcher(
  patterns: readonly string[],
): (relativePath: string) => boolean {
  const compiled = patterns.map((pattern) => ({
    re: globToRegExp(pattern, true),
    matchBaseName: !pattern.includes("/"),
  }));
  return (relativePath: string): boolean =>
    compiled.some(
      ({ re, matchBaseName }) =>
        re.test(relativePath) ||
        (matchBaseName && re.test(path.posix.basename(relativePath))),
    );
}

function isExcluded(
  matcher: (relativePath: string) => boolean,
  relativePath: string,
): boolean {
  return relativePath !== "" && matcher(relativePath);
}

async function copyEntryTree(
  sourceDir: string,
  destDir: string,
  sourceRoot: string,
  matcher: (relativePath: string) => boolean,
  relativePrefix: string,
  visited: ReadonlySet<string>,
): Promise<void> {
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = relativePrefix
      ? `${relativePrefix}/${entry.name}`
      : entry.name;
    if (isExcluded(matcher, relativePath)) continue;
    const sourcePath = path.join(sourceDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const stat = await fs.lstat(sourcePath);
    if (stat.isSymbolicLink()) {
      const targetResult = await settle(fs.realpath(sourcePath));
      if (!targetResult.ok) {
        throw new IsolationError(
          "symlink_escape",
          `${relativePath} does not resolve inside its source`,
        );
      }
      const target = targetResult.value;
      if (!isContained(sourceRoot, target)) {
        throw new IsolationError(
          "symlink_escape",
          `${relativePath} resolves outside its source`,
        );
      }
      const targetStat = await fs.stat(target);
      if (targetStat.isDirectory()) {
        if (visited.has(target)) {
          throw new IsolationError(
            "symlink_escape",
            `${relativePath} creates a symlink cycle`,
          );
        }
        await fs.mkdir(destPath, { recursive: true, mode: 0o700 });
        await copyEntryTree(
          target,
          destPath,
          sourceRoot,
          matcher,
          relativePath,
          new Set([...visited, target]),
        );
      } else if (targetStat.isFile()) {
        await fs.copyFile(target, destPath);
      } else {
        throw new IsolationError(
          "invalid_isolation_source",
          `${relativePath} points to an unsupported file type`,
        );
      }
      continue;
    }
    if (stat.isDirectory()) {
      await fs.mkdir(destPath, { recursive: true, mode: 0o700 });
      await copyEntryTree(
        sourcePath,
        destPath,
        sourceRoot,
        matcher,
        relativePath,
        visited,
      );
      continue;
    }
    if (stat.isFile()) {
      await fs.copyFile(sourcePath, destPath);
      continue;
    }
    throw new IsolationError(
      "invalid_isolation_source",
      `${relativePath} is an unsupported file type`,
    );
  }
}

export function isolatedRoot(): string {
  return path.join(durableRoot(), "isolated-workspaces");
}

export function isolationEvidenceFile(): string {
  return path.join(durableRoot(), "workstreams-evidence.jsonl");
}

export function createIsolationRecord(
  spec: IsolationSpec,
  rootPath: string,
  enforcement: IsolationEnforcement,
  now = Date.now(),
): IsolatedWorkspaceRecord {
  return {
    state: "provisioning",
    enforcement,
    rootPath,
    workspacePath: path.join(rootPath, "workspace"),
    readOnly: spec.readOnly,
    roBindDests: spec.roBinds.map((entry) => entry.dest),
    spec,
    createdAt: now,
    updatedAt: now,
    cleanedAt: null,
    stageStartedAt: now,
  };
}

export function beginIsolationTransition(
  record: IsolatedWorkspaceRecord,
  ids: { workstream: string; run?: string | null },
  cause: IsolationCause = "materialization",
  facts: Record<string, unknown> = {},
): IsolationTransition {
  return {
    at: record.createdAt,
    workstream: ids.workstream,
    run: ids.run ?? null,
    from: null,
    to: "provisioning",
    source: "isolation",
    cause,
    facts,
    stageMs: 0,
  };
}

export function transitionIsolation(
  record: IsolatedWorkspaceRecord,
  ids: { workstream: string; run?: string | null },
  to: IsolationState,
  cause: IsolationCause,
  facts: Record<string, unknown> = {},
  now = Date.now(),
): { record: IsolatedWorkspaceRecord; transition: IsolationTransition } {
  if (!ALLOWED_STATE_TRANSITIONS[record.state].includes(to)) {
    throw new IsolationError(
      "invalid_isolation_spec",
      `invalid isolation transition ${record.state} -> ${to}`,
    );
  }
  const stageMs = Math.max(0, now - record.stageStartedAt);
  const transition: IsolationTransition = {
    at: now,
    workstream: ids.workstream,
    run: ids.run ?? null,
    from: record.state,
    to,
    source: "isolation",
    cause,
    facts,
    stageMs,
  };
  const updated: IsolatedWorkspaceRecord = {
    ...record,
    state: to,
    updatedAt: now,
    stageStartedAt: now,
    ...(to === "cleaned" ? { cleanedAt: now } : {}),
  };
  return { record: updated, transition };
}

export async function appendIsolationEvidence(
  file: string,
  transition: IsolationTransition,
): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.appendFile(file, `${JSON.stringify(transition)}\n`, { mode: 0o600 });
}

export async function appendWorkstreamIsolationEvidence(
  transition: IsolationTransition,
): Promise<void> {
  if (!durableRoot()) {
    throw new Error("Durable store is not initialized");
  }
  await appendIsolationEvidence(isolationEvidenceFile(), transition);
}

export interface MaterializeIsolationResult {
  record: IsolatedWorkspaceRecord;
  rootPath: string;
  workspacePath: string;
}

export async function materializeIsolation(
  spec: IsolationSpec,
  id: string,
  roots: readonly Root[],
  enforcement: IsolationEnforcement = "strict",
  now = Date.now(),
): Promise<MaterializeIsolationResult> {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id) || id === "." || id === "..") {
    throw new IsolationError(
      "invalid_isolation_spec",
      `${JSON.stringify(id)} is not a valid isolation id`,
    );
  }
  if (!durableRoot()) {
    throw new Error("Durable store is not initialized");
  }
  validateDestinations(spec);
  const rootPath = path.join(isolatedRoot(), id);
  const workspacePath = path.join(rootPath, "workspace");
  const result = await settle(
    materializeWorkspace(spec, roots, enforcement, now, rootPath, workspacePath),
  );
  if (result.ok) return result.value;
  const cleanup = await settle(fs.rm(rootPath, { recursive: true, force: true }));
  const converted =
    result.error instanceof IsolationError
      ? result.error
      : new IsolationError(
          "invalid_isolation_source",
          result.error instanceof Error
            ? result.error.message
            : String(result.error),
        );
  if (!cleanup.ok) {
    const detail = converted.message.startsWith(`${converted.code}: `)
      ? converted.message.slice(converted.code.length + 2)
      : converted.message;
    throw new IsolationError(
      converted.code,
      `${detail}; cleanup failed: ${cleanup.error instanceof Error ? cleanup.error.message : String(cleanup.error)}`,
    );
  }
  throw converted;
}

async function materializeWorkspace(
  spec: IsolationSpec,
  roots: readonly Root[],
  enforcement: IsolationEnforcement,
  now: number,
  rootPath: string,
  workspacePath: string,
): Promise<MaterializeIsolationResult> {
  const canonicalCopy: Array<{
    source: string;
    dest: string;
    exclude: string[];
  }> = [];
  for (const entry of spec.copy) {
    canonicalCopy.push({
      source: await canonicalDirectorySource(roots, entry.source),
      dest: entry.dest,
      exclude: entry.exclude,
    });
  }
  const canonicalRoBinds: Array<{ source: string; dest: string }> = [];
  for (const entry of spec.roBinds) {
    canonicalRoBinds.push({
      source: await canonicalDirectorySource(roots, entry.source),
      dest: entry.dest,
    });
  }
  const normalized: IsolationSpec = {
    ...spec,
    copy: canonicalCopy,
    roBinds: canonicalRoBinds,
  };
  const record = createIsolationRecord(normalized, rootPath, enforcement, now);
  await fs.mkdir(workspacePath, { recursive: true, mode: 0o700 });
  for (const entry of spec.roBinds) {
    await fs.mkdir(path.join(workspacePath, ...destSegments(entry.dest)), {
      recursive: true,
      mode: 0o700,
    });
  }
  for (const entry of canonicalCopy) {
    const destination = path.join(workspacePath, ...destSegments(entry.dest));
    await fs.mkdir(destination, { recursive: true, mode: 0o700 });
    const matcher = isolationExcludeMatcher(entry.exclude);
    await copyEntryTree(
      entry.source,
      destination,
      entry.source,
      matcher,
      "",
      new Set([entry.source]),
    );
  }
  return { record, rootPath, workspacePath };
}

export interface BwrapLaunchOptions {
  workspacePath: string;
  readOnly: boolean;
  roBinds: readonly { source: string; dest: string }[];
  command: readonly string[];
  chdir?: string;
  env?: NodeJS.ProcessEnv;
}

function baseBwrapArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  return [
    "--unshare-user",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--disable-userns",
    "--new-session",
    "--die-with-parent",
    "--clearenv",
    "--setenv",
    "HOME",
    "/worker",
    "--setenv",
    "PATH",
    "/usr/local/bin:/usr/bin:/bin",
    "--setenv",
    "SHELL",
    "/bin/bash",
    "--setenv",
    "TERM",
    env.TERM ?? "dumb",
    "--setenv",
    "LANG",
    "C.UTF-8",
    "--ro-bind",
    "/usr",
    "/usr",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib64",
    "/lib64",
    "--symlink",
    "usr/sbin",
    "/sbin",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/worker",
    "--ro-bind",
    "/etc/resolv.conf",
    "/etc/resolv.conf",
    "--ro-bind",
    "/etc/ssl/certs",
    "/etc/ssl/certs",
  ];
}

export function buildBwrapArgs(options: BwrapLaunchOptions): string[] {
  const chdir = options.chdir ?? "/workspace";
  if (chdir !== "/workspace" && !chdir.startsWith("/workspace/")) {
    throw new IsolationError(
      "invalid_isolation_dest",
      `bwrap chdir ${JSON.stringify(chdir)} must stay under /workspace`,
    );
  }
  const args = [
    ...baseBwrapArgs(options.env),
    options.readOnly ? "--ro-bind" : "--bind",
    options.workspacePath,
    "/workspace",
  ];
  for (const bind of options.roBinds) {
    args.push("--ro-bind", bind.source, `/workspace/${bind.dest}`);
  }
  args.push("--remount-ro", "/", "--chdir", chdir, "--", ...options.command);
  return args;
}

export async function resolveIsolatedPath(
  record: IsolatedWorkspaceRecord,
  requested: string,
  options: { allowMissing?: boolean; base?: string | null } = {},
): Promise<Resolved> {
  if (typeof requested !== "string" || requested.length === 0) {
    throw new SandboxError("Path must be a string");
  }
  const trimmed = requested.trim();
  const base = options.base ?? "/workspace";
  const pathText = trimmed.startsWith("/")
    ? trimmed
    : `${base.replace(/\/+$/, "")}/${trimmed.replace(/^\/+/, "")}`;
  const segments = splitVirtualPath(pathText);
  if (segments[0]?.toLowerCase() !== "workspace") {
    throw new SandboxError(
      `Not found: ${requested} (ENOENT outside /workspace)`,
    );
  }
  const rest = segments.slice(1);
  let mountRoot = record.workspacePath;
  let restSegments = rest;
  for (const bind of record.spec.roBinds) {
    const destSegments = bind.dest.split("/");
    if (
      destSegments.length <= rest.length &&
      destSegments.every((segment, index) => rest[index] === segment)
    ) {
      mountRoot = bind.source;
      restSegments = rest.slice(destSegments.length);
      break;
    }
  }
  const mountResult = await settle(fs.realpath(mountRoot));
  if (!mountResult.ok) {
    throw new SandboxError(
      'Root "/workspace" is not available or changed on disk. Remove it and approve the folder again.',
    );
  }
  const canonicalMount = mountResult.value;
  const innerPath = restSegments.length
    ? `/workspace/${restSegments.join("/")}`
    : "/workspace";
  const resolved = await resolvePath(
    [{ name: "workspace", path: canonicalMount }],
    innerPath,
    { allowMissing: options.allowMissing },
  );
  const virtual = rest.length ? `/workspace/${rest.join("/")}` : "/workspace";
  return {
    real: resolved.real,
    virtual,
    root: { name: "workspace", path: record.workspacePath },
  };
}

export function isPathReadOnlyInIsolation(
  record: IsolatedWorkspaceRecord,
  realPath: string,
): boolean {
  if (record.readOnly) return true;
  return record.spec.roBinds.some((bind) =>
    isContained(bind.source, realPath),
  );
}

export async function probeBwrap(): Promise<void> {  if (process.platform !== "linux") {
    throw new IsolationError(
      "isolation_unavailable",
      "bwrap isolation is only available on Linux",
    );
  }
  const args = [
    ...baseBwrapArgs(process.env),
    "--remount-ro",
    "/",
    "--chdir",
    "/",
    "--",
    "/usr/bin/true",
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn("bwrap", args, { stdio: "ignore" });
    child.once("error", (error) => {
      reject(
        new IsolationError(
          "isolation_unavailable",
          `bwrap could not start: ${error.message}`,
        ),
      );
    });
    child.once("close", (code) => {
      if (code === 0) resolve();
      else {
        reject(
          new IsolationError(
            "isolation_unavailable",
            `bwrap probe exited with status ${code ?? "unknown"}`,
          ),
        );
      }
    });
  });
}
