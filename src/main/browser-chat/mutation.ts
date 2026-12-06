import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Replica } from "./replica.js";
import type { Backend } from "./transport.js";

export type Mutation =
  | { kind: "rename"; id: string; title: string }
  | { kind: "archive" | "unarchive"; id: string }
  | { kind: "delete"; id: string; deleteFiles: boolean }
  | { kind: "select"; id: string; node: string }
  | { kind: "save"; id: string };
export type MutationResult = {
  operation: string;
  state: "confirmed" | "accepted" | "refused";
  reason: string | null;
  chat?: string;
};

const batchItem = z.object({
  id: z.string(),
  title: z.string().nullish(),
  is_archived: z.boolean().nullish(),
  is_starred: z.boolean().nullish(),
});
const refusal = z.object({
  detail: z.union([z.string(), z.object({ message: z.string() })]),
});
const pendingMutation = z.discriminatedUnion("kind", [
  z.object({
    operation: z.string(),
    kind: z.literal("rename"),
    id: z.string(),
    title: z.string(),
  }),
  z.object({
    operation: z.string(),
    kind: z.enum(["archive", "unarchive"]),
    id: z.string(),
  }),
]);
type PendingMutation = z.infer<typeof pendingMutation>;
const pendingKey = "accepted_mutations";
const pending = (replica: Replica) =>
  z
    .record(z.string(), pendingMutation)
    .parse(JSON.parse(replica.meta(pendingKey) ?? "{}"));
const savePending = (replica: Replica, mutation: PendingMutation) => {
  replica.setMeta(
    pendingKey,
    JSON.stringify({ ...pending(replica), [mutation.operation]: mutation }),
  );
};
export const pendingMutationIds = (replica: Replica) => [
  ...new Set(Object.values(pending(replica)).map((mutation) => mutation.id)),
];

export function confirmMutations(replica: Replica, body: unknown) {
  const items = z.array(batchItem).parse(body);
  const records = pending(replica);
  const confirmed: PendingMutation[] = [];
  for (const mutation of Object.values(records)) {
    const item = items.find((entry) => entry.id === mutation.id);
    if (!item) continue;
    const matches =
      mutation.kind === "rename"
        ? item.title === mutation.title
        : (item.is_archived === true) === (mutation.kind === "archive");
    if (!matches) continue;
    if (mutation.kind === "rename")
      replica.setTitle(mutation.id, mutation.title);
    else replica.setArchived(mutation.id, mutation.kind === "archive");
    replica.log(
      "transition",
      { chat: mutation.id, operation: mutation.operation },
      {
        machine: "Mutation",
        kind: mutation.kind,
        from: "accepted",
        to: "confirmed",
        evidence: "The later batch call shows the new value.",
      },
    );
    confirmed.push(mutation);
  }
  if (confirmed.length === 0) return false;
  const left = { ...records };
  for (const mutation of confirmed) delete left[mutation.operation];
  replica.setMeta(pendingKey, JSON.stringify(left));
  return true;
}

export async function mutate(
  replica: Replica,
  backend: Backend,
  refresh: (id: string, trigger: string) => Promise<string>,
  mutation: Mutation,
): Promise<MutationResult> {
  const operation = randomUUID();
  const ids = { chat: mutation.id, operation };
  const trigger = `owner action: ${mutation.kind}`;
  const chat = `/backend-api/conversation/${mutation.id}`;
  const step = (from: string, to: string, evidence: string) =>
    replica.log("transition", ids, {
      machine: "Mutation",
      kind: mutation.kind,
      from,
      to,
      evidence,
    });
  const selectedLeaf = replica.chat(mutation.id)?.body?.currentId ?? null;
  if (mutation.kind === "save" && selectedLeaf === null) {
    const reason =
      "The stored temporary chat has no current leaf message, so Save was not sent.";
    step("pending", "refused", reason);
    return { operation, state: "refused", reason };
  }
  const answer =
    mutation.kind === "save" && selectedLeaf !== null
      ? await backend(trigger, "POST", `${chat}/save`, ids, {
          selected_leaf_id: selectedLeaf,
        })
      : mutation.kind === "rename"
        ? await backend(
            trigger,
            "POST",
            `/backend-api/conversation/id/${mutation.id}/rename`,
            ids,
            { title: mutation.title },
          )
        : mutation.kind === "select"
          ? await backend(trigger, "PATCH", chat, ids, {
              current_node_id: mutation.node,
            })
          : mutation.kind === "delete"
            ? await backend(
                trigger,
                "DELETE",
                `/backend-api/conversation/id/${mutation.id}${mutation.deleteFiles ? "?delete_generated_artifacts=true&delete_uploaded_artifacts=true" : ""}`,
                ids,
              )
            : await backend(trigger, "PATCH", chat, ids, {
                is_archived: mutation.kind === "archive",
              });
  if (answer.status !== 200) {
    const detail = refusal.safeParse(answer.body).data?.detail;
    const reason = `ChatGPT answered ${answer.status}${detail ? `: ${typeof detail === "string" ? detail : detail.message}` : ""}`;
    step("pending", "refused", reason);
    return { operation, state: "refused", reason };
  }
  step("pending", "accepted", "The request answered 200.");
  if (mutation.kind === "delete") {
    const read = await backend("confirmation of a mutation", "GET", chat, ids);
    if (read.status !== 404)
      return {
        operation,
        state: "accepted",
        reason: `The read of the chat answered ${read.status}, not 404.`,
      };
    replica.transition(
      mutation.id,
      "confirmedRemoved",
      "The owner deleted the chat, and its read answers 404.",
      ids,
    );
    step("accepted", "confirmed", "The read of the chat answers 404.");
    return { operation, state: "confirmed", reason: null };
  }
  if (mutation.kind === "select") {
    await refresh(mutation.id, "confirmation of a mutation");
    if (replica.chat(mutation.id)?.body?.currentId !== mutation.node)
      return {
        operation,
        state: "accepted",
        reason: "The read of the chat does not show the selected response yet.",
      };
    step(
      "accepted",
      "confirmed",
      "The read of the chat has the selected node as its current node.",
    );
    return { operation, state: "confirmed", reason: null };
  }
  if (mutation.kind === "save") {
    const saved = z
      .object({ conversation_id: z.uuid() })
      .safeParse(answer.body);
    if (!saved.success)
      return {
        operation,
        state: "refused",
        reason: "Save answered 200 without a conversation id.",
      };
    const savedId = saved.data.conversation_id;
    await refresh(savedId, "confirmation of Save");
    const confirmed = replica.row(savedId)?.temporary === 0;
    if (!confirmed)
      return {
        operation,
        state: "accepted",
        reason: "The saved conversation is still temporary.",
        chat: savedId,
      };
    replica.forget(mutation.id, operation);
    step("accepted", "confirmed", "The returned conversation is regular.");
    return { operation, state: "confirmed", reason: null, chat: savedId };
  }
  const read = await backend(
    "confirmation of a mutation",
    "POST",
    "/backend-api/conversations/batch",
    ids,
    { conversation_ids: [mutation.id], include_full_history: false },
  );
  const item =
    read.status === 200
      ? z
          .array(batchItem)
          .parse(read.body)
          .find((entry) => entry.id === mutation.id)
      : undefined;
  const confirmed =
    item !== undefined &&
    (mutation.kind === "rename"
      ? item.title === mutation.title
      : (item.is_archived === true) === (mutation.kind === "archive"));
  if (!confirmed) {
    if (mutation.kind === "rename")
      savePending(replica, {
        operation,
        kind: mutation.kind,
        id: mutation.id,
        title: mutation.title,
      });
    else if (mutation.kind === "archive" || mutation.kind === "unarchive")
      savePending(replica, { operation, kind: mutation.kind, id: mutation.id });
    return {
      operation,
      state: "accepted",
      reason: "The batch call does not show the new value yet.",
    };
  }
  if (mutation.kind === "rename") replica.setTitle(mutation.id, mutation.title);
  else replica.setArchived(mutation.id, mutation.kind === "archive");
  step(
    "accepted",
    "confirmed",
    mutation.kind === "rename"
      ? "The batch call shows the new title."
      : `The batch call shows is_archived ${mutation.kind === "archive"}.`,
  );
  return { operation, state: "confirmed", reason: null };
}
