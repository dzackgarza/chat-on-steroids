async function removeTabKeepingBrowser(tabIds) {
  const closing = new Set(Array.isArray(tabIds) ? tabIds : [tabIds]);
  const tabs = await chrome.tabs.query({});
  if (tabs.length > 0 && tabs.every((tab) => closing.has(tab.id))) {
    await chrome.tabs.create({ url: "about:blank", active: false });
  }
  await chrome.tabs.remove(tabIds);
}

const PORTS = [8765, 8766, 8767, 8768, 8769];
const HELLO_TIMEOUT_MS = 1200;
const REQUEST_TIMEOUT_MS = 10_000;

const BRIDGE_PROTOCOL = 9;

const MAX_JOURNAL = 4000;
const MAX_JOURNAL_BYTES = 4 * 1024 * 1024;
const BATCH = 100;
const RETRY_ALARM = "clf-bridge-drain";
const WORKSTREAM_ALARM = "clf-workstream-recovery";
const WORKSTREAM_ROUTE_RECONCILE_MS = 30 * 60 * 1000;
let archivingWorkstreams = false;
let workstreamRouteReconcileWork = null;
const workstreamUnresponsiveProbeTabs = new Map();
let retryAlarmScheduled = false;

let port = null;
let token = null;
let loaded = false;
let loading = null;

let disconnected = false;
let connectionEpoch = 0;

let pairing = null;
let pairingEpoch = -1;
let pairingReconnect = false;
let pairingError = null;

let portCheckedAt = 0;
let portCompatible = null;
let appVersion = null;
let appProtocol = null;
const PORT_TRUST_MS = 30_000;

let journal = [];
let drainWork = null;

let delivery = {
  at: 0,
  ok: null,
  events: 0,
  total: 0,
  conversationId: null,
  status: 0,
  error: null,
};
let closeOutbox = [];
let closing = false;
let commandAckOutbox = [];
let ackingCommands = false;

let tabConversations = {};
let tabDocuments = {};
let tabEpochs = {};
let retiredDocuments = {};
let terminalDocuments = {};

let settled = [];
let deferredRevivals = [];
const deferredRevivalOffers = new Map();
let revivalPreferences = {};

function load() {
  if (loaded) return Promise.resolve();
  if (!loading) {
    loading = loadOnce().finally(() => {
      loading = null;
    });
  }
  return loading;
}

async function loadOnce() {
  const stored = await chrome.storage.local.get([
    "port",
    "token",
    "disconnected",
    "deferredRevivals",
    "commandAckOutbox",
    "backendOperations",
  ]);
  port = typeof stored.port === "number" ? stored.port : null;
  token = typeof stored.token === "string" ? stored.token : null;
  disconnected = stored.disconnected === true;
  deferredRevivals = Array.isArray(stored.deferredRevivals)
    ? stored.deferredRevivals.slice(-100)
    : [];
  backgroundOperations.clear();
  if (Array.isArray(stored.backendOperations)) {
    for (const operation of stored.backendOperations) {
      if (
        typeof operation?.id !== "string" ||
        typeof operation?.kind !== "string"
      )
        continue;
      backgroundOperations.set(operation.id, {
        kind: operation.kind,
        input: operation.input,
        result: operation.result || null,
      });
    }
  }
  const live = await chrome.storage.session.get([
    "settled",
    "journal",
    "tabConversations",
    "tabDocuments",
    "tabEpochs",
    "retiredDocuments",
    "terminalDocuments",
    "closeOutbox",
    "commandAckOutbox",
    "revivalPreferences",
    "delivery",
    "commandTabs",
  ]);
  settled = Array.isArray(live.settled) ? live.settled : [];
  journal = Array.isArray(live.journal) ? live.journal : [];
  tabConversations =
    live.tabConversations &&
    typeof live.tabConversations === "object" &&
    !Array.isArray(live.tabConversations)
      ? { ...live.tabConversations }
      : {};
  tabDocuments =
    live.tabDocuments && typeof live.tabDocuments === "object"
      ? { ...live.tabDocuments }
      : {};
  tabEpochs =
    live.tabEpochs && typeof live.tabEpochs === "object"
      ? { ...live.tabEpochs }
      : {};
  retiredDocuments =
    live.retiredDocuments && typeof live.retiredDocuments === "object"
      ? { ...live.retiredDocuments }
      : {};
  terminalDocuments =
    live.terminalDocuments && typeof live.terminalDocuments === "object"
      ? { ...live.terminalDocuments }
      : {};
  closeOutbox = Array.isArray(live.closeOutbox)
    ? live.closeOutbox.slice(-200)
    : [];
  commandAckOutbox = Array.isArray(stored.commandAckOutbox)
    ? stored.commandAckOutbox.slice(-200)
    : Array.isArray(live.commandAckOutbox)
      ? live.commandAckOutbox.slice(-200)
      : [];
  revivalPreferences =
    live.revivalPreferences &&
    typeof live.revivalPreferences === "object" &&
    !Array.isArray(live.revivalPreferences)
      ? { ...live.revivalPreferences }
      : {};
  if (
    live.delivery &&
    typeof live.delivery === "object" &&
    !Array.isArray(live.delivery)
  ) {
    delivery = { ...delivery, ...live.delivery };
  }
  commandTabs.clear();
  if (Array.isArray(live.commandTabs)) {
    for (const entry of live.commandTabs) {
      const tabId = Number(entry?.tabId);
      const openedAt = Number(entry?.openedAt);
      const commandId =
        typeof entry?.commandId === "string" ? entry.commandId : "";
      if (!Number.isInteger(tabId) || !Number.isFinite(openedAt) || !commandId)
        continue;
      const redeemedAt = Number(entry?.redeemedAt);
      commandTabs.set(
        tabId,
        Number.isFinite(redeemedAt)
          ? { commandId, openedAt, redeemedAt }
          : { commandId, openedAt },
      );
    }
  }
  for (const [tabId, entry] of pendingCommandTabs) {
    if (!commandTabs.has(tabId)) commandTabs.set(tabId, entry);
  }
  pendingCommandTabs.clear();
  loaded = true;
  for (const [id, operation] of backgroundOperations) {
    if (!operation.result) void runBackgroundOperation(id);
  }
}

async function persist() {
  await chrome.storage.local.set({ port, token, disconnected });
}

let liveWriteQueue = Promise.resolve();

function persistLive() {
  const write = liveWriteQueue.then(() =>
    Promise.all([
      chrome.storage.session.set({
        settled: settled.slice(-40),
        tabConversations,
        tabDocuments,
        tabEpochs,
        retiredDocuments,
        terminalDocuments,
        closeOutbox: closeOutbox.slice(-200),
        commandAckOutbox: commandAckOutbox.slice(-200),
        revivalPreferences,
        delivery,
      }),
      chrome.storage.local.set({
        commandAckOutbox: commandAckOutbox.slice(-200),
        deferredRevivals: deferredRevivals.slice(-100),
      }),
    ]),
  );
  liveWriteQueue = write.then(
    () => undefined,
    () => undefined,
  );
  return write;
}

let durabilityGap = false;
let journalWriteQueue = Promise.resolve();

async function persistJournalNow() {
  try {
    await chrome.storage.session.set({ journal });
    durabilityGap = false;
    return true;
  } catch {
    makeRoom(true);
    try {
      await chrome.storage.session.set({ journal });
      durabilityGap = false;
      return true;
    } catch (err) {
      if (!durabilityGap) {
        durabilityGap = true;
        journal.push(
          gapEntry(
            journal.length > 0 ? journal[journal.length - 1] : null,
            "chat_error",
            "⚠ The browser refused to store this extension’s pending observations. Until the app accepts them they exist only in memory, so closing the browser or reloading the extension would lose them.",
          ),
        );
      }
      return false;
    }
  }
}

function persistJournal() {
  const write = journalWriteQueue.then(() => persistJournalNow());
  journalWriteQueue = write.then(
    () => undefined,
    () => undefined,
  );
  return write;
}

const ESSENTIAL = new Set([
  "user_message",
  "assistant_message",
  "chat_error",
  "turn_start",
  "turn_end",
]);

const sizeCache = new WeakMap();
const utf8 = new TextEncoder();

function sizeOf(entry) {
  const cached = sizeCache.get(entry);
  if (typeof cached === "number") return cached;
  let bytes = 500;
  try {
    bytes = utf8.encode(JSON.stringify(entry)).byteLength;
  } catch {}
  sizeCache.set(entry, bytes);
  return bytes;
}

function totalBytes() {
  if (journal.length === 0) return 2;
  let sum = 2 + journal.length - 1;
  for (const entry of journal) sum += sizeOf(entry);
  return sum;
}

function routeOf(entry) {
  return {
    conversationId:
      entry && typeof entry.conversationId === "string"
        ? entry.conversationId
        : null,
    provisional:
      entry && typeof entry.provisional === "string" ? entry.provisional : null,
    agent: entry && typeof entry.agent === "string" ? entry.agent : null,
    agentCommandId:
      entry && typeof entry.agentCommandId === "string"
        ? entry.agentCommandId
        : null,
  };
}

function routeKey(entry) {
  const route = routeOf(entry);
  return JSON.stringify([
    route.conversationId,
    route.provisional,
    route.agent,
    route.agentCommandId,
  ]);
}

function gapEntry(source, kind, text) {
  return {
    ...routeOf(source),
    gap: true,
    event: { kind, time: Date.now(), text },
  };
}

function makeRoom(tighten = false) {
  const countCap = tighten ? Math.floor(MAX_JOURNAL * 0.75) : MAX_JOURNAL;
  const byteCap = tighten
    ? Math.floor(MAX_JOURNAL_BYTES * 0.75)
    : MAX_JOURNAL_BYTES;
  let bytes = totalBytes();
  const fits = () => journal.length <= countCap && bytes <= byteCap;
  if (fits()) return;

  const removeAt = (index) => {
    const before = journal.length;
    const [entry] = journal.splice(index, 1);
    if (!entry) return null;
    bytes -= sizeOf(entry) + (before > 1 ? 1 : 0);
    return entry;
  };
  const insertAt = (index, entry) => {
    const comma = journal.length > 0 ? 1 : 0;
    journal.splice(Math.min(index, journal.length), 0, entry);
    bytes += sizeOf(entry) + comma;
  };
  const setGapText = (gap, text) => {
    const before = sizeOf(gap);
    gap.event.text = text;
    sizeCache.delete(gap);
    bytes += sizeOf(gap) - before;
  };

  const progressGaps = new Map();
  let progressAt = 0;
  while (!fits()) {
    while (
      progressAt < journal.length &&
      (journal[progressAt].gap || ESSENTIAL.has(journal[progressAt].event.kind))
    ) {
      progressAt++;
    }
    if (progressAt >= journal.length) break;
    const index = progressAt;
    const entry = removeAt(index);
    if (!entry) break;
    const key = routeKey(entry);
    let bucket = progressGaps.get(key);
    if (!bucket) {
      bucket = { gap: gapEntry(entry, "progress", ""), dropped: 0 };
      progressGaps.set(key, bucket);
      insertAt(index, bucket.gap);
      progressAt = index + 1;
    }
    bucket.dropped++;
    setGapText(
      bucket.gap,
      `⚠ ${bucket.dropped} progress line(s) observed here were dropped in the browser before the app accepted them. The app was unreachable and the local queue was full.`,
    );
  }
  if (fits()) return;

  const lossGaps = new Map();
  let lossAt = 0;
  while (!fits()) {
    while (lossAt < journal.length && journal[lossAt].gap) lossAt++;
    if (lossAt >= journal.length) break;
    const index = lossAt;
    const entry = removeAt(index);
    if (!entry) break;
    const key = routeKey(entry);
    let bucket = lossGaps.get(key);
    if (!bucket) {
      bucket = { gap: gapEntry(entry, "chat_error", ""), lost: 0, counts: {} };
      lossGaps.set(key, bucket);
      insertAt(index, bucket.gap);
      lossAt = index + 1;
    }
    bucket.lost++;
    bucket.counts[entry.event.kind] =
      (bucket.counts[entry.event.kind] || 0) + 1;
    const detail = Object.entries(bucket.counts)
      .map(([kind, count]) => `${count} ${kind}`)
      .join(", ");
    setGapText(
      bucket.gap,
      `⚠ ${bucket.lost} observation(s) (${detail}) were lost in the browser before the app accepted them: the local journal hit its storage limit while the app was unreachable. This part of the history is incomplete.`,
    );
  }
}

function enqueue(entries) {
  for (const entry of entries) {
    if (!entry || !entry.event || typeof entry.event.kind !== "string")
      continue;
    journal.push({
      conversationId:
        typeof entry.conversationId === "string" ? entry.conversationId : null,
      provisional:
        typeof entry.provisional === "string" ? entry.provisional : null,
      agent: typeof entry.agent === "string" ? entry.agent : null,
      agentCommandId:
        typeof entry.agentCommandId === "string" ? entry.agentCommandId : null,
      workstreamCommandId:
        typeof entry.workstreamCommandId === "string"
          ? entry.workstreamCommandId
          : null,
      event: entry.event,
    });
  }
  makeRoom();
}

const PROVISIONAL_TTL_MS = 10 * 60 * 1000;

function bindProvisional(provisional, conversationId) {
  if (!provisional || !conversationId) return 0;
  const cutoff = Date.now() - PROVISIONAL_TTL_MS;
  let bound = 0;
  for (const entry of journal) {
    if (entry.provisional !== provisional || entry.conversationId) continue;
    if (typeof entry.event.time === "number" && entry.event.time < cutoff)
      continue;
    entry.conversationId = conversationId;
    entry.provisional = null;
    sizeCache.delete(entry);
    bound++;
  }
  return bound;
}

function bindCommandAckProvisional(provisional, conversationId) {
  if (!provisional || !conversationId) return 0;
  let bound = 0;
  for (const entry of commandAckOutbox) {
    if (!entry || entry.conversationId || entry.provisional !== provisional)
      continue;
    entry.conversationId = conversationId;
    bound++;
  }
  return bound;
}

function noteDelivery(result, count, conversationId) {
  delivery = {
    at: Date.now(),
    ok: result.ok === true,
    events: count,
    total: delivery.total + (result.ok === true ? count : 0),
    conversationId: conversationId || null,
    status: result.status || 0,
    error:
      result.ok === true
        ? null
        : String(result.error || `HTTP ${result.status || 0}`),
  };
}

function nextJournalBatch(preferredConversationId = null) {
  const blocked = new Set();
  for (const ack of commandAckOutbox) {
    if (ack && ack.conversationId) blocked.add(ack.conversationId);
  }
  const preferred = cleanConversationId(preferredConversationId);
  let conversationId =
    preferred &&
    !blocked.has(preferred) &&
    journal.some((entry) => entry.conversationId === preferred)
      ? preferred
      : null;
  let agent;
  let agentCommandId;
  let workstreamCommandId;
  const mine = [];
  for (const entry of journal) {
    if (!conversationId) {
      if (!entry.conversationId || blocked.has(entry.conversationId)) continue;
      conversationId = entry.conversationId;
    }
    if (entry.conversationId !== conversationId || mine.length >= BATCH)
      continue;
    mine.push(entry);
    if (!agent && entry.agent && entry.agentCommandId) {
      agent = entry.agent;
      agentCommandId = entry.agentCommandId;
    }
    if (!workstreamCommandId && entry.workstreamCommandId)
      workstreamCommandId = entry.workstreamCommandId;
    if (mine.length >= BATCH) break;
  }
  return conversationId
    ? { conversationId, mine, agent, agentCommandId, workstreamCommandId }
    : null;
}

async function drainOnce(preferredConversationId = null) {
  await load();
  if (journal.length === 0 || !token)
    return { ok: true, pending: journal.length };
  let guard = 0;
  while (journal.length > 0 && guard++ < 20) {
    const batch = nextJournalBatch(preferredConversationId);
    if (!batch) break;
    const { conversationId, mine, agent, agentCommandId, workstreamCommandId } =
      batch;
    const result = await call("/events", {
      method: "POST",
      body: JSON.stringify({
        conversationId,
        agent,
        agentCommandId,
        workstreamCommandId,
        events: mine.map((entry) => entry.event),
      }),
    });
    noteDelivery(result, mine.length, conversationId);
    if (result.status === 413 && mine.length > 1) {
      const half = mine.slice(0, Math.floor(mine.length / 2));
      const retry = await call("/events", {
        method: "POST",
        body: JSON.stringify({
          conversationId,
          agent,
          agentCommandId,
          events: half.map((entry) => entry.event),
        }),
      });
      noteDelivery(retry, half.length, conversationId);
      if (!retry.ok) break;
      const sent = new Set(half);
      journal = journal.filter((entry) => !sent.has(entry));
      continue;
    }
    if (result.status === 413 && mine.length === 1) {
      const rejected = mine[0];
      journal = journal.filter((entry) => entry !== rejected);
      journal.unshift(
        gapEntry(
          rejected,
          "chat_error",
          "⚠ One browser observation was too large for the local bridge and was replaced by this explicit gap.",
        ),
      );
      continue;
    }
    if (!result.ok) {
      if (
        result.status >= 400 &&
        result.status < 500 &&
        ![401, 408, 409, 426, 429].includes(result.status)
      ) {
        const rejected = mine[0];
        journal = journal.filter((entry) => entry !== rejected);
        if (!rejected.gap) {
          journal.unshift(
            gapEntry(
              rejected,
              "chat_error",
              `⚠ One browser observation was rejected by the local bridge (HTTP ${result.status}) and was replaced by this explicit gap.`,
            ),
          );
        }
        continue;
      }
      scheduleRetry();
      break;
    }
    const sent = new Set(mine);
    journal = journal.filter((entry) => !sent.has(entry));
  }
  await persistJournal();
  if (journal.length > 0) scheduleRetry();
  else clearRetryIfIdle();
  return { ok: true, pending: journal.length };
}

function drain(preferredConversationId = null) {
  if (drainWork) return Promise.resolve({ ok: true, pending: journal.length });
  const work = drainOnce(preferredConversationId);
  const tracked = work.finally(() => {
    if (drainWork === tracked) drainWork = null;
  });
  drainWork = tracked;
  return tracked;
}

function journalCountForConversation(conversationId) {
  return journal.reduce(
    (count, entry) => count + (entry.conversationId === conversationId ? 1 : 0),
    0,
  );
}

async function deliverConversationJournal(conversationId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = journalCountForConversation(conversationId);
    if (before === 0) return true;
    if (drainWork) await drainWork;
    if (journalCountForConversation(conversationId) === 0) return true;
    await drain(conversationId);
    const after = journalCountForConversation(conversationId);
    if (after === 0) return true;
    if (attempt > 0 && after >= before) return false;
  }
  return journalCountForConversation(conversationId) === 0;
}

async function fetchBounded(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const external = init.signal;
  const abort = () => controller.abort();
  if (external && external.aborted) controller.abort();
  else if (external && typeof external.addEventListener === "function")
    external.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (external && typeof external.removeEventListener === "function")
      external.removeEventListener("abort", abort);
  }
}

function scheduleRetry() {
  if (
    journal.length === 0 &&
    closeOutbox.length === 0 &&
    commandAckOutbox.length === 0 &&
    commandTabs.size === 0
  ) {
    return;
  }
  if (retryAlarmScheduled) return;
  try {
    if (chrome.alarms && typeof chrome.alarms.create === "function") {
      chrome.alarms.create(RETRY_ALARM, {
        delayInMinutes: 0.25,
        periodInMinutes: 1,
      });
      retryAlarmScheduled = true;
    }
  } catch {}
}

function clearRetryIfIdle() {
  if (
    journal.length > 0 ||
    closeOutbox.length > 0 ||
    commandAckOutbox.length > 0 ||
    commandTabs.size > 0
  ) {
    return;
  }
  try {
    if (chrome.alarms && typeof chrome.alarms.clear === "function")
      void chrome.alarms.clear(RETRY_ALARM);
    retryAlarmScheduled = false;
  } catch {}
}

async function hello(candidate) {
  try {
    const response = await fetchBounded(
      `http://127.0.0.1:${candidate}/hello`,
      {
        cache: "no-store",
        headers: versionHeaders(),
      },
      HELLO_TIMEOUT_MS,
    );
    if (!response.ok) return null;
    const body = await response.json();
    return body && body.app === "chat-on-steroids" ? body : null;
  } catch {
    return null;
  }
}

function versionHeaders() {
  let version = "0";
  try {
    version = chrome.runtime.getManifest().version;
  } catch {}
  return {
    "x-extension-version": version,
    "x-extension-protocol": String(BRIDGE_PROTOCOL),
  };
}

async function discover(force = false) {
  await load();
  if (port !== null && !force) {
    if (Date.now() - portCheckedAt < PORT_TRUST_MS)
      return {
        port,
        paired: token !== null,
        compatible: portCompatible !== false,
        version: appVersion,
        bridge: appProtocol,
      };
    const body = await hello(port);
    if (body) {
      if (body.disconnected === true) await latchAppDisconnect();
      portCheckedAt = Date.now();
      portCompatible =
        body.compatible !== false && body.bridge === BRIDGE_PROTOCOL;
      appVersion = typeof body.version === "string" ? body.version : null;
      appProtocol = Number.isFinite(Number(body.bridge))
        ? Number(body.bridge)
        : null;
      return {
        port,
        paired: body.paired === true,
        compatible: portCompatible,
        version: appVersion,
        bridge: appProtocol,
      };
    }
  }
  for (const candidate of PORTS) {
    const body = await hello(candidate);
    if (body) {
      if (body.disconnected === true) await latchAppDisconnect();
      port = candidate;
      portCheckedAt = Date.now();
      portCompatible =
        body.compatible !== false && body.bridge === BRIDGE_PROTOCOL;
      appVersion = typeof body.version === "string" ? body.version : null;
      appProtocol = Number.isFinite(Number(body.bridge))
        ? Number(body.bridge)
        : null;
      await persist();
      return {
        port: candidate,
        paired: body.paired === true,
        compatible: portCompatible,
        version: appVersion,
        bridge: appProtocol,
      };
    }
  }
  port = null;
  portCheckedAt = 0;
  portCompatible = null;
  appVersion = null;
  appProtocol = null;
  await persist();
  return null;
}

function forgetPort() {
  portCheckedAt = 0;
  portCompatible = null;
}

async function latchAppDisconnect() {
  token = null;
  disconnected = true;
  await persist();
}

async function call(
  path,
  init = {},
  retried = false,
  timeoutMs = REQUEST_TIMEOUT_MS,
) {
  await load();
  const found = await discover();
  if (!found) return { ok: false, status: 0, error: "app_not_found" };
  if (found.compatible === false)
    return { ok: false, status: 426, error: "incompatible_extension" };
  if (!token) {
    if (disconnected) return { ok: false, status: 401, error: "disconnected" };
    const got = await provision();
    if (!got.ok)
      return { ok: false, status: 401, error: got.error || "not_paired" };
  }
  try {
    const response = await fetchBounded(
      `http://127.0.0.1:${found.port}${path}`,
      {
        ...init,
        cache: "no-store",
        headers: {
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...versionHeaders(),
          authorization: `Bearer ${token}`,
        },
      },
      timeoutMs,
    );
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      if (data && data.error === "browser_disconnected") {
        await latchAppDisconnect();
        return { ok: false, status: 401, error: "disconnected", data };
      }
      token = null;
      await persist();
      if (retried) return { ok: false, status: 401, error: "not_paired" };
      return call(path, init, true, timeoutMs);
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    forgetPort();
    return {
      ok: false,
      status: 0,
      error: String(err && err.message ? err.message : err),
    };
  }
}

async function chatGPTBackendRequest(path, request = {}) {
  const start = () =>
    call("/chatgpt-backend/request", {
      method: "POST",
      body: JSON.stringify({
        id: crypto.randomUUID(),
        path,
        method: request.method || "GET",
        ...(request.body === undefined ? {} : { body: request.body }),
      }),
    });
  let started = await start();
  if (!started.ok || !started.data?.id) {
    return {
      status: 0,
      retryAfter: null,
      body: null,
      error: started.error || `request_start_http_${started.status}`,
    };
  }
  for (;;) {
    const pending = await call(
      `/chatgpt-backend/request?id=${encodeURIComponent(started.data.id)}`,
    );
    if (
      pending.status === 200 &&
      pending.data?.state === "done" &&
      pending.data.result
    ) {
      return pending.data.result;
    }
    if (pending.status === 404) {
      started = await start();
      if (!started.ok || !started.data?.id) {
        return {
          status: 0,
          retryAfter: null,
          body: null,
          error: started.error || `request_start_http_${started.status}`,
        };
      }
    } else if (pending.status !== 202) {
      return {
        status: 0,
        retryAfter: null,
        body: null,
        error: pending.error || `request_poll_http_${pending.status}`,
      };
    }
    await sleep(5000);
  }
}

const chatGPTWorkerRequest = chatGPTBackendRequest;

async function chatGPTPageRequest(_tabId, request) {
  return chatGPTBackendRequest(request.path, request);
}

async function inspectSidebarIndex(tabId) {
  const session = await chatGPTPageRequest(tabId, {
    path: "/api/auth/session",
  });
  if (session.status !== 200)
    return { error: `Session HTTP ${session.status}` };
  if (typeof session.body?.accessToken !== "string")
    return { error: "Sign in to ChatGPT first" };
  const accessToken = session.body.accessToken;
  const list = await chatGPTPageRequest(tabId, {
    path: "/backend-api/conversations?order=updated&is_archived=false&offset=0&limit=10",
    accessToken,
  });
  if (list.status !== 200)
    return { error: `Sidebar listing HTTP ${list.status}` };
  const items = list.body?.items;
  if (!Array.isArray(items))
    return { error: "Invalid ChatGPT sidebar response" };
  const selected = items.slice(0, 10);
  if (
    selected.some(
      (item) =>
        typeof item?.id !== "string" || !/^[a-f\d-]{8,64}$/i.test(item.id),
    )
  )
    return { error: "Sidebar contains an invalid conversation ID" };
  const found = selected.map((item) => ({
    id: item.id,
    title: typeof item.title === "string" ? item.title.slice(0, 500) : "",
    sidebarTitle:
      typeof item.title === "string" ? item.title.slice(0, 500) : null,
    batchTitle: null,
    titleSource: "sidebar",
    sidebarAt: item.update_time || null,
    createdAt: item.create_time || null,
    pinned: Boolean(item.pinned_time),
    batchAt: null,
    batchError: null,
    stream: null,
    streamError: null,
  }));
  if (found.length) {
    const batch = await chatGPTPageRequest(tabId, {
      path: "/backend-api/conversations/batch",
      method: "POST",
      accessToken,
      body: {
        conversation_ids: found.map((row) => row.id),
        include_full_history: false,
      },
    });
    if (batch.status !== 200 || !Array.isArray(batch.body)) {
      for (const row of found) {
        row.batchError = `POST /conversations/batch: HTTP ${batch.status}`;
      }
    } else {
      const byId = new Map(batch.body.map((entry) => [entry.id, entry]));
      for (const row of found) {
        const entry = byId.get(row.id);
        row.batchAt = entry?.update_time || null;
        if (typeof entry?.title === "string" && entry.title.trim()) {
          row.batchTitle = entry.title.slice(0, 500);
          if (
            !row.sidebarTitle ||
            Date.parse(row.batchAt) >= Date.parse(row.sidebarAt)
          ) {
            row.title = row.batchTitle;
            row.titleSource = "batch";
          }
        }
        if (!row.title) row.titleError = `No title returned for ${row.id}`;
        if (!row.batchAt)
          row.batchError = `POST /conversations/batch: missing timestamp for ${row.id}`;
        else if (!Number.isFinite(Date.parse(row.batchAt)))
          row.batchError = `POST /conversations/batch: invalid update_time for ${row.id}: ${String(row.batchAt)}`;
      }
    }
    for (const row of found) {
      const stream = await chatGPTPageRequest(tabId, {
        path: `/backend-api/conversation/${row.id}/stream_status`,
        accessToken,
      });
      if (stream.status !== 200) {
        row.streamError = `HTTP ${stream.status}`;
        continue;
      }
      const status = stream.body?.status;
      if (status !== "COMPLETE" && status !== "IS_STREAMING") {
        row.streamError = `Unrecognized stream status: ${String(status)}`;
      } else {
        row.stream = status;
      }
    }
  }
  return { rows: found };
}

function conversationProbeResult(item, response) {
  if (response.status === 413) {
    const code = response.body?.code || response.body?.detail?.code || null;
    return {
      ...item,
      status: 413,
      terminalCode: code === "conversation_length_exceeds_limit" ? code : null,
    };
  }
  if (response.status !== 200)
    return { ...item, status: response.status || null };
  return { ...item, status: 200, isArchived: response.body?.is_archived };
}

async function probeConversations(request, items) {
  const session = await request("/api/auth/session");
  if (session.status !== 200)
    return { authStatus: session.status, results: [] };
  if (typeof session.body?.accessToken !== "string")
    return { authStatus: null, results: [] };
  const accessToken = session.body.accessToken;
  const results = [];
  for (const item of items) {
    const response = await request(
      `/backend-api/conversation/${item.conversationId}`,
      { accessToken },
    );
    results.push(conversationProbeResult(item, response));
    if (response.status === 429) break;
  }
  return { authStatus: 200, results };
}

async function restoreArchivedConversations(tabId, items) {
  const session = await chatGPTPageRequest(tabId, {
    path: "/api/auth/session",
  });
  if (session.status !== 200 || typeof session.body?.accessToken !== "string")
    return [];
  const accessToken = session.body.accessToken;
  const done = [];
  for (const item of items) {
    const endpoint = `/backend-api/conversation/${item.conversationId}`;
    const before = await chatGPTPageRequest(tabId, {
      path: endpoint,
      accessToken,
    });
    if (before.status !== 200) continue;
    const current = before.body;
    if (current?.is_archived !== true && current?.is_archived !== false)
      continue;
    if (current.is_archived) {
      const patch = await chatGPTPageRequest(tabId, {
        path: endpoint,
        method: "PATCH",
        accessToken,
        body: { is_archived: false },
      });
      if (patch.status !== 200) continue;
    }
    const after = await chatGPTPageRequest(tabId, {
      path: endpoint,
      accessToken,
    });
    if (after.status === 200 && after.body?.is_archived === false)
      done.push(item);
  }
  return done;
}

function provision(reconnect = false) {
  const intent = connectionEpoch;
  if (pairing && pairingEpoch === intent && pairingReconnect === reconnect)
    return pairing;
  const work = pairOnce(intent, reconnect).then((result) => {
    pairingError =
      result && result.ok
        ? null
        : {
            error:
              result && result.error ? String(result.error) : "pair_failed",
            message: result && result.message ? String(result.message) : "",
          };
    return result;
  });
  const tracked = work.finally(() => {
    if (pairing === tracked) {
      pairing = null;
      pairingEpoch = -1;
      pairingReconnect = false;
    }
  });
  pairing = tracked;
  pairingEpoch = intent;
  pairingReconnect = reconnect;
  return tracked;
}

async function pairOnce(intent = connectionEpoch, reconnect = false) {
  const found = await discover(true);
  if (!found) return { ok: false, error: "app_not_found" };
  if (found.compatible === false)
    return { ok: false, error: "incompatible_extension" };
  try {
    const response = await fetchBounded(`http://127.0.0.1:${found.port}/pair`, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json", ...versionHeaders() },
      body: JSON.stringify(reconnect ? { reconnect: true } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data.token !== "string") {
      if (data && data.error === "browser_disconnected") {
        await latchAppDisconnect();
        return { ok: false, error: "disconnected", message: data.message };
      }
      return {
        ok: false,
        error: data.error || `HTTP ${response.status}`,
        message: data.message,
      };
    }
    if (intent !== connectionEpoch) return { ok: false, error: "disconnected" };
    token = data.token;
    disconnected = false;
    await persist();
    scheduleRetry();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

async function redeemCommand(id, client, conversationId = null) {
  await load();
  if (!id || settled.includes(id)) return { ok: true, command: null };
  const body = { id, client };
  if (typeof conversationId === "string" && conversationId)
    body.conversationId = conversationId;
  const result = await call("/commands/redeem", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (result.status === 404) return { ok: true, command: null, gone: true };
  if (
    result.status === 503 &&
    result.data &&
    result.data.error === "usage_limit_hold"
  )
    return { ok: true, command: null, held: true };
  if (result.status === 409) return { ok: true, command: null, gone: true };
  if (!result.ok)
    return { ok: false, error: result.error || `HTTP ${result.status}` };
  const command =
    result.data && result.data.command ? result.data.command : null;
  return { ok: true, command };
}

function commandAckPayload(
  id,
  status,
  error,
  conversationId,
  agent,
  client,
  preSubmissionFailure,
  messageId,
) {
  return {
    id,
    status,
    ...(status === "sent" && messageId ? { messageId } : {}),
    ...(status === "failed" && preSubmissionFailure === true
      ? { preSubmissionFailure: true }
      : {}),
    error: error || undefined,
    conversationId: conversationId || undefined,
    agent: agent || undefined,
    client: client || undefined,
  };
}

async function drainCommandAcks(targetId = null) {
  await load();
  if (ackingCommands || commandAckOutbox.length === 0 || !token) {
    return {
      ok: true,
      pending: commandAckOutbox.length,
      queued: commandAckOutbox.length > 0,
    };
  }
  ackingCommands = true;
  let targetResult = null;
  let changed = false;
  try {
    for (const entry of [...commandAckOutbox]) {
      if (!entry || typeof entry.id !== "string" || !entry.id) {
        commandAckOutbox = commandAckOutbox.filter(
          (candidate) => candidate !== entry,
        );
        changed = true;
        continue;
      }
      const payload = commandAckPayload(
        entry.id,
        entry.status === "failed" ? "failed" : "sent",
        entry.error,
        entry.conversationId,
        entry.agent,
        entry.client,
        entry.preSubmissionFailure,
        entry.messageId,
      );
      const result = await call("/commands/ack", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (entry.id === targetId) targetResult = result;

      if (result.ok || result.status === 404 || result.status === 409) {
        if (
          result.ok &&
          payload.status === "sent" &&
          payload.conversationId &&
          Number.isInteger(entry.tabId)
        ) {
          let currentConversation =
            cleanConversationId(tabConversations[String(entry.tabId)]) ?? null;
          try {
            const tab = await chrome.tabs.get(entry.tabId);
            currentConversation =
              conversationForTab(tab) ?? currentConversation;
          } catch {}
          if (
            currentConversation &&
            currentConversation !== payload.conversationId
          ) {
            await call("/workstreams/routes", {
              method: "POST",
              body: JSON.stringify({
                promotions: [
                  {
                    from: payload.conversationId,
                    to: currentConversation,
                  },
                ],
              }),
            }).catch(() => undefined);
          }
        }
        commandAckOutbox = commandAckOutbox.filter(
          (candidate) => candidate !== entry,
        );
        changed = true;
        if (
          result.ok &&
          result.data?.committed !== false &&
          payload.status === "sent" &&
          !payload.agent
        ) {
          settled = [...new Set([...settled, payload.id])].slice(-40);
        }
        continue;
      }

      if (
        result.status >= 400 &&
        result.status < 500 &&
        ![401, 408, 426, 429].includes(result.status)
      ) {
        commandAckOutbox = commandAckOutbox.filter(
          (candidate) => candidate !== entry,
        );
        changed = true;
        continue;
      }
      scheduleRetry();
      break;
    }
    if (changed) await persistLive();
    if (commandAckOutbox.length > 0) scheduleRetry();
    else clearRetryIfIdle();
    if (targetResult)
      return { ...targetResult, pending: commandAckOutbox.length };
    return {
      ok: true,
      pending: commandAckOutbox.length,
      queued: commandAckOutbox.length > 0,
    };
  } finally {
    ackingCommands = false;
  }
}

async function ackCommand(
  id,
  status,
  error,
  conversationId,
  agent,
  client,
  source = null,
  preSubmissionFailure = false,
  messageId = null,
) {
  await load();
  if (!id) return { ok: false, status: 400, error: "bad_command_id" };
  const payload = commandAckPayload(
    id,
    status,
    error,
    conversationId,
    agent,
    client,
    preSubmissionFailure,
    messageId,
  );
  const queued = {
    ...payload,
    tabId: source && Number.isInteger(source.tab) ? source.tab : null,
    provisional: payload.conversationId ? null : tabKey(source),
    queuedAt: Date.now(),
  };
  commandAckOutbox = [
    ...commandAckOutbox.filter((entry) => entry && entry.id !== id),
    queued,
  ].slice(-200);
  await persistLive();
  scheduleRetry();
  return drainCommandAcks(id);
}

function deferredRevivalId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return id && id.length <= 128 ? id : null;
}

function carriedQueuedAt(id) {
  const existing = deferredRevivals.find(
    (entry) => entry && deferredRevivalId(entry.id) === id,
  );
  const queuedAt = Number(existing?.queuedAt);
  return Number.isFinite(queuedAt) ? queuedAt : Date.now();
}

async function rememberDeferredRevival(idValue, conversationValue) {
  await load();
  const id = deferredRevivalId(idValue);
  const conversationId = cleanConversationId(conversationValue);
  if (!id || !conversationId) return false;
  const retiredIds = deferredRevivals
    .filter(
      (entry) =>
        entry &&
        entry.id !== id &&
        cleanConversationId(entry.conversationId) === conversationId,
    )
    .map((entry) => deferredRevivalId(entry.id))
    .filter(Boolean);
  for (const retiredId of retiredIds) {
    deferredRevivalOffers.delete(retiredId);
    delete revivalPreferences[retiredId];
  }
  deferredRevivals = [
    ...deferredRevivals.filter(
      (entry) =>
        entry &&
        entry.id !== id &&
        cleanConversationId(entry.conversationId) !== conversationId,
    ),
    { id, conversationId, queuedAt: carriedQueuedAt(id) },
  ].slice(-100);
  await persistLive();
  return true;
}

function revivalPreference(idValue) {
  const id = deferredRevivalId(idValue);
  const raw = id ? revivalPreferences[id] : null;
  if (
    !id ||
    !raw ||
    typeof raw !== "object" ||
    cleanConversationId(raw.conversationId) === null ||
    !Number.isInteger(raw.fallbackTabId) ||
    !Number.isInteger(raw.preferredTabId)
  ) {
    return null;
  }
  return raw;
}

async function rememberPreferredRevival(
  idValue,
  conversationValue,
  fallbackTabId,
  preferredTabId,
) {
  await load();
  const id = deferredRevivalId(idValue);
  const conversationId = cleanConversationId(conversationValue);
  if (
    !id ||
    !conversationId ||
    !Number.isInteger(fallbackTabId) ||
    !Number.isInteger(preferredTabId)
  )
    return false;
  const retiredIds = deferredRevivals
    .filter(
      (entry) =>
        entry &&
        entry.id !== id &&
        cleanConversationId(entry.conversationId) === conversationId,
    )
    .map((entry) => deferredRevivalId(entry.id))
    .filter(Boolean);
  for (const retiredId of retiredIds) {
    deferredRevivalOffers.delete(retiredId);
    delete revivalPreferences[retiredId];
  }
  deferredRevivals = [
    ...deferredRevivals.filter(
      (entry) =>
        entry &&
        entry.id !== id &&
        cleanConversationId(entry.conversationId) !== conversationId,
    ),
    { id, conversationId, queuedAt: carriedQueuedAt(id) },
  ].slice(-100);
  revivalPreferences[id] = { conversationId, fallbackTabId, preferredTabId };
  await persistLive();
  return true;
}

async function clearRevivalPreference(idValue) {
  const id = deferredRevivalId(idValue);
  if (!id || !Object.prototype.hasOwnProperty.call(revivalPreferences, id))
    return false;
  delete revivalPreferences[id];
  await persistLive();
  return true;
}

function clearRevivalPreferencesForTab(tabId) {
  if (!Number.isInteger(tabId)) return false;
  let changed = false;
  for (const [id, raw] of Object.entries(revivalPreferences)) {
    if (!raw || typeof raw !== "object") continue;
    if (raw.fallbackTabId === tabId || raw.preferredTabId === tabId) {
      delete revivalPreferences[id];
      changed = true;
    }
  }
  return changed;
}

function forgetDeferredRevivalsForConversation(conversationValue) {
  const conversationId = cleanConversationId(conversationValue);
  if (!conversationId) return false;
  const doomed = deferredRevivals.filter(
    (entry) =>
      entry && cleanConversationId(entry.conversationId) === conversationId,
  );
  if (doomed.length === 0) return false;
  for (const entry of doomed) {
    const id = deferredRevivalId(entry.id);
    if (!id) continue;
    deferredRevivalOffers.delete(id);
    delete revivalPreferences[id];
    revivalDeferrals.delete(id);
    revivalTabReloaded.delete(id);
  }
  deferredRevivals = deferredRevivals.filter(
    (entry) =>
      entry && cleanConversationId(entry.conversationId) !== conversationId,
  );
  return true;
}

async function forgetDeferredRevival(idValue) {
  await load();
  const id = deferredRevivalId(idValue);
  if (!id) return false;
  const before = deferredRevivals.length;
  deferredRevivals = deferredRevivals.filter(
    (entry) => entry && entry.id !== id,
  );
  deferredRevivalOffers.delete(id);
  delete revivalPreferences[id];
  revivalDeferrals.delete(id);
  revivalTabReloaded.delete(id);
  if (deferredRevivals.length !== before) await persistLive();
  return deferredRevivals.length !== before;
}

function tabKey(source) {
  return source && Number.isInteger(source.tab) && source.documentId
    ? `tab-${source.tab}:${source.documentId}`
    : "tab-unknown";
}

function reloadProvisionalKey(tab) {
  return Number.isInteger(tab) ? `reload-tab-${tab}` : null;
}

async function carryFreshReloadProvisional(tab, documentId) {
  if (!Number.isInteger(tab) || !documentId) return 0;
  const from = `tab-${tab}:${documentId}`;
  const to = reloadProvisionalKey(tab);
  if (!to) return 0;
  let moved = 0;
  for (const entry of journal) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    sizeCache.delete(entry);
    moved++;
  }
  let ackMoved = 0;
  for (const entry of commandAckOutbox) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    ackMoved++;
  }
  if (moved > 0) await persistJournal();
  if (ackMoved > 0) await persistLive();
  return moved + ackMoved;
}

async function dropDocumentProvisional(tab, documentId) {
  if (!Number.isInteger(tab) || !documentId) return 0;
  const provisional = `tab-${tab}:${documentId}`;
  const before = journal.length;
  journal = journal.filter((entry) => entry.provisional !== provisional);
  const dropped = before - journal.length;
  if (dropped > 0) await persistJournal();
  return dropped;
}

async function adoptFreshReloadProvisional(tab, documentId) {
  if (!Number.isInteger(tab) || !documentId) return 0;
  const from = reloadProvisionalKey(tab);
  if (!from) return 0;
  const to = `tab-${tab}:${documentId}`;
  let moved = 0;
  for (const entry of journal) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    sizeCache.delete(entry);
    moved++;
  }
  let ackMoved = 0;
  for (const entry of commandAckOutbox) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    ackMoved++;
  }
  if (moved > 0) await persistJournal();
  if (ackMoved > 0) await persistLive();
  return moved + ackMoved;
}

function tabId(sender) {
  return sender && sender.tab && typeof sender.tab.id === "number"
    ? sender.tab.id
    : null;
}

function senderDocument(sender) {
  if (!sender || (sender.frameId !== undefined && sender.frameId !== 0))
    return null;
  return typeof sender.documentId === "string" && sender.documentId.length > 0
    ? sender.documentId
    : null;
}

function messageEpoch(message) {
  const value = Number(message && message.navigationEpoch);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

async function terminalPredictionWrong(id, key, documentId) {
  if (!Object.prototype.hasOwnProperty.call(terminalDocuments, key))
    return false;
  if (typeof tabDocuments[key] !== "string" || tabDocuments[key] !== documentId)
    return false;
  let tab = null;
  try {
    tab = await chrome.tabs.get(id);
  } catch {
    return false;
  }
  if (!tab || !isChatGptUrl(tab.url)) return false;
  if (tab.status === "loading") return false;
  if (typeof tab.pendingUrl === "string" && tab.pendingUrl !== "") return false;
  return true;
}

async function authorizeDocument(sender, message) {
  await load();
  const id = tabId(sender);
  const documentId = senderDocument(sender);
  if (id === null || !documentId)
    return { ok: false, error: "document_identity_missing" };
  const key = String(id);
  const retired = Array.isArray(retiredDocuments[key])
    ? retiredDocuments[key]
    : [];
  if (retired.includes(documentId))
    return { ok: false, error: "stale_document" };
  const current =
    typeof tabDocuments[key] === "string" ? tabDocuments[key] : null;
  const requestedEpoch = messageEpoch(message);
  const currentEpoch = Number.isSafeInteger(tabEpochs[key])
    ? tabEpochs[key]
    : 0;
  let terminal = Object.prototype.hasOwnProperty.call(terminalDocuments, key);
  if (terminal && (await terminalPredictionWrong(id, key, documentId))) {
    delete terminalDocuments[key];
    terminal = false;
    await persistLive();
  }
  if (terminal) {
    return {
      ok: false,
      error:
        !current || current === documentId
          ? "tab_closed"
          : "document_unregistered",
    };
  }
  if (current === documentId && !terminal) {
    if (requestedEpoch < currentEpoch)
      return { ok: false, error: "stale_navigation" };
    if (requestedEpoch > currentEpoch) {
      tabEpochs[key] = requestedEpoch;
      await persistLive();
    }
    return { ok: true, tab: id, documentId, navigationEpoch: requestedEpoch };
  }
  if (current && current !== documentId) {
    retiredDocuments[key] = [...new Set([...retired, current])].slice(-8);
  }
  tabDocuments[key] = documentId;
  tabEpochs[key] = requestedEpoch;
  delete terminalDocuments[key];
  await persistLive();
  return { ok: true, tab: id, documentId, navigationEpoch: requestedEpoch };
}

async function registerDocument(sender, message) {
  await load();
  const id = tabId(sender);
  const documentId = senderDocument(sender);
  if (id === null || !documentId)
    return { ok: false, error: "document_identity_missing" };
  const key = String(id);
  const retired = Array.isArray(retiredDocuments[key])
    ? retiredDocuments[key]
    : [];
  if (retired.includes(documentId))
    return { ok: false, error: "stale_document" };
  const current =
    typeof tabDocuments[key] === "string" ? tabDocuments[key] : null;
  const requestedEpoch = messageEpoch(message);
  const terminal = Object.prototype.hasOwnProperty.call(terminalDocuments, key);
  if (
    terminal &&
    current === documentId &&
    !(await terminalPredictionWrong(id, key, documentId))
  ) {
    return { ok: false, error: "tab_closed" };
  }
  if (current && current !== documentId)
    await adoptFreshReloadProvisional(id, documentId);
  if (current && current !== documentId)
    retiredDocuments[key] = [...new Set([...retired, current])].slice(-8);
  tabDocuments[key] = documentId;
  tabEpochs[key] = requestedEpoch;
  delete terminalDocuments[key];
  await persistLive();
  const visibleCommandId =
    markerFromUrl(sender?.tab?.url) || markerFromUrl(sender?.tab?.pendingUrl);
  if (visibleCommandId && !commandTabs.has(id))
    noteCommandTab(id, visibleCommandId);
  const commandId = commandTabs.get(id)?.commandId || visibleCommandId || null;
  return {
    ok: true,
    tab: id,
    documentId,
    navigationEpoch: requestedEpoch,
    commandId,
  };
}

function ownsDocument(source) {
  if (!source || !Number.isInteger(source.tab) || !source.documentId)
    return false;
  const key = String(source.tab);
  return (
    tabDocuments[key] === source.documentId &&
    (!Number.isSafeInteger(source.navigationEpoch) ||
      tabEpochs[key] === source.navigationEpoch) &&
    !Object.prototype.hasOwnProperty.call(terminalDocuments, key) &&
    !(
      Array.isArray(retiredDocuments[key]) &&
      retiredDocuments[key].includes(source.documentId)
    )
  );
}

async function markTerminal(id) {
  await load();
  const key = String(id);
  const documentId =
    typeof tabDocuments[key] === "string" ? tabDocuments[key] : null;
  terminalDocuments[key] = documentId;
  await persistLive();
  return documentId;
}

function cleanConversationId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return /^(?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64}$/i.test(id) ? id : null;
}

async function noteTabConversation(source, value) {
  const id = source && Number.isInteger(source.tab) ? source.tab : null;
  const conversationId = cleanConversationId(value);
  if (id === null || !conversationId) return false;
  if (!ownsDocument(source)) return false;
  const key = String(id);
  if (tabConversations[key] === conversationId) return false;
  const previous = cleanConversationId(tabConversations[key]);
  tabConversations[key] = conversationId;
  await persistLive();
  if (!ownsDocument(source)) return false;
  if (/^(?:WEB|local-chatgpt):/i.test(conversationId))
    void resolveWebRoute(id, conversationId).catch(() => undefined);
  let promoted = false;
  if (previous && previous !== conversationId) {
    try {
      const result = await call("/workstreams/routes", {
        method: "POST",
        body: JSON.stringify({
          promotions: [{ from: previous, to: conversationId }],
        }),
      });
      promoted =
        result.ok &&
        Number.isFinite(Number(result.data?.promoted)) &&
        Number(result.data.promoted) > 0;
    } catch {}
  }
  if (
    previous &&
    previous !== conversationId &&
    !promoted &&
    !conversationStillOpen(previous)
  ) {
    await drain();
    await enqueueClose(previous);
    await drainCloses();
  }
  return true;
}

const webRouteResolutions = new Set();
async function resolveWebRoute(tabId, webId) {
  if (webRouteResolutions.has(webId)) return;
  webRouteResolutions.add(webId);
  try {
    const until = Date.now() + 20 * 60_000;
    while (Date.now() < until) {
      if (cleanConversationId(tabConversations[String(tabId)]) !== webId)
        return;
      const execution = chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        args: [webId],
        func: (id) => {
          if (decodeURIComponent(location.pathname) !== `/c/${id}`)
            return { moved: true };
          const ids = [...document.querySelectorAll("[data-message-id]")]
            .filter(
              (node) =>
                node.getAttribute("data-message-author-role") === "user",
            )
            .map((node) => node.getAttribute("data-message-id"))
            .filter(Boolean);
          return ids.length ? { ids } : { pending: "no rendered user message" };
        },
      });
      const result = (
        await Promise.race([execution, sleep(45_000).then(() => null)]).catch(
          () => null,
        )
      )?.[0]?.result;
      if (result?.moved) return;
      const ids = Array.isArray(result?.ids) ? result.ids : [];
      if (ids.length) {
        const session = await chatGPTPageRequest(tabId, {
          path: "/api/auth/session",
        });
        if (
          session.status === 200 &&
          typeof session.body?.accessToken === "string"
        ) {
          const accessToken = session.body.accessToken;
          const listed = await chatGPTPageRequest(tabId, {
            path: "/backend-api/conversations?offset=0&limit=10&order=updated",
            accessToken,
          });
          if (listed.status === 200) {
            const recent = Date.now() - 15 * 60_000;
            for (const item of listed.body?.items || []) {
              if (Date.parse(item.create_time) < recent) continue;
              const one = await chatGPTPageRequest(tabId, {
                path: `/backend-api/conversation/${item.id}`,
                accessToken,
              });
              if (one.status !== 200) continue;
              const mapping = one.body?.mapping || {};
              if (ids.some((messageId) => mapping[messageId])) {
                await call("/workstreams/routes", {
                  method: "POST",
                  body: JSON.stringify({
                    promotions: [{ from: webId, to: item.id }],
                  }),
                });
                return;
              }
            }
          }
        }
      }
      await sleep(15_000);
    }
  } finally {
    webRouteResolutions.delete(webId);
  }
}

function conversationStillOpen(conversationId) {
  return Object.values(tabConversations).some(
    (value) => value === conversationId,
  );
}

async function enqueueClose(conversationId) {
  const id = cleanConversationId(conversationId);
  if (!id) return false;
  if (!closeOutbox.some((entry) => entry && entry.conversationId === id)) {
    closeOutbox.push({ conversationId: id, queuedAt: Date.now() });
    closeOutbox = closeOutbox.slice(-200);
    await persistLive();
  }
  scheduleRetry();
  return true;
}

async function drainCloses() {
  await load();
  if (closing || closeOutbox.length === 0 || !token)
    return { ok: true, pending: closeOutbox.length };
  closing = true;
  let changed = false;
  try {
    for (const entry of [...closeOutbox]) {
      const conversationId = cleanConversationId(entry && entry.conversationId);
      if (!conversationId) {
        closeOutbox = closeOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        continue;
      }
      if (conversationStillOpen(conversationId)) continue;
      const result = await call("/closed", {
        method: "POST",
        body: JSON.stringify({ conversationId }),
      });
      if (!result.ok) {
        scheduleRetry();
        break;
      }
      closeOutbox = closeOutbox.filter((candidate) => candidate !== entry);
      changed = true;
    }
    if (changed) await persistLive();
    clearRetryIfIdle();
    return { ok: true, pending: closeOutbox.length };
  } finally {
    closing = false;
  }
}

async function releaseTab(
  tab,
  expected = null,
  expectedDocument = null,
  expectedEpoch = null,
) {
  await load();
  if (typeof tab !== "number") return { ok: true, closed: false };
  const key = String(tab);
  const stillOwned = () =>
    (!expectedDocument || tabDocuments[key] === expectedDocument) &&
    (!Number.isSafeInteger(expectedEpoch) || tabEpochs[key] === expectedEpoch);
  if (!stillOwned()) return { ok: true, closed: false };
  const provisional = expectedDocument
    ? `tab-${tab}:${expectedDocument}`
    : null;
  const reloadProvisional = reloadProvisionalKey(tab);
  const beforeJournal = journal.length;
  journal = journal.filter(
    (entry) =>
      (!provisional || entry.provisional !== provisional) &&
      (!reloadProvisional || entry.provisional !== reloadProvisional),
  );
  if (journal.length !== beforeJournal) await persistJournal();
  if (!stillOwned()) return { ok: true, closed: false };
  const current = cleanConversationId(tabConversations[key]);
  const wanted = cleanConversationId(expected);
  if (current && (!wanted || current === wanted)) {
    delete tabConversations[key];
    await persistLive();
  }
  if (!stillOwned()) return { ok: true, closed: false };
  const conversationId = wanted || current;
  if (!conversationId || conversationStillOpen(conversationId)) {
    return { ok: true, closed: false };
  }
  await drain();
  if (!stillOwned() || conversationStillOpen(conversationId))
    return { ok: true, closed: false };
  await enqueueClose(conversationId);
  const delivered = await drainCloses();
  return {
    ok: true,
    closed: delivered.pending === 0,
    pendingClose: delivered.pending,
  };
}

function conversationFromUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (
      url.protocol !== "https:" ||
      (url.hostname !== "chatgpt.com" && url.hostname !== "chat.openai.com")
    )
      return null;
    const match = /^\/c\/((?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64})/i.exec(
      decodeURIComponent(url.pathname),
    );
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function isChatGptUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return (
      url.protocol === "https:" &&
      (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com")
    );
  } catch {
    return false;
  }
}

const tabOperationQueues = new Map();

function serializeTab(tab, operation) {
  if (!Number.isInteger(tab)) return operation();
  const prior = tabOperationQueues.get(tab) || Promise.resolve();
  const current = prior.then(operation, operation);
  const tracked = current.finally(() => {
    if (tabOperationQueues.get(tab) === tracked) tabOperationQueues.delete(tab);
  });
  tabOperationQueues.set(tab, tracked);
  return tracked;
}

const backgroundOperations = new Map();

function persistBackgroundOperations() {
  return chrome.storage.local.set({
    backendOperations: [...backgroundOperations].map(([id, operation]) => ({
      id,
      kind: operation.kind,
      input: operation.input,
      result: operation.result,
    })),
  });
}

async function runBackgroundOperation(id) {
  const operation = backgroundOperations.get(id);
  if (!operation || operation.result) return;
  const work =
    operation.kind === "sidebar_index"
      ? inspectSidebarIndex(operation.input.tabId)
      : Promise.resolve({ error: "bad_operation" });
  const result = await work.catch((error) => ({ error: String(error) }));
  operation.result = { result };
  await persistBackgroundOperations();
}

function startBackgroundOperation(kind, input) {
  const id = crypto.randomUUID();
  backgroundOperations.set(id, { kind, input, result: null });
  void persistBackgroundOperations().then(() => runBackgroundOperation(id));
  return id;
}

const HANDLERS = {
  async backend_operation_start(message, sender) {
    if (message?.kind === "sidebar_index") {
      if (sender?.url !== chrome.runtime.getURL("sidebar-chats.html"))
        return { ok: false, error: "not_dashboard" };
      const tabId = message?.tabId;
      if (!Number.isInteger(tabId)) return { ok: false, error: "bad_tab_id" };
      const tab = await chrome.tabs.get(tabId);
      if (!isChatGptUrl(tab.url))
        return { ok: false, error: "not_chatgpt_tab" };
      return {
        ok: true,
        id: startBackgroundOperation("sidebar_index", { tabId }),
      };
    }
    return { ok: false, error: "bad_operation" };
  },
  async backend_operation_poll(message, sender) {
    await load();
    const operation = backgroundOperations.get(message?.id);
    if (!operation)
      return { done: true, result: { error: "unknown_operation" } };
    const sidebar =
      operation.kind === "sidebar_index" &&
      sender?.url === chrome.runtime.getURL("sidebar-chats.html");
    if (!sidebar)
      return { done: true, result: { error: "wrong_operation_owner" } };
    if (operation.result) {
      backgroundOperations.delete(message.id);
      await persistBackgroundOperations();
      return { done: true, result: operation.result.result };
    }
    return { done: false };
  },
  async chatgpt_request_history(message, sender) {
    if (sender?.url !== chrome.runtime.getURL("sidebar-chats.html"))
      return { ok: false, error: "not_dashboard" };
    const since = message?.since;
    if (!Number.isSafeInteger(since) || since < 0)
      return { ok: false, error: "bad_since" };
    const response = await call(`/chatgpt-backend/requests?since=${since}`);
    return response.ok
      ? { ok: true, requests: response.data?.requests || [] }
      : { ok: false, error: response.error };
  },

  async sidebar_metrics(message, sender) {
    if (sender?.url !== chrome.runtime.getURL("sidebar-chats.html"))
      return { ok: false, error: "not_dashboard" };
    const ids = message?.ids;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 10 ||
      ids.some(
        (id) => typeof id !== "string" || !/^[a-f\d-]{8,64}$/i.test(id),
      ) ||
      new Set(ids).size !== ids.length
    )
      return { ok: false, error: "bad_conversation_ids" };
    const reply = await call("/sidebar/metrics", {
      method: "POST",
      body: JSON.stringify({ conversationIds: ids }),
    });
    return reply.ok && Array.isArray(reply.data?.rows)
      ? { ok: true, rows: reply.data.rows }
      : {
          ok: false,
          status: reply.status,
          error: `HTTP ${reply.status}: ${reply.data?.error || reply.error || "invalid metrics response"}`,
        };
  },
  async register_document(_message, sender) {
    const result = await registerDocument(sender, _message);
    if (result && result.ok === true)
      void recoverDeferredRevivals().catch(() => undefined);
    return result;
  },
  async status() {
    await load();
    const found = await discover();
    if (found && !token && !disconnected) await provision();
    if (found && token) {
      void drainCommandAcks()
        .then(() => drain())
        .then(() => drainCloses())
        .catch(() => undefined);
    }
    return {
      connected: found !== null,
      port: found ? found.port : null,
      paired: token !== null,
      disconnected,
      pending: journal.length,
      pendingCommandAcks: commandAckOutbox.length,
      compatible: found ? found.compatible !== false : null,
      appVersion: found ? found.version : null,
      appProtocol: found ? found.bridge : null,
      extensionVersion: chrome.runtime.getManifest().version,
      extensionProtocol: BRIDGE_PROTOCOL,
      ...(pairingError ? { pairError: pairingError } : {}),
    };
  },
  async pair() {
    await load();
    connectionEpoch++;
    const result = await provision(true);
    if (result && result.ok) {
      void drainCommandAcks()
        .then(() => drain())
        .then(() => drainCloses())
        .catch(() => undefined);
    }
    return result;
  },
  async unpair() {
    await load();
    connectionEpoch++;
    token = null;
    disconnected = true;
    pairingError = null;
    await persist();
    return { ok: true };
  },
  async overwriteNow() {
    await load();
    const known = Object.keys(tabConversations)
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value));
    let discovered = [];
    try {
      discovered = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    } catch {
      discovered = [];
    }
    const tabs = [
      ...new Set([
        ...known,
        ...discovered
          .map((tab) => (tab && typeof tab.id === "number" ? tab.id : NaN))
          .filter((value) => Number.isInteger(value)),
      ]),
    ];
    let applied = 0;
    for (const id of tabs) {
      try {
        const result = await chrome.tabs.sendMessage(id, {
          type: "clf-overwrite-now",
        });
        if (result && result.ok === true) applied += 1;
      } catch {}
    }
    return { ok: true, tabs: applied, attempted: tabs.length };
  },
  async tabStatus() {
    await load();
    let active = null;
    try {
      const found = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      active = found && found.length > 0 ? found[0] : null;
    } catch {
      active = null;
    }
    const tab = active && typeof active.id === "number" ? active.id : null;
    const key = tab === null ? null : String(tab);
    const isChat = isChatGptUrl(active && active.url);
    const bound = key ? cleanConversationId(tabConversations[key]) : null;
    const documentId =
      key && typeof tabDocuments[key] === "string" ? tabDocuments[key] : null;
    const provisional =
      tab !== null && documentId ? `tab-${tab}:${documentId}` : null;
    const terminal = key
      ? Object.prototype.hasOwnProperty.call(terminalDocuments, key)
      : false;

    let page = null;
    if (tab !== null && isChat) {
      try {
        page = await chrome.tabs.sendMessage(tab, { type: "clf-page-status" });
      } catch {
        page = null;
      }
    }

    let chatTabs = 0;
    try {
      chatTabs = (await chrome.tabs.query({ url: CHATGPT_TAB_URLS })).length;
    } catch {
      chatTabs = 0;
    }

    const conversationId =
      bound ||
      (page && cleanConversationId(page.conversationId)) ||
      conversationFromUrl(active && active.url);
    return {
      tab,
      isChat,
      url: isChat ? String((active && active.url) || "") : null,
      conversationId,
      bound: bound !== null,
      documentId,
      epoch:
        key && Number.isSafeInteger(tabEpochs[key]) ? tabEpochs[key] : null,
      terminal,
      recorder: page !== null,
      page,
      chatTabs,
      pending: journal.filter(
        (entry) =>
          (conversationId && entry.conversationId === conversationId) ||
          (provisional && entry.provisional === provisional),
      ).length,
      pendingAll: journal.length,
      pendingCloses: closeOutbox.length,
      pendingCommandAcks: commandAckOutbox.length,
      delivery,
    };
  },
  async events(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const key = tabKey(source);
    const entries = (Array.isArray(message.entries) ? message.entries : []).map(
      (entry) =>
        entry && !entry.conversationId ? { ...entry, provisional: key } : entry,
    );
    enqueue(entries);
    let ackBound = 0;
    if (message.conversationId) {
      bindProvisional(key, message.conversationId);
      ackBound = bindCommandAckProvisional(key, message.conversationId);
    }
    const stored = await persistJournal();
    if (ackBound > 0) await persistLive();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    if (ackBound > 0) await drainCommandAcks();
    const result = await drain();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    return { ok: true, pending: result.pending, durable: stored };
  },

  async bind(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const key = tabKey(source);
    const bound = bindProvisional(key, String(message.conversationId || ""));
    const ackBound = bindCommandAckProvisional(
      key,
      String(message.conversationId || ""),
    );
    if (bound > 0) {
      await persistJournal();
    }
    if (ackBound > 0) await persistLive();
    if (ackBound > 0) await drainCommandAcks();
    if (bound > 0) await drain();
    return { ok: true, bound, ackBound };
  },
  async drain() {
    return drain();
  },
  async correlate(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, error: "bad_conversation_id" };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const calls = Array.isArray(message.calls) ? message.calls : [];
    if (calls.length === 0) return { ok: false, error: "bad_request_evidence" };
    const result = await call("/correlations", {
      method: "POST",
      body: JSON.stringify({ conversationId, calls }),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async activity(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const query =
      `?conversationId=${encodeURIComponent(message.conversationId)}` +
      `&since=${Number(message.since) || 0}` +
      `&goalClient=${encodeURIComponent(String(source.tab))}`;
    const result = await call(`/activity${query}`);
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async repair_fiber(_message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    try {
      await chrome.scripting.executeScript({
        target: { tabId: source.tab, documentIds: [source.documentId] },
        world: "MAIN",
        files: ["fiber.js"],
      });
      return ownsDocument(source)
        ? { ok: true }
        : { ok: false, error: "stale_document" };
    } catch {
      return { ok: false, error: "fiber_repair_failed" };
    }
  },
  async closed(message, _sender, source) {
    return releaseTab(
      source.tab,
      message.conversationId,
      source.documentId,
      source.navigationEpoch,
    );
  },
  async compact(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const result = await call("/compact", {
      method: "POST",
      body: JSON.stringify({
        conversationId: message.conversationId,
        resume: message.resume !== false,
        cancel: message.cancel === true,
        ...(typeof message.token === "string" &&
        typeof message.summary === "string"
          ? { token: message.token, summary: message.summary }
          : {}),
      }),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async auto_compact_claim(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const result = await call("/compact/claim-auto", {
      method: "POST",
      body: JSON.stringify({ conversationId: message.conversationId }),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async goal_draft(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId)
      return { ok: false, status: 400, error: "bad_conversation_id" };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    if (!(await deliverConversationJournal(conversationId))) {
      return {
        ok: false,
        status: 503,
        error: "transcript_not_delivered",
        retryable: true,
      };
    }
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const result = await call("/goal/draft", {
      method: "POST",
      body: JSON.stringify({
        conversationId,
        turnId: String(message.turnId || ""),
        clientId: String(source.tab),
      }),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async goal_focus(message, sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId)
      return { ok: false, status: 400, error: "bad_conversation_id" };
    const key = String(source.tab);
    const registeredConversation = cleanConversationId(tabConversations[key]);
    if (registeredConversation && registeredConversation !== conversationId) {
      return { ok: false, error: "stale_conversation" };
    }
    if (!registeredConversation) {
      await noteTabConversation(source, conversationId);
      if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    }
    try {
      const activated = await chrome.tabs.update(source.tab, { active: true });
      const senderWindow =
        sender && sender.tab && typeof sender.tab.windowId === "number"
          ? sender.tab.windowId
          : null;
      const windowId =
        senderWindow ??
        (activated && typeof activated.windowId === "number"
          ? activated.windowId
          : null);
      if (windowId !== null)
        await chrome.windows.update(windowId, { focused: true });
    } catch {
      return ownsDocument(source)
        ? { ok: false, error: "focus_failed" }
        : { ok: false, error: "stale_document" };
    }
    return ownsDocument(source)
      ? { ok: true, focused: true }
      : { ok: false, error: "stale_document" };
  },
  async goal_ack(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const result = await call("/goal/ack", {
      method: "POST",
      body: JSON.stringify({
        conversationId: message.conversationId,
        token: String(message.token || ""),
        outcome: message.outcome,
        clientId: String(source.tab),
      }),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async goal_objective(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId)
      return { ok: false, status: 400, error: "bad_conversation_id" };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const result = await call("/goal/objective", {
      method: "POST",
      body: JSON.stringify({
        conversationId,
        text: String(message.text || ""),
      }),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async goal_open(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const result = await call("/goal/open", {
      method: "POST",
      body: JSON.stringify({ text: String(message.text || "") }),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async settings_get(_message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const result = await call("/settings", { method: "GET" });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async settings_set(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const requestedConversation = cleanConversationId(message.conversationId);
    const key = String(source.tab);
    const registeredConversation = cleanConversationId(tabConversations[key]);
    if (
      requestedConversation &&
      registeredConversation &&
      requestedConversation !== registeredConversation
    ) {
      return { ok: false, error: "stale_conversation" };
    }
    if (requestedConversation && !registeredConversation) {
      await noteTabConversation(source, requestedConversation);
      if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    }
    const conversationId =
      cleanConversationId(tabConversations[key]) ?? requestedConversation;
    const body = {};
    if (typeof message.autoCompact === "boolean")
      body.autoCompact = message.autoCompact;
    if (typeof message.goal === "boolean") body.goal = message.goal;
    if (typeof message.autoCompact === "boolean" && conversationId)
      body.conversationId = conversationId;
    const result = await call("/settings", {
      method: "POST",
      body: JSON.stringify(body),
    });
    return ownsDocument(source)
      ? result
      : { ok: false, error: "stale_document" };
  },
  async redeem(message, _sender, source) {
    const id = String(message.id || "");
    const result = await redeemCommand(
      id,
      String(message.client || ""),
      typeof message.conversationId === "string"
        ? message.conversationId
        : null,
    );
    const tab = source && Number.isInteger(source.tab) ? source.tab : null;
    const entry = tab === null ? null : commandTabs.get(tab);
    if (
      result.ok &&
      result.command &&
      entry &&
      entry.commandId === id &&
      !entry.redeemedAt
    ) {
      entry.redeemedAt = Date.now();
      await persistCommandTabs();
    }
    return result;
  },
  async defer_revival(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, error: "bad_conversation_id" };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    const id = deferredRevivalId(message.id);
    if (!id) return { ok: false, error: "bad_command_id" };
    const senderTabId = Number.isInteger(source?.tab) ? source.tab : null;
    const senderUrl =
      typeof _sender?.tab?.url === "string" ? _sender.tab.url : "";
    const senderPendingUrl =
      typeof _sender?.tab?.pendingUrl === "string"
        ? _sender.tab.pendingUrl
        : "";
    const knownPreference = revivalPreference(id);
    const isFallback =
      senderTabId !== null &&
      (knownPreference?.fallbackTabId === senderTabId ||
        revivalReuseAttempted.get(senderTabId) === id ||
        markerFromUrl(senderUrl) === id ||
        markerFromUrl(senderPendingUrl) === id);
    if (isFallback && senderTabId !== null) {
      let tabs = [];
      try {
        tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
      } catch {
        tabs = [];
      }
      const preferred = tabs.find(
        (tab) =>
          tab &&
          typeof tab.id === "number" &&
          tab.id !== senderTabId &&
          conversationForTab(tab) === conversationId,
      );
      if (preferred) {
        await rememberPreferredRevival(
          id,
          conversationId,
          senderTabId,
          preferred.id,
        );
        await reloadHeldTab(id, preferred.id);
        return { ok: true, deferred: true, preferredElsewhere: true };
      }
      if (
        knownPreference?.preferredTabId &&
        knownPreference.preferredTabId !== senderTabId
      ) {
        await reloadHeldTab(id, knownPreference.preferredTabId);
        return { ok: true, deferred: true, preferredElsewhere: true };
      }
    }
    const remembered = await rememberDeferredRevival(id, conversationId);
    if (remembered && senderTabId !== null)
      deferredRevivalOffers.set(id, senderTabId);
    return remembered
      ? { ok: true, deferred: true }
      : { ok: false, error: "bad_command_id" };
  },
  async forget_revival(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    forgetCommandTab(message.id);
    await forgetDeferredRevival(message.id);
    return { ok: true };
  },
  async activate_tab(_message, sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: "stale_document" };
    try {
      const activated = await chrome.tabs.update(source.tab, { active: true });
      const senderWindow =
        sender && sender.tab && typeof sender.tab.windowId === "number"
          ? sender.tab.windowId
          : null;
      const windowId =
        senderWindow ??
        (activated && typeof activated.windowId === "number"
          ? activated.windowId
          : null);
      if (windowId !== null)
        await chrome.windows.update(windowId, { focused: true });
    } catch {
      return ownsDocument(source)
        ? { ok: false, error: "focus_failed" }
        : { ok: false, error: "stale_document" };
    }
    return ownsDocument(source)
      ? { ok: true, focused: true }
      : { ok: false, error: "stale_document" };
  },
  async ack(message, sender, source) {
    const id = String(message.id || "");
    const senderTabId =
      sender?.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const custody =
      senderTabId === null
        ? null
        : (commandTabs.get(senderTabId) ??
          pendingCommandTabs.get(senderTabId) ??
          null);
    const appOpenedForThisCommand = custody?.commandId === id;
    const targetsExistingConversation =
      cleanConversationId(message.conversationId) !== null;
    const result = await ackCommand(
      id,
      message.status === "failed" ? "failed" : "sent",
      message.error,
      message.conversationId,
      message.agent,
      message.client,
      source,
      message.preSubmissionFailure,
      message.messageId,
    );
    forgetCommandTab(id);
    await forgetDeferredRevival(id);
    if (
      result.ok &&
      message.status === "sent" &&
      message.messageId &&
      targetsExistingConversation &&
      revivalReuseAttempted.get(senderTabId) === id
    ) {
      try {
        const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        const frozen = [];
        for (const tab of tabs) {
          if (
            tab.id !== senderTabId &&
            conversationForTab(tab) === message.conversationId &&
            (await probeTab(tab.id)) === "frozen"
          )
            frozen.push(tab.id);
        }
        await closeStaleDuplicates(message.conversationId, frozen, senderTabId);
      } catch (err) {
        console.warn(
          "Could not check duplicate tabs after confirmed delivery",
          err,
        );
      }
    }
    if (
      message.status === "failed" &&
      senderTabId !== null &&
      appOpenedForThisCommand &&
      !targetsExistingConversation
    ) {
      try {
        await removeTabKeepingBrowser(senderTabId);
      } catch {}
    }
    return result;
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler =
    message && typeof message.type === "string" ? HANDLERS[message.type] : null;
  if (!handler) {
    sendResponse({ ok: false, error: "unknown_message" });
    return false;
  }
  const owned = new Set([
    "events",
    "bind",
    "activity",
    "correlate",
    "closed",
    "compact",
    "auto_compact_claim",
    "goal_draft",
    "goal_focus",
    "goal_ack",
    "goal_objective",
    "goal_open",
    "settings_set",
    "settings_get",
    "repair_fiber",
    "redeem",
    "defer_revival",
    "forget_revival",
    "activate_tab",
    "ack",
  ]);
  const run = async () => {
    let source = null;
    if (owned.has(message.type)) {
      source = await authorizeDocument(sender, message);
      if (!source.ok) return source;
    }
    return handler(message, sender, source);
  };
  const id = tabId(sender);
  const operation =
    owned.has(message.type) || message.type === "register_document"
      ? serializeTab(id, run)
      : run();
  operation.then(sendResponse, (err) =>
    sendResponse({
      ok: false,
      error: String(err && err.message ? err.message : err),
    }),
  );
  return true;
});

function markerFromUrl(value) {
  try {
    const url = new URL(String(value || ""));
    const fromQuery = url.searchParams.get("clf");
    if (fromQuery) return fromQuery;
    const hash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
    return new URLSearchParams(hash).get("clf");
  } catch {
    return null;
  }
}

async function reuseOpenChatTab(openedTabId, conversation, commandId) {
  await load();
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  } catch {
    return false;
  }
  const existing = tabs.filter(
    (tab) =>
      tab &&
      typeof tab.id === "number" &&
      tab.id !== openedTabId &&
      conversationForTab(tab) === conversation,
  );
  if (existing.length === 0) return false;
  try {
    await rememberPreferredRevival(
      commandId,
      conversation,
      openedTabId,
      existing[0].id,
    );
  } catch {}
  const frozen = [];
  let sawDead = false;
  let claimedBy = null;
  for (const candidate of existing) {
    const health = await probeTab(candidate.id);
    if (health === "frozen") {
      frozen.push(candidate.id);
      continue;
    }
    if (health !== "live") {
      sawDead = true;
      continue;
    }
    let reply = null;
    try {
      reply = await chrome.tabs.sendMessage(candidate.id, {
        type: "clf-run-command",
        id: commandId,
        conversationId: conversation,
      });
    } catch {
      sawDead = true;
      continue;
    }
    if (!reply || reply.ok !== true || reply.claimed !== true) continue;
    claimedBy = candidate.id;
    break;
  }

  if (claimedBy !== null) {
    try {
      await removeTabKeepingBrowser(openedTabId);
    } catch {}
    await clearRevivalPreference(commandId).catch(() => undefined);
    await closeStaleDuplicates(conversation, frozen, claimedBy);
    return true;
  }

  if (frozen.length === existing.length && !sawDead) {
    await clearRevivalPreference(commandId).catch(() => undefined);
  }
  return false;
}

const PING_TIMEOUT_MS = 3_000;
const PING_TIMED_OUT = Symbol("clf-ping-timeout");

async function boundedManagedBrowserOperation(operation) {
  const result = await Promise.race([
    Promise.resolve()
      .then(operation)
      .then(() => true),
    sleep(PING_TIMEOUT_MS).then(() => false),
  ]);
  if (!result) throw new Error("managed_browser_operation_timeout");
}

async function probeTab(tabId) {
  try {
    const alive = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: "clf-recorder-ping" }),
      new Promise((resolve) =>
        setTimeout(() => resolve(PING_TIMED_OUT), PING_TIMEOUT_MS),
      ),
    ]);
    if (alive === PING_TIMED_OUT) return "frozen";
    return alive &&
      alive.ok === true &&
      alive.recorderVersion === PAGE_RECORDER_VERSION
      ? "live"
      : "dead";
  } catch {
    return "dead";
  }
}

async function pingTab(tabId) {
  return (await probeTab(tabId)) === "live";
}

async function ensureManagedTabScripts(tabId) {
  if (typeof tabId !== "number") return false;
  const probe = await probeTab(tabId);
  if (probe === "live") return true;
  if (probe === "frozen") return false;

  try {
    const initial = await Promise.race([
      chrome.tabs.get(tabId),
      sleep(PING_TIMEOUT_MS).then(() => null),
    ]);
    if (!initial) return false;
    if (initial.status !== "complete") return false;
  } catch {
    return false;
  }

  try {
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.executeScript({
        target: { tabId },
        files: ["chatgpt-dom.js"],
      }),
    );
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        files: ["fiber.js"],
      }),
    );
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"],
      }),
    );
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.insertCSS({ target: { tabId }, files: ["overlay.css"] }),
    );
    if (await pingTab(tabId)) return true;
  } catch {}

  try {
    await boundedManagedBrowserOperation(() => chrome.tabs.reload(tabId));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const tab = await Promise.race([
        chrome.tabs.get(tabId),
        sleep(PING_TIMEOUT_MS).then(() => null),
      ]);
      if (!tab) break;
      if (tab.status === "complete" && (await pingTab(tabId))) return true;
      await sleep(250);
    }
  } catch {}
  return false;
}

async function closeStaleDuplicates(conversation, tabIds, keepTabId) {
  for (const id of tabIds) {
    if (id === keepTabId) continue;
    try {
      const [tab, kept] = await Promise.all([
        chrome.tabs.get(id),
        chrome.tabs.get(keepTabId),
      ]);
      if (conversationFromUrl(kept.url) !== conversation) return;
      if (conversationForTab(tab) !== conversation) continue;
      await removeTabKeepingBrowser(id);
    } catch {}
  }
}

function conversationForTab(tab) {
  if (!tab || typeof tab.id !== "number") return null;
  const current = conversationFromUrl(tab.url);
  if (current) return current;
  const pending = conversationFromUrl(tab.pendingUrl);
  if (pending) return pending;
  const urls = [tab.url, tab.pendingUrl].filter(
    (value) => typeof value === "string" && value,
  );
  if (urls.some((value) => !isChatGptUrl(value))) return null;
  return cleanConversationId(tabConversations[String(tab.id)]);
}

const revivalReuseAttempted = new Map();

const commandTabs = new Map();
const pendingCommandTabs = new Map();
const COMMAND_TAB_TTL_MS = 150_000;
const DEFERRED_REVIVAL_TTL_MS = 30 * 60 * 1000;
const TAB_OPEN_GAP_MIN_MS = 700;
const TAB_OPEN_GAP_MAX_MS = 2_000;

function tabOpenGap() {
  return (
    TAB_OPEN_GAP_MIN_MS +
    Math.floor(Math.random() * (TAB_OPEN_GAP_MAX_MS - TAB_OPEN_GAP_MIN_MS))
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function persistCommandTabs() {
  try {
    return Promise.resolve(
      chrome.storage.session.set({
        commandTabs: [...commandTabs].map(([tabId, entry]) => ({
          ...entry,
          tabId,
        })),
      }),
    ).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

function noteCommandTab(tabId, commandId) {
  if (typeof tabId !== "number" || !commandId) return;
  if (!loaded) {
    if (!pendingCommandTabs.has(tabId)) {
      pendingCommandTabs.set(tabId, { commandId, openedAt: Date.now() });
    }
    void load()
      .then(() => {
        const pending = pendingCommandTabs.get(tabId);
        if (pending?.commandId === commandId) pendingCommandTabs.delete(tabId);
        if (!commandTabs.has(tabId)) {
          commandTabs.set(
            tabId,
            pending ?? { commandId, openedAt: Date.now() },
          );
          void persistCommandTabs();
          scheduleRetry();
        }
        void offerFreshCommandToTab(tabId, commandId);
      })
      .catch(() => undefined);
    return;
  }
  if (commandTabs.has(tabId)) return;
  commandTabs.set(tabId, { commandId, openedAt: Date.now() });
  void persistCommandTabs();
  scheduleRetry();
  void offerFreshCommandToTab(tabId, commandId);
}

async function offerFreshCommandToTab(tabId, commandId) {
  if (typeof tabId !== "number" || !commandId || !chrome.tabs?.sendMessage)
    return false;
  if (!(await ensureManagedTabScripts(tabId))) return false;
  try {
    const reply = await Promise.race([
      chrome.tabs.sendMessage(tabId, {
        type: "clf-run-fresh-command",
        id: commandId,
      }),
      new Promise((resolve) =>
        setTimeout(() => resolve(null), PING_TIMEOUT_MS),
      ),
    ]);
    return reply?.ok === true;
  } catch {
    return false;
  }
}

function forgetCommandTab(commandId) {
  let changed = false;
  for (const [tabId, entry] of commandTabs) {
    if (entry.commandId === commandId) {
      commandTabs.delete(tabId);
      changed = true;
    }
  }
  if (changed) void persistCommandTabs();
}

async function reconcileMarkedCommandTabs(now = Date.now()) {
  const liveReply = await call("/commands/live");
  if (!liveReply.ok || !Array.isArray(liveReply.data?.ids)) return;
  const live = new Set(
    liveReply.data.ids.filter((id) => typeof id === "string" && id),
  );
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  let changed = false;
  for (const tab of tabs) {
    if (!tab || typeof tab.id !== "number") continue;
    const marker = markerFromUrl(tab.url) || markerFromUrl(tab.pendingUrl);
    if (!marker) continue;
    if (live.has(marker)) {
      if (!commandTabs.has(tab.id)) {
        commandTabs.set(tab.id, { commandId: marker, openedAt: now });
        changed = true;
      }
      continue;
    }
    let freshRoot = false;
    try {
      const url = new URL(String(tab.url || tab.pendingUrl || ""));
      freshRoot =
        isChatGptUrl(url.href) &&
        (url.pathname === "/" || url.pathname === "") &&
        !conversationFromUrl(url.href);
    } catch {
      freshRoot = false;
    }
    if (!freshRoot) continue;
    try {
      await removeTabKeepingBrowser(tab.id);
    } catch {}
    if (commandTabs.delete(tab.id)) changed = true;
  }
  if (changed) await persistCommandTabs();
}

async function sweepCommandTabs(now = Date.now()) {
  await reconcileMarkedCommandTabs(now);
  let changed = false;
  for (const [tabId, entry] of [...commandTabs]) {
    if (now - entry.openedAt < COMMAND_TAB_TTL_MS) {
      if (!entry.redeemedAt)
        await offerFreshCommandToTab(tabId, entry.commandId);
      continue;
    }
    if (now - entry.openedAt < COMMAND_TAB_TTL_MS) continue;
    if (!chrome.tabs || typeof chrome.tabs.remove !== "function") continue;
    try {
      await removeTabKeepingBrowser(tabId);
      if (commandTabs.delete(tabId)) changed = true;
    } catch {
      try {
        await chrome.tabs.get(tabId);
      } catch {
        if (commandTabs.delete(tabId)) changed = true;
      }
    }
  }
  if (changed) await persistCommandTabs();
}

const DEFERRALS_BEFORE_RELOAD = 8;
const revivalDeferrals = new Map();
const revivalTabReloaded = new Set();

async function reloadHeldTab(id, tabId) {
  if (typeof tabId !== "number" || revivalTabReloaded.has(id)) return;
  const seen = (revivalDeferrals.get(id) ?? 0) + 1;
  revivalDeferrals.set(id, seen);
  if (seen < DEFERRALS_BEFORE_RELOAD) return;
  revivalTabReloaded.add(id);
  if (!chrome.tabs || typeof chrome.tabs.reload !== "function") return;
  try {
    await chrome.tabs.reload(tabId);
  } catch {}
}

function maybeReuseRevivalTab(tabId, url) {
  if (typeof tabId !== "number") return false;
  const conversation = conversationFromUrl(url);
  const commandId = markerFromUrl(url);
  if (commandId) noteCommandTab(tabId, commandId);
  if (!conversation || !commandId) return false;
  if (revivalReuseAttempted.get(tabId) === commandId) return false;
  revivalReuseAttempted.set(tabId, commandId);
  void reuseOpenChatTab(tabId, conversation, commandId).catch(() => undefined);
  return true;
}

if (
  chrome.tabs &&
  chrome.tabs.onCreated &&
  typeof chrome.tabs.onCreated.addListener === "function"
) {
  chrome.tabs.onCreated.addListener((tab) => {
    const url =
      typeof tab?.pendingUrl === "string" && tab.pendingUrl
        ? tab.pendingUrl
        : tab?.url;
    maybeReuseRevivalTab(tab?.id, url);
  });
}

chrome.tabs.onRemoved.addListener((id) => {
  revivalReuseAttempted.delete(id);
  clearDeferredRevivalOffersForTab(id);
  if (commandTabs.delete(id)) void persistCommandTabs();
  void serializeTab(id, async () => {
    await load();
    const conversationId = cleanConversationId(tabConversations[String(id)]);
    let changed = clearRevivalPreferencesForTab(id);
    let openElsewhere = false;
    if (conversationId) {
      try {
        const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        openElsewhere = tabs.some(
          (tab) =>
            tab && tab.id !== id && conversationForTab(tab) === conversationId,
        );
      } catch {
        openElsewhere = true;
      }
    }
    if (conversationId && !openElsewhere) {
      changed =
        forgetDeferredRevivalsForConversation(conversationId) || changed;
    }
    if (changed) await persistLive();
    const documentId = await markTerminal(id);
    return releaseTab(id, null, documentId);
  }).catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((id, changeInfo) => {
  if (!changeInfo) return;
  if (typeof changeInfo.url === "string")
    maybeReuseRevivalTab(id, changeInfo.url);
  if (changeInfo.status === "complete") {
    const entry = commandTabs.get(id) || pendingCommandTabs.get(id);
    if (entry?.commandId) void offerFreshCommandToTab(id, entry.commandId);
  }
  const fullNavigation = changeInfo.status === "loading";
  const leftChatGpt =
    typeof changeInfo.url === "string" && !isChatGptUrl(changeInfo.url);
  if (!fullNavigation && !leftChatGpt) return;
  if (fullNavigation || leftChatGpt) clearDeferredRevivalOffersForTab(id);
  if (leftChatGpt && clearRevivalPreferencesForTab(id))
    void persistLive().catch(() => undefined);
  void serializeTab(id, async () => {
    if (fullNavigation && !leftChatGpt) {
      const key = String(id);
      const knownConversation = cleanConversationId(tabConversations[key]);
      let targetUrl = typeof changeInfo.url === "string" ? changeInfo.url : "";
      if (!targetUrl) {
        try {
          const tab = await chrome.tabs.get(id);
          targetUrl = typeof tab?.url === "string" ? tab.url : "";
        } catch {
          targetUrl = "";
        }
      }
      let rootReload = false;
      try {
        const url = new URL(targetUrl);
        rootReload =
          isChatGptUrl(targetUrl) &&
          (url.pathname === "/" || url.pathname === "");
      } catch {
        rootReload = false;
      }
      const documentId =
        typeof tabDocuments[key] === "string" ? tabDocuments[key] : null;
      const targetConversation = conversationFromUrl(targetUrl);
      const provisional = documentId ? `tab-${id}:${documentId}` : null;
      const pendingFreshCommandAck = Boolean(
        provisional &&
        commandAckOutbox.some(
          (entry) =>
            entry && !entry.conversationId && entry.provisional === provisional,
        ),
      );
      const freshCommandCustody = Boolean(
        (commandTabs.get(id) || pendingCommandTabs.get(id))?.commandId,
      );
      if (targetConversation) {
        let preferenceChanged = false;
        for (const [commandId, raw] of Object.entries(revivalPreferences)) {
          if (!raw || typeof raw !== "object") continue;
          if (
            (raw.preferredTabId === id || raw.fallbackTabId === id) &&
            cleanConversationId(raw.conversationId) !== targetConversation
          ) {
            delete revivalPreferences[commandId];
            preferenceChanged = true;
          }
        }
        if (preferenceChanged) await persistLive();
      }
      if (
        knownConversation &&
        targetConversation &&
        targetConversation !== knownConversation &&
        documentId
      ) {
        await dropDocumentProvisional(id, documentId);
      } else if (
        !knownConversation &&
        documentId &&
        (rootReload ||
          (targetConversation &&
            (pendingFreshCommandAck || freshCommandCustody)))
      ) {
        await carryFreshReloadProvisional(id, documentId);
      }
    }
    const documentId = await markTerminal(id);
    if (fullNavigation && !leftChatGpt) return { ok: true, closed: false };
    return releaseTab(id, null, documentId);
  }).catch(() => undefined);
});

const CHATGPT_TAB_URLS = ["https://chatgpt.com/*", "https://chat.openai.com/*"];
const PAGE_RECORDER_VERSION = 18;

let deferredRecoveryWork = null;

function clearDeferredRevivalOffersForTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  for (const [id, offeredTab] of [...deferredRevivalOffers.entries()]) {
    if (offeredTab === tabId) deferredRevivalOffers.delete(id);
  }
}

function offerDeferredRevivalToTab(entry, tab) {
  if (!entry || !tab || typeof tab.id !== "number") return false;
  const id = deferredRevivalId(entry.id);
  const conversationId = cleanConversationId(entry.conversationId);
  if (!id || !conversationId) return false;
  if (deferredRevivalOffers.get(id) === tab.id) return true;
  deferredRevivalOffers.set(id, tab.id);
  try {
    const offered = chrome.tabs.sendMessage(tab.id, {
      type: "clf-run-command",
      id,
      conversationId,
      deferredRecovery: true,
    });
    void Promise.resolve(offered).then(
      (reply) => {
        if (reply && reply.ok === true && reply.claimed === true) {
          const preference = revivalPreference(id);
          if (preference) {
            if (tab.id === preference.preferredTabId) {
              void removeTabKeepingBrowser(preference.fallbackTabId).catch(
                () => undefined,
              );
            }
            void clearRevivalPreference(id).catch(() => undefined);
          }
        } else {
          if (deferredRevivalOffers.get(id) === tab.id)
            deferredRevivalOffers.delete(id);
        }
      },
      () => {
        if (deferredRevivalOffers.get(id) === tab.id)
          deferredRevivalOffers.delete(id);
      },
    );
    return true;
  } catch {
    if (deferredRevivalOffers.get(id) === tab.id)
      deferredRevivalOffers.delete(id);
    return false;
  }
}

function deferredRevivalUrl(entry) {
  if (
    !entry ||
    !deferredRevivalId(entry.id) ||
    !cleanConversationId(entry.conversationId)
  )
    return null;
  const url = new URL(`https://chatgpt.com/c/${entry.conversationId}`);
  url.searchParams.set("clf", entry.id);
  url.hash = `clf=${encodeURIComponent(entry.id)}`;
  return url.toString();
}

function recoverDeferredRevivals() {
  if (deferredRecoveryWork) return deferredRecoveryWork;
  const work = (async () => {
    await load();
    const ackIds = new Set(
      commandAckOutbox
        .map((entry) => deferredRevivalId(entry?.id))
        .filter(Boolean),
    );
    const before = deferredRevivals.length;
    const freshEnough = (entry) => {
      const queuedAt = Number(entry?.queuedAt);
      if (!Number.isFinite(queuedAt)) return false;
      return Date.now() - queuedAt < DEFERRED_REVIVAL_TTL_MS;
    };
    const expired = deferredRevivals.filter((entry) => !freshEnough(entry));
    for (const entry of expired) {
      const id = deferredRevivalId(entry?.id);
      if (!id) continue;
      deferredRevivalOffers.delete(id);
      delete revivalPreferences[id];
    }
    deferredRevivals = deferredRevivals.filter(
      (entry) =>
        deferredRevivalId(entry?.id) &&
        cleanConversationId(entry?.conversationId) &&
        !ackIds.has(entry.id) &&
        freshEnough(entry),
    );
    if (deferredRevivals.length !== before) await persistLive();
    if (deferredRevivals.length === 0) return;

    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    } catch {
      tabs = [];
    }

    let opened = 0;
    for (const entry of [...deferredRevivals]) {
      const preference = revivalPreference(entry.id);
      let exact = null;
      if (preference) {
        exact =
          tabs.find(
            (tab) =>
              tab &&
              typeof tab.id === "number" &&
              tab.id === preference.preferredTabId &&
              conversationForTab(tab) === entry.conversationId,
          ) ?? null;
        if (!exact) {
          continue;
        }
      } else {
        exact =
          tabs.find(
            (tab) =>
              tab &&
              typeof tab.id === "number" &&
              conversationForTab(tab) === entry.conversationId,
          ) ?? null;
      }
      if (exact) {
        if (await pingTab(exact.id)) offerDeferredRevivalToTab(entry, exact);
        continue;
      }

      const url = deferredRevivalUrl(entry);
      if (!url) continue;
      if (opened > 0) await sleep(tabOpenGap());
      try {
        const created = await chrome.tabs.create({ url });
        opened += 1;
        if (created && typeof created.id === "number")
          tabs.push({ ...created, url });
      } catch {}
    }
  })();
  const tracked = work.finally(() => {
    if (deferredRecoveryWork === tracked) deferredRecoveryWork = null;
  });
  deferredRecoveryWork = tracked;
  return tracked;
}

async function restoreOpenChatgptTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  } catch {
    return;
  }
  for (const tab of tabs) {
    const id = tab && typeof tab.id === "number" ? tab.id : null;
    if (id === null) continue;
    try {
      const health = await probeTab(id);
      if (health === "frozen") continue;
      if (health === "live") {
        try {
          await boundedManagedBrowserOperation(() =>
            chrome.scripting.executeScript({
              target: { tabId: id },
              world: "MAIN",
              files: ["fiber.js"],
            }),
          );
        } catch {}
        continue;
      }
    } catch {}
    try {
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.executeScript({
          target: { tabId: id },
          files: ["chatgpt-dom.js"],
        }),
      );
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.executeScript({
          target: { tabId: id },
          world: "MAIN",
          files: ["fiber.js"],
        }),
      );
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.executeScript({
          target: { tabId: id },
          files: ["content.js"],
        }),
      );
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.insertCSS({
          target: { tabId: id },
          files: ["overlay.css"],
        }),
      );
    } catch {}
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void load()
    .then(() => reconcileWorkstreamRoutes())
    .then(() => reconcileRetiredWorkstreamTabs())
    .then(() => restoreOpenChatgptTabs())
    .then(() => recoverDeferredRevivals())
    .catch(() => undefined);
  void load().then(() => {
    if (
      journal.length > 0 ||
      closeOutbox.length > 0 ||
      commandAckOutbox.length > 0 ||
      commandTabs.size > 0
    )
      scheduleRetry();
  });
});

if (
  chrome.runtime.onStartup &&
  typeof chrome.runtime.onStartup.addListener === "function"
) {
  chrome.runtime.onStartup.addListener(() => {
    void load()
      .then(() => drainCommandAcks())
      .then(() => drain())
      .then(() => drainCloses())
      .then(() => reconcileWorkstreamRoutes())
      .then(() => reconcileRetiredWorkstreamTabs())
      .then(() => restoreOpenChatgptTabs())
      .then(() => recoverDeferredRevivals())
      .catch(() => undefined);
  });
}

if (
  chrome.alarms &&
  chrome.alarms.onAlarm &&
  typeof chrome.alarms.onAlarm.addListener === "function"
) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === WORKSTREAM_ALARM) {
      void reconcileWorkstreamRoutes()
        .then(() => reconcileRetiredWorkstreamTabs())
        .then(() => drainWorkstreamArchives())
        .catch(() => undefined);
      return;
    }
    if (!alarm || alarm.name !== RETRY_ALARM) return;
    void drainCommandAcks()
      .then(() => drain())
      .then(() => drainCloses())
      .then(() => sweepCommandTabs())
      .catch(() => undefined);
  });
}

void load()
  .then(() => reconcileWorkstreamRoutes())
  .then(() => reconcileRetiredWorkstreamTabs())
  .then(() => restoreOpenChatgptTabs())
  .then(() => recoverDeferredRevivals())
  .catch(() => undefined);
void load().then(() => {
  if (
    journal.length > 0 ||
    closeOutbox.length > 0 ||
    commandAckOutbox.length > 0 ||
    commandTabs.size > 0
  )
    scheduleRetry();
  void reconcileWorkstreamRoutes().catch(() => undefined);
});

async function archiveChatThroughHost(conversationId, host) {
  if (typeof host?.id !== "number") return { error: "archive_host_missing" };
  const rateLimit = (result, error) => {
    const header = result.retryAfter;
    const delta = !header
      ? NaN
      : /^\d+(?:\.\d+)?$/.test(header)
        ? Number(header) * 1000
        : Date.parse(header) - Date.now();
    const retryAfterMs = Number.isFinite(delta)
      ? Math.max(60_000, Math.min(60 * 60_000, delta))
      : 15 * 60_000;
    return { error, retryAfterMs };
  };
  const session = await chatGPTPageRequest(host.id, {
    path: "/api/auth/session",
  });
  if (session.status !== 200)
    return session.status === 429
      ? rateLimit(session, "archive_session_http_429")
      : { error: session.error || `archive_session_http_${session.status}` };
  if (typeof session.body?.accessToken !== "string")
    return { error: "archive_session_token_missing" };
  const accessToken = session.body.accessToken;
  const endpoint = `/backend-api/conversation/${conversationId}`;
  const earlier = await chatGPTPageRequest(host.id, {
    path: endpoint,
    accessToken,
  });
  if (earlier.status === 404) return { archived: true, alreadyGone: true };
  if (earlier.status === 429)
    return rateLimit(earlier, "archive_probe_http_429");
  if (earlier.status !== 200)
    return { error: earlier.error || `archive_probe_http_${earlier.status}` };
  if (earlier.body?.is_archived === true)
    return { archived: true, alreadyArchived: true };
  const response = await chatGPTPageRequest(host.id, {
    path: endpoint,
    method: "PATCH",
    accessToken,
    body: { is_archived: true },
  });
  if (response.status === 404) return { archived: true, alreadyGone: true };
  if (response.status !== 200)
    return response.status === 429
      ? rateLimit(response, "archive_http_429")
      : { error: response.error || `archive_http_${response.status}` };
  const verified = await chatGPTPageRequest(host.id, {
    path: endpoint,
    accessToken,
  });
  if (verified.status === 404) return { archived: true, alreadyGone: true };
  if (verified.status !== 200)
    return verified.status === 429
      ? rateLimit(verified, "archive_verify_http_429")
      : { error: verified.error || `archive_verify_http_${verified.status}` };
  return verified.body?.is_archived === true
    ? { archived: true }
    : { error: "archive_not_visible_in_backend" };
}

async function archiveWorkstreamChat(action) {
  const conversationId = cleanConversationId(action.conversationId);
  if (!conversationId)
    throw new Error("workstream_has_no_browser_conversation");
  const matches = (tab) => {
    if (!tab.url) return false;
    const url = new URL(tab.url);
    return (
      url.origin === "https://chatgpt.com" &&
      url.pathname === `/c/${conversationId}`
    );
  };
  const receipt = (await chrome.storage.local.get("workstreamArchiveReceipt"))
    .workstreamArchiveReceipt;
  if (
    receipt?.actionId === action.actionId &&
    receipt?.conversationId === conversationId
  ) {
    await acknowledgeWorkstreamArchive(action, matches);
    return;
  }
  const tabs = await chrome.tabs.query({ url: "https://chatgpt.com/*" });
  const exact = tabs.find(matches) ?? null;
  let exactIsLive = false;
  if (typeof exact?.id === "number") {
    try {
      exactIsLive = (await probeTab(exact.id)) === "live";
      if (exactIsLive) {
        await Promise.race([
          chrome.scripting.executeScript({
            target: { tabId: exact.id },
            args: [conversationId],
            func: (id) => {
              if (CLF_DOM.conversationId() !== id) return false;
              const stop = CLF_DOM.stopButton();
              if (stop) stop.click();
              return true;
            },
          }),
          sleep(PING_TIMEOUT_MS),
        ]);
      }
    } catch {}
  }
  const current = await call("/workstreams/archive");
  if (
    !current.ok ||
    !current.data?.actions?.some(
      (item) => item.id === action.id && item.actionId === action.actionId,
    )
  )
    return;
  let temporaryHost = null;
  const candidates = [];
  if (exactIsLive && typeof exact?.id === "number") candidates.push(exact);
  const routes = await call("/workstreams/routes");
  const currentRouteIds = new Set(
    (routes.ok && Array.isArray(routes.data?.routes) ? routes.data.routes : [])
      .map((route) => cleanConversationId(route?.conversationId))
      .filter(Boolean),
  );
  for (const tab of tabs) {
    if (candidates.length >= 8) break;
    if (typeof tab?.id !== "number" || tab.id === exact?.id) continue;
    const route = conversationForTab(tab);
    if (!route || !currentRouteIds.has(route)) continue;
    candidates.push(tab);
  }
  if (candidates.length === 0) {
    for (const tab of tabs) {
      if (candidates.length >= 4) break;
      if (typeof tab?.id !== "number" || tab.id === exact?.id) continue;
      candidates.push(tab);
    }
  }
  const ensureTemporaryHost = async () => {
    if (temporaryHost) return temporaryHost;
    temporaryHost = await chrome.tabs.create({
      url: "https://chatgpt.com/",
      active: false,
    });
    if (typeof temporaryHost.id !== "number")
      throw new Error("archive_host_tab_missing");
    const until = Date.now() + 30_000;
    let host = await chrome.tabs.get(temporaryHost.id);
    while (host.status !== "complete" && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      host = await chrome.tabs.get(temporaryHost.id);
    }
    if (host.status !== "complete") throw new Error("archive_host_not_ready");
    return host;
  };
  let archivedResult = null;
  let lastError = "archive_host_unavailable";
  const archiveThroughHost = async (host) => {
    const result = await archiveChatThroughHost(conversationId, host);
    if (result?.archived === true) {
      archivedResult = result;
      return true;
    }
    lastError = result?.error ?? "archive_no_result";
    return false;
  };
  try {
    for (const host of candidates) {
      if (await archiveThroughHost(host)) break;
    }
    if (!archivedResult) {
      const host = await ensureTemporaryHost();
      await archiveThroughHost(host);
    }
  } finally {
    if (typeof temporaryHost?.id === "number") {
      await removeTabKeepingBrowser(temporaryHost.id).catch(() => undefined);
    }
  }
  if (archivedResult?.archived !== true) throw new Error(lastError);
  await chrome.storage.local.set({
    workstreamArchiveReceipt: {
      id: action.id,
      actionId: action.actionId,
      conversationId,
    },
  });
  await acknowledgeWorkstreamArchive(action, matches);
}

async function acknowledgeWorkstreamArchive(action, matches) {
  const acknowledged = await call("/workstreams/archive", {
    method: "POST",
    body: JSON.stringify({
      id: action.id,
      actionId: action.actionId,
      error: null,
    }),
  });
  if (!acknowledged.ok && acknowledged.status !== 409) return;
  for (const open of await chrome.tabs.query({
    url: "https://chatgpt.com/*",
  })) {
    if (matches(open) && typeof open.id === "number")
      await removeTabKeepingBrowser(open.id);
  }
  await chrome.storage.local.remove("workstreamArchiveReceipt");
}

async function cleanupRetiredWorkstreamArchives() {
  const retry = (
    await chrome.storage.local.get("workstreamArchiveCleanupAfter")
  ).workstreamArchiveCleanupAfter;
  if (Number.isFinite(retry) && retry > Date.now()) return;
  const pending = await call("/workstreams/archive-cleanup");
  if (!pending.ok || !Array.isArray(pending.data?.actions)) return;
  const routes = await call("/workstreams/routes");
  if (!routes.ok) return;
  const live = new Set(
    (routes.data?.routes ?? [])
      .map((route) => cleanConversationId(route.conversationId))
      .filter(Boolean),
  );
  const tabs = (
    await chrome.tabs.query({ url: "https://chatgpt.com/*" })
  ).filter(
    (tab) => typeof tab.id === "number" && live.has(conversationForTab(tab)),
  );
  if (!tabs.length) return;
  for (const action of pending.data.actions.slice(0, 3)) {
    const conversationId = cleanConversationId(action?.conversationId);
    if (!conversationId || !action?.id || live.has(conversationId)) continue;
    const check = await call("/workstreams/archive-cleanup");
    if (
      !check.ok ||
      !check.data?.actions?.some(
        (entry) =>
          entry.id === action.id && entry.conversationId === conversationId,
      )
    )
      continue;
    let done = false;
    for (const host of tabs.slice(0, 2)) {
      const result = await archiveChatThroughHost(conversationId, host);
      if (result.archived === true) {
        const ack = await call("/workstreams/archive-cleanup", {
          method: "POST",
          body: JSON.stringify({ id: action.id, conversationId }),
        });
        done = ack.ok;
        break;
      }
      if (/429/.test(result.error ?? "")) {
        await chrome.storage.local.set({
          workstreamArchiveCleanupAfter:
            Date.now() + (result.retryAfterMs ?? 15 * 60_000),
        });
        return;
      }
      if (/401|403|session_token|session_http/.test(result.error ?? "")) return;
    }
    if (!done) return;
  }
}

async function reconcileRetiredWorkstreamTabs() {
  const current = await call("/workstreams/routes");
  if (!current.ok) return { closed: 0, remaining: null };
  const currentIds = new Set(
    (Array.isArray(current.data?.routes) ? current.data.routes : [])
      .map((route) => cleanConversationId(route?.conversationId))
      .filter(Boolean),
  );
  const retired = new Set(
    (Array.isArray(current.data?.retired) ? current.data.retired : [])
      .map((id) => cleanConversationId(id))
      .filter((id) => id && !currentIds.has(id)),
  );
  if (retired.size === 0) return { closed: 0, remaining: 0 };

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  } catch {
    return { closed: 0, remaining: null };
  }
  const stale = tabs
    .filter((tab) => typeof tab?.id === "number")
    .filter((tab) => {
      const conversationId = conversationForTab(tab);
      return Boolean(
        conversationId &&
        retired.has(conversationId) &&
        !currentIds.has(conversationId),
      );
    })
    .map((tab) => tab.id);

  let closed = 0;
  for (let index = 0; index < stale.length; index += 32) {
    const batch = stale.slice(index, index + 32);
    try {
      await removeTabKeepingBrowser(batch);
      closed += batch.length;
    } catch {
      for (const tabId of batch) {
        try {
          await removeTabKeepingBrowser(tabId);
          closed += 1;
        } catch {}
      }
    }
  }
  return { closed, remaining: Math.max(0, stale.length - closed) };
}

async function reconcileWorkstreamRoutes() {
  if (workstreamRouteReconcileWork) return workstreamRouteReconcileWork;
  const work = (async () => {
    const state = await chrome.storage.local.get("workstreamRouteCheckAt");
    const last = Number(state.workstreamRouteCheckAt);
    const checkBoundRoutes =
      !Number.isFinite(last) ||
      Date.now() - last >= WORKSTREAM_ROUTE_RECONCILE_MS;

    const current = await call("/workstreams/routes");
    if (!current.ok) return;
    const routes =
      checkBoundRoutes && Array.isArray(current.data?.routes)
        ? current.data.routes
        : [];
    const candidates = Array.isArray(current.data?.recoveryCandidates)
      ? current.data.recoveryCandidates
      : [];
    if (routes.length === 0 && candidates.length === 0) return;

    const tabs = (
      await chrome.tabs.query({ url: "https://chatgpt.com/*" })
    ).filter((tab) => typeof tab.id === "number");
    let temporaryHost = null;
    try {
      const validRoutes = routes
        .filter(
          (route) =>
            typeof route?.id === "string" &&
            typeof route?.conversationId === "string" &&
            /^[a-zA-Z0-9-]{1,200}$/.test(route.conversationId),
        )
        .map((route) => ({
          id: route.id,
          conversationId: route.conversationId,
          kind: "route",
        }));
      const validCandidates = candidates
        .filter(
          (candidate) =>
            typeof candidate?.id === "string" &&
            typeof candidate?.conversationId === "string" &&
            /^[0-9a-f-]{8,64}$/i.test(candidate.conversationId) &&
            Number.isSafeInteger(candidate.lastActivity),
        )
        .map((candidate) => ({
          id: candidate.id,
          conversationId: candidate.conversationId,
          lastActivity: candidate.lastActivity,
          kind: "recovery",
        }));
      if (validRoutes.length === 0 && validCandidates.length === 0) return;

      let probe = null;
      let probeHost = null;

      const directProbe = await probeConversations(
        (path, request) => chatGPTWorkerRequest(path, request),
        [...validCandidates, ...validRoutes],
      );
      if (
        directProbe.results.some(
          (item) =>
            item.status === 200 || (item.status === 413 && item.terminalCode),
        )
      ) {
        probe = directProbe;
      } else if (directProbe.results.some((item) => item.status === 429)) {
        return;
      }
      if (!probe) {
        for (const candidate of [
          ...tabs.filter(
            (tab) =>
              Date.now() >= (workstreamUnresponsiveProbeTabs.get(tab.id) ?? 0),
          ),
          null,
        ]) {
          let tab = candidate;
          if (!tab) {
            try {
              temporaryHost = await chrome.tabs.create({
                url: "https://chatgpt.com/",
                active: false,
              });
              if (typeof temporaryHost.id !== "number") return;
              const until = Date.now() + 20_000;
              tab = await chrome.tabs.get(temporaryHost.id);
              while (tab.status !== "complete" && Date.now() < until) {
                await sleep(250);
                tab = await chrome.tabs.get(temporaryHost.id);
              }
              if (tab.status !== "complete") return;
            } catch {
              return;
            }
          }
          try {
            probe = await probeConversations(
              (path, request) =>
                chatGPTPageRequest(tab.id, { path, ...request }),
              [...validRoutes, ...validCandidates],
            );
            workstreamUnresponsiveProbeTabs.delete(tab.id);
            probeHost = tab;
            break;
          } catch {
            if (tab.id !== temporaryHost?.id)
              workstreamUnresponsiveProbeTabs.set(
                tab.id,
                Date.now() + 15 * 60_000,
              );
          }
        }
      }
      if (!probe || probe.authStatus !== 200) return;
      const invalid = Array.isArray(probe.results)
        ? probe.results
            .filter((item) => item?.kind === "route" && item?.status === 404)
            .map((item) => ({
              id: item.id,
              conversationId: item.conversationId,
            }))
        : [];
      const recoveries = Array.isArray(probe.results)
        ? probe.results.flatMap((item) => {
            if (item?.kind !== "recovery") return [];
            const backendState =
              item.status === 413 &&
              item.terminalCode === "conversation_length_exceeds_limit"
                ? "terminal"
                : item.status === 404
                  ? "missing"
                  : item.status === 200 && item.isArchived === true
                    ? "archived"
                    : item.status === 200 && item.isArchived === false
                      ? "unarchived"
                      : null;
            return backendState
              ? [
                  {
                    id: item.id,
                    conversationId: item.conversationId,
                    lastActivity: item.lastActivity,
                    backendState,
                    ...(backendState === "terminal"
                      ? { errorCode: item.terminalCode }
                      : {}),
                  },
                ]
              : [];
          })
        : [];
      if (invalid.length > 0 || recoveries.length > 0) {
        const decision = await call("/workstreams/routes", {
          method: "POST",
          body: JSON.stringify({ invalid, recoveries }),
        });
        const restore =
          decision.ok && Array.isArray(decision.data?.restoreArchived)
            ? decision.data.restoreArchived
                .filter(
                  (item) =>
                    typeof item?.id === "string" &&
                    /^[0-9a-f-]{8,64}$/i.test(item?.conversationId || "") &&
                    Number.isSafeInteger(item.lastActivity),
                )
                .slice(0, 16)
            : [];
        if (restore.length > 0) {
          let verified = [];
          for (const tab of [
            probeHost,
            ...tabs.filter((item) => item.id !== probeHost?.id),
          ].filter(Boolean)) {
            try {
              verified = await restoreArchivedConversations(tab.id, restore);
              break;
            } catch {}
          }
          if (verified.length > 0) {
            await call("/workstreams/routes", {
              method: "POST",
              body: JSON.stringify({
                recoveries: verified.map((item) => ({
                  id: item.id,
                  conversationId: item.conversationId,
                  lastActivity: item.lastActivity,
                  backendState: "unarchived",
                })),
              }),
            });
          }
        }
      }
      if (checkBoundRoutes)
        await chrome.storage.local.set({ workstreamRouteCheckAt: Date.now() });
    } finally {
      if (typeof temporaryHost?.id === "number") {
        await removeTabKeepingBrowser(temporaryHost.id).catch(() => undefined);
      }
    }
  })();
  workstreamRouteReconcileWork = work;
  void work.then(
    () => {
      if (workstreamRouteReconcileWork === work)
        workstreamRouteReconcileWork = null;
    },
    () => {
      if (workstreamRouteReconcileWork === work)
        workstreamRouteReconcileWork = null;
    },
  );
  return work;
}

async function drainWorkstreamArchives() {
  if (archivingWorkstreams) return;
  archivingWorkstreams = true;
  try {
    const receipt = (await chrome.storage.local.get("workstreamArchiveReceipt"))
      .workstreamArchiveReceipt;
    if (receipt) {
      await acknowledgeWorkstreamArchive(receipt, (tab) => {
        if (!tab.url) return false;
        const url = new URL(tab.url);
        return (
          url.origin === "https://chatgpt.com" &&
          url.pathname === `/c/${receipt.conversationId}`
        );
      });
      if (
        (await chrome.storage.local.get("workstreamArchiveReceipt"))
          .workstreamArchiveReceipt
      )
        return;
    }
    const response = await call("/workstreams/archive");
    if (response.ok && Array.isArray(response.data?.actions)) {
      for (const action of response.data.actions) {
        await archiveWorkstreamChat(action).catch(async (error) => {
          await call("/workstreams/archive", {
            method: "POST",
            body: JSON.stringify({
              id: action.id,
              actionId: action.actionId,
              error: String(error.message).slice(0, 500),
            }),
          });
        });
      }
    }
    await cleanupRetiredWorkstreamArchives();
  } finally {
    archivingWorkstreams = false;
  }
}

chrome.alarms.create(WORKSTREAM_ALARM, { periodInMinutes: 1 });
