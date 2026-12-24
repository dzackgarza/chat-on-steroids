# Verify the evidence at the caller

Use one prepared selector per edit. The local checks have a 60-second bound and need no upstream sends. The exact comparisons are in [SC-01 through SC-04](spec.md#measurable-outcomes).

| Check | Independent observation |
|---|---|
| `just test-chat-send` | Start separate profiles with known control rows. Compare admission, rate-only and usage signals, calculated and provider deadlines, unaffected commands and the first decision after restart. Use retained provider observations for long holds. |
| `just test-chat-worker` | Exercise a current and a stale claim. Compare attempt identity and effects before and after a lost reply, duplicate report, restart and second distinct failure. Change presentation text without changing the evidence. |
| `just test-recording` | Use the [isolated recording services](../010-recording/quickstart.md). Compare the actual caller output, unacknowledged payload, committed rows and shared diagnostic fields, including the disabled and temporary cases. |

### Feature-specific Tier 1 live checks

Add bounded selectors `just live-evidence-admission` (T001), `just live-evidence-recovery` (T002), `just live-evidence-recording` (T003) and `just live-evidence-installed` (T004), at the existing real test callers. Each is an immediate exercise with a monotonic elapsed-time assertion of less than 120 seconds, including preparation, observed result and cleanup. For a send use the fast available model from the installed caller's supported model selection, a disposable authorized invocation and the single short prompt “Return ONLY ” followed by a generated marker. Record the selected model, provider request class/count, original message and response identity, outcome, and independent transport observation; require exactly one send and no duplicate dispatch when the same operation is retrieved. No repeated prompts, induced account restriction or long model task.

For admission, first verify a seeded valid future hold blocks the actual send at the initial decision with zero provider sends; verify one independent eligible real send and the unchanged control state. Replay catalogued limit observations through the local admission boundary for the long-clock cases, with independent counters for concurrent checks, spacing, failed/negative checks and all affected resources. A seeded hold is local evidence, not evidence of a provider limit.

For recovery, retrieve the same operation after deliberately losing the caller reply, match the real provider identity and verify zero replay sends. Replay the recorded qualifying and excluded failure facts locally across restart; do not fabricate a provider failure. For recording, use the immediate authorized Windows clipboard write/read round trip and compare the actual result and the two recording boundaries and diagnostic; no provider turn is needed for the clipboard action. For installed callers, exercise the short real send and the zero-send preparation refusal using the actual refreshed connector, and compare actual retained/retired consumers. Keep the broader existing 900-second installed exercise as separate acceptance.

On Windows, use the installed authorized Desktop caller and a disposable desktop session. Write a unique clipboard value and read it back. Compare the permitted bytes with the native clipboard. Check both recording destinations and the diagnostic report for that value and the other SC-03 exclusions. Include an ordinary result in the same batch.

Use [the installed caller exercise](../012-direct-conversations/quickstart.md) for direct delivery. Count the provider requests independently of the receipt. Require zero sends for proven pre-dispatch failures and one send per authorized turn. Use a disposable chat and match message identities before evaluating interrupted delivery. Inspect installed execution consumers and exercise any remaining independent closure path after changing ownership. Do not induce an account restriction.
