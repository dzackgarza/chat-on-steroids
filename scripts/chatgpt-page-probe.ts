import { readFileSync } from "node:fs";
import { z } from "zod";
import { stoppedSends, withSignedInPage } from "../src/main/browser-chat/challenge.js";
import { sessionPath } from "../src/main/browser-chat/transport.js";

const [url, stepsFile, getPattern] = process.argv.slice(2);
if (!url || !stepsFile) {
  console.error("Usage: chatgpt-page-probe.ts URL STEPS_FILE [GET_PATH_REGEX]");
  process.exit(2);
}
const keyCodes: Record<string, number> = { Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const point = z.object({ x: z.number(), y: z.number() });
const steps = readFileSync(stepsFile, "utf8").replace(/\n$/, "").split("\n---\n").map(block => {
  const [head = "", wait = "0", ...rest] = block.split("\n");
  const [action = "", ...name] = head.split(" ");
  return { action: z.enum(["eval", "click", "hover", "type", "key", "file"]).parse(action), name: name.join(" "), wait: Number(wait), body: rest.join("\n") };
});

const shape = (value: unknown): unknown => Array.isArray(value) ? value.map(shape)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === "parts" ? "<text>" : shape(entry)]))
  : value;

void withSignedInPage(sessionPath(), process.env.COS_BROWSER_CHAT_CHROME ?? "chromium",
  (process.env.COS_BROWSER_CHAT_CHROME_FLAGS ?? "").split(" ").filter(Boolean), url, async ({ page, command }) => {
    const writes = new Map<string, string>();
    const parsed = (text: string | undefined) => {
      try { return text === undefined ? null : shape(JSON.parse(text)); } catch (error) { if (error instanceof SyntaxError) return "<not JSON>"; throw error; }
    };
    page.subscribe(event => {
      const requestId = String(event.params["requestId"]);
      if (event.method === "Network.loadingFinished" && writes.has(requestId)) {
        const name = writes.get(requestId)!;
        writes.delete(requestId);
        void page.send("Network.getResponseBody", { requestId }).then(reply => {
          const text = reply.ok ? z.object({ body: z.string() }).parse(reply.result).body : undefined;
          console.log(JSON.stringify({ answer: name, body: parsed(text) }));
        });
      }
      if (event.method !== "Network.requestWillBeSent") return;
      const request = z.object({ url: z.string(), method: z.string(), postData: z.string().optional(), headers: z.record(z.string(), z.string()) }).parse(event.params["request"]);
      const host = new URL(request.url).hostname;
      if (request.method !== "GET" && request.method !== "OPTIONS" && host.endsWith(".oaiusercontent.com")) {
        writes.set(requestId, `${request.method} https://${host}/...`);
        console.log(JSON.stringify({ request: `${request.method} https://${host}${new URL(request.url).pathname.replace(/[0-9a-f-]{20,}/g, "<id>")}`, headers: request.headers }));
        return;
      }
      const loggedGet = getPattern !== undefined && request.method === "GET" && new RegExp(getPattern).test(new URL(request.url).pathname);
      if ((request.method === "GET" && !loggedGet) || !request.url.startsWith("https://chatgpt.com/backend-api/") || request.url.includes("/sentinel/")) return;
      const name = `${request.method} ${request.url.replace("https://chatgpt.com", "")}`;
      if (!name.endsWith("/f/conversation")) writes.set(requestId, name);
      console.log(JSON.stringify({ request: name, body: parsed(request.postData) }));
    });
    stoppedSends(page, request => {
      console.log(JSON.stringify({ stopped: request.url.replace("https://chatgpt.com", ""), headers: Object.keys(request.headers).sort(),
        body: shape(JSON.parse(request.postData)) }));
    });
    for (const step of steps) {
      if (step.action === "type") await command("Input.insertText", { text: step.body });
      else if (step.action === "file") {
        const [selector = "", ...files] = step.body.split("\n");
        const root = await page.send("DOM.getDocument", { depth: 0 });
        if (!root.ok) throw new Error(`DOM.getDocument failed: ${root.message}`);
        const found = await page.send("DOM.querySelector", { nodeId: z.object({ root: z.object({ nodeId: z.number() }) }).parse(root.result).root.nodeId, selector });
        if (!found.ok) throw new Error(`DOM.querySelector failed: ${found.message}`);
        await command("DOM.setFileInputFiles", { nodeId: z.object({ nodeId: z.number().positive() }).parse(found.result).nodeId, files });
        console.log(JSON.stringify({ step: step.name, files: files.length }));
      }
      else if (step.action === "key")
        for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", {
          type, key: step.body, code: step.body, windowsVirtualKeyCode: keyCodes[step.body] ?? 0, ...(type === "keyDown" && step.body === "Enter" ? { text: "\r" } : {}),
        });
      else {
        const result = await page.evaluate(step.body);
        console.log(JSON.stringify({ step: step.name, result: result.ok ? result.value : result }));
        const target = result.ok ? point.safeParse(result.value).data : undefined;
        if (target && step.action !== "eval") {
          await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x - 20, y: target.y });
          await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y });
          if (step.action === "click") {
            await command("Input.dispatchMouseEvent", { type: "mousePressed", x: target.x, y: target.y, button: "left", clickCount: 1 });
            await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: target.x, y: target.y, button: "left", clickCount: 1 });
          }
        }
      }
      await pause(step.wait);
    }
  }).catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
