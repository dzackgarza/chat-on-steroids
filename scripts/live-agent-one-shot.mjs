import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

export async function checkTemporaryWorker(agents, { marker = "review-" + randomUUID(), task = "Return exactly " + marker, explicit = false } = {}) {
  const spawned = await agents({
    action: "spawn",
    ...(explicit ? { temporary: true } : {}),
    workers: [{ label: "Temporary reviewer", task }],
  });
  assert.ok(!spawned.isError, spawned.content[0]?.text);
  const run = spawned.structuredContent?.run_id;
  assert.ok(run, "spawn must return the temporary worker run");
  for (const deadline = Date.now() + 600_000; Date.now() < deadline; await wait(2000)) {
    const reply = await agents({ action: "status", run_id: run });
    assert.ok(!reply.isError, reply.content[0]?.text);
    const status = reply.structuredContent;
    if (status.state === "finished") {
      assert.equal(status.result?.trim(), marker, JSON.stringify(status));
      assert.equal(status.temporary, true);
      return run;
    }
    assert.ok(["scheduled", "waiting", "sending", "sent", "working"].includes(status.state), JSON.stringify(status));
  }
  assert.fail("The calling agent did not receive the temporary worker's result.");
}

if (process.argv.includes("--live")) {
  const { readFile, writeFile, unlink, stat } = await import("node:fs/promises");
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const data = process.env.COS_DATA_DIR ?? join(homedir(), ".config/chat-on-steroids");
  const endpoint = new URL((await readFile(join(data, "mcp-url"), "utf8")).trim());
  if (process.env.COS_MCP_LOCAL_ORIGIN) {
    const local = new URL(process.env.COS_MCP_LOCAL_ORIGIN);
    endpoint.protocol = local.protocol;
    endpoint.host = local.host;
  }
  let sequence = 0;
  async function call(name, args) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++sequence, method: "tools/call", params: { name, arguments: args } }),
      signal: AbortSignal.timeout(120_000),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const payload = body.startsWith("{") ? body : body.split("\n").find(line => line.startsWith("data: "))?.slice(6);
    const message = JSON.parse(payload);
    assert.ok(message.result, message.error?.message);
    return message.result;
  }
  const agentCall = (claim, args) => call("agents", { ...args, workstream_id: claim });
  const claim = process.env.COS_WORKSTREAM_ID;
  if (claim) {
    await checkTemporaryWorker(args => agentCall(claim, args));
  } else {
    const workspace = process.env.COS_LIVE_WORKSPACE ?? "/chat-on-steroids";
    const localToken = (await readFile(join(data, "state/local-token"), "utf8")).trim();
    const bridge = process.env.COS_BRIDGE_URL ?? "http://127.0.0.1:8765";
    const fixture = ".specify/workflows/runs/live-one-shot-" + randomUUID() + ".txt";
    const marker = "review-" + randomUUID();
    const task = "Read the file " + workspace + "/" + fixture + " using Core read in your claimed workspace. Return exactly the text in the file, without formatting.";
    const owners = [];
    async function owner(role) {
      const name = "live-one-shot-" + role + "-" + randomUUID().slice(0, 8);
      const result = await call("workstream", { action: "start", workstream: name, path: workspace });
      assert.ok(!result.isError, result.content[0]?.text);
      const id = result.content[0].text.match(/Workstream claim:\s*(\S+)/)?.[1];
      assert.ok(id, "no workstream claim returned");
      owners.push({ name, claim: id });
      const rules = await call("read", { paths: [workspace + "/AGENTS.md"], workstream_id: id });
      assert.ok(!rules.isError, rules.content[0]?.text);
      if (role === "orchestrator") {
        const response = await fetch(bridge + "/workstreams/role", {
          method: "POST",
          headers: { authorization: "Bearer " + localToken, "content-type": "application/json" },
          body: JSON.stringify({ id: name, role }),
        });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).configured, true);
      }
      return id;
    }
    async function verifyEvidence(run) {
      const log = (await readFile(join(data, "state/scheduled-runs", run + ".jsonl"), "utf8"))
        .trim().split("\n").map(JSON.parse);
      assert.ok(log.some(entry => entry.facts?.stage === "temporary_request_verified"),
        "no actual Temporary Chat request evidence");
      assert.ok(log.some(entry => entry.to === "finished" && entry.facts?.confirmedBy === "message_stream_complete"),
        "no captured Temporary Chat completion evidence");
      const snapshot = async name => JSON.parse(await readFile(join(data, "state", name + ".json"), "utf8"));
      const finished = (await snapshot("scheduled-runs")).runs.find(row => row.id === run);
      assert.ok(finished?.requestedBy && finished.workstream && finished.task, "missing one-shot resource identities");
      const profiles = log.filter(entry => entry.facts?.stage === "challenge_profile_opened").map(entry => entry.facts);
      const targets = log.filter(entry => entry.facts?.stage === "tab_opened").map(entry => entry.facts.targetId);
      assert.ok(profiles.length > 0 || targets.length > 0, "missing actual browser resource identities");
      async function exists(path) {
        try { await stat(path); return true; }
        catch (error) { if (error.code === "ENOENT") return false; throw error; }
      }
      let counts;
      for (const deadline = Date.now() + 30_000; Date.now() < deadline; await wait(1000)) {
        const tasks = (await snapshot("scheduled-tasks")).tasks.filter(task => task.id === finished.task);
        const claims = (await snapshot("workstreams")).rows.filter(row => row.id === finished.workstream && !row.claimReleased);
        const profileCount = (await Promise.all(profiles.map(({ profile }) => exists(profile)))).filter(Boolean).length;
        let processCount = 0;
        for (const { profile, pid } of profiles) {
          if (typeof pid !== "number") continue;
          try {
            if ((await readFile("/proc/" + pid + "/cmdline", "utf8")).split("\0").includes("--user-data-dir=" + profile)) processCount++;
          } catch (error) { if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error; }
        }
        let tabCount = 0;
        if (targets.length) {
          const response = await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(5000) });
          assert.equal(response.status, 200);
          tabCount = (await response.json()).filter(tab => targets.includes(tab.id)).length;
        }
        counts = { workerSlots: tasks.filter(task => task.requestedBy === finished.requestedBy).length,
          tasks: tasks.length, claims: claims.length, profiles: profileCount, processes: processCount, tabs: tabCount };
        if (Object.values(counts).every(count => count === 0)) break;
      }
      assert.deepEqual(counts, { workerSlots: 0, tasks: 0, claims: 0, profiles: 0, processes: 0, tabs: 0 }, "one-shot resources not released");
      console.log("PASS resource release", run, JSON.stringify(counts));
    }
    await writeFile(fixture, marker + "\n", { flag: "wx", mode: 0o600 });
    try {
      const ordinary = await owner("ordinary");
      const other = await owner("unrelated");
      const orchestrator = await owner("orchestrator");
      for (const [role, caller, explicit] of [["ordinary", ordinary, false], ["orchestrator", orchestrator, true]]) {
        let lastState;
        const run = await checkTemporaryWorker(async args => {
          const result = await agentCall(caller, args);
          if (args.action === "spawn" && !result.isError) {
            const runId = result.structuredContent?.run_id;
            console.log(role, "spawned", runId);
            const denied = await agentCall(other, { action: "status", run_id: runId });
            assert.ok(denied.isError, "unrelated caller could retrieve another workstream's result");
          }
          if (args.action === "status" && result.structuredContent?.state !== lastState) {
            lastState = result.structuredContent?.state;
            console.log(role, "status", JSON.stringify(result.structuredContent));
          }
          return result;
        }, { marker, task, explicit });
        await verifyEvidence(run);
        console.log("PASS", role, "workspace read, Temporary Chat, full result and ownership", run);
      }
    } finally {
      for (const { name, claim: id } of owners.reverse()) {
        const result = await call("workstream", { action: "done", workstream: name, workstream_id: id, statement: "Disposable live regression caller finished." });
        assert.ok(!result.isError, result.content[0]?.text);
      }
      await unlink(fixture);
    }
  }
}
