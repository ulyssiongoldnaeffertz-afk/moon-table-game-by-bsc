import test from 'node:test';
import assert from 'node:assert/strict';
import { freshRoom, startGame, advance, play, viewGame, buildArchive, wolfWinner, updateConfig, allReady } from './rules.mjs';
import { ROLES, WOLF_KEYS, AVALON_TASKS } from './game-data.mjs';

const START = 1_700_000_000_000;
function rig(type = 'wolf', roles = ['wolf', 'wolf', 'seer', 'witch', 'villager', 'hunter']) {
  const r = freshRoom(type, 1); r.owner = 'p0'; r.seats = roles.map((role, i) => ({ id: 'p' + i, name: '玩家' + i, avatar: i % 2 ? 'cat' : 'knight', ready: true, device: 'd' + i }));
  if (type === 'wolf') r.config.board = WOLF_KEYS.map(role => roles.filter(x => x === role).length); else r.config.preset = 'hidden';
  startGame(r, START); r.game.players.forEach((p, i) => p.role = roles[i]);
  if (type === 'wolf') r.game.wolf.potions = Object.fromEntries(r.game.players.filter(p => p.role === 'witch').map(p => [p.id, { save: true, poison: true }]));
  advance(r, r.game.deadline); return r;
}
const act = (r, id, action, data = {}, opts = {}) => { play(r, id, action, data, r.game.phaseAt + 1, opts); advance(r, r.game.phaseAt + 1); };
function night(r, bite = null, witchAction = null) {
  for (let tries = 0; tries < 5 && r.game.phase.startsWith('night_'); tries++) {
    const phase = r.game.phase;
    const actors = r.game.players.filter(p => viewGame(r, p.id, []).me.canAct);
    for (const p of actors) {
      if (r.game.phase !== phase) break;
      const me = viewGame(r, p.id, []).me;
      if (!me.action) {
        if (p.role === 'wolf' && bite) act(r, p.id, 'nightSubmit', { choice: 'target', target: bite });
        else if (p.role === 'witch' && witchAction) act(r, p.id, 'nightSubmit', witchAction);
        else act(r, p.id, 'nightSubmit', { choice: 'pass' });
      }
      if (r.game.phase === phase) act(r, p.id, 'nightReady');
    }
    if (r.game.phase === phase) advance(r, r.game.deadline);
  }
}
function elect(r, winner = 'p0') {
  const candidates = ['p0', 'p1'];
  for (const p of r.game.players) act(r, p.id, 'sheriffSignup', { run: candidates.includes(p.id) });
  assert.equal(r.game.phase, 'sheriff_speech'); act(r, 'p0', 'sheriffAdvance');
  for (const p of r.game.players.filter(p => !candidates.includes(p.id))) act(r, p.id, 'sheriffVote', { target: winner });
}
function toDiscussion(r) {
  while (['last_words', 'badge_transfer', 'dawn'].includes(r.game.phase)) {
    if (r.game.phase === 'last_words') act(r, r.game.wolf.wordsActor, 'finishWords');
    else if (r.game.phase === 'badge_transfer') act(r, r.game.wolf.sheriff.holder, 'sheriffBadge', { target: null, confirm: true });
    else advance(r, r.game.deadline);
  }
  assert.equal(r.game.phase, 'discussion');
}

test('警长首夜竞选先于死亡公告，警上不能投票，平票PK最多一次', () => {
  const r = rig(); night(r, 'p4'); assert.equal(r.game.phase, 'sheriff_signup');
  assert.ok(r.game.players.find(p => p.id === 'p4').alive); assert.ok(!r.game.events.some(e => e.kind === 'dawn'));
  for (const p of r.game.players) act(r, p.id, 'sheriffSignup', { run: ['p0', 'p1'].includes(p.id) });
  act(r, 'p0', 'sheriffAdvance'); assert.throws(() => act(r, 'p0', 'sheriffVote', { target: 'p1' }), /警下/);
  for (const [i, id] of ['p2', 'p3', 'p4', 'p5'].entries()) act(r, id, 'sheriffVote', { target: i % 2 ? 'p1' : 'p0' });
  assert.equal(r.game.phase, 'sheriff_pk_speech'); act(r, 'p0', 'sheriffAdvance');
  for (const [i, id] of ['p2', 'p3', 'p4', 'p5'].entries()) act(r, id, 'sheriffVote', { target: i % 2 ? 'p1' : 'p0' });
  assert.equal(r.game.wolf.sheriff.holder, null); assert.equal(r.game.phase, 'last_words'); assert.equal(r.game.wolf.wordsActor, 'p4');
  assert.equal(viewGame(r, 'p0', []).players.find(p => p.id === 'p4').exit, 'night');
});

test('警长放逐票1.5，公开警徽流仅是声明，秘密查验不自动泄漏', () => {
  const r = rig(); night(r); elect(r); toDiscussion(r);
  act(r, 'p0', 'sheriffFlow', { targets: ['p2', 'p3'] }); assert.deepEqual(viewGame(r, 'p4', []).sheriff.flow, ['p2', 'p3']);
  assert.throws(() => act(r, 'p1', 'sheriffFlow', { targets: ['p3'] }), /警长/);
  act(r, 'p0', 'openDayVote');
  for (const [id, target] of [['p0', 'p4'], ['p1', 'p4'], ['p2', 'p3'], ['p3', 'p3'], ['p4', null], ['p5', null]]) act(r, id, 'dayVote', { target });
  const event = r.game.events.findLast(e => e.kind === 'day_vote'); assert.equal(event.weights.p0, 1.5); assert.equal(event.tally.p4, 2.5); assert.equal(event.tally.p3, 2);
  assert.equal(r.game.phase, 'last_words'); assert.equal(r.game.wolf.wordsActor, 'p4');
  assert.ok(viewGame(r, 'p3', []).recent.every(e => e.kind !== 'night_action'));
});

test('夜亡警长先移交警徽再遗言，死亡原因不泄漏；移交目标必须存活', () => {
  const r = rig(); night(r, 'p0'); elect(r); assert.equal(r.game.phase, 'badge_transfer');
  assert.equal(viewGame(r, 'p1', []).players.find(p => p.id === 'p0').exit, 'night');
  assert.throws(() => act(r, 'p1', 'sheriffBadge', { target: 'p2', confirm: true }), /出局的警长/);
  assert.throws(() => act(r, 'p0', 'sheriffBadge', { target: 'p0', confirm: true }), /存活/);
  act(r, 'p0', 'sheriffBadge', { target: 'p2', confirm: true }); assert.equal(r.game.wolf.sheriff.holder, 'p2'); assert.equal(r.game.phase, 'last_words');
  assert.throws(() => act(r, 'p1', 'finishWords'), /遗言/); act(r, 'p0', 'finishWords'); assert.equal(r.game.phase, 'dawn');
});

test('警徽超时撕毁、遗言超时继续；全上警无选民时不死锁', () => {
  const r = rig(); night(r, 'p0'); elect(r); advance(r, r.game.deadline); assert.equal(r.game.wolf.sheriff.broken, true); assert.equal(r.game.phase, 'last_words'); advance(r, r.game.deadline); assert.equal(r.game.phase, 'dawn');
  const all = rig(); night(all); for (const p of all.game.players) act(all, p.id, 'sheriffSignup', { run: true }); act(all, 'p0', 'sheriffAdvance'); assert.equal(all.game.wolf.sheriff.holder, null); assert.equal(all.game.phase, 'dawn');
});

test('首夜与白天放逐有遗言，后续夜晚没有；遗言中不可跳入普通投票', () => {
  const r = rig('wolf', ['wolf', 'wolf', 'seer', 'witch', 'villager', 'villager', 'hunter']);
  r.game.settings.sheriffEnabled = false;
  night(r, 'p4'); assert.equal(r.game.phase, 'last_words');
  assert.throws(() => act(r, 'p0', 'openDayVote'), /无法/);
  toDiscussion(r); act(r, 'p0', 'openDayVote');
  for (const p of r.game.players.filter(p => p.alive)) act(r, p.id, 'dayVote', { target: 'p3' });
  assert.equal(r.game.phase, 'last_words'); act(r, 'p3', 'finishWords'); advance(r, r.game.deadline); assert.ok(r.game.phase.startsWith('night_'));
  night(r, 'p2'); assert.equal(r.game.phase, 'dawn'); assert.equal(r.game.players.find(p => p.id === 'p2').alive, false);
});

test('不可逆绑票判狼胜：区分白天立即判胜与入夜暂不判胜', () => {
  // 白天：2狼（含警长2.5票） vs 1带解药女巫 + 1守卫（2票） -> 立即判狼胜
  const dayGods = rig('wolf', ['wolf', 'wolf', 'witch', 'guard', 'villager', 'seer']);
  dayGods.game.phase = 'discussion';
  dayGods.game.wolf.sheriff.holder = 'p0';
  dayGods.game.players[4].alive = false;
  dayGods.game.players[5].alive = false;
  const w1 = wolfWinner(dayGods.game, { enteringNight: false });
  assert.ok(w1 && w1[0] === 'wolf');
  assert.match(w1[1], /绑票/);

  // 入夜阶段：同配置 2狼(2.5) vs 1带药女巫 + 1守卫(2) -> 暂不判胜
  assert.equal(wolfWinner(dayGods.game, { enteringNight: true }), null);

  // 白天含猎人边界：2狼（含警长2.5票） vs 1猎人 + 1平民（2票） -> 立即判狼胜
  const dayHunter = rig('wolf', ['wolf', 'wolf', 'hunter', 'villager', 'seer', 'witch']);
  dayHunter.game.phase = 'discussion';
  dayHunter.game.wolf.sheriff.holder = 'p0';
  dayHunter.game.players[4].alive = false;
  dayHunter.game.players[5].alive = false;
  const w2 = wolfWinner(dayHunter.game, { enteringNight: false });
  assert.ok(w2 && w2[0] === 'wolf');
});

test('猎人重构：取消夜间预提交、天亮翻牌宣布开枪、毒杀不可开枪、猎人互带可连续开枪', () => {
  // 1. 狼刀猎人 -> 天亮翻牌开枪，且带走另一名猎人 -> 连续触发 day_hunter
  const r = rig('wolf', ['wolf', 'wolf', 'hunter', 'hunter', 'villager', 'villager']);
  r.game.settings.sheriffEnabled = false;
  r.game.settings.lastWords = false;
  night(r, 'p2');
  assert.equal(r.game.phase, 'day_hunter');
  assert.equal(r.game.wolf.hunter, 'p2');
  assert.ok(r.game.events.some(e => e.kind === 'hunter_reveal' && e.actor === 'p2'));
  // p2 开枪带走另一名猎人 p3
  act(r, 'p2', 'dayShot', { target: 'p3' });
  assert.equal(r.game.phase, 'day_hunter');
  assert.equal(r.game.wolf.hunter, 'p3');
  assert.ok(r.game.events.some(e => e.kind === 'hunter_reveal' && e.actor === 'p3'));
  // p3 开枪带走一头狼 p0
  act(r, 'p3', 'dayShot', { target: 'p0' });
  assert.equal(r.game.phase, 'dawn');
  assert.equal(r.game.players.find(p => p.id === 'p0').alive, false);

  // 2. 女巫毒杀猎人 -> 不可翻牌开枪
  const poisoned = rig('wolf', ['wolf', 'wolf', 'witch', 'hunter', 'villager', 'villager']);
  poisoned.game.settings.sheriffEnabled = false;
  poisoned.game.settings.lastWords = false;
  night(poisoned, 'p3', { choice: 'poison', target: 'p3' });
  assert.equal(poisoned.game.phase, 'dawn');
  assert.ok(!poisoned.game.events.some(e => e.kind === 'hunter_reveal'));
});

test('狼人白天自爆：常规自爆遗言/跳过入夜、警长竞选自爆警徽流失、最后1狼自爆好人直胜、夜间禁自爆', () => {
  // 夜间不可自爆
  const n = rig();
  assert.throws(() => act(n, 'p0', 'wolfSelfDestruct', { confirm: true }), /白天/);

  // 警长竞选期自爆 -> 警徽流失 + 遗言 + 跳过遗言直接入夜
  const s = rig('wolf', ['wolf', 'wolf', 'seer', 'witch', 'villager', 'hunter']);
  night(s);
  assert.equal(s.game.phase, 'sheriff_signup');
  act(s, 'p0', 'wolfSelfDestruct', { confirm: true });
  assert.equal(s.game.wolf.sheriff.broken, true);
  assert.equal(s.game.wolf.sheriff.holder, null);
  assert.equal(s.game.phase, 'last_words');
  assert.equal(s.game.wolf.wordsActor, 'p0');
  assert.ok(s.game.events.some(e => e.kind === 'self_destruct' && e.actor === 'p0'));
  act(s, 'p0', 'finishWords');
  assert.equal(s.game.phase, 'night_one');
  assert.equal(s.game.wolf.day, 2);

  // 最后一名存活狼人自爆 -> 立即好人胜利且说明原因
  night(s);
  toDiscussion(s);
  act(s, 'p1', 'wolfSelfDestruct', { confirm: true });
  assert.equal(s.game.phase, 'ended');
  assert.equal(s.game.outcome.winner, 'good');
  assert.match(s.game.outcome.reason, /最后一名狼人自爆出局/);
});

test('房主/开发者跳过狼人杀阶段与强制结束游戏，且配置确认标记生效', () => {
  const r = rig();
  assert.equal(r.game.phase, 'night_one');
  act(r, 'p1', 'skipPhase', { confirm: true }, { isDev: true });
  assert.equal(r.game.phase, 'night_two');
  act(r, 'p1', 'forceEnd', { confirm: true }, { isDev: true });
  assert.equal(r.game.phase, 'ended');
  assert.equal(r.game.outcome.winner, 'aborted');
  assert.match(r.game.outcome.reason, /开发者强制结束/);

  const waitRoom = freshRoom('wolf', 1);
  waitRoom.owner = 'p0';
  waitRoom.seats = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, name: 'P' + i, ready: true }));
  assert.equal(waitRoom.configConfirmed, false);
  assert.equal(allReady(waitRoom), true);
  updateConfig(waitRoom, { board: null, winMode: 'city', nightSeconds: 180, sheriffEnabled: true, lastWords: true });
  assert.equal(waitRoom.configConfirmed, true);
});

const avalon = () => rig('avalon', ['merlin', 'percival', 'loyal', 'loyal', 'loyal', 'assassin', 'morgana', 'mordred']);
function quest(r, fail = 0) { const av = r.game.avalon; const evil = r.game.players.filter(p => ROLES[p.role].side === '邪恶').slice(0, fail); const team = [...evil, ...r.game.players.filter(p => ROLES[p.role].side === '好人')].slice(0, AVALON_TASKS[8][av.round]); act(r, r.game.players[av.leader].id, 'nominate', { team: team.map(p => p.id) }); for (const p of r.game.players) act(r, p.id, 'teamVote', { choice: 'yes' }); for (const p of team) act(r, p.id, 'missionCard', { choice: evil.includes(p) ? 'fail' : 'success' }); advance(r, r.game.deadline); }
function inspect(r, target) { const actor = r.game.avalon.lady.holder; act(r, actor, 'ladyInspect', { target, confirm: true }); return actor; }

test('湖中仙女在第2/3/4任务后运行、传标记并禁止回验旧持有者，莫德雷德仍验为邪恶', () => {
  const r = avalon(), av = r.game.avalon; assert.equal(av.lady.holder, r.game.players[(av.leader + 7) % 8].id); av.lady.holder = 'p6';
  quest(r, 0); assert.equal(r.game.phase, 'nomination'); quest(r, 1); assert.equal(r.game.phase, 'lady_lake');
  assert.throws(() => act(r, 'p0', 'ladyInspect', { target: 'p7', confirm: true }), /持有者/);
  inspect(r, 'p7'); assert.equal(r.game.phase, 'lady_result'); assert.equal(viewGame(r, 'p6', []).me.ladyChecks[0].camp, '邪恶'); assert.equal(av.lady.holder, 'p7');
  for (const p of r.game.players.filter(p => p.id !== 'p6')) { const v = viewGame(r, p.id, []); assert.equal(v.me.ladyChecks.length, 0); assert.ok(!JSON.stringify(v.recent).includes('"camp"')); }
  act(r, 'p6', 'ladyContinue'); quest(r, 1); assert.equal(r.game.phase, 'lady_lake');
  assert.throws(() => inspect(r, 'p6'), /曾用/); assert.throws(() => inspect(r, 'p7'), /自己/); inspect(r, 'p1'); advance(r, r.game.deadline);
  quest(r, 1); assert.equal(av.results.at(-1).passed, true); assert.equal(r.game.phase, 'lady_lake'); inspect(r, 'p2'); advance(r, r.game.deadline); assert.equal(av.lady.history.length, 3); assert.equal(av.round, 4);
});

test('三次成功直接刺杀、不多做仙女；房主只能跳过仙女，不能代选或偷看', () => {
  const r = avalon(); quest(r, 0); quest(r, 0); assert.equal(r.game.phase, 'lady_lake'); const holder = r.game.avalon.lady.holder; const target = r.game.players.find(p => p.id !== holder).id; inspect(r, target); act(r, holder, 'ladyContinue'); quest(r, 0); assert.equal(r.game.phase, 'assassination');
  const skip = avalon(); quest(skip, 0); quest(skip, 1); const before = skip.game.avalon.lady.holder; act(skip, 'p0', 'forcePhase', { confirm: true }); assert.equal(skip.game.phase, 'nomination'); assert.equal(skip.game.avalon.lady.holder, before); assert.equal(skip.game.avalon.lady.history.length, 0);
  skip.game.phase = 'ended'; skip.game.outcome = { winner: 'evil', reason: 'test' }; const archive = buildArchive(skip, START + 1); assert.ok(!archive.events.some(e => e.kind === 'lady_result'));
});

test('8–10人可启用仙女，5–7人不启用；警长不占秘密身份名额', () => {
  for (let n = 5; n <= 10; n++) { const r = freshRoom('avalon', 1); r.seats = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: '玩家' + i })); startGame(r, START); assert.equal(r.game.settings.ladyEnabled, n >= 8); }
  const r = rig(); assert.equal(r.game.players.length, 6); assert.equal(r.game.players.filter(p => p.role === 'wolf').length, 2);
});
