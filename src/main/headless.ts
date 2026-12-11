import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promises as fs, renameSync, rmSync, writeFileSync } from 'node:fs';
import {
  effectiveCapabilities,
  getConfig,
  initConfigPath,
  loadConfig,
  updateConfig
} from './config.js';
import { startMcpServer, tunnelProbeHeaders, type McpEndpoint } from './mcp/server.js';
import { startTunnel, type TunnelHandle } from './tunnel/index.js';
import { flushSessions, initSessionStore } from './session/store.js';
import { flushRecorder } from './session/recorder.js';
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
import { shutdownBridge, startBridge } from './bridge.js';
import { hostBrowserChat } from './browser-chat/host.js';
import { configureCdpBrowser, configureCdpSleepWake } from './cdp-browser.js';
import { restoreSleepWake, sleepWakeSettings } from './session/sleep-wake.js';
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
  const endpointFile = path.join(userDataDir, 'mcp-url');
  const publishEndpoint = (url: string): void => {
    const temporary = `${endpointFile}.${randomUUID()}`;
    try {
      writeFileSync(temporary, `${url}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, endpointFile);
    } finally {
      rmSync(temporary, { force: true });
    }
    console.log(`Public MCP endpoint ready. Read ${endpointFile} to configure ChatGPT.`);
  };

  if (externalBaseUrl) {
    const local = new URL(endpoint.url);
    publishEndpoint(`${externalBaseUrl}${local.pathname}`);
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
            publishEndpoint(report.publicUrl);
          } else if (report.detail) {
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

  configureCdpBrowser();
  configureCdpSleepWake();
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
  const stopBrowserChat = await hostBrowserChat(getConfig().browserChat);

  async function shutdown(): Promise<void> {
    console.log('\nShutting down headless daemon...');
    await shutdownBridge().catch(() => {});
    await stopBrowserChat?.().catch(() => {});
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
    await flushRecorder();
    await flushSessions();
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
