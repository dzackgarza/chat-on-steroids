import { sessionHeaders } from "./chatgpt-limits.js";
import { paceChatGPTBackendRequest, type ChatGPTRequestPriority } from "./chatgpt-request-pacer.js";
import { retryTime, type BackendResult } from "./scheduled/records.js";

export type ChatGPTBackendRequest = {
  id: string;
  path: string;
  method: "GET" | "POST" | "PATCH";
  body?: unknown;
  source?: "scheduled_reader" | "browser_chat";
  priority?: ChatGPTRequestPriority;
};

type BackendJob = {
  request: ChatGPTBackendRequest;
  started: boolean;
  result: BackendResult | null;
  completion: Promise<BackendResult>;
};

type BackendHistory = Pick<BackendResult, "status" | "retryAfter" | "startedAt" | "finishedAt" | "error"> &
  Pick<ChatGPTBackendRequest, "id" | "path" | "method"> & { source: "extension" | "scheduled_reader" | "browser_chat" };

export const LIMIT_HEADER = /retry|rate|limit/i;

const jobs = new Map<string, BackendJob>();
const requestHistory: BackendHistory[] = [];
let historyBlockedUntil = 0;
let historyQueue: Promise<void> = Promise.resolve();

export function historyReadsBlockedUntil(): number {
  return historyBlockedUntil;
}

export function holdHistoryReads(until: number): void {
  historyBlockedUntil = until;
}

function fullHistoryRequest(request: ChatGPTBackendRequest): boolean {
  return (request.source === "scheduled_reader" || request.source === "browser_chat") &&
    request.method === "GET" && /^\/backend-api\/conversation\/[0-9a-f-]{8,64}$/i.test(
    new URL(request.path, "https://chatgpt.com").pathname,
  );
}

function heldHistoryResult(): BackendResult {
  return {
    status: 0, retryAfter: null, body: null, bodyText: "", jsonError: null, limits: {}, heldUntil: historyBlockedUntil,
    startedAt: 0, finishedAt: Date.now(), error: null,
  };
}

function validBody(request: ChatGPTBackendRequest): boolean {
  const url = new URL(request.path, "https://chatgpt.com");
  if (url.origin !== "https://chatgpt.com") return false;
  if (url.pathname === "/api/auth/session")
    return request.method === "GET" && request.body === undefined;
  if (url.pathname === "/backend-api/conversations")
    return request.method === "GET" && request.body === undefined;
  if (url.pathname === "/backend-api/conversations/batch") {
    if (
      request.method !== "POST" ||
      typeof request.body !== "object" ||
      request.body === null
    )
      return false;
    const body = request.body as { include_full_history?: unknown };
    return body.include_full_history === false;
  }
  if (url.pathname === "/backend-api/conversation/init") return false;
  if (/^\/backend-api\/conversation\/[0-9a-f-]{8,64}$/i.test(url.pathname)) {
    if (request.method === "GET") return request.body === undefined;
    if (
      request.method !== "PATCH" ||
      typeof request.body !== "object" ||
      request.body === null
    )
      return false;
    const body = request.body as { is_archived?: unknown };
    return typeof body.is_archived === "boolean";
  }
  if (
    /^\/backend-api\/conversation\/[0-9a-f-]{8,64}\/stream_status$/i.test(
      url.pathname,
    )
  ) {
    return request.method === "GET" && request.body === undefined;
  }
  return false;
}

function validBrowserChatBody(request: ChatGPTBackendRequest): boolean {
  if (!request.path.startsWith("/") || request.path.startsWith("//")) return false;
  const url = new URL(request.path, "https://chatgpt.com");
  if (url.origin !== "https://chatgpt.com" || url.hash) return false;
  const keys = (allowed: string[]) => [...url.searchParams.keys()].every(key =>
    allowed.includes(key) && url.searchParams.getAll(key).length === 1);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (url.pathname === "/backend-api/conversations/batch") {
    if (request.method !== "POST" || !keys([]) || typeof request.body !== "object" || request.body === null || Array.isArray(request.body)) return false;
    const body = request.body as Record<string, unknown>;
    return Object.keys(body).every(key => key === "conversation_ids" || key === "include_full_history") &&
      body.include_full_history === false && Array.isArray(body.conversation_ids) &&
      body.conversation_ids.length > 0 && body.conversation_ids.length <= 50 &&
      body.conversation_ids.every(id => typeof id === "string" && uuid.test(id)) &&
      new Set(body.conversation_ids).size === body.conversation_ids.length;
  }
  if (request.method !== "GET" || request.body !== undefined) return false;
  if (url.pathname === "/backend-api/conversations")
    return keys(["order", "limit", "offset", "is_archived"]) && url.searchParams.get("order") === "updated" &&
      url.searchParams.get("limit") === "50" && /^\d{1,8}$/.test(url.searchParams.get("offset") ?? "") &&
      ["true", "false"].includes(url.searchParams.get("is_archived") ?? "");
  const cursor = url.searchParams.get("cursor");
  if (url.pathname === "/backend-api/gizmos/snorlax/sidebar")
    return keys(["limit", "conversations_per_gizmo", "cursor"]) && url.searchParams.get("limit") === "50" &&
      url.searchParams.get("conversations_per_gizmo") === "0" && (cursor === null || (cursor.length > 0 && cursor.length <= 1024));
  if (/^\/backend-api\/gizmos\/g-[A-Za-z0-9_-]{1,100}\/conversations$/.test(url.pathname))
    return keys(["cursor"]) && cursor !== null && cursor.length > 0 && cursor.length <= 1024;
  const conversation = /^\/backend-api\/conversation\/([^/]+)(?:\/stream_status)?$/.exec(url.pathname)?.[1];
  return conversation !== undefined && uuid.test(conversation) && keys([]);
}

export function parseChatGPTBackendRequest(
  input: unknown,
  source?: "browser_chat",
): ChatGPTBackendRequest | null {
  if (typeof input !== "object" || input === null) return null;
  const value = input as Record<string, unknown>;
  if (typeof value.id !== "string" || !/^[0-9a-f-]{8,64}$/i.test(value.id))
    return null;
  if (typeof value.path !== "string") return null;
  if (
    value.method !== "GET" &&
    value.method !== "POST" &&
    value.method !== "PATCH"
  )
    return null;
  const request: ChatGPTBackendRequest = {
    id: value.id,
    path: value.path,
    method: value.method,
    ...(value.body === undefined ? {} : { body: value.body }),
    ...(source ? { source } : {}),
  };
  return (source === "browser_chat" ? validBrowserChatBody(request) : validBody(request)) ? request : null;
}

function execute(request: ChatGPTBackendRequest): Promise<BackendResult> {
  return paceChatGPTBackendRequest(async () => {
    const job = jobs.get(request.id);
    if (job) job.started = true;
    const history = fullHistoryRequest(request);
    if (history && historyBlockedUntil > Date.now()) return heldHistoryResult();
    const startedAt = Date.now();
    const result: BackendResult = {
      status: 0,
      retryAfter: null,
      body: null,
      bodyText: "",
      jsonError: null,
      limits: {},
      heldUntil: null,
      startedAt,
      finishedAt: 0,
      error: null,
    };
    const historyEntry: BackendHistory = {
      id: request.id,
      path: request.path,
      method: request.method,
      source: request.source ?? "extension",
      status: result.status,
      retryAfter: result.retryAfter,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      error: result.error,
    };
    requestHistory.push(historyEntry);
    if (requestHistory.length > 200) requestHistory.shift();
    try {
      const response = await fetch(`https://chatgpt.com${request.path}`, {
        method: request.method,
        headers: sessionHeaders(),
        ...(request.body === undefined
          ? {}
          : { body: JSON.stringify(request.body) }),
        signal: AbortSignal.timeout(60_000),
      });
      result.status = response.status;
      result.retryAfter = response.headers.get("Retry-After");
      response.headers.forEach((value, name) => {
        if (LIMIT_HEADER.test(name)) result.limits[name.toLowerCase()] = value;
      });
      const text = await response.text();
      result.bodyText = text.slice(0, 600);
      try {
        result.body = JSON.parse(text);
      } catch (error) {
        result.jsonError = error instanceof Error ? error.message : String(error);
      }
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
    }
    result.finishedAt = Date.now();
    if (history && result.status === 429) historyBlockedUntil = retryTime(result.limits, result.finishedAt);
    Object.assign(historyEntry, {
      status: result.status,
      retryAfter: result.retryAfter,
      finishedAt: result.finishedAt,
      error: result.error,
    });
    return result;
  }, request.priority);
}

export function startChatGPTBackendRequest(
  request: ChatGPTBackendRequest,
): Promise<BackendResult> {
  const existing = jobs.get(request.id);
  if (existing) return existing.completion;
  if (request.source === "scheduled_reader" && request.priority === "background" && request.method === "GET") {
    for (const pending of jobs.values()) {
      if (!pending.started && pending.result === null && pending.request.source === "scheduled_reader" &&
          pending.request.priority === "background" && pending.request.method === "GET" &&
          pending.request.path === request.path && pending.request.body === undefined && request.body === undefined)
        return pending.completion;
    }
  }
  const history = fullHistoryRequest(request);
  const completion = (history ? historyQueue.then(() => historyBlockedUntil > Date.now()
    ? heldHistoryResult() : execute(request)) : execute(request)).catch((error: unknown): BackendResult => ({
    status: 0, retryAfter: null, body: null, bodyText: "", jsonError: null, limits: {}, heldUntil: null,
    startedAt: 0, finishedAt: Date.now(), error: error instanceof Error ? error.message : String(error),
  }));
  if (history) historyQueue = completion.then(() => undefined, () => undefined);
  const job: BackendJob = { request, started: false, result: null, completion };
  jobs.set(request.id, job);
  void completion.then((result) => { job.result = result; });
  if (jobs.size > 100) {
    const oldest = jobs.keys().next().value;
    if (oldest !== undefined && jobs.get(oldest)?.result !== null)
      jobs.delete(oldest);
  }
  return completion;
}

export function chatGPTBackendRequestResult(
  id: string,
  source?: "browser_chat",
): BackendResult | null | undefined {
  if (typeof id !== "string" || !/^[0-9a-f-]{8,64}$/i.test(id))
    return undefined;
  const job = jobs.get(id);
  return job === undefined || (source !== undefined && job.request.source !== source) ? undefined : job.result;
}

export function chatGPTBackendRequestHistory(
  since: number,
): BackendHistory[] {
  return requestHistory.filter((result) => result.startedAt >= since);
}
