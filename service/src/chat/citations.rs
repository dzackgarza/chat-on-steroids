use super::{
    Failure::{self, Conflict},
    dil,
    graph::{items, string},
};
use chrono::DateTime;
use regex::{Captures, Regex};
use serde::Serialize;
use serde_json::Value;
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
    sync::LazyLock,
};
use url::Url;

#[derive(Clone, Serialize)]
struct Source {
    stored: bool,
    title: String,
    url: Option<String>,
    snippet: Option<String>,
    site: String,
    date: Option<String>,
}

impl Source {
    fn missing(name: String) -> Self {
        Self {
            stored: false,
            title: name,
            url: None,
            snippet: None,
            site: "Source not stored".to_owned(),
            date: None,
        }
    }

    fn linked(item: &Value, site: &Value, date: Option<String>) -> Result<Option<Self>, Failure> {
        let Some(url) = filled(&item["url"])? else {
            return Ok(None);
        };
        let site = match filled(site)? {
            Some(site) => site,
            None => Url::parse(&url)
                .map_err(|_| Conflict)?
                .host_str()
                .unwrap_or_default()
                .to_owned(),
        };
        Ok(Some(Self {
            stored: true,
            title: filled(&item["title"])?.unwrap_or_else(|| url.clone()),
            snippet: filled(&item["snippet"])?,
            url: Some(url),
            site,
            date,
        }))
    }

    fn page(item: &Value) -> Result<Option<Self>, Failure> {
        let date = match item["pub_date"].as_f64().filter(|seconds| *seconds != 0.0) {
            Some(seconds) => Some(
                DateTime::from_timestamp_millis((seconds * 1000.0) as i64)
                    .ok_or(Conflict)?
                    .format("%Y-%m-%d")
                    .to_string(),
            ),
            None => None,
        };
        Self::linked(item, &item["attribution"], date)
    }

    fn result(item: &Value) -> Result<Option<Self>, Failure> {
        let date = string(&item["metadata_label"])?.map(str::to_owned);
        Self::linked(item, &item["source_label"], date)
    }

    fn same(&self, other: &Self) -> bool {
        self.url == other.url
            && (self.url.is_some() || self.site == other.site && self.title == other.title)
    }
}

fn filled(value: &Value) -> Result<Option<String>, Failure> {
    Ok(string(value)?
        .filter(|text| !text.is_empty())
        .map(str::to_owned))
}

fn referenced(reference: &Value) -> Result<Vec<Source>, Failure> {
    match string(&reference["type"])? {
        Some("grouped_webpages" | "grouped_webpages_model_predicted_fallback") => {
            items(&reference["items"])?
                .iter()
                .filter_map(|item| Source::page(item).transpose())
                .collect()
        }
        Some("webpage_extended") => Ok(Source::page(reference)?.into_iter().collect()),
        Some("file") => {
            let name = string(&reference["name"])?.ok_or(Conflict)?;
            let start = &reference["page_range_start"];
            let end = &reference["page_range_end"];
            let pages = match (start.is_number(), end.is_number() && end != start) {
                (true, true) => format!(", p. {start}–{end}"),
                (true, false) => format!(", p. {start}"),
                _ => String::new(),
            };
            Ok(vec![Source {
                stored: true,
                title: name.to_owned(),
                url: None,
                snippet: filled(&reference["snippet"])?,
                site: format!("{name}{pages}"),
                date: None,
            }])
        }
        _ => Ok(Vec::new()),
    }
}

fn reference_name(value: &Value) -> Option<String> {
    match value {
        Value::Object(name) => Some(format!(
            "turn{}{}{}",
            name.get("turn_index")?,
            name.get("ref_type")?.as_str()?,
            name.get("ref_index")?
        )),
        _ => value.as_str().map(str::to_owned),
    }
    .filter(|name| !name.is_empty())
}

fn stored_references(
    program: &Value,
    turn: Vec<&Value>,
) -> Result<HashMap<String, Option<Source>>, Failure> {
    let mut known = HashMap::new();
    for (_, result) in dil::cited(program) {
        for item in items(&result["state"]["items"])? {
            if let Some(name) = filled(&item["ref_id"])?
                && !known.contains_key(&name)
            {
                known.insert(name, Source::result(item)?);
            }
        }
    }
    for message in turn {
        for group in items(&message["metadata"]["search_result_groups"])? {
            for entry in items(&group["entries"])? {
                if let Some(name) = reference_name(&entry["ref_id"])
                    && !known.contains_key(&name)
                {
                    known.insert(name, Source::page(entry)?);
                }
            }
        }
    }
    Ok(known)
}

fn marker(sources: &mut Vec<Source>, cited: Vec<Source>) -> String {
    let mut seen = HashSet::new();
    let mut positions = String::new();
    for source in cited {
        let index = sources.iter().position(|earlier| earlier.same(&source));
        let index = index.unwrap_or_else(|| {
            sources.push(source);
            sources.len() - 1
        });
        if seen.insert(index) {
            positions.push_str(&format!("\u{e202}{}", index + 1));
        }
    }
    if positions.is_empty() {
        positions
    } else {
        format!("\u{e200}cite{positions}\u{e201}")
    }
}

pub(super) fn reply<'a>(
    text: &str,
    metadata: &Value,
    turn: &dyn Fn() -> Vec<&'a Value>,
) -> Result<(String, Value), Failure> {
    static FORMS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r#"<Cite\s+(?:ref|refs|__resolutionId)=(?:"[^"]*"|\{\[[^\]]*\]\})\s*/>"#,
            r"|\x{e200}[^\x{e201}]*\x{e201}|【[^【】]*†[^【】]*】|[\x{e203}\x{e204}\x{e206}]"
        ))
        .unwrap()
    });
    static QUOTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""([^"]*)""#).unwrap());
    let program = &metadata["model_dil_v2"];
    let mut matched = HashMap::new();
    for reference in items(&metadata["content_references"])? {
        if let Some(found) = string(&reference["matched_text"])?.filter(|s| !s.trim().is_empty()) {
            matched.entry(found).or_insert(reference);
        }
    }
    let mut markers: Vec<(usize, &str)> = matched
        .keys()
        .flat_map(|found| text.match_indices(*found))
        .chain(FORMS.find_iter(text).map(|m| (m.start(), m.as_str())))
        .collect();
    markers.sort_by_key(|(at, found)| (*at, Reverse(found.len())));
    let mut known = None;
    let mut sources = Vec::new();
    let mut shown = String::new();
    let mut end = 0;
    for (at, found) in markers {
        if at < end {
            continue;
        }
        shown.push_str(&text[end..at]);
        end = at + found.len();
        if let Some(reference) = matched.get(found) {
            let cited = marker(&mut sources, referenced(reference)?);
            shown.push_str(if cited.is_empty() {
                string(&reference["alt"])?.unwrap_or_default()
            } else {
                &cited
            });
            continue;
        }
        let mut cited = Vec::new();
        if found.starts_with("<Cite") {
            for name in QUOTED.captures_iter(found).map(|name| name[1].to_owned()) {
                if found.contains("__resolutionId=") {
                    for (_, result) in dil::cited(program).filter(|(id, _)| **id == name) {
                        for item in items(&result["state"]["items"])? {
                            cited.extend(Source::result(item)?);
                        }
                    }
                    continue;
                }
                if known.is_none() {
                    known = Some(stored_references(program, turn())?);
                }
                let source = known.as_ref().and_then(|known| known.get(&name)?.clone());
                cited.push(source.unwrap_or_else(|| Source::missing(name)));
            }
        } else if let Some(inner) = found
            .strip_prefix('\u{e200}')
            .and_then(|rest| rest.strip_suffix('\u{e201}'))
        {
            let names = inner.split_once('\u{e202}').map_or(inner, |(_, names)| names);
            cited.push(Source::missing(names.replace('\u{e202}', ", ")));
        } else if let Some(inner) = found
            .strip_prefix('【')
            .and_then(|rest| rest.strip_suffix('】'))
        {
            cited.push(Source::missing(inner.to_owned()));
        }
        shown.push_str(&marker(&mut sources, cited));
    }
    shown.push_str(&text[end..]);
    Ok((shown, serde_json::to_value(sources)?))
}

fn markdown_url(url: &str) -> String {
    url.replace('(', "%28").replace(')', "%29")
}

pub fn linked_text(message: &Value) -> String {
    static LINK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(\x60{3,}(?s:.*?)(?:\x60{3,}|\z)|\x60[^\x60\n]*\x60)",
            r#"|<Link\b[^>]*?\burl=(?:"([^">]*)"|\{("(?:[^"\\>]|\\[^>])*")\})(?:[^>]*[^/>])?>((?s:.*?))</Link>"#
        ))
        .unwrap()
    });
    static CITED: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\x{e200}cite\x{e202}([^\x{e201}]*)\x{e201}").unwrap());
    let text = LINK.replace_all(
        message["text"].as_str().unwrap_or_default(),
        |found: &Captures| {
            let url = found.get(2).map(|url| url.as_str().to_owned()).or_else(|| {
                serde_json::from_str(found.get(3)?.as_str()).ok()
            });
            match url {
                Some(url) => format!("[{}]({})", &found[4], markdown_url(&url)),
                None => found[0].to_owned(),
            }
        },
    );
    CITED
        .replace_all(&text, |found: &Captures| {
            let links: Vec<_> = found[1]
                .split('\u{e202}')
                .filter_map(|position| {
                    let source = &message["sources"][position.parse::<usize>().ok()?.checked_sub(1)?];
                    let site = source["site"].as_str()?;
                    Some(match source["url"].as_str() {
                        None => site.to_owned(),
                        Some(url) => {
                            let site = site
                                .replace('\\', "\\\\")
                                .replace('[', "\\[")
                                .replace(']', "\\]");
                            format!("[{site}]({})", markdown_url(url))
                        }
                    })
                })
                .collect();
            format!("({})", links.join(", "))
        })
        .into_owned()
}

pub fn search_text(message: &Value) -> String {
    let text = linked_text(message);
    if message["role"] == "assistant" {
        dil::without_tags(&text)
    } else {
        text
    }
}
