import { z } from "zod";

export const runStatusSchema = z.enum([
  "scheduled", "waiting", "sending", "unresolved", "sent", "working",
  "finished", "not_sent", "rejected", "missed", "skipped",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set([
  "finished", "not_sent", "rejected", "missed", "skipped",
]);

export const TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  scheduled: ["sending", "waiting", "not_sent"],
  waiting: ["sending", "waiting", "not_sent", "unresolved"],
  sending: ["sent", "waiting", "rejected", "unresolved", "finished"],
  unresolved: ["sent", "working", "waiting", "unresolved", "finished"],
  sent: ["working", "finished", "unresolved"],
  working: ["finished", "unresolved"],
  finished: [],
  not_sent: [],
  rejected: [],
  missed: [],
  skipped: [],
};

export const waitReasonSchema = z.enum([
  "records_not_writable",
  "browser_not_reachable",
  "verification_page",
  "prompt_box_not_ready",
  "setting_not_offered",
  "power_control_not_ready",
  "page_lost",
  "wrong_setting_in_request",
  "different_text_in_request",
  "oversized_sentinel_token",
  "bridge_command_in_progress",
  "no_send_request",
  "usage_limit",
  "history_rate_limited",
  "chat_generating",
  "hand_over_in_progress",
  "task_changed",
  "app_restarted",
  "temporary_chat_unavailable",
  "unknown_state",
]);
export type WaitReason = z.infer<typeof waitReasonSchema>;

export const turnResultSchema = z.enum([
  "completed", "stopped_early", "error", "too_long", "unknown_result",
]);
export type TurnResult = z.infer<typeof turnResultSchema>;

export const evidenceSourceSchema = z.enum([
  "timer", "app_state", "browser", "page_stage", "send_request", "chatgpt_records", "connector_log", "isolation",
]);
export type EvidenceSource = z.infer<typeof evidenceSourceSchema>;

export const targetSchema = z.enum(["new_chat", "same_chat"]);
export type Target = z.infer<typeof targetSchema>;

export const powerSchema = z.enum(["Instant", "Medium", "High", "Extra High", "Pro"]);
export type Power = z.infer<typeof powerSchema>;

export interface RequestSetting {
  model: string;
  effort: string | null;
}

export function requestMatchesPower(power: Power, request: RequestSetting): boolean {
  const pro = /-pro$/.test(request.model);
  switch (power) {
    case "Pro": return pro;
    case "Extra High": return !pro && request.effort === "max";
    case "High": return !pro && request.effort === "extended";
    case "Medium": return !pro && request.effort === "standard";
    case "Instant": return !pro && (request.effort === null || request.effort === "min");
  }
}
