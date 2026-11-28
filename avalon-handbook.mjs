import { AVALON_TASKS, PHASE_NAMES, ROLES } from './game-data.mjs';

const playbook = {
  merlin: '第一轮先听队长为什么选人。想换下一名可疑队员时，可以从大家都看见的票型讲起。即使某人没出现在你的情报里，板子里若有莫德雷德，也要继续观察。',
  percival: '候选中只有一人是真梅林。记下他们分别支持过哪些队伍，再与任务结果对照。公开讨论名单的理由，把候选座位留在自己手机上。',
  loyal: '第一轮没有线索也可以发言。先问队长为什么选这几位，记下答复。下一轮若换了一个人，就比较换人前后的名单、票型和结果。',
  morgana: '派西维尔会同时看见你和梅林。提名前先给出一条可以事后复核的判断，让对方有理由信任你。把谁在保护谁留给刺客观察。',
  mordred: '梅林开局看不到你。若第一轮选择出成功牌，留意之后谁把你纳入信任范围。队伍换人时，提前想好支持新名单的理由。',
  oberon: '你和其他邪恶玩家互不认识。先用公开的组队票和失败牌数推测同伴，再决定是否破坏任务。梅林仍能看见你的阵营。',
  assassin: '从第一轮起记下谁总能避开危险队伍，也问一句对方凭什么判断。三次任务成功后，回看这些人的最早发言，再选定梅林并确认刺杀。',
  minion: '先记住手机上可互认的同伴。上车前想好要保住信任还是争取一次失败；如果多名坏人同在队内，多张失败牌会给好人更多线索。'
};

function paragraphs(items) {
  return items.map(([label, copy]) => '<section class="handbook-entry"><h3>' + label + '</h3><p>' + copy + '</p></section>').join('');
}

export function boardRoles(roles) {
  const counts = new Map();
  for (const key of roles) counts.set(key, (counts.get(key) || 0) + 1);
  return [...counts].map(([key, count]) => {
    const r = ROLES[key];
    return '<details class="handbook-role"><summary>' + r.name + ' × ' + count +
      '<small>' + r.side + '阵营</small></summary>' + paragraphs([
        ['你知道什么', r.ability], ['怎样获胜', r.goal], ['坐上圆桌后', playbook[key]], ['容易忽略', r.tip]
      ]) + '</details>';
  }).join('');
}

function guidance(s) {
  const { phase, avalon: a, me } = s.game;
  const id = s.self.id;
  switch (phase) {
    case 'identity': return me.confirmed ? '你已确认身份，等大家看完牌即可开始。' : '单独翻开身份卡，看完角色和初始情报后，点「确认身份」。';
    case 'nomination': return a.leader === id ? '轮到你当队长。听完建议后选满 ' + a.taskSize + ' 名队员，再提交名单。你可以把自己选进去。' : '队长正在选 ' + a.taskSize + ' 名队员。你可以在线下推荐人选，说说想通过这次任务验证什么。';
    case 'team_vote': return me.teamVote ? '你的票已锁定。等全桌投完，再去记录里看每个人投了什么。' : '所有人都要投票，包括队长和没有入队的人。看清整份名单，再选同意或反对并提交。';
    case 'mission': return !a.team.includes(id) ? '你不在本次队伍里，无需出牌。记下名单，等系统公开总牌数。' : me.card ? '你的任务牌已锁定。等队友提交，牌面只按总数公布。' : '你在队伍里。单独看手机，选择角色允许的任务牌并提交。';
    case 'mission_result': return '看本轮失败牌数，再和这轮的失败门槛比较。记下队伍成员，准备讨论下一步。';
    case 'lady_lake': return a.lady.holder === id ? '标记在你手中。选择一名可查验的玩家并确认，独自查看结果。' : '等待持有者查验。你可以听对方怎么描述结果，手机只向查验者展示阵营。';
    case 'lady_result': return a.lady.viewer === id ? '独自查看查验结果，然后点继续。标记已交给被查验的人。' : '查验已经完成，等待下一轮提名。';
    case 'assassination': return '好人已完成三次任务。全桌等待刺客在自己的手机上选择目标并确认。';
  }
}

export function handbookPage(tab, s, escape, privateScreen) {
  const g = s.game, a = g.avalon;
  if (tab === 'role' && !privateScreen) {
    const role = ROLES[g.me.role], intel = g.me.intel;
    const known = intel?.players.map(id => {
      const seat = g.players.findIndex(p => p.id === id);
      return seat < 0 ? '' : (seat + 1) + ' 号 · ' + escape(g.players[seat].name);
    }).filter(Boolean);
    return paragraphs([[role.name + ' · ' + role.side + '阵营', role.goal], ['你的能力', role.ability],
      ...(intel ? [[escape(intel.label), known.join('、') || '本局没有可识别的同伴。']] : []),
      ['第一步怎么做', role.how], ['线下可以这样玩', playbook[g.me.role]], ['记住这一点', role.tip]]);
  }
  if (tab === 'strategy') return paragraphs([
    ['问队长一个具体的问题', '可以先问：“上一队是 1、2 号，这次为什么把 2 号换成 3 号？” 先听换人的理由，任务结束后再回来核对。'],
    ['分开看组队票与任务牌', '组队票公开、任务牌匿名。例如 1、2、3 号队伍出了一张失败，只能确定队里至少有一名邪恶玩家。投票同意的人也可能只是判断失误。'],
    ['成功的队伍也值得复盘', '邪恶队员可以出成功牌。保留一份比较过的名单，比每轮换掉所有人更容易看出差别。'],
    ['留意否决次数', '同一任务已被否决四次时，再反对且名单未通过，邪恶阵营就会立即获胜。投票前先讨论这支队伍能不能接受。']
  ]);
  return paragraphs([
    [PHASE_NAMES[g.phase] + ' · 现在怎么做', privateScreen ? '手机已遮屏。回到圆桌后可查看你的行动提示。' : guidance(s)],
    ['这局怎样赢', '你们分为好人和邪恶两个阵营，身份保密。好人需要成功完成三次任务，再让梅林躲过刺杀。邪恶可以让三次任务失败、让同一任务的五支提名队伍连续被否决，或在最后刺中梅林。'],
    ['每一轮怎么走', '① 队长提名队员，可以选自己。② 全桌讨论并投组队票，超过半数同意才通过，平票也算否决。③ 通过后只有队员秘密出牌，好人只能出成功，邪恶可以选成功或失败。④ 看完结果，若对局继续，由下一位队长提名。'],
    ['本桌的任务人数', '从第一轮到第五轮依次需要 ' + AVALON_TASKS[g.players.length].join('、') + ' 人。当前是第 ' + a.round + ' 轮，需要 ' + a.taskSize + ' 人。' +
      (g.players.length >= 7 ? '第四轮要有两张失败牌才会失败，其他轮次一张就够。' : '本局每一轮只要出现一张失败牌，任务就失败。')],
    ...(a.lady ? [['湖中仙女怎么用', '若游戏继续，在第二、三、四轮任务结算后，持有者可私下查看一人的阵营。不能查自己或曾使用标记的人。标记随后交给被查者。']] : []),
    ['第一次发言', '可以从一句话开始：“我同意这队，因为我想看看加入 3 号之后结果会不会变。” 不确定时也可以直接问规则。把你的身份卡和任务牌留在自己手机上。']
  ]);
}

// Native modal dialogs make buttons outside them inert. Move the same launcher
// into the latest open dialog and promote it above that dialog's clipped content.
export function installHandbook({ launcher, reader, state, escape, afterClose }) {
  const stack = [];
  const panel = reader.querySelector('[data-handbook-content]');
  let tab = 'basic', context = '';
  const eligible = s => s?.self && s.game?.type === 'avalon' && s.game.phase !== 'ended';
  const masked = () => document.body.dataset.private === 'true';
  function place() {
    const host = stack.filter(d => d.open).at(-1) || document.body;
    if (launcher.parentNode !== host) host.append(launcher);
    launcher.hidden = host.id === 'match-opening' || !eligible(state());
    if (launcher.showPopover && !launcher.hidden && !launcher.matches(':popover-open')) launcher.showPopover();
    if (launcher.hidden) launcher.hidePopover?.();
    launcher.textContent = reader.open ? '收起引导' : '新手引导';
    launcher.setAttribute('aria-expanded', String(reader.open));
  }
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type !== 'attributes') continue;
      const i = stack.indexOf(r.target);
      if (i >= 0) stack.splice(i, 1);
      if (r.target.open) stack.push(r.target);
    }
    place();
  });
  for (const d of document.querySelectorAll('dialog')) observer.observe(d, { attributes: true, attributeFilter: ['open'], childList: true });
  function refresh() {
    const s = state();
    if (!eligible(s) || context !== [s.game.id, s.self.id].join('/')) close();
    if (reader.open) {
      if (masked() && tab === 'role') tab = 'basic';
      for (const b of reader.querySelectorAll('[data-guide-tab]')) {
        b.setAttribute('aria-pressed', String(b.dataset.guideTab === tab));
        b.disabled = b.dataset.guideTab === 'role' && masked();
      }
      const html = handbookPage(tab, s, escape, masked());
      if (panel.innerHTML !== html) panel.innerHTML = html;
    }
    place();
  }
  function close() {
    if (!reader.open) return;
    reader.close();
    tab = 'basic';
    panel.replaceChildren();
  }
  launcher.addEventListener('click', event => {
    event.stopPropagation();
    if (reader.open) { close(); return; }
    const s = state();
    if (!eligible(s)) return;
    context = [s.game.id, s.self.id].join('/');
    tab = 'basic';
    reader.showModal();
    refresh();
    reader.scrollTop = 0;
  });
  reader.addEventListener('click', event => {
    if (event.target.closest('[data-guide-close]')) close();
    const b = event.target.closest('[data-guide-tab]');
    if (b && !b.disabled) { tab = b.dataset.guideTab; refresh(); reader.scrollTop = 0; }
  });
  reader.addEventListener('cancel', e => { e.preventDefault(); close(); });
  reader.addEventListener('close', () => { if (!reader.open) { place(); afterClose(); } });
  return { refresh, close };
}
