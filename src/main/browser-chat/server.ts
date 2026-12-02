import http from "node:http";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ChatGPTBackendRequest } from "../chatgpt-backend.js";
import {
  backendRead, backendResult, browserChatListFrom, browserChatProjectsFrom, browserChatProjectFrom, browserChatBodyFrom,
  conversationFactsFrom, streamStatusFrom, type Read,
} from "../scheduled/records.js";

const assets = path.resolve("extension/browser-chat");
const runtime = process.env.XDG_RUNTIME_DIR;
if (!runtime || !path.isAbsolute(runtime)) throw new Error("XDG_RUNTIME_DIR must identify the owner's private runtime directory.");
const dir = path.join(runtime, "cos-browser-chat");
const socket = path.join(dir, "http.sock");
const nonce = randomBytes(32).toString("hex");
const stateRoot = path.join(process.env.COS_DATA_DIR || path.join(os.homedir(), ".config", "chat-on-steroids"), "state");
const uuid = z.uuid();
const projectId = z.string().regex(/^g-[A-Za-z0-9_-]{1,100}$/);
const cursor = z.string().min(1).max(1024);
const sendInput = z.object({ conversationId: uuid.nullable(), text: z.string().trim().min(1).max(4000) }).strict();
const receiptId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const queued = z.object({ command: z.object({ id: receiptId }) });
const outcome = z.object({ state: z.string(), commandId: receiptId, conversationId: uuid.nullable().optional(), message: z.string() });
const allowedHost = /^127\.0\.0\.1:8780$/;
const origin = "http://127.0.0.1:8780";
const readErrors: Record<string, string> = {
  browser_not_reachable: "The authenticated rack browser is unavailable. Check the app and retry.",
  not_signed_in: "The rack browser is not signed in. Sign in there and retry.",
  rate_limited: "ChatGPT is limiting history reads. Retry after the indicated time.",
  http_error: "ChatGPT did not return this record. Verify access and retry.",
  page_error: "The browser could not read this record. Retry or check the native site.",
};

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly retryAt?: number) { super(message); }
}

function checked<T>(read: Read<T>): T {
  if (read.ok) return read.value;
  if (read.kind === "rate_limited") throw new HttpError(429, readErrors[read.kind]!, read.retryAt);
  if (read.kind === "http_error") throw new HttpError(read.status === 404 ? 404 : 502, `ChatGPT returned HTTP ${read.status}. Verify access and retry.`);
  throw new HttpError(502, readErrors[read.kind]!);
}

let reads = Promise.resolve();
let readWaiting = 0;
function readGroup<T>(operation: () => Promise<T>): Promise<T> {
  if (readWaiting >= 8) throw new HttpError(503, "The reader is busy. Retry in a few seconds.");
  readWaiting++;
  const result = reads.then(async () => {
    try { return await operation(); }
    finally { readWaiting--; }
  });
  reads = result.then(() => undefined, () => undefined);
  return result;
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

function json(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, "Invalid chat request. Check the ID, page, or message.");
  return result.data;
}

async function body(req: http.IncomingMessage) {
  if (req.headers["content-type"] !== "application/json") throw new HttpError(415, "Send JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new HttpError(413, "Message is too large. Use at most 4000 characters.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new HttpError(400, "Invalid JSON."); }
}

let bridgePort: number | null = null;
async function bridge(route: "/send" | "/send/outcome" | "/chatgpt-backend/request",
  input?: z.infer<typeof sendInput> | Pick<ChatGPTBackendRequest, "id" | "path" | "method" | "body"> | string): Promise<unknown> {
  if (bridgePort === null) {
    for (let port = 8765; port <= 8769; port++) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/hello`, { signal: AbortSignal.timeout(2000), redirect: "error" });
        if (response.ok && z.object({ app: z.literal("chat-on-steroids") }).safeParse(await response.json()).success) { bridgePort = port; break; }
      } catch { continue; }
    }
  }
  if (bridgePort === null) throw new HttpError(503, "Chat On Steroids is not responding. Start the rack app and retry.");
  const credential = (await fs.readFile(path.join(stateRoot, "local-token"), "utf8").catch(() => "")).trim();
  if (!credential) throw new HttpError(503, "The rack app's local authorization is unavailable. Check the app.");
  let response: Response;
  try {
    const url = `http://127.0.0.1:${bridgePort}${route}${typeof input === "string" ? "?id=" + encodeURIComponent(input) : ""}`;
    const posting = typeof input === "object" && input !== null;
    response = await fetch(url, {
      method: posting ? "POST" : "GET", redirect: "error",
      headers: { authorization: "Bearer " + credential, ...(posting ? { "content-type": "application/json" } : {}) },
      ...(posting ? { body: JSON.stringify(input) } : {}),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    bridgePort = null;
    throw new HttpError(502, route === "/send"
      ? "The send outcome is unknown. Check the actual conversation before sending again."
      : "The rack app did not answer. Check delivery again.");
  }
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const refusal = z.object({ error: z.string(), message: z.string().optional() }).safeParse(value);
    if (response.status === 401) bridgePort = null;
    throw new HttpError(response.status === 409 ? 409 : 502,
      refusal.success && refusal.data.message ? refusal.data.message
        : `The rack app returned HTTP ${response.status}. ${route === "/send" ? "Check the conversation before retrying." : "Retry the status check."}`);
  }
  return value;
}

async function ownerRead<T>(resource: string, convert: (body: unknown) => T,
  init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<Read<T>> {
  const deadline = Date.now() + 150_000;
  const request = { id: randomUUID(), path: `/backend-api/${resource}`, method: "GET" as const, ...init };
  const accepted = z.object({ id: z.string(), state: z.literal("pending") }).parse(await bridge("/chatgpt-backend/request", request));
  if (accepted.id !== request.id) throw new HttpError(502, "The app returned a different read identity. Retry the read.");
  for (;;) {
    const result = z.discriminatedUnion("state", [
      z.object({ state: z.literal("pending") }),
      z.object({ state: z.literal("done"), result: backendResult }),
    ]).parse(await bridge("/chatgpt-backend/request", request.id));
    if (result.state === "done") return backendRead(result.result, convert);
    if (Date.now() >= deadline) throw new HttpError(503, "The app is still waiting for this read. Retry shortly.");
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  if (!req.headers.host || !allowedHost.test(req.headers.host) ||
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site")
    throw new HttpError(403, "Open this private client through its documented SSH forward.");
  const url = new URL(req.url ?? "/", origin);
  if (url.origin !== origin) throw new HttpError(403, "Invalid origin.");
  const files: Record<string, [string, string]> = {
    "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/style.css": ["style.css", "text/css"],
  };
  if (req.method === "GET" && Object.hasOwn(files, url.pathname)) {
    const [file, mime] = files[url.pathname]!;
    let contents = await fs.readFile(path.join(assets, file), "utf8");
    if (file === "index.html") contents = contents.replace("__COS_NONCE__", nonce);
    res.writeHead(200, { ...headers, "Content-Type": mime + "; charset=utf-8" });
    res.end(contents);
    return;
  }
  const presented = req.headers["x-cos-chat"];
  if (typeof presented !== "string" || presented.length !== nonce.length ||
      Buffer.byteLength(presented) !== nonce.length || !timingSafeEqual(Buffer.from(presented), Buffer.from(nonce)))
    throw new HttpError(403, "Reload the private client before making requests.");
  if (req.method === "POST" && url.pathname === "/api/send") {
    const input = parse(sendInput, await body(req));
    if (input.conversationId) {
      const status = await readGroup(() => ownerRead(`conversation/${input.conversationId!}/stream_status`, streamStatusFrom));
      if (checked(status) !== "COMPLETE") throw new HttpError(409, "This conversation is generating. No send was queued.");
    }
    const result = queued.safeParse(await bridge("/send", input));
    if (!result.success) throw new HttpError(502, "The send receipt is unknown. Check the actual conversation before sending again.");
    return json(res, 202, { commandId: result.data.command.id });
  }
  if (req.method !== "GET") throw new HttpError(405, "Use the documented chat actions.");
  const q = url.searchParams;
  switch (url.pathname) {
    case "/api/list": {
      const offset = parse(z.string().regex(/^\d{1,8}$/).transform(Number), q.get("offset") ?? "0");
      const archived = parse(z.enum(["true", "false"]), q.get("archived") ?? "false") === "true";
      return json(res, 200, await readGroup(async () => checked(await ownerRead(
        `conversations?order=updated&limit=50&offset=${offset}&is_archived=${archived}`, browserChatListFrom))));
    }
    case "/api/projects": {
      const next = parse(cursor, q.get("cursor") ?? "0");
      return json(res, 200, await readGroup(async () => checked(await ownerRead(
        `gizmos/snorlax/sidebar?limit=50&conversations_per_gizmo=0${next === "0" ? "" : `&cursor=${encodeURIComponent(next)}`}`, browserChatProjectsFrom))));
    }
    case "/api/project": {
      const id = parse(projectId, q.get("id"));
      const next = parse(cursor, q.get("cursor") ?? "0");
      return json(res, 200, await readGroup(async () => checked(await ownerRead(
        `gizmos/${encodeURIComponent(id)}/conversations?cursor=${encodeURIComponent(next)}`, browserChatProjectFrom))));
    }
    case "/api/chat": {
      const id = parse(uuid, q.get("id"));
      return json(res, 200, await readGroup(async () => checked(await ownerRead(`conversation/${id}`, value => browserChatBodyFrom(value, id)))));
    }
    case "/api/status": {
      const id = parse(uuid, q.get("id"));
      return json(res, 200, await readGroup(async () => {
        const state = checked(await ownerRead(`conversation/${id}/stream_status`, streamStatusFrom));
        const facts = checked(await ownerRead("conversations/batch", conversationFactsFrom,
          { method: "POST", body: { conversation_ids: [id], include_full_history: false } })).find(item => item.id === id);
        if (!facts) throw new HttpError(404, "The conversation was not found in the account's records.");
        return { state, updatedAt: facts.updatedAt };
      }));
    }
    case "/api/outcome": {
      const id = parse(receiptId, q.get("id"));
      const result = outcome.safeParse(await bridge("/send/outcome", id));
      if (!result.success || result.data.commandId !== id)
        throw new HttpError(502, "The app returned an unknown delivery receipt. Check the actual conversation.");
      return json(res, 200, result.data);
    }
    default: throw new HttpError(404, "This client has no such route.");
  }
}

void (async () => {
  await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
  const directory = await fs.lstat(dir);
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o077))
    throw new Error("The browser chat socket directory must be owned by the current user and private.");
  const existing = await fs.lstat(socket).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (existing) throw new Error("The browser chat socket already exists. Stop its service or remove a confirmed stale socket.");
  const server = http.createServer((req, res) => {
    void handle(req, res).catch(error => {
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof HttpError) json(res, error.status, { error: error.message, ...(error.retryAt ? { retryAt: error.retryAt } : {}) });
      else json(res, 502, { error: "The upstream response was unavailable or unexpected. Check the actual conversation before retrying." });
    });
  });
  process.umask(0o077);
  server.listen(socket, () => { console.log("Private browser chat is listening on its owner-only Unix socket."); });
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    server.close();
    server.closeAllConnections();
    await reads;
  }
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());
})().catch(error => { console.error("Private browser chat startup failed:", error.message); process.exitCode = 1; });
