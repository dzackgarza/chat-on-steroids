import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { session } from "./transport.js";
import { CdpConnection, CdpPage, type JsonObject } from "../scheduled/cdp.js";

const template = z.object({
  headers: z.record(z.string(), z.string()),
  postData: z.string(),
});
const exchange = z.object({ url: z.string(), status: z.number().optional() });
const stopped = z.object({
  callFrames: z.array(z.object({
    functionName: z.string(),
    url: z.string(),
    location: z.object({ lineNumber: z.number(), columnNumber: z.number() }),
  })),
});
const pageBody = z
  .object({ messages: z.array(z.looseObject({})).length(1) })
  .loose();

export type SendTemplate = {
  headers: Record<string, string>;
  body: z.infer<typeof pageBody>;
};
export type Challenge = (temporary: boolean) => Promise<SendTemplate>;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const userAgent =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";

export type SignedInPage = {
  page: CdpPage;
  command: (method: string, params: JsonObject) => Promise<void>;
};

export async function withSignedInPage<T>(
  sessionFile: string,
  chromium: string,
  flags: string[],
  url: string,
  work: (signedIn: SignedInPage) => Promise<T>,
  openedProfile?: (profile: string, pid: number | null) => Promise<void>,
): Promise<T> {
  const { cookies } = session(sessionFile);
  const openNewChat = url === "https://chatgpt.com/"
    ? "[...document.querySelectorAll('button, a')].find(control => control.innerText.trim() === 'New chat')?.click();"
    : "";
  const profile = await mkdtemp(path.join(os.tmpdir(), "cos-challenge-"));
  let chrome: ReturnType<typeof spawn> | null = null;
  let exited: Promise<void> | null = null;
  try {
    chrome = spawn(
      chromium,
      [
        ...flags,
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--disable-gpu",
        `--user-agent=${userAgent}`,
        "--window-size=1280,900",
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    exited = new Promise<void>((resolve) => {
      chrome!.once("error", () => resolve());
      chrome!.once("exit", () => resolve());
    });
    await openedProfile?.(profile, chrome.pid ?? null);
    let port = 0;
    for (
      const deadline = Date.now() + 20_000;
      !port && Date.now() < deadline;
      await pause(200)
    )
      port = Number(
        (
          await readFile(
            path.join(profile, "DevToolsActivePort"),
            "utf8",
          ).catch(() => "")
        ).split("\n")[0],
      );
    const opened = await CdpConnection.open(port);
    if (!opened.ok)
      throw new Error("The headless Chromium gave no DevTools connection.", {
        cause: "browser_unavailable",
      });
    const made = await CdpPage.open(opened.connection);
    if (!made.ok)
      throw new Error("The headless Chromium opened no page.", {
        cause: "browser_unavailable",
      });
    const page = made.page;
    const command = async (method: string, params: JsonObject) => {
      const reply = await page.send(method, params);
      if (!reply.ok)
        throw new Error(
          `${method} failed in the headless Chromium: ${reply.message}`,
        );
    };
    await command("Network.enable", {});
    await command("Fetch.enable", {
      patterns: [{ urlPattern: "*/f/conversation", requestStage: "Request" }],
    });
    await command("Network.setCookies", {
      cookies: Object.entries(cookies).filter(([name]) => name !== "oai-ll").map(([name, value]) => ({
        name,
        value,
        path: "/",
        secure: true,
        ...(name.startsWith("__Host-")
          ? { url: "https://chatgpt.com/" }
          : { domain: ".chatgpt.com" }),
      })),
    });
    await command("Page.navigate", { url });
    let composer = false;
    for (
      const deadline = Date.now() + 90_000;
      !composer && Date.now() < deadline;
      await pause(500)
    ) {
      const found = await page.evaluate(
        `(() => { if (location.pathname.startsWith('/dots/')) { ${openNewChat} return false; } const field = document.querySelector('[contenteditable="true"]'); if (!field || document.querySelector('[data-testid="login-button"]')) return false; field.focus(); return true; })()`,
      );
      composer = found.ok && found.value === true;
    }
    if (!composer)
      throw new Error(
        "The ChatGPT page in the headless Chromium showed no signed-in composer in 90 s.",
        { cause: "composer_not_ready" },
      );
    await pause(1500);
    return await work({ page, command });
  } finally {
    if (chrome) chrome.kill("SIGTERM");
    if (exited) await Promise.race([exited, pause(5000)]);
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  }
}

export function stoppedSends(
  page: CdpPage,
  take: (request: {
    url: string;
    headers: Record<string, string>;
    postData: string;
  }) => void,
) {
  page.subscribe((event) => {
    if (event.method !== "Fetch.requestPaused") return;
    const request = template
      .extend({ url: z.string() })
      .parse(event.params["request"]);
    void page.send("Fetch.failRequest", {
      requestId: String(event.params["requestId"]),
      errorReason: "BlockedByClient",
    });
    take(request);
  });
}

const pageState = `JSON.stringify({
  path: location.pathname,
  fields: [...document.querySelectorAll('[contenteditable="true"]')].map(field => field.innerText.slice(0, 40)),
  focused: document.activeElement?.outerHTML.slice(0, 160),
  send: document.querySelector('[data-testid="send-button"], #composer-submit-button')?.outerHTML.slice(0, 160) ?? null,
  notices: [...document.querySelectorAll('[role="dialog"], [role="alert"], [role="status"]')].map(notice => notice.innerText.slice(0, 160)),
  messages: document.querySelectorAll('[data-message-author-role]').length,
})`;

export function pageChallenge(
  sessionFile: string,
  chromium: string,
  flags: string[],
  openedProfile?: (profile: string, pid: number | null) => Promise<void>,
): Challenge {
  return (temporary) =>
    withSignedInPage(
      sessionFile,
      chromium,
      flags,
      temporary
        ? "https://chatgpt.com/?temporary-chat=true"
        : "https://chatgpt.com/",
      async ({ page, command }) => {
        await command("Debugger.enable", {});
        const asked: string[] = [];
        page.subscribe((event) => {
          const answered = event.method === "Network.responseReceived";
          if (!answered && event.method !== "Network.requestWillBeSent") return;
          const { url, status } = exchange.parse(event.params[answered ? "response" : "request"]);
          if (url.includes("/backend-api/"))
            asked.push(`${status ?? "asked"} ${new URL(url).pathname}`);
        });
        const paused = new Promise<SendTemplate>((resolve, reject) => {
          stoppedSends(page, (request) => {
            if (
              request.headers["Authorization"] === undefined ||
              !request.url.endsWith("/backend-api/f/conversation")
            )
              reject(
                new Error(
                  "The ChatGPT page in the headless Chromium prepared a send that is not signed in.",
                  { cause: "not_signed_in" },
                ),
              );
            else
              resolve({
                headers: request.headers,
                body: pageBody.parse(JSON.parse(request.postData)),
              });
          });
        });
        await command("Input.insertText", { text: "ok" });
        let ended = false;
        const sent = Promise.race([
          paused,
          new Promise<null>((resolve) => {
            setTimeout(() => resolve(null), 40_000).unref();
          }),
        ]).finally(() => {
          ended = true;
        });
        const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
        const pressing = (async () => {
          while (!ended) {
            await command("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" });
            await command("Input.dispatchKeyEvent", { type: "keyUp", ...key });
            await pause(1500);
          }
          return sent;
        })();
        const result = await Promise.race([sent, pressing]);
        if (!result) {
          const running = new Promise<string>((resolve) =>
            page.subscribe((event) => {
              if (event.method !== "Debugger.paused") return;
              resolve(
                `running ${stopped.parse(event.params).callFrames.slice(0, 12).map((frame) => `${frame.functionName || "anonymous"} ${path.basename(frame.url)}:${frame.location.lineNumber}:${frame.location.columnNumber}`).join(" < ")}`,
              );
              void page.send("Debugger.resume");
            }),
          );
          void page.send("Debugger.pause");
          const shown = await Promise.race([
            page.evaluate(pageState).then((state) => (state.ok ? String(state.value) : state.message)),
            pause(5000).then(() => Promise.race([running, pause(1000).then(() => "no answer")])),
          ]);
          throw new Error(
            `The ChatGPT page in the headless Chromium prepared no send request in 40 s. Page: ${shown}. Last requests: ${asked.slice(-12).join(", ")}`,
            { cause: "no_send_request" },
          );
        }
        return result;
      },
      openedProfile,
    );
}
