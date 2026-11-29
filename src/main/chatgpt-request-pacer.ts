import { readDurable, writeDurableNow } from "./durable.js";

export const CHATGPT_REQUEST_INTERVAL_MS = 30_000;

type RequestState = { lastStartedAt: number };

let lastStartedAt: number | null = null;
let queue: Promise<void> = Promise.resolve();

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function previousStart(): Promise<number> {
  if (lastStartedAt !== null) return lastStartedAt;
  const stored = await readDurable<RequestState>("chatgpt-backend-request");
  lastStartedAt = stored?.lastStartedAt ?? 0;
  return lastStartedAt;
}

export function paceChatGPTBackendRequest<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const run = queue.then(async () => {
    const previous = await previousStart();
    const remaining = Math.min(
      CHATGPT_REQUEST_INTERVAL_MS,
      Math.max(0, previous + CHATGPT_REQUEST_INTERVAL_MS - Date.now()),
    );
    if (remaining > 0) await sleep(remaining);
    const startedAt = Date.now();
    await writeDurableNow("chatgpt-backend-request", {
      lastStartedAt: startedAt,
    } satisfies RequestState);
    lastStartedAt = startedAt;
    return operation();
  });
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
