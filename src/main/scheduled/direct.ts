import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pageChallenge } from "../browser-chat/challenge.js";
import { openReplica } from "../browser-chat/replica.js";
import { sendPauses, startSends, type Post, type Power as DirectPower, type SendEvent } from "../browser-chat/send.js";
import { openStream, sessionPath } from "../browser-chat/transport.js";
import type { TryInput, TryOutcome } from "./deliver.js";
import type { JsonObject } from "./cdp.js";
import { requestMatchesPower, type Power, type WaitReason } from "./states.js";

const directPower: Record<Power, DirectPower> = {
  Instant: "instant", Medium: "medium", High: "high", "Extra High": "extraHigh", Pro: "pro",
};
const requestSchema = z.object({
  model: z.string(),
  thinking_effort: z.string().nullish(),
  history_and_training_disabled: z.literal(true),
  temporary_chat_requests_personalization: z.literal(true),
  messages: z.array(z.object({
    id: z.string(),
    content: z.object({ parts: z.tuple([z.string()]) }),
  })).length(1),
});

export async function tryDirectTemporarySend(input: TryInput, chrome: string, flags: string[]): Promise<TryOutcome> {
  const prepare = pageChallenge(sessionPath(), chrome, flags, (profile, pid) =>
    input.stage("challenge_profile_opened", { profile, pid }));
  const waiting = (reason: WaitReason, facts: JsonObject): TryOutcome =>
    ({ kind: "waiting", reason, source: "send_request", facts: { transport: "direct", ...facts } });
  if (input.stopBeforeText) {
    try {
      const template = await prepare(true);
      return template.body["history_and_training_disabled"] === true
        ? { kind: "ready", facts: { transport: "direct", temporary: true } }
        : waiting("unknown_state", { step: "the page did not prepare a Temporary Chat request" });
    } catch (error) {
      return waiting("unknown_state", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (!input.temporaryFinished) throw new Error("Temporary Chat completion callback missing");
  const operation = randomUUID();
  const replica = openReplica(":memory:", "scheduled-temporary");
  const state: {
    request: { messageId: string; model: string; effort: string | null } | null;
    controlUsedAt: number | null;
    acceptedAt: number | null;
    acceptance: Promise<PromiseSettledResult<void>> | null;
    final: SendEvent | null;
    preflight: { reason: WaitReason; facts: JsonObject } | null;
    challengeError: string | null;
    status: number | null;
    retryAfter: number | null;
    events: number;
  } = { request: null, controlUsedAt: null, acceptedAt: null, acceptance: null, final: null,
    preflight: null, challengeError: null, status: null, retryAfter: null, events: 0 };
  const stream = openStream(record => {
    if (record.path === "/backend-api/f/conversation") {
      state.status = record.status;
      state.retryAfter = record.retryAfter;
    }
  });
  const post: Post = async (path, headers, body, ids) => {
    const reply = await stream(path, headers, body, ids);
    if (path === "/backend-api/f/conversation" && reply.status === 200 && reply.events !== null)
      state.acceptedAt = Date.now();
    if (reply.events === null) return reply;
    const events = reply.events;
    return { ...reply, events: (async function* () {
      for await (const event of events) {
        state.events++;
        yield event;
      }
    })() };
  };
  const sends = startSends(replica, null, async temporary => {
    try { return await prepare(temporary); }
    catch (error) {
      state.challengeError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }, post, event => {
    if (event.kind !== "operation" || event.operation !== operation) return;
    if (event.state === "terminalConfirmed") state.final = event;
    const request = state.request;
    const acceptedAt = state.acceptedAt;
    if (event.chat && request && acceptedAt !== null && state.acceptance === null &&
        ["streaming", "terminalConfirmed"].includes(event.state)) {
      state.acceptance = input.accepted({
        conversation: event.chat, ...request, acceptedAt,
        facts: { status: 200, confirmedBy: "Temporary Chat response stream", transport: "direct",
          history_and_training_disabled: true, temporary_chat_requests_personalization: true },
      }).then(
        () => ({ status: "fulfilled" as const, value: undefined }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
    }
  }, sendPauses, async body => {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      state.preflight = { reason: "unknown_state", facts: { step: "direct send lacked the required Temporary Chat flags or message" } };
      return { ok: false, reason: "The direct send lacked the required Temporary Chat flags or message." };
    }
    const request = parsed.data;
    const message = request.messages[0]!;
    const effort = request.thinking_effort ?? null;
    if (message.content.parts[0] !== input.text) {
      state.preflight = { reason: "different_text_in_request", facts: { step: "direct send text differs from scheduled prompt" } };
      return { ok: false, reason: "The direct send text differs from the scheduled prompt." };
    }
    if (!requestMatchesPower(input.power, { model: request.model, effort }) ||
        (input.requiredModel !== null && request.model !== input.requiredModel)) {
      state.preflight = { reason: "wrong_setting_in_request", facts: { model: request.model, effort, requiredModel: input.requiredModel } };
      return { ok: false, reason: "The direct send does not use the requested model and effort." };
    }
    state.request = { messageId: message.id, model: request.model, effort };
    await input.stage("temporary_request_verified", { ...state.request, transport: "direct",
      history_and_training_disabled: true, temporary_chat_requests_personalization: true });
    state.controlUsedAt = Date.now();
    await input.stage("request_dispatch_started", { transport: "direct" });
    return { ok: true };
  });
  try {
    sends.submit({ kind: "next", operation, conversationId: null, parentId: null,
      text: input.text, power: directPower[input.power], branchFrom: null, attachments: [], temporary: "personalized" });
    const [delivery] = await Promise.allSettled([sends.idle()]);
    const acceptance = await state.acceptance;
    if (delivery.status === "rejected" && acceptance?.status === "rejected")
      throw new AggregateError([delivery.reason, acceptance.reason], "Temporary Chat delivery and acceptance recording both failed");
    if (delivery.status === "rejected") throw delivery.reason;
    if (acceptance?.status === "rejected") throw acceptance.reason;
    const receipt = sends.receipt(operation);
    if (state.final && receipt?.state === "terminalConfirmed" && receipt.chat && state.acceptance) {
      const finalMessage = replica.chat(receipt.chat)?.body?.currentId ?? null;
      if (finalMessage && finalMessage !== receipt.message) {
        await input.temporaryFinished({ finalText: state.final.text, finalMessage, events: state.events });
        return { kind: "temporary_finished" };
      }
    }
    if (state.preflight) return waiting(state.preflight.reason, state.preflight.facts);
    if (state.challengeError) return waiting("unknown_state", { error: state.challengeError });
    if (state.status === 429 && state.retryAfter !== null)
      return waiting("usage_limit", { resetsAt: Date.now() + state.retryAfter * 1000, status: state.status });
    const facts: JsonObject = { transport: "direct", state: receipt?.state ?? null, reason: receipt?.reason ?? null,
      status: state.status, events: state.events };
    if (state.controlUsedAt === null || receipt?.state === "notSent" || (receipt?.state === "refused" && state.acceptedAt === null))
      return waiting("unknown_state", facts);
    return { kind: "unresolved", messageId: state.request?.messageId ?? null,
      conversation: receipt?.chat ?? null, controlUsedAt: state.controlUsedAt, facts };
  } finally {
    try { sends.leave({ chat: null, operation }); }
    finally { replica.close(); }
  }
}
