import { noteConversationPage, setBrowserCloser, setBrowserOpener, setBrowserTabs } from './bridge.js';
import { setSleepWakeDriver } from './session/sleep-wake.js';

type Target = { id?: string; type?: string; url?: string; title?: string };

const port = (): string => process.env.CHROME_DEVTOOLS_PORT || '9222';

const list = async (): Promise<Target[]> => {
  const response = await fetch(`http://127.0.0.1:${port()}/json/list`);
  if (!response.ok) throw new Error(`CDP /json/list answered ${response.status} ${response.statusText}`);
  return (await response.json()) as Target[];
};

let closing: Promise<void> = Promise.resolve();
const close = (id: string): Promise<void> => {
  const next = closing.then(async () => {
    const pages = (await list()).filter((target) => target.type === 'page');
    if (pages.length === 1 && pages[0]?.id === id) {
      const response = await fetch(`http://127.0.0.1:${port()}/json/new?about:blank`, { method: 'PUT' });
      if (!response.ok) throw new Error(`CDP /json/new answered ${response.status} ${response.statusText}`);
    }
    const response = await fetch(`http://127.0.0.1:${port()}/json/close/${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error(`CDP /json/close answered ${response.status} ${response.statusText}`);
  });
  closing = next.catch(() => undefined);
  return next;
};

export function configureCdpBrowser(): void {
  setBrowserOpener(async (url: string) => {
    try {
      const response = await fetch(`http://127.0.0.1:${port()}/json/new?${encodeURIComponent(url)}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`CDP returned HTTP ${response.status}: ${response.statusText}`);
      const opened = (await response.json().catch(() => null)) as { id?: unknown } | null;
      if (typeof opened?.id !== 'string' || !opened.id) throw new Error('CDP did not return the newly opened tab id');
      return opened.id;
    } catch (error) {
      throw new Error(`CDP browser opener on port ${port()} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  setBrowserCloser(async (url: string) => {
    const marker = new URL(url).searchParams.get('clf');
    if (!marker) throw new Error(`no command marker in ${url}`);
    for (const target of await list()) {
      if (target.type !== 'page' || !target.id || typeof target.url !== 'string') continue;
      const parsed = new URL(target.url);
      if (parsed.searchParams.get('clf') === marker || parsed.hash === `#clf=${encodeURIComponent(marker)}`) await close(target.id);
    }
  });
  setBrowserTabs({
    list: async () => (await list()).flatMap((target) => target.type === 'page' && typeof target.id === 'string' && typeof target.url === 'string' ? [{ id: target.id, url: target.url, title: target.title }] : []),
    close,
  });
}

const conversationPage = async (conversationId: string): Promise<Target | undefined> =>
  (await list()).find(
    (target) => target.type === 'page' && typeof target.url === 'string' && target.url.includes(`/c/${conversationId}`),
  );

export function configureCdpSleepWake(): void {
  setSleepWakeDriver({
    openConversationTab: async (conversationId, options) => {
      const existing = await conversationPage(conversationId);
      if (existing && !options?.remountExisting) return;
      if (existing?.id) await close(existing.id);
      const url = `https://chatgpt.com/c/${encodeURIComponent(conversationId)}`;
      const response = await fetch(`http://127.0.0.1:${port()}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
      if (!response.ok) throw new Error(`CDP /json/new answered ${response.status} ${response.statusText}`);
      const opened = (await response.json()) as { id?: unknown };
      if (typeof opened.id !== 'string') throw new Error('CDP /json/new did not return the id of the opened page');
      noteConversationPage(opened.id, conversationId);
    },
    closeConversationTab: async (conversationId) => {
      const tab = await conversationPage(conversationId);
      if (!tab?.id) throw new Error('no open tab is showing that conversation');
      await close(tab.id);
    },
  });
}
