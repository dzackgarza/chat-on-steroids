import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

function browserFunction(file, name, globals) {
  const source = fs.readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8');
  const match = source.match(new RegExp('^( *)async function ' + name + '\\(', 'm'));
  assert.ok(match);
  const close = '\n' + match[1] + '}';
  const end = source.indexOf(close + '\n', match.index) + close.length;
  return vm.runInNewContext('(' + source.slice(match.index, end) + ')', globals);
}

test('a refused handoff cancels the active compaction', async () => {
  const requests = [];
  const state = { alive: true, conversationId: 'a', epoch: 1, turnId: null,
    renderControl() {}, sleep() {}, rememberCapture() {}, releaseCapture() {}, pullActivity() {},
    ask: async request => requests.push(request),
    CLF_DOM: { conversationId: () => 'a', composer: () => ({textContent:'handoff'}),
      insertPrompt: () => true, send: async () => false } };
  await browserFunction('content.js','runNativeCompaction',state)('handoff','token');
  assert.ok(requests.some(request => request.cancel));
});

for (const scenario of ['empty composer', 'remounted old message', 'wrong conversation', 'new matching message']) {
  test(`existing-chat send evidence: ${scenario}`, async () => {
    const box = { textContent: 'wake up' };
    let conversation = 'a';
    const messages = [{ id: 'old', node: {}, role: 'user', text: 'wake up' }];
    const button = { click() {
      box.textContent = '';
      if (scenario === 'remounted old message') messages[0].node = {};
      if (scenario === 'wrong conversation') conversation = 'b';
      if (scenario === 'new matching message' || scenario === 'wrong conversation')
        messages.push({ id: 'new', node: {}, role: 'user', text: 'wake up' });
    } };
    const state = { composer: () => box, conversationId: () => conversation, generating: () => false,
      stopButton: () => null, messages: () => messages, SEND: 'button', clearTimeout() {},
      setTimeout: fn => setImmediate(fn), MutationObserver: class { observe() {} disconnect() {} },
      document: { querySelector: () => button } };
    const sent = await browserFunction('chatgpt-dom.js', 'send', state)();
    assert.equal(sent, scenario === 'new matching message');
  });
}

test('a refused Goal message reports its delivery outcome to the app', async () => {
  const receipts = [];
  const state = {goalDraft:{conversationId:'a',token:'t',stage:'ready',reply:'next'},
    conversationId:'a',goalBusy:false,goalTypingSince:0,goalUsable:()=>true,goalWasSpent:()=>false,rememberGoalSpent(){},
    generating:false, compactCapture:null,nativeBusy:false,job:null,renderControl(){},injectStage(){},sleep(){},
    ask:async receipt=>receipts.push(receipt),
    CLF_DOM:{conversationId:()=> 'a',generating:()=>false, insertPrompt:()=>true,send:async()=>false}};
  await browserFunction('content.js','maybeSendGoalReply',state)();
  assert.equal(receipts.at(-1)?.outcome,'unconfirmed');
});

test('the native power slider can select Extra High from the model-labeled Pro option', async () => {
  let open = false;
  let index = 4;
  const labels = ['Extra High', 'Pro'];
  const selected = () => labels[index - 3];
  const slider = { getAttribute: name => name === 'aria-valuenow' ? String(index) : null };
  const power = {
    getAttribute: name => name === 'aria-describedby' ? 'position help' : null,
    querySelector: selector => selector === '[role="slider"]' ? slider : null,
    focus() {},
    dispatchEvent({ key }) {
      if (key === 'ArrowLeft') index--;
      if (key === 'Escape') open = false;
    }
  };
  const menu = {
    querySelector(selector) {
      if (selector === '[aria-label="Power"]') return power;
      if (selector === '[aria-label="Select model"]') return { innerText: index === 4 ? '6\nPro' : selected() };
      return null;
    }
  };
  const picker = { getAttribute: () => null, dispatchEvent() { open = true; } };
  const globals = {
    modelPicker: () => picker, powerMenu: () => open ? menu : null,
    thinkingEffort: () => open ? 'Thinking effort' : index === 4 ? '6 Pro' : selected(),
    document: {getElementById: id => ({textContent: id === 'position'
      ? selected() + ', ' + (index + 1) + ' of 5.' : 'Use Left and Right arrow keys to adjust power'})},
    PointerEvent: class {}, KeyboardEvent: class {constructor(type, options) {this.key = options.key;}}, setTimeout
  };
  assert.equal(await browserFunction('chatgpt-dom.js', 'requireThinkingEffort', globals)(
    'Extra High', () => true), true);
  assert.equal(globals.thinkingEffort(), 'Extra High');
});

test('the fresh composer waits for its native model picker to become usable', async () => {
  const picker = {disabled: true, getAttribute: () => null};
  const globals = {modelPicker: () => picker, thinkingEffort: () => picker.disabled ? 'Instant' : 'Extra High',
    powerMenu: () => null, setTimeout};
  const hydrated = setTimeout(() => { picker.disabled = false; }, 50);
  try {
    assert.equal(await browserFunction('chatgpt-dom.js', 'requireThinkingEffort', globals)(
      'Extra High', () => true), true);
  } finally {
    clearTimeout(hydrated);
  }
});

test('a frozen conversation keeps its tab while the marked replacement has no document', async () => {
  const removed = [];
  const existing = { id: 4, url: 'https://chatgpt.com/c/original' };
  const globals = {
    load: async () => {}, CHATGPT_TAB_URLS: [], chrome: {tabs: {query: async () => [existing]}},
    conversationForTab: () => 'original', rememberPreferredRevival: async () => {},
    probeTab: async () => 'frozen', clearRevivalPreference: async () => {},
    closeStaleDuplicates: async (_conversation, ids) => removed.push(...ids)
  };
  await browserFunction('background.js', 'reuseOpenChatTab', globals)(5, 'original', 'scheduled');
  assert.deepEqual(removed, []);
});
