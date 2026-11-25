/**
 * The one reader of ChatGPT's server records for scheduled work.
 *
 * Each read is a `fetch` that a page of the ChatGPT origin makes with the signed-in session.
 * The session token stays in that page. Full conversation reads share one queue and obey the
 * wait time that ChatGPT gives with a 429 (docs/chatgpt-backend-api.md, "History-detail
 * budget").
 */
import { z } from "zod";
import { CdpConnection, CdpPage, type Json, type JsonObject } from "./cdp.js";
import { holdTab, releaseTab } from "./tabs.js";

export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "browser_not_reachable"; message: string }
  | { ok: false; kind: "not_signed_in"; status: number }
  | { ok: false; kind: "rate_limited"; retryAt: number }
  | { ok: false; kind: "http_error"; status: number; body: string }
  | { ok: false; kind: "page_error"; message: string };

/** A small page of the ChatGPT origin. It holds no conversation. */
const READER_URL = "https://chatgpt.com/robots.txt";
/** The reader's page closes after this long with no read, so an idle app holds no tab. */
const READER_IDLE_MS = 120_000;
/** A read that has no answer after this long ends; the reader then opens a new page. */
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

const pageAnswer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("no_session"), status: z.number() }),
  z.object({ kind: z.literal("http"), status: z.number(), retryAfter: z.string().nullable(), body: z.string() }),
  z.object({ kind: z.literal("ok"), value: z.json() }),
]);

/**
 * Runs `body` in the reader's page. `body` is the source of an async function
 * `(call, args) => value`. `call(path, init)` makes one request to `/backend-api/` and returns
 * its parsed JSON; any status other than 200 ends the read with that status.
 */
async function inPage(body: string, args: JsonObject): Promise<Read<Json>> {
  const page = await readerPage();
  if (!page.ok) return page;
  const expression = `(async () => {
    const cache = (globalThis.__cosReader ??= { token: null, at: 0 });
    if (!cache.token || Date.now() - cache.at > 240000) {
      const session = await fetch('/api/auth/session', { credentials: 'include' });
      if (session.status !== 200) return { kind: 'no_session', status: session.status };
      const token = (await session.json()).accessToken;
      if (typeof token !== 'string') return { kind: 'no_session', status: 200 };
      cache.token = token; cache.at = Date.now();
    }
    class Stop { constructor(answer) { this.answer = answer; } }
    const call = async (path, init = {}) => {
      const response = await fetch('/backend-api/' + path, {
        ...init, credentials: 'include',
        headers: { authorization: 'Bearer ' + cache.token, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      });
      if (response.status === 401) cache.token = null;
      if (response.status !== 200)
        throw new Stop({ kind: 'http', status: response.status,
          retryAfter: response.headers.get('retry-after') ?? response.headers.get('x-oai-history-initial-retry-after'),
          body: (await response.text()).slice(0, 600) });
      return response.json();
    };
    try {
      return { kind: 'ok', value: await (${body})(call, ${JSON.stringify(args)}) };
    } catch (stop) {
      if (stop instanceof Stop) return stop.answer;
      throw stop;
    }
  })()`;
  let timer: NodeJS.Timeout | null = null;
  const evaluated = await Promise.race([
    page.value.evaluate(expression),
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), READ_WAIT_MS); }),
  ]);
  if (timer) clearTimeout(timer);
  if (evaluated === null) {
    // The page gave no answer: it was closed or it does not run scripts. The next read opens a new one.
    await closeReader();
    return { ok: false, kind: "browser_not_reachable", message: "the reader page did not answer" };
  }
  if (!evaluated.ok) {
    if (evaluated.kind === "protocol_error") {
      await closeReader();
      return { ok: false, kind: "browser_not_reachable", message: `the reader page is gone: ${evaluated.message}` };
    }
    if (evaluated.kind === "connection_closed") {
      await closeReader();
      return { ok: false, kind: "browser_not_reachable", message: evaluated.message };
    }
    return { ok: false, kind: "page_error", message: evaluated.message };
  }
  const answer = pageAnswer.parse(evaluated.value);
  switch (answer.kind) {
    case "no_session": return { ok: false, kind: "not_signed_in", status: answer.status };
    case "http":
      if (answer.status === 429) {
        const seconds = Number(answer.retryAfter ?? "60");
        return { ok: false, kind: "rate_limited", retryAt: Date.now() + (Number.isFinite(seconds) ? seconds : 60) * 1000 };
      }
      return { ok: false, kind: "http_error", status: answer.status, body: answer.body };
    case "ok": return { ok: true, value: answer.value };
  }
}

/** Full conversation reads: one at a time, and none before the time ChatGPT asked to wait. */
function historyRead(body: string, args: JsonObject): Promise<Read<Json>> {
  const turn = historyQueue.then(async (): Promise<Read<Json>> => {
    if (Date.now() < historyBlockedUntil) return { ok: false, kind: "rate_limited", retryAt: historyBlockedUntil };
    const result = await inPage(body, args);
    if (!result.ok && result.kind === "rate_limited") historyBlockedUntil = result.retryAt;
    return result;
  });
  historyQueue = turn.then(() => undefined, () => undefined);
  return turn;
}

function parsed<T>(result: Read<Json>, schema: z.ZodType<T>): Read<T> {
  return result.ok ? { ok: true, value: schema.parse(result.value) } : result;
}

/** Whether ChatGPT's record of a conversation has a message with this identifier. */
export async function messageExists(conversation: string, messageId: string): Promise<Read<boolean>> {
  const result = await inPage(
    `async (call, a) => (await call('conversation/' + a.c + '/messages/' + a.m + '/existence')).status`,
    { c: conversation, m: messageId });
  return parsed(result, z.enum(["present", "absent"]).transform((status) => status === "present"));
}

export type StreamStatus = "IS_STREAMING" | "COMPLETE";

/** Whether ChatGPT's server is generating in a conversation. An unknown id reads COMPLETE. */
export async function streamStatus(conversation: string): Promise<Read<StreamStatus>> {
  const result = await inPage(
    `async (call, a) => (await call('conversation/' + a.c + '/stream_status')).status`, { c: conversation });
  return parsed(result, z.enum(["IS_STREAMING", "COMPLETE"]));
}

const batchItem = z.object({
  id: z.string(), title: z.string().nullable(), createdAt: z.number(), updatedAt: z.number(),
  asyncStatus: z.number().nullable(),
});
export type ConversationFacts = z.infer<typeof batchItem>;

/** Title, times and the async status of up to ten conversations. Not under the history budget. */
export async function conversationFacts(conversations: string[]): Promise<Read<ConversationFacts[]>> {
  const result = await inPage(
    `async (call, a) => (await call('conversations/batch', { method: 'POST',
        body: JSON.stringify({ conversation_ids: a.ids, include_full_history: false }) }))
      .map((item) => ({ id: item.id, title: item.title ?? null, createdAt: Date.parse(item.create_time),
        updatedAt: Date.parse(item.update_time), asyncStatus: item.async_status ?? null }))`,
    { ids: conversations });
  return parsed(result, z.array(batchItem));
}

const listed = z.object({ id: z.string(), createdAt: z.number() });

/** Conversations that ChatGPT made at or after `since`. Not under the history budget. */
export async function conversationsSince(since: number): Promise<Read<Array<z.infer<typeof listed>>>> {
  const result = await inPage(
    `async (call, a) => {
      const found = [];
      for (let offset = 0; offset < 200; offset += 100) {
        const page = await call('conversations?offset=' + offset + '&limit=100&order=updated&is_archived=false');
        for (const item of page.items) {
          const createdAt = Date.parse(item.create_time);
          if (createdAt >= a.since) found.push({ id: item.id, createdAt });
        }
        if (page.items.length < 100 || page.items.every((item) => Date.parse(item.update_time) < a.since)) break;
      }
      return found;
    }`, { since });
  return parsed(result, z.array(listed));
}

const BRANCH = `(body) => {
  const chain = [];
  for (let id = body.current_node; id; id = body.mapping[id]?.parent) {
    const message = body.mapping[id]?.message;
    if (message) chain.unshift(message);
  }
  return chain;
}`;
const TEXT = `(message) => message.content?.content_type === 'text' && Array.isArray(message.content.parts)
  ? message.content.parts.filter((part) => typeof part === 'string').join('') : ''`;
const DIGEST = `async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
  .map((byte) => byte.toString(16).padStart(2, '0')).join('')`;

const firstMessage = z.object({ id: z.string(), digest: z.string(), length: z.number() }).nullable();

/** Identifier and SHA-256 digest of the first user message. A full read: budgeted. */
export async function firstUserMessage(conversation: string): Promise<Read<z.infer<typeof firstMessage>>> {
  const result = await historyRead(
    `async (call, a) => {
      const first = (${BRANCH})(await call('conversation/' + a.c)).find((message) => message.author?.role === 'user');
      if (!first) return null;
      const text = (${TEXT})(first);
      return { id: first.id, digest: await (${DIGEST})(text), length: text.length };
    }`, { c: conversation });
  return parsed(result, firstMessage);
}

const turnFacts = z.object({
  updatedAt: z.number(),
  messages: z.number(),
  /** The last message on the current branch. */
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

/**
 * The state of the turn that answers one message: how the branch ends, which model and effort
 * the answer used, and the final answer. A full read: budgeted.
 */
export async function turnFactsAfter(conversation: string, messageId: string): Promise<Read<TurnFacts | null>> {
  const result = await historyRead(
    `async (call, a) => {
      const body = await call('conversation/' + a.c);
      const chain = (${BRANCH})(body);
      const start = chain.findIndex((message) => message.id === a.m);
      if (start < 0) return null;
      const after = chain.slice(start + 1);
      const last = after.at(-1) ?? null;
      const assistant = after.filter((message) => message.author?.role === 'assistant');
      const named = assistant.find((message) => message.metadata?.model_slug);
      const answers = assistant.filter((message) => (${TEXT})(message) !== '' && message.recipient === 'all');
      const final = answers.filter((message) => message.channel === 'final' || message.end_turn === true).at(-1) ?? answers.at(-1);
      const failed = after.find((message) => message.content?.content_type === 'system_error');
      return {
        updatedAt: Math.round((body.update_time ?? 0) * 1000),
        messages: after.length,
        last: last && { role: last.author?.role ?? '', status: last.status ?? null, endTurn: last.end_turn ?? null,
          finishType: last.metadata?.finish_details?.type ?? null, contentType: last.content?.content_type ?? null,
          at: last.create_time ? Math.round(last.create_time * 1000) : null },
        model: named?.metadata?.model_slug ?? null,
        effort: named?.metadata?.thinking_effort ?? null,
        errorCode: failed ? String(failed.content?.name ?? 'system_error') : null,
        finalAnswer: final ? (${TEXT})(final).slice(0, 20000) : '',
      };
    }`, { c: conversation, m: messageId });
  return parsed(result, turnFacts.nullable());
}

const sendBlock = z.object({ blocked: z.boolean(), resetsAt: z.number().nullable(), feature: z.string().nullable() });

/** Whether ChatGPT blocks sends for this account now, and until when. */
export async function sendLimit(): Promise<Read<z.infer<typeof sendBlock>>> {
  const result = await inPage(
    `async (call) => {
      const init = await call('conversation/init', { method: 'POST', body: JSON.stringify({
        gizmo_id: null, requested_default_model: null, conversation_id: null, timezone_offset_min: 0 }) });
      const block = (init.blocked_features ?? []).find((feature) => feature.name === 'send');
      return { blocked: Boolean(block), feature: block ? block.name : null,
        resetsAt: block && block.resets_after ? Date.parse(block.resets_after) : null };
    }`, {});
  return parsed(result, sendBlock);
}

/** Archives one conversation in ChatGPT. The conversation and its record stay. */
export async function archiveConversation(conversation: string): Promise<Read<boolean>> {
  const result = await inPage(
    `async (call, a) => {
      await call('conversation/' + a.c, { method: 'PATCH', body: JSON.stringify({ is_archived: true }) });
      return true;
    }`, { c: conversation });
  return parsed(result, z.boolean());
}
