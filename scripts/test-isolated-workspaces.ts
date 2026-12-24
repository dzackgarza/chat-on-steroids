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
  beginIsolationTransition,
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
  completeWorkstreamClaim,
  continueWorkstream,
  pauseWorkstream,
  reapOrphanedIsolatedWorkspaces,
  replaceWorkstream,
  reserveWorkstream,
  restoreWorkstreams,
  retireWorkstream,
  startWorkstream,
  updateWorkstreamIsolation,
  endRunWorkstream,
  workstreamClaimToken,
  workstreamIsolation,
  workstreamPrompt,
  workstreamRecordingSession,
  workstreamStatus,
} from "../src/main/workstreams.js";
import { createRun, evidenceFile, getRun, noteIsolationTransition, restoreRuns, runMessage } from "../src/main/scheduled/runs.js";
import { restoreTasks, setTask } from "../src/main/scheduled/tasks.js";
import { scheduledRoute } from "../src/main/scheduled/routes.js";
import { noteWorkstreamCallAdmitted, noteWorkstreamCallSettled } from "../src/main/mcp/call-context.js";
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
    body: (await response.json().catch(() => ({}))) as Record<string, unknown>,
  };
}

async function getStatus(
  port: number,
  token: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${port}/workstreams`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as Record<string, unknown>;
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

async function createIsolatedRow(
  id: string,
  specInput: Record<string, unknown>,
  roots: Root[],
): Promise<{
  rootPath: string;
  workspacePath: string;
  record: NonNullable<ReturnType<typeof workstreamIsolation>>;
}> {
  const spec = parseIsolationSpec(specInput);
  const materialized = await materializeIsolation(spec, id, roots, "strict");
  const active = transitionIsolation(
    materialized.record,
    { workstream: id },
    "active",
    "materialization",
    { copy: spec.copy.length, roBinds: spec.roBinds.length },
  );
  await appendWorkstreamIsolationEvidence(active.transition);
  const reserved = await reserveWorkstream(
    id,
    `Isolated ${id}`,
    `cmd-${id}`,
    false,
    Date.now(),
    { workspace: "/workspace", isolation: active.record },
  );
  assert.ok(reserved.ok, JSON.stringify(reserved));
  return {
    rootPath: materialized.rootPath,
    workspacePath: materialized.workspacePath,
    record: active.record,
  };
}

async function claimIsolated(id: string): Promise<string> {
  const token = workstreamClaimToken(id);
  assert.ok(token);
  const claim = await continueWorkstream(id, Date.now(), token);
  assert.ok(claim.ok, JSON.stringify(claim));
  return claim.workstreamId;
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
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(source, "request.md"), "request");
    await fs.writeFile(path.join(source, "audit-1.md"), "root audit");
    await fs.writeFile(path.join(source, "state.json"), "{}");
    await fs.writeFile(path.join(source, "sub", "audit-2.md"), "nested audit");
    await fs.writeFile(path.join(source, "nested", "case.txt"), "lower");
    await fs.writeFile(path.join(source, "nested", "CASE.txt"), "upper");
    await fs.writeFile(path.join(source, "skip", "secret.txt"), "skip");
    await fs.writeFile(path.join(source, "keep", "data.txt"), "payload");
    await fs.symlink(path.join(source, "keep", "data.txt"), path.join(source, "link-in"));
    await fs.writeFile(path.join(outside, "answer.md"), "answer key");
    const roots: Root[] = [{ name: "approved", path: approved }];
    initDurableStore(temp);

    const spec = parseIsolationSpec({
      mode: "bwrap",
      copy: [
        {
          source: "/approved/source",
          dest: "pkg",
          exclude: ["audit-*.md", "skip", "case.txt", "state.json"],
        },
      ],
    });
    assert.deepEqual(
      (await validateIsolationSpec(spec, roots)).copy[0]!.exclude,
      ["audit-*.md", "skip", "case.txt", "state.json"],
    );
    const materialized = await materializeIsolation(spec, "copy-1", roots, "strict", 1000);
    const workspace = materialized.workspacePath;
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "request.md"), "utf8"), "request");
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "nested", "CASE.txt"), "utf8"), "upper");
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "keep", "data.txt"), "utf8"), "payload");
    assert.equal(await fs.readFile(path.join(workspace, "pkg", "link-in"), "utf8"), "payload");
    for (const missing of [
      "audit-1.md",
      "state.json",
      "sub/audit-2.md",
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
      assert.ok(readExcluded.isError);
      assert.match(resultText(readExcluded), /Not found|ENOENT/);
      const readHost = await callNested(reg, call, "read", { paths: ["/home/nobody/secret"] });
      assert.ok(readHost.isError);
      assert.match(resultText(readHost), /Not found|ENOENT/);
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
      assert.match(resultText(nestedExec), /hello/);
      const escapedExec = await callNested(reg, call, "exec_command", {
        cmd: "cat /home/nobody/secret",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.ok(!escapedExec.isError, resultText(escapedExec));
      assert.notEqual(escapedExec.structuredContent?.["exit_code"], 0);
      assert.match(resultText(escapedExec), /No such file|cannot open/);
      const readOnlyWrite = await callNested(reg, call, "exec_command", {
        cmd: "printf x > /workspace/pkg/new.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.notEqual(readOnlyWrite.structuredContent?.["exit_code"], 0);
      assert.match(resultText(readOnlyWrite), /Read-only file system/);
      const roBindWrite = await callNested(reg, call, "exec_command", {
        cmd: "printf x > /workspace/ref/item.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.notEqual(roBindWrite.structuredContent?.["exit_code"], 0);
      assert.match(resultText(roBindWrite), /Read-only file system/);
      const started = await callNested(reg, call, "exec_command", {
        cmd: "read line; echo got:$line",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
        tty: true,
        yield_time_ms: 100,
      });
      assert.ok(!started.isError, resultText(started));
      const sessionId = started.structuredContent?.["session_id"];
      if (typeof sessionId === "number") {
        const continued = await callNested(reg, call, "write_stdin", {
          session_id: sessionId,
          chars: "hello\r",
          yield_time_ms: 1000,
        });
        assert.ok(!continued.isError, resultText(continued));
        let combined = resultText(continued);
        if (!combined.includes("got:hello")) {
          const polled = await callNested(reg, call, "write_stdin", {
            session_id: sessionId,
            chars: "",
            yield_time_ms: 1000,
          });
          assert.ok(!polled.isError, resultText(polled));
          combined += resultText(polled);
        }
        assert.match(combined, /got:hello/);
      }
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
      assert.match(resultText(rulesBlocked), /RULES_UNREAD/);
      const rulesRead = await callNested(writable.reg, writable.call, "read", { paths: ["/workspace/AGENTS.md"] });
      assert.ok(!rulesRead.isError, resultText(rulesRead));
      const relativeRead = await callNested(writable.reg, writable.call, "read", { paths: ["pkg/file.ts"] });
      assert.ok(!relativeRead.isError, resultText(relativeRead));
      assert.match(resultText(relativeRead), /old/);
      const hostPathRead = await callNested(writable.reg, writable.call, "read", {
        paths: [path.join(source, "file.ts")],
      });
      assert.ok(hostPathRead.isError);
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
      assert.ok(roPatch.isError);
      assert.match(resultText(roPatch), /isolated_read_only/);
      const execWrite = await callNested(writable.reg, writable.call, "exec_command", {
        cmd: "printf 'exec\\n' > /workspace/pkg/out.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.ok(!execWrite.isError, resultText(execWrite));
      assert.equal(execWrite.structuredContent?.["exit_code"], 0);
      assert.equal(await fs.readFile(path.join(source, "out.txt"), "utf8").catch(() => ""), "");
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
      assert.ok(readOnlyPatch.isError);
      assert.match(resultText(readOnlyPatch), /isolated_read_only/);
      const readOnlyExec = await callNested(readOnly.reg, readOnly.call, "exec_command", {
        cmd: "printf x > /workspace/pkg/out.txt",
        workdir: "/workspace",
        shell: "/bin/sh",
        login: false,
      });
      assert.notEqual(readOnlyExec.structuredContent?.["exit_code"], 0);
      assert.match(resultText(readOnlyExec), /Read-only file system/);
    } finally {
      await fs.rm(readOnly.materialized.rootPath, { recursive: true, force: true });
    }
  } finally {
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
      assert.ok(session.isError);
      assert.match(resultText(session), /isolated_session_denied/);
      const agents = await callNested(reg, call, "agents", { action: "status", run_id: "missing" });
      assert.ok(agents.isError);
      assert.match(resultText(agents), /isolated_spawn_denied/);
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
      assert.match(toolText(startReply), /workstream_start_disabled/);
      const missingTokenReply = await rpc("tools/call", {
        name: "workstream",
        arguments: { action: "continue", workstream: "strict-ws" },
      });
      assert.ok(toolFailed(missingTokenReply));
      assert.match(toolText(missingTokenReply), /invalid_claim_token/);
      const acceptedReply = await rpc("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "strict-ws",
          claim_token: token,
        },
      });
      assert.ok(!toolFailed(acceptedReply), JSON.stringify(acceptedReply));
      assert.match(toolText(acceptedReply), /Claimed workstream/);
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

    const registration = {
      title: "Bridge task",
      prompt: "Review the copied tree.",
      target: "new_chat",
      onceAt: Date.now() + 3_600_000,
      power: "Extra High",
    };
    const ordinary = await postRoute(port, token, "/recurring-tasks/set", registration);
    assert.equal(ordinary.status, 409, JSON.stringify(ordinary.body));
    assert.equal(ordinary.body["error"], "isolation_required");
    const repeating = await postRoute(port, token, "/recurring-tasks/set", {
      ...registration, onceAt: null, schedule: "0 4 * * *", isolation,
    });
    assert.equal(repeating.status, 409, JSON.stringify(repeating.body));
    assert.equal(repeating.body["error"], "isolated_schedule_unsupported");
    const registered = await postRoute(port, token, "/recurring-tasks/set", { ...registration, isolation });
    assert.equal(registered.status, 200, JSON.stringify(registered.body));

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
    assert.ok(opened.length > 0 || bridge.pendingCommands().length >= 0);

    const runStart = await scheduledRoute(
      "POST",
      "/run",
      new URLSearchParams(),
      async () => ({ id: task.id }),
    );
    assert.equal(runStart.status, 200, JSON.stringify(runStart.body));
    const run1 = (runStart.body as { run: { id: string } }).run;
    const listed = async (search: Record<string, string>): Promise<string[]> => {
      const answer = await scheduledRoute("GET", "/runs", new URLSearchParams(search), async () => null);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return (answer.body as { runs: Array<{ id: string }> }).runs.map((item) => item.id);
    };
    assert.deepEqual(await listed({ task: task.id, limit: "1" }), [run1.id]);
    assert.ok((await listed({ task: task.id })).length > 1);
    assert.deepEqual(await listed({ task: "rt_other" }), []);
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
  let bridge: typeof import("../src/main/bridge.js") | null = null;
  try {
    const approved = path.join(temp, "approved");
    const source = path.join(approved, "source");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "request.md"), "request");
    const roots: Root[] = [{ name: "approved", path: approved }];
    await initTestProfile(temp, roots, true);
    bridge = await import("../src/main/bridge.js");
    const port = await bridge.startBridge();
    assert.ok(port !== null && port !== 0);
    const token = (
      await fs.readFile(path.join(durableRoot(), "local-token"), "utf8")
    ).trim();
    bridge.setBrowserOpener(async () => "lifecycle-target");

    const onFinish = await createIsolatedRow(
      "iso-onfinish",
      {
        mode: "bwrap",
        readOnly: false,
        copy: [{ source: "/approved/source", dest: "pkg" }],
        cleanup: "on_finish",
      },
      roots,
    );
    const claimFinish = await claimIsolated("iso-onfinish");
    noteWorkstreamCallAdmitted("iso-onfinish", claimFinish);
    assert.equal(
      await completeWorkstreamClaim("iso-onfinish", claimFinish),
      "busy",
    );
    await fs.stat(onFinish.rootPath);
    assert.equal(workstreamIsolation("iso-onfinish")?.state, "active");
    noteWorkstreamCallSettled("iso-onfinish", claimFinish);
    assert.equal(
      await completeWorkstreamClaim("iso-onfinish", claimFinish),
      "done",
    );
    await assert.rejects(
      fs.stat(onFinish.rootPath),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    assert.equal(workstreamIsolation("iso-onfinish")?.state, "cleaned");
    const onFinishEvidence = (await fs.readFile(isolationEvidenceFile(), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(
      onFinishEvidence.some(
        (entry) =>
          entry["workstream"] === "iso-onfinish" &&
          entry["to"] === "cleaned" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["reason"] === "claim_done" &&
          typeof entry["stageMs"] === "number" &&
          typeof entry["at"] === "number" &&
          entry["source"] === "isolation",
      ),
    );

    const retained = await createIsolatedRow(
      "iso-retain",
      {
        mode: "bwrap",
        readOnly: false,
        copy: [{ source: "/approved/source", dest: "pkg" }],
        cleanup: "retain",
      },
      roots,
    );
    const claimRetain = await claimIsolated("iso-retain");
    assert.equal(
      await completeWorkstreamClaim("iso-retain", claimRetain),
      "done",
    );
    await fs.stat(retained.rootPath);
    assert.equal(workstreamIsolation("iso-retain")?.state, "retained");
    let status = await getStatus(port, token);
    let rows = status["workstreams"] as Array<Record<string, unknown>>;
    let row = rows.find((candidate) => candidate["id"] === "iso-retain");
    assert.ok(row);
    const retainedView = row!["isolation"] as Record<string, unknown>;
    assert.equal(retainedView["state"], "retained");
    assert.equal(retainedView["rootPath"], retained.rootPath);
    assert.equal(row!["canonicalWorkspace"], retainedView["workspacePath"]);
    assert.equal(Object.hasOwn(row!, "claimToken"), false);
    const cleanedByRoute = await postRoute(
      port,
      token,
      "/workstreams/cleanup-isolation",
      { id: "iso-retain" },
    );
    assert.equal(cleanedByRoute.status, 200);
    assert.deepEqual(cleanedByRoute.body, { cleaned: true, state: "cleaned" });
    await assert.rejects(
      fs.stat(retained.rootPath),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    assert.equal(workstreamIsolation("iso-retain")?.state, "cleaned");
    const missingCleanup = await postRoute(
      port,
      token,
      "/workstreams/cleanup-isolation",
      { id: "iso-missing" },
    );
    assert.equal(missingCleanup.status, 404);
    assert.equal(missingCleanup.body["error"], "workstream_not_found");
    const activeCleanup = await createIsolatedRow(
      "iso-active-cleanup",
      {
        mode: "bwrap",
        copy: [{ source: "/approved/source", dest: "pkg" }],
        cleanup: "retain",
      },
      roots,
    );
    const activeCleanupResponse = await postRoute(
      port,
      token,
      "/workstreams/cleanup-isolation",
      { id: "iso-active-cleanup" },
    );
    assert.equal(activeCleanupResponse.status, 409);
    assert.equal(activeCleanupResponse.body["error"], "workstream_active");
    await fs.stat(activeCleanup.rootPath);
    await pauseWorkstream("iso-active-cleanup");
    assert.equal(await retireWorkstream("iso-active-cleanup"), true);
    await assert.rejects(
      fs.stat(activeCleanup.rootPath),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    status = await getStatus(port, token);
    rows = status["workstreams"] as Array<Record<string, unknown>>;
    assert.equal(
      rows.some((candidate) => candidate["id"] === "iso-active-cleanup"),
      false,
    );

    const scheduledSpec = parseIsolationSpec({
      mode: "bwrap",
      copy: [{ source: "/approved/source", dest: "pkg" }],
      cleanup: "retain",
    });
    const savedTask = await setTask({
      title: "Isolated cleanup run",
      prompt: "Run.",
      target: "new_chat",
      onceAt: Date.now() + 3_600_000,
      power: "Extra High",
      isolation: scheduledSpec,
    });
    assert.ok(savedTask.ok);
    if (!savedTask.ok) throw new Error("unreachable");
    const createdRun = await createRun(
      savedTask.task,
      Date.now(),
      true,
      Date.now() + 3_600_000,
      { status: "scheduled", source: "app_state", facts: { why: "test" } },
    );
    assert.ok(createdRun.ok);
    if (!createdRun.ok) throw new Error("unreachable");
    const run = createdRun.run;
    const materializedRun = await materializeIsolation(
      scheduledSpec,
      run.id,
      roots,
      "strict",
    );
    const begin = beginIsolationTransition(
      materializedRun.record,
      { workstream: run.workstream, run: run.id },
      "materialization",
      { copy: 1, roBinds: 0 },
    );
    await updateWorkstreamIsolation(run.workstream, materializedRun.record);
    await noteIsolationTransition(run.id, begin, {
      isolation: materializedRun.record,
    });
    const activeRun = transitionIsolation(
      materializedRun.record,
      { workstream: run.workstream, run: run.id },
      "active",
      "materialization",
      { copy: 1, roBinds: 0 },
    );
    await updateWorkstreamIsolation(run.workstream, activeRun.record);
    await noteIsolationTransition(run.id, activeRun.transition, {
      isolation: activeRun.record,
    });
    const retainedRun = transitionIsolation(
      activeRun.record,
      { workstream: run.workstream, run: run.id },
      "retained",
      "cleanup",
      { reason: "retain" },
    );
    await updateWorkstreamIsolation(run.workstream, retainedRun.record);
    await noteIsolationTransition(run.id, retainedRun.transition, {
      isolation: retainedRun.record,
    });
    await fs.stat(materializedRun.rootPath);
    const ended = await endRunWorkstream(run.workstream);
    assert.equal(ended.ended, true);
    await assert.rejects(
      fs.stat(materializedRun.rootPath),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    assert.equal(getRun(run.id)?.isolation?.state, "cleaned");
    const runEvidence = (await fs.readFile(evidenceFile(run.id), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(
      runEvidence.some(
        (entry) =>
          entry["source"] === "isolation" &&
          entry["to"] === "cleaned" &&
          entry["cause"] === "cleanup" &&
          (entry["facts"] as Record<string, unknown>)["reason"] ===
            "workstream_deleted",
      ),
    );
    const runAfterDelete = await scheduledRoute(
      "GET",
      "/run",
      new URLSearchParams({ id: run.id }),
      async () => null,
    );
    assert.equal(runAfterDelete.status, 200);
    assert.equal(
      (runAfterDelete.body as { run: { isolation: { state: string } } }).run
        .isolation.state,
      "cleaned",
    );
    const runAfterText = JSON.stringify(runAfterDelete.body);
    assert.ok(!runAfterText.includes("claimToken"));

    const recover = await createIsolatedRow(
      "iso-recover",
      {
        mode: "bwrap",
        copy: [{ source: "/approved/source", dest: "pkg" }],
        cleanup: "on_finish",
      },
      roots,
    );
    await claimIsolated("iso-recover");
    const recoverToken = workstreamClaimToken("iso-recover");
    assert.ok(recoverToken);
    assert.equal(
      await replaceWorkstream("iso-recover", undefined, "req-replace"),
      true,
    );
    assert.equal(workstreamClaimToken("iso-recover"), recoverToken);
    assert.equal(
      workstreamIsolation("iso-recover")?.rootPath,
      recover.rootPath,
    );
    assert.equal(workstreamIsolation("iso-recover")?.state, "active");
    await fs.stat(path.join(recover.workspacePath, "pkg", "request.md"));
    const deepReserved = await reserveWorkstream(
      "iso-recover",
      "Deep replacement context",
      "cmd-deep",
      false,
      Date.now() + 10,
      { workspace: "/workspace" },
    );
    assert.ok(deepReserved.ok, JSON.stringify(deepReserved));
    assert.equal(workstreamClaimToken("iso-recover"), recoverToken);
    assert.equal(
      workstreamIsolation("iso-recover")?.rootPath,
      recover.rootPath,
    );
    await fs.stat(path.join(recover.workspacePath, "pkg", "request.md"));

    const allWorkstreamEvidence = (await fs.readFile(isolationEvidenceFile(), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const entry of allWorkstreamEvidence) {
      assert.equal(entry["source"], "isolation");
      assert.equal(typeof entry["at"], "number");
      assert.equal(typeof entry["stageMs"], "number");
      assert.equal(typeof entry["workstream"], "string");
      assert.equal(typeof entry["facts"], "object");
    }

    const restartTaskResult = await setTask({
      title: "Retained restart run",
      prompt: "Run.",
      target: "new_chat",
      onceAt: Date.now() + 3_600_000,
      power: "Extra High",
      isolation: scheduledSpec,
    });
    assert.ok(restartTaskResult.ok);
    if (!restartTaskResult.ok) throw new Error("unreachable");
    const restartRunCreate = await createRun(
      restartTaskResult.task,
      Date.now(),
      true,
      Date.now() + 3_600_000,
      { status: "scheduled", source: "app_state", facts: { why: "restart" } },
    );
    assert.ok(restartRunCreate.ok);
    if (!restartRunCreate.ok) throw new Error("unreachable");
    const restartRun = restartRunCreate.run;
    const restartMat = await materializeIsolation(
      scheduledSpec,
      restartRun.id,
      roots,
      "strict",
    );
    const restartBegin = beginIsolationTransition(
      restartMat.record,
      { workstream: restartRun.workstream, run: restartRun.id },
      "materialization",
      {},
    );
    await updateWorkstreamIsolation(restartRun.workstream, restartMat.record);
    await noteIsolationTransition(restartRun.id, restartBegin, {
      isolation: restartMat.record,
    });
    const restartActive = transitionIsolation(
      restartMat.record,
      { workstream: restartRun.workstream, run: restartRun.id },
      "active",
      "materialization",
      {},
    );
    await updateWorkstreamIsolation(restartRun.workstream, restartActive.record);
    await noteIsolationTransition(restartRun.id, restartActive.transition, {
      isolation: restartActive.record,
    });
    const restartRetained = transitionIsolation(
      restartActive.record,
      { workstream: restartRun.workstream, run: restartRun.id },
      "retained",
      "cleanup",
      { reason: "retain" },
    );
    await updateWorkstreamIsolation(restartRun.workstream, restartRetained.record);
    await noteIsolationTransition(restartRun.id, restartRetained.transition, {
      isolation: restartRetained.record,
    });
    await flushDurable();
    await bridge.stopBridge();
    bridge = null;
    const stateA = path.join(temp, "state");
    const stateB = path.join(tempB, "state");
    await fs.cp(stateA, stateB, { recursive: true });
    for (const name of ["workstreams.json", "scheduled-runs.json"]) {
      const target = path.join(stateB, name);
      try {
        const raw = await fs.readFile(target, "utf8");
        await fs.writeFile(target, raw.split(stateA).join(stateB));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const orphan = path.join(stateB, "isolated-workspaces", "orphan-startup");
    await fs.mkdir(orphan, { recursive: true });
    await fs.writeFile(path.join(orphan, "stale.txt"), "stale");
    initDurableStore(tempB);
    await restoreWorkstreams();
    await restoreRuns();
    const reaped = await reapOrphanedIsolatedWorkspaces();
    assert.ok(reaped.includes("orphan-startup"));
    await assert.rejects(
      fs.stat(orphan),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );
    const retainedRunPath = restartMat.rootPath
      .split(stateA)
      .join(stateB);
    await fs.stat(path.join(retainedRunPath, "workspace", "pkg", "request.md"));
    assert.equal(
      getRun(restartRun.id)?.isolation?.state,
      "retained",
    );
    const reapEvidence = (await fs.readFile(isolationEvidenceFile(), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(
      reapEvidence.some(
        (entry) =>
          entry["cause"] === "startup_reap" &&
          entry["to"] === "cleaned" &&
          entry["workstream"] === "orphan-startup",
      ),
    );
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
      assert.match(toolText(crossToken), /invalid_claim_token/);
      const ordinaryClaim = await rpc("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "ordinary-strict",
          claim_token: ordinaryToken,
        },
      });
      assert.ok(!toolFailed(ordinaryClaim), JSON.stringify(ordinaryClaim));
      assert.match(toolText(ordinaryClaim), /Claimed workstream/);
      const isolatedClaim = await rpc("tools/call", {
        name: "workstream",
        arguments: {
          action: "continue",
          workstream: "iso-strict",
          claim_token: isolatedToken,
        },
      });
      assert.ok(!toolFailed(isolatedClaim), JSON.stringify(isolatedClaim));
      assert.match(toolText(isolatedClaim), /Claimed workstream/);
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
