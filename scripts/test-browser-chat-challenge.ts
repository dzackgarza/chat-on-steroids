import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pageChallenge, withSignedInPage } from "../src/main/browser-chat/challenge.js";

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

const home = `<!doctype html><title>Dot</title>
<button id="new">New chat</button><div id="composer" contenteditable="true"></div>
<script>
let place = "dot";
let loading = true;
history.replaceState(null, "", "/dots/fixture");
document.cookie = "oai-ll=; path=/; max-age=0";
if (document.cookie.includes("oai-ll=")) fetch("/location-cookie-not-deleted", { method: "POST" });
document.getElementById("new").onclick = () => {
  history.pushState(null, "", "/");
  document.getElementById("composer").remove();
  setTimeout(() => {
    place = "chat";
    const box = document.createElement("div");
    box.contentEditable = "true";
    box.onkeydown = send;
    document.body.append(box);
  }, 300);
};
function send(event) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  if (place === "chat" && loading) {
    loading = false;
    return;
  }
  fetch(place === "chat" ? "/backend-api/f/conversation" : "/typed-into-dot", {
    method: "POST",
    headers: { Authorization: "Bearer fixture", "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ content: event.target.textContent }] }),
  });
}
document.getElementById("composer").onkeydown = send;
</script>`;

test("a home address that opens a Dot prepares a send in a new chat, types nothing into the Dot, repeats an Enter that the loading page ignored and lets the page delete its location cookie", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "cos-challenge-test-"),
  );
  const key = path.join(directory, "key.pem");
  const cert = path.join(directory, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=chatgpt.com"], { stdio: "ignore" });
  const session = path.join(directory, "session.json");
  await writeFile(
    session,
    JSON.stringify({
      accessToken: "fixture",
      accountId: "fixture-account",
      cookies: { "oai-ll": "fixture" },
      expires: "2999-01-01T00:00:00Z",
    }),
  );
  const posted: string[] = [];
  const server = https.createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    (request, response) => {
      if (request.method === "POST") posted.push(request.url ?? "");
      response.setHeader("Content-Type", "text/html");
      response.end(request.method === "POST" ? "" : home);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const prepared = await pageChallenge(session, process.env.COS_BROWSER_CHAT_CHROME ?? "chromium", [
      "--ignore-certificate-errors",
      `--host-resolver-rules=MAP chatgpt.com 127.0.0.1:${port}, MAP * ~NOTFOUND`,
    ])(false).then((template) => template.body.messages, (error: Error) => error.message);
    assert.deepEqual({ prepared, posted }, { prepared: [{ content: "ok" }], posted: [] });
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(directory, { recursive: true });
  }
});
