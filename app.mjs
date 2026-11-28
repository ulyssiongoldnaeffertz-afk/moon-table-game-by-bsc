import {
  AVALON_COUNTS, AVALON_PRESETS, AVALON_TASKS, GAMES, NIGHT_SCHEDULE, PHASE_NAMES,
  PRACTICE, ROLES, ROOM_STATUS, WOLF_BOARDS, WOLF_KEYS
} from './game-data.mjs';
import { boardRoles, installHandbook } from './avalon-handbook.mjs';
import { createPublicStage, publicScenes, effectIcon } from './table-effects.mjs';
import { patchHTML } from './dom.mjs';
import { createCompositionGuard } from './composition.mjs';
import { ROLE_GUIDE, LEARNING, IDENTITY_TIPS } from './learning-data.mjs';
import { createLearningDeck, shuffledOptions } from './learning.mjs';
import { ROLE_PRESENTATION, pickRoleIntro, portraitPath, portraitLayers } from './role-presentation.mjs';

let learningStorage;
try { learningStorage = sessionStorage; } catch {}
const learningDeck = createLearningDeck({ storage: learningStorage });
const learningOptions = new Map();
function lessonContext(g) {
  return g.type === 'wolf' ? g.id + ':night:' + g.day : g.id + ':round:' + (g.avalon?.round ?? 1);
}
function lesson(g, kind, renew = false) {
  const pool = LEARNING[g.me.role]?.[kind];
  if (!pool?.length) return null;
  return learningDeck.draw(g.me.role + ':' + kind, pool, lessonContext(g), renew);
}
function questionOptions(key, question) {
  const signature = key + ':' + JSON.stringify(question);
  if (!learningOptions.has(signature)) learningOptions.set(signature, shuffledOptions(question));
  return learningOptions.get(signature);
}

const $ = selector => document.querySelector(selector);
const root = $('#app');
const dialog = $('#dialog');
const dialogContent = $('#dialog-content');
const nightDialog = $('#night-dialog');
const nightContent = $('#night-content');
const openingDialog = $('#match-opening');
const network = $('#network');
const toast = $('#toast');
const nightPhases = ['night_one', 'night_two', 'night_wait'];
const uuidPattern = /^[a-f0-9-]{36}$/;
const labels = { good: '好人胜利', wolf: '狼人胜利', evil: '邪恶阵营胜利', draw: '平局', aborted: '对局中止' };
const causeNames = { bite: '狼刀', poison: '毒药', shot: '猎人开枪', exile: '白天放逐', self_destruct: '狼人自爆' };
const teamVotes = { yes: '同意', no: '反对' };
const cardNames = { success: '成功', fail: '失败' };
const phaseGuide = ['读取圆桌信息并进行夜间互动', '按当前页面提示完成操作或学习', '等待天亮，随后查看公共结果'];
const roomPattern = /^(wolf|avalon)-[123]$/;
const IDENTITY_GUIDE_COPY = '确认身份进入对局后，可在【角色引导】查看从入门到进阶的完整打法，或在【月下小课堂】查看角色打法推荐、术语科普与角色专属发言技巧。';
const NIGHT_GUIDE_PROMPTS = {
  seer: '查验前可以先看看【角色引导】',
  wolf: '落刀前可以先看看【角色引导】',
  witch: '用药前可以先看看【角色引导】',
  guard: '守护前可以先看看【角色引导】'
};

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function readLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem('moon.' + key)) ?? fallback; } catch { return fallback; }
}
function writeLocal(key, value) {
  try { localStorage.setItem('moon.' + key, JSON.stringify(value)); } catch { /* The current browser session remains playable. */ }
}

function button(label, action, { kind = '', value = '', disabled = false, pressed, type = 'button', focus = '' } = {}) {
  return `<button class="btn ${kind}" type="${type}"${action ? ' data-act="' + escape(action) + '"' : ''}${value === '' ? '' : ' data-value="' + escape(value) + '"'}${disabled ? ' disabled' : ''}${pressed === undefined ? '' : ' aria-pressed="' + pressed + '"'}${focus ? ' data-focus="' + escape(focus) + '"' : ''}>${escape(label)}</button>`;
}
const link = (label, target, kind = 'ghost') => `<a class="btn ${kind}" href="#${escape(target)}">${escape(label)}</a>`;
const back = (label, target) => `<a class="back-link" href="#${escape(target)}">‹ ${escape(label)}</a>`;
const badge = (label, tone = '') => `<span class="badge" data-tone="${tone}">${escape(label)}</span>`;
const chips = items => `<div class="chips">${items.map(text => `<span class="chip">${escape(text)}</span>`).join('')}</div>`;
const note = (text, tone = '') => `<p class="note ${tone}">${escape(text)}</p>`;
const loading = () => '<div class="loading" role="status">正在获取信息…</div>';
const title = (heading, text = '') => `<header class="page-head"><h1>${escape(heading)}</h1>${text ? '<p class="subtitle">' + escape(text) + '</p>' : ''}</header>`;
const statusBadge = status => badge(ROOM_STATUS[status], { idle: '', waiting: '', ready: 'warn', playing: 'good', ended: 'warn', resetting: 'danger' }[status]);
const selfRole = () => snapshot?.game?.me.role;
const mascot = (name, className = '', alt = '') => `<span class="mascot ${className}" data-figure="${name}">${particleOrbit}<img src="/assets/${name}.webp" alt="${alt}" width="400" height="400" decoding="async"></span>`;
const gameMascot = type => type === 'wolf' ? 'wolf' : 'knight';
const gameDescriptions = { wolf: '月色之下，谁藏起了獠牙？', avalon: '举起圣杯，找出圆桌上的暗影。' };
const emptyState = (heading, text, action = '') => `<div class="empty-state">${mascot('mooncat')}<h2>${escape(heading)}</h2><p class="muted small">${escape(text)}</p>${action}</div>`;
const CURRENT_VERSION = 'v4.0';
const VERSION_HISTORY = [
  ['v4.0', '月下开场与动态身份牌', '当前版本', [
    '高光全屏、阶段仪式、私密反馈和轻量交互四档动效，覆盖入夜、天亮、警徽、猎人、自爆、任务翻牌、仙女与刺杀。',
    '两套主题开场均播放五秒，可轻触空白处跳过。破晓与匿名任务牌先留白再揭晓。',
    '查验与用药只在本人操作弹窗显影。支持精简动效、系统减少动态效果、默认静音、可选触感和轻触跳过。14 位角色携专属道具登场，支持课堂重播、身份翻牌与一键遮屏。'
  ]],
  ['v3.6', '夜间大弹窗重构与 14 角色贴图', '', [
    '夜间三栏面板、窗内存活座位与桌外头像联动。支持临时收起、待行动重开、夜聊输入保护、锁定后的学习入口和最后 15 秒提示。',
    '14 张透明角色立绘和主题色，支持学习先导首播、跳过与重播。身份卡与遮屏联动，图片复用至终局画廊、公开特写和角色图鉴。'
  ]],
  ['v3.5', '边界规则修复与联机稳定性', '', [
    '修复首夜猎人遇警上自爆后的翻牌和遗言衔接、被毒狼人警上自爆的死亡归因，以及末狼被毒与猎人中刀的终局边界。清理旧猎人文案。',
    '优化房主跨房保留、人数变动后的配置确认、开发者口令验证与实时现场控场。'
  ]],
  ['v3.0', '高阶规则与移动端圆桌', '', [
    '加入警长竞选、1.5 票放逐、警徽流与移交、60 秒遗言，以及阿瓦隆的湖中仙女。',
    '按手机视口与安全区排列 12 席圆桌，新增三款软陶吉祥物，区分流放与夜亡。',
    '保护中文组合输入，按会话限流并异步验证后台口令，使用 CloudBase CFS 原子快照。校对 356 条学习资料。'
  ]],
  ['v2.0', '多人联机与小课堂扩充', '', [
    '引入 SSE 同步、私密身份裁剪、核心技能结算与 CloudBase 容器部署。',
    '小课堂从 228 条扩充到 356 条，覆盖双游戏 14 个角色及高阶术语。'
  ]]
];

const portraitCache = new Map();
function preloadPortrait(role, priority = 'low') {
  const src = portraitPath(role);
  if (!src || typeof Image !== 'function') return;
  const cached = portraitCache.get(role);
  if (cached) {
    if (priority === 'high') cached.fetchPriority = 'high';
    return;
  }
  const image = new Image();
  image.fetchPriority = priority;
  image.decoding = 'async';
  image.onerror = () => { portraitCache.delete(role); };
  portraitCache.set(role, image);
  image.src = src;
}

function rolesFor(type) {
  return Object.keys(ROLE_PRESENTATION).filter(role => WOLF_KEYS.includes(role) === (type === 'wolf'));
}

function portraitImage(role, className = '', { lazy = false, priority = 'auto' } = {}) {
  const src = portraitPath(role);
  return src ? `<img class="role-portrait ${className}" src="${src}" alt="" width="384" height="384" decoding="async"${lazy ? ' loading="lazy"' : ''}${priority === 'high' ? ' fetchpriority="high"' : ''}>` : '';
}

const particleOrbit = '<span class="particle-orbit" aria-hidden="true"><span></span></span>';

function portrait(role, className = '', options) {
  const image = portraitImage(role, className, options);
  return image ? `<span class="role-miniature" data-role="${role}">${particleOrbit}${image}</span>` : '';
}

// Keep the complete illustration visible while the two registered layers decode.
function livingPortrait(role, className) {
  const art = portraitLayers(role);
  if (simplifiedMotion()) {
    return `<div class="living-portrait ${className}" data-motif="${art.motif}" aria-hidden="true"><span class="celestial-ring"></span>${particleOrbit}${portraitImage(role, 'portrait-still', { priority: 'high' })}</div>`;
  }
  return `<div class="living-portrait ${className}" data-motif="${art.motif}" aria-hidden="true">
    <span class="celestial-ring"></span>${particleOrbit}
    <span class="portrait-motes"><i></i><i></i><i></i><i></i><i></i></span>
    <div class="portrait-figure" data-idle="${art.idleAnim}">
      ${portraitImage(role, 'portrait-composite', { priority: 'high' })}
      <img class="portrait-body" src="${art.body}" alt="" width="384" height="384" decoding="async">
      <img class="portrait-prop" src="${art.prop}" alt="" width="384" height="384" decoding="async">
    </div></div>`;
}

function prepareLivingPortrait(role) {
  const figure = dialogContent.querySelector('.portrait-figure');
  if (!figure?.querySelector || simplifiedMotion()) return;
  const body = figure.querySelector('.portrait-body');
  const prop = figure.querySelector('.portrait-prop');
  if (!body?.decode || !prop?.decode) return;
  const pivot = portraitLayers(role).pivot.split(' ').map(v => parseFloat(v) / 384 * 100 + '%');
  prop.style.transformOrigin = pivot.join(' ');
  Promise.all([body.decode(), prop.decode()]).then(() => {
    if (figure.isConnected) figure.dataset.layered = 'true';
  }).catch(() => {}); // Missing or interrupted downloads keep the composite in place.
}

let page;
let generation = 0;
let snapshot;
let signature = '';
let stream;
let streamOpen = false;
let lastPoll = 0;
let lastStamp = 0;
let clockOffset = 0;
let busy = false;
let fetching = false;
let errorText = '';
let networkMessage = '';
let tutorialError = '';
let pageData = null;
let archiveLoading = null;
let cachedArchive = null;
let devAuthenticated = false;
let devTab = 'flow';
let devTarget = null;
let devGodData = null;
let devRenameTarget = null;
let ui;
let toastTimer;
let dialogKind = '';
let confirmCallback;
let boardDraft;
let pendingPoll = false;
let introTimer;
let identityCloseTimer;
let identityReveal;
let introContext = '';
const ime = createCompositionGuard();
let compositionSession = null;
function draftScope() { const g = snapshot?.game; return [page?.id, g?.id, g?.day, g?.night ? 'night' : g?.phase].join(':'); }

function motionMode() {
  return readLocal('motion', readLocal('reduce', false) ? 'reduced' : 'standard') === 'reduced' ? 'reduced' : 'standard';
}
function applyAppearance() {
  const mode = motionMode();
  document.documentElement.dataset.motion = mode;
  delete document.documentElement.dataset.reduce;
  document.documentElement.dataset.sound = readLocal('sound', false) === true;
}
applyAppearance();
function simplifiedMotion() {
  return motionMode() === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}
let cueContext;
function enableCues() {
  const Engine = window.AudioContext || window.webkitAudioContext;
  if (!Engine || !readLocal('sound', false)) return;
  try {
    cueContext ??= new Engine();
    if (cueContext.state === 'suspended') cueContext.resume().catch(() => {});
  } catch { /* Audio is optional on devices that deny playback. */ }
}
function tableCue(audible) {
  if (document.hidden || document.body.dataset.private === 'true') return;
  if (readLocal('haptic', false)) navigator.vibrate?.(10);
  if (!audible || !readLocal('sound', false) || cueContext?.state !== 'running') return;
  const tone = cueContext.createOscillator(), volume = cueContext.createGain();
  const now = cueContext.currentTime;
  tone.type = 'sine';
  tone.frequency.setValueAtTime(587.33, now);
  volume.gain.setValueAtTime(.0001, now);
  volume.gain.exponentialRampToValueAtTime(.035, now + .015);
  volume.gain.exponentialRampToValueAtTime(.0001, now + .14);
  tone.connect(volume).connect(cueContext.destination);
  tone.onended = () => { tone.disconnect(); volume.disconnect(); };
  tone.start(now);
  tone.stop(now + .15);
}
document.addEventListener('pointerdown', enableCues);
document.addEventListener('keydown', enableCues);
const publicDialog = $('#table-ceremony');
const handbookDialog = $('#avalon-handbook');
const tutorialDialog = $('#tutorial-dialog');
let tutorialRenderKey = '';
const handbook = handbookDialog && installHandbook({
  launcher: $('#handbook-launcher'), reader: handbookDialog, escape,
  state: () => page?.view === 'room' ? snapshot : null, afterClose: flushPublicScenes
});
const publicStage = publicDialog && createPublicStage(publicDialog, { escape, avatarImage, simplified: simplifiedMotion, cue: tableCue });
document.documentElement.dataset.large = readLocal('large', false);
let wakeLock;
let identityViews = 0;
async function keepAwake() {
  if (!('wakeLock' in navigator) || document.hidden || !readLocal('awake', false) || !snapshot?.self || !snapshot?.game || snapshot.game.phase === 'ended') {
    if (wakeLock) await wakeLock.release().catch(() => {});
    wakeLock = null;
    return;
  }
  if (!wakeLock || wakeLock.released) {
    try { wakeLock = await navigator.wakeLock.request('screen'); }
    catch { /* Battery saving and browser policy may override this optional preference. */ }
  }
}
function updateConnection() {
  const el = $('#connection');
  const offline = !navigator.onLine && !streamOpen;
  const passive = !['lobby', 'rooms', 'room'].includes(page?.view);
  el.textContent = offline ? '已离线' : passive ? '圆桌待命' : streamOpen ? '实时同步' : lastStamp ? '在线 · 自动同步' : '正在连接';
  el.dataset.state = offline ? 'offline' : passive ? 'idle' : lastStamp ? 'online' : 'connecting';
}

function notify(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  if (readLocal('haptic', false) && !document.hidden) navigator.vibrate?.(12);
  toast.hidden = false;
  const nightNotice = $('#night-notice');
  if (nightNotice) { nightNotice.textContent = message; nightNotice.hidden = false; }
  toastTimer = setTimeout(() => {
    toast.hidden = true;
    const notice = $('#night-notice');
    if (notice) notice.hidden = true;
  }, 3600);
}

function showDialog(heading, html, kind = '') {
  endPrivacyHold();
  clearTimeout(introTimer);
  clearTimeout(identityCloseTimer);
  identityReveal?.cancel();
  identityReveal = null;
  dialogKind = kind;
  dialog.dataset.kind = kind;
  dialogContent.innerHTML = `<header><h2 id="dialog-title">${escape(heading)}</h2>${button('×', 'close', { kind: 'close', focus: 'dialog-close' })}</header>${html}`;
  dialogContent.querySelector('[data-act=close]').setAttribute('aria-label', '关闭');
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

function closeDialog() {
  endPrivacyHold();
  clearTimeout(identityCloseTimer);
  identityReveal?.cancel();
  identityReveal = null;
  clearTimeout(introTimer);
  introTimer = null;
  if (dialog.open) dialog.close();
  dialogContent.innerHTML = '';
  dialogKind = '';
  dialog.dataset.kind = '';
  introContext = '';
  document.body.dataset.private = 'false';
  confirmCallback = null;
  devGodData = null;
}

function dismissDialog() {
  if (dialogKind === 'identity' && !simplifiedMotion()) {
    // Remove all private content before the neutral cover animates away.
    dialog.style?.setProperty('--cover-height', dialog.getBoundingClientRect().height + 'px');
    showDialog('身份卡已收起', '<div class="identity-cover-seal" aria-hidden="true">☾</div>', 'identity-cover');
    identityCloseTimer = setTimeout(dismissDialog, 650);
    return;
  }
  const resumeStudy = dialogKind === 'role-intro' && !simplifiedMotion();
  closeDialog();
  paint();
  if (resumeStudy) {
    const pane = document.querySelector(nightDialog.open ? '#night-pane' : '#room-pane');
    pane?.animate?.([{ opacity: .25 }, { opacity: 1 }], { duration: 730, easing: 'ease-out' });
  }
}

function isTutorialLocked(s = snapshot) {
  return Boolean(page?.view === 'room' && s?.room?.type === 'avalon' && !s.game && s.avalonTutorial?.active && s.avalonTutorial.self && !s.avalonTutorial.self.confirmed);
}

function tutorialRemainingSeconds(self, at = Date.now() + clockOffset) {
  if (!self?.redirected || !Number.isFinite(self.unlockAt)) return null;
  return Math.max(0, Math.ceil((self.unlockAt - at) / 1000));
}

function formatClockMMSS(seconds) {
  const safe = Math.max(0, Math.floor(seconds ?? 0));
  return String(Math.floor(safe / 60)).padStart(2, '0') + ':' + String(safe % 60).padStart(2, '0');
}

function syncTutorialDialog(s, at = Date.now() + clockOffset) {
  if (!tutorialDialog) return;
  if (!isTutorialLocked(s)) {
    if (tutorialDialog.open) tutorialDialog.close();
    if (tutorialRenderKey) {
      tutorialDialog.innerHTML = '';
      tutorialRenderKey = '';
      tutorialError = '';
    }
    return;
  }
  const tut = s.avalonTutorial;
  const self = tut.self;
  const left = tutorialRemainingSeconds(self, at);
  const unlocked = left === 0;
  const durationMs = Math.max(1000, Number(tut.durationMs) || 90_000);
  const dev = isDevUser(s);
  const renderKey = JSON.stringify([s.room.id, self.id, tut.triggeredAt, durationMs, self.unlockAt, unlocked,
    tut.confirmedCount, tut.totalCount, busy, dev, networkMessage, tutorialError]);
  if (renderKey !== tutorialRenderKey) {
    tutorialRenderKey = renderKey;
    const durationLabel = formatClockMMSS(Math.ceil(durationMs / 1000));
    const redirectPath = '/api/rooms/' + escape(s.room.id) + '/tutorial-redirect';
    const topBar = self.redirected ? `<div class="tutorial-top-bar${unlocked ? ' is-done' : ''}" data-tutorial-top="true" data-key="tutorial-top">
      <div class="tutorial-top-inner">
        <span class="tutorial-top-label" role="status">${unlocked ? '观看倒计时已结束，请完成正式准备' : '阿瓦隆介绍视频观看倒计时'}</span>
        ${unlocked ? '' : `<strong class="tutorial-top-clock" role="timer" data-tutorial-clock>${formatClockMMSS(left)}</strong>`}
      </div>
      <progress class="tutorial-progress-track" data-tutorial-bar max="${durationMs}" value="${Math.min(durationMs, Math.max(0, durationMs - (self.unlockAt - at)))}" aria-label="观看倒计时进度"></progress>
    </div>` : '';
    const statusArea = !self.redirected
      ? `<div class="tutorial-status-box" data-key="tutorial-status">
          <p>打开视频后，本页会启动 <strong>${durationLabel}</strong> 观看倒计时。看完请返回圆桌完成正式准备。</p>
        </div>`
      : !unlocked
        ? `<div class="tutorial-status-box is-counting" data-key="tutorial-status">
            <span class="tutorial-clock-label">剩余观看倒计时</span>
            <strong class="tutorial-big-clock" data-tutorial-clock>${formatClockMMSS(left)}</strong>
            <p class="muted small">刷新、切到后台或重新打开视频时，继续使用第一次打开视频的倒计时。</p>
          </div>`
        : `<div class="tutorial-status-box is-ready" data-key="tutorial-status">
            ${button('我已观看完介绍视频，下面正式准备游玩游戏', 'tutorial-confirm', { kind: 'primary full tutorial-confirm-btn', disabled: busy })}
          </div>`;
    patchHTML(tutorialDialog, `<div class="tutorial-shell">
      ${topBar}
      <div class="tutorial-stage" data-key="tutorial-stage">
        <section class="tutorial-card">
          <span class="eyebrow">阿瓦隆 · 首次游玩必看</span>
          <h2 id="tutorial-title">首次游玩游戏，请仔细观看阿瓦隆介绍视频</h2>
          <p class="muted small tutorial-desc">本局在座玩家中有首次游玩阿瓦隆的新朋友，需全桌所有玩家（含房主与开发者）完成视频观看并点击正式准备后方可开局。</p>
          <a class="btn primary full tutorial-link-btn" href="${redirectPath}" target="_blank" rel="noopener noreferrer" data-key="tutorial-watch">${self.redirected ? '再次打开阿瓦隆介绍视频 ↗' : '点击跳转观看阿瓦隆介绍视频 ↗'}</a>
          <a class="tutorial-same-tab" href="${redirectPath}">在当前页面打开视频</a>
          <p class="tutorial-url-caption">外部视频地址：<code>${escape(tut.url || 'https://b23.tv/VoAJgnT')}</code></p>
          ${statusArea}
          ${tutorialError || networkMessage ? `<div class="tutorial-connection" role="status"><span>${escape(tutorialError || networkMessage)}</span>${button('重新同步', 'reconnect', { kind: 'ghost slim' })}</div>` : ''}
          <footer class="tutorial-footer-progress">
            <span>全桌正式准备进度：<strong>${tut.confirmedCount} / ${tut.totalCount}</strong> 人</span>
            <div class="tutorial-tools">${button('座位与退出', 'room-tools', { kind: 'ghost slim', disabled: busy })}${dev ? button('开发者控场', 'dev-console', { kind: 'ghost slim', disabled: busy }) : ''}</div>
          </footer>
        </section>
      </div>
    </div>`, document.activeElement);
  }
  if (!tutorialDialog.open) {
    const savingCode = dialog.open && dialogKind === 'code';
    if (savingCode) dialog.close();
    else if (dialog.open) closeDialog();
    tutorialDialog.showModal();
    if (savingCode) dialog.showModal();
  }
}

function confirmAction(heading, text, callback, danger = true, label = '确认', roomOnly = false) {
  confirmCallback = callback;
  showDialog(heading, `<p class="muted">${escape(text)}</p><div class="actions">${button('取消', 'close', { kind: 'ghost' })}${button(label, 'confirm', { kind: danger ? 'danger' : 'primary' })}</div>`, 'confirm');
  dialogContent.dataset.context = roomOnly ? 'room:' + (page?.id || '') : currentRoomContext();
}

function reducedTime(epoch) {
  if (!epoch) return '—';
  return new Date(epoch).toLocaleString('zh-CN', { hour12: false });
}
function clockTime(epoch) {
  return new Date(epoch).toLocaleTimeString('zh-CN', { hour12: false });
}

async function api(path, body) {
  const args = { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(12_000) };
  if (body !== undefined) {
    args.method = 'POST';
    args.headers = { 'Content-Type': 'application/json' };
    args.body = JSON.stringify(body);
  }
  const res = await fetch(path, args);
  let data;
  try { data = await res.json(); } catch { throw new Error('服务器正在启动或返回异常，请稍后重试。'); }
  if (!res.ok) throw new Error(data.error || '请求失败，请稍后重试。');
  return data;
}

function route() {
  const [view, id] = (location.hash.slice(1) || 'lobby').split('/');
  if (view === 'room' && roomPattern.test(id)) return { view, id, type: id.split('-')[0] };
  if (view === 'rooms' && Object.hasOwn(GAMES, id)) return { view, type: id };
  if (['match', 'admin-match'].includes(view) && uuidPattern.test(id)) return { view, id };
  if (['history', 'admin'].includes(view)) return { view, offset: Math.max(0, Math.min(100_000, Number.parseInt(id, 10) || 0)) };
  if (view === 'rules') return { view, type: Object.hasOwn(GAMES, id) ? id : 'wolf' };
  if (view === 'profile') return { view };
  return { view: 'lobby' };
}

function livePath() {
  if (page.view === 'room') return '/api/rooms/' + page.id;
  if (['lobby', 'rooms'].includes(page.view)) return '/api/lobby';
  return null;
}

function setNetwork(message) {
  networkMessage = message;
  network.hidden = !message;
  network.innerHTML = message ? `<span>${escape(message)}</span>${button('立即重连', 'reconnect', { kind: 'ghost slim' })}` : '';
  updateConnection();
}

function markNav() {
  const key = page.view === 'rules' ? 'rules' : ['lobby', 'rooms', 'room'].includes(page.view) ? 'lobby' : 'profile';
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === key) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

function isNightActionPending(g) {
  return Boolean(g?.type === 'wolf' && g.night && g.me.alive && g.me.canAct && !g.me.action);
}

function nightSecondsLeft(deadline, at = Date.now() + clockOffset) {
  return Math.max(0, Math.ceil((Number(deadline) - at) / 1000));
}

function nightActionUrgent(deadline, at) {
  return Boolean(deadline) && nightSecondsLeft(deadline, at) <= 15;
}

function hasGuideOrLesson(g) {
  return Boolean(g && g.phase !== 'ended' && g.phase !== 'identity' && ROLES[g.me.role] && (g.type === 'avalon' || g.me.alive));
}

function nightScope(s) {
  const g = s?.game;
  return s?.self && g?.type === 'wolf' && g.me.alive && g.night && nightPhases.includes(g.phase)
    ? `${g.id}:${g.day}` : '';
}

let versionShownInSession = false;
function hasShownVersionHistory() {
  if (versionShownInSession) return true;
  try { return learningStorage?.getItem('moon.version-shown') === CURRENT_VERSION; } catch { return false; }
}
function markVersionHistoryShown() {
  versionShownInSession = true;
  try { learningStorage?.setItem('moon.version-shown', CURRENT_VERSION); } catch {}
}

let openingSeenMemory = [];
function readOpeningSeen() {
  try {
    const saved = JSON.parse(learningStorage?.getItem('moon.opening-seen') ?? '[]');
    if (Array.isArray(saved)) openingSeenMemory = [...new Set([...openingSeenMemory, ...saved])].slice(-24);
  } catch {}
  return openingSeenMemory;
}
function markOpeningSeen(gameId) {
  if (!gameId) return;
  const nextList = [...readOpeningSeen().filter(id => id !== gameId).slice(-23), gameId];
  openingSeenMemory = nextList;
  try { learningStorage?.setItem('moon.opening-seen', JSON.stringify(nextList)); } catch {}
}
function isOpeningFresh(g) {
  if (!g?.id || g.phase !== 'identity') return false;
  if (ui?.openingGameId === g.id) return true;
  return !readOpeningSeen().includes(g.id);
}
const OPENING_DURATION = 5000;
let openingTimer;
let playingOpeningId = '';
let openingEndsAt = 0;
function closeOpening() {
  clearTimeout(openingTimer);
  playingOpeningId = '';
  openingEndsAt = 0;
  if (openingDialog?.open) openingDialog.close();
}
function syncOpening(next) {
  const game = next.game ?? next.devGame;
  if (playingOpeningId && playingOpeningId !== game?.id) closeOpening();
  if (!openingDialog || game?.phase !== 'identity' || readOpeningSeen().includes(game.id)) return;
  markOpeningSeen(game.id);
  playingOpeningId = game.id;
  openingDialog.dataset.game = game.type;
  openingDialog.style?.setProperty('--opening-duration', OPENING_DURATION + 'ms');
  openingEndsAt = Date.now() + OPENING_DURATION;
  openingDialog.showModal();
  openingTimer = setTimeout(dismissOpening, OPENING_DURATION);
}
function dismissOpening() {
  if (!playingOpeningId) return;
  if (ui.openingGameId === playingOpeningId) ui.openingGameId = '';
  closeOpening();
  paint();
}
openingDialog?.addEventListener('click', dismissOpening);
openingDialog?.addEventListener('cancel', event => { event.preventDefault(); dismissOpening(); });
publicDialog?.addEventListener('close', () => {
  if (page?.view === 'room' && !publicDialog.open) syncNightWindow();
});
function personalTurn(s) {
  const g = s?.game;
  if (!g) return '';
  const me = s.self.id, av = g.avalon;
  const acting = isNightActionPending(g) || (g.phase === 'day_hunter' && g.hunterActor === me)
    || (g.phase === 'badge_transfer' && g.badgeActor === me) || (g.phase === 'last_words' && g.wordsActor === me)
    || (g.phase === 'nomination' && av.leader === me) || (g.phase === 'team_vote' && !g.me.teamVote)
    || (g.phase === 'mission' && av.team.includes(me) && !g.me.card)
    || (g.phase === 'lady_lake' && av.lady.holder === me) || (g.phase === 'assassination' && g.me.role === 'assassin')
    || (g.ballot?.eligible && !g.ballot.submitted && ['day_vote', 'pk_vote'].includes(g.phase)) || (g.election?.eligible && !g.election.submitted && g.phase.endsWith('vote'));
  return acting ? g.id + ':' + g.turn : '';
}
function syncTableEffects(previous, next) {
  const before = previous?.game ?? previous?.devGame;
  const game = next.game ?? next.devGame;
  if (!game || game.id !== before?.id || next.self?.id !== previous?.self?.id) {
    pendingPublicScenes = [];
    publicStage.reset();
    return;
  }
  if (document.hidden || document.body.dataset.private === 'true') return;
  const turn = personalTurn(next);
  if (turn && turn !== personalTurn(previous)) tableCue(false);
  const scenes = publicScenes(before, game);
  if (!scenes.length) return;
  pendingPublicScenes.push(...scenes);
  flushPublicScenes();
}
let pendingPublicScenes = [];
function flushPublicScenes() {
  if (!pendingPublicScenes.length || openingDialog?.open || handbookDialog?.open || dialogKind === 'dev-error' || ime.blocked()) return;
  const scenes = pendingPublicScenes;
  pendingPublicScenes = [];
  const game = snapshot?.game ?? snapshot?.devGame;
  if (game && !document.hidden && document.body.dataset.private !== 'true') publicStage.play(game.type, scenes);
}
function latestPublicEvent(g) {
  if (!g?.recent?.length) return { kind: '', at: '' };
  const event = [...g.recent].reverse().find(e => !['words_end', 'start'].includes(e.kind));
  if (!event) return { kind: '', at: '' };
  let kind = event.kind;
  if (kind === 'dawn') kind = event.dead?.length ? 'dawn_death' : 'dawn_peace';
  else if (kind === 'mission_result') kind = event.passed ? 'mission_pass' : 'mission_fail';
  else if (kind === 'badge_transfer') kind = event.target ? 'badge_transfer' : 'badge_break';
  else if (kind === 'sheriff_elected') kind = event.target ? 'sheriff_elected' : 'sheriff_none';
  return { kind, at: event.at ?? '' };
}

function resetLocalPhase(previous, next) {
  const old = previous?.game;
  const game = next.game;
  if (game?.id && game.phase === 'identity' && !readOpeningSeen().includes(game.id)) {
    ui.openingGameId = game.id;
  } else if (old?.id && (old.id !== game?.id || game?.phase !== 'identity')) {
    markOpeningSeen(old.id);
    if (ui.openingGameId === old.id) ui.openingGameId = '';
  }
  if (old?.id !== game?.id || old?.day !== game?.day || old?.avalon?.round !== game?.avalon?.round) learningOptions.clear();
  const night = nightScope(next);
  const previousNight = nightScope(previous);
  const sameNightTransition = Boolean(night && night === previousNight);
  const pending = isNightActionPending(game);
  const newPendingAction = Boolean(night && pending && !isNightActionPending(old));
  if (night !== previousNight || newPendingAction) {
    ui.nightOpen = Boolean(night);
    ui.roomTab = 'action';
    ui.tableTab = 'action';
    ui.resetNightPane = true;
  }
  if (old?.id !== game?.id || old?.turn !== game?.turn) {
    if (!sameNightTransition || pending) ui.roomTab = 'action';
    ui.pick = null;
    ui.team = [];
    ui.choice = '';
    ui.draftTouched = false;
    ui.draftTicket = 0;
  }
  if (pending && !['action', 'guide', 'chat'].includes(ui.roomTab)) {
    ui.roomTab = 'action';
  }
  if (sameNightTransition && isNightActionPending(old) && game.me.action) ui.resetNightPane = true;
  if (dialogKind === 'lady-private' && (old?.id !== game?.id || game?.phase !== 'lady_result' || game.avalon.lady.viewer !== next.self?.id)) closeDialog();
  if (dialogKind === 'avalon-roles' && (old?.id !== game?.id || previous?.configEpoch !== next.configEpoch || previous?.self?.id !== next.self?.id)) closeDialog();
  if (dialogKind === 'identity' && (old?.id !== game?.id || game?.phase === 'ended' || previous?.self?.id !== next.self?.id)) closeDialog();
  if (dialogKind === 'role-intro' && (introContext !== studyContext(next) || !hasGuideOrLesson(game) || next.learningDisabled || newPendingAction)) closeDialog();
  if (old?.id !== game?.id) {
    ui.memo = '';
    ui.savedMemo = false;
  }
  if (old?.id !== game?.id || old?.day !== game?.day || (!nightPhases.includes(game?.phase) && game?.type === 'wolf')) {
    ui.chatDraft = '';
    ui.lessonPage = 'home';
    ui.quiz = null;
  }
  if (!next.self && previous?.self) {
    ime.cancel(); compositionSession = null; ui.memo = ''; ui.chatDraft = '';
    closeDialog();
    notify('本浏览器的座位已变更。');
  }
}

function syncArchive(next) {
  const id = next.self && next.game?.phase === 'ended' ? next.game.id : null;
  if (!id) { cachedArchive = null; archiveLoading = null; return; }
  if (cachedArchive?.id === id || archiveLoading === id) return;
  const visit = generation;
  archiveLoading = id;
  api('/api/matches/' + id).then(report => {
    if (visit === generation && snapshot?.self?.id === next.self.id && snapshot?.game?.id === id) {
      cachedArchive = report;
      paint();
    }
  }).catch(() => {}).finally(() => {
    if (visit === generation && archiveLoading === id) archiveLoading = null;
  });
}

let lastFrameOrder = -1;
function accept(data, offset = Date.now()) {
  if (!data || data.serverNow < lastStamp) return;
  if (lastStamp === data.serverNow && data.frameOrder != null && data.frameOrder < lastFrameOrder) return;
  lastFrameOrder = data.frameOrder ?? -1;
  lastStamp = data.serverNow;
  if (Number.isFinite(data.serverNow)) clockOffset = data.serverNow - offset;
  if (typeof data.isDev === 'boolean') devAuthenticated = data.isDev;
  const { serverNow, frameOrder, code, tempCode, tempCodeFor, ...next } = data;
  if (page.view === 'room') syncArchive(next);
  const key = JSON.stringify(next);
  if (key === signature) return;
  signature = key;
  const previous = snapshot;
  snapshot = next;
  if (Array.isArray(previous?.game?.me?.chat) && !Array.isArray(next.game?.me?.chat)) {
    ime.cancel(); compositionSession = null; ui.chatDraft = '';
  }
  if (page.view === 'room') {
    resetLocalPhase(previous, next);
    if (previous?.isDev && !next.isDev) {
      devGodData = null;
      if (dialogKind.startsWith('dev-') || dialogKind === 'confirm') closeDialog();
    }
    if (dialogKind === 'dev-player') {
      const id = dialogContent.dataset.player;
      const current = next.game?.players.find(p => p.id === id);
      const prior = previous?.game?.players.find(p => p.id === id);
      if (!next.takeover || dialogContent.dataset.context !== currentRoomContext()) closeDialog();
      else if (JSON.stringify(current) !== JSON.stringify(prior)) showTakeoverSeat(id, dialogContent.dataset.choice);
    }
    if (dialogKind === 'dev-console' && ['flow', 'adjust', 'diag', 'seats'].includes(devTab) && !busy &&
        (previous?.takeover !== next.takeover || previous?.game?.me.alive !== next.game?.me.alive ||
         JSON.stringify(previous?.devDiag) !== JSON.stringify(next.devDiag) ||
         JSON.stringify(previous?.seats) !== JSON.stringify(next.seats) ||
         JSON.stringify(previous?.requests) !== JSON.stringify(next.requests) ||
         previous?.canUndo !== next.canUndo || previous?.nightAutoAdvance !== next.nightAutoAdvance ||
         (previous?.game ?? previous?.devGame)?.turn !== (next.game ?? next.devGame)?.turn ||
         (previous?.game ?? previous?.devGame)?.paused !== (next.game ?? next.devGame)?.paused)) renderDevConsole();
    if (devGodData && (next.self || next.devGame?.phase === 'ended' || previous?.devGame?.id !== next.devGame?.id)) {
      devGodData = null;
      if (dialogKind === 'dev-console') renderDevConsole();
    }
    if (next.game?.me.role) preloadPortrait(next.game.me.role, 'high');
    if (!previous && !simplifiedMotion() && !navigator.connection?.saveData) {
      for (const role of rolesFor(next.room.type)) preloadPortrait(role);
    }
    if (next.self && !previous?.self && next.room.type === 'wolf' && !readLocal('nightIntro', false) && !busy && !dialog.open) {
      writeLocal('nightIntro', true);
      showIntro();
    }

  }
  paint();
  if (page.view === 'room') {
    syncOpening(next);
    if (publicStage) syncTableEffects(previous, next);
  }
  keepAwake();
  updateConnection();
}

function startStream(path, visit) {
  stream?.close();
  streamOpen = false;
  if (!('EventSource' in window)) return;
  const activeStream = new EventSource(path + '/stream');
  stream = activeStream;
  activeStream.addEventListener('snapshot', event => {
    if (visit !== generation || stream !== activeStream) return;
    streamOpen = true;
    setNetwork('');
    try { accept(JSON.parse(event.data)); } catch { poll(true); }
    updateConnection();
  });
  activeStream.onerror = () => {
    if (visit !== generation || stream !== activeStream) return;
    streamOpen = false;
    updateConnection();
    if (!snapshot) setNetwork('正在重新连接服务器…');
    poll(true);
  };
}

async function poll(force = false) {
  const path = livePath();
  if (!path || pendingPoll || (!force && document.hidden)) return;
  pendingPoll = true;
  const visit = generation;
  const before = Date.now();
  lastPoll = before;
  try {
    const data = await api(path);
    if (visit === generation) {
      setNetwork('');
      accept(data, (before + Date.now()) / 2);
    }
  } catch {
    if (visit === generation) setNetwork('连接中断，正在自动重连。页面会保留上次收到的进度。');
  } finally {
    if (visit === generation) pendingPoll = false;
  }
}

async function loadPage() {
  const visit = generation;
  const { view, id, offset } = page;
  fetching = true;
  errorText = '';
  paint();
  try {
    let result;
    if (view === 'profile') {
      const dev = await api('/api/dev/status');
      devAuthenticated = Boolean(dev.authenticated);
      result = dev;
    }
    if (view === 'history') result = await api('/api/history?offset=' + offset);
    if (view === 'admin') {
      const status = await api('/api/admin/status');
      result = status.authenticated ? { ...status, ...await api('/api/admin/overview?offset=' + offset) } : status;
    }
    if (view === 'match' || view === 'admin-match') {
      result = await api('/api/' + (view === 'admin-match' ? 'admin/' : '') + 'matches/' + id);
    }
    if (visit === generation) pageData = result;
  } catch (error) {
    if (visit === generation) errorText = error.message;
  } finally {
    if (visit === generation) { fetching = false; paint(); }
  }
}

function navigate() {
  const target = route();
  if (isTutorialLocked() && (target.view !== 'room' || target.id !== snapshot?.room?.id)) {
    location.hash = '#room/' + snapshot.room.id;
    syncTutorialDialog(snapshot);
    return;
  }
  if (JSON.stringify(target) === JSON.stringify(page)) return;
  ime.cancel(); compositionSession = null;
  closeOpening();
  publicStage?.reset();
  pendingPublicScenes = [];
  generation += 1;
  stream?.close();
  stream = null;
  streamOpen = false;
  pendingPoll = false;
  page = target;
  snapshot = null;
  signature = '';
  lastStamp = 0;
  lastFrameOrder = -1;
  keepAwake();
  pageData = null;
  archiveLoading = null;
  cachedArchive = null;
  devGodData = null;
  devTarget = null;
  devRenameTarget = null;
  errorText = '';
  fetching = false;
  busy = false;
  setNetwork('');
  closeDialog();
  syncTutorialDialog(null);
  ui = {
    pick: null, team: [], choice: '', memo: '', chatDraft: '', savedMemo: false, draftTouched: false, draftTicket: 0,
    quiz: null, lessonPage: 'home', recover: false, phaseSeen: '', roomTab: 'action', tableTab: 'action', nightOpen: false,
    avatar: readLocal('avatar', 'moon')
  };
  markNav();
  document.title = (page.view === 'lobby' ? '好友入座，好戏开场' : page.type ? GAMES[page.type].name : ({ rules: '玩法手册', profile: '我的圆桌', history: '对局记录', admin: '开发者管理', match: '对局复盘' }[page.view] || '月下圆桌')) + ' · 月下圆桌';
  window.scrollTo(0, 0);
  paint();
  if (page.view === 'lobby' && !hasShownVersionHistory()) { markVersionHistoryShown(); showVersionHistory(); }
  const path = livePath();
  if (path) { poll(true); startStream(path, generation); }
  else if (['profile', 'history', 'admin', 'match', 'admin-match'].includes(page.view)) loadPage();
}

function showIntro() {
  showDialog('夜晚，也一起入戏', `${mascot('mooncat', 'dialog-mascot')}<p>无论拿到什么身份，夜间都可能需要阅读、打字或点击。</p><p class="muted small">入夜自动打开夜间面板。可先看角色引导，完成本夜操作后即可进入月下小课堂。</p><div class="actions">${button('明白了，一起入座', 'close', { kind: 'primary full' })}</div>`, 'intro');
}

function showVersionHistory() {
  showDialog('版本更新与迭代历史', `<section class="version-history">
    <p class="version-current">月下圆桌当前版本 <strong>${CURRENT_VERSION}</strong>—已通过备案</p>
    <p class="version-project">备案信息：baishuochen0917</p>
    <ol>${VERSION_HISTORY.map(([version, heading, status, points], index) => {
      const summary = `<span class="version-heading"><span>${version}</span>${status ? badge(status, 'good') : ''}</span><strong>${heading}</strong>`;
      const copy = points.map(point => `<p>${point}</p>`).join('');
      return index === 0
        ? `<li class="release-current" data-version="${version}">${summary}${copy}</li>`
        : `<li data-version="${version}"><details><summary>${summary}</summary>${copy}</details></li>`;
    }).join('')}</ol>
  </section>`, 'version-history');
}

function studyContext(s) {
  return s?.game && s.self ? `${s.game.id}:${s.self.id}` : '';
}

function showRoleIntro(s, replay = false) {
  const game = s?.game;
  const role = game?.me.role;
  const key = studyContext(s);
  if (!key || !hasGuideOrLesson(game) || s.learningDisabled || !Object.hasOwn(ROLE_PRESENTATION, role)) return;
  let seen = ui.introsSeen ?? [];
  try { seen = [...new Set([...seen, ...JSON.parse(learningStorage?.getItem('moon.role-intros') ?? '[]')])]; } catch {}
  if (!replay && seen.includes(key)) return;
  ui.introsSeen = [...seen.filter(value => value !== key).slice(-23), key];
  try { learningStorage?.setItem('moon.role-intros', JSON.stringify(ui.introsSeen)); } catch {}
  preloadPortrait(role, 'high');
  const line = pickRoleIntro(role, ui.lastIntroLine);
  ui.lastIntroLine = line;
  const quiet = simplifiedMotion();
  showDialog('角色先导 · 仅你可见', `<section class="role-intro-stage" data-role="${role}" data-state="open">
    ${livingPortrait(role, 'role-intro-portrait')}
    <div class="role-intro-dialogue"><h3>${escape(ROLES[role].name)}</h3>
      <p class="intro-line"><span class="intro-transcript">${escape(line)}</span><span class="intro-typed${quiet ? '' : ' writing'}" aria-hidden="true">${quiet ? escape(line) : ''}</span></p></div>
    <p class="muted tiny">点击空白处跳过</p>${button('继续学习', 'close', { kind: 'primary full' })}
  </section>`, 'role-intro');
  prepareLivingPortrait(role);
  introContext = key;
  const typed = dialogContent.querySelector('.intro-typed');
  const letters = Array.from(line);
  let count = 0;
  function writeNext() {
    if (dialogKind !== 'role-intro' || introContext !== key) return;
    const letter = letters[count++];
    typed.textContent += letter;
    if (count === letters.length) typed.classList?.remove('writing');
    introTimer = count === letters.length
      ? setTimeout(dismissDialog, 4500)
      : setTimeout(writeNext, (/[，。！？：……]/u.test(letter) ? 140 : 38) + 500 / Math.max(1, letters.length - 1));
  }
  introTimer = quiet ? setTimeout(dismissDialog, 1500 + Math.max(6500, letters.length * 130)) : setTimeout(writeNext, 530);
}

function roleReplay(s) {
  const role = s.game.me.role;
  return s.learningDisabled ? '' : `<button type="button" class="role-replay" data-act="role-replay" data-focus="role-replay" aria-label="重播角色先导" title="重播角色先导">${portrait(role)}</button>`;
}
function guideDialog() {
  showDialog('第一次来？一分钟上手', `<div class="guide-intro">${mascot('mooncat')}<p>朋友在身边，手机负责保守秘密。</p></div><ol class="guide-list"><li><strong>选玩法，进同一间房</strong><span>狼人杀 6–12 人，阿瓦隆 5–10 人。点「邀请朋友」分享直达链接。</span></li><li><strong>用昵称入座，保存恢复码</strong><span>第一位入座的朋友是房主，无需注册。换手机时用恢复码找回座位。</span></li><li><strong>确认配置，手动开局</strong><span>房主确认本局配置且全员准备后，由房主手动点击【开启游戏】开场。</span></li></ol><div class="actions">${button('准备好入座了', 'close', { kind: 'primary full' })}${link('先看看详细规则', 'rules')}</div>`, 'guide');
}
function privacyScreen() {
  handbook?.close();
  if (!snapshot?.game || snapshot.game.phase === 'ended') return;
  ime.cancel(); compositionSession = null;
  closeDialog();
  pendingPublicScenes = [];
  publicStage?.reset();
  document.body.dataset.private = 'true';
  closeNightWindow();
  showDialog('秘密，先替你收好', `<div class="privacy-screen">${mascot('mooncat')}<h3>屏幕已遮住</h3><p class="muted small">可以放心把手机放下。游戏仍在同步。</p>${button('回到游戏', 'close', { kind: 'primary full' })}</div>`, 'privacy');
}

async function send(action, data = {}, { quiet = false, after, draft = false } = {}) {
  if (busy && !draft) return;
  const path = livePath() + '/actions';
  const visit = generation;
  const current = snapshot?.game ?? snapshot?.devGame;
  const body = { action, data, gameId: current?.id, turn: current?.turn };
  if (!draft) {
    tutorialError = '';
    busy = true;
    paint();
  }
  const before = Date.now();
  try {
    const result = await api(path, body);
    if (visit !== generation) return;
    accept(result, (before + Date.now()) / 2);
    if (action === 'join' || action === 'recover') startStream(livePath(), visit);
    if (result.code) codeDialog(result.code);
    if (result.tempCode) {
      showDialog('临时换机恢复码', `<p class="muted">请将以下恢复码口头告知「${escape(result.tempCodeFor || '该玩家')}」用于换机恢复座位：</p><code class="recovery-code">${escape(result.tempCode.match(/.{1,4}/g).join('-'))}</code><div class="actions">${button('复制恢复码', 'copy', { value: result.tempCode })}${button('返回开发者面板', 'dev-console', { kind: 'primary' })}</div>`, 'dev-temp-code');
    }
    if (after) after(result);
    if (!quiet && !result.code && !result.tempCode) notify(action === 'identityConfirm' ? '身份已确认' : action === 'recover' && result.recovery ? '申请已送达房主。' : '操作已确认');
  } catch (error) {
    if (visit === generation) {
      if (action.startsWith('dev') && isDevUser(snapshot) && document.body.dataset.private !== 'true') {
        const who = data.target && snapshot.seats?.find(p => p.id === data.target);
        if (dialog.open && publicDialog?.open) dialog.close();
        showDialog('开发者操作未执行', `<p class="dev-error-message" role="alert">${who ? '所选玩家：' + escape(who.name) + '<br>' : ''}${escape(error.message)}</p>
          <div class="actions">${button('返回控场中心', 'dev-console', { kind: 'primary full' })}</div>`, 'dev-error');
      } else if (isTutorialLocked()) {
        tutorialError = error instanceof TypeError || error.name === 'TimeoutError'
          ? '未收到操作确认，请检查网络并重试。' : error.message;
      } else notify(error.message);
      poll(true);
    }
  } finally {
    if (!draft && visit === generation) {
      busy = false;
      if (dialogKind === 'dev-console') renderDevConsole();
      if (dialogKind === 'dev-player') showTakeoverSeat(dialogContent.dataset.player, dialogContent.dataset.choice);
      paint();
    }
  }
}

function showRoomHead(room) {
  return `${back('返回房间列表', 'rooms/' + room.type)}<header class="room-head"><div><p class="eyebrow">${GAMES[room.type].name} <span class="tiny">/ ROUND TABLE</span></p><h1>${room.number} 号圆桌</h1><p class="subtitle small">${room.count} / ${room.max} 人 · ${ROOM_STATUS[room.status]}</p></div><div class="actions first">${snapshot?.game && snapshot.game.phase !== 'ended' ? button('暂时遮屏', 'privacy', { kind: 'ghost slim' }) : ''}${button('邀请朋友 ↗', 'share', { kind: 'ghost' })}</div></header>`;
}

function home() {
  const rooms = snapshot?.rooms ?? [];
  const joined = rooms.filter(r => r.joined).sort((a, b) => (b.status === 'playing') - (a.status === 'playing')).slice(0, 1);
  const available = type => rooms.filter(r => r.type === type && ['idle', 'waiting', 'ready'].includes(r.status) && r.count < r.max).length;
  return `<section class="home-hero"><div class="hero-copy"><p class="eyebrow"><span class="tiny-star">✦</span> 好友在身边，身份是秘密</p><h1>月光就位，<br><span>好戏开场。</span></h1><p class="hero-description">一张圆桌，两种冒险。<br>把秘密交给手机，把故事留给朋友。</p><div class="hero-meta"><span class="live" data-live="${Boolean(snapshot)}">${snapshot ? '六张圆桌，等你入座' : '正在点亮圆桌'}</span><span class="hero-divider"></span><span>无需注册 · 面对面畅玩</span></div></div><div class="hero-art" aria-hidden="true"><div class="moon-orbit orbit-one"></div><div class="moon-orbit orbit-two"></div><span class="hero-star star-one">✧</span><span class="hero-star star-two">✦</span>${mascot('mooncat', 'hero-mascot')}</div></section>
    ${joined.length ? `<section class="resume-strip"><span class="resume-icon" aria-hidden="true">↶</span><div><strong>你的座位还在</strong><span class="muted small">${joined.map(r => GAMES[r.type].name + ' · ' + r.number + ' 号圆桌').join(' / ')}</span></div><div class="actions first">${joined.map(r => link('回到' + (joined.length > 1 ? GAMES[r.type].name : '圆桌') + ' →', 'room/' + r.id, 'primary slim')).join('')}</div></section>` : ''}
    <div class="section-heading"><div><h2>今晚，玩哪一场？</h2></div><button class="text-button" data-act="guide">新朋友指南 <span aria-hidden="true">↗</span></button></div>
    <div class="game-grid">${Object.entries(GAMES).map(([id, game]) => `<a class="game-card theme-${id}" href="#rooms/${id}" aria-label="进入${game.name}，${game.min}至${game.max}人"><span class="card-index">${id === 'wolf' ? 'WEREWOLF' : 'AVALON'}</span><div class="game-card-copy"><div class="game-tags"><span>${game.min}–${game.max} 人</span><span>${id === 'wolf' ? '阵营推理' : '策略博弈'}</span></div><h2>${game.name}</h2><p>${gameDescriptions[id]}</p></div>${mascot(gameMascot(id), 'game-mascot')}<div class="card-bottom"><span><span class="availability-dot"></span>${snapshot ? available(id) + ' 个房间可入座' : '正在连接圆桌'}</span><strong>选择圆桌 <span class="arrow-disc" aria-hidden="true">↗</span></strong></div></a>`).join('')}</div>
    <section class="start-guide"><div class="guide-heading"><span class="guide-symbol" aria-hidden="true">✧</span><div><h2>相聚很简单</h2><p class="muted small">不用下载，三步就能开场。</p></div></div><ol class="quick-steps"><li><span>01</span><div><strong>选择玩法</strong><small>狼人或骑士，今晚由你定</small></div></li><li><span>02</span><div><strong>同桌入座</strong><small>分享房间链接，填写昵称</small></div></li><li><span>03</span><div><strong>确认开场</strong><small>确认配置、全员准备，房主手动开局</small></div></li></ol></section>
    <div class="home-foot"><span>小提示：每个人都用自己的手机查看身份。</span><div class="actions">${button('版本记录 ' + CURRENT_VERSION, 'version-history', { kind: 'ghost slim' })}${snapshot?.devEnabled === false ? '' : button(devAuthenticated ? '开发者已启用 ✓' : '开发者验证', 'dev-lobby-verify', { kind: 'ghost slim' })}<a href="#rules">翻开玩法手册 ↗</a></div></div>`;
}

function roomsPage(type) {
  const game = GAMES[type];
  const rooms = snapshot?.rooms.filter(r => r.type === type);
  const recommended = rooms?.filter(r => ['idle', 'waiting', 'ready'].includes(r.status) && r.count < r.max).sort((a, b) => b.count - a.count || a.number - b.number)[0];
  return `${back('返回大厅', 'lobby')}<header class="room-banner theme-${type}"><div><p class="eyebrow">${type === 'wolf' ? 'UNDER THE MOON' : 'FOR THE ROUND TABLE'}</p><h1>${game.name}</h1><p class="subtitle">${gameDescriptions[type]}</p><div class="game-tags"><span>${game.min}–${game.max} 人</span><span>${game.subtitle}</span></div></div>${mascot(gameMascot(type), 'banner-mascot')}</header><div class="section-heading"><div><h2>选张圆桌，等朋友来</h2><p class="muted small subtitle">大家记得进入相同的房间号。</p></div>${recommended ? link('找个空位 ↗', 'room/' + recommended.id, 'ghost slim') : ''}</div>
    ${rooms ? `<div class="room-grid">${rooms.map(r => { const locked = ['playing', 'ended', 'resetting'].includes(r.status); return `<a class="room-tile ${locked ? 'is-locked' : ''}" href="#room/${r.id}"><div class="room-row"><span class="room-number">0${r.number}</span>${statusBadge(r.status)}</div><strong>${r.number} 号圆桌 ${r.joined ? '<span class="mine-label">你在这里</span>' : ''}</strong><div class="seat-preview" aria-hidden="true">${Array.from({ length: r.max }, (_, i) => `<span class="${i < r.count ? 'occupied' : ''}"></span>`).join('')}</div><div class="spread"><span class="muted small">${r.count} / ${r.max} 人${!locked && r.count < r.min ? ' · 还差 ' + (r.min - r.count) + ' 人' : ''}</span><span class="room-enter">${r.joined ? '回到座位' : locked ? '查看房间' : '入座'} ↗</span></div></a>`; }).join('')}</div>` : loading()}<div class="room-help">${mascot('mooncat')}<div><strong>人齐之前，先把朋友喊来。</strong><p class="muted small">第一位入座的玩家自动成为房主，可以调整配置、分享邀请。开局前进入新房间会自动退出原未开局房间。</p></div><a class="text-button" href="#rules/${type}">了解玩法 ↗</a></div>`;
}

function isDevUser(s) {
  return Boolean(s?.self?.dev || s?.isDev || devAuthenticated);
}
function devFab(s) {
  if (!isDevUser(s)) return '';
  const pendingCount = s?.requests?.length ?? 0;
  const paused = Boolean(s?.game?.paused || s?.devGame?.paused);
  const badgeText = paused ? ' · 已暂停' : pendingCount ? ' · ' + pendingCount + '待批' : '';
  return `<button type="button" class="dev-fab-btn" data-act="dev-console" aria-label="打开开发者控场面板"><span>⚙ 开发者${escape(badgeText)}</span></button>`;
}
function devUnseatedPanel() { return ''; }

function joinPanel(s) {
  const r = s.room;
  const locked = ['playing', 'ended', 'resetting'].includes(r.status);
  const recovery = s.recovery;
  if (recovery?.status === 'pending') {
    return `<section class="panel narrow join"><h2>正在等待房主确认</h2><p class="muted">请让房主在房间内的「座位恢复」处理。批准后，此页面会恢复原座位。</p>${note('申请有效至 ' + clockTime(recovery.expires))}</section>${devUnseatedPanel(s)}`;
  }
  return `<section class="panel narrow join"><div class="join-welcome">${mascot(gameMascot(r.type))}<span class="eyebrow">YOUR SEAT IS WAITING</span></div>
    <h2>${ui.recover ? '欢迎回来，找回你的座位' : '留个昵称，就能入座'}</h2><p class="muted small subtitle">${ui.recover ? '填写原昵称与恢复码，继续这场故事。' : '无需注册。同一房间内，昵称要与朋友不同。'}</p>
    ${recovery?.status === 'denied' ? note('房主拒绝了上一次恢复申请。', 'warn') : ''}
    ${locked && !ui.recover ? note(r.status === 'resetting' ? '房间正在重置，请稍等。' : '座位已锁定。已有座位的玩家可用恢复码申请恢复。', 'warn') : ''}
    ${!locked || ui.recover ? `<form class="fields" data-form="${ui.recover ? 'recover' : 'join'}">${!ui.recover ? `<fieldset class="avatar-picker"><legend>选一个圆桌头像</legend>${['moon', 'wolf', 'knight', 'cat'].map(id => `<button type="button" data-act="choose-avatar" data-value="${id}" aria-label="${({ moon: '昵称头像', wolf: '狼人装扮', knight: '骑士装扮', cat: '月亮猫' })[id]}" aria-pressed="${(ui.avatar ?? readLocal('avatar', 'moon')) === id}">${avatarImage(id, '☾')}</button>`).join('')}</fieldset><input type="hidden" name="avatar" value="${ui.avatar ?? readLocal('avatar', 'moon')}">` : ''}
      <label class="field">本局昵称<input name="name" data-focus="join-name" autocomplete="nickname" required maxlength="36" enterkeyhint="go" spellcheck="false" placeholder="大家怎么称呼你？（1–18 字）" value="${escape(ui.nameDraft ?? readLocal('nickname', ''))}"></label>
      ${ui.recover ? `<label class="field">恢复码<input name="code" data-focus="restore-code" autocomplete="off" autocapitalize="characters" maxlength="30" required value="${escape(ui.codeDraft ?? '')}"></label>` : ''}
      ${button(ui.recover ? '提交恢复申请' : '确认入座 →', '', { type: 'submit', kind: 'primary full', disabled: busy })}
    </form>` : ''}
    <p class="tiny muted subtitle">首次入座会生成恢复码，请妥善保存。</p><div class="actions">${button(ui.recover ? '返回入座' : '我有恢复码', 'toggle-recover', { kind: 'ghost' })}</div>
  </section>${devUnseatedPanel(s)}`;
}

function canManageRoom(s) {
  return Boolean(s?.self?.owner);
}

function roster(s) {
  const list = s.game?.players ?? s.seats;
  const canKick = !s.game && canManageRoom(s);
  return `<section class="panel"><div class="spread"><h2>在座玩家</h2>${badge(list.length + ' 人')}</div>
    <ul class="roster">${list.map((p, i) => {
      const seat = s.seats.find(item => item.id === p.id);
      const marker = seat?.owner ? badge('房主', 'warn') : s.game ? p.alive ? '' : badge('出局') : seat?.ready ? badge('已准备', 'good') : badge('未准备');
      return `<li class="${s.game && !p.alive ? 'dim' : ''} ${p.id === s.self.id ? 'is-self' : ''}"><span class="player-avatar avatar-${i % 5}" aria-hidden="true">${escape([...p.name][0])}<small>${i + 1}</small></span><span class="person-name">${escape(p.name)}${p.id === s.self.id ? '（你）' : ''}</span>
        <span class="dot ${seat?.online ? 'on' : ''}" title="${seat?.online ? '在线' : '离线'}" aria-label="${seat?.online ? '在线' : '离线'}"></span>${marker}
        ${canKick && p.id !== s.self.id ? button('踢出玩家', 'kick', { kind: 'ghost slim', value: p.id, disabled: busy }) : ''}
      </li>`;
    }).join('')}</ul></section>`;
}

function recoveryPanel(s) {
  const requests = s.requests ?? [];
  return `<section class="panel"><h2>座位恢复</h2><p class="muted small">保管你的恢复码，换设备或跨房回归时使用。</p>
    <div class="actions">${button('生成新恢复码', 'rotate-code', { kind: 'ghost', disabled: busy })}</div>
    ${requests.length ? `<ul class="rows">${requests.map(r => `<li><span class="person-name">${escape(r.name)}</span>${button('批准', 'approve', { value: r.id, kind: 'slim', disabled: busy })}${button('拒绝', 'deny', { value: r.id, kind: 'ghost slim', disabled: busy })}</li>`).join('')}</ul>` : ''}</section>`;
}

function roomConfig(s) {
  if (s.room.type === 'wolf') {
    return `${chips([s.config.board ? '自定义板子' : '推荐板子', s.config.winMode === 'edge' ? '屠边' : '屠城', s.config.nightSeconds + ' 秒夜晚', s.config.sheriffEnabled ? '警长1.5票' : '无警长', s.config.lastWords ? '首夜/放逐遗言' : '无遗言'])}
      <details data-detail="board"><summary>查看角色配置</summary>
        ${chips(WOLF_KEYS.map((role, i) => ROLES[role].name + ' ' + s.board.counts[i]))}
        <p class="muted small">狼队 ${s.board.wolves} · 好人 ${s.board.good} · 神职 ${s.board.gods} · 平民 ${s.board.villagers} · 共 ${s.board.size} 张。</p>
        <p class="muted small">同守同救失效。重复神职各自行动，女巫药剂独立，猎人天亮翻牌开枪且被猎人带走也可开枪。</p>
      </details>`;
  }
  return `${chips([AVALON_PRESETS[s.config.preset].name, s.board.good + ' 好人', s.board.bad + ' 邪恶', s.room.count >= 8 && s.config.ladyEnabled ? '湖中仙女' : '无仙女'])}
    <details data-detail="board"><summary>查看角色配置</summary>${chips(s.board.roles.map(role => ROLES[role].name))}</details>`;
}

function nameIn(players, id) {
  return players.find(p => p.id === id)?.name ?? '—';
}
function nameOf(id) { return nameIn(snapshot?.game?.players ?? snapshot?.seats ?? [], id); }
function aliveIds(g) { return g.players.filter(p => p.alive).map(p => p.id); }
function namesIn(players, ids) { return ids?.length ? ids.map(id => nameIn(players, id)).join('、') : '无'; }

function seatsChoice(game, ids, selected, key = 'pick', disabled = false) {
  if (page.view === 'room' && snapshot?.self) {
    const names = Array.isArray(selected) ? selected.filter(Boolean).map(nameOf) : selected ? [nameOf(selected)] : [];
    return `<div class="selection-hint"><span>${names.length ? '已选：' + escape(names.join('、')) : '← 点击两侧亮起的头像选择 →'}</span>${key === 'team-pick' ? '<small>选择 ' + snapshot.game.avalon.taskSize + ' 人</small>' : ''}</div>`;
  }
  return `<div class="options">${game.players.map((p, i) => !ids.includes(p.id) ? '' : `<button type="button" class="option" data-act="${key}" data-value="${p.id}" data-focus="option-${p.id}"
    aria-pressed="${Array.isArray(selected) ? selected.includes(p.id) : selected === p.id}"${disabled ? ' disabled' : ''}><span class="seat-num">${i + 1}</span><span class="person-name">${escape(p.name)}</span></button>`).join('')}</div>`;
}

function identityPanel(s) {
  const g = s.game;
  return `<section class="panel identity-preview" data-key="action-panel"><button type="button" class="identity-card-back" data-act="identity" data-identity-card data-facing="back" aria-label="翻开身份卡"><span aria-hidden="true">☾</span></button><h2>属于你的秘密，已送达</h2><p class="muted">请单独查看屏幕。身份卡可以在本局随时重看。</p>
    ${s.room.type === 'wolf' ? note('夜间每位玩家都会有可点击、可阅读的互动。') : ''}
    <div class="actions">${button(g.me.confirmed ? '重看身份' : '翻开身份卡', 'identity', { kind: 'primary' })}</div>
    ${g.me.confirmed ? '<p class="muted small subtitle">你已确认身份，等待其他玩家查看。</p>' : ''}
  </section>`;
}

function showIdentity() {
  const g = snapshot?.game;
  const roleKey = g?.me.role;
  const role = ROLES[roleKey];
  if (!role || g.phase === 'ended') return;
  const intel = g.me.intel;
  const checks = g.me.checks ?? [];
  const reminder = learningDeck.draw(g.me.role + ':identity', IDENTITY_TIPS[g.me.role], 'identity:' + Date.now() + ':' + (++identityViews));
  const roleCopy = [['能力', role.ability], ['目标', role.goal], ['操作', role.how], ['新手提示', role.tip]];
  showDialog('身份卡 · 仅你可见', `<div class="identity-card-scene" data-role="${roleKey}"><div class="identity-card-inner" data-identity-card data-facing="front" data-role="${roleKey}">
    <article class="identity-card-face identity-card-front" data-role="${roleKey}"><div class="role-sheet">
      <div class="card-filigree" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div class="card-provenance"><span>${GAMES[g.type].name}</span><span>${escape(role.side)}阵营</span></div>
      ${livingPortrait(roleKey, 'identity-portrait')}
      <div class="card-nameplate"><h3>${escape(role.name)}</h3></div>
    </div>
    <div class="role-copy">${roleCopy.map(([key, value]) => `<p><strong>${key}</strong>${escape(value)}</p>`).join('')}</div>
    <aside class="identity-tip"><span class="eyebrow">首轮行动提醒</span><p>${escape(reminder)}</p></aside>
    ${intel ? `<h3>${intel.label}</h3><p class="muted small">${escape(namesIn(g.players, intel.players))}</p>` : ''}
    ${checks.length ? `<h3>你的查验记录</h3><ul class="rows">${checks.map(c => `<li>第 ${c.day} 夜 · ${escape(nameOf(c.target))} · ${escape(c.camp)}</li>`).join('')}</ul>` : ''}
    <p class="identity-guide-note">${escape(IDENTITY_GUIDE_COPY)}</p></article>
    <span class="card-edge-lights" aria-hidden="true"></span>
    <button type="button" class="identity-card-face identity-card-back" inert aria-hidden="true" data-act="identity-flip" aria-label="翻回身份卡正面"><span class="card-back-emblem" aria-hidden="true">☾</span><strong>身份已翻至卡背</strong><small>轻触再次翻看正面</small></button>
    </div></div>
    <div class="actions identity-actions">${g.phase === 'identity' && !g.me.confirmed ? button('确认身份', 'identity-confirm', { kind: 'primary' }) : button('收起身份卡', 'close', { kind: 'primary' })}${button('翻至卡背', 'identity-flip', { kind: 'ghost' })}${button('暂时遮屏', 'privacy', { kind: 'ghost' })}</div>`, 'identity');
  prepareLivingPortrait(roleKey);
  const card = dialogContent.querySelector('[data-identity-card]');
  if (!simplifiedMotion()) identityReveal = card.animate?.([
    { transform: 'rotateY(-180deg)', offset: 0 },
    { transform: 'rotateY(-180deg)', offset: .14 },
    { transform: 'rotateY(0deg)', offset: 1 }
  ], { duration: 1160, easing: 'cubic-bezier(.36,.04,.22,1)' });
}

function flipIdentity() {
  const card = dialogContent.querySelector('[data-identity-card]');
  if (!card || dialogKind !== 'identity') return;
  identityReveal?.cancel();
  identityReveal = null;
  const cover = card.dataset.facing === 'front';
  const face = card.querySelector('.identity-card-front');
  const back = card.querySelector('.identity-card-back');
  const toggle = dialogContent.querySelector('.identity-actions [data-act="identity-flip"]');
  if (document.activeElement === back) toggle.focus({ preventScroll: true });
  card.dataset.facing = cover ? 'back' : 'front';
  face.inert = cover;
  back.inert = !cover;
  face.setAttribute('aria-hidden', String(cover));
  back.setAttribute('aria-hidden', String(!cover));
  toggle.textContent = cover ? '翻回正面' : '翻至卡背';
}

function wolfDraftStatus(g) {
  return `<details data-detail="wolf-votes"><summary>狼队刀票</summary>
    <ul class="rows">${g.me.wolves.map(w => `<li><span class="person-name">${escape(nameOf(w.id))}</span>
      ${badge(w.locked ? w.target ? '已锁定 · ' + nameOf(w.target) : '已弃权' : w.draft ? '暂选 · ' + nameOf(w.draft) : '未选', w.locked ? 'good' : '')}</li>`).join('')}</ul></details>`;
}

function privateFeedback(kind, summary) {
  const glyph = { inspect: 'inspect', save: 'potion', poison: 'potion', guard: 'guard', bite_vote: 'bite_vote', lake: 'lake' }[kind];
  if (!glyph) return note(summary, 'success');
  return `<div class="skill-feedback" data-key="skill-${kind}" data-skill="${kind}"><span class="skill-mark" aria-hidden="true">${effectIcon(glyph)}</span><p>${escape(summary)}</p></div>`;
}
function nightLockedActionBanner(g, allowStudy = false) {
  const { me } = g;
  const autoAdvance = g.night?.autoAdvance !== false;
  if (!g.night || !me.action) return '';
  let summary = me.action.kind === 'pass' ? '你已主动放弃本夜行动。' : '你的夜间行动已锁定。';
  if (me.action.kind === 'inspect') summary = '查验结果 · ' + nameOf(me.action.target) + ' 属于' + me.action.camp + '阵营';
  const actionSummary = { save: '解药已使用', poison: '毒药已使用', guard: '守护已锁定', bite_vote: '狼队刀票已锁定' }[me.action.kind];
  if (actionSummary) summary = actionSummary + ' · ' + nameOf(me.action.target);
  return `<div class="night-done-bar" data-state="locked">${privateFeedback(me.action.kind, summary)}${!autoAdvance ? '<p class="muted tiny">本夜按倒计时推进，可安心等候。</p>' : me.canAct && me.nightReady ? '<p class="muted tiny">你已准备天亮，等待其他玩家完成。</p>' : ''}<div class="actions">${autoAdvance && me.canAct && !me.nightReady ? button('准备天亮', 'night-ready', { kind: 'primary', disabled: busy || g.paused }) : ''}${allowStudy ? button('进入月下小课堂', 'room-tab', { value: 'learn', kind: 'ghost' }) : ''}</div></div>`;
}

function nightTargetGrid(s, choice) {
  const g = s.game;
  const { me } = g;
  const mayChoose = choice.ids.length > 0;
  return `<div class="night-seat-grid" role="group" aria-label="存活座位">${g.players.map((p, index) => {
    if (!p.alive) return '';
    const eligible = choice.ids.includes(p.id);
    const active = choice.selected.includes(p.id);
    const wolf = me.wolves?.find(peer => peer.id === p.id);
    const markers = [
      wolf ? (wolf.locked ? wolf.target ? `已锁定 · ${nameOf(wolf.target)}` : '已弃权' : wolf.draft ? `暂选 · ${nameOf(wolf.draft)}` : '狼队友 · 未选') : '',
      p.id === me.previousGuard && mayChoose ? '昨夜守护 · 不可选' : '',
      p.id === me.bite ? '本夜刀口' : '',
      p.id === s.self.id ? '自己' : ''
    ].filter(Boolean);
    const caption = `<span class="night-seat-number">${index + 1} 号</span><strong>${escape(p.name)}</strong>${markers.map(marker => `<small${marker === '本夜刀口' ? ' class="knife-mark"' : ''}>${escape(marker)}</small>`).join('')}`;
    return mayChoose
      ? `<button type="button" class="night-seat" data-key="night-seat-${p.id}" data-act="pick" data-value="${p.id}" aria-pressed="${active}"${!eligible || busy || g.paused ? ' disabled' : ''}>${caption}</button>`
      : `<div class="night-seat" data-key="night-seat-${p.id}" data-state="read-only">${caption}</div>`;
  }).join('')}</div>`;
}

function nightPanel(s) {
  const g = s.game;
  const { me } = g;
  const active = me.canAct && !me.action;
  const unavailable = busy || g.paused;
  const role = me.role;
  const wolf = role === 'wolf';
  const witch = role === 'witch';
  const actionLabel = { wolf: '锁定刀票', guard: '确认守护', seer: '确认查验', witch: '确认用毒' };
  const instruction = {
    wolf: '选择一名活人作为暂选。你可以改选，也可以选择狼队成员或自己。',
    guard: '可守自己。昨夜守护过的座位本夜不可选。',
    seer: '选中目标后确认。查验只显示阵营，结果仅你可见。',
    witch: '本夜最多使用一瓶药。守护与解药会冲突，毒药不可抵消。'
  };
  const choice = seatInteraction(s);
  const waitingTip = learningDeck.draw(role + ':waiting', IDENTITY_TIPS[role], lessonContext(g));
  let controls = '';
  let interaction = `<div class="waiting-tip"><span class="eyebrow">夜晚等候提示</span><p>${escape(waitingTip)}</p></div>`;
  if (me.action) {
    interaction = nightLockedActionBanner(g, !s.learningDisabled);
  }
  if (active) {
    const selfDraft = choice.selected[0];
    const guideTip = NIGHT_GUIDE_PROMPTS[role] ?? '操作前可以先看看【角色引导】';
    interaction = `${s.learningDisabled ? '' : `<button type="button" class="guide-tip-banner" data-act="room-tab" data-value="guide"><span>✧ ${escape(guideTip)}</span><strong>查看 →</strong></button>`}
      <p class="muted small">${instruction[role]}</p>
      ${witch ? chips(['狼刀 · ' + (me.bite ? nameOf(me.bite) : '无'), '解药 ' + (me.potions.save ? '1' : '0'), '毒药 ' + (me.potions.poison ? '1' : '0')]) : ''}
      ${nightTargetGrid(s, choice)}`;
    controls = `<div class="night-controls" data-key="night-controls">
      ${witch && me.canSave ? button('使用解药', 'night-save', { kind: 'primary', disabled: unavailable }) : ''}
      ${!witch || me.potions.poison ? button(actionLabel[role], 'night-target', { kind: witch ? '' : 'primary', disabled: unavailable || !selfDraft }) : ''}
      ${button('主动放弃', 'night-pass', { kind: 'ghost', disabled: unavailable })}</div>`;
  }
  if (witch && g.phase === 'night_two' && !me.action && !active) {
    interaction = note('狼刀 · ' + (me.bite ? nameOf(me.bite) : '无') + '。你在本夜没有可用药剂。');
  }
  const memoBox = `<details class="night-memo" data-detail="night-memo" data-key="night-memo"><summary>本局私人速记便签${ui.memo?.trim() ? ' · 已记录' : ''}</summary><label class="field"><span class="muted tiny">仅保存在本机，可记录警徽流、查验与怀疑对象（换局自动清空）</span><textarea name="memo" data-focus="memo" rows="3" maxlength="400" placeholder="例如：3号首夜金水，明天警徽流 5 → 8">${escape(ui.memo ?? '')}</textarea></label></details>`;
  const body = `<section class="panel" data-key="action-panel">${interaction}
    ${active ? '' : nightTargetGrid(s, choice)}
    ${wolf && me.wolves && g.phase === 'night_one' ? wolfDraftStatus(g) : ''}
    ${memoBox}</section>`;
  return { body, controls };
}

let nightCloseTimer;
function cancelNightFade() {
  clearTimeout(nightCloseTimer);
  delete nightDialog.dataset.leaving;
  nightContent.inert = false;
}
function closeNightWindow() {
  cancelNightFade();
  if (nightDialog.open) nightDialog.close();
  if (nightContent.dataset.state !== 'closed') patchHTML(nightContent, '');
  nightContent.dataset.state = 'closed';
}

function dismissNightWindow() {
  ui.nightOpen = false;
  if (nightDialog.open && !simplifiedMotion() && nightDialog.animate) {
    if (nightDialog.dataset.leaving) return;
    nightDialog.dataset.leaving = 'true';
    nightContent.inert = true;
    nightCloseTimer = setTimeout(() => {
      closeNightWindow();
      paint();
      $('.night-reopen')?.focus({ preventScroll: true });
    }, 700);
    return;
  }
  paint();
  $('.night-reopen')?.focus({ preventScroll: true });
}

function syncNightWindow() {
  const s = page.view === 'room' ? snapshot : null;
  const scope = nightScope(s);
  if (scope && !ui.nightOpen && nightDialog.dataset.leaving && nightContent.dataset.phase === s.game.phase && document.body.dataset.private !== 'true') return;
  if (!scope || !ui.nightOpen || document.body.dataset.private === 'true') {
    closeNightWindow();
    return;
  }
  if (nightDialog.dataset.leaving) cancelNightFade();
  if ((openingDialog?.open || publicDialog?.open || dialog.open) && !nightDialog.open) return;
  const g = s.game;
  const pending = isNightActionPending(g);
  const chat = Array.isArray(g.me.chat);
  let tab = ui.roomTab;
  if ((tab === 'learn' && pending) || (tab === 'chat' && !chat) || !['action', 'guide', 'learn', 'chat'].includes(tab)) tab = 'action';
  const paneTop = $('#night-pane')?.scrollTop ?? 0;
  const chatTop = $('#chat-lines');
  const chatScroll = chatTop && chatTop.scrollHeight - chatTop.clientHeight - chatTop.scrollTop > 24 ? chatTop.scrollTop : null;
  const action = tab === 'action' ? nightPanel(s) : null;
  const content = action ? action.body : tab === 'guide' ? roleGuidePanel(s) : tab === 'learn' ? practicePanel(s) : chatPanel(s);
  nightContent.dataset.state = 'open';
  nightContent.dataset.phase = g.phase;
  nightContent.dataset.tab = tab;
  nightContent.dataset.pending = pending;
  const nightDue = g.deadline ?? g.night?.end ?? '';
  const actionDue = pending && !g.paused ? nightDue : '';
  const nightClock = g.paused
    ? '<span class="night-clock" data-paused="true" role="timer" aria-label="已暂停">已暂停</span>'
    : nightDue
      ? `<span class="night-clock" data-clock="${nightDue}" data-urgent="${nightActionUrgent(actionDue)}" role="timer" aria-label="当前夜间阶段剩余时间">—</span>`
      : '';
  patchHTML(nightContent, `<header class="night-top" data-key="night-header">
      <div class="night-title-group"><h2 id="night-title">第 ${g.day} 夜</h2>${nightClock}</div>
      <div class="night-top-actions">${['learn', 'guide'].includes(tab) ? roleReplay(s) : ''}${chat && tab === 'action' ? button('狼队私聊', 'room-tab', { value: 'chat', kind: 'ghost slim' }) : ''}${isDevUser(s) ? button('⚙ 控场', 'night-dev-console', { kind: 'ghost slim' }) : ''}${button('遮屏', 'privacy', { kind: 'ghost slim' })}<button class="btn close" type="button" data-act="night-dismiss" aria-label="暂时关闭夜间面板" autofocus>×</button></div>
    </header>
    <nav class="night-tabs" aria-label="夜间面板" data-key="night-tabs">
      ${button('夜间行动', 'room-tab', { value: 'action', kind: 'ghost', pressed: ['action', 'chat'].includes(tab) })}
      ${button('角色引导', 'room-tab', { value: 'guide', kind: 'ghost', pressed: tab === 'guide' })}
      ${button(pending ? '月下小课堂 🔒' : '月下小课堂', 'room-tab', { value: 'learn', kind: 'ghost', pressed: tab === 'learn', disabled: pending })}
    </nav>
    <div class="night-pane" id="night-pane" data-key="night-pane-${tab}">${s.announcement ? `<p class="night-announcement" role="status">现场公告 · ${escape(s.announcement)}</p>` : ''}${content}</div>
    <footer class="night-foot" data-key="night-foot">
      ${action?.controls ?? ''}
      <p id="night-notice" class="night-notice" role="status"${toast.hidden ? ' hidden' : ''}>${toast.hidden ? '' : escape(toast.textContent)}</p>
      <p class="night-reminder" data-night-reminder data-deadline="${actionDue}" data-urgent="${nightActionUrgent(actionDue)}">点击空白处暂时关闭此操作窗口</p>
    </footer>`, document.activeElement);
  const pane = $('#night-pane');
  if (pane) pane.scrollTop = ui.resetNightPane ? 0 : paneTop;
  ui.resetNightPane = false;
  const chatLines = $('#chat-lines');
  if (chatLines) chatLines.scrollTop = chatScroll ?? chatLines.scrollHeight;
  if (!nightDialog.open) nightDialog.showModal();
}

function guideLessonSwitcher(activeTab, locked) {
  return `<div class="dual-switch" role="tablist" aria-label="引导与小课堂切换">
    ${button('角色引导', 'room-tab', { value: 'guide', kind: 'ghost slim', pressed: activeTab === 'guide' })}
    ${button(locked ? '月下小课堂 🔒' : '月下小课堂', 'room-tab', { value: 'learn', kind: 'ghost slim', pressed: activeTab === 'learn', disabled: locked })}
  </div>`;
}

function roleGuidePanel(s) {
  if (s.learningDisabled) return `<section class="panel guide-panel" data-key="guide-panel"><h2>角色引导已暂停</h2>${note('开发者已临时关闭本房间的角色引导与小课堂，请专注线下交流。', 'warn')}</section>`;
  const g = s.game;
  const role = ROLES[g.me.role];
  const guide = ROLE_GUIDE[g.me.role];
  const locked = isNightActionPending(g);
  return `<section class="panel guide-panel" data-key="guide-panel">
    <div class="spread"><h2>角色引导 · ${escape(role.name)}</h2>${badge(role.side, role.side === '好人' ? 'good' : 'danger')}</div>
    ${nightScope(s) ? '' : roleReplay(s) + guideLessonSwitcher('guide', locked)}
    ${locked ? `<div class="actions first">${button('← 返回完成本夜操作', 'room-tab', { value: 'action', kind: 'primary full' })}</div>` : ''}
    <div class="guide-tiers">
      <details open data-detail="guide-l1" class="guide-tier"><summary><span class="tier-tag">${escape(guide.l1.level)}</span><strong>${escape(guide.l1.title)}</strong></summary><p>${escape(guide.l1.body)}</p></details>
      <details open data-detail="guide-l2" class="guide-tier"><summary><span class="tier-tag">${escape(guide.l2.level)}</span><strong>${escape(guide.l2.title)}</strong></summary><p>${escape(guide.l2.body)}</p></details>
      <details data-detail="guide-l3" class="guide-tier"><summary><span class="tier-tag">${escape(guide.l3.level)}</span><strong>${escape(guide.l3.title)}</strong></summary><p>${escape(guide.l3.body)}</p></details>
      <details data-detail="guide-l4" class="guide-tier"><summary><span class="tier-tag">${escape(guide.l4.level)}</span><strong>${escape(guide.l4.title)}</strong></summary><ul class="pitfall-list">${guide.l4.items.map(item => `<li>${escape(item)}</li>`).join('')}</ul></details>
    </div>
  </section>`;
}

function practicePanel(s) {
  if (s.learningDisabled) return `<section class="panel learning-panel" data-key="learning-panel"><h2>月下小课堂已暂停</h2>${note('开发者已临时关闭本房间的小课堂与角色引导，请专注线下交流。', 'warn')}</section>`;
  const g = s.game;
  const role = ROLES[g.me.role];
  const locked = isNightActionPending(g);
  if (locked) {
    return `<section class="panel learning-panel" data-key="learning-panel"><h2>月下小课堂已锁定</h2>${note('请先完成并确认本夜角色行动，即可解锁月下小课堂。', 'warn')}<div class="actions">${button('前往完成本夜操作', 'room-tab', { value: 'action', kind: 'primary full' })}${button('先看【角色引导】', 'room-tab', { value: 'guide', kind: 'ghost full' })}</div></section>`;
  }
  const context = lessonContext(g);
  const subpage = ['home', 'strategies', 'terms', 'speeches'].includes(ui.lessonPage) ? ui.lessonPage : 'home';
  const stageBadge = g.type === 'wolf' ? '第 ' + g.day + ' ' + (g.night ? '夜' : '天') : '第 ' + (g.avalon?.round ?? 1) + ' 轮';
  let body = '';

  if (subpage === 'home') {
    const intro = lesson(g, 'intros');
    body = `<div class="role-voice-card">
      <div class="spread"><span class="lesson-label">${escape(role.name)}视角开场</span>${button('换一句 ↻', 'next-lesson', { value: 'intros', kind: 'ghost slim' })}</div>
      <p class="role-voice-quote">${escape(intro)}</p>
    </div>
    <div class="lesson-menu">
      ${button('角色打法推荐', 'lesson-page', { value: 'strategies', kind: 'primary full' })}
      ${button('术语科普', 'lesson-page', { value: 'terms', kind: 'ghost full' })}
      ${button('角色专属发言技巧', 'lesson-page', { value: 'speeches', kind: 'ghost full' })}
    </div>`;
  } else {
    const subTabs = [['strategies', '打法推荐'], ['terms', '术语科普'], ['speeches', '发言技巧']];
    const subNav = `<div class="lesson-subnav">
      ${button('‹ 返回入口', 'lesson-page', { value: 'home', kind: 'ghost slim' })}
      <div class="tab-row">${subTabs.map(([id, label]) => button(label, 'lesson-page', { value: id, kind: 'ghost slim', pressed: id === subpage })).join('')}</div>
    </div>`;

    if (subpage === 'strategies') {
      const strategy = lesson(g, 'strategies');
      let quizHtml = '';
      if (strategy.scenario && strategy.options?.length) {
        const caseOptions = questionOptions(context + ':case:' + strategy.title, strategy);
        quizHtml = `<div class="mini-quiz"><span class="lesson-label">实战小测（仅本机反馈，不影响对局）</span><p>${escape(strategy.scenario)}</p><div class="learning-choices">${caseOptions.map((item, i) => button(item.text, 'quiz', { kind: 'ghost full', value: String(i), pressed: ui.quiz === i })).join('')}</div>${ui.quiz === null ? '' : note((caseOptions[ui.quiz]?.correct ? '答对了。' : '一起看规则。') + strategy.feedback, caseOptions[ui.quiz]?.correct ? 'success' : 'warn')}</div>`;
      }
      body = `${subNav}<div class="practice-box">
        <div class="spread"><span class="lesson-label">${escape(strategy.stage || '打法推荐')}</span><strong>${escape(strategy.title || '')}</strong></div>
        <p>${escape(strategy.background)}</p>
        <p class="lesson-advice"><strong>打法建议</strong>${escape(strategy.tactic)}</p>
        <p class="muted small"><strong>新手避坑</strong> · ${escape(strategy.mistake)}</p>
        ${quizHtml}
      </div>
      <div class="lesson-controls"><span>不重复轮换 · 同阶段保留</span>${button('换一条打法 ↻', 'next-lesson', { value: 'strategies', kind: 'ghost slim' })}</div>`;
    } else if (subpage === 'terms') {
      const term = lesson(g, 'terms');
      const pinned = (LEARNING[g.me.role]?.terms ?? []).filter(t => t.priority).slice(0, 2);
      body = `${subNav}<div class="practice-box">
        <div class="spread"><span class="lesson-label">${term.priority ? '高频核心术语' : '局内常用术语'}</span>${term.priority ? badge('必懂', 'warn') : ''}</div>
        <p class="term-question">「${escape(term.term)}」</p>
        <p>${escape(term.meaning)}</p>
        ${term.example ? `<p class="muted small">${escape(term.example)}</p>` : ''}
      </div>
      <div class="lesson-controls"><span>不重复轮换 · 强关联本角色</span>${button('换一条术语 ↻', 'next-lesson', { value: 'terms', kind: 'ghost slim' })}</div>
      ${pinned.length ? `<details data-detail="core-terms" class="core-terms"><summary>本模式核心黑话速查（${pinned.map(t => t.term).join(' / ')}）</summary>${pinned.map(t => `<p class="small"><strong>${escape(t.term)}</strong>：${escape(t.meaning)} <span class="muted">${escape(t.example || '')}</span></p>`).join('')}</details>` : ''}`;
    } else {
      const speech = lesson(g, 'speeches');
      body = `${subNav}<div class="practice-box">
        <span class="lesson-label">发言场景 · ${escape(speech.scene)}</span>
        <p class="lesson-advice"><strong>话术要点</strong>${escape(speech.tip)}</p>
        <p class="speech-sample">${escape(speech.sample)}</p>
        <p class="muted small"><strong>避坑提醒</strong> · ${escape(speech.avoid)}</p>
      </div>
      <div class="lesson-controls"><span>角色专属话术 · 不重复轮换</span>${button('换一条发言技巧 ↻', 'next-lesson', { value: 'speeches', kind: 'ghost slim' })}</div>`;
    }
  }

  return `<section class="panel learning-panel" data-key="learning-panel">
    <div class="spread"><h2>月下小课堂</h2>${badge(stageBadge, 'warn')}</div>
    ${nightScope(s) ? '' : roleReplay(s) + guideLessonSwitcher('learn', false)}
    ${nightLockedActionBanner(g)}
    ${body}
    <p class="muted tiny subtitle">小课堂仅用于本机学习，不会触发任何技能或投票。</p>
  </section>`;
}

function selectedDawn(g) {
  return [...g.recent].reverse().find(e => e.kind === 'dawn' && e.day === g.day);
}

function dayPanel(s) {
  const g = s.game;
  const a = g.ballot;
  const owner = canManageRoom(s);
  if (g.phase === 'dawn') {
    const event = selectedDawn(g);
    return `<section class="panel" data-key="action-panel"><h2>${event?.dead.length ? '昨夜出局' : '昨夜是平安夜'}</h2>
      ${event?.dead.length ? chips(event.dead.map(nameOf)) : '<p class="muted">昨夜无人出局。</p>'}</section>`;
  }
  if (g.phase === 'discussion' || g.phase === 'pk_discussion') {
    const event = selectedDawn(g);
    return `<section class="panel" data-key="action-panel"><h2>${g.phase === 'discussion' ? '现场讨论' : 'PK 候选发言'}</h2>
      ${g.phase === 'discussion' && event ? note(event.dead.length ? '昨夜出局 · ' + event.dead.map(nameOf).join('、') : '昨夜是平安夜。') : ''}
      ${g.phase === 'pk_discussion' ? chips(a.candidates.map(nameOf)) : ''}
      <p class="muted">${g.phase === 'pk_discussion' ? '并列者先发言，其他存活玩家参加第二轮投票。' : '请面对面讨论。讨论完毕后，由房主开启投票。'}</p>
      <div class="actions">${owner ? button(g.phase === 'discussion' ? '开始放逐投票' : '开始 PK 投票', 'open-vote', { kind: 'primary', disabled: busy }) : ''}</div></section>`;
  }
  if (g.phase === 'day_vote' || g.phase === 'pk_vote') {
    const mine = a.submitted ? note(a.mine ? '你的选票已锁定 · ' + nameOf(a.mine) : '你已锁定弃权。', 'success') : '';
    return `<section class="panel" data-key="action-panel"><div class="spread"><h2>${PHASE_NAMES[g.phase]}</h2>${badge(a.count + ' / ' + a.total + ' 已提交')}</div>
      <p class="muted small subtitle">选票先保密，全部锁定后公布投票关系。</p>
      ${mine || (a.eligible ? seatsChoice(g, a.candidates, ui.pick, 'pick', busy) + `<div class="actions">${button('锁定选票', 'day-vote', { kind: 'primary', disabled: busy || !ui.pick })}${button('弃权', 'day-pass', { kind: 'ghost', disabled: busy })}</div>` : note('你没有本轮投票资格。'))}
      ${owner ? `<div class="actions">${button('跳过当前投票', 'force', { kind: 'danger', disabled: busy })}</div>` : ''}</section>`;
  }
  if (g.phase === 'day_hunter') {
    const actorName = g.hunterActor ? nameOf(g.hunterActor) : '猎人';
    return `<section class="panel" data-key="action-panel"><h2>猎人翻牌 · 可以开枪</h2>${roleSpotlight('hunter', 'hunter_reveal')}
      ${note('系统宣布：' + actorName + ' 为猎人（翻牌），当前可以选择开枪带走一名玩家或放弃开枪。', 'warn')}
      ${g.me.canAct ? seatsChoice(g, aliveIds(g).filter(id => id !== g.hunterActor), ui.pick, 'pick', busy) + `<div class="actions">
        ${button('确认开枪', 'day-shot', { kind: 'primary', disabled: busy || !ui.pick })}${button('放弃开枪', 'day-no-shot', { kind: 'ghost', disabled: busy })}</div>` : '<p class="muted small">等待猎人现场选择目标…</p>'}</section>`;
  }
  return `<section class="panel" data-key="action-panel"><h2>放逐已结算</h2><p class="muted">查看公开记录。夜幕即将降临。</p></section>`;
}

function avalonProgress(g) {
  const av = g.avalon;
  return `<section class="panel"><div class="spread"><h2>任务进度</h2>${badge('否决 ' + av.rejects + ' / 5', av.rejects >= 3 ? 'danger' : '')}</div>
    <ol class="result-track" aria-label="五轮任务进度">${AVALON_TASKS[g.players.length].map((size, i) => {
      const round = i + 1;
      const result = av.results.find(r => r.round === round);
      const active = round === av.round && !result;
      const state = result ? (result.passed ? 'good' : 'bad') : (active ? 'active' : '');
      const label = result ? (result.passed ? '成功' : '失败') : size + ' 人';
      const symbol = result ? effectIcon(result.passed ? 'chalice' : 'fracture') : round;
      return `<li class="result-step ${state}"${active ? ' aria-current="step"' : ''} aria-label="第 ${round} 项任务，${label}"><span class="quest-medal" aria-hidden="true">${symbol}</span><small>${label}</small></li>`;
    }).join('')}</ol>
    <p class="muted small">本轮需要 ${av.taskSize} 名队员，至少 ${av.threshold} 张失败牌才会判失败。</p></section>`;
}

function avalonPanel(s) {
  const g = s.game;
  const av = g.avalon;
  const owner = canManageRoom(s);
  if (g.phase === 'nomination') {
    const leading = s.self.id === av.leader;
    return `<section class="panel" data-key="action-panel"><div class="spread"><h2>队长提名</h2>${badge('队长 · ' + nameOf(av.leader), 'warn')}</div>
      <p class="muted small subtitle">请选择 ${av.taskSize} 名队员，之后由全员投票。</p>
      ${leading ? seatsChoice(g, g.players.map(p => p.id), ui.team, 'team-pick', busy) + `<div class="actions">${button('提交队伍 ' + ui.team.length + ' / ' + av.taskSize, 'nominate', { kind: 'primary', disabled: busy || ui.team.length !== av.taskSize })}</div>` : note('正在等候队长选人。')}
      ${owner ? `<div class="actions">${button('跳过本次提名', 'force', { kind: 'danger', disabled: busy })}</div>` : ''}</section>`;
  }
  if (g.phase === 'team_vote') {
    return `<section class="panel" data-key="action-panel"><div class="spread"><h2>组队投票</h2>${badge(av.submitted + ' / ' + g.players.length + ' 已提交')}</div>
      ${chips(av.team.map(nameOf))}<p class="muted small subtitle">过半数同意方可通过。投票结束后会公开每个人的选择。</p>
      ${g.me.teamVote ? note('你的选择已锁定 · ' + teamVotes[g.me.teamVote], 'success') : `<div class="actions">
        ${button('同意', 'choice', { value: 'yes', pressed: ui.choice === 'yes', disabled: busy })}${button('反对', 'choice', { value: 'no', pressed: ui.choice === 'no', disabled: busy })}
        ${button('锁定组队选票', 'team-vote', { kind: 'primary', disabled: busy || !ui.choice })}</div>`}
      ${owner ? `<div class="actions">${button('结束组队投票', 'force', { kind: 'danger', disabled: busy })}</div>` : ''}</section>`;
  }
  if (g.phase === 'mission') {
    const onTeam = av.team.includes(s.self.id);
    const evil = ROLES[g.me.role].side === '邪恶';
    return `<section class="panel" data-key="action-panel"><div class="spread"><h2>秘密出牌</h2>${badge(av.submitted + ' / ' + av.team.length + ' 已提交')}</div>
      ${chips(av.team.map(nameOf))}<p class="muted small subtitle">仅任务队员出牌。结算时公布牌数。</p>
      ${g.me.card ? note('任务牌已锁定 · ' + cardNames[g.me.card], 'success') : onTeam ? `<div class="actions">
        ${button('成功牌', 'choice', { value: 'success', pressed: ui.choice === 'success', disabled: busy })}
        ${evil ? button('失败牌', 'choice', { value: 'fail', pressed: ui.choice === 'fail', disabled: busy }) : ''}
        ${button('锁定任务牌', 'mission-card', { kind: 'primary', disabled: busy || !ui.choice })}</div>` : note('你没有入队，请等待结果。')}
      ${owner ? `<div class="actions">${button('结束任务等待', 'force', { kind: 'danger', disabled: busy })}</div>` : ''}</section>`;
  }
  if (g.phase === 'mission_result') {
    const result = av.results.at(-1);
    return `<section class="panel" data-key="action-panel"><h2>${result.passed ? '任务成功' : '任务失败'}</h2>
      ${chips([result.success + ' 张成功牌', result.fail + ' 张失败牌'])}
      <p class="muted small subtitle">第四轮的双失败阈值适用于 7–10 人局。稍后进入下一阶段。</p></section>`;
  }
  if (g.phase === 'assassination') {
    const isAssassin = g.me.role === 'assassin';
    return `<section class="panel" data-key="action-panel"><h2>刺杀梅林</h2>${roleSpotlight('assassin', 'assassination_open')}<p class="muted">三次任务已成功。刺客拥有一次选择机会。</p>
      ${isAssassin ? seatsChoice(g, g.players.filter(p => p.id !== s.self.id).map(p => p.id), ui.pick, 'pick', busy) + `<div class="actions">${button('确认刺杀目标', 'assassinate', { kind: 'primary', disabled: busy || !ui.pick })}</div>` : note('请在线下讨论，等待刺客提交。')}
      ${owner ? `<div class="actions">${button('放弃刺杀', 'force', { kind: 'danger', disabled: busy })}</div>` : ''}</section>`;
  }
  return '';
}

function eventText(event, players) {
  const name = id => nameIn(players, id);
  const names = ids => namesIn(players, ids);
  const votes = (rows, text) => Object.entries(rows).map(([who, v]) => name(who) + ' → ' + text(v)).join('；');
  const day = event.day ? '第 ' + event.day + ' 天' : '';
  switch (event.kind) {
    case 'sheriff_elected': return [event.target ? '警长当选 · ' + name(event.target) : '本局无警长', event.reason ?? ''];
    case 'sheriff_vote': return [event.pk ? '警长PK投票结果' : '警长投票结果', votes(event.votes, v => v ? name(v) : '弃权')];
    case 'badge_transfer': return [event.target ? '警徽移交给 ' + name(event.target) : '警徽已撕毁', ''];
    case 'sheriff_flow': return ['警徽流声明 · ' + name(event.actor), names(event.targets) + '（玩家声明，不是系统验人）'];
    case 'last_words': return ['遗言时间 · ' + name(event.actor), ''];
    case 'words_end': return ['遗言结束', name(event.actor)];
    case 'self_destruct': return [day + ' · ' + (event.seatIndex ? event.seatIndex + ' 号 ' : '') + name(event.actor) + ' 自爆（狼人）', '公开狼人身份并出局，跳过当前白天'];
    case 'hunter_reveal': return ['猎人翻牌 · ' + name(event.actor), '系统公开宣布其为猎人，可以开枪'];
    case 'lady_inspect': return ['湖中仙女查验完成', name(event.actor) + ' → ' + name(event.target) + '；阵营仅查验者可见'];
    case 'lady_result': return ['仙女查验阵营（终局复盘）', name(event.actor) + ' 查验 ' + name(event.target) + '：' + event.camp];
    case 'start': return [event.forced ? '房主强制开始' : '全员就绪，房主开启对局', '当时房主 · ' + name(event.owner)];
    case 'night': return ['第 ' + event.day + ' 夜开始', ''];
    case 'night_action': {
      const a = event.action;
      const types = { pass: '放弃行动', bite_vote: '提交刀票', guard: '守护', inspect: '查验', save: '解药', poison: '毒药' };
      return ['第 ' + event.day + ' 夜 · ' + name(event.actor) + ' · ' + (types[a.kind] || a.kind), a.target ? name(a.target) + (a.camp ? ' · ' + a.camp : '') : ''];
    }
    case 'wolf_bite':
      return [event.target ? '狼刀目标 · ' + name(event.target) : '本夜无狼刀', votes(event.votes, v => v ? name(v) : '弃权')];
    case 'night_resolution':
      return ['夜间伤害与保护结算', '守护 ' + (event.guarded ? '有' : '无') + ' · 解药 ' + (event.saved ? '有' : '无') + ' · 预结算 ' +
        (event.deaths.map(d => name(d.id) + '（' + causeNames[d.cause] + '）').join('、') || '无人出局')];
    case 'dawn': return [day + ' · ' + (event.dead.length ? '昨夜出局 ' + names(event.dead) : '昨夜是平安夜'), ''];
    case 'day_vote': return [day + ' · ' + (event.pk ? 'PK 投票' : '放逐投票'),
      votes(event.votes, v => v ? name(v) : '弃权') + (Object.keys(event.tally).length ? ' ｜ 票数 ' + Object.entries(event.tally).map(([id, n]) => name(id) + ' ' + n).join('、') : '')];
    case 'no_exile': return [day + ' · 无人放逐', event.reason];
    case 'exile': return [day + ' · 放逐 ' + name(event.target), ''];
    case 'day_shot': return [event.target ? '猎人开枪 · ' + name(event.target) : '猎人放弃开枪', ''];
    case 'team_vote':
      return ['任务 ' + event.round + ' · ' + (event.nominationSkipped ? '提名被跳过' : event.passed ? '组队通过' : '组队否决'),
        '队长 ' + name(event.leader) + ' · 队伍 ' + names(event.team) + (event.nominationSkipped ? '' : ' ｜ ' + votes(event.votes, v => teamVotes[v]))];
    case 'mission_result':
      return ['任务 ' + event.round + ' · ' + (event.passed ? '成功' : '失败'),
        '队长 ' + name(event.leader) + ' · 队伍 ' + names(event.team) + ' · 成功 ' + event.success + ' / 失败 ' + event.fail];
    case 'mission_cards':
      return ['任务 ' + event.round + ' · 任务牌归属', Object.entries(event.cards).map(([id, v]) =>
        name(id) + ' → ' + cardNames[v] + (event.defaults.includes(id) ? '（默认）' : '')).join('；')];
    case 'assassination_open': return ['三次任务成功，进入刺杀阶段', ''];
    case 'assassination': return [event.hit ? '刺客命中梅林' : '刺客未命中梅林', '目标 · ' + name(event.target)];
    case 'host_action': return ['管理操作 · ' + event.operation, (event.actor === 'dev' ? '开发者' : name(event.actor)) + (event.missing.length ? ' · 未提交或未操作 ' + names(event.missing) : '')];
    case 'owner_change': return ['房主转交 · ' + name(event.target), event.reason];
    case 'finish': return [labels[event.winner], event.reason];
    default: return ['游戏事件', ''];
  }
}

function roleSpotlight(role, event) {
  return `<figure class="role-spotlight" data-role="${role}" data-event="${event}">${portrait(role, '', { lazy: true })}</figure>`;
}

function timeline(events, players) {
  return `<ol class="timeline">${events.map(event => {
    const [main, detail] = eventText(event, players);
    const featured = event.visible ? { self_destruct: 'wolf', hunter_reveal: 'hunter', assassination: 'assassin' }[event.kind] : null;
    return `<li data-event="${escape(event.kind)}"><span class="event-time">${clockTime(event.at)}</span><strong>${escape(main)}</strong>${detail ? '<span class="event-detail">' + escape(detail) + '</span>' : ''}${featured ? roleSpotlight(featured, event.kind) : ''}</li>`;
  }).join('')}</ol>`;
}

function playersSummary(report) {
  if (!report?.players?.some(p => Object.hasOwn(ROLES, p.role))) return '';
  return `<section class="panel role-gallery" data-key="role-gallery"><h2>身份揭晓</h2><ul class="role-gallery-grid">
    ${report.players.map((p, i) => {
      const role = Object.hasOwn(ROLES, p.role) ? ROLES[p.role] : null;
      return `<li data-key="revealed-${p.id}"${role ? ` data-role="${p.role}"` : ''}>${role ? portrait(p.role, '', { lazy: true }) : ''}<small>${i + 1} 号</small><strong>${escape(p.name)}</strong>${role ? badge(role.name, role.side === '好人' ? 'good' : 'warn') : ''}</li>`;
    }).join('')}</ul></section>`;
}

function avatarImage(avatar, name, className = '') {
  const file = { wolf: 'wolf', knight: 'knight', cat: 'mooncat' }[avatar];
  return file ? `<span class="seat-art ${className}" data-figure="${file}">${particleOrbit}<img src="/assets/${file}.webp" alt="" width="56" height="56"></span>` : `<span class="seat-initial ${className}" aria-hidden="true">${escape(name ? [...name][0] : '☾')}</span>`;
}
function skullIcon() {
  return '<svg class="skull-icon" viewBox="0 0 48 48" aria-hidden="true"><path d="M9 21C9 10 16 5 24 5s15 5 15 16c0 7-4 11-9 13v7H18v-7c-5-2-9-6-9-13Z" fill="#eee1cc" stroke="#675f70" stroke-width="2"/><ellipse cx="18" cy="22" rx="4" ry="5" fill="#62586e"/><ellipse cx="30" cy="22" rx="4" ry="5" fill="#62586e"/><path d="m24 27-3 5h6Z" fill="#8b8094"/><path d="M22 36v5m4-5v5" stroke="#8b8094" stroke-width="2"/><path d="m8 9 2-4m28 4 2-4" stroke="#e7c98c" stroke-width="2" stroke-linecap="round"/></svg>';
}
function seatInteraction(s) {
  const g = s.game; if (!g) return { ids: [], key: '', selected: [] };
  if (isNightActionPending(g)) {
    const role = g.me.role;
    if (role === 'witch' && !g.me.potions.poison) return { ids: [], key: '', selected: [] };
    const ids = aliveIds(g).filter(id => role === 'guard' ? id !== g.me.previousGuard : true);
    const draft = role === 'wolf' && !ui.draftTouched ? g.me.wolves?.find(w => w.id === s.self.id)?.draft : ui.pick;
    return { ids, key: 'pick', selected: ids.includes(draft) ? [draft] : [] };
  }
  if (['day_vote', 'pk_vote'].includes(g.phase) && g.ballot.eligible && !g.ballot.submitted) return { ids: g.ballot.candidates, key: 'pick', selected: [ui.pick] };
  if (g.phase === 'day_hunter' && g.me.canAct) return { ids: aliveIds(g).filter(id => id !== g.hunterActor), key: 'pick', selected: [ui.pick] };
  if (g.phase === 'nomination' && g.avalon.leader === s.self.id) return { ids: g.players.map(p => p.id), key: 'team-pick', selected: ui.team };
  if (g.phase === 'assassination' && g.me.role === 'assassin') return { ids: g.players.filter(p => p.id !== s.self.id).map(p => p.id), key: 'pick', selected: [ui.pick] };
  if (['sheriff_vote', 'sheriff_pk_vote'].includes(g.phase) && g.election.eligible && !g.election.submitted) return { ids: g.election.candidates, key: 'pick', selected: [ui.pick] };
  if (g.phase === 'badge_transfer' && g.badgeActor === s.self.id) return { ids: aliveIds(g), key: 'pick', selected: [ui.pick] };
  if (g.phase === 'lady_lake' && g.avalon.lady.holder === s.self.id) return { ids: g.avalon.lady.eligible, key: 'pick', selected: [ui.pick] };
  return { ids: [], key: '', selected: [] };
}
function seatRails(s) {
  const players = s.game?.players ?? s.seats;
  const count = s.game ? players.length : s.room.max;
  const middle = Math.ceil(count / 2), choice = seatInteraction(s);
  const cells = Array.from({ length: count }, (_, i) => {
    const p = players[i]; if (!p) return `<div class="table-seat empty-seat" data-key="empty-${i}"><span class="seat-portrait"><span>＋</span><small>${i + 1}</small></span><span class="seat-name">等朋友</span></div>`;
    const seat = s.seats.find(x => x.id === p.id); const dead = s.game && !p.alive;
    const selected = choice.selected.includes(p.id), eligible = choice.ids.includes(p.id);
    const special = [p.id === s.game?.sheriff?.holder ? '警长' : null, p.id === s.game?.avalon?.leader ? '队长' : null, p.id === s.game?.avalon?.lady?.holder ? '仙女' : null].filter(Boolean).join(' · ');
    const flowIndex = s.game?.sheriff?.flow?.indexOf(p.id) ?? -1;
    const flowMark = flowIndex < 0 ? '' : `<small class="seat-flow" title="公开警徽流">徽流 ${flowIndex + 1}</small>`;
    const exit = dead ? (p.exit === 'exile' ? '流放' : '出局') : '';
    const deathMark = p.exit === 'exile' ? '<span class="exile-stamp">流放</span>' : skullIcon();
    return `<button type="button" class="table-seat avatar-${i % 5}${dead ? ' is-dead' : ''}${p.id === s.self.id ? ' is-me' : ''}${selected ? ' is-selected' : ''}${eligible ? ' is-eligible' : ''}" data-key="seat-${p.id}" data-act="${s.takeover ? 'takeover-seat' : eligible ? choice.key : 'seat-info'}" data-value="${p.id}" aria-pressed="${selected}" aria-label="${i + 1}号 ${escape(p.name)}${s.takeover ? '，' + ROLES[p.role].name : ''}${special ? '，' + special : ''}${dead ? '，' + exit : ''}" title="${escape(p.name)}"><span class="seat-portrait">${avatarImage(p.avatar, p.name)}<small class="seat-number">${i + 1}</small>${flowMark}${special ? `<span class="seat-office">${special}</span>` : ''}${dead ? `<span class="seat-death">${deathMark}</span>` : ''}${!s.game ? `<span class="ready-dot ${seat?.ready ? 'ready' : ''}" aria-label="${seat?.ready ? '已准备' : '未准备'}"></span>` : ''}${selected ? '<span class="seat-check">✓</span>' : ''}</span><span class="seat-name">${escape(p.name)}</span>${s.takeover ? `<span class="seat-role" data-role="${p.role}">${escape(ROLES[p.role].name)}</span>` : ''}${!seat?.online ? '<span class="offline-mark">离线</span>' : ''}</button>`;
  });
  const rail = (items, side) => `<aside class="seat-rail ${side} rows-${middle}" aria-label="${side === 'left' ? '左' : '右'}侧玩家">${items.join('')}</aside>`;
  return { left: rail(cells.slice(0, middle), 'left'), right: rail(cells.slice(middle), 'right') };
}
function compactStage(s) {
  const g = s.game;
  if (!g) { const tut = s.room.type === 'avalon' ? s.avalonTutorial : null; const tutActive = Boolean(tut?.active); return `<header class="table-status" data-key="table-status"><span class="eyebrow">${tutActive ? (tut.allConfirmed ? '全员已正式准备' : '观看教程中') : (s.allReady ? '全员已就绪' : '准备入座')}</span><h2>${s.room.count} / ${s.room.max} 人</h2><small>${tutActive ? `正式准备 ${tut.confirmedCount} / ${tut.totalCount}` : `准备 ${s.seats.filter(p => p.ready).length} / ${s.seats.length}`}${s.configConfirmed ? ' · 配置已确认' : ' · 待房主确认配置'}</small></header>`; }
  const time = g.night?.end ?? g.deadline;
  const caption = g.outcome ? labels[g.outcome.winner] : PHASE_NAMES[g.phase];
  return `<header class="table-status" data-key="table-status"><span class="eyebrow">${g.type === 'wolf' ? '第 ' + g.day + ' ' + (g.night ? '夜' : '天') : '第 ' + g.avalon.round + ' 项任务'}</span><h2>${escape(caption)}</h2>${g.paused ? `<span class="table-clock" data-paused="true" role="timer" aria-label="已暂停">已暂停</span>` : time ? `<span class="table-clock" data-key="clock-${g.phase}-${g.wordsActor ?? ''}" data-clock="${time}" role="timer" aria-label="阶段剩余时间">—</span>` : ''}${g.sheriff?.holder ? `<small>警长 ${escape(nameOf(g.sheriff.holder))} · 1.5 票</small>` : ''}</header>`;
}
function publicMessage(s) {
  if (!s.game) { const tut = s.room.type === 'avalon' ? s.avalonTutorial : null; if (tut?.active && !tut.allConfirmed) return `全员介绍视频观看中：已正式准备 ${tut.confirmedCount} / ${tut.totalCount} 人，全部完成后方可开启游戏。`; return s.allReady ? (s.configConfirmed ? '全员已准备就绪，等待房主手动点击【开启游戏】。' : '全员已准备，请房主先确认一次本局配置再开启游戏。') : '朋友们进入同一圆桌，房主确认配置、全员准备后即可开局。'; }
  const g = s.game;
  if (g.phase === 'ended' && g.outcome?.reason) return '结束原因：' + g.outcome.reason;
  if (g.phase === 'day_hunter') return (g.hunterActor ? nameOf(g.hunterActor) : '猎人') + ' 翻牌为猎人，当前可以开枪。';
  if (g.phase === 'last_words') return nameOf(g.wordsActor) + ' 正在发表遗言，可随时点击跳过遗言。';
  if (g.phase === 'badge_transfer') return nameOf(g.badgeActor) + ' 正在移交或撕毁警徽。';
  if (g.phase.startsWith('sheriff_')) return '首夜结果尚未公布，先完成警长竞选。警下选民每人 1 票。';
  const recent = g.recent.filter(e => !['night', 'start', 'words_end'].includes(e.kind)).at(-1);
  if (recent) { const [main] = eventText(recent, g.players); return main; }
  return g.night ? '夜幕降临。请在夜间面板完成操作，随后可进入小课堂。' : '请面对面讨论，秘密身份只给自己看。';
}
function sheriffPanel(s) {
  const g = s.game, e = g.election, phase = g.phase;
  const owner = canManageRoom(s);
  if (phase === 'last_words') return `<section class="panel" data-key="action-panel"><h2>请 ${escape(nameOf(g.wordsActor))} 发言</h2><p class="muted small">发表遗言或直接点击【跳过遗言】进入下一阶段，倒计时结束后也会自动继续。</p><div class="actions">${g.wordsActor === s.self.id ? button('跳过遗言 / 结束发言', 'words-done', { kind: 'primary full', disabled: busy }) : ''}</div></section>`;
  if (phase === 'badge_transfer') return `<section class="panel" data-key="action-panel"><h2>警徽的下一站</h2><p class="small muted">出局警长选择存活玩家接徽，或撕毁警徽；30 秒未操作自动撕毁。</p>${g.badgeActor === s.self.id ? seatsChoice(g, aliveIds(g), ui.pick) + `<div class="actions">${button('确认移交', 'badge-give', { kind: 'primary full', disabled: busy || !ui.pick })}${button('撕毁警徽', 'badge-break', { kind: 'ghost full', disabled: busy })}</div>` : note('等待出局警长操作。')}</section>`;
  if (!e) return '';
  if (phase === 'sheriff_signup') return `<section class="panel" data-key="action-panel"><h2>要上警吗？</h2><p class="muted small">首夜死讯公布前竞选。警长在放逐投票中有 1.5 票，并可声明警徽流。</p><p class="small muted">已表态 ${e.signupCount} / ${g.players.length}</p><div class="actions">${button('我要竞选', 'sheriff-run', { kind: 'primary full', pressed: e.signups[s.self.id] === true, disabled: busy })}${button('留在警下', 'sheriff-stay', { kind: 'ghost full', pressed: e.signups[s.self.id] === false, disabled: busy })}${owner ? button('报名结束', 'sheriff-advance', { kind: 'ghost slim', disabled: busy }) : ''}</div></section>`;
  if (['sheriff_speech', 'sheriff_pk_speech'].includes(phase)) return `<section class="panel" data-key="action-panel"><h2>${phase === 'sheriff_speech' ? '候选人发言' : '警长平票 PK'}</h2>${chips(e.candidates.map(nameOf))}<p class="small muted">按座位现场发言，房主确认后开启投票。平票最多 PK 一次。</p><div class="actions">${phase === 'sheriff_speech' && e.candidates.includes(s.self.id) ? button('我退水', 'sheriff-stay', { kind: 'ghost full', disabled: busy }) : ''}${owner ? button('发言完成，投票', 'sheriff-advance', { kind: 'primary full', disabled: busy }) : ''}</div></section>`;
  return `<section class="panel" data-key="action-panel"><h2>警下投票选警长</h2><p class="small muted">候选人不投票，本次每名选民都是 1 票。</p>${e.submitted ? note(e.mine ? '已投给 ' + nameOf(e.mine) : '你已弃权。', 'success') : e.eligible ? seatsChoice(g, e.candidates, ui.pick) + `<div class="actions">${button('锁定警长选票', 'sheriff-vote', { kind: 'primary full', disabled: busy || !ui.pick })}${button('弃权', 'sheriff-abstain', { kind: 'ghost full', disabled: busy })}</div>` : note('你本轮没有警下投票资格。')}<p class="muted tiny">提交 ${e.count} / ${e.total}</p></section>`;
}
function lakePanel(s) {
  const g = s.game, lady = g.avalon.lady, acting = lady.holder === s.self.id;
  if (g.phase === 'lady_result') {
    const result = g.me.ladyChecks?.at(-1);
    return `<section class="panel" data-key="action-panel"><h2>仙女查验已完成</h2>${lady.viewer === s.self.id && result ? button('查看私密查验结果', 'lady-result', { kind: 'primary' }) : note('查验者正在私下查看阵营结果。')}<p class="muted small">可在线下表述你的判断；系统不会向全桌公开阵营。</p><div class="actions">${lady.viewer === s.self.id ? button('我看好了，继续', 'lady-continue', { kind: 'primary full' }) : ''}</div></section>`;
  }
  return `<section class="panel" data-key="action-panel"><h2>湖中仙女</h2><p class="small muted">${escape(nameOf(lady.holder))} 持有仙女。只能查看阵营，不能选自己或曾使用仙女的玩家。查验后把标记交给目标。</p>${acting ? seatsChoice(g, lady.eligible, ui.pick) + `<div class="actions">${button('确认查验阵营', 'lady-inspect', { kind: 'primary full', disabled: busy || !ui.pick })}</div>` : note('等待持有者选择目标。')}${canManageRoom(s) ? `<div class="actions">${button('跳过仙女查验', 'force', { kind: 'ghost', disabled: busy })}</div>` : ''}</section>`;
}
function outcomeEmblem(winner) {
  const kind = ['aborted', 'draw'].includes(winner) ? 'truce' : 'crown';
  return `<span class="outcome-emblem" aria-hidden="true">${effectIcon(kind)}</span>`;
}

function avalonTutorialProgressBox(s) {
  const tut = s.avalonTutorial;
  if (s.room.type !== 'avalon' || !tut?.active) return '';
  const pending = tut.totalCount - tut.confirmedCount;
  const rows = tut.players.map(p => {
    const roleTag = [p.owner ? '房主' : '', p.dev ? '开发者' : ''].filter(Boolean).join('/');
    const stateLabel = p.confirmed ? '已正式准备 ✓' : p.redirected ? '观看倒计时中' : '待点击视频';
    const stateClass = p.confirmed ? 'is-confirmed' : p.redirected ? 'is-watching' : 'is-pending';
    return `<li class="tutorial-player-pill ${stateClass}"><span>${escape(p.name)}${roleTag ? `<small>${roleTag}</small>` : ''}</span><em>${stateLabel}</em></li>`;
  }).join('');
  return `<div class="tutorial-progress-panel" data-key="tutorial-progress">
    <div class="tutorial-progress-head"><strong>介绍视频观看与正式准备进度</strong><span>${tut.confirmedCount} / ${tut.totalCount} 人已完成</span></div>
    <ul class="tutorial-player-list">${rows}</ul>
    ${pending > 0 ? `<p class="muted tiny">还有 ${pending} 位玩家尚未观看完介绍视频并点击正式准备，全员完成后房主或开发者方可开启游戏。</p>` : '<p class="tutorial-all-done">全员已完成介绍视频观看与正式准备，现在可以开启游戏！</p>'}
  </div>`;
}

function tableAction(s) {
  if (!s.game) {
    const ready = s.seats.find(p => p.id === s.self.id)?.ready;
    const isAvalon = s.room.type === 'avalon';
    const tut = isAvalon ? s.avalonTutorial : null;
    const tutActive = Boolean(tut?.active);
    const tutBlocksStart = Boolean(tut?.hasFirstTimer && !tut?.allConfirmed);
    const canStart = s.self.owner && s.configConfirmed && s.allReady && !s.board.error && !tutBlocksStart;
    const statusText = s.room.count < s.room.min
      ? '还差 ' + (s.room.min - s.room.count) + ' 位朋友。'
      : tutActive && !tut.allConfirmed
        ? `全员介绍视频观看中：已完成正式准备 ${tut.confirmedCount} / ${tut.totalCount} 人，等待所有玩家看完并确认。`
        : !s.configConfirmed
          ? '开局前，房主必须先确认或调整一次本局配置。'
          : s.allReady && !tutBlocksStart
            ? '全员已准备就绪，等待房主手动点击【开启游戏】。'
            : '等待全部玩家点击准备。全员准备后由房主手动开局。';
    const avalonPreNotice = isAvalon
      ? `<div class="note avalon-tutorial-notice" data-key="avalon-tutorial-notice"><strong>新手观看说明：</strong>首次游玩需在全员初步准备后观看完阿瓦隆教程视频，点击确认后才视为正式准备，待全部玩家观看完毕后房主或开发者方可开启游戏。</div>`
      : '';
    const tutorialBlockNote = tutActive && !tut.allConfirmed && tut.self?.confirmed
      ? note('你已完成介绍视频观看并正式准备，请等待其余玩家全部完成。', 'success')
      : '';
    const actionButtons = s.self.owner
      ? button(s.configConfirmed ? '调整本局配置' : '确认/调整本局配置', 'settings', { kind: s.configConfirmed ? 'ghost full' : 'primary full', disabled: busy }) + button('开启游戏', 'start', { kind: 'primary full', disabled: busy || !canStart })
      : tutActive
        ? button(tut.self?.confirmed ? '已观看视频并正式准备 ✓' : '请先在全屏窗口完成视频观看', 'ready', { kind: 'ghost full', disabled: true })
        : button(ready ? '已准备 ✓ · 取消' : '我准备好了', 'ready', { kind: ready ? 'ghost full' : 'primary full', disabled: busy });
    return `<section class="panel table-wait" data-key="action-panel"><h2>${s.room.count < s.room.min ? '等朋友入座' : tutActive && !tut.allConfirmed ? '等待全员看完教程' : s.allReady && !tutBlocksStart ? '房间已就绪' : '等待准备'}</h2><p class="small muted">${statusText}</p>${avalonPreNotice}${avalonTutorialProgressBox(s)}<div class="table-config">${roomConfig(s)}</div>${s.board.error ? note(s.board.error, 'warn') : ''}${!s.configConfirmed && s.self.owner ? note('请先点击下方【确认/调整本局配置】完成开局前配置确认。', 'warn') : ''}${tutorialBlockNote}<div class="actions">${actionButtons}</div></section>`;
  }
  const g = s.game;
  if (g.phase === 'ended') {
    const revealed = g.players.some(p => p.role) ? { players: g.players } : cachedArchive;
    return `<section class="panel settlement-panel" data-key="action-panel">
      <header class="outcome-heading" data-outcome="${escape(g.outcome.winner)}">${outcomeEmblem(g.outcome.winner)}<h2>${labels[g.outcome.winner]}</h2></header>
      <div class="outcome-reason"><strong>本局结束原因</strong><p>${escape(g.outcome.reason || '对局已结束')}</p></div>
      <div class="actions">${link('查看完整复盘', 'match/' + g.id, 'primary full')}${s.self.owner ? button('保留座位再一局', 'next', { kind: 'ghost full', disabled: busy }) : button('退出座位', 'leave', { kind: 'ghost full', disabled: busy })}</div>
    </section>${playersSummary(revealed)}`;
  }
  if (s.takeover) return `<section class="panel" data-key="action-panel"><h2>本局由你主持</h2><p>点头像管理玩家或代为行动。需要加时或切换昼夜时，打开开发者控场中心。</p></section>`;
  if (g.phase === 'identity') return identityPanel(s);
  if (g.phase.startsWith('sheriff_') || ['last_words', 'badge_transfer'].includes(g.phase)) return sheriffPanel(s);
  if (['lady_lake', 'lady_result'].includes(g.phase)) return lakePanel(s);
  if (g.night) return note('你已出局，当前只能查看公开进度。');
  if (g.avalon) return avalonProgress(g) + avalonPanel(s);
  return dayPanel(s);
}
function chatPanel(s) {
  const chat = s.game?.me.chat;
  if (!Array.isArray(chat)) return note('当前没有夜间私聊权限。');
  return `<section class="panel chat-panel" data-key="chat-panel"><h2>本夜狼队私聊</h2><div class="dual-switch">${button('夜间行动', 'room-tab', { value: 'action', kind: 'ghost slim', pressed: false })}${button('狼队私聊', 'room-tab', { value: 'chat', kind: 'ghost slim', pressed: true })}</div><p class="muted tiny">仅本夜有权限的狼人可见，天亮清除。</p><ul class="chat-lines" id="chat-lines" aria-live="polite">${chat.map((line, i) => `<li data-key="chat-${i}"><strong>${escape(nameOf(line.from))}</strong>${escape(line.message)}</li>`).join('')}</ul><form data-form="chat" class="fields" data-key="chat-form"><label class="field">给狼队留言<input name="message" data-focus="wolf-chat" autocomplete="off" maxlength="360" placeholder="先沟通，再锁定刀票" value="${escape(ui.chatDraft)}" required></label>${button('发送', '', { type: 'submit', kind: 'primary full', disabled: busy })}</form></section>`;
}

function devVerifyDialog() {
  if (snapshot?.devEnabled === false) {
    showDialog('开发者验证', note('此服务尚未启用开发者控场。'), 'dev-verify');
    return;
  }
  if (devAuthenticated) {
    showDialog('开发者身份已启用', `<p class="muted small">当前浏览器已验证开发者权限。进入任意房间后，点击右上角「⚙ 开发者」悬浮按钮即可打开全部控场工具。</p><div class="actions">${button('退出开发者身份', 'dev-logout', { kind: 'danger full', disabled: busy })}${button('关闭', 'close', { kind: 'ghost full' })}</div>`, 'dev-verify');
    return;
  }
  showDialog('开发者身份验证', `<p class="muted small">验证后，点房间右上角的「开发者」即可打开控场中心。</p><form data-form="dev-verify" class="fields"><label class="field">开发者口令<input type="password" name="passcode" data-focus="dev-passcode" autocomplete="off" maxlength="64" placeholder="输入开发者口令" required></label>${button('立即验证', '', { type: 'submit', kind: 'primary full', disabled: busy })}</form>`, 'dev-verify');
}

function takeoverSection(s) {
  const g = s.game;
  if (g?.type !== 'wolf' || g.phase === 'ended' || g.me.alive || !s.self) return '';
  if (!s.takeover) return `<section class="dev-box takeover-box"><strong>你已出局</strong>
    <p>如需主持余下的对局，可以接管本桌。</p>
    ${button('以上帝视角接管对局', 'dev-takeover', { kind: 'primary full', disabled: busy })}</section>`;
  const night = nightPhases.includes(g.phase);
  const dawnPending = night || g.phase === 'identity' || g.phase.startsWith('sheriff_');
  return `<section class="dev-box takeover-box"><strong>上帝视角已开启</strong>
    <p>点座位管理玩家。关闭控场中心后，也可以直接点桌上的头像。</p>
    <div class="dev-pick-grid">${g.players.map((p, i) => button((i + 1) + '号 · ' + ROLES[p.role].name, 'takeover-seat', { value: p.id, kind: 'ghost slim' })).join('')}</div>
    <div class="actions">${button('直接入夜', 'takeover-jump', { value: 'night', disabled: busy || night })}${button('直接天亮', 'takeover-jump', { value: 'dawn', disabled: busy || !dawnPending })}</div></section>`;
}

function showTakeoverSeat(id, selected = '') {
  const g = snapshot?.game, p = g?.players.find(seat => seat.id === id);
  if (!snapshot?.takeover || !p?.controls) return;
  const title = (g.players.indexOf(p) + 1) + '号 · ' + p.name;
  const choice = p.controls.find(item => item.key === selected);
  let content;
  if (choice?.targets) {
    const options = choice.targets.map(id => {
      const index = g.players.findIndex(player => player.id === id);
      return `<option value="${escape(id)}">${index + 1}号 · ${escape(g.players[index].name)}</option>`;
    }).join('');
    content = `<form class="fields" data-form="takeover-player">
      <label class="field">选择目标<select name="target" required><option value="">请选择座位</option>${options}</select></label>
      ${choice.key === 'flow' ? '<label class="field">第二警徽流<select name="second"><option value="">不指定</option>' + options + '</select></label>' : ''}
      <div class="actions">${button('返回玩家操作', 'takeover-seat', { value: id, kind: 'ghost' })}${button(choice.label, '', { type: 'submit', kind: 'primary' })}</div></form>`;
  } else {
    const potionLabel = (kind) => {
      if (!p.potions?.[kind]) return '无';
      const heldDays = Object.entries(p.withheldPotions ?? {}).filter(([, m]) => m?.[kind]).map(([d]) => '第' + d + '夜暂扣');
      return heldDays.length ? '持有（' + heldDays.join('、') + '）' : '持有';
    };
    const inventory = p.potions ? `<p class="muted small">解药：${potionLabel('save')}　毒药：${potionLabel('poison')}</p>` : '';
    content = `${inventory}<div class="dev-btn-grid">${p.controls.map(c => button(c.label, 'takeover-choice', {
      value: c.key, kind: c.key === 'out' || c.key === 'destruct' ? 'danger' : 'ghost', disabled: busy || c.targets?.length === 0
    })).join('')}</div>`;
  }
  showDialog(title, `<p>${badge(ROLES[p.role].name)} ${badge(p.alive ? '在场' : '已出局')} · ${escape(PHASE_NAMES[g.phase])}</p>${content}`, 'dev-player');
  dialogContent.dataset.player = id;
  dialogContent.dataset.choice = choice?.key ?? '';
  dialogContent.dataset.context = currentRoomContext();
}

function applyTakeoverChoice(key, fields = {}) {
  const player = dialogContent.dataset.player;
  if (dialogKind !== 'dev-player' || !snapshot?.takeover || dialogContent.dataset.context !== currentRoomContext()) return;
  send('devTakeoverPlayer', { player, key, ...fields }, { after: () => {
    if (dialogKind === 'dev-player' && dialogContent.dataset.player === player && snapshot?.takeover) showTakeoverSeat(player);
  } });
}

function renderDevConsole() {
  const s = snapshot;
  if (!s || !isDevUser(s)) return;
  const seats = s.seats ?? [];
  const g = s.game;
  const dg = s.devGame;
  const activeGame = Boolean((g && g.phase !== 'ended') || (dg && dg.phase !== 'ended'));
  const endedGame = Boolean((g && g.phase === 'ended') || (dg && dg.phase === 'ended'));
  const paused = Boolean(g?.paused || dg?.paused);
  const phaseKey = g?.phase ?? dg?.phase;
  const phaseText = phaseKey ? (PHASE_NAMES[phaseKey] ?? phaseKey) : '未开局';
  const advanceInfo = phaseAdvanceInfo(phaseKey);
  const repeat = phaseKey === 'team_vote' ? '全桌重新投票' : phaseKey === 'mission' ? '队员重新出牌' : '';
  const tabs = [
    ['flow', '流程控场'],
    ['seats', '座位房主'],
    ['adjust', '局内纠错'],
    ['order', '内容秩序'],
    ['diag', '现场诊断']
  ];
  if (!['flow', 'seats', 'adjust', 'order', 'diag'].includes(devTab)) devTab = 'flow';
  if (devTarget && !seats.some(p => p.id === devTarget)) devTarget = null;
  if (!devTarget && seats.length) devTarget = seats[0].id;

  let body = '';
  if (devTab === 'flow') {
    body = `<div class="dev-section">
      <div class="dev-status-bar">${badge('阶段 · ' + phaseText, activeGame ? 'good' : '')}${paused ? badge('计时已暂停', 'warn') : ''}${badge((s.room.type === 'wolf' ? '狼人杀' : '阿瓦隆') + ' · ' + seats.length + '人')}</div>
      ${takeoverSection(s)}
      ${activeGame ? `
        <p class="muted small">遇到未知漏洞、玩家卡顿或现场争议时，可以暂停倒计时。需要撤回最近一次阶段切换或规则调整时，点「撤销上一步」。</p>
        <div class="dev-btn-grid">
          ${s.room.type === 'wolf' ? `<div class="dev-night-setting">
            <div><strong>夜间自动推进</strong><p class="muted tiny">开启后，行动玩家全部准备好即可提前推进。关闭后，当晚将走满 ${s.config?.nightSeconds ?? 180} 秒。</p></div>
            <button type="button" class="night-mode-switch" role="switch" aria-label="夜间自动推进" aria-checked="${s.nightAutoAdvance !== false}" data-act="dev-night-auto" data-value="${s.nightAutoAdvance === false}"${busy ? ' disabled' : ''}><i aria-hidden="true"></i>${s.nightAutoAdvance === false ? '已关闭' : '已开启'}</button>
          </div>` : ''}
          ${button(paused ? '▶ 恢复倒计时' : '⏸ 暂停倒计时', 'dev-pause', { kind: paused ? 'primary' : 'ghost', disabled: busy })}
          ${button('⏱ 本阶段 +60 秒', 'dev-extend', { kind: 'ghost', disabled: busy || (s.game ?? s.devGame)?.deadline == null })}
          ${button(advanceInfo?.[0] ?? '结束' + phaseText, 'dev-skip', { kind: 'ghost', disabled: busy })}
          ${repeat ? button(repeat, 'dev-repeat-ballot', { kind: 'primary', disabled: busy }) : ''}
          ${button('撤销上一步', 'dev-undo', { kind: 'ghost', disabled: busy || !s.canUndo })}
        </div>
        <hr>
        <p class="muted tiny">紧急终止对局：</p>
        <div class="dev-btn-grid">
          ${button('保密中止（不亮底牌）', 'dev-end-secret', { kind: 'ghost', disabled: busy })}
          ${button('强制结束并揭晓底牌', 'dev-end-reveal', { kind: 'danger', disabled: busy })}
        </div>
      ` : endedGame ? `
        <p class="muted small">本局已结束。你可以保留当前座位再开一局，或清空房间。</p>
        <div class="dev-btn-grid">
          ${button('保留座位再开一局', 'dev-next', { kind: 'primary', disabled: busy })}
          ${button('清空并重置房间', 'dev-reset', { kind: 'danger', disabled: busy })}
        </div>
      ` : (() => {
        const tutBlocked = Boolean(s.room.type === 'avalon' && s.avalonTutorial?.hasFirstTimer && !s.avalonTutorial?.allConfirmed);
        return `
        <p class="muted small">当前尚未开局。${tutBlocked ? '本局有首次游玩阿瓦隆的玩家，需等待全员（含房主与开发者）看完介绍视频并正式准备后才可开局。' : '如果人数已满足，可直接代房主开启游戏（自动忽略未准备状态）。'}</p>
        <div class="dev-btn-grid">
          ${button('一键强制开局', 'dev-start', { kind: 'primary', disabled: busy || Boolean(s.board?.error) || tutBlocked })}
          ${button('清空并重置房间', 'dev-reset', { kind: 'danger', disabled: busy })}
        </div>
        ${s.board?.error ? note(s.board.error, 'warn') : ''}
        ${tutBlocked ? note(`阿瓦隆教程进度：已正式准备 ${s.avalonTutorial.confirmedCount} / ${s.avalonTutorial.totalCount} 人，全部完成后方可开启游戏。`, 'warn') : ''}
      `;
      })()}
    </div>`;
  } else if (devTab === 'seats') {
    const reqs = s.requests ?? [];
    body = `<div class="dev-section">
      ${reqs.length ? `<div class="dev-box"><strong>待审批的座位恢复申请</strong><ul class="dev-list">${reqs.map(r => `<li><span>${escape(r.name)}</span><div class="dev-row-acts">${button('批准', 'dev-approve', { value: r.id, kind: 'primary slim', disabled: busy })}${button('拒绝', 'dev-deny', { value: r.id, kind: 'ghost slim', disabled: busy })}</div></li>`).join('')}</ul></div>` : ''}
      <p class="muted small">管理在座玩家（换房主无需等待，换机码可用于掉线玩家免等恢复）：</p>
      ${seats.length ? `<ul class="dev-list">${seats.map((p, i) => `<li>
        <div class="dev-person"><strong>${i + 1}号 · ${escape(p.name)}</strong><small>${p.online ? '在线' : '离线'}${p.owner ? ' · 房主' : ''}${!activeGame && !endedGame ? (p.ready ? ' · 已准备' : ' · 未准备') : ''}</small></div>
        <div class="dev-row-acts">
          ${!p.owner ? button('设为房主', 'dev-owner', { value: p.id, kind: 'ghost slim', disabled: busy }) : ''}
          ${button('改名', 'dev-rename-open', { value: p.id, kind: 'ghost slim', disabled: busy })}
          ${button('换机码', 'dev-code', { value: p.id, kind: 'ghost slim', disabled: busy })}
          ${!activeGame && !endedGame ? button('踢出', 'dev-kick', { value: p.id, kind: 'danger slim', disabled: busy }) : ''}
        </div>
      </li>`).join('')}</ul>` : note('当前房间内暂无入座玩家。')}
    </div>`;
  } else if (devTab === 'adjust') {
    if (!activeGame) {
      body = `<div class="dev-section">${note('规则微调仅在对局进行中可用。未开局时可在「座位房主」或「流程控场」操作。')}</div>`;
    } else {
      const targetSeat = seats.find(p => p.id === devTarget);
      const isWolf = s.room.type === 'wolf';
      body = `<div class="dev-section">
        <p class="muted small">选择要调整的玩家</p>
        <div class="dev-pick-grid">${seats.map((p, i) => `<button type="button" class="btn slim ${p.id === devTarget ? 'primary' : 'ghost'}" data-act="dev-pick" data-value="${escape(p.id)}">${i + 1}号 ${escape(p.name)}</button>`).join('')}</div>
        ${targetSeat ? `<p class="muted tiny">已选中：<strong>${escape(targetSeat.name)}</strong></p>
        <div class="dev-btn-grid">
          ${isWolf ? button('切换存活 / 出局', 'dev-adj-alive', { kind: 'ghost', disabled: busy }) : ''}
          ${button('让这位玩家重新提交', 'dev-adj-reset-act', { kind: 'ghost', disabled: busy || (!isWolf && !repeat) })}
          ${isWolf ? button('指定其为警长', 'dev-adj-sheriff', { kind: 'ghost', disabled: busy }) : ''}
          ${isWolf ? button('补发女巫解药', 'dev-adj-save', { kind: 'ghost', disabled: busy }) : ''}
          ${isWolf ? button('补发女巫毒药', 'dev-adj-poison', { kind: 'ghost', disabled: busy }) : ''}
          ${isWolf ? button('触发其猎人开枪', 'dev-adj-hunter', { kind: 'ghost', disabled: busy || nightPhases.includes(phaseKey) || phaseKey === 'day_hunter' }) : ''}
          ${!isWolf && ['nomination', 'team_vote'].includes(phaseKey) ? button('指定为本轮队长', 'dev-set-leader', { kind: 'ghost', disabled: busy }) : ''}
          ${!isWolf && seats.length >= 8 && s.config?.ladyEnabled ? button('交予湖中仙女', 'dev-adj-lady', { kind: 'ghost', disabled: busy }) : ''}
        </div>` : ''}
        <hr>
        <p class="muted tiny">全局局势修补：</p>
        <div class="dev-btn-grid">
          ${isWolf ? button('收回 / 撕毁警徽', 'dev-adj-break-badge', { kind: 'ghost', disabled: busy }) : ''}
          ${!isWolf ? button('顺延下一任队长', 'dev-adj-leader', { kind: 'ghost', disabled: busy || !['nomination', 'team_vote'].includes(phaseKey) }) : ''}
          ${!isWolf ? button('否决次数 -1', 'dev-adj-rej-down', { kind: 'ghost', disabled: busy }) : ''}
          ${!isWolf ? button('否决次数 +1', 'dev-adj-rej-up', { kind: 'ghost', disabled: busy }) : ''}
          ${!isWolf ? button('任务揭晓时改判胜负', 'dev-adj-flip', { kind: 'ghost', disabled: busy || phaseKey !== 'mission_result' }) : ''}
        </div>
      </div>`;
    }
  } else if (devTab === 'order') {
    body = `<div class="dev-section">
      <p class="muted small">发送全桌临时公告（所有玩家界面顶部会立即置顶显示）：</p>
      <form data-form="dev-announce" class="fields">
        <label class="field">公告内容（留空提交即清除）<input name="announcement" maxlength="120" placeholder="例如：本局口头约定首夜女巫不可自救" value="${escape(s.announcement || '')}"></label>
        <div class="dev-btn-grid">
          ${button('发布 / 更新公告', '', { type: 'submit', kind: 'primary', disabled: busy })}
          ${s.announcement ? button('清除当前公告', 'dev-clear-announce', { kind: 'ghost', disabled: busy }) : ''}
        </div>
      </form>
      <hr>
      <p class="muted small">内容与聊天管控：</p>
      <div class="dev-btn-grid">
        ${button(s.learningDisabled ? '恢复小课堂与引导' : '临时关闭小课堂与引导', 'dev-toggle-learn', { kind: s.learningDisabled ? 'primary' : 'ghost', disabled: busy })}
        ${s.room.type === 'wolf' ? button(s.chatMuted ? '恢复狼队夜间私聊' : '临时禁言狼队夜聊', 'dev-toggle-mute', { kind: s.chatMuted ? 'primary' : 'ghost', disabled: busy }) : ''}
        ${s.room.type === 'wolf' ? button('清空当前夜聊记录', 'dev-clear-chat', { kind: 'danger', disabled: busy }) : ''}
      </div>
    </div>`;
  } else {
    const diag = s.devDiag;
    body = `<div class="dev-section">
      ${diag ? `<div class="dev-box">
        <strong>防剧透现场诊断（开发者参局安全）</strong>
        <p class="small">当前阶段：${escape(phaseText)}${diag.paused ? '（已暂停）' : ''}</p>
        <p class="small">${diag.privateWait ? '当前为私密行动，等待名单已隐藏。' : `尚未完成操作（${diag.waitingCount} 人） · ${diag.waitingNames?.length ? escape(diag.waitingNames.join('、')) : '全员已就绪或无需操作'}`}</p>
      </div>` : note('当前未开局，暂无对局诊断信息。')}
      <hr>
      ${devGodData ? `<div class="dev-box dev-god-box">
        <div class="spread"><strong>上帝排障视角（已解锁底牌）</strong>${button('隐藏底牌', 'dev-god-hide', { kind: 'ghost slim' })}</div>
        ${devGodData.roles ? `<ul class="dev-list">${devGodData.roles.map(r => `<li><span>${r.seat}号 · ${escape(r.name)}</span><span>${badge(r.roleName, r.side === '好人' ? 'good' : 'warn')}${r.alive ? '' : badge('已出局')}</span></li>`).join('')}</ul>` : ''}
        ${devGodData.secrets?.length ? `<p class="muted tiny subtitle">近期私密行动记录</p><ul class="dev-secrets">${devGodData.secrets.map(line => `<li>${escape(line)}</li>`).join('')}</ul>` : ''}
      </div>` : `<div class="dev-box">
        <strong>上帝排障视角（默认防剧透已锁定）</strong>
        <p class="muted small">未入座的主持设备可在对局进行时开启。</p>
        ${button('解锁查看全员底牌与秘密行动', 'dev-god-open', { kind: 'danger full', disabled: busy || !activeGame || Boolean(s.self) })}
      </div>`}
      <div class="actions subtitle">${button('退出开发者身份', 'dev-logout', { kind: 'ghost full', disabled: busy })}</div>
    </div>`;
  }

  showDialog('开发者控场中心', `
    <div class="dev-tabs" role="tablist">${tabs.map(([id, label]) => `<button type="button" class="btn slim ${devTab === id ? 'primary' : 'ghost'}" data-act="dev-tab" data-value="${id}" role="tab" aria-selected="${devTab === id}">${label}</button>`).join('')}</div>
    ${body}
  `, 'dev-console');
}

function showBoardRoles(s) {
  if (!s?.self || s.room.type !== 'avalon') return;
  const roles = s.game?.avalon.roles ?? (!s.board?.error && s.board?.roles);
  const info = roles ? boardRoles(roles) : note(s.board?.error || '人数与配置确定后可查看本局角色。');
  const lady = s.game ? s.game.settings.ladyEnabled : roles && s.seats.length >= 8 && s.config.ladyEnabled;
  showDialog('本局角色信息', info + (lady ? note('湖中仙女是可以移交的公开标记。持有者查验的是阵营，具体结果仅本人可见。') : '') +
    button('返回更多', 'room-tools', { kind: 'ghost full' }), 'avalon-roles');
}

function tableTools(s) {
  const g = s.game;
  const manager = canManageRoom(s);
  const needsForce = g && ['day_vote', 'pk_vote', 'sheriff_vote', 'sheriff_pk_vote', 'last_words', 'badge_transfer', 'nomination', 'team_vote', 'mission', 'assassination', 'lady_lake', 'lady_result'].includes(g.phase);
  showDialog('圆桌工具', `<div class="tool-grid">${s.room.type === 'avalon' ? button('本局角色信息', 'avalon-roles', { kind: 'ghost full' }) : ''}${g && g.phase !== 'ended' ? button('查看我的身份', 'identity', { kind: 'primary full' }) : ''}${button('邀请朋友', 'share', { kind: 'ghost full' })}${g && g.phase !== 'ended' ? button('暂时遮屏', 'privacy', { kind: 'ghost full' }) : ''}${g?.sheriff?.holder === s.self.id && g.me.alive && !g.night ? button('公开警徽流', 'flow-editor', { kind: 'ghost full' }) : ''}${s.self.owner && !g ? button('调整本局配置', 'settings', { kind: 'ghost full' }) : ''}${manager && !g ? button('管理座位 / 踢人', 'kick-manager', { kind: 'ghost full' }) : ''}${manager && needsForce ? button('推进当前等待', 'force', { kind: 'ghost full' }) : ''}${button('座位恢复与恢复码', 'recovery-tools', { kind: 'ghost full' })}${g?.phase === 'ended' || !g ? button('退出座位', 'leave', { kind: 'ghost full' }) : ''}${s.self.owner ? button('重置房间', 'reset', { kind: 'danger full' }) : ''}</div><p class="muted tiny subtitle">${s.room.type === 'wolf' ? '首夜和放逐有遗言；警长放逐票 1.5 票；猎人天亮翻牌开枪。' : '湖中仙女是公开标记，查验阵营只给本人。'}</p>`, 'tools');
}
function tableRoom(s) {
  const rails = seatRails(s), g = s.game;
  const night = Boolean(nightScope(s));
  const showGuideLesson = hasGuideOrLesson(g);
  let tab = (night ? ui.tableTab : ui.roomTab) ?? 'action';
  if ((tab === 'guide' || tab === 'learn') && !showGuideLesson) tab = 'action';
  if (tab === 'chat') tab = 'action';
  let content = tab === 'guide'
    ? roleGuidePanel(s)
    : tab === 'learn'
      ? practicePanel(s)
      : tab === 'record'
        ? `<section class="panel" data-key="record-panel"><h2>公开时间线</h2>${g ? timeline(g.recent.slice().reverse(), g.players) : note('等待本局开始。')}</section>`
        : night ? '' : tableAction(s);
  const tabs = night ? [['action', '圆桌'], ['record', '记录']] : [
    ['action', '行动', false],
    ...(showGuideLesson ? [['guide', '角色引导', false], ['learn', '小课堂', false]] : []),
    ['record', '记录', false]
  ];
  const pending = night && isNightActionPending(g);
  const reopen = night && !ui.nightOpen ? `<button type="button" class="btn night-reopen" data-key="night-reopen" data-act="night-open" data-pending="${pending}">打开夜间面板${pending ? '<span>待行动</span>' : ''}</button>` : '';
  const actionDue = pending && !g.paused ? g.deadline ?? g.night.end : null;
  const tableWarning = actionDue && !ui.nightOpen
    ? `<span class="night-top-warning" role="timer" data-night-warning="${actionDue}"${nightActionUrgent(actionDue) ? '' : ' hidden'}>剩余 ${nightSecondsLeft(actionDue)} 秒</span>`
    : '';
  const selfDestruct = g?.recent.findLast(e => !['night', 'start', 'last_words', 'words_end', 'finish'].includes(e.kind))?.kind === 'self_destruct';
  const selfDestructBar = g?.me?.canSelfDestruct
    ? `<div class="self-destruct-bar">${button('自爆', 'self-destruct', { kind: 'danger slim', disabled: busy })}</div>`
    : '';
  const lastEvt = latestPublicEvent(g);
  const openingFresh = isOpeningFresh(g);
  return `<div class="table-room" data-key="table-room" data-game="${s.room.type}" data-game-id="${g?.id ?? ''}" data-game-started="${g?.startedAt ?? ''}" data-opening="${openingFresh}" data-phase="${g?.phase ?? 'waiting'}" data-turn="${g?.turn ?? ''}" data-last-event="${lastEvt.kind}" data-last-event-at="${lastEvt.at}"><header class="table-topbar"><a class="table-back" href="#rooms/${s.room.type}" aria-label="返回房间列表">‹</a><div><strong>${GAMES[s.room.type].name} · ${s.room.number} 号圆桌</strong><small>${s.room.count} 位玩家 · ${s.takeover ? '上帝视角 · 点头像管理' : ROOM_STATUS[s.room.status]}</small></div>${tableWarning}${selfDestructBar}${button('⋯', 'room-tools', { kind: 'ghost slim', focus: 'room-tools' })}</header><div class="table-board"><div class="table-layout">${rails.left}<section class="table-center" data-key="table-center">${compactStage(s)}${s.announcement ? `<div class="dev-announcement-banner" role="status"><strong>📢 现场公告</strong><span>${escape(s.announcement)}</span></div>` : ''}<div class="table-message" data-key="table-message" role="status"><span aria-hidden="true">✧</span><p>${escape(publicMessage(s))}</p></div>${selfDestruct ? roleSpotlight('wolf', 'self_destruct') : ''}<div id="room-pane" class="room-pane" data-key="room-pane">${content}</div></section>${rails.right}</div></div>${reopen}<nav class="room-dock" aria-label="房间操作">${tabs.map(([id, label, dis]) => button(label, night ? 'night-table-tab' : 'room-tab', { value: id, kind: 'dock-button', pressed: tab === id, disabled: dis, focus: 'dock-' + id })).join('')}${button('更多', 'room-tools', { kind: 'dock-button' })}</nav></div>`;
}

function roomPage() {
  if (!snapshot) return back('返回房间列表', 'rooms/' + page.type) + loading();
  const s = snapshot;
  return (s.self ? tableRoom(s) : showRoomHead(s.room) + joinPanel(s)) + devFab(s);
}

function gridTable(head, rows) {
  return `<div class="data-scroll"><table class="data-table"><thead><tr>${head.map(h => '<th scope="col">' + escape(h) + '</th>').join('')}</tr></thead>
    <tbody>${rows.map(row => '<tr>' + row.map(item => '<td>' + escape(item) + '</td>').join('') + '</tr>').join('')}</tbody></table></div>`;
}

function rulesPage(type) {
  const wolf = type === 'wolf';
  const cards = rolesFor(type);
  return `${title('游戏规则', '房主负责确认配置、手动开局和现场节奏。系统负责保密、计时和结算。')}
    <div class="actions first">${link('狼人杀', 'rules/wolf', wolf ? 'primary' : 'ghost')}${link('阿瓦隆', 'rules/avalon', wolf ? 'ghost' : 'primary')}</div>
    <section class="panel subtitle"><h2>${wolf ? '警长、猎人、自爆与绑票判胜' : '湖中仙女 · 8–10人可选'}</h2>${wolf ? `<p class="small muted">开局前房主需确认配置，全员准备后由房主手动点击开启游戏。首夜结算后先竞选警长再公布死讯。警长在普通放逐与 PK 投票中拥有 1.5 票。</p><p class="small muted">猎人取消夜间预提交，除被女巫毒杀外，夜里被刀、白天被放逐或被另一名猎人开枪带走时均现场翻牌开枪。存活狼人白天可点击【自爆】公开身份并跳过当天入夜。</p><p class="small muted">除屠城与屠边外，当场上存活狼人总票数大于存活好人总票数且当前阶段神职技能无法挽回败局时，立即判定狼人胜利（入夜阶段若有带药女巫或守卫则暂不判胜）。</p>` : `<p class="small muted">8–10人可在预设设置中启用湖中仙女，5–7人自动停用。第2、3、4项非终局任务后，持有者私下查验另一名未用过仙女的玩家阵营并将标记移交对方。</p><p class="small muted">莫德雷德同样会被仙女查出邪恶阵营。三次成功立即进入刺杀，三次失败直接终局；终局结算页展示结束原因与全员身份。</p>`}</section><section class="rule-primer"><div>${mascot(gameMascot(type))}</div><div><p class="eyebrow">一分钟入门</p><h2>${wolf ? '白天听发言，夜晚藏身份' : '组好队伍，守护三次任务'}</h2><p class="muted small">${wolf ? '好人通过讨论与投票找出狼人；狼人每晚共同选择一个目标。局内底部随时可切换【角色引导】与【月下小课堂】。' : '队长提名，全员投票，通过后队员秘密出牌。对局中底部随时可切换【角色引导】与【月下小课堂】。'}</p></div></section><div class="stack subtitle">
      ${wolf ? `<section class="panel"><h2>狼人杀推荐板子</h2>${gridTable(['人数', ...WOLF_KEYS.map(id => ROLES[id].name)], Object.entries(WOLF_BOARDS).map(([n, roles]) => [n, ...roles]))}
        <p class="muted small subtitle">屠城看两阵营是否全部出局。屠边只在平民和神职都存在时可用。所有技能结算完毕后检查胜负。</p></section>
        <section class="panel"><h2>夜晚与白天</h2>${gridTable(['夜晚', '狼人 守卫 预言家', '女巫', '天亮结算'], Object.entries(NIGHT_SCHEDULE).map(([key, v]) => [key + ' 秒', '0–' + v[0], v[0] + '–' + v[1], '公布死讯 / 猎人翻牌']))}
        <p class="muted small subtitle">有夜间操作任务的角色入夜优先展示行动页，未锁定操作前锁定小课堂但可先看角色引导，完成后即可打开小课堂。</p></section>`
      : `<section class="panel"><h2>阿瓦隆任务人数</h2>${gridTable(['玩家', '好人', '邪恶', '第一轮', '第二轮', '第三轮', '第四轮', '第五轮'], Object.entries(AVALON_TASKS).map(([n, tasks]) => [n, ...AVALON_COUNTS[n], ...tasks]))}
        <p class="muted small subtitle">7–10 人局的第四轮为保护轮，需要至少两张失败牌才会失败。</p></section>
        <section class="panel"><h2>组队与胜负</h2><p>首任队长随机产生，之后按座位轮换。提名队伍后，全员秘密投票，超过半数同意方可出牌。</p>
        <p class="muted">三次任务失败或同一任务连续五次组队否决，邪恶阵营获胜。三次任务成功进入刺杀阶段，刺客命中梅林则邪恶阵营获胜，否则好人获胜。</p></section>`}
      <section class="panel"><h2>角色图鉴</h2><div class="codex-grid">${cards.map(id => `<details class="codex-card" data-detail="rule-${id}" data-role="${id}"><summary>${portrait(id, '', { lazy: true })}<span>${ROLES[id].name}<small>${ROLES[id].side}</small></span></summary>
        <p>${ROLES[id].ability}</p><p class="muted small">${ROLES[id].goal} ${ROLES[id].how} ${ROLES[id].tip}</p></details>`).join('')}</div></section>
    </div>`;
}

function profilePage() {
  const nickname = readLocal('nickname', '');
  const isDev = Boolean(pageData?.authenticated ?? devAuthenticated);
  return `<header class="profile-hero"><div class="profile-avatar">${nickname ? escape([...nickname][0]) : '☾'}</div><div><p class="eyebrow">YOUR LITTLE CORNER</p><h1>${nickname ? escape(nickname) : '我的圆桌'}</h1><p class="muted small">下一次相聚，还在月下。</p></div>${mascot('mooncat')}</header><div class="profile-layout"><div class="stack"><section class="panel"><h2>朋友们怎么称呼你</h2><p class="muted small">保存后，下次入座会自动填好。</p><form data-form="nickname" class="fields"><label class="field">默认昵称<input name="nickname" data-focus="profile-name" autocomplete="nickname" maxlength="36" placeholder="填写你常用的昵称" value="${escape(nickname)}"></label>${button('保存昵称', '', { type: 'submit', kind: 'primary' })}</form></section><section class="panel"><h2>把游戏调成你喜欢的样子</h2><label class="setting-row"><span><strong>动效模式</strong><small>为当前浏览器保存显示偏好</small></span><select name="motion"><option value="standard"${motionMode() === 'standard' ? ' selected' : ''}>标准</option><option value="reduced"${motionMode() === 'reduced' ? ' selected' : ''}>精简</option></select></label><label class="setting-row"><span><strong>音效开关</strong><small>天亮揭晓、猎人命中时播放轻提示音</small></span><input type="checkbox" name="sound" role="switch"${readLocal('sound', false) === true ? ' checked' : ''}></label><label class="setting-row"><span><strong>大号文字</strong><small>放大规则与操作说明</small></span><input type="checkbox" name="large" role="switch"${readLocal('large', false) ? ' checked' : ''}></label><label class="setting-row"><span><strong>游戏时保持常亮</strong><small>${'wakeLock' in navigator ? '仅游戏进行时申请，省电模式可能限制' : '当前浏览器不支持屏幕常亮'}</small></span><input type="checkbox" name="awake" role="switch"${readLocal('awake', false) ? ' checked' : ''}${'wakeLock' in navigator ? '' : ' disabled'}></label><label class="setting-row"><span><strong>轻触反馈</strong><small>支持震动的手机收到操作确认时轻震</small></span><input type="checkbox" name="haptic" role="switch"${readLocal('haptic', false) ? ' checked' : ''}${'vibrate' in navigator ? '' : ' disabled'}></label><p class="muted tiny subtitle">偏好仅保存在当前浏览器。</p></section></div><div class="stack"><section class="panel"><span class="eyebrow">YOUR STORIES</span><h2>那些精彩的对局</h2><p class="muted small">翻看身份、票型和关键时刻，再聊聊谁的演技最好。</p>${link('我的对局记录 ↗', 'history', 'primary full')}</section><section class="panel"><h2>需要一点帮助？</h2><div class="profile-links">${button('一分钟上手指南 ↗', 'guide', { kind: 'ghost full' })}${link('玩法与身份手册 ↗', 'rules', 'ghost full')}</div><p class="muted tiny subtitle">刷新可恢复原座位。换设备请使用恢复码；请勿把恢复码发到群里。</p></section><section class="panel dev-verify-panel"><div class="spread"><h2>开发者身份验证</h2>${isDev ? badge('已验证', 'good') : badge('未验证')}</div><p class="muted small">验证后可在房间暂停倒计时、撤销上一步或处理掉线座位。阿瓦隆还可重开投票、让队员重新出牌和指定队长。</p>${pageData?.enabled === false ? note('此服务尚未启用开发者控场。') : isDev ? `<div class="actions">${button('退出开发者身份', 'dev-logout', { kind: 'ghost full', disabled: busy })}</div>` : `<form data-form="dev-verify" class="fields"><label class="field">开发者口令<input type="password" name="passcode" data-focus="dev-passcode" autocomplete="off" maxlength="64" placeholder="输入开发者口令" required></label>${button('验证开发者身份', '', { type: 'submit', kind: 'primary full', disabled: busy })}</form>`}</section><section class="panel admin-entry"><h2>开发者后台</h2><p class="muted small">凭管理密码查看房间与已结束的对局。</p>${link('进入管理后台 ↗', 'admin', 'ghost full')}</section></div></div>`;
}

function pagination(rows, path) {
  if (!rows || (!rows.more && !page.offset)) return '';
  return `<div class="actions">${page.offset ? link('上一页', path + '/' + Math.max(0, page.offset - 25)) : ''}${rows.more ? link('下一页', path + '/' + (page.offset + 25)) : ''}</div>`;
}

function reportList(rows, admin = false) {
  if (!rows.length) return emptyState('故事，还没写下第一章', '完成一场游戏后，身份、投票和关键时刻都会留在这里。', link('去大厅，开一场', 'lobby', 'primary'));
  return `<div class="stack">${rows.map(m => `<a class="history-card" href="#${admin ? 'admin-match' : 'match'}/${m.id}"><div class="spread"><strong>${GAMES[m.type].name} · ${m.room.split('-')[1]} 号房</strong>${badge(labels[m.winner])}</div>
    <span class="muted small">${reducedTime(m.ended)}</span></a>`).join('')}</div>`;
}

function dataFallback() {
  if (fetching) return loading();
  if (errorText) return `<section class="panel">${note(errorText, 'error')}<div class="actions">${button('重新获取', 'refresh')}</div></section>`;
  return '';
}

function historyPage() {
  return `${back('返回我的', 'profile')}${title('我的历史记录', '在本浏览器参加过的归档对局。')}
    ${dataFallback() || `<section class="panel narrow">${reportList(pageData?.rows ?? [])}${pagination(pageData, 'history')}</section>`}`;
}

function adminPage() {
  const header = back('返回我的', 'profile') + title('开发者管理后台', '查看六个房间的状态和已归档的对局。');
  const fallback = dataFallback();
  if (fallback) return header + fallback;
  const data = pageData;
  if (!data?.enabled) return header + `<section class="panel narrow">${note('后台尚未启用。部署时设置 ADMIN_PASSWORD。', 'warn')}</section>`;
  if (!data.authenticated) return header + `<section class="panel narrow"><h2>密码登录</h2><form class="fields" data-form="admin-login">
    <label class="field">管理密码<input type="password" name="password" required maxlength="256" autocomplete="current-password"></label>
    ${button('登录', '', { type: 'submit', kind: 'primary', disabled: busy })}</form></section>`;
  return header + `<div class="actions first">${button('刷新状态', 'refresh')}${button('退出后台', 'admin-logout', { kind: 'ghost' })}</div>
    <div class="two-col subtitle"><section class="panel"><h2>对局档案</h2>${reportList(data.rows, true)}${pagination(data, 'admin')}</section>
    <section class="panel"><h2>房间总览</h2><ul class="rows">${data.rooms.map(r => `<li><span class="person-name">${GAMES[r.type].name} · ${r.number} 号</span>${badge(r.count + ' 人')}${statusBadge(r.status)}</li>`).join('')}</ul></section></div>`;
}

function matchPage() {
  const admin = page.view === 'admin-match';
  const fallback = dataFallback();
  if (fallback) return back('返回' + (admin ? '管理后台' : '历史记录'), admin ? 'admin' : 'history') + title('对局复盘') + fallback;
  const r = pageData;
  if (!r) return loading();
  const relationships = r.players.filter(p => p.intel);
  return `${back('返回' + (admin ? '管理后台' : '历史记录'), admin ? 'admin' : 'history')}
    ${title(GAMES[r.type].name + '复盘', r.number + ' 号房间 · ' + reducedTime(r.startedAt) + ' 开始')}
    <section class="stage ended new"><header class="outcome-heading" data-outcome="${escape(r.outcome.winner)}">${outcomeEmblem(r.outcome.winner)}<h2>${labels[r.outcome.winner]}</h2></header><p class="small">结束原因：${escape(r.outcome.reason)}</p><p class="muted small subtitle">归档时间 ${reducedTime(r.endedAt)}</p></section>
    ${playersSummary(r)}
    <div class="two-col"><div class="stack"><section class="panel"><h2>对局时间线</h2>${timeline(r.events, r.players)}</section></div>
    <div class="stack">${relationships.length ? `<section class="panel"><h2>初始情报</h2><ul class="rows">${relationships.map(p => `<li><span class="person-name">${escape(p.name)}</span><span class="muted small">${p.intel.label} · ${escape(namesIn(r.players, p.intel.players))}</span></li>`).join('')}</ul></section>` : ''}
    ${r.type === 'wolf' && r.outcome.winner !== 'aborted' ? `<section class="panel"><h2>出局顺序</h2>${r.deaths.length ? gridTable(['玩家', '天数', '原因'], r.deaths.map(d => [nameIn(r.players, d.id), d.day, causeNames[d.cause] ?? d.cause])) : note('无人出局。')}</section>` : ''}
    ${r.outcome.winner === 'aborted' ? `<section class="panel">${note('本局被强制结束或中途重置，已按结束时状态归档。')}</section>` : ''}
    ${admin ? `<section class="panel"><h2>导出档案</h2><a class="btn ghost" href="/api/admin/matches/${r.id}/export" download>下载 JSON</a></section>` : ''}
    </div></div>`;
}

function codeDialog(code) {
  const first = page.type === 'wolf' && !readLocal('nightIntro', false);
  if (first) writeLocal('nightIntro', true);
  showDialog('保存你的恢复码', `<p class="muted">换手机、跨房回归或清除浏览器数据时，可用此恢复码找回原座位。请单独保管。</p>
    <code class="recovery-code">${escape(code.match(/.{1,4}/g).join('-'))}</code>
    ${first ? `<p class="note subtitle">有夜间任务的玩家请先完成本夜操作，完成后即可打开小课堂。</p>` : ''}
    <div class="actions">${button('复制恢复码', 'copy', { value: code })}${button('已保存', 'close', { kind: 'primary' })}</div>`, 'code');
}

function shareDialog() {
  const url = location.origin + location.pathname + '#room/' + page.id;
  showDialog('邀请朋友入座', `<div class="share-ticket"><span class="eyebrow">YOU ARE INVITED</span><h3>${GAMES[page.type].name} · ${snapshot.room.number} 号圆桌</h3><p>同一个房间，一起开场。</p></div><p class="muted">把这个链接发给同桌玩家。打开后会直接进入同一房间。</p>
    <label class="field">房间链接<input id="share-url" readonly value="${escape(url)}"></label>
    <div class="actions">${button('复制邀请链接', 'copy', { kind: 'primary', value: url })}${navigator.share ? button('用手机分享', 'native-share', { kind: 'ghost', value: url }) : ''}</div>`, 'share');
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    notify('已复制。');
  } catch {
    const field = $('#share-url');
    if (field) { field.focus(); field.select(); }
    else {
      const code = dialog.querySelector('.recovery-code');
      if (code) {
        const range = document.createRange();
        range.selectNodeContents(code);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      }
    }
    notify('文本已选中。可使用浏览器的复制操作。');
  }
}

function boardMetrics(draft) {
  const [wolves, villagers, ...specials] = draft.counts;
  const gods = specials.reduce((a, b) => a + b, 0);
  const good = gods + villagers;
  const sum = wolves + good;
  const edge = gods > 0 && villagers > 0;
  let error = '';
  if (draft.people < 6 || draft.people > 12) error = '当前人数未达到开局要求。';
  else if (sum !== draft.people) error = '身份总数需要与在座人数相同。';
  else if (!wolves || !good) error = '至少需要一名狼人和一名好人。';
  else if (draft.winMode === 'edge' && !edge) error = '屠边需要平民和神职同时存在。';
  const warnings = [];
  if (wolves && wolves >= good) warnings.push('狼人达到或超过好人，阵营可能失衡。');
  if (specials.some(v => v > 1)) warnings.push('重复神职按座位独立行动。');
  return {
    html: chips(['共 ' + sum + ' 张 / ' + draft.people + ' 人', '狼 ' + wolves, '好人 ' + good, '神职 ' + gods, '平民 ' + villagers]) +
      (error ? note(error, 'warn') : note('当前板子有效。', 'success')) + warnings.map(w => note(w, 'warn')).join(''),
    edge
  };
}

function settingsDialog(init = true) {
  const s = snapshot;
  if (!s?.self?.owner || s.game) return;
  if (init) {
    boardDraft = {
      epoch: s.configEpoch, people: s.room.count, counts: s.board.counts?.slice(), custom: Boolean(s.config.board),
      winMode: s.config.winMode, nightSeconds: s.config.nightSeconds, preset: s.config.preset,
      sheriffEnabled: s.config.sheriffEnabled !== false, lastWords: s.config.lastWords !== false, ladyEnabled: s.config.ladyEnabled !== false
    };
  }
  if (s.room.type === 'avalon') {
    showDialog('确认 / 调整角色预设', `<p class="muted small">开局前需确认本局预设。每个预设都包含梅林和刺客。</p>
      <form class="fields" data-form="avalon-settings"><label class="field">预设角色<select name="preset">${s.board.options.map(o => `<option value="${o.id}"${o.id === boardDraft.preset ? ' selected' : ''}${o.valid ? '' : ' disabled'}>${o.name}${o.valid ? '' : '（人数不足）'}</option>`).join('')}</select></label>
      <div id="preset-details"></div><label class="checkbox"><input type="checkbox" name="ladyEnabled"${boardDraft.ladyEnabled ? ' checked' : ''}> 8–10 人启用湖中仙女</label><p class="muted tiny">第2、3、4项非终局任务后查验阵营，结果仅持有者可见。少于8人不启用。</p>${button('确认并应用配置', '', { type: 'submit', kind: 'primary' })}</form>`, 'settings');
    presetDetails(boardDraft.preset);
    return;
  }
  const saved = readLocal('boards', []);
  const metrics = boardMetrics(boardDraft);
  showDialog('确认 / 调整本局配置', `<p class="muted small">开局前请确认板子与胜负模式。修改配置后其他玩家需重新确认准备。</p>
    <form class="fields" data-form="wolf-settings"><div class="actions first">${button('恢复推荐配置', 'recommend', { kind: 'ghost slim' })}
      ${boardDraft.custom ? badge('自定义板子', 'warn') : badge('跟随推荐')}</div>
      <div class="board-inputs">${WOLF_KEYS.map((id, i) => `<label class="field">${ROLES[id].name}<input type="number" name="role-${i}" data-board="${i}" min="0" max="12" value="${boardDraft.counts[i]}"></label>`).join('')}</div>
      <div id="board-metrics">${metrics.html}</div>
      <label class="field">胜负模式<select name="winMode"><option value="city"${boardDraft.winMode === 'city' ? ' selected' : ''}>屠城</option><option value="edge"${boardDraft.winMode === 'edge' ? ' selected' : ''}${metrics.edge ? '' : ' disabled'}>屠边</option></select></label>
      <label class="field">夜晚长度<select name="nightSeconds"><option value="180"${boardDraft.nightSeconds === 180 ? ' selected' : ''}>3 分钟</option><option value="300"${boardDraft.nightSeconds === 300 ? ' selected' : ''}>5 分钟</option></select></label>
      <label class="checkbox"><input type="checkbox" name="sheriffEnabled"${boardDraft.sheriffEnabled ? ' checked' : ''}> 启用警长竞选与1.5票</label><label class="checkbox"><input type="checkbox" name="lastWords"${boardDraft.lastWords ? ' checked' : ''}> 首夜出局／白天放逐遗言</label><details><summary>常用配置与结算说明</summary>
        <p class="muted small">屠城看阵营全灭。屠边同时需要平民和神职。守卫与解药同时保护狼刀目标时失效，毒药无法被抵消。</p>
        ${saved.length ? `<label class="field">加载本机配置<select name="saved-board"><option value="">请选择</option>${saved.map((v, i) => `<option value="${i}">${escape(v.name)}</option>`).join('')}</select></label>` : ''}
        <label class="field">保存常用配置的名称<input name="boardName" maxlength="28" placeholder="例如 八人双守卫"></label>
        <div class="actions">${button('保存到本机', 'save-board', { kind: 'ghost slim' })}</div>
      </details>
      ${button('确认并应用配置', '', { kind: 'primary', type: 'submit' })}
    </form>`, 'settings');
}

function presetDetails(id) {
  const preset = AVALON_PRESETS[id];
  const element = $('#preset-details');
  if (preset && element) element.innerHTML = chips(['梅林', '刺客', ...preset.good.map(r => ROLES[r].name), ...preset.evil.map(r => ROLES[r].name)]);
}

function updateBoardMetrics() {
  const metrics = boardMetrics(boardDraft);
  $('#board-metrics').innerHTML = metrics.html;
  const select = dialogContent.querySelector('[name=winMode]');
  select.options[1].disabled = !metrics.edge;
  if (!metrics.edge && boardDraft.winMode === 'edge') {
    boardDraft.winMode = 'city';
    select.value = 'city';
    $('#board-metrics').innerHTML = boardMetrics(boardDraft).html;
  }
}

function paint() {
  if (!page) return;
  handbook?.refresh();
  if (ime.defer()) { refreshClocks(); updateConnection(); return; }
  const oldFocus = document.activeElement;
  const focus = root.contains(oldFocus) && oldFocus.dataset.focus;
  const start = focus ? oldFocus.selectionStart : null;
  const end = focus ? oldFocus.selectionEnd : null;
  const open = new Set([...root.querySelectorAll('details[open][data-detail]')].map(d => d.dataset.detail));
  const oldPane = $('#room-pane'); const panePos = oldPane?.scrollTop ?? 0;
  const oldChat = $('#chat-lines');
  const chatPos = oldChat && oldChat.scrollHeight - oldChat.clientHeight - oldChat.scrollTop > 24 ? oldChat.scrollTop : null;
  document.body.dataset.theme = page.type ?? '';
  document.body.dataset.view = page.view;
  document.body.dataset.roomMode = Boolean(page.view === 'room' && snapshot?.self);
  document.body.dataset.night = Boolean(snapshot?.game?.night);
  document.body.dataset.phase = snapshot?.game?.phase ?? '';
  if (page.view === 'lobby') patchHTML(root, home(), document.activeElement);
  if (page.view === 'rooms') patchHTML(root, roomsPage(page.type), document.activeElement);
  if (page.view === 'room') patchHTML(root, roomPage(), document.activeElement);
  if (page.view === 'rules') patchHTML(root, rulesPage(page.type), document.activeElement);
  if (page.view === 'profile') patchHTML(root, profilePage(), document.activeElement);
  if (page.view === 'history') patchHTML(root, historyPage(), document.activeElement);
  if (page.view === 'admin') patchHTML(root, adminPage(), document.activeElement);
  if (['match', 'admin-match'].includes(page.view)) patchHTML(root, matchPage(), document.activeElement);
  syncNightWindow();
  for (const d of root.querySelectorAll('details[data-detail]')) if (open.has(d.dataset.detail)) d.open = true;
  const pane = $('#room-pane'); if (pane) pane.scrollTop = ui.resetPane ? 0 : panePos; ui.resetPane = false;
  const chat = $('#chat-lines');
  if (chat) chat.scrollTop = chatPos ?? chat.scrollHeight;
  if (focus) {
    const field = [...root.querySelectorAll('[data-focus]')].find(item => item.dataset.focus === focus);
    if (field && !field.disabled) {
      if (field !== oldFocus || document.activeElement !== field) {
        field.focus({ preventScroll: true });
        if (typeof start === 'number' && field.setSelectionRange) field.setSelectionRange(start, end);
      }
    }
  }
  refreshClocks();
  updateConnection();
  flushPublicScenes();
}

function refreshClocks() {
  const at = Date.now() + clockOffset;
  syncTutorialDialog(snapshot, at);
  const warning = root.querySelector('[data-night-warning]');
  if (warning?.dataset?.nightWarning) {
    warning.hidden = !nightActionUrgent(warning.dataset.nightWarning, at);
    if (!warning.hidden) {
      const text = `剩余 ${nightSecondsLeft(warning.dataset.nightWarning, at)} 秒`;
      if (warning.textContent !== text) warning.textContent = text;
    }
  }
  const reminder = nightContent.querySelector('[data-night-reminder]');
  if (reminder?.dataset?.deadline !== undefined) {
    const seconds = nightSecondsLeft(reminder.dataset.deadline, at);
    const urgent = nightActionUrgent(reminder.dataset.deadline, at) && !snapshot?.game?.paused;
    const text = urgent ? `剩余 ${seconds} 秒，请锁定本次夜间行动` : '点击空白处暂时关闭此操作窗口';
    if (text !== reminder.textContent) reminder.textContent = text;
    reminder.dataset.urgent = urgent;
  }
  const self = snapshot?.avalonTutorial?.self;
  if (tutorialDialog?.open && self?.redirected) {
    const formatted = formatClockMMSS(tutorialRemainingSeconds(self, at));
    for (const el of tutorialDialog.querySelectorAll('[data-tutorial-clock]')) {
      if (el.textContent !== formatted) el.textContent = formatted;
    }
    for (const bar of tutorialDialog.querySelectorAll('[data-tutorial-bar]')) {
      bar.value = Math.min(bar.max, Math.max(0, bar.max - (self.unlockAt - at)));
    }
  }
  if (snapshot?.game?.paused) return;
  const clocks = [...root.querySelectorAll('[data-clock]'), ...nightContent.querySelectorAll('[data-clock]')];
  for (const item of clocks) {
    const left = Math.max(0, Math.ceil((Number(item.dataset.clock) - at) / 1000));
    const value = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
    if (item.textContent !== value) item.textContent = value;
    item.dataset.urgent = item.classList?.contains('night-clock') ? isNightActionPending(snapshot?.game) && left <= 15 : left <= 20;
  }
}

function phaseAdvanceInfo(phase) {
  return {
    identity: ['结束身份确认', '立即进入下一阶段，尚未确认的玩家仍可在局中查看身份。'],
    mission_result: ['结束任务结果展示', '按当前任务结果继续结算。'],
    sheriff_vote: ['结束警长投票', '未提交的警下票视为弃权。'], sheriff_pk_vote: ['结束警长PK投票', '未提交按弃权；再次平票则无警长。'], badge_transfer: ['撕毁警徽', '跳过出局警长的选择并撕毁警徽。'], last_words: ['结束遗言', '确认当前玩家已完成现场遗言。'], lady_lake: ['跳过仙女', '本轮不产生查验结果，不代选目标。'], lady_result: ['继续任务流程', '结束当前结果展示，保留查验者的私有记录。'],
    day_vote: ['跳过当前投票', '已经提交的选票仍然有效。未提交的选票将视为弃权。'],
    pk_vote: ['跳过当前 PK 投票', '已经提交的选票仍然有效。未提交的选票将视为弃权。'],
    nomination: ['跳过本次提名', '本次计为一次组队否决。若已累计五次，邪恶阵营立即获胜。'],
    team_vote: ['结束组队投票', '未提交的选票将视为反对。'],
    mission: ['结束任务等待', '未提交的任务牌将按成功处理。'],
    assassination: ['放弃刺杀', '确认后好人立即获胜。']
  }[phase];
}

function forceAction(g) {
  const settings = phaseAdvanceInfo(g.phase);
  if (settings) confirmAction(...settings, () => send('forcePhase', { confirm: true }));
}

function currentRoomContext() {
  const g = snapshot?.game ?? snapshot?.devGame;
  return [page?.id, snapshot?.self?.id, snapshot?.configEpoch, g?.id, g?.turn].join('|');
}
let draftQueue = Promise.resolve();

document.addEventListener('click', event => {
  const target = event.target.closest('[data-act]');
  if (!target || target.disabled) return;
  const action = target.dataset.act;
  const value = target.dataset.value;
  const s = snapshot;
  const g = s?.game;
  const context = currentRoomContext();
  switch (action) {
    case 'close': dismissDialog(); break;
    case 'version-history': showVersionHistory(); break;
    case 'night-open':
      if (nightScope(s)) { ui.nightOpen = true; paint(); }
      break;
    case 'night-dismiss':
      dismissNightWindow();
      break;
    case 'night-dev-console':
      dismissNightWindow();
      renderDevConsole();
      break;
    case 'night-table-tab':
      ui.tableTab = value === 'record' ? 'record' : 'action';
      ui.resetPane = true;
      paint();
      break;
    case 'confirm': {
      const callback = confirmCallback;
      const expected = dialogContent.dataset.context;
      closeDialog();
      if (expected === context || expected === 'room:' + (page?.id || '')) callback?.();
      else notify('房间状态已更新，请重新确认。');
      break;
    }
    case 'room-tab': {
      if (value === 'learn' && isNightActionPending(g)) {
        notify('请先完成并锁定本夜操作后再进入其他页面。');
        break;
      }
      ui.roomTab = value;
      ui.resetPane = true;
      ui.resetNightPane = true;
      if (['guide', 'learn'].includes(value)) showRoleIntro(s);
      paint();
      break;
    }
    case 'role-replay': showRoleIntro(s, true); break;
    case 'lesson-page': {
      ui.lessonPage = value;
      ui.quiz = null;
      ui.resetPane = true;
      ui.resetNightPane = true;
      paint();
      break;
    }
    case 'next-lesson': {
      if (g && ['intros', 'strategies', 'terms', 'speeches'].includes(value)) {
        lesson(g, value, true);
        if (value === 'strategies') ui.quiz = null;
        paint();
      }
      break;
    }
    case 'room-tools': tableTools(s); break;
    case 'kick-manager': showDialog('座位管理 · 踢出玩家', roster(s), 'kick-manager'); break;
    case 'choose-avatar': ui.avatar = value; writeLocal('avatar', value); paint(); break;
    case 'seat-info': {
      const p = (g?.players ?? s.seats).find(p => p.id === value);
      if (p) {
        const canKickHere = !g && canManageRoom(s) && p.id !== s.self.id;
        showDialog('玩家座位', `<p>${escape(p.name)}</p><p class="muted small">${g ? (p.alive ? '仍在场上' : '已出局') : '等待开局'} · 头像是玩家装扮，与秘密身份无关。</p>${canKickHere ? `<div class="actions">${button('踢出玩家', 'kick', { kind: 'danger full', value: p.id, disabled: busy })}</div>` : ''}`, 'seat-info');
      }
      break;
    }
    case 'recovery-tools': showDialog('座位恢复', recoveryPanel(s), 'recovery'); break;
    case 'flow-editor': showDialog('声明你的警徽流', `<p class="muted small">填写最多两个座位号，用逗号分隔。只公开计划，不自动公开查验结果。</p><form data-form="flow" class="fields"><label class="field">座位顺序<input name="seats" data-focus="flow-seats" inputmode="text" placeholder="例如 3,7" maxlength="12"></label>${button('公开声明', '', { type: 'submit', kind: 'primary' })}</form>`, 'flow'); break;
    case 'sheriff-run': send('sheriffSignup', { run: true }); break;
    case 'sheriff-stay': send('sheriffSignup', { run: false }); break;
    case 'sheriff-advance': send('sheriffAdvance'); break;
    case 'sheriff-vote': send('sheriffVote', { target: ui.pick }); break;
    case 'sheriff-abstain': send('sheriffVote', { target: null }); break;
    case 'badge-give': { const target = ui.pick; confirmAction('确认移交警徽', '将警徽交给「' + nameOf(target) + '」？', () => send('sheriffBadge', { target, confirm: true }), false); break; }
    case 'badge-break': confirmAction('确认撕毁警徽', '本局将不再有警长。', () => send('sheriffBadge', { target: null, confirm: true })); break;
    case 'words-done': send('finishWords'); break;
    case 'lady-inspect': { const target = ui.pick; confirmAction('确认仙女目标', '仅你可见「' + nameOf(target) + '」的阵营，然后交出标记。', () => send('ladyInspect', { target, confirm: true }), false, '确认查验'); break; }
    case 'lady-result': {
      const check = g?.me.ladyChecks?.at(-1);
      if (g?.phase === 'lady_result' && g.avalon.lady.viewer === s.self.id && check) {
        showDialog('湖中仙女 · 仅你可见', privateFeedback('lake', nameOf(check.target) + ' · ' + check.camp + '阵营') + button('收起', 'close', { kind: 'ghost full' }), 'lady-private');
      }
      break;
    }
    case 'lady-continue': send('ladyContinue'); break;
    case 'self-destruct':
      confirmAction('确认自爆', '确定要自爆吗？自爆后将立即向全场公开你的狼人身份并跳过当前白天。', () => send('wolfSelfDestruct', { confirm: true }), true, '确定');
      break;
    case 'skip-phase':
      confirmAction('跳过当前阶段', '确认立即跳过当前狼人杀等待阶段并推进到下一阶段？', () => send('skipPhase', { confirm: true }), true, '确认跳过');
      break;
    case 'force-end':
      confirmAction('强制结束游戏', '确认立即强制结束当前对局并进入结算页？', () => send('forceEnd', { confirm: true }), true, '确认强制结束');
      break;
    case 'intro': showIntro(); break;
    case 'avalon-roles': showBoardRoles(s); break;
    case 'guide': guideDialog(); break;
    case 'privacy': privacyScreen(); break;
    case 'reconnect':
      tutorialError = '';
      if (livePath()) { startStream(livePath(), generation); poll(true); }
      break;
    case 'native-share':
      navigator.share?.({ title: '月下圆桌 · 邀请你入座', text: GAMES[page.type].name + ' · ' + s.room.number + ' 号圆桌，等你开场', url: value }).catch(e => { if (e.name !== 'AbortError') copyText(value); });
      break;
    case 'share': shareDialog(); break;
    case 'copy': copyText(value); break;
    case 'toggle-recover': ui.recover = !ui.recover; paint(); break;
    case 'identity': showIdentity(); break;
    case 'identity-flip': flipIdentity(); break;
    case 'identity-confirm':
      closeDialog();
      if (g?.phase === 'identity') send('identityConfirm');
      break;
    case 'ready':
      send('ready', { ready: !s.seats.find(p => p.id === s.self.id).ready, epoch: s.configEpoch });
      break;
    case 'tutorial-confirm':
      send('tutorialConfirm');
      break;
    case 'start':
      confirmAction('开启游戏', '确认使用当前配置正式开启对局？', () => send('start', { confirm: true, epoch: s.configEpoch }), false, '开启游戏');
      break;
    case 'leave':
      confirmAction('退出座位', '退出后会释放当前席位。已归档的对局仍可在历史中查看。', () => send('leave'));
      break;
    case 'kick':
      confirmAction('踢出玩家', '确认将「' + nameOf(value) + '」移出座位？移出后需重新加入房间。', () => send('kick', { confirm: true, target: value }));
      break;
    case 'reset':
      confirmAction('重置房间', '这会清空所有座位和设置。进行中的对局会中止，已公开事件会归档。', () => send('reset', { confirm: true, epoch: s.configEpoch }));
      break;
    case 'next': send('next'); break;
    case 'settings': settingsDialog(); break;
    case 'recommend':
      boardDraft.counts = (WOLF_BOARDS[boardDraft.people] ?? WOLF_BOARDS[6]).slice();
      boardDraft.custom = false;
      settingsDialog(false);
      break;
    case 'save-board': {
      const input = dialogContent.querySelector('[name=boardName]');
      const name = input.value.trim() || (boardDraft.counts.reduce((a, b) => a + b, 0) + ' 张 · ' + boardDraft.counts.join('/'));
      const saved = readLocal('boards', []);
      writeLocal('boards', [{ name, counts: boardDraft.counts.slice(), winMode: boardDraft.winMode, nightSeconds: boardDraft.nightSeconds, sheriffEnabled: boardDraft.sheriffEnabled, lastWords: boardDraft.lastWords }, ...saved.filter(b => b.name !== name)].slice(0, 20));
      settingsDialog(false);
      notify('已保存为本机常用配置。');
      break;
    }
    case 'rotate-code':
      confirmAction('生成新恢复码', '原恢复码和待处理申请会失效。请保存新的恢复码。', () => send('rotateCode'), false);
      break;
    case 'approve':
    case 'deny': {
      const request = s.requests.find(r => r.id === value);
      const allow = action === 'approve';
      if (request) confirmAction(allow ? '批准恢复' : '拒绝恢复',
        allow ? '将「' + request.name + '」的座位交给申请设备。旧浏览器会失去该座位权限。' : '这次申请将结束。玩家仍可以重新申请。',
        () => send('recoveryDecision', { allow, target: value, expires: request.expires }), !allow);
      break;
    }
    case 'pick':
      if (busy || !s?.self || g?.paused || !seatInteraction(s).ids.includes(value)) break;
      if (nightScope(s)) {
        ui.nightOpen = true;
        if (ui.roomTab !== 'action') ui.resetNightPane = true;
      }
      ui.roomTab = 'action';
      ui.pick = value;
      ui.draftTouched = true;
      if (g.phase === 'night_one' && selfRole() === 'wolf') {
        const ticket = ++ui.draftTicket;
        const visit = generation;
        draftQueue = draftQueue.then(() => {
          if (generation === visit && context === currentRoomContext() && ticket === ui.draftTicket
            && !busy && !snapshot.game.me.action) return send('wolfDraft', { target: value }, { quiet: true, draft: true });
        });
      }
      paint();
      break;
    case 'night-target': {
      const chosen = seatInteraction(s).selected[0];
      if (!isNightActionPending(g) || !chosen) break;
      const submit = () => send('nightSubmit', { choice: selfRole() === 'witch' ? 'poison' : 'target', target: chosen });
      if (selfRole() === 'witch') confirmAction('确认技能目标', '选择「' + nameOf(chosen) + '」，锁定后无法更改。', submit, true, '确认锁定');
      else submit();
      break;
    }
    case 'night-pass': send('nightSubmit', { choice: 'pass' }); break;
    case 'night-save': confirmAction('使用解药', '确认救助「' + nameOf(g.me.bite) + '」？解药整局只能使用一次。', () => send('nightSubmit', { choice: 'save' }), false, '确认用药'); break;
    case 'night-ready': send('nightReady'); break;
    case 'open-vote': send('openDayVote'); break;
    case 'day-vote': send('dayVote', { target: ui.pick }); break;
    case 'day-pass': send('dayVote', { target: null }); break;
    case 'day-shot': { const chosen = ui.pick; confirmAction('确认开枪', '确认带走「' + nameOf(chosen) + '」？提交后无法更改。', () => send('dayShot', { target: chosen }), true, '确认开枪'); break; }
    case 'day-no-shot': send('dayShot', { target: null }); break;
    case 'force': forceAction(g); break;
    case 'team-pick':
      ui.roomTab = 'action';
      if (ui.team.includes(value)) ui.team = ui.team.filter(id => id !== value);
      else if (ui.team.length < g.avalon.taskSize) ui.team.push(value);
      else notify('已选满。先取消一名队员，再添加其他玩家。');
      paint();
      break;
    case 'nominate': send('nominate', { team: ui.team.slice() }); break;
    case 'choice': ui.choice = value; paint(); break;
    case 'team-vote': send('teamVote', { choice: ui.choice }); break;
    case 'mission-card': send('missionCard', { choice: ui.choice }); break;
    case 'assassinate': {
      const chosen = ui.pick;
      confirmAction('确认刺杀目标', '确认选择「' + nameOf(chosen) + '」？提交后立即结算。', () => send('assassinate', { target: chosen, confirm: true }), true, '提交刺杀');
      break;
    }
    case 'quiz': ui.quiz = Number(value); paint(); break;
    case 'refresh': loadPage(); break;
    case 'dev-lobby-verify':
      devVerifyDialog();
      break;
    case 'dev-console':
      renderDevConsole();
      break;
    case 'dev-takeover':
      confirmAction('以上帝视角接管本局？', '确认后，你会看到所有玩家的身份，也可以代替他们行动、调整技能或改变出局状态（本局不可再复活自己）。', () =>
        send('devTakeover', { confirm: true }, { quiet: true, after: () => { devTab = 'flow'; renderDevConsole(); } }), true, '确认接管', true);
      break;
    case 'takeover-jump': {
      const label = value === 'night' ? '直接入夜' : '直接天亮';
      const inSheriff = g?.phase?.startsWith('sheriff_');
      const willOpenSheriff = value === 'dawn' && !inSheriff && g?.day === 1 && g?.settings?.sheriffEnabled && !g?.sheriff?.holder && !g?.sheriff?.broken;
      const desc = inSheriff && value === 'dawn'
        ? '将跳过警长竞选（本局无警长）并立即公布首夜死讯。若已达成胜利条件，对局会直接结束。'
        : willOpenSheriff
          ? '将按已提交的夜间行动结算并跳过夜间等待，进入首日警长竞选。'
          : '将按已提交的行动和选票依次结算，跳过中间等待。若已达成胜利条件，对局会直接结束。';
      confirmAction(label, desc, () =>
        send('devTakeoverJump', { destination: value, confirm: true }), true, label);
      break;
    }
    case 'takeover-seat': showTakeoverSeat(value); break;
    case 'takeover-choice': {
      const id = dialogContent.dataset.player;
      const c = g?.players.find(p => p.id === id)?.controls?.find(item => item.key === value);
      if (!s.takeover || !c) break;
      if (c.targets) showTakeoverSeat(id, value);
      else applyTakeoverChoice(value);
      break;
    }
    case 'dev-tab':
      devTab = value;
      renderDevConsole();
      break;
    case 'dev-pick':
      devTarget = value;
      renderDevConsole();
      break;
    case 'dev-night-auto':
      send('devAdjust', { op: 'setNightAutoAdvance', enabled: value === 'true' });
      break;
    case 'dev-pause':
      send('devPauseToggle');
      break;
    case 'dev-extend':
      send('devExtendTime', { seconds: 60 });
      break;
    case 'dev-repeat-ballot': {
      const mission = (s.game ?? s.devGame).phase === 'mission';
      confirmAction(mission ? '队员重新出牌' : '全桌重新投票',
        mission ? '清除本次已交的任务牌，让原队员重新出牌。已完成的任务成绩保留。' : '清除这次组队投票，让全桌对同一份名单重新表决。否决次数保留。',
        () => send('devAdjust', { op: 'avalonRepeatBallot', confirm: true }), true, '确认重开');
      break;
    }
    case 'dev-set-leader': {
      const chosen = devTarget;
      confirmAction('指定为本轮队长', '让「' + nameOf(chosen) + '」重新提名。清除当前名单和组队票，保留否决次数。',
        () => send('devAdjust', { op: 'avalonSetLeader', target: chosen, confirm: true }), true, '更换队长');
      break;
    }
    case 'dev-skip': {
      const phase = (s.game ?? s.devGame).phase;
      const info = phaseAdvanceInfo(phase) ?? ['结束' + PHASE_NAMES[phase], '立即按当前已提交的操作结算并推进。'];
      confirmAction(...info, () => send('devSkipPhase', { confirm: true }), true, '确认推进');
      break;
    }
    case 'dev-undo':
      confirmAction('撤销上一步', '恢复最近一次阶段切换或规则调整前的对局状态。此后提交的票或行动需要重新确认。', () => send('devUndo'), true, '确认回退');
      break;
    case 'dev-end-secret':
      confirmAction('保密中止对局', '立即中止本局且不揭晓任何人的底牌，方便转线下继续。确认执行？', () => send('devForceEnd', { confirm: true, reveal: false }), false, '保密中止');
      break;
    case 'dev-end-reveal':
      confirmAction('强制结束并揭晓底牌', '立即强制结束当前对局并向全桌公布所有身份。确认执行？', () => send('devForceEnd', { confirm: true, reveal: true }), true, '强制结束');
      break;
    case 'dev-start':
      send('devStart');
      break;
    case 'dev-next':
      send('devNext');
      break;
    case 'dev-reset':
      confirmAction('清空并重置房间', '将清空房间内所有座位与进度，确认重置？', () => send('devReset', { confirm: true }), true, '确认重置');
      break;
    case 'dev-approve':
      send('devRecoveryDecision', { target: value, allow: true });
      break;
    case 'dev-deny':
      send('devRecoveryDecision', { target: value, allow: false });
      break;
    case 'dev-owner':
      send('devTransferOwner', { target: value });
      break;
    case 'dev-code':
      confirmAction('生成临时换机恢复码', '原恢复码将立即失效，生成的新恢复码仅供换机玩家使用。确认生成？', () => send('devResetCode', { target: value }), false, '生成恢复码', true);
      break;
    case 'dev-kick':
      confirmAction('移出玩家座位', '确认将「' + nameOf(value) + '」移出房间？', () => send('devKick', { confirm: true, target: value }), true, '确认踢出', true);
      break;
    case 'dev-rename-open': {
      devRenameTarget = value;
      const p = snapshot?.seats?.find(item => item.id === value);
      showDialog('修改玩家昵称', `<p class="muted small">为「${escape(p?.name || '该玩家')}」设置新昵称：</p><form data-form="dev-rename" class="fields"><label class="field">新昵称<input name="name" maxlength="18" required value="${escape(p?.name || '')}"></label><div class="actions">${button('取消', 'dev-console', { kind: 'ghost' })}${button('保存修改', '', { type: 'submit', kind: 'primary', disabled: busy })}</div></form>`, 'dev-rename');
      break;
    }
    case 'dev-adj-alive':
      if (devTarget) confirmAction('调整存活状态', '确认切换「' + nameOf(devTarget) + '」的存活 / 出局状态？', () => send('devAdjust', { op: 'toggleAlive', target: devTarget }), true, '确认调整');
      break;
    case 'dev-adj-reset-act':
      if (devTarget) send('devAdjust', { op: 'resetAction', target: devTarget });
      break;
    case 'dev-adj-sheriff':
      if (devTarget) send('devAdjust', { op: 'setSheriff', target: devTarget });
      break;
    case 'dev-adj-break-badge':
      confirmAction('撕毁警徽', '确认收回并撕毁当前警徽？', () => send('devAdjust', { op: 'setSheriff', target: null }), true, '确认撕毁');
      break;
    case 'dev-adj-save':
      if (devTarget) send('devAdjust', { op: 'grantPotion', target: devTarget, kind: 'save' });
      break;
    case 'dev-adj-poison':
      if (devTarget) send('devAdjust', { op: 'grantPotion', target: devTarget, kind: 'poison' });
      break;
    case 'dev-adj-hunter':
      if (devTarget) send('devAdjust', { op: 'setHunter', target: devTarget });
      break;
    case 'dev-adj-lady':
      if (devTarget) send('devAdjust', { op: 'avalonSetLady', target: devTarget });
      break;
    case 'dev-adj-leader':
      send('devAdjust', { op: 'avalonNextLeader' });
      break;
    case 'dev-adj-rej-down':
      send('devAdjust', { op: 'avalonRejects', delta: -1 });
      break;
    case 'dev-adj-rej-up':
      send('devAdjust', { op: 'avalonRejects', delta: 1 });
      break;
    case 'dev-adj-flip':
      confirmAction('改判上轮任务结果', '确认将最近一轮阿瓦隆任务的胜负结果反转？', () => send('devAdjust', { op: 'avalonFlipResult' }), true, '确认改判');
      break;
    case 'dev-clear-announce':
      send('devRoomFlags', { announcement: '' });
      break;
    case 'dev-toggle-learn':
      send('devRoomFlags', { learningDisabled: !snapshot?.learningDisabled });
      break;
    case 'dev-toggle-mute':
      send('devRoomFlags', { chatMuted: !snapshot?.chatMuted });
      break;
    case 'dev-clear-chat':
      confirmAction('清空狼队夜聊', '确认清空当前房间的狼队夜间聊天记录？', () => send('devClearChat'), true, '确认清空', true);
      break;
    case 'dev-god-open':
      confirmAction('解锁上帝视角', '开启后，本台场外主持设备将显示全员身份和秘密行动。', () => {
        const visit = generation;
        const match = snapshot?.devGame?.id;
        api('/api/rooms/' + page.id + '/dev-god').then(res => {
          if (generation !== visit || snapshot?.self || snapshot?.devGame?.id !== match || snapshot?.devGame?.phase === 'ended') return;
          devGodData = res.diag;
          renderDevConsole();
        }).catch(e => { if (generation === visit) notify(e.message); });
      }, true, '确认解锁', true);
      break;
    case 'dev-god-hide':
      devGodData = null;
      renderDevConsole();
      break;
    case 'dev-logout':
      api('/api/dev/logout', {}).then(() => { devAuthenticated = false; devGodData = null; closeDialog(); notify('已退出开发者身份。'); if (livePath()) poll(true); else loadPage(); }).catch(e => notify(e.message));
      break;
    case 'admin-logout':
      api('/api/admin/logout', {}).then(() => loadPage()).catch(e => notify(e.message));
      break;
  }
});

document.addEventListener('submit', event => {
  const form = event.target;
  const key = form.dataset.form;
  if (!key) return;
  event.preventDefault();
  if(ime.blocked() || event.isComposing)return;
  const fields = Object.fromEntries(new FormData(form));
  if (key === 'takeover-player') {
    applyTakeoverChoice(dialogContent.dataset.choice, fields);
    return;
  }
  if (key === 'join' || key === 'recover') {
    send(key, fields, {
      after: result => {
        if (result.self) { writeLocal('nickname', result.self.name); if (fields.avatar) writeLocal('avatar', fields.avatar); }
        else if (fields.name) writeLocal('nickname', fields.name.trim());
      }
    });
  } else if (key === 'flow') {
    const seats = fields.seats.trim() ? fields.seats.split(/[,，\s]+/).filter(Boolean).map(Number) : [];
    if (seats.length > 2 || seats.some(i => !Number.isInteger(i) || i < 1 || i > gPlayers().length)) { notify('请输入最多两个有效座位号。'); return; }
    send('sheriffFlow', { targets: seats.map(i => gPlayers()[i - 1].id) }, { after: () => closeDialog() });
  } else if (key === 'chat') {
    send('wolfChat', { message: fields.message }, { quiet: true, after: () => { ui.chatDraft = ''; } });
  } else if (key === 'nickname') {
    const name = fields.nickname.normalize('NFKC').trim();
    if ([...name].length > 18 || /[\p{Cc}\p{Cf}]/u.test(name)) { notify('请输入不超过 18 个字符的昵称。'); return; }
    writeLocal('nickname', name);
    notify('已保存。');
  } else if (key === 'wolf-settings') {
    const counts = WOLF_KEYS.map((_, i) => Math.min(12, Math.max(0, Math.trunc(Number(fields['role-' + i] ?? boardDraft.counts[i]) || 0))));
    if (counts.some(n => !Number.isInteger(n) || n < 0 || n > 12)) { notify('请输入 0–12 的整数。'); return; }
    const winMode = fields.winMode || boardDraft.winMode;
    const nightSeconds = Number(fields.nightSeconds || boardDraft.nightSeconds);
    const epoch = snapshot?.configEpoch ?? boardDraft.epoch;
    send('configure', {
      board: boardDraft.custom ? counts : null,
      winMode,
      nightSeconds,
      epoch,
      sheriffEnabled: Boolean(fields.sheriffEnabled),
      lastWords: Boolean(fields.lastWords)
    }, { after: () => closeDialog() });
  } else if (key === 'avalon-settings') {
    const epoch = snapshot?.configEpoch ?? boardDraft.epoch;
    send('configure', {
      preset: fields.preset || boardDraft.preset,
      ladyEnabled: Boolean(fields.ladyEnabled),
      epoch
    }, { after: () => closeDialog() });
  } else if (key === 'dev-verify' && !busy) {
    busy = true;
    api('/api/dev/verify', { passcode: fields.passcode }).then(() => {
      devAuthenticated = true;
      closeDialog();
      notify('开发者身份验证成功。');
      if (page.view === 'lobby' || page.view === 'rooms') { paint(); poll(true); }
      else if (livePath()) poll(true);
      else loadPage();
    }).catch(e => notify(e.message)).finally(() => { busy = false; });
  } else if (key === 'dev-announce') {
    send('devRoomFlags', { announcement: fields.announcement ?? '' });
  } else if (key === 'dev-rename' && devRenameTarget) {
    send('devRename', { target: devRenameTarget, name: fields.name }, { after: () => { devRenameTarget = null; renderDevConsole(); } });
  } else if (key === 'admin-login' && !busy) {
    busy = true;
    api('/api/admin/login', { password: fields.password }).then(() => loadPage()).catch(e => notify(e.message)).finally(() => { busy = false; });
  }
});

document.addEventListener('input', event => {
  const field = event.target;
  if (!root.contains(field) && !dialogContent.contains(field) && !nightContent.contains(field)) return;
  const scope = draftScope();
  if (event.isComposing && !compositionSession) compositionSession = { target: field, scope };
  const valid = !compositionSession || compositionSession.target !== field || compositionSession.scope === scope;
  ime.input(event, scope, node => { if (valid && draftScope() === scope) commitDraft(node); }, () => { compositionSession = null; paint(); });
  if (event.isComposing) ime.defer();
  if (!valid) return;
  if (field.dataset.board !== undefined && dialogKind === 'settings') {
    const n = Math.min(12, Math.max(0, Math.trunc(Number(field.value) || 0)));
    boardDraft.counts[Number(field.dataset.board)] = n;
    boardDraft.custom = true;
    updateBoardMetrics();
  }
  if (field.dataset.focus === 'memo') { ui.memo = field.value; ui.savedMemo = false; }
  if (field.dataset.focus === 'wolf-chat') ui.chatDraft = field.value;
  if (field.dataset.focus === 'join-name') ui.nameDraft = field.value;
  if (field.dataset.focus === 'restore-code') ui.codeDraft = field.value;
});

document.addEventListener('change', event => {
  const field = event.target;
  if (field.name === 'motion' || field.name === 'sound') {
    writeLocal(field.name, field.name === 'motion' ? field.value : field.checked);
    if (field.name === 'sound' && field.checked) enableCues();
    applyAppearance();
  }
  if (['large', 'awake', 'haptic'].includes(field.name)) {
    writeLocal(field.name, field.checked);
    if (field.name === 'large') document.documentElement.dataset.large = field.checked;
    if (field.name === 'awake') keepAwake();
  }
  if (dialogKind !== 'settings') return;
  if (['sheriffEnabled', 'lastWords', 'ladyEnabled'].includes(field.name)) boardDraft[field.name] = field.checked;
  if (field.name === 'preset') { boardDraft.preset = field.value; presetDetails(field.value); }
  if (field.name === 'winMode') { boardDraft.winMode = field.value; updateBoardMetrics(); }
  if (field.name === 'nightSeconds') boardDraft.nightSeconds = Number(field.value);
  if (field.name === 'saved-board' && field.value !== '') {
    const saved = readLocal('boards', [])[Number(field.value)];
    if (saved) {
      Object.assign(boardDraft, { counts: saved.counts.slice(), winMode: saved.winMode, nightSeconds: saved.nightSeconds, sheriffEnabled: saved.sheriffEnabled ?? boardDraft.sheriffEnabled, lastWords: saved.lastWords ?? boardDraft.lastWords, custom: true });
      if (boardDraft.winMode === 'edge' && !boardMetrics(boardDraft).edge) boardDraft.winMode = 'city';
      settingsDialog(false);
    }
  }
});

function gPlayers() { return snapshot?.game?.players ?? []; }
function commitDraft(field) {
  if (field.dataset.focus === 'memo') { ui.memo = field.value; ui.savedMemo = false; }
  if (field.dataset.focus === 'wolf-chat') ui.chatDraft = field.value;
  if (field.dataset.focus === 'join-name') ui.nameDraft = field.value;
  if (field.dataset.focus === 'restore-code') ui.codeDraft = field.value;
}
document.addEventListener('compositionstart', event => { compositionSession = { target: event.target, scope: draftScope() }; ime.start(event.target, draftScope()); ime.defer(); });
document.addEventListener('compositionend', event => { const scope = draftScope(), session = compositionSession; ime.defer(); ime.end(event.target, scope, field => { if (draftScope() === scope && (!session || session.scope === scope)) commitDraft(field); }, () => { if (compositionSession === session) compositionSession = null; paint(); }); });
let viewportCeiling = 0, viewportWidth = 0;
function fitViewport() {
  const height = window.visualViewport?.height ?? window.innerHeight, width = window.innerWidth ?? 0;
  if (!Number.isFinite(height)) return;
  if (Math.abs(width - viewportWidth) > 40) { viewportCeiling = height; viewportWidth = width; } else viewportCeiling = Math.max(viewportCeiling, height);
  document.documentElement.style?.setProperty('--viewport-height', Math.round(height) + 'px');
  document.documentElement.style?.setProperty('--viewport-top', Math.round(window.visualViewport?.offsetTop ?? 0) + 'px');
  document.body.dataset.keyboard = height < viewportCeiling * .78;
}
window.visualViewport?.addEventListener('resize', fitViewport); window.visualViewport?.addEventListener('scroll', fitViewport); window.addEventListener('resize', fitViewport); fitViewport();

function isBackdrop(event, element) {
  if (event.target !== element) return false;
  const { left, right, top, bottom } = element.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}
let nightBackdropInput = false;
const isNightTextInput = () => ['wolf-chat', 'memo'].includes(document.activeElement?.dataset.focus);
nightDialog.addEventListener('pointerdown', event => {
  nightBackdropInput = isBackdrop(event, nightDialog) && (isNightTextInput() || ime.blocked());
  if (nightBackdropInput) event.preventDefault();
});
function endNightInput() {
  if (isNightTextInput()) document.activeElement.blur();
}
nightDialog.addEventListener('click', event => {
  if (!isBackdrop(event, nightDialog)) return;
  if (nightBackdropInput || isNightTextInput() || ime.blocked()) endNightInput();
  else dismissNightWindow();
  nightBackdropInput = false;
});
nightDialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (isNightTextInput() || ime.blocked()) endNightInput();
  else dismissNightWindow();
});
dialog.addEventListener('click', event => {
  if (dialogKind === 'role-intro' && !event.target.closest('[data-act]')) dismissDialog();
  else if (dialogKind === 'version-history' && isBackdrop(event, dialog)) dismissDialog();
});
dialog.addEventListener('cancel', event => { event.preventDefault(); dismissDialog(); });
tutorialDialog?.addEventListener('cancel', event => { if (isTutorialLocked()) event.preventDefault(); });
let privacyHold;
let privacyPointer;
function endPrivacyHold() {
  clearTimeout(privacyHold);
  privacyPointer = null;
}
document.addEventListener('pointerdown', event => {
  if (!event.isPrimary || !event.target.closest('[data-act="privacy"]')) return;
  endPrivacyHold();
  privacyPointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
  privacyHold = setTimeout(() => {
    endPrivacyHold();
    privacyScreen();
  }, 480);
});
document.addEventListener('pointermove', event => {
  if (privacyPointer?.id === event.pointerId &&
      Math.hypot(event.clientX - privacyPointer.x, event.clientY - privacyPointer.y) > 10) endPrivacyHold();
});
for (const name of ['pointerup', 'pointercancel']) document.addEventListener(name, endPrivacyHold);
document.querySelector('.skip-link').addEventListener('click', event => { event.preventDefault(); root.focus(); });
window.addEventListener('hashchange', navigate);
window.addEventListener('online', () => { updateConnection(); poll(true); });
window.addEventListener('offline', () => { updateConnection(); if (livePath()) setNetwork('手机已离线。网络恢复后将自动连接。'); });
function resumeLivePage() {
  if (playingOpeningId && Date.now() >= openingEndsAt) dismissOpening();
  refreshClocks();
  poll(true);
  keepAwake();
}
window.addEventListener('focus', () => { if (!document.hidden && isTutorialLocked()) resumeLivePage(); });
window.addEventListener('pageshow', event => { if (event.persisted) resumeLivePage(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    publicStage?.reset();
    pendingPublicScenes = [];
    if (snapshot?.game && snapshot.game.phase !== 'ended') privacyScreen();
    else closeDialog();
  } else resumeLivePage();
});
document.addEventListener('click', event => {
  if (event.target.closest('a[href^="#"]')) {
    if (isTutorialLocked()) { event.preventDefault(); return; }
    if (dialog.open) closeDialog();
  }
});
setInterval(() => {
  if (Date.now() - lastPoll >= (streamOpen && !isTutorialLocked() ? 12_000 : 2200)) poll();
  refreshClocks();
}, 250);
navigate();
