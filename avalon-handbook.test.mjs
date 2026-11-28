import assert from 'node:assert/strict';
import test from 'node:test';
import { AVALON_COUNTS, AVALON_PRESETS, ROLES } from './game-data.mjs';
import { boardInfo, freshRoom, startGame, viewGame } from './rules.mjs';
import { boardRoles, handbookPage } from './avalon-handbook.mjs';

test('各人数与合法预设只展示本局角色，公共教程和遮屏不会展开私人情报', () => {
  const covered = new Set();
  for (const count of Object.keys(AVALON_COUNTS).map(Number)) {
    for (const preset of Object.keys(AVALON_PRESETS)) {
      const room = freshRoom('avalon', 1);
      room.seats = Array.from({ length: count }, (_, i) => ({ id: 'p' + i, name: '昵称' + i }));
      room.config.preset = preset;
      const board = boardInfo(room);
      if (board.error) continue;
      startGame(room, 1000);
      for (const p of room.game.players) {
        covered.add(p.role);
        const game = viewGame(room, p.id, []);
        const s = { game, self: { id: p.id } };
        assert.deepEqual(game.avalon.roles, board.roles.slice().sort());
        const details = boardRoles(game.avalon.roles);
        assert.equal((details.match(/<summary>/g) ?? []).length, new Set(board.roles).size);
        for (const key of new Set(board.roles)) {
          assert.ok(details.includes(ROLES[key].name + ' × ' + board.roles.filter(r => r === key).length));
        }
        const privatePage = handbookPage('role', s, String, false);
        assert.ok(privatePage.includes(ROLES[p.role].name + ' · ' + ROLES[p.role].side));
        for (const id of game.me.intel?.players ?? []) assert.ok(privatePage.includes(room.seats.find(v => v.id === id).name));
        for (const page of [handbookPage('basic', s, String, false), handbookPage('strategy', s, String, false), handbookPage('role', s, String, true)]) {
          assert.ok(!page.includes('你的能力') && !page.includes('昵称'));
        }
      }
    }
  }
  assert.equal(covered.size, 8);
});

test('悬浮入口跟随最上层弹窗、演出换页、遮屏与离座', async t => {
  const { installHandbook } = await import('./avalon-handbook.mjs');
  class Element extends EventTarget {
    dataset = {};
    open = false;
    innerHTML = '';
    setAttribute() {}
    querySelector() { return panel; }
    querySelectorAll() { return tabs; }
    append(child) { child.parentNode = this; child.popoverOpen = false; }
    showPopover() { this.popoverOpen = true; }
    hidePopover() { this.popoverOpen = false; }
    matches() { return this.popoverOpen; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    replaceChildren() { this.innerHTML = ''; }
  }
  const [body, reader, identity, ceremony, launcher, panel, opening] = Array.from({ length: 7 }, () => new Element());
  opening.id = 'match-opening';
  const tabs = ['basic', 'strategy', 'role'].map(key => {
    const el = new Element();
    el.dataset.guideTab = key;
    return el;
  });
  let observed;
  globalThis.document = { body, querySelectorAll: () => [reader, identity, ceremony, opening] };
  globalThis.MutationObserver = class { constructor(fn) { observed = fn; } observe() {} };
  t.after(() => { delete globalThis.MutationObserver; delete globalThis.document; });
  const room = freshRoom('avalon', 1);
  room.seats = Array.from({ length: 5 }, (_, i) => ({ id: 'p' + i, name: '玩家' + i }));
  startGame(room, 1);
  let s = { self: room.seats[0], game: viewGame(room, 'p0', []) };
  const ui = installHandbook({ launcher, reader, state: () => s, escape: String, afterClose() {} });
  const changed = target => observed([{ type: 'attributes', target }]);
  const check = node => {
    assert.equal(launcher.parentNode, node);
    assert.equal(launcher.hidden, false);
    assert.equal(launcher.popoverOpen, true);
  };
  ui.refresh();
  check(body);
  opening.showModal(); changed(opening);
  assert.ok(launcher.hidden && !launcher.popoverOpen);
  opening.close(); changed(opening); check(body);
  identity.showModal(); changed(identity); check(identity);
  ceremony.showModal(); changed(ceremony); check(ceremony);
  launcher.parentNode = null;
  observed([{ type: 'childList', target: ceremony }]); check(ceremony);
  launcher.dispatchEvent(new Event('click'));
  changed(reader); check(reader);
  assert.ok(reader.open && panel.innerHTML.includes('这局怎样赢'));
  const clickRole = new Event('click');
  tabs[2].closest = selector => selector === '[data-guide-tab]' ? tabs[2] : null;
  Object.defineProperty(clickRole, 'target', { value: tabs[2] });
  reader.dispatchEvent(clickRole);
  assert.ok(panel.innerHTML.includes('你的能力'));
  body.dataset.private = 'true';
  ui.refresh();
  assert.ok(tabs[2].disabled && !panel.innerHTML.includes('你的能力'));
  launcher.dispatchEvent(new Event('click'));
  changed(reader); check(ceremony);
  assert.ok(!reader.open && !panel.innerHTML);
  ceremony.close(); changed(ceremony); check(identity);
  identity.close(); changed(identity); check(body);
  s = null;
  ui.refresh();
  assert.ok(launcher.hidden && !launcher.popoverOpen);
});
