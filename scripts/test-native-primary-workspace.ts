import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { flushDurable, initDurableStore } from "../src/main/durable";
import { getSession, initSessionStore, readEvents } from "../src/main/session/store";
import { resolvePath } from "../src/main/sandbox";
import { emptyEvidence, type CallContext } from "../src/main/mcp/call-context";
import { createRegistrar, type ToolResult } from "../src/main/mcp/kernel";
import { registerCoreTools } from "../src/main/mcp/tools-core";
import { workstreamRulesRead } from "../src/main/rules-gate";
import { restoreRuns } from "../src/main/scheduled/runs";
import { CAPABILITIES, type Capabilities } from "../src/shared/types";
import {
  bindWorkstreamConversation, continueWorkstream, finishWorkstreamArchive,
  recordWorkstreamCommand, replaceWorkstream, reserveWorkstream,
  restoreWorkstreams, setWorkstreamRecordingSession, workstreamRole, workstreamStatus,
} from "../src/main/workstreams";

void (async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "native-primary-workspace-"));
  try {
    initDurableStore(temp);
    initSessionStore(temp);
    await restoreWorkstreams();
    await restoreRuns();
    const approved = path.join(temp, "approved");
    const workspace = path.join(approved, "primary");
    await mkdir(path.join(workspace, "notes"), { recursive: true });
    await mkdir(path.join(approved, "other"));
    await symlink(workspace, path.join(approved, "alias"), "dir");
    await writeFile(path.join(workspace, "AGENTS.md"), "Use this shared workspace.\nPreserve authored notes.\n");
    await writeFile(path.join(workspace, "notes/sentinel.md"), "Written by the CLI primary.\n");
    await writeFile(path.join(workspace, "justfile"), "test-commit:\n    @just -f ~/ai-review-ci/justfiles/docs-and-configs.just -d . test-commit\n");
    execFileSync("git", ["-C", workspace, "init", "--quiet", "--initial-branch=main"]);
    execFileSync("git", ["-C", workspace, "-c", "user.name=Control Plane", "-c", "user.email=control-plane@localhost", "commit", "--allow-empty", "--only", "-m", "Initialize orchestrator workspace"]);
    const roots = [{ name: "approved", path: approved }];
    const canonicalize = async (value: string) => (await resolvePath(roots, value)).real;
    const row = () => workstreamStatus().find(value => value.id === "primary")!;
    const requestId = "initial-native-primary";
    assert.ok((await reserveWorkstream("primary", "Shared primary role", "initial-command", false, Date.now(), { binding: {
      workspace: "/approved/primary", requestId, conversationId: null, role: "orchestrator", canonicalize,
    } })).ok);
    assert.equal(row().workspace, "/approved/primary");
    assert.equal(row().currentClaimant, null);
    assert.equal(row().autoAdvance, false);
    assert.equal(workstreamRole("primary"), "orchestrator");
    assert.deepEqual(row().provisioning, { requestId, commandId: "initial-command", replacesConversationId: null });
    assert.equal((await reserveWorkstream("alias", "Duplicate", "duplicate-command", false, Date.now(), { binding: {
      workspace: "/approved/alias", requestId: "duplicate", conversationId: null, canonicalize,
    } })).ok, false);
    assert.equal(workstreamStatus().some(value => value.id === "alias"), false);
    await assert.rejects(() => canonicalize(path.join(temp, "outside")), /approved|outside|Unknown root/i);
    const claim = await continueWorkstream("primary");
    assert.ok(claim.ok);
    const firstConversation = "native-primary-first";
    assert.equal(await bindWorkstreamConversation(claim.workstreamId, firstConversation), "primary");
    const conflict = await reserveWorkstream("foreign", "Duplicate conversation", "foreign-command", false, Date.now(), { binding: {
      workspace: "/approved/other", requestId: "foreign", conversationId: firstConversation, canonicalize,
    } });
    assert.deepEqual(conflict, { ok: false, code: "WORKSTREAM_CONVERSATION_TAKEN", holder: "primary" });
    const caps = Object.fromEntries(CAPABILITIES.map(name => [name, true])) as Capabilities;
    const reg = createRegistrar(null, { roots, caps, readOnly: false }, "core");
    registerCoreTools(reg);
    const call: CallContext = {
      startedAt: Date.now(), tool: "exec", workstreamId: "primary", workstreamClaimId: claim.workstreamId,
      workstreamSessionId: null, transportKey: null, agent: null,
      caller: { transportKey: null, requestId: null, conversationId: firstConversation },
      outcome: null, evidence: emptyEvidence(), cancellation: new AbortController(),
    };
    const text = (result: ToolResult) => result.content.map(part => "text" in part ? part.text : "").join("\n");
    assert.equal(await workstreamRulesRead("primary", canonicalize), false);
    assert.match(text(await reg.invokeNested("exec_command", { cmd: "pwd" }, call)), /^RULES_UNREAD/);
    assert.match(text(await reg.invokeNested("read", { paths: ["AGENTS.md"] }, call)), /Preserve authored notes/);
    assert.equal(await workstreamRulesRead("primary", canonicalize), true);
    assert.ok(text(await reg.invokeNested("exec_command", { cmd: "pwd" }, call)).includes(workspace));
    assert.match(text(await reg.invokeNested("read", { paths: ["notes/sentinel.md"] }, call)), /Written by the CLI primary/);
    assert.equal(await readFile(path.join(workspace, "notes/sentinel.md"), "utf8"), "Written by the CLI primary.\n");
    const recorderSession = row().sessionId;
    assert.ok(recorderSession);
    assert.equal((await getSession(recorderSession))?.id, recorderSession);
    assert.ok((await readEvents(recorderSession)).some(event => event.kind === "tool_call" && event.call.workstreamId === "primary" && event.call.conversationId === firstConversation));
    assert.equal(await setWorkstreamRecordingSession("primary", recorderSession), true);
    assert.equal(await setWorkstreamRecordingSession("primary", "unrelated-recorder"), false);
    const before = row();
    const expected = { conversationId: before.conversationId, lastActivity: before.lastActivity };
    assert.equal(await replaceWorkstream("primary", { ...expected, lastActivity: expected.lastActivity - 1 }, "stale-replacement"), false);
    assert.equal(await replaceWorkstream("primary", expected, "explicit-replacement"), true);
    assert.deepEqual(row().provisioning, { requestId: "explicit-replacement", commandId: null, replacesConversationId: firstConversation });
    assert.ok(await recordWorkstreamCommand("primary", row().actionId!, "archive-command"));
    assert.equal(row().provisioning!.commandId, null);
    assert.ok(await finishWorkstreamArchive("primary", row().actionId!, null));
    assert.ok(await recordWorkstreamCommand("primary", row().actionId!, "replacement-command"));
    assert.equal(row().provisioning!.commandId, "replacement-command");
    const replacementClaim = await continueWorkstream("primary");
    assert.ok(replacementClaim.ok);
    assert.equal(await bindWorkstreamConversation(replacementClaim.workstreamId, "native-primary-second"), "primary");
    assert.equal(await workstreamRulesRead("primary", canonicalize), false);
    assert.equal(row().workspace, before.workspace);
    assert.equal(row().sessionId, before.sessionId);
    assert.ok(row().retiredConversations.includes(firstConversation));
    const settled = row();
    assert.equal(await replaceWorkstream("primary", expected, "explicit-replacement"), true);
    assert.deepEqual(row(), settled);
    await flushDurable();
    await restoreWorkstreams();
    assert.equal(row().provisioning!.commandId, "replacement-command");
    assert.equal(row().sessionId, recorderSession);
    assert.ok((await readEvents(recorderSession)).some(event => event.kind === "tool_call" && event.call.workstreamId === "primary" && event.call.conversationId === firstConversation));
    console.log("PASS: exact approved reservation, ordinary claim/rules/default cwd, conflicts and explicit replacement preserve native history");
  } finally {
    await flushDurable();
    await rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
