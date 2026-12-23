# Technical debt of feature 006

| Source | Item |
|---|---|
| Analysis 0, E1 | No check shows the card of a held chat in the states `stale` and `inaccessible`; FR-007 gives them the display of `verified`, which T006 checks. No check of the interface sends a message and then reads the new counts (US1 scenario 4); T004 checks a new body stored through `storeBody` and a body that the Rust service stores. |
| Specification review 1 (run dee8abc9), D1 | The counts come from the projection `browserChatBodyFrom`, which 003 T044 changes (component replies). `chat.read_at` does not record the projection, so each later change of the projection must delete the stored counts (all rows of `chat_stats`); the service then computes them again (FR-005). |
| Convergence (run dee8abc9) | FR-001 names the project rows of Pinned. The interface saves a project pin but draws no project row in Pinned (`Sidebar.svelte` lists `$pinnedChats` only), so there is no row to hover. The row itself is a requirement of feature 003 (ui.md section 2, row Pinned), in its open task T029. When T029 draws the row, it uses `CosStatsCard.svelte` with the `stats` of the project, as `RecursiveFolder.svelte` does. |
| Audit 1 (run dee8abc9), D2 | After one single pointer jump out of a row, with no pointer move between, the card can stay open until the next pointer move (FR-001). bits-ui closes the card from pointer moves. The next move closes it. |
