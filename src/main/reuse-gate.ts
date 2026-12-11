import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

import { currentCall } from "./mcp/call-context.js";
import { recordBaselinePhase } from "./mcp/inbound.js";
import type { Hunk } from "./codex/apply-patch/index.js";
import { workstreamConversation } from "./workstreams.js";

export interface ReuseSearchEntry {
  names: string[];
  searched: string[];
  found: string;
  why_new: string;
}

const accounted = new Map<string, Set<string>>();
const pending = new Map<string, Set<string>>();

function setFor(map: Map<string, Set<string>>, key: string): Set<string> {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  return set;
}

const SEARCH_COMMAND = /(^|[\s;&|(])(rg|grep|egrep|git\s+grep|fd|fdfind|find|ast-grep|sg|probe|ack|ag|loogle|just\s+placement)(\s|$)/;
const searches = new Map<string, string[]>();

function readerKey(): string | null {
  const call = currentCall();
  if (!call?.workstreamId) return null;
  const reader = workstreamConversation(call.workstreamId) ?? `claim:${call.workstreamClaimId ?? ""}`;
  return `${call.workstreamId}\u0000${reader}`;
}

function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function noteSearch(tool: string, args: Record<string, unknown>): void {
  const key = readerKey();
  if (!key) return;
  const texts: string[] = [];
  if (tool === "find") {
    for (const value of Object.values(args)) {
      if (typeof value === "string") texts.push(value);
      else if (Array.isArray(value)) texts.push(...value.filter((item): item is string => typeof item === "string"));
    }
  } else if (tool === "read" && Array.isArray(args["paths"])) {
    for (const path of args["paths"]) if (typeof path === "string" && /[*?\[]/.test(path)) texts.push(path);
  } else if (tool === "exec_command") {
    const commands = [args["cmd"], ...(Array.isArray(args["cmds"]) ? args["cmds"] : [])];
    for (const command of commands) if (typeof command === "string" && SEARCH_COMMAND.test(command)) texts.push(command);
  }
  if (texts.length === 0) return;
  const list = searches.get(key) ?? [];
  list.push(...texts.map(normalise));
  searches.set(key, list.slice(-2000));
}

const CODE_EXTENSIONS = ["py", "pyi", "sage", "ts", "tsx", "js", "jsx", "mjs", "cjs", "lean", "rs"];
const CODE_FILE = new RegExp(`\\.(?:${CODE_EXTENSIONS.join("|")})$`);
const CODE_PATHS = CODE_EXTENSIONS.map((extension) => `*.${extension}`);
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|(^|\/)test_[^/]*$|[._-](test|spec)\.[a-z]+$/;

function definitionPattern(path: string): RegExp | null {
  if (/\.(py|pyi|sage)$/.test(path)) return /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/;
  if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(path))
    return /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;
  if (/\.lean$/.test(path))
    return /^\s*(?:@\[[^\]]*\]\s*)?(?:(?:private|protected|noncomputable|partial|unsafe|nonrec)\s+)*(?:def|theorem|lemma|structure|class|inductive|instance|abbrev)\s+([^\s:({[]+)/;
  if (/\.rs$/.test(path)) return /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:fn|struct|enum|trait|type)\s+([A-Za-z_]\w*)/;
  return null;
}

function names(lines: readonly string[], pattern: RegExp): Set<string> {
  const found = new Set<string>();
  for (const line of lines) {
    const match = pattern.exec(line);
    if (match?.[1]) found.add(match[1]);
  }
  return found;
}

function exempt(name: string): boolean {
  return /^__\w+__$/.test(name) || /^test(_|[A-Z0-9]|$)/.test(name);
}

export function mintedNames(hunks: readonly Hunk[]): string[] {
  const minted: string[] = [];
  for (const hunk of hunks) {
    if (hunk.kind === "delete_file") continue;
    const path = hunk.kind === "update_file" ? (hunk.movePath ?? hunk.path) : hunk.path;
    if (!CODE_FILE.test(path) || TEST_FILE.test(path)) continue;
    const pattern = definitionPattern(path);
    if (hunk.kind === "add_file") {
      minted.push(path);
      if (pattern) for (const name of names(hunk.contents.split("\n"), pattern)) if (!exempt(name)) minted.push(name);
      continue;
    }
    if (!pattern) continue;
    const removed = names(hunk.chunks.flatMap((chunk) => chunk.oldLines), pattern);
    const added = names(hunk.chunks.flatMap((chunk) => chunk.newLines), pattern);
    for (const name of added) if (!removed.has(name) && !exempt(name)) minted.push(name);
  }
  return [...new Set(minted)];
}

const HOW =
  "Before minting anything, search for what the repository already owns: the concept, its mathematical or " +
  "domain name, likely owners and base classes, not the name you are about to invent.";

const DEFINITION_WORDS = new Set([
  "def", "class", "function", "interface", "type", "enum", "theorem", "lemma", "structure", "inductive",
  "instance", "abbrev", "fn", "struct", "trait", "export", "async", "pub", "private", "noncomputable",
]);

function searchTerms(query: string): string[] {
  const quoted = [...query.matchAll(/'([^']*)'|"([^"]*)"/g)].map((match) => match[1] ?? match[2] ?? "");
  let patterns = quoted;
  if (patterns.length === 0 && /[*?\[]/.test(query) && !SEARCH_COMMAND.test(query)) {
    const components = query.split(/[\\/]/);
    const firstGlob = components.findIndex((part) => /[*?\[]/.test(part));
    patterns = components.slice(firstGlob).map((part) => part.replace(/\.[A-Za-z0-9]+$/, ""));
  } else if (patterns.length === 0) {
    const words = query.split(" ");
    const tool = words.findIndex((word) => SEARCH_COMMAND.test(word));
    patterns = tool < 0 ? [query] : words.slice(tool + 1).filter((word) => !word.startsWith("-")).slice(0, 1);
  }
  return patterns
    .flatMap((pattern) => pattern.replace(/\\[A-Za-z]/g, " ").split(/[^A-Za-z0-9_]+/))
    .filter((term) => term.length >= 2 && !DEFINITION_WORDS.has(term.toLowerCase()));
}

type SearchVerdict =
  | { kind: "counted"; query: string }
  | { kind: "not_run"; query: string }
  | { kind: "only_new_names"; query: string; names: string[] };

export function judgeSearch(query: string, ran: readonly string[], newNames: ReadonlySet<string>): SearchVerdict {
  const wanted = normalise(query);
  const terms = searchTerms(wanted);
  const fresh = terms.filter((term) => !newNames.has(term.toLowerCase()));
  if (terms.length > 0 && fresh.length === 0) return { kind: "only_new_names", query: wanted, names: [...new Set(terms)] };
  if (!wanted || !ran.some((done) => done.includes(wanted))) return { kind: "not_run", query: wanted };
  return { kind: "counted", query: wanted };
}

function newNameSet(minted: readonly string[]): Set<string> {
  return new Set(minted.map((name) => name.split("/").pop()!.replace(/\.[a-z]+$/, "").toLowerCase()));
}

function countingSearches(key: string, minted: readonly string[]): string[] {
  const ran = searches.get(key) ?? [];
  const names = newNameSet(minted);
  const counting = ran.filter((query) => judgeSearch(query, ran, names).kind === "counted");
  return [...new Set(counting.reverse())].slice(0, 6);
}

function quotableSearches(key: string, minted: readonly string[]): string {
  const counting = countingSearches(key, minted);
  if (counting.length > 0)
    return `Searches this chat has run that count (copy one exactly into searched): ${counting.map((q) => JSON.stringify(q)).join(", ")}.`;
  return (
    "This chat has run no search that counts yet. Call read with a paths glob for the concept's mathematical or domain name " +
    "and likely owner (a word that is not one of the new names), then put that exact glob in searched. " +
    "A find query also counts when find is exposed."
  );
}

function recordProblems(key: string, minted: readonly string[], record: readonly ReuseSearchEntry[]): string[] {
  const ran = searches.get(key) ?? [];
  const problems: string[] = [];
  const covered = new Set(record.flatMap((entry) => entry.names));
  const uncovered = minted.filter((name) => !covered.has(name));
  if (uncovered.length > 0) problems.push(`no reuse_search entry names ${uncovered.join(", ")}`);
  const newNames = newNameSet(minted);
  for (const entry of record) {
    const label = entry.names.join(", ") || "(an entry with no names)";
    if (!entry.found.trim() || !entry.why_new.trim()) problems.push(`${label}: found and why_new must both be filled in`);
    const verdicts = entry.searched.map((query) => judgeSearch(query, ran, newNames));
    if (verdicts.some((verdict) => verdict.kind === "counted")) continue;
    const reasons = verdicts.map((verdict) => {
      switch (verdict.kind) {
        case "not_run":
          return `${JSON.stringify(verdict.query)} was not run verbatim in this chat (as a read glob, find call or an rg/grep/fd/ast-grep/probe command)`;
        case "only_new_names":
          return `${JSON.stringify(verdict.query)} searches only for new names (${verdict.names.join(", ")}), which nothing can predate`;
        case "counted":
          return assert.fail("a counted search leaves no reason");
      }
    });
    problems.push(`${label}: no searched entry counts: ${reasons.length > 0 ? reasons.join("; ") : "searched is empty"}`);
  }
  return problems;
}

export async function reuseGateRefusal(
  hunks: readonly Hunk[],
  record: readonly ReuseSearchEntry[] | undefined,
  root: string | null,
): Promise<string | null> {
  const key = readerKey();
  if (!key) return null;
  const done = accounted.get(key);
  let minted = mintedNames(hunks).filter((name) => !done?.has(name));
  if (root && minted.length > 0) {
    const head = await gitHead(root);
    const existing = head ? await alreadyDefined(root, head, minted) : new Set<string>();
    minted = minted.filter((name) => !existing.has(name));
  }
  if (minted.length === 0) return null;
  const how = `${HOW} Then send the same patch with reuse_search: [{names, searched, found, why_new}], one entry per new name or group of names.`;
  if (!record || record.length === 0)
    return `REUSE_SEARCH_REQUIRED: this patch adds ${minted.join(", ")}, so it was not applied. ${how}`;
  const problems = recordProblems(key, minted, record);
  if (problems.length > 0)
    return (
      `REUSE_SEARCH_REJECTED: this patch adds ${minted.join(", ")}, and its reuse_search record does not hold, so it was not applied: ` +
      `${problems.join("; ")}. ${quotableSearches(key, minted)} Then send the same patch with the corrected reuse_search.`
    );
  for (const name of minted) setFor(accounted, key).add(name);
  return null;
}

export function settlePendingThroughPatch(record: readonly ReuseSearchEntry[] | undefined): string | null {
  const key = readerKey();
  if (!key || !pending.get(key)?.size) return null;
  if (!record?.length) return reusePendingRefusal("apply_patch", {});
  const accepted = acceptReuseRecord(record);
  return accepted.ok ? null : accepted.text;
}

interface Snapshot {
  key: string;
  root: string;
  base: string;
  headReflog: string;
  before: Set<string>;
}

interface GitOutcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runGit(root: string, args: string[]): Promise<GitOutcome> {
  return new Promise((resolve) => {
    const child = spawn("git", ["--no-optional-locks", "-C", root, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error) => resolve({ status: null, stdout, stderr: String(error) }));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function git(root: string, args: string[]): Promise<string> {
  const outcome = await runGit(root, args);
  assert.equal(outcome.status, 0, `git ${args.join(" ")} in ${root} failed: ${outcome.stderr.trim()}`);
  return outcome.stdout;
}

async function gitHead(root: string): Promise<string | null> {
  const head = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.status === 0) return head.stdout.trim();
  const symbolic = await runGit(root, ["symbolic-ref", "--quiet", "HEAD"]);
  assert.equal(symbolic.status, 0, `git HEAD in ${root} failed: ${symbolic.stderr.trim() || head.stderr.trim()}`);
  const ref = symbolic.stdout.trim();
  assert(ref.startsWith("refs/heads/"), `git HEAD in ${root} does not name a local branch: ${ref}`);
  const exists = await runGit(root, ["show-ref", "--exists", ref]);
  assert.equal(exists.status, 2, `git HEAD in ${root} does not resolve to a commit: ${exists.stderr.trim() || head.stderr.trim() || ref}`);
  return null;
}

const ANY_DEFINITION =
  "(def|class|function\\*?|interface|type|enum|theorem|lemma|structure|inductive|instance|abbrev|fn|struct|trait)";

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

export async function alreadyDefined(root: string, rev: string, candidates: readonly string[]): Promise<Set<string>> {
  const names = candidates.filter((name) => !name.includes("/"));
  const found = new Set<string>();
  if (names.length === 0) return found;
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).trim();
  for (let i = 0; i < names.length; i += 40) {
    const batch = names.slice(i, i + 40);
    const pattern = `${ANY_DEFINITION}\\s+(${batch.map(escapeRegex).join("|")})([^A-Za-z0-9_'.]|$)`;
    const outcome = await runGit(top, ["grep", "-h", "-o", "-E", pattern, rev, "--"]);
    assert(outcome.status === 0 || outcome.status === 1, `git grep in ${top} failed: ${outcome.stderr.trim()}`);
    const out = outcome.stdout;
    for (const name of batch) if (new RegExp(`\\s${escapeRegex(name)}([^A-Za-z0-9_'.]|$)`).test(out)) found.add(name);
  }
  return found;
}

export async function worktreeMinted(root: string, base: string, position?: "before" | "after"): Promise<Set<string>> {
  const minted = new Set<string>();
  recordBaselinePhase(position, "tracked");
  const diff = await git(root, [
    "-c", "diff.autoRefreshIndex=false", "diff", "-U0", "--no-color", "--no-ext-diff",
    "--no-textconv", base, "--", ...CODE_PATHS,
  ]);
  let path = "";
  const added = new Map<string, Set<string>>();
  const removed = new Map<string, Set<string>>();
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      path = line.startsWith("+++ b/") ? line.slice(6) : "";
      continue;
    }
    if (line.startsWith("--- ") || !path || !CODE_FILE.test(path) || TEST_FILE.test(path)) continue;
    const pattern = definitionPattern(path);
    if (!pattern || !(line.startsWith("+") || line.startsWith("-"))) continue;
    const match = pattern.exec(line.slice(1));
    if (!match?.[1] || exempt(match[1])) continue;
    setFor(line.startsWith("+") ? added : removed, path).add(match[1]);
  }
  for (const [file, names] of added) for (const name of names) if (!removed.get(file)?.has(name)) minted.add(name);
  recordBaselinePhase(position, "untracked");
  const untracked = await git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...CODE_PATHS]);
  recordBaselinePhase(position, "enumerated");
  for (const file of untracked.split("\0").filter(Boolean)) {
    if (!CODE_FILE.test(file) || TEST_FILE.test(file)) continue;
    minted.add(file);
    const pattern = definitionPattern(file);
    const text = pattern ? await readFile(`${root}/${file}`, "utf8") : "";
    if (pattern) for (const name of names(text.slice(0, 1_000_000).split("\n"), pattern)) if (!exempt(name)) minted.add(name);
  }
  return minted;
}

export async function snapshotBeforeCommand(root: string | null): Promise<Snapshot | null> {
  const key = readerKey();
  if (!key || !root) return null;
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).trim();
  const head = await gitHead(top);
  const base = head ?? (await git(top, ["hash-object", "-t", "tree", "--stdin"])).trim();
  const headReflog = head ? (await git(top, ["reflog", "show", "-1", "--format=%H%x00%gs", "HEAD"])).trimEnd() : "";
  return { key, root: top, base, headReflog, before: await worktreeMinted(top, base, "before") };
}

export async function noteCommandMinted(snapshot: Snapshot | null): Promise<string[]> {
  if (!snapshot) return [];
  let base = snapshot.base;
  const head = await gitHead(snapshot.root);
  if (head !== null && head !== base && snapshot.headReflog) {
    const reflog = (await git(snapshot.root, ["reflog", "show", "-2", "--format=%H%x00%gs", "HEAD"])).trimEnd().split("\n");
    if (reflog[1] === snapshot.headReflog && reflog[0]?.startsWith(`${head}\u0000`) &&
        /^(?:merge|pull)(?:\s|:).*: Fast-forward$/.test(reflog[0].slice(head.length + 1))) {
      const ancestry = await runGit(snapshot.root, ["merge-base", "--is-ancestor", base, head]);
      assert(ancestry.status === 0 || ancestry.status === 1, `git ancestry in ${snapshot.root} failed: ${ancestry.stderr.trim()}`);
      if (ancestry.status === 0 && (await git(snapshot.root, ["for-each-ref", `--contains=${head}`, "--format=%(refname)", "refs/remotes/"])).trim()) base = head;
    }
  }
  const after = await worktreeMinted(snapshot.root, base, "after");
  const done = accounted.get(snapshot.key);
  let fresh = [...after].filter((name) => !snapshot.before.has(name) && !done?.has(name));
  const existing = await alreadyDefined(snapshot.root, base, fresh);
  fresh = fresh.filter((name) => !existing.has(name));
  for (const name of fresh) setFor(pending, snapshot.key).add(name);
  return fresh;
}

export function reusePendingRefusal(tool: string, args: Record<string, unknown>): string | null {
  if (tool === "read" || tool === "find" || tool === "view_image") return null;
  if (tool === "apply_patch" && Array.isArray(args["reuse_search"])) return null;
  const key = readerKey();
  if (!key) return null;
  const waiting = pending.get(key);
  if (!waiting || waiting.size === 0) return null;
  return (
    `REUSE_SEARCH_PENDING: a command you ran added ${[...waiting].join(", ")} with no reuse record, so nothing was run. ` +
    `${HOW} ${quotableSearches(key, [...waiting])} Then call apply_patch with a reuse_search whose entries cover those names ` +
    "(the patch may contain only unchanged context from an existing file; no unrelated edit is required). If the addition was a mistake, " +
    "revert it and say so in why_new. read and find stay available meanwhile."
  );
}

export function acceptReuseRecord(record: readonly ReuseSearchEntry[]): { ok: true; text: string } | { ok: false; text: string } {
  const key = readerKey();
  if (!key) return { ok: false, text: "reuse_record works only inside a claimed workstream." };
  const waiting = [...(pending.get(key) ?? [])];
  if (waiting.length === 0) return { ok: true, text: "Nothing is pending; no record was needed." };
  const problems = recordProblems(key, waiting, record);
  if (problems.length > 0)
    return {
      ok: false,
      text:
        `REUSE_SEARCH_REJECTED: ${problems.join("; ")}. ${quotableSearches(key, waiting)} ` +
        "Then call apply_patch again with the corrected reuse_search.",
    };
  for (const name of waiting) setFor(accounted, key).add(name);
  pending.delete(key);
  return { ok: true, text: `Recorded. ${waiting.join(", ")} are accounted for; continue.` };
}
