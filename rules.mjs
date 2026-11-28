import { randomInt, randomUUID } from 'node:crypto';
import { AVALON_COUNTS, AVALON_PRESETS, AVALON_TASKS, GAMES, NIGHT_SCHEDULE, ROLES, WOLF_BOARDS, WOLF_KEYS } from './game-data.mjs';

export const NIGHT_PHASES = ['night_one', 'night_two', 'night_wait'];
export const SELF_DESTRUCT_PHASES = [
  'sheriff_signup', 'sheriff_speech', 'sheriff_vote', 'sheriff_pk_speech', 'sheriff_pk_vote',
  'dawn', 'discussion', 'day_vote', 'pk_discussion', 'pk_vote'
];
const IDENTITY_TIME = 30_000;
const RESULT_TIME = 5_000;
const phaseRoles = ['wolf guard seer'.split(' '), ['witch']];

export class GameError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

export function check(condition, message, status) {
  if (!condition) throw new GameError(message, status);
}

export function freshRoom(type, number) {
  return {
    id: type + '-' + number, type, number, revision: 0, configEpoch: 0, configConfirmed: false,
    owner: null, seats: [], recoveries: {}, ownerChanges: [],
    announcement: '', learningDisabled: false, chatMuted: false,
    config: type === 'wolf' ? { board: null, winMode: 'city', nightSeconds: 180, sheriffEnabled: true, lastWords: true } : { preset: 'base', ladyEnabled: true },
    tutorial: null,
    game: null
  };
}

export const active = room => room.game && room.game.phase !== 'ended';
const living = game => game.players.filter(p => p.alive);
const person = (game, id) => game.players.find(p => p.id === id);
const evil = player => ROLES[player.role].side === '邪恶';
const mine = (obj, key) => Object.hasOwn(obj, key);
const total = values => values.reduce((sum, value) => sum + value, 0);

function shuffled(list) {
  const result = list.slice();
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function boardInfo(room) {
  const count = room.seats.length;
  const within = count >= GAMES[room.type].min && count <= GAMES[room.type].max;
  if (room.type === 'wolf') {
    const counts = room.config.board ?? WOLF_BOARDS[count] ?? WOLF_BOARDS[6];
    const [wolves, villagers, ...specials] = counts;
    const gods = total(specials);
    const good = villagers + gods;
    const size = wolves + good;
    const edgeOk = villagers > 0 && gods > 0;
    let error = '';
    if (!within) error = '狼人杀需要 6–12 人。';
    else if (size !== count) error = '身份牌总数必须等于在座人数。';
    else if (!wolves || !good) error = '至少需要一名狼人和一名好人。';
    else if (room.config.winMode === 'edge' && !edgeOk) error = '屠边需要平民和神职同时存在。';
    const warnings = [];
    if (wolves && wolves >= good) warnings.push('狼人数量达到或超过好人，阵营可能失衡。');
    if (specials.some(n => n > 1)) warnings.push('娱乐板子，重复神职按座位独立行动。');
    if (!villagers || !gods) warnings.push('此板子缺少平民或神职，仅可使用屠城。');
    return { counts, size, wolves, villagers, gods, good, edgeOk, error, warnings };
  }
  const [good, bad] = AVALON_COUNTS[count] ?? AVALON_COUNTS[5];
  const options = Object.entries(AVALON_PRESETS).map(([id, value]) => ({
    id, name: value.name, valid: value.good.length < good && value.evil.length < bad
  }));
  const preset = AVALON_PRESETS[room.config.preset];
  const validPreset = options.find(o => o.id === room.config.preset)?.valid;
  const roles = [
    'merlin', ...preset.good, ...Array(Math.max(0, good - 1 - preset.good.length)).fill('loyal'),
    'assassin', ...preset.evil, ...Array(Math.max(0, bad - 1 - preset.evil.length)).fill('minion')
  ];
  const error = !within ? '阿瓦隆需要 5–10 人。' : validPreset ? '' : '当前人数容纳不了所选的预设。';
  return { good, bad, options, roles, error };
}

export function clearReady(room) {
  room.configEpoch += 1;
  for (const seat of room.seats) seat.ready = seat.id === room.owner;
}

export function updateConfig(room, settings) {
  check(!room.game, '请在开局前调整设置。');
  let config;
  if (room.type === 'wolf') {
    const { board, winMode, nightSeconds } = settings;
    check(board === null || (Array.isArray(board) && board.length === WOLF_KEYS.length
      && board.every(n => Number.isInteger(n) && n >= 0 && n <= 12)), '请输入 0–12 之间的整数身份数量。', 400);
    check(['city', 'edge'].includes(winMode) && ['string', 'number'].includes(typeof nightSeconds) && mine(NIGHT_SCHEDULE, nightSeconds), '请选择可用的胜负和夜晚模式。', 400);
    const effective = board ?? WOLF_BOARDS[room.seats.length] ?? WOLF_BOARDS[6];
    check(winMode !== 'edge' || (effective[1] && total(effective.slice(2))), '屠边需要平民和神职同时存在。');
    for (const key of ['sheriffEnabled', 'lastWords']) check(settings[key] === undefined || typeof settings[key] === 'boolean', '扩展规则开关必须是布尔值。', 400);
    config = {
      board: board ? board.slice() : null,
      winMode,
      nightSeconds: Number(nightSeconds),
      sheriffEnabled: settings.sheriffEnabled ?? room.config.sheriffEnabled ?? false,
      lastWords: settings.lastWords ?? room.config.lastWords ?? false
    };
  } else {
    check(typeof settings.preset === 'string' && mine(AVALON_PRESETS, settings.preset), '请选择可用的角色预设。', 400);
    check(settings.ladyEnabled === undefined || typeof settings.ladyEnabled === 'boolean', '湖中仙女开关必须是布尔值。', 400);
    config = { preset: settings.preset, ladyEnabled: settings.ladyEnabled ?? room.config.ladyEnabled ?? false };
    check(boardInfo({ ...room, config }).options.find(o => o.id === config.preset).valid,
      '当前人数容纳不了所选的预设。');
  }
  const changed = JSON.stringify(config) !== JSON.stringify(room.config);
  room.config = config;
  room.configConfirmed = true;
  if (changed) clearReady(room);
}

function record(game, kind, data, at, visible = false) {
  game.events.push({ kind, ...data, at, visible });
}

function enter(game, phase, at, due = null) {
  game.phase = phase;
  game.phaseAt = at;
  game.deadline = due;
  game.turn += 1;
  if (phase === 'ended') delete game.paused;
  else if (game.paused) rememberPause(game, at);
}

export function startGame(room, now, forced = false) {
  check(!room.game, '当前房间还不能开始新对局。');
  const info = boardInfo(room);
  check(!info.error, info.error);
  const deck = room.type === 'wolf'
    ? WOLF_KEYS.flatMap((role, index) => Array(info.counts[index]).fill(role))
    : info.roles;
  const roles = shuffled(deck);
  const game = {
    id: randomUUID(), type: room.type, turn: 0, startedAt: now, endedAt: null, outcome: null,
    phase: null, phaseAt: null, deadline: null, confirmed: [],
    players: room.seats.map((seat, index) => ({ id: seat.id, name: seat.name, avatar: seat.avatar ?? 'moon', role: roles[index], alive: true })),
    settings: { ...room.config, ...(room.type === 'wolf' ? { board: info.counts.slice() } : { ladyEnabled: room.seats.length >= 8 && room.config.ladyEnabled !== false }) },
    events: [], deaths: []
  };
  if (game.type === 'wolf') {
    game.wolf = {
      day: 1, previousGuard: {}, potions: {}, checks: {}, night: null, ballot: null,
      hunter: null, hunterQueue: [], hunterContext: null, pendingWords: [],
      sheriff: { holder: null, broken: false, flow: [], election: { completed: false, signups: {}, candidates: [], voters: [], votes: {}, pk: false } },
      aftermath: null, wordsActor: null, exiled: null
    };
    for (const p of game.players.filter(player => player.role === 'witch')) {
      game.wolf.potions[p.id] = { save: true, poison: true };
    }
  } else {
    game.avalon = {
      round: 0, leader: randomInt(game.players.length), rejects: 0, team: [],
      votes: {}, cards: {}, results: [], lady: { holder: null, used: [], history: [], completed: [], lastActor: null }
    };
  }
  if (game.avalon?.lady && game.settings.ladyEnabled) game.avalon.lady.holder = game.players[(game.avalon.leader + game.players.length - 1) % game.players.length].id;
  room.game = game;
  record(game, 'start', { forced, owner: room.owner }, now, true);
  enter(game, 'identity', now, now + IDENTITY_TIME);
}

// V3: Manual start only — full ready moves room into 'ready' status instead of auto-starting.
export function autoStart() {}

export const allReady = room => Boolean(!room.game && room.seats.length && room.seats.every(p => p.ready) && !boardInfo(room).error);

export function initialIntel(game, player) {
  if (player.role === 'wolf') {
    return { label: '你的狼队友', players: game.players.filter(p => p.role === 'wolf' && p.id !== player.id).map(p => p.id) };
  }
  if (game.type !== 'avalon') return null;
  if (player.role === 'merlin') {
    return { label: '你认出的坏人', players: game.players.filter(p => evil(p) && p.role !== 'mordred').map(p => p.id) };
  }
  if (player.role === 'percival') {
    return { label: '可能是梅林的人', players: game.players.filter(p => ['merlin', 'morgana'].includes(p.role)).map(p => p.id) };
  }
  if (evil(player) && player.role !== 'oberon') {
    return { label: '你的同伙', players: game.players.filter(p => evil(p) && p.role !== 'oberon' && p.id !== player.id).map(p => p.id) };
  }
  return null;
}

function finish(game, winner, reason, now) {
  game.outcome = { winner, reason };
  game.endedAt = now;
  record(game, 'finish', game.outcome, now, true);
  enter(game, 'ended', now);
}

export function wolfWinner(game, { enteringNight = NIGHT_PHASES.includes(game.phase) } = {}) {
  const alive = living(game);
  const aliveWolves = alive.filter(p => p.role === 'wolf');
  const aliveGood = alive.filter(p => p.role !== 'wolf');
  const wolves = aliveWolves.length > 0;
  const good = aliveGood.length > 0;
  if (!wolves && !good) return ['draw', '双方同阶段全部出局'];
  if (!wolves) return ['good', '所有狼人已出局'];
  if (game.settings.winMode === 'city' && !good) return ['wolf', '所有好人已出局'];
  if (game.settings.winMode === 'edge') {
    if (!alive.some(p => p.role === 'villager')) return ['wolf', '所有平民已出局'];
    if (!alive.some(p => p.role !== 'wolf' && p.role !== 'villager')) return ['wolf', '所有神职已出局'];
  }
  // Irreversible vote-bind check (day vs night distinction)
  const sheriffId = game.wolf?.sheriff?.holder ?? null;
  const voteWeight = p => (p.id === sheriffId ? 1.5 : 1);
  const wolfVotes = aliveWolves.reduce((sum, p) => sum + voteWeight(p), 0);
  const goodVotes = aliveGood.reduce((sum, p) => sum + voteWeight(p), 0);
  if (wolfVotes > goodVotes) {
    if (enteringNight) {
      const hasNightGodSalvage = aliveGood.some(p => {
        if (p.role === 'guard') return true;
        if (p.role === 'witch') {
          const day = NIGHT_PHASES.includes(game.phase) ? game.wolf.day : game.wolf.day + 1;
          return potionAvailable(game, p, 'save', day) || potionAvailable(game, p, 'poison', day);
        }
        return false;
      });
      if (hasNightGodSalvage) return null;
    }
    const aliveHunters = aliveGood.filter(p => p.role === 'hunter' && !p.gunBlocked);
    // Only if every remaining good player is a hunter and hunters >= wolves (e.g. 1 wolf sheriff 1.5 vs 1 hunter 1.0) can hunter counter-shoot to prevent wolf win.
    if (aliveHunters.length === aliveGood.length && aliveHunters.length >= aliveWolves.length) {
      return null;
    }
    return ['wolf', '狼人阵营票权形成不可逆绑票，在场神职已无法挽回败局'];
  }
  return null;
}

function canShoot(game, id) {
  const p = person(game, id);
  return p?.role === 'hunter' && !p.gunBlocked;
}

function applyDeath(game, id, cause, now, period = NIGHT_PHASES.includes(game.phase) ? 'night' : 'day') {
  const player = person(game, id);
  if (!player?.alive) return false;
  player.alive = false;
  game.deaths.push({ id, cause, period, at: now, day: game.wolf.day });
  return true;
}

function beginNight(game, now) {
  const schedule = NIGHT_SCHEDULE[game.settings.nightSeconds];
  game.wolf.night = {
    end: now + schedule[2] * 1000, bounds: schedule.map(s => now + s * 1000),
    actions: {}, ready: {}, drafts: {}, canAdvanceEarly: true,
    bite: null, deaths: [], noticeUntil: null
  };
  game.wolf.ballot = null;
  record(game, 'night', { day: game.wolf.day }, now, true);
  enter(game, 'night_one', now, game.wolf.night.bounds[0]);
}

function potionAvailable(game, p, kind, day = game.wolf.day) {
  return Boolean(game.wolf.potions[p.id]?.[kind]) && !p.withheldPotions?.[day]?.[kind];
}

function witchCanSave(game, player) {
  const night = game.wolf.night;
  return potionAvailable(game, player, 'save') && night.bite && person(game, night.bite)?.alive
    && (game.wolf.day === 1 || player.id !== night.bite);
}

function nightActors(game) {
  const stage = NIGHT_PHASES.indexOf(game.phase);
  if (!phaseRoles[stage]) return [];
  return living(game).filter(p => {
    if (!phaseRoles[stage].includes(p.role)) return false;
    if (stage === 1) return game.wolf.night.actions[p.id] || potionAvailable(game, p, 'poison') || witchCanSave(game, p);
    return true;
  });
}

function countVotes(votes, weights = {}) {
  const tally = {};
  for (const [voter, target] of Object.entries(votes)) {
    if (target) tally[target] = (tally[target] ?? 0) + (weights[voter] ?? 1);
  }
  const max = Math.max(0, ...Object.values(tally));
  return { tally, leaders: Object.keys(tally).filter(id => tally[id] === max) };
}

function lockWolfTargets(game, now) {
  const night = game.wolf.night;
  const votes = Object.fromEntries(living(game).filter(p => p.role === 'wolf').map(p => [
    p.id, night.actions[p.id]?.target ?? null
  ]));
  const { leaders } = countVotes(votes);
  night.bite = leaders.length ? leaders[randomInt(leaders.length)] : null;
  for (const guard of living(game).filter(p => p.role === 'guard')) {
    game.wolf.previousGuard[guard.id] = night.actions[guard.id]?.target ?? null;
  }
  record(game, 'wolf_bite', { votes, leaders, target: night.bite }, now);
  enter(game, 'night_two', now, night.bounds[1]);
}

function lockWitches(game, now) {
  const night = game.wolf.night;
  const actions = Object.values(night.actions);
  const guarded = night.bite && actions.some(a => a.kind === 'guard' && a.target === night.bite);
  const saved = night.bite && actions.some(a => a.kind === 'save' && a.target === night.bite);
  const poisoned = new Set(actions.filter(a => a.kind === 'poison').map(a => a.target));
  night.deaths = [];
  if (night.bite && Boolean(guarded) === Boolean(saved) && !poisoned.has(night.bite)) {
    night.deaths.push({ id: night.bite, cause: 'bite' });
  }
  for (const id of poisoned) night.deaths.push({ id, cause: 'poison' });
  const seats = new Map(game.players.map((p, index) => [p.id, index]));
  night.deaths.sort((a, b) => seats.get(a.id) - seats.get(b.id));
  record(game, 'night_resolution', { day: game.wolf.day, bite: night.bite, guarded: Boolean(guarded), saved: Boolean(saved), deaths: night.deaths }, now);
  // V3: Hunter no longer pre-submits at night_three; proceed directly to dawn (or sheriff election on day 1).
  dawn(game, now);
}

// Sheriff is a public office, never an extra secret role/card.
function sheriffSignupDone(game, now) {
  const e = game.wolf.sheriff.election;
  e.candidates = game.players.filter(p => p.alive && e.signups[p.id]).map(p => p.id);
  if (e.candidates.length < 2) return completeSheriff(game, e.candidates[0] ?? null, now);
  enter(game, 'sheriff_speech', now);
}
function completeSheriff(game, target, now) {
  const s = game.wolf.sheriff;
  s.holder = target; s.election.completed = true;
  if (!target) s.broken = true;
  record(game, 'sheriff_elected', { target }, now, true);
  resolveDawn(game, now);
}
function openSheriffVote(game, pk, now) {
  const e = game.wolf.sheriff.election;
  if (!pk) e.voters = game.players.filter(p => p.alive && !e.candidates.includes(p.id)).map(p => p.id);
  e.votes = {}; e.pk = pk;
  if (!e.voters.length) return completeSheriff(game, null, now);
  enter(game, pk ? 'sheriff_pk_vote' : 'sheriff_vote', now);
}
function settleSheriffVote(game, now) {
  const e = game.wolf.sheriff.election;
  const votes = Object.fromEntries(e.voters.map(id => [id, e.votes[id] ?? null]));
  const { tally, leaders } = countVotes(votes);
  record(game, 'sheriff_vote', { pk: e.pk, votes, tally, candidates: e.candidates.slice() }, now, true);
  if (!e.pk && leaders.length > 1) { e.candidates = leaders; enter(game, 'sheriff_pk_speech', now); }
  else completeSheriff(game, leaders.length === 1 ? leaders[0] : null, now);
}
function beginAftermath(game, now, resume, wordIds = [], { enteringNight = false } = {}) {
  const winner = wolfWinner(game, { enteringNight });
  if (winner) return finish(game, ...winner, now);
  game.wolf.aftermath = { resume, words: game.settings.lastWords ? wordIds.slice() : [], enteringNight };
  continueAftermath(game, now);
}
function continueAftermath(game, now) {
  const w = game.wolf, s = w.sheriff;
  if (s?.holder && !person(game, s.holder)?.alive && !s.broken) {
    enter(game, 'badge_transfer', now, now + 30_000); return;
  }
  const next = w.aftermath.words.shift();
  if (next) { w.wordsActor = next; enter(game, 'last_words', now, now + 60_000); record(game, 'last_words', { actor: next, day: w.day }, now, true); return; }
  w.wordsActor = null;
  const resume = w.aftermath.resume;
  w.aftermath = null;
  if (resume === 'interrupted') {
    const interrupted = w.interrupted;
    delete w.interrupted;
    if (interrupted) {
      if (w.night && interrupted.nightEnd != null) shiftDeadlines(game, now + interrupted.nightEnd - w.night.end);
      enter(game, interrupted.phase, now, interrupted.remaining == null ? null : now + interrupted.remaining);
      reconcileSeats(game, now);
      return;
    }
  }
  if (resume === 'self_destruct_night') {
    w.day += 1;
    beginNight(game, now);
    return;
  }
  enter(game, resume, now, now + RESULT_TIME);
}
function interruptForBadge(game, now) {
  const w = game.wolf, s = w?.sheriff;
  if (!s?.holder || person(game, s.holder)?.alive || s.broken || game.phase === 'badge_transfer' || game.phase === 'ended') return false;
  w.interrupted = {
    phase: game.phase,
    remaining: game.deadline == null ? null : Math.max(0, game.deadline - now),
    nightEnd: w.night ? Math.max(0, w.night.end - now) : null
  };
  w.aftermath = { resume: 'interrupted', words: [], enteringNight: NIGHT_PHASES.includes(game.phase) };
  continueAftermath(game, now);
  return true;
}
function transferBadge(game, target, now, forced = false) {
  const s = game.wolf.sheriff;
  const previous = s.holder; s.holder = target; s.flow = [];
  if (!target) s.broken = true;
  record(game, 'badge_transfer', { actor: previous, target, forced }, now, true);
  const enteringNight = Boolean(game.wolf.aftermath?.enteringNight);
  const winner = wolfWinner(game, { enteringNight });
  if (winner) { finish(game, ...winner, now); return; }
  continueAftermath(game, now);
}
function sheriffAction(room, actor, action, data, now, isDev = false) {
  const g = room.game, w = g.wolf, s = w.sheriff, p = person(g, actor), phase = g.phase;
  const owner = room.owner === actor || isDev;
  check(g.settings.sheriffEnabled && s, '本局未启用警长。', 403);
  check(['sheriffSignup', 'sheriffAdvance', 'sheriffVote', 'sheriffBadge', 'sheriffFlow'].includes(action), '未知警长操作。', 400);
  const e = s.election;
  if (action === 'sheriffSignup') {
    check(['sheriff_signup', 'sheriff_speech'].includes(phase) && p.alive, '当前不能调整上警状态。', 403);
    check(typeof data.run === 'boolean', '请选择上警或不上警。', 400);
    if (phase === 'sheriff_speech') check(e.candidates.includes(actor) && data.run === false, '发言阶段仅候选人可退水。', 403);
    e.signups[actor] = data.run;
    if (phase === 'sheriff_speech') { e.candidates = e.candidates.filter(id => id !== actor); if (e.candidates.length < 2) completeSheriff(g, e.candidates[0] ?? null, now); }
    else if (g.players.filter(p => p.alive).every(p => mine(e.signups, p.id))) sheriffSignupDone(g, now);
  } else if (action === 'sheriffAdvance') {
    check(owner, '只有房主可以推进现场竞选。', 403);
    if (phase === 'sheriff_signup') sheriffSignupDone(g, now);
    else if (['sheriff_speech', 'sheriff_pk_speech'].includes(phase)) openSheriffVote(g, phase === 'sheriff_pk_speech', now);
    else throw new GameError('当前不能推进竞选。');
  } else if (action === 'sheriffVote') {
    check(['sheriff_vote', 'sheriff_pk_vote'].includes(phase) && e.voters.includes(actor), '只有警下选民可以投警长票。', 403);
    check(!mine(e.votes, actor), '警长选票已锁定。');
    check(data.target === null || e.candidates.includes(data.target), '请选择竞选候选人。', 400);
    e.votes[actor] = data.target;
    if (e.voters.every(id => mine(e.votes, id))) settleSheriffVote(g, now);
  } else if (action === 'sheriffBadge') {
    check(phase === 'badge_transfer' && s.holder === actor, '只有出局的警长可移交或撕毁警徽。', 403);
    check(data.confirm === true && (data.target === null || person(g, data.target)?.alive), '请确认一名存活玩家或撕毁警徽。', 400);
    transferBadge(g, data.target, now);
  } else if (action === 'sheriffFlow') {
    check(s.holder === actor && p.alive && !NIGHT_PHASES.includes(phase), '当前仅存活警长可公开警徽流。', 403);
    check(Array.isArray(data.targets) && data.targets.length <= 2 && new Set(data.targets).size === data.targets.length
      && data.targets.every(id => id !== actor && person(g, id)?.alive), '请选择最多两个不同的存活目标。', 400);
    s.flow = data.targets.slice(); record(g, 'sheriff_flow', { actor, targets: s.flow }, now, true);
  }
}

function dawn(game, now) {
  const w = game.wolf;
  if (w.day === 1 && game.settings.sheriffEnabled && !w.sheriff.election.completed) {
    w.pendingDawn = w.night; w.night = null;
    enter(game, 'sheriff_signup', now, now + 60_000); return;
  }
  resolveDawn(game, now);
}

function resolveDawn(game, now) {
  const w = game.wolf;
  const night = w.pendingDawn ?? w.night;
  const before = game.deaths.length;
  for (const death of night.deaths) applyDeath(game, death.id, death.cause, now, 'night');
  const newDeaths = game.deaths.slice(before);
  record(game, 'dawn', { day: w.day, dead: newDeaths.map(d => d.id) }, now, true);
  w.night = null; w.pendingDawn = null;
  const words = w.day === 1 ? newDeaths.map(d => d.id) : [];
  // V3: Reveal non-poisoned dead hunters at dawn and let them shoot live.
  const dawnHunters = newDeaths.filter(d => d.cause !== 'poison' && canShoot(game, d.id)).map(d => d.id);
  if (dawnHunters.length && living(game).some(p => p.role === 'wolf')) {
    w.hunterQueue = dawnHunters.slice(1);
    w.hunter = dawnHunters[0];
    w.hunterContext = 'dawn';
    w.pendingWords = words;
    record(game, 'hunter_reveal', { day: w.day, actor: w.hunter }, now, true);
    enter(game, 'day_hunter', now);
    return;
  }
  beginAftermath(game, now, 'dawn', words, { enteringNight: false });
}

function finishHunterChain(game, now) {
  const w = game.wolf;
  if (w.hunterQueue?.length) {
    const nextH = w.hunterQueue.shift();
    w.hunter = nextH;
    record(game, 'hunter_reveal', { day: w.day, actor: nextH }, now, true);
    enter(game, 'day_hunter', now);
    return;
  }
  w.hunter = null;
  if (w.hunterContext === 'takeover') {
    const interrupted = w.interrupted;
    delete w.interrupted;
    w.hunterContext = null;
    if (w.night && interrupted.nightEnd != null) shiftDeadlines(game, now + interrupted.nightEnd - w.night.end);
    enter(game, interrupted.phase, now, interrupted.remaining == null ? null : now + interrupted.remaining);
    const winner = wolfWinner(game);
    if (winner) finish(game, ...winner, now);
    else {
      reconcileSeats(game, now);
      if (game.phase !== 'ended') interruptForBadge(game, now);
    }
    return;
  }
  if (w.hunterContext === 'dawn') {
    const words = w.pendingWords ?? [];
    w.pendingWords = [];
    w.hunterContext = null;
    beginAftermath(game, now, 'dawn', words, { enteringNight: false });
  } else if (w.hunterContext === 'self_destruct') {
    const words = w.pendingWords ?? [];
    w.pendingWords = [];
    w.hunterContext = null;
    const winner = wolfWinner(game, { enteringNight: true });
    if (winner) {
      finish(game, ...winner, now);
      return;
    }
    w.aftermath = { resume: 'self_destruct_night', words, enteringNight: true };
    continueAftermath(game, now);
  } else {
    w.hunterContext = null;
    endWolfDay(game, now);
  }
}

function nightStep(game, now) {
  const night = game.wolf.night;
  const allReady = nightActors(game).every(p => night.ready[p.id]);
  const timedOut = now >= game.deadline;
  const early = game.settings.nightAutoAdvance !== false && (night.canAdvanceEarly || game.phase === 'night_wait') && allReady && (!night.noticeUntil || now >= night.noticeUntil);
  if (!timedOut && !early) return false;
  if (!allReady) night.canAdvanceEarly = false;
  const at = timedOut ? game.deadline : now;
  if (game.phase === 'night_one') lockWolfTargets(game, at);
  else if (game.phase === 'night_two' && game.settings.nightAutoAdvance === false) {
    enter(game, 'night_wait', at, night.end);
  } else lockWitches(game, at);
  return true;
}

function nightSubmit(game, player, data, now) {
  const night = game.wolf.night;
  check(nightActors(game).some(p => p.id === player.id), '当前没有可提交的夜间行动。', 403);
  check(!mine(night.actions, player.id), '你的本阶段行动已锁定。');
  const { choice, target } = data;
  let action;
  if (choice === 'pass') {
    action = { kind: 'pass', role: player.role, target: null };
  } else if (player.role === 'witch' && choice === 'save') {
    check(witchCanSave(game, player), '本夜不能使用解药。');
    game.wolf.potions[player.id].save = false;
    action = { kind: 'save', target: night.bite };
  } else {
    check(typeof target === 'string' && person(game, target)?.alive, '请选择一名存活的玩家。');
    switch (player.role) {
      case 'wolf':
        check(choice === 'target', '请选择刀票目标。', 400);
        action = { kind: 'bite_vote', target };
        delete night.drafts[player.id];
        break;
      case 'guard':
        check(choice === 'target' && target !== game.wolf.previousGuard[player.id], '不能连续两夜守护同一人。');
        action = { kind: 'guard', target };
        break;
      case 'seer': {
        check(choice === 'target', '请选择查验目标。', 400);
        const camp = person(game, target).role === 'wolf' ? '狼人' : '好人';
        (game.wolf.checks[player.id] ??= []).push({ day: game.wolf.day, target, camp });
        action = { kind: 'inspect', target, camp };
        break;
      }
      case 'witch':
        check(choice === 'poison' && potionAvailable(game, player, 'poison'), '本夜不能使用毒药。');
        game.wolf.potions[player.id].poison = false;
        action = { kind: 'poison', target };
        break;
      default: throw new GameError('当前没有这个夜间技能。', 403);
    }
  }
  if (player.role === 'wolf') delete night.drafts[player.id];
  night.actions[player.id] = action;
  record(game, 'night_action', { day: game.wolf.day, actor: player.id, action }, now);
}

function endWolfDay(game, now) {
  const words = game.wolf.exiled ? [game.wolf.exiled] : [];
  game.wolf.exiled = null;
  beginAftermath(game, now, 'day_result', words, { enteringNight: true });
}

function openBallot(game, pk, now) {
  const candidates = pk ? game.wolf.ballot.candidates : living(game).map(p => p.id);
  const voters = living(game).filter(p => !pk || !candidates.includes(p.id)).map(p => p.id);
  game.wolf.ballot = { candidates, voters, votes: {}, pk };
  if (!voters.length) settleDayVote(game, now);
  else enter(game, pk ? 'pk_vote' : 'day_vote', now);
}

function settleDayVote(game, now) {
  const { pk, candidates, voters, votes } = game.wolf.ballot;
  const complete = Object.fromEntries(voters.map(id => [id, votes[id] ?? null]));
  const sheriff = game.wolf.sheriff?.holder;
  const weights = Object.fromEntries(voters.map(id => [id, id === sheriff ? 1.5 : 1]));
  const { tally, leaders } = countVotes(complete, weights);
  const target = leaders.length === 1 ? leaders[0] : null;
  record(game, 'day_vote', { day: game.wolf.day, pk, candidates, votes: complete, weights, tally, leaders, target }, now, true);
  if (!pk && leaders.length > 1) {
    const eligible = living(game).some(p => !leaders.includes(p.id));
    if (eligible) {
      game.wolf.ballot = { candidates: leaders, voters: [], votes: {}, pk: true };
      enter(game, 'pk_discussion', now);
    } else {
      record(game, 'no_exile', { day: game.wolf.day, reason: 'PK 无可投票玩家' }, now, true);
      endWolfDay(game, now);
    }
    return;
  }
  if (!target) {
    record(game, 'no_exile', { day: game.wolf.day, reason: leaders.length ? 'PK 再次平票' : '没有有效选票' }, now, true);
    endWolfDay(game, now);
    return;
  }
  applyDeath(game, target, 'exile', now);
  game.wolf.exiled = target;
  record(game, 'exile', { day: game.wolf.day, target }, now, true);
  if (canShoot(game, target)) {
    game.wolf.hunter = target;
    game.wolf.hunterQueue = [];
    game.wolf.hunterContext = 'day';
    record(game, 'hunter_reveal', { day: game.wolf.day, actor: target }, now, true);
    enter(game, 'day_hunter', now);
  } else {
    endWolfDay(game, now);
  }
}

function wolfSelfDestruct(game, actor, now) {
  const w = game.wolf;
  const phase = game.phase;
  const p = person(game, actor);
  check(game.type === 'wolf' && p?.alive && p.role === 'wolf', '只有存活的狼人可以自爆。', 403);
  check(SELF_DESTRUCT_PHASES.includes(phase), '仅可在白天阶段触发自爆。', 403);
  const seatIndex = game.players.findIndex(player => player.id === actor) + 1;
  applyDeath(game, actor, 'self_destruct', now, 'day');
  record(game, 'self_destruct', { day: w.day, actor, seatIndex }, now, true);
  let dawnHunters = [];
  if (phase.startsWith('sheriff_')) {
    const s = w.sheriff;
    s.holder = null;
    s.broken = true;
    s.election.completed = true;
    record(game, 'sheriff_elected', { target: null, reason: '狼人自爆，警徽流失' }, now, true);
    if (w.pendingDawn) {
      const before = game.deaths.length;
      for (const death of w.pendingDawn.deaths) applyDeath(game, death.id, death.cause, now, 'night');
      const newNightDeaths = game.deaths.slice(before);
      record(game, 'dawn', { day: w.day, dead: newNightDeaths.map(d => d.id) }, now, true);
      w.pendingDawn = null;
      dawnHunters = newNightDeaths.filter(d => d.cause !== 'poison' && canShoot(game, d.id)).map(d => d.id);
    }
  }
  if (!living(game).some(player => player.role === 'wolf')) {
    finish(game, 'good', '最后一名狼人自爆出局', now);
    return;
  }
  if (dawnHunters.length) {
    w.hunterQueue = dawnHunters.slice(1);
    w.hunter = dawnHunters[0];
    w.hunterContext = 'self_destruct';
    w.pendingWords = game.settings.lastWords ? [actor] : [];
    record(game, 'hunter_reveal', { day: w.day, actor: w.hunter }, now, true);
    enter(game, 'day_hunter', now);
    return;
  }
  const winner = wolfWinner(game, { enteringNight: true });
  if (winner) {
    finish(game, ...winner, now);
    return;
  }
  w.aftermath = { resume: 'self_destruct_night', words: game.settings.lastWords ? [actor] : [], enteringNight: true };
  continueAftermath(game, now);
}

function avalonTeamSize(game) {
  return AVALON_TASKS[game.players.length][game.avalon.round];
}

export function avalonThreshold(game) {
  return game.avalon.round === 3 && game.players.length >= 7 ? 2 : 1;
}

function beginNomination(game, leader, now) {
  const av = game.avalon;
  av.leader = leader;
  av.team = [];
  av.votes = {};
  av.cards = {};
  enter(game, 'nomination', now);
}

function nextLeader(game, now) {
  beginNomination(game, (game.avalon.leader + 1) % game.players.length, now);
}

function settleTeam(game, now, nominationSkipped = false) {
  const av = game.avalon;
  const votes = nominationSkipped ? {} : Object.fromEntries(game.players.map(p => [p.id, av.votes[p.id] ?? 'no']));
  const yes = Object.values(votes).filter(v => v === 'yes').length;
  const passed = !nominationSkipped && yes > game.players.length / 2;
  if (!passed) av.rejects += 1;
  record(game, 'team_vote', {
    round: av.round + 1, leader: game.players[av.leader].id,
    team: av.team.slice(), votes, yes, passed, rejected: av.rejects, nominationSkipped
  }, now, true);
  if (passed) {
    av.rejects = 0;
    enter(game, 'mission', now);
  } else if (av.rejects >= 5) {
    finish(game, 'evil', '同一任务连续五次组队被否决', now);
  } else {
    nextLeader(game, now);
  }
}

function settleMission(game, now) {
  const av = game.avalon;
  const cards = Object.fromEntries(av.team.map(id => [id, av.cards[id] ?? 'success']));
  const defaults = av.team.filter(id => !mine(av.cards, id));
  const fail = Object.values(cards).filter(card => card === 'fail').length;
  const success = av.team.length - fail;
  const passed = fail < avalonThreshold(game);
  const result = { round: av.round + 1, leader: game.players[av.leader].id, team: av.team.slice(), fail, success, passed };
  av.results.push(result);
  record(game, 'mission_result', result, now, true);
  record(game, 'mission_cards', { round: av.round + 1, cards, defaults }, now);
  enter(game, 'mission_result', now, now + RESULT_TIME);
}

function afterMission(game, now) {
  const av = game.avalon;
  if (av.results.filter(r => !r.passed).length === 3) {
    finish(game, 'evil', '三次任务失败', now);
  } else if (av.results.filter(r => r.passed).length === 3) {
    enter(game, 'assassination', now);
    record(game, 'assassination_open', {}, now, true);
  } else if (game.settings.ladyEnabled && [1, 2, 3].includes(av.round) && !av.lady.completed.includes(av.round)) {
    enter(game, 'lady_lake', now);
  } else nextQuest(game, now);
}
function nextQuest(game, now) { const av = game.avalon; av.round += 1; av.rejects = 0; nextLeader(game, now); }

export function advance(room, now) {
  const game = room.game;
  if (!game || game.phase === 'ended' || game.paused) return false;
  let changed = false;
  for (;;) {
    if (NIGHT_PHASES.includes(game.phase)) {
      if (!nightStep(game, now)) break;
    } else if (game.phase === 'identity' && (now >= game.deadline || game.confirmed.length === game.players.length)) {
      const at = Math.min(now, game.deadline);
      if (game.type === 'wolf') beginNight(game, at);
      else enter(game, 'nomination', at);
    } else if (game.phase === 'sheriff_signup' && now >= game.deadline) {
      sheriffSignupDone(game, game.deadline);
    } else if (game.phase === 'badge_transfer' && now >= game.deadline) {
      transferBadge(game, null, game.deadline, true);
    } else if (game.phase === 'last_words' && now >= game.deadline) {
      record(game, 'words_end', { actor: game.wolf.wordsActor, timeout: true }, game.deadline, true);
      continueAftermath(game, game.deadline);
    } else if (game.phase === 'lady_result' && now >= game.deadline) {
      nextQuest(game, game.deadline);
    } else if (game.phase === 'dawn' && now >= game.deadline) {
      enter(game, 'discussion', game.deadline);
    } else if (game.phase === 'day_result' && now >= game.deadline) {
      game.wolf.day += 1;
      beginNight(game, game.deadline);
    } else if (game.phase === 'mission_result' && now >= game.deadline) {
      afterMission(game, game.deadline);
    } else {
      break;
    }
    changed = true;
  }
  return changed;
}

function logForce(game, actor, operation, now, missing = []) {
  record(game, 'host_action', { actor, operation, missing }, now, true);
}

export function forceEndGame(room, actor, isDev, now, { reveal = true } = {}) {
  check(active(room), '当前没有进行中的对局。');
  const label = isDev && room.owner !== actor ? '开发者' : '房主';
  const reason = reveal ? label + '强制结束了本局游戏' : label + '中止了本局游戏（底牌保密）';
  logForce(room.game, actor, reveal ? label + '强制结束对局' : label + '保密中止对局', now);
  room.game.outcome = { winner: 'aborted', reason, ...(reveal ? {} : { secret: true }) };
  room.game.endedAt = now;
  delete room.game.paused;
  record(room.game, 'finish', room.game.outcome, now, true);
  enter(room.game, 'ended', now);
}

export function skipWolfPhase(room, actor, isDev, now, { silent = false } = {}) {
  check(active(room) && room.game.type === 'wolf', '仅可在狼人杀进行中跳过当前阶段。', 403);
  const game = room.game;
  const phase = game.phase;
  const label = isDev && room.owner !== actor ? '开发者' : '房主';
  if (!silent) logForce(game, actor, label + '跳过当前阶段', now);
  switch (phase) {
    case 'identity':
      beginNight(game, now);
      return;
    case 'night_one':
      lockWolfTargets(game, now);
      return;
    case 'night_two':
    case 'night_wait':
      lockWitches(game, now);
      return;
    case 'sheriff_signup':
      sheriffSignupDone(game, now);
      return;
    case 'sheriff_speech':
      openSheriffVote(game, false, now);
      return;
    case 'sheriff_pk_speech':
      openSheriffVote(game, true, now);
      return;
    case 'sheriff_vote':
    case 'sheriff_pk_vote':
      settleSheriffVote(game, now);
      return;
    case 'badge_transfer':
      transferBadge(game, null, now, true);
      return;
    case 'last_words':
      record(game, 'words_end', { actor: game.wolf.wordsActor, timeout: false, skipped: true }, now, true);
      continueAftermath(game, now);
      return;
    case 'dawn':
      enter(game, 'discussion', now);
      return;
    case 'discussion':
      openBallot(game, false, now);
      return;
    case 'pk_discussion':
      openBallot(game, true, now);
      return;
    case 'day_vote':
    case 'pk_vote':
      settleDayVote(game, now);
      return;
    case 'day_hunter':
      record(game, 'day_shot', { actor: game.wolf.hunter, target: null, skipped: true }, now, true);
      finishHunterChain(game, now);
      return;
    case 'day_result':
      game.wolf.day += 1;
      beginNight(game, now);
      return;
    default:
      throw new GameError('当前阶段无法跳过。');
  }
}

export function skipAnyPhase(room, actor, isDev, now) {
  check(active(room), '当前没有进行中的对局。');
  if (room.game.type === 'wolf') {
    skipWolfPhase(room, actor, isDev, now);
    return;
  }
  const game = room.game;
  const phase = game.phase;
  const label = isDev && room.owner !== actor ? '开发者' : '房主';
  logForce(game, actor, label + '推进当前阶段', now);
  switch (phase) {
    case 'identity':
      enter(game, 'nomination', now);
      return;
    case 'nomination':
      settleTeam(game, now, true);
      return;
    case 'team_vote':
      settleTeam(game, now, false);
      return;
    case 'mission':
      settleMission(game, now);
      return;
    case 'mission_result':
      afterMission(game, now);
      return;
    case 'lady_lake':
      game.avalon.lady.completed.push(game.avalon.round);
      nextQuest(game, now);
      return;
    case 'lady_result':
      nextQuest(game, now);
      return;
    case 'assassination':
      finish(game, 'good', label + '跳过刺杀，好人获胜', now);
      return;
    default:
      throw new GameError('当前阶段无法推进。');
  }
}

// Move pending deadlines together so phase cut-offs stay aligned with the night clock.
export function shiftDeadlines(game, delta) {
  if (game.deadline != null) game.deadline += delta;
  const night = game.wolf?.night;
  if (!night) return;
  night.end += delta;
  night.bounds = night.bounds.map(bound => bound + delta);
  if (night.noticeUntil != null) night.noticeUntil += delta;
}

function rememberPause(game, now) {
  game.paused = {
    at: now,
    remaining: game.deadline == null ? null : Math.max(0, game.deadline - now),
    nightEndRemaining: game.wolf?.night ? Math.max(0, game.wolf.night.end - now) : null
  };
}

function resumeClock(game, now) {
  const paused = game.paused;
  shiftDeadlines(game, Math.max(0, now - paused.at));
  // Older snapshots stored paused extensions in the remaining durations only.
  if (game.wolf?.night && paused.nightEndRemaining != null) {
    const night = game.wolf.night;
    const correction = now + paused.nightEndRemaining - night.end;
    night.bounds = night.bounds.map(bound => bound + correction);
    night.end += correction;
  }
  if (paused.remaining != null) game.deadline = now + paused.remaining;
  delete game.paused;
}

export function rebasePausedClock(game, now) {
  resumeClock(game, now);
  rememberPause(game, now);
}

export function pauseToggle(room, actor, now) {
  check(active(room), '当前没有进行中的对局。');
  const game = room.game;
  if (game.paused) resumeClock(game, now);
  else rememberPause(game, now);
  logForce(game, actor, game.paused ? '暂停对局计时' : '恢复对局计时', now);
  return Boolean(game.paused);
}

export function extendDeadline(room, actor, seconds, now) {
  check(active(room), '当前没有进行中的对局。');
  const game = room.game;
  check(game.deadline != null, '当前阶段没有倒计时。');
  const addMs = Math.max(10, Math.min(600, Number(seconds) || 60)) * 1000;
  if (game.paused) {
    resumeClock(game, now);
    shiftDeadlines(game, addMs);
    rememberPause(game, now);
  } else shiftDeadlines(game, addMs);
  logForce(game, actor, '当前阶段延长 ' + Math.round(addMs / 1000) + ' 秒', now);
}

// Life corrections must also update the electorate of a vote already underway.
function reconcileSeats(g, now) {
  const w = g.wolf, phase = g.phase;
  const ids = living(g).map(p => p.id);
  const election = phase.startsWith('sheriff_');
  if (election || ['day_vote', 'pk_vote', 'pk_discussion'].includes(phase)) {
    const b = election ? w.sheriff.election : w.ballot;
    const pk = phase.includes('pk');
    b.candidates = !election && !pk ? ids.slice() : b.candidates.filter(id => ids.includes(id));
    if (election && !pk && phase !== 'sheriff_signup' && b.candidates.length < 2) {
      completeSheriff(g, b.candidates[0] ?? null, now);
      return;
    }
    if (phase.endsWith('vote')) {
      // Sheriff PK keeps the original off-badge electorate.
      const excluded = election ? Object.keys(b.signups).filter(id => b.signups[id]) : pk ? b.candidates : [];
      b.voters = ids.filter(id => !excluded.includes(id));
      for (const [id, target] of Object.entries(b.votes)) {
        if (!b.voters.includes(id) || (target && !b.candidates.includes(target))) delete b.votes[id];
      }
      if (b.voters.every(id => mine(b.votes, id))) {
        if (election) settleSheriffVote(g, now);
        else settleDayVote(g, now);
      }
    } else if (phase === 'sheriff_signup' && ids.every(id => mine(b.signups, id))) sheriffSignupDone(g, now);
  }
  if (w.aftermath) w.aftermath.words = w.aftermath.words.filter(id => !person(g, id)?.alive);
  if (phase === 'last_words' && person(g, w.wordsActor)?.alive) continueAftermath(g, now);
  if (phase === 'badge_transfer' && person(g, w.sheriff.holder)?.alive) continueAftermath(g, now);
}

export function devAdjust(room, actor, op, data, now) {
  check(active(room), '当前没有进行中的对局。');
  const game = room.game;
  const target = data?.target;
  if (op === 'setNightAutoAdvance') {
    check(game.type === 'wolf' && typeof data.enabled === 'boolean', '请选择有效的狼人杀夜间推进设置。', 400);
    game.settings.nightAutoAdvance = data.enabled;
    return;
  }
  if (op === 'toggleAlive') {
    check(game.type === 'wolf', '仅狼人杀使用出局状态。', 400);
    const p = person(game, target);
    check(p, '请选择有效的玩家。', 400);
    const killed = p.alive;
    if (killed) {
      const night = game.wolf.night;
      if (night && (mine(night.actions, target) || mine(night.ready, target) || mine(night.drafts, target))) {
        const action = night.actions[target];
        if (action?.kind === 'save' || action?.kind === 'poison') game.wolf.potions[target][action.kind] = true;
        if (action?.kind !== 'inspect') delete night.actions[target];
        delete night.ready[target];
        delete night.drafts[target];
      }
      applyDeath(game, target, 'exile', now, NIGHT_PHASES.includes(game.phase) ? 'night' : 'day');
      logForce(game, actor, '将「' + p.name + '」标记为出局', now);
    } else {
      check(!game.takeoverUsers?.includes(target), '该玩家已开启上帝视角查看全员底牌，本局不可复活回场。', 403);
      p.alive = true;
      const w = game.wolf;
      w.hunterQueue = (w.hunterQueue ?? []).filter(id => id !== target);
      w.pendingWords = (w.pendingWords ?? []).filter(id => id !== target);
      if (w.exiled === target) w.exiled = null;
      for (let i = game.deaths.length - 1; i >= 0; i--) {
        if (game.deaths[i].id === target) { game.deaths.splice(i, 1); break; }
      }
      logForce(game, actor, '将「' + p.name + '」复活回场', now);
      if (game.phase === 'day_hunter' && w.hunter === target && w.hunterContext !== 'takeover') finishHunterChain(game, now);
    }
    reconcileSeats(game, now);
    if (game.phase !== 'ended') {
      const winner = wolfWinner(game);
      if (winner) { finish(game, ...winner, now); return; }
      if (killed) interruptForBadge(game, now);
    }
    return;
  }
  if (op === 'resetAction') {
    const p = person(game, target);
    check(p, '请选择有效的玩家。', 400);
    let submissions;
    const w = game.wolf;
    const av = game.avalon;
    if (NIGHT_PHASES.includes(game.phase)) {
      check(nightActors(game).some(player => player.id === target), '所选玩家没有本阶段行动。');
      submissions = w.night.actions;
      const action = submissions[target];
      check(action?.kind !== 'inspect', '查验结果已展示，无法撤销本次查验。');
      if (action?.kind === 'save' || action?.kind === 'poison') w.potions[target][action.kind] = true;
      delete w.night.ready[target];
    } else if (['sheriff_vote', 'sheriff_pk_vote'].includes(game.phase)) submissions = w.sheriff.election.votes;
    else if (['day_vote', 'pk_vote'].includes(game.phase)) submissions = w.ballot.votes;
    else if (game.phase === 'team_vote') submissions = av.votes;
    else if (game.phase === 'mission') submissions = av.cards;
    check(submissions && mine(submissions, target), '该玩家当前阶段尚未提交或锁定操作。');
    delete submissions[target];
    if (NIGHT_PHASES.includes(game.phase)) {
      record(game, 'host_action', { actor, operation: '重置「' + p.name + '」的夜间行动', missing: [] }, now);
    } else logForce(game, actor, '重置「' + p.name + '」本阶段操作状态', now);
    return;
  }
  if (op === 'grantPotion') {
    check(game.type === 'wolf', '仅狼人杀支持药剂调整。', 400);
    const p = person(game, target);
    check(p && p.role === 'witch', '目标玩家不是女巫。', 400);
    const kind = data?.kind === 'poison' ? 'poison' : 'save';
    (game.wolf.potions[target] ??= { save: false, poison: false })[kind] = true;
    if (p.withheldPotions) {
      for (const dayMap of Object.values(p.withheldPotions)) delete dayMap[kind];
    }
    record(game, 'host_action', { actor, operation: '为女巫「' + p.name + '」补发' + (kind === 'save' ? '解药' : '毒药'), missing: [] }, now);
    return;
  }
  if (op === 'setSheriff') {
    check(game.type === 'wolf' && game.settings.sheriffEnabled, '本局未启用警长机制。', 400);
    check(target === null || person(game, target)?.alive, '请选择存活玩家接任警长。', 400);
    if (game.phase === 'badge_transfer') {
      transferBadge(game, target, now, true);
      return;
    }
    game.wolf.sheriff.flow = [];
    if (game.phase.startsWith('sheriff_')) {
      completeSheriff(game, target, now);
      return;
    }
    if (target) {
      const p = person(game, target);
      game.wolf.sheriff.holder = target;
      game.wolf.sheriff.broken = false;
      game.wolf.sheriff.election.completed = true;
      logForce(game, actor, '指定「' + p.name + '」为警长', now);
    } else {
      game.wolf.sheriff.holder = null;
      game.wolf.sheriff.broken = true;
      game.wolf.sheriff.election.completed = true;
      logForce(game, actor, '收回并撕毁警徽', now);
    }
    return;
  }
  if (op === 'setHunter') {
    check(game.type === 'wolf', '仅狼人杀支持猎人开枪调整。', 400);
    check(!NIGHT_PHASES.includes(game.phase), '猎人不在夜间开枪，请在天亮后触发。');
    check(game.phase !== 'day_hunter', '当前已在猎人开枪阶段。');
    const p = person(game, target);
    check(p && p.role === 'hunter', '目标玩家不是猎人。', 400);
    p.gunBlocked = false;
    const w = game.wolf;
    w.interrupted = {
      phase: game.phase,
      remaining: game.deadline == null ? null : Math.max(0, game.deadline - now),
      nightEnd: w.night ? Math.max(0, w.night.end - now) : null
    };
    w.hunter = target;
    w.hunterQueue = [];
    w.hunterContext = 'takeover';
    record(game, 'hunter_reveal', { day: w.day, actor: target }, now, true);
    enter(game, 'day_hunter', now);
    logForce(game, actor, '临时开启猎人「' + p.name + '」开枪阶段', now);
    return;
  }
  if (op === 'avalonRepeatBallot' || op === 'avalonSetLeader') {
    check(game.type === 'avalon' && data.confirm === true, '请确认本次阿瓦隆纠错操作。', 400);
    const av = game.avalon;
    if (op === 'avalonSetLeader') {
      check(['nomination', 'team_vote'].includes(game.phase), '仅提名或组队投票时可以指定队长。');
      const index = game.players.findIndex(p => p.id === target);
      check(index >= 0, '请选择本局的一名玩家。', 400);
      beginNomination(game, index, now);
      logForce(game, actor, '指定「' + game.players[index].name + '」重新组队', now);
    } else {
      check(['team_vote', 'mission'].includes(game.phase), '只能在组队投票或任务出牌结算前重开。');
      const vote = game.phase === 'team_vote';
      if (vote) av.votes = {};
      else av.cards = {};
      enter(game, game.phase, now);
      logForce(game, actor, vote ? '全桌重新投组队票' : '原队员重新出任务牌', now);
    }
    return;
  }
  if (op === 'avalonNextLeader') {
    check(game.type === 'avalon', '仅阿瓦隆支持队长顺延。', 400);
    check(['nomination', 'team_vote'].includes(game.phase), '请在提名或组队表决阶段顺延队长。');
    nextLeader(game, now);
    logForce(game, actor, '顺延下一任队长', now);
    return;
  }
  if (op === 'avalonRejects') {
    check(game.type === 'avalon', '仅阿瓦隆支持否决次数调整。', 400);
    const delta = data?.delta === -1 ? -1 : 1;
    game.avalon.rejects = Math.max(0, Math.min(4, game.avalon.rejects + delta));
    logForce(game, actor, '将当前否决次数调整为 ' + game.avalon.rejects + ' / 5', now);
    return;
  }
  if (op === 'avalonSetLady') {
    check(game.type === 'avalon' && game.settings.ladyEnabled && game.avalon.lady, '本局未启用湖中仙女。', 400);
    const p = person(game, target);
    check(p, '请选择有效玩家。', 400);
    game.avalon.lady.holder = target;
    logForce(game, actor, '将湖中仙女标记交给「' + p.name + '」', now);
    return;
  }
  if (op === 'avalonFlipResult') {
    check(game.type === 'avalon' && game.avalon.results.length > 0, '暂无可修正的任务结果。', 400);
    check(game.phase === 'mission_result', '请先回退到任务结果阶段再改判。');
    const last = game.avalon.results.at(-1);
    last.passed = !last.passed;
    const published = game.events.findLast(e => e.kind === 'mission_result' && e.round === last.round);
    if (published) published.passed = last.passed;
    logForce(game, actor, '将第 ' + last.round + ' 轮任务结果改判为' + (last.passed ? '成功' : '失败'), now);
    return;
  }
  throw new GameError('未知的微调操作。', 400);
}

// These choices are projected only to the developer who confirmed takeover.
// The server rebuilds the same menu on submission before applying any change.
export function takeoverChoices(game, p) {
  const phase = game.phase, w = game.wolf, id = p.id;
  const live = living(game).map(player => player.id);
  const choices = [];
  function add(key, label, action, args = {}, targets) {
    choices.push({ key, label, action, args, ...(targets ? { targets } : {}) });
  }
  if (p.alive || !game.takeoverUsers?.includes(id)) {
    add(p.alive ? 'out' : 'revive', p.alive ? '标记为出局' : '复活回场', 'life');
  }
  if (p.role === 'witch') {
    for (const [kind, name] of [['save', '解药'], ['poison', '毒药']]) {
      const held = Boolean(w.potions[id]?.[kind]);
      const thisNight = phase === 'identity' || (NIGHT_PHASES.includes(phase) && !w.night.actions[id] && phase !== 'night_wait');
      const day = w.day + (thisNight ? 0 : 1);
      const withheld = Boolean(p.withheldPotions?.[day]?.[kind]);
      if (held) add((withheld ? 'release-' : 'withhold-') + kind,
        (withheld ? '恢复发放' : '不发') + name + '（第' + day + '夜）', 'withhold', { kind, day, withheld: !withheld });
      add((held ? 'remove-' : 'grant-') + kind, (held ? '收回' : '补发') + name, 'potion', { kind, held: !held });
    }
  }
  if (p.role === 'hunter') {
    add(p.gunBlocked ? 'restore' : 'disarm', p.gunBlocked ? '归还开枪权' : '没收开枪权', 'gun');
    if (!p.gunBlocked && phase !== 'day_hunter' && !NIGHT_PHASES.includes(phase)) add('trigger', '立即让猎人开枪', 'trigger');
  }
  if (phase === 'identity' && !game.confirmed.includes(id)) add('confirm', '代为确认身份', 'identityConfirm');
  if (nightActors(game).some(actor => actor.id === id)) {
    const action = w.night.actions[id];
    if (action) {
      if (action.kind !== 'inspect') add('reset', '撤回本阶段行动', 'reset');
      if (game.settings.nightAutoAdvance !== false && !w.night.ready[id]) add('ready', '确认夜间行动完成', 'nightReady');
    } else {
      if (p.role === 'witch') {
        if (witchCanSave(game, p)) add('save', '用解药救人', 'nightSubmit', { choice: 'save' });
        if (potionAvailable(game, p, 'poison')) add('poison', '使用毒药', 'nightSubmit', { choice: 'poison' }, live);
      } else {
        const labels = { wolf: '锁定狼刀', guard: '守护玩家', seer: '查验阵营' };
        const targets = live.filter(target => p.role !== 'guard' || target !== w.previousGuard[id]);
        if (p.role === 'wolf') add('draft', '暂选狼刀目标', 'wolfDraft', {}, live);
        add('target', labels[p.role], 'nightSubmit', { choice: 'target' }, targets);
      }
      add('pass', p.role === 'witch' ? '今晚不用药' : '放弃本次夜间行动', 'nightSubmit', { choice: 'pass' });
    }
  }
  if (p.role === 'wolf' && p.alive && SELF_DESTRUCT_PHASES.includes(phase)) add('destruct', '让狼人自爆', 'wolfSelfDestruct', { confirm: true });
  if (phase === 'day_hunter' && w.hunter === id && !p.gunBlocked) {
    add('shoot', '选择开枪目标', 'dayShot', {}, live.filter(target => target !== id));
    add('holster', '放弃这次开枪', 'dayShot', { target: null });
  }
  const e = w.sheriff.election;
  if (phase === 'sheriff_signup' && p.alive) {
    add('run', '报名上警', 'sheriffSignup', { run: true });
    add('decline', '不上警', 'sheriffSignup', { run: false });
  }
  if (phase === 'sheriff_speech' && e.candidates.includes(id)) add('withdraw', '退水', 'sheriffSignup', { run: false });
  const sheriffVote = ['sheriff_vote', 'sheriff_pk_vote'].includes(phase);
  if (sheriffVote || ['day_vote', 'pk_vote'].includes(phase)) {
    const ballot = sheriffVote ? e : w.ballot;
    if (p.alive && ballot.voters.includes(id)) {
      if (mine(ballot.votes, id)) add('reset', '撤回选票', 'reset');
      else {
        add('vote', sheriffVote ? '投警长票' : '投放逐票', sheriffVote ? 'sheriffVote' : 'dayVote', {}, ballot.candidates);
        add('abstain', '弃票', sheriffVote ? 'sheriffVote' : 'dayVote', { target: null });
      }
    }
  }
  if (w.sheriff.holder === id && p.alive && !NIGHT_PHASES.includes(phase)) {
    add('flow', '公布警徽流', 'sheriffFlow', {}, live.filter(target => target !== id));
    add('clear-flow', '清空警徽流', 'sheriffFlow', { targets: [] });
  }
  if (phase === 'badge_transfer' && w.sheriff.holder === id) {
    add('badge', '移交警徽', 'sheriffBadge', { confirm: true }, live);
    add('break', '撕毁警徽', 'sheriffBadge', { confirm: true, target: null });
  }
  if (phase === 'last_words' && w.wordsActor === id) add('words', '结束遗言', 'finishWords');
  return choices;
}

export function takeoverPlayer(room, actor, data, now) {
  const g = room.game, w = g.wolf, p = person(g, data.player);
  check(p, '这个座位已变更。', 400);
  const choice = takeoverChoices(g, p).find(item => item.key === data.key);
  check(choice, '玩家状态已更新，请重新选择操作。');
  const args = { ...choice.args };
  if (choice.targets) {
    check(choice.targets.includes(data.target), '请选择本次行动的有效目标。', 400);
    if (choice.action === 'sheriffFlow') args.targets = [data.target, ...(data.second ? [data.second] : [])];
    else args.target = data.target;
  }
  if (choice.action === 'life') {
    devAdjust(room, actor, 'toggleAlive', { target: p.id }, now);
    return;
  }
  if (choice.action === 'reset') {
    devAdjust(room, actor, 'resetAction', { target: p.id }, now);
    return;
  }
  if (choice.action === 'potion') {
    (w.potions[p.id] ??= { save: false, poison: false })[args.kind] = args.held;
    if (p.withheldPotions) {
      for (const dayMap of Object.values(p.withheldPotions)) delete dayMap[args.kind];
    }
    if (g.phase === 'night_two' && w.night) w.night.canAdvanceEarly = false;
  } else if (choice.action === 'withhold') {
    p.withheldPotions ??= {};
    (p.withheldPotions[args.day] ??= {})[args.kind] = args.withheld;
    if (g.phase === 'night_two' && w.night && args.withheld) w.night.canAdvanceEarly = false;
  } else if (choice.action === 'gun') {
    p.gunBlocked = !p.gunBlocked;
    if (p.gunBlocked) {
      w.hunterQueue = (w.hunterQueue ?? []).filter(id => id !== p.id);
      if (g.phase === 'day_hunter' && w.hunter === p.id) finishHunterChain(g, now);
    }
  } else if (choice.action === 'trigger') {
    check(!NIGHT_PHASES.includes(g.phase), '猎人不在夜间开枪，请在天亮后触发。');
    // Resume the interrupted phase after the last shot, including its remaining clock.
    w.interrupted = { phase: g.phase, remaining: g.deadline == null ? null : Math.max(0, g.deadline - now),
      nightEnd: w.night ? Math.max(0, w.night.end - now) : null };
    w.hunter = p.id;
    w.hunterQueue = [];
    w.hunterContext = 'takeover';
    record(g, 'hunter_reveal', { day: w.day, actor: p.id }, now, true);
    enter(g, 'day_hunter', now);
  } else {
    play(room, p.id, choice.action, args, now);
  }
  record(g, 'host_action', { actor, operation: '为「' + p.name + '」执行：' + choice.label, missing: [] }, now);
}

export function jumpWolfTime(room, actor, destination, now) {
  const g = room.game;
  const inNightOrIntro = () => NIGHT_PHASES.includes(g.phase) || g.phase === 'identity';
  const inSheriff = () => g.phase.startsWith('sheriff_');
  const toDawn = destination === 'dawn';
  const startedInSheriff = inSheriff();
  check(toDawn ? (inNightOrIntro() || startedInSheriff) : destination === 'night' && !NIGHT_PHASES.includes(g.phase), '当前阶段不能这样切换。');
  logForce(g, actor, toDawn ? (startedInSheriff ? '开发者跳过警长竞选并天亮' : '开发者直接切换至天亮') : '开发者直接切换至入夜', now);
  // Resolve the existing ballots, potions and deaths through their normal transitions.
  // Jumping to dawn from night stops at sheriff_signup on Day 1 if sheriff election is enabled.
  while (active(room) && (toDawn ? (startedInSheriff ? inSheriff() : inNightOrIntro()) : g.phase !== 'night_one')) {
    skipWolfPhase(room, actor, true, now, { silent: true });
  }
}

export function transferOwner(room, target, now, reason) {
  if (room.owner === target) return;
  const previous = room.owner;
  room.owner = target;
  (room.ownerChanges ??= []).push({ previous, target, at: now, reason });
  if (room.ownerChanges.length > 50) room.ownerChanges.shift();
  if (!room.game) clearReady(room);
  if (active(room)) record(room.game, 'owner_change', { previous, target, reason }, now, true);
}

export function play(room, actor, action, data, now, { isDev = false } = {}) {
  check(active(room), '当前没有进行中的对局。');
  const game = room.game;
  const p = person(game, actor);
  if (action === 'forceEnd') {
    check((room.owner === actor || isDev) && data.confirm === true, '需要房主或开发者二次确认强制结束。', 403);
    forceEndGame(room, actor, isDev, now);
    return;
  }
  if (action === 'skipPhase') {
    check((room.owner === actor || isDev) && data.confirm === true, '需要房主或开发者二次确认跳过阶段。', 403);
    skipWolfPhase(room, actor, isDev, now);
    return;
  }
  check(p, '你没有本局的席位。', 403);
  const isOwner = room.owner === actor || isDev;
  const phase = game.phase;
  const { target } = data;
  if (typeof action === 'string' && action.startsWith('sheriff')) { check(game.type === 'wolf', '仅狼人杀有警长。', 403); sheriffAction(room, actor, action, data, now, isDev); return; }
  if (action === 'finishWords') { check(phase === 'last_words' && game.wolf.wordsActor === actor, '当前不是你的遗言时间。', 403); record(game, 'words_end', { actor, timeout: false }, now, true); continueAftermath(game, now); return; }
  if (action === 'identityConfirm') {
    check(phase === 'identity', '已进入游戏流程。');
    if (!game.confirmed.includes(actor)) game.confirmed.push(actor);
    return;
  }
  if (action === 'forcePhase') {
    check(isOwner && data.confirm === true, '此操作需要房主二次确认。', 403);
    if (['sheriff_vote', 'sheriff_pk_vote'].includes(phase)) {
      logForce(game, actor, '结束警长投票，未投按弃权', now, game.wolf.sheriff.election.voters.filter(id => !mine(game.wolf.sheriff.election.votes, id))); settleSheriffVote(game, now);
    } else if (phase === 'badge_transfer') { logForce(game, actor, '等待结束，撕毁警徽', now); transferBadge(game, null, now, true);
    } else if (phase === 'last_words') { logForce(game, actor, '结束遗言', now, [game.wolf.wordsActor]); continueAftermath(game, now);
    } else if (phase === 'lady_lake') {
      logForce(game, actor, '跳过湖中仙女查验', now, [game.avalon.lady.holder]); game.avalon.lady.completed.push(game.avalon.round); nextQuest(game, now);
    } else if (phase === 'lady_result') { logForce(game, actor, '结束仙女结果查看', now); nextQuest(game, now);
    } else if (phase === 'day_vote' || phase === 'pk_vote') {
      const ballot = game.wolf.ballot;
      logForce(game, actor, '跳过当前放逐投票', now, ballot.voters.filter(id => !mine(ballot.votes, id)));
      settleDayVote(game, now);
    } else if (phase === 'nomination') {
      logForce(game, actor, '跳过本次提名', now, [game.players[game.avalon.leader].id]);
      settleTeam(game, now, true);
    } else if (phase === 'team_vote') {
      logForce(game, actor, '结束组队投票', now, game.players.filter(p => !mine(game.avalon.votes, p.id)).map(p => p.id));
      settleTeam(game, now);
    } else if (phase === 'mission') {
      logForce(game, actor, '结束任务等待', now, game.avalon.team.filter(id => !mine(game.avalon.cards, id)));
      settleMission(game, now);
    } else if (phase === 'assassination') {
      logForce(game, actor, '放弃刺杀', now);
      finish(game, 'good', '房主确认放弃刺杀', now);
    } else {
      throw new GameError('这个阶段不能强制结束。');
    }
    return;
  }
  switch (action) {
    case 'wolfDraft': {
      check(phase === 'night_one' && p.alive && p.role === 'wolf', '当前没有狼队刀票权限。', 403);
      const night = game.wolf.night;
      check(!mine(night.actions, actor), '你的刀票已锁定。');
      check(target === null || (typeof target === 'string' && person(game, target)?.alive), '请选择一名存活玩家。');
      night.drafts[actor] = target;
      return;
    }
    case 'nightSubmit':
      check(game.type === 'wolf' && NIGHT_PHASES.includes(phase), '当前不在狼人杀夜间阶段。', 403);
      nightSubmit(game, p, data, now);
      return;
    case 'nightReady':
      check(nightActors(game).some(player => player.id === actor) && mine(game.wolf.night.actions, actor),
        '先提交或主动放弃本阶段行动。');
      check(game.settings.nightAutoAdvance !== false, '本局夜间按完整倒计时推进。');
      game.wolf.night.ready[actor] = true;
      return;
    case 'wolfSelfDestruct':
      check(data.confirm === true, '自爆需要二次确认。', 400);
      wolfSelfDestruct(game, actor, now);
      return;
    case 'openDayVote':
      check(isOwner && ['discussion', 'pk_discussion'].includes(phase), '当前无法开始投票。', 403);
      openBallot(game, phase === 'pk_discussion', now);
      return;
    case 'dayVote': {
      check(['day_vote', 'pk_vote'].includes(phase), '当前不在放逐投票阶段。');
      const ballot = game.wolf.ballot;
      check(ballot.voters.includes(actor), '你没有本轮投票权限。', 403);
      check(!mine(ballot.votes, actor), '你已锁定本轮选票。');
      check(target === null || ballot.candidates.includes(target), '该玩家不在候选名单。', 400);
      ballot.votes[actor] = target;
      if (ballot.voters.every(id => mine(ballot.votes, id))) settleDayVote(game, now);
      return;
    }
    case 'dayShot':
      check(phase === 'day_hunter' && game.wolf.hunter === actor && canShoot(game, actor), '你没有当前的开枪权限。', 403);
      check(target === null || (target !== actor && person(game, target)?.alive), '请选择其他仍存活的玩家。');
      if (target) {
        applyDeath(game, target, 'shot', now, 'day');
        if (canShoot(game, target)) {
          (game.wolf.hunterQueue ??= []).push(target);
        }
      }
      record(game, 'day_shot', { actor, target }, now, true);
      finishHunterChain(game, now);
      return;
    case 'ladyInspect': {
      const av = game.avalon;
      check(phase === 'lady_lake' && game.settings.ladyEnabled && av.lady.holder === actor, '只有当前仙女持有者可以查验。', 403);
      check(data.confirm === true && target !== actor && person(game, target) && !av.lady.used.includes(target), '不能查验自己或曾用过仙女的玩家。', 400);
      const result = { round: av.round + 1, actor, target, camp: ROLES[person(game, target).role].side };
      av.lady.history.push(result); av.lady.used.push(actor); av.lady.holder = target; av.lady.lastActor = actor; av.lady.completed.push(av.round);
      record(game, 'lady_inspect', { round: av.round + 1, actor, target }, now, true); record(game, 'lady_result', result, now);
      enter(game, 'lady_result', now, now + 20_000); return;
    }
    case 'ladyContinue':
      check(phase === 'lady_result' && game.avalon.lady.lastActor === actor, '当前不是你查看仙女结果。', 403); nextQuest(game, now); return;
    case 'nominate': {
      check(phase === 'nomination' && game.players[game.avalon.leader].id === actor, '只有当前队长可以提名。', 403);
      const { team } = data;
      check(Array.isArray(team) && team.length === avalonTeamSize(game) && new Set(team).size === team.length
        && team.every(id => person(game, id)), '请选择准确人数的不同队员。', 400);
      game.avalon.team = game.players.filter(player => team.includes(player.id)).map(player => player.id);
      game.avalon.votes = {};
      game.avalon.cards = {};
      enter(game, 'team_vote', now);
      return;
    }
    case 'teamVote':
      check(phase === 'team_vote', '当前不在组队投票阶段。');
      check(!mine(game.avalon.votes, actor), '你的组队选票已锁定。');
      check(['yes', 'no'].includes(data.choice), '请选择同意或反对。', 400);
      game.avalon.votes[actor] = data.choice;
      if (game.players.every(player => mine(game.avalon.votes, player.id))) settleTeam(game, now);
      return;
    case 'missionCard':
      check(phase === 'mission' && game.avalon.team.includes(actor), '只有本轮任务队员可以出牌。', 403);
      check(!mine(game.avalon.cards, actor), '你的任务牌已锁定。');
      check(data.choice === 'success' || (evil(p) && data.choice === 'fail'), '该身份不能提交此任务牌。', 403);
      game.avalon.cards[actor] = data.choice;
      if (game.avalon.team.every(id => mine(game.avalon.cards, id))) settleMission(game, now);
      return;
    case 'assassinate': {
      check(phase === 'assassination' && p.role === 'assassin', '只有刺客可以提交目标。', 403);
      check(data.confirm === true && target !== actor && person(game, target), '请确认一名其他玩家。', 400);
      const hit = person(game, target).role === 'merlin';
      record(game, 'assassination', { actor, target, hit }, now, true);
      finish(game, hit ? 'evil' : 'good', hit ? '刺客命中梅林' : '刺客未命中梅林', now);
      return;
    }
    default: throw new GameError('未知操作。', 400);
  }
}

export function wolfChatAllowed(room, id) {
  if (room.chatMuted) return false;
  const game = room.game;
  const p = game && person(game, id);
  return Boolean(p?.alive && p.role === 'wolf' && NIGHT_PHASES.includes(game.phase));
}

export function buildArchive(room, now, abortedBy = null) {
  const game = room.game;
  const aborted = Boolean(abortedBy);
  const secret = aborted || Boolean(game.outcome?.secret);
  const events = aborted ? [
    ...game.events.filter(e => e.visible),
    { kind: 'host_action', actor: abortedBy, operation: '重置房间并中止对局', missing: [], at: now, visible: true }
  ] : secret ? game.events.filter(e => e.visible) : game.events;
  return {
    id: game.id, room: room.id, type: game.type, number: room.number, startedAt: game.startedAt,
    endedAt: aborted ? now : game.endedAt, outcome: aborted ? { winner: 'aborted', reason: '房主重置了房间' } : game.outcome,
    settings: game.settings, events,
    players: secret ? game.players.map(p => ({ id: p.id, name: p.name, avatar: p.avatar ?? 'moon' })) : game.players.map(p => ({
      id: p.id, name: p.name, avatar: p.avatar ?? 'moon', role: p.role, intel: initialIntel(game, p)
    })),
    deaths: secret ? [] : game.deaths
  };
}

export function roomStatus(room) {
  if (room.game) return room.game.phase === 'ended' ? 'ended' : 'playing';
  if (!room.seats.length) return 'idle';
  return allReady(room) ? 'ready' : 'waiting';
}

export function viewGame(room, actor, chat) {
  const g = room.game;
  const p = person(g, actor);
  const phase = g.phase;
  const ended = phase === 'ended';
  const revealRoles = ended && !g.outcome?.secret;
  const view = {
    id: g.id, type: g.type, phase, turn: g.turn, phaseAt: g.phaseAt, deadline: g.deadline,
    paused: Boolean(g.paused),
    players: g.players.map(player => {
      const d = g.deaths.find(item => item.id === player.id);
      const exit = player.alive ? null : d?.cause === 'self_destruct' ? 'self_destruct' : d?.period === 'night' ? 'night' : d?.cause === 'exile' ? 'exile' : d?.cause === 'shot' ? 'shot' : 'night';
      return {
        id: player.id, name: player.name, avatar: player.avatar ?? 'moon', alive: player.alive, exit,
        ...(revealRoles ? { role: player.role } : {})
      };
    }),
    settings: { sheriffEnabled: Boolean(g.settings.sheriffEnabled), lastWords: Boolean(g.settings.lastWords), ladyEnabled: Boolean(g.settings.ladyEnabled) },
    me: p ? { role: p.role, intel: initialIntel(g, p), alive: p.alive, confirmed: g.confirmed.includes(actor) } : { role: null, intel: null, alive: false, confirmed: true },
    recent: g.events.filter(e => e.visible).slice(-14), outcome: g.outcome
  };
  if (g.type === 'wolf') {
    const w = g.wolf;
    view.day = w.day;
    view.sheriff = w.sheriff ? { enabled: Boolean(g.settings.sheriffEnabled), holder: w.sheriff.holder, flow: w.sheriff.flow, broken: w.sheriff.broken } : null;
    view.me.canSelfDestruct = Boolean(p?.alive && p.role === 'wolf' && SELF_DESTRUCT_PHASES.includes(phase));
    if (phase.startsWith('sheriff_')) {
      const e = w.sheriff.election;
      view.election = { candidates: e.candidates, signupCount: Object.keys(e.signups).length, signups: e.signups, eligible: e.voters.includes(actor), submitted: mine(e.votes, actor), count: Object.keys(e.votes).length, total: e.voters.length };
      if (mine(e.votes, actor)) view.election.mine = e.votes[actor];
    }
    if (phase === 'last_words') view.wordsActor = w.wordsActor;
    if (phase === 'badge_transfer') view.badgeActor = w.sheriff.holder;
    if (p) {
      view.me.checks = w.checks[actor] ?? [];
      if (p.role === 'witch') view.me.potions = {
        save: potionAvailable(g, p, 'save'), poison: potionAvailable(g, p, 'poison')
      };
      if (p.role === 'guard' && phase === 'night_one') view.me.previousGuard = w.previousGuard[actor] ?? null;
    }
    if (w.night && NIGHT_PHASES.includes(phase)) {
      view.night = { end: w.night.end, seconds: g.settings.nightSeconds, autoAdvance: g.settings.nightAutoAdvance !== false };
      view.me.canAct = p ? nightActors(g).some(player => player.id === actor) : false;
      view.me.action = p ? (w.night.actions[actor] ?? null) : null;
      view.me.nightReady = p ? Boolean(w.night.ready[actor]) : false;
      if (phase === 'night_two' && p?.alive && p.role === 'witch') {
        view.me.bite = w.night.bite;
        view.me.canSave = Boolean(witchCanSave(g, p));
      }
      if (p?.alive && p.role === 'wolf' && NIGHT_PHASES.includes(phase)) {
        if (!room.chatMuted) view.me.chat = chat;
        view.me.wolves = living(g).filter(player => player.role === 'wolf').map(player => ({
          id: player.id, draft: w.night.drafts[player.id] ?? null,
          locked: mine(w.night.actions, player.id), target: w.night.actions[player.id]?.target ?? null
        }));
      }
    }
    if (phase === 'pk_discussion' || phase === 'pk_vote' || phase === 'day_vote') {
      view.ballot = {
        candidates: w.ballot.candidates, eligible: w.ballot.voters.includes(actor),
        submitted: mine(w.ballot.votes, actor), count: Object.keys(w.ballot.votes).length, total: w.ballot.voters.length
      };
      if (view.ballot.submitted) view.ballot.mine = w.ballot.votes[actor];
    }
    if (phase === 'day_hunter') {
      view.hunterActor = w.hunter;
      view.me.canAct = w.hunter === actor;
    }
  } else {
    const av = g.avalon;
    view.avalon = {
      roles: g.players.map(p => p.role).sort(),
      round: av.round + 1, taskSize: avalonTeamSize(g), threshold: avalonThreshold(g),
      leader: g.players[av.leader].id, rejects: av.rejects, team: av.team, results: av.results
    };
    if (g.settings.ladyEnabled && av.lady) {
      view.avalon.lady = { holder: av.lady.holder, used: av.lady.used, eligible: g.players.filter(p => p.id !== av.lady.holder && !av.lady.used.includes(p.id)).map(p => p.id) };
      view.me.ladyChecks = av.lady.history.filter(r => r.actor === actor);
      if (phase === 'lady_result') view.avalon.lady.viewer = av.lady.lastActor;
    }
    if (phase === 'team_vote') {
      view.avalon.submitted = Object.keys(av.votes).length;
      view.me.teamVote = av.votes[actor] ?? null;
    }
    if (phase === 'mission') {
      view.avalon.submitted = Object.keys(av.cards).length;
      view.me.card = av.cards[actor] ?? null;
    }
  }
  return view;
}

export function devDiagnostics(room, godMode = false) {
  const g = room.game;
  if (!g) return null;
  const phase = g.phase;
  if (!godMode && (NIGHT_PHASES.includes(phase) || phase === 'assassination')) {
    return { paused: Boolean(g.paused), privateWait: true };
  }
  const nameOf = id => person(g, id)?.name ?? '未知玩家';
  let waiting = [];
  if (phase === 'identity') {
    waiting = g.players.filter(p => !g.confirmed.includes(p.id)).map(p => p.name);
  } else if (NIGHT_PHASES.includes(phase)) {
    waiting = nightActors(g).filter(p => !g.wolf.night.ready[p.id]).map(p => p.name);
  } else if (phase === 'sheriff_signup') {
    waiting = g.players.filter(p => p.alive && !mine(g.wolf.sheriff.election.signups, p.id)).map(p => p.name);
  } else if (phase === 'sheriff_vote' || phase === 'sheriff_pk_vote') {
    const e = g.wolf.sheriff.election;
    waiting = e.voters.filter(id => !mine(e.votes, id)).map(nameOf);
  } else if (phase === 'day_vote' || phase === 'pk_vote') {
    const b = g.wolf.ballot;
    waiting = b.voters.filter(id => !mine(b.votes, id)).map(nameOf);
  } else if (phase === 'badge_transfer') {
    waiting = g.wolf.sheriff.holder ? [nameOf(g.wolf.sheriff.holder)] : [];
  } else if (phase === 'last_words') {
    waiting = g.wolf.wordsActor ? [nameOf(g.wolf.wordsActor)] : [];
  } else if (phase === 'day_hunter') {
    waiting = g.wolf.hunter ? [nameOf(g.wolf.hunter)] : [];
  } else if (phase === 'nomination') {
    waiting = [g.players[g.avalon.leader].name];
  } else if (phase === 'team_vote') {
    waiting = g.players.filter(p => !mine(g.avalon.votes, p.id)).map(p => p.name);
  } else if (phase === 'mission') {
    waiting = g.avalon.team.filter(id => !mine(g.avalon.cards, id)).map(nameOf);
  } else if (phase === 'lady_lake') {
    waiting = [nameOf(g.avalon.lady.holder)];
  } else if (phase === 'assassination') {
    const ass = g.players.find(p => p.role === 'assassin');
    if (ass) waiting = [ass.name];
  }
  const result = {
    paused: Boolean(g.paused),
    waitingCount: waiting.length,
    waitingNames: waiting
  };
  if (godMode) {
    result.roles = g.players.map((p, idx) => ({
      seat: idx + 1,
      id: p.id,
      name: p.name,
      roleName: ROLES[p.role]?.name ?? p.role,
      side: ROLES[p.role]?.side ?? '',
      alive: p.alive,
      potions: g.type === 'wolf' && p.role === 'witch' ? g.wolf.potions[p.id] : null
    }));
    const secrets = [];
    if (g.type === 'wolf') {
      if (g.wolf.night) {
        if (g.wolf.night.bite) secrets.push('本夜狼刀目标：' + nameOf(g.wolf.night.bite));
        for (const [uid, act] of Object.entries(g.wolf.night.actions)) {
          const actMap = { pass: '放弃行动', bite_vote: '狼刀投给', guard: '守护', inspect: '查验', save: '使用解药救', poison: '使用毒药毒' };
          secrets.push(nameOf(uid) + '：' + (actMap[act.kind] || act.kind) + (act.target ? ' ' + nameOf(act.target) : '') + (act.camp ? '（' + act.camp + '）' : ''));
        }
      }
      for (const e of g.events.filter(ev => !ev.visible).slice(-8)) {
        if (e.kind === 'night_resolution') {
          secrets.push('第 ' + e.day + ' 夜结算：' + (e.deaths.length ? e.deaths.map(d => nameOf(d.id)).join('、') + ' 出局' : '平安夜'));
        }
      }
    } else {
      for (const e of g.events.filter(ev => !ev.visible).slice(-8)) {
        if (e.kind === 'mission_cards') {
          secrets.push('第 ' + e.round + ' 轮出牌：' + Object.entries(e.cards).map(([uid, c]) => nameOf(uid) + (c === 'fail' ? '出失败牌' : '出成功牌')).join('，'));
        } else if (e.kind === 'lady_result') {
          secrets.push('仙女查验：' + nameOf(e.actor) + ' 查验 ' + nameOf(e.target) + ' 为' + e.camp);
        }
      }
    }
    result.secrets = secrets;
  }
  return result;
}
