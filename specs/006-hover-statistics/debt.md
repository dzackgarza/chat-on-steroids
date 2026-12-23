# Technical debt of feature 006

| Source | Item |
|---|---|
| Analysis 0, E1 | No check shows the card of a held chat in the states `stale` and `inaccessible`; FR-007 gives them the display of `verified`, which T006 checks. No check of the interface sends a message and then reads the new counts (US1 scenario 4); T004 checks a new body stored through `storeBody` and a body that the Rust service stores. |
| Specification review 1 (run dee8abc9), D1 | The counts come from the projection `browserChatBodyFrom`, which 003 T044 changes (component replies). The order is 003 T044 before 006 T004. `chat.read_at` does not record the projection, so each later change of the projection must delete the stored counts (all rows of `chat_stats`); the service then computes them again (FR-005). |
