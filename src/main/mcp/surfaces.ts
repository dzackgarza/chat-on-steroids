import type { Capabilities } from "../../shared/types.js";
import { desktopAutomationSupported } from "../platform.js";

export const SURFACE_IDS = ["core", "desktop"] as const;
export type SurfaceId = (typeof SURFACE_IDS)[number];

export const CONNECTOR_BRAND = "Chat On Steroids";

export interface SurfaceDefinition {
  id: SurfaceId;
  serverName: string;
  connectorName: string;
  description: string;
  cardSummary: string;
  required: boolean;
  tools: readonly string[];
}

const CORE: SurfaceDefinition = {
  id: "core",
  serverName: "chat-on-steroids-core",
  connectorName: `${CONNECTOR_BRAND} Core`,
  description:
    "Read and edit code and text files on this computer, and run commands in a real terminal. " +
    "Use for: opening and reading files, searching a repository, applying patches, creating, renaming and deleting files, " +
    "running builds, tests, linters, git, npm and shell commands, and continuing long-running or interactive terminal sessions. " +
    "Ordinary work uses its own workstream claim; the app owns configured continuation and recovery. " +
    "Separate lifecycle-management tools are for explicitly assigned scheduling or orchestration work, " +
    "not for ordinary implementation or recovering the caller's chat. " +
    "Searches and reads local recordings of previous or concurrently running ChatGPT work, and — when the user has " +
    "enabled it — supports coordination by explicitly assigned orchestrators, not delegation or continuation by ordinary workers.",
  cardSummary:
    "Files, patches and the terminal. Required — this is the coding connector.",
  required: true,
  tools: [
    "workstream",
    "cron",
    "recurring_tasks",
    "sleep",
    "read",
    "view_image",
    "find",
    "apply_patch",
    "exec_command",
    "write_stdin",
    "session",
    "agents",
    "exec",
  ],
};

const DESKTOP: SurfaceDefinition = {
  id: "desktop",
  serverName: "chat-on-steroids-desktop",
  connectorName: `${CONNECTOR_BRAND} Desktop`,
  description:
    "See and control this Windows desktop, including its clipboard. " +
    "Use for: taking a screenshot, reading what is on screen, listing and finding windows, inspecting buttons, fields and other UI controls, " +
    "clicking, typing, pressing keys, scrolling and dragging in any Windows application, " +
    "and reading the clipboard or copying and pasting text between programs.",
  cardSummary:
    "Screenshots, windows, mouse/keyboard control and the clipboard. Optional — connect it only if you want desktop automation.",
  required: false,
  tools: ["observe", "computer"],
};

export const SURFACES: Record<SurfaceId, SurfaceDefinition> = {
  core: CORE,
  desktop: DESKTOP,
};

export const SURFACE_LIST: readonly SurfaceDefinition[] = [CORE, DESKTOP];

export function surfaceDefinition(id: SurfaceId): SurfaceDefinition {
  return SURFACES[id];
}

export function surfaceIsUseful(
  id: SurfaceId,
  caps: Capabilities,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (id === "desktop") {
    return (
      desktopAutomationSupported(platform) &&
      (caps.screen || caps.control || caps.clipboardRead || caps.clipboardWrite)
    );
  }
  return true;
}

export function usefulSurfaces(caps: Capabilities): SurfaceDefinition[] {
  return SURFACE_LIST.filter((surface) => surfaceIsUseful(surface.id, caps));
}
