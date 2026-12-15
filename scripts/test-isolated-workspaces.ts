import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/main/config.js";
import { initDurableStore } from "../src/main/durable.js";
import {
  appendWorkstreamIsolationEvidence,
  assertWorkspaceIsolationExclusive,
  buildBwrapArgs,
  createIsolationRecord,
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
import { reserveWorkstream, continueWorkstream, restoreWorkstreams } from "../src/main/workstreams.js";
import { restoreRuns } from "../src/main/scheduled/runs.js";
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
