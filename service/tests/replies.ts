import { componentProgram, componentText, textPart, widgetProgram, widgetText } from "../../scripts/browser-chat-components-fixture.js";
import { renderMarkdown } from "../../src/main/browser-chat/export.js";
import { openReplica } from "../../src/main/browser-chat/replica.js";
import { replicaPath } from "../../src/main/browser-chat/transport.js";
import { componentReplyFrom } from "../../src/main/scheduled/records.js";

const replica = openReplica(replicaPath("alpha"), "alpha");
const id = (n: number) => `c0de0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const mark = (...parts: string[]) => `\ue200${parts.join("\ue202")}\ue201`;
const site = (name: string) => ({
  url: `https://${name}.example/page_(1)`, title: `Title ${name}`, snippet: `Snippet ${name}`, attribution: `Site [${name}]`, pub_date: 1_000_000_000,
});
const groups = (...entries: object[]) => ({ search_result_groups: [{ type: "search_result_group", domain: "example", entries }] });
const reference = (index: number) => ({ turn_index: 1, ref_type: "search", ref_index: index });
type Message = [id: string, role: string, text: string, metadata?: object, extra?: object];

function chat(n: number, title: string, messages: Message[], extra: object = {}) {
  const ids = messages.map(([message]) => message);
  const raw = {
    conversation_id: id(n), title, create_time: 1_000_000_000 + n, update_time: 1_000_000_100.5 + n, current_node: ids.at(-1),
    mapping: Object.fromEntries(messages.map(([message, role, text, metadata = {}, more = {}], index) => [message, {
      id: message, parent: ids[index - 1] ?? null, children: ids.slice(index + 1, index + 2),
      message: {
        id: message, author: { role }, recipient: "all", create_time: 1_000_000_000.25 + index,
        content: { content_type: "text", parts: [text] }, metadata, ...more,
      },
    }])),
    ...extra,
  };
  replica.storeBody(raw, new Date().toISOString(), {});
  return raw;
}

const program = (code: string, constants: object = {}, componentResults: object = {}) =>
  ({ model_dil_v2: { code: `DIL.render(${code})`, constants, appData: { opGenui: { componentResults } } } });
const lines = [
  'Fixture <text>citations</text> begin. <Cite refs={["turn1search0","turn1search1"]}/>',
  `**Private marker.**${mark("cite", "turn1search2")}`,
  "Lenticular marker. 【5†L1-L9】 Again. 【5†L1-L9】",
  "Lenticular without entry. 【8†file】",
  `Hidden marker.${mark("cite", "turn1search9")}`,
  "\ue203Span of text\ue204.\ue206",
  'Ref of the run. <Cite ref="turn1search4"/> Ref of another turn. <Cite ref="turn1search0"/><Cite ref="turn9view9"/>',
  `File. ${mark("filecite", "turn1file0")} Private with no entry. ${mark("cite", "turn1search5", "turn1search6")}`,
  "[ref] <Link url=\"https://link.example/a_(b)\">Linked page</Link> `<text>code</text>` interval [0,1] ends.",
];
const cited: Message[] = [
  ["q1", "user", "First question [ref] <text>asks</text>", { content_references: [{ matched_text: "[ref]", alt: "named" }] }],
  ["r1", "tool", "result", groups({ ...site("other"), ref_id: "turn9view9" }), { author: { role: "tool", name: "web.run" } }],
  ["a1", "assistant", "First answer"],
  ["q2", "user", "Second question"],
  ["call", "assistant", "search", {}, { recipient: "web.run" }],
  ["r2", "tool", "result", groups({ ...site("run"), ref_id: reference(4) }), { author: { role: "tool", name: "web.run" } }],
  ["a2", "assistant", lines.join("\n\n"), {
    ...groups({ ...site("one"), ref_id: reference(0) }, { ...site("two"), ref_id: "turn1search1", pub_date: null, attribution: null }),
    content_references: [
      { matched_text: mark("cite", "turn1search2"), type: "grouped_webpages", alt: "", items: [site("three"), site("one")] },
      { matched_text: "【5†L1-L9】", type: "webpage_extended", alt: "", ...site("four") },
      { matched_text: mark("cite", "turn1search9"), type: "hidden", alt: "" },
      { matched_text: mark("filecite", "turn1file0"), type: "file", name: "Paper.pdf", snippet: "Lines", page_range_start: 3, page_range_end: 5 },
      { matched_text: "[ref]", alt: "alternative" },
    ],
  }],
];
const source = { ref_id: "turn1view0", url: "https://journal.example/a", title: "Journal page", snippet: "Words", source_label: "Journal", metadata_label: "Sep 9, 2001" };
const programs: Message[] = [
  ["ask", "user", "Fixture question"],
  ["component", "assistant", componentText, { model_dil_v2: componentProgram }],
  ["widgets", "assistant", widgetText, { model_dil_v2: widgetProgram }],
  ["plain", "assistant", textPart],
  ["cite", "assistant", "text part", program(
    '__dil.jsx("text",null,"Claim ",__dil.jsx("Cite",{"__resolutionId":"c1"})," and ",__dil.jsx("Cite",{refs:["turn1view0"]}))', {},
    { c1: { componentName: "Cite", state: { items: [source, { url: "https://second.example/b" }] } } })],
  ["escapes", "assistant", "text part", program(
    `__dil.jsx(__dil.Fragment,null,
      __dil.jsx("text",null,"1. é [x](y) {a} *b* _c_ \`d\` <e> & # f !","\\n","- g [z]: h ", 7, " \\\\(x_1\\\\) end"),
      __dil.jsx("title",{size:"lg"},"  Title ",__dil.jsx("bold",null,"strong")," and ",__dil.jsx("italic",null,"soft")," ",__dil.jsx("code",null,"a|b {c} [d]")),
      __dil.jsx("list",{marker:"number"},__dil.jsx("list-item",null,"One"),__dil.jsx("list-item",null,__dil.jsx("text",null,"Two"),__dil.jsx("divider",null))),
      __dil.jsx("table",null,__dil.jsx("table-row",{header:true},__dil.jsx("table-cell",{align:"right"},"Head | cell"),__dil.jsx("table-cell",null)),
        __dil.jsx("table-row",null,__dil.jsx("table-cell",null,"5"),__dil.jsx("table-cell",null,__dil.jsx("badge",null,"new"),__dil.jsx("icon",{name:"x"})))),
      __dil.jsx("Entity",{"__resolutionId":"e1"}),
      __dil.jsx("box",{style:{gap:1.5,"note":"<\\ue200>"},label:'a "b"',off:false,on:true,none:null},"loose text",__dil.jsx("math",{value:"y^2"}),__dil.jsx("math",{value:"z^2",block:true})),
      __dil.jsx("checkbox",{checked:true,onChange:()=>{}},"Choice"),
      __dil.jsx("svg",{style:{strokeWidth:2},items:[1]},__dil.jsx("text",{x:1},"<&>")))`, {},
    { e1: { componentName: "Entity", state: { value: "Named thing" } } })],
  ["formula", "assistant", "Text part \\(a b\\)", program('__dil.jsx("text",null,"split \\\\(a ",__dil.jsx("bold",null,"b"),"\\\\)")')],
];
const checkbox: Message = ["toggle", "assistant", "text part", program(
  '__dil.jsx(()=>{const [on,set]=DIL.useState(()=>false);const [n,add]=DIL.useState(1);return __dil.jsx("box",null,__dil.jsx("checkbox",{checked:on,onChange:set},on?"On":"Off"),__dil.jsx("button",{onClick:()=>add(v=>v+1)},"Count "+n))})')];

const stored = [
  chat(1, "Fixture: citation markers", cited),
  chat(2, "Fixture: components", [...programs, checkbox]),
  chat(3, "Fixture: partial / copy?", [["p1", "user", "Later question", { attachments: [{ id: "file-1", name: "a.txt" }] }], ["p2", "assistant", "Later \\(x\\) answer"]]),
];
const partial = structuredClone(stored[2]!);
Object.assign(partial.mapping["p1"]!, { parent: "lost" });
replica.storeBody(partial, new Date().toISOString(), {});
const clicks = (raw: unknown, message: string, handlers: string[]) => {
  const reply = componentReplyFrom(raw, message)!;
  return handlers.map((handler) => ({ handler, answer: reply.call(handler) }));
};
const bodies = stored.map((raw) => ({ id: raw.conversation_id, chat: replica.chat(raw.conversation_id)! }));
console.log(JSON.stringify({
  chats: bodies.map(({ id, chat }) => ({ ...chat.body, readAt: chat.readAt, state: chat.state })),
  summaries: replica.summaries({ archived: false, pinned: null }, 0).items,
  clicks: { component: clicks(stored[1], "component", ["h1", "h1"]), toggle: clicks(stored[1], "toggle", ["h1", "h2", "h2", "h1"]) },
  exports: [stored[0]!, stored[1]!, partial].map((raw) => ({
    id: raw.conversation_id, text: renderMarkdown(raw),
    name: `attachment; filename*=UTF-8''${encodeURIComponent(`${raw.title.replace(/[\\/:*?"<>|]/g, "-")}.md`)}`,
  })),
}));
replica.close();
