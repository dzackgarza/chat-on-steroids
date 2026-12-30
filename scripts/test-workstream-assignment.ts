import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initDurableStore, flushDurable } from "../src/main/durable";
import * as workstreams from "../src/main/workstreams";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../src/main/mcp/tools";
import { defaultConfig } from "../src/main/config";
import { setTask } from "../src/main/scheduled/tasks";
import { restoreRuns } from "../src/main/scheduled/runs";
import { initSessionStore, flushSessions } from "../src/main/session/store";
import {
  emptyEvidence,
  noteWorkstreamCallSettled,
  trackInFlight,
  type CallContext,
} from "../src/main/mcp/call-context";
import {
  noteExecOwner,
  execOwnershipDenied,
  forgetExecOwner,
} from "../src/main/codex/ownership";

type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type ToolTextItem = { type: string; text?: string };
type ListedTool = {
  name: string;
  inputSchema: { properties: Record<string, { enum?: string[] }> };
};
type JsonRpcReply = {
  id?: number;
  error?: { code: number; message: string };
  result?: {
    tools?: ListedTool[];
    isError?: boolean;
    content?: ToolTextItem[];
  };
};

void (async () => {
  const root = await mkdtemp(path.join(tmpdir(), "assignment-lifecycle-"));
  process.env["PATH"] = path.join(root, "no-commands");
  try {
    initDurableStore(root);
    initSessionStore(root);
    await workstreams.restoreWorkstreams();
    await restoreRuns();
    const now = Date.now();
    const row = (id: string) =>
      workstreams.workstreamStatus().find((value) => value.id === id)!;
    const admit = async (claim: string, at?: number) => {
      const admitted = await workstreams.admitWorkstreamCall(claim, at);
      if (admitted.ok)
        noteWorkstreamCallSettled(admitted.id, admitted.workstreamId);
      return admitted;
    };
    const start = async (id: string, conversation: string) => {
      const claimed = await workstreams.startWorkstream(
        id,
        path.join(root, id),
        now,
      );
      assert.ok(claimed.ok);
      await workstreams.bindWorkstreamConversation(
        claimed.workstreamId,
        conversation,
      );
      return claimed.workstreamId;
    };
    const adoptDriver = async (id: string, conversation: string) => {
      const task = await setTask({
        title: "Drive " + id,
        prompt: "Continue the authorized invocation",
        target: "same_chat",
        conversation,
        workstream: id,
        driven: {},
        schedule: null,
        onceAt: null,
      });
      assert.ok(task.ok, JSON.stringify(task));
    };
    const backendBoundary = { source: "backend" as const, adapter: "scheduled" as const, finalText: "Answer" };
    const claim = await start("bounded", "conversation-bounded");
    assert.equal(
      row("bounded").autoAdvance,
      true,
      "registration must enable application-owned recovery",
    );
    const api = workstreams as typeof workstreams & {
      reportWorkstreamOutcome(
        id: string,
        claim: string,
        disposition: string,
        statement: string,
        at?: number,
      ): Promise<boolean>;
      setWorkstreamRole(id: string, role: string): Promise<boolean>;
      workstreamRole(id: string): string;
    };
    assert.equal(api.workstreamRole("bounded"), "worker");
    assert.equal(
      await api.reportWorkstreamOutcome(
        "bounded",
        claim,
        "completed",
        "Acceptance passed.",
        now + 1,
      ),
      true,
    );
    await workstreams.noteSuccessfulWorkstreamTool("bounded", claim, now + 2);
    assert.equal(
      await workstreams.scheduleWorkstreamAfterTurn(
        "conversation-bounded",
        "turn-1",
        "completed",
        now + 3,
        now + 3,
      ),
      true,
    );
    assert.equal(
      row("bounded").actionId,
      null,
      "a complete assignment is parked even after successful tool calls",
    );
    assert.equal(row("bounded").error, null);
    const ready = await start("ready", "conversation-ready");
    assert.equal(
      await api.reportWorkstreamOutcome(
        "ready",
        ready,
        "ready",
        "The next implementation step is ready.",
        now + 4,
      ),
      true,
    );
    assert.equal(
      await workstreams.scheduleWorkstreamAfterTurn(
        "conversation-ready",
        "turn-1",
        "completed",
        now + 5,
        now + 5,
      ),
      true,
    );
    assert.equal(
      row("ready").phase,
      "active",
      "an interactive response returns control to its owner",
    );
    assert.equal(row("ready").actionId, null);
    assert.equal(row("ready").assignment.lifetime, "returned");
    const yielded = await start("yielded", "conversation-yielded");
    assert.equal(
      await api.reportWorkstreamOutcome(
        "yielded",
        yielded,
        "yielded",
        "Current scheduled episode complete.",
        now + 6,
      ),
      true,
    );
    await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-yielded",
      "turn-1",
      "completed",
      now + 7,
      now + 7,
    );
    assert.equal(row("yielded").actionId, null);
    const blocked = await start("blocked", "conversation-blocked");
    assert.equal(
      await api.reportWorkstreamOutcome(
        "blocked",
        blocked,
        "blocked",
        "Prerequisite is unavailable.",
        now + 8,
      ),
      true,
    );
    await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-blocked",
      "turn-1",
      "completed",
      now + 9,
      now + 9,
    );
    assert.equal(row("blocked").actionId, null);
    await start("stopped", "conversation-stopped");
    await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-stopped",
      "turn-1",
      "stopped",
      now + 10,
      now + 10,
    );
    assert.equal(row("stopped").actionId, null);
    assert.notEqual(row("stopped").phase, "recovering");
    await start("failed", "conversation-failed");
    await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-failed",
      "turn-1",
      "failed",
      now + 11,
      now + 11,
    );
    assert.equal(row("failed").phase, "recovering");
    await start("unknown", "conversation-unknown");
    await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-unknown",
      "turn-1",
      "completed",
      now + 12,
      now + 12,
    );
    assert.equal(
      row("unknown").phase,
      "active",
      "a healthy answer is not a recovery obligation",
    );
    assert.equal(
      await workstreams.scheduleWorkstreamAfterTurn(
        "conversation-unknown",
        "turn-1",
        "completed",
        now + 12,
        now + 12,
      ),
      false,
    );
    assert.equal(await api.setWorkstreamRole("bounded", "orchestrator"), true);
    assert.equal(api.workstreamRole("bounded"), "orchestrator");
    assert.equal(api.workstreamRole("ready"), "worker");
    assert.equal(
      await api.reportWorkstreamOutcome(
        "ready",
        "not-the-claim",
        "completed",
        "Invalid.",
        now + 13,
      ),
      false,
    );
    const prose = await start("authored", "conversation-authored");
    const objective = "Establish the requested result";
    await workstreams.observeWorkstreamTurnStart(
      "conversation-authored",
      "authored-1",
      now + 20,
      objective,
    );
    const revision = row("authored").assignment.revision;
    const episode = row("authored").assignment.episode;
    assert.equal(
      await workstreams.scheduleWorkstreamAfterTurn(
        "conversation-authored",
        "authored-1",
        "completed",
        now + 21,
        now + 21,
        false,
        {
          source: "page",
          finalText:
            "A necessary proof remains to be completed.\nWorkstream outcome: ready",
        },
      ),
      true,
    );
    assert.equal(row("authored").assignment.objective, objective);
    assert.equal(row("authored").assignment.revision, revision);
    assert.equal(row("authored").assignment.episode, episode);
    assert.equal(row("authored").boundary?.decision, "park");
    assert.equal(row("authored").assignment.lifetime, "returned");
    assert.equal(row("authored").actionId, null);
    assert.equal(row("authored").claimReleased, false);
    await workstreams.observeWorkstreamTurnStart(
      "conversation-authored", "authored-2", now + 23, "Another owner request",
    );
    assert.notEqual(row("authored").assignment.episode, episode);
    assert.equal(
      await workstreams.scheduleWorkstreamAfterTurn(
        "conversation-authored", "authored-2", "completed", now + 24, now + 24, false,
        { source: "page", finalText: "Workstream outcome: completed" },
      ),
      true,
    );
    assert.notEqual(row("authored").assignment.disposition, "completed");
    assert.equal(row("authored").assignment.lifetime, "returned");
    assert.equal(row("authored").claimReleased, false);
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-authored", "authored-2", "completed", now + 24, now + 25, false,
      { source: "page", finalText: "Workstream outcome: completed" },
    ), false);
    await workstreams.observeWorkstreamTurnStart(
      "conversation-authored", "authored-3", now + 26, "New owner request",
    );
    assert.equal(row("authored").assignment.objective, "New owner request");
    assert.equal((await admit(prose, now + 27)).ok, true);
    assert.equal(row("authored").assignment.lifetime, "open");
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-authored", "authored-3", "failed", now + 28, now + 28, false,
      { source: "page" },
    ), false);
    assert.equal(row("authored").actionId, null);
    assert.equal(row("authored").observedTurn?.id, "authored-3");

    await start("driven", "conversation-driven");
    await adoptDriver("driven", "conversation-driven");
    await workstreams.observeWorkstreamTurnStart(
      "conversation-driven", "driven-1", now + 29, "Authorized driven invocation",
    );
    const drivenEpisode = row("driven").assignment.episode;
    assert.equal(await workstreams.scheduleWorkstreamAfterTurn(
      "conversation-driven", "driven-1", "completed", now + 30, now + 30, false, backendBoundary,
    ), true);
    assert.equal(row("driven").boundary?.decision, "continue");
    assert.equal(row("driven").assignment.lifetime, "open");
    const action = row("driven").actionId!;
    assert.ok(action);
    assert.equal(await workstreams.recordWorkstreamCommand("driven", action, "continuation-1"), true);
    assert.equal(await workstreams.recordWorkstreamCommand("driven", action, "other-command"), false);
    assert.equal(await workstreams.noteWorkstreamRecoveryDelivered(
      "driven", action, "continuation-1", now + 31,
    ), true);
    assert.equal(row("driven").actionId, null);
    await workstreams.observeWorkstreamTurnStart(
      "conversation-driven", "driven-2", now + 32, "Authorized next request",
    );
    assert.equal(row("driven").assignment.episode, drivenEpisode);

    await mkdir(path.join(root, "review-state"));
    await mkdir(path.join(root, "repo-root"));
    const cfg = defaultConfig();
    const server = buildServer(
      {
        roots: [{ name: "workspace", path: root }],
        caps: cfg.capabilities,
        readOnly: false,
        sessionTools: true,
        agentTools: true,
      },
      "core",
    );
    const [transport, client] = InMemoryTransport.createLinkedPair();
    const pending = new Map<number, (message: JsonRpcReply) => void>();
    let requestId = 0;
    client.onmessage = (message) => {
      if (
        "id" in message &&
        typeof message.id === "number" &&
        pending.has(message.id)
      ) {
        pending.get(message.id)!(message as JsonRpcReply);
        pending.delete(message.id);
      }
    };
    await server.connect(transport);
    await client.start();
    const call = (
      method: string,
      params: Record<string, JsonValue>,
    ): Promise<JsonRpcReply> =>
      new Promise((resolve, reject) => {
        const id = ++requestId;
        pending.set(id, resolve);
        client.send({ jsonrpc: "2.0", id, method, params }).catch(reject);
      });
    const claimFromReply = (reply: JsonRpcReply): string => {
      const text = reply.result?.content?.[0]?.text ?? "";
      const matched = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/.exec(text);
      assert.ok(
        matched?.[1],
        `expected workstream claim in reply: ${JSON.stringify(reply)}`,
      );
      return matched[1];
    };
    try {
      const init = await call("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "role-boundary-regression", version: "1" },
      });
      assert.ok(init.result, JSON.stringify(init));
      await client.send({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      const listing = await call("tools/list", {});
      assert.ok(listing.result, JSON.stringify(listing));
      const tools = listing.result.tools ?? [];
      const ws = tools.find((tool) => tool.name === "workstream")!;
      assert.deepEqual(ws.inputSchema.properties["action"]?.enum, [
        "start",
        "continue",
        "done",
      ]);
      assert.deepEqual(Object.keys(ws.inputSchema.properties).sort(), [
        "action",
        "claim_token",
        "path",
        "statement",
        "workstream",
        "workstream_id",
      ]);
      for (const name of ["drive", "cron", "recurring_tasks"])
        assert.ok(!tools.some((tool) => tool.name === name), name);
      for (const action of ["drive", "report"]) {
        const answer = await call("tools/call", {
          name: "workstream",
          arguments: { action, workstream: "schema-regression-only" },
        });
        assert.ok(
          answer.error || answer.result?.isError,
          JSON.stringify(answer),
        );
      }
      assert.ok(
        !workstreams
          .workstreamStatus()
          .some((row) => row.id === "schema-regression-only"),
      );
      const invalidStart = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "invalid-extra-arguments",
          path: "/workspace/review-state",
          workstream_id: "not-a-claim",
        },
      });
      assert.ok(invalidStart.result?.isError, JSON.stringify(invalidStart));
      assert.ok(
        !workstreams
          .workstreamStatus()
          .some((row) => row.id === "invalid-extra-arguments"),
      );
      const claimTokenStart = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "claim-token-start-rejected",
          path: "/workspace/review-state",
          claim_token: `ct_${"A".repeat(43)}`,
        },
      });
      assert.ok(
        claimTokenStart.result?.isError &&
          (claimTokenStart.result?.content?.[0]?.text ?? "").includes(
            "claim_token is only used with action=continue",
          ),
        JSON.stringify(claimTokenStart),
      );
      const claimTokenContinue = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "missing-claim-token-workstream",
          claim_token: `ct_${"A".repeat(43)}`,
        },
      });
      assert.ok(
        claimTokenContinue.result?.isError &&
          (claimTokenContinue.result?.content?.[0]?.text ?? "").includes(
            "No workstream has that name",
          ),
        JSON.stringify(claimTokenContinue),
      );
      const invalidContinue = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "invalid-extra-arguments",
          statement: "not allowed",
        },
      });
      assert.ok(
        invalidContinue.result?.isError,
        JSON.stringify(invalidContinue),
      );
      assert.ok(
        !workstreams
          .workstreamStatus()
          .some((row) => row.id === "invalid-extra-arguments"),
      );
      await mkdir(path.join(root, "admission-probe"));
      const probe = await start("admission-probe", "probe-conversation");
      const probeRead = (claim: string) => call("tools/call", {
        name: "read",
        arguments: { paths: ["/workspace/admission-probe.txt"], workstream_id: claim },
      });
      await writeFile(path.join(root, "admission-probe.txt"), "admission oracle");
      const refusal = async (claim: string, code: string) => {
        const before = row("admission-probe");
        const reply = await probeRead(claim);
        assert.ok(reply.result?.isError, JSON.stringify(reply));
        assert.match(reply.result.content?.[0]?.text ?? "", new RegExp("^" + code + ":"));
        assert.deepEqual(row("admission-probe"), before, "refusal must not alter the claim");
      };
      await refusal(probe.slice(0, -1), "WORKSTREAM_CLAIM_MALFORMED");
      await refusal("wl_" + "A".repeat(43), "WORKSTREAM_CLAIM_UNRECOGNIZED");
      assert.equal(await workstreams.pauseWorkstream("admission-probe"), true);
      await refusal(probe, "WORKSTREAM_PAUSED");
      assert.equal(await workstreams.resumeWorkstream("admission-probe"), true);
      const admittedProbe = await probeRead(probe);
      assert.ok(!admittedProbe.result?.isError, JSON.stringify(admittedProbe));
      assert.match(admittedProbe.result?.content?.[0]?.text ?? "", /admission oracle/);
      assert.equal(await workstreams.completeWorkstreamClaim("admission-probe", probe), "done");
      await refusal(probe, "WORKSTREAM_CLAIM_RELEASED");
      const nextProbe = await workstreams.continueWorkstream("admission-probe");
      assert.ok(nextProbe.ok);
      await refusal(probe, "WORKSTREAM_CLAIM_SUPERSEDED");
      const admittedSuccessor = await probeRead(nextProbe.workstreamId);
      assert.ok(!admittedSuccessor.result?.isError, JSON.stringify(admittedSuccessor));
      await refusal(probe, "WORKSTREAM_CLAIM_SUPERSEDED");

      assert.ok(await workstreams.bindWorkstreamConversation(nextProbe.workstreamId, "probe-conversation"));
      assert.equal(await workstreams.replaceWorkstream("admission-probe"), true);
      await refusal(nextProbe.workstreamId, "WORKSTREAM_ARCHIVING");
      const archive = row("admission-probe").actionId!;
      assert.equal(await workstreams.finishWorkstreamArchive("admission-probe", archive, null), true);
      await refusal(nextProbe.workstreamId, "WORKSTREAM_OPENING");
      const replacement = row("admission-probe").actionId!;
      await workstreams.blockWorkstreamAction("admission-probe", replacement, "fixture refusal");
      await refusal(nextProbe.workstreamId, "WORKSTREAM_BLOCKED");
      const recoveredProbe = await workstreams.continueWorkstream("admission-probe");
      assert.ok(recoveredProbe.ok);
      assert.ok(!(await probeRead(recoveredProbe.workstreamId)).result?.isError);
      await refusal(nextProbe.workstreamId, "WORKSTREAM_CLAIM_SUPERSEDED");

      const receiptClaim = recoveredProbe.workstreamId;
      assert.ok(await workstreams.bindWorkstreamConversation(receiptClaim, "probe-receipt"));
      await adoptDriver("admission-probe", "probe-receipt");
      const receiptAt = Date.now() + 1;
      assert.equal(await workstreams.scheduleWorkstreamAfterTurn(
        "probe-receipt", "probe-turn", "completed", receiptAt, receiptAt, false, backendBoundary,
      ), true);
      const pendingAction = row("admission-probe").actionId!;
      assert.ok(pendingAction);
      assert.equal(await workstreams.recordWorkstreamCommand(
        "admission-probe", pendingAction, "probe-command",
      ), true);
      const beforeReceipt = row("admission-probe");
      assert.ok(!(await probeRead(receiptClaim)).result?.isError);
      const afterReceipt = row("admission-probe");
      assert.equal(afterReceipt.phase, beforeReceipt.phase);
      assert.equal(afterReceipt.actionId, pendingAction);
      assert.equal(afterReceipt.commandId, "probe-command");
      assert.equal(await workstreams.noteWorkstreamRecoveryDelivered(
        "admission-probe", pendingAction, "probe-command", receiptAt + 1,
      ), true);
      assert.equal(row("admission-probe").phase, "active");

      const doneClaim = await start("explicit-done", "done-conversation");
      await adoptDriver("explicit-done", "done-conversation");
      const previousEpisode = row("explicit-done").assignment.episode;
      const previousRevision = row("explicit-done").assignment.revision;
      const workspace = row("explicit-done").workspace;
      assert.equal(
        await workstreams.setWorkstreamRecordingSession(
          "explicit-done",
          "recorder-explicit-done",
        ),
        true,
      );
      await workstreams.observeWorkstreamTurnStart(
        "done-conversation",
        "done-turn",
        now + 40,
        "Finish bounded assignment",
      );
      assert.equal(
        await api.reportWorkstreamOutcome(
          "explicit-done",
          doneClaim,
          "ready",
          "Continue cleanup",
          now + 41,
        ),
        true,
      );
      await workstreams.scheduleWorkstreamAfterTurn(
        "done-conversation",
        "done-turn",
        "completed",
        now + 42,
        now + 42,
        false,
        backendBoundary,
      );
      assert.equal(row("explicit-done").phase, "advancing");
      assert.ok(row("explicit-done").actionId);
      const request = {
        action: "done",
        workstream: "explicit-done",
        workstream_id: doneClaim,
        statement: "Actual result complete",
      };
      const beforeMissing = row("explicit-done");
      const missing = await call("tools/call", {
        name: "workstream",
        arguments: { action: "done", workstream: "explicit-done" },
      });
      assert.ok(missing.error || missing.result?.isError);
      assert.equal(
        missing.result?.content?.[0]?.text,
        "done requires your current workstream_id and takes no path. No workstream was released. Retry done with your current workstream_id and omit path.",
      );
      assert.deepEqual(row("explicit-done"), beforeMissing);
      const beforeEmptyPath = row("explicit-done");
      const emptyPath = await call("tools/call", {
        name: "workstream",
        arguments: { ...request, path: "" },
      });
      assert.ok(emptyPath.result?.isError, JSON.stringify(emptyPath));
      assert.equal(
        emptyPath.result.content?.[0]?.text,
        "done requires your current workstream_id and takes no path. No workstream was released. Retry done with your current workstream_id and omit path.",
      );
      assert.deepEqual(row("explicit-done"), beforeEmptyPath);
      const doneStartedAt = Date.now();
      const done = await call("tools/call", {
        name: "workstream",
        arguments: request,
      });
      assert.ok(done.result && !done.result.isError, JSON.stringify(done));
      const doneFinishedAt = Date.now();
      const completed = row("explicit-done");
      assert.equal(completed.claimReleased, true);
      assert.equal(completed.assignment.disposition, "completed");
      assert.equal(completed.assignment.statement, "Actual result complete");
      assert.equal(completed.assignment.reconciliationPending, false);
      assert.equal(completed.assignment.reconciliationAttempted, false);
      assert.deepEqual(
        { ...completed.lastCompletion, at: 0 },
        {
          claim: doneClaim,
          revision: previousRevision,
          episode: previousEpisode,
          at: 0,
          statement: "Actual result complete",
        },
      );
      assert.ok(
        completed.lastCompletion!.at >= doneStartedAt &&
          completed.lastCompletion!.at <= doneFinishedAt,
      );
      assert.equal(completed.phase, "active");
      assert.equal(completed.observedTurn, null);
      assert.deepEqual(completed.pendingRequests, []);
      assert.equal(completed.actionId, null);
      assert.equal(completed.commandId, null);
      assert.equal(completed.lateCommandId, null);
      assert.equal(completed.attempts, 0);
      assert.equal(completed.nextCheck, 0);
      assert.equal(completed.error, null);
      assert.equal(completed.autoAdvance, true);
      assert.equal(completed.conversationId, "done-conversation");
      assert.equal(completed.workspace, workspace);
      assert.equal(completed.sessionId, "recorder-explicit-done");
      assert.equal((await admit(doneClaim)).ok, false);
      assert.equal(
        await workstreams.scheduleWorkstreamAfterTurn(
          "done-conversation",
          "late",
          "failed",
          now + 50,
          now + 50,
        ),
        false,
      );
      assert.equal(
        await workstreams.observeWorkstreamTerminalError(
          "done-conversation",
          "conversation_too_large",
        ),
        false,
      );
      assert.equal(
        await workstreams.recoverWorkstreamNow(
          "explicit-done",
          "stale recovery",
        ),
        false,
      );
      assert.equal(await workstreams.replaceWorkstream("explicit-done"), false);
      assert.ok(
        !(await workstreams.nextWorkstreamActions(now + 1000000, true)).some(
          (x) => x.id === "explicit-done",
        ),
      );
      const beforeDuplicate = row("explicit-done");
      const duplicate = await call("tools/call", {
        name: "workstream",
        arguments: request,
      });
      assert.ok(
        duplicate.result && !duplicate.result.isError,
        JSON.stringify(duplicate),
      );
      assert.deepEqual(row("explicit-done"), beforeDuplicate);
      const successor = await workstreams.continueWorkstream(
        "explicit-done",
        now + 51,
      );
      assert.ok(successor.ok);
      assert.notEqual(successor.workstreamId, doneClaim);
      assert.equal(row("explicit-done").claimReleased, false);
      assert.equal(row("explicit-done").assignment.disposition, "active");
      assert.equal(row("explicit-done").assignment.objective, "");
      assert.notEqual(row("explicit-done").assignment.episode, previousEpisode);
      assert.notEqual(
        row("explicit-done").assignment.revision,
        previousRevision,
      );
      assert.ok(row("explicit-done").retiredKeys.includes(doneClaim));
      assert.equal(row("explicit-done").workspace, workspace);
      assert.equal(row("explicit-done").sessionId, "recorder-explicit-done");
      assert.equal(
        row("explicit-done").lastCompletion?.episode,
        previousEpisode,
      );
      const beforeStale = row("explicit-done");
      const stale = await call("tools/call", {
        name: "workstream",
        arguments: request,
      });
      assert.ok(stale.error || stale.result?.isError);
      assert.equal(
        stale.result?.content?.[0]?.text,
        "The claim is not current. No workstream was released. Start or continue the assigned workstream to obtain its current workstream_id, then retry done with that claim.",
      );
      assert.deepEqual(row("explicit-done"), beforeStale);
      const fallbackClaim = await start(
        "statement-fallback",
        "fallback-conversation",
      );
      assert.equal(
        await api.reportWorkstreamOutcome(
          "statement-fallback",
          fallbackClaim,
          "completed",
          "Existing assignment statement",
          now + 50,
        ),
        true,
      );
      assert.equal(
        await workstreams.completeWorkstreamClaim(
          "statement-fallback",
          fallbackClaim,
          undefined,
          now + 51,
        ),
        "done",
      );
      assert.equal(
        row("statement-fallback").lastCompletion?.statement,
        "Existing assignment statement",
      );
      assert.equal((await admit(successor.workstreamId, now + 52)).ok, true);

      const transitionClaim = await start(
        "transition-done",
        "transition-conversation",
      );
      assert.equal(await workstreams.pauseWorkstream("transition-done"), true);
      const beforeTransition = row("transition-done");
      const transition = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "done",
          workstream: "transition-done",
          workstream_id: transitionClaim,
        },
      });
      assert.ok(transition.result?.isError, JSON.stringify(transition));
      assert.equal(
        transition.result.content?.[0]?.text,
        "The claim was not released. Retry done after the pending operation finishes.",
      );
      assert.deepEqual(row("transition-done"), beforeTransition);

      const racingClaim = await start("race-release", "race-conversation");
      await mkdir(path.join(root, "race-release"), { recursive: true });
      await writeFile(
        path.join(root, "race-release", "evidence.txt"),
        "ordinary call completed\n",
      );
      const [ordinary, release] = await Promise.all([
        call("tools/call", {
          name: "read",
          arguments: {
            workstream_id: racingClaim,
            paths: ["/workspace/race-release/evidence.txt"],
          },
        }),
        call("tools/call", {
          name: "workstream",
          arguments: {
            action: "done",
            workstream: "race-release",
            workstream_id: racingClaim,
          },
        }),
      ]);
      assert.ok(
        ordinary.result && !ordinary.result.isError,
        JSON.stringify(ordinary),
      );
      assert.ok(
        ordinary.result.content?.[0]?.text?.includes("ordinary call completed"),
        JSON.stringify(ordinary),
      );
      assert.ok(release.result?.isError, JSON.stringify(release));
      assert.equal(
        release.result.content?.[0]?.text,
        "Ordinary tool calls under this workstream are still running. No workstream was released. Wait for those calls to finish, then retry done with the same current workstream_id.",
      );
      assert.equal(row("race-release").claimReleased, false);

      const firstRun = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "pr-review-run-1",
          path: "/workspace/review-state",
        },
      });
      assert.ok(
        firstRun.result && !firstRun.result.isError,
        JSON.stringify(firstRun),
      );
      const instruction = firstRun.result.content?.[0]?.text ?? "";
      assert.ok(
        instruction.includes(
          'Do the actual assigned work. When the entire current assignment is complete, use workstream action="done" with its name and current workstream_id as your final connector call, then deliver the substantive result. This releases your claim without deleting the workstream. Do not call done to report partial progress or a blocker. If the assignment is not complete, continue actionable work; distinguish ready work, an authorized temporary end of an episode, and a concrete blocker in your answer. The app owns continuation and recovery.',
        ),
        instruction,
      );
      const firstRunClaim = claimFromReply(firstRun);

      const priorRepo = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "repo-prior",
          path: "/workspace/repo-root",
        },
      });
      assert.ok(
        priorRepo.result && !priorRepo.result.isError,
        JSON.stringify(priorRepo),
      );
      const priorRepoClaim = claimFromReply(priorRepo);
      const releasePriorRepo = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "done",
          workstream: "repo-prior",
          workstream_id: priorRepoClaim,
          statement: "Completed prior task",
        },
      });
      assert.ok(
        releasePriorRepo.result && !releasePriorRepo.result.isError,
        JSON.stringify(releasePriorRepo),
      );

      const duplicateName = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "pr-review-run-1",
          path: "/workspace/review-state",
        },
      });
      assert.ok(duplicateName.result?.isError, JSON.stringify(duplicateName));

      const missingCheckout = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "pr-review-missing",
          path: "/workspace/missing-checkout",
        },
      });
      assert.ok(
        missingCheckout.result?.isError,
        JSON.stringify(missingCheckout),
      );

      const secondRunSharedState = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "pr-review-run-2",
          path: "/workspace/review-state",
        },
      });
      assert.ok(
        secondRunSharedState.result && !secondRunSharedState.result.isError,
        `expected distinct run workstream on shared state directory to succeed, got: ${JSON.stringify(secondRunSharedState)}`,
      );
      const secondRunClaim = claimFromReply(secondRunSharedState);
      assert.notEqual(secondRunClaim, firstRunClaim);
      assert.equal(
        workstreams.workstreamWorkspace("pr-review-run-1"),
        "/workspace/review-state",
      );
      assert.equal(
        workstreams.workstreamWorkspace("pr-review-run-2"),
        "/workspace/review-state",
      );

      const repairRunRepo = await call("tools/call", {
        name: "workstream",
        arguments: {
          action: "start",
          workstream: "pr-repair-run-2",
          path: "/workspace/repo-root",
        },
      });
      assert.ok(
        repairRunRepo.result && !repairRunRepo.result.isError,
        `expected distinct run workstream on repository root to succeed, got: ${JSON.stringify(repairRunRepo)}`,
      );
      const repairRunClaim = claimFromReply(repairRunRepo);
      assert.equal(
        workstreams.workstreamWorkspace("pr-repair-run-2"),
        "/workspace/repo-root",
      );
      assert.equal((await admit(firstRunClaim, now + 60)).ok, true);
      assert.equal((await admit(secondRunClaim, now + 61)).ok, true);
      assert.equal((await admit(repairRunClaim, now + 62)).ok, true);
      assert.equal((await admit(priorRepoClaim, now + 63)).ok, false);
      const completedPriorAssignment = row("repo-prior").assignment;
      const reserved = await workstreams.reserveWorkstream(
        "repo-prior",
        "New assignment after completion",
        "reserve-after-done",
        true,
        now + 64,
      );
      assert.ok(reserved.ok);
      assert.notEqual(row("repo-prior").lock, priorRepoClaim);
      assert.ok(row("repo-prior").retiredKeys.includes(priorRepoClaim));
      assert.equal(
        row("repo-prior").lastCompletion?.statement,
        "Completed prior task",
      );
      assert.equal(row("repo-prior").claimReleased, false);
      assert.equal(row("repo-prior").phase, "opening");
      assert.equal(row("repo-prior").conversationId, null);
      assert.equal(row("repo-prior").assignment.mode, "unspecified");
      assert.equal(row("repo-prior").assignment.objective, "");
      assert.notEqual(
        row("repo-prior").assignment.episode,
        completedPriorAssignment.episode,
      );
      assert.notEqual(
        row("repo-prior").assignment.revision,
        completedPriorAssignment.revision,
      );
      assert.equal(row("repo-prior").lastActivity, now + 64);

      const parallel = await start("parallel-claims", "parallel-a");
      assert.equal(
        await workstreams.setWorkstreamMaxWorkers("parallel-claims", 2),
        true,
      );
      const peerReply = await call("tools/call", {
        name: "workstream",
        arguments: { action: "continue", workstream: "parallel-claims" },
      });
      assert.ok(
        peerReply.result && !peerReply.result.isError,
        JSON.stringify(peerReply),
      );
      const peer = claimFromReply(peerReply);
      assert.notEqual(peer, parallel);
      const peerAdmission = await admit(peer);
      assert.ok(peerAdmission.ok);
      assert.notEqual(peerAdmission.id, "parallel-claims");
      await workstreams.bindWorkstreamConversation(peer, "parallel-b");
      assert.equal(
        await workstreams.bindWorkstreamConversation(peer, "parallel-a"),
        null,
      );
      assert.equal(row("parallel-claims").conversationId, "parallel-a");
      assert.equal(row(peerAdmission.id).conversationId, "parallel-b");
      assert.equal(row(peerAdmission.id).logicalWorkstream, "parallel-claims");
      assert.equal(
        row(peerAdmission.id).workspace,
        row("parallel-claims").workspace,
      );
      assert.notEqual(
        row(peerAdmission.id).assignment.episode,
        row("parallel-claims").assignment.episode,
      );
      assert.equal((await admit(parallel)).ok, true);
      assert.equal(
        await workstreams.setWorkstreamMaxWorkers("parallel-claims", 1),
        false,
      );
      const overflow = await call("tools/call", {
        name: "workstream",
        arguments: { action: "continue", workstream: "parallel-claims" },
      });
      assert.ok(overflow.result?.isError);
      assert.match(overflow.result.content?.[0]?.text ?? "", /WORKSTREAM_HELD/);
      const running: CallContext = {
        startedAt: Date.now(),
        tool: "exec_command",
        workstreamId: "parallel-claims",
        workstreamClaimId: parallel,
        workstreamSessionId: null,
        transportKey: null,
        agent: null,
        caller: { transportKey: null, requestId: null, conversationId: null },
        outcome: null,
        evidence: emptyEvidence(),
        cancellation: new AbortController(),
      };
      let settle!: () => void;
      const outstanding = trackInFlight(
        running,
        () =>
          new Promise<void>((resolve) => {
            settle = resolve;
          }),
      );
      try {
        const beforeBusy = row("parallel-claims");
        const busy = await call("tools/call", {
          name: "workstream",
          arguments: {
            action: "done",
            workstream: "parallel-claims",
            workstream_id: parallel,
          },
        });
        assert.ok(busy.result?.isError, JSON.stringify(busy));
        assert.equal(
          busy.result.content?.[0]?.text,
          "Ordinary tool calls under this workstream are still running. No workstream was released. Wait for those calls to finish, then retry done with the same current workstream_id.",
        );
        assert.deepEqual(row("parallel-claims"), beforeBusy);
        assert.equal(
          await workstreams.completeWorkstreamClaim(
            "parallel-claims",
            parallel,
          ),
          "busy",
        );
        const donePeer = await call("tools/call", {
          name: "workstream",
          arguments: {
            action: "done",
            workstream: "parallel-claims",
            workstream_id: peer,
            statement: "Peer complete",
          },
        });
        assert.ok(
          donePeer.result && !donePeer.result.isError,
          JSON.stringify(donePeer),
        );
      } finally {
        settle();
        await outstanding;
      }
      assert.equal((await admit(peer)).ok, false);
      assert.equal((await admit(parallel)).ok, true);
      assert.equal(
        await workstreams.scheduleWorkstreamAfterTurn(
          "parallel-b",
          "late",
          "failed",
          Date.now(),
          Date.now(),
        ),
        false,
      );
      const next = await workstreams.continueWorkstream("parallel-claims");
      assert.ok(next.ok);
      assert.notEqual(next.workstreamId, peer);
      assert.equal((await admit(parallel)).ok, true);
      assert.equal(
        await workstreams.completeWorkstreamClaim("parallel-claims", peer),
        "not_current",
      );
      assert.equal(
        await workstreams.completeWorkstreamClaim(
          "parallel-claims",
          next.workstreamId,
        ),
        "done",
      );
      assert.equal(
        await workstreams.setWorkstreamMaxWorkers("parallel-claims", 1),
        true,
      );
      assert.equal(
        (await workstreams.continueWorkstream("parallel-claims")).ok,
        false,
      );
      assert.equal(
        await workstreams.setWorkstreamMaxWorkers("parallel-claims", 3),
        true,
      );
      const racers = await Promise.all(
        Array.from({ length: 5 }, () =>
          workstreams.continueWorkstream("parallel-claims"),
        ),
      );
      const winners = racers.filter((result) => result.ok);
      assert.equal(winners.length, 2);
      assert.equal(
        new Set(winners.map((result) => result.workstreamId)).size,
        2,
      );
      const one = winners[0]!;
      const two = winners[1]!;
      const oneAdmission = await admit(one.workstreamId);
      const twoAdmission = await admit(two.workstreamId);
      assert.ok(oneAdmission.ok && twoAdmission.ok);
      const oneId = oneAdmission.id;
      const twoId = twoAdmission.id;
      await workstreams.bindWorkstreamConversation(
        one.workstreamId,
        "parallel-c",
      );
      await workstreams.bindWorkstreamConversation(
        two.workstreamId,
        "parallel-d",
      );
      const oneSession = 401;
      const twoSession = 402;
      noteExecOwner(oneSession, oneId, one.workstreamId);
      noteExecOwner(twoSession, twoId, two.workstreamId);
      try {
        const later = Date.now() + workstreams.WORKSTREAM_HANDOFF_IDLE_MS + 100;
        await admit(parallel, later);
        await admit(two.workstreamId, later);
        const replacement = await workstreams.continueWorkstream(
          workstreams.workstreamExecutionReference(oneId),
          later,
        );
        assert.ok(replacement.ok);
        assert.equal(replacement.id, oneId);
        assert.equal((await admit(replacement.workstreamId, later)).ok, true);
        assert.equal(
          execOwnershipDenied(oneSession, oneId, replacement.workstreamId),
          false,
        );
        assert.equal(
          execOwnershipDenied(twoSession, oneId, replacement.workstreamId),
          true,
        );
        assert.equal(
          execOwnershipDenied(twoSession, twoId, two.workstreamId),
          false,
        );
        assert.equal((await admit(one.workstreamId, later)).ok, false);
        assert.equal((await admit(two.workstreamId, later)).ok, true);
        assert.equal((await admit(parallel, later)).ok, true);
        const boundedClaim = await start(
          "bounded-done",
          "bounded-reservation-conversation",
        );
        await workstreams.observeWorkstreamTurnStart(
          "bounded-reservation-conversation",
          "bounded-reservation-turn",
          later + 1,
          "Completed bounded objective",
        );
        assert.equal(
          await workstreams.completeWorkstreamClaim(
            "bounded-done",
            boundedClaim,
            "Bounded reservation complete",
            later + 2,
          ),
          "done",
        );
        const boundedEpisode = row("bounded-done").assignment.episode;
        const boundedRevision = row("bounded-done").assignment.revision;
        const standingClaim = await start(
          "standing-done",
          "standing-conversation",
        );
        await workstreams.observeWorkstreamTurnStart(
          "standing-conversation",
          "standing-turn",
          later + 1,
          "Maintain the standing objective",
        );
        assert.equal(
          await workstreams.completeWorkstreamClaim(
            "standing-done",
            standingClaim,
            "Standing episode complete",
            later + 2,
          ),
          "done",
        );
        const standingEpisode = row("standing-done").assignment.episode;
        const standingRevision = row("standing-done").assignment.revision;
        const durable = JSON.parse(
          await readFile(path.join(root, "state", "workstreams.json"), "utf8"),
        ) as { version: number; rows: Array<Record<string, JsonValue>> };
        const storedStanding = durable.rows.find(
          (entry) => entry.id === "standing-done",
        )!;
        (storedStanding.assignment as Record<string, JsonValue>).mode =
          "standing";
        const storedBounded = durable.rows.find(
          (entry) => entry.id === "bounded-done",
        )!;
        (storedBounded.assignment as Record<string, JsonValue>).mode =
          "bounded";
        const standingRoot = path.join(root, "standing-state");
        await mkdir(path.join(standingRoot, "state"), { recursive: true });
        await writeFile(
          path.join(standingRoot, "state", "workstreams.json"),
          JSON.stringify(durable),
        );
        initDurableStore(standingRoot);
        await workstreams.restoreWorkstreams();
        const standingSuccessor = await workstreams.continueWorkstream(
          "standing-done",
          later + 3,
        );
        assert.ok(standingSuccessor.ok);
        assert.notEqual(standingSuccessor.workstreamId, standingClaim);
        assert.equal(
          row("standing-done").assignment.objective,
          "Maintain the standing objective",
        );
        assert.equal(
          row("standing-done").assignment.revision,
          standingRevision,
        );
        assert.notEqual(
          row("standing-done").assignment.episode,
          standingEpisode,
        );
        assert.equal(
          row("standing-done").lastCompletion?.episode,
          standingEpisode,
        );
        assert.equal(
          await workstreams.completeWorkstreamClaim(
            "standing-done",
            standingSuccessor.workstreamId,
            "Second standing episode complete",
            later + 4,
          ),
          "done",
        );
        const secondStandingEpisode = row("standing-done").assignment.episode;
        const standingReserved = await workstreams.reserveWorkstream(
          "standing-done",
          "Authorized standing reservation",
          "standing-reserve-command",
          true,
          later + 5,
        );
        assert.ok(standingReserved.ok);
        assert.notEqual(
          row("standing-done").lock,
          standingSuccessor.workstreamId,
        );
        assert.ok(
          row("standing-done").retiredKeys.includes(
            standingSuccessor.workstreamId,
          ),
        );
        assert.equal(row("standing-done").assignment.mode, "standing");
        assert.equal(
          row("standing-done").assignment.objective,
          "Maintain the standing objective",
        );
        assert.equal(
          row("standing-done").assignment.revision,
          standingRevision,
        );
        assert.notEqual(
          row("standing-done").assignment.episode,
          secondStandingEpisode,
        );
        assert.equal(
          row("standing-done").lastCompletion?.statement,
          "Second standing episode complete",
        );
        assert.equal(row("standing-done").lastActivity, later + 5);
        const boundedReserved = await workstreams.reserveWorkstream(
          "bounded-done",
          "Authorized bounded reservation",
          "bounded-reserve-command",
          true,
          later + 6,
        );
        assert.ok(boundedReserved.ok);
        assert.notEqual(row("bounded-done").lock, boundedClaim);
        assert.ok(row("bounded-done").retiredKeys.includes(boundedClaim));
        assert.equal(row("bounded-done").assignment.mode, "bounded");
        assert.equal(row("bounded-done").assignment.objective, "");
        assert.notEqual(
          row("bounded-done").assignment.revision,
          boundedRevision,
        );
        assert.notEqual(row("bounded-done").assignment.episode, boundedEpisode);
        assert.equal(
          row("bounded-done").lastCompletion?.statement,
          "Bounded reservation complete",
        );
        assert.equal(row("bounded-done").lastActivity, later + 6);
        const alternative = path.join(root, "separate-state");
        initDurableStore(alternative);
        await workstreams.restoreWorkstreams();
        initDurableStore(root);
        await workstreams.restoreWorkstreams();
        assert.equal(row("parallel-claims").maxWorkers, 3);
        assert.equal(row(oneId).logicalWorkstream, "parallel-claims");
        assert.equal(row(twoId).conversationId, "parallel-d");
        assert.equal((await admit(replacement.workstreamId, later)).ok, true);
        assert.equal((await admit(two.workstreamId, later)).ok, true);
        assert.equal((await admit(parallel, later)).ok, true);
      } finally {
        forgetExecOwner(oneSession);
        forgetExecOwner(twoSession);
      }

      const opening = await workstreams.reserveWorkstream(
        "multi-open",
        "First objective",
        "cmd-a",
        true,
        now,
        { maxWorkers: 2, workspace: "/workspace/repo-root" },
      );
      assert.ok(opening.ok);
      const openingPeer = await workstreams.reserveWorkstream(
        "multi-open",
        "Second objective",
        "cmd-b",
        true,
        now,
      );
      assert.ok(openingPeer.ok);
      assert.notEqual(opening.id, openingPeer.id);
      assert.equal(
        (
          await workstreams.reserveWorkstream(
            "multi-open",
            "Third objective",
            "cmd-c",
            true,
            now,
          )
        ).ok,
        false,
      );
      const openedFirst = await workstreams.continueWorkstream(
        workstreams.workstreamExecutionReference(opening.id),
        now,
      );
      const openedSecond = await workstreams.continueWorkstream(
        workstreams.workstreamExecutionReference(openingPeer.id),
        now,
      );
      assert.ok(openedFirst.ok && openedSecond.ok);
      assert.equal(openedFirst.id, opening.id);
      assert.equal(openedSecond.id, openingPeer.id);
      assert.equal(row(opening.id).assignment.objective, "First objective");
      assert.equal(
        row(openingPeer.id).assignment.objective,
        "Second objective",
      );
      assert.equal((await admit(openedFirst.workstreamId, now)).ok, true);
      assert.equal((await admit(openedSecond.workstreamId, now)).ok, true);
    } finally {
      await server.close();
      await client.close();
    }

    process.env.CLF_BRIDGE_PORTS = "0";
    const { initConfigPath, loadConfig, updateConfig } =
      await import("../src/main/config");
    const { enableHeadlessSecretStore, initSecretsPath, setSecret } =
      await import("../src/main/secrets");
    const bridge = await import("../src/main/bridge");
    initConfigPath(root);
    initSecretsPath(root);
    enableHeadlessSecretStore();
    await loadConfig();
    await updateConfig((config) => ({ ...config, autoContinue: true }));
    const releasedRoute = await workstreams.startWorkstream(
      "released-route",
      path.join(root, "released-route"),
      1000,
    );
    const activeRoute = await workstreams.startWorkstream(
      "active-route",
      path.join(root, "active-route"),
      1000,
    );
    assert.ok(releasedRoute.ok && activeRoute.ok);
    const releasedConversation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const activeConversation = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await workstreams.bindWorkstreamConversation(
      releasedRoute.workstreamId,
      releasedConversation,
    );
    await workstreams.bindWorkstreamConversation(
      activeRoute.workstreamId,
      activeConversation,
    );
    const releasedSuccessor = await workstreams.continueWorkstream(
      "released-route",
      200_000,
    );
    assert.ok(releasedSuccessor.ok);
    assert.equal(
      await workstreams.completeWorkstreamClaim(
        "released-route",
        releasedSuccessor.workstreamId,
        "release complete",
        200_001,
      ),
      "done",
    );
    assert.equal(
      (await workstreams.continueWorkstream("active-route", 200_000)).ok,
      true,
    );
    try {
      const port = await bridge.startBridge();
      assert.ok(port !== null && port !== 0);
      const extensionToken = "assignment-route-extension-token";
      await setSecret("bridgeToken", extensionToken);
      const response = await fetch(
        `http://127.0.0.1:${port}/workstreams/routes`,
        {
          headers: {
            authorization: `Bearer ${extensionToken}`,
            "x-extension-protocol": "9",
          },
        },
      );
      assert.equal(response.status, 200);
      const routes = (await response.json()) as {
        recoveryCandidates: Array<{
          id: string;
          conversationId: string;
          lastActivity: number;
        }>;
      };
      assert.deepEqual(routes.recoveryCandidates, [
        {
          id: "active-route",
          conversationId: activeConversation,
          lastActivity: 200_000,
        },
      ]);
      assert.equal(row("released-route").claimReleased, true);
    } finally {
      await bridge.shutdownBridge();
    }
    process.stdout.write("Assignment lifecycle regression passed.\n");
  } finally {
    await flushSessions();
    await flushDurable();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
