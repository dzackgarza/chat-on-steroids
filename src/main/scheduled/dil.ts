import type { BlockContent, Literal, Parent, Parents, PhrasingContent, Text } from "mdast";
import { gfmTableToMarkdown } from "mdast-util-gfm-table";
import { toMarkdown, type Info, type State } from "mdast-util-to-markdown";
import { z } from "zod";

export const dilProgram = z.object({
  code: z.string(), constants: z.record(z.string(), z.json()), appData: z.json(),
  clientDefinedWidgets: z.record(z.string(), z.object({ refIndex: z.number() })).optional(),
});
export type DilProgram = z.infer<typeof dilProgram>;

const citeItem = z.looseObject({
  ref_id: z.string().nullish(), url: z.string().nullish(), title: z.string().nullish(), snippet: z.string().nullish(), source_label: z.string().nullish(), metadata_label: z.string().nullish(),
});
export type CiteResults = Map<string, z.infer<typeof citeItem>[]>;
const componentData = z.looseObject({ opGenui: z.looseObject({
  componentResults: z.record(z.string(), z.looseObject({ componentName: z.string().nullish(), state: z.json().optional() })).nullish(),
}).nullish() });
const citeState = z.looseObject({ items: z.array(citeItem).nullish() }).nullish();
const linkState = z.looseObject({ title: z.string().nullish(), url: z.string().nullish() }).nullish();
const entityState = z.looseObject({ value: z.string() });
const resultsOf = (program: DilProgram) => componentData.parse(program.appData).opGenui?.componentResults ?? {};

export function citeResults(program: DilProgram): CiteResults {
  return new Map(Object.entries(resultsOf(program))
    .filter(([, result]) => result.componentName === "Cite").map(([id, result]) => [id, citeState.parse(result.state)?.items ?? []]));
}

type Component = (...values: Value[]) => Value;
type Value = string | number | boolean | null | undefined | Element | Value[] | { [key: string]: Value } | Component;
type Props = { [key: string]: Value };
type Node = Element | string | number;

class Element {
  constructor(readonly type: string, readonly props: Props, readonly children: Node[]) {}
}

const fragment = "#fragment";
const nodes = (values: Value[]): Node[] => values.flatMap(value =>
  Array.isArray(value) ? nodes(value) : value instanceof Element || typeof value === "string" || typeof value === "number" ? [value] : []);

function run(program: DilProgram, states: Value[]): Element | null {
  let root = null as Value;
  let slots = 0;
  const jsx = (type: string | Component, props: Props | null, ...children: Value[]): Value =>
    typeof type === "function" ? type({ ...props, children }) : new Element(type, props ?? {}, nodes(children));
  const DIL = {
    render: (tree: Value) => { root = tree; },
    useConstants: () => program.constants,
    useAppData: (select: (data: Value) => Value) => select(program.appData),
    useState: (initial: Value) => {
      const slot = slots++;
      if (slot === states.length) states.push(typeof initial === "function" ? initial() : initial);
      return [states[slot], (next: Value) => { states[slot] = typeof next === "function" ? next(states[slot]) : next; }];
    },
    useMemo: (make: () => Value) => make(),
  };
  const names = [...new Set([...program.code.matchAll(/__dil\.jsx\(\s*([A-Za-z_$][\w$]*)\b(?!\.)/g)].map(match => match[1]!))].filter(name => name !== "__dil");
  new Function("DIL", "__dil", ...names, program.code)(DIL, { jsx, Fragment: fragment }, ...names);
  return root === null ? null : root instanceof Element ? root : new Element(fragment, {}, nodes([root]));
}

function widgetSources(text: string): string[] {
  const sources: string[] = [];
  const lines = text.split("\n");
  for (let start = 0; start < lines.length; start += 1) {
    const fence = /^(\s*)(`{3,}|~{3,})/.exec(lines[start]!);
    const tag = /^(\s*)<(Chart|CodeBlock|WritingBlock)\b/.exec(lines[start]!);
    if (!fence && !tag) continue;
    const indent = (fence ?? tag)![1]!.length;
    let end = start;
    if (fence) {
      const close = new RegExp(`^\\s*${fence[2]![0]}{${fence[2]!.length},}\\s*$`);
      for (end = start + 1; end < lines.length && !close.test(lines[end]!); end += 1);
    } else if (!/\/>\s*$/.test(lines[start]!)) for (; end < lines.length && !lines[end]!.includes(`</${tag![2]}>`); end += 1);
    sources.push(lines.slice(start, end + 1).map(line => line.slice(Math.min(indent, /^\s*/.exec(line)![0].length))).join("\n"));
    start = end;
  }
  return sources;
}

interface Tex extends Literal { type: "tex" }
interface Source extends Literal { type: "source" }
interface BlockComponent extends Parent { type: "blockComponent"; tag: string; children: BlockContent[] }
interface InlineComponent extends Parent { type: "inlineComponent"; tag: string; children: PhrasingContent[] }
declare module "mdast" {
  interface PhrasingContentMap { tex: Tex; source: Source; inlineComponent: InlineComponent }
  interface BlockContentMap { tex: Tex; source: Source; blockComponent: BlockComponent }
  interface RootContentMap { tex: Tex; source: Source; blockComponent: BlockComponent; inlineComponent: InlineComponent }
}

const enclosed = (tag: string, content: string) => content === "" ? `<${tag}/>` : `<${tag}>${content}</${/^[\w-]+/.exec(tag)![0]}>`;
const handlers = {
  text: (node: Text, _: Parents | undefined, state: State, info: Info) => state.safe(node.value, info)
    .replace(/\\\\|\\\[|\]\\\(|\]:|\{/g, mark => mark === "\\[" ? "[" : mark === "]\\(" ? "\\](" : mark === "]:" ? "\\]:" : mark === "{" ? "\\{" : mark),
  tex: (node: Tex) => node.value,
  source: (node: Source) => node.value,
  blockComponent(node: BlockComponent, _: Parents | undefined, state: State, info: Info) {
    const content = state.containerFlow(node, info);
    return enclosed(node.tag, node.children.length === 0 || (node.children.length === 1 && node.children[0]!.type === "paragraph") ? content : `\n${content}\n`);
  },
  inlineComponent: (node: InlineComponent, _: Parents | undefined, state: State, info: Info) =>
    enclosed(node.tag, state.containerPhrasing(node, { ...info, before: ">", after: "<" }).replace(/\n{2,}/g, "\n")),
};

const tex = /(\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$)/;
const strings = (text: string): PhrasingContent[] => text.split(tex).flatMap((piece, index) =>
  piece === "" ? [] : [{ type: index % 2 === 1 ? "tex" as const : "text" as const, value: index % 2 === 1 ? piece : piece.replace(/[ \t]*\n[ \t]*/g, "\n") }]);

const splitsFormula = (node: Node): boolean => node instanceof Element && node.type !== "code" && (
  /\\\[|\\\(|\$\$/.test(node.children.filter(child => typeof child === "string").join("").split(tex).filter((_, index) => index % 2 === 0).join(""))
  || node.children.some(splitsFormula));

const quoted = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const svgAttributes = (props: Props) => Object.entries(props)
  .filter(([name, value]) => name !== "key" && name !== "children" && !name.startsWith("__") && value !== null && value !== undefined && value !== false && typeof value !== "function")
  .map(([name, value]) => typeof value !== "object" ? ` ${name}="${quoted(String(value))}"`
    : name === "style" && value !== null && !Array.isArray(value) && !(value instanceof Element)
      ? ` style="${quoted(Object.entries(value).map(([key, part]) => `${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}: ${String(part)}`).join("; "))}"`
      : "").join("");

function svg(node: Node): string {
  if (!(node instanceof Element)) return String(node).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<${node.type}${svgAttributes(node.props)}>${node.children.map(svg).join("")}</${node.type}>`;
}

const json = (value: Value) => `{${JSON.stringify(value).replace(/[<>【】\ue200-\ue206]/gu, mark => `\\u${mark.charCodeAt(0).toString(16).padStart(4, "0")}`)}}`;
const attribute = (value: Value) => typeof value === "string" && !/["\\<>{}\n【】\ue200-\ue206]/u.test(value) ? `"${value}"` : json(value);

type Place = "layout" | "flow" | "phrase";
const places: Record<string, Place> = {
  "list-item": "flow", "table-cell": "flow", blockquote: "flow", pressable: "flow", "popover-trigger": "flow",
  text: "phrase", title: "phrase", caption: "phrase", badge: "phrase", button: "phrase",
};
const placeIn = (type: string): Place => places[type] ?? "layout";
const inlineTypes = new Set(["bold", "italic", "code", "Link", "Cite", "Entity", "MemoryCite"]);
const smallTypes = new Set(["badge", "icon", "button", "checkbox", "pressable", "spacer"]);
const isInline = (node: Node, place: Place): boolean => {
  if (!(node instanceof Element) || inlineTypes.has(node.type)) return true;
  if (node.type === "math") return !node.props["block"];
  const inText = node.props["inline"] === true || (smallTypes.has(node.type) ? place !== "layout" : (node.type === "text" || node.type === "caption") && place === "phrase");
  return inText && node.children.every(child => isInline(child, "phrase"));
};
const isPlain = (node: Element) => node.type === "text" && Object.keys(node.props).every(name => name === "key");
const blank = (nodes: PhrasingContent[]) => nodes.every(node => node.type === "text" && node.value.trim() === "");

function paragraph(children: PhrasingContent[]): BlockContent[] {
  const trimmed = children.map((node, index) => node.type !== "text" ? node
    : { ...node, value: index === 0 ? index === children.length - 1 ? node.value.trim() : node.value.trimStart() : index === children.length - 1 ? node.value.trimEnd() : node.value });
  return blank(trimmed) ? [] : [{ type: "paragraph", children: trimmed.filter(node => node.type !== "text" || node.value !== "") }];
}

export function runComponents(program: DilProgram, text: string) {
  const results = resultsOf(program);
  const states: Value[] = [];
  let handlersOfRun: (() => Value)[] = [];

  const stateOf = (node: Element) => results[String(node.props["__resolutionId"])]?.state;
  const handlerOf = (node: Element, handler: Component) => `{"h${handlersOfRun.push(() =>
    node.type === "checkbox" ? handler(!(node.props["checked"] ?? node.props["defaultChecked"] ?? false)) : handler())}"}`;
  const tagOf = (node: Element) => {
    const state = /^[A-Z]/.test(node.type) ? stateOf(node) : undefined;
    const props = Object.entries(state === undefined ? node.props : { ...node.props, state })
      .filter(([name, value]) => name !== "key" && name !== "children" && !name.startsWith("__") && value !== null && value !== undefined && !(value instanceof Element));
    return [node.type, ...props.map(([name, value]) => `${name}=${typeof value === "function" ? handlerOf(node, value) : attribute(value)}`)].join(" ");
  };
  const widget = (node: Element) => {
    const index = program.clientDefinedWidgets?.[String(node.props["invocationId"])]?.refIndex;
    const source = index === undefined ? undefined : widgetSources(text)[index];
    if (source === undefined) throw new Error(`The component program names client widget ${String(node.props["invocationId"])}, and the text part has no widget ${String(index)}.`);
    return source;
  };

  function inline(children: Node[]): PhrasingContent[] {
    const merged = children.reduce<(Element | string)[]>((all, child) =>
      typeof child !== "object" && typeof all.at(-1) === "string" ? [...all.slice(0, -1), `${all.at(-1)}${child}`] : [...all, typeof child === "number" ? String(child) : child], []);
    return merged.flatMap((child): PhrasingContent[] => {
      if (!(child instanceof Element)) return strings(child);
      const inner = () => inline(child.children);
      const value = String(child.props["value"]);
      switch (child.type) {
        case "math": return [{ type: "tex", value: child.props["block"] ? `\\[${value}\\]` : `\\(${value}\\)` }];
        case "bold": return blank(inner()) ? inner() : [{ type: "strong", children: inner() }];
        case "italic": return blank(inner()) ? inner() : [{ type: "emphasis", children: inner() }];
        case "code": return [{ type: "inlineCode", value: child.children.map(String).join("") }];
        case "Link": {
          const state = linkState.parse(stateOf(child));
          const label = inner();
          return [{ type: "inlineComponent", tag: tagOf(child),
            children: label.length > 0 ? label : strings(String(state?.title ?? child.props["title"] ?? child.props["url"] ?? state?.url ?? "")) }];
        }
        case "Cite": {
          const id = String(child.props["__resolutionId"]);
          return [{ type: "source", value: results[id]?.componentName === "Cite" ? `<Cite __resolutionId="${id}"/>` : `<${tagOf(child)}/>` }];
        }
        case "Entity": {
          const state = stateOf(child);
          return state === undefined ? [] : [{ type: "inlineComponent", tag: tagOf(child), children: strings(entityState.parse(state).value) }];
        }
        case "MemoryCite": return [];
        case "svg": return [{ type: "html", value: svg(child) }];
        case "__chatgptClientDefinedWidget": return [{ type: "source", value: widget(child) }];
        default: return isPlain(child) ? inner() : [{ type: "inlineComponent", tag: tagOf(child), children: inner() }];
      }
    });
  }

  function block(node: Element): BlockContent[] {
    switch (node.type) {
      case "math": return [{ type: "tex", value: `\\[\n${String(node.props["value"])}\n\\]` }];
      case "svg": return [{ type: "html", value: svg(node) }];
      case "__chatgptClientDefinedWidget": return [{ type: "source", value: widget(node) }];
      case fragment: return blocks(node);
      default: return isPlain(node) ? blocks(node) : [{ type: "blockComponent", tag: tagOf(node), children: blocks(node) }];
    }
  }

  function blocks(parent: Element): BlockContent[] {
    const place = placeIn(parent.type);
    const out: BlockContent[] = [];
    let run: Node[] = [];
    const flush = () => {
      const items = place === "layout" && run.every(node => node instanceof Element || String(node).trim() === "") ? run.map(node => [node]) : [run];
      out.push(...items.flatMap(item => paragraph(inline(item))));
      run = [];
    };
    for (const child of parent.children) {
      if (isInline(child, place)) { run.push(child); continue; }
      flush();
      out.push(...block(child as Element));
    }
    flush();
    return out;
  }

  return {
    text(): string {
      handlersOfRun = [];
      const root = run(program, states);
      if (root === null) return "";
      if (splitsFormula(root)) return text;
      return toMarkdown({ type: "root", children: blocks(new Element(fragment, {}, [root])) }, { extensions: [gfmTableToMarkdown()], handlers });
    },
    call(handler: string): boolean {
      const found = /^h[1-9]\d*$/.test(handler) ? handlersOfRun[Number(handler.slice(1)) - 1] : undefined;
      found?.();
      return found !== undefined;
    },
  };
}

const vocabulary = ["box", "col", "row", "grid", "grid-item", "card", "text", "title", "caption", "badge", "divider", "spacer", "icon", "table", "table-row", "table-cell", "list", "list-item", "math", "popover", "popover-trigger", "popover-content", "blockquote", "image", "button", "pressable", "checkbox", "Link", "Entity", "Chart", "CodeBlock", "WritingBlock", "AsyncImage", "DisplayAutomation", "MemoryCite"];
const codeOrTag = new RegExp(`(\`{3,}[\\s\\S]*?(?:\`{3,}|$)|\`[^\`\\n]*\`)|</?(?:${vocabulary.join("|")})(?:\\s[^>]*)?/?>`, "g");
export const withoutTags = (text: string) => text.replace(codeOrTag, (_, code: string | undefined) => code ?? " ");
