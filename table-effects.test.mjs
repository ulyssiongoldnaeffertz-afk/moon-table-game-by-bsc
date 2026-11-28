import test from 'node:test';
import assert from 'node:assert/strict';
import { publicScenes, createPublicStage } from './table-effects.mjs';

const before = { id: 'g', type: 'wolf', phase: 'night_two', recent: [], players: [{ id: 'p', name: '2号', avatar: 'cat' }] };
function frame(events, extra = {}) {
  return { ...before, recent: events.map(e => ({ visible: true, at: 100, ...e })), ...extra };
}
test('同批公开事件依序演出，重复快照与重连不重播', () => {
  const now = frame([{ kind: 'dawn', dead: ['p'] }, { kind: 'hunter_reveal', actor: 'p' }]);
  assert.deepEqual(publicScenes(before, now).map(s => s.kind), ['dawn', 'hunter']);
  assert.deepEqual(publicScenes(now, now), []);
  assert.deepEqual(publicScenes(null, now), []);
  assert.deepEqual(publicScenes(before, { ...now, id: 'other' }), []);
});
test('私密动作与死亡原因不进入公开镜头，破晓统一留白', () => {
  const deaths = cause => frame([{ kind: 'night_resolution', visible: false, deaths: [{ id: 'p', cause }] }, { kind: 'dawn', dead: ['p'] }]);
  const a = publicScenes(before, deaths('bite')), b = publicScenes(before, deaths('poison'));
  assert.deepEqual(a, b);
  assert.equal(a[0].delay, 500);
  assert.equal(publicScenes(before, frame([{ kind: 'lady_result', visible: false, camp: '邪恶' }])).length, 0);
});
test('任务逐张匿名揭晓，各端牌序相同且与玩家出牌归属无关', () => {
  const event = { kind: 'mission_result', round: 4, success: 3, fail: 2, passed: false };
  const project = team => publicScenes(before, frame([{ ...event, team }]))[0];
  const a = project(['P1','P2','P3','P4','P5']);
  assert.deepEqual(a, project(['P5','P3','P2','P1','P4']));
  assert.equal(a.cards.filter(c => c === 'fail').length, 2);
  assert.equal(a.cards.length, 5);
  assert.ok(a.delay >= 500 && a.delay < a.duration);
});
test('公开场景使用各自的道具与节奏，仙女移交不带阵营', () => {
  const kinds = ['night','hunter_reveal','day_shot','self_destruct','exile','sheriff_elected','badge_transfer','badge_transfer','lady_inspect','assassination_open','assassination','finish'];
  const events = kinds.map((kind,i) => ({ kind, target: i === 7 ? null : 'p', actor:'p', winner:'good', camp:'PRIVATE', day:1 }));
  const result = publicScenes(before, frame(events, { phase: 'sheriff_signup' }));
  assert.deepEqual(result.map(s => s.kind), ['badge','night','hunter','shot','eclipse','exile','badge','badge','broken','lake','blade','blade','crown']);
  assert.ok(result.every(s => s.duration >= 2650 && s.duration <= 3450));
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

function stageFixture(t) {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const listeners = {}, result = { textContent:'' };
  const dialog = {
    dataset:{}, open:false, innerHTML:'',
    addEventListener(event,fn) { listeners[event] = fn; },
    querySelector() { return result; },
    replaceChildren() { result.textContent = ''; this.innerHTML = ''; },
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
  return { dialog, listeners, result };
}

test('破晓首次半秒无死讯，点击跳过整批，精简模式照常交付结果', t => {
  const { dialog, listeners, result } = stageFixture(t);
  let reduced = false, cues = 0;
  const stage = createPublicStage(dialog, { escape:String,avatarImage:()=>'',simplified:()=>reduced,cue:()=>cues++ });
  const scenes = publicScenes(before,frame([{ kind:'dawn',dead:['p'] },{ kind:'hunter_reveal',actor:'p' }]));
  stage.play('wolf',scenes);
  t.mock.timers.tick(499);
  assert.equal(result.textContent,'');
  t.mock.timers.tick(1);
  assert.equal(result.textContent,'2号 出局');
  assert.equal(cues,1);
  listeners.click();
  t.mock.timers.tick(4000);
  assert.equal(dialog.open,false);
  reduced = true;
  stage.play('wolf',scenes.slice(0,1));
  assert.equal(dialog.dataset.simple,'true');
  t.mock.timers.tick(500);
  assert.equal(result.textContent,'2号 出局');
  t.mock.timers.tick(2890);
  assert.equal(dialog.open,false);
});

test('跨快照连续到达的镜头保留当前揭晓时长，跳过会清理队列', t => {
  const { dialog, listeners, result } = stageFixture(t);
  const stage = createPublicStage(dialog, { escape: String, avatarImage: () => '', simplified: () => false, cue() {} });
  const [dawn, crown] = publicScenes(before, frame([{ kind: 'dawn', dead: [] }, { kind: 'finish', winner: 'good' }]));
  stage.play('wolf', [dawn]);
  t.mock.timers.tick(230);
  stage.play('wolf', [crown]);
  assert.equal(dialog.dataset.scene, 'dawn');
  t.mock.timers.tick(270);
  assert.equal(result.textContent, '昨夜是平安夜');
  t.mock.timers.tick(dawn.duration - 500);
  assert.equal(dialog.dataset.scene, 'crown');
  assert.equal(dialog.dataset.outcome, 'good');
  stage.play('wolf', [dawn]);
  listeners.click();
  t.mock.timers.tick(5000);
  assert.equal(dialog.open, false);
  assert.equal(dialog.innerHTML, '');
});

test('五张匿名任务牌翻完后显示票数并留足阅读时间，精简模式只渲染文字', t => {
  const { dialog, result } = stageFixture(t);
  let simple = false;
  const stage = createPublicStage(dialog, { escape: String, avatarImage: () => '', simplified: () => simple, cue() {} });
  const [scene] = publicScenes(before, frame([{ kind: 'mission_result', round: 4, success: 4, fail: 1, passed: true }]));
  for (simple of [false, true]) {
    stage.play('avalon', [scene]);
    assert.equal(dialog.innerHTML.includes('class="fx-cards"'), !simple);
    const delay = simple ? 500 : scene.delay;
    t.mock.timers.tick(delay - 1);
    assert.equal(result.textContent, '');
    t.mock.timers.tick(1);
    assert.equal(result.textContent, '任务成功 · 4 张成功 · 1 张失败');
    t.mock.timers.tick(simple ? 3219 : 2719);
    assert.equal(dialog.open, true);
    t.mock.timers.tick(1);
    assert.equal(dialog.open, false);
  }
});
