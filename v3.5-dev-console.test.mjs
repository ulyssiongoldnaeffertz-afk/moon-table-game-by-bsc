import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import * as data from './game-data.mjs';
import * as presentation from './role-presentation.mjs';
import * as lessons from './learning-data.mjs';
import * as deck from './learning.mjs';
import { createCompositionGuard } from './composition.mjs';
import { advance, freshRoom, startGame, viewGame } from './rules.mjs';
import { createApp } from './server.mjs';

function uiHarness() {
  const memory = () => { const store = new Map(); return { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }; };
  const element = () => ({ dataset: {}, innerHTML: '', textContent: '', hidden: false, open: false, contains: () => false, querySelectorAll: () => [], querySelector: () => ({ setAttribute() {} }), addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() {}, showModal() { this.open = true; }, close() { this.open = false; } });
  const elements = Object.fromEntries(['#app', '#dialog', '#dialog-content', '#night-dialog', '#night-content', '#network', '#toast', '#connection', '.skip-link'].map(id => [id, element()]));
  const listeners = new Map();
  const document = { activeElement: null, hidden: false, documentElement: element(), body: element(), querySelector: selector => elements[selector] ?? null, querySelectorAll: () => [], addEventListener: (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); } };
  const context = vm.createContext({ ...data, ...lessons, ...deck, ...presentation, createCompositionGuard: () => createCompositionGuard(fn => fn()), patchHTML: (el, html) => { el.innerHTML = html; }, document, location: { hash: '#lobby', origin: 'https://example.com', pathname: '/' }, navigator: { onLine: true }, window: { addEventListener() {}, scrollTo() {} }, crypto: webcrypto, sessionStorage: memory(), localStorage: memory(), AbortSignal, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, URL, console, fetch: () => { throw Error('unexpected network'); } });
  const source = readFileSync(new URL('./app.mjs', import.meta.url), 'utf8').replace(/import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"];?\n/g, '').replace(/\nnavigate\(\);\s*$/, '\n');
  vm.runInContext(source, context);
  const set = (page, snapshot = null, dev = false) => {
    Object.assign(context, { testPage: page, testSnapshot: snapshot, testDev: dev });
    vm.runInContext(`page=testPage;snapshot=testSnapshot;devAuthenticated=testDev;fetching=false;errorText='';ui={pick:null,team:[],choice:'',memo:'',chatDraft:'',savedMemo:false,draftTouched:false,quiz:null,lessonPage:'home',recover:false,phaseSeen:'',roomTab:'action'}`, context);
  };
  const run = code => vm.runInContext(code, context);
  const click = (act, value = '') => { const target = { dataset: { act, value }, disabled: false, closest: selector => selector === '[data-act]' ? target : null }; for (const fn of listeners.get('click') ?? []) fn({ target }); };
  return { elements, set, run, click, context };
}

test('UI集中化与悬浮窗渲染：大厅验证入口、房间悬浮胶囊、5大分类无代码渲染、不分散到更多菜单', () => {
  const h = uiHarness();
  const rooms = Object.keys(data.GAMES).flatMap(type => [1, 2, 3].map(number => ({ id: type + '-' + number, type, number, count: 0, status: 'idle', ...data.GAMES[type] })));
  h.set({ view: 'lobby' }, { rooms }, false);
  h.run('paint()');
  assert.ok(h.elements['#app'].innerHTML.includes('data-act="dev-lobby-verify"'));
  h.click('dev-lobby-verify');
  assert.ok(h.elements['#dialog-content'].innerHTML.includes('开发者身份验证'));

  // 构造进行中的狼人杀房间（开发者为非房主玩家 p1）
  const room = freshRoom('wolf', 1);
  room.owner = 'p0';
  room.seats = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, name: '玩家' + i, device: 'd' + i, ready: true, joinedAt: 1 }));
  startGame(room, 1_700_000_000_000);
  advance(room, 1_700_000_035_000);
  room.game.phase = 'discussion';
  const snap = {
    room: { id: 'wolf-1', type: 'wolf', number: 1, count: 6, min: 6, max: 12, status: 'playing' },
    isDev: true,
    announcement: '测试临时公告',
    learningDisabled: false,
    chatMuted: false,
    canUndo: true,
    self: { id: 'p1', name: '玩家1', owner: false, dev: true },
    seats: room.seats.map(p => ({ ...p, online: true, owner: p.id === 'p0' })),
    config: room.config,
    configEpoch: 1,
    configConfirmed: true,
    allReady: true,
    board: { counts: data.WOLF_BOARDS[6], wolves: 2, good: 4, gods: 2, villagers: 2, size: 6 },
    game: viewGame(room, 'p1', []),
    requests: [{ id: 'p2', name: '玩家2', expires: 1_700_000_999_000 }],
    devDiag: { paused: false, waitingCount: 1, waitingNames: ['玩家0'] }
  };

  h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, snap, true);
  h.run('paint()');
  const roomHtml = h.elements['#app'].innerHTML;
  assert.ok(roomHtml.includes('dev-fab-btn'), '房间内应渲染右上角开发者悬浮按钮');
  assert.ok(roomHtml.includes('dev-announcement-banner'), '房间内应渲染全桌公告横幅');
  assert.ok(!roomHtml.includes('data-act="open-vote"'), '非房主开发者不应在白天面板看到房主按钮');

  assert.doesNotMatch(roomHtml, /class="seat-role"/);
  h.click('dev-console');
  assert.doesNotMatch(h.elements['#dialog-content'].innerHTML, /data-act="dev-takeover"/);
  snap.game.me.alive = false;
  h.click('dev-console');
  h.click('dev-takeover');
  assert.match(h.elements['#dialog-content'].innerHTML, /确认接管/);
  h.click('close');
  snap.takeover = true;
  for (const [index, p] of snap.game.players.entries()) {
    p.role = room.game.players[index].role;
    p.controls = p.role === 'witch' ? [{ key: 'remove-save', label: '收回解药' }] : [];
  }
  h.run('paint()');
  assert.equal((h.elements['#app'].innerHTML.match(/class="seat-role"/g) || []).length, 6);
  const witch = snap.game.players.find(p => p.role === 'witch');
  h.click('takeover-seat', witch.id);
  assert.match(h.elements['#dialog-content'].innerHTML, /收回解药/);
  assert.equal(h.elements['#dialog-content'].dataset.player, witch.id);
  h.click('close');
  delete snap.takeover;
  snap.game = viewGame(room, 'p1', []);

  // 点击「更多」工具弹窗，不应出现开发者专属按钮
  h.click('room-tools');
  const toolsHtml = h.elements['#dialog-content'].innerHTML;
  assert.ok(!toolsHtml.includes('跳过当前阶段'));
  assert.ok(!toolsHtml.includes('强制结束游戏'));

  // 点击悬浮按钮打开开发者控制中心，验证 5 个标签页均正常渲染且无 undefined
  h.click('dev-console');
  for (const tab of ['flow', 'seats', 'adjust', 'order', 'diag']) {
    h.click('dev-tab', tab);
    const dlg = h.elements['#dialog-content'].innerHTML;
    assert.ok(dlg.length > 100, tab);
    assert.ok(!dlg.includes('undefined'), tab + ' 不应出现 undefined');
    assert.ok(!dlg.includes('JSON'), tab + ' 不应出现代码/JSON字样');
  }
});

test('复杂聚会联机场景：暂停加时、阶段回滚、阿瓦隆推进与微调、保密中止、改名换房主换机码与内容管控', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moon-dev-e2e-'));
  let nowVal = 1_700_000_000_000;
  const app = createApp({
    dataDir: dir, storageDriver: 'snapshot', secure: false, devPasscode: 'fixture-dev-passphrase', now: () => nowVal, clockInterval: 0
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function req(path, { method = 'GET', body, cookie = '' } = {}) {
    const headers = { Origin: base, ...(cookie ? { Cookie: cookie } : {}) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const setCookies = res.headers.getSetCookie?.() ?? (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    const payload = await res.json().catch(() => null);
    return { status: res.status, data: payload, setCookies };
  }
  function mergeCookie(oldCookie, setCookies) {
    const map = new Map();
    for (const part of (oldCookie || '').split(';').map(s => s.trim()).filter(Boolean)) {
      const [k, ...v] = part.split('='); map.set(k, v.join('='));
    }
    for (const sc of setCookies) {
      const [k, ...v] = sc.split(';')[0].split('=');
      if (v.join('=')) map.set(k, v.join('=')); else map.delete(k);
    }
    return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  try {
    // 验证未入座开发者
    let devC = mergeCookie('', (await req('/api/lobby')).setCookies);
    const v = await req('/api/dev/verify', { method: 'POST', cookie: devC, body: { passcode: 'fixture-dev-passphrase' } });
    assert.equal(v.status, 200);
    devC = mergeCookie(devC, v.setCookies);

    // 6人进入 wolf-1，全员未准备状态下，开发者一键强制开局
    const cookies = [];
    for (let i = 0; i < 6; i++) {
      let c = mergeCookie('', (await req('/api/lobby')).setCookies);
      const j = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: c, body: { action: 'join', data: { name: 'W' + (i + 1) } } });
      c = mergeCookie(c, j.setCookies);
      cookies.push(c);
    }
    const started = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devStart' } });
    assert.equal(started.status, 200);
    assert.equal(started.data.devGame.phase, 'identity');

    const act = (cookie, data) => req('/api/rooms/wolf-1/actions', {
      method: 'POST', cookie, body: { action: 'devAdjust', data, gameId: started.data.devGame.id, turn: started.data.devGame.turn }
    });
    assert.equal(started.data.nightAutoAdvance, true);
    assert.equal((await act(devC, { op: 'setNightAutoAdvance', enabled: false })).data.nightAutoAdvance, false);
    const unauthorized = await act(cookies[1], { op: 'setNightAutoAdvance', enabled: true });
    assert.ok(unauthorized.status >= 400);
    assert.equal((await req('/api/rooms/wolf-1', { cookie: devC })).data.nightAutoAdvance, false);
    assert.equal((await act(devC, { op: 'setNightAutoAdvance', enabled: true })).data.nightAutoAdvance, true);

    const playerViews = await Promise.all(cookies.map(cookie => req('/api/rooms/wolf-1', { cookie })));
    const witch = playerViews.find(view => view.data.game.me.role === 'witch').data.self;
    const other = playerViews.find(view => view.data.game.me.role === 'villager').data.self;
    const panel = uiHarness();
    panel.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, started.data, true);
    panel.context.fetch = async (url, args) => {
      const res = await req(url, { method: args.method, cookie: devC, body: args.body && JSON.parse(args.body) });
      return { ok: res.status === 200, json: async () => res.data };
    };
    panel.click('dev-console');
    panel.click('dev-tab', 'adjust');
    panel.click('dev-pick', other.id);
    for (const [button, role] of [['dev-adj-save', '女巫'], ['dev-adj-poison', '女巫'], ['dev-adj-hunter', '猎人']]) {
      panel.click(button);
      await new Promise((resolve, reject) => {
        const end = Date.now() + 3000;
        function check() {
          if (panel.run("dialogKind === 'dev-error' && !busy")) return resolve();
          if (Date.now() > end) return reject(new Error('开发者操作未显示错误弹窗'));
          setTimeout(check, 10);
        }
        check();
      });
      assert.equal(panel.elements['#dialog'].open, true);
      assert.ok(panel.elements['#dialog-content'].innerHTML.includes('目标玩家不是' + role));
      assert.ok(panel.elements['#dialog-content'].innerHTML.includes(other.name));
      panel.click('dev-console');
      assert.equal(panel.run('devTarget'), other.id);
    }
    assert.equal((await act(devC, { op: 'grantPotion', target: witch.id, kind: 'poison' })).status, 200);

    // 推进到 night_one，测试暂停倒计时 & 加时 & 恢复
    await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devSkipPhase', data: { confirm: true } } });
    const n1 = await req('/api/rooms/wolf-1', { cookie: devC });
    assert.equal(n1.data.devGame.phase, 'night_one');
    const seatedVerify = await req('/api/dev/verify', { method: 'POST', cookie: cookies[0], body: { passcode: 'fixture-dev-passphrase' } });
    assert.equal(seatedVerify.status, 200);
    const seatedDev = mergeCookie(cookies[0], seatedVerify.setCookies);
    const seatedNight = await req('/api/rooms/wolf-1', { cookie: seatedDev });
    assert.deepEqual(seatedNight.data.devDiag, { paused: false, privateWait: true });
    assert.equal((await req('/api/rooms/wolf-1/dev-god', { cookie: seatedDev })).status, 403);

    const paused = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devPauseToggle' } });
    assert.equal(paused.data.devGame.paused, true);
    nowVal += 500_000; // 远超夜间倒计时
    app.tick();
    const stillPaused = await req('/api/rooms/wolf-1', { cookie: devC });
    assert.equal(stillPaused.data.devGame.phase, 'night_one', '暂停期间不应自动推进阶段');

    await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devExtendTime', data: { seconds: 60 } } });
    const resumed = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devPauseToggle' } });
    assert.equal(resumed.data.devGame.paused, false);

    // 推进到 night_two，然后测试回滚撤销回到 night_one
    await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devSkipPhase', data: { confirm: true } } });
    const n2 = await req('/api/rooms/wolf-1', { cookie: devC });
    assert.equal(n2.data.devGame.phase, 'night_two');
    const undone = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devUndo' } });
    assert.equal(undone.data.devGame.phase, 'night_one', '回滚应回到 night_one');

    // 测试内容与秩序控制：公告、小课堂关闭、夜聊禁言
    const flagged = await req('/api/rooms/wolf-1/actions', {
      method: 'POST', cookie: devC,
      body: { action: 'devRoomFlags', data: { announcement: '首夜女巫不可自救', learningDisabled: true, chatMuted: true } }
    });
    assert.equal(flagged.data.announcement, '首夜女巫不可自救');
    assert.equal(flagged.data.learningDisabled, true);
    assert.equal(flagged.data.chatMuted, true);

    // 测试局内改名 + 立即指定新房主 + 生成临时换机恢复码
    const p2Id = flagged.data.seats[1].id;
    const renamed = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devRename', data: { target: p2Id, name: '新昵称二号' } } });
    assert.equal(renamed.data.seats[1].name, '新昵称二号');
    const ownerChanged = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devTransferOwner', data: { target: p2Id } } });
    assert.equal(ownerChanged.data.seats.find(s => s.id === p2Id).owner, true);

    const codeRes = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devResetCode', data: { target: p2Id } } });
    assert.ok(/^[0-9A-F]{20}$/.test(codeRes.data.tempCode));

    // 测试上帝视角接口（含底牌）与普通诊断（无底牌）
    assert.equal(ownerChanged.data.game, undefined);
    const godRes = await req('/api/rooms/wolf-1/dev-god', { cookie: devC });
    assert.equal(godRes.status, 200);
    assert.equal(godRes.data.diag.roles.length, 6);

    // 测试保密中止：结束对局但不泄露任何底牌
    const secretEnd = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devForceEnd', data: { confirm: true, reveal: false } } });
    assert.equal(secretEnd.data.devGame.phase, 'ended');
    const p1EndView = await req('/api/rooms/wolf-1', { cookie: cookies[0] });
    assert.equal(p1EndView.data.game.players.some(p => Boolean(p.role)), false, '保密中止后不应泄露底牌');
    assert.equal((await req('/api/rooms/wolf-1/dev-god', { cookie: devC })).status, 403);

    // 测试开发者保留座位再开一局
    const nextGame = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: devC, body: { action: 'devNext' } });
    assert.equal(nextGame.data.room.status, 'waiting');

    // 测试阿瓦隆全阶段推进与微调
    const avCookies = [];
    for (let i = 0; i < 5; i++) {
      let c = mergeCookie('', (await req('/api/lobby')).setCookies);
      const j = await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: c, body: { action: 'join', data: { name: 'A' + (i + 1) } } });
      c = mergeCookie(c, j.setCookies);
      avCookies.push(c);
    }
    const avBefore = await req('/api/rooms/avalon-1', { cookie: avCookies[0] });
    for (const c of avCookies.slice(1)) await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: c, body: { action: 'ready', data: { ready: true, epoch: avBefore.data.configEpoch } } });
    for (const c of avCookies) await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: c, body: { action: 'tutorialRedirect', data: {} } });
    nowVal += 90_000;
    for (const c of avCookies) await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: c, body: { action: 'tutorialConfirm', data: {} } });
    await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: devC, body: { action: 'devStart' } });
    await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: devC, body: { action: 'devSkipPhase', data: { confirm: true } } }); // -> nomination
    const avNom = await req('/api/rooms/avalon-1', { cookie: devC });
    assert.equal(avNom.data.devGame.phase, 'nomination');
    await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: devC, body: { action: 'devSkipPhase', data: { confirm: true } } }); // skip nomination -> rejects + 1
    const rejUp = await req('/api/rooms/avalon-1/actions', { method: 'POST', cookie: devC, body: { action: 'devAdjust', data: { op: 'avalonRejects', delta: 1 } } });
    assert.equal(rejUp.status, 200);
  } finally {
    app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v3.6优化回归：仅显式配置的开发者口令可用、夜间弹窗直达控场、devEnabled为false时隐藏大厅入口及分层立绘', async () => {
  // 1. 未配置时关闭，显式配置后可验证。
  for (const passOpt of ['', 'fixture-dev-passphrase']) {
    const dir = mkdtempSync(join(tmpdir(), 'moon-default-dev-'));
    const opts = { dataDir: dir, storageDriver: 'snapshot', secure: false, clockInterval: 0 };
    opts.devPasscode = passOpt;
    const app = createApp(opts);
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
      const lobby = await (await fetch(base + '/api/lobby')).json();
      assert.equal(lobby.devEnabled, Boolean(passOpt));
      const res = await fetch(base + '/api/dev/verify', {
        method: 'POST',
        headers: { origin: base, 'content-type': 'application/json' },
        body: JSON.stringify({ passcode: 'fixture-dev-passphrase' })
      });
      assert.equal(res.status, passOpt ? 200 : 503);
      if (passOpt) assert.equal((await res.json()).authenticated, true);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 2. 大厅 devEnabled === false 时隐藏开发者验证按钮
  const h = uiHarness();
  const rooms = Object.keys(data.GAMES).flatMap(type => [1, 2, 3].map(number => ({ id: type + '-' + number, type, number, count: 0, status: 'idle', ...data.GAMES[type] })));
  h.set({ view: 'lobby' }, { rooms, devEnabled: false }, false);
  h.run('paint()');
  assert.ok(!h.elements['#app'].innerHTML.includes('data-act="dev-lobby-verify"'));

  // 3. 夜间弹窗内为开发者提供「⚙ 控场」直达入口，点击后收起夜间弹窗并打开控场中心
  const room = freshRoom('wolf', 1);
  room.owner = 'p0';
  room.seats = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, name: '玩家' + i, device: 'd' + i, ready: true, joinedAt: 1 }));
  startGame(room, 1_700_000_000_000);
  advance(room, 1_700_000_035_000);
  const nightSnap = {
    room: { id: 'wolf-1', type: 'wolf', number: 1, count: 6, min: 6, max: 12, status: 'playing' },
    isDev: true,
    self: { id: 'p1', name: '玩家1', owner: false, dev: true },
    seats: room.seats.map(p => ({ ...p, online: true, owner: p.id === 'p0' })),
    config: room.config,
    configEpoch: 1,
    configConfirmed: true,
    allReady: true,
    board: { counts: data.WOLF_BOARDS[6], wolves: 2, good: 4, gods: 2, villagers: 2, size: 6 },
    game: viewGame(room, 'p1', []),
    requests: []
  };
  h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, nightSnap, true);
  h.run('ui.nightOpen = true; paint();');
  const nightHtml = h.elements['#night-content'].innerHTML;
  assert.ok(nightHtml.includes('data-act="night-dev-console"'), '夜间弹窗顶部应包含开发者控场直达按钮');
  h.click('night-dev-console');
  assert.equal(h.elements['#night-dialog'].open, false, '点击控场直达按钮后应关闭夜间弹窗');
  assert.equal(h.elements['#dialog'].open, true, '点击控场直达按钮后应打开开发者控场弹窗');
  assert.ok(h.elements['#dialog-content'].innerHTML.includes('开发者控场'), '应渲染开发者控场中心');

  // 4. 全14角色具备分层立绘元数据
  for (const role of Object.keys(data.ROLES)) {
    const layers = presentation.portraitLayers(role);
    assert.ok(layers && layers.body.endsWith(`/${role}-body.webp`) && layers.prop.endsWith(`/${role}-prop.webp`), role);
  }
});
