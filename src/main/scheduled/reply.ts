import { z } from "zod";
import type { Json, JsonObject } from "./cdp.js";
import { answerEvidence, earlyEnd, finalAnswer, reduce, type Stream } from "../browser-chat/send.js";

export interface ReplyState {
  firstText: string;
  firstComplete: boolean;
  firstAt: number | null;
  turnEnded: boolean;
  streamDone: boolean;
  events: number;
  shapes: string[];
  conversation: string | null;
  finalText: string;
  finalMessage: string | null;
  temporaryComplete: boolean;
  answerEvidence?: ReturnType<typeof answerEvidence>;
  earlyEnd?: ReturnType<typeof earlyEnd>;
  errorCode: string | null;
}

interface Message {
  role: string;
  recipient: string;
  contentType: string;
  text: string;
  status: string;
  endTurn: boolean;
}

const MAX_SHAPES = 60;
const TEXT_PATH = "/message/content/parts/0";

const operation = z.object({ p: z.string().optional(), o: z.string().optional(), v: z.json().optional() }).passthrough();
const added = z.object({
  message: z.object({
    author: z.object({ role: z.string() }).passthrough(),
    recipient: z.string().nullish(),
    status: z.string().nullish(),
    end_turn: z.boolean().nullish(),
    content: z.object({ content_type: z.string(), parts: z.array(z.json()).optional() }).passthrough(),
  }).passthrough(),
}).passthrough();

const shapeOf = (value: Json | undefined): string =>
  value === undefined ? "none"
    : typeof value === "string" ? `string(${value.length})`
      : Array.isArray(value) ? `array(${value.length})`
        : value === null ? "null" : typeof value === "object" ? `object(${Object.keys(value).slice(0, 6).join(",")})` : typeof value;

type Reader = { feed: (chunk: Buffer) => void; state: () => ReplyState };

function newReplyState(): ReplyState {
  return {
    firstText: "", firstComplete: false, firstAt: null, turnEnded: false, streamDone: false, events: 0, shapes: [],
    conversation: null, finalText: "", finalMessage: null, temporaryComplete: false, errorCode: null,
  };
}

function frameReply(reply: ReplyState, event: (name: string, data: string) => void): Reader {
  const decoder = new TextDecoder("utf-8");
  let pending = "";
  return {
    feed(chunk: Buffer): void {
      pending += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n");
      for (let end = pending.indexOf("\n\n"); end >= 0; end = pending.indexOf("\n\n")) {
        const block = pending.slice(0, end);
        pending = pending.slice(end + 2);
        let name = "";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) name = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length > 0) event(name, data.join("\n"));
      }
    },
    state: () => structuredClone(reply),
  };
}

export function createReplyReader(now: () => number): Reader {
  let current: Message | null = null;
  let first: Message | null = null;
  let lastPath = "";
  let lastOperation = "";
  const reply = newReplyState();

  const visible = (message: Message): boolean =>
    message.role === "assistant" && message.recipient === "all" && message.contentType === "text";

  const sync = (): void => {
    if (first === null && current !== null && visible(current) && current.text.trim() !== "") {
      first = current;
      reply.firstAt = now();
    }
    if (first === null) return;
    reply.firstText = first.text;
    reply.firstComplete = first.status === "finished_successfully" || first !== current || reply.streamDone;
    reply.turnEnded = reply.turnEnded || (current !== null && visible(current) && current.endTurn &&
      current.status === "finished_successfully");
  };

  const apply = (path: string, op: string, value: Json | undefined): void => {
    if (op === "patch" && Array.isArray(value)) {
      for (const entry of value) {
        const parsed = operation.safeParse(entry);
        if (parsed.success) apply(parsed.data.p ?? "", parsed.data.o ?? "", parsed.data.v);
      }
      return;
    }
    if (op === "add" && path === "") {
      const parsed = added.safeParse(value);
      if (!parsed.success) return;
      const message = parsed.data.message;
      const part = message.content.parts?.[0];
      current = {
        role: message.author.role, recipient: message.recipient ?? "all", contentType: message.content.content_type,
        text: typeof part === "string" ? part : "", status: message.status ?? "", endTurn: message.end_turn === true,
      };
      return;
    }
    if (current === null) return;
    if (path === TEXT_PATH && typeof value === "string") {
      if (op === "append") current.text += value;
      else if (op === "replace") current.text = value;
      return;
    }
    if (path === "/message/status" && typeof value === "string") current.status = value;
    if (path === "/message/end_turn" && typeof value === "boolean") current.endTurn = value;
  };

  const event = (name: string, data: string): void => {
    reply.events++;
    if (data === "[DONE]") {
      reply.streamDone = true;
      if (reply.shapes.length < MAX_SHAPES) reply.shapes.push("[DONE]");
      sync();
      return;
    }
    let body: Json;
    try {
      body = JSON.parse(data) as Json;
    } catch {
      if (reply.shapes.length < MAX_SHAPES) reply.shapes.push(`${name || "message"} not-json(${data.length})`);
      return;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      if (reply.shapes.length < MAX_SHAPES) reply.shapes.push(`${name || "message"} ${shapeOf(body)}`);
      return;
    }
    const record: JsonObject = body;
    const parsed = operation.safeParse(record);
    const typed = typeof record["type"] === "string" ? ` type=${record["type"]}` : "";
    if (reply.shapes.length < MAX_SHAPES)
      reply.shapes.push(`${name || "message"}${typed} p=${String(record["p"] ?? "-")} o=${String(record["o"] ?? "-")} v=${shapeOf(record["v"])}`);
    if (!parsed.success) return;
    if (record["message"] !== undefined && parsed.data.o === undefined) {
      apply("", "add", record);
      lastPath = "";
      lastOperation = "add";
    } else if (parsed.data.o !== undefined || parsed.data.p !== undefined) {
      lastPath = parsed.data.p ?? lastPath;
      lastOperation = parsed.data.o ?? lastOperation;
      apply(lastPath, lastOperation, parsed.data.v);
    } else if (parsed.data.v !== undefined) {
      apply(lastPath, Array.isArray(parsed.data.v) ? "patch" : lastOperation, parsed.data.v);
    }
    sync();
  };

  return frameReply(reply, event);
}

export function createTemporaryReplyReader(now: () => number): Reader {
  let stream: Stream = { chat: null, messages: {}, channel: null, reply: null, path: null, complete: false, resumeToken: null, title: null };
  const reply = newReplyState();
  const event = (_name: string, data: string): void => {
    reply.events++;
    if (data === "[DONE]") {
      reply.streamDone = true;
      if (reply.shapes.length < MAX_SHAPES) reply.shapes.push("[DONE]");
      return;
    }
    let body: Json;
    try { body = JSON.parse(data) as Json; }
    catch { return; }
    if (body === null || typeof body !== "object" || Array.isArray(body)) return;
    const record: JsonObject = body;
    stream = reduce(stream, data);
    reply.conversation = stream.chat;
    reply.temporaryComplete = stream.complete;
    if (stream.complete) {
      reply.answerEvidence = answerEvidence(stream);
      reply.earlyEnd = earlyEnd(stream);
    }
    const code = record["error_code"];
    if (typeof code === "string") reply.errorCode = code;
    const message = stream.reply === null ? null : stream.messages[stream.reply] ?? null;
    if (message !== null) {
      const final = finalAnswer(stream);
      reply.finalText = final?.text ?? "";
      reply.finalMessage = final?.id ?? null;
      if (reply.firstAt === null && message.text.trim() !== "") reply.firstAt = now();
      if (reply.firstAt !== null && !reply.firstComplete) {
        reply.firstText = message.text;
        reply.firstComplete = stream.complete;
      }
    }
    return;
  };
  return frameReply(reply, event);
}
