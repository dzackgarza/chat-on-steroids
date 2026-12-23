const sources = [
  { active_index: 0, ref_id: "turn1view0", url: "https://example.invalid/first", title: "First fixture source", snippet: "Fixture snippet", source_label: "Fixture Journal", metadata_label: "Sep 9, 2001" },
  { active_index: 0, ref_id: "turn1view1", url: "https://example.invalid/second", title: "Second fixture source", snippet: null, source_label: "Fixture Archive", metadata_label: null },
];
export const imageUrl = "https://images.example/fixture.png";
export const chartTag = '<Chart content={{"chartType":"line","meta":{"title":"Fixture free space","description":"Fixture measurements"},"xKey":"time","series":[{"dataKey":"free","label":"Fixture series","valueSuffix":" GB"}],"yAxisMin":0,"data":[{"time":"09:00","free":2.5},{"time":"10:00","free":4},{"time":"11:00","free":3}]}}/>';
export const componentText = `Fixture component reply begins.\n\n${chartTag}`;
export const componentProgram = {
  code: `function __dilSafe(evaluate,failureValue){try{return evaluate()}catch{return failureValue}}

DIL.render(__dil.jsx(()=>{const __dilConstants=DIL.useConstants();const [expanded,setExpanded]=DIL.useState(false);return __dil.jsx(__dil.Fragment,null,
__dil.jsx("text",null,__dilConstants["0"]),
__dil.jsx("card",{"gap":2},__dil.jsx("grid",{"columns":2},
__dil.jsx("grid-item",null,__dil.jsx("caption",null,__dilConstants["1"]),__dil.jsx("title",{"size":"2xl"},__dilConstants["2"],__dil.jsx("math",{"value":__dilConstants["3"]}))),
__dil.jsx("grid-item",null,__dil.jsx("text",{"color":"secondary"},__dilConstants["4"]),__dil.jsx("math",{"block":true,"value":__dilConstants["5"]})))),
__dil.jsx("row",{"align":"center","gap":2},__dil.jsx("icon",{"name":"check-circle-2","color":"success"}),__dil.jsx("badge",{"color":"success"},__dilConstants["6"]),__dil.jsx("spacer",null),__dil.jsx("text",{"weight":"medium"},__dilConstants["7"])),
__dil.jsx("box",{"align":"center"},__dil.jsx("svg",{"viewBox":"0 0 100 80","width":"100%"},__dilSafe(()=>[20,40,60].map((y)=>__dil.jsx("path",{"d":"M10 "+y+" L90 "+y,"stroke":"currentColor","strokeWidth":"1.5","key":y})),[]))),
__dil.jsx("Link",{"url":__dilConstants["8"],"title":__dilConstants["9"],"__resolutionId":"link-1"}),
__dil.jsx("__chatgptClientDefinedWidget",{"key":"cdw:0","invocationId":"fixture-widget"}),
__dil.jsx("AsyncImage",{"query":"fixture query","aspectRatio":"16/9","__resolutionId":"image-1"}),
__dil.jsx("text",null,__dilConstants["10"],__dil.jsx("Cite",{"refs":["turn1view0","turn1view1"],"__resolutionId":"cite-1"})),
__dil.jsx("button",{"variant":"secondary","onClick":()=>setExpanded(!expanded)},expanded?__dilConstants["12"]:__dilConstants["11"]),
expanded?__dil.jsx("text",null,__dilConstants["13"]):null)},{"key":"body:0"}));`,
  constants: {
    "0": "Fixture component reply begins.", "1": "Fixture caption", "2": "Fixture value ", "3": "\\chi=24", "4": "Fixture remark: a*b*c and <card> is a word.", "5": "\\int_0^1 x\\,dx=\\tfrac12",
    "6": "Fixture passed", "7": "Fixture row end", "8": "https://example.invalid/linked?a=1&b=2", "9": "Fixture linked page", "10": "Fixture claim. ", "11": "Show fixture details", "12": "Hide fixture details", "13": "Fixture details are visible.",
  },
  appData: { opGenui: { componentResults: {
    "link-1": { componentName: "Link", status: "resolved", state: { title: "Fixture linked page", url: "https://example.invalid/linked?a=1&b=2", domain: "example.invalid" } },
    "image-1": { componentName: "AsyncImage", status: "resolved", state: { frame_aspect_ratio: "2/1", frame_max_width: "320px", images: [{ content_url: imageUrl, title: "Fixture <image>" }] } },
    "cite-1": { componentName: "Cite", status: "resolved", state: { active_index: 0, items: sources, sources_title: "Sources" } },
  } } },
  clientDefinedWidgets: { "fixture-widget": { isStreaming: false, refIndex: 0, status: "resolved" } },
};
export const widgetText = `Fixture widget reply begins.

<Chart content={{"chartType":"bar","meta":{"title":"Fixture work","description":"Fixture counts"},"xKey":"kind","series":[{"dataKey":"count","label":"Fixture commits"}],"data":[{"kind":"Open","count":60},{"kind":"Merged","count":180},{"kind":"Closed","count":90}]}}/>

<Chart content={{"chartType":"bar","xKey":"kind","series":[{"dataKey":"old","label":"Fixture before"},{"dataKey":"new","label":"Fixture after"}],"yAxisMin":0,"data":[{"kind":"Merged","old":3,"new":5}]}}/>`;
export const automationUrl = "https://example.invalid/automation/fixture";
export const widgetProgram = {
  code: `DIL.render(__dil.jsx(()=>{const __dilConstants=DIL.useConstants();return __dil.jsx(__dil.Fragment,null,
__dil.jsx("text",null,__dilConstants["0"]),
__dil.jsx("__chatgptClientDefinedWidget",{"key":"cdw:0","invocationId":"fixture-bar"}),
__dil.jsx("__chatgptClientDefinedWidget",{"key":"cdw:1","invocationId":"fixture-pair"}),
__dil.jsx("DisplayAutomation",{"automation_id":"fixture","__resolutionId":"automation-1"}))},{"key":"body:0"}));`,
  constants: { "0": "Fixture widget reply begins." },
  appData: { opGenui: { componentResults: {
    "automation-1": { componentName: "DisplayAutomation", status: "resolved", state: { title: "Fixture automation", schedule_label: "Hourly", compact_schedule_label: "Fixture compact", open_label: "Open", emoji: "F", prompt: "Fixture prompt", status: "active", url: automationUrl } },
  } } },
  clientDefinedWidgets: { "fixture-bar": { isStreaming: false, refIndex: 0, status: "resolved" }, "fixture-pair": { isStreaming: false, refIndex: 1, status: "resolved" } },
};
export const textPart = [
  "Fixture text-part reply begins.",
  '<box gap={2} padding={3} background="surface-secondary" radius="lg">\n  <title size="sm">Fixture box</title>\n\n  Fixture mass \\(E=mc^2\\) in a box.\n</box>',
  "```text\n<box gap={2}>Fixture box in code</box>\n```",
  '<button variant="secondary" onClick={() => setExpanded(!expanded)}>\n  {expanded ? "Collapse" : "Show all"}\n</button>',
  "Fixture text-part reply ends.",
].join("\n\n");
