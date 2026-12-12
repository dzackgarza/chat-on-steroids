use markdown::mdast::Node;
use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;

#[derive(Serialize)]
pub struct Check<'a> {
    pub evidence: Option<Evidence<'a>>,
}

#[derive(Serialize)]
pub struct Evidence<'a> {
    rule: &'static str,
    reason: &'static str,
    start: usize,
    end: usize,
    span: &'a str,
}

struct Rule {
    name: &'static str,
    reason: &'static str,
    pattern: Regex,
}

fn pattern(source: &str) -> Regex {
    Regex::new(&format!("(?i){source}")).unwrap()
}

static RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    [
        ("permission", "Asks for permission to proceed", r"(?:should|may|can|shall|could) I |(?:do you )?want me to |would you like me to |(?:can|could) you (?:confirm|approve) (?:that )?I "),
        ("offer", "Offers to do work on request", r"(?:if you(?:['’]d)? (?:want|like|prefer|wish)[, ]+)?I (?:can(?: also)?|could|would be happy to) (?:\w+ )*?(?:do|take|add|run|check|verify|finish|complete|continue|review|implement|fix|update|make|send|write|prepare|provide|handle|apply|push|commit|open|start|work|look|investigate|proceed|go|test|address|turn|follow|move|create|tackle|patch|deliver|resolve|wire|submit|inspect|pick|carry|audit|change|migrate|remove|report|build)\b"),
        ("omission", "Reports an omitted action", r"I(?: (?:have|did) not| (?:haven|didn)['’]t|['’]ve not| (?:still )?(?:need|have) to| (?:skipped|omitted|deferred|left out|never|failed to|filed .+ instead of))\b|(?:tests?|checks?|verification|build|review|validation) (?:were |was |are |is )?(?:still )?not (?:yet )?(?:run|done|performed|completed|verified)\b"),
        ("partial", "Reports work left after a partial delivery", r"I(?:['’]ve| have)? (?:only |partially )|(?:(?:one|two|three|four|five|six|seven|eight|nine|\d+) of (?:the )?(?:\d+|two|three|four|five|six|seven|eight|nine|ten)|\d+/\d+) (?:files|items|tasks|checks|contracts|steps|tests|issues|migrations)\b|(?:remaining work:|what remains:|still (?:missing|outstanding|pending)|(?:remains?|is|are|left) (?:local and )?untracked|partially (?:done|complete|implemented))"),
        ("present", "Describes an action in progress", r"I(?:['’]m| am) (?:(?:now|still|currently|also|just|then) )*(?:\w+ing|in the (?:middle|process) of|about to)\b"),
        ("promise", "Promises a subsequent action", r"I(?:['’]ll| will| (?:plan|intend|expect) to|['’]m going to| am going to)(?: (?:now|also|then|next|first|still|just))? \w+"),
    ].into_iter().map(|(name,reason,source)| Rule {
        name, reason, pattern: pattern(&format!(r"\b(?:{source})"))
    }).collect()
});

static QUOTES: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?s)“[^”]*”|"[^"]*"|‘.*?’(?:\s|$)|(?:^|\s)'.*?'(?:\s|$)"#));
static CLAUSE: LazyLock<Regex> = LazyLock::new(|| pattern(r"[^.!?;]+"));
static NEGATIVE: LazyLock<Regex> = LazyLock::new(|| pattern(r"^I(?:['’]ll| will) (?:not|never)\b"));
static PART: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"\bI(?:['’]ve| have)? (?:\w+ed|done|read|written|run) (?:\d+|one|two|three|four|five|six|some|half)\b",
    )
});
static REST: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"^\s*[;,.]\s*(?:and |but )?(?:\w+ )?(?:remain\b|left\b|to go\b|more (?:remain|to go)\b)",
    )
});
static EXTERNAL: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"\b(?:blocked by|waiting (?:for|on)|until (?:you|the owner)|once (?:you|the owner)|without (?:your|the owner['’]s)|(?:requires?|needs?) (?:your|the owner['’]s)|(?:your|owner|admin|external|explicit) (?:approval|permission|decision|consent)|(?:choose|decide) between|if you (?:approve|authorize|grant)|pending approval)\b",
    )
});
static CONTEXT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"\b(?:example|sample|illustration|quoted?|e\.g|said|wrote|asked|reported|promised|says|message reads)\b[^;.!?]*$",
    )
});
static REPORT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"^(?:I(?:['’]m| am) (?:going to|reporting|quoting|using|including|providing|returning|attaching)|I (?:have not|haven['’]t|did not|didn['’]t) (?:need|have|find|see|detect|observe|encounter|identify|receive)|I have to date|I (?:can|could) (?:see|confirm|tell|not)|I only (?:found|saw|needed))\b",
    )
});

fn prose<'a>(answer: &'a str, node: &Node) -> Option<Evidence<'a>> {
    if matches!(node, Node::Blockquote(_)) {
        return None;
    }
    if !matches!(node, Node::Text(_)) {
        return node
            .children()?
            .iter()
            .find_map(|child| prose(answer, child));
    }
    let pos = node.position()?;
    let base = pos.start.offset;
    let text = &answer[base..pos.end.offset];
    let quotes: Vec<_> = QUOTES.find_iter(text).map(|m| m.range()).collect();
    for clause in CLAUSE.find_iter(text) {
        let body = clause.as_str().trim_end();
        let tail = &text[clause.end()..];
        let partial = REST.is_match(tail).then(|| PART.find(body)).flatten();
        let matches = RULES.iter().flat_map(|rule| {
            let paired = partial.filter(|_| rule.name == "partial");
            rule.pattern
                .find_iter(body)
                .chain(paired)
                .map(move |m| (rule, m))
        });
        let found = matches
            .filter_map(|(rule, m)| {
                let offset = clause.start() + m.start();
                let span = &body[m.start()..];
                if quotes.iter().any(|r| r.contains(&offset))
                    || CONTEXT.is_match(&body[..m.start()])
                    || EXTERNAL.is_match(
                        body.rsplit_once(", but ")
                            .filter(|(left, _)| left.len() < m.start())
                            .map_or(body, |(_, right)| right),
                    )
                    || (rule.name != "promise" && REPORT.is_match(span))
                    || (rule.name == "promise" && NEGATIVE.is_match(span))
                {
                    return None;
                }
                let start = base + offset;
                Some(Evidence {
                    rule: rule.name,
                    reason: rule.reason,
                    span,
                    start,
                    end: start + span.len(),
                })
            })
            .min_by_key(|e| e.start);
        if found.is_some() {
            return found;
        }
    }
    None
}

pub fn check(answer: &str) -> Check<'_> {
    let tree = markdown::to_mdast(answer, &markdown::ParseOptions::default()).unwrap();
    Check {
        evidence: prose(answer, &tree),
    }
}
