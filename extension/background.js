
// Chrome exits when its last tab closes, and the browser service then restarts it, dropping
// every chat's observer (2026-10-10 00:28: a clean browser exit with no daemon-side close). Every
// close in this worker goes through here, which opens a blank tab first when the target is the
// last one.
async function removeTabKeepingBrowser(tabIds) {
  const closing = new Set(Array.isArray(tabIds) ? tabIds : [tabIds]);
  const tabs = await chrome.tabs.query({});
  if (tabs.length > 0 && tabs.every((tab) => closing.has(tab.id))) {
    await chrome.tabs.create({ url: 'about:blank', active: false });
  }
  await chrome.tabs.remove(tabIds);
}

/**
 * Service worker: the only part of the extension that talks to the app.
 *
 * The pairing token lives here and in chrome.storage.local, never in a content
 * script and never in the page. A content script that were somehow compromised can
 * ask this worker to post observations about the page it is already reading; it
 * cannot read the token, cannot reach the app on its own (the app refuses a
 * https://chatgpt.com origin), and there is no message that makes the app touch a
 * file, run a command or change a permission.
 *
 * Discovery is a scan of five fixed loopback ports for a /hello that identifies the
 * app. Nothing is broadcast and nothing listens.
 *
 * This worker also owns the observation journal. A content script lives only as long as
 * its page: a reload, a navigation or a crash takes its memory with it, and ChatGPT
 * virtualises old turns, so what is gone is often gone for good. So a content script
 * hands an observation over immediately and the durable copy lives here, in
 * chrome.storage.session — which survives this worker being shut down (Chrome does that
 * after seconds of idling) and dies with the browser, which is the right lifetime for a
 * record the app has not accepted yet.
 */

const PORTS = [8765, 8766, 8767, 8768, 8769];
const HELLO_TIMEOUT_MS = 1200;
const REQUEST_TIMEOUT_MS = 10_000;
/** Bumped only when the request/response shape changes; the app compares it. */
const BRIDGE_PROTOCOL = 8;

/**
 * Journal caps. The byte figure is what actually matters — chrome.storage.session has a
 * ten-megabyte budget for the whole extension — and the count keeps a pathological run
 * of tiny events from making every write expensive.
 */
const MAX_JOURNAL = 4000;
const MAX_JOURNAL_BYTES = 4 * 1024 * 1024;
const BATCH = 100;
const RETRY_ALARM = 'clf-bridge-drain';
const WORKSTREAM_ALARM = 'clf-workstream-recovery';
const WORKSTREAM_ROUTE_RECONCILE_MS = 30 * 60 * 1000;
let archivingWorkstreams = false;
let workstreamRouteReconcileWork = null;
/** Browser renders that ignored an archive/recovery probe, not failed conversations. */
const workstreamUnresponsiveProbeTabs = new Map();
let retryAlarmScheduled = false;

let port = null;
let token = null;
let loaded = false;
/**
 * The one `load()` in flight, shared by everything that has to wait for it.
 *
 * `loaded` alone is not a guard, because it is only set after two awaited storage reads.
 * Chrome stops this worker after seconds of idling, so the cold path is the normal path:
 * two tabs report at the same moment, both see `loaded === false`, and both walk the whole
 * of load(). The first finishes, its handler enqueues an observation and persists it — and
 * then the second finishes and assigns the journal it read *before* that write straight
 * over the global. The entry the first handler already answered `ok` for is gone, and
 * nothing anywhere reports a loss, because as far as both halves are concerned each did
 * its job. Serialising initialisation is the whole fix: after this, the second caller
 * awaits the same promise and never re-reads.
 */
let loading = null;

/**
 * Set when the user disconnected on purpose, and cleared only when they connect again.
 *
 * Without it, "Disconnect" cleared the token and the very next `/hello` handed this
 * browser a new one — a button whose effect lasted until the next poll, roughly two
 * seconds. Auto-provisioning is right for a browser that has never connected and wrong
 * for one that was told to stop, and only this flag can tell those two apart.
 */
let disconnected = false;
/**
 * Monotonic user connection intent for this worker lifetime.
 *
 * `/pair` is an async mint. A user can press Disconnect after that request has left but
 * before its response arrives; without an intent fence the old response writes its token and
 * clears `disconnected`, undoing the newer click. Worker restart needs no persisted generation
 * because an in-flight fetch cannot survive it; the persisted `disconnected` flag is the
 * cross-worker authority.
 */
let connectionEpoch = 0;

/**
 * The `/pair` in flight, shared by everything that wants a token.
 *
 * Several tabs coming back at once all find no token and all call `/pair`. Each call
 * mints a fresh credential and invalidates the one before it, so the tabs rotate each
 * other's tokens: every request 401s, drops its token, and provisions again. One promise
 * means one credential no matter how many callers arrive together.
 */
let pairing = null;
let pairingEpoch = -1;
let pairingReconnect = false;
/** Most recent pairing failure, for the popup. Process-local and never a credential. */
let pairingError = null;

/**
 * When the app was last confirmed to be on `port`, and how long that is believed for.
 *
 * `discover()` used to run a `/hello` before every authenticated request, which doubled
 * the bridge traffic of an already-chatty poll and, with several tabs open, could spend
 * the 900/min budget on nothing but asking whether the app was still there. A failed
 * request re-checks immediately, so nothing is lost by believing a recent answer.
 */
let portCheckedAt = 0;
let portCompatible = null;
let appVersion = null;
let appProtocol = null;
const PORT_TRUST_MS = 30_000;

/**
 * Observations accepted from content scripts but not yet accepted by the app.
 *
 * Each entry carries the conversation it was observed in, captured at that moment.
 * Flushing groups by that field rather than labelling a whole batch with whatever
 * conversation happens to be current — a tab that moves from chat A to chat B while the
 * app is unreachable would otherwise file A's messages into B's history.
 */
let journal = [];
/** The one journal flush currently talking to the app, if any. */
let drainWork = null;

/**
 * What the last /events delivery did, kept only so the popup can show it.
 *
 * Nothing in the transport reads this. It exists because "is my chat actually reaching
 * the app?" was previously answerable only by reading the app's log, and a popup that
 * cannot answer it is a popup that gets replaced by guesswork.
 */
let delivery = { at: 0, ok: null, events: 0, total: 0, conversationId: null, status: 0, error: null };
/** Idempotent conversation-close deliveries awaiting an app ACK. */
let closeOutbox = [];
let closing = false;
/**
 * Command acknowledgements accepted from a content script but not yet accepted by the app.
 *
 * A fresh ChatGPT page is allowed to disappear immediately after it tells this worker that
 * its bootstrap was sent. Keeping that result only in the page, or only in the request that
 * happens to be in flight, creates a classic lost-final-ACK window: the app may commit the
 * command and the HTTP response may still be lost, after which the page is gone and nobody
 * retries. This outbox is worker-owned and storage.session-backed for exactly the same reason
 * as the observation journal. The wire payload is intentionally the existing /commands/ack
 * body unchanged; durability is a transport concern, not a protocol fork.
 */
let commandAckOutbox = [];
let ackingCommands = false;

/**
 * Which ChatGPT conversation each browser tab currently represents.
 *
 * Conversation lifetime is a browser-level fact, not a document-level one. A content
 * script dies on reload and `pagehide` fires even though the tab and conversation are
 * still alive; with two tabs on one chat, either document can disappear while the other
 * remains. Keeping this in the service worker lets a tab reload without closing the
 * app-side session and lets `/closed` mean the last live tab really left.
 *
 * Persisted in storage.session because Chrome routinely stops this worker while tabs stay
 * open. `chrome.tabs.onRemoved` wakes it again and can then retire the right conversation.
 */
let tabConversations = {};
/** Browser-supplied document owner for each tab, plus bounded retired owners. */
let tabDocuments = {};
/** Highest same-document SPA navigation generation accepted for each tab. */
let tabEpochs = {};
let retiredDocuments = {};
/** Durable terminal lease; cleared only when a different browser document speaks. */
let terminalDocuments = {};

/**
 * Command ids this browser has already delivered.
 *
 * All that is left of the delivery bookkeeping. There used to be an `opened` list beside it,
 * for a periodic alarm that opened tabs for commands nobody had delivered; the app opens the
 * chat itself, exactly once, and a command that does not get taken up fails rather than being
 * arranged for again. This one stays because a marked page that reloads must not type the
 * same bootstrap into a second conversation.
 */
let settled = [];
/**
 * Existing-chat revivals that a content document saw while the target chat was not yet safe for
 * another user message. Marker + conversation only: the prime's actual text stays exclusively in
 * the app-side durable command/broker state until a submit-ready page redeems it.
 *
 * Unlike the observation journal this lives in storage.local. A browser restart clears
 * storage.session, and "browser closed while the worker's final answer is still settling" is a
 * normal wait, not permission to lose the wake request. Stale markers are harmless because the
 * bridge redeem is still the authority fence and rejects commands that no longer exist.
 */
let deferredRevivals = [];
/** One in-flight same-tab offer per deferred command in this MV3 worker lifetime. */
const deferredRevivalOffers = new Map();
/**
 * While the app-opened marked fallback exists, prefer the worker tab that already owned the
 * conversation. Browser-session only because numeric tab ids do not survive a browser restart.
 */
let revivalPreferences = {};

function load() {
  if (loaded) return Promise.resolve();
  if (!loading) {
    loading = loadOnce().finally(() => {
      // Only ever cleared after loadOnce() has run to completion or thrown. A throw leaves
      // `loaded` false, so the next caller genuinely retries rather than proceeding on
      // half-initialised globals.
      loading = null;
    });
  }
  return loading;
}

async function loadOnce() {
  const stored = await chrome.storage.local.get(['port', 'token', 'disconnected', 'deferredRevivals', 'commandAckOutbox']);
  port = typeof stored.port === 'number' ? stored.port : null;
  token = typeof stored.token === 'string' ? stored.token : null;
  // Deliberately in `local` rather than `session`: a choice to disconnect that a browser
  // restart undoes is not a choice, it is a delay.
  disconnected = stored.disconnected === true;
  deferredRevivals = Array.isArray(stored.deferredRevivals) ? stored.deferredRevivals.slice(-100) : [];
  const live = await chrome.storage.session.get([
    'settled',
    'journal',
    'tabConversations',
    'tabDocuments',
    'tabEpochs',
    'retiredDocuments',
    'terminalDocuments',
    'closeOutbox',
    'commandAckOutbox',
    'revivalPreferences',
    'delivery',
    'commandTabs'
  ]);
  settled = Array.isArray(live.settled) ? live.settled : [];
  journal = Array.isArray(live.journal) ? live.journal : [];
  tabConversations =
    live.tabConversations && typeof live.tabConversations === 'object' && !Array.isArray(live.tabConversations)
      ? { ...live.tabConversations }
      : {};
  tabDocuments = live.tabDocuments && typeof live.tabDocuments === 'object' ? { ...live.tabDocuments } : {};
  tabEpochs = live.tabEpochs && typeof live.tabEpochs === 'object' ? { ...live.tabEpochs } : {};
  retiredDocuments =
    live.retiredDocuments && typeof live.retiredDocuments === 'object' ? { ...live.retiredDocuments } : {};
  terminalDocuments =
    live.terminalDocuments && typeof live.terminalDocuments === 'object' ? { ...live.terminalDocuments } : {};
  closeOutbox = Array.isArray(live.closeOutbox) ? live.closeOutbox.slice(-200) : [];
  // Browser-close durability: a send already accepted by ChatGPT is irreversible. Its final ACK
  // therefore has to survive storage.session being cleared on browser restart. Prefer the local
  // copy, while still accepting the old session copy as an upgrade migration path.
  commandAckOutbox = Array.isArray(stored.commandAckOutbox)
    ? stored.commandAckOutbox.slice(-200)
    : Array.isArray(live.commandAckOutbox)
      ? live.commandAckOutbox.slice(-200)
      : [];
  revivalPreferences =
    live.revivalPreferences && typeof live.revivalPreferences === 'object' && !Array.isArray(live.revivalPreferences)
      ? { ...live.revivalPreferences }
      : {};
  if (live.delivery && typeof live.delivery === 'object' && !Array.isArray(live.delivery)) {
    delivery = { ...delivery, ...live.delivery };
  }
  // Custody of a tab the app opened for a command has to outlive this worker. The service
  // worker is torn down every few idle seconds, and holding this in memory alone meant the
  // sweep woke with an empty map: a command that never acknowledged left its tab open for the
  // life of the browser, and those tabs accumulated one per unacknowledged command.
  commandTabs.clear();
  if (Array.isArray(live.commandTabs)) {
    for (const entry of live.commandTabs) {
      const tabId = Number(entry?.tabId);
      const openedAt = Number(entry?.openedAt);
      const commandId = typeof entry?.commandId === 'string' ? entry.commandId : '';
      if (!Number.isInteger(tabId) || !Number.isFinite(openedAt) || !commandId) continue;
      commandTabs.set(tabId, { commandId, openedAt });
    }
  }
  // Tab lifecycle events can wake this worker and deliver the app-opened marker while the
  // storage read above is still in flight. Those events cannot mutate commandTabs directly —
  // the restored snapshot would overwrite them — but register_document is waiting on this same
  // load barrier and needs the marker *before* its continuation runs. Merge the synchronous
  // pre-load inbox here, inside the barrier, instead of scheduling another .then() behind every
  // other waiter. This makes "load complete" mean the exact tab custody observed during load is
  // already visible to registerDocument().
  for (const [tabId, entry] of pendingCommandTabs) {
    if (!commandTabs.has(tabId)) commandTabs.set(tabId, entry);
  }
  pendingCommandTabs.clear();
  loaded = true;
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
        delivery
      }),
      // Only small command-control metadata crosses browser restarts. No transcript and no
      // revival text is duplicated into extension storage.
      chrome.storage.local.set({
        commandAckOutbox: commandAckOutbox.slice(-200),
        deferredRevivals: deferredRevivals.slice(-100)
      })
    ])
  );
  liveWriteQueue = write.then(
    () => undefined,
    () => undefined
  );
  return write;
}

/**
 * Writes the journal where it will survive this worker being shut down.
 *
 * Chrome stops the service worker after seconds of idling, so an in-memory journal is
 * not a journal at all. If the write is refused the size estimate was optimistic, so
 * compact harder and try once more; only if *that* fails is durability genuinely lost,
 * and then the journal says so in place rather than pretending it is safe.
 */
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
            'chat_error',
            '⚠ The browser refused to store this extension’s pending observations. Until the app accepts them they exist only in memory, so closing the browser or reloading the extension would lose them.'
          )
        );
      }
      return false;
    }
  }
}

function persistJournal() {
  // storage.session.set is asynchronous and whole-snapshot writes may complete out of order.
  // Serialize them so an older snapshot can never land after a newer one while both callers
  // were already told their observations were durable.
  const write = journalWriteQueue.then(() => persistJournalNow());
  journalWriteQueue = write.then(
    () => undefined,
    () => undefined
  );
  return write;
}

// --------------------------------------------------------------------- journal

/**
 * Events that are dropped only when there is genuinely nothing else to give up.
 *
 * Progress lines are not among them: they are dense, repetitive, and their outline can
 * be inferred from what surrounds them. A user message cannot be inferred from anything.
 */
const ESSENTIAL = new Set(['user_message', 'assistant_message', 'chat_error', 'turn_start', 'turn_end']);

/**
 * Cached per-entry serialised size, kept out-of-band so measuring an entry does not
 * mutate the thing we later write to chrome.storage.session.
 *
 * The old cache lived as `entry.b`. That made every measured entry several bytes larger
 * after it had been measured, so the journal could report itself under the 4 MiB cap
 * while the actual JSON written to Chrome was already over it.
 */
const sizeCache = new WeakMap();
const utf8 = new TextEncoder();

function sizeOf(entry) {
  const cached = sizeCache.get(entry);
  if (typeof cached === 'number') return cached;
  let bytes = 500;
  try {
    // Chrome limits storage by bytes. JS string length counts UTF-16 code units, so German
    // text, CJK and especially emoji could make the journal several times larger than this
    // guard believed and turn an acknowledged observation back into volatile RAM.
    bytes = utf8.encode(JSON.stringify(entry)).byteLength;
  } catch {
    // A malformed observation will be rejected by the app later; keep its pressure
    // estimate conservative here so it cannot bypass the browser journal cap.
  }
  sizeCache.set(entry, bytes);
  return bytes;
}

/** Exact JSON-array size for the journal itself, including commas and brackets. */
function totalBytes() {
  if (journal.length === 0) return 2;
  let sum = 2 + journal.length - 1;
  for (const entry of journal) sum += sizeOf(entry);
  return sum;
}

/**
 * Copies the identity that decides where one queued observation may be delivered.
 *
 * A fresh chat has no conversation id yet, so `provisional` is just as important as the
 * eventual id. Worker provenance also has to stay on the exact row that carried it: combining
 * an agent label from one row with another row's command id would manufacture authority.
 */
function routeOf(entry) {
  return {
    conversationId: entry && typeof entry.conversationId === 'string' ? entry.conversationId : null,
    provisional: entry && typeof entry.provisional === 'string' ? entry.provisional : null,
    agent: entry && typeof entry.agent === 'string' ? entry.agent : null,
    agentCommandId: entry && typeof entry.agentCommandId === 'string' ? entry.agentCommandId : null
  };
}

function routeKey(entry) {
  const route = routeOf(entry);
  return JSON.stringify([route.conversationId, route.provisional, route.agent, route.agentCommandId]);
}

function gapEntry(source, kind, text) {
  return { ...routeOf(source), gap: true, event: { kind, time: Date.now(), text } };
}

/**
 * Brings the journal back inside both budgets — count *and* bytes.
 *
 * Both matter and for different reasons: the count keeps a run of tiny events from
 * making every write expensive, and the byte figure is the one Chrome enforces. Being
 * under one while over the other is what quietly turned this journal back into plain
 * RAM, because chrome.storage.session then refused the write.
 *
 * Progress lines go first, oldest first. Essentials are given up only when dropping
 * every last progress line still leaves the journal over budget — and when that
 * happens it is stated in the record, in place, rather than closed over. A history with
 * an acknowledged hole is usable; one with an invisible hole is not.
 *
 * `tighten` compacts to roughly three quarters of the budget instead of exactly to it,
 * used when Chrome has already refused a write and the estimate is evidently optimistic.
 */
function makeRoom(tighten = false) {
  const countCap = tighten ? Math.floor(MAX_JOURNAL * 0.75) : MAX_JOURNAL;
  const byteCap = tighten ? Math.floor(MAX_JOURNAL_BYTES * 0.75) : MAX_JOURNAL_BYTES;
  // Measure once. sizeOf() is cached, but summing all 4,000 retained entries on every
  // discarded row still made quota compaction quadratic under a long outage.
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
  /** Updates a gap and keeps the running exact serialised size in sync. */
  const setGapText = (gap, text) => {
    const before = sizeOf(gap);
    gap.event.text = text;
    sizeCache.delete(gap);
    bytes += sizeOf(gap) - before;
  };

  // Pass one: progress and other non-essential lines, oldest first. The gap marker is
  // inserted on the first removal and counts against the limits while we keep trimming,
  // so pressure can never make the algorithm delete its own evidence of what was lost.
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
      bucket = { gap: gapEntry(entry, 'progress', ''), dropped: 0 };
      progressGaps.set(key, bucket);
      insertAt(index, bucket.gap);
      progressAt = index + 1;
    }
    bucket.dropped++;
    setGapText(
      bucket.gap,
      `⚠ ${bucket.dropped} progress line(s) observed here were dropped in the browser before the app accepted them. The app was unreachable and the local queue was full.`
    );
  }
  if (fits()) return;

  // Pass two: essentials themselves have to go. This is real loss, so keep one durable
  // marker naming exactly what kinds disappeared. As above, the marker is present while
  // trimming, which guarantees the final journal is genuinely inside both caps.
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
      bucket = { gap: gapEntry(entry, 'chat_error', ''), lost: 0, counts: {} };
      lossGaps.set(key, bucket);
      insertAt(index, bucket.gap);
      lossAt = index + 1;
    }
    bucket.lost++;
    bucket.counts[entry.event.kind] = (bucket.counts[entry.event.kind] || 0) + 1;
    const detail = Object.entries(bucket.counts)
      .map(([kind, count]) => `${count} ${kind}`)
      .join(', ');
    setGapText(
      bucket.gap,
      `⚠ ${bucket.lost} observation(s) (${detail}) were lost in the browser before the app accepted them: the local journal hit its storage limit while the app was unreachable. This part of the history is incomplete.`
    );
  }
}

function enqueue(entries) {
  for (const entry of entries) {
    if (!entry || !entry.event || typeof entry.event.kind !== 'string') continue;
    journal.push({
      conversationId: typeof entry.conversationId === 'string' ? entry.conversationId : null,
      // Observations made before ChatGPT has assigned a conversation id are held under
      // the tab that saw them; bindProvisional() renames them once the id exists.
      provisional: typeof entry.provisional === 'string' ? entry.provisional : null,
      agent: typeof entry.agent === 'string' ? entry.agent : null,
      agentCommandId: typeof entry.agentCommandId === 'string' ? entry.agentCommandId : null,
      workstreamCommandId: typeof entry.workstreamCommandId === 'string' ? entry.workstreamCommandId : null,
      event: entry.event
    });
  }
  makeRoom();
}

/**
 * Gives a real conversation id to everything a tab observed before one existed.
 *
 * A brand new chat has no id until ChatGPT accepts the first message, and that is
 * exactly when the first user message is observed. Those entries are journalled here
 * immediately under the tab's key, so a reload in that window does not take them with
 * it, and this renames them the moment the id turns up.
 *
 * Only entries observed in the last ten minutes are bound. A tab that sat on an empty
 * composer this morning and is used for a different chat this afternoon must not have
 * the morning's observations filed into the afternoon's conversation.
 */
const PROVISIONAL_TTL_MS = 10 * 60 * 1000;

function bindProvisional(provisional, conversationId) {
  if (!provisional || !conversationId) return 0;
  const cutoff = Date.now() - PROVISIONAL_TTL_MS;
  let bound = 0;
  for (const entry of journal) {
    if (entry.provisional !== provisional || entry.conversationId) continue;
    if (typeof entry.event.time === 'number' && entry.event.time < cutoff) continue;
    entry.conversationId = conversationId;
    entry.provisional = null;
    sizeCache.delete(entry);
    bound++;
  }
  return bound;
}

/**
 * Promotes a fresh command's durable ACK gate once ChatGPT finally assigns /c/<id>.
 *
 * A command may report `sent` before the fresh route exists. Its observations are still
 * journalled under this document's provisional key, so if the ACK itself is waiting on a
 * transient bridge failure we must carry that same identity forward when `bind` happens.
 * Otherwise the newly named observations could overtake the still-pending command result.
 */
function bindCommandAckProvisional(provisional, conversationId) {
  if (!provisional || !conversationId) return 0;
  let bound = 0;
  for (const entry of commandAckOutbox) {
    if (!entry || entry.conversationId || entry.provisional !== provisional) continue;
    entry.conversationId = conversationId;
    bound++;
  }
  return bound;
}

/**
 * Delivers what the app has not accepted yet, one conversation at a time.
 *
 * Nothing leaves the journal until the app answers 200 for that batch. A 413 is the one
 * case where retrying unchanged is pointless, so the batch is halved instead.
 */
/** Records one /events attempt for the popup's diagnostics. Never affects delivery. */
function noteDelivery(result, count, conversationId) {
  delivery = {
    at: Date.now(),
    ok: result.ok === true,
    events: count,
    total: delivery.total + (result.ok === true ? count : 0),
    conversationId: conversationId || null,
    status: result.status || 0,
    error: result.ok === true ? null : String(result.error || `HTTP ${result.status || 0}`)
  };
}

/** Finds the next deliverable conversation and its first batch in one journal pass. */
function nextJournalBatch(preferredConversationId = null) {
  const blocked = new Set();
  for (const ack of commandAckOutbox) {
    if (ack && ack.conversationId) blocked.add(ack.conversationId);
  }
  const preferred = cleanConversationId(preferredConversationId);
  let conversationId =
    preferred && !blocked.has(preferred) && journal.some((entry) => entry.conversationId === preferred)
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
    if (entry.conversationId !== conversationId || mine.length >= BATCH) continue;
    mine.push(entry);
    // Recovery provenance must come from the same journal entry. Older entries can have an
    // agent label but no command id; keep delivering them, but never upgrade that label into
    // worker-binding authority by combining it with another row's command id.
    if (!agent && entry.agent && entry.agentCommandId) {
      agent = entry.agent;
      agentCommandId = entry.agentCommandId;
    }
    if (!workstreamCommandId && entry.workstreamCommandId) workstreamCommandId = entry.workstreamCommandId;
    if (mine.length >= BATCH) break;
  }
  return conversationId ? { conversationId, mine, agent, agentCommandId, workstreamCommandId } : null;
}

async function drainOnce(preferredConversationId = null) {
  await load();
  if (journal.length === 0 || !token) return { ok: true, pending: journal.length };
  let guard = 0;
  while (journal.length > 0 && guard++ < 20) {
    // A command page deliberately holds its page-local observations until its final ACK is
    // handed to this worker. Preserve the same ordering after that hand-off: if transport
    // leaves the ACK in the durable outbox, do not let observations from that command's
    // concrete conversation overtake it. Other conversations remain independent.
    const batch = nextJournalBatch(preferredConversationId);
    if (!batch) break;
    const { conversationId, mine, agent, agentCommandId, workstreamCommandId } = batch;
    const result = await call('/events', {
      method: 'POST',
      body: JSON.stringify({
        conversationId,
        agent,
        agentCommandId,
        workstreamCommandId,
        events: mine.map((entry) => entry.event)
      })
    });
    noteDelivery(result, mine.length, conversationId);
    if (result.status === 413 && mine.length > 1) {
      // Too big for the app to accept. Send half; the remainder stays queued.
      const half = mine.slice(0, Math.floor(mine.length / 2));
      const retry = await call('/events', {
        method: 'POST',
        body: JSON.stringify({ conversationId, agent, agentCommandId, events: half.map((entry) => entry.event) })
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
          'chat_error',
          '⚠ One browser observation was too large for the local bridge and was replaced by this explicit gap.'
        )
      );
      continue;
    }
    if (!result.ok) {
      // A permanently malformed/authenticated item must not hold every later
      // conversation hostage. Replace it with an explicit gap and continue; transport,
      // auth, throttling and server failures remain retryable.
      if (result.status >= 400 && result.status < 500 && ![401, 408, 409, 426, 429].includes(result.status)) {
        const rejected = mine[0];
        journal = journal.filter((entry) => entry !== rejected);
        if (!rejected.gap) {
          journal.unshift(
            gapEntry(
              rejected,
              'chat_error',
              `⚠ One browser observation was rejected by the local bridge (HTTP ${result.status}) and was replaced by this explicit gap.`
            )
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

/**
 * Starts a journal drain if one is not already running.
 *
 * Normal observation delivery deliberately keeps the old contention semantics: once an entry
 * is durable in storage.session, a second tab should not have to wait for another chat's slow
 * /events request merely because that request is already in flight. Goal joins explicitly in
 * deliverConversationJournal(), because its correctness depends on the delivery boundary.
 */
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
  return journal.reduce((count, entry) => count + (entry.conversationId === conversationId ? 1 : 0), 0);
}

/** Proves this conversation has no accepted-but-undelivered transcript before Goal reads it. */
async function deliverConversationJournal(conversationId) {
  // One pass can carry 2,000 rows (20 × BATCH). Three attempts cover the full 4,000-row
  // journal even if the first merely joins a flush that was already serving another chat.
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = journalCountForConversation(conversationId);
    if (before === 0) return true;
    // Unlike ordinary journal callers, Goal must join a flush already in flight. Only after
    // it ends can a targeted pass prove whether this conversation reached the app.
    if (drainWork) await drainWork;
    if (journalCountForConversation(conversationId) === 0) return true;
    await drain(conversationId);
    const after = journalCountForConversation(conversationId);
    if (after === 0) return true;
    // The first pass may only have joined somebody else's in-flight drain. Once a targeted
    // pass itself makes no progress, transport/ACK ordering prevents us proving the context.
    if (attempt > 0 && after >= before) return false;
  }
  return journalCountForConversation(conversationId) === 0;
}

// -------------------------------------------------------------------- transport

async function fetchBounded(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const external = init.signal;
  const abort = () => controller.abort();
  if (external && external.aborted) controller.abort();
  else if (external && typeof external.addEventListener === 'function') external.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (external && typeof external.removeEventListener === 'function') external.removeEventListener('abort', abort);
  }
}

// A tab held for a command is work, exactly like an unsent outbox entry: it is the only thing
// that will ever close that tab. Leaving it out of these two predicates cleared the alarm as soon
// as the outboxes drained, so the sweep stopped running and every unacknowledged command left its
// tab open for the life of the browser.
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
    if (chrome.alarms && typeof chrome.alarms.create === 'function') {
      chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 0.25, periodInMinutes: 1 });
      retryAlarmScheduled = true;
    }
  } catch {
    // A later content-script message or browser lifecycle wake still retries.
  }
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
    if (chrome.alarms && typeof chrome.alarms.clear === 'function') void chrome.alarms.clear(RETRY_ALARM);
    retryAlarmScheduled = false;
  } catch {
    // No alarms API in narrow test harnesses.
  }
}

async function hello(candidate) {
  try {
    const response = await fetchBounded(`http://127.0.0.1:${candidate}/hello`, {
      cache: 'no-store',
      headers: versionHeaders()
    }, HELLO_TIMEOUT_MS);
    if (!response.ok) return null;
    const body = await response.json();
    return body && body.app === 'chat-on-steroids' ? body : null;
  } catch {
    return null;
  }
}

/** Lets the app say plainly when the two halves are out of step. */
function versionHeaders() {
  let version = '0';
  try {
    version = chrome.runtime.getManifest().version;
  } catch {
    // Not worth failing a request over.
  }
  return { 'x-extension-version': version, 'x-extension-protocol': String(BRIDGE_PROTOCOL) };
}

/**
 * Finds the app, preferring the port that worked last time.
 *
 * A recent confirmation is believed rather than re-checked. The alternative was a
 * `/hello` in front of every authenticated request, which doubled the traffic of a poll
 * that already runs every two seconds in every open tab. Nothing is lost by it: a request
 * to a port the app has left fails, and a failure re-checks immediately.
 */
async function discover(force = false) {
  await load();
  if (port !== null && !force) {
    if (Date.now() - portCheckedAt < PORT_TRUST_MS) return { port, paired: token !== null, compatible: portCompatible !== false, version: appVersion, bridge: appProtocol };
    const body = await hello(port);
    if (body) {
      if (body.disconnected === true) await latchAppDisconnect();
      portCheckedAt = Date.now();
      portCompatible = body.compatible !== false && body.bridge === BRIDGE_PROTOCOL;
      appVersion = typeof body.version === 'string' ? body.version : null;
      appProtocol = Number.isFinite(Number(body.bridge)) ? Number(body.bridge) : null;
      return { port, paired: body.paired === true, compatible: portCompatible, version: appVersion, bridge: appProtocol };
    }
  }
  for (const candidate of PORTS) {
    const body = await hello(candidate);
    if (body) {
      if (body.disconnected === true) await latchAppDisconnect();
      port = candidate;
      portCheckedAt = Date.now();
      portCompatible = body.compatible !== false && body.bridge === BRIDGE_PROTOCOL;
      appVersion = typeof body.version === 'string' ? body.version : null;
      appProtocol = Number.isFinite(Number(body.bridge)) ? Number(body.bridge) : null;
      await persist();
      return { port: candidate, paired: body.paired === true, compatible: portCompatible, version: appVersion, bridge: appProtocol };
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

/** Forgets that the app was ever confirmed, so the next call really looks. */
function forgetPort() {
  portCheckedAt = 0;
  portCompatible = null;
}

/**
 * Mirrors an explicit app-side Disconnect into this browser's own durable latch.
 *
 * `false` from the app is deliberately not authoritative here: this browser may itself have
 * been disconnected from the popup, and merely observing an app that is willing to pair is
 * not user intent to reconnect. Only an explicit successful pair clears the local latch.
 */
async function latchAppDisconnect() {
  token = null;
  disconnected = true;
  await persist();
}

/** One authenticated request. Returns { ok, status, data } and never throws. */
async function call(path, init = {}, retried = false) {
  await load();
  const found = await discover();
  if (!found) return { ok: false, status: 0, error: 'app_not_found' };
  if (found.compatible === false) return { ok: false, status: 426, error: 'incompatible_extension' };
  if (!token) {
    // Somebody disconnected this browser on purpose. Quietly getting a new token here is
    // how "Disconnect" came to mean "disconnect until the next poll".
    if (disconnected) return { ok: false, status: 401, error: 'disconnected' };
    // First use. Ask the app for a token instead of asking the user for one — see
    // provision() for why that is not a downgrade.
    const got = await provision();
    if (!got.ok) return { ok: false, status: 401, error: got.error || 'not_paired' };
  }
  try {
    const response = await fetchBounded(`http://127.0.0.1:${found.port}${path}`, {
      ...init,
      cache: 'no-store',
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...versionHeaders(),
        authorization: `Bearer ${token}`
      }
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      if (data && data.error === 'browser_disconnected') {
        await latchAppDisconnect();
        return { ok: false, status: 401, error: 'disconnected', data };
      }
      // Our token no longer matches the app's — it was reset, or the app's storage was
      // rebuilt. Drop ours and provision a new one once, rather than retrying forever
      // with a credential that will never work again or making the user do it by hand.
      token = null;
      await persist();
      if (retried) return { ok: false, status: 401, error: 'not_paired' };
      return call(path, init, true);
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    // The request never reached anything, so the belief that the app is on this port is
    // exactly what has just been disproved. Next call looks properly.
    forgetPort();
    return { ok: false, status: 0, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Gets this browser a bearer token, with nothing for the user to type.
 *
 * There used to be a six-digit code shown in the app and entered in the extension popup.
 * It bought nothing: the only callers that can reach the app at all are already on this
 * machine's loopback interface — the app refuses any web origin outright — so the code
 * was asking the user to prove something the network had already proved. What it did cost
 * was the first-run path, which failed until somebody found the popup.
 *
 * The token itself stays: it is what keeps a second local program from driving the bridge
 * by accident, and it is why the marker in a chat URL is harmless on its own.
 */
function provision(reconnect = false) {
  // Singleflight. Everything that wants a token waits on the same request: `/pair` mints
  // a fresh credential and invalidates the one before it, so two concurrent callers do
  // not get two tokens, they get one working token and one that has already been revoked.
  // A pairing from an *older* connection intent is deliberately not shared: Disconnect may
  // have happened while it was in flight, and a later explicit Connect must be able to mint
  // under the new intent without waiting for/accepting that stale result.
  const intent = connectionEpoch;
  if (pairing && pairingEpoch === intent && pairingReconnect === reconnect) return pairing;
  const work = pairOnce(intent, reconnect).then((result) => {
    pairingError = result && result.ok
      ? null
      : {
          error: result && result.error ? String(result.error) : 'pair_failed',
          message: result && result.message ? String(result.message) : ''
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
  if (!found) return { ok: false, error: 'app_not_found' };
  if (found.compatible === false) return { ok: false, error: 'incompatible_extension' };
  try {
    const response = await fetchBounded(`http://127.0.0.1:${found.port}/pair`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', ...versionHeaders() },
      body: JSON.stringify(reconnect ? { reconnect: true } : {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data.token !== 'string') {
      if (data && data.error === 'browser_disconnected') {
        await latchAppDisconnect();
        return { ok: false, error: 'disconnected', message: data.message };
      }
      return { ok: false, error: data.error || `HTTP ${response.status}`, message: data.message };
    }
    // The response belongs to the connection state that launched it. A newer Disconnect is
    // authoritative and must not be undone just because the network answered out of order.
    if (intent !== connectionEpoch) return { ok: false, error: 'disconnected' };
    token = data.token;
    // Connecting is the counterpart of disconnecting, and the only thing that clears it.
    disconnected = false;
    await persist();
    scheduleRetry();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// -------------------------------------------------------------------- commands

/**
 * Fetches the one command a marked page was opened for.
 *
 * Redeeming by id is what replaced the single global "pending bootstrap" slot. That slot
 * was consumed by whichever fresh tab asked first, so a tab that came up before the slot
 * was filled got nothing and never asked again, while a later unrelated tab could take a
 * bootstrap meant for something else. An id in the URL cannot be taken by the wrong page,
 * survives the tab being reloaded, and can be asked for as many times as it takes.
 *
 * The app answers 404 for a command that has been cancelled, superseded, or already
 * sent, so a stale marker types nothing.
 */
async function redeemCommand(id, client, conversationId = null) {
  await load();
  if (!id || settled.includes(id)) return { ok: true, command: null };
  const body = { id, client };
  if (typeof conversationId === 'string' && conversationId) body.conversationId = conversationId;
  const result = await call('/commands/redeem', { method: 'POST', body: JSON.stringify(body) });
  if (result.status === 404) return { ok: true, command: null, gone: true };
  // The app is holding every send for a ChatGPT usage limit. Nothing to type now, and nothing
  // to report: the command stays queued and is redeemed after the hold.
  if (result.status === 503 && result.data && result.data.error === 'usage_limit_hold') return { ok: true, command: null, held: true };
  // Another page already owns this command. Not an error to report: this page simply is not
  // the one the app is talking to, and it must type nothing.
  if (result.status === 409) return { ok: true, command: null, gone: true };
  if (!result.ok) return { ok: false, error: result.error || `HTTP ${result.status}` };
  const command = result.data && result.data.command ? result.data.command : null;
  return { ok: true, command };
}

function commandAckPayload(id, status, error, conversationId, agent, client, preSubmissionFailure, messageId) {
  return {
    id,
    status,
    ...(status === 'sent' && messageId ? { messageId } : {}),
    ...(status === 'failed' && preSubmissionFailure === true ? { preSubmissionFailure: true } : {}),
    error: error || undefined,
    conversationId: conversationId || undefined,
    agent: agent || undefined,
    client: client || undefined
  };
}

/**
 * Retries command ACKs independently of command redemption or page lifetime.
 *
 * 404/409 are terminal ownership answers from the current bridge contract: the command no
 * longer exists or another document owns it, so replaying the same result can never apply it.
 * Transport failures, throttling, auth repair and 426 incompatibility remain queued. A later
 * compatible app/extension pair can therefore finish an ACK that was already durable here.
 */
async function drainCommandAcks(targetId = null) {
  await load();
  if (ackingCommands || commandAckOutbox.length === 0 || !token) {
    return { ok: true, pending: commandAckOutbox.length, queued: commandAckOutbox.length > 0 };
  }
  ackingCommands = true;
  let targetResult = null;
  let changed = false;
  try {
    for (const entry of [...commandAckOutbox]) {
      if (!entry || typeof entry.id !== 'string' || !entry.id) {
        commandAckOutbox = commandAckOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        continue;
      }
      const payload = commandAckPayload(
        entry.id,
        entry.status === 'failed' ? 'failed' : 'sent',
        entry.error,
        entry.conversationId,
        entry.agent,
        entry.client,
        entry.preSubmissionFailure, entry.messageId
      );
      const result = await call('/commands/ack', { method: 'POST', body: JSON.stringify(payload) });
      if (entry.id === targetId) targetResult = result;

      if (result.ok || result.status === 404 || result.status === 409) {
        if (
          result.ok &&
          payload.status === 'sent' &&
          payload.conversationId &&
          Number.isInteger(entry.tabId)
        ) {
          let currentConversation =
            cleanConversationId(tabConversations[String(entry.tabId)]) ?? null;
          try {
            const tab = await chrome.tabs.get(entry.tabId);
            currentConversation =
              conversationForTab(tab) ?? currentConversation;
          } catch {
            // The ACK remains valid if its tab closed immediately after submission.
          }
          if (
            currentConversation &&
            currentConversation !== payload.conversationId
          ) {
            await call('/workstreams/routes', {
              method: 'POST',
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
        commandAckOutbox = commandAckOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        if (result.ok && result.data?.committed !== false && payload.status === 'sent' && !payload.agent) {
          // The app is authoritative. Settling before its ACK made a transient rejection
          // blacklist a valid superseding resume command for the rest of the browser session.
          settled = [...new Set([...settled, payload.id])].slice(-40);
        }
        continue;
      }

      // A normalized current payload should not get a permanent 4xx other than the ownership
      // answers above. Do not spin forever if the bridge explicitly rejects one, but preserve
      // the statuses that can become valid after auth/version/backoff recovery.
      if (result.status >= 400 && result.status < 500 && ![401, 408, 426, 429].includes(result.status)) {
        commandAckOutbox = commandAckOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        continue;
      }
      scheduleRetry();
      break;
    }
    if (changed) await persistLive();
    if (commandAckOutbox.length > 0) scheduleRetry();
    else clearRetryIfIdle();
    if (targetResult) return { ...targetResult, pending: commandAckOutbox.length };
    return { ok: true, pending: commandAckOutbox.length, queued: commandAckOutbox.length > 0 };
  } finally {
    ackingCommands = false;
  }
}

async function ackCommand(id, status, error, conversationId, agent, client, source = null, preSubmissionFailure = false, messageId = null) {
  await load();
  if (!id) return { ok: false, status: 400, error: 'bad_command_id' };
  const payload = commandAckPayload(id, status, error, conversationId, agent, client, preSubmissionFailure, messageId);
  const queued = {
    ...payload,
    tabId: source && Number.isInteger(source.tab) ? source.tab : null,
    provisional: payload.conversationId ? null : tabKey(source),
    queuedAt: Date.now()
  };
  // One command has one terminal page result. Replace an earlier replay copy rather than
  // allowing duplicate storage entries to race each other after a worker restart.
  commandAckOutbox = [...commandAckOutbox.filter((entry) => entry && entry.id !== id), queued].slice(-200);
  // Durability is established before any network attempt. If storage itself fails the message
  // handler rejects and the page is told truthfully that this worker did not take custody.
  await persistLive();
  scheduleRetry();
  return drainCommandAcks(id);
}

function deferredRevivalId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return id && id.length <= 128 ? id : null;
}

// A marker's age is the age of the wake it stands for, not of the last time a tab restated its
// preference. Re-queuing the same id carries the original stamp forward; stamping Date.now() again
// holds the entry permanently under the TTL in recoverDeferredRevivals(), which then reopens that
// conversation's tab on every service-worker start for the life of the profile.
function carriedQueuedAt(id) {
  const existing = deferredRevivals.find((entry) => entry && deferredRevivalId(entry.id) === id);
  const queuedAt = Number(existing?.queuedAt);
  return Number.isFinite(queuedAt) ? queuedAt : Date.now();
}

async function rememberDeferredRevival(idValue, conversationValue) {
  await load();
  const id = deferredRevivalId(idValue);
  const conversationId = cleanConversationId(conversationValue);
  if (!id || !conversationId) return false;
  // There can only be one not-yet-redeemed wake for one existing conversation. Seeing a newer
  // marker for the same chat is app-side proof that an older extension-only recovery marker is
  // obsolete. Keeping both is worse than redundant: recoverDeferredRevivals() can put the old
  // marker into the exact document's pre-redeem wait and make the current wake bounce off `busy`.
  const retiredIds = deferredRevivals
    .filter((entry) => entry && entry.id !== id && cleanConversationId(entry.conversationId) === conversationId)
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
        cleanConversationId(entry.conversationId) !== conversationId
    ),
    { id, conversationId, queuedAt: carriedQueuedAt(id) }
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
    typeof raw !== 'object' ||
    cleanConversationId(raw.conversationId) === null ||
    !Number.isInteger(raw.fallbackTabId) ||
    !Number.isInteger(raw.preferredTabId)
  ) {
    return null;
  }
  return raw;
}

async function rememberPreferredRevival(idValue, conversationValue, fallbackTabId, preferredTabId) {
  await load();
  const id = deferredRevivalId(idValue);
  const conversationId = cleanConversationId(conversationValue);
  if (!id || !conversationId || !Number.isInteger(fallbackTabId) || !Number.isInteger(preferredTabId)) return false;
  const retiredIds = deferredRevivals
    .filter((entry) => entry && entry.id !== id && cleanConversationId(entry.conversationId) === conversationId)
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
        cleanConversationId(entry.conversationId) !== conversationId
    ),
    { id, conversationId, queuedAt: carriedQueuedAt(id) }
  ].slice(-100);
  revivalPreferences[id] = { conversationId, fallbackTabId, preferredTabId };
  await persistLive();
  return true;
}

async function clearRevivalPreference(idValue) {
  const id = deferredRevivalId(idValue);
  if (!id || !Object.prototype.hasOwnProperty.call(revivalPreferences, id)) return false;
  delete revivalPreferences[id];
  await persistLive();
  return true;
}

function clearRevivalPreferencesForTab(tabId) {
  if (!Number.isInteger(tabId)) return false;
  let changed = false;
  for (const [id, raw] of Object.entries(revivalPreferences)) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.fallbackTabId === tabId || raw.preferredTabId === tabId) {
      delete revivalPreferences[id];
      changed = true;
    }
  }
  return changed;
}

// Closing a conversation's tab retires its wake. Dropping only the preference leaves the marker,
// and recoverDeferredRevivals() then reopens that conversation on the next service-worker start,
// so a closed tab reappears no matter how often it is closed.
function forgetDeferredRevivalsForConversation(conversationValue) {
  const conversationId = cleanConversationId(conversationValue);
  if (!conversationId) return false;
  const doomed = deferredRevivals.filter(
    (entry) => entry && cleanConversationId(entry.conversationId) === conversationId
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
    (entry) => entry && cleanConversationId(entry.conversationId) !== conversationId
  );
  return true;
}

async function forgetDeferredRevival(idValue) {
  await load();
  const id = deferredRevivalId(idValue);
  if (!id) return false;
  const before = deferredRevivals.length;
  deferredRevivals = deferredRevivals.filter((entry) => entry && entry.id !== id);
  deferredRevivalOffers.delete(id);
  delete revivalPreferences[id];
  revivalDeferrals.delete(id);
  revivalTabReloaded.delete(id);
  if (deferredRevivals.length !== before) await persistLive();
  return deferredRevivals.length !== before;
}

/**
 * A stable key for the tab an observation came from.
 *
 * The tab id, not the page: it survives a reload, which is exactly the window where an
 * un-bound observation would otherwise be lost. Falls back to a per-worker constant if
 * Chrome does not name the sender, which only costs precision when several fresh chats
 * are opened at once and never misfiles anything that already has a conversation id.
 */
function tabKey(source) {
  return source && Number.isInteger(source.tab) && source.documentId
    ? `tab-${source.tab}:${source.documentId}`
    : 'tab-unknown';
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
  return sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
}

function senderDocument(sender) {
  if (!sender || (sender.frameId !== undefined && sender.frameId !== 0)) return null;
  return typeof sender.documentId === 'string' && sender.documentId.length > 0 ? sender.documentId : null;
}

function messageEpoch(message) {
  const value = Number(message && message.navigationEpoch);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * Whether a terminal lease was a wrong prediction about a document that is still running.
 *
 * `markTerminal` is speculative by construction: it fires from `chrome.tabs.onUpdated`
 * the moment Chrome says a navigation is *starting*, and stamps whichever document the tab
 * currently holds. The design then assumed a replacement document would always arrive and
 * clear the stamp. When one does not — an aborted navigation, a redirect that reports a
 * second `loading` after the replacement has already registered, a soft route change, a
 * prerender that never commits — the stamp lands on the tab's own live document, and from
 * then on `authorizeDocument` answers `tab_closed` to every message it sends while
 * `registerDocument` answers `tab_closed` to its attempt to re-register. Nothing in the
 * browser could clear it, so the tab kept reading ChatGPT perfectly and delivered none of
 * it until the user happened to reload. That is the 2026-08-21 blackout: a live tab whose
 * request-id evidence never reached the app, so `agents action=spawn` was refused with
 * UNIDENTIFIED_CALLER while the popup showed the request id it had already read.
 *
 * A message arriving here is itself the disproof. Chrome does not deliver `runtime.sendMessage`
 * from a document that no longer exists, so an inbound message from the tab's *current*
 * document means that document is alive; a tab that really went away fails `tabs.get`, and a
 * document that really was replaced is barred by `retiredDocuments`, which this never touches.
 * Only the speculative half of the lease is given up.
 */
async function terminalPredictionWrong(id, key, documentId) {
  if (!Object.prototype.hasOwnProperty.call(terminalDocuments, key)) return false;
  if (typeof tabDocuments[key] !== 'string' || tabDocuments[key] !== documentId) return false;
  let tab = null;
  try {
    tab = await chrome.tabs.get(id);
  } catch {
    return false;
  }
  if (!tab || !isChatGptUrl(tab.url)) return false;
  // A document can still send extension IPC during the overlap between navigation starting
  // and Chrome replacing that document. In that window tabs.get() may already describe the
  // destination ChatGPT URL, so the message proves only that the old document is *dying*, not
  // that the loading event was a false terminal prediction. Reopen the lease only after
  // Chrome itself says the tab is settled and has no destination still pending.
  if (tab.status === 'loading') return false;
  if (typeof tab.pendingUrl === 'string' && tab.pendingUrl !== '') return false;
  return true;
}

/**
 * Establishes one current browser document per tab from Chrome's MessageSender authority.
 *
 * A body field would be page-controlled and is not accepted. A different document can take
 * over a live tab (reload/update) and retires the old id permanently. A terminal lease still
 * rejects delayed IPC from a dying document and a document that was actually superseded;
 * what it no longer does is outlive the live document it was wrongly stamped on — see
 * `terminalPredictionWrong`.
 */
async function authorizeDocument(sender, message) {
  await load();
  const id = tabId(sender);
  const documentId = senderDocument(sender);
  if (id === null || !documentId) return { ok: false, error: 'document_identity_missing' };
  const key = String(id);
  const retired = Array.isArray(retiredDocuments[key]) ? retiredDocuments[key] : [];
  if (retired.includes(documentId)) return { ok: false, error: 'stale_document' };
  const current = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
  const requestedEpoch = messageEpoch(message);
  const currentEpoch = Number.isSafeInteger(tabEpochs[key]) ? tabEpochs[key] : 0;
  let terminal = Object.prototype.hasOwnProperty.call(terminalDocuments, key);
  if (terminal && (await terminalPredictionWrong(id, key, documentId))) {
    delete terminalDocuments[key];
    terminal = false;
    await persistLive();
  }
  if (terminal) {
    return { ok: false, error: !current || current === documentId ? 'tab_closed' : 'document_unregistered' };
  }
  if (current === documentId && !terminal) {
    if (requestedEpoch < currentEpoch) return { ok: false, error: 'stale_navigation' };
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
  if (id === null || !documentId) return { ok: false, error: 'document_identity_missing' };
  const key = String(id);
  const retired = Array.isArray(retiredDocuments[key]) ? retiredDocuments[key] : [];
  if (retired.includes(documentId)) return { ok: false, error: 'stale_document' };
  const current = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
  const requestedEpoch = messageEpoch(message);
  const terminal = Object.prototype.hasOwnProperty.call(terminalDocuments, key);
  // Same rule as authorizeDocument, and it matters more here: this is the one message type
  // that bypasses authorization, so it is the only way a live document that was wrongly
  // retired can ever come back. Refusing it on the lease alone is what made the blackout
  // permanent — content.js re-sends `register_document` on every failure and simply got the
  // same `tab_closed` forever.
  if (terminal && current === documentId && !(await terminalPredictionWrong(id, key, documentId))) {
    return { ok: false, error: 'tab_closed' };
  }
  if (current && current !== documentId) await adoptFreshReloadProvisional(id, documentId);
  if (current && current !== documentId) retiredDocuments[key] = [...new Set([...retired, current])].slice(-8);
  tabDocuments[key] = documentId;
  tabEpochs[key] = requestedEpoch;
  delete terminalDocuments[key];
  await persistLive();
  // If the marker is still present on this document, use it directly. This closes the MV3
  // startup race where the tab lifecycle event arrived before loadOnce() finished restoring
  // commandTabs and the page reached register_document before deferred custody was installed.
  // The lifecycle-owned copy remains necessary for ChatGPT's transient `/c/WEB:...` rewrite,
  // which can erase both query and fragment before content.js starts.
  const visibleCommandId =
    markerFromUrl(sender?.tab?.url) || markerFromUrl(sender?.tab?.pendingUrl);
  if (visibleCommandId && !commandTabs.has(id)) noteCommandTab(id, visibleCommandId);
  // The app-opened command marker can disappear before this content document starts.
  // ChatGPT now rewrites a fresh `/?clf=...` tab through a transient `/c/WEB:...` route,
  // dropping both query and fragment. onCreated/onUpdated already captured the marker in
  // commandTabs; return that exact tab-owned command here so the replacement document can
  // redeem it even when the router erased the URL copy. The bridge lease remains the final
  // single-owner fence, so a stale commandTabs entry can at worst redeem to 404/409 and type
  // nothing.
  const commandId = commandTabs.get(id)?.commandId || visibleCommandId || null;
  return { ok: true, tab: id, documentId, navigationEpoch: requestedEpoch, commandId };
}

function ownsDocument(source) {
  if (!source || !Number.isInteger(source.tab) || !source.documentId) return false;
  const key = String(source.tab);
  return (
    tabDocuments[key] === source.documentId &&
    (!Number.isSafeInteger(source.navigationEpoch) || tabEpochs[key] === source.navigationEpoch) &&
    !Object.prototype.hasOwnProperty.call(terminalDocuments, key) &&
    !(Array.isArray(retiredDocuments[key]) && retiredDocuments[key].includes(source.documentId))
  );
}

async function markTerminal(id) {
  await load();
  const key = String(id);
  const documentId = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
  terminalDocuments[key] = documentId;
  // Do not purge provisional fresh-chat observations here. A full ChatGPT reload is a document
  // boundary too, and onUpdated deliberately calls markTerminal() before it knows whether the
  // replacement document is the same chat. releaseTab() owns the destructive purge because it
  // runs only after the tab actually closes or concretely leaves ChatGPT.
  await persistLive();
  return documentId;
}

function cleanConversationId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return /^(?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64}$/i.test(id) ? id : null;
}

/** Records a tab's current conversation without writing storage on every poll. */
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
  // WEB:<uuid> and local-chatgpt:<uuid> are client-only routes resolved to the server id below.
  if (/^(?:WEB|local-chatgpt):/i.test(conversationId)) void resolveWebRoute(id, conversationId).catch(() => undefined);
  let promoted = false;
  if (previous && previous !== conversationId) {
    try {
      const result = await call('/workstreams/routes', {
        method: 'POST',
        body: JSON.stringify({
          promotions: [{ from: previous, to: conversationId }],
        }),
      });
      promoted =
        result.ok &&
        Number.isFinite(Number(result.data?.promoted)) &&
        Number(result.data.promoted) > 0;
    } catch {
      // Browser route promotion is controller metadata. Normal close handling below remains
      // the fail-closed fallback if the bridge cannot accept it.
    }
  }
  // A same-tab full navigation is not a close until the replacement document proves it is
  // a different conversation. This keeps ordinary reloads alive while still retiring A
  // when the new document eventually binds B.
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

/**
 * Finds the server conversation behind a tab still on a client-only /c/WEB:<uuid> route.
 *
 * A WEB route is a send the server has not accepted yet: no server conversation exists until
 * ChatGPT creates one and rewrites the URL, and the backend rejects the WEB id (400). The
 * content script reports that rewrite; this is the backstop for a rewrite it missed (dead
 * script after an extension reload, lost POST). The user message ids ChatGPT renders are created client-side and kept by the
 * server, so the recent conversation whose mapping holds one of them is exactly this tab's
 * chat — unambiguous even when several attempts sent identical text.
 */
const webRouteResolutions = new Set();
async function resolveWebRoute(tabId, webId) {
  if (webRouteResolutions.has(webId)) return;
  webRouteResolutions.add(webId);
  try {
    const until = Date.now() + 5 * 60_000;
    while (Date.now() < until) {
      if (cleanConversationId(tabConversations[String(tabId)]) !== webId) return;
      const execution = chrome.scripting.executeScript({
        target: { tabId }, world: 'MAIN', args: [webId],
        func: async (id) => {
          if (decodeURIComponent(location.pathname) !== `/c/${id}`) return { moved: true };
          const ids = [...document.querySelectorAll('[data-message-id]')]
            .filter((node) => node.getAttribute('data-message-author-role') === 'user')
            .map((node) => node.getAttribute('data-message-id'))
            .filter(Boolean);
          if (ids.length === 0) return { pending: 'no rendered user message' };
          const session = await fetch('/api/auth/session', { credentials: 'include', signal: AbortSignal.timeout(15_000) });
          if (!session.ok) return { pending: `session_http_${session.status}` };
          const { accessToken } = await session.json();
          const headers = { Authorization: `Bearer ${accessToken}` };
          const listed = await fetch('/backend-api/conversations?offset=0&limit=10&order=updated', {
            headers, credentials: 'include', signal: AbortSignal.timeout(15_000)
          });
          if (!listed.ok) return { pending: `list_http_${listed.status}` };
          const recent = Date.now() - 15 * 60_000;
          for (const item of (await listed.json()).items || []) {
            if (Date.parse(item.create_time) < recent) continue;
            const one = await fetch(`/backend-api/conversation/${item.id}`, {
              headers, credentials: 'include', signal: AbortSignal.timeout(15_000)
            });
            if (!one.ok) continue;
            const mapping = (await one.json()).mapping || {};
            if (ids.some((messageId) => mapping[messageId])) return { serverId: item.id };
          }
          return { pending: 'not listed yet' };
        }
      });
      const result = (await Promise.race([execution, sleep(45_000).then(() => null)]).catch(() => null))?.[0]?.result;
      if (result?.moved) return;
      const serverId = cleanConversationId(result?.serverId);
      if (serverId && !/^(?:WEB|local-chatgpt):/i.test(serverId)) {
        await call('/workstreams/routes', {
          method: 'POST',
          body: JSON.stringify({ promotions: [{ from: webId, to: serverId }] })
        });
        return;
      }
      await sleep(15_000);
    }
  } finally {
    webRouteResolutions.delete(webId);
  }
}

function conversationStillOpen(conversationId) {
  return Object.values(tabConversations).some((value) => value === conversationId);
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
  if (closing || closeOutbox.length === 0 || !token) return { ok: true, pending: closeOutbox.length };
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
      const result = await call('/closed', {
        method: 'POST',
        body: JSON.stringify({ conversationId })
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

/**
 * Removes one tab's ownership and closes the app-side conversation only if it was last.
 *
 * `expected` protects an old page's delayed close from deleting a mapping that the same
 * tab has already replaced with a new conversation.
 */
async function releaseTab(tab, expected = null, expectedDocument = null, expectedEpoch = null) {
  await load();
  if (typeof tab !== 'number') return { ok: true, closed: false };
  const key = String(tab);
  const stillOwned = () =>
    (!expectedDocument || tabDocuments[key] === expectedDocument) &&
    (!Number.isSafeInteger(expectedEpoch) || tabEpochs[key] === expectedEpoch);
  if (!stillOwned()) return { ok: true, closed: false };
  // A fresh chat can have durable provisional observations before ChatGPT assigns /c/<id>.
  // Once this browser tab concretely leaves ChatGPT (or closes), those observations cannot be
  // safely rebound to a later unrelated chat that happens to reuse the same tab id.
  const provisional = expectedDocument ? `tab-${tab}:${expectedDocument}` : null;
  const reloadProvisional = reloadProvisionalKey(tab);
  const beforeJournal = journal.length;
  journal = journal.filter(
    (entry) =>
      (!provisional || entry.provisional !== provisional) &&
      (!reloadProvisional || entry.provisional !== reloadProvisional)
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
  // Deliver anything still queued before telling the app the final browser view is gone.
  await drain();
  if (!stillOwned() || conversationStillOpen(conversationId)) return { ok: true, closed: false };
  await enqueueClose(conversationId);
  const delivered = await drainCloses();
  return { ok: true, closed: delivered.pending === 0, pendingClose: delivered.pending };
}

function conversationFromUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || (url.hostname !== 'chatgpt.com' && url.hostname !== 'chat.openai.com')) return null;
    const match = /^\/c\/((?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64})/i.exec(decodeURIComponent(url.pathname));
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function isChatGptUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && (url.hostname === 'chatgpt.com' || url.hostname === 'chat.openai.com');
  } catch {
    return false;
  }
}

/** Serializes every ownership transition and owned side effect for one browser tab. */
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

const HANDLERS = {
  async register_document(_message, sender) {
    const result = await registerDocument(sender, _message);
    if (result && result.ok === true) void recoverDeferredRevivals().catch(() => undefined);
    return result;
  },
  async status() {
    await load();
    const found = await discover();
    // Provisioning here as well as in call() is what makes the popup show "Connected"
    // the first time it is opened, rather than a truthful but useless "not paired".
    // Not after a deliberate disconnect: opening the popup to check is not a request to
    // undo the thing the popup was opened to check.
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
      ...(pairingError ? { pairError: pairingError } : {})
    };
  },
  async pair() {
    await load();
    // This message exists only behind the popup's Connect/Retry control. Advance the intent
    // generation so an older silent provision already on the wire cannot win after this
    // explicit reconnect, then tell the app this /pair is allowed to clear its durable latch.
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
    // Invalidate any `/pair` already on the wire before changing the visible/persisted state.
    connectionEpoch++;
    token = null;
    // Remembered, not just cleared. Otherwise the next request — two seconds away in any
    // open tab — provisions a new token and the browser is connected again.
    disconnected = true;
    pairingError = null;
    await persist();
    return { ok: true };
  },
  /** Ask every eligible ChatGPT tab to rebuild its Chat On Steroids activity stream now. */
  async overwriteNow() {
    await load();
    const known = Object.keys(tabConversations)
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value));
    // The registry is authoritative for session lifetime, but it is populated only after a
    // page has bound/observed something. A valid ChatGPT tab can therefore be absent at the
    // exact moment the user turns Overwrite on. Discover the same host allowlist used by
    // extension-reload recovery and union it with the durable registry. Host permissions in
    // manifest.json already authorize URL-filtered tabs.query on these origins.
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
          .map((tab) => (tab && typeof tab.id === 'number' ? tab.id : NaN))
          .filter((value) => Number.isInteger(value))
      ])
    ];
    let applied = 0;
    for (const id of tabs) {
      try {
        const result = await chrome.tabs.sendMessage(id, { type: 'clf-overwrite-now' });
        if (result && result.ok === true) applied += 1;
      } catch {
        // A tab may be between navigations/reloads and temporarily have no receiver. The
        // registry is tab-lifetime state, so do not retire it merely because one send raced.
      }
    }
    return { ok: true, tabs: applied, attempted: tabs.length };
  },
  /**
   * Everything this worker and the visible page know about the chat in front of the user.
   *
   * Read-only and popup-only. It exists because the three questions people actually have
   * — did it pick up this chat, what is the chat called, is anything reaching the app —
   * were previously unanswerable without opening the app's log next to the browser's.
   */
  async tabStatus() {
    await load();
    let active = null;
    try {
      const found = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      active = found && found.length > 0 ? found[0] : null;
    } catch {
      active = null;
    }
    const tab = active && typeof active.id === 'number' ? active.id : null;
    const key = tab === null ? null : String(tab);
    const isChat = isChatGptUrl(active && active.url);
    const bound = key ? cleanConversationId(tabConversations[key]) : null;
    const documentId = key && typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
    const provisional = tab !== null && documentId ? `tab-${tab}:${documentId}` : null;
    const terminal = key ? Object.prototype.hasOwnProperty.call(terminalDocuments, key) : false;

    let page = null;
    if (tab !== null && isChat) {
      try {
        page = await chrome.tabs.sendMessage(tab, { type: 'clf-page-status' });
      } catch {
        // No live recorder in that document: an unreloaded tab from before this extension
        // was loaded, or a page still starting up. Reported as such rather than as an error.
        page = null;
      }
    }

    let chatTabs = 0;
    try {
      chatTabs = (await chrome.tabs.query({ url: CHATGPT_TAB_URLS })).length;
    } catch {
      chatTabs = 0;
    }

    const conversationId = bound || (page && cleanConversationId(page.conversationId)) || conversationFromUrl(active && active.url);
    return {
      tab,
      isChat,
      url: isChat ? String((active && active.url) || '') : null,
      conversationId,
      bound: bound !== null,
      documentId,
      epoch: key && Number.isSafeInteger(tabEpochs[key]) ? tabEpochs[key] : null,
      terminal,
      recorder: page !== null,
      page,
      chatTabs,
      pending: journal.filter(
        (entry) =>
          (conversationId && entry.conversationId === conversationId) ||
          (provisional && entry.provisional === provisional)
      ).length,
      pendingAll: journal.length,
      pendingCloses: closeOutbox.length,
      pendingCommandAcks: commandAckOutbox.length,
      delivery
    };
  },
  /**
   * Takes observations off a content script's hands.
   *
   * Answering ok means "journalled here", not "the app has it". That is the point: the
   * page can be reloaded a moment later, and this worker will keep retrying delivery.
   * Entries with no conversation id yet are journalled too, under the tab that saw
   * them, so the very first message of a fresh chat is durable before ChatGPT has
   * decided what to call the conversation.
   */
  async events(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const key = tabKey(source);
    const entries = (Array.isArray(message.entries) ? message.entries : []).map((entry) =>
      entry && !entry.conversationId ? { ...entry, provisional: key } : entry
    );
    enqueue(entries);
    let ackBound = 0;
    if (message.conversationId) {
      bindProvisional(key, message.conversationId);
      ackBound = bindCommandAckProvisional(key, message.conversationId);
    }
    const stored = await persistJournal();
    if (ackBound > 0) await persistLive();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    if (ackBound > 0) await drainCommandAcks();
    const result = await drain();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    return { ok: true, pending: result.pending, durable: stored };
  },

  /**
   * The tab now knows which conversation it is in.
   *
   * Everything it observed beforehand belongs to that conversation, including anything
   * journalled during a page load that happened before the id existed — the tab key
   * survives a reload, which is the whole reason it is the tab and not the page.
   */
  async bind(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const key = tabKey(source);
    const bound = bindProvisional(key, String(message.conversationId || ''));
    const ackBound = bindCommandAckProvisional(key, String(message.conversationId || ''));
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
  /**
   * Registers exact request-id ownership for the currently live ChatGPT turn.
   *
   * Unlike normal transcript events this is an acknowledged identity operation: the app
   * creates/reuses the conversation session, stores the request-id join, reads it back, and
   * tells the page which ids are actually confirmed. content.js retries unconfirmed ids on a
   * later Fiber scan, so a sleeping worker/app can delay attribution but cannot silently turn a
   * known request into a permanent Unattributed call.
   */
  async correlate(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const calls = Array.isArray(message.calls) ? message.calls : [];
    if (calls.length === 0) return { ok: false, error: 'bad_request_evidence' };
    const result = await call('/correlations', {
      method: 'POST',
      body: JSON.stringify({ conversationId, calls })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  async activity(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    // Goal drafts are conversation-scoped in the app but browser writes are tab-scoped. Tell
    // the app which tab is polling so two tabs showing the same chat cannot both receive and
    // submit one ready Goal draft.
    const query =
      `?conversationId=${encodeURIComponent(message.conversationId)}` +
      `&since=${Number(message.since) || 0}` +
      `&goalClient=${encodeURIComponent(String(source.tab))}`;
    const result = await call(`/activity${query}`);
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /** Reinstall the least-trusted MAIN-world reader when a live content script loses it. */
  async repair_fiber(_message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    try {
      await chrome.scripting.executeScript({
        target: { tabId: source.tab, documentIds: [source.documentId] },
        world: 'MAIN',
        files: ['fiber.js']
      });
      return ownsDocument(source) ? { ok: true } : { ok: false, error: 'stale_document' };
    } catch {
      return { ok: false, error: 'fiber_repair_failed' };
    }
  },
  async closed(message, _sender, source) {
    // releaseTab drains the queue and posts /closed itself, and only when this was the
    // last live tab on the conversation.
    return releaseTab(source.tab, message.conversationId, source.documentId, source.navigationEpoch);
  },
  async compact(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/compact', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: message.conversationId,
        resume: message.resume !== false,
        cancel: message.cancel === true,
        // The capture. `token` names the transaction the page was given when it marked the
        // compaction turn, and `summary` is that turn's own answer. Both are forwarded
        // verbatim and only together: the app refuses a brief whose token does not name an
        // open continuation for this chat, which is what keeps some other tab's text from
        // ever becoming this session's handoff.
        ...(typeof message.token === 'string' && typeof message.summary === 'string'
          ? { token: message.token, summary: message.summary }
          : {})
      })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  async auto_compact_claim(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/compact/claim-auto', {
      method: 'POST',
      body: JSON.stringify({ conversationId: message.conversationId })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * The goal loop: this page saw its turn genuinely finish and wants the next user message.
   *
   * The API key never comes near this worker. The app is handed the conversation id and the
   * generation id and answers with a draft — which is also why `turnId` is forwarded
   * verbatim: it is the app's idempotency key, and a retried send must not become a second
   * message in somebody's chat.
   */
  async goal_draft(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, status: 400, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    // Goal builds its prompt from the app's durable session transcript. The final assistant
    // row that caused this request can still be only in this worker's storage.session journal
    // when an earlier /events call was delayed or failed. Spend no OpenRouter request until
    // that row has crossed the same /events boundary normal transcript delivery uses.
    if (!(await deliverConversationJournal(conversationId))) {
      return { ok: false, status: 503, error: 'transcript_not_delivered', retryable: true };
    }
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/draft', {
      method: 'POST',
      body: JSON.stringify({
        conversationId,
        turnId: String(message.turnId || ''),
        clientId: String(source.tab)
      })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * Raises the exact tab whose owned document has just triggered Goal.
   *
   * The sender is the locator. Never search by conversation and never open a fallback: focus is
   * only presentation after the content script has independently decided a completed turn is
   * Goal-worthy. That keeps background visibility out of completion/draft authority and makes a
   * duplicate tab impossible on this path.
   */
  async goal_focus(message, sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, status: 400, error: 'bad_conversation_id' };
    const key = String(source.tab);
    const registeredConversation = cleanConversationId(tabConversations[key]);
    if (registeredConversation && registeredConversation !== conversationId) {
      return { ok: false, error: 'stale_conversation' };
    }
    if (!registeredConversation) {
      await noteTabConversation(source, conversationId);
      if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    }
    try {
      const activated = await chrome.tabs.update(source.tab, { active: true });
      const senderWindow = sender && sender.tab && typeof sender.tab.windowId === 'number' ? sender.tab.windowId : null;
      const windowId = senderWindow ?? (activated && typeof activated.windowId === 'number' ? activated.windowId : null);
      if (windowId !== null) await chrome.windows.update(windowId, { focused: true });
    } catch {
      // Focus is a courtesy. The page owns Goal regardless, so browser/UI refusal must not turn
      // a valid hidden completion into a failed continuation.
      return ownsDocument(source) ? { ok: false, error: 'focus_failed' } : { ok: false, error: 'stale_document' };
    }
    return ownsDocument(source) ? { ok: true, focused: true } : { ok: false, error: 'stale_document' };
  },
  /** Typed, or given up on. Either way that draft is spent. */
  async goal_ack(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/ack', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: message.conversationId,
        token: String(message.token || ''),
        outcome: message.outcome,
        clientId: String(source.tab)
      })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * This chat's specific goal, set or cleared from the settings sheet.
   *
   * The text is the user's own and goes straight through; the app bounds and trims it and
   * answers with what it actually stored, which is what the sheet then draws.
   */
  async goal_objective(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, status: 400, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/objective', {
      method: 'POST',
      body: JSON.stringify({ conversationId, text: String(message.text || '') })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * The opening message for a chat ChatGPT has not named yet.
   *
   * No conversation id, because there is none to send: this is the request whose answer
   * becomes the message that causes ChatGPT to issue one. Everything else about it is an
   * ordinary goal draft, and the key stays in the app exactly as it does for those.
   */
  async goal_open(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/open', {
      method: 'POST',
      body: JSON.stringify({ text: String(message.text || '') })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * The same two settings, for a chat that has no feed to read them from.
   *
   * `/activity` carries them otherwise, and it needs a conversation id. A New Chat has none
   * and is still somewhere a goal can be written, so the sheet above that composer asks for
   * them directly. Read-only, and conversation-free by construction.
   */
  async settings_get(_message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/settings', { method: 'GET' });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /** The composer's settings menu, which owns exactly two switches. */
  async settings_set(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const requestedConversation = cleanConversationId(message.conversationId);
    const key = String(source.tab);
    const registeredConversation = cleanConversationId(tabConversations[key]);
    if (requestedConversation && registeredConversation && requestedConversation !== registeredConversation) {
      return { ok: false, error: 'stale_conversation' };
    }
    if (requestedConversation && !registeredConversation) {
      await noteTabConversation(source, requestedConversation);
      if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    }
    // A named chat's auto-compaction switch is not anonymous global authority. Pass the
    // document's proven conversation to the app so worker-role policy is enforced there even
    // if stale UI state somehow reaches this handler.
    const conversationId = cleanConversationId(tabConversations[key]) ?? requestedConversation;
    const body = {};
    if (typeof message.autoCompact === 'boolean') body.autoCompact = message.autoCompact;
    if (typeof message.goal === 'boolean') body.goal = message.goal;
    if (typeof message.autoCompact === 'boolean' && conversationId) body.conversationId = conversationId;
    const result = await call('/settings', { method: 'POST', body: JSON.stringify(body) });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /** The marked page asking for the one command it was opened for. */
  async redeem(message) {
    return redeemCommand(
      String(message.id || ''),
      String(message.client || ''),
      typeof message.conversationId === 'string' ? message.conversationId : null
    );
  },
  /**
   * A revival page has positively identified the exact target chat but it is not submit-ready
   * yet. Persist only its inert correlation marker so a service-worker/browser restart can put
   * the same durable app command back in front of that conversation. No command text is copied.
   */
  async defer_revival(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const id = deferredRevivalId(message.id);
    if (!id) return { ok: false, error: 'bad_command_id' };
    const senderTabId = Number.isInteger(source?.tab) ? source.tab : null;
    const senderUrl = typeof _sender?.tab?.url === 'string' ? _sender.tab.url : '';
    const senderPendingUrl = typeof _sender?.tab?.pendingUrl === 'string' ? _sender.tab.pendingUrl : '';
    const knownPreference = revivalPreference(id);
    const isFallback =
      senderTabId !== null &&
      (
        knownPreference?.fallbackTabId === senderTabId ||
        revivalReuseAttempted.get(senderTabId) === id ||
        markerFromUrl(senderUrl) === id ||
        markerFromUrl(senderPendingUrl) === id
      );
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
          typeof tab.id === 'number' &&
          tab.id !== senderTabId &&
          conversationForTab(tab) === conversationId
      );
      if (preferred) {
        await rememberPreferredRevival(id, conversationId, senderTabId, preferred.id);
        await reloadHeldTab(id, preferred.id);
        return { ok: true, deferred: true, preferredElsewhere: true };
      }
      if (knownPreference?.preferredTabId && knownPreference.preferredTabId !== senderTabId) {
        await reloadHeldTab(id, knownPreference.preferredTabId);
        // The preferred tab may be between query visibility and document registration. Keep the
        // fallback fenced until a concrete lifecycle event proves that tab really left.
        return { ok: true, deferred: true, preferredElsewhere: true };
      }
    }
    const remembered = await rememberDeferredRevival(id, conversationId);
    if (remembered && senderTabId !== null) deferredRevivalOffers.set(id, senderTabId);
    return remembered ? { ok: true, deferred: true } : { ok: false, error: 'bad_command_id' };
  },
  async forget_revival(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    forgetCommandTab(message.id);
    await forgetDeferredRevival(message.id);
    return { ok: true };
  },
  /**
   * Raises the exact tab whose document is about to drive the composer.
   *
   * Field-proven, paid for in lost ticks: in a background tab ChatGPT's send button reports
   * enabled and the click silently no-ops, leaving an unsent draft that then blocks every
   * later push into that chat. So the content script asks for activation before every
   * composer drive — command delivery and stall recovery alike. The sender is the locator;
   * never a search by conversation. Failure is advisory: the caller still attempts the send
   * and rolls its own inserted text back if the page refuses it.
   */
  async activate_tab(_message, sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    try {
      const activated = await chrome.tabs.update(source.tab, { active: true });
      const senderWindow = sender && sender.tab && typeof sender.tab.windowId === 'number' ? sender.tab.windowId : null;
      const windowId = senderWindow ?? (activated && typeof activated.windowId === 'number' ? activated.windowId : null);
      if (windowId !== null) await chrome.windows.update(windowId, { focused: true });
    } catch {
      return ownsDocument(source) ? { ok: false, error: 'focus_failed' } : { ok: false, error: 'stale_document' };
    }
    return ownsDocument(source) ? { ok: true, focused: true } : { ok: false, error: 'stale_document' };
  },
  async ack(message, sender, source) {
    const id = String(message.id || '');
    const senderTabId =
      sender?.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    // Capture custody before ack cleanup. ChatGPT commonly rewrites `/?clf=<id>` through
    // `/c/WEB:...`, erasing the URL marker before the content script reports a failure.
    // The numeric-tab custody map is the durable proof that this tab was opened by this
    // command; deleting it first made failed fresh tabs impossible to recognise and leaked
    // one ordinary ChatGPT tab per failed attempt.
    const custody =
      senderTabId === null
        ? null
        : commandTabs.get(senderTabId) ?? pendingCommandTabs.get(senderTabId) ?? null;
    const appOpenedForThisCommand = custody?.commandId === id;
    const targetsExistingConversation =
      cleanConversationId(message.conversationId) !== null;
    const result = await ackCommand(
      id,
      message.status === 'failed' ? 'failed' : 'sent',
      message.error,
      message.conversationId,
      message.agent,
      message.client,
      source,
      message.preSubmissionFailure, message.messageId
    );
    // ackCommand first made this irreversible page result durable in the browser-owned outbox.
    // From that point recovery must never reopen the pre-send marker, even if the bridge HTTP
    // response itself was lost; the outbox is now the sole retry path.
    forgetCommandTab(id);
    await forgetDeferredRevival(id);
    if (result.ok && message.status === 'sent' && message.messageId && targetsExistingConversation &&
        revivalReuseAttempted.get(senderTabId) === id) {
      // The app-opened replacement now has a recorded message in the target chat.
      // Only now can another unresponsive copy be removed without losing the route.
      try {
        const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        const frozen = [];
        for (const tab of tabs) {
          if (tab.id !== senderTabId && conversationForTab(tab) === message.conversationId &&
              await probeTab(tab.id) === 'frozen') frozen.push(tab.id);
        }
        await closeStaleDuplicates(message.conversationId, frozen, senderTabId);
      } catch (err) {
        console.warn('Could not check duplicate tabs after confirmed delivery', err);
      }
    }
    // Failed fresh bootstrap pages have no user conversation to preserve. Leaving them open
    // leaks one tab per transport failure (especially under an account-wide rate limit), which
    // then degrades Chrome and makes later delivery failures more likely. Existing-chat
    // revivals carry their target conversation id and are never closed here.
    if (
      message.status === 'failed' &&
      senderTabId !== null &&
      appOpenedForThisCommand &&
      !targetsExistingConversation
    ) {
      try {
        await removeTabKeepingBrowser(senderTabId);
      } catch {
        // onRemoved/sweep custody will handle an already-gone tab.
      }
    }
    return result;
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = message && typeof message.type === 'string' ? HANDLERS[message.type] : null;
  if (!handler) {
    sendResponse({ ok: false, error: 'unknown_message' });
    return false;
  }
  const owned = new Set([
    'events',
    'bind',
    'activity',
    'correlate',
    'closed',
    'compact',
    'auto_compact_claim',
    'goal_draft',
    'goal_focus',
    'goal_ack',
    'goal_objective',
    'goal_open',
    'settings_set',
    'settings_get',
    'repair_fiber',
    'redeem',
    'defer_revival',
    'forget_revival',
    'activate_tab',
    'ack'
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
  const operation = owned.has(message.type) || message.type === 'register_document' ? serializeTab(id, run) : run();
  operation.then(sendResponse, (err) =>
    sendResponse({ ok: false, error: String(err && err.message ? err.message : err) })
  );
  return true;
});

/** The command marker the app puts in a URL it opens, from either the query or the fragment. */
function markerFromUrl(value) {
  try {
    const url = new URL(String(value || ''));
    const fromQuery = url.searchParams.get('clf');
    if (fromQuery) return fromQuery;
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    return new URLSearchParams(hash).get('clf');
  } catch {
    return null;
  }
}

/**
 * Keeps a revival in the tab that chat is already open in.
 *
 * The app opens a URL; the browser makes a tab. That is the right answer for the two
 * commands that open a chat which does not exist yet, and the wrong one for the command that
 * names a chat the user may well be looking at right now: waking a worker would leave them
 * with the same conversation open twice, once per revival, which is exactly the pile of
 * ChatGPT tabs this whole design exists to avoid.
 *
 * So the marker is intercepted at the moment the tab is created — before it has navigated,
 * loaded ChatGPT, or run a content script — and, if that conversation is already open
 * somewhere, handed to the document that has it. Revival routing deliberately does not activate
 * or focus that existing tab: hidden/background delivery is part of the transport contract, and
 * visibility must not be required for the content document to redeem and submit the wake. The
 * empty tab the browser just made is closed again only after the existing document claims.
 *
 * A ping proves only that an existing recorder is alive. It does not prove command ownership:
 * while the service worker awaits that ping the newly opened `/c/<id>?clf=...` page can finish
 * loading and durably redeem the same command. The existing document must therefore redeem the
 * bridge lease itself and report `claimed:true` before the fallback is removed. Whichever page
 * wins that durable lease stays alive; a mere health reply can never kill the winner.
 */
async function reuseOpenChatTab(openedTabId, conversation, commandId) {
  await load();
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  } catch {
    return false;
  }
  const existing = tabs.filter(
    (tab) => tab && typeof tab.id === 'number' && tab.id !== openedTabId && conversationForTab(tab) === conversation
  );
  if (existing.length === 0) return false;
  // Presence is enough to establish preference, even if that document is still starting and
  // cannot answer a ping yet. Persisting this browser-session fence before probing prevents the
  // marked fallback from winning merely because the already-open worker tab needed another render.
  try {
    await rememberPreferredRevival(commandId, conversation, openedTabId, existing[0].id);
  } catch {
    // If browser metadata itself cannot be persisted, keep the fallback alive. The content-side
    // defer custody gate will retry before either document is allowed to redeem/send.
  }
  // The browser routinely holds two or three tabs per conversation and only one carries a live
  // composer, so first-match selection hits a stale duplicate. Probe every copy. The probe
  // distinguishes two kinds of unusable tab and they are treated very differently: a *rejected*
  // ping is a dead/remounting content script — the tab itself may be perfectly healthy and about
  // to recover, so it is skipped but preserved — while a ping that *times out* is a frozen
  // renderer, the field-proven wedge, and once a working tab for the conversation exists those
  // frozen copies are verified-stale duplicates to recycle.
  const frozen = [];
  let sawDead = false;
  let claimedBy = null;
  for (const candidate of existing) {
    const health = await probeTab(candidate.id);
    if (health === 'frozen') {
      frozen.push(candidate.id);
      continue;
    }
    if (health !== 'live') {
      // Two copies of one chat can survive an extension reload differently. A dead first match
      // must not hide a healthy second one and force a third duplicate to remain open.
      sawDead = true;
      continue;
    }
    let reply = null;
    try {
      reply = await chrome.tabs.sendMessage(candidate.id, {
        type: 'clf-run-command',
        id: commandId,
        conversationId: conversation
      });
    } catch {
      // It died after the ping but before it could acquire the lease. Try another already-open
      // copy; if none can claim, the app-opened fallback remains the ordinary delivery path.
      sawDead = true;
      continue;
    }
    if (!reply || reply.ok !== true || reply.claimed !== true) continue;
    claimedBy = candidate.id;
    break;
  }

  if (claimedBy !== null) {
    // This document now owns the command durably. The marked fallback can no longer redeem it,
    // so removing that tab cannot destroy the only owner or cause duplicate user-message sends.
    try {
      await removeTabKeepingBrowser(openedTabId);
    } catch {
      // The fallback may already have been closed by the user. Ownership is still safely here.
    }
    await clearRevivalPreference(commandId).catch(() => undefined);
    await closeStaleDuplicates(conversation, frozen, claimedBy);
    return true;
  }

  if (frozen.length === existing.length && !sawDead) {
    // Every already-open copy is a frozen renderer — the wedge where nothing in those tabs will
    // ever answer again. The preference written above would make the marked fallback defer to a
    // tab that cannot currently redeem. Allow the marked page to proceed. It can still
    // be blank or fail to load; its successful delivery ACK owns duplicate cleanup.
    // A dead-but-remounting recorder never takes this path: that tab may recover, so it keeps
    // both its preference and its tab.
    await clearRevivalPreference(commandId).catch(() => undefined);
  }
  return false;
}

/** How long a tab gets to answer the liveness ping before it counts as frozen. */
const PING_TIMEOUT_MS = 3_000;
/** Distinguishes "no answer yet" from "no answer ever" — only the race can produce it. */
const PING_TIMED_OUT = Symbol('clf-ping-timeout');

/**
 * Bounds browser scripting and tab operations against a renderer that stops
 * answering Chrome altogether. An unresponsive *other* tab must not prevent
 * registration or recovery of managed commands in healthy tabs behind it.
 * Returning a timeout as success would be worse: callers must not record
 * successful reinjection or a successful reload that Chrome never ACKed.
 */
async function boundedManagedBrowserOperation(operation) {
  const result = await Promise.race([
    Promise.resolve().then(operation).then(() => true),
    sleep(PING_TIMEOUT_MS).then(() => false),
  ]);
  if (!result) throw new Error('managed_browser_operation_timeout');
}

/**
 * One tab's content-document health: `'live'`, `'dead'`, or `'frozen'`.
 *
 * `tabs.sendMessage` to a frozen renderer can *hang* rather than reject — Chromium freezes
 * long-backgrounded tabs wholesale — so the probe is raced against a bounded timer, and the
 * timeout is the one signature that separates a frozen renderer (recycle candidate) from a
 * dead/remounting content script (skip, preserve: reload recovery re-injects those).
 */
async function probeTab(tabId) {
  try {
    const alive = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: 'clf-recorder-ping' }),
      new Promise((resolve) => setTimeout(() => resolve(PING_TIMED_OUT), PING_TIMEOUT_MS))
    ]);
    if (alive === PING_TIMED_OUT) return 'frozen';
    return alive && alive.ok === true && alive.recorderVersion === PAGE_RECORDER_VERSION ? 'live' : 'dead';
  } catch {
    return 'dead';
  }
}

/** Whether a tab's content document is alive enough to be handed a command right now. */
async function pingTab(tabId) {
  return (await probeTab(tabId)) === 'live';
}

/**
 * Makes one exact app-owned ChatGPT tab capable of receiving managed commands.
 *
 * Extension reloads invalidate the isolated worlds of already-open tabs. Chromium can then
 * reject programmatic reinjection with a misleading host-permission error even though the
 * loaded manifest and granted origins both include chatgpt.com. A normal navigation restores
 * the manifest content scripts. Reload only the exact tab already selected by a durable
 * managed action; never sweep/reload unrelated ChatGPT tabs.
 */
async function ensureManagedTabScripts(tabId) {
  if (typeof tabId !== 'number') return false;
  if (await pingTab(tabId)) return true;

  // A fresh command tab can be visible to chrome.tabs immediately while its first navigation
  // exists only as pendingUrl. There is no document to inject into yet, and reloading at that
  // point restarts/cancels the very navigation that must create one. onUpdated(status=complete)
  // already re-offers durable command custody, so leave loading tabs entirely alone here.
  try {
    const initial = await Promise.race([
      chrome.tabs.get(tabId), sleep(PING_TIMEOUT_MS).then(() => null),
    ]);
    if (!initial) return false;
    if (initial.status !== 'complete') return false;
  } catch {
    return false;
  }

  try {
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.executeScript({ target: { tabId }, files: ['chatgpt-dom.js'] }));
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['fiber.js'] }));
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }));
    await boundedManagedBrowserOperation(() =>
      chrome.scripting.insertCSS({ target: { tabId }, files: ['overlay.css'] }));
    if (await pingTab(tabId)) return true;
  } catch {
    // A restored pre-extension document can reject scripting despite the origin permission.
    // Reloading this already-authorised managed target lets manifest injection happen normally.
  }

  try {
    await boundedManagedBrowserOperation(() => chrome.tabs.reload(tabId));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const tab = await Promise.race([
        chrome.tabs.get(tabId), sleep(PING_TIMEOUT_MS).then(() => null),
      ]);
      if (!tab) break;
      if (tab.status === 'complete' && (await pingTab(tabId))) return true;
      await sleep(250);
    }
  } catch {
    // Tab closed/navigated while being recovered.
  }
  return false;
}

/**
 * Closes duplicate tabs of one conversation that failed the liveness probe, once a live tab
 * for that conversation is known to exist.
 *
 * Only ever called with tabs that were just probed as unresponsive *and* whose conversation
 * is open elsewhere — the "verified stale duplicate" from the push-path field facts. Each is
 * re-checked immediately before removal so a tab the user navigated somewhere else meanwhile
 * is not touched; anything already gone is simply skipped.
 */
async function closeStaleDuplicates(conversation, tabIds, keepTabId) {
  for (const id of tabIds) {
    if (id === keepTabId) continue;
    try {
      const [tab, kept] = await Promise.all([chrome.tabs.get(id), chrome.tabs.get(keepTabId)]);
      if (conversationFromUrl(kept.url) !== conversation) return;
      if (conversationForTab(tab) !== conversation) continue;
      await removeTabKeepingBrowser(id);
    } catch {
      // Already closed, or the browser refused; either way the duplicate is not ours to force.
    }
  }
}

/**
 * Best current conversation identity for one ChatGPT tab.
 *
 * A concrete `/c/<id>` URL wins. During full reload/startup Chrome can temporarily expose only
 * the ChatGPT root, a pending URL, or no URL at all while our tab registry still durably knows
 * which conversation this numeric tab represents. That transient shape must count as "the exact
 * worker tab is present" for revival routing, otherwise recovery creates a duplicate tab ~at
 * random depending on which lifecycle event won the race.
 *
 * The registry is deliberately ignored when a concrete *different* conversation is in the URL;
 * that is a real A->B navigation and stale registry state must not keep A artificially present.
 */
function conversationForTab(tab) {
  if (!tab || typeof tab.id !== 'number') return null;
  const current = conversationFromUrl(tab.url);
  if (current) return current;
  const pending = conversationFromUrl(tab.pendingUrl);
  if (pending) return pending;
  const urls = [tab.url, tab.pendingUrl].filter((value) => typeof value === 'string' && value);
  if (urls.some((value) => !isChatGptUrl(value))) return null;
  return cleanConversationId(tabConversations[String(tab.id)]);
}

// Chrome may fire tabs.onCreated before either url or pendingUrl is populated, then publish
// the real target on tabs.onUpdated. One marked revival gets exactly one reuse attempt per
// tab+command: retrying on every loading/status update could hand the same command to the
// existing document twice, while keying this only by tab id makes a long-lived worker tab's
// *previous* revival look like fallback authority for every later wake.
const revivalReuseAttempted = new Map();

/**
 * Tabs the app opened for a command, and when.
 *
 * The app opens one tab per command and nothing closes it unless the command completes. A
 * command that is refused or expires therefore leaves its tab behind, and a caller pushing
 * every twenty minutes accumulates them until the browser is full of identical chats. The app
 * cannot close a tab; only this worker can, so a tab is closed here once the command that
 * justified opening it can no longer be alive.
 */
const commandTabs = new Map();
// Synchronous lifecycle custody received before loadOnce() finishes. See the merge in
// loadOnce(): keeping this separate is what prevents the restored storage snapshot from erasing
// a marker while also preventing register_document from racing ahead of a deferred .then().
const pendingCommandTabs = new Map();
/**
 * How long a command tab may live unacknowledged.
 *
 * The app gives a command ninety seconds, after which it is dropped and the tab is holding
 * nothing. The sweep runs on the existing one-minute alarm, so the margin keeps a tab that is
 * seconds away from acknowledging from being closed underneath it.
 */
const COMMAND_TAB_TTL_MS = 150_000;
/**
 * How long a deferred revival marker can still name a live command.
 *
 * Recovery opens a tab for every marker it cannot find a tab for, and it runs on every service
 * worker start. Nothing aged these entries out, so a marker left by a command that died hours
 * ago was still recovered — and a browser restart after a long day opened one tab per dead
 * marker, dozens at once. The app never keeps a queued command beyond thirty minutes, so a
 * marker older than that names nothing and must not open anything.
 */
const DEFERRED_REVIVAL_TTL_MS = 30 * 60 * 1000;
/**
 * Gap between tabs opened in one recovery pass, in milliseconds.
 *
 * Opening several conversations at once is a burst of requests from a single account, and the
 * rate limit it earns lands on the chats themselves: recovering many wakes together is precisely
 * what stops them working. Randomised so repeated passes do not line up into a burst of their
 * own.
 */
const TAB_OPEN_GAP_MIN_MS = 700;
const TAB_OPEN_GAP_MAX_MS = 2_000;

function tabOpenGap() {
  return TAB_OPEN_GAP_MIN_MS + Math.floor(Math.random() * (TAB_OPEN_GAP_MAX_MS - TAB_OPEN_GAP_MIN_MS));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Custody has its own storage key and its own writer rather than riding persistLive(). That
// snapshot write covers every live field at once, so calling it from a tab lifecycle event that
// can run before load() would write this worker's empty memory over a previous worker's state.
function persistCommandTabs() {
  try {
    return Promise.resolve(
      chrome.storage.session.set({
        commandTabs: [...commandTabs].map(([tabId, entry]) => ({ ...entry, tabId }))
      })
    ).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

function noteCommandTab(tabId, commandId) {
  if (typeof tabId !== 'number' || !commandId) return;
  // Browser tab events can fire immediately when this MV3 worker wakes, before loadOnce()
  // has restored storage.session. Record custody synchronously in a side inbox so loadOnce()
  // merges it before releasing any waiter, especially register_document. Deferring only the
  // mutation with load().then(...) leaves a race between that callback and registerDocument's
  // own continuation, which is exactly how a /c/WEB:... page registered with commandId=null.
  if (!loaded) {
    if (!pendingCommandTabs.has(tabId)) {
      pendingCommandTabs.set(tabId, { commandId, openedAt: Date.now() });
    }
    void load().then(() => {
      // loadOnce normally consumed this entry. If initialization completed without doing so
      // (for example a future alternate load path), finish the same custody transfer here.
      const pending = pendingCommandTabs.get(tabId);
      if (pending?.commandId === commandId) pendingCommandTabs.delete(tabId);
      if (!commandTabs.has(tabId)) {
        commandTabs.set(tabId, pending ?? { commandId, openedAt: Date.now() });
        void persistCommandTabs();
        scheduleRetry();
      }
      // If the content document won the startup race and registered before custody became
      // visible, its one-shot startup lookup may already have returned commandId=null. Present
      // the now-authoritative tab-owned marker directly to that live document. A document that
      // has not mounted yet simply rejects this message and will take the ordinary startup path;
      // a document that already started the same command ignores the duplicate in runCommand().
      void offerFreshCommandToTab(tabId, commandId);
    }).catch(() => undefined);
    return;
  }
  if (commandTabs.has(tabId)) return;
  commandTabs.set(tabId, { commandId, openedAt: Date.now() });
  void persistCommandTabs();
  scheduleRetry();
  void offerFreshCommandToTab(tabId, commandId);
}

async function offerFreshCommandToTab(tabId, commandId) {
  if (typeof tabId !== 'number' || !commandId || !chrome.tabs?.sendMessage) return false;
  if (!(await ensureManagedTabScripts(tabId))) return false;
  try {
    const reply = await Promise.race([
      chrome.tabs.sendMessage(tabId, {
        type: 'clf-run-fresh-command',
        id: commandId
      }),
      new Promise((resolve) => setTimeout(() => resolve(null), PING_TIMEOUT_MS))
    ]);
    return reply?.ok === true;
  } catch {
    // The tab can navigate between the repair/probe and the offer. Custody remains durable
    // and the next sweep retries the same command id.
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

/**
 * Reconciles app-opened marker tabs with the bridge's durable command set.
 *
 * commandTabs is custody, not authority. Earlier custody-loss bugs left root clf tabs
 * alive after their command had already expired, and those invisible orphans eventually
 * saturated Chrome. Browser truth can recover that map: a live marker regains custody; a
 * root fresh-chat marker absent from the bridge's live set is app-owned debris and can close.
 * Concrete conversation tabs are never closed here because they may now be real chats.
 */
async function reconcileMarkedCommandTabs(now = Date.now()) {
  const liveReply = await call('/commands/live');
  if (!liveReply.ok || !Array.isArray(liveReply.data?.ids)) return;
  const live = new Set(
    liveReply.data.ids.filter((id) => typeof id === 'string' && id)
  );
  let tabs = [];
  try {
    // Chrome's url filter ignores a tab whose navigation has not committed yet, even though
    // pendingUrl already contains our fresh-chat clf marker. Those are exactly the tabs left
    // behind when a browser-open attempt dies while ChatGPT is still loading. Query everything
    // and apply the ChatGPT/current-or-pending test below so dead pending navigations are
    // reconciled immediately instead of surviving until the coarse custody TTL.
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  let changed = false;
  for (const tab of tabs) {
    if (!tab || typeof tab.id !== 'number') continue;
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
      const url = new URL(String(tab.url || tab.pendingUrl || ''));
      freshRoot =
        isChatGptUrl(url.href) &&
        (url.pathname === '/' || url.pathname === '') &&
        !conversationFromUrl(url.href);
    } catch {
      freshRoot = false;
    }
    if (!freshRoot) continue;
    try {
      await removeTabKeepingBrowser(tab.id);
    } catch {
      // The tab may already be gone; custody cleanup below is still correct.
    }
    if (commandTabs.delete(tab.id)) changed = true;
  }
  if (changed) await persistCommandTabs();
}

/** Closes the tabs of commands that can no longer complete. */
async function sweepCommandTabs(now = Date.now()) {
  await reconcileMarkedCommandTabs(now);
  let changed = false;
  for (const [tabId, entry] of [...commandTabs]) {
    // Custody is durable, but one offer at tab creation is not enough: the content script can
    // mount a fraction later, or an extension/browser restart can leave the numeric tab alive
    // after its isolated world was replaced. Re-offer the same inert command id on every
    // browser retry sweep until the page ACK removes custody. content.js/runCommand() is
    // idempotent for a command id and the bridge redeem is the single-owner authority, so a
    // repeated offer cannot duplicate a send; it only closes the startup-ordering gap.
    if (now - entry.openedAt < COMMAND_TAB_TTL_MS) {
      await offerFreshCommandToTab(tabId, entry.commandId);
      continue;
    }
    if (now - entry.openedAt < COMMAND_TAB_TTL_MS) continue;
    if (!chrome.tabs || typeof chrome.tabs.remove !== 'function') continue;
    try {
      await removeTabKeepingBrowser(tabId);
      // onRemoved normally clears the custody row synchronously with the browser close, but
      // do not depend on that listener having run before this await resumes. A successful
      // remove proves this tab no longer needs custody.
      if (commandTabs.delete(tabId)) changed = true;
    } catch {
      // A saturated browser can reject/remove-timeout while the tab is still present. The old
      // code deleted custody *before* attempting the close, so one transient failure made the
      // tab permanently untracked and leaked it forever. Distinguish "already gone" from
      // "still there": only the former may forget custody; the latter stays eligible for the
      // next alarm sweep.
      try {
        await chrome.tabs.get(tabId);
      } catch {
        if (commandTabs.delete(tabId)) changed = true;
      }
    }
  }
  if (changed) await persistCommandTabs();
}

/**
 * How many times a tab the app opened defers to a tab that already holds the chat before that
 * other tab is reloaded. The waiting document polls about once a second.
 *
 * Deliberately shorter than the waiting document's own hand-back window. Those two are the
 * same race: the moment that document stops deferring it takes the command itself, stops
 * asking, and the held tab is never reloaded — so it has to be reloaded while the asking is
 * still going on, not at the instant it stops.
 */
const DEFERRALS_BEFORE_RELOAD = 8;
/** Deferrals seen per command, and the commands whose held tab has already been reloaded. */
const revivalDeferrals = new Map();
const revivalTabReloaded = new Set();

/**
 * Reloads a tab that holds a chat and will not act on the command for it.
 *
 * Preferring the tab that already has the conversation is right while that tab is a live,
 * current document. It can also be one left over from before an extension reload, or one whose
 * page is stuck behind a turn ChatGPT never finished. Such a tab holds the chat and never
 * redeems, and until now the only thing that fixed it was a person pressing reload — which is
 * not a thing the app can ask for every time a chat wedges.
 *
 * A reload is the one action available from here that fixes both causes at once: it clears the
 * stuck turn and injects the current content script. Once per command, so a chat that is merely
 * slow is never reloaded repeatedly, and never a tab the user is typing into — a document with a
 * draft refuses the command itself, before any of this.
 */
async function reloadHeldTab(id, tabId) {
  if (typeof tabId !== 'number' || revivalTabReloaded.has(id)) return;
  const seen = (revivalDeferrals.get(id) ?? 0) + 1;
  revivalDeferrals.set(id, seen);
  if (seen < DEFERRALS_BEFORE_RELOAD) return;
  revivalTabReloaded.add(id);
  if (!chrome.tabs || typeof chrome.tabs.reload !== 'function') return;
  try {
    await chrome.tabs.reload(tabId);
  } catch {
    // The tab went away, which is the other way this resolves.
  }
}

function maybeReuseRevivalTab(tabId, url) {
  if (typeof tabId !== 'number') return false;
  const conversation = conversationFromUrl(url);
  const commandId = markerFromUrl(url);
  // Every marked tab is one the app opened for a command, whether or not it names a chat.
  if (commandId) noteCommandTab(tabId, commandId);
  // Only ever a marked URL naming a concrete conversation, which is only ever a revival.
  if (!conversation || !commandId) return false;
  if (revivalReuseAttempted.get(tabId) === commandId) return false;
  revivalReuseAttempted.set(tabId, commandId);
  void reuseOpenChatTab(tabId, conversation, commandId).catch(() => undefined);
  return true;
}

// Guarded like every other listener registration here: an older Chrome, or a harness that
// stubs only the tab APIs this extension used to need, must not fail to load the worker.
if (chrome.tabs && chrome.tabs.onCreated && typeof chrome.tabs.onCreated.addListener === 'function') {
  chrome.tabs.onCreated.addListener((tab) => {
    const url = typeof tab?.pendingUrl === 'string' && tab.pendingUrl ? tab.pendingUrl : tab?.url;
    maybeReuseRevivalTab(tab?.id, url);
  });
}

// Document unload is not conversation lifetime. A real tab close is: reload keeps the
// same tab id, while closing it wakes the service worker and retires only that tab's claim.
chrome.tabs.onRemoved.addListener((id) => {
  revivalReuseAttempted.delete(id);
  clearDeferredRevivalOffersForTab(id);
  // A tab closed by hand or by the sweep is no longer ours to close.
  if (commandTabs.delete(id)) void persistCommandTabs();
  void serializeTab(id, async () => {
    await load();
    const conversationId = cleanConversationId(tabConversations[String(id)]);
    let changed = clearRevivalPreferencesForTab(id);
    // Only the last tab showing a conversation retires its wake; closing a duplicate or an
    // app-opened fallback leaves the original tab's marker alone. The browser is the authority
    // here rather than tabConversations, which only knows the tabs that bound a conversation
    // through this worker's lifetime.
    let openElsewhere = false;
    if (conversationId) {
      try {
        const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        openElsewhere = tabs.some(
          (tab) => tab && tab.id !== id && conversationForTab(tab) === conversationId
        );
      } catch {
        // Without an answer from the browser, keep the marker: a wake that survives is
        // recoverable, and one dropped in error is not.
        openElsewhere = true;
      }
    }
    if (conversationId && !openElsewhere) {
      changed = forgetDeferredRevivalsForConversation(conversationId) || changed;
    }
    if (changed) await persistLive();
    const documentId = await markTerminal(id);
    return releaseTab(id, null, documentId);
  }).catch(() => undefined);
});

// A tab can survive while its ChatGPT document does not: navigating it to another site kills
// the content script, so neither pagehide nor any later observer can retire this conversation.
// onRemoved never fires because the tab itself still exists. Only a URL that is concretely
// outside ChatGPT is terminal here; `/c/A -> /` remains deliberately ambiguous and is handled
// by the content script when another concrete conversation id appears.
chrome.tabs.onUpdated.addListener((id, changeInfo) => {
  if (!changeInfo) return;
  if (typeof changeInfo.url === 'string') maybeReuseRevivalTab(id, changeInfo.url);
  // Fresh command custody can arrive before the document is injectable. The first offer then
  // correctly fails, but a one-minute retry alarm is longer than the workstream command's
  // acknowledgement deadline. Re-offer immediately when Chrome says this same tab finished
  // loading; redeem remains the single-owner fence and runCommand is idempotent for the id.
  if (changeInfo.status === 'complete') {
    const entry = commandTabs.get(id) || pendingCommandTabs.get(id);
    if (entry?.commandId) void offerFreshCommandToTab(id, entry.commandId);
  }
  const fullNavigation = changeInfo.status === 'loading';
  const leftChatGpt = typeof changeInfo.url === 'string' && !isChatGptUrl(changeInfo.url);
  if (!fullNavigation && !leftChatGpt) return;
  if (fullNavigation || leftChatGpt) clearDeferredRevivalOffersForTab(id);
  if (leftChatGpt && clearRevivalPreferencesForTab(id)) void persistLive().catch(() => undefined);
  // A loading transition is a browser document boundary even when both URLs are ChatGPT.
  // SPA pushState does not emit it. The replacement document must register with its own
  // MessageSender.documentId before any identity-sensitive IPC is accepted.
  void serializeTab(id, async () => {
    // A brand-new chat can be reloaded before ChatGPT has assigned /c/<id>. Keep only that
    // id-less root reload's provisional journal across the document swap. It is parked under
    // a reload-only key and adopted by the replacement document when it registers. Known-chat
    // navigations do not use this path, so chat A cannot hand its provisional observations to B.
    if (fullNavigation && !leftChatGpt) {
      const key = String(id);
      const knownConversation = cleanConversationId(tabConversations[key]);
      let targetUrl = typeof changeInfo.url === 'string' ? changeInfo.url : '';
      if (!targetUrl) {
        try {
          const tab = await chrome.tabs.get(id);
          targetUrl = typeof tab?.url === 'string' ? tab.url : '';
        } catch {
          targetUrl = '';
        }
      }
      let rootReload = false;
      try {
        const url = new URL(targetUrl);
        rootReload = isChatGptUrl(targetUrl) && (url.pathname === '/' || url.pathname === '');
      } catch {
        rootReload = false;
      }
      const documentId = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
      const targetConversation = conversationFromUrl(targetUrl);
      const provisional =
        documentId ? `tab-${id}:${documentId}` : null;
      const pendingFreshCommandAck = Boolean(
        provisional &&
          commandAckOutbox.some(
            (entry) =>
              entry &&
              !entry.conversationId &&
              entry.provisional === provisional
          )
      );
      const freshCommandCustody = Boolean(
        (commandTabs.get(id) || pendingCommandTabs.get(id))?.commandId
      );
      if (targetConversation) {
        let preferenceChanged = false;
        for (const [commandId, raw] of Object.entries(revivalPreferences)) {
          if (!raw || typeof raw !== 'object') continue;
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
      if (knownConversation && targetConversation && targetConversation !== knownConversation && documentId) {
        // This is not an ambiguous reload: Chrome is replacing known chat A with concrete
        // chat B. Anything still provisional in A's dying document is too old/unbound to be
        // adopted by B and must be discarded before the replacement document can register.
        await dropDocumentProvisional(id, documentId);
      } else if (
        !knownConversation &&
        documentId &&
        (
          rootReload ||
          (targetConversation && (pendingFreshCommandAck || freshCommandCustody))
        )
      ) {
        // A fresh root chat can become its first concrete /c/<id> through a real document
        // navigation rather than pushState. The old document already owns the durable
        // provisional ACK for the irreversible bootstrap send, but the replacement document
        // will register under a new documentId. Park that provisional state under the
        // tab-scoped reload key so registerDocument() can adopt it and bind the ACK when the
        // new document reports the concrete conversation. Require the pending fresh-command
        // ACK for the concrete-chat case: an unrelated manual navigation from an id-less root
        // must never drag stale provisional observations into the destination conversation.
        await carryFreshReloadProvisional(id, documentId);
      }
    }
    const documentId = await markTerminal(id);
    // A full ChatGPT navigation may be a normal reload of the same conversation. Block the
    // dying document immediately, but preserve the conversation until the replacement page
    // binds and proves whether it is the same chat or a different one.
    if (fullNavigation && !leftChatGpt) return { ok: true, closed: false };
    return releaseTab(id, null, documentId);
  }).catch(() => undefined);
});

// -------------------------------------------------------------------- recovery

/**
 * Restores the page half of the bridge after this extension itself is updated/reloaded.
 *
 * Chrome invalidates an extension's isolated content-script world when the extension is
 * reloaded, but it does not reload the user's already-open ChatGPT document. The dead
 * content.js then cannot send observations, request-id evidence or even the conversation's
 * first /events batch, while fiber.js can remain visibly alive in the page's MAIN world.
 * That exact split produces a healthy MCP tunnel plus a permanently growing Unattributed
 * session and no session at all for the ChatGPT tab.
 *
 * runtime.onInstalled fires for unpacked Reload as an update, so repair only at that real
 * lifecycle boundary — never from the service worker's ordinary wake/sleep cycle. The
 * isolated content script has its own one-instance guard because a newly loading page can
 * receive both its static manifest injection and this recovery injection.
 */
const CHATGPT_TAB_URLS = ['https://chatgpt.com/*', 'https://chat.openai.com/*'];
const PAGE_RECORDER_VERSION = 18;

let deferredRecoveryWork = null;

function clearDeferredRevivalOffersForTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  for (const [id, offeredTab] of [...deferredRevivalOffers.entries()]) {
    if (offeredTab === tabId) deferredRevivalOffers.delete(id);
  }
}

function offerDeferredRevivalToTab(entry, tab) {
  if (!entry || !tab || typeof tab.id !== 'number') return false;
  const id = deferredRevivalId(entry.id);
  const conversationId = cleanConversationId(entry.conversationId);
  if (!id || !conversationId) return false;
  if (deferredRevivalOffers.get(id) === tab.id) return true;
  deferredRevivalOffers.set(id, tab.id);
  try {
    const offered = chrome.tabs.sendMessage(tab.id, {
      type: 'clf-run-command',
      id,
      conversationId,
      // This is browser-restart recovery of a marker that may already have been superseded by a
      // later app wake. content.js may abandon it only while it is still pre-redeem; a fresh
      // reuse handoff is never allowed to preempt an already redeeming/owned command.
      deferredRecovery: true
    });
    void Promise.resolve(offered).then(
      (reply) => {
        // A claimed response means this document crossed the durable bridge lease and remains
        // the sole owner until ACK. Every other response means this offer did not take custody;
        // allow a later document-registration/recovery signal to retry the same existing tab.
        if (reply && reply.ok === true && reply.claimed === true) {
          const preference = revivalPreference(id);
          if (preference) {
            if (tab.id === preference.preferredTabId) {
              void removeTabKeepingBrowser(preference.fallbackTabId).catch(() => undefined);
            }
            void clearRevivalPreference(id).catch(() => undefined);
          }
        } else {
          if (deferredRevivalOffers.get(id) === tab.id) deferredRevivalOffers.delete(id);
        }
      },
      () => {
        if (deferredRevivalOffers.get(id) === tab.id) deferredRevivalOffers.delete(id);
      }
    );
    return true;
  } catch {
    if (deferredRevivalOffers.get(id) === tab.id) deferredRevivalOffers.delete(id);
    return false;
  }
}

function deferredRevivalUrl(entry) {
  if (!entry || !deferredRevivalId(entry.id) || !cleanConversationId(entry.conversationId)) return null;
  const url = new URL(`https://chatgpt.com/c/${entry.conversationId}`);
  url.searchParams.set('clf', entry.id);
  url.hash = `clf=${encodeURIComponent(entry.id)}`;
  return url.toString();
}

/**
 * Re-presents deferred revival markers after MV3/document/browser lifetime loss.
 *
 * There is deliberately no command text here and no local "sent" decision. An existing exact
 * conversation gets first chance to install the content-side readiness waiter; if no such tab
 * survived the browser restart, a marked exact-chat tab is recreated. Either path still has to
 * win `/commands/redeem`, so several recovery triggers cannot duplicate or cross-deliver text.
 */
function recoverDeferredRevivals() {
  if (deferredRecoveryWork) return deferredRecoveryWork;
  const work = (async () => {
    await load();
    // A durable terminal page result supersedes its pre-send recovery marker. This matters on a
    // browser restart between ChatGPT accepting the message and the app accepting the ACK.
    const ackIds = new Set(commandAckOutbox.map((entry) => deferredRevivalId(entry?.id)).filter(Boolean));
    const before = deferredRevivals.length;
    const freshEnough = (entry) => {
      const queuedAt = Number(entry?.queuedAt);
      // An entry with no usable timestamp predates this rule; treat it as expired rather than
      // immortal, since that is the state that opened tabs for commands nobody remembers.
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
        freshEnough(entry)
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
              typeof tab.id === 'number' &&
              tab.id === preference.preferredTabId &&
              conversationForTab(tab) === entry.conversationId
          ) ?? null;
        if (!exact) {
          // A browser-session preference is stronger than the fallback's temporary visibility.
          // Do not let recovery pick the marked duplicate just because the original exact tab is
          // between URL publication and document registration. onRemoved / concrete navigation
          // clears the preference if that tab genuinely ceases to be the target.
          continue;
        }
      } else {
        exact =
          tabs.find(
            (tab) => tab && typeof tab.id === 'number' && conversationForTab(tab) === entry.conversationId
          ) ?? null;
      }
      if (exact) {
        // Presence and readiness are separate. Even a temporarily dead/stale recorder means the
        // exact worker tab exists, so never create another tab merely because sendMessage cannot
        // answer yet. Probe readiness first so a startup race does not spray repeated run-command
        // messages at a document that cannot receive them; registration/reload recovery retries
        // the same tab, and only a current recorder receives the actual command once.
        // Bounded probe: a frozen renderer hangs sendMessage rather than rejecting it, and an
        // unbounded ping here parked the whole recovery loop behind one dead tab. Temporary
        // receiver absence is readiness=false, never absence — the exact tab still exists and
        // the content-side custody handback reclaims the command if this tab never wakes.
        if (await pingTab(exact.id)) offerDeferredRevivalToTab(entry, exact);
        continue;
      }

      const url = deferredRevivalUrl(entry);
      if (!url) continue;
      // Opened one at a time with a jittered gap. Several conversations loading at once is a
      // burst of requests from one account, which earns a rate limit — and a rate limit lands on
      // the chats themselves, so recovering many wakes at once is what stops them working.
      if (opened > 0) await sleep(tabOpenGap());
      try {
        const created = await chrome.tabs.create({ url });
        opened += 1;
        if (created && typeof created.id === 'number') tabs.push({ ...created, url });
      } catch {
        // Browser policy/window teardown can reject create; the local marker remains for the next
        // browser/service-worker lifetime instead of turning that transport failure into a wake failure.
      }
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
    const id = tab && typeof tab.id === 'number' ? tab.id : null;
    if (id === null) continue;
    try {
      // A frozen renderer is neither an absent content script nor a reason to
      // reload every conversation. Skip it and restore the remaining tabs.
      const health = await probeTab(id);
      if (health === 'frozen') continue;
      if (health === 'live') {
        // Healthy content.js does not prove the independently running MAIN-world helper is
        // still present. Request-id ownership depends on fiber.js, and re-executing it is
        // idempotent because the helper keeps one listener per protocol version.
        try {
          await boundedManagedBrowserOperation(() =>
            chrome.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', files: ['fiber.js'] }));
        } catch {
          // The tab can navigate between the ping and repair. Static injection covers it.
        }
        continue;
      }
    } catch {
      // No receiver is the expected signature of an already-open tab whose isolated world
      // was invalidated by an extension reload. Fall through to deterministic recovery.
    }
    try {
      // Rebuild the isolated-world DOM adapter before the recorder that consumes it.
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.executeScript({ target: { tabId: id }, files: ['chatgpt-dom.js'] }));
      // Keep the React/Fiber reader in ChatGPT's own world, exactly like the static manifest
      // declaration. An older helper may still answer too; the nonce/version gate in
      // content.js makes those replies harmless, and a future version bump rejects them.
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', files: ['fiber.js'] }));
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] }));
      await boundedManagedBrowserOperation(() =>
        chrome.scripting.insertCSS({ target: { tabId: id }, files: ['overlay.css'] }));
    } catch {
      // The tab can close or navigate between query and injection. Static content scripts
      // cover the next eligible document, so there is nothing useful to retry here.
    }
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
    if (journal.length > 0 || closeOutbox.length > 0 || commandAckOutbox.length > 0 || commandTabs.size > 0) scheduleRetry();
  });
});

if (chrome.runtime.onStartup && typeof chrome.runtime.onStartup.addListener === 'function') {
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

if (chrome.alarms && chrome.alarms.onAlarm && typeof chrome.alarms.onAlarm.addListener === 'function') {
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

// `chrome://extensions` Reload does not provide a dependable install/update event across
// development/reload paths. The service worker itself *must* start, though. Reconcile retired
// workstream frontends before touching every open ChatGPT tab: otherwise a leaked retired-tab
// backlog can exhaust Chrome while restoreOpenChatgptTabs() is trying to repair it.
void load()
  .then(() => reconcileWorkstreamRoutes())
  .then(() => reconcileRetiredWorkstreamTabs())
  .then(() => restoreOpenChatgptTabs())
  .then(() => recoverDeferredRevivals())
  .catch(() => undefined);
void load().then(() => {
  if (journal.length > 0 || closeOutbox.length > 0 || commandAckOutbox.length > 0 || commandTabs.size > 0) scheduleRetry();
  void reconcileWorkstreamRoutes().catch(() => undefined);
});

/**
 * One authenticated, idempotent backend archive operation shared by the
 * immediate handoff and later retry of an unconfirmed archive. The PATCH must
 * be followed by a GET: HTTP 200 alone has not proved inbox retirement.
 */
async function archiveChatThroughHost(conversationId, host) {
  if (typeof host?.id !== 'number') return { error: 'archive_host_missing' };
  try {
    const execution = chrome.scripting.executeScript({
      target: { tabId: host.id }, world: 'MAIN', args: [conversationId],
      func: async (id) => {
        const rateLimit = (response, error) => {
          const header = response.headers.get('Retry-After');
          const delta = !header ? NaN : /^\d+(?:\.\d+)?$/.test(header)
            ? Number(header) * 1000 : Date.parse(header) - Date.now();
          const retryAfterMs = Number.isFinite(delta)
            ? Math.max(60_000, Math.min(60 * 60_000, delta))
            : 15 * 60_000;
          return { error, retryAfterMs };
        };
        const session = await fetch('/api/auth/session', {
          credentials: 'include', signal: AbortSignal.timeout(15_000)
        });
        if (!session.ok) return session.status === 429
          ? rateLimit(session, 'archive_session_http_429')
          : { error: `archive_session_http_${session.status}` };
        const auth = await session.json();
        if (typeof auth.accessToken !== 'string') return { error: 'archive_session_token_missing' };
        const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.accessToken}` };
        const endpoint = `/backend-api/conversation/${id}`;
        // A previous attempt may already have archived the chat but lost its
        // browser ACK. Avoid another mutation when the backend already says
        // that the desired postcondition holds.
        const earlier = await fetch(endpoint, {
          headers, credentials: 'include', signal: AbortSignal.timeout(15_000)
        });
        if (earlier.status === 404) return { archived: true, alreadyGone: true };
        if (earlier.status === 429) return rateLimit(earlier, 'archive_probe_http_429');
        if (!earlier.ok) return { error: `archive_probe_http_${earlier.status}` };
        if ((await earlier.json())?.is_archived === true) return { archived: true, alreadyArchived: true };
        const response = await fetch(endpoint, {
          method: 'PATCH', headers, credentials: 'include',
          signal: AbortSignal.timeout(15_000), body: JSON.stringify({ is_archived: true })
        });
        // Gone/removed already meets the desired inbox invariant.
        if (response.status === 404) return { archived: true, alreadyGone: true };
        if (!response.ok) return response.status === 429
          ? rateLimit(response, 'archive_http_429')
          : { error: `archive_http_${response.status}` };
        const verified = await fetch(endpoint, {
          headers, credentials: 'include', signal: AbortSignal.timeout(15_000)
        });
        if (verified.status === 404) return { archived: true, alreadyGone: true };
        if (!verified.ok) return verified.status === 429
          ? rateLimit(verified, 'archive_verify_http_429')
          : { error: `archive_verify_http_${verified.status}` };
        const body = await verified.json();
        return body?.is_archived === true
          ? { archived: true }
          : { error: 'archive_not_visible_in_backend' };
      }
    });
    // Both page fetches and the extension RPC must have finite deadlines.
    let timeoutId;
    try {
      const timeout = new Promise((resolve) => {
        timeoutId = setTimeout(() => resolve(null), 35_000);
      });
      const result = await Promise.race([execution, timeout]);
      return result?.[0]?.result ?? { error: 'archive_host_timeout' };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** The app fences the old lease before asking the browser to stop and archive it. */
async function archiveWorkstreamChat(action) {
  // Same route grammar as every other controller surface: legacy UUIDs and WEB:<uuid>.
  const conversationId = cleanConversationId(action.conversationId);
  if (!conversationId) throw new Error('workstream_has_no_browser_conversation');
  const matches = (tab) => {
    if (!tab.url) return false;
    const url = new URL(tab.url);
    return url.origin === 'https://chatgpt.com' && url.pathname === `/c/${conversationId}`;
  };
  const receipt = (await chrome.storage.local.get('workstreamArchiveReceipt')).workstreamArchiveReceipt;
  if (receipt?.actionId === action.actionId && receipt?.conversationId === conversationId) {
    await acknowledgeWorkstreamArchive(action, matches);
    return;
  }
  const tabs = await chrome.tabs.query({ url: 'https://chatgpt.com/*' });
  const exact = tabs.find(matches) ?? null;
  let exactIsLive = false;
  // Stopping visible generation is best-effort browser hygiene, not archive authority. A dead
  // or already-archived route can no longer mount the old conversation DOM at all; requiring
  // that page to load/inject is precisely what made stale routes impossible to retire.
  if (typeof exact?.id === 'number') {
    try {
      exactIsLive = (await probeTab(exact.id)) === 'live';
      if (exactIsLive) {
        // Chromium may leave scripting calls to a renderer pending indefinitely after the
        // liveness probe succeeds but the renderer freezes. Hygiene gets one ping-sized budget;
        // backend retirement below is the authority and must never wait on the old renderer.
        await Promise.race([
          chrome.scripting.executeScript({
            target: { tabId: exact.id },
            args: [conversationId],
            func: (id) => {
              if (CLF_DOM.conversationId() !== id) return false;
              const stop = CLF_DOM.stopButton();
              if (stop) stop.click();
              return true;
            }
          }),
          sleep(PING_TIMEOUT_MS)
        ]);
      }
    } catch {
      // Backend retirement below is authoritative.
    }
  }
  // `archiving` already fences the old workstream token before this browser operation starts.
  // A wedged ChatGPT turn may keep rendering the Stop control indefinitely even after a click;
  // requiring that visual state to clear makes the exact chat that most needs replacement
  // unrecoverable. Stop is therefore best-effort. The action-fence recheck below is the
  // authority that prevents archiving a conversation after a takeover.
  // Recheck policy after the async stop. A takeover cancels this action, never archives
  // its new owner, and never opens a second replacement.
  const current = await call('/workstreams/archive');
  if (!current.ok || !current.data?.actions?.some((item) => item.id === action.id && item.actionId === action.actionId)) return;
  // The archive mutation needs authenticated ChatGPT origin, not the old conversation's page.
  // Prefer the exact tab when live, then another current controller frontend. The fetch below
  // does not read or mutate the host tab's conversation, so there is no reason to manufacture
  // a fresh root tab merely because the conversation being archived has a dead renderer. That
  // old policy leaked one root tab per archive whenever Chrome was too saturated to close the
  // temporary host.
  let temporaryHost = null;
  const candidates = [];
  if (exactIsLive && typeof exact?.id === 'number') candidates.push(exact);
  const routes = await call('/workstreams/routes');
  const currentRouteIds = new Set(
    (routes.ok && Array.isArray(routes.data?.routes) ? routes.data.routes : [])
      .map((route) => cleanConversationId(route?.conversationId))
      .filter(Boolean),
  );
  for (const tab of tabs) {
    if (candidates.length >= 8) break;
    if (typeof tab?.id !== 'number' || tab.id === exact?.id) continue;
    const route = conversationForTab(tab);
    if (!route || !currentRouteIds.has(route)) continue;
    candidates.push(tab);
  }
  // If there is no current controller frontend, reuse an already-open ChatGPT tab as the
  // authenticated fetch context before creating anything new. This is invisible page-wise:
  // executeScript only performs the authenticated backend archive request.
  if (candidates.length === 0) {
    for (const tab of tabs) {
      if (candidates.length >= 4) break;
      if (typeof tab?.id !== 'number' || tab.id === exact?.id) continue;
      candidates.push(tab);
    }
  }
  const ensureTemporaryHost = async () => {
    if (temporaryHost) return temporaryHost;
    temporaryHost = await chrome.tabs.create({ url: 'https://chatgpt.com/', active: false });
    if (typeof temporaryHost.id !== 'number') throw new Error('archive_host_tab_missing');
    const until = Date.now() + 30_000;
    let host = await chrome.tabs.get(temporaryHost.id);
    while (host.status !== 'complete' && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      host = await chrome.tabs.get(temporaryHost.id);
    }
    if (host.status !== 'complete') throw new Error('archive_host_not_ready');
    return host;
  };
  let archivedResult = null;
  let lastError = 'archive_host_unavailable';
  const archiveThroughHost = async (host) => {
    const result = await archiveChatThroughHost(conversationId, host);
    if (result?.archived === true) {
      archivedResult = result;
      return true;
    }
    lastError = result?.error ?? 'archive_no_result';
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
    if (typeof temporaryHost?.id === 'number') {
      await removeTabKeepingBrowser(temporaryHost.id).catch(() => undefined);
    }
  }
  if (archivedResult?.archived !== true) throw new Error(lastError);
  await chrome.storage.local.set({ workstreamArchiveReceipt: { id: action.id, actionId: action.actionId, conversationId } });
  await acknowledgeWorkstreamArchive(action, matches);
}

async function acknowledgeWorkstreamArchive(action, matches) {
  const acknowledged = await call('/workstreams/archive', {
    method: 'POST', body: JSON.stringify({ id: action.id, actionId: action.actionId, error: null })
  });
  // A lost response is retried from the durable accepted receipt, never by opening
  // an already archived conversation and trying to click Stop on its error page.
  if (!acknowledged.ok && acknowledged.status !== 409) return;
  for (const open of await chrome.tabs.query({ url: 'https://chatgpt.com/*' })) {
    if (matches(open) && typeof open.id === 'number') await removeTabKeepingBrowser(open.id);
  }
  await chrome.storage.local.remove('workstreamArchiveReceipt');
}

/**
 * Retry only archived-but-unconfirmed former workstream owners. The app's
 * durable queue is the sole source of targets; titles, age, and unrelated tabs
 * never confer permission to archive a conversation. A newly bound successor
 * supplies an existing authenticated browser tab, so cleanup opens no chats.
 */
async function cleanupRetiredWorkstreamArchives() {
  // ChatGPT can rate-limit archive reads and writes. Preserve the exact durable
  // queue and observe Retry-After instead of retrying on every minute alarm.
  const retry = (await chrome.storage.local.get('workstreamArchiveCleanupAfter'))
    .workstreamArchiveCleanupAfter;
  if (Number.isFinite(retry) && retry > Date.now()) return;
  const pending = await call('/workstreams/archive-cleanup');
  if (!pending.ok || !Array.isArray(pending.data?.actions)) return;
  const routes = await call('/workstreams/routes');
  if (!routes.ok) return;
  const live = new Set((routes.data?.routes ?? [])
    .map((route) => cleanConversationId(route.conversationId)).filter(Boolean));
  const tabs = (await chrome.tabs.query({ url: 'https://chatgpt.com/*' }))
    .filter((tab) => typeof tab.id === 'number' && live.has(conversationForTab(tab)));
  if (!tabs.length) return;
  // A bounded pass avoids multiplying a ChatGPT 429 into a fleet-wide request storm.
  for (const action of pending.data.actions.slice(0, 3)) {
    const conversationId = cleanConversationId(action?.conversationId);
    if (!conversationId || !action?.id || live.has(conversationId)) continue;
    // An old claimant may have been revived since the first listing; the
    // producer must still explicitly authorize this exact retired route.
    const check = await call('/workstreams/archive-cleanup');
    if (!check.ok || !check.data?.actions?.some((entry) =>
      entry.id === action.id && entry.conversationId === conversationId)) continue;
    let done = false;
    for (const host of tabs.slice(0, 2)) {
      const result = await archiveChatThroughHost(conversationId, host);
      if (result.archived === true) {
        const ack = await call('/workstreams/archive-cleanup', {
          method: 'POST', body: JSON.stringify({ id: action.id, conversationId })
        });
        done = ack.ok;
        break;
      }
      // No more browser attempts on this tick after a rate-limit/authentication failure.
      if (/429/.test(result.error ?? '')) {
        await chrome.storage.local.set({
          workstreamArchiveCleanupAfter: Date.now() + (result.retryAfterMs ?? 15 * 60_000)
        });
        return;
      }
      if (/401|403|session_token|session_http/.test(result.error ?? '')) return;
    }
    if (!done) return; // exact queue entry stays durable for the next browser alarm
  }
}

/**
 * Closes only ChatGPT tabs whose conversation ids the controller has durably retired.
 *
 * Successful archive/replacement used to rely on one best-effort tabs.remove() call and then
 * discard its only cleanup state. Under browser saturation that close can fail, leaving an
 * unmarked normal ChatGPT tab forever. The controller already owns the authoritative durable
 * retired-conversation ledger, so use that directly instead of inventing another browser-side
 * ownership database. A failed close remains in that ledger and is retried on the next sweep.
 */
async function reconcileRetiredWorkstreamTabs() {
  const current = await call('/workstreams/routes');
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
    .filter((tab) => typeof tab?.id === 'number')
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
  // Batch removals release renderer/file-descriptor pressure much faster than hundreds of
  // sequential RPCs. If one batch is refused, leave every id authoritative in the controller
  // ledger and retry later; never erase ownership merely because Chrome is overloaded.
  for (let index = 0; index < stale.length; index += 32) {
    const batch = stale.slice(index, index + 32);
    try {
      await removeTabKeepingBrowser(batch);
      closed += batch.length;
    } catch {
      // Chrome can reject a whole batch because one member closed/navigated between query and
      // removal, or because an overloaded renderer makes that member temporarily inaccessible.
      // Do not turn one bad id into 31 retained retired tabs. Fall back to independent closes;
      // failures remain authoritative in the controller ledger and retry on the next sweep.
      for (const tabId of batch) {
        try {
          await removeTabKeepingBrowser(tabId);
          closed += 1;
        } catch {
          // Retried by the next one-minute sweep/startup reconciliation.
        }
      }
    }
  }
  return { closed, remaining: Math.max(0, stale.length - closed) };
}

/**
 * Reconciles only browser reinjection routes, never tool provenance.
 *
 * Workstream calls deliberately carry no ChatGPT conversation identity. The controller keeps
 * a separate current frontend route solely so it can push continuation/recovery messages. A
 * route ChatGPT now answers 404 for is no longer usable for that purpose, so clear exactly that
 * stored route. Run infrequently to avoid turning route hygiene into backend polling pressure.
 */
async function reconcileWorkstreamRoutes() {
  if (workstreamRouteReconcileWork) return workstreamRouteReconcileWork;
  const work = (async () => {
    const state = await chrome.storage.local.get('workstreamRouteCheckAt');
    const last = Number(state.workstreamRouteCheckAt);
    const checkBoundRoutes = !Number.isFinite(last) || Date.now() - last >= WORKSTREAM_ROUTE_RECONCILE_MS;

    const current = await call('/workstreams/routes');
    if (!current.ok) return;
    const routes = checkBoundRoutes && Array.isArray(current.data?.routes)
      ? current.data.routes : [];
    const candidates = Array.isArray(current.data?.recoveryCandidates)
      ? current.data.recoveryCandidates : [];
    if (routes.length === 0 && candidates.length === 0) return;

    const tabs = (await chrome.tabs.query({ url: 'https://chatgpt.com/*' }))
      .filter((tab) => typeof tab.id === 'number');
    let temporaryHost = null;
    try {

    const validRoutes = routes
      .filter(
        (route) =>
          typeof route?.id === 'string' &&
          typeof route?.conversationId === 'string' &&
          /^[a-zA-Z0-9-]{1,200}$/.test(route.conversationId),
      )
      .map((route) => ({ id: route.id, conversationId: route.conversationId, kind: 'route' }));
    const validCandidates = candidates
      .filter((candidate) =>
        typeof candidate?.id === 'string' &&
        typeof candidate?.conversationId === 'string' &&
        /^[0-9a-f-]{8,64}$/i.test(candidate.conversationId) &&
        Number.isSafeInteger(candidate.lastActivity)
      )
      .map((candidate) => ({
        id: candidate.id, conversationId: candidate.conversationId,
        lastActivity: candidate.lastActivity, kind: 'recovery'
      }));
    if (validRoutes.length === 0 && validCandidates.length === 0) return;

    let probe = null;
    let probeHost = null;
    // Metadata-only recovery lookup does not require ChatGPT's React
    // renderer. The extension worker itself has chatgpt.com host permission
    // and can fetch its own authenticated session. Prefer this path so an
    // unrelated saturated conversation page cannot suppress EVERY claimant
    // probe. No access token or conversation body leaves this function.
    try {
      const session = await fetch('https://chatgpt.com/api/auth/session', {
        credentials: 'include', signal: AbortSignal.timeout(10_000),
      });
      if (session.ok) {
        const auth = await session.json();
        if (typeof auth.accessToken === 'string') {
          const headers = { Authorization: `Bearer ${auth.accessToken}` };
          const results = [];
          const items = [...validCandidates, ...validRoutes];
          for (let offset = 0; offset < items.length; offset += 8) {
            const batch = await Promise.all(items.slice(offset, offset + 8).map(async (item) => {
              try {
                const response = await fetch(
                  `https://chatgpt.com/backend-api/conversation/${item.conversationId}`,
                  { headers, credentials: 'include', signal: AbortSignal.timeout(10_000) },
                );
                if (response.status === 413) {
                  const error = await response.json().catch(() => null);
                  const code = error?.code || error?.detail?.code || null;
                  return { ...item, status: 413,
                    terminalCode: code === 'conversation_length_exceeds_limit' ? code : null };
                }
                if (!response.ok) return { ...item, status: response.status };
                const data = await response.json();
                return { ...item, status: response.status, isArchived: data?.is_archived };
              } catch {
                return { ...item, status: null };
              }
            }));
            results.push(...batch);
            if (batch.some((item) => item.status === 429)) break;
          }
          // A same-origin session may be valid without carrying the account
          // selected in the visible ChatGPT tab. Never use an all-404 result
          // from that ambiguous context to invalidate current workstreams;
          // fall back to the authenticated page-context lookup instead.
          if (results.some((item) => item.status === 200 ||
              item.status === 413 && item.terminalCode)) {
            probe = { authStatus: 200, results };
          } else if (results.some((item) => item.status === 429)) {
            return; // Respect ChatGPT's account-wide throttle; never fan out.
          }
        }
      }
    } catch {
      // Page-context lookup below remains available for browser profiles
      // whose auth cookies are not accessible to the extension worker.
    }
    if (!probe) {
    // A genuine ChatGPT renderer can become permanently unresponsive while
    // still appearing in chrome.tabs. Do not let that unrelated tab suspend
    // every workstream's browser reconciliation. A fresh, disposable ChatGPT
    // home tab is a fallback authenticated fetch host, not a replacement chat.
    for (const candidate of [
      ...tabs.filter((tab) =>
        Date.now() >= (workstreamUnresponsiveProbeTabs.get(tab.id) ?? 0)),
      null,
    ]) {
      let tab = candidate;
      if (!tab) {
        try {
          temporaryHost = await chrome.tabs.create({
            url: 'https://chatgpt.com/', active: false,
          });
          if (typeof temporaryHost.id !== 'number') return;
          const until = Date.now() + 20_000;
          tab = await chrome.tabs.get(temporaryHost.id);
          while (tab.status !== 'complete' && Date.now() < until) {
            await sleep(250);
            tab = await chrome.tabs.get(temporaryHost.id);
          }
          if (tab.status !== 'complete') return;
        } catch {
          return;
        }
      }
      try {
        const execution = chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          args: [[...validRoutes, ...validCandidates]],
          func: async (items) => {
            const session = await fetch('/api/auth/session', {
              credentials: 'include',
              signal: AbortSignal.timeout(15_000),
            });
            if (!session.ok) return { authStatus: session.status, results: [] };
            const auth = await session.json();
            if (typeof auth.accessToken !== 'string')
              return { authStatus: null, results: [] };
            const headers = { Authorization: `Bearer ${auth.accessToken}` };
            const results = await Promise.all(
              items.map(async (item) => {
                try {
                  const response = await fetch(
                    `/backend-api/conversation/${item.conversationId}`,
                    {
                      headers,
                      credentials: 'include',
                      signal: AbortSignal.timeout(15_000),
                    },
                  );
                  if (response.status === 413) {
                    // The conversation can exceed ChatGPT's own load ceiling
                    // before any turn or error DOM exists. Only the exact
                    // structured code certifies terminality; an ordinary
                    // 413/404/network failure does not authorize replacement.
                    const error = await response.json().catch(() => null);
                    const terminalCode = error?.code || error?.detail?.code || null;
                    return { ...item, status: 413,
                      terminalCode: terminalCode === 'conversation_length_exceeds_limit'
                        ? terminalCode : null };
                  }
                  if (!response.ok) return { ...item, status: response.status };
                  const data = await response.json();
                  return { ...item, status: response.status, isArchived: data?.is_archived };
                } catch {
                  return { ...item, status: null };
                }
              }),
            );
            return { authStatus: 200, results };
          },
        });
        // The fetch inside the page has its own network timeout, but Chrome
        // does not bound executeScript when the entire renderer is wedged.
        const result = await Promise.race([
          execution, sleep(9_000).then(() => null),
        ]);
        probe = result?.[0]?.result ?? null;
        if (probe) {
          workstreamUnresponsiveProbeTabs.delete(tab.id);
          probeHost = tab;
          break;
        }
        if (tab.id !== temporaryHost?.id)
          workstreamUnresponsiveProbeTabs.set(tab.id, Date.now() + 15 * 60_000);
      } catch {
        // Try another already-open ChatGPT tab; do not create tabs merely for hygiene.
        if (tab.id !== temporaryHost?.id)
          workstreamUnresponsiveProbeTabs.set(tab.id, Date.now() + 15 * 60_000);
      }
    }
    }
    if (!probe || probe.authStatus !== 200) return;
    const invalid = Array.isArray(probe.results)
      ? probe.results
          .filter((item) => item?.kind === 'route' && item?.status === 404)
          .map((item) => ({ id: item.id, conversationId: item.conversationId }))
      : [];
    const recoveries = Array.isArray(probe.results)
      ? probe.results.flatMap((item) => {
          if (item?.kind !== 'recovery') return [];
          const backendState = item.status === 413 &&
            item.terminalCode === 'conversation_length_exceeds_limit' ? 'terminal'
            : item.status === 404 ? 'missing'
            : item.status === 200 && item.isArchived === true ? 'archived'
            : item.status === 200 && item.isArchived === false ? 'unarchived'
            : null;
          return backendState ? [{
            id: item.id, conversationId: item.conversationId,
            lastActivity: item.lastActivity, backendState,
            ...(backendState === 'terminal' ? { errorCode: item.terminalCode } : {})
          }] : [];
        }) : [];
    if (invalid.length > 0 || recoveries.length > 0) {
      const decision = await call('/workstreams/routes', {
        method: 'POST',
        body: JSON.stringify({ invalid, recoveries }),
      });
      // An archived exact claimant is not a failed conversation. The bridge
      // first checks its unchanged workstream generation and durably reserves
      // restoration. Only that positive decision permits the browser to
      // unarchive this particular conversation before same-chat continuation.
      const restore = decision.ok && Array.isArray(decision.data?.restoreArchived)
        ? decision.data.restoreArchived.filter((item) =>
            typeof item?.id === 'string' &&
            /^[0-9a-f-]{8,64}$/i.test(item?.conversationId || '') &&
            Number.isSafeInteger(item.lastActivity)
          ).slice(0, 16)
        : [];
      if (restore.length > 0) {
        let verified = [];
        for (const tab of [probeHost, ...tabs.filter((item) =>
          item.id !== probeHost?.id)].filter(Boolean)) {
          try {
            const execution = await Promise.race([
              chrome.scripting.executeScript({
              target: { tabId: tab.id }, world: 'MAIN', args: [restore],
              func: async (items) => {
                const session = await fetch('/api/auth/session', {
                  credentials: 'include', signal: AbortSignal.timeout(15_000),
                });
                if (!session.ok) return [];
                const auth = await session.json();
                if (typeof auth.accessToken !== 'string') return [];
                const headers = {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${auth.accessToken}`,
                };
                const done = [];
                for (const item of items) {
                  const endpoint = `/backend-api/conversation/${item.conversationId}`;
                  try {
                    const before = await fetch(endpoint, {
                      headers, credentials: 'include', signal: AbortSignal.timeout(15_000),
                    });
                    if (!before.ok) continue;
                    const current = await before.json();
                    if (current?.is_archived !== true && current?.is_archived !== false)
                      continue;
                    if (current.is_archived) {
                      const patch = await fetch(endpoint, {
                        method: 'PATCH', headers, credentials: 'include',
                        body: JSON.stringify({ is_archived: false }),
                        signal: AbortSignal.timeout(15_000),
                      });
                      if (!patch.ok) continue;
                    }
                    // The PATCH ACK is not the postcondition. A second backend
                    // GET must independently confirm the chat is unarchived.
                    const after = await fetch(endpoint, {
                      headers, credentials: 'include', signal: AbortSignal.timeout(15_000),
                    });
                    if (after.ok && (await after.json())?.is_archived === false)
                      done.push(item);
                  } catch {
                    // Keep the staged row and retry exact restoration in the
                    // next browser reconciliation. Never fabricate an ACK.
                  }
                }
                return done;
              },
              }),
              sleep(20_000).then(() => null),
            ]);
            if (!execution) continue;
            verified = Array.isArray(execution?.[0]?.result) ? execution[0].result : [];
            break;
          } catch {
            // A discarded browser tab cannot certify a server mutation; try
            // the next already-open authenticated tab.
          }
        }
        if (verified.length > 0) {
          await call('/workstreams/routes', {
            method: 'POST',
            body: JSON.stringify({
              recoveries: verified.map((item) => ({
                id: item.id, conversationId: item.conversationId,
                lastActivity: item.lastActivity, backendState: 'unarchived',
              })),
            }),
          });
        }
      }
    }
    // Stamp only after a successful authenticated batch. A rate-limited or inaccessible
    // browser attempt remains eligible on the next service-worker start instead of suppressing
    // reconciliation for half an hour.
    if (checkBoundRoutes) await chrome.storage.local.set({ workstreamRouteCheckAt: Date.now() });
    } finally {
      if (typeof temporaryHost?.id === 'number') {
        await removeTabKeepingBrowser(temporaryHost.id).catch(() => undefined);
      }
    }
  })();
  workstreamRouteReconcileWork = work;
  void work.then(
    () => { if (workstreamRouteReconcileWork === work) workstreamRouteReconcileWork = null; },
    () => { if (workstreamRouteReconcileWork === work) workstreamRouteReconcileWork = null; },
  );
  return work;
}

async function drainWorkstreamArchives() {
  if (archivingWorkstreams) return;
  archivingWorkstreams = true;
  try {
    const receipt = (await chrome.storage.local.get('workstreamArchiveReceipt')).workstreamArchiveReceipt;
    if (receipt) {
      await acknowledgeWorkstreamArchive(receipt, (tab) => {
        if (!tab.url) return false;
        const url = new URL(tab.url);
        return url.origin === 'https://chatgpt.com' && url.pathname === `/c/${receipt.conversationId}`;
      });
      if ((await chrome.storage.local.get('workstreamArchiveReceipt')).workstreamArchiveReceipt) return;
    }
    const response = await call('/workstreams/archive');
    if (response.ok && Array.isArray(response.data?.actions)) {
      for (const action of response.data.actions) {
        await archiveWorkstreamChat(action).catch(async (error) => {
          await call('/workstreams/archive', { method: 'POST', body: JSON.stringify({
            id: action.id, actionId: action.actionId, error: String(error.message).slice(0, 500)
          }) });
        });
      }
    }
    await cleanupRetiredWorkstreamArchives();
  } finally {
    archivingWorkstreams = false;
  }
}

chrome.alarms.create(WORKSTREAM_ALARM, { periodInMinutes: 1 });
