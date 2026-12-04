# Technical debt of feature 006

| Source | Item |
|---|---|
| Analysis 0, E1 | No check shows the card of a held chat in the states `stale` and `inaccessible`; FR-007 gives them the display of `verified`, which T006 checks. No check of the interface sends a message and then reads the new counts (US1 scenario 4); T004 checks a new body stored through `storeBody`, which every store path uses. |
| Analysis 0, L1 | Whether a `confirmedRemoved` chat shows in a view of FR-001 is not established (`summaries` of `replica.ts` leaves it out of the sidebar); FR-007 gives it the display of a held or not-held chat if it does. |
