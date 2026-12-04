import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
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

test("a native primary uses an unborn Git workspace and retains reuse enforcement", { timeout: 60_000 }, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "native-primary-workspace-"));
  try {
    initDurableStore(temp);
    initSessionStore(temp);
    await restoreWorkstreams();
    await restoreRuns();
    const approved = path.join(temp, "approved");
    const workspace = path.join(approved, "primary");
    await mkdir(path.join(workspace, "notes"), { recursive: true });
    await mkdir(path.join(workspace, "scripts"));
    await mkdir(path.join(approved, "other"));
    await symlink(workspace, path.join(approved, "alias"), "dir");
    await writeFile(path.join(workspace, "AGENTS.md"), "Use this shared workspace.\nPreserve authored notes.\n");
    await writeFile(path.join(workspace, "notes/sentinel.md"), "Written by the CLI primary.\n");
    const stagedNote = path.join(workspace, "notes/staged.md");
    await writeFile(stagedNote, "Saved in the index.\n");
    const catalogue = path.join(workspace, "scripts/catalog.py");
    const catalogueBytes = "def published_owner():\n    return 1\n";
    await writeFile(catalogue, catalogueBytes);
    await writeFile(path.join(workspace, "justfile"), "test-commit:\n    @just -f ~/ai-review-ci/justfiles/docs-and-configs.just -d . test-commit\n");
    execFileSync("git", ["-C", workspace, "init", "--quiet", "--initial-branch=main"]);
    execFileSync("git", ["-C", workspace, "add", "AGENTS.md", "notes", "scripts/catalog.py"]);
    const index = path.join(workspace, ".git/index");
    const indexBytes = await readFile(index);
    const head = path.join(workspace, ".git/HEAD");
    const headBytes = await readFile(head);
    await writeFile(stagedNote, "Saved in the index.\nUnstaged continuation.\n");
    const sourceRoot = path.resolve(import.meta.dirname, "..");
    const importedHead = execFileSync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    assert.match(importedHead, /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
    execFileSync("git", ["-C", workspace, "fetch", "--quiet", "--no-tags", "--depth=1", sourceRoot, importedHead]);
    assert.equal(execFileSync("git", ["-C", workspace, "rev-parse", "FETCH_HEAD"], { encoding: "utf8" }).trim(), importedHead);
    assert.equal(spawnSync("git", ["-C", workspace, "grep", "--quiet", "--fixed-strings", "function alreadyDefined(", importedHead, "--", "src/main/reuse-gate.ts"]).status, 0);
    assert.equal(spawnSync("git", ["-C", workspace, "rev-parse", "--verify", "--quiet", "HEAD"]).status, 1);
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
    assert.equal(await bindWorkstreamConversation(claim.workstreamId, "unassigned-chat", "chat"), null);
    assert.equal(await bindWorkstreamConversation(claim.workstreamId, firstConversation), "primary");
    assert.equal(await bindWorkstreamConversation(claim.workstreamId, "different-chat", "chat"), null);
    assert.equal(row().currentClaimant, firstConversation);
    const conflict = await reserveWorkstream("foreign", "Duplicate conversation", "foreign-command", false, Date.now(), { binding: {
      workspace: "/approved/other", requestId: "foreign", conversationId: firstConversation, canonicalize,
    } });
    assert.deepEqual(conflict, { ok: false, code: "WORKSTREAM_CONVERSATION_TAKEN", holder: "primary" });
    assert.ok((await reserveWorkstream("receipt-bound", "Receipt-bound primary", "receipt-command", false, Date.now(), { binding: {
      workspace: "/approved/other", requestId: "receipt-request", conversationId: "app-provisioned-chat", role: "orchestrator", canonicalize,
    } })).ok);
    const receiptBound = workstreamStatus().find(value => value.id === "receipt-bound")!;
    assert.equal(await bindWorkstreamConversation(receiptBound.lock, "app-provisioned-chat", "chat"), null);
    assert.equal(await bindWorkstreamConversation(receiptBound.lock, "out-of-order-claim", "request"), null);
    assert.equal(workstreamStatus().find(value => value.id === "receipt-bound")!.conversationId, "app-provisioned-chat");
    assert.equal(workstreamStatus().find(value => value.id === "receipt-bound")!.currentClaimant, null);
    assert.equal(await bindWorkstreamConversation(receiptBound.lock, "app-provisioned-chat", "request"), "receipt-bound");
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
    const initialCommand = await reg.invokeNested("exec_command", { cmd: "pwd", shell: "/bin/sh", login: false }, call);
    assert.notEqual(initialCommand.isError, true, text(initialCommand));
    assert.ok(text(initialCommand).includes(workspace));
    assert.match(text(await reg.invokeNested("read", { paths: ["notes/sentinel.md"] }, call)), /Written by the CLI primary/);
    assert.equal(await readFile(path.join(workspace, "notes/sentinel.md"), "utf8"), "Written by the CLI primary.\n");
    assert.deepEqual(await readFile(index), indexBytes);
    assert.deepEqual(await readFile(head), headBytes);
    assert.equal(await readFile(stagedNote, "utf8"), "Saved in the index.\nUnstaged continuation.\n");
    assert.equal(execFileSync("git", ["-C", workspace, "show", ":notes/staged.md"], { encoding: "utf8" }), "Saved in the index.\n");
    const authored = await reg.invokeNested("exec_command", { cmd: "printf 'def shell_created():\\n    return 2\\n' > scripts/worker.py", shell: "/bin/sh", login: false }, call);
    assert.notEqual(authored.isError, true, text(authored));
    assert.equal(await readFile(path.join(workspace, "scripts/worker.py"), "utf8"), "def shell_created():\n    return 2\n");
    assert.match(text(authored), /REUSE_SEARCH_PENDING/);
    const pending = await reg.invokeNested("exec_command", { cmd: "printf 'forbidden' > pending-write.txt", shell: "/bin/sh", login: false }, call);
    assert.equal(pending.isError, true, text(pending));
    assert.match(text(pending), /REUSE_SEARCH_PENDING/);
    await assert.rejects(readFile(path.join(workspace, "pending-write.txt")), { code: "ENOENT" });
    const query = "/approved/primary/scripts/*catalog*.py";
    const searched = await reg.invokeNested("read", { paths: [query] }, call);
    assert.notEqual(searched.isError, true, text(searched));
    assert.match(text(searched), /published_owner/);
    const contextPatch = "*** Begin Patch\n*** Update File: /approved/primary/notes/sentinel.md\n@@\n Written by the CLI primary.\n*** End Patch";
    const receipt = await reg.invokeNested("apply_patch", { patch: contextPatch, reuse_search: [{
      names: ["scripts/worker.py", "shell_created"], searched: [query],
      found: "scripts/catalog.py contains the existing published_owner definition.",
      why_new: "This regression deliberately writes a distinct definition through the command tool to exercise reuse admission.",
    }] }, call);
    assert.notEqual(receipt.isError, true, text(receipt));
    const patch = "*** Begin Patch\n*** Update File: /approved/primary/scripts/catalog.py\n@@\n def published_owner():\n     return 1\n+\n+def patch_created():\n+    return 3\n*** End Patch";
    const refusedPatch = await reg.invokeNested("apply_patch", { patch }, call);
    assert.equal(refusedPatch.isError, true, text(refusedPatch));
    assert.match(text(refusedPatch), /REUSE_SEARCH_REQUIRED/);
    assert.equal(await readFile(catalogue, "utf8"), catalogueBytes);
    const acceptedPatch = await reg.invokeNested("apply_patch", { patch, reuse_search: [{
      names: ["patch_created"], searched: [query],
      found: "scripts/catalog.py contains the existing published_owner definition.",
      why_new: "This regression deliberately adds a distinct definition through apply_patch to exercise its required search receipt.",
    }] }, call);
    assert.notEqual(acceptedPatch.isError, true, text(acceptedPatch));
    assert.equal(await readFile(catalogue, "utf8"), catalogueBytes + "\ndef patch_created():\n    return 3\n");
    const invalidRef = path.join(workspace, ".git/refs/heads/main");
    await writeFile(invalidRef, "not-an-object-id\n");
    try {
      await assert.rejects(reg.invokeNested("exec_command", { cmd: "printf 'forbidden' > corrupt-ref-write.txt", shell: "/bin/sh", login: false }, call), /git|HEAD|reference|repository/i);
      await assert.rejects(readFile(path.join(workspace, "corrupt-ref-write.txt")), { code: "ENOENT" });
    } finally {
      await rm(invalidRef);
    }
    await rm(head);
    try {
      await assert.rejects(reg.invokeNested("exec_command", { cmd: "printf 'forbidden' > missing-head-write.txt", shell: "/bin/sh", login: false }, call), /git|HEAD|reference|repository/i);
      await assert.rejects(readFile(path.join(workspace, "missing-head-write.txt")), { code: "ENOENT" });
    } finally {
      await writeFile(head, headBytes);
    }
    const recovered = await reg.invokeNested("exec_command", { cmd: "printf 'continued' > continuation.txt", shell: "/bin/sh", login: false }, call);
    assert.notEqual(recovered.isError, true, text(recovered));
    assert.equal(await readFile(path.join(workspace, "continuation.txt"), "utf8"), "continued");
    assert.deepEqual(await readFile(index), indexBytes);
    assert.deepEqual(await readFile(head), headBytes);
    assert.equal(spawnSync("git", ["-C", workspace, "rev-parse", "--verify", "--quiet", "HEAD"]).status, 1);
    const firstHead = await reg.invokeNested("exec_command", { cmds: [
      "printf '\\ndef alreadyDefined():\\n    return 4\\n' >> scripts/catalog.py",
      `git update-ref refs/heads/main ${importedHead}`,
    ], shell: "/bin/sh", login: false }, call);
    assert.notEqual(firstHead.isError, true, text(firstHead));
    assert.equal(execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), importedHead);
    assert.equal(await readFile(catalogue, "utf8"), catalogueBytes + "\ndef patch_created():\n    return 3\n\ndef alreadyDefined():\n    return 4\n");
    assert.match(text(firstHead), /REUSE_SEARCH_PENDING.*alreadyDefined/);
    const firstHeadPending = await reg.invokeNested("exec_command", { cmd: "printf 'forbidden' > first-head-write.txt", shell: "/bin/sh", login: false }, call);
    assert.equal(firstHeadPending.isError, true, text(firstHeadPending));
    assert.match(text(firstHeadPending), /REUSE_SEARCH_PENDING.*alreadyDefined/);
    await assert.rejects(readFile(path.join(workspace, "first-head-write.txt")), { code: "ENOENT" });
    const firstHeadReceipt = await reg.invokeNested("apply_patch", { patch: contextPatch, reuse_search: [{
      names: ["alreadyDefined"], searched: [query],
      found: "scripts/catalog.py contained published_owner before this local definition was added.",
      why_new: "This regression writes a distinct local definition before establishing the imported first HEAD; the pre-command unborn baseline had no committed definition.",
    }] }, call);
    assert.notEqual(firstHeadReceipt.isError, true, text(firstHeadReceipt));
    const firstHeadContinued = await reg.invokeNested("exec_command", { cmd: "printf 'continued' > first-head-continuation.txt", shell: "/bin/sh", login: false }, call);
    assert.notEqual(firstHeadContinued.isError, true, text(firstHeadContinued));
    assert.equal(await readFile(path.join(workspace, "first-head-continuation.txt"), "utf8"), "continued");
    assert.deepEqual(await readFile(index), indexBytes);
    assert.equal(await readFile(stagedNote, "utf8"), "Saved in the index.\nUnstaged continuation.\n");
    assert.equal(execFileSync("git", ["-C", workspace, "show", ":notes/staged.md"], { encoding: "utf8" }), "Saved in the index.\n");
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
});
