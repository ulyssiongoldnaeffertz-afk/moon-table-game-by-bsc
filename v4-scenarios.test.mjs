import test from 'node:test';
import assert from 'node:assert/strict';
import { freshRoom, startGame, updateConfig, advance, play, viewGame, buildArchive, devAdjust, takeoverPlayer, jumpWolfTime, skipWolfPhase } from './rules.mjs';
import { ROLES, AVALON_TASKS, WOLF_KEYS } from './game-data.mjs';

function table(type, size) {
  const room = freshRoom(type, 1);
  room.seats = Array.from({ length: size }, (_, i) => ({ id: 'p' + i, name: (i + 1) + '号', ready: true }));
  room.owner = room.seats[0].id;
  return room;
}

function checkViews(room) {
  const g = room.game;
  for (const p of g.players) {
    const v = viewGame(room, p.id, []);
    assert.equal(v.me.role, p.role);
    assert.equal(v.players.some(seat => 'role' in seat), false);
    assert.ok(v.recent.every(event => event.visible === true));
    assert.equal(v.players.length, room.seats.length);
  }
}

function runMatch(type, size, scenario) {
  let room = table(type, size);
  if (type === 'wolf') {
    updateConfig(room, { ...room.config, winMode: scenario & 1 ? 'city' : 'edge',
      sheriffEnabled: Boolean(scenario & 2), lastWords: Boolean(scenario & 4),
      nightSeconds: scenario & 1 ? 180 : 300 });
  } else {
    const preset = ['base', 'masks', 'outcast', size === 10 ? 'full' : size >= 7 ? 'hidden' : 'base'][scenario % 4];
    updateConfig(room, { preset, ladyEnabled: Boolean(scenario & 4) });
  }
  let now = 1_000_000;
  startGame(room, now);
  for (let step = 0; step < 150; step++) {
    // Exercise the same JSON representation used by both persistent stores.
    room = JSON.parse(JSON.stringify(room));
    const g = room.game;
    const living = g.players.filter(p => p.alive);
    const act = (id, action, data = {}) => play(room, id, action, data, ++now);
    if (g.phase === 'ended') {
      const archive = buildArchive(room, now);
      assert.ok(['good', 'evil', 'wolf'].includes(archive.outcome.winner));
      assert.equal(archive.players.length, size);
      assert.equal(archive.events.filter(e => e.kind === 'finish').length, 1);
      if (type === 'avalon') {
        assert.equal(archive.outcome.winner, scenario % 3 === 2 ? 'good' : 'evil');
      }
      return;
    }
    checkViews(room);
    const phase = g.phase;
    switch (phase) {
      case 'identity':
        for (const p of g.players) act(p.id, 'identityConfirm');
        break;
      case 'night_one':
      case 'night_two':
        for (const p of living) {
          if (!viewGame(room, p.id, []).me.canAct) continue;
          const prey = living.find(q => q.role === 'villager') ?? living.find(q => q.role !== 'wolf');
          const target = p.role === 'wolf' && scenario % 2 ? prey?.id : p.role === 'seer' ? living[0].id : null;
          act(p.id, 'nightSubmit', target ? { choice: 'target', target } : { choice: 'pass' });
          act(p.id, 'nightReady');
        }
        break;
      case 'sheriff_signup':
        for (const p of living) act(p.id, 'sheriffSignup', { run: p.id === living[0].id });
        break;
      case 'badge_transfer':
        act(g.wolf.sheriff.holder, 'sheriffBadge', { confirm: true, target: living[0].id });
        break;
      case 'last_words':
        assert.equal(room.config.lastWords, true);
        act(g.wolf.wordsActor, 'finishWords');
        break;
      case 'discussion':
        act(room.owner, 'openDayVote');
        break;
      case 'day_vote': {
        const target = living.find(p => p.role === 'wolf').id;
        for (const id of g.wolf.ballot.voters) act(id, 'dayVote', { target });
        break;
      }
      case 'day_hunter':
        act(g.wolf.hunter, 'dayShot', { target: null });
        break;
      case 'nomination': {
        const av = g.avalon;
        const sorted = [...g.players].sort((a, b) => Number(ROLES[b.role].side === '邪恶') - Number(ROLES[a.role].side === '邪恶'));
        act(g.players[av.leader].id, 'nominate', { team: sorted.slice(0, AVALON_TASKS[size][av.round]).map(p => p.id) });
        break;
      }
      case 'team_vote':
        for (const p of g.players) act(p.id, 'teamVote', { choice: g.avalon.rejects ? 'yes' : 'no' });
        break;
      case 'mission': {
        const sabotage = scenario % 3 === 0 || g.avalon.round === 1 || g.avalon.round === 3;
        for (const id of g.avalon.team) {
          const p = g.players.find(player => player.id === id);
          act(id, 'missionCard', { choice: sabotage && ROLES[p.role].side === '邪恶' ? 'fail' : 'success' });
        }
        break;
      }
      case 'lady_lake': {
        const id = g.avalon.lady.holder;
        const target = viewGame(room, id, []).avalon.lady.eligible[0];
        act(id, 'ladyInspect', { target, confirm: true });
        break;
      }
      case 'lady_result':
        act(g.avalon.lady.lastActor, 'ladyContinue');
        break;
      case 'assassination': {
        const aim = scenario % 3 === 1 ? p => p.role === 'merlin' : p => p.role !== 'assassin' && p.role !== 'merlin';
        act(g.players.find(p => p.role === 'assassin').id, 'assassinate', { target: g.players.find(aim).id, confirm: true });
        break;
      }
      case 'dawn':
      case 'day_result':
      case 'mission_result':
        now = g.deadline;
        break;
      default:
        assert.fail('未覆盖阶段 ' + phase);
    }
    advance(room, now);
    assert.notEqual(g.phase, phase, type + ' ' + size + ' 人场景 ' + scenario + ' 卡在 ' + phase);
  }
  assert.fail('未在步数上限内结算');
}

for (const [type, min, max] of [['wolf', 6, 12], ['avalon', 5, 10]]) {
  for (let count = min; count <= max; count++) {
    test(type + ' ' + count + ' 人，从开局到归档的八组规则组合', () => {
      for (let i = 0; i < 8; i++) runMatch(type, count, i);
    });
  }
}

function nightRoom({ sheriffEnabled = false, lastWords = true } = {}) {
  const roles = ['wolf', 'wolf', 'villager', 'witch', 'seer', 'hunter', 'villager', 'villager'];
  const room = table('wolf', roles.length);
  updateConfig(room, { ...room.config, board: WOLF_KEYS.map(role => roles.filter(r => r === role).length), sheriffEnabled, lastWords });
  startGame(room, 1000);
  room.game.players.forEach((p, i) => { p.role = roles[i]; });
  room.game.wolf.potions = { p3: { save: true, poison: true } };
  advance(room, room.game.deadline);
  return room;
}

function firstStage(room, target) {
  for (const id of ['p0', 'p1', 'p4']) {
    play(room, id, 'nightSubmit', { choice: 'target', target }, 32_000);
    play(room, id, 'nightReady', {}, 32_000);
  }
  advance(room, 32_000);
  assert.equal(room.game.phase, 'night_two');
}

test('同夜死亡按座位公布并依次遗言，狼刀与毒药顺序不影响公开顺序', () => {
  for (const [bite, poison] of [['p7', 'p2'], ['p2', 'p7']]) {
    const room = nightRoom();
    firstStage(room, bite);
    play(room, 'p3', 'nightSubmit', { choice: 'poison', target: poison }, 33_000);
    play(room, 'p3', 'nightReady', {}, 33_000);
    advance(room, 33_000);
    assert.deepEqual(room.game.events.find(e => e.kind === 'dawn').dead, ['p2', 'p7']);
    assert.equal(room.game.wolf.wordsActor, 'p2');
    play(room, 'p2', 'finishWords', {}, 34_000);
    assert.equal(room.game.wolf.wordsActor, 'p7');
  }
});

test('关闭遗言时警上自爆直接衔接下一夜，包括首夜猎人先开枪', () => {
  for (const target of ['p5', 'p7']) {
    const room = nightRoom({ sheriffEnabled: true, lastWords: false });
    firstStage(room, target);
    play(room, 'p3', 'nightSubmit', { choice: 'pass' }, 33_000);
    play(room, 'p3', 'nightReady', {}, 33_000);
    advance(room, 33_000);
    play(room, 'p0', 'wolfSelfDestruct', { confirm: true }, 34_000);
    if (target === 'p5') play(room, 'p5', 'dayShot', { target: null }, 35_000);
    assert.equal(room.game.phase, 'night_one');
    assert.equal(room.game.wolf.day, 2);
    assert.ok(!room.game.events.some(e => e.kind === 'last_words'));
  }
});

test('夜间动作重置仅影响当前阶段，已知查验不可重抽，药剂退还及补发记录仅存私密日志', () => {
  const room = nightRoom();
  play(room, 'p4', 'nightSubmit', { choice: 'target', target: 'p0' }, 32_000);
  assert.throws(() => devAdjust(room, 'dev', 'resetAction', { target: 'p4' }, 32_001), /查验/);
  advance(room, room.game.deadline);
  assert.throws(() => devAdjust(room, 'dev', 'resetAction', { target: 'p4' }, 130_000));
  play(room, 'p3', 'nightSubmit', { choice: 'poison', target: 'p7' }, 130_001);
  devAdjust(room, 'dev', 'resetAction', { target: 'p3' }, 130_002);
  assert.equal(room.game.wolf.potions.p3.poison, true);
  assert.equal(room.game.wolf.night.actions.p3, undefined);
  play(room, 'p3', 'nightSubmit', { choice: 'poison', target: 'p1' }, 130_003);
  devAdjust(room, 'dev', 'grantPotion', { target: 'p3', kind: 'poison' }, 130_004);
  assert.ok(!viewGame(room, 'p6', []).recent.some(e => e.kind === 'host_action'));
  assert.equal(room.game.events.filter(e => e.kind === 'host_action').length, 2);
});

test('破晓结算按白天票权判胜，仍有药的女巫不会把已经结束的对局拖到讨论', () => {
  const room = nightRoom();
  const g = room.game;
  // Second night: two wolves, a witch and a villager remain before the bite.
  g.wolf.day = 2;
  for (const p of g.players) p.alive = ['p0', 'p1', 'p2', 'p3'].includes(p.id);
  for (const id of ['p0', 'p1']) {
    play(room, id, 'nightSubmit', { choice: 'target', target: 'p2' }, 32_000);
    play(room, id, 'nightReady', {}, 32_000);
  }
  advance(room, 32_000);
  play(room, 'p3', 'nightSubmit', { choice: 'pass' }, 33_000);
  play(room, 'p3', 'nightReady', {}, 33_000);
  advance(room, 33_000);
  assert.equal(g.phase, 'ended');
  assert.equal(g.outcome.winner, 'wolf');
});

test('阿瓦隆控场不能跳过任务结算；改判后公开记录、复盘和三胜刺杀使用同一结果', () => {
  const room = table('avalon', 5);
  startGame(room, 1000);
  const g = room.game;
  advance(room, g.deadline);
  let now = 50_000;
  for (let round = 0; round < 3; round++) {
    const evil = g.players.find(p => p.role === 'assassin');
    const crew = [evil, ...g.players.filter(p => p !== evil)].slice(0, AVALON_TASKS[5][round]);
    play(room, g.players[g.avalon.leader].id, 'nominate', { team: crew.map(p => p.id) }, now);
    for (const p of g.players) play(room, p.id, 'teamVote', { choice: 'yes' }, now);
    for (const p of crew) play(room, p.id, 'missionCard', { choice: round === 2 && p === evil ? 'fail' : 'success' }, now);
    assert.throws(() => devAdjust(room, 'dev', 'avalonNextLeader', {}, now), /组队/);
    if (round === 2) devAdjust(room, 'dev', 'avalonFlipResult', {}, now);
    now = g.deadline;
    advance(room, now);
  }
  assert.equal(g.phase, 'assassination');
  assert.throws(() => devAdjust(room, 'dev', 'avalonFlipResult', {}, now), /任务结果/);
  const last = g.avalon.results.at(-1);
  const event = g.events.findLast(e => e.kind === 'mission_result');
  assert.equal(last.passed, true);
  assert.equal(event.passed, last.passed);
  assert.equal(event.fail, 1);
});

test('控场结束警选后立即公布首夜死讯，出局警长交徽后直接进入正确遗言', () => {
  const room = nightRoom({ sheriffEnabled: true });
  firstStage(room, 'p7');
  play(room, 'p3', 'nightSubmit', { choice: 'pass' }, 33_000);
  play(room, 'p3', 'nightReady', {}, 33_000);
  advance(room, 33_000);
  devAdjust(room, 'dev', 'setSheriff', { target: 'p7' }, 34_000);
  assert.equal(room.game.phase, 'badge_transfer');
  devAdjust(room, 'dev', 'setSheriff', { target: 'p2' }, 35_000);
  assert.equal(room.game.phase, 'last_words');
  assert.equal(room.game.wolf.sheriff.holder, 'p2');
  assert.equal(room.game.wolf.wordsActor, 'p7');
});

test('接管时暂扣的药剂仅限指定夜晚；夜间禁止触发猎人开枪，白天插入开枪后恢复原阶段', () => {
  const room = table('wolf', 10);
  room.config.sheriffEnabled = false;
  room.config.nightAutoAdvance = false;
  startGame(room, 0);
  const g = room.game;
  const id = role => g.players.find(p => p.role === role).id;
  const host = id('villager'), hunter = id('hunter'), witch = id('witch');
  const take = (player, key, now, target) => takeoverPlayer(room, host, {player, key, target}, now);
  jumpWolfTime(room, host, 'night', 100);
  take(witch, 'withhold-poison', 200);
  assert.equal(viewGame(room, witch, []).me.potions.poison, false);
  // Hunter does NOT shoot at night
  assert.throws(() => take(hunter, 'trigger', 300));
  const wolf = id('wolf');
  take(wolf, 'target', 1600, hunter);
  skipWolfPhase(room, host, true, 1700);
  assert.throws(() => play(room, witch, 'nightSubmit', {choice:'poison', target:wolf}, 1800));
  take(hunter, 'disarm', 1900);
  jumpWolfTime(room, host, 'dawn', 2000);
  assert.equal(g.players.find(p => p.id === hunter).alive, false);
  assert.notEqual(g.phase, 'day_hunter');
  // In daytime, restoring gun and triggering hunter interrupts & restores dawn with remaining deadline
  take(hunter, 'restore', 2010);
  const dawnDue = g.deadline;
  take(hunter, 'trigger', 2020);
  assert.equal(g.phase, 'day_hunter');
  assert.equal(viewGame(room, hunter, []).me.canAct, true);
  take(hunter, 'disarm', 2520);
  assert.equal(g.phase, 'last_words');
  assert.equal(g.deadline, dawnDue + 500);
  jumpWolfTime(room, host, 'night', 2600);
  assert.equal(g.wolf.day, 2);
  assert.equal(viewGame(room, witch, []).me.potions.poison, true);
});

test('放逐投票中纠正出局与复活会更新当前选民及候选人，复活者能立即投票', () => {
  const room = table('wolf', 8);
  room.config.sheriffEnabled = false;
  startGame(room, 0);
  const g = room.game, host = room.owner, p = g.players.find(p => p.id !== host);
  jumpWolfTime(room, host, 'dawn', 1000);
  skipWolfPhase(room, host, true, 1100);
  play(room, host, 'openDayVote', {}, 1200);
  play(room, host, 'dayVote', {target:p.id}, 1300);
  takeoverPlayer(room, host, {player:p.id,key:'out'}, 1400);
  assert.equal(viewGame(room, p.id, []).ballot.eligible, false);
  assert.equal(viewGame(room, host, []).ballot.submitted, false);
  takeoverPlayer(room, host, {player:p.id,key:'revive'}, 1500);
  assert.ok(viewGame(room, p.id, []).ballot.eligible);
  assert.ok(viewGame(room, p.id, []).ballot.candidates.includes(p.id));
  play(room, p.id, 'dayVote', {target:host}, 1600);
  assert.equal(viewGame(room, p.id, []).ballot.submitted, true);
});
