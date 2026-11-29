
import { getConfig } from "../config.js";
import { isGitRepository } from "../toolchain.js";
import type { ToolContext } from "./kernel.js";
import { surfaceDefinition, type SurfaceId } from "./surfaces.js";
import { CODE_MODE_INSTRUCTIONS } from "./code-mode-tool.js";

export function serverInstructions(
  ctx: ToolContext,
  surface: SurfaceId = "core",
  platform: NodeJS.Platform = process.platform,
): string {
  return (
    "ORDINARY WORK (default role): do the user's actual assignment in the repository. First claim your own workstream: action=start for a new logical repository/task identity, action=continue for an explicitly assigned existing identity. Reuse an already supplied workstream_id; every ordinary Core/Desktop call requires it. When the app tells you to wait for a claim, call sleep and retry the same claim. Never claim another worker's identity to inspect or repair it. Registration is attribution, not a request to schedule or manage conversations. The app/controller owns conversation binding, recovery, replacement and any configured continuation; the worker does not set up, drive, schedule, replace or rescue its own chat. A missing binding is an app fault, not a reason to start another chat or task.\n\n" +
    "OTHER ROLES (only when explicitly designated by the assignment's issuer): an orchestrator/steward manages the assigned workstreams from evidence, using its own identity; an application maintainer changes and verifies the app without managing the live fleet unless separately asked. Ordinary workers execute their assigned work themselves: do not spawn agents, assign other workstreams, become a prime, or pass off work. A request to finish a project is not an orchestration assignment. Tool availability or an existing claim does not confer an orchestration role. A completed model turn is not completion of the assignment. If work is unfinished and ready, keep doing it; report an actual result, an intentional end of the current episode, or a concrete blocker truthfully, without setting up any continuation mechanism.\n\n" +
    (surface === "desktop"
      ? desktopInstructions(ctx)
      : coreInstructions(ctx, platform))
  );
}

function coreInstructions(ctx: ToolContext, platform: NodeJS.Platform): string {
  const config = getConfig();
  const sessionTools = ctx.sessionTools ?? config.sessions.record;
  const agentTools = ctx.agentTools ?? config.multiAgent.enabled;
  const windows = platform === "win32";
  const hostName =
    platform === "darwin"
      ? "macOS"
      : platform === "linux"
        ? "Linux"
        : windows
          ? "Windows"
          : "local";
  const roots =
    ctx.roots.length === 0
      ? "None yet — the user must approve a folder in the Chat On Steroids app."
      : ctx.roots
          .map((r) => `/${r.name}${isGitRepository(r.path) ? " (git)" : ""}`)
          .join("  ");

  const mode = ctx.readOnly
    ? "Read only. Nothing here can modify anything."
    : "Read/write for the tools that are listed. Anything not listed is switched off.";

  const lines = [
    `Local ${hostName} coding bridge: read and change files in folders the user approved, and run commands on this computer.`,
    "",
    `Roots: ${roots}`,
    `Mode: ${mode}`,
    "",
    windows
      ? "Paths are virtual, like /project/src/main.ts. Native Windows paths inside an approved folder are also accepted and normalized to the equivalent virtual path."
      : "Paths are virtual, like /project/src/main.ts. Absolute native paths inside an approved folder are also accepted and normalized to the equivalent virtual path.",
    "Once you use a full path this chat remembers that project, so later paths may be relative to it; use a full path again to move to another project. If a relative path is refused, this chat has no folder yet — use a full one.",
    "read batches paths, lists folders, expands globs and returns images — use one call, and read a file whole rather than in windows. A start_line/end_line range applies to every file the call reads; use it only for a known region.",
    ...(windows
      ? [
          "PowerShell does not expand * or ? for native programs. Pass ripgrep filename patterns as -g '*.go', and expand other globs with Get-ChildItem before use.",
          "Bare rg/ripgrep in PowerShell is bound to this app’s bundled ripgrep; name an explicit path for a different one.",
          "In Windows PowerShell do not append 2>&1 to a native program: stderr is already captured, and redirecting it leaves $? false even after exit 0. PowerShell 5.1 has no && or ||: use cmds, or A; if ($?) { B }.",
        ]
      : [
          "exec_command uses the host’s normal POSIX shell (zsh/bash/sh unless you request another one), so ordinary shell quoting, pipes and glob expansion work normally.",
          "The bundled ripgrep directory is placed first on PATH; name an explicit executable path when you intentionally want another rg.",
        ]),
    "Never send read’s line-number prefixes to apply_patch; they are display metadata, not file content.",
    "apply_patch is the only way to change files: it adds, updates, moves and deletes, and it is atomic across files.",
    "exec_command runs git, npm, builds, tests and anything else; a long-running one gives you a session_id to continue with write_stdin.",
    "Batch related checks with exec_command cmds: [...]: they share one shell session, keep per-command labels/exit codes, and continue after non-zero results.",
    "exec_command’s workdir is virtual, but its cmd is not translated — set workdir and write paths inside the command relative to it.",
    "Output is capped. When a result says it was truncated, narrow the request instead of repeating it.",
  ];

  if (
    windows &&
    (ctx.caps.screen ||
      ctx.caps.control ||
      ctx.caps.clipboardRead ||
      ctx.caps.clipboardWrite)
  ) {
    lines.push(
      "",
      `Seeing and controlling the Windows desktop lives in a separate connector, "${surfaceDefinition("desktop").connectorName}".`,
      "If a task needs screenshots, windows, mouse/keyboard control or the clipboard and that connector is not available here, say so and ask the user to connect it.",
    );
  }

  lines.push(
    "",
    "Keep the user visibly informed more than usual while you work. Before a meaningful tool run,",
    "say in one short line what you are doing. On longer work, send another short progress update",
    "after a few meaningful calls or when the phase changes; do not stay silent until the end.",
    "Report findings, changes, failures and plan changes immediately, and name the paths you modified.",
    "Do not narrate every trivial call.",
  );

  if (sessionTools) {
    lines.push(
      "",
      "This app records chats locally. When the user refers to previous or concurrent work, call session action=search",
      "to find its recording, then session action=read with the explicit session_id instead of reconstructing it from files.",
      "Keep the returned update_cursor when following concurrent work and pass it on the next read so already-read context",
      "is not inserted twice. Use the short session-local T… reference to expand one exact tool call.",
    );
  }

  if (agentTools) {
    lines.push(
      "",
      "The legacy multi-agent broker is available for explicitly commissioned coordination only. A normal",
      "workstream worker must not call spawn or use agent management to continue, delegate, or recover its own",
      "assignment. If explicitly assigned as a worker in an existing swarm, report to its designated coordinator",
      "through message/finish as appropriate; do not spawn another swarm. Only an explicitly designated",
      "orchestrator may use the broker's coordination actions, within the assigned scope. The app owns transport",
      "recovery and continuation; orchestration is not a prerequisite of ordinary repository work.",
    );
  }

  lines.push("", CODE_MODE_INSTRUCTIONS);
  return lines.join("\n");
}

function desktopInstructions(ctx: ToolContext): string {
  const lines = [
    "Local Windows desktop control: look at this PC’s screen and windows, and drive its mouse and keyboard.",
    "",
    "observe first, then computer. A bare observe() returns the foreground window, a screenshot and its",
    "controls with refs; refs beat pixel coordinates because they resolve the real control again when acted on.",
    "observe never needs a window to be in front and never fails for lack of focus. Only computer does, and",
    "only for its focus action — so when something steals focus, look first and act on what you see.",
    "Coordinates are pixels of a screenshot frame. Coordinate actions require frameId so a click cannot land on a screen",
    "that has since changed. Batch the actions that belong together and use captureAfter to verify the result.",
    "Do not poll with a batch that only waits. When an action needs time to take effect, say what you are",
    "waiting for with verify — until foreground, window_exists, window_closed, ui_appears or ui_disappears —",
    "and it waits for that condition and captures the result inside the same call.",
    "The clipboard lives in computer too — read_clipboard and write_clipboard run in sequence with",
    "the other actions, so copying text in and pasting it with keypress ctrl+v is one call.",
    "Act only on what the user asked for and leave the rest of their desktop alone.",
  ];

  if (ctx.privacyScreenshots) {
    lines.push(
      "",
      "Privacy screenshots are on: captures default to the active window rather than the whole screen.",
    );
  }

  lines.push(
    "",
    `Files, patches and commands live in a separate connector, "${surfaceDefinition("core").connectorName}".`,
    "This one cannot read or change files. If a task needs that and it is not available here, say so.",
  );

  return lines.join("\n");
}
