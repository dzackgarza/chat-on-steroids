import http from "node:http";
import { createReadStream, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { initDurableStore } from "../durable.js";
import { openLibrary, type Library } from "./library.js";

const [interfaceDir, libraryRoot] = process.argv.slice(2);
if (!interfaceDir || !libraryRoot) throw new Error("Usage: server.ts BUILT_INTERFACE_DIRECTORY EXPORT_LIBRARY_ROOT");
const runtime = process.env.XDG_RUNTIME_DIR;
if (!runtime || !path.isAbsolute(runtime)) throw new Error("XDG_RUNTIME_DIR must identify the owner's private runtime directory.");
const dir = path.join(runtime, "cos-browser-chat");
const socket = path.join(dir, "http.sock");
const nonce = randomBytes(32).toString("hex");
const uuid = z.uuid();
const projectId = z.string().regex(/^g-[A-Za-z0-9_-]{1,100}$/);
const page = z.string().regex(/^\d{1,8}$/).transform(Number);
const flag = z.enum(["true", "false"]).transform(value => value === "true");
const sendInput = z.object({ conversationId: uuid.nullable(), parentId: z.string().min(1).nullable(), text: z.string().trim().min(1) }).strict();
const allowedHost = /^127\.0\.0\.1:8780$/;
const origin = "http://127.0.0.1:8780";
const pageSize = 100;
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".wasm": "application/wasm",
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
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
    if (size > 1048576) throw new HttpError(413, "The message is larger than 1 MiB. It was not sent.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new HttpError(400, "Invalid JSON."); }
}

async function interfaceFiles(root: string, prefix = "/"): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) for (const [route, nested] of await interfaceFiles(file, `${prefix}${entry.name}/`)) files.set(route, nested);
    else files.set(prefix + entry.name, file);
  }
  return files;
}

function listed(library: Library, q: URLSearchParams, project: string | null | undefined) {
  const offset = parse(page, q.get("offset") ?? "0");
  const archived = parse(flag, q.get("archived") ?? "false");
  const pinned = q.has("pinned") ? parse(flag, q.get("pinned")) : null;
  const items = library.summaries.filter(item => item.archived === archived && (pinned === null || item.pinned === pinned) &&
    (project === undefined || item.projectId === project));
  return { items: items.slice(offset, offset + pageSize), nextOffset: offset + pageSize < items.length ? offset + pageSize : null, total: items.length };
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, library: Library, files: Map<string, string>) {
  if (!req.headers.host || !allowedHost.test(req.headers.host) ||
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site")
    throw new HttpError(403, "Open this private client through its documented SSH forward.");
  const url = new URL(req.url ?? "/", origin);
  if (url.origin !== origin) throw new HttpError(403, "Invalid origin.");
  if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
    const file = files.get(url.pathname);
    if (file) {
      res.writeHead(200, { ...headers, "Content-Type": mime[path.extname(file)] ?? "application/octet-stream" });
      createReadStream(file).pipe(res);
      return;
    }
    const index = files.get("/index.html");
    if (!index) throw new Error("The built interface has no index.html.");
    res.writeHead(200, { ...headers, "Content-Type": mime[".html"] });
    res.end((await fs.readFile(index, "utf8")).replace("__COS_NONCE__", nonce));
    return;
  }
  const presented = req.headers["x-cos-chat"];
  if (typeof presented !== "string" || presented.length !== nonce.length ||
      Buffer.byteLength(presented) !== nonce.length || !timingSafeEqual(Buffer.from(presented), Buffer.from(nonce)))
    throw new HttpError(403, "Reload the private client before making requests.");
  if (req.method === "POST" && url.pathname === "/api/send") {
    const input = parse(sendInput, await body(req));
    console.log(JSON.stringify({ route: "/api/send", conversationId: input.conversationId, parentId: input.parentId, characters: input.text.length }));
    throw new HttpError(501, "The local service received this message and did not send it to ChatGPT. Its direct transport is not built yet (tasks T012 and T018). Nothing was stored, and a new attempt gives the same answer.");
  }
  if (req.method !== "GET") throw new HttpError(405, "Use the documented chat actions.");
  const q = url.searchParams;
  switch (url.pathname) {
    case "/api/list": return json(res, 200, listed(library, q, q.get("project") === "none" ? null : undefined));
    case "/api/project": return json(res, 200, listed(library, q, parse(projectId, q.get("id"))));
    case "/api/projects": return json(res, 200, { items: library.projects });
    case "/api/search": return json(res, 200, { items: await library.search(parse(z.string().trim().min(1).max(200), q.get("q")), 50) });
    case "/api/chat": {
      const chat = await library.chat(parse(uuid, q.get("id")));
      if (!chat) throw new HttpError(404, "This conversation is not in the local library.");
      return json(res, 200, chat);
    }
    default: throw new HttpError(404, "This client has no such route.");
  }
}

void (async () => {
  initDurableStore(process.env.COS_DATA_DIR || path.join(os.homedir(), ".config", "chat-on-steroids"));
  const library = await openLibrary(path.resolve(libraryRoot));
  const files = await interfaceFiles(path.resolve(interfaceDir));
  await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
  const directory = await fs.lstat(dir);
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o077))
    throw new Error("The browser chat socket directory must be owned by the current user and private.");
  const existing = await fs.lstat(socket).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (existing) throw new Error("The browser chat socket already exists. Stop its service or remove a confirmed stale socket.");
  const server = http.createServer((req, res) => {
    void handle(req, res, library, files).catch(error => {
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof HttpError) json(res, error.status, { error: error.message });
      else { console.error(error); json(res, 500, { error: "The local service failed on this request. Its log has the cause." }); }
    });
  });
  process.umask(0o077);
  server.listen(socket, () => { console.log("Private browser chat is listening on its owner-only Unix socket."); });
  function stop() {
    server.close();
    server.closeAllConnections();
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
})().catch(error => { console.error("Private browser chat startup failed:", error.message); process.exitCode = 1; });
