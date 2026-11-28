import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './server.mjs';

function extractSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const raw = headers.get('set-cookie');
  return raw ? raw.split(/,(?=\s*[a-zA-Z0-9_-]+=)/) : [];
}

function makeClient(shared) {
  const cookies = new Map();
  async function request(path, body, { redirect = 'follow' } = {}) {
    const response = await fetch(shared.origin + path, {
      method: body ? 'POST' : 'GET',
      redirect,
      headers: {
        ...(cookies.size ? { cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') } : {}),
        ...(body ? { origin: shared.origin, 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    for (const line of extractSetCookies(response.headers)) {
      const [k, v] = line.trim().split(';')[0].split('=');
      if (v) cookies.set(k, v); else cookies.delete(k);
    }
    return response;
  }
  const state = id => request('/api/rooms/' + id).then(r => r.json());
  const action = async (id, actionName, data = {}, expected = 200) => {
    const s = await state(id);
    const res = await request('/api/rooms/' + id + '/actions', { action: actionName, data, gameId: s.game?.id, turn: s.game?.turn });
    const view = await res.json();
    assert.equal(res.status, expected, `action=${actionName} expected=${expected} got=${res.status}: ${JSON.stringify(view)}`);
    return view;
  };
  return { request, state, action };
}

test('阿瓦隆首次游玩强制观看介绍视频：触发、302外链跳转、90秒防跳过锁定、全员确认开局、老玩家跳过与混合触发', { timeout: 25000 }, async () => {
  let now = 1_750_000_000_000;
  const dir = mkdtempSync(join(process.cwd(), '.qa-avalon-tut-'));
  const shared = {};
  const options = { dataDir: dir, storageDriver: 'snapshot', devPasscode: 'fixture-dev-passphrase', clockInterval: 0, now: () => now };
  const boot = async () => {
    shared.app = createApp(options);
    await new Promise(r => shared.app.server.listen(0, '127.0.0.1', r));
    shared.origin = 'http://127.0.0.1:' + shared.app.server.address().port;
  };
  await boot();
  try {
    const id = 'avalon-1';
    const players = Array.from({ length: 5 }, () => makeClient(shared));
    const [owner, p1, p2, p3, p4] = players;
    for (const [i, p] of players.entries()) {
      await p.action(id, 'join', { name: 'A' + i });
    }
    // 房主确认配置
    let s = await owner.state(id);
    await owner.action(id, 'configure', { preset: 'base', ladyEnabled: true, epoch: s.configEpoch });
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.hasFirstTimer, true);
    assert.equal(s.avalonTutorial.active, false);

    // 未触发表前：开发者一键强开也应被拦截
    const unseatedDev = makeClient(shared);
    assert.equal((await unseatedDev.request('/api/dev/verify', { passcode: 'fixture-dev-passphrase' })).status, 200);
    await unseatedDev.action(id, 'devStart', {}, 409);

    // 前 3 名普通玩家准备：尚未触发
    for (const p of [p1, p2, p3]) {
      await p.action(id, 'ready', { ready: true, epoch: s.configEpoch });
    }
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.active, false, '仍有非房主玩家未准备时不应触发');

    // 最后 1 名非房主玩家准备 -> 自动触发全员介绍视频流程
    await p4.action(id, 'ready', { ready: true, epoch: s.configEpoch });
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.active, true, '全员非房主玩家准备后应自动触发');
    assert.equal(s.avalonTutorial.totalCount, 5);
    assert.equal(s.avalonTutorial.confirmedCount, 0);
    assert.equal(s.seats.every(seat => !seat.ready), true, '触发后全员（含房主）应重置为待正式准备');

    // 未点击跳转前不可确认、不可用普通 ready 绕过、不可开局
    await owner.action(id, 'tutorialConfirm', {}, 409);
    await p1.action(id, 'ready', { ready: true, epoch: s.configEpoch }, 409);
    await owner.action(id, 'start', { confirm: true, epoch: s.configEpoch }, 409);
    await unseatedDev.action(id, 'devStart', {}, 409);

    // 房主点击外链跳转接口 -> 返回 302 指向 https://b23.tv/VoAJgnT，后端自动启动 90 秒倒计时
    const redirRes = await owner.request(`/api/rooms/${id}/tutorial-redirect`, null, { redirect: 'manual' });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get('location'), 'https://b23.tv/VoAJgnT');
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.self.redirected, true);
    const ownerUnlockAt = s.avalonTutorial.self.unlockAt;
    assert.equal(ownerUnlockAt, now + 90_000, '倒计时应精确为 90 秒');

    // 重复点击跳转不会重置倒计时
    now += 10_000;
    const redirRes2 = await owner.request(`/api/rooms/${id}/tutorial-redirect`, null, { redirect: 'manual' });
    assert.equal(redirRes2.status, 302);
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.self.unlockAt, ownerUnlockAt, '重复点击跳转不应重置已有倒计时');

    // 其他 4 人通过 tutorialRedirect 启动倒计时
    for (const p of [p1, p2, p3, p4]) {
      await p.action(id, 'tutorialRedirect', {});
    }

    // 倒计时期间模拟服务重启/页面刷新：状态与剩余倒计时完整保留
    now += 40_000; // 房主已过 50s，其余人已过 40s
    await shared.app.close();
    await boot();
    assert.equal((await unseatedDev.request('/api/dev/verify', { passcode: 'fixture-dev-passphrase' })).status, 200);
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.active, true);
    assert.equal(s.avalonTutorial.self.unlockAt, ownerUnlockAt, '重启后倒计时时间戳应持久化保留');

    // 截止前最后一毫秒仍不可确认。
    now = ownerUnlockAt - 1;
    await owner.action(id, 'tutorialConfirm', {}, 409);

    // 房主满 90 秒确认正式准备；此时其余 4 人未确认，房主与开发者仍不可开局
    now = ownerUnlockAt;
    await owner.action(id, 'tutorialConfirm', {});
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.self.confirmed, true);
    assert.equal(s.avalonTutorial.confirmedCount, 1);
    await owner.action(id, 'start', { confirm: true, epoch: s.configEpoch }, 409);
    await unseatedDev.action(id, 'devStart', {}, 409);

    // 其余 4 人满 90 秒并逐一确认
    now += 15_000;
    for (const p of [p1, p2, p3]) {
      await p.action(id, 'tutorialConfirm', {});
    }
    // 仍差 p4 一人：仍禁止开局
    await owner.action(id, 'start', { confirm: true, epoch: s.configEpoch }, 409);
    await p4.action(id, 'tutorialConfirm', {});

    // 全员 5 人完成正式准备 -> 房主顺利开局
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.allConfirmed, true);
    assert.equal(s.allReady, true);
    await owner.action(id, 'start', { confirm: true, epoch: s.configEpoch });
    s = await owner.state(id);
    assert.ok(s.game && s.game.type === 'avalon', '全员正式准备后应成功开局');

    // 结束第一局并再来一局：原班 5 人均为老玩家 -> 跳过介绍视频直接允许开局
    await owner.action(id, 'forceEnd', { confirm: true });
    await owner.action(id, 'next');
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.hasFirstTimer, false, '游玩过阿瓦隆的原班人马不应再被判为首次游玩');
    for (const p of [p1, p2, p3, p4]) {
      await p.action(id, 'ready', { ready: true, epoch: s.configEpoch });
    }
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.active, false, '全体老玩家应直接跳过介绍视频流程');
    assert.equal(s.allReady, true);
    await owner.action(id, 'start', { confirm: true, epoch: s.configEpoch });
    assert.ok((await owner.state(id)).game, '全体老玩家应可直接开局');

    // 结束第二局，换入 1 名新玩家（4老+1新） -> 仍对全体 5 人强制触发视频流程
    await owner.action(id, 'forceEnd', { confirm: true });
    await owner.action(id, 'next');
    await p4.action(id, 'leave');
    const newbie = makeClient(shared);
    await newbie.action(id, 'join', { name: 'Newbie' });
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.hasFirstTimer, true, '只要有 1 名首次游玩玩家就应标记 hasFirstTimer');
    for (const p of [p1, p2, p3, newbie]) {
      await p.action(id, 'ready', { ready: true, epoch: s.configEpoch });
    }
    s = await owner.state(id);
    assert.equal(s.avalonTutorial.active, true, '4老+1新应向全桌5人强制触发教程视频');
    assert.equal(s.avalonTutorial.totalCount, 5);
  } finally {
    await shared.app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('复杂联机边界：房主开发者同人、房主开发者不同人、中途加入/退出防卡死、狼人杀无回归', { timeout: 25000 }, async () => {
  let now = 1_760_000_000_000;
  const dir = mkdtempSync(join(process.cwd(), '.qa-avalon-edge-'));
  const shared = {};
  shared.app = createApp({ dataDir: dir, storageDriver: 'snapshot', devPasscode: 'fixture-dev-passphrase', clockInterval: 0, now: () => now });
  await new Promise(r => shared.app.server.listen(0, '127.0.0.1', r));
  shared.origin = 'http://127.0.0.1:' + shared.app.server.address().port;
  try {
    // 场景 1：房主与开发者为不同人（均在座）
    const id1 = 'avalon-1';
    const [owner1, seatedDev, a2, a3, a4] = Array.from({ length: 5 }, () => makeClient(shared));
    assert.equal((await seatedDev.request('/api/dev/verify', { passcode: 'fixture-dev-passphrase' })).status, 200);
    for (const [i, p] of [owner1, seatedDev, a2, a3, a4].entries()) {
      await p.action(id1, 'join', { name: 'S' + i });
    }
    let s1 = await owner1.state(id1);
    await owner1.action(id1, 'configure', { preset: 'base', ladyEnabled: true, epoch: s1.configEpoch });
    s1 = await owner1.state(id1);
    // 仅非房主、非开发者的 3 名玩家准备（seatedDev 不点准备）-> 立即触发全员教程
    for (const p of [a2, a3, a4]) {
      await p.action(id1, 'ready', { ready: true, epoch: s1.configEpoch });
    }
    s1 = await owner1.state(id1);
    assert.equal(s1.avalonTutorial.active, true, '除房主和在座开发者外的玩家全员准备即应触发');
    // 在座开发者即使未点初始准备，也必须看满 90 秒并确认，否则无法 devStart
    for (const p of [owner1, a2, a3, a4]) await p.action(id1, 'tutorialRedirect', {});
    now += 90_000;
    for (const p of [owner1, a2, a3, a4]) await p.action(id1, 'tutorialConfirm', {});
    await seatedDev.action(id1, 'devStart', {}, 409);

    // 倒计时期间新玩家第 6 人加入 -> 原有 4 人确认状态保留，第 6 人进入观看流程
    const lateJoiner = makeClient(shared);
    await lateJoiner.action(id1, 'join', { name: 'Late6' });
    s1 = await owner1.state(id1);
    assert.equal(s1.avalonTutorial.active, true);
    assert.equal(s1.avalonTutorial.totalCount, 6);
    assert.equal(s1.avalonTutorial.confirmedCount, 4, '新玩家加入不应清空已确认玩家的进度');

    // 倒计时期间第 6 人又退出（剩余 5 人仍满足开局人数）-> 不卡死，seatedDev 看完确认后即可由开发者开局
    await lateJoiner.action(id1, 'leave');
    s1 = await owner1.state(id1);
    assert.equal(s1.avalonTutorial.totalCount, 5);
    assert.equal(s1.avalonTutorial.confirmedCount, 4);
    await seatedDev.action(id1, 'tutorialRedirect', {});
    now += 90_000;
    await seatedDev.action(id1, 'tutorialConfirm', {});
    await seatedDev.action(id1, 'devStart', {});
    assert.ok((await owner1.state(id1)).game, '全员含开发者确认后，开发者应可顺利开局');

    // 场景 2：房主与开发者为同一人 + 中途退人导致不足 5 人时自动解除弹窗锁定
    const id2 = 'avalon-2';
    const [ownerDev, b1, b2, b3, b4] = Array.from({ length: 5 }, () => makeClient(shared));
    assert.equal((await ownerDev.request('/api/dev/verify', { passcode: 'fixture-dev-passphrase' })).status, 200);
    for (const [i, p] of [ownerDev, b1, b2, b3, b4].entries()) {
      await p.action(id2, 'join', { name: 'B' + i });
    }
    let s2 = await ownerDev.state(id2);
    await ownerDev.action(id2, 'configure', { preset: 'base', ladyEnabled: true, epoch: s2.configEpoch });
    s2 = await ownerDev.state(id2);
    for (const p of [b1, b2, b3, b4]) {
      await p.action(id2, 'ready', { ready: true, epoch: s2.configEpoch });
    }
    s2 = await ownerDev.state(id2);
    assert.equal(s2.avalonTutorial.active, true, '房主与开发者为同一人时应正常触发');
    // 房主/开发者本人未确认前禁止开局
    await ownerDev.action(id2, 'devStart', {}, 409);
    // b4 中途退出，人数降为 4 人 -> 教程弹窗自动取消，防止剩余玩家卡死
    await b4.action(id2, 'leave');
    s2 = await ownerDev.state(id2);
    assert.equal(s2.avalonTutorial.active, false, '人数不足 5 人时应自动解除教程弹窗锁定');

    // 场景 3：房主掉线后自动换主。新房主可移除离线座位，已确认的人可继续开局。
    const id3 = 'avalon-3';
    const [absentOwner, ...online] = Array.from({ length: 6 }, () => makeClient(shared));
    for (const [i, p] of [absentOwner, ...online].entries()) {
      await p.action(id3, 'join', { name: 'C' + i });
    }
    const configured = await absentOwner.state(id3);
    const absentId = configured.self.id;
    await absentOwner.action(id3, 'configure', { preset: 'base', epoch: configured.configEpoch });
    await Promise.all(online.map(p => p.action(id3, 'ready', { ready: true, epoch: configured.configEpoch })));
    await Promise.all(online.map(p => p.request('/api/rooms/' + id3 + '/tutorial-redirect', null, { redirect: 'manual' })));
    now += 90_000;
    await Promise.all(online.map(p => p.action(id3, 'tutorialConfirm')));
    now += 31_000;
    shared.app.tick();
    const successor = online[0];
    const afterTransfer = await successor.state(id3);
    assert.equal(afterTransfer.self.owner, true);
    assert.equal(afterTransfer.avalonTutorial.confirmedCount, 5);
    const afterKick = await successor.action(id3, 'kick', { target: absentId, confirm: true });
    assert.equal(afterKick.avalonTutorial.allConfirmed, true);
    const opened = await successor.action(id3, 'start', { confirm: true, epoch: afterKick.configEpoch });
    now = opened.game.deadline;
    shared.app.tick();
    const nomination = await successor.state(id3);
    assert.equal(nomination.game.phase, 'nomination', '离线玩家未确认身份时，身份倒计时仍会继续推进');
    const advanced = await successor.action(id3, 'forcePhase', { confirm: true });
    assert.equal(advanced.game.phase, 'nomination');
    assert.equal(advanced.game.avalon.rejects, 1, '队长缺席时房主仍可顺延本次提名');

    // 场景 4：狼人杀房间完全不受影响
    const wolfId = 'wolf-1';
    const wolfPlayers = Array.from({ length: 6 }, () => makeClient(shared));
    for (const [i, p] of wolfPlayers.entries()) {
      await p.action(wolfId, 'join', { name: 'W' + i });
    }
    let sw = await wolfPlayers[0].state(wolfId);
    assert.equal(sw.avalonTutorial, undefined);
    await wolfPlayers[0].action(wolfId, 'configure', { board: null, winMode: 'city', nightSeconds: 180, sheriffEnabled: true, lastWords: true, epoch: sw.configEpoch });
    sw = await wolfPlayers[0].state(wolfId);
    for (const p of wolfPlayers.slice(1)) await p.action(wolfId, 'ready', { ready: true, epoch: sw.configEpoch });
    await wolfPlayers[0].action(wolfId, 'start', { confirm: true, epoch: sw.configEpoch });
    assert.ok((await wolfPlayers[0].state(wolfId)).game?.type === 'wolf', '狼人杀原有流程应完全不受影响');
  } finally {
    await shared.app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test('前端 UI 与交互验证：前置文案、强制全屏弹窗、ESC/切页防关闭、顶部90秒倒计时归零自动出现正式准备按钮与全桌进度', async () => {
  const vm = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const { webcrypto } = await import('node:crypto');
  const data = await import('./game-data.mjs');
  const presentation = await import('./role-presentation.mjs');
  const lessons = await import('./learning-data.mjs');
  const deck = await import('./learning.mjs');
  const { createCompositionGuard } = await import('./composition.mjs');
  const { effectIcon } = await import('./table-effects.mjs');

  let fakeNow = 1_770_000_000_000;
  const memory = () => { const store = new Map(); return { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }; };
  const makeEl = () => {
    const elListeners = new Map();
    const el = {
      dataset: {}, innerHTML: '', textContent: '', hidden: false, open: false,
      style: { setProperty() {} },
      contains: () => false,
      querySelectorAll: (sel) => {
        if (sel === '[data-tutorial-clock]') return el._clockEls ?? [];
        if (sel === '[data-tutorial-bar]') return el._barEls ?? [];
        return [];
      },
      querySelector: (sel) => {
        if (sel === '[data-act="tutorial-confirm"]') return el.innerHTML.includes('data-act="tutorial-confirm"') ? {} : null;
        return { setAttribute() {} };
      },
      addEventListener: (name, fn) => { if (!elListeners.has(name)) elListeners.set(name, []); elListeners.get(name).push(fn); },
      dispatch: (name, evt) => { for (const fn of elListeners.get(name) ?? []) fn(evt); },
      setAttribute() {}, removeAttribute() {}, focus() {},
      showModal() { this.open = true; },
      close() { this.open = false; }
    };
    return el;
  };
  const elements = Object.fromEntries(['#app', '#dialog', '#dialog-content', '#night-dialog', '#night-content', '#tutorial-dialog', '#network', '#toast', '#connection', '.skip-link'].map(id => [id, makeEl()]));
  const docListeners = new Map();
  const locationObj = { hash: '#room/avalon-1', origin: 'https://example.com', pathname: '/' };
  const document = {
    activeElement: null, hidden: false, documentElement: makeEl(), body: makeEl(),
    querySelector: s => elements[s] ?? null, querySelectorAll: () => [],
    addEventListener: (name, fn) => { if (!docListeners.has(name)) docListeners.set(name, []); docListeners.get(name).push(fn); }
  };
  const FakeDate = class extends Date {
    static now() { return fakeNow; }
  };
  const context = vm.createContext({
    Date: FakeDate, effectIcon, ...data, ...lessons, ...deck, ...presentation,
    createCompositionGuard: () => createCompositionGuard(fn => fn()),
    patchHTML: (el, html) => { el.innerHTML = html; },
    document, location: locationObj, navigator: { onLine: true },
    window: { addEventListener() {}, scrollTo() {} },
    crypto: webcrypto, sessionStorage: memory(), localStorage: memory(),
    AbortSignal, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, URL, console,
    fetch: () => Promise.resolve({ ok: true, json: async () => ({}) })
  });
  const source = readFileSync(new URL('./app.mjs', import.meta.url), 'utf8')
    .replace(/import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"];?\n/g, '')
    .replace(/\nnavigate\(\);\s*$/, '\n');
  vm.runInContext(source, context);

  const makeSnap = ({ active = false, redirected = false, unlockAt = null, confirmed = false, confirmedCount = 0, allConfirmed = false }) => ({
    serverNow: fakeNow,
    room: { id: 'avalon-1', type: 'avalon', number: 1, count: 5, min: 5, max: 10, status: allConfirmed ? 'ready' : 'waiting' },
    self: { id: 'p0', name: '房主', owner: true, dev: false },
    seats: Array.from({ length: 5 }, (_, i) => ({ id: 'p' + i, name: i === 0 ? '房主' : '玩家' + i, avatar: 'moon', online: true, ready: allConfirmed || (i === 0 && confirmed), owner: i === 0, dev: false })),
    config: { preset: 'base', ladyEnabled: true }, configEpoch: 2, configConfirmed: true, allReady: allConfirmed,
    board: { good: 3, bad: 2, options: [{ id: 'base', name: '基础局', valid: true }], roles: ['merlin', 'loyal', 'loyal', 'assassin', 'minion'], error: '' },
    avalonTutorial: {
      url: 'https://b23.tv/VoAJgnT', durationMs: 90_000, hasFirstTimer: true,
      active, allConfirmed, confirmedCount, watchingCount: redirected && !confirmed ? 1 : 0, totalCount: 5,
      players: Array.from({ length: 5 }, (_, i) => ({
        id: 'p' + i, name: i === 0 ? '房主' : '玩家' + i, owner: i === 0, dev: false, firstTime: true,
        redirected: i === 0 ? redirected : confirmedCount > i,
        unlockAt: i === 0 ? unlockAt : null,
        confirmed: i === 0 ? confirmed : confirmedCount > i
      })),
      self: { id: 'p0', name: '房主', owner: true, dev: false, firstTime: true, redirected, unlockAt, confirmed }
    }
  });

  // 1. 等待准备界面展示前置提示文案
  vm.runInContext(`page = { view: 'room', id: 'avalon-1', type: 'avalon' }; ui = { pick: null, team: [], choice: '', memo: '', chatDraft: '', savedMemo: false, draftTouched: false, quiz: null, lessonPage: 'home', recover: false, phaseSeen: '', roomTab: 'action', tableTab: 'action', nightOpen: false, avatar: 'moon' };`, context);
  context._snap = makeSnap({ active: false });
  vm.runInContext('accept(_snap, Date.now());', context);
  assert.ok(elements['#app'].innerHTML.includes('首次游玩需在全员初步准备后观看完阿瓦隆教程视频，点击确认后才视为正式准备，待全部玩家观看完毕后房主或开发者方可开启游戏。'));
  assert.equal(elements['#tutorial-dialog'].open, false);

  // 2. 触发后弹出强制全屏提示框，含指定文字与外链按钮
  context._snap = makeSnap({ active: true, redirected: false });
  vm.runInContext('accept(_snap, Date.now());', context);
  const tutEl = elements['#tutorial-dialog'];
  assert.equal(tutEl.open, true, '触发后应强制打开全屏弹窗');
  assert.ok(tutEl.innerHTML.includes('首次游玩游戏，请仔细观看阿瓦隆介绍视频'));
  assert.ok(tutEl.innerHTML.includes('https://b23.tv/VoAJgnT'));
  assert.ok(tutEl.innerHTML.includes('/api/rooms/avalon-1/tutorial-redirect'));
  assert.ok(tutEl.innerHTML.includes('在当前页面打开视频'));
  assert.ok(tutEl.innerHTML.includes('座位与退出'));
  assert.ok(!tutEl.innerHTML.includes('data-act="tutorial-confirm"'), '未跳转及倒计时前不得出现正式准备按钮');

  // 3. 防跳过：ESC/cancel 被拦截、切出页面 visibilitychange 不关闭教程弹窗、修改 hash 导航被拉回原房间
  let prevented = false;
  tutEl.dispatch('cancel', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true, 'cancel 事件必须被阻止');
  assert.equal(tutEl.open, true);
  document.hidden = true;
  for (const fn of docListeners.get('visibilitychange') ?? []) fn({});
  assert.equal(tutEl.open, true, '切出观看外部视频时不得关闭教程弹窗');
  document.hidden = false;
  locationObj.hash = '#lobby';
  vm.runInContext('navigate();', context);
  assert.equal(locationObj.hash, '#room/avalon-1', '倒计时锁定期间禁止通过返回/hash 逃离房间');
  assert.equal(tutEl.open, true);

  // 4. 点击外链后顶部出现 90 秒倒计时条，实时流畅刷新直至 00:00 自动出现正式准备按钮
  const unlockAt = fakeNow + 90_000;
  context._snap = makeSnap({ active: true, redirected: true, unlockAt });
  vm.runInContext('accept(_snap, Date.now());', context);
  assert.ok(tutEl.innerHTML.includes('data-tutorial-top="true"'), '跳转后原页面上方应显示倒计时条');
  assert.ok(tutEl.innerHTML.includes('01:30'), '初始倒计时应显示 01:30');
  assert.ok(!tutEl.innerHTML.includes('data-act="tutorial-confirm"'), '倒计时中不得出现正式准备按钮');

  const mockClock = { textContent: '01:30' };
  const mockBar = { max: 90000, value: 0 };
  tutEl._clockEls = [mockClock];
  tutEl._barEls = [mockBar];
  fakeNow += 45_000;
  vm.runInContext('refreshClocks();', context);
  assert.equal(mockClock.textContent, '00:45', '45秒后倒计时应精确更新为 00:45');
  assert.equal(mockBar.value, 45_000);

  fakeNow += 45_000;
  vm.runInContext('refreshClocks();', context);
  assert.ok(tutEl.innerHTML.includes('我已观看完介绍视频，下面正式准备游玩游戏'), '90秒结束时应自动显示正式准备按钮');
  assert.ok(tutEl.innerHTML.includes('data-act="tutorial-confirm"'));
  vm.runInContext('busy = true; refreshClocks();', context);
  assert.match(tutEl.innerHTML, /data-act="tutorial-confirm" disabled/);
  vm.runInContext("busy = false; tutorialError = '连接失败，请重试'; refreshClocks();", context);
  assert.doesNotMatch(tutEl.innerHTML, /data-act="tutorial-confirm" disabled/);
  assert.ok(tutEl.innerHTML.includes('连接失败，请重试'));

  // 5. 房主确认正式准备后关闭弹窗，页面展示全桌进度；未全员确认前禁用开局，全员确认后允许开局
  context._snap = makeSnap({ active: true, redirected: true, unlockAt, confirmed: true, confirmedCount: 1, allConfirmed: false });
  vm.runInContext('accept(_snap, Date.now());', context);
  assert.equal(tutEl.open, false, '点击正式准备后应关闭全屏弹窗');
  assert.ok(elements['#app'].innerHTML.includes('1 / 5 人已完成'));
  assert.ok(elements['#app'].innerHTML.includes('data-act="start" disabled'), '全员未完成前开启游戏按钮必须禁用');

  context._snap = makeSnap({ active: true, redirected: true, unlockAt, confirmed: true, confirmedCount: 5, allConfirmed: true });
  vm.runInContext('accept(_snap, Date.now());', context);
  assert.ok(elements['#app'].innerHTML.includes('5 / 5 人已完成'));
  assert.ok(!elements['#app'].innerHTML.includes('data-act="start" disabled'), '全员完成后开启游戏按钮应解锁');
});
