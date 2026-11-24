import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

function browserFunction(file, name, globals) {
  const source = fs.readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8');
  const start = source.indexOf('  async function ' + name + '(');
  assert.ok(start >= 0);
  return vm.runInNewContext('(' + source.slice(start, source.indexOf('\n  }\n', start) + 4) + ')', globals);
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
