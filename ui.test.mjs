// DOM-contract smoke tests. These do not replace real browser layout verification.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import * as data from './game-data.mjs';
import * as presentation from './role-presentation.mjs';
import * as lessons from './learning-data.mjs';
import * as deck from './learning.mjs';
import { createCompositionGuard } from './composition.mjs';
import { advance, buildArchive, freshRoom, startGame, viewGame } from './rules.mjs';

import { effectIcon } from './table-effects.mjs';

function harness() {
  const memory = () => { const store = new Map(); return { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }; };
  const element = () => ({ dataset: {}, innerHTML: '', textContent: '', hidden: false, open: false, contains: () => false, querySelectorAll: () => [], querySelector: () => ({ setAttribute() {} }), addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() {}, showModal() { this.open = true; }, close() { this.open = false; } });
  const elements = Object.fromEntries(['#app', '#dialog', '#dialog-content', '#night-dialog', '#night-content', '#network', '#toast', '#connection', '.skip-link'].map(id => [id, element()]));
  const listeners = new Map(), scheduled = [];
  const document = { activeElement: null, hidden: false, documentElement: element(), body: element(), querySelector: selector => elements[selector] ?? null, querySelectorAll: () => [], addEventListener: (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); } };
  const context = vm.createContext({ effectIcon, ...data, ...lessons, ...deck, ...presentation, createCompositionGuard: () => createCompositionGuard(fn => scheduled.push(fn)), patchHTML: (el, html) => { el.innerHTML = html; }, document, location: { hash: '#lobby', origin: 'https://example.com', pathname: '/' }, navigator: { onLine: true }, window: { addEventListener() {}, scrollTo() {} }, crypto: webcrypto, sessionStorage: memory(), localStorage: memory(), AbortSignal, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, URL, console, fetch: () => { throw Error('unexpected network in render test'); } });
  let source = readFileSync(new URL('./app.mjs', import.meta.url), 'utf8').replace(/import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"];?\n/g, '').replace(/\nnavigate\(\);\s*$/, '\n');
  vm.runInContext(source, context);
  const set = (page, snapshot = null, pageData = null) => { Object.assign(context, { testPage: page, testSnapshot: snapshot, testData: pageData }); vm.runInContext(`page=testPage;snapshot=testSnapshot;pageData=testData;fetching=false;errorText='';ui={pick:null,team:[],choice:'',memo:'',chatDraft:'',savedMemo:false,draftTouched:false,quiz:null,lessonPage:'home',recover:false,phaseSeen:'',roomTab:'action',tableTab:'action',nightOpen:Boolean(nightScope(snapshot))}`, context); };
  const run = source => vm.runInContext(source, context);
  const click = (act, value = '') => { const target = { dataset: { act, value }, disabled: false, closest: selector => selector === '[data-act]' ? target : null }; for (const fn of listeners.get('click') ?? []) fn({ target }); };
  return { elements, set, run, click, html: () => elements['#app'].innerHTML + elements['#night-content'].innerHTML, dispatch: (name, event) => { for (const fn of listeners.get(name) ?? []) fn(event); }, flush: () => { while (scheduled.length) scheduled.shift()(); } };
}
function fixture(role = 'villager', type = 'wolf', n = type === 'wolf' ? 6 : 5) {
  const room = freshRoom(type, 1);
  room.seats = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: '玩家' + i, device: 'device' + i, ready: true, joinedAt: 1 })); room.owner = 'p0';
  startGame(room, 1_700_000_000_000); const p = room.game.players.find(p => p.id === 'p0');
  if (p.role !== role) { const peer = room.game.players.find(p => p.role === role); if (peer) [peer.role, p.role] = [p.role, peer.role]; else p.role = role; }
  return { room, view: () => ({ room: { id: room.id, type, number: 1, count: n, min: data.GAMES[type].min, max: data.GAMES[type].max, status: room.game.phase === 'ended' ? 'ended' : 'playing' }, self: { id: 'p0', name: '玩家0', owner: true, dev: false }, seats: room.seats.map(p => ({ ...p, online: true, owner: p.id === 'p0' })), config: room.config, configEpoch: room.configEpoch, configConfirmed: room.configConfirmed, allReady: true, board: { counts: data.WOLF_BOARDS[n], wolves: 2, good: 4, gods: 2, villagers: 2, size: n }, game: viewGame(room, 'p0', []), requests: [] }) };
}

test('大厅、房间列表、入座、规则、个人页(含开发者口令验证)、历史和后台可渲染且没有未定义文案', () => {
  const h = harness(); const rooms = Object.keys(data.GAMES).flatMap(type => [1, 2, 3].map(number => ({ id: type + '-' + number, type, number, count: 0, status: 'idle', ...data.GAMES[type] })));
  for (const [page, snapshot, payload] of [
    [{ view: 'lobby' }, { rooms }], [{ view: 'rooms', type: 'wolf' }, { rooms }], [{ view: 'rooms', type: 'avalon' }, { rooms }],
    [{ view: 'room', type: 'wolf', id: 'wolf-1' }, { room: rooms[0] }], [{ view: 'rules', type: 'wolf' }], [{ view: 'rules', type: 'avalon' }],
    [{ view: 'profile' }, null, { authenticated: false }], [{ view: 'history', offset: 0 }, null, { rows: [], more: false }],
    [{ view: 'admin', offset: 0 }, null, { enabled: true, authenticated: false }], [{ view: 'admin', offset: 0 }, null, { enabled: true, authenticated: true, rows: [], rooms }]
  ]) { h.set(page, snapshot, payload); h.run('paint()'); assert.ok(h.elements['#app'].innerHTML.length > 100, page.view); assert.ok(!h.elements['#app'].innerHTML.includes('undefined'), page.view); }
  h.set({ view: 'profile' }, null, { authenticated: false }); h.run('paint()');
  assert.ok(h.elements['#app'].innerHTML.includes('开发者身份验证'));
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8'); assert.equal(html.split('一切解释权归至高无上的牢白所有').length - 1, 1); assert.ok(html.includes('class="site-footer site-inner"'));
});

test('全14角色的【角色引导】与【月下小课堂】入口页+三大子页均可正常切换与换一条', () => {
  const h = harness();
  for (const role of Object.keys(data.ROLES)) {
    const type = data.WOLF_KEYS.includes(role) ? 'wolf' : 'avalon';
    const f = fixture(role, type, type === 'wolf' ? 6 : 5);
    advance(f.room, 1_700_000_030_001);
    const view = f.view();
    // Simulate unlocked state (completed night action for active night roles)
    if (view.game.night && view.game.me.canAct) view.game.me.action = { kind: 'pass', role };
    h.set({ view: 'room', id: type + '-1', type }, view);
    h.run("ui.roomTab='guide';paint()");
    assert.ok(h.html().includes('L1 基础认知'), role + ' L1');
    assert.ok(h.html().includes('L4 新手避坑'), role + ' L4');
    h.run("ui.roomTab='learn';paint()");
    const firstIntro = h.html();
    assert.ok(firstIntro.includes('角色打法推荐') && firstIntro.includes('术语科普') && firstIntro.includes('角色专属发言技巧'), role + ' 3 entries');
    h.click('next-lesson', 'intros');
    assert.notEqual(h.html(), firstIntro, role + ' intro renew');
    for (const sub of ['strategies', 'terms', 'speeches']) {
      h.click('lesson-page', sub);
      const before = h.html();
      assert.ok(!before.includes('undefined'), role + ' ' + sub);
      h.click('next-lesson', sub);
      assert.notEqual(h.html(), before, role + ' ' + sub + ' renew');
    }
  }
});

test('夜间有任务角色未操作前锁定小课堂并弹出角色引导提示，锁定后可主动进入小课堂', () => {
  const h = harness();
  const f = fixture('seer', 'wolf', 6);
  advance(f.room, 1_700_000_030_001);
  const viewBefore = f.view();
  h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, viewBefore);
  h.run('paint()');
  const html = h.html();
  assert.ok(html.includes('查验前可以先看看【角色引导】'));
  assert.ok(html.includes('月下小课堂 🔒'));
  // Attempting to switch to learn stays locked
  h.click('room-tab', 'learn');
  assert.equal(h.run('ui.roomTab'), 'action');
  // Switching to guide is allowed
  h.click('room-tab', 'guide');
  assert.equal(h.run('ui.roomTab'), 'guide');
  assert.ok(h.elements['#dialog-content'].innerHTML.includes('role-intro-stage'));
  h.click('close');
  h.click('room-tab', 'action');
  // Locking an action keeps the action tab and offers the classroom.
  const viewAfter = structuredClone(viewBefore);
  viewAfter.game.me.action = { kind: 'inspect', target: 'p1', camp: '好人' };
  h.run(`const viewAfterLock = ${JSON.stringify(viewAfter)}; resetLocalPhase(snapshot, viewAfterLock); snapshot = viewAfterLock; paint()`);
  assert.equal(h.run('ui.roomTab'), 'action');
  assert.match(h.html(), /查验结果.*进入月下小课堂/s);
  h.click('room-tab', 'learn');
  assert.equal(h.run('ui.roomTab'), 'learn');
  assert.equal(h.elements['#dialog'].open, false);
  assert.equal(h.run('ui.lessonPage'), 'home');
});

test('身份卡保留精简提示与底部引导文案，遮屏清除身份内容', () => {
  const h = harness(); const f = fixture('villager'); h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, f.view());
  const tips = []; for (let i = 0; i < 6; i++) { h.run('showIdentity()'); tips.push(h.elements['#dialog-content'].innerHTML.match(/<aside class="identity-tip">[\s\S]*?<\/aside>/)[0]); }
  assert.equal(new Set(tips).size, 6);
  assert.ok(h.elements['#dialog-content'].innerHTML.includes('可在【角色引导】'));
  h.run('privacyScreen()'); assert.ok(h.elements['#dialog-content'].innerHTML.includes('屏幕已遮住')); assert.ok(!h.elements['#dialog-content'].innerHTML.includes('role-copy'));
  assert.equal(h.run('document.body.dataset.private'), 'true'); h.click('close'); assert.equal(h.run('document.body.dataset.private'), 'false');
});

test('夜间窗内和桌外共用一个合法目标，查看公开记录后还原原标签', () => {
  const h = harness();
  const f = fixture('guard', 'wolf', 12);
  advance(f.room, 1_700_000_030_001);
  const s = f.view();
  s.game.me.previousGuard = 'p1';
  h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, s);
  h.run('paint()');
  assert.equal((h.elements['#night-content'].innerHTML.match(/class="night-seat"/g) ?? []).length, 12);
  h.click('pick', 'p1');
  assert.equal(h.run('ui.pick'), null);
  h.click('pick', 'p2');
  assert.match(h.html(), /data-key="night-seat-p2"[^>]*aria-pressed="true"/);
  h.click('room-tab', 'guide');
  h.click('close');
  h.click('night-dismiss');
  h.click('night-table-tab', 'record');
  assert.equal(h.elements['#night-dialog'].open, false);
  assert.match(h.html(), /data-pending="true".*公开时间线|公开时间线.*data-pending="true"/s);
  h.click('night-open');
  assert.equal(h.run('ui.roomTab'), 'guide');
  h.click('night-dismiss');
  h.click('pick', 'p3');
  assert.equal(h.elements['#night-dialog'].open, true);
  assert.equal(h.run('ui.roomTab'), 'action');
  assert.match(h.html(), /data-key="night-seat-p3"[^>]*aria-pressed="true"/);
});

test('等待房间显示手动开启游戏、狼人白天显示自爆按键、结算页必显结束原因', () => {
  const h = harness(); const f = fixture('wolf'); const waiting = f.view(); delete waiting.game; waiting.room.status = 'ready';
  h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, waiting); h.run('paint()');
  assert.ok(h.elements['#app'].innerHTML.includes('开启游戏'));
  assert.ok(h.elements['#app'].innerHTML.includes('确认/调整本局配置'));

  // 狼人白天显示自爆按键
  const dayWolf = fixture('wolf');
  dayWolf.room.game.phase = 'discussion';
  h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, dayWolf.view()); h.run('paint()');
  assert.ok(h.elements['#app'].innerHTML.includes('data-act="self-destruct"'));

  // 结算页展示结束原因与身份
  const ended = fixture('loyal', 'avalon');
  ended.room.game.phase = 'ended';
  ended.room.game.outcome = { winner: 'good', reason: '刺客未命中梅林' };
  h.set({ view: 'room', id: 'avalon-1', type: 'avalon' }, ended.view()); h.run('paint()');
  assert.ok(h.elements['#app'].innerHTML.includes('本局结束原因'));
  assert.ok(h.elements['#app'].innerHTML.includes('刺客未命中梅林'));
  assert.ok(h.elements['#app'].innerHTML.includes('身份揭晓'));

  const report = buildArchive(ended.room, 1_700_000_060_000);
  h.set({ view: 'match', id: report.id }, null, report); h.run('paint()');
  assert.ok(h.elements['#app'].innerHTML.includes('对局时间线'));
  assert.ok(!h.elements['#app'].innerHTML.includes('undefined'));
});

test('12人房间左右各6席、姓名完整转义、流放与夜亡图标区分，主操作区只显示一个标签', () => {
  const h = harness(), f = fixture('villager'); const state = f.view(); state.room.count = 12; state.seats = Array.from({ length: 12 }, (_, i) => ({ id: 'p' + i, name: i === 3 ? '<小明>' : '朋友' + i, avatar: 'cat', online: true, ready: true, owner: i === 0 }));
  state.game.players = state.seats.map((p, i) => ({ ...p, alive: i > 1, exit: i === 0 ? 'exile' : i === 1 ? 'night' : null })); state.game.me.alive = false;
  h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, state); h.run('paint()'); const html = h.elements['#app'].innerHTML;
  const left = html.split('aria-label="左侧玩家">')[1].split('</aside>')[0], right = html.split('aria-label="右侧玩家">')[1].split('</aside>')[0];
  assert.equal((left.match(/data-key="seat-p/g) ?? []).length, 6); assert.equal((right.match(/data-key="seat-p/g) ?? []).length, 6);
  assert.ok(html.includes('exile-stamp')); assert.ok(html.includes('skull-icon')); assert.ok(html.includes('&lt;小明&gt;')); assert.equal((html.match(/id="room-pane"/g) ?? []).length, 1); assert.ok(!html.includes('chat-form')); assert.ok(!html.includes('learning-panel'));
});

test('所有新增竞选、警徽、遗言、猎人翻牌、仙女阶段都有可用的中央操作面板', () => {
  const h = harness(), w = fixture('villager'); const g = w.room.game; g.wolf.sheriff.election.candidates = ['p0', 'p1']; g.wolf.sheriff.election.voters = ['p2', 'p3', 'p4', 'p5'];
  for (const phase of ['sheriff_signup', 'sheriff_speech', 'sheriff_vote', 'sheriff_pk_speech', 'sheriff_pk_vote', 'badge_transfer', 'last_words', 'day_hunter']) {
    g.phase = phase; g.wolf.sheriff.holder = 'p0'; g.wolf.wordsActor = 'p0'; g.wolf.hunter = 'p0'; h.set({ view: 'room', id: 'wolf-1', type: 'wolf' }, w.view()); h.run('paint()'); assert.ok(h.elements['#app'].innerHTML.includes('action-panel'), phase); assert.ok(!h.elements['#app'].innerHTML.includes('undefined'), phase);
  }
  const a = fixture('loyal', 'avalon', 8); a.room.game.avalon.lady.holder = 'p0'; a.room.game.avalon.lady.lastActor = 'p0'; a.room.game.avalon.lady.history = [{ actor: 'p0', target: 'p1', round: 2, camp: '好人' }];
  for (const phase of ['lady_lake', 'lady_result']) { a.room.game.phase = phase; h.set({ view: 'room', id: 'avalon-1', type: 'avalon' }, a.view()); h.run('paint()'); assert.ok(h.elements['#app'].innerHTML.includes('action-panel')); assert.ok(!h.elements['#app'].innerHTML.includes('undefined')); }
});
