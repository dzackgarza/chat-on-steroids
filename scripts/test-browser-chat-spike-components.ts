import assert from "node:assert/strict";
import { after, test } from "node:test";
import { automationUrl, componentProgram, componentText, imageUrl, textPart, widgetProgram, widgetText } from "./browser-chat-components-fixture.js";
import { base, click, closePage, evaluate, hover, node, onlyPrivateOrigin, openChat, openPage, requests, resetView, say, screenshots, text, until, withReplica } from "./browser-chat-spike-page.js";

const programChat = "c0de0000-0000-4000-8000-0000000000b8";
const textChat = "c0de0000-0000-4000-8000-0000000000b9";
const widgetChat = "c0de0000-0000-4000-8000-0000000000ba";
const store = (chat: string, title: string, words: string, metadata: object) =>
  withReplica((replica) =>
    replica.storeBody({
      conversation_id: chat, title, create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000), current_node: "c-answer",
      mapping: {
        root: node("root", null, ["c-ask"], null),
        "c-ask": node("c-ask", "root", ["c-answer"], say("c-ask", "user", { content_type: "text", parts: ["Fixture component question."] })),
        "c-answer": node("c-answer", "c-ask", [], say("c-answer", "assistant", { content_type: "text", parts: [words] }, { metadata })),
      },
    }, "test fixture", {}),
  );
const message = (words: string) => `[...document.querySelectorAll('#messages-container div[id^="message-"]')].find(el => el.textContent.includes(${JSON.stringify(words)}))`;
const reply = message("Fixture component reply begins.");
const button = (label: string) => `[...${reply}.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
const noRaw = async (element: string, raw: string[]) => {
  const shown = String(await evaluate(text(element)));
  for (const part of raw) assert(!shown.includes(part), `the reply shows ${part} as text: ${shown}`);
  return shown;
};

test("the service serves the built interface and the page opens", () => openPage("components-", () => {
  resetView();
  store(programChat, "Fixture: component program", componentText, { model_dil_v2: { ...componentProgram, fallbackMarkdown: "", fallbackMarkdownVersion: 1, requiredComponents: [] } });
  store(textChat, "Fixture: components in the text part", textPart, {});
  store(widgetChat, "Fixture: charts and an automation", widgetText, { model_dil_v2: { ...widgetProgram, fallbackMarkdown: "", fallbackMarkdownVersion: 1, requiredComponents: [] } });
}));

test("a card holds a grid of two columns with a caption, a title and its formulas rendered, and no tag, TeX or indented Markdown shows as text", async () => {
  await click(base.prepare[0]!);
  await openChat(programChat, "Fixture component reply begins.");
  const shown = await noRaw(reply, ["<box", "<grid", "<title", "<caption", "<badge", "<text", "<Link", "<Chart", "<button", "</", "state=", "onClick", "\\chi", "\\int", "\\(", "\\["]);
  assert(shown.includes("Fixture remark: a*b*c and <card> is a word."), `the text keeps its literal characters: ${shown}`);
  const columns = await evaluate(`[...${reply}.querySelector('[data-component=card] [data-component=grid]').children].map(el => { const box = el.getBoundingClientRect(); return [Math.round(box.x), Math.round(box.y), Math.round(box.width)]; })`);
  assert(Array.isArray(columns) && columns.length === 2, `two cells: ${JSON.stringify(columns)}`);
  const [first, second] = columns as [[number, number, number], [number, number, number]];
  assert(second[0] >= first[0] + first[2] && second[1] === first[1] && first[2] === second[2], `the cells are two equal columns: ${JSON.stringify(columns)}`);
  assert.equal(await evaluate(`${reply}.querySelector('[data-component=card] h1').textContent.includes('Fixture value')`), true);
  assert.equal(await evaluate(`${reply}.querySelectorAll('[data-component=card] mjx-container').length`), 2);
  assert.equal(await evaluate(`${reply}.querySelectorAll('[data-component=card] mjx-container[display="true"]').length`), 1);
  assert.equal(await evaluate(`${reply}.querySelectorAll('pre').length`), 0, "no indented Markdown shows as code");
  await screenshots("card");
});

test("a row shows its icon and its badge at the start and the text after the spacer at the end", async () => {
  const row = `[...${reply}.querySelectorAll('[data-component=row]')].find(el => el.textContent.includes('Fixture passed'))`;
  await until("the icon of the row", `Boolean(${row}?.querySelector('[data-component=icon] svg'))`);
  assert.equal(await evaluate(`${row}.querySelector('[data-component=badge]').textContent.trim()`), "Fixture passed");
  const places = await evaluate(`(() => { const row = ${row}; const box = row.getBoundingClientRect(); const end = row.lastElementChild.getBoundingClientRect(); const badge = row.querySelector('[data-component=badge]').getBoundingClientRect(); const icon = row.querySelector('[data-component=icon]').getBoundingClientRect(); return [box.right - end.right, end.left - badge.right, badge.left - icon.right]; })()`);
  assert(Array.isArray(places));
  const [end, free, gap] = places as [number, number, number];
  assert(Math.abs(end) < 2 && free > 50 && gap >= 0, `the spacer takes the free space: ${JSON.stringify(places)}`);
});

test("a diagram that a loop of the program builds shows with every element of the loop", async () => {
  const images = await evaluate(`[...${reply}.querySelectorAll('img[src^="data:image/svg+xml"]')].map(el => [decodeURIComponent(el.src.slice(el.src.indexOf(',') + 1)), el.complete && el.naturalWidth > 0])`);
  assert(Array.isArray(images) && images.length === 1, `one diagram image, got ${JSON.stringify(images)}`);
  const [svg, loaded] = images[0] as [string, boolean];
  assert.equal(loaded, true, "the browser decoded the diagram image");
  for (const y of [20, 40, 60]) assert(svg.includes(`M10 ${y} L90 ${y}`), `the diagram has the line at ${y}: ${svg}`);
});

test("a link with no content shows its title, opens in a new tab and shows its address on hover", async () => {
  const link = `[...${reply}.querySelectorAll('a')].find(el => el.textContent.trim() === 'Fixture linked page')`;
  assert.deepEqual(await evaluate(`[${link}.href, ${link}.target]`), ["https://example.invalid/linked?a=1&b=2", "_blank"]);
  await hover(link);
  await until("the address of the link", `Boolean(document.querySelector('button[aria-label="Copy URL"]')?.parentElement.textContent.includes('https://example.invalid/linked?a=1&b=2'))`);
});

test("a line chart shows its title, its description and a drawn line, and no legend for its one series", async () => {
  const canvas = `${reply}.querySelector('figure canvas')`;
  await until("the line of the chart", `(() => { const canvas = ${canvas}; if (!canvas?.width) return false; const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height); for (let at = 0; at < data.length; at += 4) if (data[at] === 0 && data[at + 1] === 114 && data[at + 2] === 178 && data[at + 3] === 255) return true; return false; })()`);
  const shown = String(await evaluate(text(`${reply}.querySelector('figure')`)));
  for (const words of ["Fixture free space", "Fixture measurements"]) assert(shown.includes(words), `the chart shows ${words}: ${shown}`);
  assert(!shown.includes("Fixture series"), `one series has no legend: ${shown}`);
  await evaluate(`${canvas}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await screenshots("chart");
});

test("an image of another host shows as a link in the frame of its result, with no request to that host, and a citation shows the source label of its item", async () => {
  const frame = await evaluate(`(() => { const frame = ${reply}.querySelector('[data-component=AsyncImage]'); const link = frame.querySelector('a'); const box = frame.getBoundingClientRect(); return [link.href, link.target, link.textContent.trim(), box.width, box.height]; })()`);
  assert.deepEqual(frame, [imageUrl, "_blank", "Fixture <image>", 320, 160]);
  const claim = `[...${reply}.querySelectorAll('p')].find(el => el.textContent.includes('Fixture claim.'))`;
  assert(String(await evaluate(text(claim))).includes("Fixture Journal"), "the chip shows the source label");
});

test("a click on the button shows the toggled content of the program, and a second click hides it", async () => {
  await click(button("Show fixture details"));
  await until("the toggled content", `${text(reply)}.includes('Fixture details are visible.') && Boolean(${button("Hide fixture details")})`);
  assert(String(await evaluate(text(reply))).includes("Fixture Journal"), "the citation stays after the click");
  await screenshots("toggled");
  await click(button("Hide fixture details"));
  await until("the first content", `!${text(reply)}.includes('Fixture details are visible.') && Boolean(${button("Show fixture details")})`);
  assert.equal(requests.filter(({ url, method }) => method === "POST" && new URL(url).pathname === "/api/component").length, 2);
});

test("a reply with no program renders its box, keeps a box in code as code and puts a button with JavaScript in a collapsed Unknown content block", async () => {
  await openChat(textChat, "Fixture text-part reply begins.");
  const part = message("Fixture text-part reply begins.");
  const box = `${part}.querySelector('[data-component=box]')`;
  assert.equal(await evaluate(`${box}.querySelector('h4').textContent.trim()`), "Fixture box");
  assert.equal(await evaluate(`${box}.querySelectorAll('mjx-container').length`), 1);
  await noRaw(box, ["mc^2", "<title", "\\("]);
  const code = "<box gap={2}>Fixture box in code</box>";
  await until("the box in the code block", `[...${part}.querySelectorAll('pre, .cm-content')].some(el => el.textContent.includes(${JSON.stringify(code)}))`);
  await noRaw(part, ["<button", "setExpanded", "expanded ?"]);
  const unknown = `[...${part}.querySelectorAll('button[aria-expanded]')].find(el => el.textContent.includes('Unknown content'))`;
  assert.equal(await evaluate(`${unknown}.getAttribute('aria-expanded')`), "false");
  await screenshots("text-part");
  await click(unknown);
  await until("the raw button tag", `${text(part)}.includes('onClick={() => setExpanded(!expanded)}')`);
});

test("a bar chart is 324 px high, shows a legend only for two series and gets a darker bar on hover", async () => {
  await openChat(widgetChat, "Fixture widget reply begins.");
  const widgets = message("Fixture widget reply begins.");
  const figure = (at: number) => `${widgets}.querySelectorAll('figure')[${at}]`;
  const canvas = `${figure(0)}.querySelector('canvas')`;
  const inBar = `(() => { const canvas = ${canvas}; if (!canvas?.width) return null; const scale = canvas.width / canvas.clientWidth; return [...canvas.getContext('2d').getImageData(Math.round((40 + (canvas.clientWidth - 40) / 2) * scale), Math.round(250 * scale), 1, 1).data]; })()`;
  await until("the middle bar", `(${inBar})?.[3] === 255`);
  assert.equal(await evaluate(`${canvas}.clientHeight`), 324);
  const one = String(await evaluate(text(figure(0))));
  for (const words of ["Fixture work", "Fixture counts"]) assert(one.includes(words), `the chart shows ${words}: ${one}`);
  assert(!one.includes("Fixture commits"), `one series has no legend: ${one}`);
  assert.deepEqual(await evaluate(`[...${figure(1)}.querySelectorAll('li')].map(el => el.textContent.trim())`), ["Fixture before", "Fixture after"]);
  const before = await evaluate(inBar) as number[];
  await hover(canvas);
  await until("the darker bar", `(${inBar})[2] < ${before[2]!}`);
  await screenshots("bar-chart");
});

test("an automation shows a clock, its title and its schedule at the start and its open button at the end, with no prompt, status or emoji", async () => {
  const card = `${message("Fixture widget reply begins.")}.querySelector('[data-component=DisplayAutomation]')`;
  await until("the clock of the automation", `Boolean(${card}?.querySelector('svg'))`);
  assert.deepEqual(await evaluate(`[...${card}.querySelectorAll('span, a')].filter(el => el.children.length === 0).map(el => el.textContent.trim())`), ["Fixture automation", "Hourly", "Open"]);
  assert.deepEqual(await evaluate(`(() => { const link = ${card}.querySelector('a'); return [link.href, link.target]; })()`), [automationUrl, "_blank"]);
  const places = await evaluate(`(() => { const card = ${card}; const box = card.getBoundingClientRect(); const [tile, words, open] = [...card.children].map(el => el.getBoundingClientRect()); return [box.height, tile.width, tile.height, tile.left - box.left, words.left - tile.right, box.right - open.right].map(Math.round); })()`);
  assert.deepEqual(places, [70, 40, 40, 12, 10, 12]);
  await screenshots("automation");
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([]));
after(() => {
  resetView();
  closePage();
});
