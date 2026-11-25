/**
 * The browser tabs that scheduled work holds now. The tab count of the app includes them
 * (constitution, principle VI): a run's tab from `sending` to `sent`, and the reader's page
 * while reads are in progress.
 */
const held = new Map<string, string>();

export function holdTab(targetId: string, purpose: string): void {
  held.set(targetId, purpose);
}

export function releaseTab(targetId: string): void {
  held.delete(targetId);
}

/** Target ids of the tabs that scheduled work holds, for the tab count. */
export function scheduledTabTargets(): string[] {
  return [...held.keys()];
}

export function scheduledTabs(): Array<{ targetId: string; purpose: string }> {
  return [...held].map(([targetId, purpose]) => ({ targetId, purpose }));
}
