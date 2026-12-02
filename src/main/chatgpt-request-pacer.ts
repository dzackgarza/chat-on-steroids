import assert from "node:assert/strict";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { durableRoot, durableStoreReady, readDurable } from "./durable.js";

export const CHATGPT_REQUEST_INTERVAL_MS = 30_000;

type RequestState = { lastStartedAt: number };
export type ChatGPTRequestPriority = "foreground" | "background";
type PendingRequest = { priority: ChatGPTRequestPriority; start: () => void; reject: (error: unknown) => void };

let lastStartedAt: number | null = null;
const queue: PendingRequest[] = [];
let dispatching = false;
let foregroundStarts = 0;

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function previousStart(): Promise<number> {
  if (lastStartedAt !== null) return lastStartedAt;
  const stored = await readDurable<RequestState>("chatgpt-backend-request");
  lastStartedAt = stored?.lastStartedAt ?? 0;
  return lastStartedAt;
}

function recordStart(): number {
  assert(
    durableStoreReady(),
    "the durable store must be initialized before pacing ChatGPT requests",
  );
  const root = durableRoot();
  const target = path.join(root, "chatgpt-backend-request.json");
  mkdirSync(root, { recursive: true });
  writeFileSync(
    `${target}.tmp`,
    JSON.stringify({ lastStartedAt: Date.now() } satisfies RequestState),
  );
  renameSync(`${target}.tmp`, target);
  return Date.now();
}

async function dispatch(): Promise<void> {
  if (dispatching) return;
  dispatching = true;
  try {
    while (queue.length > 0) {
      const previous = await previousStart();
      const remaining = Math.min(
        CHATGPT_REQUEST_INTERVAL_MS,
        Math.max(0, previous + CHATGPT_REQUEST_INTERVAL_MS - Date.now()),
      );
      if (remaining > 0) await sleep(remaining);
      const foreground = queue.findIndex(request => request.priority === "foreground");
      const background = queue.findIndex(request => request.priority === "background");
      const index = foreground >= 0 && (background < 0 || foregroundStarts < 2) ? foreground : background;
      const request = queue.splice(index, 1)[0]!;
      try {
        lastStartedAt = recordStart();
        foregroundStarts = request.priority === "background" ? 0 : Math.min(2, foregroundStarts + 1);
        request.start();
      } catch (error) {
        request.reject(error);
      }
    }
  } catch (error) {
    for (const request of queue.splice(0)) request.reject(error);
  } finally {
    dispatching = false;
  }
}

export function paceChatGPTBackendRequest<T>(
  operation: () => Promise<T>,
  priority: ChatGPTRequestPriority = "foreground",
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push({ priority, reject, start: () => {
      try { resolve(operation()); } catch (error) { reject(error); }
    } });
    void dispatch();
  });
}
