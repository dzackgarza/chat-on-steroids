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
await evaluate(worker, 'setTimeout(() => chrome.runtime.reload(), 0), "reload requested"');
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
await evaluate(currentWorker, 'setTimeout(() => chrome.runtime.reload(), 0), "reload requested"');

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
assert.match(failure.text, /Extension context invalidated/);
console.log(JSON.stringify({ observed: failure }));
