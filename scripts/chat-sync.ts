import { readFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";

const terminal = z.object({
  kind: z.literal("sync"), phase: z.literal("ended"), id: z.uuid(),
  listed: z.number().nullable(), read: z.number(), remaining: z.number(),
  error: z.string().nullable(),
});
async function main() {
  const started = performance.now();
  let id: string | null = null;
  let events: IncomingMessage | undefined;
  let result: z.infer<typeof terminal> | undefined;
  let error: string | null = null;
  try {
    const runtime = process.env.XDG_RUNTIME_DIR;
    if (!runtime) throw new Error("XDG_RUNTIME_DIR is required.");
    const dir = path.join(runtime, "cos-browser-chat");
    const key = readFileSync(path.join(dir, "key"), "utf8");
    const socketPath = path.join(dir, "http.sock");
    const headers = { host: "127.0.0.1:8780", "x-cos-chat": key, "content-type": "application/json" };
    function send(route: string, method: string, payload?: string) {
      return new Promise<IncomingMessage>((resolve, reject) => {
        request({ socketPath, path: route, method, headers }, resolve)
          .on("error", reject).end(payload);
      });
    }
    events = await send("/api/events?key=" + encodeURIComponent(key), "GET");
    if (events.statusCode !== 200) throw new Error("Event subscription refused.");
    const response = await send("/api/sync", "POST", JSON.stringify({ scope: "list", origin: "scheduled" }));
    let text = "";
    response.setEncoding("utf8");
    for await (const chunk of response) text += chunk;
    if (response.statusCode !== 202) throw new Error("Service refused scheduled synchronization (HTTP " + response.statusCode + ").");
    id = z.object({ id: z.uuid() }).parse(JSON.parse(text)).id;
    for await (const line of createInterface({ input: events })) {
      if (!line.startsWith("data: ")) continue;
      const event = terminal.safeParse(JSON.parse(line.slice(6)));
      if (event.success && event.data.id === id) {
        result = event.data;
        error = result.error;
        break;
      }
    }
    if (!result) throw new Error("Event stream closed.");
  } catch (cause) {
    error = (id ? "Synchronization outcome unknown. " : "Synchronization did not start. ") +
      (cause instanceof Error ? cause.message : String(cause));
  } finally {
    events?.destroy();
  }
  console.log(JSON.stringify({
    id, listed: result?.listed ?? null, read: result?.read ?? null,
    remaining: result?.remaining ?? null, elapsedMs: Math.round(performance.now() - started), error,
  }));
  if (error !== null) process.exitCode = 1;
}

void main();
