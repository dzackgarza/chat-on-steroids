import assert from 'node:assert/strict';

const DEVTOOLS = 'http://127.0.0.1:9222';
const FAILURE_KEY = 'clf-transport-failure';
const DEADLINE_MS = 45_000;
const POLL_MS = 1_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function targets() {
  const response = await fetch(`${DEVTOOLS}/json/list`);
  assert.equal(response.status, 200, `DevTools responded ${response.status}`);
  return response.json();
}

async function evaluate(target, expression) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let expire;
  const expired = new Promise((_, reject) => {
    expire = setTimeout(() => reject(new Error('DevTools evaluation exceeded 30 seconds')), 30_000);
  });
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      }),
      expired,
    ]);
    const answer = new Promise((resolve, reject) => {
      const listener = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        socket.removeEventListener('message', listener);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      };
      socket.addEventListener('message', listener);
    });
    socket.send(JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true },
    }));
    const result = await Promise.race([answer, expired]);
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result?.value;
  } finally {
    clearTimeout(expire);
    socket.close();
  }
}

const list = await targets();
const page = list.find((target) => target.type === 'page' && target.url === 'https://chatgpt.com/robots.txt');
assert.ok(page, 'The lightweight ChatGPT extension host page must be open');
const worker = list.find((target) => target.type === 'service_worker' && target.url.endsWith('/background.js'));
assert.ok(worker, 'The installed extension service worker must be live');

console.log('clearing transport evidence');
await evaluate(page, `sessionStorage.removeItem(${JSON.stringify(FAILURE_KEY)}), true`);
console.log('installing the edited extension');
await evaluate(worker, 'chrome.runtime.reload(), "reload requested"');
await evaluate(page, 'setTimeout(() => location.reload(), 0), true');
console.log('waiting for the recorder to initialize');
let recorderReady = false;
const installDeadline = Date.now() + DEADLINE_MS;
while (!recorderReady && Date.now() < installDeadline) {
  await sleep(POLL_MS);
  try {
    recorderReady = await evaluate(page, 'document.readyState === "complete" && document.documentElement.hasAttribute("data-clf-theme")');
  } catch (error) {
    if (!String(error).includes('Inspected target navigated or closed')) throw error;
  }
}
if (!recorderReady) {
  const state = await evaluate(page, `JSON.stringify({ readyState: document.readyState, theme: document.documentElement.getAttribute("data-clf-theme"), title: document.title, text: document.body?.innerText.slice(0, 500) })`);
  throw new Error(`The edited recorder did not initialize: ${state}`);
}
console.log('clearing installation-time evidence');
await evaluate(page, `sessionStorage.removeItem(${JSON.stringify(FAILURE_KEY)}), true`);
const currentWorker = (await targets()).find((target) => target.type === 'service_worker' && target.url.endsWith('/background.js'));
assert.ok(currentWorker, 'The reloaded extension service worker must be live');
console.log('invalidating the installed recorder');
await evaluate(currentWorker, 'chrome.runtime.reload(), "reload requested"');

let raw = null;
console.log('waiting for transport-failure evidence');
const deadline = Date.now() + DEADLINE_MS;
while (!raw && Date.now() < deadline) {
  await sleep(POLL_MS);
  raw = await evaluate(page, `sessionStorage.getItem(${JSON.stringify(FAILURE_KEY)})`);
}
assert.ok(raw, `The real extension reloader produced no ${FAILURE_KEY} evidence in the affected page`);
const failure = JSON.parse(raw);
assert.equal(typeof failure.time, 'number');
assert.equal(typeof failure.operation, 'string');
assert.ok(failure.operation.length > 0);
assert.ok(failure.text.length > 0, 'The original browser exception text must be preserved');
console.log(JSON.stringify({ observed: failure }));
console.log('evidence available to the replacement recorder', await evaluate(page, `sessionStorage.getItem(${JSON.stringify(FAILURE_KEY)})`));

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});
let nextId = 1;
const pending = new Map();
let paused = null;
const scripts = [];
socket.addEventListener('message', (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id) {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
    return;
  }
  if (message.method === 'Debugger.scriptParsed' && message.params.url.endsWith('/content.js')) scripts.push({ id: message.params.scriptId, url: message.params.url });
  if (message.method === 'Debugger.paused') paused = message.params;
});
function command(method, params = {}) {
  const id = nextId++;
  const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  socket.send(JSON.stringify({ id, method, params }));
  return result;
}
await command('Debugger.enable');
await command('Runtime.evaluate', { expression: 'setTimeout(() => location.reload(), 0), true', returnByValue: true });
const scriptDeadline = Date.now() + 45_000;
while (scripts.length === 0 && Date.now() < scriptDeadline) await sleep(100);
assert.ok(scripts.length > 0, 'Chrome did not parse the live recorder');
const script = scripts.at(-1);
const possible = await command('Debugger.getPossibleBreakpoints', {
  start: { scriptId: script.id, lineNumber: 450, columnNumber: 0 },
  end: { scriptId: script.id, lineNumber: 475, columnNumber: 0 },
});
assert.ok(possible.locations.length > 0, 'Chrome exposes no executable queue-emission location');
console.log('queue breakpoint candidates', possible.locations);
await command('Debugger.setBreakpointByUrl', {
  url: script.url,
  lineNumber: possible.locations[0].lineNumber,
  columnNumber: possible.locations[0].columnNumber,
});
await command('Runtime.evaluate', { expression: 'setTimeout(() => location.reload(), 0), true', returnByValue: true });
const pauseDeadline = Date.now() + 45_000;
while (!paused && Date.now() < pauseDeadline) await sleep(100);
assert.ok(paused, `The real queue did not reach its recovery observation breakpoint; parsed recorders: ${JSON.stringify(scripts)}`);
await command('Debugger.removeBreakpoint', { breakpointId: paused.hitBreakpoints[0] });
const callFrame = paused.callFrames.find((frame) => frame.functionName === 'emit') ?? paused.callFrames[0];
const pressure = await command('Debugger.evaluateOnCallFrame', {
  callFrameId: callFrame.callFrameId,
  expression: `(() => {
    alive = false;
    emit({ kind: 'user_message', time: Date.now(), messageId: 'queue-essential-witness', text: 'retained essential observation' });
    for (let index = 0; index < 450; index++) emit({ kind: 'page_tool', time: Date.now(), text: 'replaceable-' + index });
    const kinds = queue.map((entry) => entry.event.kind);
    return {
      count: queue.length,
      essentialRetained: queue.some((entry) => entry.event.kind === 'user_message' && entry.event.messageId === 'queue-essential-witness'),
      explicitGap: queue.some((entry) => queueGapKeys.has(entry) && entry.event.kind === 'chat_error'),
      replaceableCount: kinds.filter((kind) => kind === 'page_tool').length,
      kinds: [...new Set(kinds)]
    };
  })()`,
  returnByValue: true,
});
await command('Debugger.resume');
socket.close();
await evaluate(page, 'setTimeout(() => location.reload(), 0), true');
console.log(JSON.stringify({ queuePressure: pressure.result.value }));
assert.equal(pressure.result.value.essentialRetained, true, 'Queue pressure discarded the essential user observation');
assert.equal(pressure.result.value.explicitGap, true, 'Queue pressure did not retain its explicit loss marker');
assert.ok(pressure.result.value.replaceableCount > 0, 'The queue discarded every replaceable witness instead of applying pressure to the real queue');
