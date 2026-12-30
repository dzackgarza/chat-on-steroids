import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { retryTime } from "../chatgpt-request-pacer.js";

const sessionFile = z.object({
  accessToken: z.string().min(1), accountId: z.string().min(1), cookies: z.record(z.string(), z.string()), expires: z.string(),
});

export type Answer = { status: number; retryAfter: number | null; body: unknown };
export type RequestIds = { chat?: string; sync?: string; operation?: string };
export type RequestRecord = RequestIds & {
  trigger: string; method: string; path: string; status: number | null; ms: number; retryAfter: number | null; retryAt?: number | null; error: string | null;
};
export type Backend = (trigger: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, ids?: RequestIds, body?: unknown) => Promise<Answer>;

export class SessionEnded extends Error {}

export const sessionPath = () =>
  path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "chat-on-steroids/chatgpt-session.json");

export const replicaPath = (account: string) =>
  path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local/share"), "chat-on-steroids/browser-chat", `${account}.sqlite`);

export function session(file: string) {
  const value = sessionFile.parse(JSON.parse(readFileSync(file, "utf8")));
  if (!(Date.parse(value.expires) > Date.now()))
    throw new SessionEnded(`The ChatGPT session in ${file} ended at ${value.expires}. Sign in to ChatGPT in Chromium; the session timer writes a new file.`);
  return value;
}

export function accountOf(file: string) {
  return sessionFile.parse(JSON.parse(readFileSync(file, "utf8"))).accountId;
}

const refused = z.object({ detail: z.union([z.string(), z.object({ message: z.string() })]).optional(), error: z.string().optional() });

async function* dataLines(response: Response) {
  let rest = "";
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) if (line.startsWith("data: ")) yield line.slice(6);
  }
}

export function openStream(record: (entry: RequestRecord) => void) {
  return async (path: "/backend-api/f/conversation" | "/backend-api/f/conversation/resume" | "/backend-api/stop_conversation", headers: Record<string, string>, body: object, ids: RequestIds) => {
    const started = Date.now();
    const entry = { ...ids, trigger: path.endsWith("stop_conversation") ? "owner Stop" : path.endsWith("/resume") ? "resume of a send" : "owner send", method: "POST", path };
    try {
      const response = await fetch(`https://chatgpt.com${path}`, {
        method: "POST", headers: { ...headers, Accept: "text/event-stream" }, body: JSON.stringify(body),
      });
      const retryHeader = response.headers.get("retry-after");
      const retryAt = response.status === 429
        ? retryTime(retryHeader === null ? {} : { "retry-after": retryHeader }, Date.now()) : null;
      const seconds = Number(retryHeader);
      const receipt = { ...entry, status: response.status, ms: Date.now() - started,
        retryAfter: retryHeader !== null && Number.isFinite(seconds) ? seconds : null, retryAt };
      if (response.status === 200 && response.headers.get("content-type")?.includes("text/event-stream")) {
        record({ ...receipt, error: null });
        return { status: 200, refusal: null, events: dataLines(response), retryAt };
      }
      let failure: string | null = null;
      let parsed = null;
      try {
        const raw = await response.text();
        const body = refused.safeParse(JSON.parse(raw));
        if (body.success) parsed = body.data;
        else failure = "unexpected_refusal_shape";
      } catch (error) {
        failure = error instanceof SyntaxError ? "invalid_refusal_json" : "refusal_read_failed";
      }
      record({ ...receipt, error: failure });
      const detail = parsed?.detail;
      return { status: response.status, refusal: (typeof detail === "string" ? detail : detail?.message) ?? parsed?.error ?? null,
        events: null, retryAt, ...(failure ? { bodyFailure: failure } : {}) };
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.name}: ${error.cause.message})` : "";
      record({ ...entry, status: null, ms: Date.now() - started, retryAfter: null, error: error instanceof Error ? `${error.name}: ${error.message}${cause}` : String(error) });
      throw error;
    }
  };
}

export function openTransport(file: string, record: (entry: RequestRecord) => void): Backend {
  const inFlight = new Map<string, Promise<Answer>>();
  async function send(trigger: string, method: string, path: string, ids: RequestIds, body: unknown): Promise<Answer> {
    const { accessToken, accountId, cookies } = session(file);
    const started = Date.now();
    const entry = { ...ids, trigger, method, path };
    try {
      const response = await fetch(`https://chatgpt.com${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "ChatGPT-Account-Id": accountId,
          Cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join("; "),
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
          Origin: "https://chatgpt.com",
          Referer: "https://chatgpt.com/",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      const text = await response.text();
      const seconds = Number(response.headers.get("retry-after"));
      const retryAfter = response.headers.has("retry-after") && Number.isFinite(seconds) ? seconds : null;
      record({ ...entry, status: response.status, ms: Date.now() - started, retryAfter, error: null });
      const type = response.headers.get("content-type") ?? "";
      const events = type.includes("text/event-stream")
        ? text.split("\n").map(line => line.replace(/^data: /, "").trim()).filter(data => data !== "" && data !== "[DONE]").map(data => JSON.parse(data))
        : null;
      return { status: response.status, retryAfter, body: events ?? (type.includes("json") && text !== "" ? JSON.parse(text) : null) };
    } catch (error) {
      record({ ...entry, status: null, ms: Date.now() - started, retryAfter: null, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
      throw error;
    }
  }
  return (trigger, method, path, ids = {}, body) => {
    if (method !== "GET") return send(trigger, method, path, ids, body);
    const joined = inFlight.get(path);
    if (joined) return joined;
    const request = send(trigger, method, path, ids, body).finally(() => inFlight.delete(path));
    inFlight.set(path, request);
    return request;
  };
}
