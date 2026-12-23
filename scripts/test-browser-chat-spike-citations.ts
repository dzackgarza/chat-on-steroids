import assert from "node:assert/strict";
import { after, test } from "node:test";
import { base, click, closePage, command, evaluate, hover, node, onlyPrivateOrigin, openChat, openPage, resetView, say, screenshots, text, until, withReplica } from "./browser-chat-spike-page.js";

const chat = "c0de0000-0000-4000-8000-0000000000ad";
const mark = (...parts: string[]) => `\ue200${parts.join("\ue202")}\ue201`;
const site = (name: string) => ({ url: `https://${name}.example/page`, title: `Title ${name}`, snippet: `Snippet ${name}`, attribution: `Site ${name}`, pub_date: 1_000_000_000 });
const entry = (name: string, index: number) => ({ type: "search_result", ...site(name), ref_id: { turn_index: 1, ref_type: "search", ref_index: index } });
const lines = [
  'Fixture citations begin. <Cite refs={["turn1search0","turn1search1"]}/>',
  `**Fixture private marker.**${mark("cite", "turn1search2")}`,
  "Fixture lenticular marker. 【5†L1-L9】",
  `Fixture hidden marker.${mark("cite", "turn1search9")}`,
  "\ue203Fixture span of text\ue204.\ue206",
  'Fixture ref with no source. <Cite ref="turn1view9"/>',
  "Fixture interval [0,1] ends.",
];
const metadata = {
  search_result_groups: [{ type: "search_result_group", domain: "example", entries: [entry("one", 0), entry("two", 1)] }],
  content_references: [
    { matched_text: mark("cite", "turn1search2"), type: "grouped_webpages", alt: "", items: [site("three")] },
    { matched_text: "【5†L1-L9】", type: "webpage_extended", alt: "", ...site("four") },
    { matched_text: mark("cite", "turn1search9"), type: "hidden", alt: "" },
  ],
};
const reply = `[...document.querySelectorAll('#messages-container div[id^="message-"]')].find(el => el.textContent.includes("Fixture citations begin."))`;
const formulaReply = `[...document.querySelectorAll('#messages-container div[id^="message-"]')].find(el => el.textContent.includes("Fixture formula"))`;
const chips = `[...${reply}.querySelectorAll('[data-link-preview-trigger]')]`;
const card = `document.querySelector('[data-link-preview-content]')`;
const source = `[...${card}.querySelectorAll('.grid > div')].find(el => !el.classList.contains('invisible'))`;

test("the service serves the built interface and the page opens", () => openPage("citations-", () => {
  resetView();
  withReplica(replica => replica.storeBody({
    conversation_id: chat, title: "Fixture: citation markers", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000), current_node: "c-answer",
    mapping: {
      root: node("root", null, ["c-formula-ask"], null),
      "c-formula-ask": node("c-formula-ask", "root", ["c-formula"], say("c-formula-ask", "user", { content_type: "text", parts: ["Fixture question about a symbol."] })),
      "c-formula": node("c-formula", "c-formula-ask", ["c-ask"], say("c-formula", "assistant", { content_type: "text", parts: [`Fixture formula $x_1${mark("cite", "turn1search2")}$ ends.`] }, { metadata })),
      "c-ask": node("c-ask", "c-formula", ["c-answer"], say("c-ask", "user", { content_type: "text", parts: ["Fixture question about citations."] })),
      "c-answer": node("c-answer", "c-ask", [], say("c-answer", "assistant", { content_type: "text", parts: [lines.join("\n\n")] }, { metadata })),
    },
  }, "test fixture", {}));
}));
after(() => { resetView(); closePage(); });

test("a reply shows one chip for each citation marker, and its other text unchanged", async () => {
  await click(base.prepare[0]!);
  await openChat(chat, "Fixture citations begin.");
  await until("citation chips", `${chips}.length === 4`);
  assert.deepEqual(await evaluate(`${chips}.map(el => el.textContent.replace(/\\s+/g, ' ').trim())`), ["Site one +1", "Site three", "Site four", "Source not stored"]);
  const shown = String(await evaluate(text(reply)));
  for (const raw of ["<Cite", "【", "**"]) assert(!shown.includes(raw), `the reply shows ${raw} as text: ${shown}`);
  assert(!/[\ue200-\ue206]/u.test(shown), `the reply shows a private-use character: ${shown}`);
  for (const words of ["Fixture hidden marker.", "Fixture span of text.", "Fixture interval [0,1] ends."]) assert(shown.includes(words), `the reply shows ${words}: ${shown}`);
  await screenshots("chips");
});

test("a marker inside a formula shows its chip directly after the formula", async () => {
  const formulaChips = `[...${formulaReply}.querySelectorAll('[data-link-preview-trigger]')]`;
  await until("chip of the formula", `${formulaChips}.length === 1`);
  assert.equal(await evaluate(`${formulaChips}[0].textContent.trim()`), "Site three");
  assert.equal(await evaluate(`Boolean(${formulaChips}[0].previousElementSibling?.querySelector('mjx-container'))`), true);
  assert(!/[\ue200-\ue206]/u.test(String(await evaluate(text(formulaReply)))));
});

test("hover on a chip opens a card with each source, its details and a link that opens a new tab", async () => {
  await hover(`${chips}[0]`);
  await until("source card", `Boolean(${card})`);
  for (const [name, position] of [["one", "1/2"], ["two", "2/2"]] as const) {
    await until(`source ${name}`, `${text(source)}.includes("Title ${name}")`);
    const shown = String(await evaluate(text(source)));
    for (const words of [`Site ${name}`, "2001-09-09", `Snippet ${name}`]) assert(shown.includes(words), `the card shows ${words}: ${shown}`);
    assert.deepEqual(await evaluate(`(link => [link.href, link.target])(${source}.querySelector('a'))`), [`https://${name}.example/page`, "_blank"]);
    assert.equal(await evaluate(`${text(card)}.includes("${position}")`), true);
    if (name === "one") await click(`${card}.querySelector('[aria-label="Next"]')`);
  }
  await click(`${card}.querySelector('[aria-label="Previous"]')`);
  await until("previous source", `${text(source)}.includes("Title one")`);
  await screenshots("card");
});

test("the chip of a ref with no stored source names the ref in its card and has no link", async () => {
  await hover(`${chips}[3]`);
  await until("card of the ref", `${card} && ${text(card)}.includes("turn1view9")`);
  assert.equal(await evaluate(`${card}.querySelectorAll('a').length`), 0);
});

test("the source list holds each stored source once in the order of first citation", async () => {
  await click(`${reply}.querySelector('[aria-label="Toggle 4 sources"]')`);
  await until("source list", `Boolean(document.querySelector('#source-c-answer-1'))`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[id^="source-c-answer-"]')].map(el => el.textContent.replace(/\\s+/g, ' ').trim())`),
    ["1 Title one", "2 Title two", "3 Title three", "4 Title four"]);
});

test("Copy of the message gives each chip as Markdown links", async () => {
  await command("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await click(`${reply}.querySelector('.copy-response-button')`);
  await until("copied message", `navigator.clipboard.readText().then(copied => copied.includes("Fixture citations begin."))`);
  assert.equal(await evaluate("navigator.clipboard.readText()"), [
    "Fixture citations begin. ([Site one](https://one.example/page), [Site two](https://two.example/page))",
    "**Fixture private marker.**([Site three](https://three.example/page))",
    "Fixture lenticular marker. ([Site four](https://four.example/page))",
    "Fixture hidden marker.",
    "Fixture span of text.",
    "Fixture ref with no source. (Source not stored)",
    "Fixture interval [0,1] ends.",
  ].join("\n\n"));
});

test("the page sent requests only to the private origin", () => onlyPrivateOrigin([]));
