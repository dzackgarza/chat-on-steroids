import { spawn } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { readDurable, writeDurableNow } from "../durable.js";
import { locateRipgrep } from "../ripgrep.js";
import { browserChatBodyFrom } from "../scheduled/records.js";

const manifest = z.object({ entries: z.record(z.string(), z.object({
  conversation_id: z.uuid(), title: z.string(), update_time: z.number(), json_path: z.string(), markdown_path: z.string(),
})) });
const projectPath = /^projects\/(.+)--(g-p-[A-Za-z0-9]+)\//;
const bodyFlags = z.object({ is_archived: z.boolean().nullish(), is_starred: z.boolean().nullish() });
const flagIndex = z.object({
  manifestMtimeMs: z.number(), flags: z.record(z.string(), z.object({ archived: z.boolean(), pinned: z.boolean() })),
});
const match = z.object({ type: z.literal("match"), data: z.object({ path: z.object({ text: z.string() }), lines: z.object({ text: z.string() }) }) });

export type Library = Awaited<ReturnType<typeof openLibrary>>;

export async function openLibrary(root: string) {
  const manifestFile = path.join(root, "manifest.json");
  const manifestMtimeMs = (await fs.stat(manifestFile)).mtimeMs;
  const entries = Object.values(manifest.parse(JSON.parse(await fs.readFile(manifestFile, "utf8"))).entries)
    .sort((a, b) => b.update_time - a.update_time);
  let stored = flagIndex.safeParse(await readDurable("browser-chat-library-flags")).data;
  if (stored?.manifestMtimeMs !== manifestMtimeMs) {
    console.log(`Reading the archive and pin flags of ${entries.length} conversation bodies.`);
    stored = { manifestMtimeMs, flags: {} };
    for (const entry of entries) {
      const flags = bodyFlags.parse(JSON.parse(await fs.readFile(path.join(root, entry.json_path), "utf8")));
      stored.flags[entry.conversation_id] = { archived: flags.is_archived === true, pinned: flags.is_starred === true };
    }
    await writeDurableNow("browser-chat-library-flags", stored);
  }
  const flags = stored.flags;
  const summaries = entries.map(entry => ({
    id: entry.conversation_id, title: entry.title, updatedAt: new Date(entry.update_time * 1000).toISOString(),
    projectId: projectPath.exec(entry.json_path)?.[2] ?? null, ...flags[entry.conversation_id]!,
  }));
  const bodyFile = new Map(entries.map(entry => [entry.conversation_id, path.join(root, entry.json_path)]));
  const byMarkdown = new Map(entries.map((entry, at) => [path.join(root, entry.markdown_path), summaries[at]!]));
  const projects = (await fs.readdir(path.join(root, "projects"))).flatMap(name => {
    const found = projectPath.exec(`projects/${name}/`);
    return found ? [{ id: found[2]!, name: found[1]! }] : [];
  });
  const rg = locateRipgrep();
  if (!rg) throw new Error("ripgrep is not installed. Run `node scripts/fetch-ripgrep.mjs`.");

  return {
    summaries, projects,
    async chat(id: string) {
      const file = bodyFile.get(id);
      return file ? browserChatBodyFrom(JSON.parse(await fs.readFile(file, "utf8")), id) : null;
    },
    async search(query: string, limit: number) {
      const needle = query.toLowerCase();
      const found = new Map(summaries.filter(item => item.title.toLowerCase().includes(needle)).slice(0, limit)
        .map(item => [item.id, { ...item, fragment: null as string | null }]));
      if (found.size >= limit) return [...found.values()];
      const child = spawn(rg, ["--json", "--ignore-case", "--fixed-strings", "--max-count", "1", "--glob", "conversation.md", "--", query, root],
        { stdio: ["ignore", "pipe", "inherit"] });
      const closed = once(child, "close");
      for await (const line of createInterface({ input: child.stdout })) {
        const hit = match.safeParse(JSON.parse(line)).data;
        const item = hit && byMarkdown.get(hit.data.path.text);
        if (!hit || !item || found.get(item.id)?.fragment) continue;
        const text = hit.data.lines.text.trim();
        const at = Math.max(0, text.toLowerCase().indexOf(needle) - 60);
        found.set(item.id, { ...item, fragment: text.slice(at, at + 200) });
        if (found.size >= limit) break;
      }
      child.kill();
      const [code] = await closed;
      if (code !== null && code > 1) throw new Error(`ripgrep ended with status ${code}.`);
      return [...found.values()];
    },
  };
}
