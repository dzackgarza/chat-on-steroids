import { sessionHeaders } from "./chatgpt-limits.js";
import { paceChatGPTBackendRequest } from "./chatgpt-request-pacer.js";

export type ChatGPTBackendRequest = {
  id: string;
  path: string;
  method: "GET" | "POST" | "PATCH";
  body?: unknown;
};

type BackendResult = {
  status: number;
  retryAfter: string | null;
  body: unknown;
  startedAt: number;
  finishedAt: number;
  error: string | null;
};

type BackendJob = {
  result: BackendResult | null;
};

const jobs = new Map<string, BackendJob>();
const requestHistory: Array<Omit<BackendResult, "body"> & { path: string }> =
  [];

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
    const startedAt = Date.now();
    const result: BackendResult = {
      status: 0,
      retryAfter: null,
      body: null,
      startedAt,
      finishedAt: 0,
      error: null,
    };
    const historyEntry = {
      path: request.path,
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
      result.body = await response.json().catch(() => null);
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
): void {
  if (jobs.has(request.id)) return;
  const job: BackendJob = { result: null };
  jobs.set(request.id, job);
  void execute(request).then(
    (result) => {
      job.result = result;
    },
    (error: unknown) => {
      job.result = {
        status: 0,
        retryAfter: null,
        body: null,
        startedAt: 0,
        finishedAt: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      };
    },
  );
  if (jobs.size > 100) {
    const oldest = jobs.keys().next().value;
    if (oldest !== undefined && jobs.get(oldest)?.result !== null)
      jobs.delete(oldest);
  }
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
): Array<Omit<BackendResult, "body"> & { path: string }> {
  return requestHistory.filter((result) => result.startedAt >= since);
}
