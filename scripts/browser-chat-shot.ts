import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CdpConnection, CdpPage } from "../src/main/scheduled/cdp.js";

const [url, file, width = "1440", seconds = "8"] = process.argv.slice(2);
if (!url || !file) {
  console.error("Usage: browser-chat-shot.ts URL PNG_FILE [WIDTH] [SECONDS]");
  process.exit(2);
}
const profile = mkdtempSync(path.join(os.tmpdir(), "cos-shot-"));
const chrome = spawn(process.env.COS_BROWSER_CHAT_CHROME ?? "chromium", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--disable-gpu", "about:blank"], { stdio: "ignore" });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

void (async () => {
  let port = 0;
  for (const deadline = Date.now() + 20_000; !port && Date.now() < deadline; await pause(200))
    port = Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
  const opened = await CdpConnection.open(port);
  if (!opened.ok) throw new Error("The browser gave no DevTools connection.");
  const made = await CdpPage.open(opened.connection);
  if (!made.ok) throw new Error("The browser opened no page.");
  const errors: string[] = [];
  made.page.subscribe(event => {
    if (event.method === "Runtime.exceptionThrown")
      errors.push(String((event.params["exceptionDetails"] as { exception?: { description?: string } }).exception?.description).split("\n")[0]!);
  });
  await made.page.send("Runtime.enable", {});
  await made.page.send("Emulation.setDeviceMetricsOverride", { width: Number(width), height: 900, deviceScaleFactor: 1, mobile: false });
  await made.page.send("Page.navigate", { url });
  await pause(Number(seconds) * 1000);
  const shot = await made.page.send("Page.captureScreenshot", { format: "png" });
  if (!shot.ok) throw new Error(shot.message);
  await writeFile(file, Buffer.from(String(shot.result["data"]), "base64"));
  console.log(JSON.stringify({ file, pageErrors: errors }));
})().finally(() => {
  chrome.once("exit", () => rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  chrome.kill("SIGTERM");
});
