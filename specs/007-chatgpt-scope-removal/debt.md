# Technical debt of feature 007

| Source | Item |
|---|---|
| Analysis 0, U2 | Help article 8914046 is cited by its URL and the date of the read, not by a fixed revision; research.md states its content. |
| Design review 2, D3 | The project home has its own button Change folder icon (`FolderPlaceholder.svelte`). The service does not store an icon. |
| Design review 2, D4 | The row Rename project of ui.md section 13 (feature 003) shows as "not available yet" beside Edit, which now changes only the name. The task that gives Rename project its dialog uses this dialog in the place of Edit. |
