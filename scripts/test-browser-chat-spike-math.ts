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
const layoutChat = "c0de0000-0000-4000-8000-0000000000a8";
const layoutText = [
  "Fixture layout reply begins.",
  [
    `<box gap={2}>`,
    `  <text weight="medium">Fixture example: \\(M=\\mathbb Z^2\\)</text>`,
    ``,
    `  \\[`,
    `  \\operatorname{Gr}_1(\\mathbb Z^2)\\cong(\\mathbb Z^2\\setminus\\{0\\})/\\{\\pm1\\}`,
    `  \\]`,
    ``,
    `  Fixture point \\(\\mathbb Z(1,2)\\) is primitive.`,
    `</box>`,
  ].join("\n"),
  [
    `<card gap={2}>`,
    `  <grid columns={2}>`,
    `    <grid-item>`,
    `      <caption>Fixture caption \\(q_1\\)</caption>`,
    `      <title size="2xl">\\(\\chi=24\\)</title>`,
    `    </grid-item>`,
    `    <grid-item>`,
    `      <badge color="success">Fixture badge \\(\\rho=1\\)</badge>`,
    `    </grid-item>`,
    `  </grid>`,
    `</card>`,
  ].join("\n"),
  [
    `<box align="center">`,
    `<svg viewBox="0 0 100 80" width="100%">`,
    `  {#each [[10,20,90,20],[10,60,90,60]] as a}<path d="M{a[0]} {a[1]} L{a[2]} {a[3]}" stroke="currentColor" strokeWidth="1.5"/>{/each}`,
    `  <text x="50" y="45" textAnchor="middle" fill="currentColor">Fixture arrows</text>`,
    `</svg>`,
    `</box>`,
  ].join("\n"),
].join("\n\n");
const layoutConstants = {
  "0": "Fixture layout reply begins.", "1": "Fixture example: ", "2": String.raw`M=\mathbb Z^2`, "3": String.raw`\operatorname{Gr}_1(\mathbb Z^2)\cong(\mathbb Z^2\setminus\{0\})/\{\pm1\}`,
  "4": "Fixture point ", "5": String.raw`\mathbb Z(1,2)`, "6": " is primitive.", "7": "Fixture caption ", "8": "q_1", "9": String.raw`\chi=24`, "10": "Fixture badge ", "11": String.raw`\rho=1`,
  "12": "0 0 100 80", "13": "100%", "14": "currentColor", "15": "1.5", "16": "50", "17": "45", "18": "middle", "19": "currentColor", "20": "Fixture arrows",
};
const layoutCode = String.raw`function __dilSafe(evaluate,failureValue){try{return evaluate()}catch{return failureValue}}

DIL.render(__dil.jsx(()=>{const __dilConstants=DIL.useConstants();const __dilModelDataBindings=DIL.useAppData((appData)=>appData.opGenui?.modelDataBindings??{});return __dil.jsx(__dil.Fragment,null,__dil.jsx("text",null,__dilConstants["0"]),__dil.jsx("box",{"gap":2},__dil.jsx("text",{"weight":"medium"},__dilConstants["1"],__dil.jsx("math",{"value":__dilConstants["2"]})),__dil.jsx("math",{"block":true,"value":__dilConstants["3"]}),__dil.jsx("text",null,__dilConstants["4"],__dil.jsx("math",{"value":__dilConstants["5"]}),__dilConstants["6"])),__dil.jsx("card",{"gap":2},__dil.jsx("grid",{"columns":2},__dil.jsx("grid-item",null,__dil.jsx("caption",null,__dilConstants["7"],__dil.jsx("math",{"value":__dilConstants["8"]})),__dil.jsx("title",{"size":"2xl"},__dil.jsx("math",{"value":__dilConstants["9"]}))),__dil.jsx("grid-item",null,__dil.jsx("badge",{"color":"success"},__dilConstants["10"],__dil.jsx("math",{"value":__dilConstants["11"]}))))),__dil.jsx("box",{"align":"center"},__dil.jsx("svg",{"viewBox":__dilConstants["12"],"width":__dilConstants["13"]},__dilSafe(()=>(([[10,20,90,20],[10,60,90,60]]).map((a)=>__dilSafe(()=>(__dil.jsx("path",{"d":` + "`M${a[0]} ${a[1]} L${a[2]} ${a[3]}`" + String.raw`,"stroke":__dilConstants["14"],"strokeWidth":__dilConstants["15"]})),null))),[]),__dil.jsx("text",{"x":__dilConstants["16"],"y":__dilConstants["17"],"textAnchor":__dilConstants["18"],"fill":__dilConstants["19"]},__dilConstants["20"]))))},{"key":"body:0"}));`;
const formsChat = "c0de0000-0000-4000-8000-0000000000a9";
const formsText = [
  "Fixture words around formulas: torsion\\(\\to\\)free and four \\(+1\\)s.",
  "- Fixture cone: \\[\nx^2+y^2=z^2\n\\]\n- Fixture dual is\n  \\[\n  L^\\#=\\{x\\}\n  \\]",
  "| Fixture object | Fixture bound |\n|---|---|\n| \\(|r|\\) | \\(M = |r|\\) |",
].join("\n\n");
const splitChat = "c0de0000-0000-4000-8000-0000000000aa";
const splitText = "1. Fixture class satisfies\n   \\[\n   \\boxed{\n   [D]\n   =\n   [K^{-2}]\n   }\n   \\]";
const splitConstants = { "0": "Fixture class satisfies", "1": "\n", "2": "\\[", "3": "\n", "4": "\\boxed{", "5": "\n", "6": "[D]", "7": "[K^{-2}]", "8": "\n", "9": "}", "10": "\n", "11": "\\]" };
const splitCode = String.raw`function __dilSafe(evaluate,failureValue){try{return evaluate()}catch{return failureValue}}

DIL.render(__dil.jsx(()=>{const __dilConstants=DIL.useConstants();return __dil.jsx(__dil.Fragment,null,__dil.jsx("list",{"marker":"number"},__dil.jsx("list-item",null,__dil.jsx("title",{"size":"xl"},__dilConstants["0"],__dilConstants["1"],__dilConstants["2"],__dilConstants["3"],__dilConstants["4"],__dilConstants["5"],__dilConstants["6"]),__dil.jsx("text",null,__dilConstants["7"],__dilConstants["8"],__dilConstants["9"],__dilConstants["10"],__dilConstants["11"]))))},{"key":"body:0"}));`;
const listsChat = "c0de0000-0000-4000-8000-0000000000ab";
const listsText = [
  "1. Fixture dual is\n\\[\nL^\\#:=\\{x\\}.\n\\]\nThen fixture text follows.",
  "- Fixture map\n\\[\nf=\n\\begin{pmatrix}\na & b\\\\\n0      & c\n\\end{pmatrix}\n\\]",
  "- Fixture span\n\\[\n* \\xrightarrow{d} *\n\\]",
  "10. Fixture defect\n   \\[\n   \\Delta\n   :=\n   M\n   -\n   w.\n   \\]",
  "### \\[\n\\boxed{L = M}\n\\]",
].join("\n\n");
const codeChat = "c0de0000-0000-4000-8000-0000000000ac";
const codeText = "Fixture code follows: the block is inside `$$ ... $$` already.\n\n```latex\nThen\n$$\n\\begin{cases}\na \\\\\nb\n\\end{cases}\n$$\n```\n\nFixture code ends.";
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
  withReplica(replica => replica.storeBody({
    conversation_id: layoutChat, title: "Fixture: component program", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000) - 60, current_node: "l-answer",
    mapping: {
      root: node("root", null, ["l-ask"], null),
      "l-ask": node("l-ask", "root", ["l-answer"], say("l-ask", "user", { content_type: "text", parts: ["Fixture question about components."] })),
      "l-answer": node("l-answer", "l-ask", [], say("l-answer", "assistant", { content_type: "text", parts: [layoutText] },
        { metadata: { model_dil_v2: { code: layoutCode, constants: layoutConstants, appData: {}, fallbackMarkdown: "", fallbackMarkdownVersion: 1, requiredComponents: [] } } })),
    },
  }, "test fixture", {}));
  withReplica(replica => replica.storeBody({
    conversation_id: formsChat, title: "Fixture: formula positions", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000) - 120, current_node: "f-answer",
    mapping: {
      root: node("root", null, ["f-ask"], null),
      "f-ask": node("f-ask", "root", ["f-answer"], say("f-ask", "user", { content_type: "text", parts: ["Fixture question about formula positions."] })),
      "f-answer": node("f-answer", "f-ask", [], say("f-answer", "assistant", { content_type: "text", parts: [formsText] })),
    },
  }, "test fixture", {}));
  withReplica(replica => replica.storeBody({
    conversation_id: splitChat, title: "Fixture: formula split by its program", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000) - 180, current_node: "s-answer",
    mapping: {
      root: node("root", null, ["s-ask"], null),
      "s-ask": node("s-ask", "root", ["s-answer"], say("s-ask", "user", { content_type: "text", parts: ["Fixture question about a split formula."] })),
      "s-answer": node("s-answer", "s-ask", [], say("s-answer", "assistant", { content_type: "text", parts: [splitText] },
        { metadata: { model_dil_v2: { code: splitCode, constants: splitConstants, appData: {}, fallbackMarkdown: "", fallbackMarkdownVersion: 1, requiredComponents: [] } } })),
    },
  }, "test fixture", {}));
  withReplica(replica => replica.storeBody({
    conversation_id: listsChat, title: "Fixture: formulas in list items", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000) - 240, current_node: "i-answer",
    mapping: {
      root: node("root", null, ["i-ask"], null),
      "i-ask": node("i-ask", "root", ["i-answer"], say("i-ask", "user", { content_type: "text", parts: ["Fixture question about formulas in list items."] })),
      "i-answer": node("i-answer", "i-ask", [], say("i-answer", "assistant", { content_type: "text", parts: [listsText] })),
    },
  }, "test fixture", {}));
  withReplica(replica => replica.storeBody({
    conversation_id: codeChat, title: "Fixture: TeX in code", create_time: 1_000_000_000, update_time: Math.floor(Date.now() / 1000) - 300, current_node: "k-answer",
    mapping: {
      root: node("root", null, ["k-ask"], null),
      "k-ask": node("k-ask", "root", ["k-answer"], say("k-ask", "user", { content_type: "text", parts: ["Fixture question about TeX in code."] })),
      "k-answer": node("k-answer", "k-ask", [], say("k-answer", "assistant", { content_type: "text", parts: [codeText] })),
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

test("a reply with a component program shows its layout tags as their content, with each formula rendered and no tag or TeX as text", async () => {
  await openChat(layoutChat, "Fixture layout reply begins.");
  const reply = message("Fixture layout reply begins.");
  const shown = String(await evaluate(text(reply)));
  for (const raw of ["<box", "<card", "<grid", "<text", "<title", "<caption", "<badge", "</", "{#each", "mathbb", "\\chi", "q_1", "\\rho"])
    assert(!shown.includes(raw), `the reply shows ${raw} as text: ${shown}`);
  for (const words of ["Fixture example:", "Fixture point", "is primitive.", "Fixture caption", "Fixture badge"]) assert(shown.includes(words), `the reply shows ${words}`);
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container').length`), 6);
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container[display="true"]').length`), 1);
});

test("a diagram of a component program shows as an image of the SVG that its program makes", async () => {
  const reply = message("Fixture layout reply begins.");
  const images = await evaluate(`[...${reply}.querySelectorAll('img[src^="data:image/svg+xml"]')].map(el => [decodeURIComponent(el.src.slice(el.src.indexOf(',') + 1)), el.complete && el.naturalWidth > 0])`);
  assert(Array.isArray(images) && images.length === 1, `one diagram image, got ${JSON.stringify(images)}`);
  const [svg, loaded] = images[0] as [string, boolean];
  assert.equal(loaded, true, "the browser decoded the diagram image");
  for (const part of ['d="M10 20 L90 20"', 'd="M10 60 L90 60"', 'stroke-width="1.5"', 'text-anchor="middle"', ">Fixture arrows</text>"])
    assert(svg.includes(part), `the diagram has ${part}: ${svg}`);
  await screenshots("components");
});

test("a formula next to a letter, a display formula after text in a list item and a formula with | in a table cell render", async () => {
  await openChat(formsChat, "Fixture words around formulas");
  const reply = message("Fixture words around formulas");
  const shown = String(await evaluate(text(reply)));
  for (const raw of ["\\(", "\\[", "\\to", "x^2", "L^", "M = |r|"]) assert(!shown.includes(raw), `the reply shows ${raw} as text: ${shown}`);
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container').length`), 6);
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container[display="true"]').length`), 2);
  assert.equal(await evaluate(`${reply}.querySelectorAll('table tr:last-child td').length`), 2, "the row keeps its two cells");
  await screenshots("positions");
});

test("a display formula that the component program splits between a title and a text renders as one display formula", async () => {
  await openChat(splitChat, "Fixture class satisfies");
  const reply = message("Fixture class satisfies");
  const shown = String(await evaluate(text(reply)));
  for (const raw of ["\\[", "\\boxed", "K^"]) assert(!shown.includes(raw), `the reply shows ${raw} as text: ${shown}`);
  assert.equal(await evaluate(`${reply}.querySelectorAll('h1, h2').length`), 0);
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container[display="true"]').length`), 1);
  await screenshots("split");
});

test("a display formula on the unindented or underindented lines of a list item, and one that a heading line opens, render as display formulas", async () => {
  await openChat(listsChat, "Fixture dual is");
  const reply = message("Fixture dual is");
  const shown = String(await evaluate(text(reply)));
  for (const raw of ["\\[", "\\]", "L^", "pmatrix", "xrightarrow", "\\Delta", "\\boxed"]) assert(!shown.includes(raw), `the reply shows ${raw} as text: ${shown}`);
  assert(shown.includes("Then fixture text follows."), "the text after the formula stays in the reply");
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container[display="true"]').length`), 5);
  await screenshots("lists");
});

test("$$ in inline code before a code block keeps the inline code and the code block", async () => {
  await openChat(codeChat, "Fixture code follows");
  const reply = message("Fixture code follows");
  assert.equal(await evaluate(`${reply}.querySelectorAll('mjx-container').length`), 0, "no formula renders from code");
  assert.equal(await evaluate(`[...${reply}.querySelectorAll('code')].some(el => el.textContent === '$$ ... $$')`), true, "the inline code shows $$ ... $$");
  const block = String(await evaluate(`[...${reply}.querySelectorAll('pre, .cm-content')].map(el => el.textContent).join('')`));
  assert(block.includes("\\begin{cases}") && block.includes("Then"), `the code block holds the TeX source: ${block}`);
  await screenshots("code");
});

test("the page made requests to the private origin only and the service opened no network socket", () => onlyPrivateOrigin([]));
after(() => {
  resetView();
  closePage();
});
