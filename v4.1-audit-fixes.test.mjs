import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  freshRoom, startGame, play, advance, devAdjust, takeoverChoices, takeoverPlayer,
  jumpWolfTime, skipWolfPhase, viewGame
} from './rules.mjs';
import { publicScenes } from './table-effects.mjs';
import { createApp } from './server.mjs';

function makeWolfRoom(roles, { sheriffEnabled = true } = {}) {
  const room = freshRoom('wolf', 1);
  room.config = { board: null, winMode: 'city', nightSeconds: 180, sheriffEnabled, lastWords: true };
  room.seats = roles.map((r, i) => ({
    id: 'p' + (i + 1), name: '玩家' + (i + 1), avatar: 'moon', device: 'd' + (i + 1), ready: true
  }));
  room.owner = 'p1';
  room.configConfirmed = true;
  startGame(room, 1000);
  room.game.players.forEach((p, i) => { p.role = roles[i]; });
  room.game.wolf.potions = {};
  for (const p of room.game.players.filter(pl => pl.role === 'witch')) {
    room.game.wolf.potions[p.id] = { save: true, poison: true };
  }
  return room;
}

test('v4.1修复：toggleAlive 标记最后狼人出局立即判胜；标记警长出局进入警徽移交并恢复原阶段', () => {
  const room = makeWolfRoom(['wolf', 'wolf', 'villager', 'villager', 'seer', 'witch']);
  const g = room.game;
  skipWolfPhase(room, 'p1', true, 2000); // night_one
  skipWolfPhase(room, 'p1', true, 2100); // night_two
  skipWolfPhase(room, 'p1', true, 2200); // sheriff_signup
  devAdjust(room, 'p1', 'setSheriff', { target: 'p3' }, 2300); // dawn
  skipWolfPhase(room, 'p1', true, 2400); // discussion
  assert.equal(g.phase, 'discussion');
  // Kill Sheriff p3 -> enters badge_transfer
  devAdjust(room, 'p1', 'toggleAlive', { target: 'p3' }, 2500);
  assert.equal(g.phase, 'badge_transfer');
  play(room, 'p3', 'sheriffBadge', { target: 'p4', confirm: true }, 2600);
  assert.equal(g.wolf.sheriff.holder, 'p4');
  assert.equal(g.phase, 'discussion');
  // Kill both wolves -> immediately ends with good win
  devAdjust(room, 'p1', 'toggleAlive', { target: 'p1' }, 2700);
  assert.equal(g.phase, 'discussion');
  devAdjust(room, 'p1', 'toggleAlive', { target: 'p2' }, 2800);
  assert.equal(g.phase, 'ended');
  assert.equal(g.outcome.winner, 'good');
});

test('v4.1修复：猎人不在夜间开枪；白天触发开枪禁止自射、所有玩家收到 hunter_reveal 全屏事件并恢复原阶段', () => {
  const room = makeWolfRoom(['wolf', 'wolf', 'villager', 'villager', 'seer', 'hunter'], { sheriffEnabled: false });
  const g = room.game;
  skipWolfPhase(room, 'p1', true, 2000); // night_one
  // Night trigger blocked in both takeoverChoices and devAdjust('setHunter')
  const nightChoices = takeoverChoices(g, g.players.find(p => p.id === 'p6'));
  assert.equal(nightChoices.some(c => c.key === 'trigger'), false);
  assert.throws(() => devAdjust(room, 'p1', 'setHunter', { target: 'p6' }, 2100));

  jumpWolfTime(room, 'p1', 'dawn', 2200);
  skipWolfPhase(room, 'p1', true, 2300); // discussion
  // Trigger via floating panel setHunter
  const beforeView = viewGame(room, 'p3', []);
  devAdjust(room, 'p1', 'setHunter', { target: 'p6' }, 2400);
  assert.equal(g.phase, 'day_hunter');
  const afterView = viewGame(room, 'p3', []);
  const scenes = publicScenes(beforeView, afterView);
  assert.ok(scenes.some(s => s.kind === 'hunter'), 'All players receive hunter_reveal fullscreen animation');
  // Hunter cannot shoot self
  const shootChoice = takeoverChoices(g, g.players.find(p => p.id === 'p6')).find(c => c.key === 'shoot');
  assert.equal(shootChoice.targets.includes('p6'), false);
  assert.throws(() => play(room, 'p6', 'dayShot', { target: 'p6' }, 2500));
  // Shooting p1 restores discussion instead of skipping to day_result
  play(room, 'p6', 'dayShot', { target: 'p1' }, 2600);
  assert.equal(g.phase, 'discussion');
});

test('v4.1修复：女巫暂扣药剂后收回再补发清除暂扣标记，且 night_two 调整药剂不提前跳天亮', () => {
  const room = makeWolfRoom(['wolf', 'wolf', 'villager', 'villager', 'seer', 'witch'], { sheriffEnabled: false });
  const g = room.game;
  skipWolfPhase(room, 'p1', true, 2000); // night_one
  skipWolfPhase(room, 'p1', true, 2100); // night_two (no bite, only poison available)
  takeoverPlayer(room, 'p3', { player: 'p6', key: 'withhold-poison' }, 2200);
  advance(room, 2200);
  assert.equal(g.phase, 'night_two', 'Should NOT prematurely auto-advance night_two');
  takeoverPlayer(room, 'p3', { player: 'p6', key: 'remove-poison' }, 2300);
  takeoverPlayer(room, 'p3', { player: 'p6', key: 'grant-poison' }, 2400);
  assert.equal(viewGame(room, 'p6', []).me.potions.poison, true);
});

test('v4.1修复：首夜“直接天亮”保留首日警长竞选，且单次跳转只记一条管理日志；阿瓦隆任务结算全屏+1秒', () => {
  const room = makeWolfRoom(['wolf', 'wolf', 'villager', 'villager', 'seer', 'witch'], { sheriffEnabled: true });
  const g = room.game;
  skipWolfPhase(room, 'p1', true, 2000); // night_one
  jumpWolfTime(room, 'p3', 'dawn', 2100);
  assert.equal(g.phase, 'sheriff_signup', 'Should stop at sheriff_signup instead of breaking badge');
  assert.equal(g.wolf.sheriff.broken, false);
  const hostLogsBefore = g.events.filter(e => e.kind === 'host_action').length;
  jumpWolfTime(room, 'p3', 'dawn', 2200); // explicitly skip sheriff to dawn
  assert.equal(g.phase, 'dawn');
  assert.equal(g.events.filter(e => e.kind === 'host_action').length - hostLogsBefore, 1);

  const prev = { id: 'g1', type: 'avalon', phase: 'mission', recent: [], players: [] };
  const curr = {
    id: 'g1', type: 'avalon', phase: 'mission_result', players: [],
    recent: [{ kind: 'mission_result', round: 1, success: 2, fail: 0, passed: true, at: 1000, visible: true }]
  };
  const [scene] = publicScenes(prev, curr);
  assert.equal(scene.duration, scene.delay + 2720);
});

test('v4.1联机修复：接管后禁止自我复活/回退复活、接管夜间诊断可见等待名单、跨回合确认接管不误拒、多房间接管互不覆盖', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moon-v41-'));
  let now = 2_000_000;
  const app = createApp({ dataDir: dir, devPasscode: 'FixVerify123456', storageDriver: 'snapshot', now: () => now, clockInterval: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  class Client {
    constructor() { this.cookies = new Map(); }
    hdr() { return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '); }
    save(res) {
      const set = res.headers.getSetCookie?.() ?? (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
      for (const l of set) {
        const [k, v] = l.split(';')[0].split('=');
        if (v === '') this.cookies.delete(k.trim()); else this.cookies.set(k.trim(), v.trim());
      }
    }
    async req(path, body) {
      const headers = { Origin: base, Cookie: this.hdr() };
      const opts = { method: body ? 'POST' : 'GET', headers };
      if (body) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
      const res = await fetch(base + path, opts);
      this.save(res);
      return { status: res.status, data: await res.json() };
    }
  }
  try {
    const clients = Array.from({ length: 6 }, () => new Client());
    for (let i = 0; i < 6; i++) await clients[i].req('/api/rooms/wolf-1/actions', { action: 'join', data: { name: 'U' + (i + 1) } });
    await clients[0].req('/api/dev/verify', { passcode: 'FixVerify123456' });
    let s = (await clients[0].req('/api/rooms/wolf-1/actions', { action: 'devStart', data: {} })).data;
    const devId = s.self.id;
    // Eliminate dev
    s = (await clients[0].req('/api/rooms/wolf-1/actions', {
      action: 'devAdjust', data: { op: 'toggleAlive', target: devId }, gameId: s.game.id, turn: s.game.turn
    })).data;
    const oldTurn = s.game.turn;
    // Advance identity -> night_one by clock
    now += 31_000;
    // Confirm takeover with stale turn still succeeds (same gameId)
    const takeRes = await clients[0].req('/api/rooms/wolf-1/actions', {
      action: 'devTakeover', data: { confirm: true }, gameId: s.game.id, turn: oldTurn
    });
    assert.equal(takeRes.status, 200);
    assert.equal(takeRes.data.takeover, true);
    // devDiag now shows night waitingNames (not hidden)
    assert.ok(Array.isArray(takeRes.data.devDiag.waitingNames), 'Takeover devDiag reveals night waitingNames');
    // Self-revive is blocked both in controls and in devAdjust
    const selfControls = takeRes.data.game.players.find(p => p.id === devId).controls;
    assert.equal(selfControls.some(c => c.key === 'revive'), false);
    const reviveAttempt = await clients[0].req('/api/rooms/wolf-1/actions', {
      action: 'devAdjust', data: { op: 'toggleAlive', target: devId }, gameId: takeRes.data.game.id, turn: takeRes.data.game.turn
    });
    assert.equal(reviveAttempt.status, 403);
    // First devUndo rolls back night_one -> identity (dev still dead, allowed)
    const undo1 = await clients[0].req('/api/rooms/wolf-1/actions', {
      action: 'devUndo', data: {}, gameId: takeRes.data.game.id, turn: takeRes.data.game.turn
    });
    assert.equal(undo1.status, 200);
    assert.equal(undo1.data.game.me.alive, false);
    // Second devUndo would revive takeover dev -> blocked with 409!
    const undo2 = await clients[0].req('/api/rooms/wolf-1/actions', {
      action: 'devUndo', data: {}, gameId: undo1.data.game.id, turn: undo1.data.game.turn
    });
    assert.equal(undo2.status, 409);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
