import { randomUUID } from "node:crypto";
import { z } from "zod";
import { retryTime } from "../chatgpt-request-pacer.js";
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
  temporary_chat_requests_personalization: z.literal(true).optional(),
  conversation_id: z.string().nullish(),
  parent_message_id: z.string(),
  messages: z.array(z.object({
    id: z.string(),
    content: z.object({ parts: z.tuple([z.string()]) }),
  })).length(1),
});

const temporaryFields = z.object({
  history_and_training_disabled: z.json().default(null),
  temporary_chat_requests_personalization: z.json().default(null),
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
        : waiting("temporary_chat_unavailable", { step: "the page did not prepare a Temporary Chat request", ...temporaryFields.parse(template.body) });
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
    conversation: string | null;
    acceptance: Promise<PromiseSettledResult<void>> | null;
    final: SendEvent | null;
    preflight: { reason: WaitReason; facts: JsonObject } | null;
    challengeError: string | null;
    status: number | null;
    retryAt: number | null;
    events: number;
    exhausted: string | null;
    continuationConfirmed: boolean;
  } = { request: null, controlUsedAt: null, acceptedAt: null, conversation: null, acceptance: null, final: null,
    preflight: null, challengeError: null, status: null, retryAt: null, events: 0, exhausted: null, continuationConfirmed: input.temporaryParent === undefined };
  const stream = openStream(record => {
    if (record.path === "/backend-api/f/conversation") {
      if (record.status !== null) state.status = record.status;
      if (record.status === 429)
        state.retryAt = record.retryAt ?? retryTime(record.retryAfter === null ? {} : { "retry-after": String(record.retryAfter) }, Date.now());
    }
  });
  const post: Post = async (path, headers, body, ids) => {
    const offset = "offset" in body && typeof body.offset === "number" ? body.offset : 0;
    let reply;
    try {
      reply = await stream(path, headers, body, ids);
    } catch (error) {
      await input.stage("stream_request_failed", { path, offset, error: error instanceof Error ? error.name : "unknown" });
      throw error;
    }
    if (path === "/backend-api/f/conversation") {
      if (reply.status === 200 && reply.events !== null) state.acceptedAt = Date.now();
      if (reply.status === 429 && reply.retryAt != null) state.retryAt = reply.retryAt;
    }
    await input.stage("stream_response", { path, offset, status: reply.status, retryAt: reply.retryAt ?? null, streaming: reply.events !== null });
    if (reply.events === null) return reply;
    const events = reply.events;
    return { ...reply, events: (async function* () {
      let lastEvent: string | null = null;
      let resumeEligible = path.endsWith("/resume");
      let terminalEvent = false;
      let ended = "consumer_closed";
      let failure: string | null = null;
      try {
        for await (const payload of events) {
          state.events++;
          const parsed = payload === "[DONE]" ? null : z.object({
            type: z.string().regex(/^[a-zA-Z0-9_]{1,64}$/).optional(),
            error_code: z.string().optional(),
            conversation_id: z.string().optional(),
            input_message: z.object({ id: z.string(), metadata: z.object({ parent_id: z.string() }) }).optional(),
          }).safeParse(JSON.parse(payload)).data;
          if (parsed?.error_code === "conversation_too_large" || parsed?.error_code === "conversation_length_exceeds_limit")
            state.exhausted = parsed.error_code;
          if (input.temporaryParent !== undefined && parsed?.type === "input_message" &&
              parsed.conversation_id === input.conversation && parsed.input_message?.id === state.request?.messageId &&
              parsed.input_message?.metadata.parent_id === input.temporaryParent)
            state.continuationConfirmed = true;
          lastEvent = payload === "[DONE]" ? "[DONE]" : parsed?.type ?? "delta";
          if (lastEvent === "message_stream_complete") {
            terminalEvent = true;
            if (state.conversation !== null && state.request !== null)
              await input.stage("stream_terminal_observed", {
                conversation: state.conversation, messageId: state.request.messageId,
                terminalEvent: lastEvent, offset: state.events,
              });
          }
          if (lastEvent === "resume_conversation_token") {
            resumeEligible = true;
            await input.stage("stream_resume_available", { path, offset: state.events, lastEvent });
          }
          yield payload;
        }
        ended = "eof";
      } catch (error) {
        ended = "exception";
        failure = error instanceof Error ? error.name : "unknown";
        throw error;
      } finally {
        await input.stage("stream_observation_ended", { path, offset: state.events, lastEvent, resumeEligible, terminalEvent, ended, error: failure });
      }
    })() };
  };
  const sends = startSends(replica, null, async temporary => {
    try {
      const template = await prepare(temporary);
      if (template.body["history_and_training_disabled"] !== true)
        state.preflight = { reason: "temporary_chat_unavailable",
          facts: { step: "the page did not prepare a Temporary Chat request", ...temporaryFields.parse(template.body) } };
      return template;
    } catch (error) {
      state.challengeError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }, post, event => {
    if (event.kind !== "operation" || event.operation !== operation) return;
    if (event.state === "terminalConfirmed") state.final = event;
    const request = state.request;
    const acceptedAt = state.acceptedAt;
    if (event.chat && request && acceptedAt !== null && state.acceptance === null && state.continuationConfirmed &&
        ["streaming", "terminalConfirmed"].includes(event.state)) {
      state.conversation = event.chat;
      state.acceptance = input.accepted({
        conversation: event.chat, ...request, acceptedAt,
        facts: { status: 200, confirmedBy: "Temporary Chat response stream", transport: "direct",
          history_and_training_disabled: true, ...(input.temporaryParent === undefined ? { temporary_chat_requests_personalization: true } : { parent: input.temporaryParent }) },
      }).then(
        () => ({ status: "fulfilled" as const, value: undefined }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
    }
  }, sendPauses, async body => {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success || (input.temporaryParent === undefined
      ? parsed.data.temporary_chat_requests_personalization !== true || parsed.data.conversation_id != null
      : parsed.data.temporary_chat_requests_personalization !== undefined || parsed.data.conversation_id !== input.conversation ||
        parsed.data.parent_message_id !== input.temporaryParent)) {
      const fields = temporaryFields.parse(body);
      const unavailable = fields["history_and_training_disabled"] !== true ||
        (input.temporaryParent === undefined && fields["temporary_chat_requests_personalization"] !== true);
      state.preflight = { reason: unavailable ? "temporary_chat_unavailable" : "unknown_state",
        facts: { step: "direct send lacked the required Temporary Chat flags or message", ...fields } };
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
      history_and_training_disabled: request.history_and_training_disabled,
      ...(request.temporary_chat_requests_personalization === undefined
        ? { conversation: request.conversation_id ?? null, parent: request.parent_message_id }
        : { temporary_chat_requests_personalization: request.temporary_chat_requests_personalization }) });
    state.controlUsedAt = Date.now();
    await input.stage("request_dispatch_started", { transport: "direct" });
    return { ok: true };
  });
  try {
    sends.submit({ kind: "next", operation, conversationId: input.temporaryParent === undefined ? null : input.conversation, parentId: input.temporaryParent ?? null,
      text: input.text, power: directPower[input.power], branchFrom: null, attachments: [], temporary: "personalized" });
    const [delivery] = await Promise.allSettled([sends.idle()]);
    const acceptance = await state.acceptance;
    if (delivery.status === "rejected" && acceptance?.status === "rejected")
      throw new AggregateError([delivery.reason, acceptance.reason], "Temporary Chat delivery and acceptance recording both failed");
    if (delivery.status === "rejected") throw delivery.reason;
    if (acceptance?.status === "rejected") throw acceptance.reason;
    const receipt = sends.receipt(operation);
    if (state.final && state.request && state.conversation) {
      const sameTurn = state.final.chat === state.conversation && state.final.message === state.request.messageId;
      await input.stage("stream_answer_selection", {
        conversation: state.conversation, messageId: state.request.messageId,
        visible: state.final.answerEvidence ?? [], sameTurn,
        finalMessage: sameTurn && !state.exhausted ? state.final.finalAnswer?.id ?? null : null,
      });
      if (!sameTurn) return { kind: "unresolved", conversation: state.conversation,
        messageId: state.request.messageId, controlUsedAt: state.controlUsedAt!,
        facts: { transport: "direct", reason: "Terminal stream identity differs from the accepted turn" } };
    }
    if (state.exhausted !== null && state.conversation !== null && state.request !== null && state.acceptance !== null) {
      await input.stage("conversation_exhausted", { conversation: state.conversation, messageId: state.request.messageId, code: state.exhausted });
      return { kind: "unresolved", conversation: state.conversation, messageId: state.request.messageId,
        controlUsedAt: state.controlUsedAt!, facts: { transport: "direct", code: state.exhausted } };
    }
    if (state.final?.earlyEnd && state.conversation !== null && state.request !== null && state.acceptance !== null) {
      await input.stage("stream_early_end", { conversation: state.conversation, messageId: state.request.messageId,
        parent: state.final.earlyEnd.id, code: state.final.earlyEnd.code });
      return { kind: "unresolved", conversation: state.conversation, messageId: state.request.messageId,
        controlUsedAt: state.controlUsedAt!, facts: { transport: "direct", code: state.final.earlyEnd.code } };
    }
    if (state.final && receipt?.state === "terminalConfirmed" && receipt.chat && state.acceptance) {
      const final = state.final.finalAnswer;
      if (final && final.id !== receipt.message) {
        await input.temporaryFinished({ finalText: final.text, finalMessage: final.id, events: state.events });
        return { kind: "temporary_finished" };
      }
    }
    if (state.preflight) return waiting(state.preflight.reason, state.preflight.facts);
    if (state.challengeError) return waiting("unknown_state", { error: state.challengeError });
    if (state.status === 429)
      return waiting("usage_limit", { resetsAt: state.retryAt ?? retryTime({}, Date.now()), status: state.status });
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
