import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, scryptSync, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAddressResolver } from './client-address.mjs';
import { GAMES } from './game-data.mjs';
import { ROLE_PRESENTATION, portraitPath } from './role-presentation.mjs';
import { openSnapshotStorage } from './snapshot-storage.mjs';
import {
  GameError, active, advance, allReady, boardInfo, buildArchive, check, clearReady, devAdjust, devDiagnostics,
  extendDeadline, forceEndGame, freshRoom, jumpWolfTime, takeoverChoices, takeoverPlayer, pauseToggle, play, roomStatus, skipAnyPhase, skipWolfPhase,
  rebasePausedClock, shiftDeadlines, startGame, transferOwner, updateConfig, viewGame, wolfChatAllowed
} from './rules.mjs';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch {}

const deriveKey = promisify(scrypt);
const DIRECTORY = fileURLToPath(new URL('.', import.meta.url));
const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.mjs': ['app.mjs', 'text/javascript; charset=utf-8'],
  '/game-data.mjs': ['game-data.mjs', 'text/javascript; charset=utf-8'],
  '/learning-data.mjs': ['learning-data.mjs', 'text/javascript; charset=utf-8'],
  '/avalon-handbook.mjs': ['avalon-handbook.mjs', 'text/javascript; charset=utf-8'],
  '/learning.mjs': ['learning.mjs', 'text/javascript; charset=utf-8'],
  '/dom.mjs': ['dom.mjs', 'text/javascript; charset=utf-8'],
  '/composition.mjs': ['composition.mjs', 'text/javascript; charset=utf-8'],
  '/role-presentation.mjs': ['role-presentation.mjs', 'text/javascript; charset=utf-8'],
  '/table-effects.mjs': ['table-effects.mjs', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/werewolf.webp': ['werewolf.webp', 'image/webp'],
  '/avalon.webp': ['avalon.webp', 'image/webp'],
  '/assets/dawn-forest.webp': ['assets/dawn-forest.webp', 'image/webp'],
  '/assets/avalon-lake.webp': ['assets/avalon-lake.webp', 'image/webp'],
  '/assets/match-opening.webp': ['assets/match-opening.webp', 'image/webp'],
  '/assets/wolf.webp': ['assets/wolf.webp', 'image/webp'],
  '/assets/knight.webp': ['assets/knight.webp', 'image/webp'],
  '/assets/mooncat.webp': ['assets/mooncat.webp', 'image/webp'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  ...Object.fromEntries(Object.keys(ROLE_PRESENTATION).flatMap(role => {
    const path = portraitPath(role);
    const body = `/assets/roles/layers/${role}-body.webp`;
    const prop = `/assets/roles/layers/${role}-prop.webp`;
    return [
      [path, [path.slice(1), 'image/webp', 'private, max-age=3600']],
      [body, [body.slice(1), 'image/webp', 'private, max-age=3600']],
      [prop, [prop.slice(1), 'image/webp', 'private, max-age=3600']]
    ];
  }))
};
const ROOM_ID = /^(wolf|avalon)-[123]$/;
const DEVICE = 'moon_device';
const ADMIN = 'moon_admin';
const DEV = 'moon_dev';
const ONLINE_FOR = 35_000;
const OWNER_FOR = 120_000;
const RECOVERY_FOR = 600_000;
const ADMIN_FOR = 8 * 60 * 60 * 1000;
const AVALON_TUTORIAL_URL = 'https://b23.tv/VoAJgnT';
const AVALON_TUTORIAL_MS = 90_000;
const DEFAULT_DEV_PASSCODE = '272917303Lemon';
const newTutorialPlayer = () => ({ redirectedAt: null, unlockAt: null, confirmedAt: null });
const TOKEN = /^[a-f0-9]{64}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');

function session(req, key) {
  const raw = req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(key + '='))?.slice(key.length + 1);
  return raw && TOKEN.test(raw) ? hash(raw) : null;
}

function cookie(res, name, value, age, secure) {
  const existing = res.getHeader('Set-Cookie');
  const line = name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age + (secure ? '; Secure' : '');
  res.setHeader('Set-Cookie', [...(existing ? (Array.isArray(existing) ? existing : [existing]) : []), line]);
}

function json(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sameOrigin(req, secure, publicOrigin) {
  const expected = (secure ? 'https://' : 'http://') + req.headers.host;
  const renderUrl = secure && process.env.RENDER_EXTERNAL_URL;
  const trustedOrigin = publicOrigin ? req.headers.origin === publicOrigin
    : req.headers.origin === expected || (renderUrl && req.headers.origin === renderUrl);
  check(trustedOrigin && req.headers['sec-fetch-site'] !== 'cross-site', '请从本站页面提交操作。', 403);
  check(req.headers['content-type']?.split(';')[0] === 'application/json', '请求格式错误。', 415);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) {
      req.resume();
      throw new GameError('请求内容过长。', 413);
    }
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new GameError('请求格式错误。', 400); }
  check(data && typeof data === 'object' && !Array.isArray(data), '请求格式错误。', 400);
  return data;
}

function nickname(value) {
  const name = typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\p{Zs}+/gu, ' ') : '';
  check(name && [...name].length <= 18 && !/[\p{Cc}\p{Cf}]/u.test(name), '请输入 1–18 个字符的有效昵称。', 400);
  return name;
}

const nameKey = name => name.toLocaleLowerCase('zh-CN');
const publicMeta = room => ({
  id: room.id, type: room.type, number: room.number, count: room.seats.length,
  status: room.resetUntil ? 'resetting' : roomStatus(room), min: GAMES[room.type].min, max: GAMES[room.type].max
});

function openStorage(path) {
  if (!DatabaseSync) throw new Error('当前 Node.js 版本不支持内置 node:sqlite，请使用 Node.js 24 或设置 STORAGE_DRIVER=snapshot。');
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY, room TEXT NOT NULL, type TEXT NOT NULL,
      started INTEGER NOT NULL, ended INTEGER NOT NULL, winner TEXT NOT NULL, summary TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS matches_ended ON matches(ended DESC);
    CREATE TABLE IF NOT EXISTS seats (id TEXT PRIMARY KEY, device TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS seats_device ON seats(device);
    CREATE TABLE IF NOT EXISTS match_seats (
      match TEXT NOT NULL REFERENCES matches(id), seat TEXT NOT NULL REFERENCES seats(id),
      PRIMARY KEY (match, seat)
    );
    CREATE INDEX IF NOT EXISTS match_seats_seat ON match_seats(seat);
    CREATE TABLE IF NOT EXISTS avalon_players (device TEXT PRIMARY KEY, played_at INTEGER NOT NULL);
  `);
  const storeRoom = db.prepare('INSERT INTO rooms (id,state) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state');
  const storeSeat = db.prepare('INSERT INTO seats (id,device) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET device=excluded.device');
  const storeMatch = db.prepare('INSERT OR IGNORE INTO matches (id,room,type,started,ended,winner,summary) VALUES (?,?,?,?,?,?,?)');
  const storeMatchSeat = db.prepare('INSERT OR IGNORE INTO match_seats (match,seat) VALUES (?,?)');
  const loadRoom = db.prepare('SELECT state FROM rooms WHERE id=?');
  const columns = 'id, room, type, started, ended, winner';
  const access = 'EXISTS (SELECT 1 FROM match_seats ms JOIN seats s ON s.id=ms.seat WHERE ms.match=matches.id AND s.device=?)';
  const listMine = db.prepare('SELECT ' + columns + ' FROM matches WHERE ' + access + ' ORDER BY ended DESC,id LIMIT 26 OFFSET ?');
  const listAll = db.prepare('SELECT ' + columns + ' FROM matches ORDER BY ended DESC,id LIMIT 26 OFFSET ?');
  const oneMine = db.prepare('SELECT summary FROM matches WHERE id=? AND ' + access);
  const oneAll = db.prepare('SELECT summary FROM matches WHERE id=?');
  const hasPlayedAvalonStmt = db.prepare("SELECT 1 FROM avalon_players WHERE device=? UNION SELECT 1 FROM matches m JOIN match_seats ms ON ms.match=m.id JOIN seats s ON s.id=ms.seat WHERE m.type='avalon' AND s.device=? LIMIT 1");
  const markAvalonPlayedStmt = db.prepare('INSERT OR IGNORE INTO avalon_players (device, played_at) VALUES (?, ?)');

  return {
    load(id) {
      const row = loadRoom.get(id);
      return row ? JSON.parse(row.state) : null;
    },
    save(room, archive, departures, startedAvalon) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const next of [...departures, room]) {
          storeRoom.run(next.id, JSON.stringify(next));
          for (const seat of next.seats) storeSeat.run(seat.id, seat.device);
        }
        if (startedAvalon) {
          for (const seat of room.seats) markAvalonPlayedStmt.run(seat.device, room.game.startedAt);
        }
        if (archive) {
          storeMatch.run(archive.id, archive.room, archive.type, archive.startedAt, archive.endedAt,
            archive.outcome.winner, JSON.stringify(archive));
          for (const p of archive.players) storeMatchSeat.run(archive.id, p.id);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    hasPlayedAvalon(device) {
      if (!device) return false;
      return Boolean(hasPlayedAvalonStmt.get(device, device));
    },
    list(device, admin, offset) {
      const rows = admin ? listAll.all(offset) : device ? listMine.all(device, offset) : [];
      return { rows: rows.slice(0, 25), more: rows.length > 25 };
    },
    match(id, device, admin) {
      const row = admin ? oneAll.get(id) : device ? oneMine.get(id, device) : null;
      return row ? JSON.parse(row.summary) : null;
    },
    health() { db.prepare('SELECT 1').get(); },
    close() { db.close(); }
  };
}

export function createApp({
  dataDir = process.env.DATA_DIR || resolve(DIRECTORY, 'data'),
  adminPassword = process.env.ADMIN_PASSWORD || '',
  devPasscode = process.env.Devpassword || DEFAULT_DEV_PASSCODE,
  secure = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true',
  publicOrigin = process.env.PUBLIC_ORIGIN || '',
  storageDriver = process.env.STORAGE_DRIVER || 'sqlite',
  trustedProxyCidrs = process.env.TRUSTED_PROXY_CIDRS || '',
  clientIPHeader = process.env.CLIENT_IP_HEADER || 'x-forwarded-for',
  now = Date.now,
  clockInterval = 500,
  tutorialDurationMs = AVALON_TUTORIAL_MS
} = {}) {
  if (adminPassword && (adminPassword.length < 12 || adminPassword.length > 256)) {
    throw new Error('ADMIN_PASSWORD 必须在 12–256 个字符之间。');
  }
  if (secure && !adminPassword) throw new Error('生产部署需要设置 ADMIN_PASSWORD。');
  if (devPasscode && (devPasscode.length < 12 || devPasscode.length > 64)) {
    throw new Error('Devpassword 必须在 12–64 个字符之间。');
  }
  if (publicOrigin) {
    const origin = new URL(publicOrigin);
    if (origin.origin !== publicOrigin || (secure && origin.protocol !== 'https:')) throw new Error('PUBLIC_ORIGIN 必须是完整 HTTPS 源地址，不包含路径或结尾斜杠。');
  }
  if (!['sqlite', 'snapshot'].includes(storageDriver)) throw new Error('STORAGE_DRIVER 必须是 sqlite 或 snapshot。');
  const resolveAddress = createAddressResolver(trustedProxyCidrs, clientIPHeader);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const storage = storageDriver === 'snapshot' ? openSnapshotStorage(dataDir) : openStorage(resolve(dataDir, 'moon-table.sqlite'));
  const assets = new Map(Object.entries(ASSETS).map(([url, [filename, mime, cache]]) => [
    url, { mime, cache, data: readFileSync(resolve(DIRECTORY, filename)) }
  ]));
  const booted = now();
  const rooms = new Map();
  for (const type of Object.keys(GAMES)) {
    for (const n of [1, 2, 3]) {
      const base = freshRoom(type, n);
      const saved = storage.load(base.id);
      rooms.set(base.id, saved ? { ...base, ...saved, config: { ...base.config, ...saved.config } } : base);
    }
  }
  const presence = new Map();
  const awaySeats = new Set();
  const chats = new Map();
  const undoStacks = new Map();
  const streams = new Set();

  function pushUndo(room, at) {
    if (!room?.game) return;
    const stack = undoStacks.get(room.id) ?? [];
    stack.push({ game: room.game, at });
    if (stack.length > 10) stack.shift();
    undoStacks.set(room.id, stack);
  }
  const limits = new Map();
  const adminSessions = new Map();
  const devSessions = new Map();
  let adminJobs = 0;
  const salt = randomBytes(16);
  const adminKey = adminPassword ? scryptSync(adminPassword, salt, 32) : null;
  const devPassBuffer = devPasscode ? Buffer.from(devPasscode, 'utf8') : null;

  const isOnline = (id, at) => !awaySeats.has(id) && presence.has(id) && at - presence.get(id) <= ONLINE_FOR;
  const seatFor = (room, device) => device && room.seats.find(p => p.device === device);

  function adminAuthorized(req, at) {
    const key = session(req, ADMIN);
    return Boolean(key && (adminSessions.get(key) ?? 0) > at);
  }
  function devSessionExpires(key) {
    const entry = key ? devSessions.get(key) : null;
    return typeof entry === 'number' ? entry : (entry?.expires ?? 0);
  }
  function devAuthorized(req, at) {
    const key = session(req, DEV);
    return Boolean(key && devSessionExpires(key) > at);
  }
  function isDevDevice(device, at) {
    if (!device) return false;
    for (const entry of devSessions.values()) {
      if (entry && typeof entry === 'object' && entry.device === device && entry.expires > at) return true;
    }
    return false;
  }

  function syncAvalonTutorial(room, at) {
    if (!room || room.type !== 'avalon' || room.game) {
      if (room && room.tutorial) { room.tutorial = null; return true; }
      return false;
    }
    const before = JSON.stringify(room.tutorial ?? null);
    const info = boardInfo(room);
    const hasFirstTimer = room.seats.some(p => !storage.hasPlayedAvalon(p.device));
    if (room.tutorial?.active) {
      if (info.error || !hasFirstTimer) {
        room.tutorial = null;
        if (!info.error && !hasFirstTimer) {
          for (const p of room.seats) if (p.id === room.owner) p.ready = true;
        }
      } else {
        const nextPlayers = {};
        for (const p of room.seats) {
          nextPlayers[p.id] = room.tutorial.players?.[p.id] ?? newTutorialPlayer();
          p.ready = nextPlayers[p.id].confirmedAt != null;
        }
        room.tutorial.players = nextPlayers;
      }
    } else if (!info.error && hasFirstTimer && room.seats.length > 0) {
      const nonPrivileged = room.seats.filter(p => p.id !== room.owner && !isDevDevice(p.device, at));
      const trigger = nonPrivileged.length > 0
        ? nonPrivileged.every(p => p.ready)
        : room.seats.every(p => p.ready);
      if (trigger) {
        room.tutorial = {
          active: true,
          triggeredAt: at,
          players: Object.fromEntries(room.seats.map(p => [p.id, newTutorialPlayer()]))
        };
        for (const p of room.seats) p.ready = false;
      }
    }
    return JSON.stringify(room.tutorial ?? null) !== before;
  }

  function checkAvalonTutorialStartAllowed(room) {
    if (room.type !== 'avalon') return;
    const hasFirstTimer = room.seats.some(p => !storage.hasPlayedAvalon(p.device));
    if (!hasFirstTimer) return;
    if (!room.tutorial?.active) {
      check(false, '房间内有首次游玩阿瓦隆的玩家，需等待非房主/开发者玩家初步准备并全员观看完介绍视频后方可开启游戏。');
    }
    const pending = room.seats.filter(p => room.tutorial.players?.[p.id]?.confirmedAt == null);
    check(pending.length === 0, '还有 ' + pending.length + ' 位玩家尚未完成阿瓦隆介绍视频观看与正式准备，全员完成后方可开启游戏。');
  }

  function beginTutorialCountdown(room, seat, at) {
    room.tutorial.players ??= {};
    const entry = room.tutorial.players[seat.id] ??= newTutorialPlayer();
    if (Number.isFinite(entry.unlockAt)) return;
    entry.redirectedAt = at;
    entry.unlockAt = at + tutorialDurationMs;
  }

  function buildAvalonTutorialView(room, seat, at) {
    if (room.type !== 'avalon' || room.game) return null;
    const activeTut = Boolean(room.tutorial?.active);
    const players = room.seats.map(p => {
      const entry = activeTut ? room.tutorial.players?.[p.id] : null;
      return {
        id: p.id,
        name: p.name,
        owner: p.id === room.owner,
        dev: isDevDevice(p.device, at),
        firstTime: !storage.hasPlayedAvalon(p.device),
        redirected: Number.isFinite(entry?.unlockAt),
        unlockAt: entry?.unlockAt ?? null,
        confirmed: entry?.confirmedAt != null
      };
    });
    return {
      url: AVALON_TUTORIAL_URL,
      durationMs: tutorialDurationMs,
      hasFirstTimer: players.some(p => p.firstTime),
      active: activeTut,
      triggeredAt: activeTut ? room.tutorial.triggeredAt : null,
      allConfirmed: Boolean(activeTut && players.length > 0 && players.every(p => p.confirmed)),
      confirmedCount: players.filter(p => p.confirmed).length,
      watchingCount: players.filter(p => p.redirected && !p.confirmed).length,
      totalCount: players.length,
      players,
      self: seat ? players.find(p => p.id === seat.id) ?? null : null
    };
  }

  function rate(key, limit, duration, at) {
    const entry = limits.get(key);
    if (!entry || at >= entry.expires) {
      limits.set(key, { count: 1, expires: at + duration });
    } else {
      check(entry.count < limit, '操作过于频繁，请稍后再试。', 429);
      entry.count += 1;
    }
  }

  function lobby(device, isDev = false) {
    return {
      isDev: Boolean(isDev),
      devEnabled: Boolean(devPassBuffer),
      rooms: [...rooms.values()].map(room => ({ ...publicMeta(room), joined: Boolean(seatFor(room, device)) }))
    };
  }

  const takeovers = new Map();
  const takeoverKey = (devKey, roomId) => (devKey && roomId ? `${devKey}:${roomId}` : null);
  function clearTakeoversFor(devKey) {
    if (!devKey) return;
    const prefix = devKey + ':';
    for (const key of takeovers.keys()) if (key.startsWith(prefix)) takeovers.delete(key);
  }
  function eligibleSeat(room, seat) {
    return active(room) && room.type === 'wolf' && seat &&
      room.game.players.some(p => p.id === seat.id && !p.alive);
  }
  function hasTakeover(room, seat, devKey) {
    const grant = takeovers.get(takeoverKey(devKey, room?.id));
    return Boolean(grant && eligibleSeat(room, seat) && grant.game === room.game.id &&
      grant.seat === seat.id && grant.device === seat.device);
  }

  function state(room, device, at, isDev = false, devKey = null) {
    const result = {
      room: publicMeta(room),
      isDev: Boolean(isDev),
      announcement: room.announcement || '',
      learningDisabled: Boolean(room.learningDisabled),
      chatMuted: Boolean(room.chatMuted)
    };
    if (isDev && room.game?.type === 'wolf') result.nightAutoAdvance = room.game.settings.nightAutoAdvance !== false;
    const seat = seatFor(room, device);
    const pendingRequests = () => Object.entries(room.recoveries).filter(([, r]) => r.status === 'pending' && r.expires > at)
      .map(([id, r]) => ({ id, name: room.seats.find(p => p.id === id)?.name, expires: r.expires }));
    if (!seat) {
      const request = Object.values(room.recoveries).find(r => r.device === device && r.expires > at);
      if (request) result.recovery = { status: request.status, expires: request.expires };
      if (isDev) {
        result.seats = room.seats.map(p => ({
          id: p.id, name: p.name, avatar: p.avatar ?? 'moon', online: isOnline(p.id, at), ready: p.ready, owner: p.id === room.owner, dev: isDevDevice(p.device, at)
        }));
        result.config = room.config;
        result.configEpoch = room.configEpoch;
        result.configConfirmed = Boolean(room.configConfirmed);
        result.allReady = allReady(room);
        result.board = boardInfo(room);
        if (room.type === 'avalon' && !room.game) result.avalonTutorial = buildAvalonTutorialView(room, null, at);
        result.requests = pendingRequests();
        result.canUndo = (undoStacks.get(room.id)?.length ?? 0) > 0;
        if (room.game) {
          result.devGame = {
            id: room.game.id, type: room.game.type, phase: room.game.phase, turn: room.game.turn,
            recent: room.game.events.filter(e => e.visible).slice(-14),
            players: room.game.players.map(({ id, name, avatar }) => ({ id, name, avatar })),
            deadline: room.game.deadline, paused: Boolean(room.game.paused), outcome: room.game.outcome
          };
          result.devDiag = devDiagnostics(room, false);
        }
      }
      return result;
    }
    result.self = { id: seat.id, name: seat.name, owner: room.owner === seat.id, dev: Boolean(isDev) };
    result.seats = room.seats.map(p => ({
      id: p.id, name: p.name, avatar: p.avatar ?? 'moon', online: isOnline(p.id, at), ready: p.ready, owner: p.id === room.owner, dev: isDevDevice(p.device, at)
    }));
    result.config = room.config;
    result.configEpoch = room.configEpoch;
    result.configConfirmed = Boolean(room.configConfirmed);
    result.allReady = allReady(room);
    result.board = boardInfo(room);
    if (room.type === 'avalon' && !room.game) result.avalonTutorial = buildAvalonTutorialView(room, seat, at);
    if (room.game) {
      const chat = chats.get(room.id);
      const validChat = chat?.game === room.game.id && chat.day === room.game.wolf?.day ? chat.messages : [];
      result.game = viewGame(room, seat.id, validChat);
      if (isDev && hasTakeover(room, seat, devKey)) {
        result.takeover = true;
        for (const [index, p] of room.game.players.entries()) {
          const view = result.game.players[index];
          view.role = p.role;
          view.controls = takeoverChoices(room.game, p);
          if (p.role === 'witch') {
            view.potions = room.game.wolf.potions[p.id];
            view.withheldPotions = p.withheldPotions ?? null;
          }
        }
      }
    }
    if (result.self.owner || isDev) {
      result.requests = pendingRequests();
    }
    if (isDev) {
      result.canUndo = (undoStacks.get(room.id)?.length ?? 0) > 0;
      if (room.game) result.devDiag = devDiagnostics(room, Boolean(result.takeover));
    }
    return result;
  }

  let lastFrameTime = null;
  let frameOrder = 0;
  function frame(snapshot, at) {
    // Equal-millisecond SSE, poll and action responses can arrive out of order.
    frameOrder = at === lastFrameTime ? frameOrder + 1 : 0;
    lastFrameTime = at;
    return { ...snapshot, serverNow: at, frameOrder };
  }

  function sendStream(stream, at, force = false) {
    const isDev = Boolean(stream.devKey && devSessionExpires(stream.devKey) > at);
    const snapshot = stream.room ? state(rooms.get(stream.room), stream.device, at, isDev, stream.devKey) : lobby(stream.device, isDev);
    const signature = JSON.stringify(snapshot);
    if (!force && stream.signature === signature) return;
    stream.signature = signature;
    if (stream.res.writableLength > 131072) {
      stream.res.end();
      return;
    }
    stream.res.write('event: snapshot\ndata: ' + JSON.stringify(frame(snapshot, at)) + '\n\n');
  }

  function broadcast(at) {
    for (const stream of streams) sendStream(stream, at);
  }

  function stream(req, res, room, device, at) {
    check(streams.size < 200, '在线连接较多，请稍后重试。', 503);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no'
    });
    const item = { room, device, devKey: session(req, DEV), res, signature: null };
    streams.add(item);
    res.on('close', () => streams.delete(item));
    res.flushHeaders();
    res.write('retry: 1800\n\n');
    sendStream(item, at, true);
  }

  function commit(previous, next, at, aborted = null, departures = []) {
    const archive = aborted || (next.game?.phase === 'ended' && previous.game?.phase !== 'ended' ? buildArchive(next, at) : null);
    next.revision = previous.revision + 1;
    for (const other of departures) other.revision = rooms.get(other.id).revision + 1;
    const startedAvalon = next.type === 'avalon' && next.game && !previous.game;
    storage.save(next, archive, departures, startedAvalon);
    for (const other of departures) publishRoom(rooms.get(other.id), other);
    publishRoom(previous, next);
  }

  function publishRoom(previous, next) {
    rooms.set(next.id, next);
    for (const [key, grant] of takeovers) {
      if (grant.room === next.id && !hasTakeover(next, seatFor(next, grant.device), grant.devKey)) takeovers.delete(key);
    }
    const chat = chats.get(next.id);
    if (chat && (next.game?.id !== chat.game || next.game?.wolf?.day !== chat.day
      || !next.game.players.some(p => wolfChatAllowed(next, p.id)))) chats.delete(next.id);
    for (const p of previous.seats) {
      if (!next.seats.some(s => s.id === p.id)) {
        presence.delete(p.id);
        awaySeats.delete(p.id);
      }
    }
  }

  function maintain(id, at) {
    const previous = rooms.get(id);
    const owner = previous.seats.find(p => p.id === previous.owner);
    const successor = owner && at - Math.max(booted, presence.get(owner.id) ?? owner.joinedAt) >= OWNER_FOR
      ? previous.seats.find(p => p.id !== owner.id && isOnline(p.id, at))
      : null;
    const timedGame = active(previous) && !previous.game.paused && at >= (previous.game.deadline ?? Infinity);
    const expired = Object.entries(previous.recoveries).filter(([, request]) => request.expires <= at);
    const resetDone = previous.resetUntil && at >= previous.resetUntil;
    if (!successor && !timedGame && !expired.length && !resetDone) return previous;
    const room = structuredClone(previous);
    if (resetDone) delete room.resetUntil;
    if (successor) { transferOwner(room, successor.id, at, '原房主离线约 120 秒'); syncAvalonTutorial(room, at); }
    for (const [seatId] of expired) delete room.recoveries[seatId];
    if (advance(room, at) || successor || expired.length || resetDone) {
      commit(previous, room, at);
      if (!active(room)) undoStacks.delete(id);
      else if (timedGame && room.game.turn !== previous.game.turn) {
        // A timed-out phase needs an actionable interval when the host restores it.
        pushUndo(previous, previous.game.phaseAt);
      }
      return room;
    }
    return previous;
  }

  function touch(room, device, at, notify = true) {
    let changed = false;
    const p = seatFor(room, device);
    if (p) {
      if (awaySeats.delete(p.id)) changed = true;
      presence.set(p.id, at);
    }
    // Mark seats in OTHER active rooms as offline without wiping last-seen timestamp (preserves 120s owner timeout)
    if (device) {
      for (const other of rooms.values()) {
        if (other.id === room.id) continue;
        const otherSeat = seatFor(other, device);
        if (otherSeat && active(other) && !awaySeats.has(otherSeat.id)) {
          awaySeats.add(otherSeat.id);
          changed = true;
        }
      }
    }
    if (changed && notify) broadcast(at);
  }

  function seatRemoved(room, id, at) {
    room.seats = room.seats.filter(p => p.id !== id);
    delete room.recoveries[id];
    if (room.owner === id) {
      const successor = room.seats.find(p => isOnline(p.id, at)) ?? room.seats[0];
      transferOwner(room, successor?.id ?? null, at, '原房主离开房间');
    } else if (!room.game) clearReady(room);
    if (!room.game && room.type === 'wolf' && !room.config.board) room.configConfirmed = false;
    if (!room.seats.length) return freshRoom(room.type, room.number);
    return room;
  }

  function collectDepartures(targetRoomId, device, at) {
    const departures = [];
    for (const otherId of rooms.keys()) {
      if (otherId === targetRoomId) continue;
      const otherPrev = rooms.get(otherId);
      const otherSeat = seatFor(otherPrev, device);
      if (!otherSeat) continue;
      if (!active(otherPrev)) {
        // Pre-game or ended: automatically leave previous room and free seat
        const otherNext = seatRemoved(structuredClone(otherPrev), otherSeat.id, at);
        syncAvalonTutorial(otherNext, at);
        departures.push(otherNext);
      }
    }
    return departures;
  }

  function grantRecovery(room, p, device) {
    p.device = device;
    delete room.recoveries[p.id];
  }

  function updateRoom(req, res, id, device, body, at) {
    const isDev = devAuthorized(req, at);
    const previous = maintain(id, at);
    let room = structuredClone(previous);
    check(!room.resetUntil, '房间正在重置，请稍等。');
    const { action, data = {}, gameId, turn } = body;
    if (typeof action === 'string' && action.startsWith('dev')) check(isDev, '此操作需要验证开发者身份。', 403);
    check(data && typeof data === 'object' && !Array.isArray(data), '请求数据格式错误。', 400);
    const seat = seatFor(room, device);
    let response = {};
    let departures = [];
    let recoveredSeat = null;
    let abortArchive = null;
    let checkpoint = false;
    // While timing is paused, explicit actions may still move to a new phase.
    // Rebase the clock first so that phase starts with its own remaining time.
    if (room.game?.paused && action !== 'devPauseToggle') {
      rebasePausedClock(room.game, at);
    }
    let touchAfter = seat?.id;
    if (action === 'join' || action === 'recover') {
      check(!seat, '此浏览器已在房间中。');
      const name = nickname(data.name);
      rate('join:' + device + ':' + id, 30, 60_000, at);
      if (action === 'join') {
        check(!room.game, '当前对局已锁定。已有座位的玩家可以申请恢复。');
        check(room.seats.length < GAMES[room.type].max, '房间人数已满。');
        check(!room.seats.some(p => nameKey(p.name) === nameKey(name)), '该昵称已被占用。');
        check(data.avatar === undefined || ['moon', 'wolf', 'knight', 'cat'].includes(data.avatar), '请选择可用头像。', 400);
        departures = collectDepartures(id, device, at);
        const code = randomBytes(10).toString('hex').toUpperCase();
        const p = { id: randomUUID(), name, avatar: data.avatar ?? 'moon', device, code: hash(code), joinedAt: at, ready: false };
        room.seats.push(p);
        if (!room.owner) room.owner = p.id;
        if (room.type === 'wolf' && !room.config.board) room.configConfirmed = false;
        clearReady(room);
        touchAfter = p.id;
        response = { code };
      } else {
        rate('recover:' + device + ':' + id, 15, 60_000, at);
        const code = typeof data.code === 'string' ? data.code.toUpperCase().replace(/[\s-]/g, '') : '';
        const p = room.seats.find(player => nameKey(player.name) === nameKey(name));
        check(/^[0-9A-F]{20}$/.test(code) && p && timingSafeEqual(Buffer.from(p.code, 'hex'), Buffer.from(hash(code), 'hex')),
          '昵称或恢复码不正确。', 403);
        if (room.owner === p.id) {
          grantRecovery(room, p, device);
          touchAfter = p.id;
        } else {
          for (const [key, request] of Object.entries(room.recoveries)) {
            if (request.device === device) delete room.recoveries[key];
          }
          room.recoveries[p.id] = { device, expires: at + RECOVERY_FOR, status: 'pending' };
        }
      }
    } else if (['devTakeover', 'devTakeoverPlayer', 'devTakeoverJump'].includes(action)) {
      check(isDev && eligibleSeat(room, seat), '只有本局已出局的开发者可以接管。', 403);
      const key = session(req, DEV);
      if (action === 'devTakeover') {
        check(gameId === room.game.id, '对局已切换，请重新确认接管。');
        check(data.confirm === true, '请先确认查看所有身份并接管本局。', 400);
        room.game.takeoverUsers ??= [];
        if (!room.game.takeoverUsers.includes(seat.id)) room.game.takeoverUsers.push(seat.id);
        takeovers.set(takeoverKey(key, id), { devKey: key, room: id, game: gameId, seat: seat.id, device });
        commit(previous, room, at);
        broadcast(at);
        json(res, frame(state(room, device, at, true, key), at));
        return;
      }
      check(gameId === room.game.id && turn === room.game.turn, '游戏阶段已更新，请重新选择。');
      check(hasTakeover(room, seat, key), '请先在控场中心确认接管本局。', 403);
      checkpoint = true;
      if (action === 'devTakeoverPlayer') takeoverPlayer(room, seat.id, data, at);
      else {
        check(data.confirm === true, '请确认跳过当前等待。', 400);
        jumpWolfTime(room, seat.id, data.destination, at);
      }
    } else if (isDev && [
      'devKick', 'devForceEnd', 'devSkipPhase', 'devPauseToggle', 'devExtendTime', 'devUndo',
      'devStart', 'devNext', 'devReset', 'devTransferOwner', 'devRename', 'devRecoveryDecision',
      'devResetCode', 'devAdjust', 'devRoomFlags', 'devClearChat',
      ...(!seat ? ['kick', 'forceEnd', 'skipPhase'] : [])
    ].includes(action)) {
      const devActor = seat ? seat.id : 'dev';
      const repair = action === 'devAdjust' && ['avalonRepeatBallot', 'avalonSetLeader'].includes(data.op);
      if (repair || gameId !== undefined || turn !== undefined) {
        check(room.game && room.game.id === gameId && room.game.turn === turn, '游戏阶段已更新，请按当前页面操作。');
      }
      const requireActive = () => check(active(room), '当前没有进行中的对局。');
      if (action === 'kick' || action === 'devKick') {
        check(!room.game && data.confirm === true && room.seats.some(p => p.id === data.target), '开局前可确认移除玩家。');
        room = seatRemoved(room, data.target, at);
        if (seat && data.target === seat.id) touchAfter = null;
      } else if (action === 'forceEnd' || action === 'devForceEnd') {
        requireActive();
        check(data.confirm === true, '强制结束游戏需要二次确认。', 400);
        forceEndGame(room, devActor, true, at, { reveal: data.reveal !== false });
      } else if (action === 'skipPhase' || action === 'devSkipPhase') {
        requireActive();
        check(data.confirm === true, '跳过当前阶段需要二次确认。', 400);
        checkpoint = true;
        skipAnyPhase(room, devActor, true, at);
      } else if (action === 'devPauseToggle') {
        requireActive();
        pauseToggle(room, devActor, at);
      } else if (action === 'devExtendTime') {
        requireActive();
        extendDeadline(room, devActor, data.seconds, at);
      } else if (action === 'devUndo') {
        requireActive();
        const entry = undoStacks.get(id)?.at(-1);
        check(entry && entry.game.id === room.game.id, '当前没有可回退的阶段记录。');
        const restored = structuredClone(entry.game);
        if (room.game.takeoverUsers?.length) {
          check(!room.game.takeoverUsers.some(uid => restored.players.find(p => p.id === uid)?.alive),
            '回退将使已开启上帝视角的玩家复活，存在底牌剧透风险，已阻止本次回退。');
          restored.takeoverUsers = room.game.takeoverUsers.slice();
        }
        if (room.game.wolf?.checks) {
          for (const [seerId, checks] of Object.entries(room.game.wolf.checks)) {
            const restoredCount = restored.wolf?.checks?.[seerId]?.length ?? 0;
            check(restoredCount >= checks.length, '已有预言家查验结果展示，无法回退到查验前。');
          }
        }
        if (restored.paused) rebasePausedClock(restored, at);
        else {
          const delta = Math.max(0, at - entry.at);
          shiftDeadlines(restored, delta);
          restored.phaseAt += delta;
        }
        restored.turn = room.game.turn + 1;
        for (const p of restored.players) p.name = room.seats.find(s => s.id === p.id)?.name ?? p.name;
        room.game = restored;
      } else if (action === 'devStart') {
        check(!room.game, '当前对局尚未结束，请先结束或重置。');
        const info = boardInfo(room);
        check(!info.error, info.error);
        checkAvalonTutorialStartAllowed(room);
        room.configConfirmed = true;
        for (const s of room.seats) s.ready = true;
        room.tutorial = null;
        startGame(room, at, true);
      } else if (action === 'devNext') {
        check(room.game?.phase === 'ended', '请先结束当前对局。');
        room.game = null;
        clearReady(room);
      } else if (action === 'devReset') {
        check(data.confirm === true, '重置房间需要二次确认。', 400);
        if (active(room)) abortArchive = buildArchive(room, at, devActor);
        room = freshRoom(room.type, room.number);
        room.resetUntil = at + 1200;
        touchAfter = null;
      } else if (action === 'devTransferOwner') {
        const targetSeat = room.seats.find(p => p.id === data.target);
        check(targetSeat, '请选择有效的在座玩家。', 400);
        transferOwner(room, targetSeat.id, at, '开发者指定新房主');
      } else if (action === 'devRename') {
        const newName = nickname(data.name);
        const targetSeat = room.seats.find(p => p.id === data.target);
        check(targetSeat, '请选择有效的在座玩家。', 400);
        check(!room.seats.some(p => p.id !== targetSeat.id && nameKey(p.name) === nameKey(newName)), '该昵称已被房间内其他玩家占用。');
        targetSeat.name = newName;
        const gp = room.game?.players?.find(p => p.id === targetSeat.id);
        if (gp) gp.name = newName;
      } else if (action === 'devRecoveryDecision') {
        const p = room.seats.find(player => player.id === data.target);
        const request = p && room.recoveries[p.id];
        check(request?.status === 'pending' && request.expires > at && typeof data.allow === 'boolean', '该恢复申请已处理或过期。');
        if (data.allow) {
          check(!seatFor(room, request.device), '申请设备已经占有一个座位。');
          grantRecovery(room, p, request.device);
          recoveredSeat = p.id;
        } else request.status = 'denied';
      } else if (action === 'devResetCode') {
        const targetSeat = room.seats.find(p => p.id === data.target);
        check(targetSeat, '请选择有效的在座玩家。', 400);
        const code = randomBytes(10).toString('hex').toUpperCase();
        targetSeat.code = hash(code);
        delete room.recoveries[targetSeat.id];
        response = { tempCode: code, tempCodeFor: targetSeat.name };
      } else if (action === 'devAdjust') {
        requireActive();
        checkpoint = true;
        devAdjust(room, devActor, data.op, data, at);
      } else if (action === 'devRoomFlags') {
        if (typeof data.announcement === 'string') room.announcement = data.announcement.trim().slice(0, 120);
        if (typeof data.learningDisabled === 'boolean') room.learningDisabled = data.learningDisabled;
        if (typeof data.chatMuted === 'boolean') room.chatMuted = data.chatMuted;
      }
    } else {
      check(seat, '请先加入房间或恢复座位。', 403);
      const owner = seat.id === room.owner;
      const ownerOrDev = owner || isDev;
      const requireOwner = () => check(owner, '只有房主能进行此操作。', 403);
      const requireOwnerOrDev = () => check(ownerOrDev, '只有房主或已验证开发者能进行此操作。', 403);
      const requireGame = () => check(room.game && room.game.id === gameId && room.game.turn === turn, '游戏阶段已更新，请按当前页面操作。');
      switch (action) {
        case 'ready':
          check(!room.game && data.epoch === room.configEpoch, '房间设置已更新，请重新确认准备。');
          check(!(room.type === 'avalon' && room.tutorial?.active), '当前处于阿瓦隆介绍视频观看流程，请观看完视频并点击正式准备按钮。');
          check(!owner && typeof data.ready === 'boolean', '准备状态无效。', 400);
          seat.ready = data.ready;
          // V3: No autoStart; owner manually starts after all players are ready.
          break;
        case 'tutorialRedirect': {
          check(!room.game && room.type === 'avalon' && room.tutorial?.active, '当前未开启阿瓦隆介绍视频观看流程。');
          beginTutorialCountdown(room, seat, at);
          break;
        }
        case 'tutorialConfirm': {
          check(!room.game && room.type === 'avalon' && room.tutorial?.active, '当前未开启阿瓦隆介绍视频观看流程。');
          const entry = room.tutorial.players?.[seat.id];
          check(Number.isFinite(entry?.unlockAt), '请先点击上方链接跳转观看阿瓦隆介绍视频。');
          const left = Math.ceil((entry.unlockAt - at) / 1000);
          check(at >= entry.unlockAt, `介绍视频倒计时还剩 ${Math.max(1, left)} 秒，倒计时结束前无法完成正式准备。`);
          entry.confirmedAt ??= at;
          seat.ready = true;
          break;
        }
        case 'configure':
          requireOwner();
          check(data.epoch === room.configEpoch, '房间人数或配置已更新，请重新编辑。');
          updateConfig(room, data);
          break;
        case 'start':
          requireOwner();
          check(data.confirm === true && data.epoch === room.configEpoch, '请确认当前配置后开局。');
          check(room.configConfirmed, '开局前请先确认或调整一次本局配置。');
          checkAvalonTutorialStartAllowed(room);
          check(room.seats.every(p => p.ready), '请等待全部玩家准备后再开启游戏。');
          room.tutorial = null;
          startGame(room, at, false);
          break;
        case 'leave':
          check(!active(room), '对局进行中会保留座位。');
          room = seatRemoved(room, seat.id, at);
          touchAfter = null;
          break;
        case 'kick':
          requireOwnerOrDev();
          check(!room.game && data.confirm === true && data.target !== seat.id
            && room.seats.some(p => p.id === data.target), '开局前可确认移除其他玩家。');
          room = seatRemoved(room, data.target, at);
          break;
        case 'forceEnd':
          requireOwnerOrDev();
          requireGame();
          check(data.confirm === true, '强制结束游戏需要二次确认。', 400);
          forceEndGame(room, seat.id, isDev, at);
          break;
        case 'skipPhase':
          requireOwnerOrDev();
          requireGame();
          check(data.confirm === true, '跳过当前阶段需要二次确认。', 400);
          skipWolfPhase(room, seat.id, isDev, at);
          break;
        case 'next':
          requireOwner();
          requireGame();
          check(room.game.phase === 'ended', '请等待当前对局结束。');
          room.game = null;
          clearReady(room);
          break;
        case 'reset':
          requireOwner();
          check(data.confirm === true && data.epoch === room.configEpoch && (room.game?.id ?? null) === (gameId ?? null)
            && (room.game?.turn ?? null) === (turn ?? null), '状态已变更，请重新确认重置。');
          if (active(room)) abortArchive = buildArchive(room, at, seat.id);
          room = freshRoom(room.type, room.number);
          room.resetUntil = at + 1200;
          touchAfter = null;
          break;
        case 'rotateCode': {
          check(data.avatar === undefined || ['moon', 'wolf', 'knight', 'cat'].includes(data.avatar), '请选择可用头像。', 400);
          const code = randomBytes(10).toString('hex').toUpperCase();
          seat.code = hash(code);
          delete room.recoveries[seat.id];
          response = { code };
          break;
        }
        case 'recoveryDecision': {
          requireOwner();
          const p = room.seats.find(player => player.id === data.target);
          const request = p && room.recoveries[p.id];
          check(request?.status === 'pending' && request.expires > at
            && request.expires === data.expires && typeof data.allow === 'boolean', '该恢复申请已处理或过期。');
          if (data.allow) {
            check(!seatFor(room, request.device), '申请设备已经占有一个座位。');
            grantRecovery(room, p, request.device);
            recoveredSeat = p.id;
          } else request.status = 'denied';
          break;
        }
        case 'wolfChat': {
          requireGame();
          check(wolfChatAllowed(room, seat.id), '当前没有狼队聊天权限。', 403);
          const message = typeof data.message === 'string' ? data.message.trim() : '';
          check(message && [...message].length <= 180 && !/[\p{Cc}\p{Cf}]/u.test(message),
            '请输入 1–180 个字符的单行消息。', 400);
          rate('chat:' + seat.id, 12, 15_000, at);
          const chat = chats.get(room.id) ?? { game: room.game.id, day: room.game.wolf.day, messages: [] };
          chat.messages.push({ id: randomUUID(), from: seat.id, message, at });
          if (chat.messages.length > 80) chat.messages.shift();
          chats.set(room.id, chat);
          touch(room, device, at);
          broadcast(at);
          json(res, frame(state(room, device, at, isDev, session(req, DEV)), at));
          return;
        }
        default:
          requireGame();
          play(room, seat.id, action, data, at, { isDev });
      }
    }
    syncAvalonTutorial(room, at);
    advance(room, at);
    commit(previous, room, at, abortArchive, departures);
    if (action === 'devClearChat') chats.delete(id);
    if (recoveredSeat) {
      presence.delete(recoveredSeat);
      awaySeats.delete(recoveredSeat);
    }
    if (!active(room)) undoStacks.delete(id);
    else if (action === 'devUndo') undoStacks.get(id).pop();
    else if (previous.game?.id === room.game.id && (checkpoint || room.game.turn !== previous.game.turn)) {
      pushUndo(previous, at);
    }
    if (touchAfter) { presence.set(touchAfter, at); awaySeats.delete(touchAfter); }
    if (action === 'join') touch(room, device, at, false);
    broadcast(at);
    json(res, frame({ ...state(room, device, at, isDev, session(req, DEV)), ...response }, at));
  }

  function commonHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }

  function maintainAll(at) {
    for (const id of rooms.keys()) maintain(id, at);
  }

  async function route(req, res) {
    commonHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const at = now();
    let device = session(req, DEVICE);
    if (!device && path !== '/healthz') {
      const address = resolveAddress(req);
      // Coarse issuance protection applies only to a direct client or an explicitly trusted proxy chain.
      if (address.forwarded || !trustedProxyCidrs) rate('issue:' + hash(address.ip), 2000, 60_000, at);
      const value = token(); device = hash(value); cookie(res, DEVICE, value, 31_536_000, secure);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (path === '/healthz') {
        storage.health();
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : 'ok');
        return;
      }
      const asset = assets.get(path);
      if (asset) {
        res.writeHead(200, {
          'Content-Type': asset.mime, 'Content-Length': asset.data.length,
          'Cache-Control': path === '/' ? 'no-store' : asset.cache ?? 'no-cache'
        });
        res.end(req.method === 'HEAD' ? undefined : asset.data);
        return;
      }
      if (req.method === 'HEAD') throw new GameError('页面不存在。', 404);
      if (path === '/api/lobby') {
        maintainAll(at);
        json(res, frame(lobby(device, devAuthorized(req, at)), at));
        return;
      }
      if (path === '/api/lobby/stream') {
        maintainAll(at);
        stream(req, res, null, device, at);
        return;
      }
      const roomGod = path.match(/^\/api\/rooms\/([^/]+)\/dev-god$/);
      if (roomGod && ROOM_ID.test(roomGod[1])) {
        check(devAuthorized(req, at), '请先验证开发者身份。', 401);
        const room = maintain(roomGod[1], at);
        check(active(room) && !seatFor(room, device), '仅未入座的主持设备可查看进行中对局的排障视角。', 403);
        json(res, { diag: devDiagnostics(room, true), serverNow: at });
        return;
      }
      const tutorialRedirect = path.match(/^\/api\/rooms\/([^/]+)\/tutorial-redirect$/);
      if (tutorialRedirect && ROOM_ID.test(tutorialRedirect[1])) {
        const previous = maintain(tutorialRedirect[1], at);
        if (previous.type === 'avalon' && !previous.game && previous.tutorial?.active) {
          const seat = seatFor(previous, device);
          if (seat) {
            const existing = previous.tutorial.players?.[seat.id];
            if (!Number.isFinite(existing?.unlockAt)) {
              const next = structuredClone(previous);
              beginTutorialCountdown(next, seat, at);
              commit(previous, next, at);
              touch(next, device, at, false);
              broadcast(at);
            }
          }
        }
        res.writeHead(302, { Location: AVALON_TUTORIAL_URL, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      const roomGet = path.match(/^\/api\/rooms\/([^/]+)(\/stream)?$/);
      if (roomGet && ROOM_ID.test(roomGet[1])) {
        const room = maintain(roomGet[1], at);
        touch(room, device, at);
        if (roomGet[2]) stream(req, res, room.id, device, at);
        else json(res, frame(state(room, device, at, devAuthorized(req, at), session(req, DEV)), at));
        return;
      }
      if (path === '/api/dev/status') {
        json(res, { enabled: Boolean(devPassBuffer), authenticated: devAuthorized(req, at) });
        return;
      }
      const admin = path.startsWith('/api/admin/');
      if (path === '/api/admin/status') {
        json(res, { enabled: Boolean(adminKey), authenticated: adminAuthorized(req, at) });
        return;
      }
      if (admin) check(adminAuthorized(req, at), '请先登录开发者后台。', 401);
      if (path === '/api/admin/overview') {
        maintainAll(at);
        const offset = Math.min(100_000, Math.max(0, Number.parseInt(url.searchParams.get('offset'), 10) || 0));
        json(res, { ...lobby(device, devAuthorized(req, at)), ...storage.list(device, true, offset), serverNow: at });
        return;
      }
      if (path === '/api/history') {
        const offset = Math.min(100_000, Math.max(0, Number.parseInt(url.searchParams.get('offset'), 10) || 0));
        json(res, storage.list(device, false, offset));
        return;
      }
      const match = path.match(/^\/api\/(?:admin\/)?matches\/([a-f0-9-]{36})(\/export)?$/);
      if (match) {
        check(!match[2] || admin, '没有导出权限。', 403);
        const summary = storage.match(match[1], device, admin);
        check(summary, '未找到可查看的复盘。', 404);
        if (match[2]) res.setHeader('Content-Disposition', 'attachment; filename="moon-table-' + summary.id + '.json"');
        json(res, summary);
        return;
      }
    } else if (req.method === 'POST') {
      sameOrigin(req, secure, publicOrigin);
      const body = await readJson(req);
      const stamp = now();
      const roomPost = path.match(/^\/api\/rooms\/([^/]+)\/actions$/);
      if (roomPost && ROOM_ID.test(roomPost[1])) {
        rate('act:' + device, 150, 20_000, stamp);
        updateRoom(req, res, roomPost[1], device, body, stamp);
        return;
      }
      if (path === '/api/dev/verify') {
        check(devPassBuffer, '此服务尚未启用现场控场。', 503);
        const devKey = 'dev:' + device;
        rate(devKey, 10, 300_000, stamp);
        const candidate = typeof body.passcode === 'string' ? Buffer.from(body.passcode, 'utf8') : Buffer.alloc(0);
        const ok = candidate.length === devPassBuffer.length && timingSafeEqual(candidate, devPassBuffer);
        check(ok, '开发者口令不正确。', 401);
        clearTakeoversFor(session(req, DEV));
        devSessions.delete(session(req, DEV));
        const value = token();
        const devHash = hash(value);
        devSessions.set(devHash, { expires: stamp + ADMIN_FOR, device });
        for (const r of rooms.values()) {
          if (r.type === 'avalon' && !r.game && seatFor(r, device)) {
            const prev = maintain(r.id, stamp);
            const next = structuredClone(prev);
            if (syncAvalonTutorial(next, stamp)) commit(prev, next, stamp);
          }
        }
        for (const s of streams) if (s.device === device) s.devKey = devHash;
        limits.delete(devKey);
        cookie(res, DEV, value, ADMIN_FOR / 1000, secure);
        broadcast(stamp);
        json(res, { authenticated: true });
        return;
      }
      if (path === '/api/dev/logout') {
        clearTakeoversFor(session(req, DEV));
        devSessions.delete(session(req, DEV));
        for (const s of streams) if (s.device === device) s.devKey = null;
        cookie(res, DEV, '', 0, secure);
        broadcast(stamp);
        json(res, { authenticated: false });
        return;
      }
      if (path === '/api/admin/login') {
        check(adminKey, '部署时设置 ADMIN_PASSWORD 后即可启用后台。', 503);
        const loginKey = 'admin:' + device;
        rate(loginKey, 8, 300_000, stamp);
        check(typeof body.password === 'string' && body.password.length <= 256, '管理密码不正确。', 401);
        check(adminJobs < 4, '后台验证繁忙，请稍后重试。', 503);
        adminJobs++; let candidate;
        try { candidate = await deriveKey(body.password, salt, 32); } finally { adminJobs--; }
        check(timingSafeEqual(candidate, adminKey), '管理密码不正确。', 401);
        adminSessions.delete(session(req, ADMIN));
        const value = token();
        adminSessions.set(hash(value), stamp + ADMIN_FOR);
        limits.delete(loginKey);
        cookie(res, ADMIN, value, ADMIN_FOR / 1000, secure);
        json(res, { authenticated: true });
        return;
      }
      if (path === '/api/admin/logout') {
        adminSessions.delete(session(req, ADMIN));
        cookie(res, ADMIN, '', 0, secure);
        json(res, { authenticated: false });
        return;
      }
    }
    throw new GameError('页面不存在。', 404);
  }

  const server = createServer((req, res) => {
    route(req, res).catch(error => {
      if (res.headersSent || res.destroyed) {
        res.end();
        return;
      }
      if (error instanceof GameError) json(res, { error: error.message }, error.status);
      else {
        // Never log request bodies or database payloads.
        console.error('Request failed:', error.code ?? error.name);
        json(res, { error: '服务器暂时无法完成操作，请重试。' }, 500);
      }
    });
  });

  function tick() {
    const at = now();
    maintainAll(at);
    broadcast(at);
    for (const [key, value] of limits) if (value.expires <= at) limits.delete(key);
    for (const [key, expires] of adminSessions) if (expires <= at) adminSessions.delete(key);
    for (const [key, entry] of devSessions) if ((typeof entry === 'number' ? entry : entry.expires) <= at) { devSessions.delete(key); clearTakeoversFor(key); }
  }
  const clock = clockInterval && setInterval(() => {
    try { tick(); } catch (error) { console.error('Clock update failed:', error.code ?? error.name); }
  }, clockInterval).unref();
  const ping = setInterval(() => {
    for (const stream of streams) {
      if (stream.res.writableLength > 131072) stream.res.end();
      else stream.res.write(': keepalive\n\n');
    }
  }, 10_000).unref();

  return {
    server, tick,
    close() {
      clearInterval(clock);
      clearInterval(ping);
      for (const item of streams) item.res.end();
      return new Promise((done, fail) => {
        server.close(error => {
          storage.close();
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') fail(error);
          else done();
        });
      });
    }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || (process.env.NODE_ENV === 'production' || process.env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1');
  app.server.listen(port, host, () => console.log('月下圆桌已启动，监听 ' + host + ':' + port));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => app.close().catch(() => process.exitCode = 1));
}
