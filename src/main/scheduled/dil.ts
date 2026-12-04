import { z } from "zod";

export const dilProgram = z.looseObject({
  code: z.string(), constants: z.record(z.string(), z.json()), appData: z.json().nullish(),
  clientDefinedWidgets: z.record(z.string(), z.looseObject({ refIndex: z.number() })).nullish(),
});
export type DilProgram = z.infer<typeof dilProgram>;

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
    useAppData: (select: (data: Value) => Value) => select(program.appData ?? {}),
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

const tex = /(\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$)/;
const escaped = (text: string, cell: boolean) => {
  const markdown = text.split(tex).map((piece, index) => index % 2 === 1 ? piece : piece.replace(/[*_`]/g, "\\$&")).join("");
  return cell ? markdown.replace(/\|/g, "\\|") : markdown;
};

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

function svg(node: Node): string {
  if (!(node instanceof Element)) return String(node).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<${node.type}${attributes(node.props, "svg")}>${node.children.map(svg).join("")}</${node.type}>`;
}

const headings: Record<string, string> = { "2xl": "#", xl: "#", lg: "##", md: "###", sm: "####" };
const inlineTypes = new Set(["bold", "italic", "code", "Link", "Cite", "Entity"]);
const isInline = (node: Node) => !(node instanceof Element) || inlineTypes.has(node.type) || (node.type === "math" && !node.props["block"]);

export function dilMarkdown(program: DilProgram, text: string): string {
  const root = run(program);
  if (root === null) return "";
  if (splitsFormula(root)) return text;
  const sources = widgetSources(text);
  const widget = (node: Element) => {
    const index = program.clientDefinedWidgets?.[String(node.props["invocationId"])]?.refIndex;
    const source = index === undefined ? undefined : sources[index];
    if (source === undefined) throw new Error(`The component program names client widget ${String(node.props["invocationId"])}, and the text part has no widget ${String(index)}.`);
    return source;
  };

  function inline(children: Node[], cell = false): string {
    const merged = children.reduce<Node[]>((all, child) =>
      typeof child !== "object" && typeof all.at(-1) === "string" ? [...all.slice(0, -1), `${all.at(-1)}${child}`] : [...all, typeof child === "number" ? String(child) : child], []);
    return merged.map(child => {
      if (!(child instanceof Element)) return escaped(String(child), cell);
      const inner = () => inline(child.children, cell);
      const wrapped = (mark: string) => {
        const content = inner();
        const core = content.trim();
        return core === "" ? content : `${content.slice(0, content.indexOf(core))}${mark}${core}${mark}${content.slice(content.indexOf(core) + core.length)}`;
      };
      switch (child.type) {
        case "math": return child.props["block"] ? `\n\\[\n${String(child.props["value"])}\n\\]\n` : `\\(${String(child.props["value"])}\\)`;
        case "bold": return wrapped("**");
        case "italic": return wrapped("*");
        case "code": {
          const code = child.children.map(String).join("");
          const ticks = "`".repeat(Math.max(0, ...[...code.matchAll(/`+/g)].map(run => run[0].length)) + 1);
          return `${ticks}${code.startsWith("`") || code.endsWith("`") ? ` ${code} ` : code}${ticks}`;
        }
        case "Link": {
          const url = child.props["url"];
          const label = inner() || escaped(String(child.props["title"] ?? url ?? ""), cell);
          return typeof url === "string" ? `[${label}](<${url}>)` : label;
        }
        case "Entity": return child.children.length > 0 ? inner() : escaped(String(child.props["value"]), cell);
        case "badge": return `(${inner()})`;
        case "spacer": case "icon": case "MemoryCite": return "";
        case "svg": return `\n\n${svg(child)}\n\n`;
        case "__chatgptClientDefinedWidget": return `\n\n${widget(child)}\n\n`;
        default: return child.children.length > 0 ? inner() : `<${child.type}${attributes(child.props, "tag")}/>`;
      }
    }).join("");
  }

  function block(node: Element, align: Value): string[] {
    const content = () => blocks(node.children, node.props["align"]);
    switch (node.type) {
      case "math": return [`\\[\n${String(node.props["value"])}\n\\]`];
      case "title": return [`${headings[String(node.props["size"] ?? "md")] ?? "###"} ${inline(node.children).replace(/\n+/g, " ")}`];
      case "badge": return [`(${inline(node.children)})`];
      case "divider": return ["---"];
      case "spacer": case "icon": case "MemoryCite": return [];
      case "svg": return [typeof align === "string" ? `<box align="${quoted(align)}">\n${svg(node)}\n</box>` : svg(node)];
      case "__chatgptClientDefinedWidget": return [widget(node)];
      case "blockquote": return [content().join("\n\n").split("\n").map(line => line === "" ? ">" : `> ${line}`).join("\n")];
      case "list": {
        let number = 0;
        return [node.children.filter(item => item instanceof Element).map(item => {
          number += 1;
          const marker = node.props["marker"] === "number" ? `${number}. ` : "- ";
          const lines = blocks(item.children, null).join("\n\n").split("\n");
          return [`${marker}${lines[0]}`, ...lines.slice(1).map(line => line === "" ? "" : `${" ".repeat(marker.length)}${line}`)].join("\n");
        }).join("\n")];
      }
      case "table": {
        const rows = node.children.filter(row => row instanceof Element).map(row => row.children.filter(cell => cell instanceof Element));
        const width = Math.max(...rows.map(row => row.length));
        const line = (cells: string[]) => `| ${[...cells, ...Array(width - cells.length).fill("")].join(" | ")} |`;
        const rule = Array.from({ length: width }, (_, index) => {
          const align = rows[0]?.[index]?.props["align"];
          return align === "center" ? ":---:" : align === "end" || align === "right" ? "---:" : align === "start" || align === "left" ? ":---" : "---";
        });
        return rows.length === 0 ? [] : [[line(rows[0]!.map(cell => inline(cell.children, true).replace(/\n+/g, " "))), line(rule),
          ...rows.slice(1).map(row => line(row.map(cell => inline(cell.children, true).replace(/\n+/g, " "))))].join("\n")];
      }
      default: return node.children.length === 0 && node.type !== "text" && node.type !== "caption" && node.type !== fragment
        ? [`<${node.type}${attributes(node.props, "tag")}/>`]
        : node.type === "text" || node.type === "caption" ? [inline(node.children).trim()] : content();
    }
  }

  function blocks(children: Node[], align: Value): string[] {
    const out: string[] = [];
    let run: Node[] = [];
    const flush = () => {
      const paragraph = inline(run).trim();
      if (paragraph !== "") out.push(paragraph);
      run = [];
    };
    for (const child of children) {
      if (isInline(child)) { run.push(child); continue; }
      flush();
      out.push(...block(child as Element, align).filter(part => part.trim() !== ""));
    }
    flush();
    return out;
  }

  return blocks([root], null).join("\n\n");
}
