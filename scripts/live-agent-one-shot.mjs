import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

export async function checkTemporaryWorker(agents) {
  const marker = "review-" + randomUUID();
  const spawned = await agents({
    action: "spawn",
    workers: [{ label: "Temporary reviewer", task: "Return exactly " + marker }],
  });
  assert.ok(!spawned.isError, spawned.content[0]?.text);
  const run = spawned.structuredContent?.run_id;
  assert.ok(run, "spawn must return the temporary worker run");
  for (const deadline = Date.now() + 600_000; Date.now() < deadline; await wait(2000)) {
    const reply = await agents({ action: "status", run_id: run });
    assert.ok(!reply.isError, reply.content[0]?.text);
    const status = reply.structuredContent;
    if (status.state === "finished") {
      assert.equal(status.result.trim(), marker);
      assert.equal(status.temporary, true);
      return;
    }
    assert.ok(["scheduled", "waiting", "sending", "sent", "working"].includes(status.state), JSON.stringify(status));
  }
  assert.fail("The calling agent did not receive the temporary worker's result.");
}

if (process.argv.includes("--live")) {
  const { readFile } = await import("node:fs/promises");
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const endpoint = (await readFile(join(homedir(), ".config/chat-on-steroids/mcp-url"), "utf8")).trim();
  const claim = process.env.COS_WORKSTREAM_ID;
  assert.ok(claim, "Set COS_WORKSTREAM_ID to an admitted ordinary workstream claim.");
  await checkTemporaryWorker(async (args) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "agents", arguments: { ...args, workstream_id: claim } } }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const payload = body.startsWith("{") ? body : body.split("\n").find(line => line.startsWith("data: "))?.slice(6);
    const message = JSON.parse(payload);
    assert.ok(message.result, message.error?.message);
    return message.result;
  });
}
