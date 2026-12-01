export type EventSource = "extension" | "mcp" | "app";

export type TurnOutcome =
  | "completed"
  | "failed"
  | "stopped"
  | "interrupted"
  | "stalled"
  | "unknown"
  | "observer_lost";

export const TURN_OUTCOME_LABELS: Record<TurnOutcome, string> = {
  completed: "completed",
  failed: "failed with a visible error",
  stopped: "stopped by the user",
  interrupted: "interrupted before it finished",
  stalled: "stalled — no visible progress",
  unknown: "ended for an unknown reason",
  observer_lost: "closed by the app after its page observer disappeared",
};

export interface StoredText {
  text: string;
  truncated: boolean;
  chars: number;
  assetId?: string;
  digest?: string;
}

export interface AssetRef {
  id: string;
  mimeType: string;
  bytes: number;
  width?: number;
  height?: number;
}

export interface ActivitySummary {
  title: string;
  detail?: string;
  metric?: string;
  tone: "neutral" | "good" | "bad" | "warn";
  kind:
    | "edit"
    | "create"
    | "delete"
    | "move"
    | "read"
    | "search"
    | "browse"
    | "run"
    | "process"
    | "screen"
    | "input"
    | "clipboard"
    | "session"
    | "agent"
    | "other";
}

export interface FileChange {
  path: string;
  added: number;
  removed: number;
  approximate: boolean;
}

export type ToolOutcome = "ok" | "error" | "rejected";

export type CallAttribution =
  | "workstream"
  | "conversation_key"
  | "request_id"
  | "unattributed"
  | "turn"
  | "agent"
  | "generation"
  | "inferred"
  | "push_correlated"
  | "temporal_unique"
  | "connector_session";

export const ATTRIBUTION_LABELS: Record<CallAttribution, string> = {
  workstream: "the admitted workstream id carried by the model",
  conversation_key: "app-issued conversation key carried by the model",
  request_id: "exact request id",
  unattributed: "request id not resolved",
  agent: "agent key",
  turn: "tool block on the page",
  generation: "the only chat generating",
  inferred: "not placed in a chat",
  push_correlated:
    "connector session key bound after a verified push by this app",
  temporal_unique: "the only managed chat generating at arrival",
  connector_session:
    "connector session key learned at a temporally unique moment",
};

export interface ToolCallRecord {
  nested?: boolean;
  callId: string;
  tool: string;
  attribution: CallAttribution;
  requestId: string | null;
  conversationId: string | null;
  workstreamId?: string | null;
  attributionMethod:
    | "workstream"
    | "conversation_key"
    | "request_id"
    | "push_correlated"
    | "temporal_unique"
    | "connector_session"
    | "unattributed";
  args: StoredText;
  result: StoredText;
  outcome: ToolOutcome;
  durationMs: number;
  summary: ActivitySummary;
  changes?: FileChange[];
  assets?: AssetRef[];
}

export type MessageState = "streaming" | "final";

export type SendOrigin = "app" | "out_of_band" | "unknown";

interface BaseEvent {
  seq: number;
  time: number;
  source: EventSource;
  conversationId?: string | null;
  agent?: string;
  turnId?: string;
}

export type SessionEvent =
  | (BaseEvent & {
      kind: "session_start";
      conversationId: string | null;
      title: string;
    })
  | (BaseEvent & {
      kind: "user_message";
      message: StoredText;
      messageId?: string;
      origin?: number;
    })
  | (BaseEvent & {
      kind: "assistant_message";
      message: StoredText;
      messageId?: string;
      renderedHtml?: StoredText;
      state?: MessageState;
      final: boolean;
      origin?: number;
    })
  | (BaseEvent & {
      kind: "progress";
      message: StoredText;
      progressId?: string;
      origin?: number;
    })
  | (BaseEvent & {
      kind: "page_tool";
      messageId: string;
      label: string;
      origin?: number;
    })
  | (BaseEvent & { kind: "turn_start"; sendOrigin?: SendOrigin })
  | (BaseEvent & { kind: "turn_end"; outcome: TurnOutcome; detail?: string; errorCode?: string; stopCause?: "owner" | "controller" | "unknown"; commandId?: string })
  | (BaseEvent & { kind: "chat_error"; message: StoredText })
  | (BaseEvent & { kind: "tool_call"; call: ToolCallRecord })
  | (BaseEvent & { kind: "note"; message: StoredText })
  | (BaseEvent & {
      kind: "agent_message";
      messageId: string;
      from: string;
      to: string;
      message: StoredText;
      delivery: "sent" | "delivered";
    })
  | (BaseEvent & {
      kind: "handoff";
      handoffId: string;
      chars: number;
      reason: string;
    });

export type SessionEventKind = SessionEvent["kind"];

export type NewSessionEvent = SessionEvent extends infer Event
  ? Event extends SessionEvent
    ? Omit<Event, "seq">
    : never
  : never;

export interface SessionOrigin {
  kind: "resume" | "worker";
  fromSessionId: string | null;
  agentId: string | null;
  task: string;
}

const RESUMED_PREFIX = "Resumed · ";

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export function originTitle(
  origin: SessionOrigin,
  source: string | null,
): string {
  if (origin.kind === "worker") {
    const who = origin.agentId ?? "worker";
    const task = clip(origin.task, 60);
    return task ? `${who} · ${task}` : who;
  }
  const from = clip(
    (source ?? "").replace(new RegExp(`^(?:${RESUMED_PREFIX})+`), ""),
    80,
  );
  return from ? `${RESUMED_PREFIX}${from}` : "Resumed session";
}

export interface SessionSummary {
  id: string;
  title: string;
  conversationId: string | null;
  chatIds: string[];
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
  events: number;
  userMessages: number;
  toolCalls: number;
  errors: number;
  estimatedTokens: number;
  contextTokens: number;
  autoCompactTriggeredAt: number | null;
  lastHandoffId: string | null;
  lastHandoffAt: number | null;
  lastCommittedResumeHandoffId?: string | null;
  lastTurnOutcome: TurnOutcome | null;
  activeTurnId?: string | null;
  agents: string[];
  origin: SessionOrigin | null;
}

export interface Handoff {
  id: string;
  sessionId: string;
  createdAt: number;
  text: string;
  sourceEvents: number;
  sourceTokens: number;
  notes: string[];
  record?: string;
}

export type AgentRole = "prime" | "worker";
export type AgentState =
  | "invited"
  | "active"
  | "detached"
  | "waking"
  | "sleeping"
  | "finished"
  | "failed";

export interface AgentInfo {
  id: string;
  workstreamId: string;
  role: AgentRole;
  label: string;
  task: string;
  state: AgentState;
  createdAt: number;
  activatedAt: number | null;
  finishedAt: number | null;
  result: string | null;
  pending: number;
  awaitingAck: number;
  delivered: number;
  revivalFailedAt?: number | null;
  conversationId: string | null;
  detachedAt: number | null;
  lastSeenAt: number | null;
  revivable: boolean;
  lastRevivalCommandId?: string | null;
  sleptAt: number | null;
  contextTokens: number;
}

export interface AgentMessage {
  id: string;
  from: string;
  fromWorkstreamId: string;
  to: string;
  toWorkstreamId: string;
  time: number;
  text: string;
  offeredAt: number | null;
  offers: number;
  offeredOnFinish: boolean;
  offeredViaRevival: boolean;
  ackedAt: number | null;
}

export interface SwarmState {
  enabled: boolean;
  running: boolean;
  retainedHistory?: boolean;
  agents: AgentInfo[];
}

export interface ClearAgentResult {
  cleared: "run" | "worker" | "none";
  reason: string;
  swarm: SwarmState;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function eventTokens(event: SessionEvent): number {
  switch (event.kind) {
    case "user_message":
    case "assistant_message":
    case "chat_error":
    case "note":
      return estimateTokens(event.message.text);
    case "progress":
      return 0;
    case "agent_message":
      return estimateTokens(event.message.text);
    case "tool_call":
      return (
        estimateTokens(event.call.args.text) +
        estimateTokens(event.call.result.text) +
        estimateTokens(event.call.summary.title)
      );
    case "handoff":
      return 0;
    default:
      return 0;
  }
}

export function foldProgress(events: readonly SessionEvent[]): SessionEvent[] {
  const anchor = new Map<string, number>();
  const out: Array<SessionEvent | null> = [...events];
  for (let index = 0; index < out.length; index++) {
    const event = out[index];
    if (!event) continue;
    let key: string | null = null;
    if (event.kind === "progress" && event.progressId)
      key = `progress\u0000${event.progressId}`;
    else if (event.kind === "page_tool" && event.messageId)
      key = `page_tool\u0000${event.messageId}`;
    if (!key) continue;
    const at = anchor.get(key);
    if (at === undefined) {
      anchor.set(key, index);
      continue;
    }
    const held = out[at];
    if (held && held.kind === "progress" && event.kind === "progress") {
      out[at] = { ...held, message: event.message };
    } else if (
      held &&
      held.kind === "page_tool" &&
      event.kind === "page_tool"
    ) {
      out[at] = { ...held, label: event.label };
    }
    out[index] = null;
  }
  return out.filter((event): event is SessionEvent => event !== null);
}

export interface TokenPressure {
  estimated: number;
  advisory: number;
  limit: number;
  level: "ok" | "large" | "huge";
}

export function tokenPressure(
  estimated: number,
  advisory: number,
  limit: number,
): TokenPressure {
  return {
    estimated,
    advisory,
    limit,
    level: estimated >= limit ? "huge" : estimated >= advisory ? "large" : "ok",
  };
}
