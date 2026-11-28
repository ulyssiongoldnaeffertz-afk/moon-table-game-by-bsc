import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, renameSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from './server.mjs';

async function service(t, driver = 'snapshot', options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'moon-v4-regression-'));
  let app, origin;
  let now = 1_000_000;
  async function boot() {
    app = createApp({ dataDir: dir, storageDriver: driver, secure: false, clockInterval: 0, now: () => now, ...options });
    await new Promise(done => app.server.listen(0, '127.0.0.1', done));
    origin = 'http://127.0.0.1:' + app.server.address().port;
  }
  await boot();
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  function client() {
    const cookies = new Map();
    const cookieHeader = () => [...cookies].map(([k, v]) => k + '=' + v).join('; ');
    async function request(path, body, status = 200) {
      const headers = { cookie: cookieHeader() };
      const method = body === undefined ? 'GET' : 'POST';
      if (body !== undefined) Object.assign(headers, { origin, 'content-type': 'application/json' });
      const res = await fetch(origin + path, { method, headers, body: JSON.stringify(body) });
      for (const value of res.headers.getSetCookie()) {
        const [k, v] = value.split(';')[0].split('=');
        cookies.set(k, v);
      }
      const raw = await res.text();
      if (Array.isArray(status)) {
        assert.ok(status.includes(res.status), path + ' ' + res.status);
        return res.status;
      }
      assert.equal(res.status, status, path + ' ' + raw.slice(0, 160));
      return res.headers.get('content-type')?.includes('json') ? JSON.parse(raw) : raw;
    }
    request.stream = async path => {
      const res = await fetch(origin + path + '/stream', { headers: { cookie: cookieHeader() }, signal: AbortSignal.timeout(20_000) });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /text\/event-stream/);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      return {
        close: () => reader.cancel(),
        async snapshot() {
          for (;;) {
            const boundary = buffer.indexOf('\n\n');
            if (boundary >= 0) {
              const event = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              const line = event.split('\n').find(s => s.startsWith('data: '));
              if (line) return JSON.parse(line.slice(6));
            } else {
              const { value, done } = await reader.read();
              assert.equal(done, false, '快照到达前连接已结束');
              buffer += value;
            }
          }
        }
      };
    };
    return request;
  }
  return { dir, client, elapse(ms) { now += ms; app.tick(); }, async restart() { await app.close(); await boot(); } };
}

const room = '/api/rooms/wolf-1';
const avalon = '/api/rooms/avalon-1';
const fixture = 'v4-test-only-pass';
const action = (client, path, name, data = {}, game, expected = 200) =>
  client(path + '/actions', { action: name, data, gameId: game?.id, turn: game?.turn }, expected);

async function completeAvalonTutorials(host, tables) {
  await Promise.all(tables.map(async ({ path, players }) => {
    const { configEpoch: epoch } = await players[0](path);
    await Promise.all(players.slice(1).map(player => action(player, path, 'ready', { ready: true, epoch })));
    await Promise.all(players.map(player => action(player, path, 'tutorialRedirect')));
  }));
  host.elapse(90_000);
  await Promise.all(tables.flatMap(({ path, players }) => players.map(player => action(player, path, 'tutorialConfirm'))));
}

for (const driver of ['sqlite', 'snapshot']) {
  test(driver + '：跨房写入失败保留原座，恢复后重试一次，重启后一致', async t => {
    const host = await service(t, driver);
    const user = host.client();
    const old = await action(user, room, 'join', { name: '原座' });
    // Fail a real write in this disposable store, then allow the next commit.
    let restore;
    if (driver === 'sqlite') {
      const db = new DatabaseSync(join(host.dir, 'moon-table.sqlite'));
      db.exec("CREATE TRIGGER fail_new BEFORE INSERT ON rooms WHEN NEW.id='avalon-1' BEGIN SELECT RAISE(ABORT,'test write fault'); END");
      restore = () => { db.exec('DROP TRIGGER fail_new'); db.close(); };
    } else {
      const file = join(host.dir, 'moon-table.snapshot.json');
      renameSync(file, file + '.backup');
      mkdirSync(file);
      restore = () => { rmSync(file, { recursive: true }); renameSync(file + '.backup', file); };
    }
    try {
      await action(user, avalon, 'join', { name: '新座' }, undefined, 500);
      assert.equal((await user(room)).self.id, old.self.id);
      assert.equal((await user(avalon)).room.count, 0);
    } finally { restore(); }
    await host.restart();
    assert.equal((await user(room)).self.owner, true);
    const moved = await action(user, avalon, 'join', { name: '新座' });
    await host.restart();
    assert.equal((await user(room)).room.count, 0);
    assert.equal((await user(avalon)).self.id, moved.self.id);
    await action(user, avalon, 'next', {}, undefined, 409);
  });

  test(driver + '：暂停加时跨重启、并发推进、回退后拒收旧回合、终局只归档一次', async t => {
    const host = await service(t, driver, { devPasscode: fixture });
    const dev = host.client();
    const guests = Array.from({ length: 8 }, () => host.client());
    await Promise.all(guests.map((client, i) => action(client, room, 'join', { name: '玩家' + i })));
    const login = () => dev('/api/dev/verify', { passcode: fixture });
    await login();
    const initial = (await action(dev, room, 'devStart')).devGame;
    const night = (await action(dev, room, 'devSkipPhase', { confirm: true }, initial)).devGame;
    const oldDue = night.deadline;
    await action(dev, room, 'devPauseToggle', {}, night);
    host.elapse(500_000);
    await action(dev, room, 'devExtendTime', { seconds: 60 }, night);
    await host.restart();
    await login();
    const resumed = (await action(dev, room, 'devPauseToggle', {}, night)).devGame;
    assert.equal(resumed.deadline, oldDue + 560_000);
    host.elapse(149_999);
    assert.equal((await dev(room)).devGame.phase, 'night_one');
    host.elapse(1);
    const second = (await dev(room)).devGame;
    assert.equal(second.phase, 'night_two');
    assert.equal(second.deadline - resumed.deadline, 70_000);
    const restored = (await action(dev, room, 'devUndo', {}, second)).devGame;
    assert.equal(restored.phase, 'night_one');
    assert.ok(restored.turn > second.turn);
    await action(dev, room, 'devSkipPhase', { confirm: true }, night, 409);
    // Both concurrent controls refer to the same phase. Exactly one may advance.
    const body = { action: 'devSkipPhase', data: { confirm: true }, gameId: restored.id, turn: restored.turn };
    const responses = await Promise.all([dev(room + '/actions', body, [200, 409]), dev(room + '/actions', body, [200, 409])]);
    assert.deepEqual(responses.sort(), [200, 409]);
    const afterSkip = (await dev(room)).devGame;
    assert.equal(afterSkip.turn, restored.turn + 1);
    const end = await action(dev, room, 'devForceEnd', { confirm: true, reveal: false }, afterSkip);
    assert.equal(end.canUndo, false);
    await action(dev, room, 'devUndo', {}, end.devGame, 409);
    await host.restart();
    const history = await guests[0]('/api/history');
    assert.deepEqual(history.rows.map(row => row.id), [initial.id]);
    const report = await guests[0]('/api/matches/' + initial.id);
    assert.ok(report.players.every(seat => !('role' in seat)));
  });
}

test('现场控场口令使用默认值或非空的 Devpassword', async t => {
  const defaultPasscode = '272917303Lemon';
  const alternate = 'alternate-test-only';
  const legacy = 'previous-fixture-pass';
  for (const [name, configured, selected] of [
    ['未设置', undefined, defaultPasscode],
    ['空值', '', defaultPasscode],
    ['设置覆盖值', alternate, alternate],
    ['设置默认值', defaultPasscode, defaultPasscode]
  ]) {
    await t.test(name, async t => {
      const keys = ['Devpassword', 'DEVELOPER_PASSWORD', 'DEV_PASSCODE'];
      const saved = keys.map(key => process.env[key]);
      try {
        if (configured === undefined) delete process.env.Devpassword;
        else process.env.Devpassword = configured;
        process.env.DEVELOPER_PASSWORD = legacy;
        process.env.DEV_PASSCODE = fixture;
        const host = await service(t);
        const user = host.client();
        assert.equal((await user('/api/lobby')).devEnabled, true);
        await user('/api/dev/verify', { passcode: selected });
        for (const rejected of [defaultPasscode, alternate, legacy, fixture].filter(v => v !== selected)) {
          await user('/api/dev/verify', { passcode: rejected }, 401);
        }
      } finally {
        for (const [i, key] of keys.entries()) {
          if (saved[i] === undefined) delete process.env[key];
          else process.env[key] = saved[i];
        }
      }
    });
  }
});

test('磁盘快照消失时健康检查报错，恢复原文件后可继续服务', async t => {
  const host = await service(t);
  const user = host.client();
  const file = join(host.dir, 'moon-table.snapshot.json');
  assert.equal(await user('/healthz'), 'ok');
  renameSync(file, file + '.held');
  await user('/healthz', undefined, 500);
  renameSync(file + '.held', file);
  assert.equal(await user('/healthz'), 'ok');
});

test('六桌满员：66 个独立会话并发入座，66 条 SSE 连接分别收到本桌开局与本人身份', { timeout: 30_000 }, async t => {
  const host = await service(t, 'sqlite', { devPasscode: fixture });
  const dev = host.client();
  await dev('/api/dev/verify', { passcode: fixture });
  const paths = ['wolf-1','wolf-2','wolf-3','avalon-1','avalon-2','avalon-3'].map(id => '/api/rooms/' + id);
  const peers = paths.flatMap(path => Array.from({ length: path.includes('wolf') ? 12 : 10 },
    (_, i) => ({ path, name: '同桌' + (i + 1), client: host.client() })));
  const feeds = [];
  try {
    await Promise.all(peers.map(async p => {
      p.seat = (await action(p.client, p.path, 'join', { name: p.name })).self.id;
    }));
    assert.equal(new Set(peers.map(p => p.seat)).size, 66);
    for (const path of paths) await action(host.client(), path, 'join', { name: '超员' }, undefined, 409);
    const avalonTables = await Promise.all(paths.filter(path => path.includes('avalon')).map(async path => {
      const players = peers.filter(p => p.path === path).map(p => p.client);
      const owners = await Promise.all(players.map(async player => (await player(path)).self.owner));
      const owner = players.splice(owners.indexOf(true), 1)[0];
      return { path, players: [owner, ...players] };
    }));
    await completeAvalonTutorials(host, avalonTables);
    await Promise.all(peers.map(async p => {
      p.feed = await p.client.stream(p.path);
      feeds.push(p.feed);
      const before = await p.feed.snapshot();
      assert.equal(before.self.id, p.seat);
      assert.equal(before.room.count, before.room.max);
    }));
    const starts = await Promise.all(paths.map(path => action(dev, path, 'devStart')));
    assert.equal(new Set(starts.map(r => r.devGame.id)).size, 6);
    await Promise.all(peers.map(async p => {
      let start = await p.feed.snapshot();
      while (!start.game) start = await p.feed.snapshot();
      assert.equal(start.game.id, starts[paths.indexOf(p.path)].devGame.id);
      assert.equal(start.game.phase, 'identity');
      assert.equal(start.self.id, p.seat);
      assert.ok(start.game.me.role);
      assert.ok(start.game.players.every(seat => !('role' in seat)));
      assert.equal((await p.client(p.path)).game.me.role, start.game.me.role);
    }));
  } finally {
    await Promise.all(feeds.map(feed => feed.close()));
  }
});

test('阿瓦隆现场纠错核对权限、阶段和确认，重开保留队伍且可以撤销', async t => {
  const host = await service(t, 'snapshot', { devPasscode: fixture });
  const players = Array.from({ length: 5 }, () => host.client());
  const seats = [];
  for (const [i, player] of players.entries()) {
    seats.push((await action(player, avalon, 'join', { name: '圆桌' + i })).self.id);
  }
  await completeAvalonTutorials(host, [{ path: avalon, players }]);
  const dev = host.client();
  await dev('/api/dev/verify', { passcode: fixture });
  const initial = (await action(dev, avalon, 'devStart')).devGame;
  const pick = { op: 'avalonSetLeader', target: seats[1], confirm: true };
  const repeat = { op: 'avalonRepeatBallot', confirm: true };
  await action(dev, avalon, 'devAdjust', pick, initial, 409);
  const nomination = (await action(dev, avalon, 'devSkipPhase', { confirm: true }, initial)).devGame;
  await action(players[0], avalon, 'devAdjust', pick, nomination, 403);
  await action(players[2], avalon, 'devAdjust', pick, nomination, 403);
  await action(dev, avalon, 'devAdjust', pick, undefined, 409);
  await action(dev, avalon, 'devAdjust', { ...pick, confirm: false }, nomination, 400);
  const chosen = (await action(dev, avalon, 'devAdjust', pick, nomination)).devGame;
  const team = seats.slice(0, 2);
  const vote = (await action(players[1], avalon, 'nominate', { team }, chosen)).game;
  await action(players[0], avalon, 'teamVote', { choice: 'yes' }, vote);
  const reopened = (await action(dev, avalon, 'devAdjust', repeat, vote)).devGame;
  const snapshot = (await players[0](avalon)).game;
  assert.deepEqual(snapshot.avalon.team, team);
  assert.equal(snapshot.avalon.rejects, 0);
  assert.equal(snapshot.avalon.submitted, 0);
  assert.equal(snapshot.me.teamVote, null);
  assert.ok(reopened.turn > vote.turn);
  await action(players[0], avalon, 'teamVote', { choice: 'no' }, vote, 409);
  const restored = (await action(dev, avalon, 'devUndo', {}, reopened)).devGame;
  assert.equal((await players[0](avalon)).game.me.teamVote, 'yes');
  for (const p of players.slice(1)) await action(p, avalon, 'teamVote', { choice: 'yes' }, restored);
  const mission = (await players[0](avalon)).game;
  await action(players[0], avalon, 'missionCard', { choice: 'success' }, mission);
  const retry = (await action(dev, avalon, 'devAdjust', repeat, mission)).devGame;
  const fresh = (await players[0](avalon)).game;
  assert.equal(fresh.me.card, null);
  assert.deepEqual(fresh.avalon.team, team);
  assert.deepEqual(fresh.avalon.results, []);
  await action(dev, avalon, 'devAdjust', pick, retry, 409);
  await action(players[0], avalon, 'missionCard', { choice: 'success' }, retry);
  const result = (await action(players[1], avalon, 'missionCard', { choice: 'success' }, retry)).game;
  assert.equal(result.avalon.results.length, 1);
  await action(dev, avalon, 'devAdjust', repeat, result, 409);
});

test('接管身份仅随本人会话推送，接管者本局不可复活且退出验证后撤权', async t => {
  const host = await service(t, 'snapshot', { devPasscode: fixture });
  const clients = Array.from({ length: 8 }, () => host.client());
  for (const [i, client] of clients.entries()) await action(client, room, 'join', { name: '座位' + i });
  const referee = host.client();
  await referee('/api/dev/verify', { passcode: fixture });
  const start = await action(referee, room, 'devStart');
  const views = await Promise.all(clients.map(c => c(room)));
  const seat = role => views.findIndex(s => s.game.me.role === role);
  const dev = clients[seat('villager')], witch = clients[seat('witch')];
  const witchId = views[seat('witch')].self.id, devId = views[seat('villager')].self.id;
  const hidden = s => s.game.players.every(p => !p.role && !p.controls);
  const act = (name, data, status = 200, game = start.devGame) => action(dev, room, name, data, game, status);
  await dev('/api/dev/verify', { passcode: fixture });
  await act('devTakeover', { confirm: true }, 403);
  await action(referee, room, 'devAdjust', { op: 'toggleAlive', target: devId }, start.devGame);
  assert.ok(hidden(await dev(room)));
  await act('devTakeoverPlayer', { player: witchId, key: 'remove-poison' }, 403);
  await act('devTakeover', {}, 400);
  const ds = await dev.stream(room), ws = await witch.stream(room);
  t.after(async () => { await ds.close(); await ws.close(); });
  assert.ok(hidden(await ds.snapshot())); assert.ok(hidden(await ws.snapshot()));
  const unlocked = await act('devTakeover', { confirm: true });
  assert.ok(unlocked.takeover && unlocked.game.players.every(p => p.role && p.controls.length));
  assert.equal((await ds.snapshot()).takeover, true);
  await act('devTakeoverPlayer', { player: witchId, key: 'remove-poison' });
  const update = await ws.snapshot();
  assert.ok(hidden(update)); assert.equal(update.game.me.potions.poison, false);
  await act('devTakeoverPlayer', { player: witchId, key: 'remove-poison' }, 409);
  await act('devTakeoverPlayer', { player: witchId, key: 'grant-poison' });
  assert.equal((await witch(room)).game.me.potions.poison, true);
  const night = await act('devTakeoverJump', { destination: 'night', confirm: true });
  assert.equal(night.game.phase, 'night_one');
  await act('devTakeoverJump', { destination: 'dawn', confirm: true }, 409);
  const signup = await act('devTakeoverJump', { destination: 'dawn', confirm: true }, 200, night.game);
  assert.equal(signup.game.phase, 'sheriff_signup');
  const dawn = await act('devTakeoverJump', { destination: 'dawn', confirm: true }, 200, signup.game);
  assert.equal(dawn.game.phase, 'dawn');
  assert.equal(dawn.game.recent.some(e => e.kind === 'dawn'), true);
  await act('devTakeoverPlayer', { player: devId, key: 'revive' }, 409, dawn.game);
  await action(referee, room, 'devAdjust', { op: 'toggleAlive', target: devId }, dawn.game, 403);
  assert.equal((await dev(room)).game.me.alive, false);
  await dev('/api/dev/logout', {});
  assert.ok(hidden(await dev(room)));
  await act('devTakeover', { confirm: true }, 403, dawn.game);
});
