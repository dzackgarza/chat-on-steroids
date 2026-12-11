import { z } from "zod";
import { withSignedInPage } from "../src/main/browser-chat/challenge.js";
import {
  openTransport,
  sessionPath,
} from "../src/main/browser-chat/transport.js";

const browser = process.env["COS_BROWSER_CHAT_CHROME"] ?? "";
if (!browser) {
  console.error(
    "Use: COS_BROWSER_CHAT_CHROME=CHROME node --import tsx scripts/live-page-temporary-reload.ts",
  );
  process.exit(2);
}
const visible = z.object({
  url: z.string(),
  hasMarker: z.boolean(),
  hasTemporaryLabel: z.boolean(),
  ready: z.string(),
});

void withSignedInPage(
  sessionPath(),
  browser,
  [],
  "https://chatgpt.com/?temporary-chat=true",
  async ({ page, command }) => {
    const marker = `Marker ${crypto.randomUUID()}`;
    const reads: { method: string; url: string; status: number }[] = [];
    page.subscribe((event) => {
      if (event.method !== "Network.responseReceived") return;
      const response = z
        .object({ url: z.string(), status: z.number() })
        .parse(event.params["response"]);
      if (response.url.includes("/backend-api/conversation"))
        reads.push({
          method: "GET",
          url: response.url,
          status: response.status,
        });
    });
    const shown = async () => {
      const result = await page.evaluate(
        `({ url: location.href, hasMarker: document.body.innerText.includes(${JSON.stringify(marker)}), hasTemporaryLabel: document.body.innerText.includes('Temporary chat'), ready: document.readyState })`,
      );
      if (!result.ok) throw new Error(result.message);
      return visible.parse(result.value);
    };
    await command("Input.insertText", {
      text: `Reply with the single word ok. ${marker}`,
    });
    await command("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      text: "\r",
    });
    await command("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
    for (const deadline = Date.now() + 90_000; Date.now() < deadline;) {
      const current = await shown();
      if (
        current.url.includes("/c/") &&
        current.hasMarker &&
        reads.some((read) => read.status === 200)
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const before = await shown();
    const chat =
      new URL(before.url).pathname.split("/c/")[1]?.split(/[?#]/)[0] ?? null;
    await command("Page.reload", { ignoreCache: true });
    for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
      if ((await shown()).ready === "complete") break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const after = await shown();
    if (chat !== null) {
      const answer = await openTransport(sessionPath(), () => {})(
        "cleanup of the page temporary chat",
        "DELETE",
        `/backend-api/conversation/id/${chat}`,
      );
      console.log(JSON.stringify({ cleanup: answer.status }));
    }
    console.log(JSON.stringify({ before, after, reads }));
  },
);
