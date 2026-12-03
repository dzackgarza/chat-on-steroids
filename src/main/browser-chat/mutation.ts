import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Replica } from "./replica.js";
import type { Backend } from "./transport.js";

export type Mutation = { kind: "rename"; id: string; title: string } | { kind: "archive" | "unarchive"; id: string };
export type MutationResult = { operation: string; state: "confirmed" | "accepted" | "refused"; reason: string | null };

const batchItem = z.object({ id: z.string(), title: z.string().nullish(), is_archived: z.boolean().nullish() });
const refusal = z.object({ detail: z.union([z.string(), z.object({ message: z.string() })]) });

export async function mutate(replica: Replica, backend: Backend, mutation: Mutation): Promise<MutationResult> {
  const operation = randomUUID();
  const ids = { chat: mutation.id, operation };
  const step = (from: string, to: string, evidence: string) =>
    replica.log("transition", ids, { machine: "Mutation", kind: mutation.kind, from, to, evidence });
  const answer = mutation.kind === "rename"
    ? await backend("owner action: rename", "POST", `/backend-api/conversation/id/${mutation.id}/rename`, ids, { title: mutation.title })
    : await backend(`owner action: ${mutation.kind}`, "PATCH", `/backend-api/conversation/${mutation.id}`, ids, { is_archived: mutation.kind === "archive" });
  if (answer.status !== 200) {
    const detail = refusal.safeParse(answer.body).data?.detail;
    const reason = `ChatGPT answered ${answer.status}${detail ? `: ${typeof detail === "string" ? detail : detail.message}` : ""}`;
    step("pending", "refused", reason);
    return { operation, state: "refused", reason };
  }
  step("pending", "accepted", "The request answered 200.");
  const read = await backend("confirmation of a mutation", "POST", "/backend-api/conversations/batch", ids,
    { conversation_ids: [mutation.id], include_full_history: false });
  const item = read.status === 200 ? z.array(batchItem).parse(read.body).find(chat => chat.id === mutation.id) : undefined;
  const confirmed = item !== undefined && (mutation.kind === "rename" ? item.title === mutation.title : (item.is_archived === true) === (mutation.kind === "archive"));
  if (!confirmed) return { operation, state: "accepted", reason: "The batch call does not show the new value yet." };
  if (mutation.kind === "rename") replica.setTitle(mutation.id, mutation.title);
  else replica.setArchived(mutation.id, mutation.kind === "archive");
  step("accepted", "confirmed", mutation.kind === "rename" ? "The batch call shows the new title." : `The batch call shows is_archived ${mutation.kind === "archive"}.`);
  return { operation, state: "confirmed", reason: null };
}
