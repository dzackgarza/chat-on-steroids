import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { z } from "zod";
import { browserChatBodyFrom, currentBranch } from "../scheduled/records.js";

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
  const { mapping } = times.parse(raw);
  let turns = 0;
  let tokens = 0;
  let lastMessage: number | null = null;
  for (const message of currentBranch(browserChatBodyFrom(raw, id))) {
    if (message.role === "user") turns += 1;
    tokens += tokensOf(message.text);
    for (const step of message.steps)
      tokens += tokensOf(step.kind === "call" ? step.arguments : step.text);
    const at = mapping[message.id]?.message?.create_time ?? null;
    if (at !== null && (lastMessage === null || at > lastMessage))
      lastMessage = at;
  }
  return { turns, tokens, lastMessage };
}
