import { sessionHeaders } from "./chatgpt-limits.js";
import { paceChatGPTBackendRequest } from "./chatgpt-request-pacer.js";

export type ChatGPTBackendRequest = {
  id: string;
  path: string;
  method: "GET" | "POST" | "PATCH";
  body?: unknown;
  source?: "scheduled_reader";
  blockedUntil?: () => number;
};

type BackendResult = {
  status: number;
  retryAfter: string | null;
  body: unknown;
  bodyText: string;
  jsonError: string | null;
  limits: Record<string, string>;
  heldUntil: number | null;
  startedAt: number;
  finishedAt: number;
  error: string | null;
};

type BackendJob = {
  result: BackendResult | null;
  completion: Promise<BackendResult>;
};

type BackendHistory = Pick<BackendResult, "status" | "retryAfter" | "startedAt" | "finishedAt" | "error"> &
  Pick<ChatGPTBackendRequest, "id" | "path" | "method"> & { source: "extension" | "scheduled_reader" };

export const LIMIT_HEADER = /retry|rate|limit/i;

const jobs = new Map<string, BackendJob>();
const requestHistory: BackendHistory[] = [];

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

export function parseChatGPTBackendRequest(
  input: unknown,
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
  };
  return validBody(request) ? request : null;
}

function execute(request: ChatGPTBackendRequest): Promise<BackendResult> {
  return paceChatGPTBackendRequest(async () => {
    const heldUntil = request.blockedUntil?.() ?? 0;
    if (heldUntil > Date.now()) return {
      status: 0, retryAfter: null, body: null, bodyText: "", jsonError: null, limits: {}, heldUntil,
      startedAt: 0, finishedAt: Date.now(), error: null,
    };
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
    Object.assign(historyEntry, {
      status: result.status,
      retryAfter: result.retryAfter,
      finishedAt: result.finishedAt,
      error: result.error,
    });
    return result;
  });
}

export function startChatGPTBackendRequest(
  request: ChatGPTBackendRequest,
): Promise<BackendResult> {
  const existing = jobs.get(request.id);
  if (existing) return existing.completion;
  const completion = execute(request).catch((error: unknown): BackendResult => ({
    status: 0, retryAfter: null, body: null, bodyText: "", jsonError: null, limits: {}, heldUntil: null,
    startedAt: 0, finishedAt: Date.now(), error: error instanceof Error ? error.message : String(error),
  }));
  const job: BackendJob = { result: null, completion };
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
): BackendResult | null | undefined {
  if (typeof id !== "string" || !/^[0-9a-f-]{8,64}$/i.test(id))
    return undefined;
  const job = jobs.get(id);
  return job === undefined ? undefined : job.result;
}

export function chatGPTBackendRequestHistory(
  since: number,
): BackendHistory[] {
  return requestHistory.filter((result) => result.startedAt >= since);
}
