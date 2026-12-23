import { z } from "zod";
import { linkedText } from "../scheduled/citations.js";
import { browserChatBodyFrom } from "../scheduled/records.js";
import { currentBranch } from "./replica.js";

const detail = z.object({
  conversation_id: z.string(),
  title: z.string().nullish(),
  create_time: z.number(),
  update_time: z.number(),
});
const gap =
  "Messages before this point are not in the local copy. Refresh reads the whole chat from ChatGPT.";
const iso = (seconds: number) =>
  new Date(seconds * 1000).toISOString().replace(/\.000Z$/, "+00:00");

export function renderMarkdown(raw: unknown) {
  const metadata = detail.parse(raw);
  const shown = browserChatBodyFrom(raw, metadata.conversation_id);
  const lines = [
    `# ${metadata.title ?? ""}`,
    "",
    `- id: ${metadata.conversation_id}`,
    `- created: ${iso(metadata.create_time)}`,
    `- updated: ${iso(metadata.update_time)}`,
    "",
  ];
  for (const message of currentBranch(shown)) {
    if (message.afterGap) lines.push(gap, "");
    const attachments = message.attachments.map(
      (attachment) => attachment.name,
    );
    const text = [
      linkedText(message)
        .replace(/<\/[A-Za-z][^>]*>/g, "\0")
        .replace(/<[A-Za-z][^>]*>/g, "")
        .split("\0")
        .map((part) => part.replace(/^\n+|\n+$/g, ""))
        .filter((part) => part !== "")
        .join("\n"),
      ...attachments,
    ]
      .filter((part) => part.trim() !== "")
      .join("\n");
    if (!text && !message.afterGap) continue;
    lines.push(`## ${message.role}`, "", text, "");
  }
  return `${lines.join("\n").replace(/\s+$/, "")}\n`;
}
