import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import * as data from './game-data.mjs';
import * as effects from './table-effects.mjs';
import * as presentation from './role-presentation.mjs';
import * as lessons from './learning-data.mjs';
import * as deck from './learning.mjs';
import { createCompositionGuard } from './composition.mjs';
import { advance, freshRoom, startGame, viewGame } from './rules.mjs';

function harness() {
  const memory = () => {
    const store = new Map();
    return {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value))
    };
  };
  const element = () => ({
    dataset: {},
    innerHTML: '',
    textContent: '',
    hidden: false,
    open: false,
    classList: { contains: () => false },
    contains: () => false,
    querySelectorAll: () => [],
    querySelector: () => ({ setAttribute() {}, dataset: {} }),
    replaceChildren() { this.innerHTML = ''; },
    addEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    showModal() { this.open = true; },
    close() { this.open = false; }
  });
  const elements = Object.fromEntries(
    ['#app', '#match-opening', '#table-ceremony', '#dialog', '#dialog-content', '#night-dialog', '#night-content', '#network', '#toast', '#connection', '.skip-link']
      .map(id => [id, element()])
  );
  const listeners = new Map();
  const document = {
    activeElement: null,
    hidden: false,
    documentElement: element(),
    body: element(),
    querySelector: selector => elements[selector] ?? null,
    querySelectorAll: () => [],
    addEventListener: (name, fn) => {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    }
  };
  const sessionStorage = memory();
  const localStorage = memory();
  const context = vm.createContext({
    ...data,
    ...lessons,
    ...deck,
    ...effects,
    ...presentation,
    createCompositionGuard: () => createCompositionGuard(() => {}),
    patchHTML: (el, html) => { el.innerHTML = html; },
    document,
    location: { hash: '#lobby', origin: 'https://example.com', pathname: '/' },
    navigator: { onLine: true },
    window: { addEventListener() {}, scrollTo() {} },
    crypto: webcrypto,
    sessionStorage,
    localStorage,
    AbortSignal,
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout() {},
    URL,
    console,
    fetch: async () => ({ ok: true, json: async () => ({ rooms: [], serverNow: Date.now() }) })
  });
  const source = readFileSync(new URL('./app.mjs', import.meta.url), 'utf8')
    .replace(/import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"];?\n/g, '')
    .replace(/\nnavigate\(\);\s*$/, '\n');
  vm.runInContext(source, context);
  const run = code => vm.runInContext(code, context);
  const click = (act, value = '') => {
    const target = { dataset: { act, value }, disabled: false, closest: selector => (selector === '[data-act]' ? target : null) };
    for (const fn of listeners.get('click') ?? []) fn({ target });
  };
  return { elements, document, context, run, click, sessionStorage, localStorage };
}

function makeRoomView(role = 'seer', type = 'wolf', n = 6) {
  const room = freshRoom(type, 1);
  room.seats = Array.from({ length: n }, (_, i) => ({
    id: 'p' + i, name: '玩家' + i, device: 'device' + i, ready: true, joinedAt: 1
  }));
  room.owner = 'p0';
  startGame(room, 1_700_000_000_000);
  const p = room.game.players.find(x => x.id === 'p0');
  if (p.role !== role) {
    const peer = room.game.players.find(x => x.role === role);
    if (peer) [peer.role, p.role] = [p.role, peer.role];
    else p.role = role;
  }
  return {
    room,
    view: () => ({
      room: { id: room.id, type, number: 1, count: n, min: data.GAMES[type].min, max: data.GAMES[type].max, status: 'playing' },
      self: { id: 'p0', name: '玩家0', owner: true, dev: false },
      seats: room.seats.map(s => ({ ...s, online: true, owner: s.id === 'p0' })),
      config: room.config,
      configEpoch: room.configEpoch,
      configConfirmed: room.configConfirmed,
      allReady: true,
      board: { counts: data.WOLF_BOARDS[n], wolves: 2, good: 4, gods: 2, villagers: 2, size: n },
      game: viewGame(room, 'p0', []),
      requests: []
    })
  };
}

test('v3.6定向优化：版本弹窗仅在首页首次弹出、恢复备案文案且页眉保留手动入口', () => {
  const h = harness();
  const indexHtml = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.ok(indexHtml.includes('data-act="version-history"'), 'index.html 页眉应包含手动版本记录按钮');

  // 首次进入 lobby 弹出版本窗
  h.context.location.hash = '#lobby';
  h.run('navigate()');
  assert.equal(h.elements['#dialog'].open, true);
  assert.ok(h.elements['#dialog-content'].innerHTML.includes('已通过备案'));
  assert.ok(h.elements['#dialog-content'].innerHTML.includes('备案信息：baishuochen0917'));
  h.click('close');
  assert.equal(h.elements['#dialog'].open, false);

  // 切换到 rooms/wolf 不应再次弹窗
  h.context.location.hash = '#rooms/wolf';
  h.run('navigate()');
  assert.equal(h.elements['#dialog'].open, false);

  // 返回 lobby 同会话不再重复打扰
  h.context.location.hash = '#lobby';
  h.run('navigate()');
  assert.equal(h.elements['#dialog'].open, false);

  // 手动点击入口仍可随时打开
  h.click('version-history');
  assert.equal(h.elements['#dialog'].open, true);
});

test('v3.6定向优化：身份卡具备统一3D正反面容器、精简动效与data-reduce解耦', () => {
  const h = harness();
  const f = makeRoomView('seer', 'wolf', 6);
  h.context.testSnapshot = f.view();
  h.run(`page={view:'room',id:'wolf-1',type:'wolf'};snapshot=testSnapshot;ui={pick:null,team:[],choice:'',memo:'',chatDraft:'',lessonPage:'home',roomTab:'action',tableTab:'action',nightOpen:false};showIdentity()`);
  const html = h.elements['#dialog-content'].innerHTML;
  assert.ok(html.includes('class="identity-card-scene"'));
  assert.ok(html.includes('class="identity-card-inner" data-identity-card data-facing="front"'));
  assert.ok(html.includes('class="identity-card-face identity-card-front"'));
  assert.ok(html.includes('class="identity-card-face identity-card-back"'));

  // 精简模式不应设置 data-reduce="true"
  h.run(`writeLocal('motion', 'reduced'); applyAppearance();`);
  assert.equal(h.document.documentElement.dataset.motion, 'reduced');
  assert.equal(h.document.documentElement.dataset.reduce, undefined);
});

test('v3.6定向优化：v4.0开局信号、公开事件属性、夜间顶部倒计时与私人速记便签', () => {
  const h = harness();
  const f = makeRoomView('seer', 'wolf', 6);

  // 刚开局 identity 阶段 data-opening="true"
  h.context.testSnapshot = f.view();
  h.run(`page={view:'room',id:'wolf-1',type:'wolf'};snapshot=null;ui={pick:null,team:[],choice:'',memo:'',chatDraft:'',lessonPage:'home',roomTab:'action',tableTab:'action',nightOpen:false};resetLocalPhase(null, testSnapshot);snapshot=testSnapshot;paint();`);
  assert.ok(h.elements['#app'].innerHTML.includes('data-opening="true"'));
  assert.ok(h.elements['#app'].innerHTML.includes('data-last-event="'));

  // 进入夜晚：应有顶部 .night-clock 与私人速记便签
  advance(f.room, 1_700_000_030_001);
  h.context.testSnapshot2 = f.view();
  h.run(`ui.memo='3号可能是预言家'; resetLocalPhase(snapshot, testSnapshot2); snapshot=testSnapshot2; paint();`);
  const nightHtml = h.elements['#night-content'].innerHTML;
  assert.ok(nightHtml.includes('class="night-clock"'), '夜间弹窗顶部应包含倒计时容器');
  assert.ok(nightHtml.includes('data-detail="night-memo"'), '夜间行动面板应包含私人速记便签');
  assert.ok(nightHtml.includes('3号可能是预言家'), '同局切夜应保留私人速记便签');
  assert.ok(h.elements['#app'].innerHTML.includes('data-opening="false"'), '离开identity后data-opening为false');
});

test('v3.6定向优化：14角色均具备4句轮换先导台词及5位完善立绘资产存在', () => {
  for (const role of Object.keys(presentation.ROLE_PRESENTATION)) {
    const entry = presentation.ROLE_PRESENTATION[role];
    assert.ok(Array.isArray(entry.intros) && entry.intros.length >= 4, `${role} 应至少有 4 句先导台词`);
    assert.equal(entry.intro, entry.intros[0], `${role} intro 应保持向后兼容`);
    const next = presentation.pickRoleIntro(role, entry.intros[0]);
    assert.notEqual(next, entry.intros[0], `${role} 轮换应避免连续重复`);
  }
  for (const role of ['loyal', 'villager', 'percival', 'minion', 'oberon']) {
    const main = new URL(`./assets/roles/${role}.webp`, import.meta.url);
    const body = new URL(`./assets/roles/layers/${role}-body.webp`, import.meta.url);
    const prop = new URL(`./assets/roles/layers/${role}-prop.webp`, import.meta.url);
    assert.ok(existsSync(main) && statSync(main).size > 5000, `${role}.webp 存在且非空`);
    assert.ok(existsSync(body) && statSync(body).size > 2000, `${role}-body.webp 存在且非空`);
    assert.ok(existsSync(prop) && statSync(prop).size > 500, `${role}-prop.webp 存在且非空`);
  }
});

test('双玩法开场完整五秒，重复快照与同会话重入不会重播，期间服务器推进立即接收', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [type, role, count] of [['wolf','seer',6],['avalon','merlin',5]]) {
    const h = harness(), f = makeRoomView(role, type, count);
    h.context.setTimeout = setTimeout;
    h.context.clearTimeout = clearTimeout;
    h.context.testSnapshot = { ...f.view(), serverNow:1 };
    h.run(`page={view:'room',id:testSnapshot.room.id,type:testSnapshot.room.type};ui={};writeLocal('nightIntro',true);accept(testSnapshot)`);
    const open = h.elements['#match-opening'];
    assert.equal(open.open,true);
    assert.equal(open.dataset.game,type);
    t.mock.timers.tick(700);
    advance(f.room, 1_700_000_030_001);
    h.context.next = { ...f.view(),serverNow:2 };
    h.run('accept(next)');
    assert.equal(h.run('snapshot.game.phase'),h.context.next.game.phase);
    assert.equal(open.open,true);
    t.mock.timers.tick(4299);
    assert.equal(open.open,true);
    t.mock.timers.tick(1);
    assert.equal(open.open,false);
    assert.equal(h.elements['#table-ceremony'].open, type === 'wolf');
    h.run('syncOpening(testSnapshot)');
    assert.equal(open.open,false);
    h.run('publicStage.reset()');
  }
});

test('先导逐字播放可打断，重播复位，精简模式直接显示完整台词', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  const f = makeRoomView('seer');
  advance(f.room, 1_700_000_030_001);
  Object.assign(h.context, { setTimeout, clearTimeout, testSnapshot: f.view() });
  h.run("page={view:'room',id:'wolf-1'};snapshot=testSnapshot;ui={roomTab:'guide'}");
  const typed = {textContent:''};
  const content = h.elements['#dialog-content'];
  const lookup = content.querySelector;
  content.querySelector = selector => selector === '.intro-typed' ? typed : lookup(selector);
  h.run('showRoleIntro(snapshot)');
  t.mock.timers.tick(530);
  assert.equal(Array.from(typed.textContent).length, 1);
  h.click('close');
  t.mock.timers.tick(200);
  assert.equal(Array.from(typed.textContent).length, 1);
  h.run('showRoleIntro(snapshot)');
  assert.equal(h.elements['#dialog'].open, false);
  typed.textContent = '';
  h.click('role-replay');
  t.mock.timers.tick(530);
  assert.equal(Array.from(typed.textContent).length, 1);
  h.run("writeLocal('motion','reduced');showRoleIntro(snapshot,true)");
  assert.ok(content.innerHTML.includes('aria-hidden="true">' + h.run('ui.lastIntroLine') + '</span>'));
  h.run('privacyScreen()');
  t.mock.timers.tick(10000);
  assert.equal(h.run('dialogKind'), 'privacy');
});

test('连续翻面同步屏蔽非活动面，收起动画不残留身份或关闭新遮屏', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(), front = {setAttribute() {}}, back = {setAttribute() {}}, toggle = {};
  const card = {dataset:{facing:'front'},querySelector: s => s.endsWith('front') ? front : back};
  const content = h.elements['#dialog-content'];
  const lookup = content.querySelector;
  content.querySelector = s => s === '[data-identity-card]' ? card : s.startsWith('.identity-actions') ? toggle : lookup(s);
  Object.assign(h.context, { setTimeout, clearTimeout, testSnapshot: makeRoomView('seer').view() });
  h.run("page={view:'room',id:'wolf-1'};snapshot=testSnapshot;ui={};showIdentity()");
  h.click('identity-flip');
  assert.equal(front.inert, true);
  assert.equal(back.inert, false);
  assert.equal(toggle.textContent, '翻回正面');
  h.click('identity-flip');
  assert.equal(front.inert, false);
  assert.equal(back.inert, true);
  h.click('close');
  assert.equal(h.run('dialogKind'), 'identity-cover');
  assert.doesNotMatch(content.innerHTML, /seer|预言家|role-copy/);
  h.run('privacyScreen()');
  t.mock.timers.tick(500);
  assert.equal(h.run('dialogKind'), 'privacy');
});

test('最后15秒在桌面或弹窗提示，暂停与行动锁定后撤销', () => {
  const h = harness(), f = makeRoomView('seer');
  advance(f.room, 1_700_000_030_001);
  h.context.testSnapshot = f.view();
  h.run("page={view:'room',id:'wolf-1'};snapshot=testSnapshot;ui={roomTab:'action',tableTab:'action',nightOpen:false}");
  assert.equal(h.run('nightActionUrgent(16001,1000)'), false);
  assert.equal(h.run('nightActionUrgent(16000,1000)'), true);
  h.run('snapshot.game.deadline=Date.now()+14000;paint()');
  assert.match(h.elements['#app'].innerHTML, /data-night-warning="\d+">剩余/);
  h.click('night-open');
  assert.match(h.elements['#night-content'].innerHTML, /data-night-reminder data-deadline="\d+" data-urgent="true"/);
  h.run('snapshot.game.paused=true;paint()');
  assert.match(h.elements['#night-content'].innerHTML, /data-night-reminder data-deadline="" data-urgent="false"/);
  h.run("snapshot.game.paused=false;snapshot.game.me.action={kind:'inspect',target:'p1',camp:'好人'};paint()");
  h.click('night-dismiss');
  assert.doesNotMatch(h.elements['#app'].innerHTML, /data-night-warning=/);
  assert.match(h.elements['#app'].innerHTML, /data-act="night-open" data-pending="false"/);
});

test('14 位角色在标准模式中使用分层动作，在系统或个人精简模式中只请求完整立绘', () => {
  const h = harness();
  for (const role of Object.keys(presentation.ROLE_PRESENTATION)) {
    h.context.testRole = role;
    for (const [setting, system] of [['standard', false], ['reduced', false], ['standard', true]]) {
      h.localStorage.setItem('moon.motion', JSON.stringify(setting));
      h.context.window.matchMedia = () => ({ matches: system });
      const art = h.run("livingPortrait(testRole, 'identity-portrait')");
      assert.ok(art.includes(presentation.portraitPath(role)));
      const expectedLayers = setting === 'standard' && !system;
      assert.equal(art.includes(presentation.portraitLayers(role).body), expectedLayers);
      assert.equal(art.includes(presentation.portraitLayers(role).prop), expectedLayers);
    }
  }
});

test('同一毫秒的旧快照晚到时，座位和玩家身份保持最新；重复快照只更新收包顺序', () => {
  const h = harness();
  const { view } = makeRoomView();
  h.context.fresh = { ...view(), serverNow: 1000, frameOrder: 4 };
  h.run("page={view:'room',type:'wolf',id:'wolf-1'};ui={};writeLocal('nightIntro',true);accept(fresh)");
  h.run("accept({...fresh,self:null,game:null,frameOrder:2})");
  assert.equal(h.run('snapshot.self.id'), 'p0');
  h.run("accept({...fresh,frameOrder:6})");
  assert.equal(h.run('lastFrameOrder'), 6);
  assert.equal(h.run("'frameOrder' in snapshot"), false);
  h.run("accept({...fresh,self:null,game:null,frameOrder:5})");
  assert.equal(h.run('snapshot.self.id'), 'p0');
});

test('终局复盘加载遇到瞬时失败，下一份相同快照触发重试；座位被收回后清除复盘缓存', async () => {
  const h = harness();
  const { view } = makeRoomView();
  const state = view();
  state.game.phase = 'ended';
  state.game.outcome = { winner: 'good', reason: '测试结算' };
  h.context.ended = { ...state, serverNow: 10 };
  let attempts = 0;
  h.context.fetch = async () => {
    if (++attempts === 1) throw Error('短暂断线');
    return { ok: true, json: async () => ({ id: state.game.id, players: [] }) };
  };
  h.run("page={view:'room',type:'wolf',id:'wolf-1'};ui={};writeLocal('nightIntro',true);accept(ended)");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.run('archiveLoading'), null);
  h.run('accept({...ended,serverNow:11})');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.run('cachedArchive.id'), state.game.id);
  assert.equal(attempts, 2);
  h.run('syncArchive({self:null})');
  assert.equal(h.run('cachedArchive'), null);
});
