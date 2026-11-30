import assert from "node:assert/strict";
import { lstatSync, statSync } from "node:fs";
import { join } from "node:path";

import { readDurable, writeDurableSoon } from "./durable.js";
import { type CallCaller, currentCall } from "./mcp/call-context.js";
import { workstreamConversation, workstreamWorkspace } from "./workstreams.js";

export const RULES_EXEMPT_TOOLS = new Set(["read", "find", "view_image"]);

interface Coverage {
  path: string;
  totalLines: number | null;
  read: Array<[number, number]>;
}

const coverage = new Map<string, Coverage>();
let loaded: Promise<void> | null = null;

function load(): Promise<void> {
  loaded ??= readDurable<Record<string, Coverage>>("rules-coverage").then((saved) => {
    for (const [key, entry] of Object.entries(saved ?? {})) if (!coverage.has(key)) coverage.set(key, entry);
  });
  return loaded;
}

function save(): void {
  writeDurableSoon("rules-coverage", Object.fromEntries(coverage));
}

function readerKey(workstreamId: string, claimId: string | null, realPath: string, caller: CallCaller): string {
  const reader =
    workstreamConversation(workstreamId) ??
    caller.conversationId ??
    (caller.sessionKey ? `session:${caller.sessionKey}` : null) ??
    `claim:${claimId ?? ""}`;
  return `${workstreamId}\u0000${reader}\u0000${realPath}`;
}

function addInterval(read: Array<[number, number]>, first: number, last: number): Array<[number, number]> {
  const merged: Array<[number, number]> = [];
  for (const [a, b] of [...read, [first, last] as [number, number]].sort((x, y) => x[0] - y[0])) {
    const tail = merged[merged.length - 1];
    if (tail && a <= tail[1] + 1) tail[1] = Math.max(tail[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

function unread(entry: Coverage): Array<[number, number]> {
  const total = entry.totalLines;
  if (total === null) return [[1, Number.POSITIVE_INFINITY]];
  const gaps: Array<[number, number]> = [];
  let next = 1;
  for (const [a, b] of entry.read) {
    if (a > next) gaps.push([next, Math.min(a - 1, total)]);
    next = Math.max(next, b + 1);
  }
  if (next <= total) gaps.push([next, total]);
  return gaps;
}

function rulesVirtualPath(workstreamId: string): string | null {
  const workspace = workstreamWorkspace(workstreamId);
  return workspace ? `${workspace.replace(/\/+$/, "")}/AGENTS.md` : null;
}

export async function noteRulesRead(realPath: string, first: number, last: number, totalLines: number | null, resolveWorkspace: (path: string) => Promise<string>): Promise<void> {
  const call = currentCall();
  if (!call?.workstreamId || last < first) return;
  const rules = await rulesFileFor(call.workstreamId, resolveWorkspace);
  if (rules.kind !== "rules" || rules.path !== realPath) return;
  await load();
  const path = realPath;
  const key = readerKey(call.workstreamId, call.workstreamClaimId, path, call.caller);
  const prior = coverage.get(key) ?? { path, totalLines, read: [] };
  coverage.set(key, {
    path,
    totalLines: totalLines ?? prior.totalLines,
    read: addInterval(prior.read, first, last),
  });
  save();
}

type RulesFile =
  | { kind: "no-workspace" }
  | { kind: "no-rules-file"; workspace: string }
  | { kind: "rules"; virtual: string; path: string };

async function rulesFileFor(
  workstreamId: string,
  resolveWorkspace: (virtualWorkspace: string) => Promise<string>,
): Promise<RulesFile> {
  const workspace = workstreamWorkspace(workstreamId);
  if (workspace === null) return { kind: "no-workspace" };
  const path = join(await resolveWorkspace(workspace), "AGENTS.md");
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry === undefined) return { kind: "no-rules-file", workspace };
  const virtual = rulesVirtualPath(workstreamId)!;
  const real = await resolveWorkspace(virtual);
  assert(statSync(real).isFile(), `${virtual} exists but is not a file`);
  return { kind: "rules", virtual, path: real };
}

export async function rulesGateRefusal(
  tool: string,
  resolveWorkspace: (virtualWorkspace: string) => Promise<string>,
): Promise<string | null> {
  if (RULES_EXEMPT_TOOLS.has(tool)) return null;
  const call = currentCall();
  assert(call, "rulesGateRefusal runs inside a tool call's context");
  if (call.workstreamId === null) return null;
  const rules = await rulesFileFor(call.workstreamId, resolveWorkspace);
  switch (rules.kind) {
    case "no-workspace":
    case "no-rules-file":
      return null;
    case "rules":
      break;
  }
  const virtual = rules.virtual;
  await load();
  const real = rules.path;
  const current = coverage.get(readerKey(call.workstreamId, call.workstreamClaimId, real, call.caller)) ?? {
    path: real,
    totalLines: null,
    read: [],
  };
  const gaps = unread(current);
  if (gaps.length === 0) return null;
  const ranges = gaps
    .map(([a, b]) => (Number.isFinite(b) ? `${a}-${b}` : `${a} to the end`))
    .join(", ");
  const size = current.totalLines ? ` (${current.totalLines} lines)` : "";
  return (
    `RULES_UNREAD: this workstream's rules are in ${virtual}${size}, and this chat has not read all of them yet, ` +
    `so nothing was run. Your next call is read with paths=["${virtual}"] and start_line=${gaps[0]![0]}: make it now, in this ` +
    `turn, without stopping; each result says where to continue. Still unread: lines ${ranges}. Then repeat this call and carry on. ` +
    "This is a step to do, not a blocker to report: never end your turn on it. read, find and view_image stay available."
  );
}
