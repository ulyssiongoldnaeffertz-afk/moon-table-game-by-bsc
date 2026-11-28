// Single-writer atomic snapshots for CFS/NFS. SQLite WAL must stay on local disks.
// The container entrypoint holds an OS flock for this store's entire lifetime.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function openSnapshotStorage(directory) {
  const path = join(directory, 'moon-table.snapshot.json');
  let state = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { format: 1, rooms: {}, matches: {}, seats: {}, avalonPlayed: {} };
  if (state.format !== 1 || !state.rooms || !state.matches || !state.seats) throw new Error('持久化快照格式错误，请从备份恢复。');
  if (!state.avalonPlayed || typeof state.avalonPlayed !== 'object') state.avalonPlayed = {};
  const copy = value => value == null ? value : structuredClone(value);
  const allowed = (record, device, admin) => admin || (device && record.players.some(p => state.seats[p.id] === device));
  function persist(next) {
    const temporary = path + '.' + randomUUID() + '.tmp';
    let fd;
    try {
      fd = openSync(temporary, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify(next), 'utf8');
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      // Same-directory atomic replacement: readers see the old or the complete new snapshot.
      renameSync(temporary, path);
      state = next;
    } finally {
      if (fd !== undefined) closeSync(fd);
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }
  if (!existsSync(path)) persist(state);
  return {
    load(id) { return copy(state.rooms[id] ?? null); },
    save(room, archive, departures = [], startedAvalon = false) {
      const next = { ...state, rooms: { ...state.rooms }, seats: { ...state.seats } };
      for (const changed of [...departures, room]) {
        next.rooms[changed.id] = copy(changed);
        for (const seat of changed.seats) next.seats[seat.id] = seat.device;
      }
      if (archive && !state.matches[archive.id]) next.matches = { ...state.matches, [archive.id]: copy(archive) };
      if (startedAvalon) {
        next.avalonPlayed = { ...state.avalonPlayed };
        for (const seat of room.seats) next.avalonPlayed[seat.device] ??= room.game.startedAt;
      }
      persist(next);
    },
    hasPlayedAvalon(device) {
      if (!device) return false;
      if (Object.hasOwn(state.avalonPlayed, device)) return true;
      return Object.values(state.matches).some(r => r.type === 'avalon' && r.players.some(p => state.seats[p.id] === device));
    },
    list(device, admin, offset) {
      const sorted = Object.values(state.matches).filter(r => allowed(r, device, admin))
        .sort((a, b) => b.endedAt - a.endedAt || a.id.localeCompare(b.id));
      const rows = sorted.slice(offset, offset + 25).map(r => ({ id:r.id, room:r.room, type:r.type,
        started:r.startedAt, ended:r.endedAt, winner:r.outcome.winner }));
      return { rows, more: sorted.length > offset + 25 };
    },
    match(id, device, admin) {
      const record = state.matches[id];
      return record && allowed(record, device, admin) ? copy(record) : null;
    },
    health() { JSON.parse(readFileSync(path, 'utf8')); },
    close() {}
  };
}
