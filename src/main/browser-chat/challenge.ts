import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { CdpConnection, CdpPage, type JsonObject } from "../scheduled/cdp.js";

const template = z.object({
  headers: z.record(z.string(), z.string()),
  postData: z.string(),
});
const pageBody = z.object({ messages: z.array(z.looseObject({})).length(1) }).loose();
const cookieFile = z.object({ cookies: z.record(z.string(), z.string()) });

export type SendTemplate = { headers: Record<string, string>; body: z.infer<typeof pageBody> };
export type Challenge = () => Promise<SendTemplate>;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const userAgent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";

export function pageChallenge(sessionFile: string, chromium: string): Challenge {
  return async () => {
    const { cookies } = cookieFile.parse(JSON.parse(readFileSync(sessionFile, "utf8")));
    const profile = await mkdtemp(path.join(os.tmpdir(), "cos-challenge-"));
    const chrome = spawn(chromium, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu",
      `--user-agent=${userAgent}`, "--window-size=1280,900", "about:blank"], { stdio: "ignore" });
    const exited = new Promise(resolve => chrome.once("exit", resolve));
    try {
      let port = 0;
      for (const deadline = Date.now() + 20_000; !port && Date.now() < deadline; await pause(200))
        port = Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
      const opened = await CdpConnection.open(port);
      if (!opened.ok) throw new Error("The headless Chromium gave no DevTools connection.");
      const made = await CdpPage.open(opened.connection);
      if (!made.ok) throw new Error("The headless Chromium opened no page.");
      const page = made.page;
      const command = async (method: string, params: JsonObject) => {
        const reply = await page.send(method, params);
        if (!reply.ok) throw new Error(`${method} failed in the headless Chromium: ${reply.message}`);
      };
      const paused = new Promise<SendTemplate>(resolve => {
        page.subscribe(event => {
          if (event.method !== "Fetch.requestPaused") return;
          const request = template.parse(event.params["request"]);
          void page.send("Fetch.failRequest", { requestId: String(event.params["requestId"]), errorReason: "BlockedByClient" });
          resolve({ headers: request.headers, body: pageBody.parse(JSON.parse(request.postData)) });
        });
      });
      await command("Network.enable", {});
      await command("Fetch.enable", { patterns: [{ urlPattern: "*backend-api/f/conversation", requestStage: "Request" }] });
      await command("Network.setCookies", { cookies: Object.entries(cookies).map(([name, value]) => ({
        name, value, path: "/", secure: true, ...(name.startsWith("__Host-") ? { url: "https://chatgpt.com/" } : { domain: ".chatgpt.com" }),
      })) });
      await command("Page.navigate", { url: "https://chatgpt.com/" });
      let composer = false;
      for (const deadline = Date.now() + 40_000; !composer && Date.now() < deadline; await pause(500)) {
        const found = await page.evaluate(`(() => { const field = document.querySelector('[contenteditable="true"]'); if (!field) return false; field.focus(); return true; })()`);
        composer = found.ok && found.value === true;
      }
      if (!composer) throw new Error("The ChatGPT page in the headless Chromium showed no composer in 40 s. The session may have ended.");
      await pause(1500);
      await command("Input.insertText", { text: "ok" });
      await pause(1500);
      await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      const result = await Promise.race([paused, pause(40_000).then(() => null)]);
      if (!result) throw new Error("The ChatGPT page in the headless Chromium prepared no send request in 40 s.");
      return result;
    } finally {
      chrome.kill("SIGTERM");
      await exited;
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };
}
