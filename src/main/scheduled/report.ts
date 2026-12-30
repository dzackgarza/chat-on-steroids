import { conversationFacts, conversationsSince, firstUserMessage, messageExists, type ConversationFacts } from "./reader.js";
import { trackerNote } from "./engine.js";
import { acceptanceUnknown, listRuns, type Run } from "./runs.js";
import { TERMINAL_STATUSES, type WaitReason } from "./states.js";
import { listTasks, nextOccurrence, type Task } from "./tasks.js";

const time = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function reasonSentence(run: Run): string {
  const facts = run.reasonFacts;
  const until = time(run.windowEndsAt);
  const retry = run.recovery === null ? `The app tries again each minute until ${until}.` : "The app tries again each minute.";
  const sentences: Record<WaitReason, string> = {
    records_not_writable: `The app cannot write its records. No run starts until it can.`,
    browser_not_reachable: `The browser did not answer. Nothing was sent. ${retry}`,
    verification_page: `ChatGPT showed a verification page. Nothing was sent. ${retry}`,
    prompt_box_not_ready: `The prompt box of ChatGPT did not become ready. Nothing was sent. ${retry}`,
    setting_not_offered: `ChatGPT did not offer the power setting ${run.power}. Nothing was sent. Change the task or wait.`,
    power_control_not_ready: `The power control of ChatGPT did not open in the page. Nothing was sent. ${retry}`,
    page_lost: `The page of the try went away or stopped answering before the message was sent. Nothing was sent. ${retry}`,
    wrong_setting_in_request: `ChatGPT's page was about to send with a different model or effort from the task. The app stopped the request. Nothing was sent.`,
    different_text_in_request: `ChatGPT's page was about to send a text that is not the message of the run, also after the composer's Markdown escapes are decoded. The app stopped the request. Nothing was sent. The first difference is in the run record. ${retry}`,
    bridge_command_in_progress: `A worker launch or a message of the bridge was typing into a ChatGPT page; the two must not use the browser at once. Nothing was sent. ${retry}`,
    oversized_sentinel_token: `ChatGPT's page was about to send with a sentinel turnstile token above 16,000 characters, which ChatGPT's server refuses. The app stopped the request and cleared the page's chatgpt.com storage (not the cookies). Nothing was sent. ${retry}`,
    no_send_request: `The send control was used and ChatGPT's page sent nothing. ${retry}`,
    usage_limit: `ChatGPT blocks sends until ${typeof facts["resetsAt"] === "number" ? time(facts["resetsAt"]) : "a time it did not give"}. Nothing was sent. The app sends after that time if it is before ${until}.`,
    history_rate_limited: `ChatGPT limits how often a conversation can be read, and the page could not load the conversation. Nothing was sent. The app tries again after ${typeof facts["retryAt"] === "number" ? time(facts["retryAt"]) : "the time ChatGPT gave"}, until ${until}.`,
    chat_generating: `The chat was generating. The message is sent when the turn ends, until ${until}.`,
    hand_over_in_progress: `The conversation is being replaced by a new one. The message is sent after that, until ${until}.`,
    task_changed: `The task was changed, disabled or deleted. Nothing was sent.`,
    app_restarted: `The app restarted before the message was sent. ${retry}`,
    temporary_chat_unavailable: `ChatGPT did not give a Personalized Temporary Chat. Nothing was sent, and the message is not sent to an ordinary chat. ${retry}`,
    unknown_state: `ChatGPT or the browser was in a state that the app has no name for. Nothing was sent. The facts are in the run record. ${retry}`,
  };
  return run.reason === null ? "" : sentences[run.reason];
}

function temporarySentence(run: Run): { text: string; next: string } | null {
  const facts = run.reasonFacts;
  if (run.status === "finished") {
    if (run.turnResultCode === "temporary_result_unavailable") return {
      text: `The turn ended, and its answer was not captured. ChatGPT cannot supply it, because the chat is temporary. The run made ${run.callCount} connector calls.`,
      next: "none",
    };
    if (run.turnResultCode === "authorized_stop") return {
      text: "The run was stopped on request. The app did not see the end of its turn, and a turn at ChatGPT can still run.",
      next: "none",
    };
    if (facts["endedBy"] !== undefined) return {
      text: `The run ended by ${facts["endedBy"] === "stop" ? "a stop on request" : "the done of the worker"}. ` +
        `The recorded result of its turn is ${run.turnResult} (${run.turnResultCode}). No recovery message is sent.`,
      next: "none",
    };
    return null;
  }
  if (facts["recoveryStopped"] === true) return {
    text: "ChatGPT accepted the message, and its turn failed. Recovery stopped because the task was changed, disabled or deleted.",
    next: "none",
  };
  if (acceptanceUnknown(run)) return {
    text: "The message left, and it is not known if ChatGPT accepted it. No second message is sent. ChatGPT's history cannot decide it, because the chat is temporary.",
    next: "The app waits for a connector call of the run.",
  };
  if (run.turnResult !== null && run.reason === null) return {
    text: "The turn that ChatGPT accepted failed, or ChatGPT refused the message because the conversation is too long " +
      `(${run.turnResultCode}). The app continues the same run in ` +
      `${(run.recovery === null ? run.turnResult === "stopped_early" : run.recovery.parent !== undefined) ? "the same conversation" : "a new conversation"}.`,
    next: "The app sends the recovery message.",
  };
  if (run.status === "unresolved" || (facts["observationLost"] === true && (run.status === "sent" || run.status === "working"))) {
    const last = run.lastStreamStatus;
    return {
      text: "ChatGPT accepted the message. The app lost the stream of the answer. Last stream status: " +
        `${last === null || last.status === null ? "not known" : `${last.status} at ${time(last.at)}`}.`,
      next: "The app reads the stream status and the connector records.",
    };
  }
  return null;
}

function runSentence(run: Run): { text: string; next: string } {
  const temporary = run.temporary ? temporarySentence(run) : null;
  if (temporary !== null) return temporary;
  switch (run.status) {
    case "scheduled": return { text: "The occurrence is recorded.", next: "The app sends the message now." };
    case "sending": return { text: "The app operates ChatGPT's page for this run.", next: "The answer of ChatGPT's server decides the result." };
    case "waiting": return { text: reasonSentence(run), next: "The app tries again at the next minute." };
    case "unresolved": return { text: "The send control was used and the answer of ChatGPT's server was not read. No second message is sent.", next: "The app asks ChatGPT's records each minute." };
    case "sent":
    case "working": {
      const note = trackerNote(run.id);
      const firstLine = run.firstReply?.split("\n").find((line) => line.trim() !== "" && !line.startsWith("Workstream claim:"));
      const reply = run.firstReply !== null && run.firstReplyAt !== null && run.sentAt !== null
        ? ` First reply after ${Math.round((run.firstReplyAt - run.sentAt) / 1000)} s: ${(firstLine ?? "").slice(0, 160)}`
        : run.firstReply === null ? " No first reply was read from the send." : "";
      return {
        text: (run.status === "sent"
          ? "ChatGPT's server accepted the message. The model made no connector call yet."
          : `The model works. ${run.callCount} connector calls.`) + reply + (note ? ` Last read: ${note.note} (${time(note.at)}).` : ""),
        next: "The app reads the end of the turn from ChatGPT's server.",
      };
    }
    case "finished": return {
      text: `The turn ended (${run.turnResult}${run.turnResultCode ? `: ${run.turnResultCode}` : ""}). ` +
        (run.finalAnswerExcerpt
          ? `Answer: ${run.finalAnswerExcerpt.split("\n").find((line) => line.trim() !== "" && !line.startsWith("Workstream claim:"))?.slice(0, 200) ?? ""}`
          : "No final answer."),
      next: "none",
    };
    case "not_sent": return { text: `No message was sent. ${run.reason ? reasonSentence(run).split(". ")[0] + "." : "The window ended."}`, next: "none" };
    case "rejected": return { text: `ChatGPT's server refused the message (${run.turnResultCode ?? "no code"}).`, next: "none" };
    case "missed": return { text: "The app did not run in the window of this occurrence.", next: "none" };
    case "skipped": return { text: "The turn of the last occurrence had not ended.", next: "none" };
  }
}

export interface TaskReport {
  task: Task;
  nextAt: number | null;
  runs: Array<Run & { sentence: string; next: string }>;
}

export function report(runsPerTask = 8, now = Date.now(), only: (task: Task) => boolean = () => true): TaskReport[] {
  return listTasks().filter((task) => task.driven === null && only(task)).sort((a, b) => a.title.localeCompare(b.title)).map((task) => ({
    task,
    nextAt: task.enabled ? nextOccurrence(task, now) : null,
    runs: listRuns({ task: task.id }).slice(0, runsPerTask).map((run) => {
      const sentence = runSentence(run);
      return { ...run, sentence: sentence.text, next: sentence.next };
    }),
  }));
}

export function reportText(runsPerTask = 8, now = Date.now(), only: (task: Task) => boolean = () => true): string {
  const blocks = report(runsPerTask, now, only).map(({ task, nextAt, runs }) => {
    const head = `${task.title}   ${task.target === "new_chat" ? "one-shot, Personalized Temporary Chat" : "one-shot, existing chat"}   ${task.power}${task.model ? ` (${task.model})` : ""}   ${task.enabled ? "enabled" : "disabled"}   ${task.id}\n` +
      `  next: ${nextAt === null ? "none" : time(nextAt)}      schedule: ${task.schedule ?? `one time, ${time(task.onceAt!)}`}` +
      (task.target === "same_chat" ? `\n  conversation: ${task.conversation}${task.handOverRun ? `   a new conversation is being started (${task.handOverRun})` : ""}` : "");
    const lines = runs.map((run) => {
      const ended = run.finishedAt ?? null;
      const span = run.sentAt !== null && ended !== null ? duration(ended - run.sentAt) : "-";
      return `  ${time(run.scheduledAt)}  ${run.status}  ${span}  ${run.callCount} calls  ${run.turnResult ?? "-"}  ${run.conversation ?? "-"}\n` +
        `      ${run.sentence}\n      next: ${run.next}`;
    });
    return [head, ...lines].join("\n");
  });
  return blocks.length > 0 ? blocks.join("\n\n") : "No scheduled task exists.";
}

export interface AuditRow {
  run: string;
  task: string;
  scheduledAt: number;
  status: Run["status"];
  conversation: string | null;
  chatgpt: "message_present" | "message_absent" | "conversation_present" | "conversation_absent" | "conversation_made_at_other_time"
    | "no_conversation_found" | "unnamed_conversation_found" | "not_read" | "not_compared";
  agrees: boolean | null;
  detail: string;
}

const AUDIT_CANDIDATES = 5;
const AUDIT_MESSAGE_CHECKS = 3;
const CREATION_TOLERANCE_MS = 120_000;

export async function audit(hours: number, now = Date.now()): Promise<{ rows: AuditRow[]; differences: number; notRead: number }> {
  const since = now - hours * 3_600_000;
  const all = listRuns({ since });
  const named = new Set(listRuns().map((run) => run.conversation).filter((id): id is string => id !== null));
  const rows: AuditRow[] = [];
  const facts = new Map<string, ConversationFacts>();
  let factsUnread: string | null = null;
  const withConversation = all.filter((run) => !run.temporary && run.conversation !== null && run.messageId !== null);
  for (let index = 0; index < withConversation.length; index += 10) {
    const read = await conversationFacts(withConversation.slice(index, index + 10).map((run) => run.conversation!));
    if (!read.ok) { factsUnread = read.kind; break; }
    for (const item of read.value) facts.set(item.id, item);
  }
  let messageChecks = 0;
  for (const run of all) {
    const base = { run: run.id, task: run.task, scheduledAt: run.scheduledAt, status: run.status, conversation: run.conversation };
    if (run.temporary) {
      rows.push({ ...base, chatgpt: "not_compared", agrees: null, detail: "Temporary Chat has no readable history; inspect the captured send and terminal stream evidence." });
      continue;
    }
    if (run.messageId !== null && run.conversation !== null) {
      const claimsSent = run.sentAt !== null;
      if (messageChecks < AUDIT_MESSAGE_CHECKS) {
        messageChecks++;
        const exists = await messageExists(run.conversation, run.messageId);
        if (exists.ok) {
          rows.push({ ...base, chatgpt: exists.value ? "message_present" : "message_absent", agrees: exists.value === claimsSent,
            detail: exists.value === claimsSent ? "" : claimsSent ? "the record says sent; ChatGPT has no such message" : "ChatGPT has the message; the record does not say sent" });
          continue;
        }
      }
      if (factsUnread !== null) {
        rows.push({ ...base, chatgpt: "not_read", agrees: null, detail: factsUnread });
        continue;
      }
      const found = facts.get(run.conversation);
      if (!found) {
        rows.push({ ...base, chatgpt: "conversation_absent", agrees: !claimsSent, detail: claimsSent ? "the record says sent; ChatGPT does not list the conversation" : "" });
        continue;
      }
      const madeNear = run.target === "same_chat" || run.sentAt === null ||
        Math.abs(found.createdAt - run.sentAt) <= CREATION_TOLERANCE_MS;
      rows.push(madeNear
        ? { ...base, chatgpt: "conversation_present", agrees: claimsSent, detail: claimsSent ? "" : "ChatGPT has the conversation; the record does not say sent" }
        : { ...base, chatgpt: "conversation_made_at_other_time", agrees: false, detail: `ChatGPT made the conversation at ${time(found.createdAt)}; the record says the message was accepted at ${time(run.sentAt!)}` });
      continue;
    }
    if (!TERMINAL_STATUSES.has(run.status) || run.target === "same_chat") {
      rows.push({ ...base, chatgpt: "not_compared", agrees: null, detail: TERMINAL_STATUSES.has(run.status) ? "same chat" : "the run is not at an end" });
      continue;
    }
    const made = await conversationsSince(run.scheduledAt - 60_000);
    if (!made.ok) {
      rows.push({ ...base, chatgpt: "not_read", agrees: null, detail: made.kind });
      continue;
    }
    const candidates = made.value.filter((item) => item.createdAt <= run.windowEndsAt + 60_000 && !named.has(item.id));
    let found: string | null = null;
    let unread = candidates.length > AUDIT_CANDIDATES;
    for (const candidate of candidates.slice(0, AUDIT_CANDIDATES)) {
      const first = await firstUserMessage(candidate.id);
      if (!first.ok) { unread = true; continue; }
      if (first.value !== null && first.value.digest === run.textDigest) { found = candidate.id; break; }
    }
    rows.push(found !== null
      ? { ...base, chatgpt: "unnamed_conversation_found", agrees: false, detail: `ChatGPT has the message in ${found}` }
      : unread
        ? { ...base, chatgpt: "not_read", agrees: null, detail: `${candidates.length} conversations in the window; not all were read` }
        : { ...base, chatgpt: "no_conversation_found", agrees: true, detail: "" });
  }
  return {
    rows,
    differences: rows.filter((row) => row.agrees === false).length,
    notRead: rows.filter((row) => row.agrees === null && row.chatgpt === "not_read").length,
  };
}
