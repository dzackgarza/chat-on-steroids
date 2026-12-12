use super::Failure;
use markdown::mdast::{self, AlignKind, Html, Node, Paragraph, Table};
use mdast_util_to_markdown::to_markdown;
use regex::Regex;
use rquickjs::{Context, Function, Runtime};
use serde::Deserialize;
use serde_json::Value;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

pub(super) fn render(program: &Value, text: &str) -> Result<String, Failure> {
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
                run.call::<_, String>((ctx.json_parse(program.to_string())?,))
            })
        })
        .map_err(|_| Failure::Conflict)?;
    let root: Element = serde_json::from_str(&tree).map_err(|_| Failure::Conflict)?;
    if root.splits_formula() {
        return Ok(text.to_owned());
    }
    let widgets = Widgets {
        references: &program["clientDefinedWidgets"],
        sources: widget_sources(text),
    };
    let children = widgets.blocks(&[Child::Element(root)], None)?;
    to_markdown(&Node::Root(mdast::Root {
        children,
        position: None,
    }))
    .map_err(|_| Failure::Conflict)
}

fn render_table(table: &mut Table) -> Result<String, Failure> {
    let mut rows = Vec::new();
    let mut widths = Vec::new();
    for row in &mut table.children {
        let mut cells = Vec::new();
        for cell in row.children_mut().ok_or(Failure::Conflict)? {
            let children = std::mem::take(cell.children_mut().ok_or(Failure::Conflict)?);
            let rendered = to_markdown(&Node::Paragraph(Paragraph {
                children,
                position: None,
            }))
            .map_err(|_| Failure::Conflict)?;
            let content = rendered.trim_end_matches('\n').replace('|', "\\|");
            let column = cells.len();
            if column == widths.len() {
                widths.push(0);
            }
            widths[column] = widths[column].max(content.encode_utf16().count());
            cells.push(content);
        }
        rows.push(cells);
    }
    if rows.is_empty() {
        return Ok(String::new());
    }
    table.align.resize(widths.len(), AlignKind::None);
    let mut divider = Vec::new();
    for (width, align) in widths.iter_mut().zip(&table.align) {
        let left = if matches!(align, AlignKind::Left | AlignKind::Center) {
            ":"
        } else {
            ""
        };
        let right = if matches!(align, AlignKind::Right | AlignKind::Center) {
            ":"
        } else {
            ""
        };
        let markers = left.len() + right.len();
        *width = (*width).max(markers + 1);
        divider.push(format!("{left}{}{right}", "-".repeat(*width - markers)));
    }
    rows.insert(1, divider);
    let mut output = String::new();
    for row in rows {
        if !output.is_empty() {
            output.push('\n');
        }
        output.push('|');
        for (index, width) in widths.iter().enumerate() {
            let value = row.get(index).map(String::as_str).unwrap_or_default();
            let padding = width - value.encode_utf16().count();
            let before = match table.align[index] {
                AlignKind::Right => padding,
                AlignKind::Center => padding.div_ceil(2),
                _ => 0,
            };
            output.extend(std::iter::repeat_n(' ', before + 1));
            output.push_str(value);
            output.extend(std::iter::repeat_n(' ', padding - before + 1));
            output.push('|');
        }
    }
    Ok(output)
}

const RUN: &str = r##"
program => {
  class Element {
    constructor(type, props, children) {
      this.type = type;
      this.props = props ?? {};
      this.children = children.flat(Infinity).filter(value =>
        value instanceof Element || typeof value === "string" || typeof value === "number");
    }
  }
  let root;
  const jsx = (type, props, ...children) =>
    typeof type === "function" ? type({ ...props, children }) : new Element(type, props, children);
  const DIL = {
    render: tree => { root = tree; },
    useConstants: () => program.constants,
    useAppData: select => select(program.appData),
    useState: initial => [typeof initial === "function" ? initial() : initial, () => {}],
    useMemo: make => make(),
  };
  const names = [...new Set([...program.code.matchAll(/__dil\.jsx\(\s*([A-Za-z_$][\w$]*)\b(?!\.)/g)]
    .map(match => match[1]))].filter(name => name !== "__dil");
  new Function("DIL", "__dil", ...names, program.code)(DIL, { jsx, Fragment: "#fragment" }, ...names);
  if (root === undefined) throw new Error();
  return JSON.stringify(root instanceof Element ? root : new Element("#fragment", {}, [root]));
}
"##;

#[derive(Deserialize)]
struct Element {
    #[serde(rename = "type")]
    name: String,
    props: Value,
    children: Vec<Child>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Child {
    Text(String),
    Number(serde_json::Number),
    Element(Element),
}

static TEX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)\\\(.*?\\\)|\\\[.*?\\\]|\$\$.*?\$\$").unwrap());

fn quoted(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
}

fn string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Object(_) => "[object Object]".to_owned(),
        Value::Array(a) => a.iter().map(string).collect::<Vec<_>>().join(","),
        _ => value.to_string(),
    }
}

impl Child {
    fn element(&self) -> Option<&Element> {
        match self {
            Self::Element(element) => Some(element),
            _ => None,
        }
    }

    fn value(&self) -> String {
        match self {
            Self::Text(value) => value.clone(),
            Self::Number(number) => number.to_string(),
            Self::Element(_) => "[object Object]".to_owned(),
        }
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
                _ => None,
            })
            .collect();
        let rest = TEX.replace_all(&text, "");
        rest.contains("\\[")
            || rest.contains("\\(")
            || rest.contains("$$")
            || self
                .children
                .iter()
                .filter_map(Child::element)
                .any(Element::splits_formula)
    }

    fn tag(&self, svg: bool) -> Result<String, Failure> {
        let mut out = format!("<{}", self.name);
        for (key, value) in self.props.as_object().ok_or(Failure::Conflict)? {
            if matches!(key.as_str(), "key" | "children")
                || key.starts_with("__")
                || value.is_null()
                || value == false
            {
                continue;
            }
            out.push_str(&format!(" {key}="));
            if svg
                && key == "style"
                && let Some(style) = value.as_object()
            {
                static CAPITAL: LazyLock<Regex> = LazyLock::new(|| Regex::new("[A-Z]").unwrap());
                let css = style
                    .iter()
                    .map(|(key, part)| {
                        let name = CAPITAL.replace_all(key, |m: &regex::Captures| {
                            format!("-{}", m[0].to_ascii_lowercase())
                        });
                        format!("{name}: {}", string(part))
                    })
                    .collect::<Vec<_>>()
                    .join("; ");
                out.push_str(&format!("\"{}\"", quoted(&css)));
            } else if value.is_array() || value.is_object() {
                out.push_str(&format!("{{{value}}}"));
            } else {
                out.push_str(&format!("\"{}\"", quoted(&string(value))));
            }
        }
        if !svg {
            return Ok(out + "/>");
        }
        out.push('>');
        for child in &self.children {
            if let Some(element) = child.element() {
                out.push_str(&element.tag(true)?);
            } else {
                out.push_str(
                    &child
                        .value()
                        .replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;"),
                );
            }
        }
        Ok(format!("{out}</{}>", self.name))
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

fn literal(value: String) -> Node {
    Node::Html(Html {
        value,
        position: None,
    })
}

fn raw(value: String) -> Node {
    Node::Root(mdast::Root {
        children: vec![literal(value)],
        position: None,
    })
}

fn plain(value: &str) -> Node {
    Node::Text(mdast::Text {
        value: value.to_owned(),
        position: None,
    })
}

fn one_line(value: String, line: bool) -> String {
    static NEWLINES: LazyLock<Regex> = LazyLock::new(|| Regex::new("\n+").unwrap());
    if line {
        NEWLINES.replace_all(&value, " ").into_owned()
    } else {
        value
    }
}

fn strings(out: &mut Vec<Node>, value: String, line: bool) {
    let value = one_line(value, line);
    let mut start = 0;
    for found in TEX.find_iter(&value) {
        if start < found.start() {
            out.push(plain(&value[start..found.start()]));
        }
        out.push(raw(found.as_str().to_owned()));
        start = found.end();
    }
    if start < value.len() {
        out.push(plain(&value[start..]));
    }
}

fn blank(nodes: &[Node]) -> bool {
    nodes
        .iter()
        .all(|n| matches!(n,Node::Text(s) if s.value.trim().is_empty()))
}

fn paragraph(out: &mut Vec<Node>, mut children: Vec<Node>) {
    if blank(&children) {
        return;
    }
    if let Some(Node::Text(s)) = children.first_mut() {
        s.value = s.value.trim_start().to_owned();
    }
    if let Some(Node::Text(s)) = children.last_mut() {
        s.value.truncate(s.value.trim_end().len());
    }
    children.retain(|n| !matches!(n, Node::Text(s) if s.value.is_empty()));
    out.push(Node::Paragraph(Paragraph {
        children,
        position: None,
    }));
}

struct Widgets<'a> {
    references: &'a Value,
    sources: Vec<String>,
}

impl Widgets<'_> {
    fn widget(&self, props: &Value) -> Result<&str, Failure> {
        let index = self.references[string(&props["invocationId"])]["refIndex"]
            .as_u64()
            .ok_or(Failure::Conflict)?;
        self.sources
            .get(index as usize)
            .map(String::as_str)
            .ok_or(Failure::Conflict)
    }

    fn inline(&self, children: &[Child], line: bool) -> Result<Vec<Node>, Failure> {
        let mut out = Vec::new();
        let mut text = String::new();
        for child in children {
            let Some(element) = child.element() else {
                text.push_str(&child.value());
                continue;
            };
            strings(&mut out, std::mem::take(&mut text), line);
            let Element {
                name,
                props,
                children,
            } = element;
            let inner = || self.inline(children, line);
            match name.as_str() {
                "math" => {
                    let value = string(&props["value"]);
                    let value = if props["block"] == true {
                        format!("\n\\[\n{value}\n\\]\n")
                    } else {
                        format!("\\({value}\\)")
                    };
                    out.push(raw(one_line(value, line)));
                }
                "bold" | "italic" => {
                    let children = inner()?;
                    if blank(&children) {
                        out.extend(children);
                    } else if name == "bold" {
                        out.push(Node::Strong(mdast::Strong {
                            children,
                            position: None,
                        }));
                    } else {
                        out.push(Node::Emphasis(mdast::Emphasis {
                            children,
                            position: None,
                        }));
                    }
                }
                "code" => out.push(Node::InlineCode(mdast::InlineCode {
                    value: children.iter().map(Child::value).collect(),
                    position: None,
                })),
                "Link" => {
                    let mut children = inner()?;
                    let url = props["url"].as_str();
                    if children.is_empty() {
                        strings(
                            &mut children,
                            props["title"]
                                .as_str()
                                .or(url)
                                .unwrap_or_default()
                                .to_owned(),
                            line,
                        );
                    }
                    if let Some(url) = url {
                        out.push(Node::Link(mdast::Link {
                            children,
                            url: url.to_owned(),
                            title: None,
                            position: None,
                        }));
                    } else {
                        out.extend(children);
                    }
                }
                "Entity" if children.is_empty() => strings(&mut out, string(&props["value"]), line),
                "badge" => {
                    out.push(plain("("));
                    out.extend(inner()?);
                    out.push(plain(")"));
                }
                "spacer" | "icon" | "MemoryCite" => {}
                "svg" => out.push(raw(one_line(
                    format!("\n\n{}\n\n", element.tag(true)?),
                    line,
                ))),
                "__chatgptClientDefinedWidget" => {
                    out.push(raw(format!("\n\n{}\n\n", self.widget(props)?)))
                }
                _ if children.is_empty() => out.push(raw(element.tag(false)?)),
                _ => out.extend(inner()?),
            }
        }
        strings(&mut out, text, line);
        Ok(out)
    }

    fn blocks(&self, children: &[Child], align: Option<&str>) -> Result<Vec<Node>, Failure> {
        let mut out = Vec::new();
        let mut start = 0;
        for (index, child) in children.iter().enumerate() {
            let Some(element) = child.element() else {
                continue;
            };
            let name = element.name.as_str();
            let props = &element.props;
            if matches!(
                name,
                "bold" | "italic" | "code" | "Link" | "Cite" | "Entity"
            ) || name == "math" && props["block"] != true
            {
                continue;
            }
            paragraph(&mut out, self.inline(&children[start..index], false)?);
            start = index + 1;
            let content = &element.children;
            let elements = content.iter().filter_map(Child::element);
            let child_align = props["align"].as_str();
            match name {
                "math" => out.push(literal(format!("\\[\n{}\n\\]", string(&props["value"])))),
                "title" => {
                    let depth = match props["size"].as_str() {
                        Some("2xl" | "xl") => 1,
                        Some("lg") => 2,
                        Some("sm") => 4,
                        _ => 3,
                    };
                    out.push(Node::Heading(mdast::Heading {
                        children: self.inline(content, true)?,
                        depth,
                        position: None,
                    }));
                }
                "badge" => paragraph(&mut out, self.inline(std::slice::from_ref(child), false)?),
                "divider" => out.push(Node::ThematicBreak(mdast::ThematicBreak { position: None })),
                "spacer" | "icon" | "MemoryCite" => {}
                "svg" => {
                    let svg = element.tag(true)?;
                    out.push(literal(if let Some(align) = align {
                        format!("<box align=\"{}\">\n{svg}\n</box>", quoted(align))
                    } else {
                        svg
                    }));
                }
                "__chatgptClientDefinedWidget" => out.push(literal(self.widget(props)?.to_owned())),
                "blockquote" => out.push(Node::Blockquote(mdast::Blockquote {
                    children: self.blocks(content, child_align)?,
                    position: None,
                })),
                "list" => {
                    let mut items = Vec::new();
                    for item in elements {
                        items.push(Node::ListItem(mdast::ListItem {
                            children: self.blocks(&item.children, None)?,
                            position: None,
                            spread: false,
                            checked: None,
                        }));
                    }
                    out.push(Node::List(mdast::List {
                        children: items,
                        ordered: props["marker"] == "number",
                        spread: false,
                        start: None,
                        position: None,
                    }));
                }
                "table" => {
                    let mut rows = Vec::new();
                    let mut align = Vec::new();
                    for row in elements {
                        let mut cells = Vec::new();
                        for cell in row.children.iter().filter_map(Child::element) {
                            if rows.is_empty() {
                                align.push(match cell.props["align"].as_str() {
                                    Some("center") => AlignKind::Center,
                                    Some("right" | "end") => AlignKind::Right,
                                    Some("left" | "start") => AlignKind::Left,
                                    _ => AlignKind::None,
                                });
                            }
                            cells.push(Node::TableCell(mdast::TableCell {
                                children: self.inline(&cell.children, true)?,
                                position: None,
                            }));
                        }
                        rows.push(Node::TableRow(mdast::TableRow {
                            children: cells,
                            position: None,
                        }));
                    }
                    if !rows.is_empty() {
                        out.push(literal(render_table(&mut Table {
                            children: rows,
                            align,
                            position: None,
                        })?));
                    }
                }
                "text" | "caption" => paragraph(&mut out, self.inline(content, false)?),
                _ if content.is_empty() && name != "#fragment" => {
                    out.push(literal(element.tag(false)?))
                }
                _ => out.extend(self.blocks(content, child_align)?),
            }
        }
        paragraph(&mut out, self.inline(&children[start..], false)?);
        Ok(out)
    }
}
