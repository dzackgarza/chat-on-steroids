import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { z } from "zod";
import { browserChatBodyFrom } from "../scheduled/records.js";

const times = z.object({
  mapping: z.record(
    z.string(),
    z.object({
      message: z.object({ create_time: z.number().nullish() }).nullish(),
    }),
  ),
});

const tokensOf = (text: string) =>
  countTokens(text, { disallowedSpecial: new Set() });

export function chatStats(raw: unknown, id: string) {
  const { currentId, messages } = browserChatBodyFrom(raw, id);
  const { mapping } = times.parse(raw);
  const byId = new Map(messages.map((message) => [message.id, message]));
  let turns = 0;
  let tokens = 0;
  let lastMessage: number | null = null;
  let message = currentId === null ? undefined : byId.get(currentId);
  while (message) {
    if (message.role === "user") turns += 1;
    tokens += tokensOf(message.text);
    for (const step of message.steps)
      tokens += tokensOf(step.kind === "call" ? step.arguments : step.text);
    const at = mapping[message.id]?.message?.create_time ?? null;
    if (at !== null && (lastMessage === null || at > lastMessage))
      lastMessage = at;
    message =
      message.parentId === null ? undefined : byId.get(message.parentId);
  }
  return { turns, tokens, lastMessage };
}
