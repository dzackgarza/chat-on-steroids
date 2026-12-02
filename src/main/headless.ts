import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  effectiveCapabilities,
  getConfig,
  initConfigPath,
  loadConfig,
  updateConfig
} from './config.js';
import { startMcpServer, tunnelProbeHeaders, type McpEndpoint } from './mcp/server.js';
import { startTunnel, type TunnelHandle } from './tunnel/index.js';
import { initSessionStore } from './session/store.js';
import { restoreRequestCorrelations } from './session/correlation.js';
import { initDurableStore, readDurable, writeDurableNow, writeDurableSoon } from './durable.js';
import {
  onRetiredWorkersPersist,
  onRetiredWorkersPersistNow,
  onSwarmPersist,
  onSwarmPersistNow,
  pauseSwarmForDisable,
  restoreRetiredWorkers,
  restoreSwarm,
  snapshotRetiredWorkers,
  snapshotSwarm,
  type RetiredWorkersSnapshot,
  type SwarmSnapshot
} from './agents.js';
import { APP_VERSION } from './version.js';
import { setBrowserCloser, setBrowserOpener, setBrowserTabs, shutdownBridge, startBridge } from './bridge.js';
import { restoreSleepWake, setSleepWakeDriver, sleepWakeSettings } from './session/sleep-wake.js';
import { stopExecReaper } from './exec-reaper.js';
import { unifiedExecManager } from './codex/manager.js';
import { enableHeadlessSecretStore, initSecretsPath } from './secrets.js';
import { enableConsoleFailureEcho } from './logger.js';

async function main(): Promise<void> {
  enableConsoleFailureEcho();
  console.log(`Starting Chat On Steroids v${APP_VERSION} (Headless Daemon)...`);

  const userDataDir = process.env.COS_DATA_DIR || path.join(os.homedir(), '.config', 'chat-on-steroids');
  await fs.mkdir(userDataDir, { recursive: true });

  initConfigPath(userDataDir);
  initSecretsPath(userDataDir);
  enableHeadlessSecretStore();
  initSessionStore(userDataDir);
  initDurableStore(userDataDir);

  if (!process.env.COS_TOKEN) {
    const tokenFile = path.join(userDataDir, 'token');
    try {
      const stored = (await fs.readFile(tokenFile, 'utf8')).trim();
      if (stored) process.env.COS_TOKEN = stored;
    } catch {
    }
  }

  await loadConfig();

  await restoreRequestCorrelations();

  const currentConfig = getConfig();
  if (currentConfig.roots.length === 0) {
    const defaultRoot = process.env.COS_ROOT || os.homedir();
    console.log(`Configuring default approved root: ${defaultRoot}`);
    await updateConfig((latest) => ({
      ...latest,
      roots: [{ name: 'home', path: defaultRoot }],
      tunnel: {
        ...latest.tunnel,
        kind: 'cloudflared'
      }
    }));
  }

  const liveConfig = getConfig();
  console.log('Approved roots:', liveConfig.roots.map((r) => `${r.name} -> ${r.path}`).join(', '));
  console.log('Tunnel provider:', liveConfig.tunnel.kind);

  console.log('Starting local MCP server...');
  const endpoint: McpEndpoint = await startMcpServer(() => {
    const live = getConfig();
    return {
      roots: live.roots,
      caps: effectiveCapabilities(live),
      readOnly: live.readOnly,
      privacyScreenshots: false
    };
  });

  console.log(`Local MCP endpoint listening on port ${endpoint.port}`);

  let tunnelHandle: TunnelHandle | null = null;
  const externalBaseUrl = process.env.COS_EXTERNAL_URL?.replace(/\/+$/, '');

  if (externalBaseUrl) {
    const local = new URL(endpoint.url);
    const publicUrl = `${externalBaseUrl}${local.pathname}`;
    console.log('\n======================================================');
    console.log('Chat On Steroids Headless MCP Server is LIVE!');
    console.log('Public MCP URL for ChatGPT:');
    console.log(publicUrl);
    console.log('======================================================\n');
  } else {
    console.log('Starting Cloudflare tunnel...');
    try {
      tunnelHandle = await startTunnel({
        localUrl: endpoint.url,
        settings: liveConfig.tunnel,
        apiKey: null,
        discoveryHeaders: tunnelProbeHeaders(),
        label: 'core',
        report: (report) => {
          if (report.publicUrl) {
            console.log('\n======================================================');
            console.log('Chat On Steroids Headless MCP Server is LIVE!');
            console.log('Public MCP URL for ChatGPT:');
            console.log(report.publicUrl);
            console.log('======================================================\n');
          }
          if (report.detail) {
            console.log(`[Tunnel] ${report.state}: ${report.detail}`);
          }
        }
      });
    } catch (err) {
      console.error('Failed to start tunnel:', err);
      await endpoint.stop();
      process.exit(1);
    }
  }

  setBrowserOpener(async (url: string) => {
    const devtoolsPort = process.env.CHROME_DEVTOOLS_PORT || '9222';
    try {
      const res = await fetch(`http://127.0.0.1:${devtoolsPort}/json/new?${encodeURIComponent(url)}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok)
        throw new Error(`CDP returned HTTP ${res.status}: ${res.statusText}`);
      const opened = (await res.json().catch(() => null)) as { id?: unknown } | null;
      if (typeof opened?.id !== 'string' || !opened.id)
        throw new Error('CDP did not return the newly opened tab id');
      return opened.id;
    } catch (err) {
      throw new Error(`CDP browser opener on port ${devtoolsPort} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  let closing: Promise<void> = Promise.resolve();
  const closePage = (devtoolsPort: string, id: string): Promise<void> => {
    const next = closing.then(() => closeOnePage(devtoolsPort, id));
    closing = next.catch(() => undefined);
    return next;
  };
  const closeOnePage = async (devtoolsPort: string, id: string): Promise<void> => {
    const listed = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`);
    if (!listed.ok) throw new Error(`CDP /json/list answered ${listed.status} ${listed.statusText}`);
    const pages = ((await listed.json()) as Array<{ id?: string; type?: string }>).filter(
      (target) => target.type === 'page',
    );
    if (pages.length === 1 && pages[0]?.id === id) {
      const opened = await fetch(`http://127.0.0.1:${devtoolsPort}/json/new?about:blank`, { method: 'PUT' });
      if (!opened.ok) throw new Error(`CDP /json/new answered ${opened.status} ${opened.statusText}`);
    }
    const closed = await fetch(`http://127.0.0.1:${devtoolsPort}/json/close/${encodeURIComponent(id)}`);
    if (!closed.ok) throw new Error(`CDP /json/close answered ${closed.status} ${closed.statusText}`);
  };

  setBrowserCloser(async (url: string) => {
    const devtoolsPort = process.env.CHROME_DEVTOOLS_PORT || '9222';
    const marker = new URL(url).searchParams.get('clf');
    if (!marker) throw new Error(`no command marker in ${url}`);
    const listed = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`);
    if (!listed.ok) throw new Error(`CDP /json/list answered ${listed.status} ${listed.statusText}`);
    const targets = (await listed.json()) as Array<{ id?: string; type?: string; url?: string }>;
    for (const target of targets) {
      if (target.type !== 'page' || !target.id || typeof target.url !== 'string') continue;
      let carries = false;
      try {
        const opened = new URL(target.url);
        carries = opened.searchParams.get('clf') === marker || opened.hash === `#clf=${encodeURIComponent(marker)}`;
      } catch {
        continue;
      }
      if (!carries) continue;
      await closePage(devtoolsPort, target.id);
    }
  });

  setBrowserTabs({
    list: async () => {
      const devtoolsPort = process.env.CHROME_DEVTOOLS_PORT || '9222';
      const listed = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`);
      if (!listed.ok) throw new Error(`CDP /json/list answered ${listed.status} ${listed.statusText}`);
      const targets = (await listed.json()) as Array<{ id?: string; type?: string; url?: string; title?: string }>;
      return targets.flatMap((target) =>
        target.type === 'page' && typeof target.id === 'string' && typeof target.url === 'string'
          ? [{ id: target.id, url: target.url, title: target.title }]
          : [],
      );
    },
    close: async (id: string) => {
      const devtoolsPort = process.env.CHROME_DEVTOOLS_PORT || '9222';
      await closePage(devtoolsPort, id);
    },
  });

  setSleepWakeDriver({
    openConversationTab: async (
      conversationId: string,
      options?: { remountExisting?: boolean },
    ) => {
      const devtoolsPort = process.env.CHROME_DEVTOOLS_PORT || '9222';
      const url = `https://chatgpt.com/c/${encodeURIComponent(conversationId)}`;
      const listed = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`);
      if (!listed.ok) throw new Error(`CDP /json/list answered ${listed.status} ${listed.statusText}`);
      const targets = (await listed.json()) as Array<{ id?: string; type?: string; url?: string }>;
      const existing = targets.find(
        (target) =>
          target.type === 'page' &&
          typeof target.url === 'string' &&
          target.url.includes(`/c/${conversationId}`)
      );
      if (existing && !options?.remountExisting) return;
      if (existing?.id) await closePage(devtoolsPort, existing.id);
      const res = await fetch(`http://127.0.0.1:${devtoolsPort}/json/new?${encodeURIComponent(url)}`, {
        method: 'PUT'
      });
      if (!res.ok) throw new Error(`CDP /json/new answered ${res.status} ${res.statusText}`);
    },
    closeConversationTab: async (conversationId: string) => {
      const devtoolsPort = process.env.CHROME_DEVTOOLS_PORT || '9222';
      const listed = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`);
      if (!listed.ok) throw new Error(`CDP /json/list answered ${listed.status} ${listed.statusText}`);
      const targets = (await listed.json()) as Array<{ id?: string; type?: string; url?: string }>;
      const tab = targets.find(
        (target) =>
          target.type === 'page' && typeof target.url === 'string' && target.url.includes(`/c/${conversationId}`)
      );
      if (!tab?.id) throw new Error('no open tab is showing that conversation');
      await closePage(devtoolsPort, tab.id);
    }
  });
  await restoreSleepWake();
  if (sleepWakeSettings().enabled) {
    console.log('Sleep/wake tab architecture is ENABLED (sleepWake.enabled in config.json).');
  }

  onSwarmPersist(() => writeDurableSoon('swarm', snapshotSwarm()));
  onSwarmPersistNow((snapshot) => writeDurableNow('swarm', snapshot));
  onRetiredWorkersPersist(() => writeDurableSoon('retired-workers', snapshotRetiredWorkers()));
  onRetiredWorkersPersistNow((snapshot) => writeDurableNow('retired-workers', snapshot));
  restoreRetiredWorkers(await readDurable<RetiredWorkersSnapshot>('retired-workers'));
  restoreSwarm(await readDurable<SwarmSnapshot>('swarm'));
  if (!getConfig().multiAgent.enabled) {
    pauseSwarmForDisable('multi-agent mode is disabled');
    await writeDurableNow('swarm', snapshotSwarm());
  }

  const bridgePort = await startBridge();
  if (bridgePort) {
    console.log(`Local bridge listening on port ${bridgePort}`);
  }

  async function shutdown(): Promise<void> {
    console.log('\nShutting down headless daemon...');
    await shutdownBridge().catch(() => {});
    if (tunnelHandle) {
      await tunnelHandle.stop().catch(() => {});
    }
    await endpoint.stop().catch(() => {});
    stopExecReaper();
    await unifiedExecManager.terminateAllProcesses().catch((err) => {
      console.warn(
        `Failed to terminate exec sessions during shutdown: ${err instanceof Error ? err.message : String(err)}`
      );
    });
    console.log('Shutdown complete.');
    process.exit(0);
  }

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main().catch((err) => {
  console.error('Fatal error in headless daemon:', err);
  process.exit(1);
});
