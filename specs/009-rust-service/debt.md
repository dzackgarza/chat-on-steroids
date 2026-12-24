# Debt

| Finding | Place | Correction |
| --- | --- | --- |
| The acceptance of 010 T004 says "Coordinate #10 refresh". This can be read as a wait for issue #10, which itself waits for #12 | `specs/010-recording/tasks.md`, T004 | State there that the unit refreshes the connector itself. #10 keeps its wider checks |
| The description of 008 T005 requires the receipts of an issue of another repository, and its `prerequisites` do not name it | `specs/008-*/tasks.md`, T005 | When 008 T005 starts, check that issue and link its task if work is open |
