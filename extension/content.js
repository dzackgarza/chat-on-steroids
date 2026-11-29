






















(() => {
  "use strict";





















  const RECORDER_VERSION = 18;
  const recorderHandle = {
    version: RECORDER_VERSION,
    healthy: () => false,
    stop: () => undefined,
  };
  {
    const incumbent = globalThis.__CLF_CONTENT_RECORDER__ || null;
    let incumbentHealthy = false;
    try {
      incumbentHealthy =
        !!incumbent &&
        typeof incumbent.healthy === "function" &&
        incumbent.healthy() === true;
    } catch {

      incumbentHealthy = false;
    }
    if (incumbentHealthy && (incumbent.version || 0) >= RECORDER_VERSION)
      return;
    if (incumbent && typeof incumbent.stop === "function") {
      try {
        incumbent.stop();
      } catch {

      }
    }
    globalThis.__CLF_CONTENT_RECORDER__ = recorderHandle;


    globalThis.__CLF_CONTENT_RECORDER_ACTIVE__ = true;
  }

  const OBSERVE_MS = 1000;

  const TRANSCRIPT_OBSERVE_MS = 250;














  const TURN_SETTLE_MS = 4000;





  const LIVE_ACTIVITY_MS = 750;
  const ACTIVITY_MS = 2000;
  const IDLE_ACTIVITY_MS = 10_000;
  const HIDDEN_ACTIVITY_MS = 30_000;

  const REPLACEMENT_GRACE_MS = 8000;




  const PRESENTATION_SCROLL_IDLE_MS = 240;
  const STATUS_MS = 15_000;





  const STALL_MS = 5 * 60 * 1000;

  const TOOL_CLOCK_READ_MS = 30 * 1000;

  const STALL_RESTART_TEXT = "Continue";







  const STALL_RESTART_RETRY_MS = 2 * 60 * 1000;

  const STALL_RESTART_READY_MS = 30 * 1000;







  const STOP_FOR_PUSH_RETRY_MS = 10 * 1000;








  const RATE_LIMIT_ERRORS = [
    "too many requests",
    "rate limit",
    "temporarily limited access",
    "temporarily limited access to your conversations",


    "detected unusual activity",
    "unusual activity coming from your system",
  ];
  const RECOVERABLE_ERRORS = ["message delivery timed out"];






  const ERROR_RECOVERY_RETRY_MS = 5 * 60 * 1000;


  function rateLimitError() {
    const matches = (value) => {
      const text = String(value || "").toLowerCase();
      return RATE_LIMIT_ERRORS.some((fragment) => text.includes(fragment));
    };
    const found = CLF_DOM.errors ? CLF_DOM.errors() : [];
    const limited =
      found.some((entry) => matches(entry && entry.text)) ||
      (CLF_DOM.blockingDialogText
        ? matches(CLF_DOM.blockingDialogText())
        : false);


    if (limited && CLF_DOM.acknowledgeBlockingDialog)
      CLF_DOM.acknowledgeBlockingDialog();
    return limited;
  }

  setInterval(() => {
    try {
      rateLimitError();
    } catch {

    }
  }, 5_000);






  const CUSTODY_HANDBACK_MS = 20_000;

  const PRESS_GRACE_MS = 12_000;

  const RENDER_STREAM_KEY = "renderStreamEnabled";

  const SHOW_TIMES_KEY = "showStreamTimes";

  let RENDER_STREAM = true;
  let SHOW_TIMES = false;
  let renderPreferenceReady = false;
  const renderStreamAllowed = () => RENDER_STREAM && renderPreferenceReady;
  let lastPresentationScrollInputAt = -Infinity;

  function editableScrollTarget(target) {
    if (!target || target.nodeType !== 1) return false;
    const element = target;
    return Boolean(
      element.isContentEditable ||
      (element.closest &&
        element.closest(
          'input, textarea, select, [contenteditable="true"], [role="textbox"]',
        )),
    );
  }

  function notePresentationScrollInput(event) {
    if (!alive || !event) return;
    if (event.type === "keydown") {
      if (editableScrollTarget(event.target)) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (
        ![
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
          "Spacebar",
        ].includes(event.key)
      )
        return;
    }
    lastPresentationScrollInputAt = Date.now();
  }

  function presentationScrollActive() {
    return (
      Date.now() - lastPresentationScrollInputAt < PRESENTATION_SCROLL_IDLE_MS
    );
  }

  async function loadRenderPreference() {
    if (!globalThis.chrome || !chrome.storage || !chrome.storage.local) {
      renderPreferenceReady = true;
      return;
    }
    try {
      const stored = await chrome.storage.local.get([
        RENDER_STREAM_KEY,
        SHOW_TIMES_KEY,
      ]);
      if (typeof stored[RENDER_STREAM_KEY] === "boolean")
        RENDER_STREAM = stored[RENDER_STREAM_KEY];
      SHOW_TIMES = stored[SHOW_TIMES_KEY] === true;
    } catch {


    }
    renderPreferenceReady = true;
  }

  let painted = false;

  let alive = true;

  const stopCleanups = [];
  function rememberCleanup(cleanup) {
    stopCleanups.push(cleanup);
  }
  function listen(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    rememberCleanup(() => target.removeEventListener(type, listener, options));
  }
  let status = { connected: false, paired: false, disconnected: false };









  const observed = {
    events: 0,
    lastKind: null,
    lastAt: 0,
    requestId: null,
    calls: 0,
    sends: 0,
    failures: 0,
    session: null,
    pulledAt: 0,
    lastError: null,








    blocked: null,
  };
















  const TRACE_MAX = 12;
  const trace = new Map();

  function traceStage(requestId, stage, value) {
    if (!requestId) return;
    let row = trace.get(requestId);
    if (!row) {
      if (trace.size >= TRACE_MAX) trace.delete(trace.keys().next().value);
      row = { requestId, tool: null, read: 0, sent: 0, app: null, appAt: 0 };
      trace.set(requestId, row);
    }
    if (stage === "tool") row.tool = value || row.tool;
    else if (stage === "app") {
      row.app = typeof value === "string" ? value : "unattributed";
      row.appAt = Date.now();
    } else if (!row[stage]) row[stage] = Date.now();
  }

  let conversationId = null;
  let agent = null;



  let agentCommandId = null;

  let workstreamCommandId = null;

  const queue = [];
  const queueSizes = new WeakMap();
  let queueBytes = 0;

  const MAX_PAGE_QUEUE_BYTES = 8 * 1024 * 1024;

  const queueGaps = new Map();
  const queueGapKeys = new WeakMap();
  let flushing = false;
  let flushWork = null;










  let epoch = 0;















  const seenMessages = new Set();
  let reportedConversationTitle = "";
  const MAX_SEEN_MESSAGES = 2000;














  const HASH_LANES = [
    [0x811c9dc5, 0x01000193],
    [0x01234567, 0x01000197],
    [0xdeadbeef, 0x0100019d],
    [0x9e3779b9, 0x010001a5],
  ];

  function occurrenceKey(id, value) {
    const body = String(value || "");
    const lanes = [];
    for (const [offset, prime] of HASH_LANES) {
      let hash = offset;
      for (let i = 0; i < body.length; i++) {
        hash ^= body.charCodeAt(i);
        hash = Math.imul(hash, prime) >>> 0;
      }
      lanes.push(hash.toString(36));
    }
    return `${id} :: ${body.length}.${lanes.join(".")}`;
  }


  function markSeen(key) {
    seenMessages.add(key);
    if (seenMessages.size > MAX_SEEN_MESSAGES) {
      seenMessages.delete(seenMessages.values().next().value);
    }
  }






  const seenTurns = new Set();






  const staleNodes = new WeakSet();

  const retiredMessages = new Set();






  const seenErrors = new WeakMap();

  const errorFirstSeen = new WeakMap();

  const pageToolsReported = new Map();

  let generating = false;
  let pendingUserNode = null;
  let generationUserNode = null;






















  let quietSince = 0;










  let quietTurn = null;
  let quietOutcome = null;















  let settleCheckTimer = null;
  function armSettleCheck(delayMs) {
    if (settleCheckTimer !== null || delayMs <= 0) return;
    settleCheckTimer = setTimeout(() => {
      settleCheckTimer = null;
      if (!alive || !sameChat()) return;
      observe();
    }, delayMs);
  }

  function cancelSettleCheck() {
    if (settleCheckTimer !== null) {
      clearTimeout(settleCheckTimer);
      settleCheckTimer = null;
    }
  }









  let completionActionBaselineSections = new WeakSet();






  let resumedFirstObservation = false;























  const RUN_ID = (() => {
    try {
      const bits = new Uint32Array(2);
      (globalThis.crypto || window.crypto).getRandomValues(bits);
      return `${bits[0].toString(36)}${bits[1].toString(36)}`;
    } catch {
      return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    }
  })();
  let turnId = null;



  let conversationTransportFailure = null;
  let transportProbeFor = null;
  let lastTransportError = null;
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (
      !data ||
      data.source !== "clf-conversation-error" ||
      data.v !== 1 ||
      !["conversation_too_large", "conversation_length_exceeds_limit"].includes(
        data.errorCode,
      ) ||
      !conversationId ||
      data.conversationId !== conversationId
    )
      return;
    if (lastTransportError === `${conversationId}:${data.errorCode}`) return;
    lastTransportError = `${conversationId}:${data.errorCode}`;
    if (generating && turnId)
      conversationTransportFailure = {
        turnId,
        conversationId,
        errorCode: data.errorCode,
      };



    emit({
      kind: "chat_error",
      text: `ChatGPT transport error: ${data.errorCode}`,
      errorCode: data.errorCode,
    });
  });
  let genCount = 0;















  let appActiveTurnId = null;






  let resumeIdentityPending = false;







  let genNode = null;










  let priorSections = new WeakSet();










  let priorMarks = [];

  let baselineSections = [];

  let baselineCompletionSections = [];

  let baselineMarks = [];







  const settledGenerations = new WeakMap();






  const pageTurnIds = new Map();
  let turnStartedAt = 0;
  let lastChangeAt = 0;





  let lastToolCallAt = 0;

  let toolCallOpen = false;
  let toolClockReadAt = 0;

  let toolClockVerifiedAt = 0;
  let stallReported = false;

  let stallRestartAt = 0;






  let errorRecoveryAt = 0;
  let userStopped = false;






  let fiberTerminalMessageId = null;












  const bySeq = new Map();

  const streamBySeq = new Map();







  const streamRootsByKey = new Map();

  const streamMessageSeq = new Map();

  const userAnchorByMessage = new Map();
  let since = 0;
  let entries = [];
  let streamEntries = [];

  const streamRequestTurnOwners = new Map();
  let pulling = false;






  let bootstrap = null;


  let job = null;

  let pendingTools = 0;

  let managedWorkstream = false;





  let toolClock = null;

  let autoContinue = false;





  let staleDraftHints = [];
  let pressedAt = 0;
  let localError = "";
  let retirementHandledFor = null;










  let tokens = 0;
  let context = null;







  let autoCompactReady = false;












  let goalConfig = null;
  let goalDraft = null;








  let goalTurnId = null;

  let goalPhase = "";

  let goalError = "";

  let goalBusy = false;

  let goalTypingSince = 0;

  let dismissedGoalStage = null;









  let pendingObjective = "";



  let pendingObjectiveSent = false;

  let objectiveBusy = false;

  let objectiveError = "";










  const GOAL_SPENT_STORAGE = "clf-goal-spent-v1";
  const goalSpent = new Set();
  try {
    const restored = JSON.parse(
      sessionStorage.getItem(GOAL_SPENT_STORAGE) || "[]",
    );
    if (Array.isArray(restored)) {
      for (const item of restored.slice(-64)) {
        if (typeof item === "string" && item.length > 0 && item.length <= 500)
          goalSpent.add(item);
      }
    }
  } catch {

  }

  function goalSpentKey(conversation, token) {
    return `${conversation}\u0000${token}`;
  }

  function goalWasSpent(conversation, token) {
    return goalSpent.has(goalSpentKey(conversation, token));
  }

  function rememberGoalSpent(conversation, token) {
    const key = goalSpentKey(conversation, token);
    goalSpent.delete(key);
    goalSpent.add(key);
    while (goalSpent.size > 64)
      goalSpent.delete(goalSpent.values().next().value);
    try {
      sessionStorage.setItem(
        GOAL_SPENT_STORAGE,
        JSON.stringify([...goalSpent]),
      );
    } catch {

    }
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const utf8Bytes = (value) => {
    const text = typeof value === "string" ? value : String(value ?? "");
    if (typeof TextEncoder === "function")
      return new TextEncoder().encode(text).byteLength;
    try {
      return new Blob([text]).size;
    } catch {
      return text.length * 4;
    }
  };

  const entryBytes = (entry) => {
    try {
      return utf8Bytes(JSON.stringify(entry));
    } catch {
      return MAX_PAGE_QUEUE_BYTES + 1;
    }
  };

  function accountQueueEntry(entry) {
    const previous = queueSizes.get(entry) || 0;
    const next = entryBytes(entry);
    queueSizes.set(entry, next);
    queueBytes += next - previous;
  }

  function removeQueueEntry(index) {
    const [entry] = queue.splice(index, 1);
    if (entry) {
      queueBytes = Math.max(0, queueBytes - (queueSizes.get(entry) || 0));
      queueSizes.delete(entry);
    }
    return entry;
  }

  let documentReady = null;

  async function sendToWorker(message) {
    if (!alive) return null;
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (err) {
      const text = String(err && err.message ? err.message : err);
      if (text.includes("Extension context invalidated")) alive = false;
      return null;
    }
  }


  async function ask(message) {




    if (!documentReady)
      documentReady = sendToWorker({
        type: "register_document",
        navigationEpoch: epoch,
      });
    const registered = await documentReady;
    if (!registered || registered.ok !== true) {


      documentReady = null;
      observed.blocked =
        (registered && registered.error) || "worker_unreachable";
      return registered;
    }
    observed.blocked = null;
    return sendToWorker({ ...message, navigationEpoch: epoch });
  }











  function emit(observation) {
    const bounded = { ...observation };




    let wireBudget = 400 * 1024;
    const takeUtf8 = (value, budget) => {
      if (typeof value !== "string") return value;
      if (utf8Bytes(value) <= budget) return value;
      const marker =
        "\n\n[Chat On Steroids: browser observation truncated to fit transport.]";
      const markerBytes = utf8Bytes(marker);
      let low = 0;
      let high = value.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (utf8Bytes(value.slice(0, middle)) + markerBytes <= budget)
          low = middle;
        else high = middle - 1;
      }
      return value.slice(0, low) + marker;
    };
    if (typeof bounded.text === "string") {
      bounded.text = takeUtf8(bounded.text, wireBudget);
      wireBudget -= utf8Bytes(bounded.text);
    }
    if (typeof bounded.renderedHtml === "string") {
      bounded.renderedHtml = takeUtf8(
        bounded.renderedHtml,
        Math.max(0, wireBudget),
      );
    }
    const queued = {
      conversationId,
      agent,
      agentCommandId,
      workstreamCommandId,
      event: { time: Date.now(), ...bounded },
    };


    const messageId =
      typeof queued.event.messageId === "string" ? queued.event.messageId : "";
    if (queued.event.kind === "assistant_message" && messageId) {
      const prior = queue.findIndex(
        (entry) =>
          !queueGapKeys.has(entry) &&
          entry.conversationId === queued.conversationId &&
          entry.agent === queued.agent &&
          entry.event?.kind === "assistant_message" &&
          entry.event?.messageId === messageId,
      );
      if (prior >= 0) removeQueueEntry(prior);
    }
    queue.push(queued);
    observed.events += 1;
    if (
      queued.event.kind === "chat_error" &&
      typeof queued.event.text === "string"
    ) {
      observed.lastError = {
        text: queued.event.text.slice(0, 300),
        at: queued.event.time,
      };
    }
    observed.lastKind =
      typeof queued.event.kind === "string" ? queued.event.kind : null;
    observed.lastAt = queued.event.time;
    accountQueueEntry(queued);




    while (queue.length > 400 || queueBytes > MAX_PAGE_QUEUE_BYTES) {
      const index = queue.findIndex((entry) => !queueGapKeys.has(entry));
      if (index < 0) break;
      const dropped = removeQueueEntry(index);
      const key = `${dropped.conversationId || ""}\u0000${dropped.agent || ""}\u0000${dropped.agentCommandId || ""}`;
      let held = queueGaps.get(key);
      if (!held) {
        held = {
          entry: {
            conversationId: dropped.conversationId,
            agent: dropped.agent,
            agentCommandId: dropped.agentCommandId,
            event: {
              time: dropped.event.time,
              kind: "chat_error",
              text: "",
            },
          },
          count: 0,
          kinds: Object.create(null),
        };
        queueGaps.set(key, held);
        queueGapKeys.set(held.entry, key);
        queue.splice(Math.min(index, queue.length), 0, held.entry);
        accountQueueEntry(held.entry);
      }
      held.count += 1;
      const kind =
        typeof dropped.event.kind === "string"
          ? dropped.event.kind
          : "observation";
      held.kinds[kind] = (held.kinds[kind] || 0) + 1;
      const detail = Object.entries(held.kinds)
        .map(([name, count]) => `${count} ${name}`)
        .join(", ");
      held.entry.event.text =
        `⚠ ${held.count} observation(s) (${detail}) were lost before the extension service worker accepted them ` +
        "because the page-local queue hit its count or byte budget. This part of the history is incomplete.";
      accountQueueEntry(held.entry);
    }
  }














  async function flush() {
    if (commandJournalGate) return false;
    if (queue.length === 0) return true;
    if (flushWork) return flushWork;
    flushing = true;
    const work = (async () => {
      const batch = queue.slice(0, 200);




      for (const entry of batch) {
        const gapKey = queueGapKeys.get(entry);
        if (gapKey && queueGaps.get(gapKey)?.entry === entry)
          queueGaps.delete(gapKey);
      }
      const reply = await ask({
        type: "events",
        entries: batch,
        conversationId: conversationId || undefined,
      });





      observed.sends += 1;
      if (!reply || reply.ok !== true) observed.failures += 1;
      if (
        reply &&
        reply.ok === true &&
        (reply.durable === true || reply.pending === 0)
      ) {
        for (const entry of batch) {
          if (entry?.event?.kind !== "tool_evidence") continue;
          for (const call of entry.event.calls || [])
            traceStage(call && call.requestId, "sent");
        }
        const sent = new Set(batch);
        for (let index = queue.length - 1; index >= 0; index--) {
          if (sent.has(queue[index])) removeQueueEntry(index);
        }
        return true;
      }
      return false;
    })();
    const tracked = work.finally(() => {
      flushing = false;
      if (flushWork === tracked) flushWork = null;



      notifyCommandReadiness();
    });
    flushWork = tracked;
    return tracked;
  }







  let boundId = null;
  let bindRetryAt = 0;
  async function bindConversation(id) {
    if (!id || boundId === id) return;




    const reply = await ask({ type: "bind", conversationId: id });
    if (reply && reply.ok === true) boundId = id;
  }
























  function adoptOpenTurn(open) {
    if (!open || generating) return false;
    seedResumeBaseline();
    generating = true;
    resumedFirstObservation = true;
    turnId = open;
    conversationTransportFailure = null;
    genNode = null;
    priorSections = new WeakSet(baselineSections);
    priorMarks = baselineMarks;
    turnStartedAt = Date.now();
    lastChangeAt = Date.now();
    lastToolCallAt = Date.now();
    toolCallOpen = false;
    quietSince = 0;
    quietTurn = null;
    quietOutcome = null;
    cancelSettleCheck();
    userStopped = false;
    stallReported = false;
    stallRestartAt = 0;
    fiberTerminalMessageId = null;
    bindResumeGoalTurn(open);
    return true;
  }

  async function resumeOpenTurn() {
    const id = CLF_DOM.conversationId();


    if (!id) return;
    conversationId = id;



    resumeIdentityPending = true;
    await bindConversation(id);


    await pullActivity();
  }











  function seedResumeBaseline() {
    const liveTurn = currentAssistantTurn();
    const liveNodes = liveTurn ? liveTurn.nodes || [liveTurn.node] : [];
    baselineSections = assistantSections().filter(
      (node) => liveNodes.indexOf(node) < 0,
    );
    baselineMarks = baselineSections
      .slice(-3)
      .map((node) => ({ node, mark: sectionMark(node) }));
  }





























  function retireVisible(turns = CLF_DOM.turns()) {
    for (const turn of turns) {
      if (!turn.id || !seenTurns.has(turn.id)) continue;
      for (const node of turn.nodes || [turn.node]) {
        if (node) staleNodes.add(node);
      }
      for (const message of CLF_DOM.messagesIn(turn)) {
        if (message.id) retiredMessages.add(message.id);
      }
    }


    while (retiredMessages.size > 2000)
      retiredMessages.delete(retiredMessages.values().next().value);
  }


  function isStale(node) {
    for (let current = node; current; current = current.parentElement) {
      if (staleNodes.has(current)) return true;
    }
    return false;
  }

  function resetConversation() {
    seenMessages.clear();
    reportedConversationTitle = "";
    seenTurns.clear();
    bootstrap = null;
    bySeq.clear();
    streamBySeq.clear();
    for (const root of streamRootsByKey.values()) {
      if (root && root.remove) root.remove();
    }
    streamRootsByKey.clear();
    streamMessageSeq.clear();
    userAnchorByMessage.clear();
    entries = [];
    streamEntries = [];
    streamRequestTurnOwners.clear();
    since = 0;
    job = null;
    pendingTools = 0;
    managedWorkstream = false;
    toolClock = null;
    autoContinue = false;
    staleDraftHints = [];
    autoCompactReady = false;
    resumeIdentityPending = false;


    if (compactCapture) releaseCapture();
    nativeBusy = false;
    nativePhase = "";
    pressedAt = 0;
    localError = "";
    retirementHandledFor = null;






    goalTurnId = null;
    goalConfig = null;
    goalPhase = "";
    goalDraft = null;
    goalError = "";
    goalTypingSince = 0;
    dismissedGoalStage = null;


    pendingObjective = "";
    pendingObjectiveSent = false;
    objectiveBusy = false;
    objectiveError = "";
    removeStagePanel();
    generating = false;
    pendingUserNode = null;
    generationUserNode = null;
    quietSince = 0;
    quietTurn = null;
    quietOutcome = null;
    cancelSettleCheck();
    completionActionBaselineSections = new WeakSet();
    resumedFirstObservation = false;
    turnId = null;
    conversationTransportFailure = null;
    transportProbeFor = null;
    lastTransportError = null;
    genNode = null;
    priorSections = new WeakSet();
    priorMarks = [];
    baselineSections = [];
    baselineMarks = [];
    baselineCompletionSections = [];
    userStopped = false;
    stallReported = false;
    stallRestartAt = 0;
    fiberTerminalMessageId = null;


    fiberSettleUntil = 0;
    fiberSettled = null;
    pageToolsReported.clear();
    callsReported.clear();
    requestOwnersConfirmed.clear();
    requestOwnersPending.clear();
    requestOwnerRetryAt.clear();
    requestOwnerAttempts.clear();
    messagesReported.clear();
    userAuthoredTimesReported.clear();


    fiberRows = new Map();
    fiberTurns = new Map();
    fiberScanToken = null;
    fiberPresent = false;
  }

  function currentAssistantTurn(turns = CLF_DOM.turns()) {
    for (let index = turns.length - 1; index >= 0; index--) {
      if (turns[index].role === "assistant") return turns[index];
    }
    return null;
  }













  const CLAIM_LINE = /Workstream claim: (wl_[A-Za-z0-9_-]{43})/g;
  const reportedClaims = new Set();
  function reportClaimLines(turns = CLF_DOM.turns()) {
    if (!conversationId) return;
    let found = false;
    for (const turn of turns) {
      if (turn.role !== "assistant") continue;
      for (const node of turn.nodes) {
        const prose = CLF_DOM.messageText(node, "assistant");
        for (const [line, lock] of prose.matchAll(CLAIM_LINE)) {
          const key = `${conversationId}\u0000${lock}`;
          if (reportedClaims.has(key)) continue;
          reportedClaims.add(key);
          emit({ kind: "workstream_claim", text: line });
          found = true;
        }
      }
    }



    if (found) void flush();
  }
  setInterval(reportClaimLines, 10_000);


  function turnForNode(node, turns = CLF_DOM.turns()) {
    if (!node) return null;
    for (const turn of turns) {
      for (const section of turn.nodes || [turn.node]) {
        if (section === node) return turn;
      }
    }
    return null;
  }


  function assistantSections(turns = CLF_DOM.turns()) {
    const out = [];
    for (const turn of turns) {
      if (turn.role !== "assistant") continue;
      for (const section of turn.nodes || [turn.node])
        if (section) out.push(section);
    }
    return out;
  }











  function sectionMark(node) {
    return CLF_DOM.sectionSignature(node);
  }

















  function generationTurn(turns = CLF_DOM.turns()) {
    if (genNode) {
      const held = turnForNode(genNode, turns);
      if (held) return held;
      genNode = null;
    }
    const latest = currentAssistantTurn(turns);
    if (!latest) return null;



    for (const node of latest.nodes || [latest.node]) {
      if (!node || priorSections.has(node)) continue;
      genNode = node;
      return latest;
    }
    for (const held of priorMarks) {
      if (!latest.nodes && held.node !== latest.node) continue;
      if (latest.nodes && latest.nodes.indexOf(held.node) < 0) continue;
      if (sectionMark(held.node) === held.mark) continue;
      genNode = held.node;
      return latest;
    }
    return null;
  }




















  function finalAnswerText(turn) {
    if (!turn) return "";
    let last = "";
    for (const message of CLF_DOM.messagesIn(turn)) {
      if (message.role === "assistant" && message.text) last = message.text;
    }
    return last;
  }

  function answerText(turn) {
    if (!turn) return "";
    for (const message of CLF_DOM.messagesIn(turn)) {
      if (message.role === "assistant" && message.text) return message.text;
    }
    return "";
  }


  function sameTurn(error, turn) {
    if (error.turnId && turn.id) return error.turnId === turn.id;


    for (const node of turn.nodes || [turn.node]) {
      if (node && node.contains && node.contains(error.node)) return true;
    }
    return false;
  }


  function unreportedError(error, turnKey) {
    const reported = seenErrors.get(error.node);
    return !reported || !reported.has(`${turnKey}\u0000${error.text}`);
  }

  function markErrorReported(error, turnKey) {
    let reported = seenErrors.get(error.node);
    if (!reported) {
      reported = new Set();
      seenErrors.set(error.node, reported);
    }
    reported.add(`${turnKey}\u0000${error.text}`);
  }







  function endOutcome(turn) {
    if (userStopped) return { outcome: "stopped" };
    if (
      conversationTransportFailure?.turnId === turnId &&
      conversationTransportFailure.conversationId === conversationId
    )
      return {
        outcome: "failed",
        errorCode: conversationTransportFailure.errorCode,
      };



    const lifecycle = turn ? CLF_DOM.turnLifecycle(turn) : "absent";
    if (lifecycle === "cancelled") {
      return {
        outcome: "stopped",
        detail: "ChatGPT marked the turn cancelled",
      };
    }
    if (turn && lifecycle !== "complete" && CLF_DOM.interrupted(turn)) {
      return {
        outcome: "interrupted",
        detail: "ChatGPT marked the turn interrupted",
      };
    }



    const failures = CLF_DOM.errors().filter((error) => {
      if (isStale(error.node)) return false;
      if (error.turnId || error.turn)
        return turn ? sameTurn(error, turn) : false;


      return (errorFirstSeen.get(error.node) ?? turnId) === turnId;
    });
    if (failures.length > 0)
      return { outcome: "failed", detail: failures[0].text };


    if (lifecycle === "complete" && !toolCallOpen)
      return { outcome: "completed" };





    if (!fiberPresent && answerText(turn).length > 0)
      return { outcome: "completed" };







    if (
      fiberPresent &&
      answerText(turn).length > 0 &&
      fiberQuietTerminal(turn)
    ) {
      return { outcome: "completed" };
    }
    if (turnStartedAt > 0 && Date.now() - lastChangeAt > STALL_MS) {
      return {
        outcome: "stalled",
        detail: "no visible output and no progress for five minutes",
      };
    }
    return { outcome: "unknown" };
  }









  function fiberQuietTerminal(turn) {
    if (!turn || !CLF_DOM.completionAction) return null;
    const nodes = turn.nodes || (turn.node ? [turn.node] : []);
    const ownedNode = genNode && nodes.includes(genNode) ? genNode : null;
    const fiber = ownedNode ? fiberTurnForNode(ownedNode) : fiberTurnFor(turn);
    if (!fiber) return null;
    if ((fiber.calls || []).some((call) => !call || call.answered !== true))
      return null;












    const exactNodes = [];
    for (const current of CLF_DOM.turns()) {
      if (current?.role !== "assistant") continue;
      for (const node of current.nodes ||
        (current.node ? [current.node] : [])) {
        if (fiberTurnForNode(node) === fiber) exactNodes.push(node);
      }
    }
    if (exactNodes.length === 0) return null;
    const messages = (fiber.messages || []).filter(
      (message) => message && message.role !== "user" && message.rawText,
    );
    const terminal = messages.length > 0 ? messages[messages.length - 1] : null;
    const terminalId = terminal?.rawMessageId || terminal?.messageId || null;
    if (!terminalId) return null;






    let terminalNode = null;
    if (
      Number.isInteger(terminal.sectionIndex) &&
      terminal.sectionIndex >= 0 &&
      terminal.sectionIndex < exactNodes.length
    ) {
      terminalNode = exactNodes[terminal.sectionIndex] || null;
    } else if (CLF_DOM.messagesIn) {


      const owners = [];
      for (const node of exactNodes) {
        const rendered = CLF_DOM.messagesIn({
          role: "assistant",
          id: turn.id || null,
          node,
          nodes: [node],
        });
        if (
          rendered.some(
            (message) =>
              message &&
              message.role === "assistant" &&
              message.id === terminalId,
          )
        )
          owners.push(node);
      }
      if (owners.length === 1) terminalNode = owners[0];
    }
    if (!terminalNode) return null;
    if (completionActionBaselineSections.has(terminalNode)) return null;
    const action = CLF_DOM.completionAction({ nodes: [terminalNode] });
    if (!action) return null;
    return terminalId;
  }


  function sectionOf(node) {
    try {
      return node && node.closest ? node.closest(TURN_SECTION) : null;
    } catch {
      return null;
    }
  }











  function localGenerationOf(turn) {
    if (!turn) return null;
    const nodes = turn.nodes || (turn.node ? [turn.node] : []);
    if (generating && genNode) {
      for (const node of nodes) {
        if (
          node === genNode ||
          (node && node.contains && node.contains(genNode))
        )
          return turnId;
      }
    }
    for (const node of nodes) {
      const settled = node ? settledGenerations.get(node) : null;
      if (!settled) continue;




      if (sectionMark(node) !== settled.mark) continue;
      return settled.turnId;
    }
    return null;
  }








  function reportMessages(nowGenerating) {
    let newUserMessage = false;
    for (const message of CLF_DOM.messages()) {
      if (!message.id || !message.text) continue;



      if (retiredMessages.has(message.id) || isStale(message.node)) continue;
      if (message.role === "user") {
        const key = occurrenceKey(message.id, message.text);
        if (seenMessages.has(key)) continue;
        markSeen(key);
        newUserMessage = true;
        pendingUserNode = message.node;
        emit({
          kind: "user_message",
          text: message.text,
          messageId: message.id,
          turnId: message.turnId || undefined,
        });
      } else if (message.role === "assistant") {




        continue;
      }
    }
    return newUserMessage;
  }










  function finishGeneration(ended, result, publishFinal = true) {





    const endedTurnId = turnId;




    const corroboratedTerminalMessageId =
      result.outcome === "completed" && ended
        ? fiberQuietTerminal(ended)
        : null;
    generating = false;
    quietSince = 0;
    quietTurn = null;
    quietOutcome = null;
    cancelSettleCheck();
    completionActionBaselineSections = new WeakSet();
    if (ended && endedTurnId) {
      for (const node of ended.nodes || [ended.node]) {
        if (node)
          settledGenerations.set(node, {
            turnId: endedTurnId,
            mark: sectionMark(node),
          });
      }
    }








    if (endedTurnId) {




      fiberSettled = {
        pageTurnId: ended?.id || null,
        localTurnId: endedTurnId,
        pageTurn: ended || null,
        terminalMessageId: corroboratedTerminalMessageId || null,
      };
      fiberSettleUntil = Date.now() + FIBER_SETTLE_MS;
    }
    if (endedTurnId && publishFinal && result.outcome === "completed") {
      void refreshFiber({
        pageTurnId: ended?.id || null,
        localTurnId: endedTurnId,
        pageTurn: ended || null,
        terminalMessageId: corroboratedTerminalMessageId || null,
      });
    }
    if (endedTurnId) emit({ kind: "turn_end", turnId: endedTurnId, ...result });
    conversationTransportFailure = null;



    if (
      endedTurnId &&
      compactCapture &&
      compactCapture.generation === endedTurnId &&
      !compactCapture.settling
    ) {
      compactCapture.settling = true;
      void settleBrief(ended, result.outcome);
    }



    noteGoalTurn(ended, result.outcome, endedTurnId);
    turnStartedAt = 0;
    genNode = null;
  }

  function observe() {
    const id = CLF_DOM.conversationId();





    let turnSnapshot = null;
    const turnsNow = () => {
      if (turnSnapshot === null) turnSnapshot = CLF_DOM.turns();
      return turnSnapshot;
    };






    if (id && id !== conversationId) {





      const abandonedOpening =
        Boolean(pendingObjective) && !pendingObjectiveSent;
      const carried = pendingObjectiveSent ? pendingObjective : "";
      if (conversationId) {




        const previousId = conversationId;
        if (
          /^(?:WEB|local-chatgpt):/i.test(previousId) &&
          !/^(?:WEB|local-chatgpt):/i.test(id)
        ) {




          void bindConversation(id).finally(() =>
            ask({ type: "closed", conversationId: previousId }),
          );
        } else {
          void ask({ type: "closed", conversationId });
        }
        retireVisible(turnsNow());
        epoch++;
        conversationId = id;
        resetConversation();
      } else {




        conversationId = id;
        void bindConversation(id);
        if (abandonedOpening) {
          pendingObjective = "";
          pendingObjectiveSent = false;
          goalConfig = null;
          goalDraft = null;
          goalPhase = "";
          goalError = "";
          objectiveError = "";
          removeStagePanel();
        }
      }




      if (carried) {
        pendingObjective = "";
        pendingObjectiveSent = false;
        void ask({
          type: "goal_objective",
          conversationId: id,
          text: carried,
        }).then((reply) => {
          if (!alive || conversationId !== id) return;
          if (reply && reply.ok === true) {
            const stored =
              reply.data && typeof reply.data.objective === "string"
                ? reply.data.objective
                : carried;
            goalConfig = { ...(goalConfig || {}), objective: stored };
          } else {
            objectiveError =
              replyError(reply) || "the goal could not be saved to this chat";
          }
          injectStage();
        });
      }
    }







    if (!id && conversationId) {




      removeStagePanel();
      void flush();
      return;
    }
    if (conversationId && transportProbeFor !== conversationId) {
      transportProbeFor = conversationId;
      window.postMessage(
        { source: "clf-conversation-error-check" },
        location.origin,
      );
    }




    const observedTurns = turnsNow();
    for (const seen of observedTurns) {
      if (seen.id) seenTurns.add(seen.id);
    }
    if (seenTurns.size > 2000)
      seenTurns.delete(seenTurns.values().next().value);




    const pageTitle =
      conversationId && CLF_DOM.conversationTitle
        ? CLF_DOM.conversationTitle()
        : "";
    if (pageTitle && pageTitle !== reportedConversationTitle) {
      reportedConversationTitle = pageTitle;
      emit({ kind: "conversation_title", text: pageTitle });
    }

    const nowGenerating = CLF_DOM.generating();






    const newUserMessage = reportMessages(nowGenerating);
    if (newUserMessage) {
      fiberTerminalMessageId = null;



      dismissTerminalGoalStage();
    }
    if (!nowGenerating) fiberTerminalMessageId = null;





    if (generating && newUserMessage && !resumedFirstObservation) {
      const ended = quietTurn || generationTurn(observedTurns);
      const fresh = endOutcome(ended);
      const result =
        quietOutcome && quietOutcome.outcome !== "unknown"
          ? quietOutcome
          : fresh;



      const bounded =
        result.outcome === "unknown" && answerText(ended).length > 0
          ? { outcome: "completed" }
          : result;
      finishGeneration(
        ended,
        bounded.outcome === "unknown" ? { outcome: "unknown" } : bounded,
        false,
      );
    }

    if (
      nowGenerating &&
      !generating &&
      !fiberTerminalMessageId &&
      !resumeIdentityPending
    ) {
      generating = true;
      generationUserNode = pendingUserNode;
      pendingUserNode = null;
      quietSince = 0;
      quietTurn = null;
      quietOutcome = null;
      userStopped = false;
      stallReported = false;
      stallRestartAt = 0;
      stallRestartAt = 0;




      completionActionBaselineSections = new WeakSet(
        baselineCompletionSections,
      );
      genCount++;
      turnId = `g-${RUN_ID}-${epoch}-${genCount}`;
      conversationTransportFailure = null;
      lastTransportError = null;
      bindResumeGoalTurn(turnId);
      genNode = null;




      priorSections = new WeakSet(baselineSections);
      priorMarks = baselineMarks;
      turnStartedAt = Date.now();
      lastChangeAt = Date.now();
      lastToolCallAt = Date.now();
      toolCallOpen = false;


      localError = "";
      pressedAt = 0;











      emit({ kind: "turn_start", turnId });





      if (
        compactCapture &&
        compactCapture.generation === null &&
        compactCapture.conversationId === conversationId
      ) {
        compactCapture.generation = turnId;
        rememberCapture();
      }
    }




    if (
      compactCapture &&
      compactCapture.generation === null &&
      Date.now() - compactCapture.armedAt > COMPACT_ARM_MS
    ) {
      void abandonCapture(
        "ChatGPT never started answering the compaction request. Nothing was compacted.",
      );
    }









    const visibleErrors = CLF_DOM.errors();
    for (const error of visibleErrors) {
      if (!errorFirstSeen.has(error.node))
        errorFirstSeen.set(error.node, turnId);
    }

    const turn = generating
      ? generationTurn(observedTurns)
      : currentAssistantTurn(observedTurns);
    if (generating && turn && turn.id) {
      pageTurnIds.set(turnId, turn.id);
      if (pageTurnIds.size > 500)
        pageTurnIds.delete(pageTurnIds.keys().next().value);
    }




    if (turn) CLF_DOM.markProgress(turn);










    if (
      conversationId &&
      boundId !== conversationId &&
      Date.now() - bindRetryAt >= 5000
    ) {
      bindRetryAt = Date.now();
      void bindConversation(conversationId);
    }

    if (generating) {
      void refreshFiber();
    } else if (fiberTerminalMessageId && nowGenerating) {
      const terminalTurn = currentAssistantTurn(observedTurns);
      void refreshFiber({
        pageTurnId: terminalTurn?.id || null,
        terminalProbe: fiberTerminalMessageId,
      });
    } else if (fiberSettleUntil > Date.now()) {









      void refreshFiber(fiberSettled).then(() => {
        if (!alive || !sameChat()) return;
        void flush();
      });
    }









    async function refreshToolClock() {
      const chat = CLF_DOM.conversationId();
      if (!chat) return;
      try {
        const result = await ask({ type: "tool_clock", conversationId: chat });
        if (!result?.ok) return;
        const record = result.record;
        let newest = null;
        for (const node of Object.values(record.mapping || {})) {
          const message = node && node.message;
          if (!message || typeof message.create_time !== "number") continue;
          const call =
            message.author.role === "assistant" &&
            message.recipient &&
            message.recipient !== "all";
          if (!call && message.author.role !== "tool") continue;
          if (!newest || message.create_time > newest.create_time)
            newest = { create_time: message.create_time, call };
        }
        if (
          !alive ||
          CLF_DOM.conversationId() !== chat ||
          !generating ||
          !newest
        )
          return;
        lastToolCallAt = Math.max(lastToolCallAt, newest.create_time * 1000);
        toolCallOpen = newest.call;
        toolClockVerifiedAt = Date.now();
      } catch (error) {
        console.warn("[CLF] tool clock read failed", error);
      }
    }















    async function restartStalledTurn() {
      const chat = CLF_DOM.conversationId();




      if (!chat) return;





      if (markerId() || commandAttempt) return;


      if (goalBusy || nativeBusy || compactCapture || (job && job.busy)) return;
      const box = CLF_DOM.composer();
      if (!box || (box.textContent || "").trim() !== "") return;
      const stop = CLF_DOM.stopButton();
      if (stop) stop.click();


      const readyBy = Date.now() + STALL_RESTART_READY_MS;
      while (Date.now() < readyBy) {
        if (!alive || CLF_DOM.conversationId() !== chat) return;
        if (CLF_DOM.composerSubmitReady && CLF_DOM.composerSubmitReady()) break;
        await sleep(250);
      }
      if (!alive || CLF_DOM.conversationId() !== chat) return;
      if (!CLF_DOM.composerSubmitReady || !CLF_DOM.composerSubmitReady())
        return;




      await ask({ type: "activate_tab" }).catch(() => undefined);
      if (!alive || CLF_DOM.conversationId() !== chat) return;
      if (!CLF_DOM.insertPrompt(STALL_RESTART_TEXT)) return;
      if (!(await CLF_DOM.send())) {
        const leftover = CLF_DOM.composer();
        if (
          leftover &&
          (leftover.textContent || "").trim() === STALL_RESTART_TEXT &&
          CLF_DOM.clearComposer
        ) {
          CLF_DOM.clearComposer();
        }
      }
    }












    async function recoverErroredChat() {
      if (!CLF_DOM.dismissErrors) return;
      CLF_DOM.dismissErrors();
      await restartStalledTurn();
    }


    function recoverableError() {
      const matches = (value) => {
        const text = String(value || "").toLowerCase();
        return RECOVERABLE_ERRORS.some((fragment) => text.includes(fragment));
      };
      const found = CLF_DOM.errors ? CLF_DOM.errors() : [];
      if (found.some((entry) => matches(entry && entry.text))) return true;
      return CLF_DOM.blockingDialogText
        ? matches(CLF_DOM.blockingDialogText())
        : false;
    }


    if (autoContinue && recoverableError()) {
      if (Date.now() - errorRecoveryAt > ERROR_RECOVERY_RETRY_MS) {
        errorRecoveryAt = Date.now();
        void recoverErroredChat();
      }
    }
    if (generating && turn) {







      if (
        Date.now() - lastToolCallAt > STALL_MS &&
        Date.now() - toolClockReadAt > TOOL_CLOCK_READ_MS
      ) {
        toolClockReadAt = Date.now();
        void refreshToolClock();
      }
      if (!toolCallOpen && toolClockVerifiedAt - lastToolCallAt > STALL_MS) {
        if (!stallReported) {
          stallReported = true;
          emit({
            kind: "chat_error",
            text: "No tool call for five minutes. The turn is still marked as generating.",
            turnId,
          });
        }



        if (
          autoContinue &&
          !managedWorkstream &&
          Date.now() - stallRestartAt > STALL_RESTART_RETRY_MS
        ) {
          stallRestartAt = Date.now();
          void restartStalledTurn();
        }
      }
    }

    if (generating && nowGenerating && quietSince > 0) {




      quietSince = 0;
      quietTurn = null;
      quietOutcome = null;
      cancelSettleCheck();
    }

    if (generating && !nowGenerating) {

      if (quietSince === 0) {
        quietSince = Date.now();
        quietTurn = turn || null;
        quietOutcome = endOutcome(turn);
      }
      const freshOutcome = endOutcome(quietTurn || turn);




      if (
        freshOutcome.outcome !== "unknown" &&
        (!quietOutcome ||
          quietOutcome.outcome === "unknown" ||
          (quietOutcome.outcome === "completed" &&
            freshOutcome.outcome !== "completed"))
      ) {
        quietOutcome = freshOutcome;
      }
      const quietFor = Date.now() - quietSince;



      if (userStopped) quietOutcome = { outcome: "stopped" };
      const result = quietOutcome || endOutcome(quietTurn || turn);









      const markerOnlyInterrupted =
        result.outcome === "interrupted" && !userStopped;





      const corroboratedTerminalBoundary =
        markerOnlyInterrupted && Boolean(fiberQuietTerminal(quietTurn || turn));
      const closeable =
        result.outcome !== "unknown" &&
        (!markerOnlyInterrupted || corroboratedTerminalBoundary);
      if (userStopped || (closeable && quietFor >= TURN_SETTLE_MS)) {



        const ended = quietTurn || turn;
        finishGeneration(ended, result);
      } else if (closeable) {






        armSettleCheck(TURN_SETTLE_MS - quietFor + 50);
      }
    }

















    const recordedTurn = turnId || (turn && turn.id) || "";
    for (const error of visibleErrors) {
      if (isStale(error.node)) continue;
      const scope = error.turnId || "";
      if (!unreportedError(error, scope)) continue;
      markErrorReported(error, scope);
      emit({
        kind: "chat_error",
        text: error.text,
        turnId: error.turnId || recordedTurn || undefined,
      });
    }





    baselineSections = assistantSections(observedTurns);
    baselineMarks = baselineSections
      .slice(-3)
      .map((node) => ({ node, mark: sectionMark(node) }));
    baselineCompletionSections = CLF_DOM.completionAction
      ? baselineSections.filter((node) =>
          Boolean(CLF_DOM.completionAction({ nodes: [node] })),
        )
      : [];
    resumedFirstObservation = false;
    maybeRecoverResumeGoalTurn();




    notifyCommandReadiness();
    void flush();
  }

  const turnIdOf = (section) =>
    section && section.getAttribute
      ? section.getAttribute("data-turn-id")
      : null;





















  function watchToolRows() {
    if (typeof MutationObserver !== "function" || !document.body) return;
    try {
      seededPath = location.pathname;
    } catch {
      seededPath = null;
    }
    const observer = new MutationObserver((records) => {




      if (!alive || !sameChat()) {
        return;
      }
      let sawConnector = false;
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!node || node.nodeType !== 1) continue;
          if (!CLF_DOM.hasConnectorRow(node)) continue;
          sawConnector = true;
          break;
        }
        if (sawConnector) break;
      }
      if (!sawConnector) return;
      void refreshFiber().then(() => {
        if (!alive || !sameChat()) return;
        void flush();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    rememberCleanup(() => observer.disconnect());
  }







  function watchTranscript() {
    if (typeof MutationObserver !== "function" || !document.body) return;
    let timer = null;
    let urgentQueued = false;
    let claimQueued = false;
    const observer = new MutationObserver((records) => {
      if (!alive || !sameChat()) return;







      if (
        !claimQueued &&
        records.some((record) =>
          [record.target, ...record.addedNodes].some((node) => {
            const text = node?.textContent;
            return (
              typeof text === "string" &&
              text.length <= 2000 &&
              text.includes("Workstream claim: wl_")
            );
          }),
        )
      ) {
        claimQueued = true;
        void Promise.resolve().then(() => {
          claimQueued = false;
          if (alive && sameChat()) reportClaimLines();
        });
      }


















      const pageGenerating = CLF_DOM.generating();
      if (generating !== pageGenerating || (quietSince > 0 && pageGenerating)) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (!urgentQueued) {
          urgentQueued = true;
          void Promise.resolve().then(() => {
            urgentQueued = false;
            if (!alive || !sameChat()) return;
            observe();
          });
        }
        return;
      }
      const relevant = records.some((record) => {
        const target =
          record.target && record.target.nodeType === 1
            ? record.target
            : record.target.parentElement;
        if (!target || (target.closest && target.closest(".clf-stream")))
          return false;
        if (target.closest && target.closest(TURN_SECTION)) return true;
        for (const node of record.addedNodes || []) {
          if (!node || node.nodeType !== 1) continue;
          if (node.matches(TURN_SECTION) || node.querySelector(TURN_SECTION))
            return true;
        }
        return false;
      });
      if (!relevant) return;








      if (timer !== null) return;






      timer = setTimeout(() => {
        timer = null;
        if (!alive) return;
        observe();
      }, TRANSCRIPT_OBSERVE_MS);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    rememberCleanup(() => {
      observer.disconnect();
      if (timer !== null) clearTimeout(timer);
      timer = null;
    });
  }

  const TURN_SECTION = 'section[data-testid^="conversation-turn"]';
  let seededPath = null;










  function sameChat() {
    try {
      const path = location.pathname;
      if (path === seededPath) return true;
      const named = /^\/c\//.test(path) && !/^\/c\//.test(seededPath || "");
      seededPath = path;
      return named;
    } catch {


      return false;
    }
  }



  const TOOL_ICON_PATHS = {
    edit: ["M4 20h4l11-11-4-4L4 16v4", "M13.5 6.5l4 4"],
    create: ["M12 5v14", "M5 12h14"],
    delete: ["M5 7h14", "M9 7V5h6v2", "M8 7l1 12h6l1-12"],
    move: ["M7 17 17 7", "M10 7h7v7"],
    read: ["M5 4h14v16H5z", "M8 8h8", "M8 12h8", "M8 16h5"],
    search: ["M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14", "M16 16l4 4"],
    browse: ["M4 6h16v12H4z", "M4 9h16"],
    run: ["M4 5h16v14H4z", "M7 9l3 3-3 3", "M12 15h5"],
    process: ["M4 5h16v14H4z", "M7 9l3 3-3 3", "M12 15h5"],
    screen: ["M3 5h18v12H3z", "M8 21h8", "M12 17v4"],
    input: ["M6 3l11 9-6 1 3 6-2 1-3-6-4 4z"],
    clipboard: ["M7 5h10v16H7z", "M9 5V3h6v2", "M10 10h4", "M10 14h4"],
    session: ["M20 11a8 8 0 1 1-2.3-5.7", "M20 4v7h-7"],
    agent: ["M12 3l7 4v10l-7 4-7-4V7z", "M9 12h6"],
    thought: [
      "M9 18h6",
      "M10 21h4",
      "M8.5 14.5A6 6 0 1 1 15.5 14.5",
      "M12 6v3",
      "M12 12h.01",
    ],
    other: ["M5 5h14v14H5z"],
  };

  function toolIconKey(kind) {
    return TOOL_ICON_PATHS[kind] ? kind : "other";
  }

  function setToolIcon(node, kind) {
    const key = toolIconKey(kind);
    if (node.dataset.clfIcon === key && node.firstElementChild) return;
    node.dataset.clfIcon = key;
    node.replaceChildren();
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    for (const d of TOOL_ICON_PATHS[key]) {
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      path.setAttribute("d", d);
      svg.append(path);
    }
    node.append(svg);
  }

  function labelText(entry) {
    return entry.summary.detail
      ? `${entry.summary.title} · ${entry.summary.detail}`
      : entry.summary.title;
  }











  function displayMetric(summary) {
    const metric =
      summary && typeof summary.metric === "string"
        ? summary.metric.trim()
        : "";
    if (!metric) return "";
    if (summary.kind === "run" && /^✓\s+\d+(?:\.\d+)?(?:ms|s|m)$/.test(metric))
      return "";
    return metric;
  }



















  const FIBER_ASK = "clf-fiber-ask";
  const FIBER_REPLY = "clf-fiber-reply";







  const FIBER_VERSION = 10;
  const FIBER_TIMEOUT_MS = 1500;
  const FIBER_MAX_ROWS = 400;

  const FIBER_MAX_TURNS = 6;

  const FIBER_MAX_CALLS = 200;
  const FIBER_MAX_MESSAGES = 200;
  const FIBER_MAX_ACTIVITIES = 200;
  const TOOL_NAME = /^[a-z0-9_.-]{1,64}$/i;
  const FIBER_BUSY_CAPTIONS = new Set([
    "thinking",
    "thinking about it",
    "reasoning",
    "working",
    "loading",
    "done",
    "called tool",
  ]);
  const FIBER_TIMER_CAPTION =
    /^(?:worked|thought|reasoned|thinking)\s+for\s+[\d.,]+\s*(?:s|m|h|sec|secs|seconds?|min|mins|minutes?|hours?)\b/;


  let fiberRows = new Map();

  let fiberTurns = new Map();

  let fiberScanToken = null;
  let fiberAsking = null;

  let fiberPresent = false;

  let fiberRepairAt = -Infinity;
  let fiberRepairing = null;











  const FIBER_SETTLE_MS = 90_000;
  let fiberSettleUntil = 0;

  let fiberSettled = null;




  const callsReported = new Map();

  const requestOwnersConfirmed = new Map();

  const requestOwnersPending = new Set();

  const requestOwnerRetryAt = new Map();


  const requestOwnerAttempts = new Map();

  const messagesReported = new Map();

  const userAuthoredTimesReported = new Map();

  const cap = (value, max) =>
    typeof value === "string" && value.length > 0 ? value.slice(0, max) : null;

  function fiberBusyCaption(label) {
    const plain = String(label || "")
      .toLowerCase()
      .replace(/[.…\s]+$/, "")
      .trim();
    return FIBER_BUSY_CAPTIONS.has(plain) || FIBER_TIMER_CAPTION.test(plain);
  }


  function readDescriptor(raw) {
    if (!raw || typeof raw !== "object" || raw.v !== FIBER_VERSION) return null;
    const index = raw.index;
    if (!Number.isInteger(index) || index < 0 || index >= FIBER_MAX_ROWS)
      return null;



    const tool =
      typeof raw.tool === "string" && raw.tool.length > 0 ? raw.tool : null;
    if (tool !== null && !TOOL_NAME.test(tool)) return null;
    const hidden = Number.isInteger(raw.hidden)
      ? Math.max(0, Math.min(999, raw.hidden))
      : 0;
    const localCount = Number.isInteger(raw.localCount)
      ? Math.max(0, Math.min(999, raw.localCount))
      : null;
    return {
      index,
      tool,
      path: cap(raw.path, 200),
      app: cap(raw.app, 200),
      resource: cap(raw.resource, 200),
      messageId: cap(raw.messageId, 200),
      turnId: cap(raw.turnId, 200),
      conversationId: cap(raw.conversationId, 200),
      createTime:
        typeof raw.createTime === "number" && Number.isFinite(raw.createTime)
          ? raw.createTime
          : null,
      hidden,
      localCount,
      answered: raw.answered === true,
    };
  }
















  function readTurnCalls(raw) {
    if (!raw || typeof raw !== "object") return null;
    const index =
      Number.isInteger(raw.index) &&
      raw.index >= 0 &&
      raw.index < FIBER_MAX_TURNS
        ? raw.index
        : null;
    if (index === null) return null;
    const turnId = cap(raw.turnId, 200) || null;
    const calls = [];
    const seen = new Set();
    const duplicated = new Set();
    for (const entry of (Array.isArray(raw.calls) ? raw.calls : []).slice(
      0,
      FIBER_MAX_CALLS,
    )) {
      if (!entry || typeof entry !== "object") continue;
      const tool =
        typeof entry.tool === "string" && entry.tool.length > 0
          ? entry.tool
          : null;
      if (!tool || !TOOL_NAME.test(tool)) continue;
      const messageId = cap(entry.messageId, 200);
      if (!messageId) continue;
      if (seen.has(messageId)) {
        duplicated.add(messageId);
        continue;
      }
      seen.add(messageId);
      calls.push({
        messageId,
        tool,
        order: Number.isInteger(entry.order)
          ? Math.max(0, Math.min(FIBER_MAX_CALLS, entry.order))
          : calls.length,
        answered: entry.answered === true,



        requestId: cap(entry.requestId, 100) || null,
        createTime:
          typeof entry.createTime === "number" && isFinite(entry.createTime)
            ? entry.createTime
            : null,
      });
    }
    const kept = calls.filter((call) => !duplicated.has(call.messageId));









    const requests = [];
    const requestSeen = new Set();
    for (const entry of (Array.isArray(raw.requests) ? raw.requests : []).slice(
      0,
      FIBER_MAX_CALLS,
    )) {
      if (!entry || typeof entry !== "object") continue;
      const requestId = cap(entry.requestId, 100);
      if (!requestId || requestSeen.has(requestId)) continue;
      requestSeen.add(requestId);
      requests.push({
        requestId,
        messageId: cap(entry.messageId, 200) || null,
        createTime:
          typeof entry.createTime === "number" && isFinite(entry.createTime)
            ? entry.createTime
            : null,
      });
    }

    const messages = [];
    const messageIndex = new Map();
    const conflictingMessages = new Set();
    for (const entry of (Array.isArray(raw.messages) ? raw.messages : []).slice(
      0,
      FIBER_MAX_MESSAGES,
    )) {
      if (!entry || typeof entry !== "object") continue;
      const messageId = cap(entry.messageId, 200);
      if (!messageId) continue;
      const rawText =
        typeof entry.rawText === "string"
          ? entry.rawText.slice(0, 256_000)
          : "";
      const renderedHtml =
        typeof entry.renderedHtml === "string"
          ? entry.renderedHtml.slice(0, 120_000)
          : "";
      if (!rawText && !renderedHtml) continue;
      const message = {
        messageId,
        rawMessageId: cap(entry.rawMessageId, 200),
        role: entry.role === "user" ? "user" : "assistant",
        stable: entry.stable === true,
        order:
          Number.isInteger(entry.order) &&
          entry.order >= 0 &&
          entry.order < FIBER_MAX_MESSAGES * 4
            ? entry.order
            : null,
        createTime:
          typeof entry.createTime === "number" &&
          Number.isFinite(entry.createTime) &&
          entry.createTime > 0
            ? entry.createTime
            : null,
        rawText,
        renderedHtml,
        sectionIndex:
          Number.isInteger(entry.sectionIndex) &&
          entry.sectionIndex >= 0 &&
          entry.sectionIndex < 64
            ? entry.sectionIndex
            : null,
      };
      const priorAt = messageIndex.get(messageId);
      if (priorAt === undefined) {
        messageIndex.set(messageId, messages.length);
        messages.push(message);
        continue;
      }
      const prior = messages[priorAt];
      if (prior.rawText === rawText && prior.renderedHtml === renderedHtml) {
        if (message.stable) prior.stable = true;
        continue;
      }




      conflictingMessages.add(messageId);
    }
    const keptMessages = messages.filter(
      (message) => !conflictingMessages.has(message.messageId),
    );

    const activities = [];
    const activityIndex = new Map();
    const conflictingActivities = new Set();
    for (const entry of (Array.isArray(raw.activities)
      ? raw.activities
      : []
    ).slice(0, FIBER_MAX_ACTIVITIES)) {
      if (!entry || typeof entry !== "object") continue;
      const messageId = cap(entry.messageId, 200);
      const label = cap(entry.label, 300);
      if (!messageId || !label || fiberBusyCaption(label)) continue;
      const priorAt = activityIndex.get(messageId);
      if (priorAt === undefined) {
        activityIndex.set(messageId, activities.length);
        activities.push({
          messageId,
          label,
          order:
            Number.isInteger(entry.order) &&
            entry.order >= 0 &&
            entry.order < FIBER_MAX_MESSAGES * 4
              ? entry.order
              : null,
        });
        continue;
      }
      if (activities[priorAt].label !== label)
        conflictingActivities.add(messageId);
    }
    const keptActivities = activities.filter(
      (activity) => !conflictingActivities.has(activity.messageId),
    );
    if (
      kept.length === 0 &&
      requests.length === 0 &&
      keptMessages.length === 0 &&
      keptActivities.length === 0
    ) {
      return null;
    }
    return {
      index,
      turnId,
      conversationId: cap(raw.conversationId, 200),
      conversationConflict: raw.conversationConflict === true,
      endMessageId: cap(raw.endMessageId, 200),
      calls: kept,
      requests,
      messages: keptMessages,
      activities: keptActivities,
    };
  }








  function askFiber() {
    if (fiberAsking) return fiberAsking;
    const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    fiberAsking = new Promise((resolve) => {
      let done = false;
      const finish = (rows) => {
        if (done) return;
        done = true;
        window.removeEventListener("message", onMessage);
        fiberAsking = null;
        resolve(rows);
      };
      const onMessage = (event) => {
        if (event.source !== window) return;
        const data = event.data;
        if (!data || typeof data !== "object") return;
        if (
          data.source !== FIBER_REPLY ||
          data.nonce !== nonce ||
          data.v !== FIBER_VERSION
        )
          return;



        if (data.scanToken !== nonce) return;
        if (data.scanOk !== true) return finish(null);
        const turns = [];
        if (Array.isArray(data.turns)) {
          for (const raw of data.turns.slice(0, FIBER_MAX_TURNS)) {
            const turn = readTurnCalls(raw);
            if (turn) turns.push(turn);
          }
        }
        if (!Array.isArray(data.rows))
          return finish({ rows: new Map(), turns, scanToken: data.scanToken });
        const rows = new Map();
        for (const raw of data.rows.slice(0, FIBER_MAX_ROWS)) {
          const row = readDescriptor(raw);

          if (!row) continue;
          if (rows.has(row.index)) rows.set(row.index, null);
          else rows.set(row.index, row);
        }
        for (const [index, row] of rows) if (row === null) rows.delete(index);
        finish({ rows, turns, scanToken: data.scanToken });
      };
      window.addEventListener("message", onMessage);
      setTimeout(() => finish(null), FIBER_TIMEOUT_MS);
      try {
        window.postMessage({ source: FIBER_ASK, nonce }, location.origin);
      } catch {
        finish(null);
      }
    });
    return fiberAsking;
  }

























  function settledTurnOwner(turn) {
    const requests = new Set();
    for (const call of (turn && turn.calls) || [])
      if (call && call.requestId) requests.add(call.requestId);
    if (requests.size !== 1) return null;
    const requestId = requests.values().next().value;
    return streamRequestTurnOwners.get(requestId) || null;
  }



















  function backOffRequestOwner(key) {
    const attempts = (requestOwnerAttempts.get(key) || 0) + 1;
    requestOwnerAttempts.set(key, attempts);
    requestOwnerRetryAt.set(key, Date.now() + Math.min(2000 * attempts, 60000));
  }




















  function stampedFiberTurn(pageTurn, turns, scanToken) {
    if (!pageTurn || !Array.isArray(turns) || turns.length === 0 || !scanToken)
      return null;
    const nodes = pageTurn.nodes || (pageTurn.node ? [pageTurn.node] : []);
    if (nodes.length === 0) return null;
    const byIndex = new Map();
    for (const turn of turns) {
      if (!turn || !Number.isInteger(turn.index)) continue;
      if (byIndex.has(turn.index)) byIndex.set(turn.index, null);
      else byIndex.set(turn.index, turn);
    }
    let found = null;
    for (const node of nodes) {
      if (!node || !node.getAttribute) continue;
      const stamp = node.getAttribute("data-clf-fiber-turn");
      if (stamp === null || stamp === "") continue;
      const split = stamp.lastIndexOf(":");
      if (split <= 0 || stamp.slice(0, split) !== scanToken) continue;
      const rawIndex = stamp.slice(split + 1);
      if (!/^\d+$/.test(rawIndex)) continue;
      const index = Number(rawIndex);
      if (!Number.isInteger(index) || index < 0) continue;
      const descriptor = byIndex.get(index) || null;
      if (!descriptor) continue;
      if (found && found !== descriptor) return null;
      found = descriptor;
    }
    return found;
  }

  async function confirmLiveRequestOwners(calls, ownerConversation) {
    if (!Array.isArray(calls) || calls.length === 0 || !ownerConversation)
      return;
    const byRequest = new Map();
    for (const call of calls) {
      if (!call || !call.requestId || byRequest.has(call.requestId)) continue;
      if (requestOwnersConfirmed.get(call.requestId) === ownerConversation)
        continue;
      const key = `${ownerConversation}\u0000${call.requestId}`;
      if (
        requestOwnersPending.has(key) ||
        (requestOwnerRetryAt.get(key) || 0) > Date.now()
      )
        continue;
      byRequest.set(call.requestId, call);
      requestOwnersPending.add(key);
    }
    const batch = [...byRequest.values()];
    if (batch.length === 0) return;
    try {
      const reply = await ask({
        type: "correlate",
        conversationId: ownerConversation,
        calls: batch,
      });
      const data =
        reply &&
        reply.ok === true &&
        reply.data &&
        typeof reply.data === "object"
          ? reply.data
          : null;
      const confirmed = new Set(
        data && Array.isArray(data.confirmed) ? data.confirmed : [],
      );
      for (const call of batch) {
        const key = `${ownerConversation}\u0000${call.requestId}`;




        if (
          !data ||
          data.conversationId !== ownerConversation ||
          !confirmed.has(call.requestId)
        ) {
          backOffRequestOwner(key);
          continue;
        }
        requestOwnerRetryAt.delete(key);
        requestOwnerAttempts.delete(key);
        requestOwnersConfirmed.set(call.requestId, ownerConversation);


        traceStage(call.requestId, "sent");
        traceStage(call.requestId, "app", "request_id");
      }
    } catch {
      for (const call of batch)
        backOffRequestOwner(`${ownerConversation}\u0000${call.requestId}`);
    } finally {
      for (const call of batch)
        requestOwnersPending.delete(
          `${ownerConversation}\u0000${call.requestId}`,
        );
    }
  }
  async function refreshFiber(settled = null) {





    const routeConversation = CLF_DOM.conversationId();
    if (conversationId && routeConversation !== conversationId) return;



    const askedEpoch = epoch;
    const askedConversation = conversationId;
    let answer = await askFiber();
    if (answer === null) {





      const now = Date.now();
      if (!fiberRepairing && now - fiberRepairAt >= 5000) {
        fiberRepairAt = now;
        fiberRepairing = ask({ type: "repair_fiber" }).finally(() => {
          fiberRepairing = null;
        });
      }
      const repair = fiberRepairing ? await fiberRepairing : null;
      if (repair && repair.ok === true) answer = await askFiber();
      if (answer === null) {




        if (
          repair &&
          (repair.ok === true || repair.error !== "unknown_message")
        ) {
          fiberPresent = false;
          fiberRows = new Map();
          fiberTurns = new Map();
          fiberScanToken = null;
        }
        return;
      }
    }
    if (epoch !== askedEpoch || conversationId !== askedConversation) return;



    if (askedConversation && CLF_DOM.conversationId() !== askedConversation)
      return;
    const concreteConversation = (value) =>
      typeof value === "string" &&
      /^(?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64}$/i.test(value)
        ? value
        : null;









    const ownedPageNode = generating
      ? generationTurn()
      : settled?.pageTurn || null;
    const ownedPageTurnId = generating
      ? ownedPageNode?.id || null
      : settled?.pageTurnId || null;
    let ownedPageTurn = stampedFiberTurn(
      ownedPageNode,
      answer.turns,
      answer.scanToken,
    );
    if (!ownedPageTurn && ownedPageTurnId) {
      for (let index = answer.turns.length - 1; index >= 0; index--) {
        if (answer.turns[index].turnId === ownedPageTurnId) {
          ownedPageTurn = answer.turns[index];
          break;
        }
      }
    }





    let requestOwnerTurn = ownedPageTurn;
    if (!requestOwnerTurn && generationUserNode && (generating || settled)) {
      const userTurn = turnForNode(generationUserNode);
      const userDescriptor = stampedFiberTurn(
        userTurn,
        answer.turns,
        answer.scanToken,
      );
      const userConversation = userDescriptor
        ? concreteConversation(userDescriptor.conversationId)
        : null;
      if (
        userDescriptor &&
        !userConversation &&
        userDescriptor.conversationConflict !== true
      ) {
        requestOwnerTurn = userDescriptor;
      }
    }
    if (!requestOwnerTurn && generating) {
      const visibleResponse = currentAssistantTurn();
      const visibleDescriptor = stampedFiberTurn(
        visibleResponse,
        answer.turns,
        answer.scanToken,
      );
      const visibleConversation = visibleDescriptor
        ? concreteConversation(visibleDescriptor.conversationId)
        : null;
      if (
        visibleDescriptor &&
        !visibleConversation &&
        visibleDescriptor.conversationConflict !== true
      ) {
        requestOwnerTurn = visibleDescriptor;
      }
    }
    if (askedConversation) {

















      answer = {
        scanToken: answer.scanToken,
        turns: answer.turns.filter((turn) => {
          if (turn?.conversationConflict === true && turn !== ownedPageTurn)
            return false;
          const pageConversation = concreteConversation(turn.conversationId);
          return (
            !pageConversation ||
            pageConversation === askedConversation ||
            turn === ownedPageTurn
          );
        }),
        rows: new Map(
          [...answer.rows].filter(([, row]) => {
            const pageConversation = concreteConversation(row.conversationId);
            return !pageConversation || pageConversation === askedConversation;
          }),
        ),
      };
    }





    const acceptedCalls = answer.turns.flatMap((turn) => turn.calls || []);
    observed.calls = acceptedCalls.length;
    for (const call of acceptedCalls) {
      if (!call.requestId) continue;
      observed.requestId = call.requestId;
      traceStage(call.requestId, "read");
      traceStage(call.requestId, "tool", call.tool);
    }
    fiberPresent = true;
    fiberRows = answer.rows;
    fiberScanToken = answer.scanToken;
    fiberTurns = new Map();
    for (const turn of answer.turns) {
      if (fiberTurns.has(turn.index)) fiberTurns.set(turn.index, null);
      else fiberTurns.set(turn.index, turn);
    }
    for (const [index, value] of fiberTurns)
      if (value === null) fiberTurns.delete(index);






    const activeLocalTurnId = generating
      ? turnId
      : settled?.localTurnId || null;
    const activeTurnIndex =
      ownedPageTurn && activeLocalTurnId
        ? answer.turns.indexOf(ownedPageTurn)
        : -1;
    if (askedConversation) {




















      const ownerCalls = [];
      const ownerSeen = new Set();
      for (const source of ["calls", "requests"]) {
        for (const turn of answer.turns) {
          const pageConversation = concreteConversation(turn.conversationId);
          if (
            turn !== requestOwnerTurn &&
            pageConversation !== askedConversation
          )
            continue;
          for (const call of turn[source] || []) {
            if (!call || !call.requestId || ownerSeen.has(call.requestId))
              continue;
            ownerSeen.add(call.requestId);
            ownerCalls.push(call);
          }
        }
      }
      const ownerConfirmation = confirmLiveRequestOwners(
        ownerCalls,
        askedConversation,
      );







      const ownedPageConversation = ownedPageTurn
        ? concreteConversation(ownedPageTurn.conversationId)
        : null;
      if (
        ownedPageTurn &&
        ownedPageConversation &&
        ownedPageConversation !== askedConversation
      ) {
        await ownerConfirmation;


        if (epoch !== askedEpoch || conversationId !== askedConversation)
          return;
        if (CLF_DOM.conversationId() !== askedConversation) return;
      }
    }





    if (!generating && settled?.terminalProbe && ownedPageTurn) {
      if (ownedPageTurn.endMessageId !== settled.terminalProbe) {
        fiberTerminalMessageId = null;
      }
    }
    for (let index = 0; index < answer.turns.length; index++) {
      const turn = answer.turns[index];
      const pageConversation = concreteConversation(turn.conversationId);
      const provisionalOwnedTurn = Boolean(
        turn === ownedPageTurn &&
        askedConversation &&
        pageConversation &&
        pageConversation !== askedConversation,
      );
      const fresh = turn.calls.filter((call) => {




        if (
          provisionalOwnedTurn &&
          (!call.requestId ||
            requestOwnersConfirmed.get(call.requestId) !== askedConversation)
        )
          return false;
        const owner = index === activeTurnIndex ? activeLocalTurnId || "" : "";
        const signature = `${call.tool}\u0000${call.requestId || ""}\u0000${call.answered ? "1" : "0"}\u0000${owner}`;
        if (callsReported.get(call.messageId) === signature) return false;
        callsReported.set(call.messageId, signature);
        return true;
      });
      if (fresh.length > 0) {
        if (generating && index === activeTurnIndex) lastChangeAt = Date.now();
        emit({
          kind: "tool_evidence",
          ...(index === activeTurnIndex ? { turnId: activeLocalTurnId } : {}),
          ...(turn.conversationId &&
          !(
            turn === ownedPageTurn &&
            askedConversation &&
            concreteConversation(turn.conversationId) &&
            concreteConversation(turn.conversationId) !== askedConversation
          )
            ? { fiberConversationId: turn.conversationId }
            : {}),
          calls: fresh,
        });
      }
    }




    if (fiberSettleUntil > Date.now()) {
      const awaitingRequestId = answer.turns.some((turn) =>
        (turn.calls || []).some((call) => !call.requestId),
      );
      const awaitingOwner = answer.turns.some((turn) =>
        (turn.calls || []).some(
          (call) =>
            call &&
            call.requestId &&
            (!askedConversation ||
              requestOwnersConfirmed.get(call.requestId) !== askedConversation),
        ),
      );
      if (!awaitingRequestId && !awaitingOwner) fiberSettleUntil = 0;
    }



















    const settledOwners = new Map();
    const ownerClaims = new Map();
    if (activeTurnIndex >= 0 && activeLocalTurnId)
      ownerClaims.set(activeLocalTurnId, 1);
    for (let index = 0; index < answer.turns.length; index++) {
      if (index === activeTurnIndex) continue;
      const owner = settledTurnOwner(answer.turns[index]);
      if (!owner) continue;
      settledOwners.set(answer.turns[index], owner);
      ownerClaims.set(owner, (ownerClaims.get(owner) || 0) + 1);
    }
    for (const [turn, owner] of settledOwners) {
      if ((ownerClaims.get(owner) || 0) > 1) settledOwners.delete(turn);
    }
    for (let index = 0; index < answer.turns.length; index++) {
      const turn = answer.turns[index];


      const localOwner =
        index === activeTurnIndex
          ? activeLocalTurnId
          : settledOwners.get(turn) || null;
      const items = [];
      let serial = 0;
      for (const message of turn.messages || []) {
        items.push({
          type: "message",
          value: message,
          order: Number.isInteger(message.order)
            ? message.order
            : FIBER_MAX_MESSAGES + serial,
          serial: serial++,
        });
      }
      for (const activity of turn.activities || []) {
        items.push({
          type: "activity",
          value: activity,
          order: Number.isInteger(activity.order)
            ? activity.order
            : FIBER_MAX_MESSAGES * 2 + serial,
          serial: serial++,
        });
      }
      items.sort(
        (left, right) => left.order - right.order || left.serial - right.serial,
      );

      for (const item of items) {
        if (item.type === "activity") {
          const activity = item.value;
          const owner = localOwner || "";
          const signature = `${activity.label}\u0000${owner}`;
          if (pageToolsReported.get(activity.messageId) === signature) continue;
          pageToolsReported.set(activity.messageId, signature);
          if (generating && index === activeTurnIndex)
            lastChangeAt = Date.now();
          emit({
            kind: "page_tool",
            text: activity.label,
            messageId: activity.messageId,
            turnId: localOwner || undefined,
          });
          continue;
        }

        const message = item.value;
        if (message.role === "user") {
          const key = occurrenceKey(message.messageId, message.rawText);
          if (message.createTime) {
            if (userAuthoredTimesReported.get(key) === message.createTime)
              continue;
            userAuthoredTimesReported.set(key, message.createTime);
            markSeen(key);
          } else {
            if (seenMessages.has(key)) continue;
            markSeen(key);
          }
          emit({
            kind: "user_message",
            messageId: message.messageId,
            text: message.rawText,
            ...(message.createTime
              ? { time: message.createTime, authoredTime: true }
              : {}),
          });
          continue;
        }





        const corroboratedTerminal =
          !turn.endMessageId &&
          turn === ownedPageTurn &&
          settled?.terminalMessageId
            ? settled.terminalMessageId
            : null;
        const terminalMessageId = turn.endMessageId || corroboratedTerminal;
        const exactTerminal = Boolean(
          terminalMessageId &&
          (message.rawMessageId === terminalMessageId ||
            message.messageId === terminalMessageId),
        );
        const state = terminalMessageId
          ? exactTerminal
            ? "final"
            : "streaming"
          : "streaming";











        const owner = localOwner || "";
        const signature =
          `${state}\u0000${message.rawText}\u0000${message.renderedHtml}\u0000${owner}` +
          `\u0000${message.createTime || ""}`;
        if (messagesReported.get(message.messageId) === signature) continue;
        messagesReported.set(message.messageId, signature);
        if (state === "streaming") lastChangeAt = Date.now();
        const liveAssistant =
          Boolean(localOwner) ||
          (generating &&
            (index === activeTurnIndex ||
              (activeTurnIndex < 0 && index === answer.turns.length - 1)));
        emit({
          kind: "assistant_message",
          messageId: message.messageId,
          turnId: localOwner || undefined,
          text: message.rawText,
          renderedHtml: message.renderedHtml,





          ...(!liveAssistant && message.createTime
            ? { time: message.createTime, authoredTime: true }
            : {}),
          state,
          final: state === "final",
        });
      }
    }




    if (
      generating &&
      activeTurnIndex >= 0 &&
      activeLocalTurnId === turnId &&
      Boolean(answer.turns[activeTurnIndex]?.endMessageId)
    ) {
      fiberTerminalMessageId = answer.turns[activeTurnIndex].endMessageId;
      const ended = generationTurn();
      if (ended) {
        const local = endOutcome(ended);
        finishGeneration(
          ended,
          local.outcome === "unknown" ? { outcome: "completed" } : local,
          false,
        );
      }
    }
    if (callsReported.size > 4000) callsReported.clear();
    if (messagesReported.size > 4000) messagesReported.clear();
    if (pageToolsReported.size > 4000) pageToolsReported.clear();
    if (userAuthoredTimesReported.size > 4000)
      userAuthoredTimesReported.clear();
  }


  function fiberFor(block) {
    if (!fiberPresent) return null;
    const ref = CLF_DOM.fiberRef(block);
    if (!ref || ref.scanToken !== fiberScanToken) return null;
    return fiberRows.get(ref.index) || null;
  }







  function fiberTurnFor(turn) {
    if (!fiberPresent || !turn) return null;
    const nodes = turn.nodes || (turn.node ? [turn.node] : []);
    let found = null;
    for (const node of nodes) {
      const descriptor = fiberTurnForNode(node);
      if (!descriptor) continue;
      if (found && found !== descriptor) return null;
      found = descriptor;
    }
    return found;
  }


  function fiberTurnForNode(node) {
    if (!fiberPresent || !node || !node.getAttribute) return null;
    const stamp = node.getAttribute("data-clf-fiber-turn");
    if (stamp === null || stamp === "") return null;
    const split = stamp.lastIndexOf(":");
    if (split <= 0 || stamp.slice(0, split) !== fiberScanToken) return null;
    const rawIndex = stamp.slice(split + 1);
    if (!/^\d+$/.test(rawIndex)) return null;
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0) return null;
    return fiberTurns.get(index) || null;
  }









































































  function recordedCallsFor(turn, byTurn, byRequest, spent) {
    const own = (turn.id && byTurn.get(turn.id)) || [];
    if (own.length > 0) return own;
    const descriptor = fiberTurnFor(turn);
    if (!descriptor) return [];
    const requestIds = new Set();
    for (const call of descriptor.calls || [])
      if (call && call.requestId) requestIds.add(call.requestId);
    if (requestIds.size !== 1) return [];
    const requestId = requestIds.values().next().value;
    if (spent.has(requestId)) return [];
    const recorded = byRequest.get(requestId) || [];
    if (recorded.length === 0) return [];
    spent.add(requestId);


    return [...recorded].sort((a, b) => a.seq - b.seq);
  }

  function planLabels(blocks, calls) {

    const hiddenOf = (block) => {
      const raw = block && block.hidden;
      return Number.isInteger(raw) && raw > 0 ? Math.min(raw, 999) : 0;
    };

    const group = (run) => [run[run.length - 1], run.slice(0, -1)];







    const contradicts = (block, call) =>
      Boolean(
        block && block.tool && call && call.tool && block.tool !== call.tool,
      );

    const order = new Map();
    calls.forEach((call, at) => order.set(call.callId, at));

    const plan = [];
    const consumed = new Set();
    const free = [];
    blocks.forEach((block, index) => {
      if (!block.callId) {
        free.push(index);
        return;
      }
      const at = order.get(block.callId);


      if (at === undefined) return;
      if (contradicts(block, calls[at])) {





        plan.push([index, null, []]);
        free.push(index);
        return;
      }
      const from = Math.max(0, at - hiddenOf(block));
      for (let position = from; position <= at; position++)
        consumed.add(position);
      plan.push([index, calls[at], calls.slice(from, at)]);
    });

    const pending = calls.filter((_call, at) => !consumed.has(at));
    if (pending.length === 0 || free.length === 0) return plan;

    const spans = free.map((index) => 1 + hiddenOf(blocks[index]));
    if (spans.reduce((total, span) => total + span, 0) === pending.length) {
      let at = 0;
      const runs = free.map((_index, which) => {
        const run = pending.slice(at, at + spans[which]);
        at += spans[which];
        return run;
      });




      if (
        !free.some((index, which) =>
          contradicts(blocks[index], group(runs[which])[0]),
        )
      ) {
        free.forEach((index, which) =>
          plan.push([index, ...group(runs[which])]),
        );
        return plan;
      }
    }

    const groups = new Map();
    for (const index of free) {
      const key = blocks[index].original;
      groups.set(key, (groups.get(key) || []).concat(index));
    }
    const sorted = [...groups.values()].sort((a, b) => b.length - a.length);
    const generic = sorted[0];
    if (!generic || (sorted.length > 1 && sorted[1].length === generic.length))
      return plan;
    let at = 0;
    for (const index of generic) {








      if (hiddenOf(blocks[index]) > 0) break;
      if (at >= pending.length) break;



      if (contradicts(blocks[index], pending[at])) break;
      plan.push([index, pending[at], []]);
      at += 1;
    }
    return plan;
  }


  function originalLabel(block) {
    if (block.dataset.clfOriginal) return block.dataset.clfOriginal;
    const label = CLF_DOM.toolLabel(block);
    return label ? (label.textContent || "").replace(/\s+/g, " ").trim() : "";
  }






  function applyLabel(block, entry, hidden) {
    const label = CLF_DOM.toolLabel(block);
    if (!label) return;
    const folded = Array.isArray(hidden) ? hidden : [];
    const metric = block.querySelector(".clf-metric");
    const detail = block.querySelector(".clf-tool-detail");
    const icon = block.querySelector(".clf-tool-icon");
    const more = block.querySelector(".clf-folded");
    const when = block.querySelector(".clf-when");
    const who = block.querySelector(".clf-agent");
    const wantedDetail = entry.summary.detail || "";
    const wantedMore = folded.length > 0 ? `+${folded.length}` : "";
    const wantedWhen = SHOW_TIMES ? clockText(entry.time) : "";
    const wantedWho = agentText(entry);
    const wantedMetric = displayMetric(entry.summary);
    const metricOk =
      Boolean(wantedMetric) === Boolean(metric) &&
      (!wantedMetric || metric.textContent === wantedMetric);
    const detailOk =
      Boolean(wantedDetail) === Boolean(detail) &&
      (!wantedDetail || detail.textContent === wantedDetail);
    const moreOk =
      Boolean(wantedMore) === Boolean(more) &&
      (!wantedMore || more.textContent === wantedMore);
    const whenOk =
      Boolean(wantedWhen) === Boolean(when) &&
      (!wantedWhen || when.textContent === wantedWhen);
    const whoOk =
      Boolean(wantedWho) === Boolean(who) &&
      (!wantedWho || who.textContent === wantedWho);
    const iconOk =
      icon && icon.dataset.clfIcon === toolIconKey(entry.summary.kind);
    if (
      block.dataset.clfCall === entry.callId &&
      label.textContent === entry.summary.title &&
      metricOk &&
      detailOk &&
      moreOk &&
      whenOk &&
      whoOk &&
      iconOk
    )
      return;

    if (!block.dataset.clfOriginal)
      block.dataset.clfOriginal = label.textContent || "";
    block.dataset.clfCall = entry.callId;
    block.dataset.clfKind = entry.summary.kind || "other";


    block.dataset.clfOutcome = entry.outcome || "ok";
    label.textContent = entry.summary.title;
    label.classList.add("clf-tool-title");
    label.setAttribute(
      "data-clf-tip",
      `${entry.tool} — ${entry.outcome}${entry.durationMs ? ` in ${Math.round(entry.durationMs)} ms` : ""}` +
        `\nOriginally: ${block.dataset.clfOriginal}`,
    );
    block.classList.remove("clf-good", "clf-bad", "clf-warn", "clf-neutral");
    block.classList.add("clf-tool", `clf-${entry.summary.tone}`);

    const glyphNode = icon || document.createElement("span");
    glyphNode.className = "clf-tool-icon";
    glyphNode.setAttribute("aria-hidden", "true");
    setToolIcon(glyphNode, entry.summary.kind);
    if (!icon && label.parentElement)
      label.parentElement.insertBefore(glyphNode, label);





    let whoNode = who;
    if (wantedWho) {
      whoNode = whoNode || document.createElement("span");
      whoNode.className = "clf-agent";
      whoNode.textContent = wantedWho;
      whoNode.setAttribute(
        "data-clf-tip",
        `Run by ${wantedWho}, not by the chat you are reading.`,
      );
      block.dataset.clfAgent = wantedWho;
      if (!who) label.insertAdjacentElement("beforebegin", whoNode);
    } else if (whoNode) {
      whoNode.remove();
      whoNode = null;
      delete block.dataset.clfAgent;
    }

    let detailNode = detail;
    if (wantedDetail) {
      detailNode = detailNode || document.createElement("span");
      detailNode.className = "clf-tool-detail";
      detailNode.textContent = wantedDetail;
      if (!detail) label.insertAdjacentElement("afterend", detailNode);
    } else if (detailNode) {
      detailNode.remove();
      detailNode = null;
    }

    let metricNode = metric;
    if (wantedMetric) {
      metricNode = metricNode || document.createElement("span");
      metricNode.className = "clf-metric";
      metricNode.textContent = wantedMetric;
      if (!metric)
        (detailNode || label).insertAdjacentElement("afterend", metricNode);
    } else if (metricNode) {
      metricNode.remove();
      metricNode = null;
    }




    let whenNode = when;
    if (wantedWhen) {
      whenNode = whenNode || document.createElement("span");
      whenNode.className = "clf-when";
      whenNode.textContent = wantedWhen;
      whenNode.setAttribute(
        "data-clf-tip",
        new Date(entry.time).toLocaleString(),
      );
      if (!when)
        (metricNode || detailNode || label).insertAdjacentElement(
          "afterend",
          whenNode,
        );
    } else if (whenNode) {
      whenNode.remove();
      whenNode = null;
    }




    setFolded(
      block,
      whenNode || metricNode || detailNode || label,
      folded,
      wantedMore,
    );
  }








  function agentText(entry) {
    const value = typeof entry.agent === "string" ? entry.agent.trim() : "";
    return value.length > 0 && value.length <= 40 ? value : "";
  }


  function clockText(time) {
    if (!Number.isFinite(time) || time <= 0) return "";
    try {
      return new Date(time).toLocaleTimeString();
    } catch {
      return "";
    }
  }














  function setFolded(block, anchor, folded, text) {
    const chip = block.querySelector(".clf-folded");
    const list = block.querySelector(".clf-fold-list");
    if (folded.length === 0) {
      if (chip) chip.remove();
      if (list) list.remove();
      return;
    }

    const open = chip ? chip.getAttribute("aria-expanded") === "true" : false;
    const node = chip || document.createElement("span");
    node.className = "clf-folded";
    node.textContent = text;
    node.setAttribute(
      "data-clf-tip",
      `${folded.length} earlier call${folded.length === 1 ? "" : "s"} folded into this row by ChatGPT. Show them.`,
    );
    if (!chip) {



      node.setAttribute("role", "button");
      node.setAttribute("tabindex", "0");
      node.setAttribute("aria-expanded", "false");
      const toggle = (event) => {
        event.preventDefault();
        event.stopPropagation();
        const showing = node.getAttribute("aria-expanded") === "true";
        node.setAttribute("aria-expanded", showing ? "false" : "true");
        const body = block.querySelector(".clf-fold-list");
        if (body) body.hidden = showing;
      };
      node.addEventListener("click", toggle);
      node.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") toggle(event);
      });
      anchor.insertAdjacentElement("afterend", node);
    }

    const body = list || document.createElement("div");
    body.className = "clf-fold-list";
    body.hidden = !open;
    body.replaceChildren(...folded.map((call) => foldedRow(call)));
    if (!list) {


      const header = block.querySelector("button");
      if (header && header.parentElement)
        header.insertAdjacentElement("afterend", body);
      else block.append(body);
    }
  }


  function foldedRow(call) {
    const line = document.createElement("div");
    line.className = `clf-row clf-${call.summary.tone}`;
    const icon = document.createElement("span");
    icon.className = "clf-row-icon";
    icon.setAttribute("aria-hidden", "true");
    setToolIcon(icon, call.summary.kind);
    const label = document.createElement("span");
    label.className = "clf-label";
    label.textContent = labelText(call);
    if (SHOW_TIMES) {
      const time = document.createElement("span");
      time.className = "clf-time";
      time.textContent = clockText(call.time);
      line.append(time);
    }
    line.append(icon);


    const who = agentText(call);
    if (who) {
      const tag = document.createElement("span");
      tag.className = "clf-agent";
      tag.textContent = who;
      line.append(tag);
    }
    line.append(label);
    const wantedMetric = displayMetric(call.summary);
    if (wantedMetric) {
      const metric = document.createElement("span");
      metric.className = "clf-metric";
      metric.textContent = wantedMetric;
      line.append(metric);
    }
    return line;
  }
















  function applyPageLabel(block, seen) {
    if (!seen || !seen.tool) return;
    const label = CLF_DOM.toolLabel(block);
    if (!label) return;
    if (block.dataset.clfPage === seen.tool) return;
    if (!block.dataset.clfOriginal)
      block.dataset.clfOriginal = label.textContent || "";
    block.dataset.clfPage = seen.tool;
    label.textContent = seen.tool;
    label.classList.add("clf-tool-title");
    label.title =
      `${seen.path || seen.tool}${seen.app ? ` — ${seen.app}` : ""}\n` +
      "Named from this chat’s own record. This app did not run the call, so it has no " +
      "result or duration here.\n" +
      `Originally: ${block.dataset.clfOriginal}`;
    block.classList.add("clf-tool", "clf-page");
  }













  function releaseLabel(block) {
    const label = CLF_DOM.toolLabel(block);
    if (label) {
      if (block.dataset.clfOriginal)
        label.textContent = block.dataset.clfOriginal;
      label.classList.remove("clf-tool-title");
      label.removeAttribute("title");
    }
    for (const selector of [
      ".clf-tool-icon",
      ".clf-agent",
      ".clf-tool-detail",
      ".clf-metric",
      ".clf-when",
      ".clf-folded",
      ".clf-fold-list",
    ]) {
      const node = block.querySelector(selector);
      if (node) node.remove();
    }
    block.classList.remove(
      "clf-tool",
      "clf-page",
      "clf-good",
      "clf-bad",
      "clf-warn",
      "clf-neutral",
    );
    delete block.dataset.clfCall;
    delete block.dataset.clfKind;
    delete block.dataset.clfOutcome;
    delete block.dataset.clfAgent;


    delete block.dataset.clfPage;
  }








  function unpaint() {
    for (const turn of CLF_DOM.turns()) {
      if (turn.role !== "assistant") continue;
      for (const block of CLF_DOM.toolBlocks(turn)) {
        if (!block.dataset.clfCall && !block.dataset.clfPage) continue;
        releaseLabel(block);
      }
    }
    painted = false;
  }

  function paint() {






    if (!(
      renderStreamAllowed() &&
      status.connected === true &&
      status.paired === true
    )) {
      if (painted) unpaint();
      return;
    }

    if (entries.length === 0 && !fiberPresent) return;
    const byTurn = new Map();
    const byRequest = new Map();
    for (const entry of entries) {



      if (entry.requestId) {
        const sharing = byRequest.get(entry.requestId) || [];
        sharing.push(entry);
        byRequest.set(entry.requestId, sharing);
      }


      if (!entry.turnId) continue;
      const list = byTurn.get(entry.turnId) || [];
      list.push(entry);
      byTurn.set(entry.turnId, list);
    }

    const spentRequests = new Set();
    for (const turn of CLF_DOM.turns()) {
      if (turn.role !== "assistant" || !turn.id) continue;
      const calls = recordedCallsFor(turn, byTurn, byRequest, spentRequests);
      const blocks = CLF_DOM.toolBlocks(turn);
      const named = new Set();
      if (blocks.length > 0 && calls.length > 0) {
        const shapes = blocks.map((block) => {
          const seen = fiberFor(block);
          return {
            callId: block.dataset.clfCall || null,
            original: originalLabel(block),



            hidden: seen ? seen.hidden : 0,



            tool: seen ? seen.tool : null,
          };
        });
        for (const [index, call, folded] of planLabels(shapes, calls)) {
          if (call === null) {
            releaseLabel(blocks[index]);
            continue;
          }
          applyLabel(blocks[index], call, folded);
          named.add(index);
          painted = true;
        }
      }


      blocks.forEach((block, index) => {
        if (named.has(index) || block.dataset.clfCall) return;
        applyPageLabel(block, fiberFor(block));
        if (block.dataset.clfPage) painted = true;
      });
    }
  }


  function trimEntries() {
    entries = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    if (entries.length <= 2000) return;
    const drop = entries.splice(0, entries.length - 2000);
    for (const entry of drop) bySeq.delete(entry.seq);
  }





















  function chronological(entries) {
    const position = (entry) =>
      Number.isFinite(Number(entry && entry.origin))
        ? Number(entry.origin)
        : entry.seq;
    const bySeq = [...entries].sort(
      (a, b) => position(a) - position(b) || a.seq - b.seq,
    );
    const anchors = new Map();
    const ends = new Map();
    for (const entry of bySeq) {
      if (
        entry.kind === "turn_start" &&
        entry.turnId &&
        !anchors.has(entry.turnId)
      ) {
        anchors.set(entry.turnId, position(entry));
      }
      if (entry.kind === "turn_end" && entry.turnId) {
        const anchor = anchors.get(entry.turnId);
        if (anchor !== undefined)
          ends.set(anchor, Math.max(ends.get(anchor) || 0, entry.time));
      }
    }




    const rank = (entry, ends) =>
      entry.kind === "turn_start"
        ? -1
        : entry.kind === "turn_end"
          ? 1
          : entry === ends
            ? 0.5
            : 0;
    const closing = (group) => {
      let found = null;
      for (const entry of group) {
        if (entry.kind !== "assistant_message") continue;
        if (entry.final !== true && entry.state !== "final") continue;
        if (!found || position(entry) > position(found)) found = entry;
      }
      return found;
    };
    const byTime = (a, b) => {
      const apart = a.time - b.time;
      return Number.isFinite(apart) && apart !== 0
        ? apart
        : position(a) - position(b) || a.seq - b.seq;
    };
    const groups = new Map();



    let activeAnchor;
    let pendingAnchor;
    let currentPosition;
    for (const entry of bySeq) {
      const entryPosition = position(entry);
      if (currentPosition === undefined || entryPosition !== currentPosition) {
        if (pendingAnchor !== undefined) activeAnchor = pendingAnchor;
        pendingAnchor = undefined;
        currentPosition = entryPosition;
      }
      let inferredAnchor;
      if (!entry.turnId && activeAnchor !== undefined) {
        const end = ends.get(activeAnchor);
        if (end === undefined || entry.time <= end)
          inferredAnchor = activeAnchor;
      }
      const anchor =
        (entry.turnId ? anchors.get(entry.turnId) : inferredAnchor) ??
        entryPosition;
      const held = groups.get(anchor);
      if (held) held.push(entry);
      else groups.set(anchor, [entry]);
      if (entry.kind === "turn_start" && entry.turnId)
        pendingAnchor = anchors.get(entry.turnId);
    }
    const out = [];
    for (const anchor of [...groups.keys()].sort((a, b) => a - b)) {
      const group = groups.get(anchor);
      const ends = closing(group);
      group.sort((a, b) => rank(a, ends) - rank(b, ends) || byTime(a, b));
      out.push(...group);
    }
    return out;
  }


  function trimStream() {
    const bySequence = [...streamBySeq.values()].sort((a, b) => a.seq - b.seq);
    if (bySequence.length > 4000) {
      for (const entry of bySequence.slice(0, bySequence.length - 4000))
        streamBySeq.delete(entry.seq);
    }
    streamEntries = chronological(bySequence.slice(-4000));



    streamRequestTurnOwners.clear();
    for (const entry of streamEntries) {
      if (
        !entry ||
        entry.kind !== "tool_call" ||
        !entry.requestId ||
        !entry.turnId
      )
        continue;
      if (!streamRequestTurnOwners.has(entry.requestId)) {
        streamRequestTurnOwners.set(entry.requestId, entry.turnId);
      } else if (
        streamRequestTurnOwners.get(entry.requestId) !== entry.turnId
      ) {
        streamRequestTurnOwners.set(entry.requestId, null);
      }
    }
  }














  function streamTurnGroups(entries) {
    const groups = [];
    const byTurn = new Map();
    const timedRequestTools = [];
    for (const entry of entries) {
      if (entry.kind === "turn_start") {
        const group = {
          id: entry.turnId || `seq:${entry.seq}`,
          entries: [entry],
          startedAt: Number(entry.time) || 0,
        };
        groups.push(group);
        if (entry.turnId) byTurn.set(entry.turnId, group);
        continue;
      }











      const owner = entry.turnId ? byTurn.get(entry.turnId) : null;
      if (owner) owner.entries.push(entry);
      else if (entry.kind === "tool_call" && entry.requestId)
        timedRequestTools.push(entry);
    }






    for (const entry of timedRequestTools) {
      const at = Number(entry.time);
      if (!Number.isFinite(at)) continue;
      let owner = null;
      for (const group of groups) {
        if (group.startedAt > at) break;
        owner = group;
      }
      if (owner) owner.entries.push(entry);
    }



    const closing = (entries) => {
      let found = null;
      for (const entry of entries) {
        if (entry.kind !== "assistant_message") continue;
        if (entry.final !== true && entry.state !== "final") continue;
        const at = Number.isFinite(Number(entry.origin))
          ? Number(entry.origin)
          : entry.seq;
        const held =
          found === null
            ? -Infinity
            : Number.isFinite(Number(found.origin))
              ? Number(found.origin)
              : found.seq;
        if (at > held) found = entry;
      }
      return found;
    };
    const rank = (entry, ends) =>
      entry.kind === "turn_start"
        ? -1
        : entry.kind === "turn_end"
          ? 1
          : entry === ends
            ? 0.5
            : 0;
    for (const group of groups) {
      const ends = closing(group.entries);
      group.entries.sort(
        (a, b) =>
          rank(a, ends) - rank(b, ends) ||
          (Number(a.time) || 0) - (Number(b.time) || 0) ||
          a.seq - b.seq,
      );
    }
    return groups;
  }


  function userAnchorForTurn(turn, sourceTurns) {
    const at = sourceTurns.indexOf(turn);
    if (at < 0) return null;
    for (let index = at - 1; index >= 0; index--) {
      const prior = sourceTurns[index];
      if (!prior || prior.role !== "user") continue;
      const ids = new Set();
      for (const message of CLF_DOM.messagesIn(prior)) {
        if (
          message &&
          message.role === "user" &&
          message.id &&





          userAnchorByMessage.has(message.id)
        ) {
          ids.add(message.id);
        }
      }



      if (ids.size !== 1) return null;
      return userAnchorByMessage.get(ids.values().next().value) || null;
    }
    return null;
  }
















  function anchoredRenderForTurn(
    turn,
    sourceTurns,
    groups,
    requiredGroup = null,
    requireRequest = false,
  ) {
    const anchor = userAnchorForTurn(turn, sourceTurns);
    if (!anchor || !Number.isFinite(Number(anchor.seq))) return null;
    const anchorSeq = Number(anchor.seq);
    let nextAnchorSeq = Infinity;
    for (const candidate of userAnchorByMessage.values()) {
      const seq = Number(candidate && candidate.seq);
      if (Number.isFinite(seq) && seq > anchorSeq && seq < nextAnchorSeq)
        nextAnchorSeq = seq;
    }
    const candidates = groups.filter((group) => {
      const start = (group.entries || []).find(
        (entry) => entry.kind === "turn_start",
      );
      const seq = Number(start && start.seq);
      if (!Number.isFinite(seq) || seq <= anchorSeq || seq >= nextAnchorSeq)
        return false;






      return (group.entries || []).some(
        (entry) => entry.kind !== "turn_start" && entry.kind !== "turn_end",
      );
    });
    if (candidates.length === 0) return null;

    let selected = candidates;
    if (candidates.length > 1 || requireRequest) {
      const descriptor = fiberTurnFor(turn);
      if (!descriptor) return null;
      const requestIds = new Set();
      for (const call of descriptor.calls || [])
        if (call && call.requestId) requestIds.add(call.requestId);
      if (requestIds.size !== 1) return null;
      const requestId = requestIds.values().next().value;
      selected = candidates.filter((group) =>
        (group.entries || []).some(
          (entry) =>
            entry.kind === "tool_call" && entry.requestId === requestId,
        ),
      );
      if (selected.length === 0) return null;
    }



    if (requiredGroup && !selected.includes(requiredGroup)) return null;

    const bySequence = new Map();
    for (const group of selected) {
      for (const entry of group.entries || []) bySequence.set(entry.seq, entry);
    }
    const recovered = chronological([...bySequence.values()]);
    if (recovered.length === 0) return null;
    return {
      group:
        selected.length === 1
          ? selected[0]
          : { id: `user:${anchor.messageId}`, entries: recovered },
      entries: recovered,
    };
  }


  function visibleStream(entries) {
    return entries;
  }


  function websiteKey(kind, value) {
    return value ? `${kind}\u0000${value}` : null;
  }

  function entryHasWebsiteKey(entry, key) {
    if (!entry || !key) return false;
    const split = key.indexOf("\u0000");
    const kind = key.slice(0, split);
    const value = key.slice(split + 1);
    if (kind === "message")
      return entry.kind === "assistant_message" && entry.messageId === value;
    if (kind === "activity")
      return entry.kind === "page_tool" && entry.messageId === value;
    return (
      kind === "request" &&
      entry.kind === "tool_call" &&
      entry.requestId === value
    );
  }


  function strongStreamIdentityKeys(entries) {
    const keys = new Set();
    for (const entry of entries || []) {
      const key =
        entry && entry.kind === "assistant_message"
          ? websiteKey("message", entry.messageId)
          : entry && entry.kind === "page_tool"
            ? websiteKey("activity", entry.messageId)
            : null;
      if (key) keys.add(key);
    }
    return keys;
  }











  function priorStreamRootCompatible(priorKey, rendered) {
    if (!priorKey) return false;
    const root = streamRootsByKey.get(priorKey) || null;
    if (!root || !root.isConnected) return false;
    const current = strongStreamIdentityKeys(rendered);
    if (current.size === 0) return true;
    let previous = [];
    try {
      const parsed = JSON.parse(root.dataset.clfStrongKeys || "[]");
      if (Array.isArray(parsed))
        previous = parsed.filter((value) => typeof value === "string");
    } catch {
      previous = [];
    }



    if (previous.length === 0) return false;
    return previous.some((key) => current.has(key));
  }










  function streamRenderIndex(entries, groups) {
    const byKey = new Map();
    const owners = new Map();
    const keysOf = (entry) => {
      const out = [];
      const message = websiteKey(
        "message",
        entry && entry.kind === "assistant_message" ? entry.messageId : null,
      );
      const activity = websiteKey(
        "activity",
        entry && entry.kind === "page_tool" ? entry.messageId : null,
      );
      const request = websiteKey(
        "request",
        entry && entry.kind === "tool_call" ? entry.requestId : null,
      );
      if (message) out.push(message);
      if (activity) out.push(activity);
      if (request) out.push(request);
      return out;
    };
    for (const entry of entries) {
      for (const key of keysOf(entry)) {
        const held = byKey.get(key);
        if (held) held.push(entry);
        else byKey.set(key, [entry]);
      }
    }
    for (const group of groups) {
      const seen = new Set();
      for (const entry of group.entries || []) {
        for (const key of keysOf(entry)) {
          if (seen.has(key)) continue;
          seen.add(key);
          const held = owners.get(key);
          if (held) held.push(group);
          else owners.set(key, [group]);
        }
      }
    }
    return { byKey, owners };
  }

















  function websiteRenderForTurn(turn, groups, localGroup = null, index = null) {
    const descriptor = fiberTurnFor(turn);



    if (!descriptor) return null;
    const lookup = index || streamRenderIndex(streamEntries, groups);







    const strongKeys = [];
    const requestKeys = new Set();
    for (const message of descriptor.messages || []) {
      const key = websiteKey("message", message && message.messageId);
      if (key) strongKeys.push(key);
    }
    for (const activity of descriptor.activities || []) {
      const key = websiteKey("activity", activity && activity.messageId);
      if (key) strongKeys.push(key);
    }
    for (const call of descriptor.calls || []) {
      const key = websiteKey("request", call && call.requestId);
      if (key) requestKeys.add(key);
    }


    if (requestKeys.size > 1) return null;
    if (strongKeys.length === 0 && requestKeys.size === 0) {
      return localGroup
        ? { group: localGroup, entries: localGroup.entries }
        : null;
    }

    const matched = new Map();
    let found = localGroup;
    for (const key of strongKeys) {
      const exact = lookup.byKey.get(key) || [];



      if (exact.length === 0) return null;
      for (const entry of exact) matched.set(entry.seq, entry);

      const owners = lookup.owners.get(key) || [];
      if (owners.length > 1) return null;
      if (owners.length === 1) {
        if (found && found !== owners[0]) return null;
        found = owners[0];
      }
    }








    const requestKey = requestKeys.values().next().value || null;
    if (requestKey && !found) {
      const exact = lookup.byKey.get(requestKey) || [];
      if (exact.length === 0) return null;
      const owners = lookup.owners.get(requestKey) || [];
      if (owners.length > 1) return null;
      if (owners.length === 1) found = owners[0];
      else for (const entry of exact) matched.set(entry.seq, entry);
    }



    if (!found) {
      const entries = streamEntries.filter((entry) => matched.has(entry.seq));
      return entries.length > 0 ? { group: null, entries } : null;
    }



    for (const entry of matched.values()) {
      if (entry.turnId && entry.turnId !== found.id) return null;
    }
    const selected = new Map();
    for (const entry of found.entries || []) selected.set(entry.seq, entry);
    for (const entry of matched.values()) selected.set(entry.seq, entry);



    const recovered = [...selected.values()].map((entry) =>
      entry.turnId ? entry : { ...entry, turnId: found.id },
    );
    return { group: found, entries: chronological(recovered) };
  }
















  function hasUnrepresentedFiberCall(turn, entries) {
    const descriptor = fiberTurnFor(turn);
    if (!descriptor) return false;
    for (const call of descriptor.calls || []) {
      const key = websiteKey("request", call && call.requestId);
      if (!key) return true;
      if (!(entries || []).some((entry) => entryHasWebsiteKey(entry, key)))
        return true;
    }
    return false;
  }

  function completeReplacementForTurn(turn, entries) {
    const descriptor = fiberTurnFor(turn);
    if (!descriptor) return false;
    const expected = [];
    let assistantModelMessages = 0;
    for (const message of descriptor.messages || []) {
      if (!message || message.role === "user") continue;
      assistantModelMessages += 1;
      const key = websiteKey("message", message.messageId);
      if (key) expected.push(key);
    }
    for (const activity of descriptor.activities || []) {
      const key = websiteKey("activity", activity && activity.messageId);
      if (key) expected.push(key);
    }
    for (const call of descriptor.calls || []) {


      const key = websiteKey("request", call && call.requestId);
      if (!key) return false;
      expected.push(key);
    }



    const nativeAssistant = CLF_DOM.messagesIn(turn).some(
      (message) => message && message.role === "assistant" && message.text,
    );
    if (nativeAssistant && assistantModelMessages === 0) return false;
    if (expected.length === 0) return false;
    for (const key of expected) {
      if (!(entries || []).some((entry) => entryHasWebsiteKey(entry, key)))
        return false;
    }
    return true;
  }

  const RENDERED_TAGS = new Set([
    "A",
    "BLOCKQUOTE",
    "BR",
    "CODE",
    "DEL",
    "DIV",
    "EM",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "HR",
    "KBD",
    "LI",
    "MARK",
    "OL",
    "P",
    "PRE",
    "S",
    "SPAN",
    "STRONG",
    "SUB",
    "SUP",
    "TABLE",
    "TBODY",
    "TD",
    "TFOOT",
    "TH",
    "THEAD",
    "TR",
    "UL",
  ]);
  const DROP_RENDERED_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "IFRAME",
    "OBJECT",
    "EMBED",
    "SVG",
    "MATH",
    "FORM",
    "INPUT",
    "BUTTON",
    "TEXTAREA",
    "SELECT",
    "OPTION",
    "META",
    "LINK",
  ]);

  function safeRenderedHref(value) {
    const trimmed = String(value || "").trim();
    if (trimmed.startsWith("#")) return trimmed;
    try {
      const url = new URL(trimmed);
      return url.protocol === "https:" ||
        url.protocol === "http:" ||
        url.protocol === "mailto:"
        ? trimmed
        : null;
    } catch {
      return null;
    }
  }


  function appendRenderedHtml(target, html, fallback) {
    if (!html) {
      target.textContent = fallback || "";
      return;
    }
    const template = document.createElement("template");
    template.innerHTML = String(html).slice(0, 120000);
    const visit = (parent) => {
      for (const node of [...parent.childNodes]) {
        if (!(node instanceof HTMLElement)) continue;
        if (DROP_RENDERED_TAGS.has(node.tagName)) {
          node.remove();
          continue;
        }
        visit(node);
        if (!RENDERED_TAGS.has(node.tagName)) {
          node.replaceWith(...node.childNodes);
          continue;
        }
        const href =
          node.tagName === "A"
            ? safeRenderedHref(node.getAttribute("href"))
            : null;
        const title = node.getAttribute("title");
        const start = node.tagName === "OL" ? node.getAttribute("start") : null;
        const colSpan =
          node.tagName === "TD" || node.tagName === "TH"
            ? node.getAttribute("colspan")
            : null;
        const rowSpan =
          node.tagName === "TD" || node.tagName === "TH"
            ? node.getAttribute("rowspan")
            : null;
        for (const attribute of [...node.attributes])
          node.removeAttribute(attribute.name);
        if (href) {
          node.setAttribute("href", href);
          node.setAttribute("target", "_blank");
          node.setAttribute("rel", "noreferrer noopener");
        }
        if (title) node.setAttribute("title", title.slice(0, 500));
        if (start && /^\d{1,6}$/.test(start)) node.setAttribute("start", start);
        if (colSpan && /^\d{1,3}$/.test(colSpan))
          node.setAttribute("colspan", colSpan);
        if (rowSpan && /^\d{1,3}$/.test(rowSpan))
          node.setAttribute("rowspan", rowSpan);
      }
    };
    visit(template.content);
    target.append(template.content);
    if (!(target.textContent || "").trim() && fallback)
      target.textContent = fallback;
  }

  function streamRow(entry) {
    const row = document.createElement("div");
    row.className = `clf-stream-row clf-stream-${entry.kind}`;
    row.dataset.clfSeq = String(entry.seq);

    const icon = document.createElement("span");
    icon.className = "clf-stream-icon";
    icon.setAttribute("aria-hidden", "true");
    if (entry.kind === "tool_call")
      setToolIcon(icon, entry.summary && entry.summary.kind);
    else if (entry.kind === "page_tool") setToolIcon(icon, "thought");
    else
      icon.textContent =
        entry.kind === "chat_error"
          ? "!"
          : entry.kind === "agent_message"
            ? "↔"
            : "";
    row.append(icon);

    if (entry.agent) {
      const who = document.createElement("span");
      who.className = "clf-agent";
      who.textContent = String(entry.agent).slice(0, 40);
      row.append(who);
    }

    const body = document.createElement(
      entry.kind === "assistant_message" ? "div" : "span",
    );
    body.className = "clf-stream-text";
    if (entry.kind === "tool_call") {
      body.textContent =
        entry.summary && entry.summary.title
          ? entry.summary.title
          : `Ran ${entry.tool || "tool"}`;
      if (entry.summary && entry.summary.detail) {
        const detail = document.createElement("span");
        detail.className = "clf-tool-detail";
        detail.textContent = entry.summary.detail;
        body.append(" ", detail);
      }
    } else if (entry.kind === "agent_message") {
      body.textContent = `${entry.from || "agent"} → ${entry.to || "agent"}: ${entry.text || ""}`;
    } else if (entry.kind === "page_tool") {
      body.textContent = entry.label || "ChatGPT tool";
    } else if (entry.kind === "turn_start") {
      body.textContent = "Turn started";
    } else if (entry.kind === "turn_end") {
      const outcome = entry.outcome
        ? String(entry.outcome).replace(/_/g, " ")
        : "completed";
      body.textContent = `Turn ${outcome}${entry.detail ? ` · ${entry.detail}` : ""}`;
    } else if (entry.kind === "assistant_message") {
      appendRenderedHtml(body, entry.renderedHtml, entry.text || "");
    } else {
      body.textContent = entry.text || "";
    }
    row.append(body);

    const wantedMetric =
      entry.kind === "tool_call" ? displayMetric(entry.summary) : "";
    if (wantedMetric) {
      const metric = document.createElement("span");
      metric.className = "clf-metric";
      metric.textContent = wantedMetric;
      row.append(metric);
    }
    if (SHOW_TIMES && !entry.dom) {
      const when = document.createElement("span");
      when.className = "clf-when";
      when.textContent = clockText(entry.time);
      row.append(when);
    }
    return row;
  }















  const OUR_CONNECTORS = [
    "Chat On Steroids Core",
    "Chat On Steroids Desktop",
    "TobisComputer",
  ];

  function ourConnectorApp(name) {
    return typeof name === "string" && OUR_CONNECTORS.includes(name);
  }

  function ourConnectorSeen(seen) {
    if (!seen) return false;
    if (ourConnectorApp(seen.app)) return true;
    if (typeof seen.path !== "string" || !seen.path.startsWith("/"))
      return false;
    const end = seen.path.indexOf("/", 1);
    return end > 1 && ourConnectorApp(seen.path.slice(1, end));
  }








  function presentationScrollContainer(node) {
    for (
      let parent = node && node.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      try {
        const style = globalThis.getComputedStyle
          ? globalThis.getComputedStyle(parent)
          : null;
        const overflow = style ? String(style.overflowY || "") : "";
        if (
          /(?:auto|scroll|overlay)/.test(overflow) &&
          parent.scrollHeight > parent.clientHeight + 1
        )
          return parent;
      } catch {

      }
    }
    return null;
  }

  function presentationViewportAnchor(sourceTurns) {
    const viewport =
      Number(globalThis.innerHeight) ||
      Number(
        document.documentElement && document.documentElement.clientHeight,
      ) ||
      0;
    const pick = (role) => {
      let best = null;
      for (const turn of sourceTurns || []) {
        if (role && turn.role !== role) continue;
        for (const node of turn.nodes || (turn.node ? [turn.node] : [])) {
          if (
            !node ||
            !node.isConnected ||
            typeof node.getBoundingClientRect !== "function"
          )
            continue;
          let rect;
          try {
            rect = node.getBoundingClientRect();
          } catch {
            continue;
          }
          const top = Number(rect && rect.top);
          const bottom = Number(rect && rect.bottom);
          if (!Number.isFinite(top) || !Number.isFinite(bottom)) continue;
          if (bottom < 0 || (viewport > 0 && top > viewport)) continue;


          const score =
            top >= 0 ? top : (viewport > 0 ? viewport : 100000) + Math.abs(top);
          if (!best || score < best.score)
            best = {
              node,
              top,
              score,
              scrollRoot: presentationScrollContainer(node),
            };
        }
      }
      return best;
    };
    return pick("user") || pick(null);
  }


  function restorePresentationViewport(anchor) {
    if (
      !anchor ||
      !anchor.node ||
      !anchor.node.isConnected ||
      typeof anchor.node.getBoundingClientRect !== "function"
    )
      return;
    let after;
    try {
      after = Number(anchor.node.getBoundingClientRect().top);
    } catch {
      return;
    }
    if (!Number.isFinite(after)) return;
    const delta = after - anchor.top;
    if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) return;
    try {
      if (anchor.scrollRoot && anchor.scrollRoot.isConnected)
        anchor.scrollRoot.scrollTop += delta;
      else if (typeof globalThis.scrollBy === "function")
        globalThis.scrollBy(0, delta);
    } catch {

    }
  }

  function renderStreams() {



    if (conversationId && CLF_DOM.conversationId() !== conversationId) return;



    const enabled =
      renderStreamAllowed() &&
      status.connected === true &&
      status.paired === true;





    if (enabled && presentationScrollActive()) return;
    const sourceTurns =
      typeof CLF_DOM.presentationTurns === "function"
        ? CLF_DOM.presentationTurns()
        : CLF_DOM.turns();
    const viewportAnchor = presentationViewportAnchor(sourceTurns);




    const assistantTurns = sourceTurns.filter(
      (turn) => turn.role === "assistant",
    );
    const groups = streamTurnGroups(streamEntries);
    const renderIndex = streamRenderIndex(streamEntries, groups);
    const newest = assistantTurns[assistantTurns.length - 1] || null;

    const painted = new Set();
    const seenStreamKeys = new Set();
    for (let turnIndex = 0; turnIndex < assistantTurns.length; turnIndex++) {
      const turn = assistantTurns[turnIndex];
      if (turn.role !== "assistant") continue;
      const nodes = turn.nodes || (turn.node ? [turn.node] : []);
      const priorKeys = new Set(
        nodes
          .map((node) =>
            node && node.dataset ? node.dataset.clfStreamKey : "",
          )
          .filter(Boolean),
      );
      const priorKey =
        priorKeys.size === 1 ? priorKeys.values().next().value : null;





      let localId = localGenerationOf(turn);
      if (generating && turn === newest) {
        const active = generationTurn();
        localId = active === turn ? turnId : null;
      }
      const localGroup = localId
        ? groups.find((group) => group.id === localId) || null
        : null;
      const activeNewest = generating && turn === newest;
      const anchorRender = anchoredRenderForTurn(
        turn,
        sourceTurns,
        groups,
        activeNewest ? localGroup : null,
        activeNewest && !localGroup,
      );




      const identityRender = activeNewest
        ? websiteRenderForTurn(turn, groups, localGroup, renderIndex)
        : localId !== null
          ? websiteRenderForTurn(turn, groups, localGroup, renderIndex)
          : websiteRenderForTurn(turn, groups, null, renderIndex);







      const anchorComplete = Boolean(
        anchorRender && completeReplacementForTurn(turn, anchorRender.entries),
      );
      const identityComplete = Boolean(
        identityRender &&
        completeReplacementForTurn(turn, identityRender.entries),
      );
      const websiteRender =
        identityComplete && !anchorComplete
          ? identityRender
          : anchorRender || identityRender;
      const group = websiteRender ? websiteRender.group : null;

      const raw = websiteRender
        ? websiteRender.entries
        : streamEntries.filter(
            (entry) => localId !== null && entry.turnId === localId,
          );
      const rendered = visibleStream(
        raw,
        group ? group.id : localId || turn.id,
      );




      const groupKey = group ? group.id : localId || null;




      const renderedMessageIds = [
        ...new Set(
          rendered.map((entry) => entry && entry.messageId).filter(Boolean),
        ),
      ];
      const canonicalKey =
        renderedMessageIds.length > 0
          ? `messages:${renderedMessageIds.join(",")}`
          : null;









      const compatiblePriorKey = priorStreamRootCompatible(priorKey, rendered)
        ? priorKey
        : null;
      const streamKey = groupKey || compatiblePriorKey || canonicalKey;
      if (streamKey) seenStreamKeys.add(streamKey);
      let existing = streamKey ? streamRootsByKey.get(streamKey) || null : null;
      if (existing && !existing.isConnected) {
        streamRootsByKey.delete(streamKey);
        existing = null;
      }



      if (!existing) {
        existing =
          nodes
            .map((node) =>
              node && node.querySelector
                ? node.querySelector(".clf-stream")
                : null,
            )
            .find(Boolean) || null;
      }

      if (!enabled) {
        if (existing) existing.remove();
        if (streamKey) streamRootsByKey.delete(streamKey);
        for (const node of nodes)
          if (node && node.dataset) delete node.dataset.clfStreamKey;
        CLF_DOM.replaceTurn(turn, null, false);
        CLF_DOM.hideProgress(turn, false);
        for (const block of CLF_DOM.toolBlocks(turn))
          block.removeAttribute("data-clf-native-hidden");
        continue;
      }














      if (streamKey && painted.has(streamKey)) {
        for (const node of nodes)
          if (node && node.dataset) node.dataset.clfStreamKey = streamKey;
        CLF_DOM.hideProgress(turn, false);
        for (const block of CLF_DOM.toolBlocks(turn))
          block.removeAttribute("data-clf-native-hidden");
        CLF_DOM.replaceTurn(turn, null, true);
        continue;
      }

      if (
        rendered.length === 0 ||
        !completeReplacementForTurn(turn, rendered)
      ) {
        const lastComplete = existing
          ? Number(existing.dataset.clfCompleteAt)
          : 0;





        const currentCallMissing = hasUnrepresentedFiberCall(turn, rendered);
        if (
          !currentCallMissing &&
          existing &&
          Number.isFinite(lastComplete) &&
          Date.now() - lastComplete < REPLACEMENT_GRACE_MS
        ) {


          if (groupKey) painted.add(groupKey);
          continue;
        }
        if (existing) existing.remove();
        if (streamKey) streamRootsByKey.delete(streamKey);
        for (const node of nodes)
          if (node && node.dataset) delete node.dataset.clfStreamKey;
        CLF_DOM.replaceTurn(turn, null, false);
        CLF_DOM.hideProgress(turn, false);
        for (const block of CLF_DOM.toolBlocks(turn))
          block.removeAttribute("data-clf-native-hidden");
        continue;
      }

      const root = existing || document.createElement("div");
      root.className = "clf-stream";
      if (streamKey) {
        root.dataset.clfKey = streamKey;
        streamRootsByKey.set(streamKey, root);
        for (const node of nodes)
          if (node && node.dataset) node.dataset.clfStreamKey = streamKey;
      }
      root.dataset.clfCompleteAt = String(Date.now());
      root.dataset.clfTurn =
        turn.id || (group && group.id) || localId || "anchored";


      const signature =
        `${SHOW_TIMES ? "times:1" : "times:0"}|` +
        rendered
          .map((entry) =>
            [
              entry.seq,
              entry.kind,
              entry.text || "",
              entry.label || "",
              entry.outcome || "",
              entry.detail || "",
              entry.summary && entry.summary.title ? entry.summary.title : "",
              entry.summary && entry.summary.detail ? entry.summary.detail : "",
              entry.summary ? displayMetric(entry.summary) : "",
              entry.agent || "",
            ].join(":"),
          )
          .join("|");
      if (root.dataset.clfSignature !== signature) {
        root.dataset.clfSignature = signature;
        root.replaceChildren(...rendered.map(streamRow));
      }
      root.dataset.clfStrongKeys = JSON.stringify([
        ...strongStreamIdentityKeys(rendered),
      ]);


      CLF_DOM.hideProgress(turn, false);
      for (const block of CLF_DOM.toolBlocks(turn))
        block.removeAttribute("data-clf-native-hidden");
      CLF_DOM.replaceTurn(turn, root, true);
      if (streamKey) painted.add(streamKey);
    }




    const now = Date.now();
    for (const [key, root] of streamRootsByKey) {
      if (!root || !root.isConnected) {
        streamRootsByKey.delete(key);
        continue;
      }
      if (seenStreamKeys.has(key)) continue;
      const lastComplete = Number(root.dataset && root.dataset.clfCompleteAt);
      if (
        !Number.isFinite(lastComplete) ||
        now - lastComplete >= REPLACEMENT_GRACE_MS
      ) {
        root.remove();
        streamRootsByKey.delete(key);
      }
    }
    restorePresentationViewport(viewportAnchor);
  }


  const UPSERT_KINDS = new Set(["page_tool"]);


  const snapshotText = (entry) =>
    entry ? (entry.kind === "page_tool" ? entry.label : entry.text) : undefined;

  let settingsPulling = false;










  async function pullSettings() {
    if (settingsPulling) return;
    settingsPulling = true;
    try {
      const reply = await ask({ type: "settings_get" });
      if (
        !alive ||
        CLF_DOM.conversationId() ||
        !reply ||
        reply.ok !== true ||
        !reply.data
      )
        return;
      context = readContext(reply.data.context) || context;
      if (reply.data.goal && typeof reply.data.goal === "object") {
        goalConfig = { ...reply.data.goal, objective: pendingObjective };
      }
      renderControl();
      renderMenu();
    } finally {
      settingsPulling = false;
    }
  }




















  let stopForPushAt = 0;
  let stopForPushCommand = "";
  function stopTurnForPush(commandId) {
    if (typeof commandId !== "string" || !commandId) return;


    if (commandId !== stopForPushCommand) {
      stopForPushCommand = commandId;
      stopForPushAt = 0;
    }
    if (goalBusy || nativeBusy || compactCapture || (job && job.busy)) return;
    if (Date.now() - stopForPushAt < STOP_FOR_PUSH_RETRY_MS) return;
    const stop = CLF_DOM.stopButton();
    if (!stop) {







      if (!generating) return;
      stopForPushAt = Date.now();
      userStopped = true;
      emit({
        kind: "chat_error",
        text: "The app ended a turn this page no longer shows as running, because a queued message asked to interrupt it.",
      });
      observe();
      notifyCommandReadiness();
      return;
    }
    stopForPushAt = Date.now();
    stop.click();



    userStopped = true;
    emit({
      kind: "chat_error",
      text: "The app stopped this turn because a queued message asked to interrupt it.",
    });



    notifyCommandReadiness();
  }













  const reloadedForPush = new Set();
  function reloadForPush(commandId) {
    if (
      typeof commandId !== "string" ||
      !commandId ||
      reloadedForPush.has(commandId)
    )
      return;
    reloadedForPush.add(commandId);



    void flush();
    try {
      window.location.reload();
    } catch {


    }
  }

  async function pullActivity() {
    if (!CLF_DOM.conversationId()) {





      await pullSettings();
      return;
    }
    if (
      pulling ||
      !conversationId ||
      CLF_DOM.conversationId() !== conversationId
    )
      return;
    pulling = true;
    const forId = conversationId;
    const forEpoch = epoch;
    const current = () =>
      alive && conversationId === forId && epoch === forEpoch;
    try {
      const reply = await ask({ type: "activity", conversationId, since });
      if (!reply || reply.ok !== true || !reply.data) {



        const retryableIdentityMiss =
          !reply ||
          reply.error === "app_not_found" ||
          reply.error === "not_paired" ||
          reply.error === "disconnected";
        if (resumeIdentityPending && !retryableIdentityMiss)
          resumeIdentityPending = false;
        return;
      }
      if (!current()) return;
      const data = reply.data;


      observed.session =
        typeof data.sessionId === "string" ? data.sessionId : null;
      observed.pulledAt = Date.now();
      if (data.retiredWorker && typeof data.retiredWorker === "object") {
        const worker = String(data.retiredWorker.id || "worker");
        const reason = String(
          data.retiredWorker.reason || "its sub-agent run ended",
        );
        autoCompactReady = false;
        localError = `${worker} was retired because ${reason}. This chat can no longer use local tools.`;
        if (retirementHandledFor !== forId) {
          retirementHandledFor = forId;
          const stop = CLF_DOM.stopButton();
          if (stop && typeof stop.click === "function") stop.click();
          emit({ kind: "chat_error", text: localError });
        }
        renderControl();
        return;
      }
      if (data.resetActivity === true) {



        bySeq.clear();
        streamBySeq.clear();
        streamMessageSeq.clear();
        userAnchorByMessage.clear();
        const truncatedFrom = Number(data.truncatedFrom);
        if (Number.isFinite(truncatedFrom) && truncatedFrom >= 0)
          since = truncatedFrom;
      }
      for (const anchor of Array.isArray(data.userAnchors)
        ? data.userAnchors
        : []) {
        const seq = Number(anchor && anchor.seq);
        const messageId =
          typeof (anchor && anchor.messageId) === "string"
            ? anchor.messageId
            : "";
        if (!Number.isFinite(seq) || !messageId) continue;
        userAnchorByMessage.set(messageId, {
          seq,
          time: Number(anchor.time) || 0,
          messageId,
        });
      }
      if (userAnchorByMessage.size > 2000) {
        const oldest = [...userAnchorByMessage.values()]
          .sort((a, b) => Number(a.seq) - Number(b.seq))
          .slice(0, userAnchorByMessage.size - 2000);
        for (const anchor of oldest)
          userAnchorByMessage.delete(anchor.messageId);
      }
      const freshStream = Array.isArray(data.stream) ? data.stream : [];
      let streamAdded = 0;
      let exactTurnActivity = false;
      const isWork = (entry) =>
        entry &&
        entry.turnId === turnId &&
        (entry.kind === "tool_call" ||
          entry.kind === "page_tool" ||
          entry.kind === "progress" ||
          entry.kind === "assistant_message");
      for (const entry of freshStream) {
        const seq = Number(entry && entry.seq);
        if (!Number.isFinite(seq)) continue;
        if (seq >= since) since = seq + 1;



        if (entry.kind === "tool_call" && entry.requestId) {
          traceStage(entry.requestId, "app", entry.attribution);
          traceStage(entry.requestId, "tool", entry.tool);
        }
        if (entry && entry.kind === "assistant_message" && entry.messageId) {
          const messageId = String(entry.messageId);
          const priorSeq = streamMessageSeq.get(messageId);
          if (Number.isFinite(priorSeq)) streamBySeq.delete(priorSeq);
          streamMessageSeq.set(messageId, seq);
          streamBySeq.set(seq, entry);
          streamAdded++;
          if (generating && isWork(entry)) exactTurnActivity = true;
          continue;
        }








        const held = streamBySeq.get(seq);
        if (held) {
          if (
            !entry ||
            entry.kind !== held.kind ||
            !UPSERT_KINDS.has(held.kind)
          )
            continue;
          if (snapshotText(held) === snapshotText(entry)) continue;
        }
        streamBySeq.set(seq, entry);
        streamAdded++;
        if (generating && isWork(entry)) exactTurnActivity = true;
      }
      if (streamAdded > 0) trimStream();
      if (exactTurnActivity) lastChangeAt = Date.now();

      const fresh = Array.isArray(data.entries) ? data.entries : [];
      let added = 0;
      for (const entry of fresh) {
        const seq = Number(entry && entry.seq);
        if (!Number.isFinite(seq)) continue;


        if (seq >= since) since = seq + 1;
        if (bySeq.has(seq)) continue;
        bySeq.set(seq, entry);
        added++;
      }
      if (added > 0) trimEntries();
      const nextSince = Number(data.nextSince);
      if (Number.isFinite(nextSince) && nextSince > since) since = nextSince;
      job = data.job || null;
      pendingTools = Number.isFinite(Number(data.pendingTools))
        ? Number(data.pendingTools)
        : 0;
      managedWorkstream = data.managedWorkstream === true;
      toolClock = readToolClock(data.toolClock);
      autoContinue = data.autoContinue === true;
      if (Array.isArray(data.staleDrafts)) {
        const hints = data.staleDrafts.filter(
          (draft) => typeof draft === "string" && draft,
        );
        const changed =
          hints.length !== staleDraftHints.length ||
          hints.some((hint, at) => hint !== staleDraftHints[at]);
        staleDraftHints = hints;






        if (
          !CLF_DOM.conversationId() &&
          !commandAttempt &&
          staleDraftHints.length > 0
        ) {
          const draft = CLF_DOM.composer();
          const held = (draft?.textContent || "").replace(/\s+/g, "");
          if (
            held &&
            staleDraftHints.includes(held) &&
            CLF_DOM.clearComposer &&
            CLF_DOM.clearComposer()
          ) {
            notifyCommandReadiness();
          }
        }


        if (changed) notifyCommandReadiness();
      }





      if (typeof data.reloadPage === "string" && data.reloadPage) {
        reloadForPush(data.reloadPage);
        return;
      }
      if (typeof data.stopTurn === "string" && data.stopTurn)
        stopTurnForPush(data.stopTurn);



      appActiveTurnId =
        typeof data.activeTurnId === "string" && data.activeTurnId
          ? data.activeTurnId
          : null;
      if (resumeIdentityPending) {
        resumeIdentityPending = false;
        if (appActiveTurnId) adoptOpenTurn(appActiveTurnId);
      }
      tokens = Number.isFinite(Number(data.tokens)) ? Number(data.tokens) : 0;
      context = readContext(data.context);
      autoCompactReady = data.autoCompactReady === true;




      goalConfig =
        data.goal && typeof data.goal === "object" ? data.goal : null;
      if (goalConfig) goalDraft = goalConfig.draft || null;
      bootstrap =
        data.bootstrap === "resume" || data.bootstrap === "worker"
          ? data.bootstrap
          : null;
      if (job && job.busy) pressedAt = 0;



      if (!job || job.stage !== "handoff-pending") {
        nativePhase = "";
        if (!job || !job.busy) nativeBusy = false;
      }


      await refreshFiber();



      void flush();


      if (!current()) return;
      paint();
      renderStreams();
      foldBootstrap();
      renderControl();
      injectStage();
    } finally {
      pulling = false;
    }



    if (
      current() &&
      CLF_DOM.conversationId() === forId &&
      compactCapture &&
      typeof compactCapture.summary === "string" &&
      compactCapture.summary.trim()
    ) {
      await deliverCapturedBrief();
    }



    if (current() && CLF_DOM.conversationId() === forId)
      maybeRecoverResumeGoalTurn();
    if (current() && CLF_DOM.conversationId() === forId)
      await maybeAutoCompact(forId, forEpoch);


    if (current() && CLF_DOM.conversationId() === forId)
      await maybeSendGoalReply();
  }










  function controlState(input) {
    const {
      job,
      connected,
      disconnected,
      conversationId,
      pressedAt,
      error,
      now,
      phase,
    } = input;





    if (phase === "delivering") {
      return {
        mode: "busy",
        label: NATIVE_PHASE_LABELS[phase] || "Saving…",
        hint:
          error || "The brief is finished; waiting for the app to store it.",
        action: "cancel",
      };
    }

    if (job && job.busy) {
      if (job.stage === "opening") {
        return {
          mode: "busy",
          label: "Opening…",
          hint: "Handoff saved, opening the fresh chat",
          action: "cancel",
        };
      }
      if (job.stage === "waiting-for-browser") {
        return {
          mode: "waiting",
          label: "Waiting…",
          hint: job.error || "The app is trying to open the fresh chat.",
          action: "cancel",
        };
      }



      return {
        mode: "busy",
        label: NATIVE_PHASE_LABELS[phase] || "Asking…",
        hint: "ChatGPT is writing the handoff",
        action: "cancel",
      };
    }







    if (job && job.stage === "done") {
      return {
        mode: "done",
        label: "Opened",
        hint: "The fresh chat is open",
        action: "start",
      };
    }
    if (job && job.stage === "failed") {
      if (job.error === "cancelled") {
        return {
          mode: "idle",
          label: "Compact",
          hint: "Resume cancelled",
          action: "start",
        };
      }
      return {
        mode: "error",
        label: "Failed",
        hint: job.error || "Compaction failed",
        action: "start",
      };
    }
    if (pressedAt > 0 && now - pressedAt < PRESS_GRACE_MS) {
      return { mode: "busy", label: "Starting…", hint: "", action: "none" };
    }
    if (error)
      return { mode: "error", label: "Failed", hint: error, action: "start" };
    if (disconnected) {
      return {
        mode: "off",
        label: "Compact",
        hint: "Browser connection is disconnected in Chat On Steroids.",
        action: "none",
      };
    }
    if (!connected) {
      return {
        mode: "off",
        label: "Compact",
        hint: "Chat On Steroids is not running on this PC.",
        action: "none",
      };
    }
    if (!conversationId) {


      return {
        mode: "off",
        label: "Compact",
        hint: "Nothing to compact yet — send a message, or set a goal and it writes one.",
        action: "none",
      };
    }
    return { mode: "idle", label: "Compact", hint: "", action: "start" };
  }












  function settingsView(input) {
    const { context, goal, compact, editing } = input;




    const blocked =
      goal && typeof goal.blocked === "string" ? goal.blocked : "";
    const auto = Boolean(context && context.auto) && blocked !== "worker";
    const threshold = context && context.threshold > 0 ? context.threshold : 0;
    const goalOn = Boolean(goal && goal.enabled);
    const hasKey = Boolean(goal && goal.hasKey);
    const objective =
      goal && typeof goal.objective === "string" ? goal.objective : "";


    const from = threshold > 0 ? `from ${roundK(threshold)} tokens` : "";


    const running = (goalOn || Boolean(objective)) && hasKey && !blocked;
    return {


      tip: [
        auto
          ? `Auto-compaction on${from ? `, ${from}` : ""}`
          : "Auto-compaction off",
        blocked === "worker"
          ? "Goal off — the prime writes this chat"
          : objective
            ? "Goal on — chasing this chat’s goal"
            : goalOn
              ? hasKey
                ? "Goal on"
                : "Goal on — no API key"
              : "Goal off",
      ].join("\n"),
      rows: [
        {
          key: "autoCompact",
          label: "Auto-compaction",
          note:
            blocked === "worker"
              ? "off here: worker chats never auto-compact"
              : auto
                ? from || "threshold set in the app"
                : "compact this chat by hand",
          on: auto,
          warn: false,
          disabled: blocked === "worker",
        },
        {
          key: "goal",
          label: "Goal",







          note:
            blocked === "worker"
              ? "off here: the prime agent writes this worker’s messages"
              : !hasKey
                ? "OpenRouter API key essential for goal feature"
                : objective
                  ? `on for this chat’s own goal, with ${modelLabel(goal.model)}`
                  : goalOn
                    ? `replies as you with ${modelLabel(goal.model)}`
                    : "reply as you until the goal is met",
          on: goalOn,
          warn: !hasKey || blocked === "worker",
          disabled: blocked === "worker",
        },
      ],






      objective: {
        text: objective,
        editing: Boolean(editing),
        label: objective ? "change the goal" : "add specific goal",

        summary: objective ? clampLine(objective, 120) : "",
        hint: objective
          ? "Replace or clear the goal this chat is being driven towards."
          : "Write what this chat has to reach. The loop then prompts until it is reached.",
        available: hasKey && !blocked,
        unavailable:
          blocked === "worker"
            ? "A worker chat is already driven by its prime."
            : !hasKey
              ? "Add an OpenRouter API key in the app first."
              : "",
      },


      action: {
        label:
          blocked === "worker"
            ? "Compact & resume unavailable"
            : compact.action === "cancel"
              ? "Cancel compaction"
              : "Compact & resume now",
        hint:
          blocked === "worker"
            ? "Worker chats stay in their existing conversation and are never manually compacted or resumed."
            : compact.hint,
        action: blocked === "worker" ? "none" : compact.action,
      },
    };
  }


  function clampLine(text, max) {
    const flat = String(text || "")
      .replace(/\s+/g, " ")
      .trim();
    if (flat.length <= max) return flat;
    const cut = flat.slice(0, max);
    const space = cut.lastIndexOf(" ");
    return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
  }














  let themeNow = null;

  function syncTheme() {
    const theme = CLF_DOM.pageTheme();
    if (theme === themeNow) return;
    themeNow = theme;


    document.documentElement.setAttribute("data-clf-theme", theme);
  }













  const TIP_DELAY_MS = 350;
  let tipNode = null;
  let tipTimer = null;
  let tipFor = null;

  function tipElement() {
    if (tipNode && tipNode.isConnected) return tipNode;
    tipNode = document.createElement("div");
    tipNode.className = "clf-tip";
    tipNode.setAttribute("role", "tooltip");
    tipNode.hidden = true;
    (document.body || document.documentElement).append(tipNode);
    return tipNode;
  }

  function hideTip() {
    if (tipTimer !== null) clearTimeout(tipTimer);
    tipTimer = null;
    tipFor = null;
    if (tipNode) tipNode.hidden = true;
  }


  function placeTip(anchor) {
    const tip = tipElement();
    const at = anchor.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const left = Math.max(
      8,
      Math.min(
        at.left + at.width / 2 - width / 2,
        window.innerWidth - width - 8,
      ),
    );
    const above = at.top - height - 8;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(above < 8 ? at.bottom + 8 : above)}px`;
  }

  function showTip(anchor) {
    const text = anchor.getAttribute("data-clf-tip");
    if (!text) return;
    const tip = tipElement();
    tip.textContent = text;


    tip.dataset.clfTipWrap = text.length > 44 ? "1" : "0";
    tip.hidden = false;
    tipFor = anchor;
    placeTip(anchor);
  }

  function wireTips() {
    const open = (event) => {
      const at = event.target;
      const anchor =
        at && at.nodeType === 1 && at.closest
          ? at.closest("[data-clf-tip]")
          : null;
      if (!anchor || anchor === tipFor) return;
      hideTip();
      tipTimer = setTimeout(
        () => {
          if (anchor.isConnected) showTip(anchor);
        },
        event.type === "focusin" ? 0 : TIP_DELAY_MS,
      );
    };
    const close = (event) => {
      const at = event.target;
      const anchor =
        at && at.nodeType === 1 && at.closest
          ? at.closest("[data-clf-tip]")
          : null;
      if (anchor && anchor !== tipFor && tipTimer === null) return;
      hideTip();
    };
    listen(document, "pointerover", open, true);
    listen(document, "focusin", open, true);
    listen(document, "pointerout", close, true);
    listen(document, "focusout", close, true);
    listen(document, "pointerdown", hideTip, true);
    listen(window, "scroll", hideTip, true);
  }


  function readContext(raw) {
    if (!raw || typeof raw !== "object") return null;
    const number = (value) =>
      Number.isFinite(Number(value)) ? Number(value) : 0;
    const warn = number(raw.warn);
    const limit = number(raw.limit);
    const threshold = number(raw.threshold);
    if (limit <= 0) return null;
    return { auto: raw.auto === true, threshold, warn, limit };
  }













  function meterView() {
    if (!context || tokens <= 0) return null;
    const auto = context.auto && context.threshold > 0;
    const ceiling = auto ? context.threshold : context.limit;
    if (ceiling <= 0) return null;
    const filled = Math.max(0, Math.min(1, tokens / ceiling));
    const level = auto
      ? filled >= 1
        ? "full"
        : filled >= 0.8
          ? "near"
          : "ok"
      : tokens >= context.limit
        ? "full"
        : context.warn > 0 && tokens >= context.warn
          ? "near"
          : "ok";

    const status = `${roundK(tokens)}/${roundK(ceiling)} · autocompact ${context.auto ? "on" : "off"}`;
    return { filled, level, status, tip: status };
  }


  function roundK(count) {
    if (count >= 1_000_000) return `${Math.round(count / 100_000) / 10}M`;
    if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
    return String(count);
  }















  async function maybeAutoCompact(
    expectedConversation = conversationId,
    expectedEpoch = epoch,
  ) {
    const current = () =>
      alive &&
      conversationId === expectedConversation &&
      epoch === expectedEpoch &&
      CLF_DOM.conversationId() === expectedConversation;
    if (!current()) return;



    if (goalConfig && goalConfig.blocked === "worker") return;
    if (
      !autoContinue ||
      !conversationId ||
      !context ||
      !context.auto ||
      !autoCompactReady
    )
      return;

    if (nativeBusy || pressedAt > 0) return;
    if (job && job.busy) return;





    if (!generating && !appActiveTurnId && !CLF_DOM.generating()) return;



    const claimed = await ask({ type: "auto_compact_claim", conversationId });
    if (!current()) return;
    if (!claimed || claimed.ok !== true || claimed.data?.claimed !== true) {
      autoCompactReady = false;
      return;
    }
    autoCompactReady = false;
    if (!current()) return;
    await startCompact();
  }


  const NATIVE_PHASE_LABELS = {
    requested: "Starting…",
    interrupting: "Stopping…",
    settling: "Settling…",
    prompting: "Asking…",
    waiting: "Writing…",
    delivering: "Saving…",
  };












  const ICON =
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="3.1"/>' +
    '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 ' +
    "1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 8.6 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 " +
    "0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 " +
    "0 4.6 8.6a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 " +
    "0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 " +
    '2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' +
    "</svg>";


  function buildSwitch() {
    const track = document.createElement("span");
    track.className = "clf-switch";
    track.setAttribute("aria-hidden", "true");
    const knob = document.createElement("span");
    knob.className = "clf-switch-knob";
    track.append(knob);
    return track;
  }

  let control = null;

  let nativePhase = "";

  let nativeBusy = false;

  function buildControl() {
    const root = document.createElement("div");
    root.className = "clf-composer";
    root.dataset.clfComposer = "1";

    const pill = document.createElement("span");
    pill.className = "clf-pill";
    const spinner = document.createElement("span");
    spinner.className = "clf-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.className = "clf-pill-text";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "clf-cancel";
    cancel.textContent = "×";
    cancel.setAttribute("aria-label", "Cancel Compact & resume");
    pill.append(spinner, text, cancel);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "clf-compact-btn";
    button.innerHTML = ICON;









    const meter = document.createElement("span");
    meter.className = "clf-meter";
    meter.setAttribute("aria-hidden", "true");
    const meterFill = document.createElement("span");
    meterFill.className = "clf-meter-fill";
    meter.append(meterFill);
    button.append(meter);



    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleMenu();
    });
    cancel.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void cancelCompact();
    });

    const clock = document.createElement("span");
    clock.className = "clf-tool-clock";
    clock.hidden = true;

    root.append(clock, pill, button);
    return { root, clock, pill, text, button, cancel, meter, meterFill };
  }


  function readToolClock(raw) {
    if (!raw || typeof raw !== "object") return null;
    const time = (value) =>
      typeof value === "number" && Number.isFinite(value) && value > 0;
    const name = (value) =>
      typeof value === "string" && value.length > 0 && value.length <= 100;
    const bound = raw.workstream;
    if (bound !== null && !(bound && name(bound.id) && name(bound.phase)))
      return null;
    if (
      !Array.isArray(raw.running) ||
      !raw.running.every(
        (call) => call && name(call.tool) && time(call.startedAt),
      )
    ) {
      return null;
    }
    const last = raw.lastCall;
    if (last !== null && !(last && name(last.tool) && time(last.endedAt)))
      return null;
    return {
      workstream: bound && { id: bound.id, phase: bound.phase },
      running: raw.running.map((call) => ({
        tool: call.tool,
        startedAt: call.startedAt,
      })),
      lastCall: last && { tool: last.tool, endedAt: last.endedAt },
    };
  }


  function durationText(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const seconds = String(total % 60).padStart(2, "0");
    const minutes = Math.floor(total / 60) % 60;
    const hours = Math.floor(total / 3600);
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
      : `${minutes}:${seconds}`;
  }








  function toolClockView() {
    if (!toolClock) return null;
    const now = Date.now();
    const { workstream, running, lastCall } = toolClock;
    const binding = workstream ? workstream.id : "unbound";
    const tip = [
      workstream
        ? `Bound to workstream ${workstream.id} (${workstream.phase}).`
        : "No workstream is bound to this chat.",
    ];
    let clock = "no tool call";
    if (running.length > 0) {
      const oldest = running.reduce((first, call) =>
        call.startedAt < first.startedAt ? call : first,
      );
      clock = `${oldest.tool} ${durationText(now - oldest.startedAt)}`;
      tip.push(
        running.length === 1
          ? `${oldest.tool} has run for ${durationText(now - oldest.startedAt)}.`
          : `${running.length} calls running; the oldest, ${oldest.tool}, for ${durationText(now - oldest.startedAt)}.`,
      );
    } else if (lastCall) {
      clock = `last tool ${durationText(now - lastCall.endedAt)} ago`;
    }
    if (lastCall)
      tip.push(
        `The last finished call was ${lastCall.tool}, ${durationText(now - lastCall.endedAt)} ago.`,
      );
    return {
      text: `${binding} · ${clock}`,
      tip: tip.join(" "),
      bound: Boolean(workstream),
    };
  }

  function currentState() {
    return controlState({
      job,
      connected: status.connected && status.paired,
      disconnected: status.disconnected === true,
      conversationId,
      pressedAt,
      phase: nativePhase,
      error: localError,
      now: Date.now(),
    });
  }











  function injectControl() {




    const spot = CLF_DOM.composerActions();
    if (!spot || !spot.host) return;
    if (!control || !control.root.isConnected) {
      if (!control) control = buildControl();


      for (const stale of spot.host.querySelectorAll("[data-clf-composer]")) {
        if (stale !== control.root) stale.remove();
      }
      if (spot.before && spot.before.parentElement === spot.host)
        spot.host.insertBefore(control.root, spot.before);
      else spot.host.append(control.root);
    } else if (control.root.parentElement !== spot.host) {
      if (spot.before && spot.before.parentElement === spot.host)
        spot.host.insertBefore(control.root, spot.before);
      else spot.host.append(control.root);
    }
    renderControl();
  }











  let menuNode = null;
  let menuOpen = false;

  let menuBusy = false;

  function buildMenu() {
    const root = document.createElement("div");
    root.className = "clf-menu";
    root.dataset.clfMenu = "1";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "Chat On Steroids settings");
    root.hidden = true;
    (document.body || document.documentElement).append(root);
    return root;
  }

  function menuElement() {
    if (menuNode && menuNode.isConnected) return menuNode;
    menuNode = buildMenu();
    return menuNode;
  }

  function toggleMenu() {
    if (menuOpen) return void closeMenu();
    menuOpen = true;
    hideTip();
    renderMenu();
  }

  function closeMenu() {
    menuOpen = false;
    if (menuNode) menuNode.hidden = true;
    if (control) control.button.setAttribute("aria-expanded", "false");
  }









  async function setSetting(key, on) {
    if (menuBusy) return;
    if (key === "autoCompact" && goalConfig && goalConfig.blocked === "worker")
      return;
    menuBusy = true;
    renderMenu();
    try {
      const reply = await ask({
        type: "settings_set",
        ...(conversationId ? { conversationId } : {}),
        [key]: on,
      });
      if (reply && reply.ok === true && reply.data) {
        context = readContext(reply.data.context) || context;
        if (reply.data.goal)
          goalConfig = { ...(goalConfig || {}), ...reply.data.goal };
      }
    } finally {
      menuBusy = false;
      renderMenu();
      renderControl();
    }
    void pullActivity();
  }

  function menuView() {
    return settingsView({
      context,
      goal: goalConfig,
      compact: currentState(),
      editing: menuEditing,
    });
  }








  let menuEditing = false;
  let menuDraft = "";

  function openObjectiveEditor(current) {
    menuEditing = true;
    menuDraft = current;
    objectiveError = "";
    renderMenu();
    const box = menuNode && menuNode.querySelector("[data-clf-goal-input]");
    if (box) {
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }
  }

  function closeObjectiveEditor() {
    menuEditing = false;
    menuDraft = "";
    renderMenu();
  }










  async function saveObjective(text) {
    if (objectiveBusy) return;
    const goal = String(text || "")
      .trim()
      .slice(0, MAX_OBJECTIVE_CHARS);
    objectiveBusy = true;
    objectiveError = "";
    renderMenu();
    try {
      const where = composerChat();
      if (where.state === "moving") {


        objectiveError = "this chat is still opening — try again";
        return;
      }
      if (where.state === "new") {



        if (!goal) {
          pendingObjective = "";
          pendingObjectiveSent = false;
          return;
        }
        await openWithObjective(goal);
        return;
      }
      const reply = await ask({
        type: "goal_objective",
        conversationId: where.id,
        text: goal,
      });
      if (!reply || reply.ok !== true) {
        objectiveError = replyError(reply) || "the app did not answer";
        return;
      }
      const stored =
        reply.data && typeof reply.data.objective === "string"
          ? reply.data.objective
          : goal;
      goalConfig = { ...(goalConfig || {}), objective: stored };
      menuEditing = false;
      menuDraft = "";
      if (!stored) return;




      if (
        !generating &&
        !CLF_DOM.generating() &&
        !goalBusy &&
        !compactCapture &&
        !nativeBusy &&
        !(job && job.busy)
      ) {
        goalTurnId = `objective-${Date.now().toString(36)}`;
        goalError = "";
        const forId = conversationId;
        const forEpoch = epoch;
        const forTurn = goalTurnId;
        goalBusy = true;
        try {
          await requestGoalDraft(
            forTurn,
            () =>
              alive &&
              conversationId === forId &&
              epoch === forEpoch &&
              goalTurnId === forTurn,
          );
        } finally {
          goalBusy = false;
        }
      }
    } finally {
      objectiveBusy = false;
      renderMenu();
      renderControl();
      injectStage();
    }
  }









  async function openWithObjective(goal) {
    pendingObjective = goal;
    pendingObjectiveSent = false;


    goalConfig = {
      ...(goalConfig || { enabled: true, hasKey: true, model: "" }),
      objective: goal,
    };
    menuEditing = false;
    menuDraft = "";
    closeMenu();
    goalPhase = "requesting";
    goalError = "";
    injectStage();
    const reply = await ask({ type: "goal_open", text: goal });
    if (!alive || composerChat().state !== "new") {



      pendingObjective = "";
      pendingObjectiveSent = false;
      goalConfig = null;
      goalPhase = "";
      injectStage();
      return;
    }
    if (!reply || reply.ok !== true) {
      goalPhase = "requesting";
      objectiveError = replyError(reply) || "the app did not answer";
      goalError = objectiveError;
      injectStage();
      return;
    }
    const opening =
      reply.data && typeof reply.data.reply === "string"
        ? reply.data.reply
        : "";
    if (reply.data && typeof reply.data.model === "string")
      goalConfig.model = reply.data.model;
    if (!opening) {
      goalPhase = "requesting";
      goalError = "the model wrote nothing to open with";
      injectStage();
      return;
    }
    goalPhase = "sending";
    injectStage();
    if (!CLF_DOM.insertPrompt(opening)) {
      goalError = "the message box was in use, so nothing was sent";
      injectStage();
      return;
    }
    await sleep(200);
    const sent = await CLF_DOM.send();
    if (!sent) {
      goalError = "ChatGPT would not send the message";
      injectStage();
      return;
    }


    pendingObjectiveSent = true;
    goalPhase = "";
    goalError = "";
    injectStage();
  }

  function renderMenu() {
    if (!menuOpen) return void closeMenu();
    if (!control || !control.root.isConnected) return void closeMenu();
    const root = menuElement();
    const view = menuView();




    const typing = root.querySelector("[data-clf-goal-input]");
    const caret =
      typing && document.activeElement === typing
        ? { start: typing.selectionStart, end: typing.selectionEnd }
        : null;
    root.textContent = "";
    root.dataset.clfBusy = menuBusy || objectiveBusy ? "1" : "0";

    for (const row of view.rows) {
      const line = document.createElement("button");
      line.type = "button";
      line.className = "clf-menu-row";
      line.dataset.clfRow = row.key;
      line.setAttribute("role", "switch");
      line.setAttribute("aria-checked", row.on ? "true" : "false");
      line.disabled = menuBusy || row.disabled === true;

      const label = document.createElement("span");
      label.className = "clf-menu-label";
      const name = document.createElement("span");
      name.className = "clf-menu-name";
      name.textContent = row.label;
      const note = document.createElement("span");
      note.className = "clf-menu-note";
      note.textContent = row.note;
      if (row.warn) note.dataset.clfWarn = "1";
      label.append(name, note);

      const track = buildSwitch();
      track.dataset.clfOn = row.on ? "1" : "0";
      line.append(label, track);
      if (!row.disabled) {
        line.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void setSetting(row.key, !row.on);
        });
      }
      root.append(line);
      if (row.key === "goal") root.append(buildObjective(view.objective));
    }

    const act = document.createElement("button");
    act.type = "button";
    act.className = "clf-menu-action";
    act.textContent = view.action.label;
    act.disabled = view.action.action === "none" || menuBusy;
    if (view.action.hint) act.setAttribute("data-clf-tip", view.action.hint);
    act.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      if (view.action.action === "start") void startCompact();
      else if (view.action.action === "cancel") void cancelCompact();
    });
    root.append(act);

    root.hidden = false;
    control.button.setAttribute("aria-expanded", "true");
    placeMenu(root, control.button);
    if (caret) {
      const box = root.querySelector("[data-clf-goal-input]");
      if (box) {
        box.focus();
        try {
          box.setSelectionRange(caret.start, caret.end);
        } catch {


        }
      }
    }
  }








  function buildObjective(objective) {
    const box = document.createElement("div");
    box.className = "clf-menu-goal";
    box.dataset.clfGoalOpen = objective.editing ? "1" : "0";

    if (!objective.available) {
      const why = document.createElement("span");
      why.className = "clf-menu-goal-note";
      why.textContent = objective.unavailable;
      box.append(why);
      return box;
    }

    if (!objective.editing) {
      if (objective.summary) {
        const text = document.createElement("span");
        text.className = "clf-menu-goal-text";
        text.textContent = objective.summary;
        box.append(text);
      }
      const link = document.createElement("button");
      link.type = "button";
      link.className = "clf-menu-goal-link";
      link.disabled = objectiveBusy || menuBusy;
      link.setAttribute("data-clf-tip", objective.hint);
      const plus = document.createElement("span");
      plus.className = "clf-menu-goal-plus";
      plus.textContent = objective.summary ? "✎" : "+";
      plus.setAttribute("aria-hidden", "true");
      const word = document.createElement("span");
      word.textContent = objectiveBusy
        ? "working…"
        : objectiveError || objective.label;
      if (objectiveError) word.dataset.clfWarn = "1";
      link.append(word, plus);
      link.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openObjectiveEditor(objective.text);
      });
      box.append(link);
      return box;
    }

    const input = document.createElement("textarea");
    input.className = "clf-menu-goal-input";
    input.dataset.clfGoalInput = "1";
    input.rows = 3;
    input.maxLength = MAX_OBJECTIVE_CHARS;
    input.placeholder = "What does this chat have to reach?";
    input.value = menuDraft;
    input.disabled = objectiveBusy;
    input.addEventListener("keydown", (event) => {


      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void saveObjective(input.value);
      }
    });
    box.append(input);

    const buttons = document.createElement("div");
    buttons.className = "clf-menu-goal-buttons";
    const save = document.createElement("button");
    save.type = "button";
    save.className = "clf-menu-goal-save";
    save.textContent = objectiveBusy ? "Saving…" : "Save";
    save.disabled = objectiveBusy || !menuDraft.trim();
    save.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void saveObjective(menuDraft);
    });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "clf-menu-goal-cancel";
    cancel.textContent = "Cancel";
    cancel.disabled = objectiveBusy;
    cancel.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeObjectiveEditor();
    });


    input.addEventListener("input", () => {
      menuDraft = input.value;
      save.disabled = objectiveBusy || !menuDraft.trim();
    });
    buttons.append(save, cancel);
    if (objective.text) {
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "clf-menu-goal-clear";
      clear.textContent = "Clear";
      clear.disabled = objectiveBusy;
      clear.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void saveObjective("");
      });
      buttons.append(clear);
    }
    box.append(buttons);
    if (objectiveError) {
      const failure = document.createElement("span");
      failure.className = "clf-menu-goal-note";
      failure.dataset.clfWarn = "1";
      failure.textContent = objectiveError;
      box.append(failure);
    }
    return box;
  }


  function placeMenu(root, anchor) {
    const at = anchor.getBoundingClientRect();
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    const left = Math.max(
      8,
      Math.min(at.right - width, window.innerWidth - width - 8),
    );
    const above = at.top - height - 10;
    root.style.left = `${Math.round(left)}px`;
    root.style.top = `${Math.round(above < 8 ? at.bottom + 10 : above)}px`;
  }








  function wireMenu() {
    const pointerdown = (event) => {
      if (!menuOpen) return;
      const at = event.target;
      if (
        at &&
        at.nodeType === 1 &&
        at.closest &&
        (at.closest("[data-clf-menu]") || at.closest(".clf-compact-btn"))
      )
        return;
      closeMenu();
    };
    const keydown = (event) => {
      if (!menuOpen || event.key !== "Escape") return;


      if (menuEditing) closeObjectiveEditor();
      else closeMenu();
    };
    const scroll = (event) => {


      const at = event.target;
      if (
        at &&
        at.nodeType === 1 &&
        at.closest &&
        at.closest("[data-clf-menu]")
      )
        return;
      closeMenu();
    };
    const resize = () => closeMenu();
    listen(document, "pointerdown", pointerdown, true);
    listen(document, "keydown", keydown, true);
    listen(window, "scroll", scroll, true);
    listen(window, "resize", resize);
  }

  function renderControl() {
    if (!control || !control.root.isConnected) return;
    const state = currentState();
    const busy = state.mode === "busy" || state.mode === "waiting";
    control.root.hidden = state.mode === "hidden";
    control.root.dataset.clfMode = state.mode;
    const clock = toolClockView();
    control.clock.hidden = clock === null;
    if (clock) {
      if (control.clock.textContent !== clock.text)
        control.clock.textContent = clock.text;
      if (control.clock.getAttribute("data-clf-tip") !== clock.tip)
        control.clock.setAttribute("data-clf-tip", clock.tip);
      control.clock.dataset.clfBound = clock.bound ? "1" : "0";
    }


    control.button.disabled = false;
    control.button.setAttribute("aria-label", "Chat On Steroids settings");
    control.button.setAttribute("aria-haspopup", "dialog");
    if (!control.button.hasAttribute("aria-expanded"))
      control.button.setAttribute("aria-expanded", "false");


    const meter = state.action === "start" ? meterView() : null;
    control.meter.hidden = meter === null;
    if (meter) {
      control.meterFill.style.width = `${Math.round(meter.filled * 100)}%`;
      control.meter.dataset.clfLevel = meter.level;
    }



    const settings = menuView();
    const tip =
      state.mode === "idle"
        ? settings.tip
        : state.hint
          ? `${state.label} — ${state.hint}`
          : state.label;
    control.button.setAttribute(
      "data-clf-tip",
      meter ? `${tip}\n${meter.tip}` : tip,
    );
    if (menuOpen) renderMenu();
    control.pill.hidden = state.mode === "idle" && !state.hint;
    control.cancel.hidden = state.action !== "cancel";






    const shown =
      state.mode === "error" && state.hint ? state.hint : state.label;
    if (control.text.textContent !== shown) control.text.textContent = shown;
  }

















  function foldBootstrap() {
    if (!bootstrap) return;
    const node = CLF_DOM.firstUserMessage();
    if (!node) return;


    if (node.querySelector(":scope > .clf-boot")) return;


    const box = document.createElement("details");
    box.className = "clf-boot";
    const head = document.createElement("summary");
    head.className = "clf-boot-head";
    head.textContent =
      bootstrap === "worker"
        ? "The instruction this app gave the worker — not something you typed"
        : "The handoff brief this app carried over — not something you typed";
    box.append(head);

    node.dataset.clfBootstrap = bootstrap;


    while (node.firstChild) box.append(node.firstChild);
    node.append(box);
  }











  function stageView(input) {
    const { job, goal } = input;
    if (job && job.busy) {
      const stage =
        job.stage === "opening"
          ? "Opening a fresh chat"
          : job.stage === "waiting-for-browser"
            ? "Waiting for Chrome"
            : "ChatGPT is writing the handoff";


      return {
        stage,
        detail: "",
        body: "",
        kind: "none",
        steps: [],
        at: 0,
        done: false,
      };
    }
    return goalStageView(goal);
  }







  function modelLabel(id) {
    const name = String(id || "").trim();
    if (!name) return "the model";
    const tail = name.slice(name.lastIndexOf("/") + 1);
    return tail.split(":")[0] || tail;
  }





















  const GOAL_STEPS = [
    "Answer settling",
    "Reading the chat",
    "Writing the reply",
    "Sending",
  ];









  const GOAL_STEP_AT = {
    settling: 0,
    requesting: 1,
    drafting: 2,
    sending: 3,
    failed: 1,
  };

  function goalStageView(goal) {
    if (!goal) return null;
    const draft = goal.draft || null;
    const who = modelLabel(goal.model);
    const bar = (at, done = false) => ({ steps: GOAL_STEPS, at, done });
    const failure =
      goal.error ||
      (draft && draft.stage === "failed"
        ? draft.error || "OpenRouter did not answer"
        : "");
    if (failure) {
      const at =
        draft && draft.stage === "failed" ? 2 : (GOAL_STEP_AT[goal.phase] ?? 1);
      return {
        stage: "The goal loop stopped",
        detail: failure,
        body: "",
        kind: "goal-error",
        ...bar(at),
      };
    }




    if (goal.opening) {
      if (goal.phase === "sending")
        return {
          stage: "Sending it to ChatGPT",
          detail: "",
          body: "",
          kind: "goal",
          ...bar(3),
        };
      return {
        stage: `${who} is writing the first message`,
        detail: "",
        body: "",
        kind: "goal",
        ...bar(2),
      };
    }
    if (goal.phase === "done") {



      return {
        stage: "Goal reached",
        detail: "nothing was sent",
        body: "",
        kind: "goal-done",
        ...bar(2, true),
      };
    }
    if (goal.phase === "settling") {
      return {
        stage: "Checking the answer is finished",
        detail: "",
        body: "",
        kind: "goal",
        ...bar(0),
      };
    }
    if (goal.phase === "sending" && draft && draft.reply) {
      return {
        stage: "Sending it to ChatGPT",
        detail: "",
        body: draft.reply,
        kind: "goal",
        ...bar(3),
      };
    }
    if (goal.phase === "requesting" && !draft) {
      return {
        stage: "Sending the answer to OpenRouter",
        detail: who,
        body: "",
        kind: "goal",
        ...bar(1),
      };
    }
    if (!draft) return null;
    if (draft.stage === "no-reply") {
      return {
        stage: "Goal reached",
        detail: "nothing was sent",
        body: "",
        kind: "goal-done",
        ...bar(2, true),
      };
    }
    if (draft.stage === "sending") {
      return {
        stage: "Sending the answer to OpenRouter",
        detail: who,
        body: "",
        kind: "goal",
        ...bar(1),
      };
    }
    if (draft.stage === "answering") {


      return {
        stage: `${who} is answering`,
        detail: "",
        body: draft.text || "",
        kind: "goal",
        ...bar(2),
      };
    }
    if (draft.stage === "ready") {

      return {
        stage: `${who} wrote the next message`,
        detail: "",
        body: draft.reply || "",
        kind: "goal",
        ...bar(2, true),
      };
    }
    return null;
  }

  let stagePanel = null;


  function removeStagePanel() {
    if (!stagePanel) return;
    stagePanel.root.remove();
    stagePanel = null;
  }


  function goalStageDismissKey(view) {
    if (!view || (view.kind !== "goal-done" && view.kind !== "goal-error"))
      return "";
    return `${conversationId || "unknown"}:${goalTurnId || "terminal"}`;
  }


  function dismissTerminalGoalStage() {
    const view = stageView({
      job,
      goal: goalConfig
        ? {
            phase: goalPhase,
            error: goalError,
            model: goalConfig.model,
            draft: goalDraft,
            opening:
              composerChat().state === "new" && Boolean(pendingObjective),
          }
        : null,
    });
    const key = goalStageDismissKey(view);
    if (!key) return;
    dismissedGoalStage = key;
    removeStagePanel();
  }

  function buildStage() {
    const root = document.createElement("div");
    root.className = "clf-stage";
    root.dataset.clfStage = "1";
    root.setAttribute("role", "status");
    root.setAttribute("aria-live", "polite");

    const head = document.createElement("div");
    head.className = "clf-stage-head";
    const title = document.createElement("span");
    title.className = "clf-stage-title";
    const detail = document.createElement("span");
    detail.className = "clf-stage-detail";
    const close = document.createElement("button");
    close.className = "clf-stage-close";
    close.type = "button";
    close.textContent = "×";
    close.title = "Dismiss";
    close.setAttribute("aria-label", "Dismiss Goal status");
    close.hidden = true;
    close.addEventListener("click", () => {



      if (!stagePanel || stagePanel.root !== root || !stagePanel.dismissKey)
        return;
      dismissedGoalStage = stagePanel.dismissKey;
      removeStagePanel();
    });
    head.append(title, detail, close);

    const steps = document.createElement("div");
    steps.className = "clf-stage-steps";

    const body = document.createElement("div");
    body.className = "clf-stage-body";

    root.append(head, steps, body);
    return { root, title, detail, close, steps, body, dismissKey: "" };
  }













  function paintStageSteps(host, view) {
    const names = Array.isArray(view.steps) ? view.steps : [];
    host.hidden = names.length === 0;
    if (names.length === 0) {
      if (host.childElementCount > 0) host.textContent = "";
      host.dataset.clfStepNames = "";
      return;
    }
    const key = names.join(" | ");
    if (host.dataset.clfStepNames !== key) {
      host.dataset.clfStepNames = key;
      host.textContent = "";
      for (const name of names) {
        const step = document.createElement("div");
        step.className = "clf-stage-step";
        const track = document.createElement("div");
        track.className = "clf-stage-track";
        const label = document.createElement("div");
        label.className = "clf-stage-name";
        label.textContent = name;
        step.append(track, label);
        host.append(step);
      }
    }
    const at = Number.isFinite(view.at) ? view.at : 0;
    const stopped = view.kind === "goal-error";
    [...host.children].forEach((step, index) => {
      const state =
        index < at || (index === at && view.done === true)
          ? "done"
          : index === at
            ? stopped
              ? "stopped"
              : "now"
            : "next";
      if (step.dataset.clfStep !== state) step.dataset.clfStep = state;
    });
  }











  function composerChat() {
    const routeId = CLF_DOM.conversationId();
    if (!routeId) return { id: "", state: "new" };
    if (routeId === conversationId) return { id: routeId, state: "chat" };
    return { id: "", state: "moving" };
  }





  function injectStage() {






    const opening = composerChat().state === "new" && Boolean(pendingObjective);
    if (
      !opening &&
      (!conversationId || CLF_DOM.conversationId() !== conversationId)
    ) {
      removeStagePanel();
      return;
    }
    const view = stageView({
      job,
      goal: goalConfig
        ? {
            phase: goalPhase,
            error: goalError,
            model: goalConfig.model,
            draft: goalDraft,
            opening,
          }
        : null,
    });
    if (!view) {
      removeStagePanel();
      return;
    }
    const dismissKey = goalStageDismissKey(view);
    if (dismissKey && dismissedGoalStage === dismissKey) {
      removeStagePanel();
      return;
    }
    const spot = CLF_DOM.composerStack();
    if (!spot || !spot.host) return;
    if (!stagePanel) stagePanel = buildStage();
    if (stagePanel.root.parentElement !== spot.host) {
      for (const old of spot.host.querySelectorAll("[data-clf-stage]")) {
        if (old !== stagePanel.root) old.remove();
      }
      if (spot.before && spot.before.parentElement === spot.host)
        spot.host.insertBefore(stagePanel.root, spot.before);
      else spot.host.append(stagePanel.root);
    }





    const box =
      spot.before && spot.before.getBoundingClientRect
        ? spot.before.getBoundingClientRect()
        : null;
    const width = box && box.width > 0 ? `${Math.round(box.width)}px` : "";
    if (width && stagePanel.root.style.width !== width) {
      stagePanel.root.style.width = width;
      stagePanel.root.style.maxWidth = "none";
    }

    if (stagePanel.title.textContent !== view.stage)
      stagePanel.title.textContent = view.stage;
    if (stagePanel.detail.textContent !== view.detail)
      stagePanel.detail.textContent = view.detail;
    stagePanel.dismissKey = dismissKey;
    stagePanel.close.hidden = dismissKey === "";
    stagePanel.root.dataset.clfStageKind = view.kind;
    paintStageSteps(stagePanel.steps, view);
    if (stagePanel.body.textContent !== view.body) {




      const atEnd =
        stagePanel.body.scrollHeight -
          stagePanel.body.scrollTop -
          stagePanel.body.clientHeight <
        40;
      stagePanel.body.textContent = view.body;
      if (atEnd) stagePanel.body.scrollTop = stagePanel.body.scrollHeight;
    }
    stagePanel.body.hidden = view.body === "";
  }

  async function startCompact() {
    const forId = conversationId;
    const forEpoch = epoch;
    const current = () =>
      alive &&
      conversationId === forId &&
      epoch === forEpoch &&
      CLF_DOM.conversationId() === forId;
    if (!forId || !current()) return;
    const workerCompactionBlocked = () =>
      Boolean(agent) ||
      bootstrap === "worker" ||
      Boolean(goalConfig && goalConfig.blocked === "worker");






    if (workerCompactionBlocked()) return;




    if (nativeBusy) return;
    localError = "";
    pressedAt = Date.now();
    job = null;
    nativeBusy = true;
    nativePhase = "requested";
    renderControl();

    const policy = await ask({
      type: "activity",
      conversationId: forId,
      since,
    });
    if (!current()) return;
    const policyData =
      policy && policy.ok === true && policy.data ? policy.data : null;
    if (!policyData) {




      pressedAt = 0;
      nativeBusy = false;
      nativePhase = "";
      localError =
        replyError(policy) ||
        "Could not verify whether this chat may be compacted.";
      renderControl();
      return;
    }
    if (
      (policyData.goal && policyData.goal.blocked === "worker") ||
      policyData.bootstrap === "worker"
    ) {


      if (policyData.goal && typeof policyData.goal === "object")
        goalConfig = policyData.goal;
      if (policyData.context)
        context = readContext(policyData.context) || context;
      bootstrap = policyData.bootstrap === "worker" ? "worker" : bootstrap;
      autoCompactReady = false;
      pressedAt = 0;
      nativeBusy = false;
      nativePhase = "";
      renderControl();
      renderMenu();
      return;
    }










    const barrier = await stopAndSettle(forId, forEpoch);




    if (!current()) return;
    if (barrier) {
      pressedAt = 0;
      nativeBusy = false;
      nativePhase = "";
      localError = barrier;
      renderControl();
      void pullActivity();
      return;
    }

    const reply = await ask({
      type: "compact",
      conversationId: forId,
      resume: true,
    });
    if (!current()) return;
    if (!reply || reply.ok !== true) {
      pressedAt = 0;
      nativeBusy = false;
      nativePhase = "";
      localError = replyError(reply) || "The app did not answer.";
      renderControl();
      void pullActivity();
      return;
    }
    const data = reply.data || {};
    if (data.job) job = data.job;





    if (!data.prompt) {
      nativeBusy = false;
      nativePhase = compactCapture ? "waiting" : "";
      if (!compactCapture) {
        pressedAt = 0;
        localError =
          "A compaction is already under way in this chat. Wait for it, or cancel it.";
      }
      renderControl();
      void pullActivity();
      return;
    }
    await runNativeCompaction(
      String(data.prompt),
      String(data.token || ""),
      forId,
      forEpoch,
    );
  }













  async function stopAndSettle(forId = conversationId, forEpoch = epoch) {
    const current = () =>
      alive &&
      conversationId === forId &&
      epoch === forEpoch &&
      CLF_DOM.conversationId() === forId;
    if (!forId || !current())
      return "This chat changed before compaction could start.";



    if (CLF_DOM.generating()) {
      nativePhase = "interrupting";
      renderControl();
      const stop = CLF_DOM.stopButton();
      if (stop) stop.click();
      userStopped = true;
      const stopped = await waitUntil(
        () => !current() || !CLF_DOM.generating(),
        INTERRUPT_WAIT_MS,
      );
      if (!current())
        return "This chat changed while compaction was stopping the turn.";
      if (!stopped)
        return "ChatGPT would not stop the current turn. Nothing was compacted.";
    }




    nativePhase = "settling";
    renderControl();






    let unanswered = 0;
    let unavailable = false;
    const settled = await waitUntil(async () => {
      if (!current()) return true;
      const count = await peekPendingTools(forId);
      if (!current()) return true;
      if (count === null) {
        if (++unanswered >= SETTLE_UNKNOWN_TRIES) {
          unavailable = true;
          return true;
        }
        return false;
      }
      unanswered = 0;
      pendingTools = count;
      return count === 0;
    }, TOOL_SETTLE_MS);
    if (!current())
      return "This chat changed while compaction was waiting for local tools.";
    if (unavailable) {
      return "Could not verify that local tools had stopped. Nothing was compacted.";
    }
    if (!settled) {
      return "Local tools were still running after the settle timeout. Nothing was compacted.";
    }
    return "";
  }

















  async function runNativeCompaction(
    prompt,
    token,
    forId = conversationId,
    forEpoch = epoch,
  ) {
    const current = () =>
      alive &&
      conversationId === forId &&
      epoch === forEpoch &&
      CLF_DOM.conversationId() === forId;
    const abandon = async (why) => {
      if (!current()) return;
      nativeBusy = false;
      nativePhase = "";
      pressedAt = 0;
      localError = why;
      job = null;

      await ask({ type: "compact", conversationId: forId, cancel: true }).catch(
        () => undefined,
      );
      if (!current()) return;
      renderControl();
      void pullActivity();
    };

    if (!current()) return;
    if (!prompt)
      return void (await abandon(
        "The app did not send the handoff instruction.",
      ));
    if (!token)
      return void (await abandon(
        "The app did not send a compaction token, so nothing could be tracked.",
      ));

    try {





      nativePhase = "prompting";
      renderControl();
      if (!CLF_DOM.insertPrompt(prompt)) {
        return void (await abandon(
          "ChatGPT would not accept the handoff instruction — clear the message box and try again.",
        ));
      }
      await sleep(400);
      if (!current()) return;




      const composer = CLF_DOM.composer();
      const normalizePromptText = (value) =>
        String(value || "").replace(/\s+/g, "");
      if (
        !composer ||
        normalizePromptText(composer.textContent) !==
          normalizePromptText(prompt)
      ) {
        return void (await abandon(
          "The message box changed before the handoff instruction could be sent. Its draft was preserved; nothing was compacted.",
        ));
      }



      compactCapture = {
        token,
        conversationId: forId,
        epoch: forEpoch,
        generation: null,
        priorGeneration: turnId || null,
        armedAt: Date.now(),
        summary: null,
      };
      rememberCapture();
      if (!CLF_DOM.send()) {
        releaseCapture();
        return void (await abandon(
          "ChatGPT would not send the handoff instruction. Nothing was compacted.",
        ));
      }


      nativePhase = "waiting";
      renderControl();
      void pullActivity();
    } catch (err) {
      await abandon(
        `Could not ask ChatGPT for a handoff: ${(err && err.message) || "unknown error"}`,
      );
    } finally {





      if (current()) nativeBusy = false;
    }
  }

























  let compactCapture = null;

  let briefDeliveryBusy = false;


  const COMPACT_CAPTURE_KEY = "clf-compact-capture";

  const COMPACT_ARM_MS = 60_000;

  function rememberCapture() {
    try {
      if (compactCapture)
        sessionStorage.setItem(
          COMPACT_CAPTURE_KEY,
          JSON.stringify(compactCapture),
        );
      else sessionStorage.removeItem(COMPACT_CAPTURE_KEY);
    } catch {


    }
  }


  function releaseCapture() {
    const held = compactCapture;
    compactCapture = null;
    rememberCapture();
    return held;
  }












  async function restoreCapture() {
    let stored = null;
    try {
      stored = JSON.parse(
        sessionStorage.getItem(COMPACT_CAPTURE_KEY) || "null",
      );
    } catch {
      stored = null;
    }
    if (!stored || !stored.token || stored.conversationId !== conversationId) {
      compactCapture = null;
      rememberCapture();
      return;
    }



    stored.epoch = epoch;
    compactCapture = stored;



    if (typeof stored.summary === "string" && stored.summary.trim()) {
      nativeBusy = true;
      nativePhase = "delivering";
      renderControl();
      void deliverCapturedBrief();
      return;
    }
    if (stored.generation) {
      if (stored.generation === turnId && generating) {
        nativePhase = "waiting";
        renderControl();
        return;
      }
      return void (await abandonCapture(
        "This tab reloaded while ChatGPT was writing the brief, so the app can no longer tell which answer was it. Nothing was compacted — press Compact & Resume again.",
      ));
    }











    if (generating && turnId && turnId !== stored.priorGeneration) {
      compactCapture.generation = turnId;
      rememberCapture();
      nativePhase = "waiting";
      nativeBusy = true;
      renderControl();
      return;
    }
    await abandonCapture(
      "This tab reloaded before ChatGPT started answering the compaction request, so the app cannot tell which answer would have been it. Nothing was compacted — press Compact & Resume again.",
    );
  }








  async function abandonCapture(why) {
    const held = releaseCapture();
    const current =
      !held ||
      (held.conversationId === conversationId &&
        held.epoch === epoch &&
        CLF_DOM.conversationId() === held.conversationId);


    if (!current) return;
    nativeBusy = false;
    nativePhase = "";
    pressedAt = 0;
    job = null;
    localError = why;
    if (held)
      await ask({
        type: "compact",
        conversationId: held.conversationId,
        cancel: true,
      }).catch(() => undefined);
    if (
      held &&
      (held.conversationId !== conversationId ||
        held.epoch !== epoch ||
        CLF_DOM.conversationId() !== held.conversationId)
    ) {
      return;
    }
    renderControl();
    void pullActivity();
  }








  const BRIEF_STABLE_MS = 15_000;

  const BRIEF_POLL_MS = 1_000;

  const BRIEF_WATCH_MS = 5 * 60_000;














  function briefSoFar(ended, known) {
    const held = finalAnswerText(ended);
    if (held.length > known.length) return held;
    const turns = CLF_DOM.turns();
    const latest =
      turns.length > 0 ? finalAnswerText(turns[turns.length - 1]) : "";
    if (known && latest.length > known.length && latest.startsWith(known))
      return latest;
    return held.length >= known.length ? held : known;
  }














  function briefActivityMark(ended) {
    const turns = CLF_DOM.turns();
    const live = turns.length > 0 ? turns[turns.length - 1] : null;
    const seen = [];
    for (const turn of live && (!ended || live.node !== ended.node)
      ? [ended, live]
      : [ended]) {
      if (!turn) continue;
      const blocks = CLF_DOM.toolBlocks(turn);
      seen.push(blocks.length);
      for (const block of blocks) seen.push((block.textContent || "").length);
    }
    return seen.join(",");
  }



































  async function settleBrief(ended, outcome) {


    if (
      outcome === "stopped" ||
      outcome === "interrupted" ||
      outcome === "failed"
    ) {
      return void (await deliverBrief("", outcome));
    }
    const deadline = Date.now() + BRIEF_WATCH_MS;
    let text = finalAnswerText(ended);
    let activity = briefActivityMark(ended);
    let stableSince = Date.now();
    while (Date.now() < deadline) {
      await sleep(BRIEF_POLL_MS);


      if (
        !alive ||
        !sameChat() ||
        !compactCapture ||
        compactCapture.conversationId !== conversationId ||
        compactCapture.epoch !== epoch ||
        CLF_DOM.conversationId() !== compactCapture.conversationId
      ) {
        return;
      }
      const nextText = briefSoFar(ended, text);
      const nextActivity = briefActivityMark(ended);
      const pending = await peekPendingTools();

      if (
        !alive ||
        !sameChat() ||
        !compactCapture ||
        compactCapture.conversationId !== conversationId ||
        compactCapture.epoch !== epoch ||
        CLF_DOM.conversationId() !== compactCapture.conversationId
      ) {
        return;
      }



      const busy = CLF_DOM.generating() || pending === null || pending > 0;
      if (busy || nextText !== text || nextActivity !== activity) {
        text = nextText;
        activity = nextActivity;
        stableSince = Date.now();
        continue;
      }
      if (Date.now() - stableSince >= BRIEF_STABLE_MS)
        return void (await deliverBrief(text, outcome));
    }
    await abandonCapture(
      "The compaction turn was still going long after it looked finished — still writing, still running " +
        "tools, or the app could not be reached to ask — so the app stopped waiting rather than hand over " +
        "half a brief. Nothing was compacted; this chat still has its session. Press Compact & Resume again.",
    );
  }


  function retryableBriefReply(reply) {
    if (!reply) return true;
    if (reply.data && reply.data.retryable === true) return true;
    const code = Number(reply.status);




    if (!Number.isFinite(code)) return true;
    return (
      code === 0 ||
      code === 401 ||
      code === 408 ||
      code === 426 ||
      code === 429 ||
      code >= 500
    );
  }










  async function deliverCapturedBrief() {
    const held = compactCapture;
    const brief =
      held && typeof held.summary === "string" ? held.summary.trim() : "";
    if (!held || !brief || briefDeliveryBusy) return;
    const current = () =>
      alive &&
      compactCapture === held &&
      held.conversationId === conversationId &&
      held.epoch === epoch &&
      CLF_DOM.conversationId() === held.conversationId;
    if (!current()) return;

    briefDeliveryBusy = true;
    let reply = null;
    try {
      reply = await ask({
        type: "compact",
        conversationId: held.conversationId,
        token: held.token,
        summary: brief,
      });
    } finally {
      briefDeliveryBusy = false;
    }


    if (!current()) return;

    if (reply && reply.ok === true) {
      releaseCapture();
      nativeBusy = false;
      nativePhase = "";
      localError = "";
      if (reply.data && reply.data.job) job = reply.data.job;
      renderControl();
      void pullActivity();
      return;
    }

    if (retryableBriefReply(reply)) {


      nativeBusy = true;
      nativePhase = "delivering";
      pressedAt = 0;
      localError =
        replyError(reply) ||
        "The brief is finished, but the app has not stored it yet. Retrying…";
      renderControl();
      return;
    }



    releaseCapture();
    nativeBusy = false;
    nativePhase = "";
    pressedAt = 0;
    job = null;
    localError =
      replyError(reply) || "The app refused the brief, so nothing was moved.";
    renderControl();
    void pullActivity();
  }









  async function deliverBrief(text, outcome) {
    const held = compactCapture;
    if (!held) return;
    const current = () =>
      alive &&
      compactCapture === held &&
      held.conversationId === conversationId &&
      held.epoch === epoch &&
      CLF_DOM.conversationId() === held.conversationId;
    if (!current()) return;
    const brief = String(text || "").trim();



    if (
      !brief ||
      outcome === "stopped" ||
      outcome === "interrupted" ||
      outcome === "failed"
    ) {
      releaseCapture();
      const why =
        outcome === "stopped"
          ? "The compaction turn was stopped, so nothing was compacted."
          : outcome === "interrupted" || outcome === "failed"
            ? "ChatGPT did not finish writing the brief, so nothing was compacted."
            : "ChatGPT answered the compaction request with nothing, so nothing was compacted.";
      nativeBusy = false;
      nativePhase = "";
      pressedAt = 0;
      job = null;
      localError = why;
      await ask({
        type: "compact",
        conversationId: held.conversationId,
        cancel: true,
      }).catch(() => undefined);
      if (
        !alive ||
        held.conversationId !== conversationId ||
        held.epoch !== epoch ||
        CLF_DOM.conversationId() !== held.conversationId
      )
        return;
      renderControl();
      void pullActivity();
      return;
    }



    if (typeof held.summary !== "string" || !held.summary.trim()) {
      held.summary = brief;
      rememberCapture();
    }
    nativeBusy = true;
    nativePhase = "delivering";
    localError = "";
    renderControl();
    await deliverCapturedBrief();
  }

















  const GOAL_STABLE_MS = 8_000;

  const GOAL_POLL_MS = 1_000;

  const GOAL_WATCH_MS = 5 * 60_000;

  const GOAL_TYPING_WINDOW_MS = 2 * 60_000;


  const GOAL_CONTINUABLE = new Set(["completed", "interrupted"]);


  const MAX_OBJECTIVE_CHARS = 4000;


  function currentObjective() {
    return goalConfig && typeof goalConfig.objective === "string"
      ? goalConfig.objective
      : "";
  }


  function goalUsable() {
    return Boolean(
      autoContinue &&
      conversationId &&
      goalConfig &&


      (goalConfig.enabled === true || currentObjective() !== "") &&
      goalConfig.hasKey === true &&


      bootstrap !== "worker",
    );
  }








  function noteGoalTurn(ended, outcome, endedTurnId) {
    if (!endedTurnId || !goalUsable()) return;











    if (!GOAL_CONTINUABLE.has(outcome)) return;


    if (compactCapture || nativeBusy || (job && job.busy)) return;


    if (goalTurnId === endedTurnId) return;
    if (goalBusy) return;
    goalTurnId = endedTurnId;
    goalError = "";




    void ask({ type: "goal_focus", conversationId, turnId: endedTurnId }).catch(
      () => undefined,
    );
    void watchGoalTurn(ended, endedTurnId);
  }
















  function maybeRecoverResumeGoalTurn() {
    const pending = resumeGoalPending;
    if (!pending || !conversationId) return;
    if (pending.conversationId !== conversationId) {


      if (
        CLF_DOM.conversationId() &&
        CLF_DOM.conversationId() !== pending.conversationId
      )
        clearResumeGoalPending();
      return;
    }


    if (goalTurnId || goalDraft) return void clearResumeGoalPending();


    if (!goalConfig) return;
    if (!goalUsable()) return void clearResumeGoalPending();
    if (
      goalBusy ||
      generating ||
      CLF_DOM.generating() ||
      compactCapture ||
      nativeBusy ||
      (job && job.busy)
    )
      return;




    const users = CLF_DOM.messages().filter(
      (message) =>
        message &&
        message.role === "user" &&
        !retiredMessages.has(message.id) &&
        !isStale(message.node),
    );
    if (users.length > 1) return void clearResumeGoalPending();
    if (users.length !== 1) return;

    const turns = CLF_DOM.turns();
    const ended = pending.turnId
      ? [...turns]
          .reverse()
          .find(
            (candidate) => localGenerationOf(candidate) === pending.turnId,
          ) || null
      : currentAssistantTurn(turns);
    if (!ended || !finalAnswerText(ended).trim()) return;
    let result = endOutcome(ended);
    if (result.outcome === "unknown") {


      const fiber = fiberTurnFor(ended);
      if (
        fiber?.endMessageId &&
        !(fiber.calls || []).some((call) => !call || call.answered !== true)
      ) {
        result = { outcome: "completed" };
      }
    }
    if (result.outcome === "unknown") return;
    if (!GOAL_CONTINUABLE.has(result.outcome))
      return void clearResumeGoalPending();




    const recoveredTurnId =
      pending.turnId || `g-resume-${pending.commandId}`.slice(0, 200);
    noteGoalTurn(ended, result.outcome, recoveredTurnId);


    if (goalTurnId === recoveredTurnId) clearResumeGoalPending();
  }















  async function watchGoalTurn(ended, forTurn) {
    goalBusy = true;
    goalPhase = "settling";
    const forId = conversationId;
    const forEpoch = epoch;
    const current = () =>
      alive &&
      conversationId === forId &&
      epoch === forEpoch &&
      goalTurnId === forTurn;
    try {
      const deadline = Date.now() + GOAL_WATCH_MS;
      let text = finalAnswerText(ended);
      let activity = briefActivityMark(ended);
      let stableSince = Date.now();
      while (Date.now() < deadline) {
        await sleep(GOAL_POLL_MS);
        if (!current()) return;

        if (generating) return void (goalPhase = "");
        if (compactCapture || nativeBusy || (job && job.busy))
          return void (goalPhase = "");
        if (!goalUsable()) return void (goalPhase = "");
        const nextText = briefSoFar(ended, text);
        const nextActivity = briefActivityMark(ended);
        const pending = await peekPendingTools();
        if (!current()) return;
        const busy = CLF_DOM.generating() || pending === null || pending > 0;
        if (busy || nextText !== text || nextActivity !== activity) {
          text = nextText;
          activity = nextActivity;
          stableSince = Date.now();
          continue;
        }
        if (Date.now() - stableSince < GOAL_STABLE_MS) continue;








        if (!text.trim()) {
          goalError = "that answer had no text to continue from";
          injectStage();
          return;
        }
        await requestGoalDraft(forTurn, current);
        return;
      }
      goalError = "the answer never stopped changing, so nothing was written";
    } finally {
      goalBusy = false;
      renderControl();
      injectStage();
    }
  }


  async function requestGoalDraft(forTurn, current) {
    goalPhase = "requesting";
    goalTypingSince = 0;
    injectStage();
    const reply = await ask({
      type: "goal_draft",
      conversationId,
      turnId: forTurn,
    });
    if (!current()) return;
    if (!reply || reply.ok !== true) {


      goalPhase = "requesting";
      goalError = replyError(reply) || "the app did not answer";
      injectStage();
      return;
    }


    goalPhase = "drafting";
    goalDraft = (reply.data && reply.data.goal) || null;
    injectStage();
    void pullActivity();
  }













  async function maybeSendGoalReply() {
    const draft = goalDraft;
    if (!draft || !conversationId || draft.conversationId !== conversationId)
      return;
    if (goalBusy) return;
    if (goalWasSpent(conversationId, draft.token)) {


      goalDraft = null;
      await ask({ type: "goal_ack", conversationId, token: draft.token }).catch(
        () => undefined,
      );
      return;
    }
    if (!goalUsable()) {



      goalPhase = "";
      goalDraft = null;
      await ask({ type: "goal_ack", conversationId, token: draft.token }).catch(
        () => undefined,
      );
      return;
    }
    if (draft.stage === "failed") {
      goalPhase = "drafting";
      goalError = draft.error || "OpenRouter did not answer";
      goalDraft = null;
      await ask({ type: "goal_ack", conversationId, token: draft.token }).catch(
        () => undefined,
      );
      return;
    }
    if (draft.stage === "no-reply") {


      goalPhase = "done";
      goalError = "";
      goalDraft = null;
      await ask({ type: "goal_ack", conversationId, token: draft.token }).catch(
        () => undefined,
      );
      return;
    }
    if (draft.stage !== "ready" || !draft.reply) return;


    if (
      generating ||
      CLF_DOM.generating() ||
      compactCapture ||
      nativeBusy ||
      (job && job.busy)
    ) {
      goalPhase = "";
      goalDraft = null;
      await ask({ type: "goal_ack", conversationId, token: draft.token }).catch(
        () => undefined,
      );
      return;
    }
    goalBusy = true;
    try {
      if (goalTypingSince === 0) goalTypingSince = Date.now();
      goalPhase = "sending";
      injectStage();
      if (!CLF_DOM.insertPrompt(draft.reply)) {



        if (Date.now() - goalTypingSince < GOAL_TYPING_WINDOW_MS) return;
        goalPhase = "sending";
        goalError = "the message box was in use, so nothing was sent";
        goalDraft = null;
        await ask({
          type: "goal_ack",
          conversationId,
          token: draft.token,
        }).catch(() => undefined);
        return;
      }
      await sleep(200);
      const sent = await CLF_DOM.send();
      goalDraft = null;
      if (!sent) {
        await ask({
          type: "goal_ack",
          conversationId,
          token: draft.token,
        }).catch(() => undefined);
        goalPhase = "sending";
        goalError = "ChatGPT would not send the message";
        return;
      }


      rememberGoalSpent(conversationId, draft.token);
      await ask({ type: "goal_ack", conversationId, token: draft.token }).catch(
        () => undefined,
      );
      goalPhase = "";
      goalError = "";
    } finally {
      goalBusy = false;




      if (!goalDraft) goalTypingSince = 0;
      renderControl();
      injectStage();
    }
  }


  const INTERRUPT_WAIT_MS = 15_000;










  const TOOL_SETTLE_MS = 30_000;

  const TRANSCRIPT_RENDER_WAIT_MS = 20_000;

  const SETTLE_UNKNOWN_TRIES = 3;










  async function peekPendingTools(forId = conversationId) {
    const reply = await ask({ type: "activity", conversationId: forId, since });
    if (!reply || reply.ok !== true || !reply.data) return null;
    const count = Number(reply.data.pendingTools);
    return Number.isFinite(count) && count >= 0 ? count : null;
  }


  async function waitUntil(test, budgetMs) {
    const until = Date.now() + budgetMs;
    for (;;) {
      let held = false;
      try {
        held = (await test()) === true;
      } catch {
        held = false;
      }
      if (held) return true;
      if (Date.now() >= until) return false;
      await sleep(250);
    }
  }

  async function cancelCompact() {
    const forId = conversationId;
    const forEpoch = epoch;
    const current = () =>
      alive &&
      conversationId === forId &&
      epoch === forEpoch &&
      CLF_DOM.conversationId() === forId;
    if (!forId || !current()) return;




    if (
      compactCapture &&
      compactCapture.conversationId === forId &&
      compactCapture.epoch === forEpoch
    ) {
      releaseCapture();
    }
    pressedAt = 0;
    nativeBusy = false;
    nativePhase = "";
    const reply = await ask({
      type: "compact",
      conversationId: forId,
      cancel: true,
    });
    if (!current()) return;
    if (reply && reply.ok === true && reply.data && reply.data.job)
      job = reply.data.job;
    else if (!reply || reply.ok !== true)
      localError = replyError(reply) || "Could not cancel compaction.";
    renderControl();
    void pullActivity();
  }

  function replyError(reply) {
    if (!reply) return "";
    const data = reply.data || {};
    if (data.message) return String(data.message).slice(0, 160);
    if (data.error === "session_not_recorded")
      return "This chat has no recorded local session yet.";
    if (data.error === "compaction_running")
      return "Another chat is compacting right now.";
    if (data.error === "turn_still_generating")
      return "Wait for this ChatGPT turn to finish first.";
    if (data.error) return String(data.error).slice(0, 160);
    if (reply.error === "app_not_found")
      return "Chat On Steroids is not running on this PC.";
    return reply.error ? String(reply.error).slice(0, 160) : "";
  }



  async function checkStatus() {
    const reply = await ask({ type: "status" });
    if (reply) {
      status = {
        connected: reply.connected === true,
        paired: reply.paired === true,
        disconnected: reply.disconnected === true,
      };
    }
    renderStreams();
    renderControl();
  }










  const OPENED_CONVERSATION = (() => {
    try {
      const match = /^\/c\/((?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64})/i.exec(
        decodeURIComponent(location.pathname),
      );
      return match ? match[1] : null;
    } catch {
      return null;
    }
  })();








  function markerId() {
    try {
      const fromQuery = new URLSearchParams(location.search).get("clf");
      if (fromQuery) return fromQuery;
      const hash = location.hash.startsWith("#")
        ? location.hash.slice(1)
        : location.hash;
      return new URLSearchParams(hash).get("clf");
    } catch {
      return null;
    }
  }


























  let commandAttempt = null;







  let commandReadinessInitialized = false;
  const commandReadinessWaiters = new Set();

  function notifyCommandReadiness() {
    for (const check of [...commandReadinessWaiters]) {
      try {
        check();
      } catch {


      }
    }
  }











  const RESUME_GOAL_STORAGE = "clf-resume-goal-v1";
  let resumeGoalPending = null;
  try {
    const restored = JSON.parse(
      sessionStorage.getItem(RESUME_GOAL_STORAGE) || "null",
    );
    if (
      restored &&
      typeof restored === "object" &&
      typeof restored.conversationId === "string" &&
      restored.conversationId.length > 0 &&
      restored.conversationId.length <= 256 &&
      typeof restored.commandId === "string" &&
      restored.commandId.length > 0 &&
      restored.commandId.length <= 200
    ) {
      resumeGoalPending = {
        conversationId: restored.conversationId,
        commandId: restored.commandId,
        turnId:
          typeof restored.turnId === "string" && restored.turnId
            ? restored.turnId.slice(0, 200)
            : null,
      };
    }
  } catch {


  }

  function clearResumeGoalPending() {
    resumeGoalPending = null;
    try {
      sessionStorage.removeItem(RESUME_GOAL_STORAGE);
    } catch {

    }
  }

  function persistResumeGoalPending() {
    try {
      sessionStorage.setItem(
        RESUME_GOAL_STORAGE,
        JSON.stringify(resumeGoalPending),
      );
    } catch {

    }
  }

  function rememberResumeGoalPending(conversation, commandId) {
    resumeGoalPending = {
      conversationId: conversation,
      commandId,
      turnId: null,
    };
    persistResumeGoalPending();
  }

  function bindResumeGoalTurn(localTurnId) {
    if (
      !resumeGoalPending ||
      resumeGoalPending.conversationId !== conversationId ||
      !localTurnId
    )
      return;
    if (resumeGoalPending.turnId && resumeGoalPending.turnId !== localTurnId) {


      clearResumeGoalPending();
      return;
    }
    if (!resumeGoalPending.turnId) {
      resumeGoalPending.turnId = localTurnId;
      persistResumeGoalPending();
    }
  }









  function revivalBlockers(target, allowDraft = false) {
    const blockers = [];
    if (!commandReadinessInitialized) blockers.push("readiness-uninitialized");
    if (!alive) blockers.push("document-not-alive");
    if (CLF_DOM.conversationId() !== target)
      blockers.push(`conversation=${CLF_DOM.conversationId()}`);
    if (generating) blockers.push("generating-flag");
    if (CLF_DOM.generating()) blockers.push("stop-button");
    if (pendingTools > 0) blockers.push(`pending-tools=${pendingTools}`);
    if (nativeBusy) blockers.push("native-busy");
    if (goalBusy) blockers.push("goal-busy");
    if (compactCapture) blockers.push("compact-capture");
    if (job && job.busy) blockers.push("job-busy");
    if (!(
      CLF_DOM.composerSubmitReady &&
      CLF_DOM.composerSubmitReady(allowDraft === true)
    ))
      blockers.push("composer-not-submit-ready");
    return blockers;
  }

  function revivalSubmitReady(target, allowDraft = false) {
    if (
      !commandReadinessInitialized ||
      !alive ||
      CLF_DOM.conversationId() !== target
    )
      return false;
    if (generating || CLF_DOM.generating()) return false;
    if (
      pendingTools > 0 ||
      nativeBusy ||
      goalBusy ||
      compactCapture ||
      (job && job.busy)
    )
      return false;
    return Boolean(
      CLF_DOM.composerSubmitReady &&
      CLF_DOM.composerSubmitReady(allowDraft === true),
    );
  }









  function waitForRevivalSubmitReady(target, attempt) {
    if (
      !target ||
      attempt?.cancelled ||
      !alive ||
      CLF_DOM.conversationId() !== target
    )
      return Promise.resolve(false);
    return new Promise((resolve) => {
      let observer = null;
      let done = false;
      let flushingReadyBoundary = false;
      let boundaryEntries = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        commandReadinessWaiters.delete(check);
        if (observer) observer.disconnect();
        resolve(value);
      };











      const readyEnough = () => {
        markDelivery(
          "data-clf-delivery-wait",
          revivalBlockers(target).join(" ") || "ready",
        );
        if (revivalSubmitReady(target)) return true;
        if (!revivalSubmitReady(target, true)) return false;
        const box = CLF_DOM.composer();
        const text = box ? (box.textContent || "").replace(/\s+/g, "") : "";
        return text !== "" && staleDraftHints.includes(text);
      };
      const check = () => {
        if (attempt?.cancelled || !alive || CLF_DOM.conversationId() !== target)
          return finish(false);
        if (!readyEnough() || flushingReadyBoundary) return;




        if (!boundaryEntries) boundaryEntries = new Set(queue);
        const pendingBoundary = () =>
          [...boundaryEntries].some((entry) => queue.includes(entry));
        if (!pendingBoundary()) return finish(true);
        flushingReadyBoundary = true;
        void (async () => {



          while (
            !attempt?.cancelled &&
            alive &&
            CLF_DOM.conversationId() === target &&
            readyEnough() &&
            pendingBoundary()
          ) {
            const durable = await flush();
            if (!durable) break;
          }
        })()
          .then(() => {
            flushingReadyBoundary = false;
            if (
              attempt?.cancelled ||
              !alive ||
              CLF_DOM.conversationId() !== target
            )
              return finish(false);
            if (readyEnough() && !pendingBoundary()) finish(true);
          })
          .catch(() => {


            flushingReadyBoundary = false;
          });
      };
      commandReadinessWaiters.add(check);
      try {
        observer = new MutationObserver(check);
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
        });
      } catch {


      }
      check();
    });
  }










  async function waitForDeferredRevivalCustody(id, target, attempt) {
    const handBackAt = Date.now() + CUSTODY_HANDBACK_MS;
    while (
      !attempt?.cancelled &&
      alive &&
      CLF_DOM.conversationId() === target
    ) {
      const reply = await ask({
        type: "defer_revival",
        id,
        conversationId: target,
      });
      markDelivery(
        "data-clf-delivery-wait",
        `custody:${JSON.stringify(reply)}`,
      );
      if (attempt?.cancelled) return false;
      if (
        reply &&
        reply.ok === true &&
        reply.deferred === true &&
        reply.preferredElsewhere !== true
      )
        return true;
      if (attempt?.cancelled || !alive || CLF_DOM.conversationId() !== target)
        return false;







      if (
        reply &&
        reply.preferredElsewhere === true &&
        Date.now() >= handBackAt
      )
        return true;
      await sleep(1000);
    }
    return false;
  }











  let commandJournalGate = false;













  function waitForComposer(timeoutMs = 12_000) {
    const current = CLF_DOM.composer();
    if (current && current.isConnected) return Promise.resolve(current);
    return new Promise((resolve) => {
      let timer = null;
      let observer = null;
      const finish = (value) => {
        if (timer !== null) clearTimeout(timer);
        if (observer) observer.disconnect();
        resolve(value);
      };
      const check = () => {
        const composer = CLF_DOM.composer();
        if (composer && composer.isConnected) finish(composer);
      };
      observer = new MutationObserver(check);
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
      timer = setTimeout(() => finish(null), timeoutMs);

      check();
    });
  }

  async function runCommand(
    id = markerId(),
    fromUrl = true,
    onClaim = null,
    options = {},
  ) {



    const source = fromUrl
      ? "url"
      : options.deferredRecovery === true
        ? "recovery"
        : "handoff";
    const prior = commandAttempt;
    const maySupersede =
      Boolean(id) &&
      prior &&
      prior.id !== id &&
      prior.source === "recovery" &&
      prior.phase === "waiting" &&
      source !== "recovery";
    if (maySupersede) {



      prior.cancelled = true;
      notifyCommandReadiness();
    }
    if (!id || (commandAttempt && !maySupersede)) {
      if (typeof onClaim === "function") onClaim(false);
      return;
    }
    const attempt = {
      id,
      source,
      phase: "waiting",
      step: "starting",
      cancelled: false,







      requireUrlMarker: fromUrl && options.requireUrlMarker !== false,
    };
    commandAttempt = attempt;





    const gateJournal =
      fromUrl &&
      (!OPENED_CONVERSATION ||
        (CLF_DOM.messages && CLF_DOM.messages().length === 0));
    if (gateJournal) commandJournalGate = true;
    let claimReported = false;
    const reportClaim = (claimed) => {
      if (claimReported) return;
      claimReported = true;
      if (typeof onClaim === "function") onClaim(claimed === true);
    };
    try {
      await deliverCommand(id, fromUrl, reportClaim, attempt);
    } finally {
      markDelivery(
        "data-clf-delivery-step",
        `${attempt.id}:ended-at:${attempt.step}`,
      );
      reportClaim(false);
      if (commandAttempt === attempt) commandAttempt = null;
      if (gateJournal) commandJournalGate = false;
      void flush();
    }
  }






  function markDeliveryStep(attempt, step) {
    attempt.step = step;
    markDelivery("data-clf-delivery-step", `${attempt.id}:${step}`);
  }








  function markDelivery(name, value) {
    if (document.documentElement.getAttribute(name) !== value)
      document.documentElement.setAttribute(name, value);
  }

  async function deliverCommand(
    id,
    fromUrl = true,
    reportClaim = () => undefined,
    attempt = null,
  ) {
















    const openingRoute = fromUrl
      ? OPENED_CONVERSATION
      : CLF_DOM.conversationId();




    if (
      fromUrl &&
      openingRoute &&
      CLF_DOM.messages &&
      CLF_DOM.messages().length === 0
    ) {
      if (attempt) markDeliveryStep(attempt, "waiting-transcript");
      await waitUntil(
        () => alive && CLF_DOM.messages().length > 0,
        TRANSCRIPT_RENDER_WAIT_MS,
      );
    }
    const openingHasAuthoredConversation =
      Boolean(openingRoute) &&
      Boolean(CLF_DOM.messages && CLF_DOM.messages().length > 0);



    let openedConversation =
      openingRoute && (!fromUrl || openingHasAuthoredConversation)
        ? openingRoute
        : null;
    let preallocatedFreshConversation =
      fromUrl && openingRoute && !openingHasAuthoredConversation
        ? openingRoute
        : null;
    if (
      CLF_DOM.conversationId() &&
      !openedConversation &&
      !preallocatedFreshConversation
    )
      return;





    if (fromUrl && openedConversation && commandJournalGate) {
      commandJournalGate = false;
      void flush();
    }





    if (openedConversation) {
      if (attempt) markDeliveryStep(attempt, "revival-custody");




      if (
        !(await waitForDeferredRevivalCustody(id, openedConversation, attempt))
      )
        return;
      if (attempt) markDeliveryStep(attempt, "revival-submit-ready");
      if (!(await waitForRevivalSubmitReady(openedConversation, attempt)))
        return;
    }
    if (attempt?.cancelled) return;






    if (attempt) attempt.phase = "redeeming";
    if (attempt) markDeliveryStep(attempt, "redeeming");
    const reply = await ask({
      type: "redeem",
      id,
      client: RUN_ID,
      ...(openedConversation ? { conversationId: openedConversation } : {}),
    });
    if (!reply || reply.ok !== true) {


      reportClaim(false);
      return;
    }
    const boot = reply.command;
    if (!boot) {


      if (openedConversation)
        void ask({
          type: "forget_revival",
          id,
          conversationId: openedConversation,
        });
      reportClaim(false);
      return;
    }
    if (attempt) markDeliveryStep(attempt, "redeemed");



    const target =
      typeof boot.conversationId === "string" && boot.conversationId
        ? boot.conversationId
        : null;





    if (rateLimitError()) {
      return void (await ask({
        type: "ack",
        id: boot.id,
        status: "failed",
        error: "chatgpt_rate_limited",
        ...(target ? { conversationId: target } : {}),
        client: RUN_ID,
      }));
    }






    if (attempt) attempt.phase = "claimed";
    if (attempt) markDeliveryStep(attempt, "claimed");
    reportClaim(true);

    const fail = (why) =>
      ask({
        type: "ack",
        id: boot.id,
        status: "failed",
        error: why,
        ...(target ? { conversationId: target } : {}),
        client: RUN_ID,
      });
    if (fromUrl && openedConversation && !target) {



      return;
    }
    if (!fromUrl && !target) {

      return void (await fail(
        "it was offered to a chat that already exists and it does not name one",
      ));
    }




    if (fromUrl && target && !openedConversation && openingRoute === target) {
      openedConversation = target;
      preallocatedFreshConversation = null;
      if (attempt) markDeliveryStep(attempt, "revival-submit-ready");
      if (!(await waitForRevivalSubmitReady(target, attempt))) return;
    }
    if (target && openedConversation !== target) {
      return void (await fail(
        `the page that was opened for it was showing a different conversation (route ${openingRoute || "none"}, ` +
          `${CLF_DOM.messages ? CLF_DOM.messages().length : 0} rendered messages, wanted ${target})`,
      ));
    }
    const freshRouteStillOwned = () => {
      const current = CLF_DOM.conversationId();
      if (!current) return true;
      if (
        preallocatedFreshConversation &&
        current === preallocatedFreshConversation
      )
        return true;




      if (
        !preallocatedFreshConversation &&
        CLF_DOM.messages &&
        CLF_DOM.messages().length === 0
      ) {
        preallocatedFreshConversation = current;
        return true;
      }
      return false;
    };
    if (!target && !freshRouteStillOwned()) {
      return void (await fail(
        "the marked fresh chat changed to an authored conversation before bootstrap send; nothing was sent",
      ));
    }
    const onTarget = () =>
      target ? CLF_DOM.conversationId() === target : freshRouteStillOwned();








    const stillOnTarget = () =>
      alive && (!attempt?.requireUrlMarker || markerId() === id) && onTarget();
    const failIfRetargeted = async () => {
      if (stillOnTarget()) return false;
      await fail(
        target
          ? "the chat this message was for changed before it was sent; nothing was sent"
          : "the marked fresh chat changed before bootstrap send; nothing was sent",
      );
      return true;
    };
    if (await failIfRetargeted()) return;






    if (attempt) markDeliveryStep(attempt, "activating-tab");
    await ask({ type: "activate_tab" }).catch(() => undefined);
    if (attempt) markDeliveryStep(attempt, "activated-tab");
    if (await failIfRetargeted()) return;




    const squeeze = (value) => (value || "").replace(/\s+/g, "");
    const expectedText = squeeze(boot.text);
    const staleDrafts = Array.isArray(boot.staleDrafts)
      ? boot.staleDrafts.filter((d) => typeof d === "string")
      : [];








    const existing = CLF_DOM.composer();
    const held = squeeze(existing ? existing.textContent : "");
    let alreadyTyped = false;
    if (held) {
      if (held === expectedText) {
        alreadyTyped = true;
      } else if (
        staleDrafts.includes(held) &&
        CLF_DOM.clearComposer &&
        CLF_DOM.clearComposer()
      ) {

      } else if (staleDrafts.includes(held)) {
        return void (await fail(
          "a stale app-typed draft could not be cleared from the composer",
        ));
      } else {
        return void (await fail(
          "the composer already holds something the user was writing",
        ));
      }
    }




    if (attempt) markDeliveryStep(attempt, "waiting-composer");
    const readyComposer = await waitForComposer();
    if (!readyComposer) {
      if (rateLimitError()) return void (await fail("chatgpt_rate_limited"));
      return void (await fail(
        "ChatGPT never exposed a usable composer for bootstrap",
      ));
    }
    if (await failIfRetargeted()) return;
    if (attempt) markDeliveryStep(attempt, "composer-ready");

    if (rateLimitError()) return void (await fail("chatgpt_rate_limited"));

    if (attempt) markDeliveryStep(attempt, "inserting");
    if (!alreadyTyped) {
      let inserted = CLF_DOM.insertPrompt(boot.text);
      if (!inserted) {






        const current = CLF_DOM.composer();
        const currentHeld = squeeze(current ? current.textContent : "");
        if (currentHeld === expectedText) {
          inserted = true;
          alreadyTyped = true;
        } else if (
          currentHeld &&
          staleDrafts.includes(currentHeld) &&
          CLF_DOM.clearComposer &&
          CLF_DOM.clearComposer()
        ) {
          inserted = CLF_DOM.insertPrompt(boot.text);
        }
      }
      if (!inserted) {
        if (rateLimitError()) return void (await fail("chatgpt_rate_limited"));
        const detail =
          CLF_DOM.insertPromptDebug &&
          typeof CLF_DOM.insertPromptDebug === "function"
            ? CLF_DOM.insertPromptDebug()
            : null;
        const diagnostic = detail
          ? JSON.stringify(detail).slice(0, 320)
          : "no editor diagnostic";
        return void (await fail(
          `ChatGPT refused the inserted text: ${diagnostic}`,
        ));
      }
    }
    if (attempt) attempt.step = alreadyTyped ? "draft-reused" : "inserted";






    await Promise.resolve();
    if (await failIfRetargeted()) return;
    let composer = CLF_DOM.composer();


    if (!composer || squeeze(composer.textContent) !== expectedText) {
      if (
        composer &&
        !(composer.textContent || "").trim() &&
        CLF_DOM.insertPrompt(boot.text)
      ) {
        await Promise.resolve();
        if (await failIfRetargeted()) return;
        composer = CLF_DOM.composer();
      }
      if (!composer || squeeze(composer.textContent) !== expectedText) {
        return void (await fail(
          "ChatGPT replaced the composer while inserting the bootstrap",
        ));
      }
    }



    composer = CLF_DOM.composer();
    if (!composer || squeeze(composer.textContent) !== expectedText) {
      return void (await fail(
        "the composer changed before bootstrap send; the draft was preserved",
      ));
    }
    if (await failIfRetargeted()) return;
    if (boot.workstreamActionId) {
      if (attempt) markDeliveryStep(attempt, "action-fence");
      const current = await ask({
        type: "redeem",
        id: boot.id,
        client: RUN_ID,
        ...(target ? { conversationId: target } : {}),
      });
      if (
        !current?.ok ||
        current.command?.workstreamActionId !== boot.workstreamActionId
      ) {
        const draft = CLF_DOM.composer();
        if (draft && squeeze(draft.textContent) === expectedText)
          CLF_DOM.clearComposer();
        return;
      }
      if (attempt) markDeliveryStep(attempt, "action-fence-ok");
      if (await failIfRetargeted()) return;
    }
    if (attempt) markDeliveryStep(attempt, "sending");
    if (!(await CLF_DOM.send())) {




      const wedged = CLF_DOM.composer();
      if (
        wedged &&
        squeeze(wedged.textContent) === expectedText &&
        CLF_DOM.clearComposer
      )
        CLF_DOM.clearComposer();
      const detail =
        CLF_DOM.sendDebug && typeof CLF_DOM.sendDebug === "function"
          ? CLF_DOM.sendDebug()
          : null;


      const diagnostic = detail
        ? JSON.stringify({
            sendButtonDisabled: detail.sendButtonDisabled,
            sendButtonPresent: detail.sendButtonPresent,
            activeComposer: detail.activeComposer,
            composerChars: detail.composerChars,
            ...detail,
          }).slice(0, 320)
        : "no send diagnostic";
      return void (await fail(
        `ChatGPT did not accept the bootstrap send: ${diagnostic}`,
      ));
    }
    if (attempt) markDeliveryStep(attempt, "sent");
    agent = boot.agent || null;
    agentCommandId = agent && typeof boot.id === "string" ? boot.id : null;
    workstreamCommandId =
      boot.workstreamActionId && typeof boot.id === "string" ? boot.id : null;








    if (target) {
      await ask({
        type: "ack",
        id: boot.id,
        status: "sent",
        conversationId: target,
        agent,
        client: RUN_ID,
      });
      return;
    }







    if (boot.type === "send" && boot.workstreamActionId) {
      const found = CLF_DOM.conversationId();
      if (attempt)
        attempt.step = found ? "acking-bound-send" : "acking-provisional-send";
      await ask({
        type: "ack",
        id: boot.id,
        status: "sent",
        ...(found ? { conversationId: found } : {}),
        agent,
        client: RUN_ID,
      });
      if (attempt) markDeliveryStep(attempt, "ack-queued");
      return;
    }





    for (let tries = 0; tries < 80; tries++) {
      await sleep(500);
      const found = CLF_DOM.conversationId();
      if (found) {
        const acknowledged = await ask({
          type: "ack",
          id: boot.id,
          status: "sent",
          conversationId: found,
          agent,
          client: RUN_ID,
        });




        if (
          boot.type === "resume" &&
          acknowledged &&
          acknowledged.ok === true
        ) {
          rememberResumeGoalPending(found, boot.id);
        }
        return;
      }
    }


    await ask({
      type: "ack",
      id: boot.id,
      status: "sent",
      agent,
      client: RUN_ID,
    });
  }



  const noteStopClick = (event) => {
    const stop = CLF_DOM.stopButton();
    if (stop && event.target instanceof Node && stop.contains(event.target))
      userStopped = true;
  };
  listen(document, "click", noteStopClick, true);

  const notePageHide = (event) => {


    void flush();




    if (event.persisted) return;


  };
  listen(window, "pagehide", notePageHide);

  function every(ms, fn) {
    const timer = setInterval(() => {
      if (!alive) {
        clearInterval(timer);
        return;
      }
      try {
        const result = fn();
        if (result && typeof result.catch === "function")
          result.catch(() => undefined);
      } catch {

      }
    }, ms);
  }

  let activityTimer = null;
  function scheduleActivityPull(delay = 0) {
    if (activityTimer !== null) return;
    activityTimer = setTimeout(
      async () => {
        activityTimer = null;
        if (!alive) return;
        try {
          await pullActivity();
        } catch {

        }
        const hidden =
          typeof document !== "undefined" &&
          document.visibilityState === "hidden";
        const active =
          generating ||
          nativeBusy ||
          Boolean(compactCapture) ||
          Boolean(job && job.busy) ||
          pendingTools > 0;



        const drafting =
          Boolean(goalDraft) ||
          goalPhase === "requesting" ||
          goalPhase === "drafting";
        scheduleActivityPull(
          drafting
            ? LIVE_ACTIVITY_MS
            : hidden
              ? HIDDEN_ACTIVITY_MS
              : generating
                ? LIVE_ACTIVITY_MS
                : active
                  ? ACTIVITY_MS
                  : IDLE_ACTIVITY_MS,
        );
      },
      Math.max(0, delay),
    );
  }



  function watchComposer() {
    try {
      const observer = new MutationObserver(() => {
        if (!alive) return;
        if (!control || !control.root.isConnected) injectControl();
        if (stagePanel && !stagePanel.root.isConnected) injectStage();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      rememberCleanup(() => observer.disconnect());
    } catch {

    }
  }


  if (globalThis.chrome && chrome.storage && chrome.storage.onChanged) {
    const storageChanged = (changes, areaName) => {
      if (!alive) return;
      if (areaName !== "local" || !changes) return;
      let changed = false;
      if (changes[RENDER_STREAM_KEY]) {
        const value = changes[RENDER_STREAM_KEY].newValue;
        RENDER_STREAM = value !== false;
        changed = true;
      }
      if (changes[SHOW_TIMES_KEY]) {
        SHOW_TIMES = changes[SHOW_TIMES_KEY].newValue === true;
        changed = true;
      }
      if (!changed) return;
      renderPreferenceReady = true;
      paint();
      renderStreams();
    };
    chrome.storage.onChanged.addListener(storageChanged);
    if (typeof chrome.storage.onChanged.removeListener === "function") {
      rememberCleanup(() =>
        chrome.storage.onChanged.removeListener(storageChanged),
      );
    }
  }


  if (globalThis.chrome && chrome.runtime && chrome.runtime.onMessage) {
    const runtimeMessage = (message, _sender, sendResponse) => {



      if (!alive) return false;
      if (!message || typeof message.type !== "string") return false;



      if (message.type === "clf-recorder-ping") {
        sendResponse({ ok: true, recorderVersion: RECORDER_VERSION });
        return false;
      }

      if (message.type === "clf-page-status") {
        sendResponse({
          ok: true,
          recorderVersion: RECORDER_VERSION,
          runId: RUN_ID,
          conversationId,
          agent,
          epoch,
          generating,
          turnId,
          generations: genCount,
          queued: queue.length,
          queueBytes,
          trace: [...trace.values()].slice(-8).reverse(),
          overwrite: RENDER_STREAM === true,
          painted,
          bridge: {
            connected: status.connected === true,
            paired: status.paired === true,
          },
          ...observed,
        });
        return false;
      }
      if (message.type === "clf-render-stream") {
        RENDER_STREAM = message.enabled !== false;
        renderPreferenceReady = true;
        paint();
        renderStreams();
        sendResponse({ ok: true, enabled: RENDER_STREAM });
        return false;
      }




      if (message.type === "clf-run-command") {
        const wanted = typeof message.id === "string" ? message.id : "";
        const conversation =
          typeof message.conversationId === "string"
            ? message.conversationId
            : "";
        if (
          !wanted ||
          !conversation ||
          CLF_DOM.conversationId() !== conversation
        ) {
          sendResponse({ ok: false, error: "wrong_conversation" });
          return false;
        }
        void runCommand(
          wanted,
          false,
          (claimed) => {
            sendResponse({ ok: true, claimed: claimed === true });
          },
          { deferredRecovery: message.deferredRecovery === true },
        );
        return true;
      }





      if (message.type === "clf-run-fresh-command") {
        const wanted = typeof message.id === "string" ? message.id : "";
        if (!wanted || CLF_DOM.conversationId()) {
          sendResponse({ ok: false, error: "not_fresh_chat" });
          return false;
        }
        sendResponse({ ok: true, accepted: true });
        void runCommand(wanted, true, null, { requireUrlMarker: false });
        return false;
      }
      if (message.type === "clf-command-debug") {
        sendResponse({
          ok: true,
          attempt: commandAttempt
            ? {
                id: commandAttempt.id,
                source: commandAttempt.source,
                phase: commandAttempt.phase,
                step: commandAttempt.step,
                cancelled: commandAttempt.cancelled === true,
              }
            : null,
          marker: markerId(),
          openedConversation: OPENED_CONVERSATION,
          conversation: CLF_DOM.conversationId(),
          composerReady: Boolean(
            CLF_DOM.composerSubmitReady && CLF_DOM.composerSubmitReady(true),
          ),
          pendingTools,
          managedWorkstream,
          rateLimited: rateLimitError(),
        });
        return false;
      }
      if (message.type === "clf-overwrite-now") {
        if (!renderStreamAllowed()) {
          sendResponse({ ok: false, error: "overwrite_disabled" });
          return false;
        }
        void pullActivity()
          .then(() => {
            paint();
            renderStreams();
            sendResponse({ ok: true, enabled: true });
          })
          .catch((err) =>
            sendResponse({
              ok: false,
              error: String(err && err.message ? err.message : err),
            }),
          );
        return true;
      }
      return false;
    };
    chrome.runtime.onMessage.addListener(runtimeMessage);
    if (typeof chrome.runtime.onMessage.removeListener === "function") {
      rememberCleanup(() =>
        chrome.runtime.onMessage.removeListener(runtimeMessage),
      );
    }
  }

















  const startupCommand = (async () => {
    let id = markerId();
    let requireUrlMarker = Boolean(id);
    if (!id) {
      if (!documentReady)
        documentReady = sendToWorker({
          type: "register_document",
          navigationEpoch: epoch,
        });
      const registered = await documentReady;
      if (!registered || registered.ok !== true) {
        documentReady = null;
        return null;
      }
      id =
        typeof registered.commandId === "string" && registered.commandId
          ? registered.commandId
          : null;
      requireUrlMarker = false;
    }




    if (id && !OPENED_CONVERSATION) {
      await runCommand(id, true, null, { requireUrlMarker });
    }
    return id;
  })();
  void startupCommand
    .catch(() => null)
    .then(async (startupCommandId) => {
      await loadRenderPreference();
      await checkStatus();
      await resumeOpenTurn().catch(() => undefined);
      await restoreCapture().catch(() => undefined);
      observe();
      commandReadinessInitialized = true;
      notifyCommandReadiness();
      injectControl();
      injectStage();
      if (startupCommandId && OPENED_CONVERSATION)
        void runCommand(startupCommandId);
    });

  syncTheme();
  wireTips();
  wireMenu();
  if (typeof globalThis.addEventListener === "function") {
    listen(globalThis, "wheel", notePresentationScrollInput, {
      capture: true,
      passive: true,
    });
    listen(globalThis, "touchmove", notePresentationScrollInput, {
      capture: true,
      passive: true,
    });
    listen(globalThis, "keydown", notePresentationScrollInput, true);
  }














  const HISTORY_RETRY_MS = 35_000;
  const HISTORY_RETRY_LIMIT = 6;
  const HISTORY_LOAD_ERROR = "Could not load this ChatGPT conversation";
  const historyRetry = { state: "idle", chat: null };


  function historyLoadErrorRetry() {
    for (const node of document.querySelectorAll(
      "main div, main p, main span",
    )) {
      if (
        node.children.length !== 0 ||
        (node.textContent || "").trim() !== HISTORY_LOAD_ERROR
      )
        continue;
      let scope = node.parentElement;
      for (let up = 0; scope && up < 4; up++, scope = scope.parentElement) {
        const button = [...scope.querySelectorAll("button")].find(
          (candidate) => (candidate.textContent || "").trim() === "Retry",
        );
        if (button) return button;
      }
      return null;
    }
    return null;
  }

  function historyThrottled(chat) {
    if (historyLoadErrorRetry()) return true;
    if (
      !globalThis.performance ||
      typeof performance.getEntriesByType !== "function"
    )
      return false;
    const path = `/backend-api/conversations/${chat}`;
    return performance
      .getEntriesByType("resource")
      .some(
        (entry) => entry.name.includes(path) && entry.responseStatus === 429,
      );
  }

  function recoverThrottledHistory() {
    const chat = CLF_DOM.conversationId();
    if (!chat || historyRetry.state === "scheduled") return;
    const key = `clf-history-retry:${chat}`;
    if (
      document.querySelector(
        '[data-talvt-turn-state], section[data-testid^="conversation-turn"]',
      )
    ) {
      if (sessionStorage.getItem(key) !== null) sessionStorage.removeItem(key);
      historyRetry.state = "idle";
      return;
    }
    if (!historyThrottled(chat)) return;
    const attempts = Number(sessionStorage.getItem(key) || 0);
    if (attempts >= HISTORY_RETRY_LIMIT) {
      if (historyRetry.state !== "exhausted") {
        historyRetry.state = "exhausted";
        emit({
          kind: "chat_error",
          text: `ChatGPT could not load this conversation (history read throttled, HTTP 429) through ${HISTORY_RETRY_LIMIT} retries; the account's history-read budget is exhausted. Retry later, when ChatGPT loads conversations again.`,
        });
      }
      return;
    }
    sessionStorage.setItem(key, String(attempts + 1));
    historyRetry.state = "scheduled";
    historyRetry.chat = chat;
    setTimeout(() => {
      historyRetry.state = "idle";
      if (CLF_DOM.conversationId() !== historyRetry.chat) return;
      const retry = historyLoadErrorRetry();
      if (retry) retry.click();
      else location.reload();
    }, HISTORY_RETRY_MS);
  }

  watchComposer();
  watchToolRows();
  watchTranscript();

  every(OBSERVE_MS, () => {
    recoverThrottledHistory();
    observe();
    syncTheme();
    injectControl();
    injectStage();



    paint();
    renderStreams();
    foldBootstrap();
  });
  scheduleActivityPull(ACTIVITY_MS);
  if (typeof document !== "undefined" && document.addEventListener) {
    const visibilityChanged = () => {
      if (document.visibilityState !== "visible") return;
      if (activityTimer !== null) clearTimeout(activityTimer);
      activityTimer = null;
      scheduleActivityPull(0);
    };
    listen(document, "visibilitychange", visibilityChanged);
  }
  every(STATUS_MS, checkStatus);





  recorderHandle.healthy = () => {
    if (!alive) return false;
    try {
      return (
        !!globalThis.chrome &&
        !!chrome.runtime &&
        typeof chrome.runtime.id === "string"
      );
    } catch {
      return false;
    }
  };
  recorderHandle.stop = () => {



    alive = false;
    if (activityTimer !== null) {
      clearTimeout(activityTimer);
      activityTimer = null;
    }
    cancelSettleCheck();
    for (const cleanup of stopCleanups.splice(0)) {
      try {
        cleanup();
      } catch {

      }
    }
    try {

      unpaint();
    } catch {

    }
    try {
      hideTip();
      if (tipNode) tipNode.remove();
      tipNode = null;
      closeMenu();
      if (menuNode) menuNode.remove();
      menuNode = null;
      removeStagePanel();
      if (control && control.root) control.root.remove();
      control = null;
    } catch {

    }
  };
})();
