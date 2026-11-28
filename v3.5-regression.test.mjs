import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  devAdjust, freshRoom, updateConfig, startGame, play, advance, viewGame
} from './rules.mjs';
import { createApp } from './server.mjs';
import { LEARNING } from './learning-data.mjs';

function makeWolfRoom(roles, opts = {}) {
  const room = freshRoom('wolf', 1);
  room.owner = 'p1';
  room.seats = roles.map((_, i) => ({
    id: 'p' + (i + 1), name: '玩家' + (i + 1), avatar: 'moon',
    device: 'dev' + (i + 1), code: '00'.repeat(32), joinedAt: 1000, ready: true
  }));
  const counts = ['wolf', 'villager', 'seer', 'witch', 'guard', 'hunter'].map(r => roles.filter(x => x === r).length);
  updateConfig(room, {
    board: counts,
    winMode: opts.winMode ?? 'city',
    nightSeconds: 180,
    sheriffEnabled: opts.sheriffEnabled ?? true,
    lastWords: opts.lastWords ?? true
  });
  startGame(room, 1000);
  room.game.players.forEach((p, i) => { p.role = roles[i]; });
  room.game.wolf.potions = {};
  for (const p of room.game.players.filter(x => x.role === 'witch')) {
    room.game.wolf.potions[p.id] = { save: true, poison: true };
  }
  for (const p of room.game.players) play(room, p.id, 'identityConfirm', {}, 1001);
  advance(room, 1002);
  return room;
}

test('v3.5: 警上狼人自爆时首夜中刀猎人保留翻牌开枪资格，开枪后衔接遗言与入夜', () => {
  const room = makeWolfRoom(['wolf', 'wolf', 'hunter', 'villager', 'villager', 'seer'], { sheriffEnabled: true });
  play(room, 'p1', 'nightSubmit', { choice: 'target', target: 'p3' }, 2000);
  play(room, 'p2', 'nightSubmit', { choice: 'target', target: 'p3' }, 2001);
  play(room, 'p6', 'nightSubmit', { choice: 'pass' }, 2002);
  for (const id of ['p1', 'p2', 'p6']) play(room, id, 'nightReady', {}, 2003);
  advance(room, 2004);
  assert.equal(room.game.phase, 'sheriff_signup');

  play(room, 'p1', 'wolfSelfDestruct', { confirm: true }, 3000);
  assert.equal(room.game.phase, 'day_hunter');
  assert.equal(room.game.wolf.hunter, 'p3');

  // 猎人放弃开枪 -> 回到自爆狼遗言 -> 入夜
  play(room, 'p3', 'dayShot', { target: null }, 3100);
  assert.equal(room.game.phase, 'last_words');
  assert.equal(room.game.wolf.wordsActor, 'p1');
  play(room, 'p1', 'finishWords', {}, 3200);
  assert.equal(room.game.phase, 'night_one');
  assert.equal(room.game.wolf.day, 2);
});

test('v3.5: 首夜被毒狼人在警上自爆时死亡归因正确标记为自爆而非毒杀', () => {
  const room = makeWolfRoom(['wolf', 'wolf', 'witch', 'villager', 'villager', 'seer'], { sheriffEnabled: true });
  play(room, 'p1', 'nightSubmit', { choice: 'target', target: 'p4' }, 2000);
  play(room, 'p2', 'nightSubmit', { choice: 'target', target: 'p4' }, 2001);
  play(room, 'p6', 'nightSubmit', { choice: 'pass' }, 2002);
  for (const id of ['p1', 'p2', 'p6']) play(room, id, 'nightReady', {}, 2003);
  advance(room, 2004);
  play(room, 'p3', 'nightSubmit', { choice: 'poison', target: 'p1' }, 2010);
  play(room, 'p3', 'nightReady', {}, 2011);
  advance(room, 2012);
  assert.equal(room.game.phase, 'sheriff_signup');

  play(room, 'p1', 'wolfSelfDestruct', { confirm: true }, 3000);
  const p1Death = room.game.deaths.find(d => d.id === 'p1');
  assert.equal(p1Death?.cause, 'self_destruct');
  assert.equal(p1Death?.period, 'day');
  const view = viewGame(room, 'p2', []);
  assert.equal(view.players.find(p => p.id === 'p1').exit, 'self_destruct');
});

test('v3.5: 最后1狼被毒且猎人同夜中刀时，天亮直接结算好人胜且不进入冗余猎人阶段', () => {
  const room = makeWolfRoom(['wolf', 'hunter', 'villager', 'witch', 'seer', 'guard'], { sheriffEnabled: false, winMode: 'edge' });
  play(room, 'p1', 'nightSubmit', { choice: 'target', target: 'p2' }, 2000);
  play(room, 'p6', 'nightSubmit', { choice: 'target', target: 'p5' }, 2001);
  play(room, 'p5', 'nightSubmit', { choice: 'pass' }, 2002);
  for (const id of ['p1', 'p5', 'p6']) play(room, id, 'nightReady', {}, 2003);
  advance(room, 2004);
  play(room, 'p4', 'nightSubmit', { choice: 'poison', target: 'p1' }, 2010);
  play(room, 'p4', 'nightReady', {}, 2011);
  advance(room, 2012);
  assert.equal(room.game.phase, 'ended');
  assert.equal(room.game.outcome.winner, 'good');
  assert.equal(room.game.events.filter(e => e.kind === 'night_resolution').length, 1);
});

test('v3.5: 猎人文本池不含V2旧规则文案（第三阶段/预提交开枪/猎人不连锁）', () => {
  const dump = JSON.stringify(LEARNING.hunter);
  for (const banned of ['第三阶段', '预提交开枪', '猎人不连锁', '不会触发二次开枪']) {
    assert.ok(!dump.includes(banned), `不应残留旧规则文案: ${banned}`);
  }
});

test('v3.5联机回归: 房主跨房不瞬丢房主权、未入座开发者可见公开管理信息、SSE实时同步isDev、人数变动重置配置确认、自定义开发者口令', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moon-v35-'));
  let nowVal = 1_700_000_000_000;
  const app = createApp({
    dataDir: dir, storageDriver: 'snapshot', devPasscode: 'CustomDevPass99', now: () => nowVal, clockInterval: 0
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function req(path, { method = 'GET', body, cookie = '' } = {}) {
    const headers = { Origin: base, ...(cookie ? { Cookie: cookie } : {}) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const setCookies = res.headers.getSetCookie?.() ?? (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    const data = await res.json().catch(() => null);
    return { status: res.status, data, setCookies };
  }
  function mergeCookie(oldCookie, setCookies) {
    const map = new Map();
    for (const part of (oldCookie || '').split(';').map(s => s.trim()).filter(Boolean)) {
      const [k, ...v] = part.split('=');
      map.set(k, v.join('='));
    }
    for (const sc of setCookies) {
      const [k, ...v] = sc.split(';')[0].split('=');
      if (v.join('=')) map.set(k, v.join('=')); else map.delete(k);
    }
    return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  try {
    // 1. 6人入座并确认配置；第7人加入（推荐板子变化）应重置 configConfirmed
    const cookies = [];
    for (let i = 0; i < 6; i++) {
      let c = mergeCookie('', (await req('/api/lobby')).setCookies);
      const j = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: c, body: { action: 'join', data: { name: 'U' + (i + 1) } } });
      c = mergeCookie(c, j.setCookies);
      cookies.push(c);
    }
    const s0 = await req('/api/rooms/wolf-1', { cookie: cookies[0] });
    const cfg = await req('/api/rooms/wolf-1/actions', {
      method: 'POST', cookie: cookies[0],
      body: { action: 'configure', data: { board: null, winMode: 'city', nightSeconds: 180, sheriffEnabled: false, lastWords: true, epoch: s0.data.configEpoch } }
    });
    assert.equal(cfg.data.configConfirmed, true);

    let p7c = mergeCookie('', (await req('/api/lobby')).setCookies);
    const p7j = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: p7c, body: { action: 'join', data: { name: 'U7' } } });
    p7c = mergeCookie(p7c, p7j.setCookies);
    assert.equal(p7j.data.configConfirmed, false, '人数变化导致推荐板子改变后应重置配置确认');
    await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: p7c, body: { action: 'leave', data: {} } });

    // 重新确认配置并开局
    const s1 = await req('/api/rooms/wolf-1', { cookie: cookies[0] });
    const cfg2 = await req('/api/rooms/wolf-1/actions', {
      method: 'POST', cookie: cookies[0],
      body: { action: 'configure', data: { board: null, winMode: 'city', nightSeconds: 180, sheriffEnabled: false, lastWords: true, epoch: s1.data.configEpoch } }
    });
    for (let i = 1; i < 6; i++) {
      await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: cookies[i], body: { action: 'ready', data: { ready: true, epoch: cfg2.data.configEpoch } } });
    }
    const st = await req('/api/rooms/wolf-1/actions', { method: 'POST', cookie: cookies[0], body: { action: 'start', data: { confirm: true, epoch: cfg2.data.configEpoch } } });
    assert.equal(st.status, 200);

    // 2. 房主正常游戏超过120秒后浏览 wolf-2 -> 立即标记离线，但不会瞬间丢掉房主权
    nowVal += 130_000;
    await req('/api/rooms/wolf-1', { cookie: cookies[0] });
    await req('/api/rooms/wolf-1', { cookie: cookies[1] });
    nowVal += 1_000;
    await req('/api/rooms/wolf-2', { cookie: cookies[0] });
    nowVal += 1_000;
    const p2View = await req('/api/rooms/wolf-1', { cookie: cookies[1] });
    const u1Seat = p2View.data.seats.find(x => x.name === 'U1');
    assert.equal(u1Seat.online, false, '跨房后应立即显示离线');
    assert.equal(u1Seat.owner, true, '刚跨房1秒不应瞬间丧失房主权限');

    // 3. 开发者自定义口令 + SSE实时同步isDev + 未入座开发者可见 seats/devGame（不含秘密身份）
    let devC = mergeCookie('', (await req('/api/lobby')).setCookies);
    const ac = new AbortController();
    const sseRes = await fetch(base + '/api/lobby/stream', { headers: { Cookie: devC }, signal: ac.signal });
    const reader = sseRes.body.getReader();
    await reader.read(); // initial

    const badPass = await req('/api/dev/verify', { method: 'POST', cookie: devC, body: { passcode: 'invalid-test-passphrase' } });
    assert.equal(badPass.status, 401, '显式配置后也只接受当前口令');
    const okPass = await req('/api/dev/verify', { method: 'POST', cookie: devC, body: { passcode: 'CustomDevPass99' } });
    assert.equal(okPass.status, 200);
    devC = mergeCookie(devC, okPass.setCookies);

    const sseAfterVerify = new TextDecoder().decode((await reader.read()).value);
    assert.ok(sseAfterVerify.includes('"isDev":true'), '已有SSE连接应实时同步isDev=true');
    ac.abort();

    const devRoom = await req('/api/rooms/wolf-1', { cookie: devC });
    assert.equal(devRoom.data.isDev, true);
    assert.equal(devRoom.data.seats.length, 6);
    assert.ok(devRoom.data.devGame.phase && devRoom.data.devGame.phase !== 'ended');
    assert.equal(devRoom.data.game, undefined, '未入座开发者不应获取包含秘密身份的game字段');
  } finally {
    app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('关闭夜间自动推进后按原定期限走满 180 秒，等待期间不能追加行动', () => {
  const room = makeWolfRoom(['wolf', 'hunter', 'villager', 'witch', 'seer', 'guard'], { sheriffEnabled: false });
  const start = room.game.phaseAt;
  for (const id of ['p1', 'p5', 'p6']) {
    play(room, id, 'nightSubmit', { choice: 'pass' }, start + 1);
    play(room, id, 'nightReady', {}, start + 2);
  }
  devAdjust(room, 'dev', 'setNightAutoAdvance', { enabled: false }, start + 3);
  assert.equal(viewGame(room, 'p1', []).night.autoAdvance, false);
  advance(room, start + 89999);
  assert.equal(room.game.phase, 'night_one');
  advance(room, start + 90000);
  assert.equal(room.game.phase, 'night_two');
  play(room, 'p4', 'nightSubmit', { choice: 'pass' }, start + 90001);
  assert.throws(() => play(room, 'p4', 'nightReady', {}, start + 90002));
  advance(room, start + 159999);
  assert.equal(room.game.phase, 'night_two');
  advance(room, start + 160000);
  assert.equal(room.game.phase, 'night_wait');
  assert.equal(viewGame(room, 'p4', []).me.canAct, false);
  advance(room, start + 179999);
  assert.equal(room.game.phase, 'night_wait');
  const resumed = structuredClone(room);
  devAdjust(resumed, 'dev', 'setNightAutoAdvance', { enabled: true }, start + 179999);
  advance(resumed, start + 179999);
  assert.equal(resumed.game.phase, 'dawn');
  advance(room, start + 180000);
  assert.equal(room.game.phase, 'dawn');
  assert.equal(room.game.phaseAt, start + 180000);
});
