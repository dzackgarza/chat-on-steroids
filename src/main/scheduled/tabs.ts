const held = new Map<string, string>();

export function holdTab(targetId: string, purpose: string): void {
  held.set(targetId, purpose);
}

export function releaseTab(targetId: string): void {
  held.delete(targetId);
}

export function scheduledTabTargets(): string[] {
  return [...held.keys()];
}

let bridgeTabsInUse: () => number = () => 0;

export function setBridgeTabsInUse(source: () => number): void {
  bridgeTabsInUse = source;
}

export function bridgeCommandTabs(): number {
  return bridgeTabsInUse();
}

export function tryInProgress(): boolean {
  return [...held.values()].includes("run");
}

export function scheduledTabs(): Array<{ targetId: string; purpose: string }> {
  return [...held].map(([targetId, purpose]) => ({ targetId, purpose }));
}
