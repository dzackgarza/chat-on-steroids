/**
 * One try to send the message of one run.
 *
 * The app opens one window for the run, operates ChatGPT's own controls through the selector
 * library (`extension/chatgpt-dom.js`), and reads the outcome from the page's own send request:
 * `POST /backend-api/f/conversation` (docs/scheduled-work-states.md). Page structure is used to
 * operate a control. It decides no outcome.
 *
 * The request is paused before it leaves the browser and is compared with the run: the text,
 * the power setting, and for the same chat the conversation. A request that differs does not
 * leave the browser.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { CdpConnection, CdpPage, type CdpEvent, type Json, type JsonObject } from "./cdp.js";
import { conversationsSince, messageExists } from "./reader.js";
import { requestMatchesPower, type EvidenceSource, type Power, type Target, type WaitReason } from "./states.js";
import { holdTab, releaseTab } from "./tabs.js";

export interface TryInput {
  target: Target;
  /** `same_chat`: the conversation that gets the message. */
  conversation: string | null;
  text: string;
  textDigest: string;
  power: Power;
  requiredModel: string | null;
  /** Draft digests of messages that the app typed before: text in a prompt box that is the app's. */
  ownDrafts: string[];
  /** Records a step of the page work. A step is not a change of status. */
  stage: (name: string, facts: JsonObject) => Promise<void>;
}

export type TryOutcome =
  | { kind: "sent"; conversation: string; messageId: string; model: string; effort: string | null; acceptedAt: number; facts: JsonObject }
  | { kind: "waiting"; reason: WaitReason; source: EvidenceSource; facts: JsonObject }
  | { kind: "rejected"; code: string; facts: JsonObject }
  | { kind: "unresolved"; messageId: string | null; conversation: string | null; controlUsedAt: number; facts: JsonObject };

const INIT_URL = /^https:\/\/chatgpt\.com\/backend-api\/conversation\/init(?:\?.*)?$/;
/** The page's own read of the conversation that it shows. */
const HISTORY_URL = /^https:\/\/chatgpt\.com\/backend-api\/conversations?\/([0-9a-f]{8}-[0-9a-f-]{27})(?:\?.*)?$/;
const CONVERSATION_ROUTE = /^https:\/\/chatgpt\.com\/c\/([0-9a-f]{8}-[0-9a-f-]{27})(?:[/?#].*)?$/;
/** ChatGPT's codes for a conversation that takes no more messages (AGENTS.md §11). */
const TOO_LONG_CODES = new Set(["conversation_too_large", "conversation_length_exceeds_limit"]);

/** Waits. An expired wait is not a verdict: the caller records the facts it has. */
const DOCUMENT_WAIT_MS = 45_000;
const PROMPT_BOX_WAIT_MS = 150_000;
const SEND_CONTROL_WAIT_MS = 20_000;
const REQUEST_WAIT_MS = 30_000;
const RESPONSE_WAIT_MS = 60_000;
const ROUTE_WAIT_MS = 30_000;
const RECORD_WAIT_MS = 20_000;
const HISTORY_WAIT_MS = 60_000;

const sendBody = z.object({
  model: z.string(),
  thinking_effort: z.string().nullish(),
  conversation_id: z.string().nullish(),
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
  conversation: string | null;
  parent: string | null;
  textLength: number;
  textDigest: string;
}

/** What the app has read from the page's exchange with ChatGPT's server. */
interface Wire {
  document: { status: number; challenge: string | null; url: string } | null;
  request: SendRequest | null;
  /** Why the app stopped the request before it left the browser. */
  stopped: { why: "text" | "setting" | "conversation" | "unreadable"; facts: JsonObject } | null;
  response: { status: number; mime: string } | null;
  responseBody: string | null;
  /** The answer to the send request ended. Its body can be read then. */
  streamEnded: boolean;
  /** The page's own read of its conversation: the status, and for a refusal the body and the wait time. */
  history: { status: number; body: string | null; retryAfterSeconds: number | null } | null;
  failed: string | null;
  route: string;
  limits: { blocked: boolean; resetsAt: number | null } | null;
  gone: string | null;
}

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

/** JSON text from the page or the server. Text that is not JSON gives undefined. */
function parseJson(text: string): Json | undefined {
  try {
    // JSON.parse reports text that is not JSON only by a throw.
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

function watch(page: CdpPage, input: TryInput): { wire: Wire; stop: () => void } {
  const wire: Wire = {
    document: null, request: null, stopped: null, response: null, responseBody: null,
    streamEnded: false, history: null, failed: null, route: "", limits: null, gone: null,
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
    const sent: SendRequest = {
      networkId: String(event.params["networkId"] ?? ""),
      messageId: first.id,
      model: body.model,
      effort: body.thinking_effort ?? null,
      conversation: body.conversation_id ?? null,
      parent: body.parent_message_id ?? null,
      textLength: text.length,
      textDigest: createHash("sha256").update(text).digest("hex"),
    };
    const facts: JsonObject = {
      model: sent.model, effort: sent.effort, conversation: sent.conversation, parent: sent.parent,
      textLength: sent.textLength, textDigest: sent.textDigest,
    };
    const why =
      sent.textDigest !== input.textDigest ? "text" :
      !requestMatchesPower(input.power, sent) ||
        (input.requiredModel !== null && sent.model !== input.requiredModel) ? "setting" :
      // A message for the same chat goes to that conversation, after a message of it. A page
      // that did not load the conversation names no conversation or the root as the parent.
      input.target === "same_chat" && (sent.conversation !== input.conversation ||
        sent.parent === null || sent.parent === "client-created-root") ? "conversation" :
      null;
    if (why !== null) {
      wire.stopped = { why, facts };
      await page.send("Fetch.failRequest", { requestId: fetchId, errorReason: "BlockedByClient" });
      return;
    }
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
      case "Network.requestWillBeSent": {
        const url = String(object(event.params["request"])["url"] ?? "");
        if (INIT_URL.test(url)) initRequest = String(event.params["requestId"]);
        return;
      }
      case "Network.responseReceived": {
        const response = object(event.params["response"]);
        const url = String(response["url"] ?? "");
        if (event.params["type"] === "Document" && wire.document === null && url.startsWith("https://")) {
          wire.document = {
            status: Number(response["status"]),
            challenge: header(object(response["headers"]), "cf-mitigated"),
            url,
          };
        }
        if (wire.request && event.params["requestId"] === wire.request.networkId)
          wire.response = { status: Number(response["status"]), mime: String(response["mimeType"] ?? "") };
        if (input.target === "same_chat" && HISTORY_URL.exec(url)?.[1] === input.conversation &&
            (wire.history === null || wire.history.status >= 400)) {
          const headers = object(response["headers"]);
          const wait = Number(header(headers, "retry-after") ?? header(headers, "x-oai-history-initial-retry-after") ?? "");
          historyRequest = String(event.params["requestId"]);
          wire.history = { status: Number(response["status"]), body: null, retryAfterSeconds: Number.isFinite(wait) && wait > 0 ? wait : null };
        }
        return;
      }
      case "Network.loadingFinished": {
        const id = String(event.params["requestId"]);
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
  return { wire, stop };
}

const promptBox = z.object({ ready: z.boolean(), chars: z.number().optional() });
const powerResult = z.object({
  ok: z.boolean(), why: z.string().optional(), seen: z.array(z.string()).default([]), shown: z.string().nullish(),
});
const control = z.object({
  present: z.boolean(), enabled: z.boolean().optional(), visible: z.boolean().optional(),
  x: z.number().optional(), y: z.number().optional(),
});

/** The error code that ChatGPT's server put into the event stream of a send, or null. */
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

/** Makes one try. The page is closed before this returns, whatever the outcome. */
export async function trySend(input: TryInput): Promise<TryOutcome> {
  const connected = await CdpConnection.open();
  if (!connected.ok) return { kind: "waiting", reason: "browser_not_reachable", source: "browser", facts: { message: connected.message } };
  const connection = connected.connection;
  const made = await CdpPage.open(connection);
  if (!made.ok) {
    connection.close();
    return { kind: "waiting", reason: "browser_not_reachable", source: "browser", facts: { step: made.kind, message: made.message } };
  }
  const page = made.page;
  holdTab(page.targetId, "run");
  const { wire, stop } = watch(page, input);
  const gone = (): boolean => wire.gone !== null;
  let world: number | null = null;
  let controlUsedAt: number | null = null;
  let closed = false;
  /** The last failure of a call into the selector library, for the facts of an outcome. */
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
    return null;
  };
  /** Leaves no text of this run in the prompt box. ChatGPT keeps such text as a draft. */
  const withdrawDraft = async (): Promise<void> => {
    if (gone() || world === null) return;
    await withSelectors("(() => { const box = CLF_DOM.composer(); if (box && (box.textContent || '').trim() !== '') CLF_DOM.clearComposer(); return true; })()");
  };
  const finish = async (outcome: TryOutcome): Promise<TryOutcome> => {
    if (outcome.kind !== "sent" && outcome.kind !== "unresolved") await withdrawDraft();
    stop();
    releaseTab(page.targetId);
    if (!gone()) await page.close();
    connection.close();
    closed = true;
    return outcome;
  };
  const waiting = async (reason: WaitReason, facts: JsonObject, source: EvidenceSource = "browser"): Promise<TryOutcome> =>
    finish({ kind: "waiting", reason, source, facts: { ...facts, page: await pageFacts() } });

  try {
    const gate = await page.send("Fetch.enable", {
      patterns: [{ urlPattern: "*://chatgpt.com/backend-api/f/conversation", requestStage: "Request" }],
    });
    if (!gate.ok) return await waiting("browser_not_reachable", { step: "Fetch.enable", message: gate.message });
    const url = input.target === "same_chat" ? `https://chatgpt.com/c/${input.conversation}` : "https://chatgpt.com/";
    const navigated = await page.send("Page.navigate", { url });
    if (!navigated.ok) return await waiting("browser_not_reachable", { step: "Page.navigate", message: navigated.message });
    await input.stage("tab_opened", { url });

    const document = await until(() => wire.document, DOCUMENT_WAIT_MS, gone);
    if (!document) return await waiting(gone() ? "browser_not_reachable" : "unknown_state", { step: "no answer to the page request" });
    if (document.challenge !== null || document.status === 403)
      return await waiting("verification_page", { status: document.status, challenge: document.challenge });
    if (document.status !== 200 || !document.url.startsWith("https://chatgpt.com/"))
      return await waiting("unknown_state", { step: "page request", status: document.status, url: document.url });

    const ready = await until(async () => {
      world ??= await page.selectorWorld();
      const read = promptBox.safeParse(await withSelectors(
        "(() => { const box = CLF_DOM.composer(); return box ? { ready: true, chars: (box.textContent || '').trim().length } : { ready: false }; })()"));
      return read.success && read.data.ready ? read.data : null;
    }, PROMPT_BOX_WAIT_MS, gone);
    if (!ready) {
      const facts = await pageFacts();
      if (wire.limits?.blocked) return await finish({ kind: "waiting", reason: "usage_limit", source: "send_request", facts: { resetsAt: wire.limits.resetsAt, page: facts } });
      const challenged = typeof facts["title"] === "string" && /^just a moment/i.test(facts["title"]);
      return await finish({ kind: "waiting", reason: challenged ? "verification_page" : gone() ? "browser_not_reachable" : "prompt_box_not_ready", source: "browser", facts: { selectorLibrary: world !== null, page: facts } });
    }
    await input.stage("prompt_box_ready", {});
    if (wire.limits?.blocked) return await waiting("usage_limit", { resetsAt: wire.limits.resetsAt }, "send_request");
    if ((ready.chars ?? 0) > 0) {
      // The prompt box holds text. ChatGPT keeps a draft of a message that was typed and not
      // sent. A draft that the app typed for a run is the app's to remove. Any other text stays.
      const held = await withSelectors(`(async () => {
        const text = (CLF_DOM.composer()?.textContent || '').replace(/\\s+/g, '');
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      })()`);
      if (typeof held === "string" && input.ownDrafts.includes(held)) {
        await withSelectors("CLF_DOM.clearComposer()");
        await input.stage("own_draft_removed", { chars: ready.chars ?? 0 });
      } else {
      // Text that the app did not type. It stays; `withdrawDraft` must not run.
      stop();
      releaseTab(page.targetId);
      const facts = await pageFacts();
      await page.close();
      connection.close();
      closed = true;
      return { kind: "waiting", reason: "foreign_draft", source: "browser", facts: { chars: ready.chars ?? 0, page: facts } };
      }
    }

    if (input.target === "same_chat") {
      // The page reads the conversation before a message can go into it. The answer to that
      // read says if the conversation takes messages.
      const history = await until(() => wire.history, HISTORY_WAIT_MS, gone);
      if (history !== null && history.status >= 400) {
        await until(() => history.body, 3_000, gone);
        const code = responseCode(history.body);
        const facts: JsonObject = { step: "ChatGPT refused the page's read of the conversation", status: history.status, code, body: history.body };
        if (code !== null && TOO_LONG_CODES.has(code)) return await finish({ kind: "rejected", code, facts });
        if (history.status === 429)
          return await waiting("history_rate_limited", { ...facts, retryAt: Date.now() + (history.retryAfterSeconds ?? 60) * 1000 }, "chatgpt_records");
        return await waiting("unknown_state", facts, "chatgpt_records");
      }
    }
    await page.send("Page.bringToFront");
    const power = powerResult.safeParse(await withSelectors(`CLF_DOM.setPower(${JSON.stringify(input.power)})`));
    if (!power.success || !power.data.ok)
      return await waiting("setting_not_offered", { asked: input.power, result: power.success ? power.data : null });
    await input.stage("setting_selected", { power: input.power, shown: power.data.shown ?? null });

    const inserted = await withSelectors(`CLF_DOM.insertPrompt(${JSON.stringify(input.text)})`);
    if (inserted !== true) return await waiting("unknown_state", { step: "the prompt box refused the text", result: inserted });
    await input.stage("typed", { chars: input.text.length });

    const send = await until(async () => {
      const read = control.safeParse(await withSelectors("CLF_DOM.sendControl()"));
      return read.success && read.data.present && read.data.enabled && read.data.visible ? read.data : null;
    }, SEND_CONTROL_WAIT_MS, gone);
    if (!send || send.x === undefined || send.y === undefined)
      return await waiting(wire.limits?.blocked ? "usage_limit" : "unknown_state", { step: "the send control did not become ready", resetsAt: wire.limits?.resetsAt ?? null });

    await page.send("Page.bringToFront");
    controlUsedAt = Date.now();
    for (const type of ["mousePressed", "mouseReleased"])
      await page.send("Input.dispatchMouseEvent", { type, x: send.x, y: send.y, button: "left", clickCount: 1 });
    await input.stage("send_control_used", { at: controlUsedAt });

    const started = await until(() => wire.request ?? wire.stopped, REQUEST_WAIT_MS, gone);
    if (wire.stopped) {
      const { why, facts } = wire.stopped;
      return await waiting(why === "setting" ? "wrong_setting_in_request" : "unknown_state", {
        step: `the app stopped the send request: ${why}`, request: facts,
        asked: { power: input.power, model: input.requiredModel, conversation: input.conversation, textDigest: input.textDigest, textLength: input.text.length },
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
      const facts: JsonObject = { status: wire.response.status, mime: wire.response.mime, code, body: wire.responseBody };
      if (code !== null && TOO_LONG_CODES.has(code)) return await finish({ kind: "rejected", code, facts });
      return await waiting("unknown_state", { step: "ChatGPT's server refused the send request", ...facts }, "send_request");
    }
    const acceptedAt = Date.now();
    await input.stage("accepted", { status: 200 });

    // The server accepted the message. Name the conversation and confirm it by the message id.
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
      // An event stream that ended with an error code is a refusal inside a 200 answer.
      const refused = wire.streamEnded ? streamErrorCode(wire.responseBody) : null;
      if (refused !== null) {
        const facts: JsonObject = { step: "ChatGPT's server refused the message inside the answer", code: refused };
        if (TOO_LONG_CODES.has(refused)) return await finish({ kind: "rejected", code: refused, facts });
        return await waiting("unknown_state", facts, "send_request");
      }
      for (const candidate of candidates) {
        const exists = await messageExists(candidate, request.messageId);
        if (exists.ok && exists.value)
          return await finish({
            kind: "sent", conversation: candidate, messageId: request.messageId, model: request.model, effort: request.effort,
            acceptedAt, facts: { status: 200, route: wire.route, confirmedBy: "message existence" },
          });
      }
      if (Date.now() >= deadline) break;
      await sleep(2_000);
    }
    return await finish({
      kind: "unresolved", messageId: request.messageId, conversation, controlUsedAt,
      facts: { step: "the server accepted the message; its record was not read yet", candidates },
    });
  } finally {
    // A failure that has no name must not leave the tab open or held.
    if (!closed) {
      stop();
      releaseTab(page.targetId);
      if (!gone()) await page.close();
      connection.close();
    }
  }
}
