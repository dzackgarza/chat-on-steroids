import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import { paceChatGPTBackendRequest } from "./chatgpt-request-pacer.js";
import { logError, logInfo, logWarn } from "./logger.js";

const READ_INTERVAL_MS = 2 * 60_000;

const RESET_MARGIN_MS = 30_000;

const LIMIT_PHRASES = [
  "unusual activity",
  "hit your rate limit",
  "too many requests",
  "temporarily limited access",
  "chatgpt_rate_limited",
];

const HOLD_FILE = `${process.env.HOME}/.config/chat-on-steroids/state/usage-hold.json`;
type HoldState = {
  blockedUntil: number;
  strikes: number;
  lastStrikeAt: number;
};

function loadHold(): HoldState {
  if (!existsSync(HOLD_FILE))
    return { blockedUntil: 0, strikes: 0, lastStrikeAt: 0 };
  const state = JSON.parse(readFileSync(HOLD_FILE, "utf8")) as HoldState;
  for (const key of ["blockedUntil", "strikes", "lastStrikeAt"] as const)
    assert(
      Number.isFinite(state[key]),
      `${HOLD_FILE} carries a numeric ${key}`,
    );
  return state;
}

function saveHold(): void {
  const state: HoldState = { blockedUntil, strikes, lastStrikeAt };
  writeFileSync(`${HOLD_FILE}.tmp`, JSON.stringify(state));
  renameSync(`${HOLD_FILE}.tmp`, HOLD_FILE);
}

const loaded = loadHold();
let blockedUntil = loaded.blockedUntil;
let lastReadAt = 0;
let reading: Promise<void> | null = null;

let strikes = loaded.strikes;
let lastStrikeAt = loaded.lastStrikeAt;

const FIRST_HOLD_MS = 15 * 60_000;
const MAX_HOLD_MS = 4 * 60 * 60_000;

const SIGNAL_FRESH_MS = 2 * 60_000;

const STRIKE_DEBOUNCE_MS = 5 * 60_000;

const STRIKE_RESET_MS = 6 * 60 * 60_000;

export function sendBlockedUntil(now = Date.now()): number {
  return blockedUntil > now ? blockedUntil : 0;
}

export function holdSendsUntil(until: number): void {
  if (!Number.isFinite(until) || until <= blockedUntil) return;
  blockedUntil = until;
  saveHold();
}


export function isUsageLimitText(text: string | null | undefined): boolean {
  const lower = (text ?? "").toLowerCase();
  return LIMIT_PHRASES.some((phrase) => lower.includes(phrase));
}

export function noteUsageLimitSignal(
  text: string | null | undefined,
  observedAt: number,
): void {
  if (!isUsageLimitText(text)) return;
  const now = Date.now();

  if (now - observedAt > SIGNAL_FRESH_MS) return;
  if (now - lastStrikeAt > STRIKE_RESET_MS) strikes = 0;
  if (now - lastStrikeAt >= STRIKE_DEBOUNCE_MS) {
    const lower = (text ?? "").toLowerCase();
    const rateOnly = !LIMIT_PHRASES.some(
      (phrase) => phrase !== "too many requests" && lower.includes(phrase),
    );
    if (!rateOnly) strikes++;
    lastStrikeAt = now;
    const hold = rateOnly
      ? FIRST_HOLD_MS
      : Math.min(MAX_HOLD_MS, FIRST_HOLD_MS * 2 ** (strikes - 1));
    blockedUntil = Math.max(blockedUntil, now + hold);
    saveHold();
    logWarn(
      `ChatGPT usage limit (strike ${strikes}): holding every send until ${new Date(blockedUntil).toISOString()}; signal: ${JSON.stringify((text ?? "").slice(0, 200))}`,
    );
  }
  if (reading || now - lastReadAt < READ_INTERVAL_MS) return;
  lastReadAt = now;
  reading = readSendBlock()
    .then((resetsAt) => {
      if (resetsAt && resetsAt + RESET_MARGIN_MS > blockedUntil) {
        blockedUntil = resetsAt + RESET_MARGIN_MS;
        saveHold();
        logWarn(
          `ChatGPT published a send-block reset at ${new Date(resetsAt).toISOString()}; hold extended to it`,
        );
      } else if (resetsAt === null) {
        logInfo(
          "ChatGPT usage-limit signal: conversation/init publishes no send block; the escalating hold stands",
        );
      }
    })

    .catch((error: unknown) =>
      logError(
        `could not read ChatGPT's usage limit; the escalating hold stands: ${String(error)}`,
      ),
    )
    .finally(() => {
      reading = null;
    });
}

const SESSION_FILE = `${process.env.HOME}/.config/chat-on-steroids/chatgpt-session.json`;

export function sessionHeaders(): Record<string, string> {
  const session = JSON.parse(readFileSync(SESSION_FILE, "utf8")) as {
    accessToken: string;
    accountId: string;
    cookies: Record<string, string>;
    expires: string;
  };
  assert(
    typeof session.accessToken === "string",
    `${SESSION_FILE} carries an accessToken`,
  );
  assert(
    Date.parse(session.expires) > Date.now(),
    `${SESSION_FILE} has not expired (${session.expires})`,
  );
  return {
    Authorization: `Bearer ${session.accessToken}`,
    "ChatGPT-Account-Id": session.accountId,
    Cookie: Object.entries(session.cookies)
      .map(([name, value]) => `${name}=${value}`)
      .join("; "),
    "Content-Type": "application/json",
    "User-Agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
    Origin: "https://chatgpt.com",
    Referer: "https://chatgpt.com/",
  };
}

export function readSendBlock(): Promise<number | null> {
  return paceChatGPTBackendRequest(async () => {
    const response = await fetch(
      "https://chatgpt.com/backend-api/conversation/init",
      {
        method: "POST",
        headers: sessionHeaders(),
        body: JSON.stringify({
          gizmo_id: null,
          requested_default_model: null,
          conversation_id: null,
          timezone_offset_min: 0,
        }),
        signal: AbortSignal.timeout(60_000),
      },
    );
    assert.equal(response.status, 200, "conversation/init answers 200");
    const body = (await response.json()) as { blocked_features?: unknown };
    assert(
      Array.isArray(body.blocked_features),
      "conversation/init carries a blocked_features list",
    );
    const send = (
      body.blocked_features as Array<{ name: string; resets_after: string }>
    ).find((feature) => feature.name === "send");
    if (send === undefined) return null;
    const resetsAt = Date.parse(send.resets_after);
    assert(
      !Number.isNaN(resetsAt),
      `resets_after is a timestamp: ${send.resets_after}`,
    );
    return resetsAt;
  });
}
