import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { CdpConnection, CdpPage } from "../src/main/scheduled/cdp.js";

if (process.argv.includes("--shared-owner")) {
  const { test } = await import("node:test");
  const { DEVTOOLS, extensionWorker, extensionRequest } = await import("./verify-chatgpt-backend-rate.mjs");
  const acceptanceStartedAt = Date.now();
  const runtime = await mkdtemp(path.join(os.tmpdir(), "cos-browser-chat-owner-"));
  const privateSocket = path.join(runtime, "cos-browser-chat", "http.sock");
  let sidecar: ReturnType<typeof spawn> | null = null;
  let worker: Awaited<ReturnType<typeof extensionWorker>> | null = null;
  let nonce: string | null = null;
  let ready = false;
  const recentJob: { value: { id: string; startedAt: number } | null } = { value: null };
  const requestSocket = (route: string, presented?: string, signal?: AbortSignal, timeoutMs = 165_000) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const request = http.request({ socketPath: privateSocket, path: route, method: "GET",
      headers: { host: "127.0.0.1:8780", ...(presented ? { "x-cos-chat": presented } : {}) },
      signal,
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.once("end", () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      response.once("error", reject);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`The private sidecar did not finish its real read within ${timeoutMs / 1000} seconds.`)));
    request.once("error", reject);
    request.end();
  });
  try {
    await test("fresh private sidecar and running app owner are available", { timeout: 30_000 }, async () => {
      const targets = await (await fetch(`${DEVTOOLS}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
      worker = await extensionWorker(targets);
      const baseline = await extensionRequest(worker, `/chatgpt-backend/requests?since=${Date.now() - 300_000}`);
      assert.equal(baseline.status, 200, "setup: the actual main app's authenticated request history is unavailable");
      assert(Array.isArray(baseline.body.requests), "setup: the main app returned no native request history");
      sidecar = spawn(process.execPath, ["--import", "tsx", "src/main/browser-chat/server.ts"], {
        cwd: process.cwd(), env: { ...process.env, XDG_RUNTIME_DIR: runtime }, stdio: "ignore",
      });
      const deadline = Date.now() + 15_000;
      for (;;) {
        assert.equal(sidecar.exitCode, null, "setup: the actual source sidecar exited before opening its private socket");
        assert.equal(sidecar.signalCode, null, "setup: the actual source sidecar stopped before opening its private socket");
        if (await lstat(privateSocket).catch(() => null)) break;
        assert(Date.now() < deadline, "setup: the actual source sidecar did not create its private socket");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const directory = await lstat(path.dirname(privateSocket));
      assert.equal(directory.uid, process.getuid?.());
      assert.equal(directory.mode & 0o077, 0);
      const index = await requestSocket("/");
      assert.equal(index.status, 200);
      nonce = /<meta\s+name="cos-chat-nonce"\s+content="([0-9a-f]{64})"/.exec(index.text)?.[1] ?? null;
      assert(nonce, "setup: the real private client did not supply its nonce");
      assert.equal((await requestSocket("/api/list")).status, 403, "the private sidecar accepted a read without its nonce");
      ready = true;
      console.log(JSON.stringify({ phase: "ready", source: "src/main/browser-chat/server.ts", pid: sidecar.pid }));
    });
    if (ready) await test("the fresh private sidecar reads through the running app's single request owner", { timeout: 180_000 }, async () => {
      assert(worker && nonce);
      const startedAt = Date.now();
      const response = await requestSocket("/api/list", nonce);
      assert.equal(response.status, 200,
        `the actual new-source private sidecar returned HTTP ${response.status} for /api/list: ${response.text.slice(0, 300)}`);
      const value = JSON.parse(response.text);
      const observed = await extensionRequest(worker, `/chatgpt-backend/requests?since=${startedAt - 30_000}`);
      assert.equal(observed.status, 200);
      const owned = observed.body.requests.filter((entry: { source: string; method: string; path: string; startedAt: number }) =>
        entry.source === "browser_chat" && entry.method === "GET" && entry.startedAt >= startedAt &&
        entry.path === "/backend-api/conversations?order=updated&limit=50&offset=0&is_archived=false");
      assert.equal(owned.length, 1, "the private sidecar's list read did not pass through the actual main app request owner exactly once");
      const job = owned[0];
      const captured = await extensionRequest(worker, `/chatgpt-backend/request?id=${encodeURIComponent(job.id)}`);
      assert.equal(captured.status, 200, "the actual main app did not retain the sidecar's completed native job");
      const result = captured.body.result;
      assert.equal(result.startedAt, job.startedAt);
      assert.equal(result.status, 200);
      assert.equal(result.error, null);
      const page = result.body;
      const next = page.offset + page.items.length;
      assert.deepEqual(value, { items: page.items.map((item: { id: string; title?: string | null; update_time?: string | null }) =>
        ({ id: item.id, title: item.title ?? null, updatedAt: item.update_time ?? null })),
        nextOffset: page.items.length && next < page.total ? next : null });
      const ordered = [...observed.body.requests].sort((left, right) => left.startedAt - right.startedAt);
      assert.equal(new Set(ordered.map(entry => entry.id)).size, ordered.length, "one physical request was recorded more than once");
      for (let index = 1; index < ordered.length; index++)
        assert(ordered[index].startedAt - ordered[index - 1].startedAt >= 30_000, "the private sidecar bypassed shared 30-second request starts");
      const stateDir = process.env.COS_STATE_DIR ?? path.join(process.env.COS_DATA_DIR ?? path.join(os.homedir(), ".config", "chat-on-steroids"), "state");
      const persisted = JSON.parse(await readFile(path.join(stateDir, "chatgpt-backend-request.json"), "utf8"));
      assert(persisted.lastStartedAt >= startedAt && persisted.lastStartedAt <= Date.now(), "the actual owner did not persist the sidecar request's pacing start");
      console.log(JSON.stringify({ ok: true, source: "browser_chat", job: job.id, startedAt: result.startedAt,
        finishedAt: result.finishedAt, status: result.status, rows: value.items.length }));
      recentJob.value = { id: job.id, startedAt: result.startedAt };
    });
    if (recentJob.value && process.argv.includes("--all-reads")) {
      const { z } = await import("zod");
      const { setTimeout: pause } = await import("node:timers/promises");
      const { backendResult } = await import("../src/main/scheduled/records.js");
      const decoded = <T,>(schema: import("zod").ZodType<T>, value: unknown, label: string): T => {
        const parsed = schema.safeParse(value);
        assert(parsed.success, `${label}: the actual response did not match its native schema`);
        return parsed.data;
      };
      const jsonValue = (text: string): unknown => {
        try { return JSON.parse(text) as unknown; } catch { throw new Error("The private sidecar returned invalid JSON."); }
      };
      const sameValue = (actual: unknown, expected: unknown, label: string) => {
        assert(isDeepStrictEqual(actual, expected), `${label}: the private response differs from the same retained native job`);
      };
      const grant = z.object({ id: z.string(), source: z.string(), method: z.string(), path: z.string(),
        startedAt: z.number(), finishedAt: z.number(), status: z.number(), error: z.string().nullable() });
      const history = async (since: number) => {
        assert(worker);
        const answer = await extensionRequest(worker, `/chatgpt-backend/requests?since=${since}`);
        assert.equal(answer.status, 200, "The main owner's authenticated request history is unavailable.");
        const rows = decoded(z.object({ requests: z.array(grant) }), answer.body, "native history").requests;
        const ordered = [...rows].sort((left, right) => left.startedAt - right.startedAt);
        assert.equal(new Set(ordered.map(entry => entry.id)).size, ordered.length, "A physical native job appears more than once.");
        for (let index = 1; index < ordered.length; index++)
          assert(ordered[index]!.startedAt - ordered[index - 1]!.startedAt >= 30_000, "Native requests bypassed the shared 30-second start spacing.");
        return ordered;
      };
      const captured = async (entry: { id: string; startedAt: number }) => {
        assert(worker);
        const answer = await extensionRequest(worker, `/chatgpt-backend/request?id=${encodeURIComponent(entry.id)}`);
        assert.equal(answer.status, 200, "The main owner did not retain the exact completed native job.");
        const result = decoded(z.object({ state: z.literal("done"), result: backendResult }), answer.body, "native job result").result;
        assert.equal(result.startedAt, entry.startedAt, "The retained result belongs to a different physical request.");
        return result;
      };
      type LocalRequest = (route: string, body?: unknown, authorised?: boolean, signal?: AbortSignal) => Promise<{ status: number; body: unknown }>;
      const fixture: { value: { conversation: string; messageId: string; foreignId: string; oldConversations: Set<string>; request: LocalRequest } | null } = { value: null };
      await test("all sidecar read classes have a verified finished fixture and real background load", { timeout: 30_000 }, async () => {
        assert(worker);
        const fixtureFlag = process.argv.indexOf("--fixture-run");
        const fixtureRun = fixtureFlag < 0 ? undefined : process.argv[fixtureFlag + 1];
        assert(typeof fixtureRun === "string" && /^sr_[A-Za-z0-9_-]{12}_[A-Za-z0-9]+$/.test(fixtureRun), "Pass --fixture-run with a finished disposable scheduled-check run ID.");
        const portAnswer = await worker.call("Runtime.evaluate", { expression: "chrome.storage.local.get('port').then(value => value.port)", awaitPromise: true, returnByValue: true });
        assert.equal(portAnswer.exceptionDetails, undefined, "The paired extension did not provide its bridge port.");
        const port = portAnswer.result.value;
        assert([8765, 8766, 8767, 8768, 8769].includes(port), "The paired bridge port is invalid.");
        const stateDir = process.env.COS_STATE_DIR ?? path.join(process.env.COS_DATA_DIR ?? path.join(os.homedir(), ".config", "chat-on-steroids"), "state");
        const credential = (await readFile(path.join(stateDir, "local-token"), "utf8")).trim();
        assert(credential.length > 0, "The existing owner-local credential is unavailable.");
        const request: LocalRequest = async (route, body, authorised = true, signal) => {
          const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: body === undefined ? "GET" : "POST", redirect: "error",
            headers: { ...(authorised ? { authorization: "Bearer " + credential } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
          return { status: response.status, body: await response.json().catch(() => null) as unknown };
        };
        const detail = await request(`/recurring-tasks/run?id=${encodeURIComponent(fixtureRun)}`);
        assert.equal(detail.status, 200, "The named disposable run is unavailable.");
        const { run } = decoded(z.object({ run: z.object({ id: z.string(),
          status: z.literal("finished"), title: z.string(), conversation: z.uuid(), messageId: z.uuid() }) }), detail.body, "finished disposable run");
        assert.equal(run.id, fixtureRun, "The actual owner returned a different disposable run.");
        assert(run.title.startsWith("Scheduled work check:"), "Only the disposable scheduled-check run may be used.");
        const saved = decoded(z.object({ runs: z.array(z.object({ status: z.string(), conversation: z.string().nullish(),
          messageId: z.string().nullish(), sentAt: z.number().nullish() })) }), jsonValue(await readFile(path.join(stateDir, "scheduled-runs.json"), "utf8")), "active run records");
        const oldConversations = new Set(saved.runs.filter(entry => ["sent", "working"].includes(entry.status) &&
          entry.conversation && entry.messageId && typeof entry.sentAt === "number" && entry.sentAt < Date.now() - 120_000).map(entry => entry.conversation!));
        assert(oldConversations.size >= 3 && !oldConversations.has(run.conversation), "Priority evidence requires three real old tracker conversations distinct from the disposable fixture.");
        const observed = await history(Date.now() - 300_000);
        const oldPolls = observed.filter(entry => entry.source === "scheduled_reader" && entry.method === "GET" && entry.status === 200 &&
          entry.error === null && oldConversations.has(/^\/backend-api\/conversation\/([^/?]+)\/stream_status$/.exec(entry.path)?.[1] ?? ""));
        assert(new Set(oldPolls.map(entry => entry.path)).size >= 2, "Recent successful native tracker polls are unavailable for priority evidence.");
        const foreign = oldPolls.at(-1)!;
        const result = await captured(foreign);
        assert.equal(result.status, 200);
        decoded(z.object({ status: z.enum(["IS_STREAMING", "IS_STOP_REQUESTED", "COMPLETE"]) }), result.body, "retained foreign tracker result");
        fixture.value = { conversation: run.conversation, messageId: run.messageId, foreignId: foreign.id, oldConversations, request };
        console.log(JSON.stringify({ phase: "all_reads_ready", run: run.id, conversation: run.conversation, foreignJob: foreign.id, oldTrackerConversations: oldConversations.size }));
      });
      const target = fixture.value;
      const deadline = acceptanceStartedAt + 8 * 165_000 + 2 * 30_000;
      if (target) await test("all private sidecar reads share native ownership and preserve the local credential boundary",
        { timeout: Math.max(1, deadline - Date.now()) }, async context => {
          assert(worker && nonce && recentJob.value);
          const denied = new Set<string>();
          const witnessed = new Set([recentJob.value.id]);
          const statusPath = `/backend-api/conversation/${target.conversation}/stream_status`;
          const missingId = randomUUID();
          assert.equal((await target.request(`/chatgpt-backend/request?id=${missingId}`, undefined, false, context.signal)).status, 401, "A missing credential was accepted.");
          assert.equal((await target.request("/chatgpt-backend/request", { id: missingId, path: statusPath, method: "GET" }, false, context.signal)).status, 401, "A request without its credential was admitted.");
          denied.add(missingId);
          assert.equal((await target.request("/chatgpt-backend/requests?since=0", undefined, true, context.signal)).status, 401, "The local credential enumerated private request history.");
          const refused = [
            { path: "/api/auth/session", method: "GET" },
            { path: `/backend-api/conversation/${target.conversation}`, method: "PATCH", body: { is_archived: true } },
            { path: "/backend-api/conversation/init", method: "POST", body: { gizmo_id: null, requested_default_model: null, conversation_id: null, timezone_offset_min: 0 } },
            { path: "https://example.invalid/backend-api/conversations?order=updated&limit=50&offset=0&is_archived=false", method: "GET" },
            { path: "//example.invalid/backend-api/conversations", method: "GET" },
            { path: "/backend-api/conversations?order=updated&limit=50&offset=0&is_archived=false&extra=true", method: "GET" },
            { path: "/backend-api/conversations?order=updated&limit=50&limit=50&offset=0&is_archived=false", method: "GET" },
            { path: `${statusPath}?extra=true`, method: "GET" },
            { path: "/backend-api/conversations/batch", method: "POST", body: { conversation_ids: [target.conversation], include_full_history: true } },
            { path: "/backend-api/conversations/batch", method: "POST", body: { conversation_ids: [target.conversation, target.conversation], include_full_history: false } },
            { path: "/backend-api/conversations/batch", method: "POST", body: { conversation_ids: ["invalid-id"], include_full_history: false } },
            { path: "/backend-api/conversations/batch", method: "POST", body: { conversation_ids: [], include_full_history: false } },
          ];
          for (const request of refused) {
            const id = randomUUID();
            denied.add(id);
            const answer = await target.request("/chatgpt-backend/request", { id, ...request }, true, context.signal);
            assert.equal(answer.status, 400, `The local boundary accepted forbidden ${request.method} ${request.path}.`);
            assert.equal((await target.request(`/chatgpt-backend/request?id=${id}`, undefined, true, context.signal)).status, 404, "A refused request created a retrievable job.");
          }
          assert.equal((await target.request(`/chatgpt-backend/request?id=${target.foreignId}`, undefined, true, context.signal)).status, 404, "The local credential retrieved a foreign-source job.");
          assert.equal((await target.request("/chatgpt-backend/request", { id: target.foreignId, path: statusPath, method: "GET" }, true, context.signal)).status, 409, "A local POST joined a foreign job by ID.");
          console.log(JSON.stringify({ phase: "local_boundary", deniedRequests: denied.size, foreignGet: 404, foreignPost: 409 }));
          const spoofId = randomUUID();
          const accepted = await target.request("/chatgpt-backend/request", { id: spoofId, path: statusPath, method: "GET", source: "scheduled_reader", priority: "background" }, true, context.signal);
          assert.equal(accepted.status, 202);
          assert.equal(decoded(z.object({ id: z.string(), state: z.literal("pending") }), accepted.body, "local accepted job").id, spoofId);
          const acceptedAt = Date.now();
          const priorityDeadline = Math.min(deadline, acceptedAt + 165_000);
          const background = new Set<string>();
          const classified = new Set<string>();
          for (;;) {
            context.signal.throwIfAborted();
            const observed = await history(acceptedAt - 30_000);
            const own = observed.find(entry => entry.id === spoofId);
            const preceding = observed.filter(entry => entry.startedAt > acceptedAt && (!own || entry.startedAt < own.startedAt));
            let pendingEvidence = false;
            for (const entry of preceding) {
              if (entry.source !== "scheduled_reader" || classified.has(entry.id)) continue;
              let oldPoll = entry.method === "GET" && target.oldConversations.has(/^\/backend-api\/conversation\/([^/?]+)\/stream_status$/.exec(entry.path)?.[1] ?? "");
              if (entry.method === "POST" && entry.path === "/backend-api/conversations/batch") {
                if (!entry.finishedAt) { pendingEvidence = true; continue; }
                if (entry.status === 200 && entry.error === null) {
                  const result = await captured(entry);
                  const rows = decoded(z.array(z.object({ id: z.string() })), result.body, "native background metadata");
                  oldPoll = rows.length > 0 && rows.every(row => target.oldConversations.has(row.id));
                }
              }
              classified.add(entry.id);
              if (oldPoll) background.add(entry.id);
            }
            let consecutive: Array<ReturnType<typeof grant.parse>> = [];
            for (const entry of preceding) {
              const prior = consecutive.at(-1);
              if (!background.has(entry.id) || (prior && entry.startedAt - prior.startedAt >= 60_000)) consecutive = [];
              if (background.has(entry.id)) consecutive.push(entry);
              assert(consecutive.length < 3, "Untrusted background priority delayed the local foreground job behind three consecutive old tracker grants.");
            }
            const answer = await target.request(`/chatgpt-backend/request?id=${spoofId}`, undefined, true, context.signal);
            assert([200, 202].includes(answer.status), "The local accepted job identity was lost.");
            if (own && answer.status === 200 && !pendingEvidence) {
              assert.equal(own.source, "browser_chat", "Untrusted source metadata escaped the local parser.");
              assert.equal(own.method, "GET");
              assert.equal(own.path, statusPath);
              const result = decoded(z.object({ state: z.literal("done"), result: backendResult }), answer.body, "owned local job result").result;
              assert.equal(result.startedAt, own.startedAt);
              assert.equal(result.status, 200);
              assert(result.error === null, "The exact local job ended with a native transport error.");
              assert(result.jsonError === null, "The exact local job returned malformed native JSON.");
              assert.equal(decoded(z.object({ status: z.literal("COMPLETE") }), result.body, "finished disposable status").status, "COMPLETE");
              sameValue(result, await captured(own), "local/extension views of the same physical job");
              witnessed.add(spoofId);
              console.log(JSON.stringify({ phase: "untrusted_metadata", job: spoofId, source: own.source, startedAt: own.startedAt, dispatchWaitMs: own.startedAt - acceptedAt }));
              break;
            }
            if (Date.now() >= priorityDeadline) throw Object.assign(new Error("Native local-priority observation was unavailable within its fixed bound."), { code: "NATIVE_OBSERVATION_UNAVAILABLE" });
            await pause(500, undefined, { signal: context.signal });
          }
          let lastReadSubmittedAt = acceptedAt;
          const sidecarRead = async (route: string, expected: Array<{ method: string; path: string }>) => {
            let submittedAt = Date.now();
            let response = await requestSocket(route, nonce!, context.signal, 165_000 * expected.length);
            while (response.status === 429) {
              const hold = decoded(z.object({ retryAt: z.number().int() }), jsonValue(response.text), "observed native read hold");
              assert(hold.retryAt > Date.now() && hold.retryAt + 100 < deadline, "The real read hold is outside this acceptance window.");
              console.log(JSON.stringify({ phase: "observed_read_hold", route, retryAt: hold.retryAt }));
              await pause(hold.retryAt - Date.now() + 100, undefined, { signal: context.signal });
              submittedAt = Date.now();
              response = await requestSocket(route, nonce!, context.signal, 165_000 * expected.length);
              if (route !== `/api/chat?id=${target.conversation}`) break;
            }
            assert.equal(response.status, 200, `The real private ${route} read did not complete successfully.`);
            lastReadSubmittedAt = submittedAt;
            const observed = await history(acceptanceStartedAt - 30_000);
            const native: unknown[] = [];
            for (const request of expected) {
              const matches = observed.filter(entry => entry.source === "browser_chat" && entry.method === request.method && entry.path === request.path && entry.startedAt >= submittedAt);
              assert.equal(matches.length, 1, "The sidecar read lacks one exact main-owned physical request.");
              const entry = matches[0]!;
              assert(!witnessed.has(entry.id), "A separate sidecar operation reused another accepted job identity.");
              const result = await captured(entry);
              assert.equal(result.status, 200);
              assert(result.error === null, "The exact sidecar job ended with a native transport error.");
              assert(result.jsonError === null, "The exact sidecar job returned malformed native JSON.");
              assert.equal(result.heldUntil, null);
              witnessed.add(entry.id);
              native.push(result.body);
              console.log(JSON.stringify({ phase: "sidecar_read", route, job: entry.id, method: entry.method, path: entry.path, startedAt: entry.startedAt, finishedAt: result.finishedAt }));
            }
            return { value: jsonValue(response.text), native };
          };
          const summary = z.object({ id: z.uuid(), title: z.string().nullish(), update_time: z.string().nullish() });
          const summaries = (items: Array<ReturnType<typeof summary.parse>>) => items.map(item => ({ id: item.id, title: item.title ?? null, updatedAt: item.update_time ?? null }));
          const archived = await sidecarRead("/api/list?archived=true", [{ method: "GET", path: "/backend-api/conversations?order=updated&limit=50&offset=0&is_archived=true" }]);
          const archivedPage = decoded(z.object({ items: z.array(summary), offset: z.number(), total: z.number() }), archived.native[0], "native archived page");
          const nextOffset = archivedPage.offset + archivedPage.items.length;
          sameValue(archived.value, { items: summaries(archivedPage.items), nextOffset: archivedPage.items.length && nextOffset < archivedPage.total ? nextOffset : null }, "archived list");
          const projects = await sidecarRead("/api/projects", [{ method: "GET", path: "/backend-api/gizmos/snorlax/sidebar?limit=50&conversations_per_gizmo=0" }]);
          const projectPage = decoded(z.object({ items: z.array(z.object({ gizmo: z.object({ gizmo: z.object({ id: z.string(), display: z.object({ name: z.string() }) }) }) })), cursor: z.string().nullish() }), projects.native[0], "native project sidebar");
          const projectItems = projectPage.items.map(item => ({ id: item.gizmo.gizmo.id, name: item.gizmo.gizmo.display.name }));
          sameValue(projects.value, { items: projectItems, nextCursor: projectPage.cursor ?? null }, "project sidebar");
          const project = projectItems.find(item => /^g-[A-Za-z0-9_-]{1,100}$/.test(item.id));
          assert(project, "A real native project is required to exercise project conversations.");
          const projectChats = await sidecarRead(`/api/project?id=${encodeURIComponent(project.id)}`, [{ method: "GET", path: `/backend-api/gizmos/${encodeURIComponent(project.id)}/conversations?cursor=0` }]);
          const projectBody = decoded(z.object({ items: z.array(summary), cursor: z.string().nullish() }), projectChats.native[0], "native project conversations");
          sameValue(projectChats.value, { items: summaries(projectBody.items), nextCursor: projectBody.cursor ?? null }, "project conversations");
          const body = await sidecarRead(`/api/chat?id=${target.conversation}`, [{ method: "GET", path: `/backend-api/conversation/${target.conversation}` }]);
          const graph = decoded(z.object({ conversation_id: z.uuid(), current_node: z.string().nullish(), mapping: z.record(z.string(), z.unknown()),
            title: z.string().nullish(), update_time: z.number().nullish(), is_read_only: z.boolean().nullish() }), body.native[0], "native conversation graph");
          assert.equal(graph.conversation_id, target.conversation);
          const message = z.object({ id: z.string(), author: z.object({ role: z.string().nullish() }).nullish(),
            content: z.object({ content_type: z.string().nullish(), parts: z.array(z.unknown()).nullish(), text: z.string().nullish() }).nullish(),
            metadata: z.object({ is_visually_hidden_from_conversation: z.unknown().optional(), is_visually_hidden: z.unknown().optional(), is_user_system_message: z.unknown().optional() }).nullish(),
            channel: z.string().nullish(), recipient: z.string().nullish() });
          const chain: Array<ReturnType<typeof message.parse>> = [];
          const visited = new Set<string>();
          for (let id = graph.current_node; id;) {
            assert(!visited.has(id), "The actual native graph has cyclic parent ancestry.");
            visited.add(id);
            const node = decoded(z.object({ parent: z.string().nullish(), message: message.nullish() }), graph.mapping[id], "native parent node");
            if (node.message) chain.unshift(node.message);
            id = node.parent;
          }
          assert(chain.some(item => item.id === target.messageId && item.author?.role === "user"), "The actual branch lacks the fixture's accepted native message.");
          const messages = chain.flatMap(item => {
            const role = item.author?.role;
            if ((role !== "user" && role !== "assistant") || item.metadata?.is_visually_hidden_from_conversation || item.metadata?.is_visually_hidden ||
                item.metadata?.is_user_system_message || item.channel === "analysis" || (role === "assistant" && item.recipient !== "all")) return [];
            const content = item.content;
            if (!content || !["text", "multimodal_text", "code", "system_error"].includes(content.content_type ?? "")) return [];
            const text = content.parts ? content.parts.map(part => typeof part === "string" ? part : "[Attachment]").join("\n") : content.text ?? "";
            return text ? [{ id: item.id, role, text }] : [];
          });
          sameValue(body.value, { id: graph.conversation_id, title: graph.title ?? null, updatedAt: typeof graph.update_time === "number" ? Math.round(graph.update_time * 1000) : null,
            readOnly: graph.is_read_only === true, messages }, "native current-branch transcript");
          const status = await sidecarRead(`/api/status?id=${target.conversation}`, [{ method: "GET", path: statusPath }, { method: "POST", path: "/backend-api/conversations/batch" }]);
          const stream = decoded(z.object({ status: z.literal("COMPLETE") }), status.native[0], "native completed status");
          const metadata = decoded(z.array(z.object({ id: z.uuid(), update_time: z.string() })), status.native[1], "native fixture metadata");
          assert.equal(metadata.length, 1);
          assert.equal(metadata[0]!.id, target.conversation);
          sameValue(status.value, { state: stream.status, updatedAt: Date.parse(metadata[0]!.update_time) }, "conversation status");
          const observed = await history(acceptanceStartedAt - 30_000);
          assert(!observed.some(entry => denied.has(entry.id)), "A rejected local request reached the native backend.");
          assert.equal((await target.request(`/chatgpt-backend/request?id=${target.foreignId}`, undefined, true, context.signal)).status, 404);
          const stateDir = process.env.COS_STATE_DIR ?? path.join(process.env.COS_DATA_DIR ?? path.join(os.homedir(), ".config", "chat-on-steroids"), "state");
          const persisted = decoded(z.object({ lastStartedAt: z.number().int() }), jsonValue(await readFile(path.join(stateDir, "chatgpt-backend-request.json"), "utf8")), "durable pacing start");
          assert(persisted.lastStartedAt >= lastReadSubmittedAt && persisted.lastStartedAt <= Date.now());
          console.log(JSON.stringify({ ok: true, readClasses: ["recent", "archived", "projects", "project_conversations", "conversation_body", "stream_status", "metadata_batch"],
            witnessedJobs: witnessed.size, rejectedRequests: denied.size, transcriptMessages: messages.length, elapsedMs: Date.now() - acceptanceStartedAt }));
        });
    }
  } finally {
    worker?.close();
    if (sidecar && sidecar.exitCode === null && sidecar.signalCode === null) {
      const exited = once(sidecar, "exit");
      sidecar.kill("SIGTERM");
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
      if (timer) clearTimeout(timer);
      if (sidecar.exitCode === null && sidecar.signalCode === null) {
        sidecar.kill("SIGKILL");
        await exited;
      }
    }
    await rm(runtime, { recursive: true, force: true });
  }
} else {
const browser = process.env.COS_BROWSER_CHAT_CHROME;
if (!browser) throw new Error("Set COS_BROWSER_CHAT_CHROME to a Chrome executable.");
const send = process.argv.includes("--send");
const origin = "http://127.0.0.1:8780";
const rack = process.argv.includes("--rack");
const socketPath = path.join(process.env.XDG_RUNTIME_DIR || "/run/user/" + process.getuid?.(), "cos-browser-chat", "http.sock");
const temp = await mkdtemp(path.join(os.tmpdir(), "cos-browser-chat-live-"));
const proof = randomBytes(32).toString("hex");
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const relay = rack ? http.createServer((req, res) => {
  if (req.headers["x-cos-test"] !== proof) { res.writeHead(403).end(); return; }
  const headers = { ...req.headers };
  delete headers["x-cos-test"];
  const upstream = http.request({ socketPath, path: req.url, method: req.method, headers }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res);
  });
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
}) : null;
let chrome: ReturnType<typeof spawn> | null = null;
let connection: CdpConnection | null = null;
try {
  if (relay) { relay.listen(8780, "127.0.0.1"); await once(relay, "listening"); }
  chrome = spawn(browser, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + temp,
    "--no-first-run", "--disable-dev-shm-usage", "--disable-gpu", "--disable-background-networking", "--disable-component-update", ...(rack ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
  let port = 0;
  for (let i = 0; i < 40; i++) {
    if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error("Isolated test browser exited during startup.");
    const contents = await readFile(path.join(temp, "DevToolsActivePort"), "utf8").catch(() => "");
    if (contents) { port = Number(contents.split("\n")[0]); break; }
    await pause(500);
  }
  if (!port) throw new Error("Isolated browser did not start.");
  const opened = await CdpConnection.open(port);
  if (!opened.ok) throw new Error("Isolated browser connection failed.");
  connection = opened.connection;
  const made = await CdpPage.open(connection);
  if (!made.ok) throw new Error("Isolated browser page could not be opened.");
  const page = made.page;
  if (relay) assert((await page.send("Network.setExtraHTTPHeaders", { headers: { "X-Cos-Test": proof } })).ok);
  assert((await page.send("Page.navigate", { url: origin })).ok);
  const evaluate = async (expression: string) => {
    const result = await page.evaluate(expression);
    if (!result.ok) throw new Error("Browser evaluation failed: " + result.kind);
    return result.value;
  };
  const wait = async (label: string, expression: string, timeout = 180_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(expression).catch(() => false)) { console.log(label + ": passed"); return; }
      await pause(500);
    }
    const status = await evaluate("document.querySelector('#error:not([hidden])')?.innerText || document.querySelector('#list-status')?.innerText || document.querySelector('#receipt:not([hidden])')?.innerText || ''").catch(() => "");
    throw new Error(label + " did not pass; UI status: " + String(status).slice(0, 300));
  };
  await wait("Live sidebar", "document.querySelectorAll('#list .chat-row').length > 0");
  assert.equal(await evaluate("fetch('/api/list').then(r=>r.status)"), 403);
  assert.equal(await evaluate("fetch('/api/unknown',{headers:{'x-cos-chat':document.querySelector('meta[name=cos-chat-nonce]').content}}).then(r=>r.status)"), 404);
  console.log("Missing nonce and unknown route rejected");
  await evaluate("document.querySelector('[data-list=archived]').click()");
  await wait("Archived sidebar", "state.mode==='archived' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .chat-row').length>0");
  await evaluate("document.querySelector('[data-list=projects]').click()");
  await wait("Project sidebar", "state.mode==='projects' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .project').length>0");
  await evaluate("document.querySelector('#list .project').click()");
  await wait("Project conversations", "state.mode==='project' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .chat-row').length>0");
  await evaluate("document.querySelector('[data-list=recent]').click()");
  await wait("Recent sidebar again", "state.mode==='recent' && !document.querySelector('#more').disabled && document.querySelectorAll('#list .chat-row').length>0");
  await evaluate("document.querySelector('#list .chat-row').click()");
  await wait("Selected conversation", "state.ready && state.view?.id === state.id && state.view.messages.length === document.querySelectorAll('#transcript .message').length");
  await evaluate("document.querySelectorAll('#list .chat-row')[1].click()");
  await wait("Second selected conversation", "state.ready && state.view?.id === state.id && state.view.messages.every((m,i)=>document.querySelectorAll('#transcript .message')[i]?.dataset.messageId===m.id)");
  if (send) {
    const marker = "COS_BROWSER_TEST_" + randomBytes(8).toString("hex");
    await evaluate("document.querySelector('#new').click()");
    await evaluate("document.querySelector('#message').value=" + JSON.stringify("Reply with exactly " + marker + " and nothing else.") + ";document.querySelector('#message').dispatchEvent(new Event('input'));document.querySelector('#send').click()");
    await wait("New conversation delivered", "Boolean(state.id && !state.pending)", 240_000);
    await wait("New reply displayed", "state.view?.messages.some(m=>m.role==='assistant' && m.text.includes(" + JSON.stringify(marker) + "))", 120_000);
    const id = await evaluate("state.id");
    await wait("New conversation in live sidebar", "state.rows.has(state.id)", 60_000);
    await wait("Ready for follow-up", "!state.generating && state.ready");
    await evaluate("document.querySelector('#message').value=" + JSON.stringify("Reply with exactly " + marker + "_SECOND and nothing else.") + ";document.querySelector('#message').dispatchEvent(new Event('input'));document.querySelector('#send').click()");
    await wait("Follow-up delivered", "!state.pending && state.id===" + JSON.stringify(id), 240_000);
    await wait("Follow-up reply displayed", "state.view?.messages.some(m=>m.role==='assistant' && m.text.includes(" + JSON.stringify(marker + "_SECOND") + "))", 120_000);
  }
  await page.close();
} finally {
  connection?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill("SIGTERM");
    await Promise.race([once(chrome, "exit"), pause(5_000)]);
    if (chrome.exitCode === null) chrome.kill("SIGKILL");
  }
  if (relay) { relay.closeAllConnections(); relay.close(); }
  await rm(temp, { recursive: true, force: true });
}
}
