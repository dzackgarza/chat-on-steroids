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
} from "../src/main/isolation.js";
import type { Root } from "../src/shared/types.js";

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
