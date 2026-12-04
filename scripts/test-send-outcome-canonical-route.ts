import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initConfigPath, loadConfig } from "../src/main/config";
import { durableRoot, initDurableStore } from "../src/main/durable";
import { recordChatObservations } from "../src/main/session/recorder";
import { initSessionStore } from "../src/main/session/store";
import { enableHeadlessSecretStore, initSecretsPath, setSecret } from "../src/main/secrets";

void (async () => {
  process.env.CLF_BRIDGE_PORTS = "0";
  const root = await mkdtemp(path.join(tmpdir(), "send-outcome-canonical-route-"));
  const provisional = "WEB:11111111-1111-4111-8111-111111111111";
  const canonical = "22222222-2222-4222-8222-222222222222";
  try {
    initConfigPath(root);
    initDurableStore(root);
    initSessionStore(root);
    initSecretsPath(root);
    enableHeadlessSecretStore();
    await loadConfig();
    const bridge = await import("../src/main/bridge");
    const port = await bridge.startBridge();
    if (port === null) throw new Error("bridge did not start");
    const token = (await readFile(path.join(durableRoot(), "local-token"), "utf8")).trim();
    const extensionToken = "canonical-route-extension-token";
    await setSecret("bridgeToken", extensionToken);
    bridge.setBrowserOpener(async () => "canonical-route-target");
    const headers = { authorization: `Bearer ${extensionToken}`, "content-type": "application/json", "x-extension-protocol": "9" };
    const queuedResponse = await fetch(`http://127.0.0.1:${port}/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: "Native primary bootstrap", verifyHorizonMs: 1 }),
    });
    const command = (await queuedResponse.json() as { command: { id: string } }).command;
    await fetch(`http://127.0.0.1:${port}/commands/redeem`, {
      method: "POST", headers,
      body: JSON.stringify({ id: command.id, client: "canonical-route-fixture" }),
    });
    await fetch(`http://127.0.0.1:${port}/commands/ack`, {
      method: "POST", headers,
      body: JSON.stringify({ id: command.id, status: "sent", conversationId: provisional, client: "canonical-route-fixture" }),
    });
    await fetch(`http://127.0.0.1:${port}/workstreams/routes`, {
      method: "POST", headers,
      body: JSON.stringify({ promotions: [{ from: provisional, to: canonical }] }),
    });
    await recordChatObservations(canonical, [
      { kind: "turn_start", time: Date.now(), turnId: "canonical-turn" },
      { kind: "turn_end", time: Date.now() + 1, turnId: "canonical-turn", outcome: "completed" },
    ], "extension");
    await new Promise(resolve => setTimeout(resolve, 5_500));
    const outcome = await fetch(`http://127.0.0.1:${port}/send/outcome?id=${encodeURIComponent(command.id)}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await outcome.json() as Record<string, unknown>;
    assert.equal(body.state, "sent_verified");
    assert.equal(body.commandId, command.id);
    assert.equal(body.conversationId, canonical);
    assert.equal(body.message, "Delivered: the recording shows the turn starting.");
  } finally {
    const bridge = await import("../src/main/bridge");
    bridge.setBrowserOpener(null);
    await bridge.shutdownBridge();
    await rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
