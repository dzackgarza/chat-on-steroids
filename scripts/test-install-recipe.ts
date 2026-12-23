import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync, utimesSync } from "node:fs";
import { test } from "node:test";

function appUnit(): Record<string, string> {
  const shown = execFileSync("systemctl", [
    "--user", "show", "chat-on-steroids.service", "-p", "InvocationID", "-p", "ActiveState", "-p", "WorkingDirectory",
  ], { encoding: "utf8" });
  return Object.fromEntries(shown.trim().split("\n").map((line) => {
    const equals = line.indexOf("=");
    return [line.slice(0, equals), line.slice(equals + 1)];
  }));
}

function launcherAppPid(): string {
  return execFileSync("pgrep", ["-ox", "chat-on-steroid"], { encoding: "utf8" }).trim();
}

function startedAt(pid: string): number {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
  const ticksPerSecond = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
  const uptime = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]);
  return Date.now() - (uptime - ticks / ticksPerSecond) * 1000;
}

function install(): void {
  const installed = spawnSync("just", ["install"], { encoding: "utf8" });
  assert.equal(installed.status, 0, `${installed.stdout}${installed.stderr}`);
}

test("install on a host whose app is the chat-on-steroids user service restarts that service on this tree after a file it runs changed", () => {
  assert.equal(spawnSync("bash", ["-c", "command -v chat-on-steroids"]).status, 1);
  const before = appUnit();
  assert.equal(before["WorkingDirectory"], process.cwd());
  const changed = new Date();
  utimesSync("src/main/headless.ts", changed, changed);
  install();
  const after = appUnit();
  assert.notEqual(after["InvocationID"], before["InvocationID"]);
  assert.equal(after["ActiveState"], "active");
});

test("install in a transient user service leaves the app of a launcher host running after that service ends", () => {
  assert.equal(spawnSync("bash", ["-c", "command -v chat-on-steroids"]).status, 0);
  const before = launcherAppPid();
  const unit = `test-install-recipe-${process.pid}`;
  const installed = spawnSync("systemd-run", [
    "--user", "--quiet", "--collect", "--wait", `--unit=${unit}`, "--same-dir", "--setenv=PATH", "just", "install",
  ], { encoding: "utf8" });
  assert.equal(installed.status, 0, `${installed.stderr}journalctl --user -u ${unit}`);
  const answers = spawnSync("curl", ["-s", "-m", "10", "http://127.0.0.1:[8765-8769]/hello"], { encoding: "utf8" });
  assert.match(answers.stdout, /"app":\s*"chat-on-steroids"/);
  const after = launcherAppPid();
  assert.notEqual(after, before);
  const launcher = execFileSync("bash", ["-c", "command -v chat-on-steroids"], { encoding: "utf8" }).trim();
  assert.ok(startedAt(after) > statSync(realpathSync(launcher)).mtimeMs, "the app that runs was started before its file was replaced");
});

test("install leaves the chat-on-steroids user service running when none of its files changed since it started", () => {
  install();
  const before = appUnit();
  assert.equal(before["ActiveState"], "active");
  install();
  const after = appUnit();
  assert.equal(after["InvocationID"], before["InvocationID"]);
});
