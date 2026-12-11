import { z } from "zod";
import { CdpConnection, CdpPage, type CdpEvent, type JsonObject } from "../scheduled/cdp.js";
import { clickStopInKeptPage } from "../scheduled/deliver.js";
import { streamStatus } from "../scheduled/reader.js";
import { holdTab, releaseTab } from "../scheduled/tabs.js";

export type StopOutcome =
  | { kind: "stopped"; facts: JsonObject }
  | { kind: "not_generating"; facts: JsonObject }
  | { kind: "not_confirmed"; facts: JsonObject }
  | { kind: "browser_not_reachable"; facts: JsonObject };

const CONTROL_WAIT_MS = 60_000;
const CONFIRM_WAIT_MS = 120_000;
const control = z.object({
  present: z.boolean(), enabled: z.boolean().optional(), visible: z.boolean().optional(),
  x: z.number().optional(), y: z.number().optional(),
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs: number, gone: () => boolean): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (gone() || Date.now() >= deadline) return null;
    await sleep(500);
  }
}

async function confirmed(conversation: string, clickedAt: number, facts: JsonObject): Promise<StopOutcome> {
  const ended = await waitFor(async () => {
    const status = await streamStatus(conversation);
    return status.ok && status.value !== "IS_STREAMING" ? Date.now() : null;
  }, CONFIRM_WAIT_MS, () => false);
  return ended === null
    ? { kind: "not_confirmed", facts: { ...facts, step: "the stream status stayed streaming after the stop control was used", clickedAt } }
    : { kind: "stopped", facts: { ...facts, clickedAt, confirmedAfterMs: ended - clickedAt } };
}

export async function stopTurn(conversation: string, keptPage: string | null = null): Promise<StopOutcome> {
  const before = await streamStatus(conversation);
  if (before.ok && before.value !== "IS_STREAMING") return { kind: "not_generating", facts: { streamStatus: before.value } };
  const kept = keptPage === null ? null : await clickStopInKeptPage(keptPage, conversation);
  if (kept?.kind === "clicked") return confirmed(conversation, kept.at, { page: "kept" });
  const keptFacts: JsonObject = kept === null ? { kept: "none asked" } : { kept: kept.kind, ...kept.facts };
  const connected = await CdpConnection.open();
  if (!connected.ok) return { kind: "browser_not_reachable", facts: { message: connected.message } };
  const made = await CdpPage.open(connected.connection);
  if (!made.ok) {
    connected.connection.close();
    return { kind: "browser_not_reachable", facts: { step: made.kind, message: made.message } };
  }
  const page = made.page;
  holdTab(page.targetId, "run");
  let gone: string | null = null;
  const stop = page.subscribe((event: CdpEvent) => {
    if (event.method === "Inspector.detached" || event.method === "Inspector.targetCrashed" || event.method === "Connection.closed")
      gone ??= event.method;
  });
  const isGone = (): boolean => gone !== null;
  try {
    const navigated = await page.send("Page.navigate", { url: `https://chatgpt.com/c/${conversation}` });
    if (!navigated.ok) return { kind: "browser_not_reachable", facts: { step: "Page.navigate", message: navigated.message } };
    let world: number | null = null;
    const shown = await waitFor(async () => {
      world ??= await page.selectorWorld();
      if (world === null) return null;
      const read = await page.evaluateWithSelectors(world, "CLF_DOM.stopControl()");
      const parsed = read.ok ? control.safeParse(read.value) : null;
      return parsed?.success && parsed.data.present && parsed.data.enabled && parsed.data.visible ? parsed.data : null;
    }, CONTROL_WAIT_MS, isGone);
    if (shown === null || shown.x === undefined || shown.y === undefined) {
      const after = await streamStatus(conversation);
      return after.ok && after.value !== "IS_STREAMING"
        ? { kind: "not_generating", facts: { step: "the turn ended before the stop", gone } }
        : { kind: "not_confirmed", facts: { step: "the page showed no stop control", gone, world, ...keptFacts } };
    }
    await page.send("Page.bringToFront");
    const clickedAt = Date.now();
    for (const type of ["mousePressed", "mouseReleased"])
      await page.send("Input.dispatchMouseEvent", { type, x: shown.x, y: shown.y, button: "left", clickCount: 1 });
    return await confirmed(conversation, clickedAt, { page: "opened" });
  } finally {
    stop();
    releaseTab(page.targetId);
    const closed = await page.close();
    connected.connection.close();
    if (!closed.ok) throw new Error(`The stop could not close its page ${page.targetId}: ${closed.message}`);
  }
}
