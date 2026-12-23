# Technical debt of feature 006

| Source | Item |
|---|---|
| Analysis 0, E1 | No check shows the card of a held chat in the states `stale` and `inaccessible`; FR-007 gives them the display of `verified`, which T006 checks. No check of the interface sends a message and then reads the new counts (US1 scenario 4); T004 checks a new body stored through `storeBody` and a body that the Rust service stores. |
