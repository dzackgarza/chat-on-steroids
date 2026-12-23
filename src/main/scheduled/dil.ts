import type { AlignType, BlockContent, Heading, Literal, Parents, PhrasingContent } from "mdast";
import { gfmTableToMarkdown } from "mdast-util-gfm-table";
import { toMarkdown, type State } from "mdast-util-to-markdown";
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

export function citeResults(program: DilProgram): CiteResults {
  return new Map(Object.entries(componentData.parse(program.appData).opGenui?.componentResults ?? {})
    .filter(([, result]) => result.componentName === "Cite").map(([id, result]) => [id, citeState.parse(result.state)?.items ?? []]));
}

type Component = (props: Props) => Value;
type Value = string | number | boolean | null | undefined | Element | Value[] | { [key: string]: Value } | Component;
type Props = { [key: string]: Value };
type Node = Element | string | number;

class Element {
  constructor(readonly type: string, readonly props: Props, readonly children: Node[]) {}
}

const fragment = "#fragment";
const nodes = (values: Value[]): Node[] => values.flatMap(value =>
  Array.isArray(value) ? nodes(value) : value instanceof Element || typeof value === "string" || typeof value === "number" ? [value] : []);

function run(program: DilProgram): Element | null {
  let root = null as Value;
  const jsx = (type: string | Component, props: Props | null, ...children: Value[]): Value =>
    typeof type === "function" ? type({ ...props, children }) : new Element(type, props ?? {}, nodes(children));
  const DIL = {
    render: (tree: Value) => { root = tree; },
    useConstants: () => program.constants,
    useAppData: (select: (data: Value) => Value) => select(program.appData),
    useState: (initial: Value) => [typeof initial === "function" ? (initial as () => Value)() : initial, () => {}],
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
declare module "mdast" {
  interface PhrasingContentMap { tex: Tex; source: Source }
  interface BlockContentMap { tex: Tex; source: Source }
  interface RootContentMap { tex: Tex; source: Source }
}

const handlers = {
  tex: (node: Tex, _: Parents | undefined, state: State) => state.stack.includes("tableCell") ? node.value.replace(/\|/g, "\\|") : node.value,
  source: (node: Source) => node.value,
};

const tex = /(\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$)/;
const oneLine = (value: string, line: boolean) => line ? value.replace(/\n+/g, " ") : value;
const strings = (text: string, line: boolean): PhrasingContent[] => text.split(tex).flatMap((piece, index) =>
  piece === "" ? [] : [{ type: index % 2 === 1 ? "tex" as const : "text" as const, value: oneLine(piece, line) }]);

const splitsFormula = (node: Node): boolean => node instanceof Element && node.type !== "code" && (
  /\\\[|\\\(|\$\$/.test(node.children.filter(child => typeof child === "string").join("").split(tex).filter((_, index) => index % 2 === 0).join(""))
  || node.children.some(splitsFormula));

const quoted =(text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const attributes = (props: Props, form: "svg" | "tag") => Object.entries(props)
  .filter(([name, value]) => name !== "key" && name !== "children" && !name.startsWith("__") && value !== null && value !== undefined && value !== false && typeof value !== "function")
  .map(([name, value]) => typeof value === "string" || typeof value === "number" || value === true ? ` ${name}="${quoted(String(value))}"`
    : form === "svg" && name === "style" && typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Element)
      ? ` style="${quoted(Object.entries(value).map(([key, part]) => `${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}: ${String(part)}`).join("; "))}"`
      : ` ${name}={${JSON.stringify(value)}}`).join("");
const tag = (node: Element) => `<${node.type}${attributes(node.props, "tag")}/>`;

function svg(node: Node): string {
  if (!(node instanceof Element)) return String(node).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<${node.type}${attributes(node.props, "svg")}>${node.children.map(svg).join("")}</${node.type}>`;
}

const depths: Record<string, Heading["depth"]> = { "2xl": 1, xl: 1, lg: 2, md: 3, sm: 4 };
const alignments: Record<string, AlignType> = { center: "center", end: "right", right: "right", start: "left", left: "left" };
const inlineTypes = new Set(["bold", "italic", "code", "Link", "Cite", "Entity"]);
const isInline = (node: Node) => !(node instanceof Element) || inlineTypes.has(node.type) || (node.type === "math" && !node.props["block"]);
const blank = (nodes: PhrasingContent[]) => nodes.every(node => node.type === "text" && node.value.trim() === "");

function paragraph(children: PhrasingContent[]): BlockContent[] {
  const trimmed = children.map((node, index) => node.type !== "text" ? node
    : { ...node, value: index === 0 ? index === children.length - 1 ? node.value.trim() : node.value.trimStart() : index === children.length - 1 ? node.value.trimEnd() : node.value });
  return blank(trimmed) ? [] : [{ type: "paragraph", children: trimmed.filter(node => node.type !== "text" || node.value !== "") }];
}

export function dilMarkdown(program: DilProgram, text: string): string {
  const root = run(program);
  if (root === null) return "";
  if (splitsFormula(root)) return text;
  const sources = widgetSources(text);
  const cited = citeResults(program);
  const widget = (node: Element) => {
    const index = program.clientDefinedWidgets?.[String(node.props["invocationId"])]?.refIndex;
    const source = index === undefined ? undefined : sources[index];
    if (source === undefined) throw new Error(`The component program names client widget ${String(node.props["invocationId"])}, and the text part has no widget ${String(index)}.`);
    return source;
  };

  function inline(children: Node[], line: boolean): PhrasingContent[] {
    const merged = children.reduce<(Element | string)[]>((all, child) =>
      typeof child !== "object" && typeof all.at(-1) === "string" ? [...all.slice(0, -1), `${all.at(-1)}${child}`] : [...all, typeof child === "number" ? String(child) : child], []);
    return merged.flatMap((child): PhrasingContent[] => {
      if (!(child instanceof Element)) return strings(child, line);
      const inner = () => inline(child.children, line);
      const value = String(child.props["value"]);
      switch (child.type) {
        case "math": return [{ type: "tex", value: oneLine(child.props["block"] ? `\n\\[\n${value}\n\\]\n` : `\\(${value}\\)`, line) }];
        case "bold": return blank(inner()) ? inner() : [{ type: "strong", children: inner() }];
        case "italic": return blank(inner()) ? inner() : [{ type: "emphasis", children: inner() }];
        case "code": return [{ type: "inlineCode", value: child.children.map(String).join("") }];
        case "Link": {
          const url = child.props["url"];
          const label = inner().length > 0 ? inner() : strings(String(child.props["title"] ?? url ?? ""), line);
          return typeof url === "string" ? [{ type: "link", url, children: label }] : label;
        }
        case "Cite": {
          const id = String(child.props["__resolutionId"]);
          return [{ type: "source", value: cited.has(id) ? `<Cite __resolutionId="${id}"/>` : tag(child) }];
        }
        case "Entity": return child.children.length > 0 ? inner() : strings(value, line);
        case "badge": return [{ type: "text", value: "(" }, ...inner(), { type: "text", value: ")" }];
        case "spacer": case "icon": case "MemoryCite": return [];
        case "svg": return [{ type: "html", value: oneLine(`\n\n${svg(child)}\n\n`, line) }];
        case "__chatgptClientDefinedWidget": return [{ type: "source", value: `\n\n${widget(child)}\n\n` }];
        default: return child.children.length > 0 ? inner() : [{ type: "html", value: tag(child) }];
      }
    });
  }

  function block(node: Element, align: Value): BlockContent[] {
    switch (node.type) {
      case "math": return [{ type: "tex", value: `\\[\n${String(node.props["value"])}\n\\]` }];
      case "title": return [{ type: "heading", depth: depths[String(node.props["size"] ?? "md")] ?? 3, children: inline(node.children, true) }];
      case "badge": return paragraph([{ type: "text", value: "(" }, ...inline(node.children, false), { type: "text", value: ")" }]);
      case "divider": return [{ type: "thematicBreak" }];
      case "spacer": case "icon": case "MemoryCite": return [];
      case "svg": return [{ type: "html", value: typeof align === "string" ? `<box align="${quoted(align)}">\n${svg(node)}\n</box>` : svg(node) }];
      case "__chatgptClientDefinedWidget": return [{ type: "source", value: widget(node) }];
      case "blockquote": return [{ type: "blockquote", children: blocks(node.children, node.props["align"]) }];
      case "list": return [{ type: "list", ordered: node.props["marker"] === "number", spread: false,
        children: node.children.filter(item => item instanceof Element).map(item => ({ type: "listItem", spread: false, children: blocks(item.children, null) })) }];
      case "table": {
        const rows = node.children.filter(row => row instanceof Element).map(row => row.children.filter(cell => cell instanceof Element));
        return rows.length === 0 ? [] : [{ type: "table", align: rows[0]!.map(cell => alignments[String(cell.props["align"])] ?? null),
          children: rows.map(row => ({ type: "tableRow", children: row.map(cell => ({ type: "tableCell", children: inline(cell.children, true) })) })) }];
      }
      case "text": case "caption": return paragraph(inline(node.children, false));
      default: return node.children.length === 0 && node.type !== fragment ? [{ type: "html", value: tag(node) }] : blocks(node.children, node.props["align"]);
    }
  }

  function blocks(children: Node[], align: Value): BlockContent[] {
    const out: BlockContent[] = [];
    let run: Node[] = [];
    const flush = () => {
      out.push(...paragraph(inline(run, false)));
      run = [];
    };
    for (const child of children) {
      if (isInline(child)) { run.push(child); continue; }
      flush();
      out.push(...block(child as Element, align));
    }
    flush();
    return out;
  }

  return toMarkdown({ type: "root", children: blocks([root], null) }, { extensions: [gfmTableToMarkdown()], handlers });
}
