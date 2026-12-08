import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const machines = path.join(root, "specs/005-workstream-completion-release/machines");
const jar = path.join(homedir(), ".cache/tla2tools/tla2tools-1.7.4.jar");
const digest = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
if (!existsSync(jar)) {
  const response = await fetch("https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar");
  assert.ok(response.ok, "TLC download failed");
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), digest);
  mkdirSync(path.dirname(jar), { recursive: true });
  writeFileSync(jar, bytes);
}
assert.equal(createHash("sha256").update(readFileSync(jar)).digest("hex"), digest);
const temp = mkdtempSync(path.join(tmpdir(), "claim-machine-"));
try {
  function tlc(config, tag, module = "ClaimAuthority") {
    const run = spawnSync("java", ["-Xmx256m", "-cp", jar, "tlc2.TLC", "-workers", "1", "-seed", "0", "-fp", "0",
      "-metadir", path.join(temp, tag), "-config", config, module + ".tla"],
    { cwd: machines, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
    if (run.status !== 0 || run.error) {
      process.stderr.write(run.stdout ?? "");
      process.stderr.write(run.stderr ?? "");
      throw run.error ?? new Error("TLC failed: " + run.status);
    }
    rmSync(path.join(temp, tag), { recursive: true, force: true });
    return run.stdout;
  }
  const proof = tlc("ClaimAuthority.cfg", "check");
  process.stdout.write(proof);
  const exportConfig = path.join(temp, "export.cfg");
  writeFileSync(exportConfig, "INIT ExportInit\nNEXT ExportNext\nCHECK_DEADLOCK FALSE\n");
  const output = tlc(exportConfig, "export");
  const records = [];
  for (const match of output.matchAll(/<<\s*"CLAIM_[A-Z_]+"/g)) {
    const start = match.index;
    let depth = 0;
    for (let i = start; i < output.length - 1; i++) {
      const pair = output.slice(i, i + 2);
      if (pair === "<<") { depth++; i++; }
      else if (pair === ">>") {
        depth--; i++;
        if (depth === 0) {
          records.push(JSON.parse(output.slice(start, i + 1).replaceAll("<<", "[").replaceAll(">>", "]")));
          break;
        }
      }
    }
  }
  const get = name => {
    const found = records.find(record => record[0] === name);
    assert.ok(found, "Missing " + name);
    return found[1];
  };
  const indexed = new Map();
  for (const [kind, index, rule] of records) if (kind === "CLAIM_RULE") {
    if (indexed.has(index)) assert.deepEqual(indexed.get(index), rule);
    indexed.set(index, rule);
  }
  const rules = [...indexed].sort((a, b) => a[0] - b[0]);
  assert.equal(rules.length, get("CLAIM_RULE_COUNT"));
  rules.forEach(([index], i) => assert.equal(index, i + 1));
  const format = (name, value) => "export const " + name + " = " + JSON.stringify(value) + " as const;\n";
  const generated = format("phases", get("CLAIM_PHASES"))
    + format("identities", get("CLAIM_IDENTITIES"))
    + format("phaseEvents", get("CLAIM_PHASE_EVENTS"))
    + "export const rules = [\n" + rules.map(([, rule]) => "  " + JSON.stringify(rule) + ",").join("\n") + "\n] as const;\n";
  const target = path.join(root, "src/main/claim-machine.generated.ts");
  if (process.argv.includes("--write")) writeFileSync(target, generated);
  else assert.equal(readFileSync(target, "utf8"), generated, "Runtime machine differs from the checked model; run with --write");
  const { decideClaim } = await import("../src/main/claim-machine.ts");
  const cases = new Set();
  for (const [tag, kind, phase, released, identity, busy, capacity, idle, completion, pending,
    result, nextPhase, nextReleased, rotate] of records) {
    if (tag !== "CLAIM_CASE") continue;
    const state = { phase, claimReleased: released === "yes" };
    const event = { kind };
    if (kind === "admit" || kind === "done") event.identity = identity;
    if (["admit", "continue", "handoff", "done", "release"].includes(kind)) event.busy = busy === "yes";
    if (kind === "continue") event.capacity = capacity === "yes";
    if (kind === "continue" || kind === "handoff") event.idle = idle === "yes";
    if (kind === "done") event.completion = completion === "yes";
    if (kind === "admit" || kind === "done") event.pending = pending === "yes";
    assert.deepEqual(decideClaim(state, event), {
      result, state: { phase: nextPhase, claimReleased: nextReleased === "yes" }, rotate: rotate === "yes",
    }, JSON.stringify({ state, event }));
    cases.add(JSON.stringify({ state, event }));
  }
  assert.equal(cases.size, get("CLAIM_CASE_COUNT"), "Incomplete model/runtime comparison");
  console.log("Verified", rules.length, "runtime transition rules and", cases.size, "exhaustive model/runtime decisions");
  if (!process.argv.includes("--export-only")) {
    for (const config of ["ExecutionLifecycle", "ExecutionDriven", "ExecutionReuse", "ExecutionAdoption", "ExecutionFleet"]) {
      const module = config === "ExecutionFleet" ? config : "ExecutionLifecycle";
      process.stdout.write(tlc(config + ".cfg", config, module));
    }
  }
  const lifecycleConfig = path.join(temp, "lifecycle-export.cfg");
  writeFileSync(lifecycleConfig, "INIT ExportInit\nNEXT ExportNext\nCHECK_DEADLOCK FALSE\nCONSTANTS\nMaxInvocations = 1\nMaxMessages = 1\nMaxClaims = 1\nMaxEnvironments = 1\nModes = {\"interactive\"}\n");
  const lifecycleOutput = tlc(lifecycleConfig, "lifecycle-export", "ExecutionLifecycle");
  const boundaryRows = new Map();
  for (const match of lifecycleOutput.matchAll(/<<\s*"EXECUTION_BOUNDARY",\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]+)"\s*>>/g)) {
    const row = match.slice(1);
    boundaryRows.set(row.slice(0, 3).join(":"), row);
  }
  assert.equal(boundaryRows.size, 36, "Incomplete high-level boundary export");
  const boundaryRules = [...boundaryRows.values()].sort((a,b) => a.join(":").localeCompare(b.join(":")));
  const boundaryGenerated = "export const boundaryRules = [\n" +
    boundaryRules.map(row => "  " + JSON.stringify(row) + ",").join("\n") + "\n] as const;\n";
  const boundaryTarget = path.join(root, "src/main/execution-lifecycle.generated.ts");
  if (process.argv.includes("--write")) writeFileSync(boundaryTarget, boundaryGenerated);
  else assert.equal(readFileSync(boundaryTarget, "utf8"), boundaryGenerated, "High-level boundary rules differ from the checked model");
  console.log("Verified", boundaryRules.length, "high-level boundary decisions");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
