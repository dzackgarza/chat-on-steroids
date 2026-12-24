import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, beforeEach, test } from 'node:test';
import {
  base,
  chord,
  click,
  closePage,
  command,
  env,
  evaluate,
  fake,
  hover,
  node,
  onlyPrivateOrigin,
  openPage,
  operationPosts,
  origin,
  pause,
  requests,
  resetView,
  say,
  screenshot,
  until,
  withReplica,
} from './browser-chat-spike-page.js';

const now = Math.floor(Date.now() / 1000);
const openDatabase = () => new DatabaseSync(path.join(path.resolve(env('COS_SPIKE_DATA')), 'chat-on-steroids/browser-chat/spike-account.sqlite'));
const readTime = (id: string) => {
  const database = openDatabase();
  const { read_at } = database.prepare('select read_at from chat where id = ?').get(id) as { read_at: string };
  database.close();
  return read_at;
};
const words = (value: string) => ({ content_type: 'text', parts: [value] });
type Tree = [string, string | null, object | null][];
type Fixture = {
  id: string;
  title: string;
  created: number;
  current: string;
  end: string;
  tree: Tree;
  held: boolean;
  archived: boolean;
};
const made = (suffix: string, title: string, age: number, current: string, end: string, tree: Tree, { held = true, archived = false } = {}): Fixture => ({
  id: `c0de0000-0000-4000-8000-000000000${suffix}`,
  title: `Fixture stats ${title}`,
  created: now - age,
  current,
  end,
  tree,
  held,
  archived,
});
const at = (seconds: number) => ({ create_time: now - seconds });
const plain = (prefix: string, end: string, times: [object, object]): Tree => [
  ['root', null, null],
  [`${prefix}-ask`, 'root', say(`${prefix}-ask`, 'user', words(`Fixture question of ${prefix}.`), times[0])],
  [`${prefix}-answer`, `${prefix}-ask`, say(`${prefix}-answer`, 'assistant', words(end), times[1])],
];
const branches = made('601', 'branches', 90_000, 'b-answer-2', 'Answer of the shown branch.', [
  ['root', null, null],
  ['b-ask', 'root', say('b-ask', 'user', words('First question of the branches.'), at(5000))],
  ['b-answer', 'b-ask', say('b-answer', 'assistant', words(`Long answer: ${'lattice '.repeat(1500)}`), at(4000))],
  ['b-other', 'b-answer', say('b-other', 'user', words('Question of the hidden branch.'), at(300))],
  ['b-other-answer', 'b-other', say('b-other-answer', 'assistant', words('Answer of the hidden branch.'), at(200))],
  ['b-ask-2', 'b-answer', say('b-ask-2', 'user', words('Second question of the branches.'), at(3000))],
  ['b-answer-2', 'b-ask-2', say('b-answer-2', 'assistant', words('Answer of the shown branch.'), at(2900))],
]);
const tools = made('602', 'tools', 180_000, 't-answer', 'The product is 42.', [
  ['root', null, null],
  ['t-ask', 'root', say('t-ask', 'user', words('Compute the product.'), at(9000))],
  [
    't-think',
    't-ask',
    say(
      't-think',
      'assistant',
      {
        content_type: 'thoughts',
        thoughts: [{ summary: 'Plan', content: 'Use the interpreter.' }],
      },
      at(8990),
    ),
  ],
  ['t-call', 't-think', say('t-call', 'assistant', { content_type: 'code', text: 'print(6 * 7)' }, { ...at(8980), recipient: 'python' })],
  ['t-result', 't-call', say('t-result', 'tool', { content_type: 'execution_output', text: '42' }, at(8970))],
  ['t-answer', 't-result', say('t-answer', 'assistant', words('The product is 42.'), at(8960))],
]);
const partial = made('603', 'partial', 270_000, 'p-answer', 'Reply after the missing part.', [
  ['p-ask', 'not-stored', say('p-ask', 'user', words('Question after the missing part.'), at(7000))],
  ['p-answer', 'p-ask', say('p-answer', 'assistant', words('Reply after the missing part.'), at(6900))],
]);
const cleared = made('604', 'cleared', 360_000, 'c-answer', 'Answer of the cleared chat.', plain('c', 'Answer of the cleared chat.', [at(6000), at(5900)]), { held: false });
const untimed = made('605', 'untimed', 450_000, 'n-answer', 'Answer with no time.', plain('n', 'Answer with no time.', [{}, {}]));
const archived = made('606', 'archived', 540_000, 'a-answer', 'Answer of the archived chat.', plain('a', 'Answer of the archived chat.', [at(8000), at(7900)]), {
  archived: true,
});
const unread = made('607', 'unread', 630_000, 'u-answer', 'Answer of the unread chat.', plain('u', 'Answer of the unread chat.', [at(6500), at(6400)]), { held: false });
const removed = made('608', 'removed', 720_000, 'r-answer', 'Answer of the removed chat.', plain('r', 'Answer of the removed chat.', [at(100), at(50)]));
const inProject = [branches, tools, partial, cleared];
const listed = [...inProject, untimed];
const fixtures = [...listed, archived, unread];
const projectName = 'Fixture stats project';
let project = '';
type Place = { title: string; id: string; chats: Fixture[]; within: Fixture[] };
const placeOf = (name: string, chats: Fixture[], within: Fixture[] = []): Place => ({ title: `Fixture stats ${name}`, id: '', chats, within });
const subTree = placeOf('sub-project', [tools, partial, cleared]);
const tree = placeOf('tree', [branches, archived], subTree.chats);
const unreadProject = placeOf('unread project', [unread]);
const untimedProject = placeOf('untimed project', [untimed]);
const emptyProject = placeOf('empty project', []);
const places = [tree, subTree, unreadProject, untimedProject, emptyProject];

const store = (chat: Fixture) =>
  withReplica((replica) => {
    replica.storeBody(
      {
        conversation_id: chat.id,
        title: chat.title,
        create_time: chat.created,
        update_time: now + 1000 - [...fixtures, removed].indexOf(chat),
        is_archived: chat.archived,
        current_node: chat.current,
        mapping: Object.fromEntries(
          chat.tree.map(([id, parent, message]) => [
            id,
            node(
              id,
              parent,
              chat.tree.filter(([, other]) => other === id).map(([child]) => child),
              message,
            ),
          ]),
        ),
      },
      'fixture',
      {},
    );
    if (!chat.held) replica.clear('chat', chat.id);
  });
const place = (chats: Fixture[], target: string | null) =>
  withReplica((replica) =>
    replica.organize({
      kind: 'chat.place',
      chats: chats.map(({ id }) => id),
      project: target,
      position: null,
    }),
  );
const placeProjects = () => {
  for (const { id, chats } of places) if (chats.length) place(chats, id);
};
const view = (value: { unread?: Fixture[]; pins?: Fixture[] }) =>
  withReplica((replica) =>
    replica.setMeta(
      'view',
      JSON.stringify({
        theme: 'system',
        ctrlEnterToSend: false,
        power: null,
        unread: (value.unread ?? []).map(({ id }) => ({ id, at: Date.now() })),
        pins: (value.pins ?? []).map(({ id }, index) => ({
          kind: 'chat',
          id,
          at: Date.now() - index,
        })),
      }),
    ),
  );

type Stats = {
  createdAt: string;
  turns: number | null;
  tokens: number | null;
  lastMessage: number | null;
};
const fetched = (route: string) =>
  evaluate(
    `(async () => { const response = await fetch(${JSON.stringify(route)}, { headers: { 'x-cos-chat': document.querySelector('meta[name=cos-chat-nonce]').content } }); if (!response.ok) throw new Error(response.status); return response.json(); })()`,
  );
const tiktoken = `
import json, sys, tiktoken
encoding = tiktoken.get_encoding("o200k_base")
print(json.dumps([sum(len(encoding.encode(text, disallowed_special=())) for text in texts) for texts in json.load(sys.stdin)]))
`;
type Shown = {
  currentId: string;
  messages: {
    id: string;
    parentId: string | null;
    text: string;
    steps: { kind: string; text?: string; arguments?: string }[];
  }[];
};
const shownMessages =
  `[...document.querySelectorAll('div[id^="message-"]')].filter(el => el.getClientRects().length)`;
let known: Map<string, Stats> | null = null;
async function oracle() {
  if (known) return known;
  const held = fixtures.filter((chat) => chat.held);
  const turns: number[] = [];
  const texts: string[][] = [];
  const times: (number | null)[] = [];
  for (const chat of held) {
    await settle();
    await command('Page.navigate', { url: `${origin}/c/${chat.id}` });
    await until(`thread of ${chat.title}`, `${shownMessages}.some(el => el.textContent.includes(${JSON.stringify(chat.end)}))`);
    turns.push(Number(await evaluate(`[...document.querySelectorAll('.user-message')].filter(el => el.getClientRects().length).length`)));
    const { currentId, messages } = (await fetched(`/api/chat?id=${chat.id}`)) as Shown;
    const byId = new Map(messages.map((message) => [message.id, message]));
    const branch: Shown['messages'] = [];
    for (let message = byId.get(currentId); message; message = message.parentId === null ? undefined : byId.get(message.parentId)) branch.push(message);
    texts.push(branch.flatMap((message) => [message.text, ...message.steps.map((step) => (step.kind === 'call' ? step.arguments! : step.text!))]));
    const onBranch = new Set(branch.map(({ id }) => id));
    const stamps = chat.tree
      .filter(([id]) => onBranch.has(id))
      .map(([, , message]) => (message as { create_time?: number }).create_time)
      .filter((time) => time !== undefined);
    times.push(stamps.length ? Math.max(...stamps) : null);
  }
  const tokens = JSON.parse(
    execFileSync('uvx', ['--from', 'tiktoken', 'python', '-c', tiktoken], {
      input: JSON.stringify(texts),
      encoding: 'utf8',
    }),
  ) as number[];
  known = new Map(
    fixtures.map((chat) => {
      const index = held.indexOf(chat);
      const createdAt = new Date(chat.created * 1000).toISOString();
      return [
        chat.id,
        index < 0
          ? { createdAt, turns: null, tokens: null, lastMessage: null }
          : {
              createdAt,
              turns: turns[index]!,
              tokens: tokens[index]!,
              lastMessage: times[index]!,
            },
      ];
    }),
  );
  for (const chat of fixtures) console.log(chat.title, JSON.stringify(known.get(chat.id)));
  return known;
}

const inPage = (expression: string) => evaluate(expression) as Promise<string>;
const shownTime = (value: string | number) => inPage(`new Date(${JSON.stringify(value)}).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })`);
const shownNumber = (value: number) => inPage(`(${value}).toLocaleString()`);
async function expected(chat: Fixture, held = chat.held) {
  const stats = (await oracle()).get(chat.id)!;
  const created = ['Created', await shownTime(stats.createdAt)];
  if (!held)
    return {
      title: chat.title,
      rows: [created],
      line: 'Turns, tokens and last message: not read yet',
      foot: null,
    };
  const least = chat === partial ? 'at least ' : '';
  const read = `ounted from the copy read at ${await shownTime(readTime(chat.id))}`;
  return {
    title: chat.title,
    rows: [
      ['Turns', `${least}${await shownNumber(stats.turns!)}`],
      ['Tokens', `${least}${await shownNumber(stats.tokens!)}`],
      created,
      ['Last message', stats.lastMessage === null ? 'not known' : `${least}${await shownTime(stats.lastMessage * 1000)}`],
    ],
    line: null,
    foot: chat === partial ? `Partly loaded. C${read}` : `C${read}`,
  };
}

async function expectedProject(item: Place) {
  const known = await oracle();
  const chats = [...item.chats, ...item.within];
  const read = chats.filter(({ held }) => held);
  const values = read.map(({ id }) => known.get(id)!);
  const sum = (key: 'turns' | 'tokens') => values.reduce((total, value) => total + value[key]!, 0);
  const times = values.map(({ lastMessage }) => lastMessage).filter((time) => time !== null);
  return {
    chats: chats.length,
    read: read.length,
    partial: read.filter((chat) => chat === partial).length,
    turns: sum('turns'),
    tokens: sum('tokens'),
    firstChat: chats.length ? chats.map(({ id }) => known.get(id)!.createdAt).sort()[0]! : null,
    lastMessage: times.length ? Math.max(...times) : null,
  };
}
const projectFoot = 'Counts cover the chats that this copy holds, sub-projects included.';
async function expectedCard(item: Place) {
  const stats = await expectedProject(item);
  const shown = { title: item.title, foot: projectFoot };
  if (!stats.chats) return { ...shown, rows: [], line: 'No chats' };
  const chats = ['Chats', await shownNumber(stats.chats)];
  const read = ['Read', await shownNumber(stats.read)];
  const first = ['First chat', await shownTime(stats.firstChat!)];
  if (!stats.read) return { ...shown, rows: [chats, read, first], line: 'Turns, tokens and last message: not read yet' };
  const least = stats.read < stats.chats || stats.partial ? 'at least ' : '';
  return {
    ...shown,
    rows: [
      chats,
      ...(stats.read < stats.chats ? [read] : []),
      ['Turns', `${least}${await shownNumber(stats.turns)}`],
      ['Tokens', `${least}${await shownNumber(stats.tokens)}`],
      first,
      ['Last message', stats.lastMessage === null ? 'not known' : `${least}${await shownTime(stats.lastMessage * 1000)}`],
    ],
    line: null,
  };
}

const surfaces = "[...document.querySelectorAll('[data-link-preview-content]')]";
const cards = `[...document.querySelectorAll('[data-chat-stats], [data-project-stats]')].map(card => ({
  title: card.querySelector('[data-stats-title]').textContent.trim(),
  rows: [...card.querySelectorAll('dl > div')].map(item => [item.querySelector('dt').textContent.trim(), item.querySelector('dd').textContent.trim()]),
  line: card.querySelector('[data-stats-line]')?.textContent.trim() ?? null,
  foot: card.querySelector('[data-stats-foot]')?.textContent.trim() ?? null,
}))`;
const cardOf = (chat: { title: string }) => `${cards}.length === 1 && ${cards}[0].title === ${JSON.stringify(chat.title)}`;
const noCard = `${surfaces}.length === 0`;
const escape = () => chord('Escape', 'Escape', 27, 0);
const leave = async () => {
  const outside = (await evaluate(
    "(() => { const row = document.querySelector('[data-link-preview-trigger][data-state=open]')?.getBoundingClientRect(); return row ? [[row.x + row.width / 2, row.y - 2]] : []; })()",
  )) as [number, number][];
  for (const [x, y] of [...outside, [1, 1]])
    await command('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x!,
      y: y!,
      button: 'none',
    });
  await until('no card', noCard);
};
async function settle() {
  for (const deadline = Date.now() + 20_000; ; await pause(100)) {
    const count = requests.length;
    const busy = requests.some(({ status, error }) => status === null && error === null);
    if (!busy) {
      await pause(300);
      if (requests.length === count) return;
    }
    assert(Date.now() < deadline, 'The page did not become quiet in 20 seconds.');
  }
}
const present = (label: string, element: string) => until(label, `Boolean(${element})`);
const scroll = async (element: string) => {
  await evaluate(`${element}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await pause(300);
};
async function hoverRow(
  label: string,
  element: string,
  values: { title: string; rows: string[][]; line: string | null; foot: string | null },
  shot: string,
  check?: () => Promise<void>,
) {
  await leave();
  await present(`${label}: row of ${values.title}`, element);
  await scroll(element);
  await settle();
  const start = requests.length;
  await hover(element);
  await until(`${label}: card of ${values.title}`, cardOf(values));
  assert.deepEqual(await evaluate(`${cards}[0]`), values, label);
  assert.equal(await evaluate(`${surfaces}.length`), 1, `${label}: a second preview.`);
  await check?.();
  if (shot) await screenshot(shot);
  await leave();
  assert.deepEqual(
    requests.slice(start).map(({ method, url }) => `${method} ${url}`),
    [],
    `${label}: a request during the hover of ${values.title}.`,
  );
}
async function hoverCard(label: string, element: string, chat: Fixture, { held = chat.held, shot = '' } = {}) {
  await hoverRow(label, element, await expected(chat, held), shot, async () => {
    assert.equal(
      await evaluate(`document.querySelector('[data-chat-stats]').textContent.includes(${JSON.stringify(chat.end)})`),
      false,
      `${label}: the card shows message text.`,
    );
    if (held) assert.equal(await evaluate("document.querySelectorAll('[data-chat-stats] dd')[1].getAttribute('title')"), 'o200k_base tokens of the text of this branch');
  });
}
const hoverProjects = async (label: string, element: (item: Place) => string) => {
  for (const item of places) await hoverRow(label, element(item), await expectedCard(item), `${label.replaceAll(' ', '-')}-${item.title.replaceAll(' ', '-')}-1440`);
};

const width = (value: number) =>
  command('Emulation.setDeviceMetricsOverride', {
    width: value,
    height: 900,
    deviceScaleFactor: 1,
    mobile: value < 768,
  });
const goHome = async () => {
  await settle();
  await evaluate("localStorage.removeItem('cosLastChat')");
  await command('Page.navigate', { url: `${origin}/?fresh=${Date.now()}` });
  await until('new-chat screen', `location.search.includes('fresh') || location.pathname === '/'`);
  await until('loaded page', "document.readyState === 'complete' && Boolean(document.querySelector('#chat-input'))");
  await settle();
};
const showSidebar = async () => {
  const button = "document.querySelector('#sidebar-open-button, nav button[aria-label=\"Open Sidebar\"]')";
  if (await evaluate(`Boolean(${button})`)) await click(button);
  await present('open sidebar', "document.querySelector('#sidebar-search-button')");
};
const projectRow = (chat: Fixture) => `document.querySelector('#sidebar-folders-content a[href="/c/${chat.id}"]')`;
const recentRow = (chat: Fixture) => `document.querySelector('#sidebar-chats-content a[href="/c/${chat.id}"]')`;
const openFolders = async () => {
  await showSidebar();
  if (!(await evaluate("Boolean(document.querySelector('#sidebar-folders-content'))"))) await click("document.querySelector('#sidebar-folders-button')");
};
const openProjectRows = async () => {
  await openFolders();
  await present('project row', `document.querySelector('#folder-${project}-button')`);
  if (!(await evaluate(`Boolean(${projectRow(branches)})`))) await click(`document.querySelector('#folder-${project}-expand-button')`);
  await present('chats of the project', projectRow(branches));
};
const folderRow = ({ id }: Place) => `document.querySelector('#folder-${id}-button')`;
const folderName = (item: Place) => `${folderRow(item)}.querySelector('button[type=button]')`;
const openFolderRows = async () => {
  await openFolders();
  await present('row of the project tree', folderRow(tree));
  if (!(await evaluate(`Boolean(${folderRow(subTree)})`))) await click(`document.querySelector('#folder-${tree.id}-expand-button')`);
  await present('row of the sub-project', folderRow(subTree));
};
const activityRow = (chat: Fixture) => `document.querySelector('#cos-activity-${chat.id}')`;
const openActivity = async () => {
  await showSidebar();
  await click("document.querySelector('#sidebar-activity-button')");
  await until('titles of the Activity view', `[...document.querySelectorAll('#cos-activity [id^="cos-activity-"]')].some(el => el.textContent.includes('Fixture stats'))`);
};
const organizeRow = (chat: Fixture) => `[...document.querySelectorAll('tbody tr')].find(el => el.textContent.includes(${JSON.stringify(chat.title)}))`;
const organizeOpen = "document.querySelector('main h1')?.textContent.trim() === 'Organize'";
const treeName = ({ title }: Place) => `[...document.querySelectorAll('main aside button[aria-pressed]')].find(el => el.textContent.trim() === ${JSON.stringify(title)})`;
const treeRow = (item: Place) => `${treeName(item)}?.parentElement`;
const openOrganize = async () => {
  await showSidebar();
  await click("[...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Organize')");
  await until('Organize view', organizeOpen);
  await present('Organize rows', organizeRow(branches));
};
const openSearch = async () => {
  await showSidebar();
  await click(base.openSearch);
  await present('Search dialog', base.searchInput);
};
const findFixtures = async () => {
  await openSearch();
  await click(base.searchInput);
  await command('Input.insertText', { text: 'Fixture stats' });
  await present('project results', base.searchRow(tree.title));
};
const archivedRow = (chat: Fixture) => `document.querySelector('[aria-modal=true] a[href="/c/${chat.id}"]')`;
const openArchived = async () => {
  await showSidebar();
  for (const control of [...base.openSettings, ...base.archived]) await click(control);
  await present('archived chat', archivedRow(archived));
};
const pageTitle = (chat: Fixture) => `document.querySelector('main a[href="/c/${chat.id}"]')`;
const openProject = async () => {
  await settle();
  await command('Page.navigate', { url: `${origin}/folders/${project}` });
  await present('chats on the project page', pageTitle(branches));
  await settle();
};
const layout = async (name: 'List' | 'Board') => {
  await click('document.querySelector(\'main button[aria-label="Display options"]\')');
  await click(`[...document.querySelectorAll('[role=menuitemradio]')].find(el => el.textContent.trim() === '${name}')`);
  await escape();
  await until(`layout ${name}`, "document.querySelectorAll('[role=menuitemradio]').length === 0");
  await present(`chats in ${name}`, pageTitle(branches));
  await settle();
};
const screenRow = (chat: Fixture) => `document.querySelector('ul[aria-labelledby="recent-chats-heading"] a[href="/c/${chat.id}"]')`;
const pinAll = () => {
  place(listed, null);
  view({ pins: listed });
};
const listSearch = async () => {
  await evaluate("localStorage.setItem('sidebar-chat-list-view', JSON.stringify({ organisation: 'list' }))");
  await goHome();
  await openSearch();
  await present('chats of the empty query', base.searchRow(branches.title));
};
const setPreview = async (shown: boolean) => {
  await evaluate(`localStorage.cosSettings = JSON.stringify({ ui: { showChangelog: false${shown ? '' : ', chatHoverPreview: false'} } })`);
};

before(async () => {
  await openPage('stats-', () => {
    resetView();
    withReplica((replica) => {
      for (const item of replica.projects()) if (item.name.startsWith('Fixture stats ')) replica.organize({ kind: 'project.delete', id: item.id });
      replica.organize({ kind: 'project.new', name: projectName, parent: null });
      project = replica.projects().find(({ name }) => name === projectName)!.id;
      for (const item of places) {
        replica.organize({ kind: 'project.new', name: item.title, parent: item === subTree ? tree.id : null });
        item.id = replica.projects().find(({ name }) => name === item.title)!.id;
      }
    });
    for (const chat of [...fixtures, removed]) store(chat);
    withReplica((replica) => replica.transition(removed.id, 'confirmedRemoved', 'fixture'));
    place([untimed, archived], null);
    place([removed], tree.id);
    place([unread], unreadProject.id);
    place(inProject, project);
  });
  await until('initial page', "location.pathname === '/' && document.readyState === 'complete' && Boolean(document.querySelector('#chat-input'))");
});
beforeEach(async () => {
  await width(1440);
  view({});
  place([untimed, archived], null);
  place(inProject, project);
  await evaluate("localStorage.removeItem('cosLastChat'); localStorage.removeItem('sidebar-chat-list-view');");
  await setPreview(true);
});
after(() => {
  resetView();
  closePage();
});

test('the routes give the statistics of each chat', async () => {
  const values = await oracle();
  const database = openDatabase();
  database.prepare('delete from chat_stats where chat = ?').run(branches.id);
  database.close();
  const picked = (item: Stats) => ({
    createdAt: item.createdAt,
    turns: item.turns,
    tokens: item.tokens,
    lastMessage: item.lastMessage,
  });
  for (const chat of fixtures) assert.deepEqual(picked((await fetched(`/api/status?id=${chat.id}`)) as Stats), values.get(chat.id), `/api/status of ${chat.title}`);
  for (const [route, chats] of [
    ['/api/list?archived=false', listed],
    ['/api/list?archived=true', [archived]],
    [`/api/project?id=${project}`, inProject],
    ['/api/search?q=Fixture%20stats', fixtures.filter((chat) => chat.held)],
  ] as const) {
    const { items } = (await fetched(route)) as { items: (Stats & { id: string })[] };
    for (const chat of chats) {
      const item = items.find(({ id }) => id === chat.id);
      assert(item, `${route} does not give ${chat.title}.`);
      assert.deepEqual(picked(item), values.get(chat.id), `${route}: ${chat.title}`);
    }
  }
});

test('each sidebar row shows its card', async () => {
  await oracle();
  await goHome();
  await openProjectRows();
  for (const chat of inProject) await hoverCard('sidebar', projectRow(chat), chat, { shot: `sidebar-${chat.title.split(' ').at(-1)}-1440` });
  await hoverCard('sidebar', recentRow(untimed), untimed, { shot: 'sidebar-untimed-1440' });
});

test('each row of the Organize view shows its card', async () => {
  await oracle();
  await goHome();
  await openOrganize();
  for (const chat of listed)
    await hoverCard('Organize', organizeRow(chat), chat, {
      shot: chat === branches ? 'organize-1440' : '',
    });
});

test('each row of the Activity view shows its card', async () => {
  await oracle();
  view({ unread: listed });
  await goHome();
  await openActivity();
  for (const chat of listed)
    await hoverCard('Activity', activityRow(chat), chat, {
      shot: chat === partial ? 'activity-1440' : '',
    });
});

test('each result row of the Search dialog shows its card', async () => {
  await oracle();
  await listSearch();
  for (const chat of listed)
    await hoverCard('empty query', base.searchRow(chat.title), chat, {
      shot: chat === cleared ? 'search-empty-1440' : '',
    });
  await click(base.searchInput);
  await command('Input.insertText', { text: 'Fixture stats' });
  await present('text query', base.searchRow(archived.title));
  for (const chat of fixtures.filter(({ held }) => held))
    await hoverCard('text query', base.searchRow(chat.title), chat, {
      shot: chat === tools ? 'search-text-1440' : '',
    });
});

test('each title on the page of a project shows its card', async () => {
  await oracle();
  await openProject();
  for (const name of ['Board', 'List'] as const) {
    await layout(name);
    for (const chat of inProject)
      await hoverCard(name, pageTitle(chat), chat, {
        shot: chat === branches ? `project-${name.toLowerCase()}-1440` : '',
      });
  }
});

test('each row of Recent chats and the title of an archived chat show their cards', async () => {
  await oracle();
  pinAll();
  await goHome();
  for (const chat of listed)
    await hoverCard('Recent chats', screenRow(chat), chat, {
      shot: chat === branches ? 'recent-1440' : '',
    });
  await openArchived();
  await hoverCard('Archived chats', archivedRow(archived), archived, {
    shot: 'archived-1440',
  });
});

test('a chat whose copy is cleared shows the not-held display', async () => {
  await oracle();
  view({ unread: [tools] });
  await goHome();
  await openActivity();
  await hoverCard('Activity before the clear', activityRow(tools), tools);
  await escape();
  await until('closed Activity view', "!document.querySelector('#cos-activity')");
  assert.deepEqual(
    await evaluate(
      `(async () => { const response = await fetch('/api/cache', { method: 'POST', headers: { 'content-type': 'application/json', 'x-cos-chat': document.querySelector('meta[name=cos-chat-nonce]').content }, body: JSON.stringify({ scope: 'chat', id: '${tools.id}' }) }); return response.json(); })()`,
    ),
    { cleared: 'chat' },
  );
  try {
    await openActivity();
    await hoverCard('Activity after the clear', activityRow(tools), tools, {
      held: false,
      shot: 'activity-cleared-1440',
    });
    await goHome();
    await openProjectRows();
    await hoverCard('sidebar after the clear', projectRow(tools), tools, {
      held: false,
      shot: 'sidebar-cleared-1440',
    });
  } finally {
    store(tools);
  }
});

const inside = async (element: string) => {
  const place = (await evaluate(`(() => {
    const card = ${surfaces}[0].getBoundingClientRect();
    const row = ${element}.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return {
      within: card.left >= 0 && card.top >= 0 && card.right <= innerWidth && card.bottom <= innerHeight,
      fits: row.right + 12 + 20 * rem + 12 <= innerWidth,
      right: card.left >= row.right,
      bottom: card.top >= row.bottom,
      card: [card.left, card.top, card.right, card.bottom],
      row: [row.left, row.top, row.right, row.bottom],
    };
  })()`)) as {
    within: boolean;
    fits: boolean;
    right: boolean;
    bottom: boolean;
  };
  assert(place.within, `The card leaves the viewport: ${JSON.stringify(place)}`);
  assert(place.fits ? place.right : place.bottom, `The card is on the wrong side: ${JSON.stringify(place)}`);
};
async function narrowCard(label: string, element: string, chat: { title: string }, open: string, focused = element) {
  await width(500);
  await pause(500);
  await leave();
  await present(`${label} at 500 px`, element);
  await scroll(element);
  await hover(element);
  await until(`${label}: hover card at 500 px`, cardOf(chat));
  await pause(200);
  await inside(element);
  await screenshot(`${label.replaceAll(' ', '-')}-500`);
  await leave();
  await chord('Tab', 'Tab', 9, 0);
  await evaluate(`${focused}.focus()`);
  await until(`${label}: focus card at 500 px`, cardOf(chat));
  await pause(200);
  await inside(element);
  await escape();
  await until(`${label}: Escape closes the card`, noCard);
  assert.equal(await evaluate(`document.activeElement === ${focused}`), true, `${label}: Escape moved the focus.`);
  assert.equal(await evaluate(open), true, `${label}: Escape closed the view.`);
}

test('at 500 px the card stays in the viewport and opens on the keyboard focus of the sidebar, Activity and Recent chats rows', async () => {
  view({ unread: [branches] });
  await goHome();
  await openActivity();
  await narrowCard('activity', activityRow(branches), branches, "Boolean(document.querySelector('#cos-activity'))");
  await width(1440);
  pinAll();
  await goHome();
  await narrowCard('recent', screenRow(branches), branches, 'true');
  await width(1440);
  place(inProject, project);
  view({});
  await goHome();
  await width(500);
  await pause(500);
  await openProjectRows();
  await narrowCard('sidebar', projectRow(branches), branches, `Boolean(${projectRow(branches)})`);
});

test('at 500 px the card stays in the viewport and opens on the keyboard focus of the project page and Archived chats titles', async () => {
  await openProject();
  for (const name of ['Board', 'List'] as const) {
    await width(1440);
    await layout(name);
    await narrowCard(`project ${name}`, pageTitle(branches), branches, `Boolean(${pageTitle(branches)})`);
  }
  await width(1440);
  await goHome();
  await openArchived();
  await narrowCard('archived', archivedRow(archived), archived, `Boolean(${archivedRow(archived)})`);
});

test('at 500 px the card of an Organize row and of a Search result stays in the viewport', async () => {
  await goHome();
  await openOrganize();
  await width(500);
  await pause(500);
  await leave();
  await scroll(organizeRow(branches));
  await hover(organizeRow(branches));
  await until('Organize card at 500 px', cardOf(branches));
  await pause(200);
  await inside(organizeRow(branches));
  await screenshot('organize-500');
  await leave();
  await width(1440);
  await listSearch();
  await width(500);
  await pause(500);
  await hover(base.searchRow(branches.title));
  await until('Search card at 500 px', cardOf(branches));
  await pause(200);
  await inside(base.searchRow(branches.title));
  await screenshot('search-500');
  await leave();
});

test('arrow selection in the Search dialog opens no card', async () => {
  await listSearch();
  await hover(base.searchRow(tools.title));
  await until('card before the arrow', cardOf(tools));
  const selected = "document.querySelector('#workspace-search-results [aria-selected=true]').id";
  for (const [key, code] of [
    ['ArrowDown', 40],
    ['ArrowDown', 40],
    ['ArrowUp', 38],
  ] as const) {
    const from = await evaluate(selected);
    await chord(key, key, code, 0);
    await until('moved selection', `${selected} !== ${JSON.stringify(from)}`);
    await pause(700);
    assert.equal(await evaluate(noCard), true, 'The arrow selection shows a card.');
  }
  await hover(base.searchRow(partial.title));
  await until('card after the pointer moves', cardOf(partial));
});

test('the first Escape closes the card and the second closes the view', async () => {
  const twice = async (label: string, element: string, chat: Fixture, open: string) => {
    await hover(element);
    await until(`${label}: card`, cardOf(chat));
    await escape();
    await until(`${label}: closed card`, noCard);
    await pause(500);
    assert.equal(await evaluate(noCard), true, `${label}: the card opened again.`);
    assert.equal(await evaluate(open), true, `${label}: the first Escape closed the view.`);
    await escape();
    await until(`${label}: closed view`, `!(${open})`);
  };
  view({ unread: [branches] });
  await listSearch();
  await twice('Search', base.searchRow(tools.title), tools, `Boolean(${base.searchInput})`);
  await openActivity();
  await twice('Activity', activityRow(branches), branches, "Boolean(document.querySelector('#cos-activity'))");
  await openArchived();
  await twice('Archived chats', archivedRow(archived), archived, "Boolean(document.querySelector('#settings-tabs-container'))");
  await openOrganize();
  await twice('Organize', organizeRow(branches), branches, organizeOpen);
});

test('Escape in the composer closes the card and the reply continues', async () => {
  const reply = 'c0de0000-0000-4000-8000-0000000006f1';
  fake.signedIn = true;
  fake.sends = [
    {
      operation: reply,
      kind: 'next',
      message: 'c0de0000-0000-4000-8000-0000000006f2',
      chat: untimed.id,
      state: 'streaming',
      reason: null,
      text: 'Fixture reply in progress.',
      sent: 'Fixture running question.',
      parent: untimed.current,
      at: new Date().toISOString(),
    },
  ];
  fake.operation = () => ({ stopped: true, reason: null });
  try {
    await settle();
    await command('Page.navigate', { url: `${origin}/c/${untimed.id}` });
    await present('running reply', "document.querySelector('#stop-response-button')");
    await openProjectRows();
    await click(base.composer);
    await hover(projectRow(tools));
    await until('card beside the composer', cardOf(tools));
    assert.equal(await evaluate(`${base.composer}.contains(document.activeElement)`), true);
    await escape();
    await until('closed card', noCard);
    await pause(300);
    assert.deepEqual(operationPosts(), [], 'Escape stopped the reply.');
    await escape();
    for (const deadline = Date.now() + 5000; !operationPosts().length && Date.now() < deadline; ) await pause(50);
    assert.deepEqual(operationPosts(), [{ kind: 'stop', operation: reply }]);
  } finally {
    fake.signedIn = false;
    fake.sends = null;
    fake.operation = null;
  }
});

test('with the hover-preview preference off no card shows', async () => {
  await setPreview(false);
  await goHome();
  await openProjectRows();
  await hover(projectRow(branches));
  await pause(1000);
  assert.equal(await evaluate(noCard), true, 'The sidebar shows a card.');
  await openOrganize();
  await hover(organizeRow(branches));
  await pause(1000);
  assert.equal(await evaluate(noCard), true, 'The Organize view shows a card.');
  await openProject();
  await hover(pageTitle(branches));
  await pause(1000);
  assert.equal(await evaluate(noCard), true, 'The project page shows a card.');
  await setPreview(true);
  await openProject();
  await hover(pageTitle(branches));
  await until('card with the preference on', cardOf(branches));
});

test('the card of a second row replaces the first', async () => {
  await goHome();
  await openProjectRows();
  await leave();
  await chord('Tab', 'Tab', 9, 0);
  await evaluate(`${projectRow(branches)}.focus()`);
  await until('card of the first row', cardOf(branches));
  await hover(projectRow(tools));
  await until('only the card of the second row', cardOf(tools));
  assert.equal(await evaluate(`${surfaces}.length`), 1);
});

test('GET /api/projects gives the statistics of each project', async () => {
  placeProjects();
  await oracle();
  const database = openDatabase();
  database.prepare('delete from chat_stats where chat = ?').run(branches.id);
  database.close();
  const { items } = (await fetched('/api/projects')) as { items: { id: string; count: number; stats: object }[] };
  for (const item of places) {
    const given = items.find(({ id }) => id === item.id)!;
    assert.deepEqual(given.stats, await expectedProject(item), item.title);
    assert.equal(given.count, item.chats.length + (item === tree ? 1 : 0), `count of ${item.title}`);
  }
});

test('each project row of the sidebar shows the card of the project', async () => {
  placeProjects();
  await oracle();
  await goHome();
  await openFolderRows();
  await hoverProjects('sidebar project', folderRow);
});

test('each entry of the project tree of the Organize view shows the card of the project', async () => {
  placeProjects();
  await oracle();
  await goHome();
  await openOrganize();
  await hoverProjects('Organize project', treeRow);
});

test('each project result of the Search dialog shows the card of the project', async () => {
  placeProjects();
  await oracle();
  await goHome();
  await findFixtures();
  await hoverProjects('Search project', ({ title }) => base.searchRow(title));
});

test('at 500 px the project card stays in the viewport and opens on keyboard focus', async () => {
  placeProjects();
  await goHome();
  await width(500);
  await pause(500);
  await openFolderRows();
  await narrowCard('sidebar project', folderRow(tree), tree, `Boolean(${folderRow(tree)})`, folderName(tree));
  await width(1440);
  await goHome();
  await openOrganize();
  await narrowCard('organize project', treeRow(tree), tree, organizeOpen, treeName(tree));
  await width(1440);
  await goHome();
  await findFixtures();
  await width(500);
  await pause(500);
  await hover(base.searchRow(tree.title));
  await until('Search project card at 500 px', cardOf(tree));
  await pause(200);
  await inside(base.searchRow(tree.title));
  await screenshot('search-project-500');
  await leave();
});

test('the first Escape closes only the project card', async () => {
  placeProjects();
  await goHome();
  await openFolderRows();
  for (const [label, element, open, prepare] of [
    ['sidebar', folderRow(tree), `Boolean(${folderRow(tree)})`, null],
    ['Organize', treeRow(tree), organizeOpen, openOrganize],
    ['Search', base.searchRow(tree.title), `Boolean(${base.searchInput})`, findFixtures],
  ] as const) {
    await prepare?.();
    await hover(element);
    await until(`${label}: project card`, cardOf(tree));
    await escape();
    await until(`${label}: closed card`, noCard);
    await pause(500);
    assert.equal(await evaluate(noCard), true, `${label}: the card opened again.`);
    assert.equal(await evaluate(open), true, `${label}: the first Escape closed the view.`);
    if (!prepare) continue;
    await escape();
    await until(`${label}: closed view`, `!(${open})`);
  }
});

test('with the hover-preview preference off no project card shows', async () => {
  const quiet = async (label: string, element: string) => {
    await hover(element);
    await pause(1000);
    assert.equal(await evaluate(noCard), true, `${label}: a project card shows.`);
  };
  await setPreview(false);
  await goHome();
  await openFolderRows();
  await quiet('sidebar', folderRow(tree));
  await openOrganize();
  await quiet('Organize', treeRow(tree));
  await goHome();
  await findFixtures();
  await quiet('Search', base.searchRow(tree.title));
  await setPreview(true);
  await goHome();
  await findFixtures();
  await hover(base.searchRow(tree.title));
  await until('project card with the preference on', cardOf(tree));
});

test('the card of another row replaces the card of a project', async () => {
  await goHome();
  await openProjectRows();
  await openFolderRows();
  const swap = async (element: string, item: { title: string }) => {
    await hover(element);
    await until(`only the card of ${item.title}`, cardOf(item));
    assert.equal(await evaluate(`${surfaces}.length`), 1);
  };
  await swap(folderRow(tree), tree);
  await swap(folderRow(subTree), subTree);
  await swap(projectRow(branches), branches);
  await swap(folderRow(untimedProject), untimedProject);
});

test('the page used only the private origin', () => onlyPrivateOrigin([]));
