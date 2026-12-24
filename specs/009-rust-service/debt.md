# Debt

| Finding | Place | Correction |
| --- | --- | --- |
| The acceptance of 010 T004 says "Coordinate #10 refresh". This can be read as a wait for issue #10, which itself waits for #12 | `specs/010-recording/tasks.md`, T004 | State there that the unit refreshes the connector itself. #10 keeps its wider checks |
| The description of 008 T005 requires the receipts of an issue of another repository, and its `prerequisites` do not name it | `specs/008-*/tasks.md`, T005 | When 008 T005 starts, check that issue and link its task if work is open |
| Two places find the state of the Desktop helper in the text of an error, although `Refusal` holds `error_code` | `service/src/computer/mod.rs`, `window_gone`; `service/src/computer/tools.rs`, the reply without a window in front | Compare `error_code` of the `Refusal`, with a Windows check of both cases |
