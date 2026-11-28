import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningDeck, shuffledOptions } from './learning.mjs';
import { ROLE_GUIDE, LEARNING, IDENTITY_TIPS } from './learning-data.mjs';
import { ROLES, WOLF_KEYS } from './game-data.mjs';

const memory = () => { const data = new Map(); return { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) }; };

test('全14角色具备四阶角色引导(L1-L4)、四大页面≥1:10不重复小课堂文本池及10条白话身份卡提示', () => {
  const allRoles = Object.keys(ROLES);
  assert.equal(allRoles.length, 14);
  assert.deepEqual(Object.keys(ROLE_GUIDE).sort(), allRoles.slice().sort());
  assert.deepEqual(Object.keys(LEARNING).sort(), allRoles.slice().sort());

  let totalItems = 0;
  for (const role of allRoles) {
    const guide = ROLE_GUIDE[role];
    for (const tier of ['l1', 'l2', 'l3']) {
      assert.ok(guide[tier]?.title && guide[tier]?.body?.length > 10, role + '.' + tier);
    }
    assert.equal(guide.l4?.items?.length, 3, role + '.l4');

    const pool = LEARNING[role];
    for (const page of ['intros', 'strategies', 'terms', 'speeches']) {
      const rows = pool[page];
      assert.ok(Array.isArray(rows) && rows.length >= 10, `${role}.${page} should have >= 10 items, got ${rows?.length}`);
      assert.equal(new Set(rows.map(r => JSON.stringify(r))).size, rows.length, `duplicate in ${role}.${page}`);
      totalItems += rows.length;
    }
    assert.equal(new Set(pool.terms.map(r => r.term)).size, pool.terms.length, role + ' unique terms');
    if (WOLF_KEYS.includes(role)) {
      assert.ok(pool.terms.some(t => t.term === '拍刀' && t.priority), role + ' priority 拍刀');
      assert.ok(pool.terms.some(t => t.term === '绑票' && t.priority), role + ' priority 绑票');
    } else {
      assert.ok(pool.terms.some(t => t.term === '保护轮' && t.priority), role + ' priority 保护轮');
    }
    for (const sp of pool.speeches) {
      assert.ok(sp.scene && sp.tip && sp.sample && sp.avoid, role + ' speech fields');
    }
    assert.equal(IDENTITY_TIPS[role].length, 10);
    assert.equal(new Set(IDENTITY_TIPS[role]).size, 10);
  }
  assert.ok(totalItems >= 560, `total LEARNING items should be >= 560, got ${totalItems}`);
});

test('随机牌堆按角色×页面独立洗牌，跨轮不重复、同阶段稳定、跨周期首尾避重', () => {
  for (const rng of [() => 0, () => .5, () => .999999]) {
    const deck = createLearningDeck({ rng });
    const items = Array.from({ length: 10 }, (_, i) => i);
    const first = items.map((_, i) => deck.draw('seer:speeches', items, 'night' + i));
    assert.equal(new Set(first).size, 10);
    assert.equal(deck.draw('seer:speeches', items, 'night9'), first[9]);
    assert.notEqual(deck.draw('seer:speeches', items, 'night10'), first[9]);
  }
});

test('刷新恢复本阶段内容、换一条消耗未读内容，不影响其他页面槽位', () => {
  const storage = memory(); const rows = ['一', '二', '三', '四'];
  const one = createLearningDeck({ storage, rng: () => .42 });
  const original = one.draw('merlin:intros', rows, 'game1:round1');
  const other = one.draw('merlin:speeches', rows, 'game1:round1');
  const renewed = one.draw('merlin:intros', rows, 'game1:round1', true);
  assert.notEqual(renewed, original);
  const reloaded = createLearningDeck({ storage });
  assert.equal(reloaded.draw('merlin:intros', rows, 'game1:round1'), renewed);
  assert.equal(reloaded.draw('merlin:speeches', rows, 'game1:round1'), other);
  const following = reloaded.draw('merlin:intros', rows, 'game1:round2');
  assert.ok(![renewed, original].includes(following));
  const saved = storage.getItem('moon.learning.v3');
  assert.ok(!saved.includes('game1'));
  assert.ok(!saved.includes('一'));
});

test('存储禁用、文本池更新、单条文本与无效缓存都有明确处理', () => {
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  const deck = createLearningDeck({ storage: blocked });
  assert.equal(deck.draw('single', ['only'], 'one'), 'only');
  assert.equal(deck.draw('single', ['only'], 'two'), 'only');
  assert.throws(() => deck.draw('empty', [], 'x'), /不能为空/);
  const storage = memory(); const prior = createLearningDeck({ storage }); prior.draw('x', ['a', 'b'], '1');
  const updated = createLearningDeck({ storage }); assert.ok(['c', 'd', 'e'].includes(updated.draw('x', ['c', 'd', 'e'], '2')));
  storage.setItem('moon.learning.v3', 'null'); assert.equal(createLearningDeck({ storage }).draw('x', ['safe'], 'x'), 'safe');
});

test('策略内嵌情境题选项随机排列后，正确答案与解释保持对应', () => {
  for (const role of WOLF_KEYS) {
    for (const s of LEARNING[role].strategies) {
      if (!s.options) continue;
      const shuffled = shuffledOptions(s, () => .3);
      assert.equal(shuffled.filter(r => r.correct).length, 1);
      assert.equal(shuffled.find(r => r.correct).text, s.options[s.answer]);
      assert.deepEqual(shuffled.map(r => r.text).sort(), s.options.slice().sort());
    }
  }
});
