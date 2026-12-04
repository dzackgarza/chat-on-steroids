import type { BrowserChatSettings } from "../../shared/types.js";
import { recorderEvidence } from "./evidence.js";
import { startBrowserChat } from "./service.js";

export async function hostBrowserChat(settings: BrowserChatSettings | null): Promise<(() => Promise<void>) | null> {
  if (settings === null) return null;
  const service = await startBrowserChat({ ...settings, chromeFlags: [], loopback: true, evidence: recorderEvidence });
  return service.stop;
}
