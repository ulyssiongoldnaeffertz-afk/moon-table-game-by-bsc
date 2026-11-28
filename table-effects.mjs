// Only public events enter this projection. Night actions and secret mission ballots
// have separate renderers in their owner's panel.
const winners = { wolf: '狼人胜利', good: '好人胜利', evil: '邪恶阵营胜利', draw: '本局平局', aborted: '对局中止' };
const durations = { night: 2150, dawn: 2450, hunter: 2100, shot: 2200, eclipse: 2200, blade: 2150, crown: 2300 };

export function publicScenes(previous, current) {
  if (!current || !previous || current.id !== previous.id) return [];
  const seen = new Set(previous.recent.map(e => JSON.stringify(e)));
  const fresh = current.recent.filter(e => e.visible === true && !seen.has(JSON.stringify(e)));
  const name = id => current.players.find(p => p.id === id)?.name ?? '未知座位';
  const scenes = [];
  const add = (kind, title, detail = '', extra = {}) => scenes.push({ kind, title, detail, duration: (durations[kind] ?? 1650) + 1000, ...extra });
  if (current.phase === 'sheriff_signup' && previous.phase !== current.phase) add('badge', '警长竞选开始', '想当警长的玩家可以报名上警');
  for (const e of fresh) {
    switch (e.kind) {
      case 'night': add('night', '天黑，请闭眼', '第 ' + e.day + ' 夜'); break;
      case 'dawn': add('dawn', '天亮了', e.dead.length ? e.dead.map(name).join('、') + ' 出局' : '昨夜是平安夜', { delay: 500 }); break;
      case 'hunter_reveal': add('hunter', '猎人翻牌', name(e.actor)); break;
      case 'day_shot': {
        const target = current.players.find(p => p.id === e.target);
        add('shot', target ? '猎人开枪' : '猎人收枪', target ? name(e.target) + ' 出局' : '本次放弃开枪', { target: target && { name: target.name, avatar: target.avatar } });
        break;
      }
      case 'self_destruct': add('eclipse', '狼人自爆', name(e.actor)); break;
      case 'exile': add('exile', '放逐结果', name(e.target) + ' 被流放'); break;
      case 'no_exile': add('exile', '放逐结果', '本轮无人被流放'); break;
      case 'sheriff_elected': add(e.target ? 'badge' : 'broken', e.target ? '警徽授予' : '本局无警长', e.target ? name(e.target) : '本局不设警长'); break;
      case 'badge_transfer': add(e.target ? 'badge' : 'broken', e.target ? '警徽移交' : '警徽撕毁', e.target ? name(e.actor) + ' → ' + name(e.target) : '警徽已退出本局'); break;
      case 'lady_inspect': add('lake', '湖中仙女移交', name(e.actor) + ' → ' + name(e.target)); break;
      case 'mission_result': {
        // Build anonymous cards solely from published counts, independent of seat order.
        const cards = [...Array(e.success).fill('success'), ...Array(e.fail).fill('fail')];
        let seed = e.at >>> 0;
        for (let i = cards.length - 1; i > 0; i--) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const j = Math.floor((seed / 2 ** 32) * (i + 1));
          [cards[i], cards[j]] = [cards[j], cards[i]];
        }
        const delay = 500 + (cards.length - 1) * 95 + 750;
        add('mission', '第 ' + e.round + ' 项任务', e.passed ? '任务成功' : '任务失败', { cards, delay, duration: delay + 2720, tally: e.success + ' 张成功 · ' + e.fail + ' 张失败' });
        break;
      }
      case 'assassination_open': add('blade', '刺杀时刻', '刺客将指认梅林'); break;
      case 'assassination': add('blade', e.hit ? '刺客命中梅林' : '梅林躲过刺杀', name(e.target)); break;
      case 'finish': add('crown', winners[e.winner] || '对局结束', current.type === 'wolf' ? '月下圆桌 · 狼人杀' : '月下圆桌 · 阿瓦隆', { outcome: e.winner }); break;
    }
  }
  return scenes;
}

const paths = {
  night: '<path d="M61 20a30 30 0 1 0 19 40A28 28 0 0 1 61 20Z"/><path d="m74 26 1.7 5.3 5.3 1.7-5.3 1.7L74 40l-1.7-5.3L67 33l5.3-1.7Z"/>',
  dawn: '<path d="M16 64h68M23 70h26m9 0h17M32 59a18 18 0 1 1 36 0M50 19v11m-28 1 8 9m48-9-8 9M13 50l10 3m64-3-10 3"/>',
  hunter: '<circle cx="50" cy="50" r="25"/><circle cx="50" cy="50" r="15"/><path d="M50 11v24m0 30v24M11 50h24m30 0h24"/><circle cx="50" cy="50" r="3"/>',
  eclipse: '<circle cx="50" cy="50" r="28"/><path d="M57 23a27 27 0 0 0 12 47 28 28 0 0 1-12-47Zm-23 57 8-13 8-4 8-17-1 18-9 5-6 12"/>',
  badge: '<path d="m50 13 11 20 23 4-16 18 3 24-21-10-21 10 3-24-16-18 23-4Z"/><path d="m50 26 7 14 16 2-11 12 2 14-14-6-14 6 2-14-11-12 16-2Z"/><circle cx="50" cy="50" r="7"/>',
  broken: '<path class="fx-shard-a" d="M50 14 39 34l-23 4 16 17-3 24 18-9-2-15 9-7-10-6 8-15Z"/><path class="fx-shard-b" d="m56 24 6 10 22 4-16 17 3 24-20-9-2-13 12-9-12-7Z"/>',
  exile: '<path d="m50 12 32 19v38L50 88 18 69V31Z"/><path d="m50 21 24 14v30L50 79 26 65V35Z"/><path d="m38 38 24 24m0-24L38 62"/>',
  lake: '<path d="M50 14c-5 14-18 25-18 37a18 18 0 0 0 36 0c0-12-13-23-18-37Z"/><path d="M41 48q-3 11 8 14M31 65c-23 7-10 17 19 17s42-10 19-17M18 71c-19 14 4 18 32 18s51-4 32-18"/>',
  blade: '<path d="M76 15 66 42 43 64l-8-8 23-24Z"/><path d="m39 60 31-36m-45 25 25 25m-13-13-19 18 4 4 18-19m-25 11 9 9"/>',
  crown: '<path d="m15 34 19 14 16-25 16 25 19-14-9 36H24Zm10 42h50M32 61h36"/><path d="m50 43 5 8-5 8-5-8Z"/><circle cx="15" cy="29" r="3"/><circle cx="85" cy="29" r="3"/>',
  truce: '<path d="M22 50h56M31 40l19-18 19 18M31 60l19 18 19-18"/><circle cx="50" cy="50" r="28" stroke-dasharray="27 9"/>',
  chalice: '<path d="M34 25h32l-4 20q-2 13-12 16-10-3-12-16Zm-1 5H22q1 19 16 19m29-19h11q-1 19-16 19M50 61v11m-14 6q14-12 28 0Z"/>',
  fracture: '<path d="m51 13-9 24 11 8-17 22 16-10-3 31 16-42-13-7 9-19Z"/>',
  inspect: '<circle cx="50" cy="44" r="24"/><path d="M34 75h32l-8-9H42Zm2-33q2-11 14-13"/>',
  potion: '<path d="M43 19h14v7h-3v11l16 24q6 13-8 13H38q-14 0-8-13l16-24V26h-3Zm-8 36q8-5 15 0t15 0"/><circle cx="48" cy="62" r="2"/>',
  guard: '<path d="M50 17 73 28v23Q71 70 50 83 29 70 27 51V28Zm0 9 14 7v18q0 11-14 21-14-10-14-21V33Z"/>',
  bite_vote: '<path d="m25 30 16 9 9-11 9 11 16-9-6 29-19 19-19-19Zm13 19 7 5m17-5-7 5m-10 8 5 6 5-6"/>'
};
export function effectIcon(kind) {
  return '<svg viewBox="0 0 100 100" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">' + (paths[kind] ?? paths.hunter) + '</svg>';
}

export function createPublicStage(dialog, { escape, avatarImage, simplified, cue }) {
  let queue = [], timers = [];
  function reset() {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    queue = [];
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }
  dialog.addEventListener('click', reset);
  dialog.addEventListener('cancel', event => { event.preventDefault(); reset(); });
  function next() {
    const scene = queue.shift();
    if (!scene) { reset(); return; }
    const reduced = simplified();
    const delay = scene.delay ? reduced ? 500 : scene.delay : 0;
    const duration = reduced ? delay + (scene.cards ? 3220 : 2890) : scene.duration;
    dialog.dataset.scene = scene.kind;
    dialog.dataset.simple = String(reduced);
    dialog.dataset.outcome = scene.outcome ?? '';
    const neutral = ['draw', 'aborted'].includes(scene.outcome);
    const cards = !reduced && scene.cards?.map(card => '<span class="fx-card"><i><b class="fx-back">✧</b><b class="fx-face ' + card + '">' + effectIcon(card === 'success' ? 'chalice' : 'fracture') + '<small>' + (card === 'success' ? '成功' : '失败') + '</small></b></i></span>').join('');
    const mark = scene.target ? '<span class="fx-target">' + avatarImage(scene.target.avatar, scene.target.name) + '</span>' : '';
    const artwork = cards ? '<div class="fx-cards" aria-hidden="true">' + cards + '</div>' :
      '<div class="fx-seal" aria-hidden="true"><span class="fx-orbit"></span><span class="fx-orbit inner"></span>' + mark + '<span class="fx-glyph">' + effectIcon(neutral ? 'truce' : scene.kind) + '</span></div>';
    const scenery = reduced ? '' : '<div class="fx-landscape"></div><div class="fx-light"></div><div class="fx-dust"></div><div class="fx-frame"></div>';
    dialog.innerHTML = '<div class="fx-curtain">' + scenery + '<div class="fx-composition">' + (reduced ? '' : artwork) +
      '<h2>' + escape(scene.title) + '</h2><p class="fx-result" role="status"></p></div>' +
      '<button type="button" class="fx-skip">轻触空白处跳过</button></div>';
    if (!dialog.open) dialog.showModal();
    const reveal = () => {
      dialog.querySelector('.fx-result').textContent = scene.tally ? scene.detail + ' · ' + scene.tally : scene.detail;
      if (scene.kind === 'dawn' || (scene.kind === 'shot' && scene.target)) cue(true);
    };
    if (delay) timers.push(setTimeout(reveal, delay)); else reveal();
    timers.push(setTimeout(next, duration));
  }
  return { reset, play(game, scenes) {
    if (!scenes.length) return;
    if (dialog.open && dialog.dataset.game === game) {
      queue.push(...scenes);
      return;
    }
    reset();
    dialog.dataset.game = game;
    queue = scenes.slice();
    next();
  } };
}
