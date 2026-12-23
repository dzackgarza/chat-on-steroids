import { randomUUID } from "node:crypto";
import { retryTime } from "../chatgpt-request-pacer.js";
import type { Attachment } from "./upload.js";
import { z } from "zod";
import type { Challenge } from "./challenge.js";
import type { Choice, Replica } from "./replica.js";
import type { Sync } from "./sync.js";
import type { RequestIds } from "./transport.js";

export type SendState =
  | "prepared"
  | "notSent"
  | "dispatching"
  | "refused"
  | "accepted"
  | "streaming"
  | "uncertain"
  | "recoveryEnded"
  | "unknownAnswer"
  | "terminalConfirmed";
export type SendEvent = {
  kind: "operation";
  operation: string;
  chat: string | null;
  message: string;
  state: SendState;
  text: string;
  reason: string | null;
  temporary: boolean;
  answerEvidence?: ReturnType<typeof answerEvidence>;
  finalAnswer?: { id: string; text: string } | null;
  earlyEnd?: { id: string; code: string } | null;
};
export type Power = "instant" | "medium" | "high" | "extraHigh" | "pro";
export type SendInput =
  | {
      kind: "next";
      operation: string | null;
      conversationId: string | null;
      parentId: string | null;
      text: string;
      power: Power | null;
      branchFrom: { conversation: string; message: string } | null;
      attachments: Attachment[];
      temporary: Choice | null;
    }
  | {
      kind: "regenerate";
      operation: string | null;
      conversationId: string;
      parentId: string;
      replaces: string;
      power: Power | null;
    }
  | {
      kind: "retry";
      operation: string | null;
      conversationId: string;
      parentId: string;
      power: Power | null;
    };

export const powers: Record<
  Power,
  { model: string; thinking_effort?: string }
> = {
  instant: { model: "gpt-6-2" },
  medium: { model: "gpt-6-2-thinking", thinking_effort: "standard" },
  high: { model: "gpt-6-2-thinking", thinking_effort: "extended" },
  extraHigh: { model: "gpt-6-2-thinking", thinking_effort: "max" },
  pro: { model: "gpt-6-pro" },
};
export type Receipt = {
  operation: string;
  message: string;
  chat: string | null;
  state: SendState;
  reason: string | null;
};
export type Streamed = {
  status: number;
  refusal: string | null;
  events: AsyncIterable<string> | null;
  retryAt?: number | null;
  bodyFailure?: string;
};
export type Post = (
  path:
    | "/backend-api/f/conversation"
    | "/backend-api/f/conversation/resume"
    | "/backend-api/stop_conversation",
  headers: Record<string, string>,
  body: object,
  ids: RequestIds,
) => Promise<Streamed>;
export type SendPauses = { poll: number; pollLimit: number; resume: number };
export type Sends = ReturnType<typeof startSends>;

export const sendPauses: SendPauses = {
  poll: 5000,
  pollLimit: 601_000,
  resume: 300,
};
const resumeTries = 12;

function resumeResult(reply: Streamed | null) {
  if (reply === null) return { kind: "disconnected" } as const;
  switch (reply.status) {
    case 200:
      if (reply.events !== null) return { kind: "stream", events: reply.events } as const;
      return { kind: "unknown", status: reply.status } as const;
    case 404:
    case 410:
      return { kind: "unavailable", status: reply.status } as const;
    case 429:
      return { kind: "throttled", until: reply.retryAt ?? retryTime({}, Date.now()) } as const;
    default:
      return { kind: "unknown", status: reply.status } as const;
  }
}
class Left extends Error {}
const rest = new Set<SendState>([
  "notSent",
  "refused",
  "recoveryEnded",
  "unknownAnswer",
  "terminalConfirmed",
]);

const operation = z.object({
  p: z.string(),
  o: z.string(),
  v: z.json().optional(),
});
const started = z.object({
  message: z.object({
    id: z.string(),
    author: z.object({ role: z.string() }),
    recipient: z.string().nullish(),
    channel: z.string().nullish(),
    status: z.string().nullish(),
    end_turn: z.boolean().nullish(),
    content: z.object({
      content_type: z.string(),
      parts: z.array(z.json()).optional(),
    }),
    metadata: z
      .object({ is_visually_hidden_from_conversation: z.boolean().nullish(), finish_details: z.object({ type: z.string().nullish() }).nullish() })
      .nullish(),
  }),
});
const event = z.object({
  type: z.string().optional(),
  conversation_id: z.string().optional(),
  token: z.string().optional(),
  title: z.string().optional(),
  p: z.string().optional(),
  o: z.string().optional(),
  v: z.json().optional(),
  c: z.number().optional(),
});

type Message = { id: string; text: string; visible?: boolean; channel?: string | null; status?: string | null; endTurn?: boolean | null; finishType?: string | null };
export type Stream = {
  chat: string | null;
  messages: Record<number, Message>;
  channel: number | null;
  reply: number | null;
  path: string | null;
  complete: boolean;
  resumeToken: string | null;
  title: string | null;
};

const replyText = (stream: Stream) =>
  stream.reply === null ? "" : stream.messages[stream.reply]!.text;

export function finalAnswer(stream: Stream): { id: string; text: string } | null {
  if (!stream.complete || stream.reply === null || earlyEnd(stream)) return null;
  const reply = stream.messages[stream.reply];
  if (!reply?.visible || !reply.id || !reply.text || reply.endTurn !== true ||
      reply.status !== "finished_successfully" ||
      (reply.channel != null && reply.channel !== "final")) return null;
  return { id: reply.id, text: reply.text };
}

export function answerEvidence(stream: Stream) {
  return Object.entries(stream.messages).flatMap(([index, message]) =>
    message.visible ? [{
      id: message.id, latest: Number(index) === stream.reply,
      finalChannel: message.channel == null ? null : message.channel === "final",
      endTurn: message.endTurn ?? null, finished: message.status === "finished_successfully",
      chars: message.text.length,
    }] : []);
}

export function earlyEnd(stream: Stream): { id: string; code: string } | null {
  if (!stream.complete) return null;
  const last = stream.reply === null ? null : stream.messages[stream.reply];
  return last && (last.finishType === "max_tokens" || last.finishType === "interrupted")
    ? { id: last.id, code: last.finishType } : null;
}

const root = "client-created-root";
const temporaryMessage = z.object({
  id: z.string(),
  create_time: z.number().optional(),
  author: z.object({ role: z.string() }),
  recipient: z.string(),
  content: z.object({ content_type: z.string(), parts: z.array(z.string()) }),
});
const temporaryNode = z.object({
  id: z.string(),
  parent: z.string().nullable(),
  children: z.array(z.string()),
  message: temporaryMessage.nullish(),
});
const temporaryRaw = z.object({
  title: z.string(),
  create_time: z.number(),
  mapping: z.record(z.string(), temporaryNode),
});
type Turn = {
  id: string;
  parent: string;
  role: "user" | "assistant";
  text: string;
};

function temporaryBody(
  before: unknown,
  chat: string,
  title: string | null,
  turns: Turn[],
) {
  const now = Date.now() / 1000;
  const base =
    before === null
      ? {
          title: "",
          create_time: now,
          mapping: { [root]: { id: root, parent: null, children: [] } },
        }
      : temporaryRaw.parse(before);
  const mapping: Record<
    string,
    z.infer<typeof temporaryNode>
  > = structuredClone(base.mapping);
  for (const turn of turns) {
    if (!mapping[turn.parent]) mapping[turn.parent] = { id: turn.parent, parent: root, children: [] };
    mapping[turn.parent]?.children.push(turn.id);
    mapping[turn.id] = {
      id: turn.id,
      parent: turn.parent,
      children: [],
      message: {
        id: turn.id,
        author: { role: turn.role },
        recipient: "all",
        create_time: now,
        content: { content_type: "text", parts: [turn.text] },
      },
    };
  }
  return {
    conversation_id: chat,
    title: title ?? base.title,
    create_time: base.create_time,
    update_time: now,
    current_node: turns.at(-1)!.id,
    is_temporary_chat: true,
    mapping,
  };
}

export function reduce(stream: Stream, payload: string): Stream {
  if (payload === "[DONE]") return stream;
  const parsed = event.safeParse(JSON.parse(payload));
  if (!parsed.success) return stream;
  const { type, conversation_id, token, title, p, o, v, c } = parsed.data;
  const next: Stream = {
    ...stream,
    chat: conversation_id ?? stream.chat,
    complete: stream.complete || type === "message_stream_complete",
    resumeToken:
      type === "resume_conversation_token" && token !== undefined
        ? token
        : stream.resumeToken,
    title:
      type === "title_generation" && title !== undefined ? title : stream.title,
  };
  const channel = c ?? stream.channel;
  if (type !== undefined || v === undefined || channel === null) return next;
  const begun = started.safeParse(v);
  if (begun.success) {
    const { id, author, recipient, content, metadata } = begun.data.message;
    const first = content.parts?.[0];
    const shown =
      author.role === "assistant" &&
      content.content_type === "text" &&
      (recipient ?? "all") === "all" &&
      !metadata?.is_visually_hidden_from_conversation;
    return {
      ...next,
      channel,
      path: "/message/content/parts/0",
      messages: {
        ...next.messages,
        [channel]: { id, text: typeof first === "string" ? first : "", visible: shown,
          channel: begun.data.message.channel ?? null, status: begun.data.message.status ?? null,
          endTurn: begun.data.message.end_turn ?? null, finishType: metadata?.finish_details?.type ?? null },
      },
      reply: shown ? channel : next.reply,
    };
  }
  const steps = Array.isArray(v)
    ? v.flatMap((item) => operation.safeParse(item).data ?? [])
    : typeof v === "string" && p === undefined
      ? next.path === null
        ? []
        : [{ p: next.path, o: "append", v }]
      : operation.safeParse({ p, o, v }).data
        ? [operation.parse({ p, o, v })]
        : [];
  let message = next.messages[channel];
  let path = next.path;
  for (const step of steps) {
    path = step.p;
    if (!message) continue;
    if (step.p === "/message/metadata/finish_details/type" && typeof step.v === "string")
      message = { ...message, finishType: step.v };
    if (step.p === "/message/metadata/finish_details" && typeof step.v === "object" && step.v !== null && !Array.isArray(step.v) && typeof step.v.type === "string")
      message = { ...message, finishType: step.v.type };
    if (step.p === "/message/status" && typeof step.v === "string")
      message = { ...message, status: step.v };
    if (step.p === "/message/end_turn" && (typeof step.v === "boolean" || step.v === null))
      message = { ...message, endTurn: step.v };
    if (step.p === "/message/channel" && typeof step.v === "string")
      message = { ...message, channel: step.v };
    if (step.p !== "/message/content/parts/0" || typeof step.v !== "string") continue;
    message = {
      ...message,
      text:
        step.o === "append"
          ? message.text + step.v
          : step.o === "replace"
            ? step.v
            : message.text,
    };
  }
  return {
    ...next,
    channel,
    path,
    messages: message
      ? { ...next.messages, [channel]: message }
      : next.messages,
  };
}

export function startSends(
  replica: Replica,
  sync: Sync | null,
  challenge: Challenge,
  post: Post,
  emit: (event: SendEvent | { kind: "list" }) => void,
  pauses: SendPauses,
  beforeDispatch?: (body: object) => Promise<{ ok: true } | { ok: false; reason: string }>,
) {
  function historySync(): Sync {
    if (sync === null) throw new Error("A non-temporary send requires conversation synchronization.");
    return sync;
  }
  const texts = new Map<string, string>();
  const pageHeaders = new Map<string, Record<string, string>>();
  const abandoned = new Set<string>();

  function receipt(id: string): Receipt | null {
    const row = replica.send(id);
    return row
      ? {
          operation: row.operation,
          message: row.message,
          chat: row.chat,
          state: row.state,
          reason: row.reason,
        }
      : null;
  }

  function step(
    id: string,
    to: SendState,
    evidence: string,
    change: { chat?: string; reason?: string } & Pick<SendEvent, "finalAnswer" | "earlyEnd" | "answerEvidence"> = {},
  ) {
    if (abandoned.has(id)) throw new Left();
    const before = replica.send(id)!;
    const chat = change.chat ?? before.chat;
    replica.setSend(id, to, chat, change.reason ?? null);
    replica.log(
      "transition",
      { operation: id, ...(chat ? { chat } : {}) },
      { machine: "SendOperation", from: before.state, to, evidence },
    );
    emit({
      kind: "operation",
      operation: id,
      chat,
      message: before.message,
      state: to,
      text: texts.get(id) ?? "",
      reason: change.reason ?? null,
      temporary: before.temporary !== null,
      ...(change.answerEvidence !== undefined ? { answerEvidence: change.answerEvidence } : {}),
      ...(change.finalAnswer !== undefined ? { finalAnswer: change.finalAnswer } : {}),
      ...(change.earlyEnd !== undefined ? { earlyEnd: change.earlyEnd } : {}),
    });
  }

  async function confirm(id: string, chat: string) {
    await historySync().refresh(chat, "end of a send");
    emit({ kind: "list" });
    const body = replica.chat(chat)?.body;
    const { message, kind } = replica.send(id)!;
    return (
      body !== null &&
      body !== undefined &&
      (kind !== "next" ||
        body.messages.some((entry) => entry.id === message)) &&
      body.currentId !== message &&
      !historySync().serverRunning(chat)
    );
  }

  async function poll(id: string) {
    if (replica.send(id)!.temporary !== null) {
      step(
        id,
        "recoveryEnded",
        "PollTimeLimit: a temporary chat has no server read (its conversation read answers 404 conversation_inaccessible), so the end of its reply cannot be read.",
        {
          reason:
            "The reply of this temporary chat stopped before its end. ChatGPT keeps no readable copy of a temporary chat, so the rest cannot be loaded.",
        },
      );
      return;
    }
    const chat = replica.send(id)!.chat;
    if (chat === null) {
      await historySync().listCheck("recovery of a send");
      step(
        id,
        "recoveryEnded",
        "PollTimeLimit: the send gave no conversation id, so no server record of it can be read.",
        {
          reason: `Message delivery timed out. Please try again. Last read of the chat list: ${new Date().toISOString()}.`,
        },
      );
      return;
    }
    for (
      const deadline = Date.now() + pauses.pollLimit;
      Date.now() < deadline;
      await new Promise((resolve) => setTimeout(resolve, pauses.poll))
    ) {
      if (abandoned.has(id)) throw new Left();
      const finished = await confirm(id, chat).catch(() => false);
      if (!finished) continue;
      step(
        id,
        "terminalConfirmed",
        "PollFinished: the server flag is not running and the stored chat has a reply after the message.",
      );
      return;
    }
    step(
      id,
      "recoveryEnded",
      "PollTimeLimit: polling showed no finished reply.",
      {
        reason: `Message delivery timed out. Please try again. Last read of the server record: ${replica.chat(chat)?.readAt ?? "none"}.`,
      },
    );
  }

  async function run(id: string, input: SendInput, message: string) {
    const ids = {
      operation: id,
      ...(input.conversationId ? { chat: input.conversationId } : {}),
    };
    const choice = replica.send(id)!.temporary;
    let prepared;
    try {
      prepared = await challenge(choice !== null);
    } catch (error) {
      step(
        id,
        "notSent",
        `PreSendFails: ${error instanceof Error ? error.message : String(error)}`,
        { reason: "No response from ChatGPT. Check your connection." },
      );
      return;
    }
    if (
      choice !== null &&
      prepared.body["history_and_training_disabled"] !== true
    ) {
      step(
        id,
        "notSent",
        "PreSendFails: the page at /?temporary-chat=true prepared a send without history_and_training_disabled.",
        {
          reason: "ChatGPT did not open a temporary chat, so nothing was sent.",
        },
      );
      return;
    }
    const temporary =
      choice === null
        ? {}
        : {
            history_and_training_disabled: true,
            ...(input.conversationId === null
              ? { temporary_chat_requests_personalization: choice === "personalized" }
              : {}),
          };
    const { temporary_chat_requests_personalization: _personalization, ...continuation } = prepared.body;
    const template = choice !== null && input.conversationId !== null ? continuation : prepared.body;
    const { model: _model, thinking_effort: _effort, ...page } = template;
    const chosen =
      input.power === null
        ? template
        : { ...page, ...powers[input.power] };
    const {
      turn_attribution: _attribution,
      local_function_names: _names,
      ...common
    } = chosen;
    const body =
      input.kind === "retry"
        ? {
            ...common,
            ...temporary,
            action: "variant",
            regeneration_source: "error_retry",
            conversation_id: input.conversationId,
            parent_message_id: input.parentId,
            messages: [],
            client_prepare_state: "none",
          }
        : input.kind === "regenerate"
          ? {
              ...common,
              ...temporary,
              action: "variant",
              regeneration_source: "try_again",
              variant_purpose: "comparison_implicit",
              enable_message_followups: true,
              conversation_id: input.conversationId,
              parent_message_id: input.parentId,
              messages: [],
              client_prepare_state: "none",
            }
          : {
              ...chosen,
              ...temporary,
              ...(input.conversationId
                ? { conversation_id: input.conversationId }
                : {}),
              ...(input.branchFrom
                ? {
                    branching_from_conversation_id:
                      input.branchFrom.conversation,
                    branching_from_message_id: input.branchFrom.message,
                  }
                : {}),
              parent_message_id: input.parentId ?? "client-created-root",
              messages: [
                {
                  ...prepared.body.messages[0],
                  id: message,
                  content: { content_type: "text", parts: [input.text] },
                  create_time: Date.now() / 1000,
                  metadata: {
                    automation_creation_attribution: {
                      origin: "conversation",
                      flow_id: message,
                    },
                    ...(input.attachments.length === 0
                      ? {}
                      : {
                          attachments: input.attachments.map((file) => ({
                            id: file.id,
                            ...(file.libraryFileId === null
                              ? {}
                              : { library_file_id: file.libraryFileId }),
                            mime_type: file.mime,
                            name: file.name,
                            size: file.size,
                            source: "local",
                          })),
                        }),
                  },
                },
              ],
            };
    if (beforeDispatch) {
      const checked = await beforeDispatch(body);
      if (!checked.ok) {
        step(id, "notSent", "PreSendFails: " + checked.reason, { reason: checked.reason });
        return;
      }
    }
    step(
      id,
      "dispatching",
      "Dispatch: the journal records that f/conversation leaves.",
    );
    let answer: Streamed;
    try {
      pageHeaders.set(id, prepared.headers);
      answer = await post(
        "/backend-api/f/conversation",
        prepared.headers,
        body,
        ids,
      );
    } catch (error) {
      step(
        id,
        "uncertain",
        `SendConnectionFails: ${error instanceof Error ? error.message : String(error)}`,
      );
      return poll(id);
    }
    if (answer.status !== 200 || answer.events === null) {
      step(id, "refused", `Refuse: f/conversation answered ${answer.status}.`, {
        reason: answer.refusal ?? "Unknown error",
      });
      return;
    }
    step(
      id,
      "accepted",
      "Accept: f/conversation answered 200 text/event-stream.",
    );
    let stream: Stream = {
      chat: input.conversationId,
      messages: {},
      channel: null,
      reply: null,
      path: null,
      complete: false,
      resumeToken: null,
      title: null,
    };
    let first = true;
    let offset = 0;
    const consume = async (events: AsyncIterable<string>) => {
      try {
        for await (const payload of events) {
          if (abandoned.has(id)) throw new Left();
          offset += 1;
          const before = stream;
          stream = reduce(stream, payload);
          const text = replyText(stream);
          if (first || stream.chat !== before.chat || text !== texts.get(id)) {
            texts.set(id, text);
            if (first)
              step(
                id,
                "streaming",
                "FirstEvent: the first event of the stream.",
                stream.chat ? { chat: stream.chat } : {},
              );
            else {
              if (stream.chat && stream.chat !== before.chat)
                replica.setSend(id, "streaming", stream.chat, null);
              emit({
                kind: "operation",
                operation: id,
                chat: stream.chat,
                message,
                state: "streaming",
                text,
                reason: null,
                temporary: choice !== null,
              });
            }
            first = false;
          }
        }
        return stream.complete
          ? null
          : "the stream ended before its terminal event";
      } catch (error) {
        if (error instanceof Left) throw error;
        return error instanceof Error ? error.message : String(error);
      }
    };
    let dropped = await consume(answer.events);
    let tries = 0;
    let delay = pauses.resume;
    let retryAt = 0;
    while (dropped !== null) {
      step(
        id,
        "uncertain",
        `StreamDrops: ${dropped}.`,
        stream.chat ? { chat: stream.chat } : {},
      );
      const { chat, resumeToken } = stream;
      if (chat === null || resumeToken === null) return poll(id);
      let resumed: AsyncIterable<string> | null = null;
      attempts: while (tries < resumeTries && resumed === null) {
        const nextAt = Math.max(Date.now() + delay, retryAt);
        while (Date.now() < nextAt) {
          if (abandoned.has(id)) throw new Left();
          await new Promise((resolve) => setTimeout(resolve, Math.min(5000, nextAt - Date.now())));
        }
        if (abandoned.has(id)) throw new Left();
        const reply = await post(
          "/backend-api/f/conversation/resume",
          { ...prepared.headers, "x-conduit-token": resumeToken },
          { conversation_id: chat, offset },
          ids,
        ).catch((error: unknown) => {
          replica.log("transition", { operation: id, chat }, {
            machine: "SendOperation", from: "uncertain", to: "uncertain",
            evidence: "Resume connection failed", offset,
            error: error instanceof Error ? error.name : "unknown",
          });
          return null;
        });
        const outcome = resumeResult(reply);
        switch (outcome.kind) {
          case "stream":
            resumed = outcome.events;
            retryAt = 0;
            continue;
          case "unavailable":
            replica.log("transition", { operation: id, chat }, {
              machine: "SendOperation", from: "uncertain", to: "uncertain",
              evidence: "Resume unavailable", status: outcome.status, offset,
            });
            break attempts;
          case "throttled":
            retryAt = outcome.until;
            break;
          case "disconnected":
          case "unknown":
            retryAt = 0;
            tries += 1;
            break;
          default:
            outcome satisfies never;
        }
        delay = Math.min(delay * 1.5, 5000);
        replica.log("transition", { operation: id, chat }, {
          machine: "SendOperation", from: "uncertain", to: "uncertain",
          evidence: "ResumeFails", outcome: outcome.kind, status: reply?.status ?? null,
          retryAt: retryAt || null, offset,
        });
      }
      if (resumed === null) {
        replica.log(
          "transition",
          { operation: id, chat },
          {
            machine: "SendOperation",
            from: "uncertain",
            to: "uncertain",
            evidence:
              "ResumeGivesUp: the resume is unavailable or made no progress within the retry budget; polling starts.",
          },
        );
        return poll(id);
      }
      step(
        id,
        "streaming",
        `ResumeContinues: the resume at offset ${offset} answered 200 text/event-stream.`,
        { chat },
      );
      const previousOffset = offset;
      dropped = await consume(resumed);
      if (offset > previousOffset) {
        tries = 0;
        delay = pauses.resume;
      } else if (dropped !== null) {
        tries += 1;
        delay = Math.min(delay * 1.5, 5000);
      }
    }
    if (stream.chat === null) {
      step(
        id,
        "uncertain",
        "StreamDrops: the stream ended with no conversation id.",
      );
      return poll(id);
    }
    if (abandoned.has(id)) throw new Left();
    if (choice !== null) {
      const reply =
        stream.reply === null ? null : stream.messages[stream.reply]!;
      const turns: Turn[] = [
        ...(input.kind === "next"
          ? [
              {
                id: message,
                parent: input.parentId ?? root,
                role: "user" as const,
                text: input.text,
              },
            ]
          : []),
        ...(reply === null
          ? []
          : [
              {
                id: reply.id,
                parent: input.kind === "next" ? message : input.parentId,
                role: "assistant" as const,
                text: reply.text,
              },
            ]),
      ];
      if (turns.length > 0)
        replica.storeBody(
          temporaryBody(
            replica.rawBody(stream.chat),
            stream.chat,
            stream.title,
            turns,
          ),
          "TerminalEvent: a temporary chat has no server read, so its stream is its record.",
          { operation: id, chat: stream.chat },
        );
      step(
        id,
        "terminalConfirmed",
        "TerminalEvent: message_stream_complete of a temporary chat; the replica holds the turn of its stream.",
        { chat: stream.chat, finalAnswer: finalAnswer(stream), earlyEnd: earlyEnd(stream), answerEvidence: answerEvidence(stream) },
      );
      return;
    }
    if (await confirm(id, stream.chat).catch(() => false)) {
      if (
        stream.title !== null &&
        replica.row(stream.chat)?.title !== stream.title
      ) {
        replica.setTitle(stream.chat, stream.title);
        emit({ kind: "list" });
      }
      step(
        id,
        "terminalConfirmed",
        "TerminalEvent: message_stream_complete, and the stored chat has the reply.",
        { chat: stream.chat },
      );
      return;
    }
    step(
      id,
      "uncertain",
      "StreamDrops: the stream ended, and the read of the chat does not show a finished reply.",
      { chat: stream.chat },
    );
    return poll(id);
  }

  const running = new Map<string, Promise<void>>();
  function track(id: string, work: Promise<void>) {
    running.set(
      id,
      work
        .catch((error) => {
          if (error instanceof Left) return;
          step(
            id,
            "unknownAnswer",
            `PollUnlistedAnswer: ${error instanceof Error ? error.message : String(error)}`,
            {
              reason: `unknown (${error instanceof Error ? error.message : String(error)})`,
            },
          );
        })
        .finally(() => {
          running.delete(id);
          texts.delete(id);
          pageHeaders.delete(id);
          abandoned.delete(id);
        }),
    );
  }

  for (const row of replica.sends().filter((entry) => !rest.has(entry.state))) {
    step(
      row.operation,
      "uncertain",
      "ServiceRestarts: the service started with this send not at rest.",
    );
    track(row.operation, poll(row.operation));
  }

  return {
    submit(input: SendInput): Receipt {
      if (sync === null && (input.kind !== "next" || input.temporary === null ||
          (input.conversationId !== null && input.parentId === null)))
        throw new Error("This sender accepts only Temporary Chats with an exact parent for continuation.");
      const id = input.operation ?? randomUUID();
      const known = receipt(id);
      if (known) return known;
      const message =
        input.kind === "regenerate"
          ? input.replaces
          : input.kind === "retry"
            ? input.parentId
            : randomUUID();
      const temporary =
        input.conversationId === null
          ? input.kind === "next"
            ? input.temporary
            : null
          : sync === null && input.kind === "next" ? input.temporary : replica.temporaryChoice(input.conversationId);
      replica.saveSend({
        operation: id,
        kind: input.kind,
        chat: input.conversationId,
        message,
        parent: input.parentId,
        text: input.kind === "next" ? input.text : "",
        temporary,
      });
      replica.log(
        "transition",
        {
          operation: id,
          ...(input.conversationId ? { chat: input.conversationId } : {}),
        },
        {
          machine: "SendOperation",
          from: "none",
          to: "prepared",
          evidence: "The intent is stored before any request.",
        },
      );
      track(id, run(id, input, message));
      return receipt(id)!;
    },
    receipt,
    leave({
      chat,
      operation,
    }: {
      chat: string | null;
      operation: string | null;
    }) {
      const named =
        chat ??
        (operation === null ? null : (replica.send(operation)?.chat ?? null));
      const temporary =
        named === null
          ? operation !== null &&
            (replica.send(operation)?.temporary ?? null) !== null
          : replica.temporaryChoice(named) !== null;
      if (!temporary) return false;
      for (const row of replica.sends())
        if (
          row.operation === operation ||
          (named !== null && row.chat === named)
        )
          if (running.has(row.operation)) abandoned.add(row.operation);
      if (named !== null) sync?.forget(named);
      replica.forget(named, operation);
      return true;
    },
    async stop(id: string) {
      const row = replica.send(id);
      const headers = pageHeaders.get(id);
      if (
        !row ||
        !headers ||
        row.chat === null ||
        (row.state !== "accepted" && row.state !== "streaming")
      )
        return {
          stopped: false,
          reason: "This send has no running stream that the service can stop.",
        };
      const answer = await post(
        "/backend-api/stop_conversation",
        headers,
        { conversation_id: row.chat },
        { operation: id, chat: row.chat },
      );
      replica.log(
        "reconciliation",
        { operation: id, chat: row.chat },
        { read: "stop_conversation", status: answer.status },
      );
      return answer.status === 200
        ? { stopped: true, reason: null }
        : {
            stopped: false,
            reason: answer.refusal ?? `ChatGPT answered ${answer.status}.`,
          };
    },
    live: (chat: string | null) =>
      replica
        .sends()
        .filter((row) => row.chat === chat || chat === null)
        .map((row) => ({
          operation: row.operation,
          kind: row.kind,
          message: row.message,
          chat: row.chat,
          state: row.state,
          reason: row.reason,
          text: texts.get(row.operation) ?? "",
          sent: row.text,
          parent: row.parent,
          at: row.at,
          temporary: row.temporary !== null,
        })),
    idle: async () => {
      await Promise.all(running.values());
    },
  };
}
