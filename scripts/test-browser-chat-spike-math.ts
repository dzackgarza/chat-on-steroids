import assert from "node:assert/strict";
import { after, test } from "node:test";
import { base, click, closePage, evaluate, node, onlyPrivateOrigin, openChat, openPage, resetView, say, screenshots, text, withReplica } from "./browser-chat-spike-page.js";

const chat = "c0de0000-0000-4000-8000-0000000000a7";
const reply = [
  "Fixture diagram follows.",
  [
    `<box align="center">`,
    `<svg viewBox="0 0 200 100" width="100%">`,
    `<defs><marker id="tip" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L5 3 L0 6" fill="none" stroke="currentColor" strokeWidth="1"/></marker></defs>`,
    `<g fontSize="14" fill="currentColor" textAnchor="middle"><text x="30" y="55">A</text><text x="170" y="55">B</text></g>`,
    `<g stroke="currentColor" strokeWidth="1.2" fill="none" markerEnd="url(#tip)"><path d="M45 50 L155 50"/></g>`,
    `<image href="https://example.invalid/diagram.png" width="10" height="10"/>`,
    `</svg>`,
    `</box>`,
  ].join("\n"),
  "Fixture equation follows: the sum is\n\\[\na+b\n=\nb+a\n\\]\nfor all fixture numbers.",
  "**Fixture bold with \\(f:L\\to L^*\\) and \\(g:L^*\\to A\\) inside.**",
].join("\n\n");
const message = (words: string) => `[...document.querySelectorAll('#messages-container div[id^="message-"]')].find(el => el.textContent.includes(${JSON.stringify(words)}))`;

test("the service serves the built interface and the page opens", () => openPage("math-", () => {
  resetView();
  withReplica(replica => replica.storeBody({
    conversation_id: chat, title: "Fixture: mathematics forms", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000), current_node: "m-answer",
    mapping: {
      root: node("root", null, ["m-ask"], null),
      "m-ask": node("m-ask", "root", ["m-answer"], say("m-ask", "user", { content_type: "text", parts: ["Fixture question about mathematics forms."] })),
      "m-answer": node("m-answer", "m-ask", [], say("m-answer", "assistant", { content_type: "text", parts: [reply] })),
    },
  }, "test fixture", {}));
}));

test("a diagram of the reply in a box shows as an image of its SVG with the SVG names of its attributes", async () => {
  await click(base.prepare[0]!);
  await openChat(chat, "Fixture bold with");
  const reply = message("Fixture diagram follows.");
  assert.equal(await evaluate(`${text(reply)}.includes('<svg')`), false, "the SVG source does not show as text");
  const images = await evaluate(`[...${reply}.querySelectorAll('img[src^="data:image/svg+xml"]')].map(el => [decodeURIComponent(el.src.slice(el.src.indexOf(',') + 1)), el.complete && el.naturalWidth > 0])`);
  assert(Array.isArray(images) && images.length === 1, `one diagram image, got ${JSON.stringify(images)}`);
  const [svg, loaded] = images[0] as [string, boolean];
  assert.equal(loaded, true, "the browser decoded the diagram image");
  for (const name of ['stroke-width="1.2"', 'marker-end="url(#tip)"', 'text-anchor="middle"', 'font-size="14"', 'markerWidth="6"', 'viewBox="0 0 200 100"'])
    assert(svg.includes(name), `the diagram has ${name}: ${svg}`);
});

test("display mathematics with a line of only = after a line of text renders as one display formula, not as a heading", async () => {
  const reply = message("Fixture equation follows");
  assert.equal(await evaluate(`${reply}.querySelectorAll('h1, h2').length`), 0);
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container[display="true"]').length`), 1);
  assert.equal(await evaluate(`${text(reply)}.includes('a+b')`), false, "the TeX source does not show as text");
});

test("inline mathematics with * inside bold text renders as two formulas in the bold text", async () => {
  const reply = message("Fixture bold with");
  assert.equal(await evaluate(`[...${reply}.querySelectorAll('strong')].find(el => el.textContent.includes('Fixture bold with'))?.querySelectorAll('mjx-container').length ?? 0`), 2);
  assert.equal(await evaluate(`${text(reply)}.includes('L^')`), false, "the TeX source does not show as text");
  await screenshots("forms");
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([]));
after(() => {
  resetView();
  closePage();
});
