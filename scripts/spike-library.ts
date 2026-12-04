import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

const [source, target, chat] = process.argv.slice(2);
if (!source || !target || !chat) {
  console.error("Usage: spike-library.ts EXPORT_LIBRARY_ROOT SUBSET_DIRECTORY COS_SPIKE_CHAT");
  process.exit(2);
}
if (existsSync(target)) {
  console.error(`${target} exists. Move it to the trash, then build again.`);
  process.exit(2);
}

type Entry = { conversation_id: string; update_time: number; json_path: string; markdown_path?: string };
const manifest: { entries: Record<string, Entry> } = JSON.parse(readFileSync(path.join(source, "manifest.json"), "utf8"));
const entries = Object.entries(manifest.entries).toSorted((a, b) => b[1].update_time - a[1].update_time);
const project = (entry: Entry) => /^projects\/[^/]+\//.exec(entry.json_path)?.[0] ?? null;
const chosen = new Set<string>(entries.filter(([, entry]) => entry.conversation_id === chat).map(([key]) => key));
if (chosen.size === 0) {
  console.error(`The manifest of ${source} has no entry for ${chat}.`);
  process.exit(1);
}
const recents: string[] = [];
const pinned: string[] = [];
const archived: string[] = [];
const full = () => recents.length === 110 && pinned.length === 10 && archived.length === 10;
void (async () => {
  for (let read = 0; read < entries.length && !full(); read += 16) {
    const batch = entries.slice(read, read + 16);
    const bodies = await Promise.all(batch.map(([, entry]) => readFile(path.join(source, entry.json_path), "utf8")));
    batch.forEach(([key, entry], index) => {
      const isArchived = bodies[index]!.includes('"is_archived": true');
      const isStarred = bodies[index]!.includes('"is_starred": true');
      const list = isArchived ? archived : isStarred ? pinned : project(entry) ? null : recents;
      if (list && list.length < (list === recents ? 110 : 10)) list.push(key);
    });
    console.error(`${Math.min(read + 16, entries.length)} of ${entries.length} chats read`);
  }
  const projectNewest = new Map<string, string>();
  for (const [key, entry] of entries) {
    const folder = project(entry);
    if (folder && !projectNewest.has(folder)) projectNewest.set(folder, key);
  }
  for (const key of [...recents, ...pinned, ...archived]) chosen.add(key);
  for (const key of projectNewest.values()) chosen.add(key);

  mkdirSync(target, { recursive: true, mode: 0o700 });
  chmodSync(target, 0o700);
  for (const name of readdirSync(path.join(source, "projects"))) mkdirSync(path.join(target, "projects", name), { recursive: true });
  mkdirSync(path.join(target, "conversations"), { recursive: true });
  for (const key of chosen) {
    const entry = manifest.entries[key]!;
    for (const file of [entry.json_path, entry.markdown_path].filter(file => file !== undefined)) {
      mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
      copyFileSync(path.join(source, file), path.join(target, file));
    }
  }
  writeFileSync(path.join(target, "manifest.json"), `${JSON.stringify({ ...manifest, entries: Object.fromEntries(Object.entries(manifest.entries).filter(([key]) => chosen.has(key))) }, null, 2)}\n`);
  console.log(`${chosen.size} chats in ${target}: ${recents.length} recent, ${pinned.length} pinned, ${archived.length} archived, ${projectNewest.size} in projects.`);
})();
