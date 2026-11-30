# Design notes: `src/main/scheduled/tabs.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `held`

The browser tabs that scheduled work holds now. The tab count of the app includes them
(constitution, principle VI): a run's tab from `sending` to `sent`, and the reader's page
while reads are in progress.

## `scheduledTabTargets`

Target ids of the tabs that scheduled work holds, for the tab count.
