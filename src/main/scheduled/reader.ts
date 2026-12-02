import { randomUUID } from "node:crypto";
import { z } from "zod";
import { startChatGPTBackendRequest, type ChatGPTBackendRequest } from "../chatgpt-backend.js";
import { CdpConnection, CdpPage, type Json, type JsonObject } from "./cdp.js";
import { composerDecoded, messageDigest } from "./composer.js";
import { holdTab, releaseTab } from "./tabs.js";

export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "browser_not_reachable"; message: string }
  | { ok: false; kind: "not_signed_in"; status: number }
  | { ok: false; kind: "rate_limited"; retryAt: number; limits: Record<string, string> | null }
  | { ok: false; kind: "http_error"; status: number; body: string }
  | { ok: false; kind: "page_error"; message: string };

const READER_URL = "https://chatgpt.com/robots.txt";
const READER_IDLE_MS = 120_000;
const READ_WAIT_MS = 45_000;

let reader: { connection: CdpConnection; page: CdpPage; idle: NodeJS.Timeout | null } | null = null;
let opening: Promise<Read<CdpPage>> | null = null;
let historyBlockedUntil = 0;
let historyQueue: Promise<void> = Promise.resolve();

async function closeReader(): Promise<void> {
  const current = reader;
  reader = null;
  if (!current) return;
  if (current.idle) clearTimeout(current.idle);
  releaseTab(current.page.targetId);
  await current.page.close();
  current.connection.close();
}

export function historyReadsBlockedUntil(): number {
  return historyBlockedUntil;
}

export function holdHistoryReads(until: number): void {
  historyBlockedUntil = until;
}

export const WAIT_WITHOUT_RETRY_AFTER_MS = 60_000;

export function retryTime(limits: Record<string, string>, now: number): number {
  const seconds = Number(limits["retry-after"] ?? "");
  return now + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : WAIT_WITHOUT_RETRY_AFTER_MS);
}

export { LIMIT_HEADER } from "../chatgpt-backend.js";

export async function shutdownReader(): Promise<void> {
  await closeReader();
}

async function readerPage(): Promise<Read<CdpPage>> {
  if (reader) {
    if (reader.idle) clearTimeout(reader.idle);
    reader.idle = setTimeout(() => void closeReader(), READER_IDLE_MS);
    reader.idle.unref?.();
    return { ok: true, value: reader.page };
  }
  if (opening) return opening;
  opening = (async (): Promise<Read<CdpPage>> => {
    const connected = await CdpConnection.open();
    if (!connected.ok) return { ok: false, kind: "browser_not_reachable", message: connected.message };
    const made = await CdpPage.open(connected.connection);
    if (!made.ok) {
      connected.connection.close();
      return { ok: false, kind: "browser_not_reachable", message: made.message };
    }
    holdTab(made.page.targetId, "reader");
    const loaded = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { stop(); resolve(false); }, 30_000);
      const stop = made.page.subscribe((event) => {
        if (event.method !== "Page.loadEventFired" && event.method !== "Connection.closed") return;
        clearTimeout(timer);
        stop();
        resolve(event.method === "Page.loadEventFired");
      });
    });
    const navigated = await made.page.send("Page.navigate", { url: READER_URL });
    if (!navigated.ok || !(await loaded)) {
      releaseTab(made.page.targetId);
      await made.page.close();
      connected.connection.close();
      return { ok: false, kind: "browser_not_reachable", message: "the reader page did not load" };
    }
    const idle = setTimeout(() => void closeReader(), READER_IDLE_MS);
    idle.unref?.();
    reader = { connection: connected.connection, page: made.page, idle };
    return { ok: true, value: made.page };
  })();
  const result = await opening;
  opening = null;
  return result;
}

const pageAnswer = z.object({ kind: z.literal("ok"), value: z.json() });

async function inPage(body: string, args: JsonObject): Promise<Read<Json>> {
  const page = await readerPage();
  if (!page.ok) return page;
  const expression = `(async () => ({ kind: 'ok', value: await (${body})(null, ${JSON.stringify(args)}) }))()`;
  let timer: NodeJS.Timeout | null = null;
  const evaluated = await Promise.race([
    page.value.evaluate(expression),
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), READ_WAIT_MS); }),
  ]);
  if (timer) clearTimeout(timer);
  if (evaluated === null) {
    await closeReader();
    return { ok: false, kind: "browser_not_reachable", message: "the reader page did not answer" };
  }
  if (!evaluated.ok) {
    if (evaluated.kind === "protocol_error") {
      await closeReader();
      return { ok: false, kind: "browser_not_reachable", message: `the reader page is gone: ${evaluated.message}` };
    }
    if (evaluated.kind === "connection_closed" || evaluated.kind === "page_gone" || evaluated.kind === "no_answer") {
      await closeReader();
      return { ok: false, kind: "browser_not_reachable", message: evaluated.message };
    }
    return { ok: false, kind: "page_error", message: evaluated.message };
  }
  const answer = pageAnswer.parse(evaluated.value);
  return { ok: true, value: answer.value };
}

async function appRead<T>(
  path: string, convert: (body: unknown) => T,
  init: Partial<Pick<ChatGPTBackendRequest, "method" | "body" | "blockedUntil">> = {},
): Promise<Read<T>> {
  try {
    const response = await startChatGPTBackendRequest({
      id: randomUUID(), path: `/backend-api/${path}`, method: "GET", ...init, source: "scheduled_reader",
    });
    if (response.heldUntil !== null)
      return { ok: false, kind: "rate_limited", retryAt: response.heldUntil, limits: null };
    if (response.status === 429)
      return { ok: false, kind: "rate_limited", retryAt: retryTime(response.limits, Date.now()), limits: response.limits };
    if (response.status !== 0 && response.status !== 200)
      return { ok: false, kind: "http_error", status: response.status, body: response.bodyText };
    if (response.error !== null) return { ok: false, kind: "page_error", message: response.error };
    if (response.jsonError !== null) return { ok: false, kind: "page_error", message: response.jsonError };
    if (response.status === 0) throw new Error("The backend request ended without an HTTP response.");
    return { ok: true, value: convert(response.body) };
  } catch (error) {
    return { ok: false, kind: "page_error", message: error instanceof Error ? error.message : String(error) };
  }
}

function historyRead<T>(path: string, convert: (body: unknown) => T): Promise<Read<T>> {
  const turn = historyQueue.then(async (): Promise<Read<T>> => {
    if (Date.now() < historyBlockedUntil) return { ok: false, kind: "rate_limited", retryAt: historyBlockedUntil, limits: null };
    const result = await appRead(path, convert, { blockedUntil: () => historyBlockedUntil });
    if (!result.ok && result.kind === "rate_limited") historyBlockedUntil = result.retryAt;
    return result;
  });
  historyQueue = turn.then(() => undefined, () => undefined);
  return turn;
}

function parsed<T>(result: Read<Json>, schema: z.ZodType<T>): Read<T> {
  return result.ok ? { ok: true, value: schema.parse(result.value) } : result;
}

export async function messageExists(conversation: string, messageId: string): Promise<Read<boolean>> {
  return appRead(`conversation/${conversation}/messages/${messageId}/existence`, (body) =>
    z.object({ status: z.enum(["present", "absent"]) }).parse(body).status === "present");
}

export type StreamStatus = "IS_STREAMING" | "IS_STOP_REQUESTED" | "COMPLETE";

export async function streamStatus(conversation: string): Promise<Read<StreamStatus>> {
  return appRead(`conversation/${conversation}/stream_status`, (body) =>
    z.object({ status: z.enum(["IS_STREAMING", "IS_STOP_REQUESTED", "COMPLETE"]) }).parse(body).status);
}

const batchItem = z.object({
  id: z.string(), title: z.string().nullish(), create_time: z.string(), update_time: z.string(),
  async_status: z.number().nullish(),
}).transform((item) => ({ id: item.id, title: item.title ?? null, createdAt: Date.parse(item.create_time),
  updatedAt: Date.parse(item.update_time), asyncStatus: item.async_status ?? null })).pipe(z.object({
  id: z.string(), title: z.string().nullable(), createdAt: z.number(), updatedAt: z.number(), asyncStatus: z.number().nullable(),
}));
export type ConversationFacts = z.infer<typeof batchItem>;

export async function conversationFacts(conversations: string[]): Promise<Read<ConversationFacts[]>> {
  return appRead("conversations/batch", (body) => z.array(batchItem).parse(body), {
    method: "POST", body: { conversation_ids: conversations, include_full_history: false },
  });
}

const listed = z.object({ id: z.string(), createdAt: z.number() });

export async function conversationsSince(since: number): Promise<Read<Array<z.infer<typeof listed>>>> {
  const found: Array<z.infer<typeof listed>> = [];
  for (let offset = 0; offset < 200; offset += 100) {
    const read = await appRead(`conversations?offset=${offset}&limit=100&order=updated&is_archived=false`, (body) =>
      z.object({ items: z.array(z.object({ id: z.string(), create_time: z.string(), update_time: z.string() })) }).parse(body).items);
    if (!read.ok) return read;
    for (const item of read.value) {
      const createdAt = Date.parse(item.create_time);
      if (createdAt >= since) found.push({ id: item.id, createdAt });
    }
    if (read.value.length < 100 || read.value.every((item) => Date.parse(item.update_time) < since)) break;
  }
  return { ok: true, value: found };
}

const nativeMessage = z.looseObject({
  id: z.string(), author: z.looseObject({ role: z.string().nullish() }).nullish(),
  content: z.looseObject({ content_type: z.string().nullish(), parts: z.array(z.unknown()).nullish(),
    text: z.string().nullish(), name: z.unknown().optional() }).nullish(),
  metadata: z.looseObject({ model_slug: z.string().nullish(), thinking_effort: z.string().nullish(),
    finish_details: z.looseObject({ type: z.string().nullish() }).nullish(),
    is_visually_hidden_from_conversation: z.unknown().optional(), is_visually_hidden: z.unknown().optional(),
    is_user_system_message: z.unknown().optional() }).nullish(),
  status: z.string().nullish(), end_turn: z.boolean().nullish(), recipient: z.string().nullish(), channel: z.string().nullish(),
  create_time: z.number().nullish(), update_time: z.number().nullish(),
});
const nativeConversation = z.looseObject({
  conversation_id: z.string().optional(), current_node: z.string().nullish(), mapping: z.record(z.string(), z.unknown()),
  update_time: z.number().nullish(), title: z.string().nullish(), is_read_only: z.boolean().optional(),
});

function conversationBranch(body: z.infer<typeof nativeConversation>): Array<z.infer<typeof nativeMessage>> {
  const chain: Array<z.infer<typeof nativeMessage>> = [];
  const seen = new Set<string>();
  for (let id = body.current_node; id;) {
    if (seen.has(id) || !body.mapping[id]) throw new Error("Invalid conversation branch");
    seen.add(id);
    const node = z.object({ parent: z.string().nullish(), message: nativeMessage.nullish() }).parse(body.mapping[id]);
    if (node.message) chain.unshift(node.message);
    id = node.parent;
  }
  return chain;
}

function messageText(message: z.infer<typeof nativeMessage>): string {
  return message.content?.content_type === "text" && Array.isArray(message.content.parts)
    ? message.content.parts.filter((part): part is string => typeof part === "string").join("") : "";
}

export async function firstUserMessage(conversation: string): Promise<Read<{ id: string; digest: string; length: number } | null>> {
  return historyRead(`conversation/${conversation}`, (value) => {
    const first = conversationBranch(nativeConversation.parse(value)).find((message) => message.author?.role === "user");
    if (!first) return null;
    const text = messageText(first);
    return { id: first.id, digest: messageDigest(composerDecoded(text)), length: text.length };
  });
}

const turnFacts = z.object({
  updatedAt: z.number(),
  endedAt: z.number().nullable(),
  messages: z.number(),
  messageIds: z.array(z.string().min(1)).min(1),
  last: z.object({
    role: z.string(), status: z.string().nullable(), endTurn: z.boolean().nullable(),
    finishType: z.string().nullable(), contentType: z.string().nullable(), at: z.number().nullable(),
  }).nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  errorCode: z.string().nullable(),
  finalAnswer: z.string(),
});
export type TurnFacts = z.infer<typeof turnFacts>;

export function turnFactsFrom(value: unknown, messageIds: string[]): Record<string, TurnFacts | null> {
  const body = nativeConversation.parse(value);
  const chain = conversationBranch(body);
  return Object.fromEntries(messageIds.map((id): [string, TurnFacts | null] => {
    const start = chain.findIndex((message) => message.id === id);
    const user = chain[start];
    if (!user || user.author?.role !== "user") return [id, null];
    const rest = chain.slice(start + 1);
    const next = rest.findIndex((message) => message.author?.role === "user");
    const after = next < 0 ? rest : rest.slice(0, next);
    const last = after.at(-1) ?? null;
    const times = after.map((message) => message.update_time ?? message.create_time)
      .filter((at): at is number => typeof at === "number");
    const assistant = after.filter((message) => message.author?.role === "assistant");
    const named = assistant.find((message) => message.metadata?.model_slug);
    const answers = assistant.filter((message) => messageText(message) !== "" && message.recipient === "all");
    const final = answers.filter((message) => message.channel === "final" || message.end_turn === true).at(-1) ?? answers.at(-1);
    const failed = after.find((message) => message.content?.content_type === "system_error");
    return [id, turnFacts.parse({
      updatedAt: Math.round((body.update_time ?? 0) * 1000),
      endedAt: times.length > 0 ? Math.round(Math.max(...times) * 1000) : null,
      messages: after.length,
      messageIds: [user, ...after].map((message) => message.id),
      last: last && { role: last.author?.role ?? "", status: last.status ?? null, endTurn: last.end_turn ?? null,
        finishType: last.metadata?.finish_details?.type ?? null, contentType: last.content?.content_type ?? null,
        at: last.create_time ? Math.round(last.create_time * 1000) : null },
      model: named?.metadata?.model_slug ?? null,
      effort: named?.metadata?.thinking_effort ?? null,
      errorCode: failed ? String(failed.content?.name ?? "system_error") : null,
      finalAnswer: final ? messageText(final).slice(0, 20000) : "",
    })];
  }));
}

export async function turnFactsOf(conversation: string, messageIds: string[]): Promise<Read<Record<string, TurnFacts | null>>> {
  return historyRead(`conversation/${conversation}`, (body) => turnFactsFrom(body, messageIds));
}

const LEFTOVER_KEY = "^codex\\.dictation-history:.*:pending-binding:local-chatgpt:";
const storageFacts = z.object({ keys: z.number(), keyChars: z.number(), leftover: z.number(), leftoverChars: z.number() });

export async function browserStorage(): Promise<Read<z.infer<typeof storageFacts>>> {
  const result = await inPage(
    `async (call, a) => {
      const keys = Object.keys(localStorage);
      const leftover = keys.filter((key) => new RegExp(a.p).test(key));
      return { keys: keys.length, keyChars: keys.reduce((sum, key) => sum + key.length, 0),
        leftover: leftover.length, leftoverChars: leftover.reduce((sum, key) => sum + key.length, 0) };
    }`, { p: LEFTOVER_KEY });
  return parsed(result, storageFacts);
}

export async function removeLeftoverKeys(): Promise<Read<number>> {
  const result = await inPage(
    `async (call, a) => {
      let removed = 0;
      for (const key of Object.keys(localStorage))
        if (new RegExp(a.p).test(key)) { localStorage.removeItem(key); removed++; }
      return removed;
    }`, { p: LEFTOVER_KEY });
  return parsed(result, z.number());
}

const sendBlock = z.object({ blocked: z.boolean(), resetsAt: z.number().nullable(), feature: z.string().nullable() });

export async function sendLimit(): Promise<Read<z.infer<typeof sendBlock>>> {
  return appRead("conversation/init", (body) => {
    const init = z.object({ blocked_features: z.array(z.object({ name: z.string(), resets_after: z.string().nullish() })).nullish() }).parse(body);
    const block = init.blocked_features?.find((feature) => feature.name === "send");
    return sendBlock.parse({ blocked: Boolean(block), feature: block?.name ?? null,
      resetsAt: block?.resets_after ? Date.parse(block.resets_after) : null });
  }, { method: "POST", body: { gizmo_id: null, requested_default_model: null, conversation_id: null, timezone_offset_min: 0 } });
}

export async function archiveConversation(conversation: string): Promise<Read<boolean>> {
  return appRead(`conversation/${conversation}`, () => true, { method: "PATCH", body: { is_archived: true } });
}

const chatId = z.uuid();
const chatSummary = z.object({ id: chatId, title: z.string().nullable(), updatedAt: z.string().nullable() });
const nativeChatSummary = z.object({ id: chatId, title: z.string().nullish(), update_time: z.string().nullish() })
  .transform((item) => chatSummary.parse({ id: item.id, title: item.title ?? null, updatedAt: item.update_time ?? null }));

export async function browserChatList(offset: number, archived: boolean) {
  return appRead(`conversations?order=updated&limit=50&offset=${offset}&is_archived=${archived}`, (body) => {
    const page = z.object({ items: z.array(nativeChatSummary), offset: z.number().int().nonnegative(), total: z.number() }).parse(body);
    const next = page.offset + page.items.length;
    return { items: page.items, nextOffset: page.items.length && next < page.total ? next : null };
  });
}

const projectPage = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string() })),
  nextCursor: z.string().nullable(),
});

export async function browserChatProjects(cursor: string) {
  return appRead(`gizmos/snorlax/sidebar?limit=50&conversations_per_gizmo=0${cursor === "0" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`, (body) => {
    const page = z.object({ items: z.array(z.object({ gizmo: z.object({ gizmo: z.object({
      id: z.string(), display: z.object({ name: z.string() }),
    }) }) })), cursor: z.string().nullish() }).parse(body);
    return projectPage.parse({ items: page.items.map(({ gizmo }) => ({ id: gizmo.gizmo.id, name: gizmo.gizmo.display.name })),
      nextCursor: page.cursor ?? null });
  });
}

export async function browserChatProject(id: string, cursor: string) {
  return appRead(`gizmos/${encodeURIComponent(id)}/conversations?cursor=${encodeURIComponent(cursor)}`, (body) => {
    const page = z.object({ items: z.array(nativeChatSummary), cursor: z.string().nullish() }).parse(body);
    return { items: page.items, nextCursor: page.cursor ?? null };
  });
}

const browserChat = z.object({
  id: chatId, title: z.string().nullable(), updatedAt: z.number().nullable(), readOnly: z.boolean(),
  messages: z.array(z.object({ id: z.string(), role: z.enum(["user", "assistant"]), text: z.string() })),
});

export async function browserChatBody(id: string) {
  return historyRead(`conversation/${id}`, (value) => {
    const body = nativeConversation.parse(value);
    if (body.conversation_id !== id) throw new Error("Unexpected conversation identity");
    const messages: z.infer<typeof browserChat>["messages"] = [];
    for (const message of conversationBranch(body)) {
      const role = message.author?.role;
      if ((role !== "user" && role !== "assistant") || message.metadata?.is_visually_hidden_from_conversation ||
          message.metadata?.is_visually_hidden || message.metadata?.is_user_system_message || message.channel === "analysis" ||
          (role === "assistant" && message.recipient !== "all")) continue;
      const content = message.content;
      if (!content || !["text", "multimodal_text", "code", "system_error"].includes(content.content_type ?? "")) continue;
      const text = Array.isArray(content.parts) ? content.parts.map((part) => typeof part === "string" ? part : "[Attachment]").join("\n")
        : typeof content.text === "string" ? content.text : "";
      if (text) messages.push({ id: message.id, role, text });
    }
    return browserChat.parse({ id: body.conversation_id, title: body.title ?? null,
      updatedAt: typeof body.update_time === "number" ? Math.round(body.update_time * 1000) : null,
      readOnly: body.is_read_only === true, messages });
  });
}
