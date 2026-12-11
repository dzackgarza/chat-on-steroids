import { identities, phases, phaseEvents, rules } from "./claim-machine.generated.js";

export { phases as claimPhases };
export type ClaimPhase = (typeof phases)[number];
export type ClaimIdentity = (typeof identities)[number];
export type PhaseEvent = (typeof phaseEvents)[number];
export interface ClaimState {
  readonly phase: ClaimPhase;
  readonly claimReleased: boolean;
}
type Event =
  | { kind: "admit"; identity: ClaimIdentity; busy: boolean; pending: boolean }
  | { kind: "continue"; busy: boolean; capacity: boolean; idle: boolean }
  | { kind: "handoff"; busy: boolean; idle: boolean }
  | { kind: "done"; identity: ClaimIdentity; busy: boolean; completion: boolean; pending: boolean }
  | { kind: "release"; busy: boolean }
  | { kind: "reserve" | "start" | "empty_slot" | PhaseEvent };
type Rule = (typeof rules)[number];
type ResultFor<K> = Extract<Rule, readonly [K, ...unknown[]]>[2];
interface Decision<K> {
  result: ResultFor<K>;
  state: ClaimState;
  rotate: boolean;
}
const flag = (value: boolean) => value ? "yes" : "no";
export const emptyAuthority: ClaimState = { phase: "active", claimReleased: true };

export function decideClaim<K extends Event["kind"]>(
  state: ClaimState,
  event: Extract<Event, { kind: K }> | (K extends PhaseEvent | "reserve" | "start" | "empty_slot" ? { kind: K } : never),
): Decision<K> {
  const input: Record<string, string> = {
    phase: state.phase,
    released: flag(state.claimReleased),
  };
  for (const [key, value] of Object.entries(event)) {
    if (key !== "kind") input[key] = typeof value === "boolean" ? flag(value) : String(value);
  }
  for (const [kind, conditions, result, phase, released, rotate] of rules) {
    if (kind !== event.kind || !conditions.every(([key, values]) => {
      const value = input[key];
      if (value === undefined) throw new Error("Missing claim-machine evidence: " + key);
      return (values as readonly string[]).includes(value);
    })) continue;
    return {
      result: result as ResultFor<K>,
      state: {
        phase: phase === "=" ? state.phase : phase,
        claimReleased: released === "=" ? state.claimReleased : released === "yes",
      },
      rotate: rotate === "yes",
    };
  }
  throw new Error("No claim-machine rule for " + event.kind);
}

export function applyClaimState(row: ClaimState, next: ClaimState): void {
  Object.assign(row, next);
}

export function phaseTransition(row: ClaimState, event: PhaseEvent): void {
  const decision = decideClaim(row, { kind: event });
  if (decision.result !== "transitioned")
    throw new Error("Illegal claim phase transition: " + row.phase + " / " + event);
  applyClaimState(row, decision.state);
}

export function releaseAuthority(row: ClaimState, busy: boolean): void {
  const decision = decideClaim(row, { kind: "release", busy });
  if (decision.result !== "released") throw new Error("Cannot release running claim");
  applyClaimState(row, decision.state);
}

export type AdmissionRefusal = Exclude<ResultFor<"admit">, "admitted">;
