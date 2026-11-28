import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './server.mjs';
import { ROLES, AVALON_TASKS } from './game-data.mjs';

function extractSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const raw = headers.get('set-cookie');
  return raw ? raw.split(/,(?=\s*[a-zA-Z0-9_-]+=)/) : [];
}

function client(shared) {
  const cookies = new Map();
  async function request(path, body) {
    const response = await fetch(shared.origin + path, {
      method: body ? 'POST' : 'GET',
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
  const action = async (id, action, data = {}, expected = 200) => {
    const s = await state(id);
    const res = await request('/api/rooms/' + id + '/actions', { action, data, gameId: s.game?.id, turn: s.game?.turn });
    const view = await res.json();
    assert.equal(res.status, expected, JSON.stringify(view));
    return view;
  };
  return { request, state, action };
}

test('V3联机集成：配置确认+手动开局、警长遗言跨重启、仙女私密查验、跨房离线与恢复码、开发者口令权限', { timeout: 20000 }, async () => {
  let now = 1_700_000_000_000;
  const dir = mkdtempSync(join(process.cwd(), '.qa-v3-online-'));
  const options = { dataDir: dir, storageDriver: 'snapshot', devPasscode: 'fixture-dev-passphrase', clockInterval: 0, now: () => now };
  const shared = {};
  const boot = async () => {
    shared.app = createApp(options);
    await new Promise(r => shared.app.server.listen(0, '127.0.0.1', r));
    shared.origin = 'http://127.0.0.1:' + shared.app.server.address().port;
  };
  await boot();
  try {
    // 1. 跨房开局前自动退座 + 手动开局 + 开局前强制确认配置
    const id = 'wolf-1', players = Array.from({ length: 6 }, () => client(shared)), owner = players[0];
    // players[5] 先加入 wolf-2（未开局），再加入 wolf-1 -> 自动退出 wolf-2
    await players[5].action('wolf-2', 'join', { name: 'Mover' });
    assert.equal((await players[5].state('wolf-2')).room.count, 1);

    const joinRes = [];
    for (const [i, p] of players.entries()) joinRes.push(await p.action(id, 'join', { name: 'W' + i, avatar: 'cat' }));
    assert.equal((await owner.state('wolf-2')).room.count, 0, '开局前跨房进入新房间应自动退出原房间');

    // 未确认配置不能开局
    let s = await owner.state(id);
    assert.equal(s.configConfirmed, false);
    await owner.action(id, 'start', { epoch: s.configEpoch, confirm: true }, 409);

    // 房主确认配置后，全员准备进入已就绪状态，但不自动开局
    await owner.action(id, 'configure', { board: null, winMode: 'city', nightSeconds: 180, sheriffEnabled: true, lastWords: true, epoch: s.configEpoch });
    s = await owner.state(id);
    assert.equal(s.configConfirmed, true);
    for (const p of players.slice(1)) await p.action(id, 'ready', { ready: true, epoch: s.configEpoch });
    s = await owner.state(id);
    assert.equal(s.game, undefined, '全员准备后不应自动开局');
    assert.equal(s.room.status, 'ready');

    // 房主手动开局
    await owner.action(id, 'start', { epoch: s.configEpoch, confirm: true });
    for (const p of players) await p.action(id, 'identityConfirm');

    // 2. 对局中跨房进入另一房间：原房间不退座，其他玩家看到离线，凭恢复码可回归
    await players[1].action('wolf-2', 'join', { name: 'W1_other' });
    const seenByOwner = await owner.state(id);
    const p1Seat = seenByOwner.seats.find(x => x.name === 'W1');
    assert.ok(p1Seat, '对局中跨房不应退座');
    assert.equal(p1Seat.online, false, '对局中跨房在原房间应显示离线');
    const newDevForP1 = client(shared);
    const recRes = await newDevForP1.action(id, 'recover', { name: 'W1', code: joinRes[1].code });
    assert.equal(recRes.recovery.status, 'pending');

    // 3. 开发者口令验证+ 跳过阶段 + 强制结束 + 踢人
    const devClient = client(shared);
    const badDev = await devClient.request('/api/dev/verify', { passcode: 'wrong' });
    assert.equal(badDev.status, 401);
    const goodDev = await devClient.request('/api/dev/verify', { passcode: 'fixture-dev-passphrase' });
    assert.equal(goodDev.status, 200);
    // 开发者在 wolf-2 开局前踢出玩家
    const w2Owner = await players[1].state('wolf-2');
    await devClient.action('wolf-2', 'kick', { target: w2Owner.self.id, confirm: true });
    assert.equal((await devClient.state('wolf-2')).room.count, 0);

    // 4. 正常走完 wolf-1 警长/遗言/重启/终局
    const views = await Promise.all(players.map(p => p.state(id))), byId = pid => players[views.findIndex(v => v.self.id === pid)];
    const wolves = views.filter(v => v.game.me.role === 'wolf'), goods = views.filter(v => v.game.me.role !== 'wolf');
    const victim = goods.find(v => v.game.me.role !== 'hunter'), heir = goods.find(v => v.self.id !== victim.self.id), opponent = views.find(v => v.self.id !== victim.self.id);
    for (const w of wolves) {
      await byId(w.self.id).action(id, 'wolfChat', { message: 'temporary-v3-test-chat' });
      await byId(w.self.id).action(id, 'nightSubmit', { choice: 'target', target: victim.self.id });
    }
    now = views[0].game.night.end; shared.app.tick();
    s = await owner.state(id); assert.equal(s.game.phase, 'sheriff_signup'); assert.ok(s.game.players.every(p => p.alive)); assert.equal(s.game.me.chat, undefined);
    for (const p of players) { const self = (await p.state(id)).self.id; await p.action(id, 'sheriffSignup', { run: [victim.self.id, opponent.self.id].includes(self) }); }
    await owner.action(id, 'sheriffAdvance');
    for (const p of players) { const self = (await p.state(id)).self.id; if (![victim.self.id, opponent.self.id].includes(self)) await p.action(id, 'sheriffVote', { target: victim.self.id }); }
    assert.equal((await owner.state(id)).game.phase, 'badge_transfer');
    await shared.app.close(); await boot();
    assert.equal((await owner.state(id)).game.badgeActor, victim.self.id);
    await byId(victim.self.id).action(id, 'sheriffBadge', { target: heir.self.id, confirm: true });
    assert.equal((await owner.state(id)).game.phase, 'last_words');
    await byId(victim.self.id).action(id, 'finishWords');
    now = (await owner.state(id)).game.deadline ?? now; shared.app.tick();

    // 使用狼人自爆快速验证联机终局
    await byId(wolves[0].self.id).action(id, 'wolfSelfDestruct', { confirm: true });
    await byId(wolves[0].self.id).action(id, 'finishWords');
    // 开发者跳过夜一、夜二
    await devClient.request('/api/dev/verify', { passcode: 'fixture-dev-passphrase' });
    await devClient.action(id, 'skipPhase', { confirm: true });
    await devClient.action(id, 'skipPhase', { confirm: true });
    now = (await owner.state(id)).game.deadline ?? now; shared.app.tick();
    // 最后一头狼自爆 -> 好人直接获胜
    await byId(wolves[1].self.id).action(id, 'wolfSelfDestruct', { confirm: true });
    const done = await owner.state(id);
    assert.equal(done.game.outcome.winner, 'good');
    assert.match(done.game.outcome.reason, /最后一名狼人自爆出局/);
    assert.ok(!readFileSync(join(dir, 'moon-table.snapshot.json'), 'utf8').includes('temporary-v3-test-chat'));

    // 5. 阿瓦隆 8 人局配置确认 + 手动开局 + 湖中仙女
    const avId = 'avalon-2', team = Array.from({ length: 8 }, () => client(shared)), host = team[0];
    for (const [i, p] of team.entries()) await p.action(avId, 'join', { name: 'A' + i });
    s = await host.state(avId);
    await host.action(avId, 'configure', { preset: 'hidden', ladyEnabled: true, epoch: s.configEpoch });
    s = await host.state(avId);
    for (const p of team.slice(1)) await p.action(avId, 'ready', { ready: true, epoch: s.configEpoch });
    for (const p of team) await p.action(avId, 'tutorialRedirect', {});
    now += 90_000;
    for (const p of team) await p.action(avId, 'tutorialConfirm', {});
    s = await host.state(avId);
    await host.action(avId, 'start', { epoch: s.configEpoch, confirm: true });
    for (const p of team) await p.action(avId, 'identityConfirm');
    const avViews = await Promise.all(team.map(p => p.state(avId))), avClient = pid => team[avViews.findIndex(v => v.self.id === pid)];
    async function quest(fail) {
      let st = await host.state(avId); const g = st.game, evil = avViews.filter(v => ROLES[v.game.me.role].side === '邪恶').slice(0, fail), good = avViews.filter(v => ROLES[v.game.me.role].side === '好人');
      const members = [...evil, ...good].slice(0, AVALON_TASKS[8][g.avalon.round - 1]);
      await avClient(g.avalon.leader).action(avId, 'nominate', { team: members.map(v => v.self.id) });
      for (const p of team) await p.action(avId, 'teamVote', { choice: 'yes' });
      for (const member of members) await avClient(member.self.id).action(avId, 'missionCard', { choice: evil.includes(member) ? 'fail' : 'success' });
      now = (await host.state(avId)).game.deadline; shared.app.tick();
    }
    async function lake() {
      const st = await host.state(avId), lady = st.game.avalon.lady; const target = lady.eligible[0]; const reader = avClient(lady.holder);
      await reader.action(avId, 'ladyInspect', { target, confirm: true });
      const privateView = await reader.state(avId); assert.ok(privateView.game.me.ladyChecks.at(-1).camp);
      await reader.action(avId, 'ladyContinue');
    }
    await quest(0); await quest(1); assert.equal((await host.state(avId)).game.phase, 'lady_lake'); await lake(); await quest(0); await lake(); await quest(0);
    s = await host.state(avId); assert.equal(s.game.phase, 'assassination');
    const assassin = avViews.find(v => v.game.me.role === 'assassin'), wrong = avViews.find(v => !['merlin', 'assassin'].includes(v.game.me.role));
    await avClient(assassin.self.id).action(avId, 'assassinate', { target: wrong.self.id, confirm: true });
    s = await host.state(avId); assert.equal(s.game.outcome.winner, 'good'); assert.equal(s.game.outcome.reason, '刺客未命中梅林');
  } finally {
    await shared.app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
