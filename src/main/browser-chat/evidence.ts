import { z } from "zod";
import {
  recordChatObservations,
  type ChatObservation,
  type PageCallEvidence,
} from "../session/recorder.js";
import { noteAppOriginatedSend } from "../session/send-origin.js";
import type { Replica } from "./replica.js";
import type { SendEvent } from "./send.js";

const sendHorizon = 90_000;
const requestId = /^[a-z0-9_-]{1,100}$/i;

const node = z
  .object({
    children: z.array(z.string()),
    message: z
      .object({
        id: z.string(),
        create_time: z.number().nullish(),
        metadata: z
          .object({ request_id: z.string().nullish() })
          .loose()
          .nullish(),
      })
      .loose()
      .nullish(),
  })
  .loose();
const body = z
  .object({
    title: z.string().nullish(),
    current_node: z.string().nullish(),
    mapping: z.record(z.string(), node),
  })
  .loose();

export function turnEvidence(
  raw: unknown,
  userMessage: string,
): { reply: string | null; title: string | null; calls: PageCallEvidence[] } {
  const parsed = body.parse(raw);
  const below = new Set<string>();
  const queue = [...(parsed.mapping[userMessage]?.children ?? [])];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (below.has(id)) continue;
    below.add(id);
    queue.push(...(parsed.mapping[id]?.children ?? []));
  }
  const calls: PageCallEvidence[] = [];
  for (const id of below) {
    const message = parsed.mapping[id]?.message;
    const stamped = message?.metadata?.request_id;
    if (
      !message ||
      !stamped ||
      !requestId.test(stamped) ||
      calls.some((call) => call.requestId === stamped)
    )
      continue;
    calls.push({
      messageId: message.id,
      tool: "",
      order: calls.length,
      answered: true,
      requestId: stamped,
      createTime: message.create_time ?? null,
    });
  }
  const current = parsed.current_node ?? null;
  return {
    reply: current !== null && below.has(current) ? current : null,
    title: parsed.title ?? null,
    calls,
  };
}

export function recorderEvidence(
  replica: Replica,
): (event: SendEvent | { kind: "list" }) => Promise<void> {
  const started = new Set<string>();
  const record = (chat: string, observations: ChatObservation[]) =>
    recordChatObservations(chat, observations, "app").then(
      () => undefined,
      (error) =>
        console.error(
          `The recorder did not take the evidence of chat ${chat}:`,
          error instanceof Error ? error.name : "Error",
        ),
    );
  return async (event) => {
    if (event.kind !== "operation" || event.chat === null) return;
    const chat = event.chat;
    const now = Date.now();
    const turnId = event.message;
    if (event.state === "dispatching")
      noteAppOriginatedSend(chat, now, sendHorizon);
    if (
      !started.has(event.operation) &&
      (event.state === "accepted" ||
        event.state === "streaming" ||
        event.state === "terminalConfirmed")
    ) {
      started.add(event.operation);
      noteAppOriginatedSend(chat, now, sendHorizon);
      const send = replica.send(event.operation);
      await record(chat, [
        ...(send?.kind === "next" && !event.temporary
          ? [
              {
                kind: "user_message" as const,
                messageId: event.message,
                text: send.text,
                turnId,
                time: now,
              },
            ]
          : []),
        { kind: "turn_start", turnId, time: now },
      ]);
    }
    if (!started.has(event.operation)) return;
    if (event.state === "terminalConfirmed") {
      started.delete(event.operation);
      const raw = replica.rawBody(chat);
      const turn =
        raw === null
          ? { reply: null, title: null, calls: [] }
          : turnEvidence(raw, event.message);
      const found = event.temporary
        ? { ...turn, reply: null, title: null }
        : turn;
      await record(chat, [
        ...(found.reply === null
          ? []
          : [
              {
                kind: "assistant_message" as const,
                messageId: found.reply,
                text: event.text,
                turnId,
                final: true,
                state: "final" as const,
                time: now,
              },
            ]),
        ...(found.calls.length === 0
          ? []
          : [
              { kind: "tool_evidence" as const, calls: found.calls, time: now },
            ]),
        ...(found.title === null
          ? []
          : [
              {
                kind: "conversation_title" as const,
                text: found.title,
                time: now,
              },
            ]),
        { kind: "turn_end", turnId, outcome: "completed", time: now },
      ]);
    }
    if (
      event.state === "refused" ||
      event.state === "recoveryEnded" ||
      event.state === "unknownAnswer"
    ) {
      started.delete(event.operation);
      await record(chat, [
        {
          kind: "turn_end",
          turnId,
          outcome: event.state === "refused" ? "failed" : "unknown",
          ...(!event.temporary && event.reason !== null
            ? { detail: event.reason }
            : {}),
          time: now,
        },
      ]);
    }
  };
}
