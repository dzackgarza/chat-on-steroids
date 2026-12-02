import { z } from "zod";
import { composerDecoded, messageDigest } from "./composer.js";

export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "browser_not_reachable"; message: string }
  | { ok: false; kind: "not_signed_in"; status: number }
  | { ok: false; kind: "rate_limited"; retryAt: number; limits: Record<string, string> | null }
  | { ok: false; kind: "http_error"; status: number; body: string }
  | { ok: false; kind: "page_error"; message: string };

export const backendResult = z.object({
  status: z.number().int().nonnegative(), retryAfter: z.string().nullable(), body: z.unknown(),
  bodyText: z.string(), jsonError: z.string().nullable(), limits: z.record(z.string(), z.string()),
  heldUntil: z.number().nullable(), startedAt: z.number(), finishedAt: z.number(), error: z.string().nullable(),
});
export type BackendResult = z.infer<typeof backendResult>;

export const WAIT_WITHOUT_RETRY_AFTER_MS = 60_000;

export function retryTime(limits: Record<string, string>, now: number): number {
  const seconds = Number(limits["retry-after"] ?? "");
  return now + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : WAIT_WITHOUT_RETRY_AFTER_MS);
}

export function backendRead<T>(response: BackendResult, convert: (body: unknown) => T): Read<T> {
  try {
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

export type StreamStatus = "IS_STREAMING" | "IS_STOP_REQUESTED" | "COMPLETE";

export function streamStatusFrom(body: unknown): StreamStatus {
  return z.object({ status: z.enum(["IS_STREAMING", "IS_STOP_REQUESTED", "COMPLETE"]) }).parse(body).status;
}

const batchItem = z.object({
  id: z.string(), title: z.string().nullish(), create_time: z.string(), update_time: z.string(),
  async_status: z.number().nullish(),
}).transform((item) => ({ id: item.id, title: item.title ?? null, createdAt: Date.parse(item.create_time),
  updatedAt: Date.parse(item.update_time), asyncStatus: item.async_status ?? null })).pipe(z.object({
  id: z.string(), title: z.string().nullable(), createdAt: z.number(), updatedAt: z.number(), asyncStatus: z.number().nullable(),
}));
export type ConversationFacts = z.infer<typeof batchItem>;

export function conversationFactsFrom(body: unknown): ConversationFacts[] {
  return z.array(batchItem).parse(body);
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

export function firstUserMessageFrom(value: unknown): { id: string; digest: string; length: number } | null {
  const first = conversationBranch(nativeConversation.parse(value)).find((message) => message.author?.role === "user");
  if (!first) return null;
  const text = messageText(first);
  return { id: first.id, digest: messageDigest(composerDecoded(text)), length: text.length };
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

const chatId = z.uuid();
const chatSummary = z.object({ id: chatId, title: z.string().nullable(), updatedAt: z.string().nullable() });
const nativeChatSummary = z.object({ id: chatId, title: z.string().nullish(), update_time: z.string().nullish() })
  .transform((item) => chatSummary.parse({ id: item.id, title: item.title ?? null, updatedAt: item.update_time ?? null }));

export function browserChatListFrom(body: unknown) {
  const page = z.object({ items: z.array(nativeChatSummary), offset: z.number().int().nonnegative(), total: z.number() }).parse(body);
  const next = page.offset + page.items.length;
  return { items: page.items, nextOffset: page.items.length && next < page.total ? next : null };
}

const projectPage = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string() })),
  nextCursor: z.string().nullable(),
});

export function browserChatProjectsFrom(body: unknown) {
  const page = z.object({ items: z.array(z.object({ gizmo: z.object({ gizmo: z.object({
    id: z.string(), display: z.object({ name: z.string() }),
  }) }) })), cursor: z.string().nullish() }).parse(body);
  return projectPage.parse({ items: page.items.map(({ gizmo }) => ({ id: gizmo.gizmo.id, name: gizmo.gizmo.display.name })),
    nextCursor: page.cursor ?? null });
}

export function browserChatProjectFrom(body: unknown) {
  const page = z.object({ items: z.array(nativeChatSummary), cursor: z.string().nullish() }).parse(body);
  return { items: page.items, nextCursor: page.cursor ?? null };
}

const browserChat = z.object({
  id: chatId, title: z.string().nullable(), updatedAt: z.number().nullable(), readOnly: z.boolean(),
  messages: z.array(z.object({ id: z.string(), role: z.enum(["user", "assistant"]), text: z.string() })),
});

export function browserChatBodyFrom(value: unknown, id: string) {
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
}
