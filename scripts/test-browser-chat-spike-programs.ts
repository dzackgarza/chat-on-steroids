import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { browserChatBodyFrom } from "../src/main/scheduled/records.js";

const file = process.env.COS_REPLICA;
if (!file) {
  console.error(
    "Set COS_REPLICA. Use: COS_REPLICA=REPLICA_FILE just test-script scripts/test-browser-chat-spike-programs.ts",
  );
  process.exit(2);
}

const row = z.object({ id: z.string(), body: z.instanceof(Uint8Array) });
const stored = z.looseObject({
  mapping: z.record(
    z.string(),
    z.looseObject({
      message: z
        .looseObject({
          metadata: z
            .looseObject({ model_dil_v2: z.json().optional() })
            .nullish(),
        })
        .nullish(),
    }),
  ),
});
const verbatim =
  /`{3,}[\s\S]*?`{3,}|(?<!\\)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|<svg\b[\s\S]*?<\/svg>|<(Chart|CodeBlock|WritingBlock)\b[\s\S]*?(?:\/>|<\/\2>)|\\[<`\\]/g;
const tag =
  /<(\/?)(box|col|row|grid|grid-item|card|text|title|caption|badge|divider|spacer|icon|table|table-row|table-cell|list|list-item|popover|popover-trigger|popover-content|blockquote|image|button|pressable|checkbox|Link|Entity|AsyncImage|DisplayAutomation|MemoryCite)((?:\s[^<>]*?)?)(\/?)>/g;
const value =
  /^\s([\w-]+)=(?:"[^"]*"|\{((?:"(?:[^"\\]|\\.)*"|[^"])*?)\}(?=\s[\w-]+=|$))/;

function malformed(text: string): string | null {
  const open: string[] = [];
  for (const [, close, name, attributes, single] of text
    .replace(verbatim, "")
    .matchAll(tag)) {
    if (close) {
      if (open.pop() !== name) return `</${name}> closes another tag`;
      continue;
    }
    for (let rest = attributes!; rest !== ""; ) {
      const found = value.exec(rest);
      if (!found) return `<${name}> has an attribute with no form`;
      if (found[2] !== undefined) JSON.parse(found[2]);
      rest = rest.slice(found[0].length);
    }
    if (!single) open.push(name!);
  }
  return open.length === 0 ? null : `<${open.at(-1)}> does not close`;
}

const parts = 4;
for (let part = 0; part < parts; part += 1) test(`every component program gives complete tags, part ${part + 1} of ${parts}`, () => {
  const db = new DatabaseSync(file, { readOnly: true });
  let programs = 0;
  const failures: string[] = [];
  for (const item of db
    .prepare(
      "select id, body from chat where rowid % ? = ? and body is not null",
    )
    .iterate(parts, part)) {
    const { id, body } = row.parse(item);
    const json = gunzipSync(body);
    if (!json.includes('"model_dil_v2"')) continue;
    const raw = JSON.parse(json.toString("utf8"));
    const { mapping } = stored.parse(raw);
    for (const message of browserChatBodyFrom(raw, id).messages) {
      if (!mapping[message.id]?.message?.metadata?.model_dil_v2) continue;
      programs += 1;
      const failure = malformed(message.text);
      if (failure) failures.push(`${id}/${message.id}: ${failure}`);
    }
  }
  db.close();
  assert.ok(programs > 0);
  assert.deepEqual(failures, []);
});
