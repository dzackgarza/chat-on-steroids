import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig, getConfig, initConfigPath, loadConfig } from "../src/main/config.js";
import { durableRoot, flushDurable, initDurableStore } from "../src/main/durable.js";
import { initSecretsPath, enableHeadlessSecretStore } from "../src/main/secrets.js";
import {
  appendWorkstreamIsolationEvidence,
  assertWorkspaceIsolationExclusive,
  buildBwrapArgs,
  createIsolationRecord,
  isolatedRoot,
  isolationEvidenceFile,
  IsolationError,
  materializeIsolation,
  parseIsolationSpec,
  probeBwrap,
  transitionIsolation,
  validateIsolationSpec,
  type IsolationSpec,
} from "../src/main/isolation.js";
import { createRegistrar, type ToolResult } from "../src/main/mcp/kernel.js";
import { registerCoreTools } from "../src/main/mcp/tools-core.js";
import { buildServer } from "../src/main/mcp/tools.js";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  continueWorkstream,
  reserveWorkstream,
  restoreWorkstreams,
  startWorkstream,
  WORKSTREAM_CLAIM_LINE,
  workstreamClaimToken,
  workstreamPrompt,
  workstreamRecordingSession,
  workstreamStatus,
} from "../src/main/workstreams.js";
import { evidenceFile, getRun, restoreRuns, runMessage } from "../src/main/scheduled/runs.js";
import { restoreTasks, setTask } from "../src/main/scheduled/tasks.js";
import { scheduledRoute } from "../src/main/scheduled/routes.js";
import { runningToolCallsForWorkstream } from "../src/main/mcp/call-context.js";
import { claimInstruction } from "../src/main/driven/messages.js";
import { flushRecorder, recordToolCall } from "../src/main/session/recorder.js";
import { flushSessions, initSessionStore, readEvents } from "../src/main/session/store.js";
import { redact } from "../src/main/logger.js";
import { CAPABILITIES, type Capabilities, type Root } from "../src/shared/types.js";
import { emptyEvidence, type CallContext } from "../src/main/mcp/call-context.js";

async function expectCode(
  operation: Promise<unknown> | (() => unknown),
  code: string,
): Promise<void> {
  await assert.rejects(
    async () => (typeof operation === "function" ? operation() : operation),
    (error: unknown) => {
      assert.ok(error instanceof IsolationError, String(error));
      assert.equal(error.code, code);
      return true;
    },
  );
}

function resultText(result: ToolResult): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

function assertResultCode(result: ToolResult, code: string): void {
  assert.equal(result.isError, true, resultText(result));
  assert.ok(resultText(result).startsWith(`${code}:`), resultText(result));
}

function claimFromToolText(text: string): string {
  const match = new RegExp(WORKSTREAM_CLAIM_LINE.source).exec(text);
  assert.ok(match?.[1], text);
  return match[1];
}

async function readJsonLines(file: string): Promise<Array<Record<string, unknown>>> {
  const raw = await fs.readFile(file, "utf8");
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function isolatedRegistrar(
  temp: string,
  roots: Root[],
  specInput: IsolationSpec | Record<string, unknown>,
  id: string,
) {
  initDurableStore(temp);
  await restoreWorkstreams();
  await restoreRuns();
  const spec = parseIsolationSpec(specInput);
  const materialized = await materializeIsolation(spec, id, roots, "strict");
  const reserved = await reserveWorkstream(id, "isolated context", `cmd-${id}`, false, Date.now(), {
    workspace: "/workspace",
    isolation: materialized.record,
  });
  assert.ok(reserved.ok, JSON.stringify(reserved));
  const claim = await continueWorkstream(id);
  assert.ok(claim.ok);
  const caps = Object.fromEntries(CAPABILITIES.map((name) => [name, true])) as Capabilities;
  const reg = createRegistrar(null, { roots, caps, readOnly: false, exposedFind: true }, "core");
  registerCoreTools(reg);
  const call: CallContext = {
    startedAt: Date.now(),
    tool: "exec",
    workstreamId: id,
    workstreamClaimId: claim.workstreamId,
    workstreamSessionId: null,
    transportKey: null,
    agent: null,
    caller: {
      transportKey: null,
      requestId: null,
      conversationId: `chat-${id}`,
    },
    outcome: null,
    evidence: emptyEvidence(),
    cancellation: new AbortController(),
  };
  return { materialized, reg, call };
}

async function callNested(
  reg: ReturnType<typeof createRegistrar>,
  call: CallContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return reg.invokeNested(name, args, call);
}

async function writeConfig(
  temp: string,
  roots: Root[],
  strict: boolean,
): Promise<void> {
  const configDir = path.join(temp, "config");
  await fs.mkdir(configDir, { recursive: true });
  initConfigPath(configDir);
  await fs.writeFile(
    path.join(configDir, "config.json"),
    JSON.stringify({
      ...defaultConfig(),
      roots,
      requirePreProvisionedWorkstreams: strict,
    }),
  );
  await loadConfig();
}

async function initTestProfile(
  temp: string,
  roots: Root[],
  strict: boolean,
): Promise<void> {
  initDurableStore(temp);
  initSessionStore(temp);
  initSecretsPath(temp);
  enableHeadlessSecretStore();
  await writeConfig(temp, roots, strict);
}

async function postRoute(
  port: number,
  token: string,
  route: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

async function getRoute(
  port: number,
  token: string,
  route: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as Record<string, unknown>;
}

async function getStatus(
  port: number,
  token: string,
): Promise<Record<string, unknown>> {
  return getRoute(port, token, "/workstreams");
}

async function getRunView(
  port: number,
  token: string,
  id: string,
): Promise<{
  run: Record<string, unknown>;
  evidence: Array<Record<string, unknown>>;
}> {
  const body = await getRoute(
    port,
    token,
    `/recurring-tasks/run?id=${encodeURIComponent(id)}`,
  );
  return body as {
    run: Record<string, unknown>;
    evidence: Array<Record<string, unknown>>;
  };
}

async function connectMcp(roots: Root[]) {
  const caps = Object.fromEntries(CAPABILITIES.map((name) => [name, true])) as Capabilities;
  const server = buildServer(
    { roots, caps, readOnly: false, sessionTools: false, agentTools: false },
    "core",
  );
  const [transport, client] = InMemoryTransport.createLinkedPair();
  const replies = new Map<number, (message: Record<string, unknown>) => void>();
  let seq = 0;
  client.onmessage = (message) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "id" in message &&
      typeof (message as { id?: unknown }).id === "number"
    ) {
      const id = (message as { id: number }).id;
      replies.get(id)?.(message as Record<string, unknown>);
      replies.delete(id);
    }
  };
  await server.connect(transport);
  await client.start();
  const rpc = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++seq;
      replies.set(id, resolve);
      void client.send({ jsonrpc: "2.0", id, method, params });
    });
  await rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "isolated-lifecycle-test", version: "1" },
  });
  await client.send({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const reply = await rpc("tools/call", { name, arguments: args });
    const result = (reply["result"] ?? {}) as {
      isError?: boolean;
      content?: Array<{ text?: string }>;
      structuredContent?: Record<string, unknown>;
    };
    const text = (result.content ?? [])
      .map((item) => item.text ?? "")
      .join("\n");
    return {
      reply,
      result,
      text,
      failed: result.isError === true || reply["error"] !== undefined,
    };
  };
  const close = async (): Promise<void> => {
    await client.close();
    await transport.close();
  };
  return { callTool, close };
}

async function waitFor<T>(
  load: () => T | Promise<T>,
  ok: (value: T) => boolean,
  label: string,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await load();
    if (ok(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(last)}`);
}

test("core validation", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-core-"));
  try {
    const approved = path.join(temp, "approved");
    const outside = path.join(temp, "outside");
    await fs.mkdir(approved, { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(approved, "file.txt"), "not a directory");
    const roots: Root[] = [{ name: "approved", path: approved }];
    initDurableStore(temp);
    assert.equal(defaultConfig().requirePreProvisionedWorkstreams, false);

    await expectCode(
      validateIsolationSpec(
        { mode: "docker", copy: [{ source: "/approved", dest: "pkg" }] },
        roots,
      ),
      "invalid_isolation_spec",
    );
    await expectCode(
      validateIsolationSpec(
        { mode: "bwrap", copy: [{ source: "/approved/file.txt", dest: "pkg" }] },
        roots,
      ),
      "invalid_isolation_source",
    );
    await expectCode(
      validateIsolationSpec(
        { mode: "bwrap", copy: [{ source: outside, dest: "pkg" }] },
        roots,
      ),
      "invalid_isolation_source",
    );
    await expectCode(
      validateIsolationSpec(
        { mode: "bwrap", copy: [{ source: "/approved/missing", dest: "pkg" }] },
        roots,
      ),
      "invalid_isolation_source",
    );
    await expectCode(
      validateIsolationSpec(
        { mode: "bwrap", copy: [{ source: "/approved", dest: "../escape" }] },
        roots,
      ),
      "invalid_isolation_dest",
    );
    await expectCode(
      validateIsolationSpec(
        {
          mode: "bwrap",
          copy: [{ source: "/approved", dest: "pkg" }],
          roBinds: [{ source: "/approved", dest: "pkg/sub" }],
        },
        roots,
      ),
      "invalid_isolation_dest",
    );
    await expectCode(
      () =>
        assertWorkspaceIsolationExclusive("/approved", {
          mode: "bwrap",
          copy: [{ source: "/approved", dest: "pkg" }],
        }),
      "mutually_exclusive_workspace_isolation",
    );
    assert.doesNotThrow(() => assertWorkspaceIsolationExclusive(null, { mode: "bwrap" }));
    assert.equal(
      parseIsolationSpec({
        mode: "bwrap",
        copy: [{ source: "/approved", dest: "pkg" }],
      }).readOnly,
      true,
    );
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("materialization and exclusions", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-copy-"));
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "source");
    const outside = path.join(temp, "outside");
    await fs.mkdir(path.join(source, "sub"), { recursive: true });
    await fs.mkdir(path.join(source, "nested"), { recursive: true });
    await fs.mkdir(path.join(source, "skip"), { recursive: true });
    await fs.mkdir(path.join(source, "keep"), { recursive: true });
    await fs.mkdir(path.join(source, "review-state"), { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(source, "request.md"), "request");
    await fs.writeFile(path.join(source, "audit-1.md"), "root audit");
    await fs.writeFile(path.join(source, "audit-2.json"), "{}");
    await fs.writeFile(path.join(source, "audit-3.log"), "audit log");
    await fs.writeFile(path.join(source, "candidate-review.log"), "candidate review");
    await fs.writeFile(path.join(source, "state.json"), "{}");
    await fs.writeFile(path.join(source, "design-review-1.md"), "design review");
    await fs.writeFile(path.join(source, "plan-review-1.md"), "plan review");
    await fs.writeFile(path.join(source, "spec-review-1.md"), "spec review");
    await fs.writeFile(path.join(source, "contribution-review-1.md"), "contribution review");
    await fs.writeFile(path.join(source, "analysis-1.md"), "analysis");
    await fs.writeFile(path.join(source, "analysis1.md"), "analysis 1");
    await fs.writeFile(path.join(source, "design-accepted.json"), "{}");
    await fs.writeFile(path.join(source, "design-accepted-3.json"), "{}");
    await fs.writeFile(path.join(source, "corrected-review-product-design.json"), "{}");
    await fs.writeFile(path.join(source, "corrected-plan-repair.json"), "{}");
    await fs.writeFile(path.join(source, "spec-repair-2.json"), "{}");
    await fs.writeFile(path.join(source, "planned-run.json"), "{}");
    await fs.writeFile(path.join(source, "proposed-plan.json"), "{}");
    await fs.writeFile(path.join(source, "repair-contract.md"), "repair contract");
    await fs.writeFile(path.join(source, "selection-run.log"), "selection");
    await fs.writeFile(path.join(source, "selection-1.json"), "{}");
    await fs.writeFile(path.join(source, "publication-candidate-1.log"), "candidate");
    await fs.writeFile(path.join(source, "product-design.md"), "product design");
    await fs.writeFile(path.join(source, "work.md"), "work");
    await fs.writeFile(path.join(source, "log.jsonl"), "{}\n");
    await fs.writeFile(path.join(source, "inputs.json"), "{}");
    await fs.writeFile(path.join(source, "binding.json"), "{}");
    await fs.writeFile(path.join(source, "units.jsonl"), "{}\n");
    await fs.writeFile(path.join(source, "workflow.yml"), "version: 1");
    await fs.writeFile(path.join(source, "coordinator-review.json"), "{}");
    await fs.writeFile(path.join(source, "owner-handoff.json"), "{}");
    await fs.writeFile(path.join(source, "sub", "audit-2.md"), "nested audit");
    await fs.writeFile(path.join(source, "sub", "audit-4.json"), "{}");
    await fs.writeFile(path.join(source, "review-state", "state.json"), "{}");
    await fs.writeFile(path.join(source, "review-state", "candidate-review.json"), "{}");
    await fs.writeFile(path.join(source, "nested", "case.txt"), "lower");
    await fs.writeFile(path.join(source, "nested", "CASE.txt"), "upper");
    await fs.writeFile(path.join(source, "skip", "secret.txt"), "skip");
    await fs.writeFile(path.join(source, "keep", "data.txt"), "payload");
    await fs.symlink(path.join(source, "keep", "data.txt"), path.join(source, "link-in"));
    await fs.writeFile(path.join(outside, "answer.md"), "answer key");
    const roots: Root[] = [{ name: "approved", path: approved }];
    initDurableStore(temp);

    const exclude = [
      "audit-*.md",
      "audit-*.json",
      "audit-*.log",
      "state.json",
      "*-state.json",
      "candidate-review.log",
      "coordinator-review.*",
      "*-review-*",
      "*-review.md",
      "analysis*.md",
      "design-accepted*.json",
      "corrected-*.json",
      "spec-repair*.json",
      "planned*.json",
      "proposed*.json",
      "repair-contract.md",
      "selection-*",
      "publication-candidate*.log",
      "product-design.md",
      "work.md",
      "log.jsonl",
      "inputs.json",
      "owner-handoff.*",
      "binding.json",
      "units.jsonl",
      "workflow.yml",
      "review-state",
      "skip",
      "case.txt",
    ];
    const spec = parseIsolationSpec({
      mode: "bwrap",
      copy: [
        {
          source: "/approved/source",
          dest: "pkg",
          exclude,
        },
      ],
    });
    assert.deepEqual(
      (await validateIsolationSpec(spec, roots)).copy[0]!.exclude,
      exclude,
    );
    const materialized = await materializeIsolation(spec, "copy-1", roots, "strict", 1000);
    const workspace = materialized.workspacePath;
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "request.md"), "utf8"), "request");
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "nested", "CASE.txt"), "utf8"), "upper");
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "keep", "data.txt"), "utf8"), "payload");
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "link-in"), "utf8"), "payload");
    for (const missing of [
      "audit-1.md",
      "audit-2.json",
      "audit-3.log",
      "candidate-review.log",
      "state.json",
      "design-review-1.md",
      "plan-review-1.md",
      "spec-review-1.md",
      "contribution-review-1.md",
      "analysis-1.md",
      "analysis1.md",
      "design-accepted.json",
      "design-accepted-3.json",
      "corrected-review-product-design.json",
      "corrected-plan-repair.json",
      "spec-repair-2.json",
      "planned-run.json",
      "proposed-plan.json",
      "repair-contract.md",
      "selection-run.log",
      "selection-1.json",
      "publication-candidate-1.log",
      "product-design.md",
      "work.md",
      "log.jsonl",
      "inputs.json",
      "binding.json",
      "units.jsonl",
      "workflow.yml",
      "coordinator-review.json",
      "owner-handoff.json",
      "sub/audit-2.md",
      "sub/audit-4.json",
      "review-state",
      "review-state/state.json",
      "review-state/candidate-review.json",
      "nested/case.txt",
      "skip/secret.txt",
      "skip",
    ]) {
      await assert.rejects(
        fs.stat(path.join(workspace, "pkg", missing)),
        (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
      );
    }

    const escSource = path.join(approved, "escape");
    await fs.mkdir(escSource, { recursive: true });
    await fs.symlink(path.join(outside, "answer.md"), path.join(escSource, "escape.md"));
    const escapeSpec = parseIsolationSpec({
      mode: "bwrap",
      copy: [{ source: "/approved/escape", dest: "pkg" }],
    });
    await expectCode(
      materializeIsolation(escapeSpec, "escape-1", roots, "strict", 1000),
      "symlink_escape",
    );
    await assert.rejects(
      fs.stat(path.join(temp, "state", "isolated-workspaces", "escape-1")),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );

    const args = buildBwrapArgs({
      workspacePath: workspace,
      readOnly: true,
      roBinds: [{ source: source, dest: "ref" }],
      command: ["/bin/sh", "-c", "pwd"],
    });
    assert.ok(args.includes("--unshare-user"));
    assert.ok(args.includes("--disable-userns"));
    assert.ok(args.includes("--remount-ro"));
    assert.ok(args.includes("--ro-bind"));
    assert.ok(args.includes("/workspace"));
    assert.ok(args.includes("/workspace/ref"));
    await probeBwrap();

    const record = createIsolationRecord(spec, materialized.rootPath, "strict", 1000);
    const advanced = transitionIsolation(
      record,
      { workstream: "ws-1", run: null },
      "active",
      "materialization",
      { copied: 1 },
      1050,
    );
    assert.equal(advanced.record.state, "active");
    assert.equal(advanced.transition.from, "provisioning");
    assert.equal(advanced.transition.to, "active");
    assert.equal(advanced.transition.source, "isolation");
    assert.equal(advanced.transition.cause, "materialization");
    assert.equal(advanced.transition.stageMs, 50);
    assert.deepEqual(advanced.transition.facts, { copied: 1 });
    await appendWorkstreamIsolationEvidence(advanced.transition);
    const lines = (await fs.readFile(isolationEvidenceFile(), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.workstream, "ws-1");
    assert.equal(lines[0]!.source, "isolation");
    assert.equal(lines[0]!.stageMs, 50);
    await fs.rm(materialized.rootPath, { recursive: true, force: true });
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("bwrap confinement", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-bwrap-"));
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "src");
    const ref = path.join(approved, "ref");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(ref, { recursive: true });
    await fs.writeFile(path.join(source, "hello.txt"), "hello\n");
    await fs.writeFile(path.join(source, "audit-1.md"), "answer\n");
    await fs.writeFile(path.join(ref, "item.txt"), "ref-item\n");
    const hostSecret = path.join(temp, "host-secret.txt");
    await fs.writeFile(hostSecret, "host-answer-key\n");
    const roots: Root[] = [{ name: "approved", path: approved }];
    const { materialized, reg, call } = await isolatedRegistrar(
      temp,
      roots,
      {
        mode: "bwrap",
        readOnly: true,
        copy: [{ source: "/approved/src", dest: "pkg", exclude: ["audit-1.md"] }],
        roBinds: [{ source: "/approved/ref", dest: "ref" }],
      },
      "iso-bwrap",
    );
    try {
      const readHello = await callNested(reg, call, "read", { paths: ["/workspace/pkg/hello.txt"] });
      assert.ok(!readHello.isError, resultText(readHello));
      assert.match(resultText(readHello), /hello/);
      const readExcluded = await callNested(reg, call, "read", { paths: ["/workspace/pkg/audit-1.md"] });
      assert.equal(readExcluded.isError, true);
      assert.ok(!resultText(readExcluded).includes("answer"));
      const readHost = await callNested(reg, call, "read", { paths: [hostSecret] });
      assert.equal(readHost.isError, true);
      assert.ok(!resultText(readHost).includes("host-answer-key"));
      const readRef = await callNested(reg, call, "read", { paths: ["/workspace/ref/item.txt"] });
      assert.ok(!readRef.isError, resultText(readRef));
      assert.match(resultText(readRef), /ref-item/);
      const nestedExec = await callNested(reg, call, "exec_command", {
        cmd: "cat hello.txt",
        workdir: "/workspace/pkg",
        shell: "/bin/sh",
        login: false,
      });
      assert.ok(!nestedExec.isError, resultText(nestedExec));
      assert.equal(nestedExec.structuredContent?.["exit_code"], 0);
      assert.match(resultText(nestedExec), /hello/);
      const escapedExec = await callNested(reg, call, "exec_command", {
        cmd: `cat ${hostSecret}`,
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.ok(!escapedExec.isError, resultText(escapedExec));
      assert.equal(typeof escapedExec.structuredContent?.["exit_code"], "number");
      assert.notEqual(escapedExec.structuredContent?.["exit_code"], 0);
      assert.ok(!resultText(escapedExec).includes("host-answer-key"));
      const readOnlyWrite = await callNested(reg, call, "exec_command", {
        cmd: "printf x > /workspace/pkg/new.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.equal(typeof readOnlyWrite.structuredContent?.["exit_code"], "number");
      assert.notEqual(readOnlyWrite.structuredContent?.["exit_code"], 0);
      const roBindWrite = await callNested(reg, call, "exec_command", {
        cmd: "printf x > /workspace/ref/item.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.equal(typeof roBindWrite.structuredContent?.["exit_code"], "number");
      assert.notEqual(roBindWrite.structuredContent?.["exit_code"], 0);
      const started = await callNested(reg, call, "exec_command", {
        cmd: "read line; echo got:$line",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
        tty: true,
        yield_time_ms: 100,
      });
      assert.ok(!started.isError, resultText(started));
      const rawSessionId = started.structuredContent?.["session_id"];
      assert.equal(typeof rawSessionId, "number", JSON.stringify(started));
      assert.ok(typeof rawSessionId === "number", JSON.stringify(started));
      const sessionId = rawSessionId;
      const continued = await callNested(reg, call, "write_stdin", {
        session_id: sessionId,
        chars: "hello\r",
        yield_time_ms: 1000,
      });
      assert.ok(!continued.isError, resultText(continued));
      let combined = resultText(continued);
      for (
        let attempt = 0;
        attempt < 20 && !combined.includes("got:hello");
        attempt += 1
      ) {
        const polled = await callNested(reg, call, "write_stdin", {
          session_id: sessionId,
          chars: "",
          yield_time_ms: 1000,
        });
        assert.ok(!polled.isError, resultText(polled));
        combined += resultText(polled);
      }
      assert.match(combined, /got:hello/);
      assert.equal(
        await fs.readFile(path.join(materialized.workspacePath, "pkg", "hello.txt"), "utf8"),
        "hello\n",
      );
    } finally {
      await fs.rm(materialized.rootPath, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("host file tools", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-tools-"));
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "src");
    const ref = path.join(approved, "ref");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(ref, { recursive: true });
    await fs.writeFile(path.join(source, "file.ts"), "old\n");
    await fs.writeFile(path.join(ref, "item.txt"), "ref-item\n");
    const roots: Root[] = [{ name: "approved", path: approved }];
    const writable = await isolatedRegistrar(
      temp,
      roots,
      {
        mode: "bwrap",
        readOnly: false,
        copy: [{ source: "/approved/src", dest: "pkg" }],
        roBinds: [{ source: "/approved/ref", dest: "ref" }],
      },
      "iso-writable",
    );
    try {
      await fs.writeFile(path.join(writable.materialized.workspacePath, "AGENTS.md"), "Workspace rules\n");
      const rulesBlocked = await callNested(writable.reg, writable.call, "apply_patch", {
        patch: "*** Begin Patch\n*** Update File: /workspace/pkg/file.ts\n@@\n-old\n+new\n*** End Patch",
      });
      assert.ok(rulesBlocked.isError);
      assertResultCode(rulesBlocked, "RULES_UNREAD");
      const rulesRead = await callNested(writable.reg, writable.call, "read", { paths: ["/workspace/AGENTS.md"] });
      assert.ok(!rulesRead.isError, resultText(rulesRead));
      const relativeRead = await callNested(writable.reg, writable.call, "read", { paths: ["pkg/file.ts"] });
      assert.ok(!relativeRead.isError, resultText(relativeRead));
      assert.match(resultText(relativeRead), /old/);
      const hostPathRead = await callNested(writable.reg, writable.call, "read", {
        paths: [path.join(source, "file.ts")],
      });
      assert.equal(hostPathRead.isError, true);
      const patched = await callNested(writable.reg, writable.call, "apply_patch", {
        patch: "*** Begin Patch\n*** Update File: /workspace/pkg/file.ts\n@@\n-old\n+new\n*** End Patch",
      });
      assert.ok(!patched.isError, resultText(patched));
      assert.equal(
        await fs.readFile(path.join(writable.materialized.workspacePath, "pkg", "file.ts"), "utf8"),
        "new\n",
      );
      assert.equal(await fs.readFile(path.join(source, "file.ts"), "utf8"), "old\n");
      const roPatch = await callNested(writable.reg, writable.call, "apply_patch", {
        patch: "*** Begin Patch\n*** Update File: /workspace/ref/item.txt\n@@\n-ref-item\n+changed\n*** End Patch",
      });
      assertResultCode(roPatch, "isolated_read_only");
      const execWrite = await callNested(writable.reg, writable.call, "exec_command", {
        cmd: "printf 'exec\\n' > /workspace/pkg/out.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.ok(!execWrite.isError, resultText(execWrite));
      assert.equal(execWrite.structuredContent?.["exit_code"], 0);
      assert.equal(
        await fs.readFile(path.join(writable.materialized.workspacePath, "pkg", "out.txt"), "utf8"),
        "exec\n",
      );
      await assert.rejects(
        fs.stat(path.join(source, "out.txt")),
        (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
      );
      const found = await callNested(writable.reg, writable.call, "find", {
        query: "file.ts",
        path: "/workspace/pkg",
      });
      assert.ok(!found.isError, resultText(found));
      assert.match(resultText(found), /\/workspace\/pkg\/file\.ts/);
      assert.ok(!resultText(found).includes(approved));
    } finally {
      await fs.rm(writable.materialized.rootPath, { recursive: true, force: true });
    }
    const readOnly = await isolatedRegistrar(
      temp,
      roots,
      {
        mode: "bwrap",
        readOnly: true,
        copy: [{ source: "/approved/src", dest: "pkg" }],
        roBinds: [{ source: "/approved/ref", dest: "ref" }],
      },
      "iso-readonly",
    );
    try {
      await fs.writeFile(path.join(readOnly.materialized.workspacePath, "AGENTS.md"), "Workspace rules\n");
      const rulesRead = await callNested(readOnly.reg, readOnly.call, "read", { paths: ["/workspace/AGENTS.md"] });
      assert.ok(!rulesRead.isError, resultText(rulesRead));
      const readOnlyPatch = await callNested(readOnly.reg, readOnly.call, "apply_patch", {
        patch: "*** Begin Patch\n*** Update File: /workspace/pkg/file.ts\n@@\n-old\n+new\n*** End Patch",
      });
      assertResultCode(readOnlyPatch, "isolated_read_only");
      const readOnlyExec = await callNested(readOnly.reg, readOnly.call, "exec_command", {
        cmd: "printf x > /workspace/pkg/out.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.equal(typeof readOnlyExec.structuredContent?.["exit_code"], "number");
      assert.notEqual(readOnlyExec.structuredContent?.["exit_code"], 0);
    } finally {
      await fs.rm(readOnly.materialized.rootPath, { recursive: true, force: true });
    }
  } finally {
    await flushDurable();
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("session and spawn denial", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-deny-"));
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "src");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "file.txt"), "data\n");
    const roots: Root[] = [{ name: "approved", path: approved }];
    const { materialized, reg, call } = await isolatedRegistrar(
      temp,
      roots,
      {
        mode: "bwrap",
        readOnly: true,
        copy: [{ source: "/approved/src", dest: "pkg" }],
      },
      "iso-deny",
    );
    try {
      const session = await callNested(reg, call, "session", { action: "search" });
      assertResultCode(session, "isolated_session_denied");
      const agents = await callNested(reg, call, "agents", { action: "status", run_id: "missing" });
      assertResultCode(agents, "isolated_spawn_denied");
    } finally {
      await fs.rm(materialized.rootPath, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("strict admission and launch setup", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-strict-"));
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "src");
    const configDir = path.join(temp, "config");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(path.join(source, "file.txt"), "data\n");
    const roots: Root[] = [{ name: "approved", path: approved }];
    initConfigPath(configDir);
    await fs.writeFile(
      path.join(configDir, "config.json"),
      JSON.stringify({
        ...defaultConfig(),
        roots,
        requirePreProvisionedWorkstreams: true,
      }),
    );
    await loadConfig();
    assert.equal(getConfig().requirePreProvisionedWorkstreams, true);
    initDurableStore(temp);
    initSessionStore(temp);
    await restoreWorkstreams();
    await restoreRuns();
    await restoreTasks();
    const spec = parseIsolationSpec({
      mode: "bwrap",
      readOnly: true,
      copy: [{ source: "/approved/src", dest: "pkg" }],
    });
    const materialized = await materializeIsolation(spec, "strict-ws", roots, "strict");
    const reserved = await reserveWorkstream(
      "strict-ws",
      "strict context",
      "strict-command",
      false,
      Date.now(),
      { workspace: "/workspace", isolation: materialized.record },
    );
    assert.ok(reserved.ok, JSON.stringify(reserved));
    const token = workstreamClaimToken("strict-ws");
    assert.ok(token && /^ct_[A-Za-z0-9_-]{43}$/.test(token), String(token));
    const statusRow = workstreamStatus().find((row) => row.id === "strict-ws");
    assert.ok(statusRow);
    const invalid = await continueWorkstream("strict-ws", Date.now(), null);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.code, "INVALID_CLAIM_TOKEN");
    const wrong = await continueWorkstream("strict-ws", Date.now(), `ct_${"B".repeat(43)}`);
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.equal(wrong.code, "INVALID_CLAIM_TOKEN");

    const caps = Object.fromEntries(CAPABILITIES.map((name) => [name, true])) as Capabilities;
    const server = buildServer(
      { roots, caps, readOnly: false, sessionTools: false, agentTools: false },
      "core",
    );
    const [transport, client] = InMemoryTransport.createLinkedPair();
    const replies = new Map<number, (message: Record<string, unknown>) => void>();
    let seq = 0;
    client.onmessage = (message) => {
      if (
        message &&
        typeof message === "object" &&
        "id" in message &&
        typeof (message as { id?: unknown }).id === "number"
      ) {
        const id = (message as { id: number }).id;
        replies.get(id)?.(message as Record<string, unknown>);
        replies.delete(id);
      }
    };
    await server.connect(transport);
    await client.start();
    const rpc = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = ++seq;
        replies.set(id, resolve);
        void client.send({ jsonrpc: "2.0", id, method, params });
      });
    try {
      await rpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "isolated-strict-test", version: "1" },
      });
      await client.send({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      const toolText = (reply: Record<string, unknown>): string => {
        const result = (reply["result"] ?? {}) as {
          isError?: boolean;
          content?: Array<{ text?: string }>;
        };
        return (result.content ?? []).map((item) => item.text ?? "").join("\n");
      };
      const toolFailed = (reply: Record<string, unknown>): boolean =>
        ((reply["result"] ?? {}) as { isError?: boolean }).isError === true ||
        reply["error"] !== undefined;
      const startReply = await rpc("tools/call", {
        name: "workstream",
        arguments: { action: "start", workstream: "model-start", path: "/workspace" },
      });
      assert.ok(toolFailed(startReply));
      assert.ok(toolText(startReply).startsWith("workstream_start_disabled:"), toolText(startReply));
      const missingTokenReply = await rpc("tools/call", {
        name: "workstream",
        arguments: { action: "continue", workstream: "strict-ws" },
      });
      assert.ok(toolFailed(missingTokenReply));
      assert.ok(toolText(missingTokenReply).startsWith("invalid_claim_token:"), toolText(missingTokenReply));
      const acceptedReply = await rpc("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "strict-ws",
          claim_token: token,
        },
      });
      assert.ok(!toolFailed(acceptedReply), JSON.stringify(acceptedReply));
      assert.equal(
        workstreamStatus().find((row) => row.id === "strict-ws")?.lock,
        claimFromToolText(toolText(acceptedReply)),
      );
    } finally {
      await client.close();
      await transport.close();
    }

    const taskResult = await setTask({
      title: "Strict run",
      prompt: "Review this.",
      target: "new_chat",
      onceAt: Date.now() + 3_600_000,
      power: "Extra High",
    });
    assert.ok(taskResult.ok);
    if (!taskResult.ok) throw new Error("unreachable");
    const task = taskResult.task;
    assert.ok(
      workstreamPrompt(statusRow, "Core").includes(`claim_token="${token}"`),
      workstreamPrompt(statusRow, "Core"),
    );
    assert.ok(
      claimInstruction("strict-ws").includes(`claim_token="${token}"`),
      claimInstruction("strict-ws"),
    );
    assert.ok(
      runMessage(task, {
        id: "sr_strict",
        workstream: "strict-ws",
        handOver: null,
        drive: null,
      }).includes(`claim_token="${token}"`),
    );

    const masked = redact(`token ${token}`);
    assert.ok(!masked.includes(token), masked);
    assert.match(masked, /ct_\*\*\*/);
    recordToolCall({
      tool: "workstream",
      args: { action: "continue", workstream: "strict-ws", claim_token: token },
      content: [{ type: "text", text: `token ${token}` }],
      outcome: "ok",
      durationMs: 1,
      startedAt: Date.now(),
      workstreamId: "strict-ws",
      attributionMethod: "workstream",
    });
    await flushRecorder();
    await flushSessions();
    const sessionId = workstreamRecordingSession("strict-ws");
    assert.ok(sessionId);
    const events = await readEvents(sessionId);
    const toolEvent = events.find(
      (event) => event.kind === "tool_call" && event.call.tool === "workstream",
    );
    assert.ok(toolEvent);
    if (toolEvent.kind === "tool_call") {
      const stored = JSON.stringify(toolEvent.call);
      assert.ok(!stored.includes(token), stored);
      assert.match(stored, /<removed>|ct_\*\*\*/);
    }
    await fs.rm(materialized.rootPath, { recursive: true, force: true });
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("route materialization and launch", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-route-"));
  process.env.CLF_BRIDGE_PORTS = "0";
  const originalPath = process.env.PATH ?? "";
  const originalDevtoolsPort = process.env.CHROME_DEVTOOLS_PORT;
  process.env.CHROME_DEVTOOLS_PORT = "1";
  let bridge: typeof import("../src/main/bridge.js") | null = null;
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "source");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "request.md"), "request");
    await fs.writeFile(path.join(source, "audit-1.md"), "secret audit");
    const roots: Root[] = [{ name: "approved", path: approved }];
    await initTestProfile(temp, roots, true);
    bridge = await import("../src/main/bridge.js");
    const port = await bridge.startBridge();
    assert.ok(port !== null && port !== 0);
    const token = (
      await fs.readFile(path.join(durableRoot(), "local-token"), "utf8")
    ).trim();
    const opened: string[] = [];
    bridge.setBrowserOpener(async (url) => {
      opened.push(url);
      return "route-target";
    });
    const isolation = {
      mode: "bwrap",
      readOnly: true,
      copy: [
        {
          source: "/approved/source",
          dest: "pkg",
          exclude: ["audit-1.md"],
        },
      ],
      cleanup: "on_finish",
    };

    const badSpec = await postRoute(port, token, "/workstreams/start", {
      id: "iso-bad-spec",
      context: "Start bad spec",
      isolation: { mode: "docker", copy: [] },
    });
    assert.equal(badSpec.status, 400);
    assert.equal(badSpec.body["error"], "invalid_isolation_spec");

    const badSource = await postRoute(port, token, "/workstreams/start", {
      id: "iso-bad-source",
      context: "Start bad source",
      isolation: {
        mode: "bwrap",
        copy: [{ source: "/approved/missing", dest: "pkg" }],
      },
    });
    assert.equal(badSource.status, 400);
    assert.equal(badSource.body["error"], "invalid_isolation_source");

    const badDest = await postRoute(port, token, "/workstreams/start", {
      id: "iso-bad-dest",
      context: "Start bad dest",
      isolation: {
        mode: "bwrap",
        copy: [{ source: "/approved/source", dest: "../escape" }],
      },
    });
    assert.equal(badDest.status, 400);
    assert.equal(badDest.body["error"], "invalid_isolation_dest");

    const exclusive = await postRoute(port, token, "/workstreams/start", {
      id: "iso-exclusive",
      workspace: "/approved/source",
      context: "Both workspace and isolation",
      isolation,
    });
    assert.equal(exclusive.status, 400);
    assert.equal(
      exclusive.body["error"],
      "mutually_exclusive_workspace_isolation",
    );

    const emptyBin = path.join(temp, "empty-bin");
    await fs.mkdir(emptyBin, { recursive: true });
    process.env.PATH = emptyBin;
    try {
      const unavailable = await postRoute(
        port,
        token,
        "/workstreams/start",
        {
          id: "iso-unavailable",
          context: "Start without bwrap",
          isolation,
        },
      );
      assert.equal(unavailable.status, 503);
      assert.equal(unavailable.body["error"], "isolation_unavailable");
      await assert.rejects(
        fs.stat(path.join(isolatedRoot(), "iso-unavailable")),
        (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
      );
      assert.deepEqual(opened, []);

      const badSet = await scheduledRoute(
        "POST",
        "/set",
        new URLSearchParams(),
        async () => ({
          title: "Bad isolation task",
          prompt: "Review.",
          target: "new_chat",
          onceAt: Date.now() + 3_600_000,
          power: "Extra High",
          isolation: {
            mode: "bwrap",
            copy: [{ source: "/approved/source", dest: "../bad" }],
          },
        }),
      );
      assert.equal(badSet.status, 400);
      assert.equal((badSet.body as Record<string, unknown>)["error"], "invalid_isolation_dest");

      const exclusiveSet = await scheduledRoute(
        "POST",
        "/set",
        new URLSearchParams(),
        async () => ({
          title: "Both workspaces",
          prompt: "Review.",
          target: "new_chat",
          onceAt: Date.now() + 3_600_000,
          power: "Extra High",
          workspace: "/approved/source",
          isolation,
        }),
      );
      assert.equal(exclusiveSet.status, 400);
      assert.equal(
        (exclusiveSet.body as Record<string, unknown>)["error"],
        "mutually_exclusive_workspace_isolation",
      );
    } finally {
      process.env.PATH = originalPath;
    }

    const saved = await scheduledRoute(
      "POST",
      "/set",
      new URLSearchParams(),
      async () => ({
        title: "Isolated task",
        prompt: "Review the copied tree.",
        target: "new_chat",
        onceAt: Date.now() + 3_600_000,
        power: "Extra High",
        isolation,
      }),
    );
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const task = (saved.body as { task: { id: string } }).task;
    await assert.rejects(
      fs.stat(path.join(isolatedRoot(), task.id)),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );

    process.env.PATH = emptyBin;
    try {
      const failedRun = await scheduledRoute(
        "POST",
        "/run",
        new URLSearchParams(),
        async () => ({ id: task.id }),
      );
      assert.equal(failedRun.status, 200, JSON.stringify(failedRun.body));
      const run = (failedRun.body as { run: { id: string } }).run;
      const final = await waitFor(
        () => getRun(run.id),
        (value) => value !== null && value.status === "not_sent",
        "isolated run fail-closed",
      );
      assert.equal(
        final?.isolation?.state,
        "failed",
        JSON.stringify(final),
      );
      assert.equal(final?.conversation, null);
      await assert.rejects(
        fs.stat(path.join(isolatedRoot(), run.id)),
        (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
      );
      assert.deepEqual(opened, []);
    } finally {
      process.env.PATH = originalPath;
    }

    const started = await postRoute(port, token, "/workstreams/start", {
      id: "iso-start",
      context: "Start isolated.",
      isolation,
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const rootPath = path.join(isolatedRoot(), "iso-start");
    assert.equal(
      await fs.readFile(path.join(rootPath, "workspace", "pkg", "request.md"), "utf8"),
      "request",
    );
    await assert.rejects(
      fs.stat(path.join(rootPath, "workspace", "pkg", "audit-1.md")),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    const status = await getStatus(port, token);
    const rows = status["workstreams"] as Array<Record<string, unknown>>;
    const row = rows.find((candidate) => candidate["id"] === "iso-start");
    assert.ok(row);
    const record = row["isolation"] as Record<string, unknown>;
    assert.equal(record["state"], "active");
    assert.equal(record["enforcement"], "strict");
    assert.equal(record["rootPath"], rootPath);
    assert.equal(row["workspace"], "/workspace");
    assert.equal(row["canonicalWorkspace"], record["workspacePath"]);
    assert.equal(Object.hasOwn(row, "claimToken"), false);
    assert.ok(workstreamClaimToken("iso-start"));
    const startedBody = started.body as { commandId: string };
    await waitFor(
      () => opened.length,
      (count) => count >= 1,
      "isolated launch browser open",
    );
    const openedUrl = opened.join("\n");
    assert.equal(opened.length, 1);
    assert.ok(
      openedUrl.includes(`clf=${encodeURIComponent(startedBody.commandId)}`),
      openedUrl,
    );

    const runStart = await scheduledRoute(
      "POST",
      "/run",
      new URLSearchParams(),
      async () => ({ id: task.id }),
    );
    assert.equal(runStart.status, 200, JSON.stringify(runStart.body));
    const run1 = (runStart.body as { run: { id: string } }).run;
    const active1 = await waitFor(
      () => getRun(run1.id),
      (value) => value?.isolation?.state === "active",
      "scheduled isolated materialization",
    );
    const settled1 = await waitFor(
      () => getRun(run1.id),
      (value) =>
        value !== null &&
        ["waiting", "sent", "rejected", "not_sent", "finished", "unresolved"].includes(
          value.status,
        ),
      "scheduled isolated drive settle",
    );
    assert.ok(active1?.isolation);
    const runRoot = active1.isolation!.rootPath;
    assert.notEqual(runRoot, rootPath);
    assert.equal(
      await fs.readFile(
        path.join(runRoot, "workspace", "pkg", "request.md"),
        "utf8",
      ),
      "request",
    );
    await assert.rejects(
      fs.stat(path.join(runRoot, "workspace", "pkg", "audit-1.md")),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    const liveStatus = (await getStatus(port, token))["workstreams"] as Array<
      Record<string, unknown>
    >;
    const liveRow = liveStatus.find(
      (candidate) => candidate["id"] === settled1!.workstream,
    );
    assert.ok(liveRow);
    assert.equal(
      (liveRow!["isolation"] as Record<string, unknown>)["rootPath"],
      runRoot,
    );
    const runView = await scheduledRoute(
      "GET",
      "/run",
      new URLSearchParams({ id: run1.id }),
      async () => null,
    );
    assert.equal(runView.status, 200);
    const viewText = JSON.stringify(runView.body);
    assert.ok(
      (runView.body as { run: { isolation: { rootPath: string } } }).run.isolation
        .rootPath === runRoot,
    );
    assert.ok(!viewText.includes(workstreamClaimToken("iso-start")!));
    const runEvidence = (await fs.readFile(evidenceFile(run1.id), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(
      runEvidence.some(
        (entry) =>
          entry["source"] === "isolation" &&
          entry["to"] === "active" &&
          typeof entry["stageMs"] === "number" &&
          typeof entry["at"] === "number",
      ),
    );

    await new Promise((resolve) => setTimeout(resolve, 5));
    const runStart2 = await scheduledRoute(
      "POST",
      "/run",
      new URLSearchParams(),
      async () => ({ id: task.id }),
    );
    assert.equal(runStart2.status, 200);
    const run2 = (runStart2.body as { run: { id: string } }).run;
    assert.notEqual(run2.id, run1.id);
    const active2 = await waitFor(
      () => getRun(run2.id),
      (value) => value?.isolation?.state === "active",
      "second scheduled isolated materialization",
    );
    assert.notEqual(active2?.isolation?.rootPath, runRoot);
    await waitFor(
      () => getRun(run2.id),
      (value) =>
        value !== null &&
        ["waiting", "sent", "rejected", "not_sent", "finished", "unresolved"].includes(
          value.status,
        ),
      "second scheduled isolated drive settle",
    );
  } finally {
    process.env.PATH = originalPath;
    if (originalDevtoolsPort === undefined) {
      delete process.env.CHROME_DEVTOOLS_PORT;
    } else {
      process.env.CHROME_DEVTOOLS_PORT = originalDevtoolsPort;
    }
    bridge?.setBrowserOpener(null);
    if (bridge) await bridge.stopBridge();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("lifecycle and cleanup", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-lifecycle-"));
  const tempB = await fs.mkdtemp(path.join(tmpdir(), "isolation-restart-"));
  process.env.CLF_BRIDGE_PORTS = "0";
  const originalDevtoolsPort = process.env.CHROME_DEVTOOLS_PORT;
  process.env.CHROME_DEVTOOLS_PORT = "1";
  let bridge: typeof import("../src/main/bridge.js") | null = null;
  let mcp: Awaited<ReturnType<typeof connectMcp>> | null = null;
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "source");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "request.md"), "request");
    const roots: Root[] = [{ name: "approved", path: approved }];
    await initTestProfile(temp, roots, true);
    bridge = await import("../src/main/bridge.js");
    let port = await bridge.startBridge();
    assert.ok(port !== null && port !== 0);
    let activePort = port;
    let token = (
      await fs.readFile(path.join(durableRoot(), "local-token"), "utf8")
    ).trim();
    bridge.setBrowserOpener(async () => "lifecycle-target");
    mcp = await connectMcp(roots);

    const onFinishStart = await postRoute(
      activePort,
      token,
      "/workstreams/start",
      {
        id: "iso-onfinish",
        context: "Finish isolated workstream.",
        isolation: {
          mode: "bwrap",
          readOnly: false,
          copy: [{ source: "/approved/source", dest: "pkg" }],
          cleanup: "on_finish",
        },
      },
    );
    assert.equal(onFinishStart.status, 202, JSON.stringify(onFinishStart.body));
    const onFinishRoot = path.join(isolatedRoot(), "iso-onfinish");
    const onFinishWorkspace = path.join(onFinishRoot, "workspace");
    assert.equal(
      await fs.readFile(path.join(onFinishWorkspace, "pkg", "request.md"), "utf8"),
      "request",
    );
    const onFinishToken = workstreamClaimToken("iso-onfinish");
    assert.ok(onFinishToken);
    const onFinishClaimReply = await mcp.callTool("workstream", {
      action: "continue",
      workstream: "iso-onfinish",
      claim_token: onFinishToken,
    });
    assert.equal(onFinishClaimReply.failed, false, onFinishClaimReply.text);
    const onFinishClaim = claimFromToolText(onFinishClaimReply.text);
    const inFlight = mcp.callTool("exec_command", {
      cmd: "sleep 0.5",
      workdir: "/workspace",
      shell: "/bin/sh",
      login: false,
      workstream_id: onFinishClaim,
      yield_time_ms: 2000,
    });
    await waitFor(
      () => runningToolCallsForWorkstream("iso-onfinish"),
      (count) => count > 0,
      "isolated in-flight tool call",
    );
    const busyDone = await mcp.callTool("workstream", {
      action: "done",
      workstream: "iso-onfinish",
      workstream_id: onFinishClaim,
    });
    assert.equal(busyDone.failed, true, busyDone.text);
    let status = await getStatus(activePort, token);
    let row = (status["workstreams"] as Array<Record<string, unknown>>).find(
      (candidate) => candidate["id"] === "iso-onfinish",
    );
    assert.ok(row);
    assert.equal(
      (row["isolation"] as Record<string, unknown>)["state"],
      "active",
    );
    await fs.stat(onFinishRoot);
    const inFlightResult = await inFlight;
    assert.equal(inFlightResult.failed, false, inFlightResult.text);
    assert.equal(typeof inFlightResult.result.structuredContent?.["exit_code"], "number");
    assert.equal(inFlightResult.result.structuredContent?.["exit_code"], 0);
    const finishDone = await mcp.callTool("workstream", {
      action: "done",
      workstream: "iso-onfinish",
      workstream_id: onFinishClaim,
    });
    assert.equal(finishDone.failed, false, finishDone.text);
    await assert.rejects(
      fs.stat(onFinishRoot),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    status = await getStatus(activePort, token);
    row = (status["workstreams"] as Array<Record<string, unknown>>).find(
      (candidate) => candidate["id"] === "iso-onfinish",
    );
    assert.ok(row);
    assert.equal(
      (row["isolation"] as Record<string, unknown>)["state"],
      "cleaned",
    );
    const onFinishEvidence = await readJsonLines(isolationEvidenceFile());
    assert.ok(
      onFinishEvidence.some(
        (entry) =>
          entry["workstream"] === "iso-onfinish" &&
          entry["from"] === "active" &&
          entry["to"] === "cleaned" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["reason"] === "claim_done" &&
          typeof entry["stageMs"] === "number" &&
          typeof entry["at"] === "number" &&
          entry["source"] === "isolation",
      ),
    );

    const retainStart = await postRoute(
      activePort,
      token,
      "/workstreams/start",
      {
        id: "iso-retain",
        context: "Retain isolated workstream.",
        isolation: {
          mode: "bwrap",
          readOnly: false,
          copy: [{ source: "/approved/source", dest: "pkg" }],
          cleanup: "retain",
        },
      },
    );
    assert.equal(retainStart.status, 202, JSON.stringify(retainStart.body));
    const retainRoot = path.join(isolatedRoot(), "iso-retain");
    const retainToken = workstreamClaimToken("iso-retain");
    assert.ok(retainToken);
    const retainClaimReply = await mcp.callTool("workstream", {
      action: "continue",
      workstream: "iso-retain",
      claim_token: retainToken,
    });
    assert.equal(retainClaimReply.failed, false, retainClaimReply.text);
    const retainClaim = claimFromToolText(retainClaimReply.text);
    const retainDone = await mcp.callTool("workstream", {
      action: "done",
      workstream: "iso-retain",
      workstream_id: retainClaim,
    });
    assert.equal(retainDone.failed, false, retainDone.text);
    await fs.stat(retainRoot);
    status = await getStatus(activePort, token);
    row = (status["workstreams"] as Array<Record<string, unknown>>).find(
      (candidate) => candidate["id"] === "iso-retain",
    );
    assert.ok(row);
    const retainedView = row["isolation"] as Record<string, unknown>;
    assert.equal(retainedView["state"], "retained");
    assert.equal(retainedView["rootPath"], retainRoot);
    assert.equal(row["canonicalWorkspace"], retainedView["workspacePath"]);
    assert.equal(Object.hasOwn(row, "claimToken"), false);
    const retainedEvidence = await readJsonLines(isolationEvidenceFile());
    assert.ok(
      retainedEvidence.some(
        (entry) =>
          entry["workstream"] === "iso-retain" &&
          entry["to"] === "retained" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["reason"] === "claim_done" &&
          entry["source"] === "isolation",
      ),
    );
    const cleanedByRoute = await postRoute(
      activePort,
      token,
      "/workstreams/cleanup-isolation",
      { id: "iso-retain" },
    );
    assert.equal(cleanedByRoute.status, 200);
    assert.deepEqual(cleanedByRoute.body, { cleaned: true, state: "cleaned" });
    await assert.rejects(
      fs.stat(retainRoot),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    status = await getStatus(activePort, token);
    row = (status["workstreams"] as Array<Record<string, unknown>>).find(
      (candidate) => candidate["id"] === "iso-retain",
    );
    assert.ok(row);
    assert.equal((row["isolation"] as Record<string, unknown>)["state"], "cleaned");
    const cleanupEvidence = await readJsonLines(isolationEvidenceFile());
    assert.ok(
      cleanupEvidence.some(
        (entry) =>
          entry["workstream"] === "iso-retain" &&
          entry["to"] === "cleaned" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["via"] === "cleanup-isolation" &&
          entry["source"] === "isolation",
      ),
    );
    const missingCleanup = await postRoute(
      activePort,
      token,
      "/workstreams/cleanup-isolation",
      { id: "iso-missing" },
    );
    assert.equal(missingCleanup.status, 404);
    assert.equal(missingCleanup.body["error"], "workstream_not_found");
    const activeCleanupStart = await postRoute(
      activePort,
      token,
      "/workstreams/start",
      {
        id: "iso-active-cleanup",
        context: "Active isolated workstream.",
        isolation: {
          mode: "bwrap",
          copy: [{ source: "/approved/source", dest: "pkg" }],
          cleanup: "retain",
        },
      },
    );
    assert.equal(activeCleanupStart.status, 202, JSON.stringify(activeCleanupStart.body));
    const activeCleanupRoot = path.join(isolatedRoot(), "iso-active-cleanup");
    const activeCleanupResponse = await postRoute(
      activePort,
      token,
      "/workstreams/cleanup-isolation",
      { id: "iso-active-cleanup" },
    );
    assert.equal(activeCleanupResponse.status, 409);
    assert.equal(activeCleanupResponse.body["error"], "workstream_active");
    await fs.stat(activeCleanupRoot);
    const paused = await postRoute(
      activePort,
      token,
      "/workstreams/pause",
      { id: "iso-active-cleanup" },
    );
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    assert.equal(paused.body["paused"], true);
    const retired = await postRoute(
      activePort,
      token,
      "/workstreams/retire",
      { id: "iso-active-cleanup" },
    );
    assert.equal(retired.status, 200, JSON.stringify(retired.body));
    assert.equal(retired.body["retired"], true);
    await assert.rejects(
      fs.stat(activeCleanupRoot),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    status = await getStatus(activePort, token);
    assert.equal(
      (status["workstreams"] as Array<Record<string, unknown>>).some(
        (candidate) => candidate["id"] === "iso-active-cleanup",
      ),
      false,
    );
    const deletedEvidence = await readJsonLines(isolationEvidenceFile());
    assert.ok(
      deletedEvidence.some(
        (entry) =>
          entry["workstream"] === "iso-active-cleanup" &&
          entry["to"] === "cleaned" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["reason"] === "workstream_deleted" &&
          entry["source"] === "isolation" &&
          typeof entry["at"] === "number" &&
          typeof entry["stageMs"] === "number",
      ),
    );

    const recoverStart = await postRoute(
      activePort,
      token,
      "/workstreams/start",
      {
        id: "iso-recover",
        context: "Recover isolated workstream.",
        isolation: {
          mode: "bwrap",
          readOnly: false,
          copy: [{ source: "/approved/source", dest: "pkg" }],
          cleanup: "on_finish",
        },
        autoAdvance: false,
      },
    );
    assert.equal(recoverStart.status, 202, JSON.stringify(recoverStart.body));
    const recoverRoot = path.join(isolatedRoot(), "iso-recover");
    const recoverWorkspace = path.join(recoverRoot, "workspace");
    const recoverToken = workstreamClaimToken("iso-recover");
    assert.ok(recoverToken);
    const recoverClaimReply = await mcp.callTool("workstream", {
      action: "continue",
      workstream: "iso-recover",
      claim_token: recoverToken,
    });
    assert.equal(recoverClaimReply.failed, false, recoverClaimReply.text);
    const beforeReplaceStatus = await getStatus(activePort, token);
    const beforeReplaceRow = (
      beforeReplaceStatus["workstreams"] as Array<Record<string, unknown>>
    ).find((candidate) => candidate["id"] === "iso-recover");
    assert.ok(beforeReplaceRow);
    const beforeReplaceIsolation = beforeReplaceRow["isolation"] as Record<
      string,
      unknown
    >;
    const beforeReplaceRoots = (await fs.readdir(isolatedRoot())).sort();
    const recoverStatBefore = await fs.stat(recoverRoot);
    const sentinelPath = path.join(
      recoverWorkspace,
      "pkg",
      "kept-before-replace.txt",
    );
    await fs.writeFile(sentinelPath, "kept\n");
    const replaced = await postRoute(
      activePort,
      token,
      "/workstreams/replace",
      {
        id: "iso-recover",
        requestId: "req-replace",
        workspace: "/workspace",
        expectedConversationId: beforeReplaceRow["conversationId"],
        expectedLastActivity: beforeReplaceRow["lastActivity"],
      },
    );
    assert.equal(replaced.status, 202, JSON.stringify(replaced.body));
    assert.equal(replaced.body["replacing"], true);
    assert.equal(replaced.body["id"], "iso-recover");
    assert.equal(replaced.body["requestId"], "req-replace");
    assert.equal(workstreamClaimToken("iso-recover"), recoverToken);
    assert.equal(await fs.readFile(sentinelPath, "utf8"), "kept\n");
    const recoverStatAfter = await fs.stat(recoverRoot);
    assert.equal(recoverStatAfter.ino, recoverStatBefore.ino);
    assert.equal(recoverStatAfter.birthtimeMs, recoverStatBefore.birthtimeMs);
    assert.deepEqual(
      (await fs.readdir(isolatedRoot())).sort(),
      beforeReplaceRoots,
    );
    status = await getStatus(activePort, token);
    row = (status["workstreams"] as Array<Record<string, unknown>>).find(
      (candidate) => candidate["id"] === "iso-recover",
    );
    assert.ok(row);
    const afterReplaceIsolation = row["isolation"] as Record<string, unknown>;
    assert.equal(afterReplaceIsolation["state"], "active");
    assert.equal(afterReplaceIsolation["enforcement"], "strict");
    assert.equal(afterReplaceIsolation["rootPath"], recoverRoot);
    assert.equal(
      afterReplaceIsolation["workspacePath"],
      beforeReplaceIsolation["workspacePath"],
    );
    assert.equal(
      afterReplaceIsolation["createdAt"],
      beforeReplaceIsolation["createdAt"],
    );
    assert.equal(
      afterReplaceIsolation["updatedAt"],
      beforeReplaceIsolation["updatedAt"],
    );
    assert.equal(row["workspace"], "/workspace");
    assert.equal(row["canonicalWorkspace"], afterReplaceIsolation["workspacePath"]);
    assert.equal(Object.hasOwn(row, "claimToken"), false);
    await fs.stat(path.join(recoverWorkspace, "pkg", "request.md"));
    const reclaimAfterReplace = await mcp.callTool("workstream", {
      action: "continue",
      workstream: "iso-recover",
      claim_token: recoverToken,
    });
    assert.equal(
      reclaimAfterReplace.failed,
      false,
      reclaimAfterReplace.text,
    );

    const allWorkstreamEvidence = await readJsonLines(isolationEvidenceFile());
    for (const entry of allWorkstreamEvidence) {
      assert.equal(entry["source"], "isolation");
      assert.equal(typeof entry["at"], "number");
      assert.equal(typeof entry["stageMs"], "number");
      assert.equal(typeof entry["workstream"], "string");
      assert.equal(typeof entry["facts"], "object");
    }
    await mcp.close();
    mcp = null;

    const onFinishTaskResponse = await postRoute(
      activePort,
      token,
      "/recurring-tasks/set",
      {
        title: "Isolated cleanup run",
        prompt: "Run.",
        target: "new_chat",
        onceAt: Date.now() + 3_600_000,
        power: "Extra High",
        isolation: {
          mode: "bwrap",
          copy: [{ source: "/approved/source", dest: "pkg" }],
          cleanup: "on_finish",
        },
      },
    );
    assert.equal(
      onFinishTaskResponse.status,
      200,
      JSON.stringify(onFinishTaskResponse.body),
    );
    const onFinishTask = (
      onFinishTaskResponse.body as { task: { id: string } }
    ).task;
    await assert.rejects(
      fs.stat(path.join(isolatedRoot(), onFinishTask.id)),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    const onFinishRunResponse = await postRoute(
      activePort,
      token,
      "/recurring-tasks/run",
      { id: onFinishTask.id },
    );
    assert.equal(
      onFinishRunResponse.status,
      200,
      JSON.stringify(onFinishRunResponse.body),
    );
    const onFinishRunId = (
      onFinishRunResponse.body as { run: { id: string } }
    ).run.id;
    const onFinishActiveRun = await waitFor(
      async () => (await getRunView(activePort, token, onFinishRunId)).run,
      (run) =>
        run["status"] === "waiting" &&
        (run["isolation"] as Record<string, unknown> | null)?.["state"] === "active",
      "scheduled on_finish run waiting",
    );
    const onFinishRunIsolation = onFinishActiveRun["isolation"] as Record<
      string,
      unknown
    >;
    const onFinishRunRoot = onFinishRunIsolation["rootPath"] as string;
    const onFinishRunWorkstream = onFinishActiveRun["workstream"] as string;
    assert.equal(
      await fs.readFile(
        path.join(onFinishRunRoot, "workspace", "pkg", "request.md"),
        "utf8",
      ),
      "request",
    );
    const onFinishRunActiveView = await getRunView(
      activePort,
      token,
      onFinishRunId,
    );
    assert.ok(
      onFinishRunActiveView.evidence.some(
        (entry) =>
          entry["source"] === "isolation" &&
          entry["run"] === onFinishRunId &&
          entry["to"] === "active" &&
          typeof entry["stageMs"] === "number" &&
          typeof entry["at"] === "number",
      ),
    );
    const onFinishTaskDeleted = await postRoute(
      activePort,
      token,
      "/recurring-tasks/delete",
      { id: onFinishTask.id },
    );
    assert.equal(onFinishTaskDeleted.status, 200);
    assert.equal(onFinishTaskDeleted.body["changed"], true);
    const onFinishTick = await postRoute(
      activePort,
      token,
      "/recurring-tasks/tick",
      { scheduledAt: Date.now() },
    );
    assert.equal(onFinishTick.status, 200, JSON.stringify(onFinishTick.body));
    const onFinishCleanedRun = await waitFor(
      async () => (await getRunView(activePort, token, onFinishRunId)).run,
      (run) =>
        run["status"] === "not_sent" &&
        (run["isolation"] as Record<string, unknown> | null)?.["state"] ===
          "cleaned",
      "scheduled on_finish cleanup",
    );
    assert.equal(
      (onFinishCleanedRun["isolation"] as Record<string, unknown>)["rootPath"],
      onFinishRunRoot,
    );
    await assert.rejects(
      fs.stat(onFinishRunRoot),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    status = await getStatus(activePort, token);
    assert.equal(
      (status["workstreams"] as Array<Record<string, unknown>>).some(
        (candidate) => candidate["id"] === onFinishRunWorkstream,
      ),
      false,
    );
    const onFinishRunFinalView = await getRunView(
      activePort,
      token,
      onFinishRunId,
    );
    assert.equal(
      (onFinishRunFinalView.run["isolation"] as Record<string, unknown>)["state"],
      "cleaned",
    );
    assert.ok(
      onFinishRunFinalView.evidence.some(
        (entry) =>
          entry["source"] === "isolation" &&
          entry["workstream"] === onFinishRunWorkstream &&
          entry["to"] === "cleaned" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["reason"] === "on_finish" &&
          typeof entry["stageMs"] === "number" &&
          typeof entry["at"] === "number",
      ),
    );

    const retainTaskResponse = await postRoute(
      activePort,
      token,
      "/recurring-tasks/set",
      {
        title: "Retained isolated run",
        prompt: "Run.",
        target: "new_chat",
        onceAt: Date.now() + 3_600_000,
        power: "Extra High",
        isolation: {
          mode: "bwrap",
          copy: [{ source: "/approved/source", dest: "pkg" }],
          cleanup: "retain",
        },
      },
    );
    assert.equal(retainTaskResponse.status, 200, JSON.stringify(retainTaskResponse.body));
    const retainTask = (retainTaskResponse.body as { task: { id: string } }).task;
    const retainRunResponse = await postRoute(
      activePort,
      token,
      "/recurring-tasks/run",
      { id: retainTask.id },
    );
    assert.equal(retainRunResponse.status, 200, JSON.stringify(retainRunResponse.body));
    const retainRunId = (retainRunResponse.body as { run: { id: string } }).run.id;
    const retainActiveRun = await waitFor(
      async () => (await getRunView(activePort, token, retainRunId)).run,
      (run) =>
        run["status"] === "waiting" &&
        (run["isolation"] as Record<string, unknown> | null)?.["state"] === "active",
      "scheduled retain run waiting",
    );
    const retainRunRoot = (
      retainActiveRun["isolation"] as Record<string, unknown>
    )["rootPath"] as string;
    const retainRunWorkstream = retainActiveRun["workstream"] as string;
    const retainTaskDeleted = await postRoute(
      activePort,
      token,
      "/recurring-tasks/delete",
      { id: retainTask.id },
    );
    assert.equal(retainTaskDeleted.status, 200);
    const retainTick = await postRoute(
      activePort,
      token,
      "/recurring-tasks/tick",
      { scheduledAt: Date.now() },
    );
    assert.equal(retainTick.status, 200, JSON.stringify(retainTick.body));
    await waitFor(
      async () => (await getRunView(activePort, token, retainRunId)).run,
      (run) =>
        run["status"] === "not_sent" &&
        (run["isolation"] as Record<string, unknown> | null)?.["state"] ===
          "retained",
      "scheduled retain run released",
    );
    await fs.stat(retainRunRoot);
    assert.equal(
      await fs.readFile(
        path.join(retainRunRoot, "workspace", "pkg", "request.md"),
        "utf8",
      ),
      "request",
    );
    const retainRunView = await getRunView(activePort, token, retainRunId);
    const retainRunIso = retainRunView.run["isolation"] as Record<string, unknown>;
    assert.equal(retainRunIso["state"], "retained");
    assert.equal(retainRunIso["rootPath"], retainRunRoot);
    status = await getStatus(activePort, token);
    row = (status["workstreams"] as Array<Record<string, unknown>>).find(
      (candidate) => candidate["id"] === retainRunWorkstream,
    );
    assert.ok(row);
    const retainRunRowIso = row["isolation"] as Record<string, unknown>;
    assert.equal(retainRunRowIso["state"], "retained");
    assert.equal(retainRunRowIso["rootPath"], retainRunRoot);
    assert.equal(row["canonicalWorkspace"], retainRunRowIso["workspacePath"]);
    assert.equal(Object.hasOwn(row, "claimToken"), false);
    const retainRunPaused = await postRoute(
      activePort,
      token,
      "/workstreams/pause",
      { id: retainRunWorkstream },
    );
    assert.equal(retainRunPaused.status, 200, JSON.stringify(retainRunPaused.body));
    const retainRunRetired = await postRoute(
      activePort,
      token,
      "/workstreams/retire",
      { id: retainRunWorkstream },
    );
    assert.equal(retainRunRetired.status, 200, JSON.stringify(retainRunRetired.body));
    await assert.rejects(
      fs.stat(retainRunRoot),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    const retainRunAfterDelete = await getRunView(
      activePort,
      token,
      retainRunId,
    );
    assert.equal(
      (retainRunAfterDelete.run["isolation"] as Record<string, unknown>)["state"],
      "cleaned",
    );
    assert.ok(
      retainRunAfterDelete.evidence.some(
        (entry) =>
          entry["source"] === "isolation" &&
          entry["workstream"] === retainRunWorkstream &&
          entry["to"] === "cleaned" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["reason"] ===
            "workstream_deleted" &&
          typeof entry["stageMs"] === "number" &&
          typeof entry["at"] === "number",
      ),
    );
    status = await getStatus(activePort, token);
    assert.equal(
      (status["workstreams"] as Array<Record<string, unknown>>).some(
        (candidate) => candidate["id"] === retainRunWorkstream,
      ),
      false,
    );

    const restartTaskResponse = await postRoute(
      activePort,
      token,
      "/recurring-tasks/set",
      {
        title: "Retained restart run",
        prompt: "Run.",
        target: "new_chat",
        onceAt: Date.now() + 3_600_000,
        power: "Extra High",
        isolation: {
          mode: "bwrap",
          copy: [{ source: "/approved/source", dest: "pkg" }],
          cleanup: "retain",
        },
      },
    );
    assert.equal(restartTaskResponse.status, 200, JSON.stringify(restartTaskResponse.body));
    const restartTask = (restartTaskResponse.body as { task: { id: string } }).task;
    const restartRunResponse = await postRoute(
      activePort,
      token,
      "/recurring-tasks/run",
      { id: restartTask.id },
    );
    assert.equal(restartRunResponse.status, 200, JSON.stringify(restartRunResponse.body));
    const restartRunId = (restartRunResponse.body as { run: { id: string } }).run.id;
    const restartActiveRun = await waitFor(
      async () => (await getRunView(activePort, token, restartRunId)).run,
      (run) =>
        run["status"] === "waiting" &&
        (run["isolation"] as Record<string, unknown> | null)?.["state"] === "active",
      "restart run waiting",
    );
    const restartRunRoot = (
      restartActiveRun["isolation"] as Record<string, unknown>
    )["rootPath"] as string;
    const restartRunWorkstream = restartActiveRun["workstream"] as string;
    const restartTaskDeleted = await postRoute(
      activePort,
      token,
      "/recurring-tasks/delete",
      { id: restartTask.id },
    );
    assert.equal(restartTaskDeleted.status, 200);
    const restartTick = await postRoute(
      activePort,
      token,
      "/recurring-tasks/tick",
      { scheduledAt: Date.now() },
    );
    assert.equal(restartTick.status, 200, JSON.stringify(restartTick.body));
    const restartRetainedRun = await waitFor(
      async () => (await getRunView(activePort, token, restartRunId)).run,
      (run) =>
        run["status"] === "not_sent" &&
        (run["isolation"] as Record<string, unknown> | null)?.["state"] ===
          "retained",
      "restart run retained",
    );
    const restartRetainedRoot = (
      restartRetainedRun["isolation"] as Record<string, unknown>
    )["rootPath"] as string;
    assert.equal(restartRetainedRoot, restartRunRoot);
    await fs.stat(path.join(restartRetainedRoot, "workspace", "pkg", "request.md"));

    await flushDurable();
    bridge.setBrowserOpener(null);
    await bridge.stopBridge();
    bridge = null;
    const stateA = path.join(temp, "state");
    const stateB = path.join(tempB, "state");
    await fs.cp(stateA, stateB, { recursive: true });
    for (const name of ["workstreams.json", "scheduled-runs.json"]) {
      const target = path.join(stateB, name);
      const raw = await fs.readFile(target, "utf8");
      await fs.writeFile(target, raw.split(stateA).join(stateB));
    }
    const orphan = path.join(stateB, "isolated-workspaces", "orphan-startup");
    await fs.mkdir(orphan, { recursive: true });
    await fs.writeFile(path.join(orphan, "stale.txt"), "stale");
    await initTestProfile(tempB, roots, true);
    bridge = await import("../src/main/bridge.js");
    port = await bridge.startBridge();
    assert.ok(port !== null && port !== 0);
    activePort = port;
    token = (
      await fs.readFile(path.join(durableRoot(), "local-token"), "utf8")
    ).trim();
    const restartRetainedRootB = restartRetainedRoot
      .split(stateA)
      .join(stateB);
    await assert.rejects(
      fs.stat(orphan),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    assert.equal(
      await fs.readFile(
        path.join(restartRetainedRootB, "workspace", "pkg", "request.md"),
        "utf8",
      ),
      "request",
    );
    const restartRunView = await getRunView(
      activePort,
      token,
      restartRunId,
    );
    const restartRunIso = restartRunView.run["isolation"] as Record<
      string,
      unknown
    >;
    assert.equal(restartRunIso["state"], "retained");
    assert.equal(restartRunIso["rootPath"], restartRetainedRootB);
    status = await getStatus(activePort, token);
    row = (status["workstreams"] as Array<Record<string, unknown>>).find(
      (candidate) => candidate["id"] === restartRunWorkstream,
    );
    assert.ok(row);
    const restartRowIso = row["isolation"] as Record<string, unknown>;
    assert.equal(restartRowIso["state"], "retained");
    assert.equal(restartRowIso["rootPath"], restartRetainedRootB);
    const reapEvidence = await readJsonLines(isolationEvidenceFile());
    assert.ok(
      reapEvidence.some(
        (entry) =>
          entry["cause"] === "startup_reap" &&
          entry["to"] === "cleaned" &&
          entry["workstream"] === "orphan-startup" &&
          entry["source"] === "isolation" &&
          typeof entry["at"] === "number" &&
          typeof entry["stageMs"] === "number" &&
          (entry["facts"] as Record<string, unknown>)["rootPath"] === orphan,
      ),
    );
  } finally {
    if (originalDevtoolsPort === undefined) {
      delete process.env.CHROME_DEVTOOLS_PORT;
    } else {
      process.env.CHROME_DEVTOOLS_PORT = originalDevtoolsPort;
    }
    if (mcp) await mcp.close();
    bridge?.setBrowserOpener(null);
    if (bridge) await bridge.stopBridge();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    await fs.rm(tempB, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});

test("control-plane coexistence", async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), "isolation-coexist-"));
  process.env.CLF_BRIDGE_PORTS = "0";
  let bridge: typeof import("../src/main/bridge.js") | null = null;
  try {
    const approved = path.join(temp, "approved");
    const copySource = path.join(approved, "copy-source");
    const interactiveDir = path.join(approved, "interactive");
    const ordinaryDir = path.join(approved, "ordinary");
    await fs.mkdir(copySource, { recursive: true });
    await fs.mkdir(interactiveDir, { recursive: true });
    await fs.mkdir(ordinaryDir, { recursive: true });
    await fs.writeFile(path.join(copySource, "request.md"), "request");
    const roots: Root[] = [{ name: "approved", path: approved }];
    await initTestProfile(temp, roots, false);
    bridge = await import("../src/main/bridge.js");
    const port = await bridge.startBridge();
    assert.ok(port !== null && port !== 0);
    const token = (
      await fs.readFile(path.join(durableRoot(), "local-token"), "utf8")
    ).trim();
    bridge.setBrowserOpener(async () => "coexist-target");

    const started = await startWorkstream(
      "interactive-ws",
      "/approved/interactive",
    );
    assert.equal(started.ok, true);

    const isolation = {
      mode: "bwrap",
      readOnly: true,
      copy: [{ source: "/approved/copy-source", dest: "pkg" }],
    };
    const refused = await postRoute(port, token, "/workstreams/start", {
      id: "iso-no-coop",
      context: "Needs cooperative mode",
      isolation,
    });
    assert.equal(refused.status, 409);
    assert.equal(refused.body["error"], "strict_admission_required");
    await assert.rejects(
      fs.stat(path.join(isolatedRoot(), "iso-no-coop")),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );

    const cooperative = await postRoute(port, token, "/workstreams/start", {
      id: "iso-coop",
      context: "Cooperative isolated",
      isolation: { ...isolation, allowCooperativeMode: true },
    });
    assert.equal(cooperative.status, 202, JSON.stringify(cooperative.body));
    {
      const status = await getStatus(port, token);
      const rows = status["workstreams"] as Array<Record<string, unknown>>;
      const row = rows.find((candidate) => candidate["id"] === "iso-coop");
      assert.ok(row);
      assert.equal(
        (row!["isolation"] as Record<string, unknown>)["enforcement"],
        "cooperative",
      );
      assert.equal(
        (row!["isolation"] as Record<string, unknown>)["state"],
        "active",
      );
    }

    await writeConfig(temp, roots, true);
    assert.equal(getConfig().requirePreProvisionedWorkstreams, true);

    const ordinary = await postRoute(port, token, "/workstreams/start", {
      id: "ordinary-strict",
      workspace: "/approved/ordinary",
      requestId: "req-ordinary",
      conversationId: null,
      autoAdvance: false,
      role: "worker",
      context: "Ordinary pre-provisioned workstream",
    });
    assert.equal(ordinary.status, 202, JSON.stringify(ordinary.body));

    const isolated = await postRoute(port, token, "/workstreams/start", {
      id: "iso-strict",
      context: "Isolated pre-provisioned workstream",
      isolation,
    });
    assert.equal(isolated.status, 202, JSON.stringify(isolated.body));

    const ordinaryToken = workstreamClaimToken("ordinary-strict");
    const isolatedToken = workstreamClaimToken("iso-strict");
    assert.ok(ordinaryToken && /^ct_[A-Za-z0-9_-]{43}$/.test(ordinaryToken));
    assert.ok(isolatedToken && /^ct_[A-Za-z0-9_-]{43}$/.test(isolatedToken));
    assert.notEqual(ordinaryToken, isolatedToken);

    const status = await getStatus(port, token);
    const rows = status["workstreams"] as Array<Record<string, unknown>>;
    const ordinaryRow = rows.find(
      (candidate) => candidate["id"] === "ordinary-strict",
    );
    const isolatedRow = rows.find(
      (candidate) => candidate["id"] === "iso-strict",
    );
    assert.ok(ordinaryRow);
    assert.ok(isolatedRow);
    assert.equal(Object.hasOwn(ordinaryRow!, "claimToken"), false);
    assert.equal(Object.hasOwn(isolatedRow!, "claimToken"), false);
    assert.notEqual(
      ordinaryRow!["canonicalWorkspace"],
      isolatedRow!["canonicalWorkspace"],
    );
    assert.equal(
      isolatedRow!["canonicalWorkspace"],
      (isolatedRow!["isolation"] as Record<string, unknown>)["workspacePath"],
    );

    const server = buildServer(
      { roots, caps: Object.fromEntries(CAPABILITIES.map((name) => [name, true])) as Capabilities, readOnly: false, sessionTools: false, agentTools: false },
      "core",
    );
    const [transport, client] = InMemoryTransport.createLinkedPair();
    const replies = new Map<number, (message: Record<string, unknown>) => void>();
    let seq = 0;
    client.onmessage = (message) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "id" in message &&
        typeof (message as { id?: unknown }).id === "number"
      ) {
        const id = (message as { id: number }).id;
        replies.get(id)?.(message as Record<string, unknown>);
        replies.delete(id);
      }
    };
    await server.connect(transport);
    await client.start();
    const rpc = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = ++seq;
        replies.set(id, resolve);
        void client.send({ jsonrpc: "2.0", id, method, params });
      });
    const toolText = (reply: Record<string, unknown>): string => {
      const result = (reply["result"] ?? {}) as {
        content?: Array<{ text?: string }>;
      };
      return (result.content ?? []).map((item) => item.text ?? "").join("\n");
    };
    const toolFailed = (reply: Record<string, unknown>): boolean =>
      ((reply["result"] ?? {}) as { isError?: boolean }).isError === true ||
      reply["error"] !== undefined;
    try {
      await rpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "isolation-coexist-test", version: "1" },
      });
      await client.send({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      const crossToken = await rpc("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "iso-strict",
          claim_token: ordinaryToken,
        },
      });
      assert.ok(toolFailed(crossToken));
      assert.ok(
        toolText(crossToken).startsWith("invalid_claim_token:"),
        toolText(crossToken),
      );
      const ordinaryClaim = await rpc("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "ordinary-strict",
          claim_token: ordinaryToken,
        },
      });
      assert.ok(!toolFailed(ordinaryClaim), JSON.stringify(ordinaryClaim));
      assert.equal(
        workstreamStatus().find((row) => row.id === "ordinary-strict")?.lock,
        claimFromToolText(toolText(ordinaryClaim)),
      );
      const isolatedClaim = await rpc("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "iso-strict",
          claim_token: isolatedToken,
        },
      });
      assert.ok(!toolFailed(isolatedClaim), JSON.stringify(isolatedClaim));
      assert.equal(
        workstreamStatus().find((row) => row.id === "iso-strict")?.lock,
        claimFromToolText(toolText(isolatedClaim)),
      );
    } finally {
      await client.close();
      await transport.close();
    }
  } finally {
    bridge?.setBrowserOpener(null);
    if (bridge) await bridge.stopBridge();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});
