# Implementation Plan: Workstream Completion and Claim Release

**Branch**: `main` | **Date**: 2026-12-02 | **Spec**: [spec.md](spec.md)

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/005-workstream-completion-release/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

Use the [preserved live check for T005](https://github.com/dzackgarza/chat-on-steroids/issues/10#issuecomment-8032517072) with the account connector that reaches the installed application. Only the real model call establishes completion and release. T011 requires the real-state regression to fail before the correction. Preserve the remaining owner decisions in the specification.

## Summary

The existing workstream owner gets one more transition: the current claimant completes its
assignment and releases its claim. The `workstream` setup tool exposes it as `action="done"`.
The continuation, reconciliation, turn-observation and controller-action paths check
`claimReleased`, so a release ends automatic sends without a second state machine. Backend
recovery, explicit replacement and the recovery-route projection respect it. Implemented as
checkpoint `7c9bf484`; T004–T011 verify and repair the merged result.

## Technical Context

TypeScript/Electron, the existing Zod row schema and durable workstream store in
`src/main/workstreams.ts`, and the setup tool in `src/main/mcp/tools.ts`. The setup tool is
registered directly on the MCP server, not through the workstream-attributed dispatch in
`src/main/mcp/kernel.ts`, so a `done` call does not count as a running tool call of its own
workstream. No new route, timer, service or claim system.

## Constitution Check

Checked against constitution 2.2.0.

- I: implements the required end of automatic activity on genuine completion and keeps the
  durable workstream. The app does not judge whether the work is complete; the worker states it.
- II: the transition's evidence is the current claimant's connector call, the highest rank.
- III: `done` has a closed list of four named results.
- IV: acceptance needs a live ChatGPT turn that calls `done` (tasks T005). Local checks with real
  durable state are valid for the pure transitions only.
- V: not met by the checkpoint. Some refusal texts give no next action or do not say that
  nothing was released ([spec.md](spec.md), gap 4). The texts must be corrected (tasks T006).
- VIII: the existing owner keeps the claim; no second claim system. Backend recovery and
  explicit replacement must also respect the release (tasks T007).

## Project Structure

`src/main/workstreams.ts` owns `completeWorkstreamClaim`, `lastCompletion` and the
`claimReleased` guards. `src/main/mcp/tools.ts` owns the `done` schema, refusals and reply.
`WORKSTREAM_OUTCOME_INSTRUCTION` in `src/main/workstreams.ts` is the model-facing instruction.
[docs/workstream-execution-contract.md](../../docs/workstream-execution-contract.md) describes
the protocol.

## Delivery

One milestone. Review the checkpoint, add a regression check of the transitions in
`scripts/test-workstream-assignment.ts` (the existing owner check for assignment dispositions),
type-check, correct gaps 4 and 5 (tasks T006, T007), and complete the full FR-007 reservation
repair (T011) after real-state red reproduction. Then run the live check after ChatGPT refreshes
the tool schema. Delivery waits for T011 and live acceptance T005; T006 and T007 are already
repaired. The owner decisions 1–3 in the spec do not block delivery; they change later work only.
