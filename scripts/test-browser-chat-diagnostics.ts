import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("browser chat process diagnostics do not repeat upstream text", async () => {
  const marker = `Temporary diagnostic ${crypto.randomUUID()}`;
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "cos-browser-diagnostics-"),
  );
  const config = path.join(directory, "config/chat-on-steroids");
  await mkdir(config, { recursive: true });
  await writeFile(
    path.join(config, "chatgpt-session.json"),
    JSON.stringify({
      accessToken: "fixture",
      accountId: "fixture-account",
      cookies: {},
      expires: "2020-01-01T00:00:00Z",
    }),
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/main/browser-chat/server.ts",
      directory,
      path.join(directory, marker),
    ],
    {
      env: {
        ...process.env,
        XDG_CONFIG_HOME: path.join(directory, "config"),
        XDG_DATA_HOME: path.join(directory, "data"),
        XDG_RUNTIME_DIR: directory,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  await once(child, "exit");
  assert.equal(output.includes(marker), false, output);
  assert.match(output, /Error/);
});
