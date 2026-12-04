import { randomUUID } from "node:crypto";
import { z } from "zod";
import { startChatGPTBackendRequest, type ChatGPTBackendRequest } from "../chatgpt-backend.js";
import type { ChatGPTRequestPriority } from "../chatgpt-request-pacer.js";
import { CdpConnection, CdpPage, type Json, type JsonObject } from "./cdp.js";
import {
  backendRead, conversationFactsFrom, firstUserMessageFrom, hasChatClaim, streamStatusFrom, turnFactsFrom,
  type Read, type ConversationFacts, type StreamStatus, type TurnFacts,
} from "./records.js";
import { holdTab, releaseTab } from "./tabs.js";

export {
  retryTime, WAIT_WITHOUT_RETRY_AFTER_MS, turnFactsFrom,
  type Read, type ConversationFacts, type StreamStatus, type TurnFacts,
} from "./records.js";
export { historyReadsBlockedUntil, holdHistoryReads, LIMIT_HEADER } from "../chatgpt-backend.js";

const READER_URL = "https://chatgpt.com/robots.txt";
const READER_IDLE_MS = 120_000;
const READ_WAIT_MS = 45_000;

let reader: { connection: CdpConnection; page: CdpPage; idle: NodeJS.Timeout | null } | null = null;
let opening: Promise<Read<CdpPage>> | null = null;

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
  init: Partial<Pick<ChatGPTBackendRequest, "method" | "body" | "priority">> = {},
): Promise<Read<T>> {
  try {
    const response = await startChatGPTBackendRequest({
      id: randomUUID(), path: `/backend-api/${path}`, method: "GET", ...init, source: "scheduled_reader",
    });
    return backendRead(response, convert);
  } catch (error) {
    return { ok: false, kind: "page_error", message: error instanceof Error ? error.message : String(error) };
  }
}

function parsed<T>(result: Read<Json>, schema: z.ZodType<T>): Read<T> {
  return result.ok ? { ok: true, value: schema.parse(result.value) } : result;
}

export async function messageExists(conversation: string, messageId: string): Promise<Read<boolean>> {
  return appRead(`conversation/${conversation}/messages/${messageId}/existence`, (body) =>
    z.object({ status: z.enum(["present", "absent"]) }).parse(body).status === "present");
}

export async function streamStatus(conversation: string, priority: ChatGPTRequestPriority = "foreground"): Promise<Read<StreamStatus>> {
  return appRead(`conversation/${conversation}/stream_status`, streamStatusFrom, { priority });
}

export async function conversationFacts(conversations: string[], priority: ChatGPTRequestPriority = "foreground"): Promise<Read<ConversationFacts[]>> {
  return appRead("conversations/batch", conversationFactsFrom, {
    method: "POST", body: { conversation_ids: conversations, include_full_history: false }, priority,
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

export async function firstUserMessage(conversation: string): Promise<Read<{ id: string; digest: string; length: number } | null>> {
  return appRead(`conversation/${conversation}`, firstUserMessageFrom);
}

export function chatClaim(conversation: string, claim: string): Promise<Read<boolean>> {
  return appRead(`conversation/${conversation}`, body => hasChatClaim(body, conversation, claim));
}

export async function turnFactsOf(conversation: string, messageIds: string[]): Promise<Read<Record<string, TurnFacts | null>>> {
  return appRead(`conversation/${conversation}`, (body) => turnFactsFrom(body, messageIds));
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
