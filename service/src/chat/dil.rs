use super::Failure;
use markdown::mdast::{self, Html, Node, Paragraph};
use mdast_util_to_markdown::to_markdown;
use regex::{Captures, Regex};
use rquickjs::{Context, Function, Runtime};
use serde::Deserialize;
use serde_json::Value;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

pub(super) fn cited(program: &Value) -> impl Iterator<Item = (&String, &Value)> {
    program["appData"]["opGenui"]["componentResults"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, result)| result["componentName"] == "Cite")
}

pub(super) fn without_tags(text: &str) -> String {
    static CODE_OR_TAG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(\x60{3,}(?s:.*?)(?:\x60{3,}|\z)|\x60[^\x60\n]*\x60)|</?(?:",
            "box|col|row|grid|grid-item|card|text|title|caption|badge|divider|spacer|icon|",
            "table|table-row|table-cell|list|list-item|math|popover|popover-trigger|",
            "popover-content|blockquote|image|button|pressable|checkbox|Link|Entity|Chart|",
            "CodeBlock|WritingBlock|AsyncImage|DisplayAutomation|MemoryCite",
            r")(?:\s[^>]*)?/?>"
        ))
        .unwrap()
    });
    CODE_OR_TAG
        .replace_all(text, |found: &Captures| {
            found.get(1).map_or(" ", |code| code.as_str()).to_owned()
        })
        .into_owned()
}

pub(super) fn render(
    program: &Value,
    text: &str,
    calls: &[usize],
) -> Result<Option<String>, Failure> {
    if !program["code"].is_string()
        || !program["constants"].is_object()
        || program.get("appData").is_none()
        || program.get("clientDefinedWidgets").is_some_and(|widgets| {
            widgets.as_object().is_none_or(|entries| {
                entries
                    .values()
                    .any(|widget| !widget["refIndex"].is_number())
            })
        })
    {
        return Err(Failure::Conflict);
    }
    let runtime = Runtime::new().map_err(|_| Failure::Conflict)?;
    runtime.set_memory_limit(32 * 1024 * 1024);
    runtime.set_max_stack_size(512 * 1024);
    let deadline = Instant::now() + Duration::from_secs(2);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline)));
    let tree = Context::full(&runtime)
        .and_then(|context| {
            context.with(|ctx| {
                let run: Function = ctx.eval(RUN)?;
                run.call::<_, Option<String>>((ctx.json_parse(program.to_string())?, calls.to_vec()))
            })
        })
        .map_err(|_| Failure::Conflict)?;
    let Some(tree) = tree else {
        return Ok(None);
    };
    let root: Element = serde_json::from_str(&tree).map_err(|_| Failure::Conflict)?;
    if root.splits_formula() {
        return Ok(Some(text.to_owned()));
    }
    let widgets = Widgets {
        references: &program["clientDefinedWidgets"],
        sources: widget_sources(text),
    };
    let mut shown = joined(&widgets.blocks(&root)?);
    if !shown.is_empty() && !shown.ends_with('\n') {
        shown.push('\n');
    }
    Ok(Some(shown))
}

const RUN: &str = r##"
(program, calls) => {
  const results = program.appData?.opGenui?.componentResults ?? {};
  const states = [];
  let handlers = [];
  const json = value => "{" + JSON.stringify(value).replace(/[<>【】\ue200-\ue206]/gu,
    mark => "\\u" + mark.charCodeAt(0).toString(16).padStart(4, "0")) + "}";
  const attribute = value => typeof value === "string" && !/["\\<>{}\n【】\ue200-\ue206]/u.test(value)
    ? '"' + value + '"' : json(value);
  const quoted = text => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const given = props => Object.entries(props).filter(([name, value]) => name !== "key" && name !== "children"
    && !name.startsWith("__") && value !== null && value !== undefined && !(value instanceof Element));
  const style = value => Object.entries(value).map(([key, part]) =>
    key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase()) + ": " + String(part)).join("; ");
  const svg = node => {
    if (!(node instanceof Element)) return node.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const attributes = given(node.props).map(([name, value]) => value === false || typeof value === "function" ? ""
      : typeof value !== "object" ? " " + name + '="' + quoted(String(value)) + '"'
      : name === "style" && !Array.isArray(value) ? ' style="' + quoted(style(value)) + '"' : "").join("");
    return "<" + node.type + attributes + ">" + node.children.map(svg).join("") + "</" + node.type + ">";
  };
  class Element {
    constructor(type, props, children) {
      this.type = type;
      this.props = props ?? {};
      this.children = children.flat(Infinity)
        .filter(value => value instanceof Element || typeof value === "string" || typeof value === "number")
        .map(value => typeof value === "number" ? String(value) : value);
    }
    tag(state) {
      const handler = value => '{"h' + handlers.push(() => this.type === "checkbox"
        ? value(!(this.props.checked ?? this.props.defaultChecked ?? false)) : value()) + '"}';
      return [this.type, ...given(state === undefined ? this.props : { ...this.props, state })
        .map(([name, value]) => name + "=" + (typeof value === "function" ? handler(value) : attribute(value)))].join(" ");
    }
    toJSON() {
      const { type, props, children } = this;
      const id = String(props.__resolutionId);
      const state = /^[A-Z]/.test(type) ? results[id]?.state : undefined;
      const shown = {
        type, block: Boolean(props.block), inline: props.inline === true,
        plain: type === "#fragment" || type === "text" && Object.keys(props).every(name => name === "key"),
      };
      if (type === "svg") return { ...shown, value: svg(this), children: [] };
      if (type === "Cite" && results[id]?.componentName === "Cite")
        return { ...shown, tag: 'Cite __resolutionId="' + id + '"', children: [] };
      const value = type === "math" ? String(props.value)
        : type === "__chatgptClientDefinedWidget" ? String(props.invocationId)
        : type === "Link" ? String(state?.title ?? props.title ?? props.url ?? state?.url ?? "")
        : type === "Entity" ? state?.value : undefined;
      if (type === "Entity" && state !== undefined && typeof value !== "string") throw new Error("Entity");
      return { ...shown, value, tag: this.tag(state), children };
    }
  }
  const jsx = (type, props, ...children) =>
    typeof type === "function" ? type({ ...props, children }) : new Element(type, props, children);
  const names = [...new Set([...program.code.matchAll(/__dil\.jsx\(\s*([A-Za-z_$][\w$]*)\b(?!\.)/g)]
    .map(match => match[1]))].filter(name => name !== "__dil");
  const evaluate = new Function("DIL", "__dil", ...names, program.code);
  const run = () => {
    let root;
    let slots = 0;
    handlers = [];
    evaluate({
      render: tree => { root = tree; },
      useConstants: () => program.constants,
      useAppData: select => select(program.appData),
      useState: initial => {
        const slot = slots++;
        if (slot === states.length) states.push(typeof initial === "function" ? initial() : initial);
        return [states[slot], next => { states[slot] = typeof next === "function" ? next(states[slot]) : next; }];
      },
      useMemo: make => make(),
    }, { jsx, Fragment: "#fragment" }, ...names);
    return JSON.stringify(new Element("#fragment", {}, [root]));
  };
  let tree = run();
  for (const call of calls) {
    if (!handlers[call - 1]) return undefined;
    handlers[call - 1]();
    tree = run();
  }
  return tree;
}
"##;

#[derive(Deserialize)]
struct Element {
    #[serde(rename = "type")]
    name: String,
    #[serde(default)]
    tag: String,
    value: Option<String>,
    block: bool,
    inline: bool,
    plain: bool,
    children: Vec<Child>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Child {
    Text(String),
    Element(Element),
}

static TEX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)\\\(.*?\\\)|\\\[.*?\\\]|\$\$.*?\$\$").unwrap());

#[derive(Clone, Copy, PartialEq)]
enum Place {
    Layout,
    Flow,
    Phrase,
}

impl Child {
    fn is_inline(&self, place: Place) -> bool {
        let Self::Element(element) = self else {
            return true;
        };
        let in_text = match element.name.as_str() {
            "bold" | "italic" | "code" | "Link" | "Cite" | "Entity" | "MemoryCite" => return true,
            "math" => return !element.block,
            "badge" | "icon" | "button" | "checkbox" | "pressable" | "spacer" => {
                place != Place::Layout
            }
            "text" | "caption" => place == Place::Phrase,
            _ => false,
        };
        (in_text || element.inline)
            && element
                .children
                .iter()
                .all(|child| child.is_inline(Place::Phrase))
    }
}

impl Element {
    fn splits_formula(&self) -> bool {
        if self.name == "code" {
            return false;
        }
        let text: String = self
            .children
            .iter()
            .filter_map(|child| match child {
                Child::Text(text) => Some(text.as_str()),
                Child::Element(_) => None,
            })
            .collect();
        let rest = TEX.replace_all(&text, "");
        ["\\[", "\\(", "$$"].iter().any(|open| rest.contains(open))
            || self
                .children
                .iter()
                .any(|child| matches!(child, Child::Element(child) if child.splits_formula()))
    }

    fn place(&self) -> Place {
        match self.name.as_str() {
            "list-item" | "table-cell" | "blockquote" | "pressable" | "popover-trigger" => {
                Place::Flow
            }
            "text" | "title" | "caption" | "badge" | "button" => Place::Phrase,
            _ => Place::Layout,
        }
    }

    fn enclosed(&self, content: &str) -> String {
        if content.is_empty() {
            format!("<{}/>", self.tag)
        } else {
            format!("<{}>{content}</{}>", self.tag, self.name)
        }
    }

    fn value(&self) -> &str {
        self.value.as_deref().unwrap_or_default()
    }
}

fn widget_sources(text: &str) -> Vec<String> {
    static OPEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(\s*)(?:(\x60{3,}|~{3,})|<(Chart|CodeBlock|WritingBlock)\b)").unwrap()
    });
    let mut lines = text.split('\n');
    let mut sources = Vec::new();
    while let Some(first) = lines.next() {
        let Some(m) = OPEN.captures(first) else {
            continue;
        };
        let mut source = first.trim_start().to_owned();
        let fence = m.get(2).map(|f| f.as_str());
        if fence.is_none() && first.trim_end().ends_with("/>") {
            sources.push(source);
            continue;
        }
        let end = m.get(3).map(|tag| format!("</{}>", tag.as_str()));
        if end.as_ref().is_none_or(|tag| !first.contains(tag)) {
            for line in lines.by_ref() {
                source.push('\n');
                source.push_str(
                    line.strip_prefix(&m[1])
                        .unwrap_or_else(|| line.trim_start()),
                );
                if fence.is_some_and(|f| {
                    line.trim().starts_with(f) && line.trim().bytes().all(|b| b == f.as_bytes()[0])
                }) || end.as_ref().is_some_and(|tag| line.contains(tag))
                {
                    break;
                }
            }
        }
        sources.push(source);
    }
    sources
}

fn raw(value: String) -> Node {
    Node::Root(mdast::Root {
        children: vec![Node::Html(Html {
            value,
            position: None,
        })],
        position: None,
    })
}

fn strings(out: &mut Vec<Node>, value: &str) {
    static BREAK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[ \t]*\n[ \t]*").unwrap());
    let plain = |value: &str, out: &mut Vec<Node>| {
        if !value.is_empty() {
            out.push(Node::Text(mdast::Text {
                value: BREAK.replace_all(value, "\n").into_owned(),
                position: None,
            }));
        }
    };
    let mut start = 0;
    for found in TEX.find_iter(value) {
        plain(&value[start..found.start()], out);
        out.push(raw(found.as_str().to_owned()));
        start = found.end();
    }
    plain(&value[start..], out);
}

fn blank(nodes: &[Node]) -> bool {
    nodes
        .iter()
        .all(|n| matches!(n, Node::Text(s) if s.value.trim().is_empty()))
}

fn hold(nodes: &mut [Node], held: &mut Vec<char>) {
    static TEXT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\\*[\[\]{]|[^\x02-\x7f]").unwrap());
    static RAW: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\x02-\x7f]").unwrap());
    for node in nodes {
        let (value, marks) = match node {
            Node::Text(text) => (&mut text.value, &TEXT),
            Node::Html(html) => (&mut html.value, &RAW),
            Node::InlineCode(code) => (&mut code.value, &RAW),
            _ => {
                if let Some(children) = node.children_mut() {
                    hold(children, held);
                }
                continue;
            }
        };
        *value = marks
            .replace_all(value, |found: &Captures| {
                let start = held.len();
                held.extend(found[0].chars());
                "\u{1}".repeat(held.len() - start)
            })
            .into_owned();
    }
}

fn phrasing(mut children: Vec<Node>) -> Result<String, Failure> {
    let mut held = Vec::new();
    hold(&mut children, &mut held);
    let markdown = to_markdown(&Node::Paragraph(Paragraph {
        children,
        position: None,
    }))
    .map_err(|_| Failure::Conflict)?;
    let mut held = held.into_iter();
    let mut shown = String::new();
    let mut rest = markdown.trim_end_matches('\n').chars().peekable();
    while let Some(next) = rest.next() {
        if next != '\u{1}' {
            shown.push(next);
            continue;
        }
        let mark = held.next().ok_or(Failure::Conflict)?;
        match mark {
            '[' if shown.ends_with('!') => {
                shown.pop();
                shown.push_str("\\!");
            }
            ']' if matches!(rest.peek(), Some('(' | ':')) => shown.push('\\'),
            '{' | '\\' => shown.push('\\'),
            _ => {}
        }
        shown.push(mark);
    }
    Ok(shown)
}

fn paragraph(out: &mut Vec<Block>, mut children: Vec<Node>) -> Result<(), Failure> {
    if blank(&children) {
        return Ok(());
    }
    if let Some(Node::Text(s)) = children.first_mut() {
        s.value = s.value.trim_start().to_owned();
    }
    if let Some(Node::Text(s)) = children.last_mut() {
        s.value.truncate(s.value.trim_end().len());
    }
    children.retain(|n| !matches!(n, Node::Text(s) if s.value.is_empty()));
    out.push(Block::Paragraph(phrasing(children)?));
    Ok(())
}

enum Block {
    Paragraph(String),
    Other(String),
}

fn joined(blocks: &[Block]) -> String {
    blocks
        .iter()
        .map(|block| match block {
            Block::Paragraph(text) | Block::Other(text) => text.as_str(),
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

struct Widgets<'a> {
    references: &'a Value,
    sources: Vec<String>,
}

impl Widgets<'_> {
    fn widget(&self, element: &Element) -> Result<String, Failure> {
        let index = self.references[element.value()]["refIndex"]
            .as_u64()
            .ok_or(Failure::Conflict)?;
        self.sources
            .get(index as usize)
            .cloned()
            .ok_or(Failure::Conflict)
    }

    fn component(&self, element: &Element, mut children: Vec<Node>) -> Result<Node, Failure> {
        static LINES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{2,}").unwrap());
        if children.is_empty() {
            return Ok(raw(element.enclosed("")));
        }
        children.insert(0, raw("<x>".to_owned()));
        children.push(raw("</x>".to_owned()));
        let shown = phrasing(children)?;
        let content = shown
            .strip_prefix("<x>")
            .and_then(|rest| rest.strip_suffix("</x>"))
            .ok_or(Failure::Conflict)?;
        Ok(raw(element.enclosed(&LINES.replace_all(content, "\n"))))
    }

    fn inline<'a>(
        &self,
        children: impl IntoIterator<Item = &'a Child>,
    ) -> Result<Vec<Node>, Failure> {
        let mut out = Vec::new();
        let mut text = String::new();
        for child in children {
            let element = match child {
                Child::Text(value) => {
                    text.push_str(value);
                    continue;
                }
                Child::Element(element) => element,
            };
            strings(&mut out, &std::mem::take(&mut text));
            let value = element.value();
            match element.name.as_str() {
                "math" if element.block => out.push(raw(format!("\\[{value}\\]"))),
                "math" => out.push(raw(format!("\\({value}\\)"))),
                "code" => out.push(Node::InlineCode(mdast::InlineCode {
                    value: element
                        .children
                        .iter()
                        .map(|child| match child {
                            Child::Text(text) => text.as_str(),
                            Child::Element(_) => "[object Object]",
                        })
                        .collect(),
                    position: None,
                })),
                "Cite" => out.push(raw(element.enclosed(""))),
                "MemoryCite" => {}
                "svg" => out.push(raw(value.to_owned())),
                "__chatgptClientDefinedWidget" => out.push(raw(self.widget(element)?)),
                "Entity" if element.value.is_none() => {}
                name => {
                    let mut children = if name == "Entity" {
                        Vec::new()
                    } else {
                        self.inline(&element.children)?
                    };
                    if children.is_empty() && matches!(name, "Entity" | "Link") {
                        strings(&mut children, value);
                    }
                    let marked = matches!(name, "bold" | "italic");
                    if element.plain || marked && blank(&children) {
                        out.extend(children);
                    } else if name == "bold" {
                        out.push(Node::Strong(mdast::Strong {
                            children,
                            position: None,
                        }));
                    } else if name == "italic" {
                        out.push(Node::Emphasis(mdast::Emphasis {
                            children,
                            position: None,
                        }));
                    } else {
                        out.push(self.component(element, children)?);
                    }
                }
            }
        }
        strings(&mut out, &text);
        Ok(out)
    }

    fn block(&self, element: &Element) -> Result<Vec<Block>, Failure> {
        let text = match element.name.as_str() {
            "math" => format!("\\[\n{}\n\\]", element.value()),
            "svg" => element.value().to_owned(),
            "__chatgptClientDefinedWidget" => self.widget(element)?,
            _ => {
                let blocks = self.blocks(element)?;
                if element.plain {
                    return Ok(blocks);
                }
                let content = joined(&blocks);
                element.enclosed(&match blocks.as_slice() {
                    [] | [Block::Paragraph(_)] => content,
                    _ => format!("\n{content}\n"),
                })
            }
        };
        Ok(vec![Block::Other(text)])
    }

    fn flush(&self, out: &mut Vec<Block>, run: &[Child], place: Place) -> Result<(), Failure> {
        if place == Place::Layout
            && run
                .iter()
                .all(|child| !matches!(child, Child::Text(text) if !text.trim().is_empty()))
        {
            for child in run {
                paragraph(out, self.inline([child])?)?;
            }
            return Ok(());
        }
        paragraph(out, self.inline(run)?)
    }

    fn blocks(&self, parent: &Element) -> Result<Vec<Block>, Failure> {
        let place = parent.place();
        let mut out = Vec::new();
        let mut start = 0;
        for (index, child) in parent.children.iter().enumerate() {
            if let Child::Element(element) = child
                && !child.is_inline(place)
            {
                self.flush(&mut out, &parent.children[start..index], place)?;
                start = index + 1;
                out.extend(self.block(element)?);
            }
        }
        self.flush(&mut out, &parent.children[start..], place)?;
        Ok(out)
    }
}
