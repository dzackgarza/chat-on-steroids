# Verify the evidence at the caller

Use one prepared selector per edit. The local checks have a 60-second bound and need no upstream sends. The exact comparisons are in [SC-01 through SC-04](spec.md#measurable-outcomes).

| Check | Independent observation |
|---|---|
| `just test-chat-send` | Start separate profiles with known control rows. Compare admission, rate-only and usage signals, calculated and provider deadlines, unaffected commands and the first decision after restart. Use retained provider observations for long holds. |
| `just test-chat-worker` | Exercise a current and a stale claim. Compare attempt identity and effects before and after a lost reply, duplicate report, restart and second distinct failure. Change presentation text without changing the evidence. |
| `just test-recording` | Use the [isolated recording services](../010-recording/quickstart.md). Compare the actual caller output, unacknowledged payload, committed rows and shared diagnostic fields, including the disabled and temporary cases. |

On Windows, use the installed authorized Desktop caller and a disposable desktop session. Write a unique clipboard value and read it back. Compare the permitted bytes with the native clipboard. Check both recording destinations and the diagnostic report for that value and the other SC-03 exclusions. Include an ordinary result in the same batch.

Use [the installed caller exercise](../012-direct-conversations/quickstart.md) for direct delivery. Count the provider requests independently of the receipt. Require zero sends for proven pre-dispatch failures and one send per authorized turn. Use a disposable chat and match message identities before evaluating interrupted delivery. Inspect installed execution consumers and exercise any remaining independent closure path after changing ownership. Do not induce an account restriction.
