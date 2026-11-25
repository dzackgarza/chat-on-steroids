/**
 * The closed lists of scheduled work. specs/001-scheduled-work/data-model.md is their
 * definition. A value outside a list is a defect, never a default.
 */
import { z } from "zod";

export const runStatusSchema = z.enum([
  "scheduled", "waiting", "sending", "unresolved", "sent", "working",
  "finished", "not_sent", "rejected", "missed", "skipped",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set([
  "finished", "not_sent", "rejected", "missed", "skipped",
]);

/** Each permitted change of status. `runs.ts` refuses a change that is not here. */
export const TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  scheduled: ["sending", "waiting", "not_sent"],
  waiting: ["sending", "waiting", "not_sent"],
  sending: ["sent", "waiting", "rejected", "unresolved"],
  unresolved: ["sent", "waiting", "unresolved"],
  sent: ["working", "finished"],
  working: ["finished"],
  finished: [],
  not_sent: [],
  rejected: [],
  missed: [],
  skipped: [],
};

/**
 * Why a run cannot send now. Each value has a live observation; the date is in
 * docs/scheduled-work-states.md. `unknown_state` carries the raw facts of a state that has
 * no name yet.
 */
export const waitReasonSchema = z.enum([
  "records_not_writable",
  "browser_not_reachable",
  "verification_page",
  "prompt_box_not_ready",
  "foreign_draft",
  "setting_not_offered",
  "wrong_setting_in_request",
  "no_send_request",
  "usage_limit",
  "history_rate_limited",
  "chat_generating",
  "hand_over_in_progress",
  "task_changed",
  "app_restarted",
  "unknown_state",
]);
export type WaitReason = z.infer<typeof waitReasonSchema>;

export const turnResultSchema = z.enum([
  "completed", "stopped_early", "error", "too_long", "unknown_result",
]);
export type TurnResult = z.infer<typeof turnResultSchema>;

/** Where the evidence for a change came from. The rank is in the constitution, principle II. */
export const evidenceSourceSchema = z.enum([
  "timer", "app_state", "browser", "page_stage", "send_request", "chatgpt_records", "connector_log",
]);
export type EvidenceSource = z.infer<typeof evidenceSourceSchema>;

export const targetSchema = z.enum(["new_chat", "same_chat"]);
export type Target = z.infer<typeof targetSchema>;

/**
 * ChatGPT's power control: the five positions of its picker. A task names a position, because
 * the positions stay while model slugs change. The send request of the page is then checked
 * against what the position must give. Positions marked "seen" were read from the page's own
 * requests on 2026-11-25; an unseen row that is wrong stops a send and sends nothing.
 */
export const powerSchema = z.enum(["Instant", "Medium", "High", "Extra High", "Pro"]);
export type Power = z.infer<typeof powerSchema>;

export interface RequestSetting {
  model: string;
  effort: string | null;
}

/** Whether the model and effort of a send request are what a power position gives. */
export function requestMatchesPower(power: Power, request: RequestSetting): boolean {
  const pro = /-pro$/.test(request.model);
  switch (power) {
    case "Pro": return pro; // seen: gpt-6-pro, no effort
    case "Extra High": return !pro && request.effort === "max"; // seen: gpt-6-2-thinking, max
    case "High": return !pro && request.effort === "extended";
    case "Medium": return !pro && request.effort === "standard";
    case "Instant": return !pro && (request.effort === null || request.effort === "min");
  }
}
