import { z } from "zod";
import { citedReply, citedSource, contentReference } from "./citations.js";
import { composerDecoded, messageDigest } from "./composer.js";
import { citeResults, dilProgram, runComponents } from "./dil.js";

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

export { retryTime, WAIT_WITHOUT_RETRY_AFTER_MS } from "../chatgpt-request-pacer.js";
import { retryTime } from "../chatgpt-request-pacer.js";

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
    is_user_system_message: z.unknown().optional(), model_dil_v2: dilProgram.nullish() }).nullish(),
  status: z.string().nullish(), end_turn: z.boolean().nullish(), recipient: z.string().nullish(), channel: z.string().nullish(),
  create_time: z.number().nullish(), update_time: z.number().nullish(),
});
const nativeConversation = z.looseObject({
  conversation_id: z.string().optional(), current_node: z.string().nullish(), mapping: z.record(z.string(), z.unknown()),
  update_time: z.number().nullish(), title: z.string().nullish(), is_read_only: z.boolean().nullish(), is_temporary_chat: z.boolean().nullish(),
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

const workstreamCall = z.object({ path: z.string(), args: z.object({ workstream_id: z.string() }) });

export function hasChatClaim(value: unknown, conversation: string, claim: string): boolean {
  const body = nativeConversation.parse(value);
  if (body.conversation_id !== conversation) return false;
  return conversationBranch(body).some(message => {
    if (message.author?.role !== "assistant") return false;
    if (message.recipient === "all") return messageText(message).includes(`Workstream claim: ${claim}`);
    if (message.recipient !== "api_tool.call_tool" || message.content?.content_type !== "code" || !message.content.text) return false;
    try {
      const call = workstreamCall.safeParse(JSON.parse(message.content.text));
      return call.success && call.data.args.workstream_id === claim;
    } catch {
      return false;
    }
  });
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

const step = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reasoning"), id: z.string(), text: z.string(), seconds: z.number().nullable() }),
  z.object({ kind: z.literal("call"), id: z.string(), name: z.string(), arguments: z.string() }),
  z.object({ kind: z.literal("result"), id: z.string(), call: z.string().nullable(), name: z.string().nullable(), text: z.string(), error: z.boolean() }),
  z.object({ kind: z.literal("unknown"), id: z.string(), contentType: z.string(), text: z.string() }),
]);
type Step = z.infer<typeof step>;
const browserChat = z.object({
  id: z.uuid(), title: z.string().nullable(), readOnly: z.boolean(), currentId: z.string().nullable(), temporary: z.boolean(),
  messages: z.array(z.object({
    id: z.string(), parentId: z.string().nullable(), role: z.enum(["user", "assistant"]), text: z.string(), model: z.string().nullable(),
    attachments: z.array(z.object({ name: z.string(), mimeType: z.string().nullable() })), steps: z.array(step),
    sources: z.array(citedSource), afterGap: z.boolean(),
    finish: z.string().nullable(),
  })),
});
const shownParts = z.looseObject({
  author: z.looseObject({ name: z.string().nullish() }).nullish(),
  content: z.looseObject({
    thoughts: z.array(z.looseObject({ summary: z.string().nullish(), content: z.string().nullish() })).nullish(),
    content: z.unknown().optional(),
  }).nullish(),
  metadata: z.looseObject({
    attachments: z.array(z.looseObject({ name: z.string().nullish(), mime_type: z.string().nullish() })).nullish(),
    finished_duration_sec: z.number().nullish(),
    content_references: z.array(contentReference).nullish(),
  }).nullish(),
});
const rendered = new Set(["text", "multimodal_text", "code", "system_error", "thoughts", "reasoning_recap", "execution_output",
  "model_editable_context", "user_editable_context"]);

function citedQuestion(text: string, references: z.infer<typeof contentReference>[]): string {
  const linked = references.reduce((value, reference) =>
    reference.matched_text?.trim() ? value.replaceAll(reference.matched_text, reference.alt ?? "") : value, text);
  return linked.replace(/\ue200[^\ue201]*\ue201/gu, "");
}

function contentText(content: NonNullable<z.infer<typeof nativeMessage>["content"]>): string {
  if (typeof content.text === "string") return content.text;
  if (Array.isArray(content.parts) && content.parts.every((part) => typeof part === "string")) return content.parts.join("\n");
  return JSON.stringify(content, null, 2);
}

function stepOf(message: z.infer<typeof nativeMessage>, carried: Step[]): Step[] | null {
  const role = message.author?.role;
  const content = message.content;
  if (!content || message.metadata?.is_visually_hidden_from_conversation) return null;
  const parts = shownParts.parse(message);
  const last = carried.at(-1);
  if (role === "assistant" && content.content_type === "thoughts") {
    const text = (parts.content?.thoughts ?? []).map((thought) => [thought.summary && `**${thought.summary}**`, thought.content].filter(Boolean).join("\n\n")).join("\n\n");
    if (last?.kind === "reasoning") return [...carried.slice(0, -1), { ...last, text: [last.text, text].filter(Boolean).join("\n\n") }];
    return [...carried, { kind: "reasoning", id: message.id, text, seconds: null }];
  }
  if (role === "assistant" && content.content_type === "reasoning_recap") {
    const seconds = parts.metadata?.finished_duration_sec ?? null;
    if (last?.kind === "reasoning") return [...carried.slice(0, -1), { ...last, seconds }];
    return [...carried, { kind: "reasoning", id: message.id, text: typeof parts.content?.content === "string" ? parts.content.content : "", seconds }];
  }
  if (role === "assistant" && message.recipient && message.recipient !== "all")
    return [...carried, { kind: "call", id: message.id, name: message.recipient, arguments: contentText(content) }];
  if (role === "tool")
    return [...carried, { kind: "result", id: message.id, call: last?.kind === "call" ? last.id : null, name: parts.author?.name ?? null,
      text: contentText(content), error: content.content_type === "system_error" }];
  if ((role === "user" || (role === "assistant" && message.recipient === "all")) && !rendered.has(content.content_type ?? ""))
    return [...carried, { kind: "unknown", id: message.id, contentType: content.content_type ?? "none", text: JSON.stringify(content, null, 2) }];
  return null;
}

function visibleText(message: z.infer<typeof nativeMessage>): string {
  const role = message.author?.role;
  if ((role !== "user" && role !== "assistant") || message.metadata?.is_visually_hidden_from_conversation ||
      message.metadata?.is_visually_hidden || message.metadata?.is_user_system_message || message.channel === "analysis" ||
      (role === "assistant" && message.recipient !== "all")) return "";
  const content = message.content;
  if (!content || !["text", "multimodal_text", "code", "system_error"].includes(content.content_type ?? "")) return "";
  return Array.isArray(content.parts) ? content.parts.map((part) => typeof part === "string" ? part : "[Attachment]").join("\n")
    : typeof content.text === "string" ? content.text : "";
}

const nativeNodes = z.record(z.string(), z.object({
  parent: z.string().nullish(), children: z.array(z.string()), message: nativeMessage.nullish(),
}));

function turnMetadata(nodes: z.infer<typeof nativeNodes>, nodeId: string) {
  const metadata = [];
  for (let node = nodes[nodeId]; node && node.message?.author?.role !== "user"; node = node.parent ? nodes[node.parent] : undefined)
    metadata.push(node.message?.metadata);
  return metadata;
}

export function componentReplyFrom(value: unknown, messageId: string) {
  const nodes = nativeNodes.parse(nativeConversation.parse(value).mapping);
  const message = nodes[messageId]?.message;
  const program = message?.metadata?.model_dil_v2;
  if (!message || !program) return null;
  const run = runComponents(program, visibleText(message));
  const references = shownParts.parse(message).metadata?.content_references ?? [];
  const reply = () => citedReply(run.text(), references, citeResults(program), () => turnMetadata(nodes, messageId));
  reply();
  return { call: (handler: string) => run.call(handler) ? reply() : null };
}

export function browserChatBodyFrom(value: unknown, id: string) {
  const body = nativeConversation.parse(value);
  if (body.conversation_id !== id) throw new Error("Unexpected conversation identity");
  const nodes = nativeNodes.parse(body.mapping);
  const messages: z.infer<typeof browserChat>["messages"] = [];
  let currentId: string | null = null;
  const seen = new Set<string>();
  const stepsShown = new Set<string>();
  const reply = (id: string, parentId: string | null, steps: Step[], afterGap: boolean) => {
    if (!stepsShown.has(id)) messages.push({ id, parentId, role: "assistant", text: "", model: null, attachments: [], steps, sources: [], afterGap, finish: null });
    stepsShown.add(id);
    return id;
  };
  const pending: Array<[string, string | null, Step[], boolean]> = Object.keys(nodes)
    .filter((node) => !nodes[node]!.parent || !nodes[nodes[node]!.parent!]).map((node) => [node, null, [], Boolean(nodes[node]!.parent)]);
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [nodeId, parentId, carried, gap] = next;
    const node = nodes[nodeId];
    if (!node || seen.has(nodeId)) throw new Error("Invalid conversation graph");
    seen.add(nodeId);
    const message = node.message;
    const role = message?.author?.role;
    const visible = message ? visibleText(message) : "";
    const program = message?.metadata?.model_dil_v2;
    const text = visible && program ? runComponents(program, visible).text() : visible;
    let shown = parentId;
    let steps = carried;
    let afterGap = gap;
    if (message && text && (role === "user" || role === "assistant")) {
      const parts = shownParts.parse(message);
      const parent = role === "user" && carried.length > 0 ? reply(carried.at(-1)!.id, parentId, carried, gap) : parentId;
      const references = parts.metadata?.content_references ?? [];
      const cited = role === "assistant" ? citedReply(text, references, program ? citeResults(program) : new Map(), () => turnMetadata(nodes, nodeId))
        : { text: citedQuestion(text, references), sources: [] };
      messages.push({
        id: nodeId, parentId: parent, role, text: cited.text, model: role === "assistant" ? message.metadata?.model_slug ?? null : null,
        attachments: (parts.metadata?.attachments ?? []).map((file) => ({ name: file.name ?? "", mimeType: file.mime_type ?? null })),
        steps: role === "assistant" ? carried : [], sources: cited.sources, afterGap: gap && parent === parentId,
        finish: role === "assistant" ? message.metadata?.finish_details?.type ?? null : null,
      });
      shown = nodeId;
      steps = [];
      afterGap = false;
    } else if (message) steps = stepOf(message, carried) ?? carried;
    if (node.children.length === 0 && steps.length > 0) {
      shown = reply(nodeId, parentId, steps, afterGap);
      afterGap = false;
    }
    if (nodeId === body.current_node) currentId = shown;
    for (const child of node.children.toReversed()) pending.push([child, shown, steps, afterGap]);
  }
  return browserChat.parse({ id: body.conversation_id, title: body.title ?? null, readOnly: body.is_read_only === true, temporary: body.is_temporary_chat === true, currentId, messages });
}

export function currentBranch(body: ReturnType<typeof browserChatBodyFrom>) {
  const byId = new Map(body.messages.map((message) => [message.id, message]));
  const branch: typeof body.messages = [];
  let message = body.currentId ? byId.get(body.currentId) : undefined;
  while (message) {
    branch.push(message);
    message = message.parentId ? byId.get(message.parentId) : undefined;
  }
  return branch.reverse();
}
