import http from "node:http";
import { azurePut, uploadFile } from "./upload.js";
import { renderMarkdown } from "./export.js";
import net from "node:net";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { mutate } from "./mutation.js";
import {
  firstMessageWith,
  localPinSchema,
  LocalOrganizationError,
  openReplica,
  type LocalProjectAction,
  type Replica,
} from "./replica.js";
import { pagePauses, startSync, type Sync, type SyncEvent } from "./sync.js";
import {
  accountOf,
  openStream,
  openTransport,
  replicaPath,
  sessionPath,
  type RequestRecord,
} from "./transport.js";
import { pageChallenge } from "./challenge.js";
import { componentReplyFrom } from "../scheduled/records.js";
import { sendPauses, startSends, type SendEvent, type Sends } from "./send.js";

const uuid = z.uuid();
const projectId = z.string().regex(/^g-[A-Za-z0-9_-]{1,100}$/);
const localProjectId = z.union([uuid, z.string().regex(/^g-p-[A-Za-z0-9]+$/)]);
const page = z
  .string()
  .regex(/^\d{1,8}$/)
  .transform(Number);
const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const syncInput = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("list"), origin: z.literal("scheduled").optional() }).strict(),
  z.object({ scope: z.literal("project"), id: projectId }).strict(),
  z.object({ scope: z.literal("chat"), id: uuid }).strict(),
]);
const cacheInput = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("chat"), id: uuid }).strict(),
  z.object({ scope: z.literal("all chats") }).strict(),
  z.object({ scope: z.literal("activity log") }).strict(),
]);
const operationInput = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("rename"),
      id: uuid,
      title: z.string().trim().min(1).max(500),
    })
    .strict(),
  z
    .object({
      kind: z.enum(["archive", "unarchive"]),
      id: uuid,
    })
    .strict(),
  z
    .object({ kind: z.literal("delete"), id: uuid, deleteFiles: z.boolean() })
    .strict(),
  z
    .object({ kind: z.literal("select"), id: uuid, node: z.string().min(1) })
    .strict(),
  z.object({ kind: z.literal("stop"), operation: uuid }).strict(),
  z.object({ kind: z.literal("save"), id: uuid }).strict(),
  z
    .object({
      kind: z.literal("leave"),
      id: uuid.nullable(),
      operation: uuid.nullable(),
    })
    .strict()
    .refine(
      (input) => input.id !== null || input.operation !== null,
      "Name the chat or the send to leave.",
    ),
]);
const organizeInput: z.ZodType<LocalProjectAction> = z.discriminatedUnion(
  "kind",
  [
    z
      .object({
        kind: z.literal("project.new"),
        name: z.string().trim().min(1).max(500),
        parent: localProjectId.nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("project.rename"),
        id: localProjectId,
        name: z.string().trim().min(1).max(500),
      })
      .strict(),
    z
      .object({
        kind: z.literal("project.move"),
        id: localProjectId,
        parent: localProjectId.nullable(),
        position: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({ kind: z.literal("project.delete"), id: localProjectId })
      .strict(),
    z
      .object({
        kind: z.literal("chat.place"),
        chats: z.array(uuid).min(1).max(1000),
        project: localProjectId.nullable(),
        position: z.number().int().nonnegative().nullable(),
      })
      .strict(),
  ],
);
const powerName = z.enum(["instant", "medium", "high", "extraHigh", "pro"]);
const viewInput = z
  .object({
    theme: z.enum(["system", "light", "dark"]),
    ctrlEnterToSend: z.boolean(),
    power: powerName.nullable(),
    unread: z
      .array(
        z.object({ id: uuid, at: z.number().int().nonnegative() }).strict(),
      )
      .max(10000),
    pins: z.array(localPinSchema.strict()),
    sidebar: z.boolean(),
    organisation: z.enum(["project", "list"]),
    chat: uuid.nullable(),
  })
  .partial()
  .strict();
const draftInput = z
  .object({
    chat: z.union([uuid, z.literal("new")]),
    text: z.string().max(1048576),
  })
  .strict();
const componentInput = z
  .object({
    message: z.string().min(1).max(200),
    handler: z.string().regex(/^h[1-9]\d{0,5}$/),
  })
  .strict();
const power = powerName.nullable().default(null);
const sendInput = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("next"),
      operation: uuid.nullable().default(null),
      conversationId: uuid.nullable(),
      parentId: z.string().min(1).nullable(),
      text: z.string().trim().min(1),
      power,
      branchFrom: z
        .object({ conversation: uuid, message: z.string().min(1) })
        .strict()
        .nullable()
        .default(null),
      attachments: z
        .array(
          z
            .object({
              id: z.string().regex(/^file_[0-9a-zA-Z]+$/),
              libraryFileId: z.string().min(1).nullable(),
              name: z.string().min(1).max(255),
              mime: z.string().min(1),
              size: z.number().int().nonnegative(),
            })
            .strict(),
        )
        .max(20)
        .default([]),
      temporary: z
        .enum(["personalized", "unpersonalized"])
        .nullable()
        .default(null),
    })
    .strict()
    .refine(
      (input) =>
        input.branchFrom === null ||
        (input.conversationId === null &&
          input.parentId === input.branchFrom.message),
      "A send in a new branch has no conversation id, and its parent is the message of the branch.",
    ),
  z
    .object({
      kind: z.literal("regenerate"),
      operation: uuid.nullable().default(null),
      conversationId: uuid,
      parentId: z.string().min(1),
      replaces: z.string().min(1),
      power,
    })
    .strict(),
  z
    .object({
      kind: z.literal("retry"),
      operation: uuid.nullable().default(null),
      conversationId: uuid,
      parentId: z.string().min(1),
      power,
    })
    .strict(),
]);
const uploadLimit = 512 * 1048576;
const loopbackPort = 8780;
const allowedHost = /^127\.0\.0\.1:8780$/;
const origin = `http://127.0.0.1:${loopbackPort}`;
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

const viewOf = (replica: Replica) => ({
  theme: "system",
  ctrlEnterToSend: false,
  power: null,
  unread: [],
  pins: [],
  sidebar: false,
  organisation: "project",
  chat: null,
  ...viewInput.parse(JSON.parse(replica.meta("view") ?? "{}")),
});

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

function json(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, {
    ...headers,
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(value));
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new HttpError(
      400,
      "Invalid chat request. Check the ID, page, or message.",
    );
  return result.data;
}

async function body(req: http.IncomingMessage) {
  if (req.headers["content-type"] !== "application/json")
    throw new HttpError(415, "Send JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1048576)
      throw new HttpError(
        413,
        "The message is larger than 1 MiB. It was not sent.",
      );
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

async function interfaceFiles(
  root: string,
  prefix = "/",
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory())
      for (const [route, nested] of await interfaceFiles(
        file,
        `${prefix}${entry.name}/`,
      ))
        files.set(route, nested);
    else files.set(prefix + entry.name, file);
  }
  return files;
}

function listed(
  replica: Replica,
  q: URLSearchParams,
  project: string | null | undefined,
) {
  return replica.summaries(
    {
      archived: parse(flag, q.get("archived") ?? "false"),
      pinned: q.has("pinned") ? parse(flag, q.get("pinned")) : null,
      project,
    },
    parse(page, q.get("offset") ?? "0"),
  );
}

type Service = {
  replica: Replica;
  sync: Sync;
  sends: Sends;
  files: Map<string, string>;
  subscribers: Set<http.ServerResponse>;
  publish: (event: SyncEvent | SendEvent) => void;
  interfaceDir: string;
  nonce: string;
  componentReplies: Map<
    string,
    { chat: string; reply: ReturnType<typeof componentReplyFrom> }
  >;
};

export type BrowserChatOptions = {
  interfaceDir: string;
  libraryRoot: string;
  chrome: string;
  chromeFlags: string[];
  loopback: boolean;
  evidence: ((replica: Replica) => (event: SendEvent) => void) | null;
};

async function handle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  {
    replica,
    sync,
    sends,
    files,
    subscribers,
    publish,
    interfaceDir,
    nonce,
    componentReplies,
  }: Service,
) {
  if (
    !req.headers.host ||
    !allowedHost.test(req.headers.host) ||
    (req.headers.origin !== undefined && req.headers.origin !== origin) ||
    req.headers["sec-fetch-site"] === "cross-site"
  )
    throw new HttpError(
      403,
      "Open this private client through its documented SSH forward.",
    );
  const url = new URL(req.url ?? "/", origin);
  if (url.origin !== origin) throw new HttpError(403, "Invalid origin.");
  if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
    const file = files.get(url.pathname);
    if (file) {
      res.writeHead(200, {
        ...headers,
        "Content-Type": mime[path.extname(file)] ?? "application/octet-stream",
      });
      createReadStream(file).pipe(res);
      return;
    }
    for (const [route, built] of await interfaceFiles(
      path.resolve(interfaceDir),
    ))
      files.set(route, built);
    const index = files.get("/index.html");
    if (!index) throw new Error("The built interface has no index.html.");
    res.writeHead(200, { ...headers, "Content-Type": mime[".html"] });
    res.end((await fs.readFile(index, "utf8")).replace("__COS_NONCE__", nonce));
    return;
  }
  const events = req.method === "GET" && url.pathname === "/api/events";
  const presented = events
    ? url.searchParams.get("key")
    : req.headers["x-cos-chat"];
  if (
    typeof presented !== "string" ||
    presented.length !== nonce.length ||
    Buffer.byteLength(presented) !== nonce.length ||
    !timingSafeEqual(Buffer.from(presented), Buffer.from(nonce))
  )
    throw new HttpError(
      403,
      "Reload the private client before making requests.",
    );
  if (req.method === "POST" && url.pathname === "/api/send") {
    const input = parse(sendInput, await body(req));
    if (
      input.kind === "next" &&
      input.conversationId !== null &&
      input.parentId === null
    )
      throw new HttpError(
        400,
        "A send into a chat needs the id of its parent message.",
      );
    return json(res, 202, sends.submit(input));
  }
  if (req.method === "POST" && url.pathname === "/api/sync") {
    const input = parse(syncInput, await body(req));
    if (input.scope === "list" && input.origin === "scheduled") {
      const id = randomUUID();
      void sync.synchronize("scheduled synchronization", null, id);
      return json(res, 202, { id });
    }
    if (input.scope === "list")
      void sync.synchronize("owner Synchronize", null);
    else if (input.scope === "project")
      void sync.synchronize("owner Synchronize of a project", input.id);
    else void sync.refresh(input.id, "owner Refresh").catch(() => {});
    return json(res, 202, { started: true, upstream: sync.upstream() });
  }
  if (req.method === "POST" && url.pathname === "/api/operation") {
    const action = parse(operationInput, await body(req));
    if (action.kind === "stop")
      return json(res, 200, await sends.stop(action.operation));
    if (action.kind === "leave")
      return json(res, 200, {
        left: sends.leave({ chat: action.id, operation: action.operation }),
      });
    const result = await mutate(replica, sync.call, sync.refresh, action);
    if (result.state === "confirmed") publish({ kind: "list" });
    return json(res, 200, result);
  }
  if (req.method === "POST" && url.pathname === "/api/organize") {
    const action = parse(organizeInput, await body(req));
    const projects = replica.organize(action);
    publish({ kind: "list" });
    return json(res, 200, { items: projects });
  }
  if (req.method === "POST" && url.pathname === "/api/view") {
    const view = { ...viewOf(replica), ...parse(viewInput, await body(req)) };
    replica.setMeta("view", JSON.stringify(view));
    return json(res, 200, view);
  }
  if (req.method === "POST" && url.pathname === "/api/upload") {
    const name = z
      .string()
      .trim()
      .min(1)
      .max(255)
      .safeParse(url.searchParams.get("name")).data;
    const mime = z
      .string()
      .regex(/^[\w.+-]+\/[\w.+-]+$/)
      .safeParse(req.headers["content-type"]).data;
    if (name === undefined || mime === undefined)
      throw new HttpError(400, "Name the file and give its type.");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > uploadLimit)
        throw new HttpError(
          413,
          "The file is larger than 512 MiB. It was not attached.",
        );
      chunks.push(chunk);
    }
    const result = await uploadFile(
      sync.call,
      azurePut,
      { name, mime, bytes: Buffer.concat(chunks) },
      {},
    );
    return result.ok
      ? json(res, 200, result.attachment)
      : json(res, 422, { reason: result.reason });
  }
  if (req.method === "POST" && url.pathname === "/api/draft") {
    const input = parse(draftInput, await body(req));
    replica.saveDraft(input.chat, input.text);
    return json(res, 200, { saved: true });
  }
  if (req.method === "POST" && url.pathname === "/api/cache") {
    const input = parse(cacheInput, await body(req));
    replica.clear(input.scope, input.scope === "chat" ? input.id : null);
    return json(res, 200, { cleared: input.scope });
  }
  if (req.method === "POST" && url.pathname === "/api/component") {
    const input = parse(componentInput, await body(req));
    const open = componentReplies.get(input.message);
    if (open)
      open.reply ??= componentReplyFrom(
        replica.rawBody(open.chat),
        input.message,
      );
    const answer = open?.reply?.call(input.handler);
    if (!answer)
      throw new HttpError(
        409,
        "The last run of this reply has no such handler. Reload the chat.",
      );
    return json(res, 200, answer);
  }
  if (events) {
    res.writeHead(200, { ...headers, "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ kind: "snapshot" })}\n\n`);
    subscribers.add(res);
    res.on("close", () => subscribers.delete(res));
    return;
  }
  if (req.method !== "GET")
    throw new HttpError(405, "Use the documented chat actions.");
  const q = url.searchParams;
  switch (url.pathname) {
    case "/api/account":
      return json(res, 200, {
        account: replica.account,
        upstream: sync.upstream(),
        chats: replica.counts(),
        cacheBytes: replica.bytes(),
        completeListAt: replica.meta("complete_list_at"),
        importedAt: replica.meta("imported"),
        lastSync: JSON.parse(replica.meta("last_sync") ?? "null"),
      });
    case "/api/list":
      return json(
        res,
        200,
        listed(replica, q, q.get("project") === "none" ? null : undefined),
      );
    case "/api/project":
      return json(
        res,
        200,
        listed(replica, q, parse(localProjectId, q.get("id"))),
      );
    case "/api/projects":
      return json(res, 200, { items: replica.projects() });
    case "/api/organize/search":
      return json(res, 200, replica.organizeSearch(
        parse(z.string().trim().min(1).max(200), q.get("q")),
        parse(z.enum(["user", "assistant", "both"]), q.get("scope")),
      ));
    case "/api/search":
      return json(res, 200, {
        items: replica.search(
          parse(z.string().trim().min(1).max(200), q.get("q")),
          50,
        ),
      });
    case "/api/status": {
      const chat = replica.summaryOf(parse(uuid, q.get("id")));
      if (!chat)
        throw new HttpError(404, "The replica has no chat with this id.");
      return json(res, 200, chat);
    }
    case "/api/view":
      return json(res, 200, viewOf(replica));
    case "/api/sends":
      return json(res, 200, {
        items: sends.live(
          q.get("chat") === null ? null : parse(uuid, q.get("chat")),
        ),
      });
    case "/api/draft":
      return json(res, 200, {
        draft: replica.draft(
          parse(z.union([uuid, z.literal("new")]), q.get("chat")),
        ),
      });
    case "/api/log": {
      const by = (["chat", "operation", "sync"] as const).find((key) =>
        q.has(key),
      );
      if (!by) throw new HttpError(400, "Name one chat, operation or sync.");
      return json(res, 200, {
        items: replica.readLog(
          by,
          parse(z.string().min(1).max(100), q.get(by)),
          parse(page, q.get("offset") ?? "0"),
        ),
      });
    }
    case "/api/export": {
      const id = parse(uuid, q.get("id"));
      const raw = replica.rawBody(id);
      if (raw === null)
        throw new HttpError(
          404,
          "The replica has no stored chat with this id.",
        );
      const title =
        z
          .object({ title: z.string().nullish() })
          .parse(raw)
          .title?.replace(/[\\/:*?"<>|]/g, "-") || `chat-${id}`;
      res.writeHead(200, {
        ...headers,
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${title}.md`)}`,
      });
      res.end(renderMarkdown(raw));
      return;
    }
    case "/api/chat": {
      const id = parse(uuid, q.get("id"));
      sync.open(id);
      const chat = replica.chat(id);
      if (chat?.body) {
        const phrase = q.has("find")
          ? parse(z.string().trim().min(1).max(200), q.get("find"))
          : null;
        for (const message of chat.body.messages)
          componentReplies.set(message.id, { chat: id, reply: null });
        return json(res, 200, {
          ...chat.body,
          state: chat.state,
          readAt: chat.readAt,
          stateAt: chat.stateAt,
          serverRunning: sync.serverRunning(id),
          found: phrase === null ? null : firstMessageWith(chat.body, phrase),
        });
      }
      if (chat?.state === "confirmedRemoved" || chat?.state === "inaccessible")
        return json(res, 200, {
          id,
          state: chat.state,
          stateAt: chat.stateAt,
          body: null,
        });
      void sync
        .hydrate(id, "absentOrNotComplete", "owner opened chat")
        .catch(() => {});
      return json(res, 202, { id, state: "absent", upstream: sync.upstream() });
    }
    default:
      throw new HttpError(404, "This client has no such route.");
  }
}

export async function startBrowserChat(
  options: BrowserChatOptions,
): Promise<{ stop: () => Promise<void> }> {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!runtime || !path.isAbsolute(runtime))
    throw new Error(
      "XDG_RUNTIME_DIR must identify the owner's private runtime directory.",
    );
  const dir = path.join(runtime, "cos-browser-chat");
  const socket = path.join(dir, "http.sock");
  const { interfaceDir, libraryRoot } = options;
  const sessionFile = sessionPath();
  const account = accountOf(sessionFile);
  const replica = openReplica(replicaPath(account), account);
  if (replica.counts().length === 0)
    console.log(
      `Imported ${replica.importLibrary(path.resolve(libraryRoot))} chats from the export library.`,
    );
  replica.seedProjects();
  const subscribers = new Set<http.ServerResponse>();
  let sequence = 0;
  const evidence = options.evidence?.(replica) ?? null;
  const publish = (event: SyncEvent | SendEvent) => {
    if (evidence !== null && event.kind === "operation") evidence(event);
    for (const subscriber of subscribers)
      subscriber.write(`id: ${++sequence}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const backend = openTransport(
    sessionFile,
    ({ chat, sync: run, operation, ...facts }) =>
      replica.log("request", { chat, sync: run, operation }, facts),
  );
  const sync = startSync(replica, backend, publish, pagePauses);
  const record = ({ chat, sync: run, operation, ...facts }: RequestRecord) =>
    replica.log("request", { chat, sync: run, operation }, facts);
  const sends = startSends(
    replica,
    sync,
    pageChallenge(sessionFile, options.chrome, options.chromeFlags),
    openStream(record),
    publish,
    sendPauses,
  );
  const files = await interfaceFiles(path.resolve(interfaceDir));
  await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const directory = await fs.lstat(dir);
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid?.() ||
    directory.mode & 0o077
  )
    throw new Error(
      "The browser chat socket directory must be owned by the current user and private.",
    );
  const keyFile = path.join(dir, "key");
  await fs
    .writeFile(keyFile, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
    })
    .catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
  const nonce = await fs.readFile(keyFile, "utf8");
  const existing = await fs.lstat(socket).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    const answered = await new Promise<boolean>((resolve) => {
      const probe = net.connect(socket);
      probe.once("connect", () => {
        probe.destroy();
        resolve(true);
      });
      probe.once("error", () => resolve(false));
    });
    if (answered || !existing.isSocket())
      throw new Error(
        "A browser chat service already listens on the socket. Stop it first.",
      );
    await fs.unlink(socket);
  }
  const componentReplies: Service["componentReplies"] = new Map();
  const listener = (req: http.IncomingMessage, res: http.ServerResponse) => {
    void handle(req, res, {
      replica,
      sync,
      sends,
      files,
      subscribers,
      publish,
      interfaceDir,
      nonce,
      componentReplies,
    }).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError)
        json(res, error.status, { error: error.message });
      else if (error instanceof LocalOrganizationError)
        json(res, 409, { error: error.message });
      else {
        console.error(
          "The browser chat request failed:",
          error instanceof Error ? error.name : "Error",
        );
        json(res, 500, {
          error:
            "The local service failed on this request. Its log has the cause.",
        });
      }
    });
  };
  const servers = [
    http.createServer(listener),
    ...(options.loopback ? [http.createServer(listener)] : []),
  ];
  const umask = process.umask(0o077);
  await new Promise<void>((resolve, reject) => {
    servers[0]!.once("error", reject).listen(socket, resolve);
  });
  process.umask(umask);
  if (options.loopback)
    await new Promise<void>((resolve, reject) => {
      servers[1]!
        .once("error", reject)
        .listen(loopbackPort, "127.0.0.1", resolve);
    });
  console.log(
    `Private browser chat is listening on its owner-only Unix socket${options.loopback ? ` and on 127.0.0.1:${loopbackPort}` : ""}.`,
  );
  return {
    async stop() {
      sync.stop();
      for (const subscriber of subscribers) subscriber.end();
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
              server.closeAllConnections();
            }),
        ),
      );
      await Promise.all([sync.idle(), sends.idle()]);
      replica.close();
    },
  };
}
