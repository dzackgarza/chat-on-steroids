import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { chatStats } from "../src/main/browser-chat/stats.js";

const id = "11111111-1111-4111-8111-111111111111";

const oracle = `
import json, sys, tiktoken
encoding = tiktoken.get_encoding("o200k_base")
print(sum(len(encoding.encode(text, disallowed_special=())) for text in json.load(sys.stdin)))
`;

const tiktoken = (texts: string[]) =>
  Number(
    execFileSync("uvx", ["--from", "tiktoken", "python", "-c", oracle], {
      input: JSON.stringify(texts),
      encoding: "utf8",
    }),
  );

type Message = {
  id: string;
  role: "user" | "assistant" | "tool";
  at: number | null;
  content: Record<string, unknown>;
  recipient?: string;
  hidden?: boolean;
};

const text = (value: string) => ({ content_type: "text", parts: [value] });

const bodyOf = (current: string, tree: [string | null, Message][]) => ({
  conversation_id: id,
  title: "Synthetic",
  current_node: current,
  mapping: Object.fromEntries(
    tree.map(([parent, message]) => [
      message.id,
      {
        parent,
        children: tree
          .filter(([other]) => other === message.id)
          .map(([, child]) => child.id),
        message: {
          id: message.id,
          author: { role: message.role },
          content: message.content,
          recipient: message.recipient ?? "all",
          create_time: message.at,
          metadata: {
            is_visually_hidden_from_conversation: message.hidden ?? false,
          },
        },
      },
    ]),
  ),
});

test("tokens equal tiktoken", () => {
  const fixed = [
    "# Title with **bold** and a [link](https://example.org/a?b=c)",
    "$$\\int_0^1 x^2\\,dx = \\tfrac{1}{3}, \\quad L \\otimes \\mathbb{Q}$$",
    "```python\ndef f(n):\n    return n * f(n - 1) if n else 1\n```",
    "格子の判別式 — решётка — شبكة — 🧮",
    "<|endoftext|>",
  ].join("\n\n");
  const { tokens } = chatStats(
    bodyOf("u", [[null, { id: "u", role: "user", at: 1, content: text(fixed) }]]),
    id,
  );
  const expected = tiktoken([fixed]);
  console.log(`stats.ts ${tokens}, tiktoken ${expected}`);
  assert.equal(tokens, expected);
});

test("counts of a branch", () => {
  const tree: [string | null, Message][] = [
    [null, { id: "u1", role: "user", at: 100, content: text("First question") }],
    [
      "u1",
      {
        id: "think",
        role: "assistant",
        at: 110,
        content: {
          content_type: "thoughts",
          thoughts: [{ summary: "Plan", content: "Think first." }],
        },
      },
    ],
    [
      "think",
      {
        id: "call",
        role: "assistant",
        at: 120,
        recipient: "python",
        content: { content_type: "code", text: "print(6 * 7)" },
      },
    ],
    [
      "call",
      {
        id: "result",
        role: "tool",
        at: 130,
        content: { content_type: "execution_output", text: "forty-two" },
      },
    ],
    ["result", { id: "a1", role: "assistant", at: 180, content: text("The answer is 42.") }],
    ["a1", { id: "other", role: "user", at: 300, content: text("Question of the other branch") }],
    ["other", { id: "a-other", role: "assistant", at: 310, content: text("Reply of the other branch") }],
    ["a1", { id: "hidden", role: "user", at: 200, hidden: true, content: text("Hidden context") }],
    ["hidden", { id: "u2", role: "user", at: 160, content: text("Second question") }],
    ["u2", { id: "a2", role: "assistant", at: 170, content: text("Second answer") }],
  ];
  const shown = [
    "First question",
    "**Plan**\n\nThink first.",
    "print(6 * 7)",
    "forty-two",
    "The answer is 42.",
    "Second question",
    "Second answer",
  ];
  assert.deepEqual(chatStats(bodyOf("a2", tree), id), {
    turns: 2,
    tokens: tiktoken(shown),
    lastMessage: 180,
  });
  const untimed = tree.map(([parent, message]): [string | null, Message] => [
    parent,
    { ...message, at: null },
  ]);
  assert.equal(chatStats(bodyOf("a2", untimed), id).lastMessage, null);
});
