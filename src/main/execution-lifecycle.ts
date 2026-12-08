import { boundaryRules } from "./execution-lifecycle.generated.js";
import type { TurnOutcome } from "../shared/session.js";

export type InvocationAuthority = (typeof boundaryRules)[number][0];
export type TerminalEvidence = (typeof boundaryRules)[number][2];
export type BoundaryDecision = (typeof boundaryRules)[number][3];

export function boundaryDecision(authority: InvocationAuthority, recovery: boolean, outcome: TerminalEvidence): BoundaryDecision {
  const row = boundaryRules.find(([mode, allowed, evidence]) =>
    mode === authority && allowed === (recovery ? "yes" : "no") && evidence === outcome);
  if (!row) throw new Error("No modeled invocation boundary decision");
  return row[3];
}

export function terminalEvidence(
  outcome: TurnOutcome,
  evidence: { source: "page" | "backend" | "direct"; errorCode?: string; stopCause?: "owner" | "controller" | "unknown" },
  exhausted: boolean,
): TerminalEvidence {
  if (outcome === "completed") return "healthy";
  if (outcome === "stopped") {
    if (evidence.stopCause === "owner" || (evidence.source === "direct" && !evidence.stopCause))
      return "owner_stopped";
    return "unknown";
  }
  if (outcome === "failed") {
    if (evidence.source === "page" && !evidence.errorCode) return "unknown";
    return exhausted ? "exhausted" : "failed";
  }
  if (outcome === "interrupted" && evidence.source !== "page") return "interrupted";
  return "unknown";
}
