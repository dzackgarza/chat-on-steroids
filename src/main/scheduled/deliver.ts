import { z } from "zod";
import { getConfig } from "../config.js";
import { tryDirectTemporarySend } from "./direct.js";
import { CdpConnection, CdpPage, type CdpEvent, type Json, type JsonObject } from "./cdp.js";
import { composerDecoded, messageDigest } from "./composer.js";
import { conversationsSince, LIMIT_HEADER, messageExists, retryTime } from "./reader.js";
import { createReplyReader, createTemporaryReplyReader, type ReplyState } from "./reply.js";
import { requestMatchesPower, type EvidenceSource, type Power, type Target, type WaitReason } from "./states.js";
import { bridgeCommandTabs, holdTab, releaseTab, scheduledTabTargets } from "./tabs.js";

export interface TryInput {
  target: Target;
  temporary?: boolean;
  temporaryParent?: string;
  conversation: string | null;
  text: string;
  power: Power;
  requiredModel: string | null;
  stopBeforeText: boolean;
  lostTurnMs: number | null;
  keepPage: string | null;
  stage: (name: string, facts: JsonObject) => Promise<void>;
  accepted: (sent: SentFacts) => Promise<void>;
  temporaryFinished?: (reply: Pick<ReplyState, "finalText" | "finalMessage" | "events">) => Promise<void>;
}

export interface SentFacts {
  conversation: string;
  messageId: string;
  model: string;
  effort: string | null;
  acceptedAt: number;
  facts: JsonObject;
}

export type TryOutcome =
  | { kind: "sent"; reply: ReplyState }
  | { kind: "temporary_finished" }
  | { kind: "ready"; facts: JsonObject }
  | { kind: "waiting"; reason: WaitReason; source: EvidenceSource; facts: JsonObject }
  | { kind: "rejected"; code: string; facts: JsonObject }
  | { kind: "unresolved"; messageId: string | null; conversation: string | null; controlUsedAt: number; facts: JsonObject };

const INIT_URL = /^https:\/\/chatgpt\.com\/backend-api\/conversation\/init(?:\?.*)?$/;
const SENTINEL_URL = /^https:\/\/chatgpt\.com\/backend-api\/sentinel\/[^?]*/;
const HISTORY_URL = /^https:\/\/chatgpt\.com\/backend-api\/conversations?\/([0-9a-f]{8}-[0-9a-f-]{27})(?:\?.*)?$/;
const CONVERSATION_ROUTE = /^https:\/\/chatgpt\.com\/c\/([0-9a-f]{8}-[0-9a-f-]{27})(?:[/?#].*)?$/;
const TOO_LONG_CODES = new Set(["conversation_too_large", "conversation_length_exceeds_limit"]);

const DOCUMENT_WAIT_MS = 45_000;
const PROMPT_BOX_WAIT_MS = 150_000;
const SEND_CONTROL_WAIT_MS = 20_000;
const REQUEST_WAIT_MS = 30_000;
const RESPONSE_WAIT_MS = 60_000;
const ROUTE_WAIT_MS = 30_000;
const RECORD_WAIT_MS = 20_000;
const REUSED_READY_WAIT_MS = 30_000;
const FIRST_REPLY_WAIT_MS = 30_000;
const HISTORY_WAIT_MS = 60_000;

const sendBody = z.object({
  model: z.string(),
  thinking_effort: z.string().nullish(),
  conversation_id: z.string().nullish(),
  history_and_training_disabled: z.boolean().optional(),
  temporary_chat_requests_personalization: z.boolean().optional(),
  parent_message_id: z.string().nullish(),
  messages: z.array(z.object({
    id: z.string(),
    content: z.object({ parts: z.array(z.json()).optional() }).passthrough(),
  }).passthrough()).min(1),
}).passthrough();

interface SendRequest {
  networkId: string;
  messageId: string;
  model: string;
  effort: string | null;
  temporary: boolean;
  personalized: boolean;
  conversation: string | null;
  parent: string | null;
  textLength: number;
  textDigest: string;
}

interface Wire {
  document: { status: number; challenge: string | null; url: string } | null;
  documents: Array<{ status: number; challenge: string | null; url: string }>;
  sentinel: JsonObject[];
  request: SendRequest | null;
  stopped: { why: "text" | "setting" | "conversation" | "unreadable" | "sentinel" | "temporary"; facts: JsonObject } | null;
  response: { status: number; mime: string } | null;
  responseBody: string | null;
  streamEnded: boolean;
  streamBuffering: boolean;
  reply: () => ReplyState;
  history: { status: number; body: string | null; limits: Record<string, string> } | null;
  failed: string | null;
  route: string;
  limits: { blocked: boolean; resetsAt: number | null } | null;
  gone: string | null;
}

const CHALLENGE_WAIT_MS = 45_000;
const SENTINEL_TOKEN_LIMIT = 16_000;
const CLEAR_SITE_STORAGE = `(async () => {
  const report = { localKeys: Object.keys(localStorage).length };
  localStorage.clear();
  sessionStorage.clear();
  const databases = await indexedDB.databases();
  report.databases = databases.length;
  await Promise.all(databases.map((database) => new Promise((resolve) => {
    const removal = indexedDB.deleteDatabase(database.name);
    removal.onsuccess = removal.onerror = removal.onblocked = () => resolve(null);
  })));
  return report;
})()`;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Awaitable<T> = T | Promise<T>;

async function until<T>(
  read: () => Awaitable<T | null | undefined | false>, timeoutMs: number, gone: () => boolean,
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (gone() || Date.now() >= deadline) return null;
    await sleep(200);
  }
}

function parseJson(text: string): Json | undefined {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
}

function object(value: Json | undefined): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function header(headers: JsonObject, name: string): string | null {
  for (const [key, value] of Object.entries(headers))
    if (key.toLowerCase() === name && typeof value === "string") return value;
  return null;
}

function textDifference(expected: string, decoded: string, sent: string): JsonObject {
  let at = 0;
  while (at < expected.length && at < decoded.length && expected[at] === decoded[at]) at++;
  return {
    expectedLength: expected.length, decodedLength: decoded.length, firstDifferenceAt: at,
    expectedThere: expected.slice(Math.max(0, at - 40), at + 40), decodedThere: decoded.slice(Math.max(0, at - 40), at + 40),
    sent,
  };
}

function jsonShape(value: Json | undefined, depth = 0): Json {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return `string(${value.length})`;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return `array(${value.length})`;
  if (depth >= 2) return `object(${Object.keys(value).length})`;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, jsonShape(entry, depth + 1)]));
}

function headerSizes(headers: Record<string, Json>): JsonObject {
  const sizes = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), name.length + String(value).length + 4] as const);
  return {
    count: sizes.length, bytes: sizes.reduce((sum, [, size]) => sum + size, 0),
    largest: Object.fromEntries([...sizes].sort((a, b) => b[1] - a[1]).slice(0, 6)),
  };
}

function watch(page: CdpPage, input: TryInput): { wire: Wire; stop: () => void; sentHeaders: Map<string, JsonObject> } {
  const reader = input.temporary ? createTemporaryReplyReader(Date.now) : createReplyReader(Date.now);
  let buffered: Buffer[] | null = null;
  const sentHeaders = new Map<string, JsonObject>();
  const sentinelRequests = new Map<string, string>();
  const wire: Wire = {
    document: null, documents: [], sentinel: [], request: null, stopped: null, response: null, responseBody: null,
    streamEnded: false, streamBuffering: false, reply: reader.state, history: null, failed: null, route: "", limits: null, gone: null,
  };
  let initRequest: string | null = null;
  let historyRequest: string | null = null;

  const paused = async (event: CdpEvent): Promise<void> => {
    const fetchId = String(event.params["requestId"]);
    const request = object(event.params["request"]);
    let raw = typeof request["postData"] === "string" ? request["postData"] : null;
    if (raw === null && typeof event.params["networkId"] === "string") {
      const body = await page.send("Network.getRequestPostData", { requestId: event.params["networkId"] });
      if (body.ok && typeof body.result["postData"] === "string") raw = body.result["postData"];
    }
    let body: z.infer<typeof sendBody> | null = null;
    if (raw !== null) {
      const parsed = sendBody.safeParse(parseJson(raw));
      if (parsed.success) body = parsed.data;
    }
    if (body === null) {
      wire.stopped = { why: "unreadable", facts: { bodyChars: raw?.length ?? null } };
      await page.send("Fetch.failRequest", { requestId: fetchId, errorReason: "BlockedByClient" });
      return;
    }
    const first = body.messages[0]!;
    const text = (first.content.parts ?? []).filter((part): part is string => typeof part === "string").join("");
    const decoded = composerDecoded(text);
    const sent: SendRequest = {
      networkId: String(event.params["networkId"] ?? ""),
      messageId: first.id,
      model: body.model,
      effort: body.thinking_effort ?? null,
      temporary: body.history_and_training_disabled === true,
      personalized: body.temporary_chat_requests_personalization === true,
      conversation: body.conversation_id ?? null,
      parent: body.parent_message_id ?? null,
      textLength: text.length,
      textDigest: messageDigest(decoded),
    };
    const facts: JsonObject = {
      model: sent.model, effort: sent.effort, conversation: sent.conversation, parent: sent.parent,
      history_and_training_disabled: sent.temporary, temporary_chat_requests_personalization: sent.personalized,
      textLength: sent.textLength, textDigest: sent.textDigest,
    };
    const turnstile = String(Object.entries(request["headers"] && typeof request["headers"] === "object" ? request["headers"] as Record<string, Json> : {})
      .find(([name]) => name.toLowerCase() === "openai-sentinel-turnstile-token")?.[1] ?? "");
    facts["turnstileChars"] = turnstile.length;
    const why =
      turnstile.length > SENTINEL_TOKEN_LIMIT ? "sentinel" :
      input.temporary && (!sent.temporary || !sent.personalized) ? "temporary" :
      sent.textDigest !== messageDigest(input.text) ? "text" :
      !requestMatchesPower(input.power, sent) ||
        (input.requiredModel !== null && sent.model !== input.requiredModel) ? "setting" :
      input.target === "same_chat" && (sent.conversation !== input.conversation ||
        sent.parent === null || sent.parent === "client-created-root") ? "conversation" :
      null;
    if (why === "text") facts["difference"] = textDifference(input.text.trimEnd(), decoded.trimEnd(), text);
    if (why !== null) {
      wire.stopped = { why, facts };
      await page.send("Fetch.failRequest", { requestId: fetchId, errorReason: "BlockedByClient" });
      return;
    }
    if (input.temporary) await input.stage("temporary_request_verified", {
      messageId: sent.messageId, model: sent.model, effort: sent.effort,
      history_and_training_disabled: sent.temporary, temporary_chat_requests_personalization: sent.personalized,
    });
    wire.request = sent;
    await page.send("Fetch.continueRequest", { requestId: fetchId });
  };

  const stop = page.subscribe((event) => {
    switch (event.method) {
      case "Connection.closed":
        wire.gone ??= String(event.params["reason"] ?? "the connection to the browser closed");
        return;
      case "Inspector.detached":
      case "Inspector.targetCrashed":
        wire.gone ??= `${event.method}: ${String(event.params["reason"] ?? "the page is gone")}`;
        return;
      case "Fetch.requestPaused":
        void paused(event);
        return;
      case "Network.requestWillBeSentExtraInfo":
        sentHeaders.set(String(event.params["requestId"]), headerSizes(object(event.params["headers"])));
        return;
      case "Network.requestWillBeSent": {
        const url = String(object(event.params["request"])["url"] ?? "");
        if (INIT_URL.test(url)) initRequest = String(event.params["requestId"]);
        const sentinel = SENTINEL_URL.exec(url);
        if (sentinel) sentinelRequests.set(String(event.params["requestId"]), sentinel[0].replace("https://chatgpt.com/backend-api/", ""));
        return;
      }
      case "Network.responseReceived": {
        const response = object(event.params["response"]);
        const url = String(response["url"] ?? "");
        if (event.params["type"] === "Document" && url.startsWith("https://")) {
          const seen = { status: Number(response["status"]), challenge: header(object(response["headers"]), "cf-mitigated"), url };
          wire.document ??= seen;
          if (url.startsWith("https://chatgpt.com/")) wire.documents.push(seen);
        }
        if (wire.request && event.params["requestId"] === wire.request.networkId) {
          wire.response = { status: Number(response["status"]), mime: String(response["mimeType"] ?? "") };
          if (wire.response.status === 200) {
            buffered = [];
            wire.streamBuffering = true;
            void page.send("Network.streamResourceContent", { requestId: wire.request.networkId }).then((answer) => {
              if (answer.ok && typeof answer.result["bufferedData"] === "string")
                reader.feed(Buffer.from(answer.result["bufferedData"], "base64"));
              for (const chunk of buffered ?? []) reader.feed(chunk);
              buffered = null;
              wire.streamBuffering = false;
            });
          }
        }
        if (input.target === "same_chat" && HISTORY_URL.exec(url)?.[1] === input.conversation &&
            (wire.history === null || wire.history.status >= 400)) {
          const limits: Record<string, string> = {};
          for (const [name, value] of Object.entries(object(response["headers"])))
            if (LIMIT_HEADER.test(name) && typeof value === "string") limits[name.toLowerCase()] = value;
          historyRequest = String(event.params["requestId"]);
          wire.history = { status: Number(response["status"]), body: null, limits };
        }
        return;
      }
      case "Network.dataReceived":
        if (wire.request && event.params["requestId"] === wire.request.networkId && typeof event.params["data"] === "string") {
          const chunk = Buffer.from(event.params["data"], "base64");
          if (buffered !== null) buffered.push(chunk);
          else reader.feed(chunk);
        }
        return;
      case "Network.loadingFinished": {
        const id = String(event.params["requestId"]);
        const sentinelPath = sentinelRequests.get(id);
        if (sentinelPath !== undefined)
          void page.send("Network.getResponseBody", { requestId: id }).then((body) => {
            const text = body.ok && typeof body.result["body"] === "string" ? body.result["body"] : "";
            wire.sentinel = [...wire.sentinel, { path: sentinelPath, chars: text.length, shape: jsonShape(parseJson(text)) }].slice(-6);
          });
        if (id === initRequest) {
          void page.send("Network.getResponseBody", { requestId: id }).then((body) => {
            if (!body.ok || typeof body.result["body"] !== "string") return;
            const init = z.object({
              blocked_features: z.array(z.object({ name: z.string(), resets_after: z.string().nullish() })).default([]),
            }).safeParse(parseJson(body.result["body"]));
            if (!init.success) return;
            const block = init.data.blocked_features.find((feature) => feature.name === "send");
            wire.limits = { blocked: Boolean(block), resetsAt: block?.resets_after ? Date.parse(block.resets_after) : null };
          });
        }
        if (wire.request && id === wire.request.networkId) {
          void page.send("Network.getResponseBody", { requestId: id }).then((body) => {
            if (body.ok && typeof body.result["body"] === "string") wire.responseBody = body.result["body"].slice(0, 20_000);
            wire.streamEnded = true;
          });
        }
        if (id === historyRequest && wire.history && wire.history.status >= 400) {
          const history = wire.history;
          void page.send("Network.getResponseBody", { requestId: id }).then((body) => {
            if (body.ok && typeof body.result["body"] === "string") history.body = body.result["body"].slice(0, 2_000);
          });
        }
        return;
      }
      case "Network.loadingFailed":
        if (wire.request && event.params["requestId"] === wire.request.networkId)
          wire.failed = String(event.params["errorText"] ?? "the request failed");
        return;
      case "Page.frameNavigated": {
        const frame = object(event.params["frame"]);
        if (frame["parentId"] === undefined) wire.route = String(frame["url"] ?? wire.route);
        return;
      }
      case "Page.navigatedWithinDocument":
        wire.route = String(event.params["url"] ?? wire.route);
        return;
      default:
        return;
    }
  });
  return { wire, stop, sentHeaders };
}

const promptBox = z.object({ ready: z.boolean(), chars: z.number().optional() });
const powerResult = z.object({
  ok: z.boolean(), why: z.string().optional(), seen: z.array(z.string()).default([]), shown: z.string().nullish(),
});
const control = z.object({
  present: z.boolean(), enabled: z.boolean().optional(), visible: z.boolean().optional(),
  x: z.number().optional(), y: z.number().optional(),
});

function streamErrorCode(body: string | null): string | null {
  return body === null ? null : /"error_code"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? null;
}

function responseCode(body: string | null): string | null {
  if (body === null) return null;
  const parsed = z.object({
    detail: z.union([z.string(), z.object({ code: z.string().nullish(), message: z.string().nullish() }).passthrough()]).optional(),
    code: z.string().optional(),
  }).passthrough().safeParse(parseJson(body));
  if (!parsed.success) return null;
  if (typeof parsed.data.detail === "object" && parsed.data.detail?.code) return parsed.data.detail.code;
  return parsed.data.code ?? null;
}

interface KeptPage { connection: CdpConnection; page: CdpPage; conversation: string }
const keptPages = new Map<string, KeptPage>();

async function adoptedKeptPage(key: string, conversation: string): Promise<KeptPage | null> {
  const known = keptPages.get(key);
  if (known) return known;
  const connected = await CdpConnection.open();
  if (!connected.ok) return null;
  const listed = await connected.connection.send("Target.getTargets");
  const infos = listed.ok && Array.isArray(listed.result["targetInfos"]) ? listed.result["targetInfos"] : [];
  const held = new Set(scheduledTabTargets());
  const route = new RegExp(`^https://chatgpt\\.com/c/${conversation}(?:[?#]|$)`);
  const found = infos.map(object).find((info) =>
    info["type"] === "page" && typeof info["url"] === "string" && route.test(info["url"]) && !held.has(String(info["targetId"])));
  if (found === undefined) {
    connected.connection.close();
    return null;
  }
  const attached = await CdpPage.attach(connected.connection, String(found["targetId"]));
  if (!attached.ok) {
    connected.connection.close();
    return null;
  }
  const kept = { connection: connected.connection, page: attached.page, conversation };
  keptPages.set(key, kept);
  holdTab(attached.page.targetId, "kept");
  return kept;
}

export async function releaseKeptPage(key: string): Promise<void> {
  const kept = keptPages.get(key);
  if (!kept) return;
  keptPages.delete(key);
  releaseTab(kept.page.targetId);
  await kept.page.close();
  kept.connection.close();
}

export type KeptStop = { kind: "no_page" | "no_control"; facts: JsonObject } | { kind: "clicked"; at: number };

export async function clickStopInKeptPage(key: string, conversation: string): Promise<KeptStop> {
  const kept = await adoptedKeptPage(key, conversation);
  if (!kept || kept.conversation !== conversation)
    return { kind: "no_page", facts: { keptConversation: kept?.conversation ?? null, keptPages: keptPages.size } };
  const world = await kept.page.selectorWorld();
  if (world === null) return { kind: "no_control", facts: { step: "the kept page has no selector library" } };
  const read = await kept.page.evaluateWithSelectors(world, "CLF_DOM.stopControl()");
  const shown = read.ok ? control.safeParse(read.value) : null;
  if (!shown?.success || !shown.data.present || !shown.data.enabled || !shown.data.visible || shown.data.x === undefined || shown.data.y === undefined)
    return { kind: "no_control", facts: { step: "the kept page shows no stop control", read: read.ok ? read.value : read.kind } };
  await kept.page.send("Page.bringToFront");
  const at = Date.now();
  for (const type of ["mousePressed", "mouseReleased"])
    await kept.page.send("Input.dispatchMouseEvent", { type, x: shown.data.x, y: shown.data.y, button: "left", clickCount: 1 });
  return { kind: "clicked", at };
}

export function hasKeptPage(key: string, conversation: string | null): boolean {
  return conversation !== null && keptPages.get(key)?.conversation === conversation;
}

export function keptPageTargets(): string[] {
  return [...keptPages.values()].map((kept) => kept.page.targetId);
}

async function reusablePage(input: TryInput): Promise<KeptPage | null> {
  if (input.keepPage === null) return null;
  const kept = input.target === "same_chat" && input.conversation !== null
    ? await adoptedKeptPage(input.keepPage, input.conversation) : keptPages.get(input.keepPage);
  if (!kept) return null;
  const alive = kept.conversation === input.conversation && input.target === "same_chat"
    ? await kept.page.evaluate("location.pathname") : null;
  if (alive !== null && alive.ok && alive.value === `/c/${kept.conversation}`) return kept;
  await releaseKeptPage(input.keepPage);
  return null;
}

const DRAFT_SAVE_MS = 2_000;
const DOT_LEAVE_MS = 1_500;
const DOT_PAGE = "location.pathname.startsWith('/dots/')";
const NEW_CHAT = "[...document.querySelectorAll('button, a')].find((control) => control.innerText.trim() === 'New chat')?.click()";

export async function trySend(input: TryInput): Promise<TryOutcome> {
  const directChrome = process.env["COS_BROWSER_CHAT_CHROME"] ?? getConfig().browserChat?.chrome;
  if (input.temporaryParent !== undefined && !directChrome) return { kind: "waiting", reason: "unknown_state", source: "app_state", facts: { why: "Direct Temporary Chat continuation requires its configured browser" } };
  if (input.temporary && (input.target === "new_chat" || input.temporaryParent !== undefined) && directChrome)
    return tryDirectTemporarySend(input, directChrome, (process.env["COS_BROWSER_CHAT_CHROME_FLAGS"] ?? "").split(" ").filter(Boolean));
  const commandTabs = bridgeCommandTabs();
  if (commandTabs > 0)
    return { kind: "waiting", reason: "bridge_command_in_progress", source: "app_state", facts: { bridgeCommandTabs: commandTabs } };
  const reused = await reusablePage(input);
  let connection: CdpConnection;
  let page: CdpPage;
  if (reused !== null) {
    keptPages.delete(input.keepPage!);
    connection = reused.connection;
    page = reused.page;
    holdTab(page.targetId, "run");
  } else {
    const connected = await CdpConnection.open();
    if (!connected.ok) return { kind: "waiting", reason: "browser_not_reachable", source: "browser", facts: { message: connected.message } };
    connection = connected.connection;
    const made = await CdpPage.open(connection);
    if (!made.ok) {
      connection.close();
      return { kind: "waiting", reason: "browser_not_reachable", source: "browser", facts: { step: made.kind, message: made.message } };
    }
    page = made.page;
    holdTab(page.targetId, "run");
    await input.stage("tab_opened", { targetId: page.targetId });
  }
  const { wire, stop, sentHeaders } = watch(page, input);
  const gone = (): boolean => wire.gone !== null;
  let world: number | null = null;
  let controlUsedAt: number | null = null;
  let closed = false;
  let selectorError: string | null = null;

  const pageFacts = async (): Promise<JsonObject> => {
    const read = gone() ? null : await page.evaluate("({ title: document.title, url: location.href, readyState: document.readyState })");
    return {
      ...(read && read.ok ? object(read.value) : { pageRead: read ? read.kind : "page gone" }),
      document: wire.document, route: wire.route, limits: wire.limits, gone: wire.gone, selectorError,
    };
  };
  const withSelectors = async (expression: string): Promise<Json | null> => {
    if (world === null) return null;
    const result = await page.evaluateWithSelectors(world, expression);
    if (result.ok) return result.value;
    selectorError = `${result.kind}: ${result.message}`.slice(0, 300);
    if (result.kind === "no_answer" || result.kind === "page_gone") wire.gone ??= `${result.kind}: ${result.message}`;
    return null;
  };
  const withdrawDraft = async (): Promise<void> => {
    if (gone() || world === null) return;
    const cleared = await withSelectors("(() => { const box = " + DOT_PAGE + " ? null : CLF_DOM.composer(); if (box && (box.textContent || '').trim() !== '') { CLF_DOM.clearComposer(); return true; } return false; })()");
    if (cleared === true) await sleep(DRAFT_SAVE_MS);
  };
  const closePage = async (): Promise<void> => {
    const closedPage = await page.close();
    if (!closedPage.ok) await input.stage("tab_not_closed", { targetId: page.targetId, message: closedPage.message });
  };
  const finish = async (outcome: TryOutcome): Promise<TryOutcome> => {
    if (outcome.kind !== "sent" && outcome.kind !== "unresolved") await withdrawDraft();
    stop();
    closed = true;
    const route = CONVERSATION_ROUTE.exec(wire.route)?.[1] ?? input.conversation;
    if (outcome.kind === "sent" && input.keepPage !== null && !gone() && route !== null) {
      keptPages.set(input.keepPage, { connection, page, conversation: route });
      holdTab(page.targetId, "kept");
      return outcome;
    }
    releaseTab(page.targetId);
    await closePage();
    connection.close();
    return outcome;
  };
  const waiting = async (reason: WaitReason, facts: JsonObject, source: EvidenceSource = "browser"): Promise<TryOutcome> => {
    const lost = gone() && controlUsedAt === null;
    return finish({
      kind: "waiting", reason: lost ? "page_lost" : reason, source: lost ? "browser" : source,
      facts: { ...facts, ...(lost ? { stepReason: reason } : {}), page: await pageFacts() },
    });
  };

  try {
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    const gate = await page.send("Fetch.enable", {
      patterns: [{ urlPattern: "*://chatgpt.com/backend-api/f/conversation", requestStage: "Request" }],
    });
    if (!gate.ok) return await waiting("browser_not_reachable", { step: "Fetch.enable", message: gate.message });
    if (reused === null) {
      const url = input.target === "same_chat" ? `https://chatgpt.com/c/${input.conversation}` : input.temporary ? "https://chatgpt.com/?temporary-chat=true" : "https://chatgpt.com/";
      const navigated = await page.send("Page.navigate", { url });
      if (!navigated.ok) return await waiting("browser_not_reachable", { step: "Page.navigate", message: navigated.message });
      await input.stage("page_navigated", { url });

      let document = await until(() => wire.document, DOCUMENT_WAIT_MS, gone);
      if (!document) return await waiting(gone() ? "browser_not_reachable" : "unknown_state", { step: "no answer to the page request" });
      if (document.challenge !== null || document.status === 403) {
        const challenge = document;
        await input.stage("challenge_shown", { status: challenge.status, challenge: challenge.challenge });
        const after = wire.documents.length;
        document = await until(() => wire.documents.slice(after).find((seen) => seen.status === 200 && seen.challenge === null) ?? null,
          CHALLENGE_WAIT_MS, gone);
        if (!document)
          return await waiting("verification_page", {
            status: challenge.status, challenge: challenge.challenge, waitedMs: CHALLENGE_WAIT_MS, later: wire.documents.slice(after),
          });
        await input.stage("challenge_passed", { status: document.status });
      }
      if (document.status !== 200 || !document.url.startsWith("https://chatgpt.com/"))
        return await waiting("unknown_state", { step: "page request", status: document.status, url: document.url });
    } else {
      wire.route = `https://chatgpt.com/c/${reused.conversation}`;
      await input.stage("page_reused", { conversation: reused.conversation });
      world = await page.selectorWorld();
      const settled = await until(async () => (await withSelectors("CLF_DOM.composerSubmitReady(false)")) === true, REUSED_READY_WAIT_MS, gone);
      if (!settled) return await waiting("prompt_box_not_ready", { step: "the kept page did not become ready for a message", generating: await withSelectors("CLF_DOM.generating()") });
    }

    const onDot = async (): Promise<boolean> => (await withSelectors(DOT_PAGE)) === true;
    const dotShown = (): Promise<TryOutcome> => waiting("prompt_box_not_ready", { step: "the page shows a Dot in place of the chat" });
    const ready = await until(async () => {
      world ??= await page.selectorWorld();
      if (await onDot()) {
        if (input.target === "new_chat" && !input.temporary) await withSelectors(`(() => { ${NEW_CHAT}; return true; })()`);
        world = null;
        await sleep(DOT_LEAVE_MS);
        return null;
      }
      const read = promptBox.safeParse(await withSelectors(
        "(() => { const box = " + DOT_PAGE + " ? null : CLF_DOM.composer(); return box ? { ready: true, chars: (box.textContent || '').trim().length } : { ready: false }; })()"));
      return read.success && read.data.ready ? read.data : null;
    }, PROMPT_BOX_WAIT_MS, gone);
    if (!ready) {
      const facts = await pageFacts();
      if (wire.limits?.blocked) return await finish({ kind: "waiting", reason: "usage_limit", source: "send_request", facts: { resetsAt: wire.limits.resetsAt, page: facts } });
      const challenged = typeof facts["title"] === "string" && /^just a moment/i.test(facts["title"]);
      return await finish({ kind: "waiting", reason: challenged ? "verification_page" : gone() ? "browser_not_reachable" : "prompt_box_not_ready", source: "browser", facts: { selectorLibrary: world !== null, page: facts } });
    }
    await input.stage("prompt_box_ready", {});
    if (input.temporary) {
      const choice = await withSelectors(`(async () => {
        const visible = e => e.getClientRects().length > 0;
        const button = () => [...document.querySelectorAll('button[aria-haspopup="menu"]')].find(e => visible(e) && ['Personalized','Unpersonalized'].includes(e.innerText.trim()));
        let selected = button();
        if (selected?.innerText.trim() === 'Unpersonalized') {
          selected.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, button:0, pointerType:'mouse'}));
          await new Promise(r => setTimeout(r, 250));
          const item = [...document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],[role="option"]')].find(e => visible(e) && e.innerText.trim().startsWith('Personalized'));
          if (item) { item.click(); await new Promise(r => setTimeout(r, 250)); }
          selected = button();
        }
        return {selected: selected?.innerText.trim() ?? null, temporary: new URL(location.href).searchParams.get('temporary-chat') === 'true'};
      })()`);
      const mode = object(choice ?? undefined);
      if (mode["selected"] !== "Personalized" || mode["temporary"] !== true)
        return await waiting("temporary_chat_unavailable", { step: "Personalized Temporary Chat not available", choice: mode });
      await input.stage("temporary_chat_selected", mode);
    }
    if (wire.limits?.blocked) return await waiting("usage_limit", { resetsAt: wire.limits.resetsAt }, "send_request");
    if ((ready.chars ?? 0) > 0) {
      const draft = await withSelectors("(() => { const text = CLF_DOM.composer()?.textContent || ''; return { start: text.slice(0, 160) }; })()");
      const cleared = await withSelectors(`${DOT_PAGE} ? false : CLF_DOM.clearComposer()`);
      await input.stage("stuck_draft_overwritten", { chars: ready.chars ?? 0, cleared: cleared === true, draft });
    }

    if (input.target === "same_chat" && reused === null) {
      const history = await until(() => wire.history, HISTORY_WAIT_MS, gone);
      if (history !== null && history.status >= 400) {
        await until(() => history.body, 3_000, gone);
        const code = responseCode(history.body);
        const facts: JsonObject = { step: "ChatGPT refused the page's read of the conversation", status: history.status, code, body: history.body };
        if (code !== null && TOO_LONG_CODES.has(code)) return await finish({ kind: "rejected", code, facts });
        if (history.status === 429)
          return await waiting("history_rate_limited",
            { ...facts, limits: history.limits, retryAt: retryTime(history.limits, Date.now()) }, "chatgpt_records");
        return await waiting("unknown_state", facts, "chatgpt_records");
      }
    }
    await page.send("Page.bringToFront");
    if (await onDot()) return await dotShown();
    const power = powerResult.safeParse(await withSelectors(`CLF_DOM.setPower(${JSON.stringify(input.power)})`));
    if (!power.success || !power.data.ok) {
      const opened = power.success && power.data.seen.length > 0;
      return await waiting(opened ? "setting_not_offered" : "power_control_not_ready",
        { asked: input.power, result: power.success ? power.data : null });
    }
    await input.stage("setting_selected", { power: input.power, shown: power.data.shown ?? null });
    if (input.stopBeforeText) return await finish({ kind: "ready", facts: { seen: power.data.seen, shown: power.data.shown ?? null } });

    const insert = `${DOT_PAGE} ? false : CLF_DOM.insertPrompt(${JSON.stringify(input.text)})`;
    let inserted = await withSelectors(insert);
    let debug = inserted === true ? null : await withSelectors("CLF_DOM.insertPromptDebug()");
    if (inserted !== true && reused !== null && !gone()) {
      await sleep(2_000);
      await withSelectors("(() => { const box = CLF_DOM.composer(); if (box) box.focus(); return true; })()");
      inserted = await withSelectors(insert);
      if (inserted !== true) debug = { first: debug, second: await withSelectors("CLF_DOM.insertPromptDebug()") };
    }
    if (await onDot()) return await dotShown();
    if (inserted !== true) return await waiting("unknown_state", { step: "the prompt box refused the text", result: inserted, debug });
    await input.stage("typed", { chars: input.text.length });

    const sendReady = async () => {
      const read = control.safeParse(await withSelectors(`${DOT_PAGE} ? { present: false } : CLF_DOM.sendControl()`));
      return read.success && read.data.present && read.data.enabled && read.data.visible ? read.data : null;
    };
    let send = await until(sendReady, SEND_CONTROL_WAIT_MS, gone);
    if (!send && input.lostTurnMs !== null && (await withSelectors("CLF_DOM.generating()")) === true) {
      await input.stage("page_ends_lost_turn", { waitsMs: input.lostTurnMs });
      send = await until(sendReady, input.lostTurnMs, gone);
      await input.stage(send ? "lost_turn_ended" : "lost_turn_not_ended", {});
    }
    if (!send || send.x === undefined || send.y === undefined) {
      const shown = control.safeParse(await withSelectors("CLF_DOM.sendControl()"));
      return await waiting(wire.limits?.blocked ? "usage_limit" : "unknown_state", {
        step: "the send control did not become ready", resetsAt: wire.limits?.resetsAt ?? null,
        sendControl: shown.success ? shown.data : null, generating: await withSelectors("CLF_DOM.generating()"),
      });
    }

    await page.send("Page.bringToFront");
    if (await onDot()) return await dotShown();
    controlUsedAt = Date.now();
    if (input.temporary) await input.stage("send_control_used", { at: controlUsedAt });
    for (const type of ["mousePressed", "mouseReleased"])
      await page.send("Input.dispatchMouseEvent", { type, x: send.x, y: send.y, button: "left", clickCount: 1 });
    if (!input.temporary) await input.stage("send_control_used", { at: controlUsedAt });

    const started = await until(() => wire.request ?? wire.stopped, REQUEST_WAIT_MS, gone);
    if (wire.stopped) {
      const { why, facts } = wire.stopped;
      if (why === "sentinel") {
        const cleared = await page.evaluate(CLEAR_SITE_STORAGE);
        return await waiting("oversized_sentinel_token", {
          step: "the app stopped the send request: its sentinel token was oversized; the page's chatgpt.com storage was cleared",
          request: facts, cleared: cleared.ok ? cleared.value : { failed: cleared.kind },
        }, "send_request");
      }
      return await waiting(why === "setting" ? "wrong_setting_in_request" : why === "text" ? "different_text_in_request" : why === "temporary" ? "temporary_chat_unavailable" : "unknown_state", {
        step: `the app stopped the send request: ${why}`, request: facts,
        ...(why === "temporary" ? {
          history_and_training_disabled: facts["history_and_training_disabled"] ?? null,
          temporary_chat_requests_personalization: facts["temporary_chat_requests_personalization"] ?? null,
        } : {}),
        asked: { power: input.power, model: input.requiredModel, conversation: input.conversation, textDigest: messageDigest(input.text), textLength: input.text.length },
      }, "send_request");
    }
    if (!started || !wire.request) {
      if (gone()) return await finish({ kind: "unresolved", messageId: null, conversation: input.conversation, controlUsedAt, facts: { step: "the page was lost after the send control was used", gone: wire.gone } });
      return await waiting("no_send_request", { waitedMs: REQUEST_WAIT_MS });
    }
    const request = wire.request;
    await input.stage("request_sent", { messageId: request.messageId, model: request.model, effort: request.effort });

    const answered = await until(() => wire.response ?? wire.failed, RESPONSE_WAIT_MS, gone);
    if (!answered || !wire.response) {
      return await finish({
        kind: "unresolved", messageId: request.messageId, conversation: request.conversation, controlUsedAt,
        facts: { step: "no answer to the send request was read", failed: wire.failed, gone: wire.gone },
      });
    }
    if (wire.response.status !== 200 || !wire.response.mime.startsWith("text/event-stream")) {
      await until(() => wire.responseBody, 5_000, gone);
      const code = responseCode(wire.responseBody);
      const facts: JsonObject = {
        status: wire.response.status, mime: wire.response.mime, code, body: wire.responseBody,
        headers: sentHeaders.get(request.networkId) ?? null, sentinel: wire.sentinel,
      };
      if (code !== null && TOO_LONG_CODES.has(code)) return await finish({ kind: "rejected", code, facts });
      return await waiting("unknown_state", { step: "ChatGPT's server refused the send request", ...facts }, "send_request");
    }
    const acceptedAt = Date.now();
    await input.stage("accepted", { status: 200 });

    if (input.temporary) {
      const identity = await until(() => wire.reply().conversation, ROUTE_WAIT_MS, gone);
      if (identity === null) return await finish({
        kind: "unresolved", messageId: request.messageId, conversation: null, controlUsedAt,
        facts: { step: "Temporary Chat accepted the HTTP request but no conversation identity was captured", status: 200 },
      });
      await input.accepted({
        conversation: identity, messageId: request.messageId, model: request.model, effort: request.effort, acceptedAt,
        facts: { status: 200, confirmedBy: "Temporary Chat response stream", history_and_training_disabled: request.temporary, temporary_chat_requests_personalization: request.personalized },
      });
      holdTab(page.targetId, "temporary-run");
      await input.stage("temporary_stream_bound", { conversation: identity, targetId: page.targetId });
      let terminalRecorded = false;
      for (;;) {
        const reply = wire.reply();
        if (!terminalRecorded && reply.temporaryComplete && reply.conversation === identity) {
          terminalRecorded = true;
          await input.stage("stream_terminal_observed", {
            conversation: identity, messageId: request.messageId,
            terminalEvent: "message_stream_complete", offset: reply.events,
            visible: reply.answerEvidence ?? [], finalMessage: reply.errorCode === null ? reply.finalMessage : null,
          });
          if (reply.earlyEnd) await input.stage("stream_early_end", {
            conversation: identity, messageId: request.messageId,
            parent: reply.earlyEnd.id, code: reply.earlyEnd.code,
          });
        }
        if (reply.temporaryComplete && reply.conversation === identity && reply.errorCode === null && reply.finalMessage !== null) {
          if (!input.temporaryFinished) throw new Error("Temporary Chat completion callback missing");
          await input.temporaryFinished(reply);
          return await finish({ kind: "sent", reply });
        }
        if (wire.streamEnded && !wire.streamBuffering && reply.errorCode !== null && TOO_LONG_CODES.has(reply.errorCode))
          await input.stage("conversation_exhausted", { conversation: identity, messageId: request.messageId, code: reply.errorCode });
        if (gone() || wire.failed !== null || reply.errorCode !== null || (wire.streamEnded && !wire.streamBuffering)) {
          return await finish({ kind: "unresolved", messageId: request.messageId, conversation: identity, controlUsedAt,
            facts: { step: "Temporary Chat stream ended without its terminal event", error: reply.errorCode ?? wire.failed ?? wire.gone ?? null, events: reply.events } });
        }
        await sleep(500);
      }
    }

    let conversation = request.conversation;
    if (conversation === null) {
      const routed = await until(() => CONVERSATION_ROUTE.exec(wire.route)?.[1], ROUTE_WAIT_MS, gone);
      conversation = routed ?? null;
    }
    const candidates: string[] = conversation !== null ? [conversation] : [];
    if (conversation === null) {
      const made = await conversationsSince(controlUsedAt - 10_000);
      if (made.ok) candidates.push(...made.value.map((item) => item.id));
    }
    const deadline = Date.now() + RECORD_WAIT_MS;
    for (;;) {
      const refused = wire.streamEnded ? streamErrorCode(wire.responseBody) : null;
      if (refused !== null) {
        const facts: JsonObject = { step: "ChatGPT's server refused the message inside the answer", code: refused };
        if (TOO_LONG_CODES.has(refused)) return await finish({ kind: "rejected", code: refused, facts });
        return await waiting("unknown_state", facts, "send_request");
      }
      for (const candidate of candidates) {
        const exists = await messageExists(candidate, request.messageId);
        if (exists.ok && exists.value) {
          await input.accepted({
            conversation: candidate, messageId: request.messageId, model: request.model, effort: request.effort,
            acceptedAt, facts: { status: 200, route: wire.route, confirmedBy: "message existence", headers: sentHeaders.get(request.networkId) ?? null, sentinel: wire.sentinel },
          });
          await until(() => {
            const seen = wire.reply();
            return seen.firstComplete || seen.streamDone || wire.streamEnded ? true : null;
          }, Math.max(0, acceptedAt + FIRST_REPLY_WAIT_MS - Date.now()), gone);
          const reply = wire.reply();
          await input.stage("first_reply", {
            afterMs: reply.firstAt === null ? null : reply.firstAt - acceptedAt, chars: reply.firstText.length,
            complete: reply.firstComplete, turnEnded: reply.turnEnded, streamDone: reply.streamDone, events: reply.events,
            shapes: reply.shapes,
          });
          return await finish({ kind: "sent", reply });
        }
      }
      if (Date.now() >= deadline) break;
      await sleep(2_000);
    }
    return await finish({
      kind: "unresolved", messageId: request.messageId, conversation, controlUsedAt,
      facts: { step: "the server accepted the message; its record was not read yet", candidates },
    });
  } finally {
    if (!closed) {
      stop();
      releaseTab(page.targetId);
      await closePage();
      connection.close();
    }
  }
}
