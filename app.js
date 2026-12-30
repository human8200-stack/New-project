'use strict';

/* global STAGES, KINDS, PROJECT_STAGES, LOG_INTERVALS, WRONG_INTERVALS, toKey, addDays, diffDays,
   remaining, needMinutes, completionFactor, effectiveBudget, defaultAvailable, generatePlan,
   applySession, subjectSnapshot, recommend, trapsFor, isActive, seedState */

// 체험판(demo.html)은 따로 저장해서 진짜 기록과 섞이지 않는다
const DB_NAME = window.DEMO_STATE ? 'study-routine-demo' : 'study-routine';
const STORE = 'kv';
const POPUP_KEY = window.DEMO_STATE ? 'demoPopupDay' : 'popupDay';
const AI_ASK_KEY = window.DEMO_STATE ? 'demoAiAsked' : 'aiAskShown';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const SLOTS = ['아침', '오후', '저녁', '밤'];

// ---------- 저장 (IndexedDB) ----------

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function freshState() {
  const { subjects, materials } = seedState(today(), uid);
  return {
    version: 2,
    setupDone: false,
    updatedAt: 0, // 마지막으로 사람이 바꾼 시각. 기기 간 동기화에서 더 최근 쪽이 이긴다
    settings: { examDate: '', weekdayMinutes: [360, 180, 180, 180, 180, 180, 360], aiUrl: '', aiCode: '' },
    subjects,
    materials,
    sessions: [],
    plans: {},
    logs: [],
    wrongs: [],
    mocks: [],
    drills: [],
    projects: [],
    goals: [],
    timer: null,
    checkins: {},
    overrides: {},
  };
}

// sw.js의 CACHE 이름과 같이 올린다. 설정 맨 아래에 보여서 휴대폰이 새 버전인지 알 수 있다
const APP_VERSION = 'v56';

let state;
const ui = { revealed: null, tab: 'today', openForm: null, openBook: null, openSubject: null, setup: false, planView: 'exam', popup: false };

async function load() {
  let saved = null;
  try {
    saved = await dbGet('state');
  } catch (e) {
    toast('저장소를 열 수 없어요. 개인정보 보호 모드인지 확인해 주세요.');
  }
  if (!saved && window.DEMO_STATE) {
    state = window.DEMO_STATE(freshState());
    await save({ touch: false });
    return;
  }
  if (saved && saved.version === 2) {
    state = Object.assign(freshState(), saved);
    if (saved.setupDone === undefined) state.setupDone = (saved.sessions || []).length > 0;
  } else {
    state = freshState();
    if (saved) {
      // 1단계 앱 기록 옮기기
      state.logs = saved.logs || [];
      state.wrongs = saved.wrongs || [];
      state.drills = saved.drills || [];
      if (saved.exam && saved.exam.date) state.settings.examDate = saved.exam.date;
    }
    await save({ touch: false });
  }
  // 처음 여는 사람도 설정 화면 없이 바로 기본 책으로 계획을 보여주고, 바꿀 것은 쓰면서 고친다
  if (!state.setupDone) {
    autoSetup();
    await save({ touch: false }); // 다른 기기 기록을 불러오면 그쪽이 이기도록 사람이 바꾼 것으로 치지 않는다
  }
  // 진짜 범위가 나오기 전이면 예상 범위로 (오늘 계획이 아직 손대지 않은 것이면 다시 짠다)
  if (applyGuesses()) {
    const plan = state.plans[today()];
    if (plan && plan.tasks.every((x) => x.status === 'todo')) delete state.plans[today()];
    await save({ touch: false });
  }
}

function autoSetup() {
  const t = today();
  state.materials.forEach((m) => {
    if (m.mode === 'weekly') return;
    if (!m.total) {
      m.total = DEFAULT_TOTAL[m.unit] || 100;
      m.approxTotal = true;
    }
    m.startDone = m.done || 0;
    m.created = t;
  });
  state.setupDone = true;
  state.welcome = true;
}

// touch: 사람이 바꾼 내용이면 true (동기화 대상). 자동 생성된 계획 등은 false
async function save({ touch = true } = {}) {
  if (touch) state.updatedAt = Date.now();
  // 오래된 계획은 지워서 동기화 문서를 작게 유지한다 (분석은 최근 2주만 사용)
  const cutoff = addDays(today(), -45);
  Object.keys(state.plans).forEach((d) => { if (d < cutoff) delete state.plans[d]; });
  try {
    await dbSet('state', state);
  } catch (e) {
    toast('저장에 실패했어요.');
  }
  if (touch && window.cloud) window.cloud.schedulePush();
}

// 다른 기기에서 온 기록으로 바꾼다. 오답 사진은 이 기기에 있던 것을 유지한다
async function applyRemote(remote) {
  const localImgs = {};
  (state.wrongs || []).forEach((w) => { if (w.img) localImgs[w.id] = w.img; });
  state = Object.assign(freshState(), remote);
  state.wrongs.forEach((w) => { if (!w.img && localImgs[w.id]) w.img = localImgs[w.id]; });
  await save({ touch: false });
  renderWhenIdle();
}

// 입력 중일 때 화면을 다시 그리면 쓰던 내용이 날아가므로 입력이 끝난 뒤에 그린다
let pendingRender = false;
function renderWhenIdle() {
  const active = document.activeElement;
  if (active && active.closest('#view') && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
    pendingRender = true;
    return;
  }
  render();
}

document.addEventListener('focusout', () => {
  if (!pendingRender) return;
  setTimeout(() => {
    if (pendingRender) {
      pendingRender = false;
      renderWhenIdle();
    }
  }, 300);
});

// ---------- 유틸 ----------

function today() {
  return toKey(new Date());
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function options(list, selected) {
  return list.map((v) => {
    const [value, label] = Array.isArray(v) ? v : [v, v];
    return `<option value="${esc(value)}"${String(value) === String(selected) ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
}

function prettyDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return `${m}/${d}(${WEEKDAYS[new Date(y, m - 1, d).getDay()]})`;
}

function hm(min) {
  min = Math.round(min || 0);
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

function pct(v) {
  return v == null ? '-' : `${Math.round(v * 100)}%`;
}

function currentSlot() {
  const h = new Date().getHours();
  if (h < 9) return '아침';
  if (h < 18) return '오후';
  if (h < 21) return '저녁';
  return '밤';
}

function subjectById(id) {
  return state.subjects.find((s) => s.id === id);
}

function materialById(id) {
  return state.materials.find((m) => m.id === id);
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// 사진을 긴 변 1400px JPEG로 줄여 저장 공간을 아낀다
function compressImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.75));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('이미지를 읽을 수 없어요'));
    };
    img.src = url;
  });
}

// ---------- 계획 ----------

// 지난 날 계획에서 "못 했어요"를 누르지 않은 공부는 다 한 것으로 기록한다 (최근 7일)
// 지난 날 남은 공부는 다 한 것으로 치지 않는다. 기록하지 않은 공부는 안 한 것으로 두고(남은 양은 다음 계획에 다시 들어간다),
// 가장 최근 날은 다음에 열 때 "어제 공부 어땠어요?"로 한 번 묻는다
function autoClosePastDays() {
  const t = today();
  let latest = '';
  Object.keys(state.plans).filter((d) => d < t && d >= addDays(t, -7)).sort().forEach((d) => {
    let open = 0;
    state.plans[d].tasks.forEach((task) => {
      if (task.status !== 'todo') return;
      task.status = 'skipped';
      task.unconfirmed = true;
      open += 1;
    });
    if (open && !(state.checkins || {})[d]) latest = d;
  });
  if (latest) state.askDay = latest;
  if (state.askDay && state.askDay < addDays(t, -7)) state.askDay = '';
  return latest;
}

// "어제 공부 어땠어요?" 답: 다 했어요 / 절반쯤 / 못 했어요
function confirmDay(feel) {
  const d = state.askDay;
  const plan = d && state.plans[d];
  if (plan) {
    plan.tasks.filter((x) => x.unconfirmed).forEach((task) => {
      task.unconfirmed = false;
      if (feel === 'none') return;
      const ratio = feel === 'all' ? 1 : 0.5;
      task.status = 'todo';
      if (task.type === 'project') {
        if (ratio === 1) completeTask(task, { amount: 1, minutes: task.minutes, auto: true, advance: false, date: d });
        else task.status = 'skipped';
        return;
      }
      completeTask(task, { amount: Math.max(1, Math.round(task.amount * ratio)), minutes: Math.round(task.minutes * ratio), auto: true, date: d });
    });
  }
  state.askDay = '';
  refreshUntouchedPlan(); // 어제 한 만큼 오늘 계획을 다시 맞춘다
  return { all: '좋아요! 어제 한 만큼 진도에 넣었어요.', half: '절반 한 것으로 넣었어요. 남은 건 오늘부터 다시 나눠요.', none: '괜찮아요. 못 한 건 오늘부터 다시 나눠서 넣었어요.' }[feel] || '';
}

function askDayHtml() {
  const d = state.askDay;
  const plan = d && state.plans[d];
  if (!plan) return '';
  const list = plan.tasks.filter((x) => x.unconfirmed);
  if (!list.length) return '';
  return `
    <div class="popup-top"><strong>${diffDays(d, today()) === 1 ? '어제' : prettyDate(d)} 공부는 어땠어요?</strong></div>
    <div class="brief">
      <p class="meta" style="margin:0 0 6px">기록하지 않은 공부예요. 한 만큼 진도에 넣고, 못 한 건 다시 나눠 드려요.</p>
      <ol class="brief-list">${list.map((x) => `<li><strong>${esc(x.title)}</strong><span class="meta">${esc(taskLines(x).what)}</span></li>`).join('')}</ol>
      <div class="confirm-buttons">
        <button class="btn big primary" data-action="confirm-day" data-id="all">다 했어요</button>
        <button class="btn big" data-action="confirm-day" data-id="half">절반쯤</button>
        <button class="btn big" data-action="confirm-day" data-id="none">못 했어요</button>
      </div>
    </div>`;
}

function ensurePlan() {
  const t = today();
  if (state.plans[t] || !state.setupDone) return false;
  applyGuesses(); // 시기가 바뀌면 (중간 → 기말) 예상도 바뀐다
  autoClosePastDays();
  autoDiagnose();
  const override = (state.overrides || {})[t];
  const available = override || defaultAvailable(state, t);
  const condition = '보통';
  const { minutes, factor } = effectiveBudget(state, t, available, condition);
  state.plans[t] = { available, condition, factor, budget: minutes, tasks: generatePlan(state, t, minutes) };
  return true;
}

// 아직 아무것도 시작하지 않은 오늘 계획은 상태가 바뀌면 새로 짠다
function refreshUntouchedPlan() {
  const t = today();
  const plan = state.plans[t];
  if (!plan || plan.tasks.some((x) => x.status !== 'todo')) return;
  const { minutes, factor } = effectiveBudget(state, t, plan.available, plan.condition);
  Object.assign(plan, { factor, budget: minutes, tasks: generatePlan(state, t, minutes) });
}

// 끝냈거나 진행한 과제는 남기고 나머지를 남은 시간으로 다시 짠다
function replan(remainingMinutes, condition) {
  const t = today();
  const plan = state.plans[t];
  const kept = plan.tasks.filter((x) => x.status !== 'todo');
  const exclude = [];
  kept.forEach((x) => {
    if (x.materialId) exclude.push(x.materialId);
    if (x.type === 'wrongPending') exclude.push(`wrong:${x.subjectId}`);
    if (x.type === 'final') exclude.push(`final:${x.subjectId}`);
  });
  const keptFixed = kept.some((x) => ['review', 'wrongPhoto', 'project'].includes(x.type));
  const factor = completionFactor(state, t);
  const budget = Math.round(remainingMinutes * ({ 좋음: 1, 보통: 0.85, 피곤: 0.7 }[condition] || 1) * factor);
  const fresh = generatePlan(state, t, budget, { exclude, skipFixed: keptFixed });
  plan.tasks = kept.concat(fresh);
  plan.condition = condition;
  plan.available = kept.reduce((a, x) => a + ((x.actual && x.actual.minutes) || 0), 0) + remainingMinutes;
  plan.factor = factor;
  plan.budget = kept.reduce((a, x) => a + x.minutes, 0) + budget;
}

function recordSession(data) {
  const session = {
    id: uid(),
    date: data.date || today(),
    auto: !!data.auto,
    assumed: !!data.assumed,
    slot: data.slot || currentSlot(),
    type: data.type || 'material',
    finalKey: data.finalKey || undefined,
    materialId: data.materialId || null,
    subjectId: data.subjectId || null,
    taskId: data.taskId || null,
    planned: data.planned || null,
    amount: data.amount,
    minutes: data.minutes,
    wrong: data.wrong,
    note: data.note || '',
  };
  if (data.drowsy) session.drowsy = data.drowsy; // 졸음 알림이 잡은 졸았던 분 (공부 시간에서 이미 뺌)
  state.sessions.push(session);
  const out = applySession(state, session);
  if (session.materialId) nextPassIfDone(materialById(session.materialId));

  const m = session.materialId ? materialById(session.materialId) : null;
  if (m && data.nextRange) m.nextRange = data.nextRange;
  if (data.addReview) {
    const subject = subjectById(session.subjectId);
    state.logs.push({
      id: uid(), created: Date.now(), date: session.date, subject: subject ? subject.name : '',
      kind: m ? m.kind : '공부', text: (data.reviewText || `${m ? m.name : ''} ${data.note || ''}`).trim(),
      step: 0, due: addDays(session.date, LOG_INTERVALS[0]),
    });
  }

  let msg = '기록했어요.';
  if (out.speed && out.speed.after > out.speed.before * 1.05) msg = '생각보다 오래 걸렸네요. 다음엔 이 교재 양을 조금 줄일게요.';
  else if (out.speed && out.speed.after < out.speed.before * 0.95) msg = '생각보다 빨랐어요. 다음엔 이 교재 양을 조금 늘릴게요.';
  return { session, msg };
}

// 개념 책은 1회독을 끝내면 2회독, 3회독으로 넘어간다
function nextPassIfDone(m) {
  if (!m || m.mode === 'weekly' || !m.total || (m.done || 0) < m.total) return;
  const s = subjectById(m.subjectId);
  const wins = bookWindows(state, m, s, today());
  if ((m.pass || 1) >= wins.length) return;
  m.pass = (m.pass || 1) + 1;
  m.done = 0;
  m.passStarted = today();
}

// 할 공부 하나를 끝냈을 때. 교과서·암기·지문은 복습 카드도 자동으로 만든다
function completeTask(task, { amount, minutes, wrong = null, nextRange = '', advance: advanceStage = true, auto = false, assumed = false, date, drowsy = 0 }) {
  if (task.type === 'project') {
    recordSession({ type: 'project', subjectId: task.subjectId, minutes, amount: 0, taskId: task.id, drowsy });
    task.actual = { amount: null, minutes };
    task.status = 'done';
    const p = state.projects.find((x) => x.id === task.projectId);
    if (p && advanceStage) p.stage = Math.min(PROJECT_STAGES.length - 1, p.stage + 1);
    return '기록했어요.';
  }
  const m = task.materialId ? materialById(task.materialId) : null;
  const { what } = taskLines(task);
  const res = recordSession({
    type: task.type,
    finalKey: task.finalKey,
    materialId: task.materialId,
    subjectId: task.subjectId,
    taskId: task.id,
    planned: { amount: task.amount, minutes: task.minutes },
    amount,
    minutes,
    wrong,
    nextRange,
    auto,
    assumed,
    date,
    addReview: !!m && ['교과서', '암기', '지문'].includes(m.kind) && amount > 0,
    reviewText: m ? `${m.name} ${what}` : '',
    drowsy,
  });
  task.actual = { amount, minutes };
  task.status = amount >= task.amount ? 'done' : amount > 0 ? 'partial' : 'skipped';
  let msg = res.msg;
  if (task.status === 'partial') msg += ' 남은 양은 다음 계획에 다시 들어가요.';
  return msg;
}

// ---------- 화면: 오늘 ----------

// 오늘 떠올릴 것: 복습할 진도 → 다시 풀 오답 순서로 한 장씩
function recallItems() {
  const t = today();
  const logs = state.logs.filter((l) => l.due && l.due <= t).sort((a, b) => a.due.localeCompare(b.due)).map((l) => ({ kind: 'log', item: l }));
  const wrongs = state.wrongs.filter((w) => w.due && w.due <= t).sort((a, b) => a.due.localeCompare(b.due)).map((w) => ({ kind: 'wrong', item: w }));
  return logs.concat(wrongs);
}

function daysAgoText(key) {
  const n = diffDays(key, today());
  if (n <= 0) return '오늘';
  if (n === 1) return '어제';
  return `${n}일 전`;
}

function recallSection() {
  const items = recallItems();
  if (!items.length) {
    return `
    <section class="recall done-all">
      <h2>오늘 떠올릴 것</h2>
      <p>다 봤어요. 다음 복습 날짜가 되면 여기에 다시 나와요.</p>
    </section>`;
  }
  const { kind, item } = items[0];
  const revealed = ui.revealed === item.id;
  let meta;
  let question;
  let extra = '';
  let answer;
  let buttons;
  if (kind === 'log') {
    meta = `${esc(item.subject)} · ${daysAgoText(item.date)} 공부한 것 · ${item.step + 1}번째 복습`;
    question = item.q ? esc(item.q) : esc(item.text);
    if (!item.q) extra = '<p class="recall-hint">책을 덮고, 이 범위의 핵심 내용 3가지를 소리 내어 말해 보세요.</p>';
    answer = item.a ? esc(item.a) : '책을 펴서 떠올린 내용이 맞는지 확인해 보세요.';
    buttons = `
      <button class="btn big good" data-action="log-ok" data-id="${item.id}">기억났어요</button>
      <button class="btn big bad" data-action="log-miss" data-id="${item.id}">헷갈려요</button>`;
  } else {
    meta = `${esc(item.subject)}${item.unit ? ` · ${esc(item.unit)}` : ''} · ${daysAgoText(item.date)} ${{ question: '물어본 문제', test: `시험지 ${esc(item.problemNo || '')}번` }[item.kind] || '틀린 문제'}`;
    // 처음 다시 풀 때는 부족했던 기본부터 확인하고 원래 문제로 간다
    const checksFirst = item.step === 0 && item.checks && item.checks.length;
    question = checksFirst ? '먼저 기본부터 확인하고, 이 문제를 다시 풀어 보세요.' : '이 문제를 다시 풀어 보세요.';
    extra = `${checksFirst ? `<div class="diag-checks recall-checks"><ol>${item.checks.map((c) => `<li>${esc(c.q)}</li>`).join('')}</ol></div>` : ''}${item.img ? `<img class="wrong-img" src="${item.img}" alt="다시 풀 오답 문제">` : ''}`;
    answer = `${item.note ? `${item.kind === 'question' ? '핵심 개념' : '지난번에 꼬인 곳'}: ${esc(item.note)}` : '풀이를 확인해 보세요.'}${diagHtml(item, true)}${stepsHtml(item, false)}`;
    buttons = `
      <button class="btn big good" data-action="wrong-ok" data-id="${item.id}">맞혔어요</button>
      <button class="btn big bad" data-action="wrong-miss" data-id="${item.id}">또 틀렸어요</button>`;
  }
  return `
    <section class="recall">
      <div class="recall-top">
        <h2>오늘 떠올릴 것</h2>
        <span class="recall-count">${items.length}개 남음</span>
      </div>
      <div class="recall-card">
        <div class="recall-meta">${meta}</div>
        <div class="recall-q">${question}</div>
        ${extra}
        ${revealed
    ? `<div class="recall-a">${answer}</div><div class="recall-buttons">${buttons}</div>`
    : `<button class="btn big primary wide" data-action="reveal" data-id="${item.id}">${kind === 'log' ? '답 보기' : '다 풀었어요 · 확인하기'}</button>`}
      </div>
    </section>`;
}

// 할 공부 한 줄: 무엇을 얼마나 + 어떻게
function taskLines(task) {
  const m = task.materialId ? materialById(task.materialId) : null;
  if (task.type === 'project') return { what: task.detail, how: '' };
  if (task.type === 'wrongPending') return { what: `쌓인 오답 ${task.amount}문제`, how: '다시 풀기 → 또 틀리면 원인 한 줄' };
  if (task.type === 'final') return { what: task.unit === '문제' ? `${task.amount}문제` : '', how: task.detail };
  const start = m && m.nextRange ? `${m.nextRange}부터 ` : '';
  return { what: `${start}${task.amount}${task.unit}`, how: m ? KIND_METHOD[m.kind] || '' : '' };
}

function taskForm(task) {
  const isProblems = ['문제', '회', '지문'].includes(task.unit) && task.type !== 'project';
  const m = task.materialId ? materialById(task.materialId) : null;
  if (task.type === 'project') {
    return `
      <form class="inline-form" data-form="task" data-id="${task.id}">
        <div class="row"><div><label>걸린 시간(분)</label><input type="number" name="minutes" min="0" value="${task.minutes}" required></div></div>
        <label class="inline"><input type="checkbox" name="advance" checked> 다음 단계로 넘기기</label>
        <button class="btn primary" type="submit">저장</button>
      </form>`;
  }
  return `
    <form class="inline-form" data-form="task" data-id="${task.id}">
      <div class="row">
        <div><label>실제로 한 양 (${esc(task.unit)})</label><input type="number" name="amount" min="0" step="any" value="${task.amount}" required></div>
        <div><label>걸린 시간(분)</label><input type="number" name="minutes" min="0" value="${task.minutesHint || task.minutes}" required></div>
        ${isProblems ? '<div><label>틀린 개수 (선택)</label><input type="number" name="wrong" min="0"></div>' : ''}
      </div>
      ${m ? `<label>다음에 시작할 곳 (선택)</label><input name="nextRange" value="${esc(m.nextRange)}" placeholder="예: 3-2 단원, 0431번, p.88">` : ''}
      <button class="btn primary" type="submit">저장</button>
    </form>`;
}

function taskRow(task, index, isFirst) {
  const { what, how } = taskLines(task);
  const done = task.status !== 'todo';
  const actual = done && task.actual && task.actual.amount != null && task.actual.amount < task.amount
    ? ` · ${task.actual.amount}${esc(task.unit)}만 함 (남은 건 다음에 다시 나와요)` : task.auto ? ' · 자동 완료' : '';
  const why = isFirst && task.reasons && task.reasons.length ? `<div class="todo-why">먼저 하는 이유: ${esc(task.reasons.slice(0, 2).join(', '))}</div>` : '';
  return `
    <li class="todo-item ${task.status}${isFirst ? ' first' : ''}">
      ${done
    ? `<span class="todo-check on ${task.status}" aria-label="${task.status === 'done' ? '완료' : '일부만 함'}">${task.status === 'done' ? '✓' : '−'}</span>`
    : `<button class="todo-check" data-action="done-task" data-id="${task.id}" aria-label="다 했어요"></button>`}
      <div class="todo-body">
        <div class="todo-title"><span class="todo-num">${index + 1}</span>${esc(task.title)}</div>
        <div class="todo-what">${esc(what)}${task.status === 'skipped' ? ' · 못 함 (다음에 다시 나와요)' : actual}</div>
        ${!done ? `<div class="todo-how">${how ? `${esc(how)} · ` : ''}${hm(task.minutes)}</div>${why}
        <div class="todo-miss">
          ${state.timer && state.timer.taskId === task.id ? '<span class="timer-on">재는 중…</span>' : `<button class="start-btn" data-action="timer-start" data-id="${task.id}">▶ 시작</button>`}
        </div>` : ''}
        ${ui.openForm === task.id ? taskForm(task) : ''}
      </div>
    </li>`;
}

// ---------- 공부 타이머 ----------
// 할 공부의 "시작"을 누르면 시간을 잰다. 끝내면 잰 시간으로 기록하고 진도를 올린다.

// 졸음 알림이 잡은 졸았던 시간은 공부 시간에서 뺀다
function timerElapsedMin() {
  if (!state.timer) return 0;
  return Math.max(1, Math.round((Date.now() - state.timer.startedAt - (state.timer.drowsyMs || 0)) / 60000));
}

function timerDrowsyMin() {
  return state.timer ? Math.round((state.timer.drowsyMs || 0) / 60000) : 0;
}

function clockText(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`;
}

function timerTask() {
  if (!state.timer) return null;
  const plan = state.plans[state.timer.date];
  return plan ? plan.tasks.find((x) => x.id === state.timer.taskId) : null;
}

function renderTimerBar() {
  const bar = document.getElementById('timerbar');
  if (!bar) return;
  const task = timerTask();
  if (!task) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  if (ui.timerAsk) {
    const { what } = taskLines(task);
    bar.innerHTML = `
      <div class="timer-ask">
        <div><strong>${esc(task.title)}</strong> · ${timerElapsedMin()}분 했어요${timerDrowsyMin() ? ` <span class="meta">(졸음 ${timerDrowsyMin()}분 뺐어요)</span>` : ''}</div>
        <div class="meta">계획: ${esc(what)} — 다 했어요?</div>
        <div class="timer-buttons">
          <button class="btn primary" data-action="timer-done">다 했어요</button>
          ${task.type !== 'project' ? '<button class="btn" data-action="timer-part">일부만 했어요</button>' : ''}
          <button class="btn" data-action="timer-resume">계속하기</button>
        </div>
      </div>`;
    return;
  }
  bar.innerHTML = `
    <div class="timer-run">
      <span class="timer-dot" aria-hidden="true"></span>
      <span class="timer-title">${esc(task.title)}</span>
      <span class="timer-clock" id="timer-clock">${clockText(Date.now() - state.timer.startedAt)}</span>
      <button class="btn small primary" data-action="timer-stop">끝</button>
    </div>
    ${window.drowsy ? `<div class="timer-drowsy">${window.drowsy.barHtml()}</div>` : ''}`;
}

setInterval(() => {
  const el = document.getElementById('timer-clock');
  if (el && state && state.timer) el.textContent = clockText(Date.now() - state.timer.startedAt);
}, 1000);

// ---------- 연속 공부일 · 배지 · 주간 성적표 ----------

function studyDays() {
  const days = new Set(state.sessions.filter((x) => !x.assumed).map((x) => x.date));
  Object.keys(state.checkins || {}).forEach((d) => days.add(d));
  return days;
}

function streak() {
  const days = studyDays();
  let d = today();
  if (!days.has(d)) d = addDays(d, -1); // 오늘 아직 안 했어도 어제까지 이어졌으면 유지
  let n = 0;
  while (days.has(d)) {
    n += 1;
    d = addDays(d, -1);
  }
  return n;
}

function weekStats(endKey) {
  const from = addDays(endKey, -6);
  const ss = state.sessions.filter((x) => x.date >= from && x.date <= endKey);
  const minutes = ss.reduce((a, x) => a + (x.minutes || 0), 0);
  const graded = ss.filter((x) => x.wrong != null && x.amount > 0);
  const solved = graded.reduce((a, x) => a + x.amount, 0);
  const wrong = graded.reduce((a, x) => a + x.wrong, 0);
  let planned = 0;
  let done = 0;
  for (let i = 0; i < 7; i++) {
    const p = state.plans[addDays(from, i)];
    if (!p) continue;
    p.tasks.forEach((x) => {
      planned += 1;
      if (x.status === 'done') done += 1;
      else if (x.status === 'partial') done += 0.5;
    });
  }
  const bySubject = {};
  ss.forEach((x) => { if (x.subjectId) bySubject[x.subjectId] = (bySubject[x.subjectId] || 0) + (x.minutes || 0); });
  const drowsy = ss.reduce((a, x) => a + (x.drowsy || 0), 0);
  return { drowsy, minutes, acc: solved ? (solved - wrong) / solved : null, rate: planned ? done / planned : null, bySubject, days: new Set(ss.map((x) => x.date)).size };
}

const BADGES = [
  ['streak3', '3일 연속', () => streak() >= 3],
  ['streak7', '일주일 연속', () => streak() >= 7],
  ['streak30', '한 달 연속', () => streak() >= 30],
  ['pass1', '첫 1회독 완료', () => state.materials.some((m) => (m.pass || 1) > 1)],
  ['wrong10', '오답 10개 졸업', () => state.wrongs.filter((w) => !w.due).length >= 10],
  ['cards50', '복습 카드 50번 기억', () => state.logs.reduce((a, l) => a + (l.history || []).filter((h) => h.ok).length, 0) >= 50],
  ['hours20', '한 주 20시간', () => weekStats(today()).minutes >= 1200],
];

function earnedBadges() {
  return BADGES.filter(([, , ok]) => ok());
}

function diffText(now, before, unit) {
  if (before == null || now == null) return '';
  const d = now - before;
  if (Math.abs(d) < 0.005 * (unit === '%' ? 1 : 100)) return '<span class="meta">지난주와 같아요</span>';
  const v = unit === '%' ? `${Math.round(Math.abs(d) * 100)}%p` : hm(Math.abs(d));
  return d > 0 ? `<span class="good-text">▲ ${v}</span>` : `<span class="warn-text">▼ ${v}</span>`;
}

function weeklyReport() {
  const t = today();
  const now = weekStats(t);
  const before = weekStats(addDays(t, -7));
  const subjectRows = state.subjects
    .map((s) => ({ s, m: now.bySubject[s.id] || 0, b: before.bySubject[s.id] || 0 }))
    .filter((x) => x.m || x.b)
    .sort((a, b) => b.m - a.m)
    .map((x) => `<li><span>${esc(x.s.name)}</span><strong>${hm(x.m)}</strong>${diffText(x.m, x.b, 'min')}</li>`).join('');
  return `
    <section class="card report-card">
      <h2>이번 주 성적표 <span class="meta">(최근 7일)</span></h2>
      <div class="report-grid">
        <div><span>공부 시간</span><strong>${hm(now.minutes)}</strong>${diffText(now.minutes, before.minutes, 'min')}</div>
        <div><span>계획 달성</span><strong>${now.rate == null ? '-' : pct(now.rate)}</strong>${diffText(now.rate, before.rate, '%')}</div>
        <div><span>정답률</span><strong>${now.acc == null ? '-' : pct(now.acc)}</strong>${diffText(now.acc, before.acc, '%')}</div>
        <div><span>공부한 날</span><strong>${now.days}일</strong></div>
      </div>
      ${subjectRows ? `<h3>과목별 공부 시간</h3><ul class="report-subjects">${subjectRows}</ul>` : ''}
      ${drowsyHistory(now)}
      <h3>배지</h3>
      <div class="badges">${BADGES.map(([id, name]) => `<span class="badge-item${earnedBadges().some(([b]) => b === id) ? ' on' : ''}">${esc(name)}</span>`).join('')}</div>
      ${checkinHistory()}
    </section>`;
}

// 졸음 알림이 잡은 졸음 (최근 7일). 공부 시간에서 이미 빠져 있다
function drowsyHistory(now) {
  if (!now.drowsy) return '';
  const from = addDays(today(), -6);
  const rows = state.sessions.filter((x) => x.drowsy && x.date >= from).slice(-6).reverse().map((x) => {
    const s = subjectById(x.subjectId);
    return `<li>${prettyDate(x.date)} · ${esc(s ? s.name : '공부')} · 졸음 ${x.drowsy}분</li>`;
  }).join('');
  return `
      <h3>😴 졸음 <span class="meta">${hm(now.drowsy)} (공부 시간에서 뺐어요)</span></h3>
      <ul class="report drowsy-report">${rows}</ul>`;
}

// ---------- 저녁 체크인: 과외 선생님처럼 매일 묻기 ----------

const FEELS = [['all', '다 했어요'], ['most', '거의 다'], ['half', '절반쯤'], ['little', '거의 못 했어요']];
const TOMORROW = [[0, '평소대로'], [60, '1시간'], [120, '2시간'], [180, '3시간'], [240, '4시간'], [360, '6시간']];

function checkinCard(plan) {
  const t = today();
  const done = (state.checkins || {})[t];
  if (done) {
    return `
      <section class="card checkin done">
        <h2>오늘 체크인 완료</h2>
        <p style="margin:0">${esc(done.reply || '')}</p>
      </section>`;
  }
  const hour = new Date().getHours();
  const allClosed = plan.tasks.length && plan.tasks.every((x) => x.status !== 'todo');
  if (hour < 18 && !allClosed && !ui.showCheckin) {
    return '<button class="linklike small checkin-link" data-action="show-checkin">오늘 공부 마무리 체크인 (30초)</button>';
  }
  const studied = [...new Set(plan.tasks.map((x) => x.subjectId).filter(Boolean))];
  return `
    <section class="card checkin">
      <h2>오늘 어땠어요? <span class="meta">30초</span></h2>
      <form data-form="checkin">
        <label>오늘 계획은</label>
        ${chips('feel', FEELS, plan.tasks.every((x) => x.status !== 'todo') ? 'all' : null)}
        <label>어려웠던 과목 (있으면)</label>
        <div class="chips">${studied.map((id) => `<label class="chip"><input type="checkbox" name="hard" value="${id}"><span>${esc(subjectById(id).name)}</span></label>`).join('')}</div>
        <label>내일 공부할 수 있는 시간</label>
        ${chips('tomorrow', TOMORROW, 0)}
        <button class="btn primary" type="submit" style="margin-top:12px">마무리</button>
      </form>
    </section>`;
}

// 체크인 답으로 오늘 남은 공부를 정리하고, 내일 계획에 반영한다
function applyCheckin(feel, hard, tomorrowMin) {
  const t = today();
  const plan = state.plans[t];
  const todo = plan ? plan.tasks.filter((x) => x.status === 'todo') : [];
  todo.forEach((task, i) => {
    let ratio = 0;
    if (feel === 'all') ratio = 1;
    else if (feel === 'most') ratio = i === todo.length - 1 ? 0 : 1;
    else if (feel === 'half') ratio = 0.5;
    if (task.type === 'project') {
      if (ratio === 1) completeTask(task, { amount: 1, minutes: task.minutes, auto: true, advance: false });
      else task.status = 'skipped';
      return;
    }
    if (ratio === 0) task.status = 'skipped';
    else completeTask(task, { amount: Math.max(1, Math.round(task.amount * ratio)), minutes: Math.round(task.minutes * ratio), auto: true });
  });
  hard.forEach((id) => {
    const s = subjectById(id);
    if (s) s.hardUntil = addDays(t, 3);
  });
  if (tomorrowMin) state.overrides = Object.assign(state.overrides || {}, { [addDays(t, 1)]: tomorrowMin });
  const n = streak() + (studyDays().has(t) ? 0 : 1);
  const lines = {
    all: `계획을 다 끝냈어요! ${n >= 2 ? `${n}일 연속이에요.` : ''} 내일도 이대로만 가요.`,
    most: `거의 다 했어요. 남은 건 내일 계획에 넣어 둘게요.${n >= 2 ? ` ${n}일 연속!` : ''}`,
    half: '절반이라도 한 게 중요해요. 내일은 양을 조금 줄여서 다시 짤게요.',
    little: '괜찮아요, 그런 날도 있어요. 내일은 꼭 할 것만 남겨 둘게요.',
  };
  let reply = lines[feel] || lines.half;
  if (hard.length) reply += ` 어려웠던 ${hard.map((id) => subjectById(id).name).join(', ')}은(는) 내일 먼저 넣고 핵심 카드도 받아 보세요.`;
  state.checkins = Object.assign(state.checkins || {}, { [t]: { feel, hard, tomorrow: tomorrowMin, reply } });
  return reply;
}

// ---------- 한눈에 보기 ----------
// 시험까지 남은 날, 전체 진도와 계획상 와 있어야 할 진도, 걱정되는 과목만 보여준다

function overallProgress() {
  let total = 0;
  let done = 0;
  let target = 0;
  const t = today();
  state.subjects.forEach((s) => {
    const snap = subjectSnapshot(state, s, t);
    if (snap.progress == null) return;
    const mats = state.materials.filter((m) => m.subjectId === s.id && !m.archived && m.mode === 'range' && m.total && isActive(state, m, t));
    const w = mats.reduce((a, m) => a + m.total * m.minPerUnit, 0);
    total += w;
    done += w * snap.progress;
    target += w * (snap.targetProgress ?? snap.progress);
  });
  if (!total) return null;
  return { progress: done / total, target: target / total };
}

// 처음 며칠: 기본 책·기본 시간으로 짠 계획이라는 것을 한 줄로 알리고, 누르면 고르는 화면으로
function welcomeCard() {
  if (state.askDay && askDayHtml()) {
    return '<button class="recall-line ask-line" data-action="ask-open"><span class="recall-line-dot"></span><span><strong>어제 공부 기록하기</strong> · 한 번만 누르면 돼요</span><span class="recall-line-go">기록 ›</span></button>';
  }
  if (!state.welcome) return '';
  return `<div class="recall-line welcome-line"><button class="welcome-go" data-action="welcome-books"><span class="recall-line-dot"></span><span>기본 책으로 짠 계획이에요</span><span class="recall-line-go">내 책·시간 고르기 ›</span></button><button class="welcome-x" data-action="welcome-close" aria-label="닫기">×</button></div>`;
}

function glanceCard() {
  const t = today();
  const exam = state.settings.examDate;
  const left = exam ? diffDays(t, exam) : null;
  const overall = overallProgress();
  const worry = state.subjects
    .map((s) => ({ s, snap: subjectSnapshot(state, s, t) }))
    .filter((x) => x.snap.status === '위험')
    .map((x) => x.s.name);
  const weekStartKey = addDays(t, -6);
  const week = state.sessions.filter((x) => x.date >= weekStartKey && x.date <= t).reduce((a, x) => a + (x.minutes || 0), 0);

  let pace = '';
  if (overall) {
    const gap = Math.round((overall.progress - overall.target) * 100);
    pace = Math.abs(gap) <= 2 ? '<span class="good-text">계획대로 가고 있어요</span>'
      : gap > 0 ? `<span class="good-text">계획보다 ${gap}% 앞서요</span>` : `<span class="warn-text">계획보다 ${-gap}% 늦어요</span>`;
  }
  return `
    <section class="glance">
      ${left != null && left >= 0
    ? `<div class="glance-item"><span>시험까지</span><strong>D-${left || 'Day'}</strong></div>`
    : '<button class="glance-item glance-btn" data-action="welcome-exam"><span>시험까지</span><strong>미정</strong><small>날짜 넣기 ›</small></button>'}
      <div class="glance-item"><span>전체 진도</span><strong>${overall ? pct(overall.progress) : '-'}</strong>${overall ? `<small>${pace}</small>` : ''}</div>
      <div class="glance-item"><span>연속 공부</span><strong>${streak()}일</strong><small>최근 7일 ${hm(week)}</small></div>
      ${worry.length ? `<button class="glance-worry" data-action="go-tab" data-id="plan">신경 쓸 과목: ${esc(worry.join(', '))} →</button>` : ''}
    </section>`;
}

// ---------- 자동 진단 ----------
// 복습 카드 결과로 암기 상태를, 문제 정답률로 이해도를 매긴다. 직접 고친 과목은 2주 동안 손대지 않는다.

function scoreOf(rate) {
  if (rate >= 0.9) return 5;
  if (rate >= 0.75) return 4;
  if (rate >= 0.6) return 3;
  if (rate >= 0.4) return 2;
  return 1;
}

function autoDiagnose() {
  const t = today();
  const since = addDays(t, -30);
  state.subjects.forEach((s) => {
    if (s.manualUntil && s.manualUntil > t) return;
    const recalls = [];
    state.logs.concat(state.wrongs).filter((x) => x.subject === s.name).forEach((x) => {
      (x.history || []).forEach((h) => { if (h.date >= since) recalls.push(h.ok); });
    });
    if (recalls.length >= 5) s.memory = scoreOf(recalls.filter(Boolean).length / recalls.length);
    const graded = state.sessions.filter((x) => x.subjectId === s.id && x.date >= since && x.wrong != null).length;
    if (graded >= 3 && s.accuracy != null) s.concept = scoreOf(s.accuracy);
  });
}

// ---------- 사진 한 장으로 알아서 정리 ----------
// 배운 곳, 푼 문제, 틀린 문제, 시험 공지, 책 표지·목차 무엇이든 올리면 종류를 알아서 나눠 기록한다.
// Claude 안에서 열면 Claude가 읽고, 그 밖에서는 설정의 "AI 연결" 주소(우리 집 전용 서버)로 보낸다.

const ai = { mockFor: null, sample: null, canImages: false, maxImages: 6, busy: false, report: null, undo: null, error: '', pending: null };

async function initAi() {
  await findSample();
  ai.checked = true;
  renderWhenIdle();
}

async function findSample() {
  if (!window.claude || typeof window.claude.use !== 'function') return;
  const sample = await window.claude.use('sample').catch(() => null);
  if (!sample) return;
  const limits = await sample.limits().catch(() => null);
  ai.sample = sample;
  ai.canImages = !!(limits && limits.images);
  if (ai.canImages) ai.maxImages = limits.images.maxCount;
  renderWhenIdle();
}

function aiReady() {
  return !!ai.sample || !!myKey() || !!(aiUrl() && state.settings.aiCode);
}

// 사진을 읽을 수 있는지 (Claude 화면이 사진을 지원하거나, 우리 집 AI 서버가 있을 때)
function photoAiReady() {
  return (!!ai.sample && ai.canImages) || !!myKey() || !!(aiUrl() && state.settings.aiCode);
}

const AI_ERRORS = {
  not_granted: 'Claude 사용을 허용하지 않아서 사진을 읽지 못했어요.',
  rate_limited: '지금은 요청이 많아요. 잠시 뒤에 다시 올려 주세요.',
  image_rejected: '이 사진은 읽을 수 없어요. 다른 사진으로 올려 주세요.',
  invalid_json: '정리 결과를 읽지 못했어요. 한 번 더 올려 주세요.',
  session_expired: 'Claude에 다시 로그인해 주세요.',
  bad_code: 'AI 연결의 가족 코드가 맞지 않아요. 설정에서 확인해 주세요.',
  network: 'AI에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.',
  bad_key: 'Claude API 키가 맞지 않아요. 설정 → AI 연결에서 다시 넣어 주세요.',
  no_credit: '이 API 키 계정에 잔액이 없어요. platform.claude.com → Billing에서 충전해 주세요.',
  upstream_error: 'AI가 잠깐 답하지 못했어요. 잠시 뒤에 다시 해 주세요.',
};

function photoPrompt(count) {
  const books = state.subjects.map((s) => {
    const names = state.materials.filter((m) => m.subjectId === s.id && !m.archived).map((m) => m.name);
    return `- ${s.name}: ${names.join(', ') || '(없음)'}`;
  }).join('\n');
  return `당신은 고등학교 1학년 학생의 공부를 도와주는 과외 선생님입니다. 학생이 사진 ${count}장을 올렸습니다. 오늘은 ${today()}입니다.
사진마다 무엇인지 판단해서 정리해 주세요. 사진 번호는 1부터 셉니다.

과목 목록: ${state.subjects.map((s) => s.name).join(', ')}
과목별 책:
${books}

사진 종류와 뽑을 내용:
1. "lesson" 교과서·필기·학습지 내용 (오늘 배운 곳)
   {"type":"lesson","photo":번호,"subject":과목,"pages":"p.58~61","endPage":61,"topic":"단원·주제 한 줄","cards":[{"q":"책을 덮고 답할 수 있는 구체적인 복습 질문","a":"1~2문장 답"}]}  (cards 2~3개, 사진 내용만 근거로)
2. "solved" 학생이 풀고 채점한 문제집·학습지 쪽
   {"type":"solved","photo":번호,"subject":과목,"book":"위 책 목록에서 가장 가까운 이름 (없으면 표지에 보이는 이름)","solved":푼 문제 수,"wrong":틀린 문제 수,"last":마지막 문제 번호 숫자}
3. "wrong" 틀린 문제 하나를 크게 찍은 것 (✗ 표시나 고친 답이 있음)
   {"type":"wrong","photo":번호,"subject":과목,"unit":"단원","why":"이 문제에서 놓친 점 한 줄",${DIAG_FIELDS},"steps":["풀이 1단계","2단계","…"],"answer":"정답"}
4. "test" 채점한 시험지·모의고사·학습지 전체 (여러 문제에 ✗ 표시)
   {"type":"test","photo":번호,"subject":과목,"title":"시험 이름 (보이면)","total":전체 문항 수 또는 null,"wrong":[{"no":"문제 번호","unit":"단원","why":"놓친 점 한 줄","concept":"다시 볼 개념 한 줄",${DIAG_FIELDS}}]}
5. "question" 학생이 모르는 문제 (풀이 흔적이 없거나 ? 표시, 풀다 멈춘 문제)
   {"type":"question","photo":번호,"subject":과목,"unit":"단원","concept":"이 문제에 필요한 핵심 개념 한 줄",${DIAG_FIELDS},"steps":["풀이 1단계","2단계","…"],"answer":"정답","tip":"비슷한 문제에서 먼저 확인할 점 한 줄"}
   (풀이는 고등학교 1학년이 따라갈 수 있게 단계마다 한 문장으로, 3~6단계)
   틀린 원인(cause)은 학생의 풀이 흔적을 보고 고릅니다: "개념" 개념·공식을 모름 / "적용" 알지만 이 문제에 어떻게 쓰는지 모름 / "계산" 계산·부호 실수 / "해석" 조건이나 묻는 것을 잘못 읽음.
   흔적이 없으면 "개념"이나 "적용" 중에서 고릅니다. basic은 이 문제를 풀려면 먼저 알아야 하는 더 기초적인 내용입니다. 중학교 내용이 원인이면 "(중3)"처럼 학년을 붙입니다.
   check는 그 기초만 묻는 아주 짧고 쉬운 확인 문제 1~2개입니다 (원인이 "계산"이나 "해석"이면 빈 배열).
6. "exam" 시험 범위·시험 시간표 공지
   {"type":"exam","photo":번호,"exams":[{"subject":과목,"date":"YYYY-MM-DD 또는 null","range":"범위 한 줄","startPage":교과서 시작 쪽 숫자 또는 null,"endPage":교과서 마지막 쪽 숫자 또는 null}]}
7. "book" 책 표지·목차·맨 뒤쪽
   {"type":"book","photo":번호,"subject":과목,"book":"책 이름","unit":"문제" 또는 "쪽","total":전체 문제 수 또는 쪽 수 (모르면 null)}
8. 알 수 없으면 {"type":"other","photo":번호}

과목은 반드시 위 과목 목록의 글자 그대로 씁니다. 숫자를 읽을 수 없으면 null로 둡니다.
JSON 하나로만 답하세요: {"items":[...]}`;
}

const DIAG_FIELDS = '"cause":"개념|적용|계산|해석","basic":"먼저 알아야 하는 기본 한 줄","check":[{"q":"기본 확인 문제","a":"답"}]';
const CAUSES = { 개념: '개념을 몰라서', 적용: '알지만 적용을 못 해서', 계산: '계산 실수', 해석: '문제를 잘못 읽어서' };
const CAUSE_TIPS = {
  개념: '개념을 몰라서 틀린 게 가장 많아요. 문제를 더 풀기보다 아래 기본부터 교과서로 다시 보세요.',
  적용: '개념은 아는데 적용이 막혀요. 예제를 보고 "어떤 조건에서 이 개념을 꺼내는지"를 한 줄로 적어 두세요.',
  계산: '계산 실수가 가장 많아요. 풀이를 한 줄씩 줄 맞춰 쓰고, 끝나면 부호와 숫자만 한 번 더 보세요.',
  해석: '문제를 잘못 읽어서 틀린 게 많아요. 읽을 때 조건과 묻는 것에 밑줄부터 그으세요.',
};

// AI가 준 원인 진단을 저장할 모양으로
function diagOf(x) {
  const cause = CAUSES[x.cause] ? x.cause : '';
  const checks = (Array.isArray(x.check) ? x.check : []).filter((c) => c && c.q).slice(0, 2).map((c) => ({ q: String(c.q), a: String(c.a || '') }));
  return { cause, basic: String(x.basic || ''), checks };
}

// 각자의 Claude API 키. 동기화되지 않게 기록(state)이 아니라 이 기기 저장소에만 둔다
function myKey() {
  try {
    return localStorage.getItem('claudeKey') || '';
  } catch (e) {
    return '';
  }
}

function setMyKey(key) {
  try {
    if (key) localStorage.setItem('claudeKey', key);
    else localStorage.removeItem('claudeKey');
  } catch (e) {
    toast('이 기기에 키를 저장하지 못했어요.');
  }
}

// 내 키로 Claude에 바로 묻는다. SDK는 vendor/anthropic-sdk.mjs (worker의 @anthropic-ai/sdk를 묶은 것)
let anthropicModule = null;
async function askDirect(prompt, images, opts = {}) {
  if (!anthropicModule) anthropicModule = await import('./vendor/anthropic-sdk.mjs');
  const Anthropic = anthropicModule.default;
  const client = new Anthropic({ apiKey: myKey(), dangerouslyAllowBrowser: true });
  const content = images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.media_type, data: img.data } }));
  content.push({ type: 'text', text: prompt });
  let response;
  try {
    response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      output_config: { effort: opts.effort || 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw { code: 'bad_key' };
    if (e instanceof Anthropic.PermissionDeniedError) throw { code: 'bad_key' };
    if (e instanceof Anthropic.RateLimitError) throw { code: 'rate_limited' };
    if (e instanceof Anthropic.BadRequestError && /credit|balance/i.test(e.message)) throw { code: 'no_credit' };
    if (e instanceof Anthropic.APIConnectionError) throw { code: 'network' };
    throw { code: 'upstream_error' };
  }
  if (response.stop_reason === 'refusal') throw { code: 'image_rejected' };
  return response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}

// 설정에 직접 넣은 주소가 먼저, 없으면 firebase-config.js에 넣어 둔 우리 집 서버 주소
function aiUrl() {
  return state.settings.aiUrl || window.AI_URL || '';
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const [head, body] = dataUrl.split(',');
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: head.slice(5).split(';')[0] });
}

// 우리 집 전용 AI 서버(worker/)로 보낸다
// 내 키가 있으면 Claude에 바로, 없으면 가족 서버로. 답에서 JSON만 꺼낸다
async function askEndpoint(prompt, jpegs, opts = {}) {
  const images = await Promise.all(jpegs.map(async (d) => ({ media_type: 'image/jpeg', data: await blobToBase64(dataUrlToBlob(d)) })));
  if (myKey()) return parseJsonText(await askDirect(prompt, images, opts));
  let res;
  try {
    res = await fetch(aiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Family-Code': state.settings.aiCode },
      body: JSON.stringify({ prompt, images }),
    });
  } catch (e) {
    throw { code: 'network' };
  }
  if (res.status === 401) throw { code: 'bad_code' };
  if (!res.ok) throw { code: 'upstream_error' };
  const body = await res.json();
  return parseJsonText(String(body.text || ''));
}

function parseJsonText(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw { code: 'invalid_json' };
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch (e) {
    throw { code: 'invalid_json' };
  }
}

async function runPhotos(files) {
  const list = Array.from(files).slice(0, ai.maxImages);
  if (!list.length) return;
  if (!photoAiReady()) {
    // AI가 없어도 틀린 문제 사진으로는 저장할 수 있게
    ai.pending = await Promise.all(list.map((f) => compressImage(f)));
    render();
    return;
  }
  ai.busy = true;
  ai.error = '';
  ai.report = null;
  render();
  try {
    const jpegs = await Promise.all(list.map((f) => compressImage(f)));
    const prompt = photoPrompt(list.length);
    const data = ai.sample && ai.canImages ? await ai.sample.json(prompt, { images: list }) : await askEndpoint(prompt, jpegs);
    const items = data && Array.isArray(data.items) ? data.items : [];
    ai.undo = JSON.stringify(state);
    ai.report = applyPhotoItems(items, jpegs);
    if (!ai.report.length) {
      ai.undo = null;
      ai.error = '사진에서 정리할 내용을 찾지 못했어요. 글자와 쪽 번호가 잘 보이게 다시 찍어 주세요.';
    } else {
      await save();
    }
  } catch (e) {
    ai.error = AI_ERRORS[e && e.code] || '사진을 정리하지 못했어요. 잠시 뒤에 다시 올려 주세요.';
    if (e && ['not_granted', 'sampling_disabled', 'images_unavailable', 'capability_disabled'].includes(e.code)) ai.sample = null;
  }
  ai.busy = false;
  render();
}

function subjectByName(name) {
  return state.subjects.find((s) => s.name === name);
}

// 책 이름이 조금 달라도 같은 책으로 찾는다 (공백·괄호 무시, 앞부분 일치)
function findBook(subject, name) {
  if (!name) return null;
  const norm = (x) => String(x).replace(/\(.*?\)|\s/g, '').toLowerCase();
  const n = norm(name);
  const mats = state.materials.filter((m) => m.subjectId === subject.id && !m.archived);
  return mats.find((m) => norm(m.name) === n) || mats.find((m) => norm(m.name).includes(n) || n.includes(norm(m.name))) || null;
}

function pageMaterial(subjectId) {
  return state.materials.find((m) => m.subjectId === subjectId && !m.archived && m.unit === '쪽' && ['교과서', '암기'].includes(m.kind));
}

function guessKind(name) {
  if (/교과서|ppt|빈칸|단권화/i.test(name)) return /교과서/.test(name) && !/빈칸|암기/.test(name) ? '교과서' : '암기';
  if (/개념|원리|바이블|정석/.test(name)) return '교과서';
  if (/단어|워드|voca/i.test(name)) return '단어';
  if (/기출|족보/.test(name)) return '기출';
  if (/모의/.test(name)) return '모의고사';
  if (/지문/.test(name)) return '지문';
  return '문제집';
}

const DEFAULT_TOTAL = { 문제: 300, 쪽: 150, 회: 5, Day: 40, 단원: 6, 지문: 20 };
const DEFAULT_SPEED = { 문제집: 3, 오답: 5, 기출: 50, 교과서: 5, 암기: 4, 단어: 20, 모의고사: 80, 지문: 20, 숙제: 1.5 };

function addBook(subject, name, unit, total) {
  const kind = guessKind(name);
  const u = unit || (['교과서', '암기'].includes(kind) ? '쪽' : kind === '기출' || kind === '모의고사' ? '회' : kind === '단어' ? 'Day' : '문제');
  const m = {
    id: uid(), subjectId: subject.id, name, kind, unit: u, mode: 'range',
    total: total || DEFAULT_TOTAL[u] || 100, approxTotal: !total, done: 0, startDone: 0, weekly: 0,
    minPerUnit: DEFAULT_SPEED[kind] || 3, activeBeforeExam: kind === '기출' ? 21 : 0,
    nextRange: '', accuracy: null, archived: false, created: today(),
  };
  state.materials.push(m);
  return m;
}

function applyPhotoItems(items, jpegs) {
  const t = today();
  const lines = [];
  const plan = state.plans[t];
  items.forEach((x) => {
    if (!x || typeof x !== 'object') return;
    const s = subjectByName(x.subject);
    if (x.type === 'lesson' && s) {
      const label = [x.topic, x.pages].filter(Boolean).join(' ');
      const cards = (Array.isArray(x.cards) ? x.cards : []).filter((c) => c && c.q).slice(0, 3);
      (cards.length ? cards : [{ q: '', a: '' }]).forEach((c) => {
        state.logs.push({ id: uid(), created: Date.now(), date: t, subject: s.name, kind: '수업', text: label, q: String(c.q || ''), a: String(c.a || ''), step: 0, due: addDays(t, LOG_INTERVALS[0]), history: [] });
      });
      const m = pageMaterial(s.id);
      const end = Number(x.endPage);
      if (m && end > 0) {
        const from = m.rangeFrom || 1;
        if (end > bookTo(m)) m.total = end - from + 1;
        m.done = Math.max(m.done || 0, Math.min(m.total, end - from + 1));
        m.nextRange = `p.${end + 1}`;
        nextPassIfDone(m);
      }
      s.lastStudied = t;
      lines.push(`${s.name} · ${label || '오늘 배운 곳'} → 복습 카드 ${Math.max(1, cards.length)}장`);
    } else if (x.type === 'solved' && s) {
      const solved = Math.max(0, Math.round(Number(x.solved) || 0));
      if (!solved) return;
      const wrong = x.wrong == null ? null : Math.max(0, Math.min(solved, Math.round(Number(x.wrong) || 0)));
      const m = findBook(s, x.book) || addBook(s, String(x.book || `${s.name} 문제집`), '문제', null);
      const task = plan && plan.tasks.find((k) => k.materialId === m.id && k.status === 'todo');
      if (task) {
        completeTask(task, { amount: solved, minutes: Math.round(solved * m.minPerUnit), wrong, auto: true });
      } else {
        recordSession({ materialId: m.id, subjectId: s.id, amount: solved, minutes: Math.round(solved * m.minPerUnit), wrong, auto: true });
      }
      if (Number(x.last) > 0) {
        const last = Math.round(Number(x.last));
        m.nextRange = `${last + 1}번`;
        // 문제 번호를 알면 진도를 번호에 맞춘다
        if (m.unit === '문제' && last >= (m.rangeFrom || 1)) m.done = Math.min(m.total || last, Math.max(m.done || 0, last - (m.rangeFrom || 1) + 1));
        nextPassIfDone(m);
      }
      lines.push(`${s.name} · ${m.name} ${solved}문제${wrong != null ? ` (틀림 ${wrong})` : ''} → 진도에 반영`);
    } else if ((x.type === 'wrong' || x.type === 'question') && s) {
      const img = jpegs[(Number(x.photo) || 1) - 1] || '';
      const steps = (Array.isArray(x.steps) ? x.steps : []).map(String).filter(Boolean).slice(0, 8);
      const isQ = x.type === 'question';
      state.wrongs.push({
        id: uid(), date: t, subject: s.name, unit: String(x.unit || ''), trap: '', kind: isQ ? 'question' : 'wrong',
        note: String((isQ ? x.concept : x.why) || ''), tip: String(x.tip || ''), steps, answer: String(x.answer || ''),
        ...diagOf(x), img, step: 0, due: addDays(t, WRONG_INTERVALS[0]), history: [],
      });
      lines.push({
        text: isQ ? `${s.name}${x.unit ? ` · ${x.unit}` : ''} 모르는 문제 → 풀이를 보고, 2일 뒤 혼자 다시 풀기` : `${s.name} · 틀린 문제 → 2일 뒤 다시 풀기로 저장`,
        concept: String((isQ ? x.concept : x.why) || ''), steps, answer: String(x.answer || ''), tip: String(x.tip || ''),
        diag: diagOf(x),
      });
    } else if (x.type === 'test' && s) {
      const img = jpegs[(Number(x.photo) || 1) - 1] || '';
      const wrongs = (Array.isArray(x.wrong) ? x.wrong : []).filter((w) => w && (w.no || w.why)).slice(0, 30);
      wrongs.forEach((w) => {
        state.wrongs.push({
          id: uid(), date: t, subject: s.name, unit: String(w.unit || ''), trap: '', kind: 'test', problemNo: String(w.no || ''),
          note: `${w.no ? `${w.no}번 · ` : ''}${w.why || ''}`, concept: String(w.concept || ''), ...diagOf(w), img,
          step: 0, due: addDays(t, WRONG_INTERVALS[0]), history: [],
        });
      });
      // 다시 볼 개념은 복습 카드로도 만든다
      wrongs.filter((w) => w.concept).slice(0, 5).forEach((w) => {
        state.logs.push({ id: uid(), created: Date.now(), date: t, subject: s.name, kind: '시험', text: `${x.title || '시험지'} ${w.no ? `${w.no}번` : ''}`.trim(), q: `${w.unit ? `[${w.unit}] ` : ''}${w.concept}`, a: String(w.why || ''), step: 0, due: addDays(t, 1), history: [] });
      });
      // 정답률에만 반영한다 (틀린 문제는 위에서 하나씩 저장했으니 '쌓인 오답' 수는 늘리지 않음)
      const total = Number(x.total) || null;
      if (total && wrongs.length <= total) {
        const acc = (total - wrongs.length) / total;
        s.accuracy = s.accuracy == null ? acc : Math.round((0.7 * s.accuracy + 0.3 * acc) * 100) / 100;
      }
      lines.push({
        text: `${s.name}${x.title ? ` ${x.title}` : ' 시험지'} · 틀린 문제 ${wrongs.length}개${wrongs.length ? ` (${wrongs.map((w) => w.no).filter(Boolean).join(', ')}번)` : ''} → 다시 풀 목록에 저장`,
        list: wrongs.map((w) => {
          const d = diagOf(w);
          return `${w.no ? `${w.no}번` : ''}${w.unit ? ` [${w.unit}]` : ''} ${d.cause ? `${CAUSES[d.cause]} · ` : ''}${w.why || ''}${d.basic ? ` → 부족한 기본: ${d.basic}` : w.concept ? ` → 다시 볼 개념: ${w.concept}` : ''}`.trim();
        }),
      });
    } else if (x.type === 'exam') {
      const exams = Array.isArray(x.exams) ? x.exams : [];
      const dates = [];
      exams.forEach((e) => {
        const es = subjectByName(e && e.subject);
        if (!es) return;
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(e.date))) {
          es.examDate = e.date;
          es.dateGuess = false;
          dates.push(e.date);
        }
        if (e.range) {
          es.examRange = String(e.range);
          es.rangeGuess = false;
        }
        const m = pageMaterial(es.id);
        if (m && Number(e.endPage) > 0) {
          m.rangeGuess = false;
          const from = Number(e.startPage) > 0 ? Number(e.startPage) : (m.approxTotal ? 1 : m.rangeFrom || 1);
          m.rangeFrom = from;
          m.total = Math.max(1, Number(e.endPage) - from + 1);
          m.approxTotal = false;
        }
        lines.push(`시험 · ${es.name}${es.examDate ? ` ${prettyDate(es.examDate)}` : ''}${e.range ? ` · ${e.range}` : ''}`);
      });
      if (dates.length) state.settings.examDate = dates.sort()[0];
    } else if (x.type === 'book' && s && x.book) {
      const total = Number(x.total) > 0 ? Math.round(Number(x.total)) : null;
      let m = findBook(s, x.book);
      if (m) {
        if (total) {
          m.total = total;
          m.approxTotal = false;
        }
      } else {
        m = addBook(s, String(x.book), x.unit === '쪽' ? '쪽' : x.unit === '문제' ? '문제' : null, total);
      }
      lines.push(`${s.name} · ${m.name}${total ? ` 전체 ${total}${m.unit}` : ''} → 내 책에 반영`);
    }
  });
  if (lines.length) refreshUntouchedPlan();
  return lines;
}

function stepsHtml(o, open) {
  if (!o.steps || !o.steps.length) return '';
  return `
    <details class="solution"${open ? ' open' : ''}>
      <summary>풀이 보기</summary>
      ${o.concept ? `<p class="sol-concept"><strong>핵심 개념</strong> ${esc(o.concept)}</p>` : ''}
      <ol class="sol-steps">${o.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
      ${o.answer ? `<p class="sol-answer"><strong>답</strong> ${esc(o.answer)}</p>` : ''}
      ${o.tip ? `<p class="meta">다음에 먼저 확인할 것: ${esc(o.tip)}</p>` : ''}
    </details>`;
}

// 왜 틀렸는지: 원인 · 부족한 기본 · 기본 확인 문제
function diagHtml(d, openChecks) {
  if (!d || (!d.cause && !d.basic)) return '';
  return `
    <div class="diag">
      ${d.cause ? `<span class="cause c-${esc(d.cause)}">${esc(CAUSES[d.cause])}</span>` : ''}
      ${d.basic ? `<div class="diag-basic"><strong>부족한 기본</strong> ${esc(d.basic)}</div>` : ''}
      ${d.checks && d.checks.length ? `
        <div class="diag-checks"><div class="meta">먼저 기본 확인</div>
          <ol>${d.checks.map((c) => `<li>${esc(c.q)}${c.a ? ` <details${openChecks ? ' open' : ''}><summary class="meta">답</summary>${esc(c.a)}</details>` : ''}</li>`).join('')}</ol>
        </div>` : ''}
    </div>`;
}

function reportItem(l) {
  if (typeof l === 'string') return `<li>${esc(l)}</li>`;
  return `<li>${esc(l.text)}${l.list && l.list.length ? `<ul class="report-sub">${l.list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${diagHtml(l.diag, false)}${stepsHtml(l, true)}</li>`;
}

// 어느 화면에서나 같은 사진 버튼
function photoCard(compact) {
  if (ai.busy) return '<section class="card photo-card"><p class="ai-busy">사진을 읽고 정리하는 중이에요… (30초쯤 걸려요)</p></section>';
  if (ai.report) {
    return `
      <section class="card photo-card done">
        <h2>이렇게 정리했어요</h2>
        <ul class="report">${ai.report.map(reportItem).join('')}</ul>
        <div class="recall-buttons">
          <button class="btn big primary" data-action="ai-ok">좋아요</button>
          <button class="btn big" data-action="ai-undo">되돌리기</button>
        </div>
      </section>`;
  }
  if (ai.pending) {
    return `
      <section class="card photo-card done">
        <h2>사진 ${ai.pending.length}장을 받았어요</h2>
        <p class="sub">이 화면에는 사진을 읽는 AI가 연결되어 있지 않아서 자동으로 정리하지는 못해요. 틀린 문제 사진이면 과목을 골라 저장해 두세요. 2·7·14·30일 뒤에 다시 나와요.</p>
        <div class="chips">${state.subjects.map((x) => `<button class="chip-btn" data-action="photo-as-wrong" data-id="${x.id}">${esc(x.name)} 틀린 문제로 저장</button>`).join('')}</div>
        <div style="margin-top:10px"><button class="linklike small" data-action="photo-cancel">저장하지 않기</button></div>
      </section>`;
  }
  // 평소에는 화면 오른쪽 아래 카메라 버튼만 보인다
  if (ai.error) return `<section class="card photo-card"><p class="warn-text" style="margin:0">${esc(ai.error)}</p></section>`;
  if (!compact && !photoAiReady() && !ui.photoTipSeen) {
    return '<p class="sub photo-tip">오른쪽 아래 카메라로 틀린 문제를 찍어 두면 다시 풀 날에 나와요. AI를 연결하면(설정) 배운 곳·채점한 쪽·시험 공지도 알아서 정리돼요.</p>';
  }
  return '';
}

// ---------- 공부 시간: 학원 가는 요일과 약한 과목 ----------

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const ACADEMY_CHOICES = [[30, '30분'], [60, '1시간'], [90, '1시간 30분'], [120, '2시간'], [180, '3시간']];

// 요일별 시간의 바탕: 학원 가는 날 / 학원 없는 평일 / 주말
function schedule() {
  const st = state.settings;
  const wd = st.weekdayMinutes;
  return {
    days: st.academyDays || [],
    academy: st.academyMinutes != null ? st.academyMinutes : Math.max(60, (wd[1] || 180) - 60),
    free: st.freeMinutes != null ? st.freeMinutes : wd[1],
    weekend: st.weekendMinutes != null ? st.weekendMinutes : wd[0],
  };
}

function scheduleFields() {
  const sc = schedule();
  const order = [1, 2, 3, 4, 5, 6, 0];
  return `
    <label>학원 가는 요일</label>
    <div class="chips">${order.map((d) => `<label class="chip"><input type="checkbox" name="academy" value="${d}"${sc.days.includes(d) ? ' checked' : ''}><span>${DAY_NAMES[d]}</span></label>`).join('')}</div>
    <label>학원 가는 날</label>${timeChooser('academyMin', ACADEMY_CHOICES, sc.academy)}
    <label>학원 없는 평일</label>${timeChooser('weekday', WEEKDAY_CHOICES, sc.free)}
    <label>주말</label>${timeChooser('weekend', WEEKEND_CHOICES, sc.weekend)}
    <p class="meta">학교·학원 끝나고 혼자 공부할 수 있는 시간이에요. 학원 숙제 시간도 여기에 들어가요.</p>`;
}

function weakFields() {
  return `
    <label>약한 과목 (시간을 더 줘요)</label>
    <div class="chips">${state.subjects.map((x) => `<label class="chip"><input type="checkbox" name="weak" value="${x.id}"${x.weak ? ' checked' : ''}><span>${esc(x.name)}</span></label>`).join('')}</div>
    <p class="meta">모든 과목이 시험 전에 끝나게 나누되, 고른 과목은 1.5배 시간을 줘요.</p>`;
}

// 폼에서 읽어 요일별 시간을 만든다
function readSchedule(f) {
  const st = state.settings;
  st.academyDays = f.getAll('academy').map(Number);
  st.academyMinutes = readTime(f, 'academyMin', schedule().academy);
  st.freeMinutes = readTime(f, 'weekday', 180);
  st.weekendMinutes = readTime(f, 'weekend', 360);
  st.weekdayMinutes = DAY_NAMES.map((_, d) => (st.academyDays.includes(d) ? st.academyMinutes : d === 0 || d === 6 ? st.weekendMinutes : st.freeMinutes));
  const weak = new Set(f.getAll('weak'));
  state.subjects.forEach((x) => { x.weak = weak.has(x.id); });
}

// 시험까지 해야 할 양과 쓸 수 있는 시간
function feasibilityCard() {
  const fz = feasibility(state, today());
  if (!fz || !fz.need) return '';
  const h = (m) => `${Math.round(m / 60)}시간`;
  const pctDone = Math.min(100, Math.round(fz.ratio * 100));
  const enough = fz.ratio >= 1;
  return `
    <section class="card feas-card">
      <h2>시간 계산</h2>
      <div class="feas-bar"><div style="width:${pctDone}%"></div></div>
      <p class="sub" style="margin:6px 0 0">시험까지 해야 할 양 <strong>${h(fz.need)}</strong> · 쓸 수 있는 시간 <strong>${h(fz.available)}</strong></p>
      ${enough
    ? '<p class="good-text" style="margin:6px 0 0">시간이 충분해요. 남는 시간은 2회독과 심화 문제로 써요.</p>'
    : `<p class="warn-text" style="margin:6px 0 0">지금 시간으로는 약 ${pctDone}%만 할 수 있어요.${fz.core > fz.available ? ' 꼭 할 것만 해도 시간이 모자라요. 공부 시간을 늘리거나, 학원 숙제·책 양을 줄일 수 있는지 봐 주세요.' : ''} 그래서 이 순서로 지켜요:</p>
       <ol class="feas-order">
         <li>학원 숙제, 교과서 1회독, 기출 (${h(fz.core)})</li>
         <li>기본 문제집 (쎈·기출픽 등)</li>
         <li>심화 문제집과 2회독은 시간이 남을 때</li>
       </ol>
       <p class="meta">시간을 늘리거나 안 쓰는 책을 빼면 더 할 수 있어요. <button class="linklike small" data-action="go-tab" data-id="settings">공부 시간 바꾸기</button></p>`}
    </section>`;
}

// ---------- 처음 한 번: 버튼만 눌러서 끝내기 ----------

const PROGRESS_CHOICES = [[0, '아직 안 함'], [0.2, '조금 했어요'], [0.5, '절반쯤'], [0.85, '거의 다']];
const WEEKDAY_CHOICES = [[60, '1시간'], [120, '2시간'], [180, '3시간'], [240, '4시간'], [300, '5시간']];
const WEEKEND_CHOICES = [[120, '2시간'], [240, '4시간'], [360, '6시간'], [480, '8시간'], [600, '10시간']];

// 단추로 고르거나, 단추에 없는 시간은 직접 쓴다 (시간 단위)
function timeChooser(name, choices, minutes) {
  const exact = choices.some(([v]) => v === minutes);
  return `${chips(name, choices, exact ? minutes : null)}
    <label class="custom-time">직접 <input type="number" name="${name}-custom" min="0" max="16" step="0.5" value="${exact || !minutes ? '' : minutes / 60}" placeholder="예: 11"> 시간</label>`;
}

function readTime(f, name, fallback) {
  const custom = f.get(`${name}-custom`);
  if (custom !== null && custom !== '') return Math.round(Math.max(0, Math.min(16, num(custom))) * 60);
  const v = f.get(name);
  return v === null ? fallback : num(v, fallback);
}

function chips(name, choices, selected) {
  return `<div class="chips">${choices.map(([v, label]) => `
    <label class="chip"><input type="radio" name="${name}" value="${v}"${String(v) === String(selected) ? ' checked' : ''}><span>${esc(label)}</span></label>`).join('')}</div>`;
}

function nearest(choices, value) {
  return choices.reduce((best, [v]) => (Math.abs(v - value) < Math.abs(best - value) ? v : best), choices[0][0]);
}

function renderSetup() {
  const groups = state.subjects.map((s) => {
    const mats = state.materials.filter((m) => m.subjectId === s.id);
    const books = mats.map((m) => {
      const ratio = m.mode === 'weekly' || !m.total ? 0 : (m.done || 0) / m.total;
      return `
        <div class="setup-book">
          <label class="book-toggle"><input type="checkbox" name="use-${m.id}"${m.archived ? '' : ' checked'}><span>${esc(m.name)}</span></label>
          ${m.mode === 'weekly'
    ? `<span class="meta">매주 ${m.weekly}${esc(m.unit)}</span>`
    : chips(`prog-${m.id}`, PROGRESS_CHOICES, nearest(PROGRESS_CHOICES, ratio))}
        </div>`;
    }).join('');
    // 과목마다 접어 두고, 바꿀 게 있을 때만 연다
    const names = mats.filter((m) => !m.archived).map((m) => m.name.replace(/\s*\(.*?\)/g, ''));
    return `
      <details class="setup-subject">
        <summary><strong>${esc(s.name)}</strong><span class="meta">${esc(names.join(' · '))}</span></summary>
        ${books}
        <input class="add-book" name="add-${s.id}" placeholder="+ 다른 책 이름 (있으면)">
      </details>`;
  }).join('');
  return `
    <section class="card setup">
      <h2>${state.setupDone ? '시간과 책 고르기' : '처음 한 번만 골라 주세요'}</h2>
      <p class="sub">고르고 저장하면 오늘 할 공부가 바로 다시 짜여요.</p>
      <form data-form="setup">
        <fieldset class="setup-group">
          <legend>1. 다음 시험 첫날</legend>
          <input type="date" name="examDate" value="${esc(state.settings.examDate)}" aria-label="다음 시험 첫날">
          <p class="meta">모르면 비워 두세요. 과목별 날짜와 범위는 나중에 계획표에서 넣어요.</p>
        </fieldset>
        <fieldset class="setup-group">
          <legend>2. 공부할 수 있는 시간</legend>
          ${scheduleFields()}
          ${weakFields()}
        </fieldset>
        <fieldset class="setup-group">
          <legend>3. 쓰는 책</legend>
          <p class="meta">기본 책이 들어 있어요. 다르면 과목을 눌러 바꾸고, 이미 푼 책은 어디까지 했는지 골라 주세요.</p>
          ${groups}
        </fieldset>
        <button class="btn big primary wide" type="submit">계획 만들기</button>
      </form>
      <button class="linklike small setup-login" data-action="go-tab" data-id="settings">아이패드에서 이미 쓰고 있어요 → 로그인해서 불러오기</button>
    </section>`;
}

// ---------- 오늘 ----------

function renderToday() {
  if (!state.setupDone || ui.setup) return renderSetup();
  const t = today();
  const plan = state.plans[t];
  const planned = plan.tasks.reduce((a, x) => a + x.minutes, 0);
  const doneCount = plan.tasks.filter((x) => x.status !== 'todo').length;
  const todo = plan.tasks.filter((x) => x.status === 'todo');
  const rate = plan.tasks.length ? Math.round((doneCount / plan.tasks.length) * 100) : 0;
  const firstTodo = todo[0];

  return `
    ${welcomeCard()}
    ${glanceCard()}
    ${photoCard(true)}
    ${recallLine(plan)}

    <section class="card plan-card">
      <div class="plan-top">
        <h2>오늘 할 공부</h2>
        <span class="meta">${doneCount}/${plan.tasks.length} · 약 ${hm(planned)}</span>
      </div>
      <div class="progress"><div style="width:${rate}%"></div></div>
      <p class="sub">▶ 시작을 누르면 시간과 진도가 기록돼요. 못 한 건 저녁 체크인에서 알려 주세요.</p>
      <ol class="todo">${plan.tasks.map((x, i) => taskRow(x, i, x === firstTodo)).join('') || '<li class="empty">오늘 배정할 공부가 없어요.</li>'}</ol>
    </section>

    ${checkinCard(plan)}`;
}

// ---------- 계획: 과외 선생님이 짜 준 이번 시험 계획 ----------

function phasesFor(examDate) {
  const t = today();
  const left = diffDays(t, examDate);
  const at = (n) => addDays(examDate, -n);
  const phases = [
    { name: '1단계 · 진도 끝내기', from: t, to: at(22), desc: '교과서 개념을 끝내고, 문제집을 한 번 다 풀어요. 틀린 문제는 사진으로 올려 두세요.' },
    { name: '2단계 · 기출과 약점', from: at(21), to: at(FINAL_DAYS + 1), desc: '우리 학교 기출(족보닷컴 등)을 풀고, 자주 틀리는 유형만 다시 봐요. 영어는 시험 범위 지문 전체를 분석해요.' },
    { name: '3단계 · 마무리', from: at(FINAL_DAYS), to: at(1), desc: '틀린 문제·별표 문제만 2회독 → 범위 전체 훑기 → 전날 실수 목록과 핵심 카드. 새 진도는 조금만 해요.' },
  ];
  return phases.filter((p) => p.to >= p.from || p === phases[phases.length - 1]).map((p) => ({
    ...p,
    now: t >= p.from && t <= p.to,
    past: t > p.to,
    from: p.from < t ? t : p.from,
  })).filter((p) => !p.past || left < 0);
}

// 과목별 선생님 한마디: 기록에서 보이는 가장 중요한 한 가지
function teacherNote(s) {
  const t = today();
  const mats = state.materials.filter((m) => m.subjectId === s.id && !m.archived);
  if (s.accuracy != null && s.accuracy < 0.7) return `정답률이 ${pct(s.accuracy)}예요. 새 문제를 늘리기보다 틀린 문제를 다시 푸는 게 먼저예요.`;
  if ((s.wrongPending || 0) >= 15) return `다시 볼 틀린 문제가 ${s.wrongPending}개 쌓였어요. 이번 주는 오답부터 줄여요.`;
  const problemBooks = mats.filter((m) => ['문제집', '숙제'].includes(m.kind) && m.mode === 'range');
  if (problemBooks.length && problemBooks.every((m) => remaining(state, m, t) === 0)) return '문제집을 다 풀었어요. 이제 틀린 유형과 기출 위주로 바꿔요.';
  const since = s.lastStudied ? diffDays(s.lastStudied, t) : null;
  if (since != null && since >= 5) return `${since}일째 안 봤어요. 이번 주에 꼭 한 번은 봐요.`;
  return guideFor(s.name) || '';
}

// ---------- 한눈에 보는 시험 계획: 시험까지 어떻게 갈지 한 장으로 ----------

const ROLE_SHORT = { concept: '개념', basic: '문제', advanced: '심화', past: '기출' };

// 겹치는 기간은 줄을 나눠서 그린다
function laneSegments(segs) {
  const lanes = [];
  segs.forEach((g) => {
    let lane = lanes.find((l) => l[l.length - 1].to < g.from);
    if (!lane) {
      lane = [];
      lanes.push(lane);
    }
    lane.push(g);
  });
  return lanes;
}

function bigPictureCard() {
  const t = today();
  const dates = state.subjects.map((s) => examDateFor(state, s)).filter((d) => d && d > t).sort();
  if (!dates.length) return '';
  const end = dates[dates.length - 1];
  const span = diffDays(t, end) + 1;
  const first = dates[0];
  // 마무리 기간은 며칠뿐이라 그대로 그리면 휴대폰에서 글자가 잘린다. 그 뒤쪽은 최소 32% 너비로 넓혀 그린다
  const cut = Math.max(0, diffDays(t, addDays(first, -FINAL_DAYS)));
  const head = cut ? Math.min((cut / span) * 100, 68) : 0;
  const x = (d) => {
    const n = Math.max(0, Math.min(span, diffDays(t, d)));
    return n <= cut ? (cut ? (n / cut) * head : 0) : head + ((n - cut) / (span - cut)) * (100 - head);
  };
  const w = (a, b) => Math.max(1.5, x(addDays(b, 1)) - x(a));
  const phases = phasesFor(first);
  const shares = subjectShares(state, t);
  const fz = feasibility(state, t);
  const h = (m) => `${Math.round(m / 60)}시간`;

  // 위쪽 단계 띠 (첫 시험 기준) + 날짜 눈금
  // 마무리는 마지막 시험날까지 이어진다
  const strip = phases.map((p, i) => `<div class="bp-phase p${i}${p.now ? ' now' : ''}" style="left:${x(p.from)}%;width:${w(p.from, i === phases.length - 1 || p.to > end ? end : p.to)}%"><span>${esc(p.name.replace(/^\d단계 · /, ''))}</span></div>`).join('');
  // 날짜 눈금: 오늘, 매주, 첫 시험날. 너무 붙는 것은 뺀다
  const marks = [[t, '오늘']];
  for (let d = addDays(t, 7); d < first; d = addDays(d, 7)) marks.push([d, prettyDate(d).replace(/\(.\)/, '')]);
  marks.push([first, `시험 ${prettyDate(first).replace(/\(.\)/, '')}`]);
  const ticks = [];
  let prev = -100;
  marks.forEach(([d, label], k) => {
    const at = x(d);
    const isLast = k === marks.length - 1;
    if (at - prev < 18 && !isLast) return;
    if (isLast && at - prev < 22 && ticks.length > 1) ticks.pop();
    ticks.push(`<span class="bp-tick${at > 85 ? ' last' : ''}" style="left:${at}%">${label}</span>`);
    prev = at;
  });

  const rows = state.subjects.map((s) => {
    const exam = examDateFor(state, s);
    if (!exam || exam <= t) return '';
    const segs = syllabusRows(s)
      .filter((r) => r.status !== 'done' && r.m.mode !== 'weekly' && ROLE_SHORT[r.role])
      .map((r) => ({ from: r.start < t ? t : r.start, to: r.w.end > exam ? exam : r.w.end, role: r.role, name: r.m.name.replace(/\s*\(.*?\)/g, '') }))
      .filter((g) => g.to >= g.from)
      .sort((a, b) => a.from.localeCompare(b.from));
    const lanes = laneSegments(segs);
    const fin = addDays(exam, -FINAL_DAYS);
    const bars = lanes.map((lane) => `<div class="bp-lane">${lane.map((g) => `<div class="bp-seg r-${g.role}" style="left:${x(g.from)}%;width:${w(g.from, g.to)}%" title="${esc(g.name)} ${prettyDate(g.from)}~${prettyDate(g.to)}"><span>${esc(g.name)}</span></div>`).join('')}</div>`).join('');
    return `
      <button class="bp-row" data-action="bp-subject" data-id="${s.id}">
        <span class="bp-name">${esc(s.name)}${s.weak ? '<i>약</i>' : ''}<small>${Math.round((shares[s.id] || 0) * 100)}%</small></span>
        <span class="bp-track">
          ${fin > t ? `<span class="bp-final" style="left:${x(fin)}%;width:${w(fin, exam)}%"></span>` : ''}
          ${bars || '<span class="meta bp-empty">책이 없어요</span>'}
          <span class="bp-exam" style="left:${x(exam)}%" title="${esc(s.name)} 시험 ${prettyDate(exam)}"></span>
        </span>
      </button>`;
  }).join('');

  const now = phases.find((p) => p.now);
  return `
    <section class="card bp-card">
      <h2>한눈에 보는 시험 계획</h2>
      <p class="bp-lead">시험까지 <strong>${diffDays(t, first)}일</strong>${fz ? ` · 해야 할 양 <strong>${h(fz.need)}</strong> / 쓸 수 있는 시간 <strong>${h(fz.available)}</strong>` : ''}</p>
      ${fz && fz.ratio < 1 ? `<p class="warn-text bp-warn">시간이 ${Math.round(fz.ratio * 100)}%만 돼요. 학원 숙제 · 교과서 · 기출을 먼저 지키고, 심화와 2회독은 남는 시간에 해요.</p>` : ''}
      <div class="bp-chart">
        <div class="bp-head"><span class="bp-name"></span><span class="bp-track bp-phases">${strip}</span></div>
        ${rows}
        <div class="bp-head bp-axis"><span class="bp-name"></span><span class="bp-track">${ticks.join('')}</span></div>
      </div>
      <div class="bp-legend">
        <span><i class="r-concept"></i>개념</span><span><i class="r-basic"></i>문제</span><span><i class="r-advanced"></i>심화</span><span><i class="r-past"></i>기출</span><span><i class="bp-final-key"></i>마무리</span><span><i class="bp-exam-key"></i>시험</span>
      </div>
      <ol class="bp-steps">
        ${phases.map((p) => `<li class="${p.now ? 'now' : ''}"><strong>${esc(p.name)}</strong> <span class="meta">${prettyDate(p.from)} ~ ${prettyDate(p.to)}</span><div>${esc(p.desc)}</div></li>`).join('')}
      </ol>
      <p class="meta">${now ? `지금은 <strong>${esc(now.name)}</strong>이에요. ` : ''}과목 % 는 시험까지 그 과목에 쓰는 시간 비율이에요 (약한 과목은 더 많이). 과목을 누르면 아래에서 책별 계획을 볼 수 있어요.</p>
    </section>`;
}

// ---------- 계획표: 과외 선생님이 처음에 주는 공부 계획표 ----------
// 시험 날짜 → 과목별 책 → 책마다 범위 · 순서 · 기간 · 하루 분량 · 방법

function bookTo(m) {
  return (m.rangeFrom || 1) + (m.total || 0) - 1;
}

function rangeText(m) {
  const from = m.rangeFrom || 1;
  if (m.mode === 'weekly') return `매주 ${m.weekly}${m.unit}`;
  if (m.unit === '쪽') return `p.${from}~${bookTo(m)}`;
  if (m.unit === '문제') return `${from}~${bookTo(m)}번`;
  if (m.unit === 'Day') return `Day ${from}~${bookTo(m)}`;
  return `${m.total}${m.unit}`;
}

function posText(m) {
  if (m.mode === 'weekly') return '';
  if (!m.done) return '시작 전';
  const at = (m.rangeFrom || 1) + m.done - 1;
  if (m.unit === '쪽') return `p.${at}까지`;
  if (m.unit === '문제') return `${at}번까지`;
  if (m.unit === 'Day') return `Day ${at}까지`;
  return `${m.done}${m.unit} 함`;
}

function amountText(n, m) {
  if (m.unit === '쪽') return `${n}쪽`;
  if (m.unit === '문제') return `${n}문제`;
  return `${n}${m.unit}`;
}

const PASS_LABEL = ['', '1회독', '2회독', '3회독'];
const ROLE_ORDER = { concept: 0, basic: 1, advanced: 2, past: 3, review: 4, weekly: 5 };

function syllabusRows(s) {
  const t = today();
  const rows = [];
  state.materials.filter((m) => m.subjectId === s.id && !m.archived && !m.goalId).forEach((m) => {
    const role = roleOf(m);
    const wins = bookWindows(state, m, s, t);
    const cur = m.pass || 1;
    wins.forEach((w) => {
      let status;
      if (w.pass < cur) status = 'done';
      else if (w.pass === cur) status = remaining(state, m, t) === 0 && m.mode !== 'weekly' ? 'done' : t >= currentWindow(state, m, s, t).start ? 'now' : 'next';
      else status = 'next';
      let perDay = '';
      if (m.kind === '오답') perDay = `틀린 문제가 생기면 여기서 다시 풀기${s.wrongPending ? ` · 지금 ${s.wrongPending}문제` : ''}`;
      else if (m.mode === 'weekly') perDay = `매주 ${m.weekly}${m.unit}`;
      else if (status === 'now') perDay = `하루 ${amountText(Math.ceil((remaining(state, m, t) || 0) / deadlineDays(state, m, s, t)), m)}`;
      else if (status === 'next') {
        const left = w.pass === cur ? remaining(state, m, t) || 0 : m.total || 0;
        perDay = `하루 ${amountText(Math.ceil(left / Math.max(1, diffDays(w.start, w.end) + 1)), m)}`;
      }
      rows.push({ m, w, role, status, perDay, start: status === 'now' ? currentWindow(state, m, s, t).start : w.start });
    });
  });
  rows.sort((a, b) => a.start.localeCompare(b.start) || ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);
  return rows;
}

function syllabusRow(r, i) {
  const { m, w, role, status, perDay } = r;
  const open = ui.openBook === m.id && status !== 'done' && w.pass === (m.pass || 1);
  const passText = role === 'concept' && m.mode !== 'weekly' ? ` ${PASS_LABEL[w.pass] || ''}` : '';
  const ratio = m.total ? Math.min(1, (m.done || 0) / m.total) : 0;
  const statusText = { done: '끝', now: '지금', next: '예정' }[status];
  return `
    <li class="syl ${status}${open ? ' open' : ''}">
      <span class="syl-num">${i + 1}</span>
      <div class="syl-body">
        <button class="syl-head" data-action="book-open" data-id="${m.id}">
          <span class="syl-title">${esc(m.name)}${passText} <span class="syl-role">${esc(ROLE_LABEL[role])}</span></span>
          <span class="syl-status s-${status}">${statusText}</span>
        </button>
        <div class="syl-range">${esc(rangeText(m))}${status === 'now' && posText(m) ? ` · 지금 ${esc(posText(m))}` : ''}${m.approxTotal ? ' · <span class="warn-text">범위 정하기</span>' : ''}</div>
        <div class="syl-when">${m.mode === 'weekly' ? '시험 전까지' : `${prettyDate(r.start)} ~ ${prettyDate(w.end)}`}${perDay ? ` · <strong>${esc(perDay)}</strong>` : ''}</div>
        ${status === 'now' && m.mode !== 'weekly' ? `<div class="progress thin"><div style="width:${ratio * 100}%"></div></div>` : ''}
        ${open ? bookEditor(m) : ''}
      </div>
    </li>`;
}

// 계획표 맨 끝: 시험 4일 전~전날 마무리 기간
function finalRow(exam, n) {
  const t = today();
  if (!exam || exam < t) return '';
  const start = addDays(exam, -FINAL_DAYS);
  const end = addDays(exam, -1);
  const status = t > end ? 'done' : t >= start ? 'now' : 'next';
  const days = [FINAL_DAYS, 3, 2, 1].map((left) => {
    const d = addDays(exam, -left);
    return `<li class="${d === t ? 'today' : ''}"><span class="meta">D-${left}</span> ${esc(finalStep(left).title)}</li>`;
  });
  return `
    <li class="syl ${status} syl-final">
      <span class="syl-num">${n + 1}</span>
      <div class="syl-body">
        <div class="syl-head static">
          <span class="syl-title">마무리 <span class="syl-role">새 진도 대신 정리</span></span>
          <span class="syl-status s-${status}">${{ done: '끝', now: '지금', next: '예정' }[status]}</span>
        </div>
        <div class="syl-when">${prettyDate(start)} ~ ${prettyDate(end)} · 하루 한 번</div>
        <ol class="final-days">${days.join('')}</ol>
      </div>
    </li>`;
}

function bookEditor(m) {
  const unitWord = m.unit === '쪽' ? '쪽' : m.unit === '문제' ? '번' : m.unit;
  const at = m.done ? (m.rangeFrom || 1) + m.done - 1 : '';
  return `
    <form class="book-edit" data-form="book-edit" data-id="${m.id}">
      ${m.mode === 'weekly' ? `
      <label>매주 <input type="number" name="weekly" min="0" value="${m.weekly}"> ${esc(m.unit)}</label>` : `
      <div class="edit-line"><span>범위</span><input type="number" name="from" min="0" value="${m.rangeFrom || 1}"><span>~</span><input type="number" name="to" min="1" value="${bookTo(m)}"><span>${esc(unitWord)}</span></div>
      <div class="edit-line"><span>지금</span><input type="number" name="at" min="0" value="${at}" placeholder="안 함"><span>${esc(unitWord)}까지 했어요</span></div>`}
      <div class="edit-line"><span>이 책은</span>${chips(`role-${m.id}`, ROLES.filter((r) => r !== 'weekly').map((r) => [r, ROLE_LABEL[r]]), roleOf(m))}</div>
      <div class="edit-actions">
        <button class="btn primary" type="submit">저장</button>
        <button class="linklike small" type="button" data-action="book-remove" data-id="${m.id}">이 책은 안 써요</button>
      </div>
    </form>`;
}

// ---------- 시험 범위 넣기: 사진 · 붙여넣기 · 직접, 어느 쪽이든 한 곳에 저장 ----------

const SUBJECT_ALIASES = [
  ['통합사회', ['통합사회', '통사']],
  ['통합과학', ['통합과학', '통과']],
  ['한국사', ['한국사', '역사']],
  ['국어', ['국어']],
  ['수학', ['수학', '공통수학']],
  ['영어', ['영어']],
  ['정보', ['정보']],
  ['통합사회', ['사회']],
  ['통합과학', ['과학']],
];

// 과목 이름이 나오는 자리를 찾아, 다음 과목 이름 전까지를 그 과목의 범위 글로 본다
function findSubjectMentions(text) {
  const names = state.subjects.map((s) => s.name);
  const hits = [];
  SUBJECT_ALIASES.forEach(([name, words]) => {
    if (!names.includes(name)) return;
    words.forEach((w) => {
      let i = text.indexOf(w);
      while (i >= 0) {
        const covered = hits.some((h) => i >= h.at && i < h.at + h.len);
        if (!covered) hits.push({ name, at: i, len: w.length });
        i = text.indexOf(w, i + w.length);
      }
    });
  });
  // 다른 과목 이름 안에 들어 있는 짧은 이름(예: '통합사회' 속 '사회')은 버린다
  return hits
    .filter((h) => !hits.some((o) => o !== h && o.len > h.len && h.at >= o.at && h.at < o.at + o.len))
    .sort((a, b) => a.at - b.at);
}

function parseDateIn(seg) {
  const m = seg.match(/(?:^|[^\d.p])(1[0-2]|0?[1-9])\s*(?:월\s*|[./]\s*)([0-3]?\d)\s*일?(?![\d~])/);
  if (!m) return '';
  const t = today();
  let year = Number(t.slice(0, 4));
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (!day || day > 31) return '';
  // 지난달 날짜면 내년으로 본다 (예: 10월에 쓴 '2/20')
  if (month < Number(t.slice(5, 7)) - 1) year += 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parsePagesIn(seg) {
  const m = seg.match(/p\.?\s*(\d{1,3})\s*[~\-–∼]\s*p?\.?\s*(\d{1,3})/i)
    || seg.match(/(\d{1,3})\s*(?:쪽|p|페이지)?\s*[~\-–∼]\s*(\d{1,3})\s*(?:쪽|p\b|페이지)/i);
  if (!m) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return to > from ? { from, to } : null;
}

const PAGE_RE = /(교과서\s*)?(p\.?\s*\d{1,3}\s*[~\-–∼]\s*p?\.?\s*\d{1,3}|\d{1,3}\s*[~\-–∼]\s*\d{1,3}\s*(쪽|p\b|페이지))/i;
const DATE_RE = /(1[0-2]|0?[1-9])\s*(월\s*|[./]\s*)[0-3]?\d\s*일?(\s*\([월화수목금토일]\))?/;

function memoOf(seg) {
  return seg.replace(PAGE_RE, '').replace(DATE_RE, '').replace(/\d\s*교시/g, '')
    .replace(/\s+/g, ' ').trim().replace(/^[\s:：\-·,)\]/]+|[\s:：\-·,(\[/]+$/g, '').trim().slice(0, 60);
}

// 붙여넣은 공지 글을 과목별 {날짜, 쪽, 메모}로 나눈다 (AI 없이)
// 한 줄에 과목이 하나면 그 줄 전체가 그 과목 것, 여러 개면 과목 이름 사이로 나눈다
function parseRangeText(text) {
  const out = {};
  let last = null;
  String(text || '').replace(/\r/g, '').split('\n').forEach((line) => {
    const hits = findSubjectMentions(line);
    if (!hits.length) {
      // 과목 없이 쪽수만 있는 다음 줄은 앞 과목에 붙인다
      if (last && !out[last].from && parsePagesIn(line)) Object.assign(out[last], parsePagesIn(line));
      return;
    }
    const lineDate = parseDateIn(line);
    hits.forEach((h, i) => {
      const start = i === 0 ? 0 : h.at;
      const end = i + 1 < hits.length ? hits[i + 1].at : line.length;
      const seg = (line.slice(start, h.at) + ' ' + line.slice(h.at + h.len, end));
      const row = out[h.name] || { subject: h.name, date: '', from: null, to: null, memo: '' };
      row.date = row.date || parseDateIn(seg) || lineDate;
      const pages = parsePagesIn(seg);
      if (pages && !row.from) Object.assign(row, pages);
      const memo = memoOf(seg);
      if (memo) row.memo = row.memo ? `${row.memo}, ${memo}`.slice(0, 80) : memo;
      out[h.name] = row;
      last = h.name;
    });
  });
  return Object.values(out);
}

function rangeTextOf(s) {
  const m = pageMaterial(s.id);
  if (s.examRange) return s.examRange;
  if (m && !m.approxTotal && m.total) return `교과서 p.${m.rangeFrom || 1}~${bookTo(m)}`;
  return '';
}

// 한 과목의 시험일과 범위를 저장하고 교과서 범위를 맞춘다
// ---------- 예상 시험 범위: 진짜 범위가 나오기 전까지 ----------
// 학교마다 쪽수는 달라도 학기 앞 절반이 중간, 뒤 절반이 기말인 경우가 많다 (작년 여러 학교 범위 기준).
// 진짜 날짜·범위를 넣으면 그 과목은 예상이 지워진다.
function examGuess(t) {
  const y = Number(t.slice(0, 4));
  const md = t.slice(5);
  if (md >= '03-01' && md <= '04-30') return { name: '1학기 중간고사', date: `${y}-04-28`, frac: [0, 0.5], math: '다항식 ~ 복소수와 이차방정식' };
  if (md >= '05-01' && md <= '07-10') return { name: '1학기 기말고사', date: `${y}-07-03`, frac: [0.5, 1], math: '이차방정식과 이차함수 ~ 경우의 수·행렬' };
  if (md >= '07-11' && md <= '10-15') return { name: '2학기 중간고사', date: `${y}-10-13`, frac: [0, 0.5], math: '도형의 방정식 (평면좌표 ~ 도형의 이동)' };
  if (md >= '10-16' && md <= '12-20') return { name: '2학기 기말고사', date: `${y}-12-08`, frac: [0.5, 1], math: '집합과 명제 ~ 유리함수·무리함수' };
  return { name: '1학기 중간고사', date: `${md >= '12-21' ? y + 1 : y}-04-28`, frac: [0, 0.5], math: '다항식 ~ 복소수와 이차방정식' };
}

const BOOK_PAGES = 160; // 교과서 쪽수를 모를 때의 짐작

function applyGuesses() {
  if (state.settings.useGuess === false) return false;
  const g = examGuess(today());
  let changed = false;
  state.subjects.forEach((x) => {
    if (x.examRange && !x.rangeGuess) return; // 진짜 범위가 있다
    if (!x.examDate || x.dateGuess) {
      if (x.examDate !== g.date) changed = true;
      x.examDate = g.date;
      x.dateGuess = true;
    }
    const m = pageMaterial(x.id);
    if (m && (m.rangeGuess || m.approxTotal)) {
      const pages = m.bookPages || BOOK_PAGES;
      const from = Math.floor(pages * g.frac[0]) + 1;
      const to = Math.round(pages * g.frac[1]);
      if (m.rangeFrom !== from || m.total !== to - from + 1) changed = true;
      m.rangeFrom = from;
      m.total = to - from + 1;
      m.approxTotal = true;
      m.rangeGuess = true;
    }
    const text = `예상 · ${g.name}: 교과서 ${g.frac[0] ? '뒤쪽' : '앞쪽'} 절반${x.name === '수학' ? ` (보통 ${g.math})` : ''}`;
    if (x.examRange !== text) changed = true;
    x.examRange = text;
    x.rangeGuess = true;
  });
  const dates = state.subjects.map((x) => x.examDate).filter(Boolean).sort();
  if (dates.length) state.settings.examDate = dates[0];
  return changed;
}

function clearGuesses() {
  state.subjects.forEach((x) => {
    if (x.rangeGuess) {
      x.examRange = '';
      x.rangeGuess = false;
    }
    if (x.dateGuess) {
      x.examDate = '';
      x.dateGuess = false;
    }
    const m = pageMaterial(x.id);
    if (m) m.rangeGuess = false;
  });
  const dates = state.subjects.map((x) => x.examDate).filter(Boolean).sort();
  state.settings.examDate = dates.length ? dates[0] : '';
}

function setSubjectRange(s, { date, from, to, memo }) {
  if (date) {
    s.examDate = date;
    s.dateGuess = false;
  }
  if ((from && to && to > from) || memo) s.rangeGuess = false;
  const m = pageMaterial(s.id);
  if (m && from && to && to > from) m.rangeGuess = false;
  if (from && to && to > from) {
    if (m) {
      const at = m.done ? (m.rangeFrom || 1) + m.done - 1 : 0; // 지금까지 본 쪽 번호
      m.rangeFrom = from;
      m.total = to - from + 1;
      m.approxTotal = false;
      m.done = at ? Math.max(0, Math.min(m.total, at - from + 1)) : 0;
    }
    const rest = memoOf(memo || '');
    s.examRange = `교과서 p.${from}~${to}${rest ? ` · ${rest}` : ''}`;
  } else if (memo) {
    s.examRange = memo;
  }
}

function afterRangeChange() {
  const dates = state.subjects.map((x) => x.examDate).filter(Boolean).sort();
  if (dates.length) state.settings.examDate = dates[0];
  refreshUntouchedPlan();
}

function rangeSummary() {
  const exam = state.settings.examDate;
  return state.subjects.map((s) => {
    const r = rangeTextOf(s);
    const d = s.examDate || exam;
    return `
      <li class="range-row${r && !s.rangeGuess ? '' : ' missing'}">
        <span class="range-subject">${esc(s.name)}</span>
        <span class="range-date">${d ? prettyDate(d) : '날짜 없음'}${s.dateGuess ? ' <span class="guess">예상</span>' : ''}</span>
        <span class="range-text">${r ? esc(r.replace(/^예상 · [^:]*: /, '')) : '범위 아직 없음'}</span>
        ${r && !s.rangeGuess && !s.dateGuess && d
    ? '<button class="chip-btn small-chip range-fix" data-action="range-open" data-id="manual" aria-label="고치기">✓ 고치기</button>'
    : '<button class="chip-btn small-chip" data-action="range-open" data-id="manual">넣기</button>'}
      </li>`;
  }).join('');
}

function rangeCard() {
  if (!ui.rangeOpen) return '';
  const mode = ui.rangeMode || 'paste';
  const tabs = [['photo', '사진 찍기'], ['paste', '글 붙여넣기'], ['manual', '직접 넣기']].map(([k, l]) => `<button class="${mode === k ? 'on' : ''}" data-action="range-mode" data-id="${k}">${l}</button>`).join('');
  let body = '';
  if (mode === 'photo') {
    body = photoAiReady()
      ? `<p class="sub">범위 공지나 시험 시간표를 찍어 올리면 과목별 날짜와 쪽수를 채워요.</p>
         <label class="btn big primary wide photo-pick">공지 사진 고르기<input class="file-hidden" type="file" accept="image/*" multiple data-action="ai-photos"></label>`
      : '<p class="sub">사진을 읽으려면 AI 연결이 필요해요(설정 → AI 연결). 지금은 "글 붙여넣기"나 "직접 넣기"를 써 주세요.</p>';
  } else if (mode === 'paste') {
    const preview = ui.rangePreview;
    body = `
      <p class="sub">학교 알리미나 단톡방에 온 범위 글을 복사해서 그대로 붙여넣으세요.</p>
      <form data-form="range-paste">
        <textarea name="text" rows="6" placeholder="예)&#10;12/8 수학: 교과서 p.10~96&#10;12/9 영어 3~5과, 모의고사 2회&#10;12/10 한국사 60~169쪽">${esc(ui.rangeText || '')}</textarea>
        <button class="btn primary" type="submit" style="margin-top:8px">읽기</button>
      </form>
      ${preview ? (preview.length ? `
        <ul class="range-preview">${preview.map((r) => `<li><strong>${esc(r.subject)}</strong> ${r.date ? prettyDate(r.date) : '<span class="meta">날짜 없음</span>'} · ${r.from ? `p.${r.from}~${r.to}` : ''}${r.memo && !r.from ? esc(r.memo) : r.memo ? ` <span class="meta">${esc(r.memo)}</span>` : ''}</li>`).join('')}</ul>
        <button class="btn big primary wide" data-action="range-apply">이대로 넣기</button>` : '<p class="warn-text">과목 이름을 찾지 못했어요. "수학 p.10~96"처럼 과목 이름이 들어 있는지 확인해 주세요.</p>') : ''}`;
  } else {
    const exam = state.settings.examDate;
    body = `
      <form data-form="range-manual" class="range-manual">
        ${state.subjects.map((s) => {
    const m = pageMaterial(s.id);
    const from = m && !m.approxTotal ? m.rangeFrom || 1 : '';
    const to = m && !m.approxTotal ? bookTo(m) : '';
    return `
          <div class="manual-row">
            <div class="manual-top"><strong>${esc(s.name)}</strong><input type="date" name="date-${s.id}" value="${esc(s.examDate || exam || '')}" aria-label="${esc(s.name)} 시험일"></div>
            <div class="edit-line">${m ? `<span>교과서 p.</span><input type="number" name="from-${s.id}" min="1" value="${from}" aria-label="시작 쪽"><span>~</span><input type="number" name="to-${s.id}" min="1" value="${to}" aria-label="끝 쪽">` : ''}
              <input class="memo" name="memo-${s.id}" value="${esc(s.examRange && !s.rangeGuess && !/^교과서 p\./.test(s.examRange) ? s.examRange : '')}" placeholder="${m ? '메모 (선택)' : '범위 (예: 3~5과)'}"></div>
          </div>`;
  }).join('')}
        <button class="btn big primary wide" type="submit">저장</button>
      </form>`;
  }
  return `
    <section class="card range-card">
      <div class="range-card-top"><h2>시험 범위 넣기</h2><button class="linklike small" data-action="range-close">닫기</button></div>
      <div class="switch">${tabs}</div>
      ${body}
    </section>`;
}

function examHeader() {
  const t = today();
  const exam = state.settings.examDate;
  const left = exam ? diffDays(t, exam) : null;
  const dates = state.subjects.map((s) => ({ s, d: s.examDate || exam })).filter((x) => x.d).sort((a, b) => a.d.localeCompare(b.d));
  const last = dates.length ? dates[dates.length - 1].d : null;
  const phase = exam && left >= 0 ? phasesFor(exam).find((p) => p.now) : null;
  return `
    <section class="card exam-head">
      <div class="exam-top">
        <div>
          <div class="meta">다음 시험</div>
          <div class="exam-when">${exam ? `${prettyDate(dates[0] ? dates[0].d : exam)}${last && last !== exam ? ` ~ ${prettyDate(last)}` : ''}` : '날짜를 넣어 주세요'}</div>
        </div>
        ${left != null && left >= 0 ? `<div class="exam-dday">D-${left || 'Day'}</div>` : ''}
      </div>
      ${phase ? `<div class="phase-now"><strong>${esc(phase.name)}</strong> (~${prettyDate(phase.to)}) · ${esc(phase.desc)}</div>` : ''}
      ${dates.length || state.subjects.some((x) => rangeTextOf(x))
    ? `<ul class="range-list">${rangeSummary()}</ul>`
    : '<p class="exam-empty">시험 날짜와 범위를 넣으면, 시험 날에 맞춰 과목별 계획을 다시 짜요. 학교 공지 글을 붙여넣기만 하면 돼요.</p>'}
      ${guessBox()}
      <button class="btn big wide range-open" data-action="range-open">시험 날짜 · 범위 넣기 / 고치기</button>
    </section>
    ${rangeCard()}
    ${bigPictureCard() || feasibilityCard()}
    ${myBooksCard()}
    ${bookSizeCard()}`;
}

// 학교마다 교과서·문제집이 달라서, 과목별 내 책을 한곳에서 빼고 넣는다
function myBooksCard() {
  const active = (s) => state.materials.filter((m) => m.subjectId === s.id && !m.archived && !m.goalId);
  if (!ui.booksOpen) {
    const count = state.subjects.reduce((a, s) => a + active(s).length, 0);
    return `<button class="recall-line size-line" data-action="books-open"><span class="recall-line-dot"></span><span><strong>내 책 바꾸기</strong> · 교과서·문제집 ${count}권 (학교마다 달라요)</span><span class="recall-line-go">열기 ›</span></button>`;
  }
  return `
    <section class="card books-card">
      <div class="range-card-top"><h2>내 책</h2><button class="linklike small" data-action="books-close">닫기</button></div>
      <p class="sub">우리 학교 교과서(출판사)와 내가 푸는 문제집으로 바꿔 주세요. 안 쓰는 책은 ×로 빼요. 기록은 남아요.</p>
      ${state.subjects.map((s) => `
        <div class="books-subject">
          <div class="books-name">${esc(s.name)}</div>
          <div class="book-chips">${active(s).map((m) => `<span class="book-chip">${esc(m.name)}<button type="button" data-action="book-remove" data-id="${m.id}" aria-label="${esc(m.name)} 빼기">×</button></span>`).join('') || '<span class="meta">책이 없어요</span>'}</div>
          <form data-form="add-book" data-id="${s.id}" class="add-book-form">
            <input name="name" placeholder="예: ${esc(BOOK_EXAMPLE[s.name] || '교과서 (출판사)')}" aria-label="${esc(s.name)} 책 추가">
            <button class="btn small" type="submit">추가</button>
          </form>
        </div>`).join('')}
      <p class="meta">책 이름에 "교과서", "기출", "단어"가 들어가면 쓰는 법을 알아서 맞춰요. 추가한 책은 아래 "책 분량 맞추기"에서 범위를 넣어 주세요.</p>
    </section>`;
}

const BOOK_EXAMPLE = { 국어: '국어 교과서 (비상)', 수학: '수학 교과서 (미래엔)', 영어: '영어 교과서 (YBM)', 통합사회: '통합사회 교과서 (천재)', 통합과학: '통합과학 교과서 (동아)', 한국사: '한국사 교과서 (지학사)', 정보: '정보 교과서 (출판사)' };

// 분량을 짐작으로 잡은 책: 시험 범위(문제 번호·쪽)를 한 번에 받는다. 넣어야 하루 분량과 시간 계산이 맞는다
function sizeBooks() {
  return state.materials.filter((m) => !m.archived && !m.goalId && m.mode !== 'weekly' && m.approxTotal && !m.rangeGuess && m.kind !== '오답');
}

function bookSizeCard() {
  const books = sizeBooks();
  if (!books.length) return '';
  if (!ui.sizeOpen) {
    return `<button class="recall-line size-line" data-action="size-open"><span class="recall-line-dot"></span><span><strong>책 분량 맞추기</strong> · ${books.length}권이 짐작값이에요</span><span class="recall-line-go">넣기 ›</span></button>`;
  }
  const word = (m) => (m.unit === '쪽' ? '쪽' : m.unit === '문제' ? '번' : m.unit);
  return `
    <section class="card size-card">
      <div class="range-card-top"><h2>책 분량 맞추기</h2><button class="linklike small" data-action="size-close">닫기</button></div>
      <p class="sub">이번 시험에 이 책의 <strong>어디부터 어디까지</strong> 풀지 넣어 주세요. 모르는 책은 비워 두면 돼요. 표지·목차를 카메라로 찍어도 돼요.</p>
      <form data-form="book-sizes">
        ${books.map((m) => `
          <div class="size-row">
            <div class="size-name">${esc(subjectById(m.subjectId) ? subjectById(m.subjectId).name : '')} · ${esc(m.name)}</div>
            <div class="edit-line"><input type="number" name="from-${m.id}" min="1" placeholder="처음" inputmode="numeric"><span>~</span><input type="number" name="to-${m.id}" min="1" placeholder="끝" inputmode="numeric"><span>${esc(word(m))}</span></div>
          </div>`).join('')}
        <button class="btn big primary wide" type="submit" style="margin-top:12px">저장</button>
      </form>
    </section>`;
}

// 진짜 범위가 나오기 전 예상 범위 켜기·끄기와, 교과서 밖 자료를 꼭 챙기라는 안내
function guessBox() {
  const anyGuess = state.subjects.some((x) => x.rangeGuess || x.dateGuess);
  const allReal = state.subjects.every((x) => x.examRange && !x.rangeGuess && x.examDate && !x.dateGuess);
  return `
    ${allReal ? '' : `
      <label class="guess-toggle"><input type="checkbox" data-action="guess-toggle"${state.settings.useGuess === false ? '' : ' checked'}>
        <span>진짜 범위가 나오기 전까지 <strong>작년 평균 예상 범위</strong>로 계획하기</span></label>
      ${anyGuess ? `<p class="guess-note">예상: ${esc(examGuess(today()).name)}은 보통 교과서 ${examGuess(today()).frac[0] ? '뒤쪽' : '앞쪽'} 절반이에요. 학교 공지가 나오면 "시험 범위 넣기"로 바꿔 주세요.</p>` : ''}`}
    <p class="guess-warn">⚠ 계획에는 교과서 범위만 들어가요. <strong>학습지·프린트·부교재·학력평가 지문</strong>도 시험에 나오니 꼭 따로 챙기세요.</p>`;
}

function planSwitch() {
  const v = ui.planView || 'exam';
  return `
    <div class="switch" role="tablist">
      <button class="${v === 'exam' ? 'on' : ''}" data-action="plan-view" data-id="exam">시험 대비</button>
      <button class="${v === 'goal' ? 'on' : ''}" data-action="plan-view" data-id="goal">선행 · 방학</button>
      <button class="${v === 'project' ? 'on' : ''}" data-action="plan-view" data-id="project">수행평가</button>
    </div>`;
}

function renderPlanTab() {
  const v = ui.planView || 'exam';
  if (v === 'goal') return `${planSwitch()}${renderGoals()}`;
  if (v === 'project') return `${planSwitch()}${renderProjects()}`;
  return renderSyllabus();
}

function renderSyllabus() {
  const t = today();
  const order = state.subjects.slice().sort((a, b) => (a.examDate || state.settings.examDate || '9').localeCompare(b.examDate || state.settings.examDate || '9'));
  const cards = order.map((s) => {
    const rows = syllabusRows(s);
    const exam = s.examDate || state.settings.examDate;
    const left = exam ? diffDays(t, exam) : null;
    const note = teacherNote(s);
    const pending = s.wrongPending || 0;
    const wrongsDue = state.wrongs.filter((w) => w.subject === s.name && w.due).length;
    const now = rows.filter((r) => r.status === 'now');
    const nowText = now.length
      ? now.map((r) => `${r.m.name.replace(/\s*\(.*?\)/g, '')} ${!posText(r.m) || posText(r.m) === '시작 전' ? '' : `${posText(r.m)} · `}${r.perDay}`).join(' / ')
      : '지금 할 책이 없어요';
    return `
      <details class="card subject-syl"${ui.openSubject === s.id ? ' open' : ''} data-subject="${s.id}">
        <summary class="syl-subject">
          <span class="syl-subject-top"><h2>${esc(s.name)}</h2><span class="meta">${exam ? `${prettyDate(exam)}${left != null && left >= 0 ? ` · D-${left}` : ''}` : '시험일 미정'}</span></span>
          <span class="syl-now">지금: ${esc(nowText)}</span>
        </summary>
        <div class="syl-exam-range">시험 범위: ${s.examRange ? esc(s.examRange) : '<span class="meta">아직 몰라요 · 공지 나오면 사진 올리기</span>'}</div>
        <ol class="syllabus">${rows.map(syllabusRow).join('') || '<li class="empty">책이 없어요.</li>'}${finalRow(exam, rows.length)}</ol>
        <div class="syl-extra">
          <div><strong>오답 정리</strong> · 틀린 문제는 사진으로 올리면 2·7·14·30일 뒤 다시 나와요.${pending + wrongsDue ? ` 지금 다시 볼 문제 ${pending + wrongsDue}개.` : ''}</div>
          ${note ? `<div><strong>방법</strong> · ${esc(note)}</div>` : ''}
        </div>
        ${aiReady() ? `<button class="btn wide mock-go" data-action="mock-go" data-id="${s.id}"${ai.busy ? ' disabled' : ''}>${esc(s.name)} 예상 시험 문제 ${MOCK_COUNT}개 풀기</button>` : ''}
        <form data-form="add-book" data-id="${s.id}" class="add-book-form">
          <input name="name" placeholder="+ 책 추가 (이름만)" aria-label="${esc(s.name)} 책 추가">
          <button class="btn small" type="submit">추가</button>
        </form>
      </details>`;
  }).join('');
  return `
    ${planSwitch()}
    ${examHeader()}

    ${photoCard(true)}
    ${cards}`;
}

// ---------- 선행·방학 계획 ----------

const GOAL_MINUTES = [[0, '평소대로'], [360, '6시간'], [480, '8시간'], [600, '10시간'], [720, '12시간']];

function goalCard(g) {
  const t = today();
  const left = diffDays(t, g.end);
  const mats = state.materials.filter((m) => m.goalId === g.id && !m.archived);
  const bySubject = state.subjects.map((s) => {
    const rows = mats.filter((m) => m.subjectId === s.id).map((m) => {
      const w = currentWindow(state, m, s, t);
      const rem = remaining(state, m, t) || 0;
      const status = rem === 0 ? 'done' : t >= w.start && t >= g.start ? 'now' : 'next';
      const days = status === 'now' ? deadlineDays(state, m, s, t) : Math.max(1, diffDays(w.start, w.end) + 1);
      return { m, w, role: roleOf(m), status, perDay: rem ? `하루 ${amountText(Math.ceil(rem / days), m)}` : '', start: w.start };
    }).sort((a, b) => a.start.localeCompare(b.start));
    if (!rows.length) return '';
    return `<div class="goal-subject"><strong>${esc(s.name)}</strong><ol class="syllabus">${rows.map(syllabusRow).join('')}</ol></div>`;
  }).join('');
  const total = mats.reduce((a, m) => a + (m.total || 0), 0);
  const done = mats.reduce((a, m) => a + Math.min(m.total || 0, m.done || 0), 0);
  return `
    <section class="card goal-card">
      <div class="syl-subject">
        <h2>${esc(g.name)}</h2>
        <span class="meta">${prettyDate(g.start)} ~ ${prettyDate(g.end)}${left >= 0 ? ` · D-${left}` : ' · 끝남'}</span>
      </div>
      ${total ? `<div class="progress thin"><div style="width:${(done / total) * 100}%"></div></div><div class="meta">전체 ${pct(done / total)}</div>` : ''}
      <form data-form="goal-time" data-id="${g.id}" class="goal-time">
        <span class="meta">이 기간 하루 공부 시간</span>
        ${timeChooser('minutes', GOAL_MINUTES, g.minutes || 0)}
        <button class="btn small" type="submit">저장</button>
      </form>
      ${bySubject || '<p class="sub">아래에서 이 기간에 끝낼 책을 넣어 주세요.</p>'}
      <form data-form="goal-book" data-id="${g.id}" class="goal-book-form">
        <div class="row">
          <div><label>과목</label><select name="subjectId">${options(state.subjects.map((s) => [s.id, s.name]))}</select></div>
          <div style="flex:2 1 200px"><label>책</label><input name="name" placeholder="예: 공통수학2 개념원리" required></div>
        </div>
        <div class="edit-line"><span>범위</span><input type="number" name="from" min="0" value="1"><span>~</span><input type="number" name="to" min="1" placeholder="끝"><select name="unit" class="unit-select">${options(['쪽', '문제'])}</select></div>
        <div class="edit-actions">
          <button class="btn primary" type="submit">책 넣기</button>
          <button class="linklike small" type="button" data-action="goal-del" data-id="${g.id}">이 계획 지우기</button>
        </div>
      </form>
    </section>`;
}

// ---------- 추천 선행 계획: 고교 상위권 학생 평균 속도 기준 ----------
// 학교마다 고2·고3 과목 순서가 다를 수 있으니, 책 이름과 범위는 넣은 뒤 고칠 수 있다.
// part는 방학 기간 중 이 책을 하는 구간 (0 = 시작, 1 = 끝)

const RECOMMEND = {
  '1-겨울': {
    name: '겨울방학 선행 (고2 준비)',
    minutes: 480,
    why: [
      '상위권 학생은 고1 겨울에 고2 1학기 수학(대수)을 개념부터 심화까지 한 번 끝내고, 미적분I 개념에 들어가요.',
      '수학 선행만 하면 고1 내용이 흔들려요. 고1 오답을 같이 다시 풀어요.',
      '국어·영어는 진도보다 고2 모의고사 수준 실력을 올리는 시기예요.',
      '고2 선택 과학은 하나만 골라 개념을 한 번 읽어 두면 1학기가 편해요.',
    ],
    books: [
      { s: '수학', name: '대수 개념 (교과서 또는 개념원리)', kind: '교과서', unit: '쪽', total: 240, mpu: 6, role: 'concept', part: [0, 0.35] },
      { s: '수학', name: '쎈 대수', kind: '문제집', unit: '문제', total: 1100, mpu: 3, role: 'basic', part: [0, 0.55] },
      { s: '수학', name: '고쟁이 대수 (심화)', kind: '문제집', unit: '문제', total: 500, mpu: 6, role: 'advanced', part: [0.4, 0.8] },
      { s: '수학', name: '미적분I 개념', kind: '교과서', unit: '쪽', total: 220, mpu: 6, role: 'concept', part: [0.5, 0.85] },
      { s: '수학', name: '쎈 미적분I', kind: '문제집', unit: '문제', total: 900, mpu: 3, role: 'basic', part: [0.6, 1] },
      { s: '수학', name: '고1 수학 오답 다시 풀기', kind: '오답', unit: '문제', total: 200, mpu: 6, role: 'review', part: [0, 1] },
      { s: '영어', name: '수능 영단어 (워드마스터 수능)', kind: '단어', unit: 'Day', total: 40, mpu: 20, role: 'concept', part: [0, 0.9] },
      { s: '영어', name: '고2 모의고사 영어 기출', kind: '모의고사', unit: '회', weekly: 2, total: 16, mpu: 60, role: 'past', part: [0.1, 1] },
      { s: '국어', name: '문학 개념어·작품 정리', kind: '교과서', unit: '쪽', total: 120, mpu: 4, role: 'concept', part: [0, 0.5] },
      { s: '국어', name: '독서·문학 기출 (고2 수준)', kind: '기출', unit: '문제', total: 300, mpu: 2.5, role: 'basic', part: [0.2, 1] },
      { s: '통합과학', name: '고2 선택 과학 1과목 개념 (과목 정하면 이름 바꾸기)', kind: '교과서', unit: '쪽', total: 200, mpu: 5, role: 'concept', part: [0.15, 1] },
    ],
  },
  '2-여름': {
    name: '여름방학 선행 (고2 2학기 준비)',
    minutes: 480,
    why: [
      '2학기 수학을 개념부터 심화까지 끝내고, 1학기 수학은 기출로 다시 다져요.',
      '국어·영어는 수능형 기출로 넘어가는 시기예요.',
    ],
    books: [
      { s: '수학', name: '2학기 수학 개념 (미적분I 또는 확률과 통계)', kind: '교과서', unit: '쪽', total: 220, mpu: 6, role: 'concept', part: [0, 0.4] },
      { s: '수학', name: '쎈 (2학기 과목)', kind: '문제집', unit: '문제', total: 900, mpu: 3, role: 'basic', part: [0.1, 0.75] },
      { s: '수학', name: '고쟁이 (2학기 과목, 심화)', kind: '문제집', unit: '문제', total: 450, mpu: 6, role: 'advanced', part: [0.5, 1] },
      { s: '수학', name: '1학기 수학 오답 다시 풀기', kind: '오답', unit: '문제', total: 150, mpu: 6, role: 'review', part: [0, 1] },
      { s: '영어', name: '수능 영어 기출 (유형별)', kind: '기출', unit: '문제', total: 300, mpu: 3, role: 'basic', part: [0, 1] },
      { s: '국어', name: '수능 국어 기출 (독서·문학)', kind: '기출', unit: '문제', total: 300, mpu: 3, role: 'basic', part: [0, 1] },
    ],
  },
  '2-겨울': {
    name: '겨울방학 (고3 준비)',
    minutes: 600,
    why: [
      '수능 범위 수학을 기출로 한 바퀴 돌리고, 고3 1학기 과목 개념을 끝내요.',
      '국어·영어는 매주 실전 모의고사로 시간 감각을 만들어요.',
    ],
    books: [
      { s: '수학', name: '수능 수학 기출 (대수·미적분I)', kind: '기출', unit: '문제', total: 1000, mpu: 4, role: 'basic', part: [0, 0.9] },
      { s: '수학', name: '고3 1학기 수학 개념', kind: '교과서', unit: '쪽', total: 200, mpu: 6, role: 'concept', part: [0, 0.5] },
      { s: '수학', name: '틀린 기출 다시 풀기', kind: '오답', unit: '문제', total: 200, mpu: 6, role: 'review', part: [0.2, 1] },
      { s: '영어', name: '수능 영어 실전 모의고사', kind: '모의고사', unit: '회', weekly: 2, total: 16, mpu: 70, role: 'past', part: [0, 1] },
      { s: '국어', name: '수능 국어 실전 모의고사', kind: '모의고사', unit: '회', weekly: 2, total: 16, mpu: 80, role: 'past', part: [0, 1] },
    ],
  },
  '1-여름': {
    name: '여름방학 선행 (2학기 준비)',
    minutes: 480,
    why: ['2학기 수학을 개념부터 심화까지 한 번 끝내고, 1학기 오답을 다시 풀어요.'],
    books: [
      { s: '수학', name: '공통수학2 개념', kind: '교과서', unit: '쪽', total: 220, mpu: 6, role: 'concept', part: [0, 0.4] },
      { s: '수학', name: '쎈 공통수학2', kind: '문제집', unit: '문제', total: 1100, mpu: 3, role: 'basic', part: [0.1, 0.8] },
      { s: '수학', name: '고쟁이 공통수학2 (심화)', kind: '문제집', unit: '문제', total: 450, mpu: 6, role: 'advanced', part: [0.5, 1] },
      { s: '수학', name: '1학기 수학 오답 다시 풀기', kind: '오답', unit: '문제', total: 150, mpu: 6, role: 'review', part: [0, 1] },
      { s: '영어', name: '고1 모의고사 영어 기출', kind: '모의고사', unit: '회', weekly: 1, total: 8, mpu: 60, role: 'past', part: [0, 1] },
    ],
  },
};

// 학년은 3월에 오른다. 처음 쓰기 시작한 해(2026)를 고1로 본다
function gradeAt(t) {
  const y = Number(t.slice(0, 4));
  const schoolYear = Number(t.slice(5, 7)) >= 3 ? y : y - 1;
  return (state.settings.grade || 1) + schoolYear - (state.settings.gradeYear || 2026);
}

// 다음 방학 추천 계획. 시험이 남아 있으면 마지막 시험 다음 날부터 시작한다
function recommendedGoal() {
  const t = today();
  const mon = Number(t.slice(5, 7));
  const y = Number(t.slice(0, 4));
  const winter = mon >= 9 || mon <= 2;
  const rec = RECOMMEND[`${gradeAt(t)}-${winter ? '겨울' : '여름'}`];
  if (!rec) return null;
  const startY = mon <= 2 ? y - 1 : y;
  let start = winter ? `${startY}-12-24` : `${y}-07-20`;
  const end = winter ? `${startY + 1}-02-28` : `${y}-08-20`;
  const exams = state.subjects.map((s) => s.examDate).filter((d) => d && d >= t && d < start);
  if (exams.length) start = addDays(exams.sort().pop(), 1);
  if (start < t) start = t;
  if (start >= end) return null;
  // 이미 이 기간에 만든 계획이 있으면 추천하지 않는다
  if ((state.goals || []).some((g) => g.end >= start && g.start <= end)) return null;
  return { ...rec, start, end };
}

function recommendCard() {
  const r = recommendedGoal();
  if (!r) return '';
  const span = diffDays(r.start, r.end);
  const at = (f) => prettyDate(addDays(r.start, Math.round(span * f)));
  const subjects = [...new Set(r.books.map((b) => b.s))].filter((n) => subjectByName(n));
  return `
    <section class="card recommend-card">
      <div class="syl-subject">
        <h2>추천: ${esc(r.name)}</h2>
        <span class="meta">${prettyDate(r.start)} ~ ${prettyDate(r.end)} · 하루 ${hm(r.minutes)}</span>
      </div>
      <p class="sub">고등학교 상위권 학생들이 이 시기에 보통 하는 양이에요. 넣고 나서 책 이름이나 범위가 다르면 고치면 돼요.</p>
      ${subjects.map((n) => `
        <div class="goal-subject"><strong>${esc(n)}</strong>
          <ol class="rec-books">${r.books.filter((b) => b.s === n).map((b) => `<li><span>${esc(b.name)} <span class="syl-role">${esc(ROLE_LABEL[b.role])}</span></span><span class="meta">${b.weekly ? `매주 ${b.weekly}${esc(b.unit)}` : `${b.total}${esc(b.unit)}`} · ${at(b.part[0])}~${at(b.part[1])}</span></li>`).join('')}</ol>
        </div>`).join('')}
      <details class="rec-why"><summary class="meta">왜 이렇게 짰나요</summary><ul>${r.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>
      <button class="btn primary wide" data-action="goal-recommend">이대로 넣기</button>
    </section>`;
}

function addRecommendedGoal() {
  const r = recommendedGoal();
  if (!r) return '';
  const t = today();
  const g = { id: uid(), name: r.name, start: r.start, end: r.end, minutes: r.minutes, recommended: true };
  state.goals = state.goals || [];
  state.goals.push(g);
  r.books.forEach((b) => {
    const s = subjectByName(b.s);
    if (!s) return;
    const m = addBook(s, b.name, b.unit, b.total);
    // 모의고사처럼 매주 정해진 횟수만큼 하는 책
    if (b.weekly) Object.assign(m, { mode: 'weekly', weekly: b.weekly, total: null });
    Object.assign(m, { kind: b.kind, minPerUnit: b.mpu, role: b.role, goalPart: b.part, goalId: g.id, rangeFrom: 1, approxTotal: false, recommended: true, activeBeforeExam: 0, created: g.start < t ? t : g.start });
  });
  refreshUntouchedPlan();
  return `${r.name}을 넣었어요. ${prettyDate(r.start)}부터 오늘 할 공부에 같이 나와요.`;
}

function renderGoals() {
  const t = today();
  const goals = (state.goals || []).slice().sort((a, b) => a.start.localeCompare(b.start));
  const year = Number(t.slice(0, 4));
  const suggest = Number(t.slice(5, 7)) >= 9
    ? { name: '겨울방학 선행', start: `${year}-12-24`, end: `${year + 1}-02-28` }
    : { name: '여름방학 선행', start: `${year}-07-20`, end: `${year}-08-20` };
  return `
    <p class="sub">시험이 아니어도 다음 학기 내용을 미리 끝내는 계획이에요. 기간 안에서 개념 → 문제 → 심화 순서로 나눠서, 하루 분량이 오늘 할 공부에 같이 들어가요. 시험 3주 전부터는 시험 공부를 먼저 넣어요.</p>
    ${recommendCard()}
    ${goals.map(goalCard).join('')}
    <details class="card fold"${goals.length || recommendedGoal() ? '' : ' open'}>
      <summary>+ 새 선행·방학 계획 만들기</summary>
      <form data-form="goal" class="inline-form">
        <label>이름</label><input name="name" value="${esc(suggest.name)}" required>
        <div class="row">
          <div><label>시작</label><input type="date" name="start" value="${esc(suggest.start)}" required></div>
          <div><label>끝</label><input type="date" name="end" value="${esc(suggest.end)}" required></div>
        </div>
        <label>이 기간 하루 공부 시간</label>
        ${timeChooser('minutes', GOAL_MINUTES, 0)}
        <button class="btn primary" type="submit" style="margin-top:12px">만들기</button>
      </form>
    </details>`;
}

// ---------- 핵심 카드: 사진 없이 과목·책·범위만으로 외울 카드 만들기 ----------

function keyCardFocus(s) {
  const t = today();
  const now = state.materials.filter((m) => m.subjectId === s.id && !m.archived && isActive(state, m, t) && m.mode !== 'weekly');
  const parts = now.map((m) => `${m.name} ${rangeText(m)}${posText(m) && posText(m) !== '시작 전' ? ` (지금 ${posText(m)})` : ''}`);
  return { books: parts.join(', '), range: s.examRange || '' };
}

function keyCardPrompt(s) {
  const f = keyCardFocus(s);
  const recent = state.logs.filter((l) => l.subject === s.name).slice(-30).map((l) => l.q).filter(Boolean);
  return `당신은 고등학교 1학년(2022 개정 교육과정) ${s.name} 과외 선생님입니다.
학생이 지금 공부하는 책과 범위: ${f.books || '(정보 없음)'}
다가오는 시험 범위: ${f.range || '(아직 모름)'}

이 범위에서 시험에 자주 나오는 핵심 개념·공식·용어·판별 기준을, 책을 덮고 떠올려 볼 수 있는 질문-답 카드 6장으로 만들어 주세요.
- 교과서 출판사마다 다를 수 있는 쪽수나 예제 번호는 쓰지 말고, 교육과정에서 공통으로 다루는 내용만 씁니다.
- 질문은 구체적으로, 답은 1~2문장으로 짧게.
- 이미 만든 카드와 겹치지 않게: ${recent.slice(-15).join(' / ') || '(없음)'}

JSON 하나로만 답하세요: {"cards":[{"q":"질문","a":"답","topic":"단원"}]}`;
}

async function makeKeyCards(subjectId) {
  const s = subjectById(subjectId);
  if (!s || !aiReady() || ai.busy) return;
  ai.busy = true;
  ai.error = '';
  render();
  try {
    const prompt = keyCardPrompt(s);
    const data = ai.sample ? await ai.sample.json(prompt) : await askEndpoint(prompt, []);
    const cards = (data && Array.isArray(data.cards) ? data.cards : []).filter((c) => c && c.q && c.a).slice(0, 8);
    const t = today();
    cards.forEach((c, i) => {
      state.logs.push({
        id: uid(), created: Date.now() + i, date: t, subject: s.name, kind: '핵심', source: 'ai',
        text: String(c.topic || '핵심 개념'), q: String(c.q), a: String(c.a), step: 0,
        due: i < 3 ? t : addDays(t, 1), history: [],
      });
    });
    if (cards.length) {
      await save();
      toast(`${s.name} 핵심 카드 ${cards.length}장을 만들었어요. 3장은 지금, 나머지는 내일 나와요.`);
    } else {
      ai.error = '카드를 만들지 못했어요. 잠시 뒤에 다시 눌러 주세요.';
    }
  } catch (e) {
    ai.error = AI_ERRORS[e && e.code] || '카드를 만들지 못했어요. 잠시 뒤에 다시 눌러 주세요.';
  }
  ai.busy = false;
  render();
}

// 오늘 공부하는 과목의 핵심 카드 버튼들
function keyCardButtons(subjectIds) {
  if (!aiReady()) return '';
  const ids = [...new Set(subjectIds)].filter(Boolean);
  if (!ids.length) return '';
  return `
    <div class="keycards">
      <span class="meta">핵심 카드</span>
      <div class="chips">${ids.map((id) => `<button class="chip-btn" data-action="key-cards" data-id="${id}"${ai.busy ? ' disabled' : ''}>${esc(subjectById(id).name)}</button>`).join('')}</div>
    </div>`;
}

// ---------- 예상 시험 문제: 범위·책·내 오답으로 과목마다 10문제 ----------

const MOCK_COUNT = 10;
const CIRCLED = ['①', '②', '③', '④', '⑤'];

// 과목마다 학교 내신에서 문제를 내는 방식이 달라서, 과목별로 따로 일러 둔다
const MOCK_HOW = {
  국어: '문법(음운·단어·문장·담화), 문학 갈래별 표현법과 감상, 비문학 독해 방법을 묻는 문제. 작품 문제는 범위에 작품 이름이 있고 내용을 확실히 아는 유명 작품만 쓰고, 원문을 길게 옮기지 말고 짧은 인용이나 줄거리로 묻는다. 모르면 개념 문제로 낸다.',
  수학: '개념 확인, 대표 계산 유형, 조건을 해석하는 응용 유형을 고르게. 숫자를 바꾼 학교 시험 단골 유형으로, 정답이 하나로 딱 떨어지게 직접 검산한다. 서술형은 풀이 과정을 쓰게 한다.',
  영어: '어법(시제·관계사·분사·가정법 등), 어휘, 글의 흐름·주제·요지·빈칸. 교과서 본문은 그대로 쓰지 말고, 같은 주제와 어법이 들어간 짧은 영어 글(3~6문장)을 직접 써서 묻는다.',
  통합사회: '핵심 개념 구분, 사례·자료(짧은 표나 글) 해석, 옳은 것/옳지 않은 것 고르기.',
  통합과학: '개념과 원리, 간단한 실험·그래프·표 해석, 계산 한두 문제.',
  한국사: '사건·제도·인물의 시기와 순서, 원인과 결과, 짧은 사료 해석.',
  정보: '개념, 알고리즘 순서, 간단한 코드나 순서도 결과 예측.',
};

function mockPrompt(s) {
  const f = keyCardFocus(s);
  const range = rangeTextOf(s) || f.range;
  const weak = state.wrongs.filter((w) => w.subject === s.name).slice(-20)
    .map((w) => w.basic || w.concept || w.note).filter(Boolean).slice(-8);
  const done = (state.mocks || []).filter((m) => m.subject === s.name).flatMap((m) => m.questions.map((q) => q.point)).filter(Boolean).slice(-20);
  return `당신은 고등학교 1학년(2022 개정 교육과정) ${s.name} 내신 시험을 오래 출제해 온 선생님입니다.
학생이 이번 시험을 위해 공부하는 책과 범위: ${f.books || '(정보 없음)'}
시험 범위: ${range || '(아직 몰라요. 지금 진도 근처에서 내 주세요)'}${s.rangeGuess ? ' (학교 공지 전이라 작년 평균으로 잡은 예상 범위)' : ''}
이 학생이 최근 틀린 곳: ${weak.join(' / ') || '(아직 없음)'}

이 범위에서 학교 시험에 해마다 반복해서 나오는 가장 중요한 문제 ${MOCK_COUNT}개로 예상 시험지를 만들어 주세요.
- 객관식(5지선다) ${MOCK_COUNT - 2}개, 서술형 2개.
- 쉬운 것 3, 보통 4, 어려운 것 3 정도로 섞고, 위의 "최근 틀린 곳"과 관련된 문제를 2개 넣습니다.
- 과목별 출제 방식: ${MOCK_HOW[s.name] || '핵심 개념과 자료 해석을 고르게.'}
- 출판사마다 다른 쪽수·예제 번호는 쓰지 않습니다. 확실하지 않은 사실은 문제로 내지 않습니다.
- 정답은 반드시 하나이고, 해설은 고1이 따라갈 수 있게 2~4문장.
- point에는 "왜 시험에 잘 나오는지" 한 줄을 씁니다.
- 지난번에 낸 것과 겹치지 않게: ${done.join(' / ') || '(없음)'}

JSON 하나로만 답하세요:
{"questions":[
 {"type":"객관식","topic":"단원","q":"문제 (자료가 있으면 문제 안에 함께)","choices":["보기1","보기2","보기3","보기4","보기5"],"answer":정답 번호 1~5,"explain":"해설","point":"출제 포인트"},
 {"type":"서술형","topic":"단원","q":"문제","answer":"모범 답안","explain":"채점 기준과 해설","point":"출제 포인트"}
]}`;
}

function cleanMock(data) {
  return (data && Array.isArray(data.questions) ? data.questions : []).map((x) => {
    if (!x || !x.q) return null;
    const choices = Array.isArray(x.choices) ? x.choices.map((c) => String(c).replace(/^\s*[①②③④⑤]\s*|^\s*[1-5][.)]\s*/, '')).slice(0, 5) : [];
    const mc = choices.length >= 4 && Number(x.answer) >= 1 && Number(x.answer) <= choices.length;
    return {
      type: mc ? '객관식' : '서술형', topic: String(x.topic || ''), q: String(x.q), choices: mc ? choices : [],
      answer: mc ? Number(x.answer) : String(x.answer || ''), explain: String(x.explain || ''), point: String(x.point || ''),
      picked: null, result: null,
    };
  }).filter(Boolean).slice(0, MOCK_COUNT + 2);
}

async function makeMock(subjectId) {
  const s = subjectById(subjectId);
  if (!s || !aiReady() || ai.busy) return;
  ai.busy = true;
  ai.error = '';
  ai.mockFor = s.id;
  render();
  try {
    const prompt = mockPrompt(s);
    // 문제와 정답이 맞아야 하니 카드보다 조금 더 생각하게 한다
    const data = ai.sample ? await ai.sample.json(prompt) : await askEndpoint(prompt, [], { effort: 'medium' });
    const questions = cleanMock(data);
    if (questions.length >= 3) {
      if (!state.mocks) state.mocks = [];
      const mock = { id: uid(), subject: s.name, date: today(), range: rangeTextOf(s) || '', questions };
      state.mocks.push(mock);
      state.mocks = state.mocks.slice(-20);
      ui.mockId = mock.id;
      await save();
      window.scrollTo(0, 0);
    } else {
      ai.error = '문제를 만들지 못했어요. 잠시 뒤에 다시 눌러 주세요.';
    }
  } catch (e) {
    ai.error = AI_ERRORS[e && e.code] || '문제를 만들지 못했어요. 잠시 뒤에 다시 눌러 주세요.';
  }
  ai.busy = false;
  ai.mockFor = null;
  render();
}

function mockById(id) {
  return (state.mocks || []).find((m) => m.id === id);
}

const MOCK_MINUTES = 50;

// 실제 시험지처럼: 선택형 먼저, 서답형 나중. 배점은 선택형 64점·서답형 36점으로 나눠 100점
function mockOrder(m) {
  const list = m.questions.map((q, i) => ({ q, i }));
  return [...list.filter((x) => x.q.type === '객관식'), ...list.filter((x) => x.q.type !== '객관식')];
}

function mockPoints(m) {
  const mc = m.questions.filter((q) => q.type === '객관식').length;
  const sa = m.questions.length - mc;
  const saTotal = sa ? (mc ? 36 : 100) : 0;
  const share = (total, n) => Array.from({ length: n }, (_, k) => Math.floor(total / n) + (k < total % n ? 1 : 0));
  const mcPts = share(100 - saTotal, mc);
  const saPts = share(saTotal, sa);
  const pts = [];
  let a = 0;
  let b = 0;
  m.questions.forEach((q, i) => { pts[i] = q.type === '객관식' ? mcPts[a++] : saPts[b++]; });
  return pts;
}

function mockSubmitted(m) {
  return !!m.submitted || m.questions.every((q) => q.result);
}

function mockScore(m) {
  const pts = mockPoints(m);
  const graded = m.questions.map((q, i) => ({ q, p: pts[i] })).filter((x) => x.q.result && x.q.result !== 'bad');
  const valid = m.questions.map((q, i) => ({ q, p: pts[i] })).filter((x) => x.q.result !== 'bad');
  const max = valid.reduce((a, x) => a + x.p, 0) || 1;
  const got = graded.reduce((a, x) => a + (x.q.result === 'right' ? x.p : x.q.result === 'half' ? x.p / 2 : 0), 0);
  return {
    done: graded.length, total: valid.length,
    right: graded.filter((x) => x.q.result === 'right').length,
    score: Math.round((got / max) * 100),
  };
}

// 틀린 예상 문제는 오답처럼 2·7·14·30일 뒤 다시 나온다
function mockWrong(m, q) {
  const t = today();
  const answer = q.type === '객관식' ? `${CIRCLED[q.answer - 1]} ${q.choices[q.answer - 1]}` : q.answer;
  state.wrongs.push({
    id: uid(), date: t, subject: m.subject, unit: q.topic, trap: '', kind: 'mock',
    note: q.q, choices: q.choices, concept: q.point, steps: q.explain ? [q.explain] : [], answer,
    step: 0, due: addDays(t, WRONG_INTERVALS[0]), history: [],
  });
}

function mockTimeLeft(m) {
  if (!m.startedAt) return MOCK_MINUTES;
  return Math.max(0, MOCK_MINUTES - Math.floor((Date.now() - m.startedAt) / 60000));
}

function mockQuestion(m, q, i, no, pts, submitted) {
  const label = q.type === '객관식' ? `${no}.` : `[서답형 ${no}]`;
  const head = `<div class="mock-no"><span>${label}</span><span class="mock-pt">[${pts}점]</span></div>`;
  const body = `<div class="mock-q">${esc(q.q).replace(/\n/g, '<br>')}</div>`;
  if (q.result === 'bad') return `<li class="mock-item bad">${head}<p class="meta">이상한 문제라 채점에서 뺐어요.</p></li>`;
  let answerUi = '';
  if (q.type === '객관식') {
    answerUi = `<div class="mock-choices">${q.choices.map((c, k) => {
      const n = k + 1;
      const cls = submitted ? (n === q.answer ? ' correct' : n === q.picked ? ' picked wrong' : '') : (n === q.picked ? ' picked' : '');
      return `<button class="mock-choice${cls}" data-action="mock-pick" data-id="${m.id}:${i}:${n}"${submitted ? ' disabled' : ''}><span>${CIRCLED[k]}</span>${esc(c)}</button>`;
    }).join('')}</div>`;
  } else {
    answerUi = `<textarea class="mock-write" data-mock="${m.id}:${i}" rows="3" placeholder="답을 쓰세요 (공책에 써도 돼요)"${submitted ? ' readonly' : ''}>${esc(q.written || '')}</textarea>`;
  }
  let result = '';
  if (submitted) {
    const mark = q.result === 'right' ? '<strong class="ok-text">○ 맞음</strong>' : q.result === 'half' ? '<strong class="half-text">△ 부분 점수</strong>' : q.result === 'wrong' ? '<strong class="warn-text">✕ 틀림 → 복습에 넣었어요</strong>' : '';
    result = `
      <div class="mock-explain ${q.result || ''}">
        ${mark}
        ${q.type !== '객관식' ? `<p><b>모범 답안</b> ${esc(q.answer)}</p>` : ''}
        ${q.explain ? `<p>${esc(q.explain)}</p>` : ''}
        ${q.point ? `<p class="meta">자주 나오는 이유: ${esc(q.point)}</p>` : ''}
        ${q.type !== '객관식' && !q.result ? `<p class="meta">모범 답안과 비교해서 채점해요.</p><div class="row mock-self">
          <button class="btn" data-action="mock-self" data-id="${m.id}:${i}:right">○ 맞음</button>
          <button class="btn" data-action="mock-self" data-id="${m.id}:${i}:half">△ 부분</button>
          <button class="btn" data-action="mock-self" data-id="${m.id}:${i}:wrong">✕ 틀림</button></div>` : ''}
        <button class="linklike small mock-bad" data-action="mock-bad" data-id="${m.id}:${i}">문제가 이상해요 (채점에서 빼기)</button>
      </div>`;
  }
  return `<li class="mock-item">${head}${body}${answerUi}${result}</li>`;
}

function mockSheet(m) {
  const submitted = mockSubmitted(m);
  const pts = mockPoints(m);
  const order = mockOrder(m);
  const mcCount = order.filter((x) => x.q.type === '객관식').length;
  const exam = examGuess(m.date || today());
  const term = exam && exam.name ? exam.name.replace(/^예상 · /, '') : '';
  const year = Number((m.date || today()).slice(0, 4));
  const sc = mockScore(m);
  const answered = m.questions.filter((q) => (q.type === '객관식' ? q.picked : (q.written || '').trim())).length;
  let saNo = 0;
  const items = order.map((x, k) => {
    const no = x.q.type === '객관식' ? k + 1 : ++saNo;
    const section = k === 0 && mcCount ? '<li class="mock-section">선택형</li>' : k === mcCount ? '<li class="mock-section">서답형</li>' : '';
    return section + mockQuestion(m, x.q, x.i, no, pts[x.i], submitted);
  }).join('');
  return `
    <section class="card mock-sheet">
      <div class="mock-tools">
        <button class="linklike small" data-action="mock-close">← 닫기</button>
        <span class="meta">${submitted ? '채점 완료' : `남은 시간 약 ${mockTimeLeft(m)}분 · ${answered}/${m.questions.length} 답함`}</span>
        <button class="linklike small" data-action="mock-print">인쇄</button>
      </div>
      <div class="paper">
        <header class="paper-head">
          <div class="paper-year">${year}학년도 ${esc(term || '정기고사')} 대비 예상 문제</div>
          <h2 class="paper-title">제1학년 ${esc(m.subject)}</h2>
          <div class="paper-info">
            <span>선택형 ${mcCount}문항 · 서답형 ${m.questions.length - mcCount}문항</span>
            <span>시간 ${MOCK_MINUTES}분 · 100점</span>
          </div>
          <div class="paper-name">1학년 (&nbsp;&nbsp;&nbsp;)반 (&nbsp;&nbsp;&nbsp;)번 이름 (&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;)</div>
          ${submitted ? `<div class="paper-score"><span>${sc.score}</span>점</div>` : ''}
        </header>
        <p class="paper-note">※ ${m.range ? `범위: ${esc(m.range)}. ` : ''}해마다 자주 나오는 유형으로 AI가 만든 예상 문제예요. 실제 기출이 아니니 학습지·프린트도 꼭 보세요.</p>
        <ol class="mock-list">${items}</ol>
      </div>
      ${submitted
    ? `<div class="mock-score">${sc.total}문항 중 ${sc.right}개 맞음 · <strong>${sc.score}점</strong>${sc.done < sc.total ? ' (서답형 채점이 남았어요)' : ''}</div>
       <button class="btn primary wide" data-action="mock-make" data-id="${subjectByName(m.subject).id}"${ai.busy ? ' disabled' : ''}>새 시험지 만들기</button>`
    : `<button class="btn big primary wide" data-action="mock-submit" data-id="${m.id}">답안 제출하고 채점하기</button>`}
    </section>`;
}

// 복습 탭 맨 위: 과목 고르기 + 풀던 시험지
function mockCard() {
  if (ui.mockId && mockById(ui.mockId)) return mockSheet(mockById(ui.mockId));
  const recent = (state.mocks || []).slice(-4).reverse();
  return `
    <section class="card">
      <h2>예상 시험 문제</h2>
      <p class="sub">시험 범위와 내 책, 내가 틀린 곳으로 학교 시험에 늘 나오는 문제 ${MOCK_COUNT}개를 만들어요. 풀면 바로 채점하고 틀린 건 복습에 넣어요.</p>
      ${aiReady()
    ? `<div class="chips">${state.subjects.map((s) => `<button class="chip-btn" data-action="mock-make" data-id="${s.id}"${ai.busy ? ' disabled' : ''}>${esc(s.name)}</button>`).join('')}</div>`
    : '<p class="sub">AI 연결이 필요해요. 설정 → AI 연결을 해 주세요.</p>'}
      ${ai.busy && ai.mockFor ? `<p class="ai-busy">${esc(subjectById(ai.mockFor).name)} 문제를 만드는 중이에요… (30초~1분)</p>` : ''}
      ${recent.length ? `<ul class="mock-recent">${recent.map((m) => {
    const sc = mockScore(m);
    return `<li><button class="linklike" data-action="mock-open" data-id="${m.id}">${esc(m.subject)} · ${prettyDate(m.date)}</button> <span class="meta">${mockSubmitted(m) ? `${sc.score}점` : '푸는 중'}</span></li>`;
  }).join('')}</ul>` : ''}
    </section>`;
}

// ---------- 앱을 열면 뜨는 한 장 ----------

function recallLine(plan) {
  const n = recallItems().length;
  if (n) {
    return `<button class="recall-line" data-action="popup-open"><span class="recall-line-dot"></span><span><strong>떠올릴 카드 ${n}장</strong> 남았어요</span><span class="recall-line-go">지금 보기 ›</span></button>`;
  }
  // 카드를 다 봤으면 오늘 공부하는 과목의 핵심 카드를 권한다
  const subj = plan.tasks.map((x) => x.subjectId).find(Boolean);
  if (aiReady() && subj) {
    return `<button class="recall-line done" data-action="key-cards" data-id="${subj}"${ai.busy ? ' disabled' : ''}><span class="recall-line-dot"></span><span>오늘 카드는 다 봤어요</span><span class="recall-line-go">${ai.busy ? '만드는 중…' : `${esc(subjectById(subj).name)} 핵심 카드 받기 ›`}</span></button>`;
  }
  return '<div class="recall-line done static"><span class="recall-line-dot"></span><span>오늘 떠올릴 카드는 다 봤어요</span></div>';
}

// 하루 처음 열면: 오늘 할 공부 한눈에 → (있으면) 떠올릴 카드
function todayBrief() {
  const t = today();
  const plan = state.plans[t];
  if (!plan) return '';
  const todo = plan.tasks.filter((x) => x.status === 'todo');
  const minutes = todo.reduce((a, x) => a + x.minutes, 0);
  const exam = state.settings.examDate;
  const left = exam ? diffDays(t, exam) : null;
  const n = recallItems().length;
  return `
    <div class="popup-top"><strong>${prettyDate(t)} 오늘 할 공부</strong>${left != null && left >= 0 ? `<span class="dday">D-${left || 'Day'}</span>` : ''}</div>
    <div class="brief">
      ${todo.length ? `
        <p class="brief-sum">${todo.length}개 · 약 ${hm(minutes)}</p>
        <ol class="brief-list">${todo.map((x) => `<li><strong>${esc(x.title)}</strong><span class="meta">${esc(taskLines(x).what)}</span></li>`).join('')}</ol>`
    : '<p class="brief-sum">오늘 할 공부를 다 했어요!</p>'}
      <button class="btn big primary wide" data-action="${n ? 'popup-recall' : 'popup-close'}">${n ? `좋아요 · 먼저 떠올릴 카드 ${n}장` : '좋아요'}</button>
    </div>`;
}

function popupHtml() {
  if (!state.setupDone || ui.setup) return '';
  // 어제 기록이 비어 있으면 그것부터 (팝업을 닫아도 다음에 열 때 다시)
  if (state.askDay && (ui.popup || ui.askOpen)) {
    const ask = askDayHtml();
    if (ask) {
      return `
    <div class="popup-back" data-action="popup-close"></div>
    <div class="popup" role="dialog" aria-label="어제 공부">${ask}</div>`;
    }
  }
  if (!ui.popup) return aiAskHtml();
  const items = recallItems();
  if (ui.popupStage !== 'recall') {
    const brief = todayBrief();
    if (!brief) return '';
    return `
    <div class="popup-back" data-action="popup-close"></div>
    <div class="popup" role="dialog" aria-label="오늘 할 공부">${brief}</div>`;
  }
  if (!items.length) return '';
  return `
    <div class="popup-back" data-action="popup-close"></div>
    <div class="popup" role="dialog" aria-label="오늘 떠올릴 것">
      <div class="popup-top"><strong>잠깐, 이것부터 떠올려 볼까요?</strong><button class="linklike small" data-action="popup-close">나중에</button></div>
      ${recallSection()}
    </div>`;
}

// 이 기기에서 처음 한 번만 묻는다 (다른 팝업이 없을 때). 어느 쪽을 눌러도 다시 묻지 않는다
function aiAskHtml() {
  if (!ui.aiAsk || !ai.checked || aiReady() || state.aiAskOff) return '';
  return `
    <div class="popup-back" data-action="ai-ask-later"></div>
    <div class="popup ai-ask" role="dialog" aria-label="AI 연결">
      <h2>AI를 연결할까요?</h2>
      <p>연결하면 <strong>카메라로 찍기만 해도</strong> AI가 알아서 정리해요.</p>
      <ul>
        <li>틀린 문제 → 왜 틀렸는지, 어떤 기본이 부족한지</li>
        <li>시험 범위 공지 → 계획에 바로 반영</li>
        <li>과목별 예상 시험지 · 핵심 카드 만들기</li>
      </ul>
      <p class="meta">부모님이 Claude API 키를 한 번 만들어 주시면 돼요. 사진 몇 장에 수십 원이에요.</p>
      <button class="btn big primary wide" data-action="ai-ask-yes">연결할래요</button>
      <button class="btn wide" data-action="ai-ask-later" style="margin-top:8px">나중에 할게요</button>
      <p class="meta ai-ask-later-note">한 번만 물어봐요. 나중에는 오른쪽 위 <strong>⚙ 설정 → AI 연결</strong>에서 언제든 할 수 있어요.</p>
    </div>`;
}

// ---------- 오답·복습 · 설정 ----------

function renderReviewTab() {
  const t = today();
  const subjectsToday = (state.plans[t] ? state.plans[t].tasks : []).map((x) => x.subjectId);
  return `
    ${mockCard()}
    <section class="card">
      <h2>핵심 카드</h2>
      <p class="sub">과목을 고르면 지금 범위에서 외울 카드를 만들어요.</p>
      ${aiReady() ? keyCardButtons(state.subjects.map((x) => x.id)) : '<p class="sub">AI 연결이 필요해요. 설정 → AI 연결을 해 주세요.</p>'}
      ${ai.busy && !ai.mockFor ? '<p class="ai-busy">만드는 중이에요…</p>' : ''}
      ${ai.error ? `<p class="warn-text">${esc(ai.error)}</p>` : ''}
    </section>
    ${reviewList()}`;
}

// 틀린 문제와 복습 카드를 한 목록으로
function reviewList() {
  const f = ui.reviewSubject || '';
  const items = [
    ...state.wrongs.map((w) => ({ kind: 'wrong', subject: w.subject, due: w.due, created: w.date, w })),
    ...state.logs.map((l) => ({ kind: 'card', subject: l.subject, due: l.due, created: l.date, l })),
  ].filter((x) => !f || x.subject === f)
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (b.created || '').localeCompare(a.created || ''))
    .slice(0, 80);
  const names = [...new Set(state.wrongs.map((w) => w.subject).concat(state.logs.map((l) => l.subject)))].filter(Boolean);
  const rows = items.map((x) => {
    const when = x.due ? (x.due <= today() ? '<span class="tag warn">오늘</span>' : `<span class="meta">${prettyDate(x.due)}</span>`) : '<span class="meta">졸업</span>';
    if (x.kind === 'wrong') {
      return `
        <li class="item review-item">
          <div><span class="tag">${esc(x.subject)}</span><span class="meta">${{ question: '모르는 문제', test: '시험지 오답', mock: '예상 문제' }[x.w.kind] || '틀린 문제'}${x.w.unit ? ` · ${esc(x.w.unit)}` : ''}</span> ${when}
            ${x.w.img ? `<img class="wrong-img" src="${x.w.img}" alt="문제 사진">` : ''}
            ${x.w.kind === 'mock' ? `<div class="review-q">${esc(x.w.note)}</div>${x.w.choices && x.w.choices.length ? `<ul class="mock-mini">${x.w.choices.map((c, k) => `<li>${CIRCLED[k]} ${esc(c)}</li>`).join('')}</ul>` : ''}` : x.w.note ? `<div class="meta">${esc(x.w.note)}</div>` : ''}
            ${x.w.concept && !x.w.basic ? `<div class="meta">다시 볼 개념: ${esc(x.w.concept)}</div>` : ''}
            ${diagHtml(x.w, false)}
            ${stepsHtml(x.w, false)}</div>
        </li>`;
    }
    return `
      <li class="item review-item">
        <div><span class="tag">${esc(x.subject)}</span>${x.l.source === 'ai' ? '<span class="meta">핵심 카드</span>' : '<span class="meta">복습 카드</span>'} ${when}
          <div class="review-q">${esc(x.l.q || x.l.text)}</div>
          ${x.l.a ? `<details><summary class="meta">답 보기</summary><div>${esc(x.l.a)}</div></details>` : ''}</div>
        <div class="actions"><button class="linklike small" data-action="log-del" data-id="${x.l.id}">지우기</button></div>
      </li>`;
  }).join('');
  return `
    <section class="card">
      <h2>다시 볼 것</h2>
      <div class="chips review-filter">
        <button class="chip-btn${f ? '' : ' on'}" data-action="review-filter" data-id="">전체</button>
        ${names.map((n) => `<button class="chip-btn${f === n ? ' on' : ''}" data-action="review-filter" data-id="${esc(n)}">${esc(n)}</button>`).join('')}
      </div>
      <ul class="list">${rows || '<li class="empty">아직 없어요. 카메라로 틀린 문제를 찍거나 핵심 카드를 받아 보세요.</li>'}</ul>
    </section>`;
}

function renderSettings() {
  // 처음 설정 전에는 아래 탭이 없으니 돌아갈 길을 둔다
  const back = state.setupDone ? '' : '<button class="btn wide back-btn" data-action="go-tab" data-id="today">← 처음 설정으로 돌아가기</button>';
  return `
    ${back}
    <section class="card">
      <h2>공부할 수 있는 시간</h2>
      <form data-form="time">
        ${scheduleFields()}
        ${weakFields()}
        <button class="btn primary" type="submit" style="margin-top:12px">저장</button>
      </form>
    </section>
    ${syncCard()}
    ${pushCard()}
    ${aiKeyCard()}
    ${window.drowsy ? window.drowsy.settingsCard() : ''}
    <section class="card">
      <h2>백업</h2>
      <div class="row">
        <button class="btn" data-action="export">백업 파일 받기</button>
        <label class="btn" style="margin:0;text-align:center;color:var(--text)">백업 불러오기<input type="file" accept="application/json" data-action="import" hidden></label>
      </div>
    </section>
    <section class="card">
      <h2>사용설명서</h2>
      <p class="sub">옆으로 넘겨 보는 카드 9장이에요. 친구에게도 보낼 수 있어요.</p>
      <div class="row">
        <button class="btn" data-action="open-guide">보기</button>
        <button class="btn" data-action="share-guide">보내기</button>
      </div>
    </section>
    <section class="card">
      <h2>책과 시작 위치 다시 고르기</h2>
      <p class="sub">처음 화면을 다시 열어요. 지금까지 기록은 그대로예요.</p>
      <button class="btn" data-action="redo-setup">다시 고르기</button>
    </section>
    <section class="card">
      <h2>처음부터 다시</h2>
      <p class="sub">모든 기록을 지우고 처음 화면으로 돌아가요.</p>
      <button class="btn bad" data-action="reset">모두 지우기</button>
    </section>
    <p class="meta app-version">버전 ${APP_VERSION} · <button class="linklike small" data-action="force-update">새 버전 받기</button> (기록은 그대로예요)</p>
    <p class="meta app-version"><a href="./uni/" target="_blank" rel="noopener">🎓 진학 길잡이 (따로 앱)</a></p>`;
}

// ---------- 화면: 수행평가 ----------

function projectCard(p) {
  const subject = subjectById(p.subjectId);
  const left = p.due ? diffDays(today(), p.due) : null;
  const steps = PROJECT_STAGES.map((name, i) => `<span class="step${i < p.stage ? ' past' : ''}${i === p.stage ? ' now' : ''}">${esc(name)}</span>`).join('');
  const versions = ['자료조사', '초안', '수정', '최종본'].map((v) => `
    <label class="inline"><input type="checkbox" data-action="proj-version" data-id="${p.id}" data-v="${v}"${p.versions[v] ? ' checked' : ''}> ${v}</label>`).join('');
  const field = (key, label, ph) => `<label>${label}</label><textarea data-action="proj-field" data-id="${p.id}" data-field="${key}" placeholder="${esc(ph)}">${esc(p[key])}</textarea>`;
  return `
    <div class="card">
      <div class="row between">
        <div><h2>${esc(p.title)}</h2><div class="meta">${subject ? esc(subject.name) : ''}${p.due ? ` · 마감 ${prettyDate(p.due)}${left != null && left >= 0 ? ` (D-${left})` : ''}` : ''}</div></div>
        <div class="actions">
          <button class="btn small" data-action="proj-stage" data-id="${p.id}" data-d="-1">◀</button>
          <button class="btn small primary" data-action="proj-stage" data-id="${p.id}" data-d="1">다음 단계 ▶</button>
        </div>
      </div>
      <div class="steps">${steps}</div>
      <div class="versions">${versions}</div>
      <details>
        <summary>탐구 기록 열기</summary>
        ${field('question', '탐구 질문', '무엇이 궁금했나')}
        ${field('role', '내가 실제로 한 역할과 탐구 과정', '자료를 어디서 찾고, 무엇을 분석했나')}
        ${field('limits', '한계 · 반론 · 추가 질문', '결과가 틀릴 수 있는 이유, 반대 의견')}
        ${field('nextQuestion', '다음 탐구로 이어질 질문', '이번에 새로 생긴 궁금증 (억지로 연결하지 않아도 돼요)')}
        ${field('memo', '자료 링크 · 메모', '')}
        <div style="margin-top:12px"><button class="btn small" data-action="proj-del" data-id="${p.id}">삭제</button></div>
      </details>
    </div>`;
}

function renderProjects() {
  const active = state.projects.filter((p) => p.stage < PROJECT_STAGES.length - 1).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
  const done = state.projects.filter((p) => p.stage >= PROJECT_STAGES.length - 1);
  const ideas = state.projects.filter((p) => p.nextQuestion).map((p) => `<li><span class="meta">${esc(p.title)} →</span> ${esc(p.nextQuestion)}</li>`).join('');
  return `
    <div class="card">
      <h2>수행평가 추가</h2>
      <p class="sub">마감 7일 이내가 되면 오늘 계획에 자동으로 들어가요.</p>
      <form data-form="project">
        <div class="row">
          <div style="flex:2 1 220px"><label>제목</label><input name="title" required></div>
          <div><label>과목</label><select name="subjectId">${options(state.subjects.map((s) => [s.id, s.name]))}</select></div>
          <div><label>마감일</label><input type="date" name="due"></div>
        </div>
        <div style="margin-top:12px"><button class="btn primary" type="submit">추가</button></div>
      </form>
      ${ideas ? `<h3>이전 탐구에서 생긴 질문</h3><ul class="tips">${ideas}</ul>` : ''}
    </div>
    ${active.map(projectCard).join('') || '<p class="empty">진행 중인 수행평가가 없어요.</p>'}
    ${done.length ? `<h3>완료</h3>${done.map(projectCard).join('')}` : ''}`;
}

// ---------- 화면: 분석 ----------

function renderAnalysis() {
  return weeklyReport() + causeReport();
}

// 최근 두 달 오답을 원인별로 모아, 무엇을 고쳐야 하는지 보여준다
function causeReport() {
  const from = addDays(today(), -60);
  const list = state.wrongs.filter((w) => w.cause && (w.date || '') >= from);
  if (!list.length) return '';
  const bySubject = {};
  list.forEach((w) => {
    const b = bySubject[w.subject] || (bySubject[w.subject] = { n: 0, c: {}, basics: {} });
    b.n += 1;
    b.c[w.cause] = (b.c[w.cause] || 0) + 1;
    if (w.basic) b.basics[w.basic] = (b.basics[w.basic] || 0) + 1;
  });
  const keys = Object.keys(CAUSES);
  const rows = Object.entries(bySubject).sort((a, b) => b[1].n - a[1].n).map(([name, b]) => {
    const top = keys.slice().sort((x, y) => (b.c[y] || 0) - (b.c[x] || 0))[0];
    const basics = Object.entries(b.basics).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k]) => k);
    return `
      <div class="cause-row">
        <div class="cause-head"><strong>${esc(name)}</strong><span class="meta">오답 ${b.n}개</span></div>
        <div class="cause-bar">${keys.filter((k) => b.c[k]).map((k) => `<span class="c-${k}" style="flex:${b.c[k]}" title="${esc(CAUSES[k])} ${b.c[k]}">${b.c[k]}</span>`).join('')}</div>
        ${b.n >= 3 ? `<p class="cause-tip">${esc(CAUSE_TIPS[top])}</p>` : ''}
        ${basics.length ? `<div class="meta">자주 부족한 기본: ${esc(basics.join(' · '))}</div>` : ''}
      </div>`;
  }).join('');
  return `
    <section class="card">
      <h2>왜 틀렸나 <span class="meta">(최근 두 달)</span></h2>
      <div class="cause-legend">${keys.map((k) => `<span><i class="c-${k}"></i>${esc(CAUSES[k])}</span>`).join('')}</div>
      ${rows}
    </section>`;
}

function checkinHistory() {
  const days = Object.keys(state.checkins || {}).sort().reverse().slice(0, 7);
  if (!days.length) return '';
  const label = Object.fromEntries(FEELS);
  return `
      <h3>최근 체크인</h3>
      <ul class="report">${days.map((d) => {
    const c = state.checkins[d];
    const hard = (c.hard || []).map((id) => (subjectById(id) || {}).name).filter(Boolean);
    return `<li>${prettyDate(d)} · ${esc(label[c.feel] || '')}${hard.length ? ` · 어려움: ${esc(hard.join(', '))}` : ''}</li>`;
  }).join('')}</ul>`;
}

// ---------- 기기 동기화 카드 ----------

function syncCard() {
  const c = window.cloud;
  if (c && c.mode === 'login') return loginSyncCard(c);
  return `
    <div class="card">
      <h2>아이패드 · 휴대폰 동기화</h2>
      <p class="sub" style="margin:0">동기화를 불러오지 못했어요. 앱을 닫았다가 다시 열어 주세요.</p>
    </div>`;
}

// 사진 읽기: 각자 자기 Claude API 키로 쓴다 (사용료도 그 키의 계정으로). 키는 이 기기에만 둔다
function aiKeyCard() {
  const key = myKey();
  // Claude 안에서 열면 Claude가 사진을 읽어서 키가 필요 없다
  if (ai.sample && !key) {
    return `
    <section class="card">
      <h2>AI 연결 (사진 읽기)</h2>
      <p class="sub" style="margin:0"><span class="tag">연결됨</span> Claude 안에서 열어서 키 없이 사진 읽기와 핵심 카드를 쓸 수 있어요.</p>
    </section>`;
  }
  return `
    <section class="card ai-key-card${ui.aiFocus ? ' focus' : ''}">
      <h2>AI 연결 (사진 읽기)</h2>
      ${ui.aiFocus && !key ? `<ol class="ai-steps">
        <li><strong>부모님께 안내 보내기</strong>를 눌러 카톡으로 보내요.</li>
        <li>부모님이 키(sk-ant-…)를 만들어 보내 주시면</li>
        <li>아래 칸에 붙여 넣고 <strong>저장</strong>. 아이패드·휴대폰 각각 한 번씩.</li>
      </ol>` : ''}
      <p class="sub">사진 정리와 핵심 카드는 각자 Claude API 키로 써요. 사용료는 그 키의 계정으로 나가요.</p>
      ${key ? `
        <p class="sub"><span class="tag">연결됨</span> 이 기기에 저장된 키 · ${esc(key.slice(0, 10))}…${esc(key.slice(-4))}</p>
        <button class="linklike small" data-action="my-key-clear">이 기기에서 키 지우기</button>` : `
        <form data-form="my-key">
          <input type="password" name="key" placeholder="sk-ant-로 시작하는 API 키" autocomplete="off" autocapitalize="off" spellcheck="false" required>
          <div style="margin-top:10px"><button class="btn primary" type="submit">저장</button></div>
        </form>
        <p class="meta">부모님이 platform.claude.com → API Keys에서 만들어 주세요. 키는 이 기기에만 저장되고 다른 기기로 넘어가지 않아요. 아이패드와 휴대폰에 각각 넣어 주세요.</p>
        <button class="btn" data-action="share-parents" style="margin-top:6px">부모님께 안내 보내기</button>`}
      ${!key && aiUrl() && state.settings.aiCode ? '<p class="meta">키가 없으면 가족 서버의 AI를 써요.</p>' : ''}
    </section>`;
}

// 비밀번호 찾기용 이메일: 등록됨(인증 완료) / 인증 기다리는 중 / 없음
function recoveryLine(c) {
  const mask = window.maskEmail || ((e) => e);
  const status = c.recoveryEmail
    ? (c.recoveryVerified ? `비밀번호 찾기용 이메일: ${esc(mask(c.recoveryEmail))}` : `비밀번호 찾기용 이메일: ${esc(mask(c.recoveryEmail))} <span class="warn-text">(메일의 인증 링크를 눌러 주세요)</span>`)
    : '<span class="warn-text">비밀번호 찾기용 이메일이 없어요.</span> 잊었을 때를 위해 내 이메일을 등록해 두세요.';
  return `
    <p class="meta">${status} <button class="linklike small" data-action="auth-recovery-open">${c.recoveryEmail ? '바꾸기' : '등록하기'}</button></p>
    ${ui.recoveryOpen ? `
      <form data-form="auth-recovery" class="row" style="margin-top:4px">
        <div style="flex:3 1 200px"><input type="email" name="email" placeholder="내 이메일" autocapitalize="off" autocomplete="email" required></div>
        <div><button class="btn primary" type="submit">인증 메일 보내기</button></div>
      </form>` : ''}`;
}

// 매일 오후 4시 반 "오늘 할 공부" 알림 (Firebase 로그인을 쓸 때)
function pushCard() {
  const c = window.cloud;
  if (!c || !c.enablePush) return '';
  let body;
  const label = (window.timeLabel || ((x) => x))(c.pushTime || '16:30');
  // 10분 단위 (보내는 쪽이 1분마다 돈다)
  const times = [];
  for (let h = 6; h <= 23; h++) ['00', '10', '20', '30', '40', '50'].forEach((m) => times.push(`${String(h).padStart(2, '0')}:${m}`));
  const picker = `
    <label>알림 시간</label>
    <select data-action="push-time" aria-label="알림 시간">${times.map((x) => `<option value="${x}"${x === (c.pushTime || '16:30') ? ' selected' : ''}>${esc((window.timeLabel || ((y) => y))(x))}</option>`).join('')}</select>
    <p class="meta" style="margin-top:4px">아이패드·휴대폰이 같은 시간에 받아요. 보통 정한 시간 1분 안에 와요.</p>`;
  if (!c.userId) body = '<p class="sub" style="margin:0">위에서 로그인하면 켤 수 있어요.</p>';
  else if (c.pushOn) {
    body = `<p class="sub"><span class="tag">켜짐</span> 매일 ${esc(label)}쯤 이 기기로 오늘 할 공부를 알려 드려요.</p>
      ${picker}
      <button class="linklike small" data-action="push-off" style="margin-top:8px">이 기기 알림 끄기</button>`;
  } else {
    body = `<p class="sub">정한 시간에 오늘 할 공부와 시간을 알려 드려요. 학교 끝날 즈음(오후 4시 반)을 추천해요. 아이패드·휴대폰 각각 켜 주세요.</p>
      ${picker}
      <button class="btn primary" data-action="push-on" style="margin-top:10px">알림 켜기</button>
      <p class="meta" style="margin-top:6px">아이폰·아이패드는 홈 화면에 추가한 앱에서만 알림을 받을 수 있어요.</p>`;
  }
  return `
    <section class="card">
      <h2>오늘 할 공부 알림</h2>
      ${body}
    </section>`;
}

// 아이디·비밀번호로 로그인하면 기기마다 같은 기록 (Firebase 또는 우리 집 서버)
function loginSyncCard(c) {
  let body;
  if (c.status === 'noServer') {
    body = `<p class="sub" style="margin:0">${esc(c.statusText())}</p>`;
  } else if (c.userId) {
    body = `
      <p class="sub"><span class="tag">${esc(c.userId)}</span> 로그인됨 · ${esc(c.statusText())}</p>
      <p class="meta">다른 기기에서도 같은 아이디로 한 번만 로그인하면, 그다음부터는 로그인된 채로 기록이 저절로 맞춰져요.</p>
      ${c.canRecover ? recoveryLine(c) : ''}
      <div class="row" style="margin-top:8px">
        <button class="btn" data-action="auth-logout">로그아웃</button>
        <button class="linklike small" data-action="auth-pw-open">비밀번호 바꾸기</button>
      </div>
      ${ui.pwOpen ? `
        <form data-form="auth-password" style="margin-top:10px">
          <input type="password" name="old" placeholder="지금 비밀번호" autocomplete="current-password" required>
          <input type="password" name="password" placeholder="새 비밀번호 (6자 이상)" autocomplete="new-password" required style="margin-top:8px">
          <div style="margin-top:10px"><button class="btn primary" type="submit">바꾸기</button></div>
        </form>` : ''}`;
  } else if (ui.authMode === 'signup') {
    body = `
      <p class="sub">처음 한 번만 만들어요. 아이패드와 휴대폰에서 같은 아이디로 로그인하면 돼요.</p>
      <form data-form="auth-signup">
        <label>아이디 (영어 소문자·숫자)</label><input name="id" value="${esc(ui.authId || '')}" autocapitalize="off" autocomplete="username" spellcheck="false" required>
        <label>비밀번호 (6자 이상)</label><input type="password" name="password" autocomplete="new-password" required>
        <label>비밀번호 한 번 더</label><input type="password" name="password2" autocomplete="new-password" required>
        ${c.canRecover ? '<label>비밀번호 찾기용 내 이메일 (선택, 자주 확인하는 메일)</label><input type="email" name="recovery" placeholder="비밀번호를 잊었을 때 이 메일로 찾아요" autocapitalize="off" autocomplete="email">' : ''}
        ${c.needsInvite === false ? '' : `<label>가족 코드</label><input name="invite" value="${esc(state.settings.aiCode || '')}" placeholder="부모님께 받은 코드" autocapitalize="off" autocomplete="off" required>`}
        <div style="margin-top:12px"><button class="btn primary" type="submit">계정 만들기</button></div>
      </form>
      <button class="linklike small" data-action="auth-mode" data-id="login" style="margin-top:10px">이미 계정이 있어요 → 로그인</button>`;
  } else {
    body = `
      <p class="sub">${esc(c.statusText())}</p>
      <form data-form="auth-login">
        <input name="id" value="${esc(ui.authId || '')}" placeholder="아이디" autocapitalize="off" autocomplete="username" spellcheck="false" required>
        <input type="password" name="password" placeholder="비밀번호" autocomplete="current-password" required style="margin-top:8px">
        <div style="margin-top:10px"><button class="btn primary" type="submit">로그인</button></div>
      </form>
      ${c.status === 'error' ? `<p class="warn-text">${esc(c.error)}</p>` : ''}
      <div class="row" style="margin-top:10px">
        <button class="linklike small" data-action="auth-mode" data-id="signup">처음이에요 → 계정 만들기</button>
        ${c.canRecover ? '<button class="linklike small" data-action="auth-mode" data-id="forgot">비밀번호를 잊었어요</button>' : ''}
      </div>`;
  }
  if (ui.authMode === 'forgot' && !c.userId && c.canRecover) {
    body = `
      <p class="sub">아이디를 넣으면, 등록해 둔 이메일로 비밀번호를 새로 정하는 링크를 보내요.</p>
      <form data-form="auth-forgot">
        <input name="id" value="${esc(ui.authId || '')}" placeholder="아이디" autocapitalize="off" autocomplete="username" spellcheck="false" required>
        <div style="margin-top:10px"><button class="btn primary" type="submit">재설정 메일 보내기</button></div>
      </form>
      <p class="meta">메일의 링크에서 새 비밀번호를 정한 뒤, 여기로 돌아와 로그인하면 돼요. 이메일을 등록하지 않았다면 로그인된 다른 기기의 설정에서 비밀번호를 바꿔 주세요.</p>
      <button class="linklike small" data-action="auth-mode" data-id="login" style="margin-top:10px">← 로그인으로</button>`;
  }
  return `
    <div class="card">
      <h2>아이패드 · 휴대폰 동기화</h2>
      ${body}
    </div>`;
}

// ---------- 렌더링 ----------

const VIEWS = {
  today: renderToday, plan: renderPlanTab, review: renderReviewTab,
  projects: renderProjects, analysis: renderAnalysis, settings: renderSettings,
};
const MORE_TABS = [];

function markShown(key) {
  try {
    localStorage.setItem(key, today());
  } catch (e) { /* 저장 못 하면 다음에 한 번 더 보여도 괜찮다 */ }
}


async function render() {
  if (!state) return; // 아직 불러오는 중
  if (ensurePlan()) await save({ touch: false });
  if (!VIEWS[ui.tab]) ui.tab = 'today';
  // "일부만 했어요"로 연 기록 칸을 저장하지 않고 닫으면, 타이머에서 넘겨받은 졸음 분도 버린다
  Object.values(state.plans).forEach((p) => (p.tasks || []).forEach((x) => {
    if (x.drowsyHint && ui.openForm !== x.id) delete x.drowsyHint;
  }));
  document.getElementById('view').innerHTML = VIEWS[ui.tab]();
  const popup = popupHtml();
  document.getElementById('popup').innerHTML = popup;
  if (ui.scrollToAi) {
    ui.scrollToAi = false;
    const card = document.querySelector('.ai-key-card');
    if (card) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  if (ui.scrollToRange) {
    ui.scrollToRange = false;
    const card = document.querySelector('.range-card');
    if (card) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  renderTimerBar();
  document.querySelector('.tabs').hidden = !state.setupDone;
  document.getElementById('fab').hidden = !state.setupDone || !!ui.setup || !['today', 'plan', 'review'].includes(ui.tab);
  const navTab = MORE_TABS.includes(ui.tab) ? 'more' : ui.tab;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === navTab));
  document.getElementById('settings-btn').classList.toggle('on', ui.tab === 'settings');
  const exam = state.settings.examDate;
  const left = exam ? diffDays(today(), exam) : null;
  const dday = document.getElementById('dday');
  dday.hidden = left == null || left < 0;
  if (!dday.hidden) dday.textContent = left === 0 ? 'D-Day' : `D-${left}`;
  renderSyncBadge();
}

function renderSyncBadge() {
  const sync = document.getElementById('sync');
  const c = window.cloud;
  sync.hidden = !c || c.status === 'unconfigured' || !c.badge();
  if (!sync.hidden) {
    sync.textContent = c.badge();
    sync.className = `sync ${c.status}`;
  }
}

// sync.js가 쓰는 연결점. ready는 이 기기 기록을 다 불러온 뒤 끝난다
let markReady;
// 동기화 상태만 바뀌었을 때: 머리글 표시만 고치고, 설정 탭을 보고 있을 때만 화면을 다시 그린다
function syncChanged() {
  renderSyncBadge();
  if (ui.tab === 'settings') renderWhenIdle();
}

window.app = { getState: () => state, applyRemote, render, syncChanged, toast, ready: new Promise((r) => { markReady = r; }) };

// ---------- 동작 ----------

function advance(item, intervals, ok) {
  item.history = (item.history || []).concat({ date: today(), ok });
  if (ok) {
    item.step += 1;
    item.due = item.step < intervals.length ? addDays(today(), intervals[item.step]) : null;
  } else {
    item.step = 0;
    item.due = addDays(today(), intervals[0]);
  }
}

function findTask(id) {
  return state.plans[today()].tasks.find((x) => x.id === id);
}

document.addEventListener('click', async (e) => {
  const tab = e.target.closest('.tabs button');
  if (tab) {
    ui.tab = tab.dataset.tab;
    ui.openForm = null;
    ui.setup = false;
    await render();
    window.scrollTo(0, 0);
    return;
  }

  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return;
  const { action, id } = el.dataset;
  if (action.startsWith('drowsy-') && window.drowsy) {
    await window.drowsy.action(action, el);
    return;
  }
  let changed = true;
  // 팝업은 직접 눌러야 "오늘 봤음". 그냥 떴다가 앱이 다시 열리면 다음에 또 보여 준다
  if (el.closest('#popup')) markShown(el.closest('.ai-ask') || action.startsWith('ai-ask') ? AI_ASK_KEY : POPUP_KEY);

  switch (action) {
    case 'range-open':
      ui.rangeOpen = true;
      ui.scrollToRange = true;
      if (id) ui.rangeMode = id;
      changed = false;
      break;
    case 'range-close':
      ui.rangeOpen = false;
      ui.rangePreview = null;
      changed = false;
      break;
    case 'range-mode':
      ui.rangeMode = id;
      changed = false;
      break;
    case 'range-apply': {
      const rows = ui.rangePreview || [];
      rows.forEach((r) => {
        const subj = state.subjects.find((x) => x.name === r.subject);
        if (subj) setSubjectRange(subj, r);
      });
      afterRangeChange();
      ui.rangeOpen = false;
      ui.rangePreview = null;
      ui.rangeText = '';
      toast(`${rows.length}과목 시험 범위를 넣었어요. 계획표가 다시 계산됐어요.`);
      break;
    }
    case 'review-filter':
      ui.reviewSubject = id;
      changed = false;
      break;
    case 'go-tab':
      ui.tab = id;
      changed = false;
      window.scrollTo(0, 0);
      break;
    case 'welcome-exam':
      ui.tab = 'plan';
      ui.planView = 'exam';
      ui.rangeOpen = true;
      ui.scrollToRange = true;
      changed = false;
      break;
    case 'welcome-time':
      state.welcomeTime = true;
      ui.tab = 'settings';
      window.scrollTo(0, 0);
      break;
    case 'welcome-books':
      state.welcomeBooks = true;
      ui.setup = true;
      window.scrollTo(0, 0);
      break;
    case 'welcome-close':
      state.welcome = false;
      break;
    case 'share-parents': {
      const url = new URL('parents.html', location.href).href;
      if (navigator.share) navigator.share({ title: '공부 루틴 사진 읽기 켜는 법', url }).catch(() => {});
      else window.open(url, '_blank');
      return;
    }
    case 'open-guide':
      window.open(new URL('guide.html', location.href).href, '_blank');
      return;
    case 'share-guide': {
      const url = new URL('guide.html', location.href).href;
      if (navigator.share) navigator.share({ title: '공부 루틴 사용설명서', url }).catch(() => {});
      else window.open(url, '_blank');
      return;
    }
    case 'push-on':
      if (window.cloud && window.cloud.enablePush) window.cloud.enablePush().then(() => render());
      return;
    case 'push-off':
      if (window.cloud && window.cloud.disablePush) window.cloud.disablePush().then(() => render());
      return;
    case 'my-key-clear':
      if (!confirm('이 기기에서 Claude API 키를 지울까요?')) return;
      setMyKey('');
      break;
    case 'auth-mode':
      ui.authMode = id;
      changed = false;
      break;
    case 'auth-recovery-open':
      ui.recoveryOpen = !ui.recoveryOpen;
      changed = false;
      break;
    case 'auth-pw-open':
      ui.pwOpen = !ui.pwOpen;
      changed = false;
      break;
    case 'auth-logout':
      if (!window.cloud || !confirm('로그아웃할까요? 이 기기의 기록은 그대로 남아요.')) return;
      window.cloud.logOut();
      return;
    case 'force-update': {
      // 저장해 둔 앱 파일만 지우고 새로 받는다. 공부 기록(IndexedDB)은 건드리지 않는다
      toast('새 버전을 받는 중이에요…');
      (async () => {
        try {
          const regs = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : [];
          // 같은 주소의 진학 길잡이(uni/) 앱은 건드리지 않는다
          await Promise.all(regs.filter((r) => !/\/uni\/$/.test(r.scope)).map((r) => r.unregister()));
          const keys = window.caches ? await caches.keys() : [];
          await Promise.all(keys.filter((k) => !k.startsWith('uni-')).map((k) => caches.delete(k)));
        } catch (e) { /* 그래도 새로 연다 */ }
        location.reload();
      })();
      return;
    }
    case 'redo-setup':
      ui.setup = true;
      ui.tab = 'today';
      changed = false;
      window.scrollTo(0, 0);
      break;
    case 'timer-start': {
      const task = findTask(id);
      if (!task) return;
      if (state.timer && state.timer.taskId !== id && !confirm('다른 공부 타이머가 돌고 있어요. 그건 멈추고 이걸 시작할까요?')) return;
      if (state.timer && window.drowsy) window.drowsy.finish();
      state.timer = { taskId: id, date: today(), startedAt: Date.now() };
      ui.timerAsk = false;
      toast('시작! 끝나면 아래 "끝"을 눌러 주세요.');
      break;
    }
    case 'timer-stop':
      ui.timerAsk = true;
      changed = false;
      break;
    case 'timer-resume':
      ui.timerAsk = false;
      changed = false;
      break;
    case 'timer-done':
    case 'timer-part': {
      const task = timerTask();
      const drowsy = window.drowsy ? window.drowsy.finish() : timerDrowsyMin(); // 졸던 중이면 여기서 마무리
      const minutes = timerElapsedMin();
      if (!task) {
        state.timer = null;
        break;
      }
      ui.timerAsk = false;
      if (action === 'timer-part') {
        state.timer = null;
        ui.openForm = task.id;
        ui.tab = 'today';
        task.minutesHint = minutes;
        task.drowsyHint = drowsy;
        toast(`${minutes}분 했어요. 실제로 한 양만 넣어 주세요.`);
        break;
      }
      state.timer = null;
      const msg = completeTask(task, { amount: task.amount, minutes, advance: true, drowsy });
      toast(`${minutes}분 공부했어요.${drowsy ? ` (졸음 ${drowsy}분 뺐어요)` : ''} ${msg}`);
      break;
    }
    case 'show-checkin':
      ui.showCheckin = true;
      changed = false;
      break;
    case 'photo-as-wrong': {
      const subj = subjectById(id);
      if (!subj || !ai.pending) return;
      ai.pending.forEach((img) => state.wrongs.push({ id: uid(), date: today(), subject: subj.name, unit: '', trap: '', note: '', img, step: 0, due: addDays(today(), WRONG_INTERVALS[0]), history: [] }));
      toast(`${subj.name} 틀린 문제 ${ai.pending.length}개를 저장했어요. 2일 뒤에 다시 나와요.`);
      ai.pending = null;
      break;
    }
    case 'photo-cancel':
      ai.pending = null;
      changed = false;
      break;
    case 'plan-view':
      ui.planView = id;
      changed = false;
      break;
    case 'key-cards':
      makeKeyCards(id);
      return;
    case 'bp-subject': {
      ui.openSubject = id;
      changed = false;
      await render();
      const el = document.querySelector(`details.subject-syl[data-subject="${id}"]`);
      if (el) {
        el.open = true;
        el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
      return;
    }
    case 'ai-ask-yes':
      ui.aiAsk = false;
      ui.aiFocus = true;
      ui.tab = 'settings';
      ui.scrollToAi = true;
      changed = false;
      break;
    case 'ai-ask-later':
      ui.aiAsk = false;
      changed = false;
      toast('나중에 ⚙ 설정 → AI 연결에서 할 수 있어요.');
      break;
    case 'mock-make':
      makeMock(id);
      return;
    case 'mock-go':
      ui.tab = 'review';
      ui.mockId = null;
      window.scrollTo(0, 0);
      makeMock(id);
      return;
    case 'mock-open':
      ui.mockId = id;
      changed = false;
      window.scrollTo(0, 0);
      break;
    case 'mock-close':
      ui.mockId = null;
      changed = false;
      break;
    case 'mock-pick':
    case 'mock-self':
    case 'mock-bad': {
      const [mid, qi, val] = id.split(':');
      const m = mockById(mid);
      const q = m && m.questions[Number(qi)];
      if (!q) return;
      if (action === 'mock-pick') {
        if (mockSubmitted(m)) return;
        if (!m.startedAt) m.startedAt = Date.now();
        q.picked = q.picked === Number(val) ? null : Number(val);
      } else if (action === 'mock-self') {
        if (q.result) return;
        q.result = val;
        if (val === 'wrong') mockWrong(m, q);
      } else {
        if (q.result === 'wrong') state.wrongs = state.wrongs.filter((w) => !(w.kind === 'mock' && w.note === q.q));
        q.result = 'bad';
      }
      break;
    }
    case 'mock-submit': {
      const m = mockById(id);
      if (!m || mockSubmitted(m)) return;
      const blank = m.questions.filter((q) => (q.type === '객관식' ? !q.picked : !(q.written || '').trim())).length;
      if (blank && !confirm(`아직 안 푼 문제가 ${blank}개 있어요. 그래도 제출할까요?`)) return;
      m.submitted = true;
      m.questions.forEach((q) => {
        if (q.type !== '객관식' || q.result) return;
        q.result = q.picked === q.answer ? 'right' : 'wrong';
        if (q.result === 'wrong') mockWrong(m, q);
      });
      toast(m.questions.some((q) => q.type !== '객관식') ? '선택형을 채점했어요. 서답형은 모범 답안과 비교해서 ○△✕를 눌러 주세요.' : `채점했어요: ${mockScore(m).score}점`);
      break;
    }
    case 'mock-print':
      document.body.classList.add('printing-mock');
      window.print();
      setTimeout(() => document.body.classList.remove('printing-mock'), 500);
      return;
    case 'popup-open':
      ui.popup = true;
      changed = false;
      break;
    case 'popup-close':
      ui.popup = false;
      ui.askOpen = false;
      changed = false;
      break;
    case 'confirm-day': {
      const msg = confirmDay(id);
      ui.askOpen = false;
      ui.popup = true;
      ui.popupStage = '';
      if (msg) toast(msg);
      break;
    }
    case 'books-open':
      ui.booksOpen = true;
      changed = false;
      break;
    case 'books-close':
      ui.booksOpen = false;
      changed = false;
      break;
    case 'size-open':
      ui.sizeOpen = true;
      changed = false;
      break;
    case 'size-close':
      ui.sizeOpen = false;
      changed = false;
      break;
    case 'ask-open':
      ui.askOpen = true;
      changed = false;
      break;
    case 'popup-recall':
      ui.popupStage = 'recall';
      changed = false;
      break;
    case 'goal-recommend': {
      const msg = addRecommendedGoal();
      if (msg) toast(msg);
      break;
    }
    case 'goal-del': {
      const g = (state.goals || []).find((x) => x.id === id);
      if (!g || !confirm(`${g.name}을(를) 지울까요? 넣은 책도 함께 빠져요.`)) return;
      state.goals = state.goals.filter((x) => x.id !== id);
      state.materials.forEach((m) => { if (m.goalId === id) m.archived = true; });
      refreshUntouchedPlan();
      break;
    }
    case 'reveal':
      ui.revealed = id;
      changed = false;
      break;
    case 'open-task':
      ui.openForm = ui.openForm === id ? null : id;
      changed = false;
      break;
    case 'done-task': {
      const task = findTask(id);
      if (!task) return;
      completeTask(task, { amount: task.amount, minutes: task.minutes });
      toast('잘했어요!');
      break;
    }
    case 'log-ok':
    case 'log-miss': {
      const l = state.logs.find((x) => x.id === id);
      if (l) advance(l, LOG_INTERVALS, action === 'log-ok');
      ui.revealed = null;
      break;
    }
    case 'wrong-ok':
    case 'wrong-miss': {
      const w = state.wrongs.find((x) => x.id === id);
      if (w) advance(w, WRONG_INTERVALS, action === 'wrong-ok');
      ui.revealed = null;
      toast(action === 'wrong-ok' ? '좋아요! 다음엔 더 나중에 나와요.' : '2일 뒤에 다시 나와요.');
      break;
    }
    case 'log-del':
      if (!confirm('이 카드를 지울까요?')) return;
      state.logs = state.logs.filter((x) => x.id !== id);
      break;
    case 'ai-ok':
      ai.report = null;
      ai.undo = null;
      changed = false;
      break;
    case 'ai-undo':
      if (ai.undo) state = Object.assign(freshState(), JSON.parse(ai.undo));
      ai.report = null;
      ai.undo = null;
      toast('사진으로 정리한 내용을 되돌렸어요.');
      break;
    case 'book-open':
      ui.openBook = ui.openBook === id ? null : id;
      changed = false;
      break;
    case 'book-progress-unused': {
      const m = materialById(id);
      if (!m) return;
      m.done = Math.round((m.total || 0) * Number(el.dataset.v));
      ui.openBook = null;
      refreshUntouchedPlan();
      toast('진도를 고쳤어요.');
      break;
    }
    case 'book-remove': {
      const m = materialById(id);
      if (!m || !confirm(`${m.name}을(를) 목록에서 뺄까요? 기록은 남아요.`)) return;
      m.archived = true;
      ui.openBook = null;
      refreshUntouchedPlan();
      break;
    }
    case 'proj-stage': {
      const p = state.projects.find((x) => x.id === id);
      if (p) p.stage = Math.min(PROJECT_STAGES.length - 1, Math.max(0, p.stage + Number(el.dataset.d)));
      break;
    }
    case 'proj-del':
      if (!confirm('이 수행평가를 삭제할까요?')) return;
      state.projects = state.projects.filter((x) => x.id !== id);
      break;
    case 'export': {
      const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `공부루틴-백업-${today()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return;
    }
    case 'reset':
      if (!confirm('정말 모든 기록을 지울까요? 먼저 백업 파일을 받아 두는 걸 권해요.')) return;
      state = freshState();
      ui.tab = 'today';
      break;
    default:
      return;
  }
  if (changed) await save();
  await render();
});

document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (d.matches && d.matches('details.subject-syl')) {
    if (d.open) ui.openSubject = d.dataset.subject;
    else if (ui.openSubject === d.dataset.subject) ui.openSubject = null;
  }
}, true);

// 서답형 답: 쓰는 동안은 다시 그리지 않고 저장만 한다
let mockWriteTimer = null;
document.addEventListener('input', (e) => {
  const el = e.target.closest && e.target.closest('.mock-write');
  if (!el) return;
  const [mid, qi] = el.dataset.mock.split(':');
  const m = mockById(mid);
  const q = m && m.questions[Number(qi)];
  if (!q || mockSubmitted(m)) return;
  if (!m.startedAt) m.startedAt = Date.now();
  q.written = el.value;
  clearTimeout(mockWriteTimer);
  mockWriteTimer = setTimeout(() => save(), 800);
});

document.addEventListener('change', async (e) => {
  const el = e.target;
  const action = el.dataset.action;
  if (!action) return;

  if (action === 'push-time') {
    if (window.cloud && window.cloud.setPushTime && await window.cloud.setPushTime(el.value)) render();
    return;
  }
  if (action === 'guess-toggle') {
    state.settings.useGuess = el.checked;
    if (el.checked) applyGuesses();
    else clearGuesses();
    refreshUntouchedPlan();
    await save();
    render();
    toast(el.checked ? '예상 범위로 계획을 짰어요.' : '예상 범위를 껐어요.');
    return;
  }
  if (action === 'ai-photos') {
    if (el.files && el.files.length) {
      const files = Array.from(el.files);
      el.value = ''; // 같은 사진을 다시 골라도 다시 읽게
      runPhotos(files);
    }
    return;
  }
  if (action === 'exam-date') {
    const s = subjectById(el.dataset.id);
    if (!s) return;
    s.examDate = el.value;
    s.dateGuess = false;
    const dates = state.subjects.map((x) => x.examDate).filter(Boolean).sort();
    if (dates.length) state.settings.examDate = dates[0];
    refreshUntouchedPlan();
    await save();
    renderWhenIdle();
    return;
  }
  if (action === 'exam-range') {
    const s = subjectById(el.dataset.id);
    if (!s) return;
    s.examRange = el.value.trim();
    await save();
    return;
  }
  if (action === 'proj-field') {
    const p = state.projects.find((x) => x.id === el.dataset.id);
    if (p) p[el.dataset.field] = el.value;
    await save();
    return;
  }
  if (action === 'proj-version') {
    const p = state.projects.find((x) => x.id === el.dataset.id);
    if (p) p.versions[el.dataset.v] = el.checked;
    await save();
    return;
  }
  if (action === 'import') {
    const file = el.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!data || !Array.isArray(data.logs)) throw new Error('형식 오류');
      if (!confirm('지금 기록을 백업 파일 내용으로 바꿀까요?')) return;
      state = Object.assign(freshState(), data);
      await save();
      toast('불러왔어요.');
    } catch (err) {
      toast('백업 파일을 읽을 수 없어요.');
      return;
    }
    await render();
  }
});

document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const f = new FormData(form);
  const kind = form.dataset.form;
  const t = today();
  let msg = '저장했어요.';

  if (kind === 'setup') {
    const first = f.get('examDate') || '';
    if (first && first !== state.settings.examDate) {
      // 과목별 날짜가 예상이거나 비어 있으면 새 첫날로 옮긴다. 진짜로 넣은 과목 날짜는 그대로
      state.subjects.forEach((x) => {
        if (!x.examDate || x.dateGuess) {
          x.examDate = first;
          x.dateGuess = false;
        }
      });
    }
    state.settings.examDate = first || state.settings.examDate || '';
    readSchedule(f);
    state.materials.forEach((m) => {
      m.archived = !f.get(`use-${m.id}`);
      if (m.mode === 'weekly') return;
      if (!m.total) {
        m.total = DEFAULT_TOTAL[m.unit] || 100;
        m.approxTotal = true;
      }
      const prog = f.get(`prog-${m.id}`);
      if (prog !== null) m.done = Math.round(m.total * num(prog));
      m.startDone = m.done || 0;
      m.created = t;
    });
    state.subjects.forEach((s) => {
      const name = (f.get(`add-${s.id}`) || '').trim();
      if (name) addBook(s, name, null, null);
    });
    state.setupDone = true;
    ui.setup = false;
    delete state.plans[t];
    ui.tab = 'today';
    state.welcome = false;
    msg = '계획을 만들었어요. 오늘 할 공부부터 시작해요.';
    window.scrollTo(0, 0);
  } else if (kind === 'task') {
    const task = findTask(form.dataset.id);
    if (!task) return;
    const wrongRaw = f.get('wrong');
    msg = completeTask(task, {
      amount: task.type === 'project' ? 1 : num(f.get('amount')),
      minutes: num(f.get('minutes')),
      wrong: wrongRaw === null || wrongRaw === '' ? null : num(wrongRaw),
      nextRange: (f.get('nextRange') || '').trim(),
      advance: !!f.get('advance'),
      drowsy: task.drowsyHint || 0,
    });
    delete task.drowsyHint;
    ui.openForm = null;
  } else if (kind === 'replan') {
    replan(num(f.get('minutes'), 60), state.plans[t].condition || '보통');
    msg = '남은 시간에 맞춰 다시 짰어요.';
  } else if (kind === 'book-edit') {
    const m = materialById(form.dataset.id);
    if (!m) return;
    if (m.mode === 'weekly') {
      m.weekly = Math.max(0, num(f.get('weekly'), m.weekly));
    } else {
      const from = Math.max(0, num(f.get('from'), 1));
      const to = Math.max(from, num(f.get('to'), from));
      m.rangeFrom = from;
      m.total = to - from + 1;
      m.approxTotal = false;
      const atRaw = f.get('at');
      m.done = atRaw === '' || atRaw === null ? 0 : Math.max(0, Math.min(m.total, num(atRaw) - from + 1));
    }
    const role = f.get(`role-${m.id}`);
    if (role) m.role = role;
    nextPassIfDone(m);
    ui.openBook = null;
    refreshUntouchedPlan();
  } else if (kind === 'goal') {
    const start = f.get('start');
    const end = f.get('end');
    if (!start || !end || end < start) {
      toast('끝 날짜가 시작보다 뒤여야 해요.');
      return;
    }
    state.goals = state.goals || [];
    state.goals.push({ id: uid(), name: (f.get('name') || '선행').trim(), start, end, minutes: readTime(f, 'minutes', 0) });
    msg = '계획을 만들었어요. 이제 이 기간에 끝낼 책을 넣어 주세요.';
  } else if (kind === 'checkin') {
    const feel = f.get('feel');
    if (!feel) {
      toast('오늘 계획은 어땠는지 하나 골라 주세요.');
      return;
    }
    msg = applyCheckin(feel, f.getAll('hard'), num(f.get('tomorrow'), 0));
    ui.showCheckin = false;
  } else if (kind === 'range-paste') {
    ui.rangeText = f.get('text') || '';
    ui.rangePreview = parseRangeText(ui.rangeText);
    await render();
    return;
  } else if (kind === 'range-manual') {
    state.subjects.forEach((x) => {
      const date = f.get(`date-${x.id}`) || '';
      const from = num(f.get(`from-${x.id}`), 0);
      const to = num(f.get(`to-${x.id}`), 0);
      const memo = (f.get(`memo-${x.id}`) || '').trim();
      // 예상 날짜를 그대로 두었으면 예상으로 남기고, 바꾼 날짜는 진짜 날짜로 저장한다
      // (예상으로 남아 있으면 다음에 앱을 열 때 예상 날짜로 되돌아간다)
      if (date && !(x.dateGuess && date === x.examDate)) {
        x.examDate = date;
        x.dateGuess = false;
      }
      if ((from && to) || memo) setSubjectRange(x, { date: x.dateGuess ? '' : date, from, to, memo });
    });
    afterRangeChange();
    ui.rangeOpen = false;
    msg = '시험 범위를 저장했어요. 계획표가 다시 계산됐어요.';
  } else if (kind === 'goal-time') {
    const g = (state.goals || []).find((x) => x.id === form.dataset.id);
    if (!g) return;
    g.minutes = readTime(f, 'minutes', 0);
    const plan = state.plans[t];
    if (plan && plan.tasks.every((x) => x.status === 'todo')) delete state.plans[t];
    msg = g.minutes ? `이 기간은 하루 ${hm(g.minutes)}로 계획할게요.` : '평소 시간대로 계획할게요.';
  } else if (kind === 'goal-book') {
    const g = (state.goals || []).find((x) => x.id === form.dataset.id);
    const s = subjectById(f.get('subjectId'));
    const name = (f.get('name') || '').trim();
    if (!g || !s || !name) return;
    const from = Math.max(0, num(f.get('from'), 1));
    const to = num(f.get('to'), 0);
    const m = addBook(s, name, f.get('unit') === '쪽' ? '쪽' : '문제', to > from ? to - from + 1 : null);
    m.rangeFrom = from;
    m.goalId = g.id;
    m.created = g.start < t ? t : g.start;
    refreshUntouchedPlan();
    msg = `${name}을(를) ${g.name}에 넣었어요.`;
  } else if (kind === 'add-book') {
    const name = (f.get('name') || '').trim();
    const s = subjectById(form.dataset.id);
    if (!name || !s) return;
    addBook(s, name, null, null);
    refreshUntouchedPlan();
    msg = `${name}을(를) 추가했어요. "책 분량 맞추기"에서 범위를 넣으면 하루 양이 맞춰져요.`;
  } else if (kind === 'log') {
    state.logs.push({
      id: uid(), created: Date.now(), date: t, subject: f.get('subject'), kind: '수업', text: '',
      q: (f.get('q') || '').trim(), a: (f.get('a') || '').trim(), step: 0, due: addDays(t, LOG_INTERVALS[0]), history: [],
    });
    msg = '카드를 만들었어요. 내일 "오늘 떠올릴 것"에 나와요.';
  } else if (kind === 'project') {
    state.projects.push({
      id: uid(), title: f.get('title').trim(), subjectId: f.get('subjectId'), due: f.get('due'), stage: 0,
      versions: {}, question: '', role: '', limits: '', nextQuestion: '', memo: '',
    });
    refreshUntouchedPlan();
    msg = '추가했어요.';
  } else if (kind === 'time') {
    readSchedule(f);
    refreshUntouchedPlan();
    msg = '저장했어요. 요일과 과목 균형에 맞춰 계획을 다시 짰어요.';
  } else if (kind === 'ai') {
    state.settings.aiUrl = (f.get('aiUrl') || '').trim();
    state.settings.aiCode = (f.get('aiCode') || '').trim();
  } else if (kind === 'my-key') {
    const key = (f.get('key') || '').trim();
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) {
      toast('sk-ant-로 시작하는 키를 그대로 붙여 넣어 주세요.');
      return;
    }
    setMyKey(key);
    toast('이 기기에 키를 저장했어요. 이제 사진을 읽을 수 있어요.');
    render();
    return;
  } else if (kind === 'auth-login' || kind === 'auth-signup') {
    if (!window.cloud || !window.cloud.logIn) return;
    const id = (f.get('id') || '').trim().toLowerCase();
    const password = f.get('password') || '';
    ui.authId = id; // 비밀번호를 틀려도 아이디는 남겨 둔다
    if (kind === 'auth-signup') {
      if (password !== f.get('password2')) {
        toast('비밀번호 두 번이 서로 달라요.');
        return;
      }
      const invite = (f.get('invite') || '').trim();
      if (await window.cloud.signUp(id, password, invite, (f.get('recovery') || '').trim()) && invite) {
        state.settings.aiCode = invite; // 서버 AI를 쓸 때도 같은 코드
        await save();
      }
    } else {
      await window.cloud.logIn(id, password);
    }
    render();
    return;
  } else if (kind === 'book-sizes') {
    let n = 0;
    sizeBooks().forEach((m) => {
      const from = num(f.get(`from-${m.id}`), 0);
      const to = num(f.get(`to-${m.id}`), 0);
      if (!from || !to || to < from) return;
      const at = m.done ? (m.rangeFrom || 1) + m.done - 1 : 0; // 지금까지 푼 번호·쪽
      m.rangeFrom = from;
      m.total = to - from + 1;
      m.approxTotal = false;
      m.done = at ? Math.max(0, Math.min(m.total, at - from + 1)) : 0;
      n += 1;
    });
    if (!n) {
      toast('처음과 끝 번호를 넣은 책이 없어요.');
      return;
    }
    if (!sizeBooks().length) ui.sizeOpen = false;
    refreshUntouchedPlan();
    msg = `${n}권 분량을 넣었어요. 하루 분량과 시간 계산을 다시 했어요.`;
  } else if (kind === 'auth-forgot') {
    ui.authId = (f.get('id') || '').trim().toLowerCase();
    if (window.cloud && window.cloud.sendReset && await window.cloud.sendReset(ui.authId)) ui.authMode = 'login';
    render();
    return;
  } else if (kind === 'auth-recovery') {
    if (window.cloud && window.cloud.setRecovery && await window.cloud.setRecovery(f.get('email'))) ui.recoveryOpen = false;
    render();
    return;
  } else if (kind === 'auth-password') {
    if (window.cloud && await window.cloud.changePassword(f.get('old') || '', f.get('password') || '')) ui.pwOpen = false;
    render();
    return;
  } else {
    return;
  }
  await save();
  toast(msg);
  await render();
});

// ---------- 시작 ----------

(async () => {
  await load();
  try {
    // 하루 처음 열 때, 그리고 4시 반 알림을 눌러서 열었을 때
    // "오늘 봤다"는 표시는 화면에 실제로 띄웠을 때 남긴다 (새 버전으로 바로 다시 열려도 놓치지 않게)
    if (localStorage.getItem(POPUP_KEY) !== today() || /[?&]from=push/.test(location.search)) ui.popup = true;
    if (!localStorage.getItem(AI_ASK_KEY)) ui.aiAsk = true; // 이 기기에서 한 번도 답하지 않았을 때만
  } catch (e) {
    ui.popup = true;
  }
  markReady();
  await render();
  if (window.drowsy) window.drowsy.resume();
  initAi();
  if (!window.DEMO_STATE && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    // 새 버전이 자리 잡으면 한 번 새로 연다. 처음 설치할 때는 새로 열지 않는다
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    // 팝업을 보고 있거나 글을 쓰는 중이면 바로 새로 열지 않고, 앱을 내렸을 때 새로 연다
    // (화면의 코드는 이미 새 버전이라 급하지 않다)
    let waiting = false;
    const busyNow = () => !!document.getElementById('popup').innerHTML.trim()
      || ['INPUT', 'TEXTAREA', 'SELECT'].includes((document.activeElement || {}).tagName);
    const reloadNow = () => {
      if (reloaded) return;
      reloaded = true;
      location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      if (busyNow()) waiting = true;
      else reloadNow();
    });
    document.addEventListener('visibilitychange', () => {
      if (waiting && document.visibilityState === 'hidden') reloadNow();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // 홈 화면 앱은 닫지 않고 다시 켜는 일이 많아서, 화면에 돌아올 때마다 새 버전을 확인한다
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch(() => {});
  }
})();
