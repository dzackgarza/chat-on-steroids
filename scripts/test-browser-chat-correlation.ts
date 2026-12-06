import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { initDurableStore, flushDurable } from "../src/main/durable.js";
import { observeRequestCorrelation } from "../src/main/session/correlation.js";
import { initSessionStore } from "../src/main/session/store.js";

test("an app-originated empty-tool correlation restores in a new process", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cos-correlation-"));
  initDurableStore(directory);
  const requestId = "wfr_empty_tool";
  assert.equal(
    observeRequestCorrelation({
      requestId,
      conversationId: "conversation-a",
      sessionId: "session-one",
      messageId: "message-one",
      tool: "",
      observedAt: 1,
    }),
    "stored",
  );
  await flushDurable();
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      `
    import { initDurableStore } from './src/main/durable.ts';
    import { initSessionStore } from './src/main/session/store.ts';
    import { restoreRequestCorrelations, requestCorrelation } from './src/main/session/correlation.ts';
    initDurableStore(${JSON.stringify(directory)});
    initSessionStore(${JSON.stringify(directory)});
    await restoreRequestCorrelations();
    console.log(JSON.stringify(requestCorrelation(${JSON.stringify(requestId)})));
  `,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  const [status] = await once(child, "close");
  assert.equal(status, 0);
  assert.match(output, /"conversationId":"conversation-a"/);
});
