import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

void (async () => {
  process.env.CLF_BRIDGE_PORTS = "0";
  const { durableRoot, flushDurable, initDurableStore } = await import("../src/main/durable");
  const { initSessionStore } = await import("../src/main/session/store");
  const { initConfigPath, loadConfig, updateConfig } = await import("../src/main/config");
  const { enableHeadlessSecretStore, initSecretsPath } = await import("../src/main/secrets");
  const { resolvePath } = await import("../src/main/sandbox");
  const { reserveWorkstream, workstreamStatus } = await import("../src/main/workstreams");
  const bridge = await import("../src/main/bridge");
  const temp = await mkdtemp(path.join(tmpdir(), "native-primary-reservation-"));
  let release!: () => void;
  let signalEntered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { signalEntered = resolve; });
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let unlisten: (() => void) | undefined;
  let held: ReturnType<typeof reserveWorkstream> | undefined;
  try {
    initDurableStore(temp);
    initSessionStore(temp);
    initConfigPath(temp);
    initSecretsPath(temp);
    enableHeadlessSecretStore();
    await loadConfig();
    const approved = path.join(temp, "approved");
    await mkdir(path.join(approved, "primary"), { recursive: true });
    await mkdir(path.join(approved, "held"));
    const roots = [{ name: "approved", path: approved }];
    await updateConfig(config => ({ ...config, roots }));
    const port = await bridge.startBridge();
    assert.ok(port !== null && port !== 0);
    const token = (await readFile(path.join(durableRoot(), "local-token"), "utf8")).trim();
    const canonicalize = async (value: string) => (await resolvePath(roots, value)).real;
    assert.ok((await reserveWorkstream("existing-primary", "Existing owner", "existing-command", false, Date.now(), { binding: {
      workspace: "/approved/primary", requestId: "existing", conversationId: null, canonicalize,
    } })).ok);
    held = reserveWorkstream("held-reservation", "Independent reservation", "held-command", false, Date.now(), { binding: {
      workspace: "/approved/held", requestId: "held", conversationId: null,
      canonicalize: async value => { signalEntered(); await gate; return canonicalize(value); },
    } });
    await entered;
    const opened: string[] = [];
    let rejectedCommand: string | undefined;
    bridge.setBrowserOpener(async url => {
      opened.push(url);
      if (new URL(url).searchParams.get("clf") === rejectedCommand) release();
      return "isolated-browser-target";
    });
    unlisten = bridge.onBridgeChange(() => {
      if (rejectedCommand !== undefined) return;
      const first = bridge.pendingCommands()[0];
      if (!first) return;
      rejectedCommand = first.id;
      bridge.queueSend("independent-conversation", "Exercise independent delivery while reservation is unresolved.");
    });
    releaseTimer = setTimeout(release, 500);
    const response = await fetch(`http://127.0.0.1:${port}/workstreams/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        id: "conflicting-primary", workspace: "/approved/primary", requestId: "conflicting",
        conversationId: null, role: "orchestrator", autoAdvance: false, context: "Never send from a rejected association.",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "WORKSTREAM_PATH_TAKEN" });
    assert.ok((await held).ok);
    await flushDurable();
    assert.equal(workstreamStatus().some(row => row.id === "conflicting-primary"), false);
    assert.deepEqual(opened.filter(url => new URL(url).searchParams.get("clf") === rejectedCommand), [],
      "a rejected workspace reservation opened a browser command before its owner accepted the association");
    assert.equal(rejectedCommand, undefined, "a rejected workspace reservation published a send command");
    console.log("PASS: rejected native workspace reservation cannot publish or deliver a browser command");
  } finally {
    release();
    if (releaseTimer) clearTimeout(releaseTimer);
    unlisten?.();
    await held?.catch(() => undefined);
    bridge.setBrowserOpener(null);
    await bridge.shutdownBridge();
    await flushDurable();
    await rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
