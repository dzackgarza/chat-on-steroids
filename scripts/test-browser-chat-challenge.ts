import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { withSignedInPage } from "../src/main/browser-chat/challenge.js";

async function profiles() {
  return (await readdir(os.tmpdir())).filter((name) =>
    name.startsWith("cos-challenge-"),
  );
}

test("a Chromium spawn failure leaves no temporary profile", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "cos-challenge-test-"),
  );
  const session = path.join(directory, "session.json");
  await writeFile(
    session,
    JSON.stringify({
      accessToken: "fixture",
      accountId: "fixture-account",
      cookies: {},
      expires: "2999-01-01T00:00:00Z",
    }),
  );
  const before = await profiles();
  await assert.rejects(
    withSignedInPage(
      session,
      path.join(directory, "no-such-chromium"),
      [],
      "about:blank",
      async () => {
        throw new Error("The work must not start.");
      },
    ),
  );
  assert.deepEqual(
    (await profiles()).filter((name) => !before.includes(name)),
    [],
  );
});
