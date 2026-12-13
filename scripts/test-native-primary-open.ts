import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

void (async () => {
  process.env.CLF_BRIDGE_PORTS = "0";
  const { durableRoot, flushDurable, initDurableStore } = await import("../src/main/durable");
  const { initSessionStore } = await import("../src/main/session/store");
  const { initConfigPath, loadConfig, updateConfig } = await import("../src/main/config");
  const { enableHeadlessSecretStore, initSecretsPath } = await import("../src/main/secrets");
  const { resolvePath } = await import("../src/main/sandbox");
  const { reserveWorkstream, startWorkstream } = await import("../src/main/workstreams");
  const bridge = await import("../src/main/bridge");
  const temp = await mkdtemp(path.join(tmpdir(), "native-primary-open-"));
  try {
    initDurableStore(temp);
    initSessionStore(temp);
    initConfigPath(temp);
    initSecretsPath(temp);
    enableHeadlessSecretStore();
    await loadConfig();
    const workspace = path.join(temp, "approved");
    await mkdir(workspace);
    const roots = [{ name: "approved", path: workspace }];
    await updateConfig(config => ({ ...config, roots }));
    const port = await bridge.startBridge();
    assert.ok(port !== null && port !== 0);
    const token = (await readFile(path.join(durableRoot(), "local-token"), "utf8")).trim();
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const conversation = "11111111-1111-4111-8111-111111111111";
    assert.ok((await reserveWorkstream("primary", "Native primary", "original-command", false, Date.now(), { binding: {
      workspace: "/approved", requestId: "original", conversationId: conversation,
      canonicalize: async value => (await resolvePath(roots, value)).real,
    } })).ok);
    const abort = new AbortController();
    const opened: string[] = [];
    bridge.setBrowserOpener(async url => {
      opened.push(url);
      abort.abort();
      return "exact-redirected-sign-in-target";
    });
    await assert.rejects(fetch(`http://127.0.0.1:${port}/workstreams/open`, {
      method: "POST", headers, signal: abort.signal,
      body: JSON.stringify({ id: "primary", workspace, conversationId: conversation }),
    }), { name: "AbortError" });
    const response = await fetch(`http://127.0.0.1:${port}/workstreams`, { headers, signal: AbortSignal.timeout(10_000) });
    assert.equal(response.status, 200);
    const observed = await response.json() as { workstreams: Array<{ id: string; conversationId: string; targetId: string | null }> };
    assert.deepEqual(opened, [`https://chatgpt.com/c/${conversation}`]);
    assert.equal(observed.workstreams.length, 1);
    assert.equal(observed.workstreams[0]?.conversationId, conversation);
    assert.equal(observed.workstreams[0]?.targetId, "exact-redirected-sign-in-target",
      "the native owner must retain the exact reopened target when its response is lost");
    assert.deepEqual(bridge.pendingCommands(), []);
    console.log("PASS: native exact-target observation survives a lost reopen response without another send");
    const shared = path.join(workspace, "shared");
    const first = await mkdtemp(path.join(workspace, "first-"));
    const second = await mkdtemp(path.join(workspace, "second-"));
    await symlink(first, shared, "junction");
    const ids = ["review-one", "review-two"];
    for (const id of ids) assert.ok((await startWorkstream(id, "/approved/shared")).ok);
    const checkShared = async (expected: string) => {
      const reply = await fetch(`http://127.0.0.1:${port}/workstreams`, { headers });
      assert.equal(reply.status, 200);
      const { workstreams } = await reply.json() as {
        workstreams: Array<{ id: string; canonicalWorkspace: string | null; workspaceError: string | null }>;
      };
      const canonical = await realpath(expected);
      for (const id of ids) {
        const row = workstreams.find(entry => entry.id === id);
        assert.ok(row);
        assert.equal(row.canonicalWorkspace, canonical);
        assert.equal(row.workspaceError, null);
      }
    };
    await checkShared(first);
    await rename(shared, path.join(workspace, "previous"));
    await symlink(second, shared, "junction");
    await checkShared(second);
    console.log("PASS: both workstreams follow the current directory link on each request");
  } finally {
    bridge.setBrowserOpener(null);
    await bridge.shutdownBridge();
    await flushDurable();
    await rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
