# Technical debt of feature 006

| Source | Item |
|---|---|
| Analysis 0, E1 | No check shows the card of a held chat in the states `stale` and `inaccessible`; FR-007 gives them the display of `verified`, which T006 checks. No check of the interface sends a message and then reads the new counts (US1 scenario 4); T004 checks a new body stored through `storeBody`, which every store path uses. |
| Analysis 0, A1 | The statement that a hover makes no request is in FR-009, US1 scenario 5 and SC-002. |
