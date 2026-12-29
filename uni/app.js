'use strict';
// ---------- 진학 길잡이 ----------
// 공부 루틴과 따로 쓰는 앱. 내 내신 평균, 목표 계산, 입시 달력, 수시 전형 지도, 나에게 맞는 전형 찾기, 고1 할 일.
// - 사실 자료(숫자·일정·전형 설명)는 data.js에 있다.
// - 성적은 이 기기(localStorage)에만 저장한다. 로그인·동기화·AI 없음.
// - 예시 모드는 가짜 성적을 화면에만 보여 주고 진짜 저장은 건드리지 않는다.
// - 참고용이다. 합격 예측이 아니다.
(function () {
  const D = window.UNI_DATA;
  const SEMS = ['1-1', '1-2', '2-1', '2-2', '3-1', '3-2'];
  const SUSI_SEMS = SEMS.slice(0, 5); // 3-2는 대개 수시에 안 들어간다
  const GOALS = [1.3, 1.5, 1.8, 2.0, 2.5, 3.0];
  const GROUPS = ['국어', '영어', '수학', '사회', '과학'];
  const SYM = ['○', '△', '●'];
  const FILTERS = ['전체', '교과', '종합', '논술', '실기'];

  // ---------- 저장 (이 기기 안에만) ----------
  // 공부 루틴(IndexedDB 'study-routine')과 겹치지 않는 이름
  const STORE_KEY = 'uni-guide-state';
  let real = loadReal();
  let demo = /[?&]demo=1\b/.test(location.search) ? demoState() : null;
  let state = demo || real;

  function loadReal() {
    try {
      const v = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (v && typeof v === 'object') return v;
    } catch (e) { /* 못 읽으면 빈 상태로 */ }
    return { grades: {}, uniGoal: null, uniQuiz: null, uniTodo: {} };
  }

  function save() {
    if (demo) return; // 예시 모드는 저장하지 않는다
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(real));
    } catch (e) {
      toast('저장하지 못했어요. 개인정보 보호 모드인지 확인해 주세요.');
    }
  }

  // 예시용 가짜 성적 (실제 학생 기록 아님)
  function demoState() {
    const g = (name, credit, grade, ach) => ({ name, credit, grade, ach });
    return {
      grades: {
        '1-1': [g('공통국어1', 4, 2, 'A'), g('공통수학1', 4, 2, 'A'), g('공통영어1', 4, 1, 'A'), g('통합사회1', 4, 2, 'A'),
          g('통합과학1', 4, 3, 'B'), g('한국사1', 3, 1, 'A'), g('과학탐구실험1', 1, null, 'A')],
        '1-2': [g('공통국어2', 4, 2, 'A'), g('공통수학2', 4, 3, 'B'), g('공통영어2', 4, 1, 'A'), g('통합사회2', 4, 1, 'A'),
          g('통합과학2', 4, 2, 'A'), g('한국사2', 3, 2, 'A'), g('과학탐구실험2', 1, null, 'A')],
      },
      uniGoal: 1.8,
      uniQuiz: null,
      uniTodo: { 't-grade': true },
      target: { key: 'yonsei-soc' },
    };
  }

  // ---------- 작은 도구 ----------

  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function toKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function today() {
    return toKey(new Date());
  }
  function parse(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function diffDays(from, to) {
    return Math.round((parse(to) - parse(from)) / 86400000);
  }
  function prettyDate(key) {
    const d = parse(key);
    return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
  }
  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  // 화면에만 쓰는 상태 (저장하지 않는다)
  const u = {
    sem: '1-1', editing: false, draft: null,
    openRoute: null, nineOpen: false,
    quizStep: null, quizAns: null,
    filter: '전체',
  };

  // ---------- 계산 ----------

  function grades() {
    if (!state.grades || typeof state.grades !== 'object') state.grades = {};
    return state.grades;
  }

  // 국·영·수·사·과 자동 분류. 한국사는 사회 묶음이 아니라 기타 (전체 평균에는 들어간다)
  function groupOf(name) {
    const n = String(name || '').replace(/\s/g, '');
    if (!n) return '기타';
    if (/한국사/.test(n)) return '기타';
    if (/과학|물리|화학|생명|지구|융합과학/.test(n)) return '과학';
    if (/영어|영미/.test(n)) return '영어';
    if (/국어|문학|화법|독서|작문|언어와매체|매체/.test(n)) return '국어';
    if (/수학|대수|미적분|확률|기하|경제수학/.test(n)) return '수학';
    if (/사회|지리|윤리|정치|경제|법|세계사|동아시아사|역사|도덕/.test(n)) return '사회';
    return '기타';
  }

  function hasGrade(r) {
    return r && r.grade != null && r.grade !== '' && Number(r.grade) >= 1 && Number(r.grade) <= 5 && Number(r.credit) > 0;
  }

  // 평균 = Σ(등급×학점) / Σ학점. 등급 없는 과목(성취도만)은 뺀다
  function sumOf(rows) {
    let s = 0;
    let c = 0;
    rows.filter(hasGrade).forEach((r) => {
      s += Number(r.grade) * Number(r.credit);
      c += Number(r.credit);
    });
    return { s, c, avg: c ? s / c : null };
  }

  function allRows(sems) {
    const g = grades();
    return (sems || SEMS).reduce((a, k) => a.concat(g[k] || []), []);
  }

  function semAvg(k) {
    return sumOf(grades()[k] || []).avg;
  }

  function overallAvg() {
    return sumOf(allRows()).avg;
  }

  function groupAvgs() {
    const rows = allRows();
    const out = {};
    GROUPS.forEach((name) => { out[name] = sumOf(rows.filter((r) => groupOf(r.name) === name)).avg; });
    return out;
  }

  function fmt(v) {
    return v == null ? '-' : v.toFixed(2);
  }

  // 목표까지 남은 학기 필요 평균 (수시 기준 3-1까지 5학기)
  function goalCalc() {
    const goal = Number(state.uniGoal) || null;
    const done = SUSI_SEMS.filter((k) => sumOf(grades()[k] || []).c > 0);
    const { s, c } = sumOf(allRows(done));
    const left = SUSI_SEMS.length - done.length;
    if (!goal || !c) return { goal, done: done.length, left, need: null };
    if (!left) return { goal, done: done.length, left, need: null, final: s / c };
    const remC = (c / done.length) * left;
    const need = (goal * (c + remC) - s) / remC;
    return { goal, done: done.length, left, need };
  }

  // 5등급 평균 → 상위 몇 % → 예전 9등급 대략. 각 등급 구간의 가운데를 선으로 잇는다
  function nineOf(avg) {
    const cum = D.grade5Cum;
    const mids = cum.map((x, i) => ((i ? cum[i - 1] : 0) + x) / 2); // 5, 22, 50, 78, 95
    const a = Math.min(5, Math.max(1, avg));
    const i = Math.min(3, Math.floor(a - 1));
    const p = mids[i] + (mids[i + 1] - mids[i]) * (a - 1 - i);
    const g9 = (x) => D.grade9Cum.findIndex((c) => Math.max(0.1, Math.min(100, x)) <= c) + 1;
    return { p, g: g9(p), lo: g9(p - 3), hi: g9(p + 3) };
  }

  function sunDays() {
    return diffDays(today(), D.suneung);
  }

  // ---------- 화면 조각 ----------

  function topBar() {
    const left = sunDays();
    const dd = document.getElementById('dday');
    dd.hidden = left < 0;
    dd.textContent = `수능 D-${left || 'Day'}`;
  }

  function hasAny(st) {
    return Object.keys(st.grades || {}).some((k) => (st.grades[k] || []).length) || !!st.uniGoal || !!st.uniQuiz || !!st.winter || !!st.target || Object.keys(st.uniTodo || {}).length > 0;
  }

  function banner() {
    if (demo) return '<div class="uni-demo-bar"><span>예시 화면이에요. 가짜 성적이라 저장되지 않아요.</span><button class="btn" data-action="uni-demo-off">예시 끄기</button></div>';
    if (hasAny(real)) return '';
    return `
      <section class="card uni-welcome">
        <h2>진학 길잡이</h2>
        <p>내 내신 평균, 목표까지 남은 학기, 수시 전형 8가지를 한 화면에서 봐요.</p>
        <button class="btn primary wide" data-action="uni-demo-on">예시로 둘러보기</button>
        <p class="meta" style="margin-top:8px">예시는 가짜 성적이에요. 내 성적은 아래 "성적 넣기"로 넣어요.</p>
      </section>`;
  }

  function glance() {
    const avg = overallAvg();
    const g = goalCalc();
    const left = sunDays();
    let goalText = '<strong>-</strong><small>목표 고르기 ›</small>';
    if (g.goal && g.need != null) {
      const big = g.need < 1 ? '어려워요' : g.need > 5 ? '넉넉해요' : g.need.toFixed(1);
      goalText = `<strong>${big}</strong><small>목표 ${g.goal.toFixed(1)} · 남은 ${g.left}학기</small>`;
    }
    else if (g.goal && g.final != null) goalText = `<strong>${g.final.toFixed(2)}</strong><small>목표 ${g.goal.toFixed(1)} · 수시 학기 끝</small>`;
    else if (g.goal) goalText = `<strong>${g.goal.toFixed(1)}</strong><small>성적을 넣으면 계산돼요</small>`;
    return `
      <section class="glance uni-glance">
        <button class="glance-item glance-btn" data-action="uni-scroll" data-id="uni-grades"><span>내 내신 평균</span><strong>${fmt(avg)}</strong><small>${avg == null ? '성적 넣기 ›' : '5등급제'}</small></button>
        <button class="glance-item glance-btn" data-action="uni-scroll" data-id="uni-goal"><span>남은 학기 필요</span>${goalText}</button>
        <button class="glance-item glance-btn" data-action="uni-scroll" data-id="uni-cal"><span>수능까지</span><strong>${left >= 0 ? `D-${left || 'Day'}` : '끝'}</strong><small>${prettyDate(D.suneung)}</small></button>
      </section>
      <p class="uni-note">참고용 · 합격 예측 아님</p>`;
  }

  function semChips() {
    return `<div class="chips uni-sems">${SEMS.map((k) => {
      const a = semAvg(k);
      const n = (grades()[k] || []).length;
      return `<button class="chip-btn${u.editing && u.sem === k ? ' on' : ''}" data-action="uni-sem" data-id="${k}">${k}${n ? ` · ${a == null ? '성취도' : a.toFixed(2)}` : ''}</button>`;
    }).join('')}</div>`;
  }

  function gradeCard() {
    const avg = overallAvg();
    const ga = groupAvgs();
    return `
      <section class="card" id="uni-grades">
        <h2>내 내신</h2>
        <div class="uni-num"><strong>${fmt(avg)}</strong><span class="meta">전 과목 평균 · 등급 없는 과목은 빼고 계산</span></div>
        <div class="uni-stat">${GROUPS.map((x) => `<div><span>${x}</span><strong>${fmt(ga[x])}</strong></div>`).join('')}</div>
        ${semChips()}
        ${u.editing ? editor() : '<button class="btn primary wide uni-open" data-action="uni-edit">성적 넣기</button>'}
      </section>`;
  }

  function opts(list, sel) {
    return list.map(([v, l]) => `<option value="${v}"${String(sel) === String(v) ? ' selected' : ''}>${l}</option>`).join('');
  }

  function editor() {
    const rows = u.draft || [];
    return `
      <div class="inline-form uni-editor">
        <p class="sub">${u.sem} 성적 · 학기 칩을 눌러 다른 학기로 바꿔요.</p>
        <datalist id="uni-names">${D.subjectNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        ${rows.map((r, i) => `
          <div class="uni-subj">
            <input list="uni-names" data-uni="${i}:name" value="${esc(r.name || '')}" placeholder="과목명 (고르거나 쓰기)" aria-label="과목명">
            <div class="uni-subj-sel">
              <select data-uni="${i}:credit" aria-label="학점">${opts([1, 2, 3, 4].map((x) => [x, `${x}학점`]), r.credit)}</select>
              <select data-uni="${i}:grade" aria-label="등급">${opts([[1, '1등급'], [2, '2등급'], [3, '3등급'], [4, '4등급'], [5, '5등급'], ['', '등급 없음']], r.grade == null ? '' : r.grade)}</select>
              <select data-uni="${i}:ach" aria-label="성취도">${opts([['', '성취도'], ['A', 'A'], ['B', 'B'], ['C', 'C'], ['D', 'D'], ['E', 'E']], r.ach || '')}</select>
              <button class="btn bad uni-del" data-action="uni-row-del" data-id="${i}" aria-label="이 과목 지우기">지우기</button>
            </div>
          </div>`).join('') || '<p class="empty">아직 과목이 없어요. 아래 버튼으로 넣어 주세요.</p>'}
        <div class="actions uni-edit-actions">
          <button class="btn" data-action="uni-row-add">+ 과목 추가</button>
          ${u.sem.startsWith('1-') ? '<button class="btn" data-action="uni-basics">고1 기본 과목 불러오기</button>' : ''}
        </div>
        <p class="meta">체육·예술·과학탐구실험·교양처럼 성취도만 나오는 과목은 "등급 없음"으로 두면 평균에서 빠져요.</p>
        <div class="actions uni-edit-actions">
          <button class="btn primary" data-action="uni-save">저장</button>
          <button class="btn" data-action="uni-cancel">닫기</button>
        </div>
      </div>`;
  }

  function goalCard() {
    const g = goalCalc();
    let msg = '<p class="sub">목표를 고르면 남은 학기에 필요한 평균을 계산해요.</p>';
    if (g.goal && g.need == null && g.final == null) msg = '<p class="sub">성적을 넣으면 계산돼요.</p>';
    else if (g.final != null) msg = `<p class="sub">수시 학기(3-1까지) 성적이 다 들어갔어요. 최종 ${g.final.toFixed(2)}등급.</p>`;
    else if (g.need != null) {
      if (g.need < 1) msg = '<p class="uni-big warn-text">남은 학기 전부 1등급이어도 어려워요</p>';
      else if (g.need > 5) msg = '<p class="uni-big good-text">이미 넉넉해요</p>';
      else msg = `<p class="uni-big">남은 ${g.left}학기 평균 <strong>${g.need.toFixed(1)}등급</strong>이 필요해요</p>`;
    }
    return `
      <section class="card" id="uni-goal">
        <h2>목표 계산</h2>
        <div class="chips">${GOALS.map((x) => `<button class="chip-btn uni-pick${Number(state.uniGoal) === x ? ' on' : ''}" data-action="uni-goal" data-id="${x}">${x.toFixed(1)}</button>`).join('')}</div>
        ${msg}
        <p class="meta">3학년 2학기는 대개 수시에 안 들어가서, 3-1까지 5학기로 계산해요. 남은 학기 학점은 지금까지 학기 평균 학점으로 잡아요.</p>
      </section>`;
  }

  // ---------- 목표 대학 ----------
  // 자료는 data.js의 targets. 대학별 점수 계산은 score가 있는 목표만 (지금은 연세대 사회학과).

  function targetOf() {
    const t = state.target;
    if (!t) return null;
    if (t.key === 'custom') return t;
    return D.targets.find((x) => x.key === t.key) || null;
  }

  // 예전 9등급 평균 → 5등급 대략 (회사 추정). nineOf의 반대 방향: 각 등급 구간의 가운데를 선으로 잇는다
  function fiveOf(avg9) {
    const mids = (cum) => cum.map((x, i) => ((i ? cum[i - 1] : 0) + x) / 2);
    const m9 = mids(D.grade9Cum);
    const m5 = mids(D.grade5Cum);
    const a = Math.min(9, Math.max(1, avg9));
    const i = Math.min(7, Math.floor(a - 1));
    const p = m9[i] + (m9[i + 1] - m9[i]) * (a - 1 - i);
    let v;
    if (p <= m5[0]) v = 1;
    else if (p >= m5[4]) v = 5;
    else {
      const j = m5.findIndex((x, k) => p >= x && p <= m5[k + 1]);
      v = j + 1 + (p - m5[j]) / (m5[j + 1] - m5[j]);
    }
    const lo = Math.max(1, v - 0.05).toFixed(1);
    const hi = Math.min(5, v + 0.05).toFixed(1);
    return { v, p, text: lo === hi ? `약 ${lo}` : `약 ${lo}~${hi}` };
  }

  // 대학식 교과 점수 (100점 만점). 3-1까지, 등급 있는 과목만. 성취도가 비면 계산 못 함
  function targetScore(tg) {
    const sc = tg.score;
    const done = SUSI_SEMS.filter((k) => sumOf(grades()[k] || []).c > 0);
    const rows = allRows(done);
    const graded = rows.filter(hasGrade);
    const missingAch = graded.filter((r) => sc.ach[r.ach] == null).length;
    const eCount = rows.filter((r) => !hasGrade(r) && r.ach === 'E').length;
    if (!graded.length) return { none: true, eCount };
    if (missingAch) return { missingAch, eCount };
    let s = 0;
    let c = 0;
    graded.forEach((r) => {
      s += (sc.grade[Number(r.grade)] + sc.ach[r.ach]) * Number(r.credit);
      c += Number(r.credit);
    });
    const left = SUSI_SEMS.length - done.length;
    const remC = left ? (c / done.length) * left : 0;
    const need = (T) => (remC ? (T * (c + remC) - s) / remC : null);
    return { s, c, avg: s / c, left, remC, need, eCount };
  }

  // 남은 학기 필요 점수를 쉬운 말로
  function needWords(tg, n) {
    const sc = tg.score;
    const ga = sc.grade[1] + sc.ach.A; // 1등급·A
    const gb = sc.grade[2] + sc.ach.A; // 2등급·A
    // 성취도 전부 A라고 보고 등급점수를 등급으로 되돌린다
    const g = n - sc.ach.A;
    const pts = [1, 2, 3, 4, 5].map((k) => sc.grade[k]);
    let grade = 1;
    if (g < pts[0]) {
      const k = pts.findIndex((x, i) => g <= x && g >= pts[i + 1]);
      grade = k < 0 ? 5 : k + 1 + (pts[k] - g) / (pts[k] - pts[k + 1]);
    }
    const mix = n > gb
      ? `남은 과목 10개 중 ${Math.ceil(((n - gb) / (ga - gb)) * 10)}개 이상 1등급·A, 나머지 2등급·A`
      : '남은 과목 대부분 2등급·A 이상';
    return `${mix} · 남은 학기 평균 약 ${grade.toFixed(1)}등급, 성취도 전부 A`;
  }

  function targetPicker() {
    const t = state.target;
    const d = u.tDraft || (t && t.key === 'custom' ? t : { univ: '', major: '', goal5: '' });
    return `
      <div class="chips">
        ${D.targets.map((x) => `<button class="chip-btn${t && t.key === x.key ? ' on' : ''}" data-action="uni-target" data-id="${x.key}">${esc(x.name)}</button>`).join('')}
        <button class="chip-btn${(t && t.key === 'custom') || u.tCustom ? ' on' : ''}" data-action="uni-target" data-id="custom">직접 넣기</button>
        ${t ? '<button class="chip-btn" data-action="uni-target" data-id="">안 고름</button>' : ''}
      </div>
      ${u.tCustom ? `
        <div class="inline-form uni-tform">
          <div class="uni-wdates">
            <label>대학<input data-t="univ" value="${esc(d.univ || '')}" placeholder="예: ○○대"></label>
            <label>학과<input data-t="major" value="${esc(d.major || '')}" placeholder="예: ○○학과"></label>
          </div>
          <label>목표 내신 평균 (5등급)<input type="number" inputmode="decimal" step="0.1" min="1" max="5" data-t="goal5" value="${esc(d.goal5 || '')}" placeholder="예: 1.5"></label>
          <p class="meta">넣은 평균은 위 '목표 계산'에 바로 연결돼요. 대학별 점수 계산은 아직 연세대 사회학과만 돼요.</p>
          <div class="actions uni-edit-actions">
            <button class="btn primary" data-action="uni-target-save">저장</button>
            <button class="btn" data-action="uni-target-cancel">닫기</button>
          </div>
        </div>` : ''}`;
  }

  function targetBody(tg) {
    if (tg.key === 'custom') {
      return `<p class="uni-big">${esc(tg.univ)} ${esc(tg.major)} · 목표 평균 <strong>${Number(tg.goal5).toFixed(1)}등급</strong></p>
        <p class="meta">목표 계산에 ${Number(tg.goal5).toFixed(1)}을 넣었어요. 위 '목표 계산'에서 남은 학기 필요 평균을 보세요.</p>`;
    }
    const r = targetScore(tg);
    const T = tg.target.score;
    let mine;
    if (r.none) mine = '<p class="sub">성적을 넣으면 연세대식 교과 점수를 계산해요.</p>';
    else if (r.missingAch) mine = `<p class="warn-text">성취도(A~E)도 넣어야 ${esc(tg.short)} 점수가 나와요. (성취도 빈 과목 ${r.missingAch}개)</p>`;
    else {
      mine = `<p class="uni-big">지금 내 ${esc(tg.short)} 추천형 교과 점수 <strong>${r.avg.toFixed(1)}점</strong> <span class="meta">/ 100</span></p>`;
      const n0 = r.need(T[0]);
      const n1 = r.need(T[1]);
      if (!r.left) mine += `<p class="meta">수시 학기(3-1까지) 성적이 다 들어갔어요. 목표 범위 ${T[0]}~${T[1]}점.</p>`;
      else if (r.avg >= T[0] && n0 <= r.avg) mine += `<p class="good-text">목표 범위(${T[0]}~${T[1]}점) 안이에요 → 지금 페이스 유지.</p>`;
      else if (n0 > 100) mine += `<p class="warn-text">남은 과목 전부 1등급·A여도 어려워요 (남은 ${r.left}학기 평균 ${n0.toFixed(1)}점 필요).</p><p class="warn-text">추천형은 어려워요 → 종합인재형·논술을 함께 보세요.</p>`;
      else {
        mine += `<p>남은 ${r.left}학기 평균 <strong>${n0.toFixed(1)}점</strong>${n1 <= 100 ? ` (범위 위쪽 ${T[1]}점까지는 ${n1.toFixed(1)}점)` : ''}이 필요해요.</p>
          <p class="meta">${esc(needWords(tg, n0))}</p>`;
      }
    }
    if (r.eCount) mine += `<p class="warn-text">${esc(tg.score.bNote)}</p>`;
    const res = tg.results.map((x) => `
      <li class="${x.official ? '' : 'uni-gray'}">
        <strong>${x.year} ${esc(x.route)}</strong> <span class="tag">${x.official ? '연세대 공식' : '집계 참고'}</span>
        <div class="meta">${x.n}명${x.rate && x.rate !== '-' ? ` · 경쟁률 ${esc(x.rate)}` : ''}${x.c50 != null ? ` · 50%컷 ${x.c50.toFixed(2)}` : ''} · 70%컷 ${x.c70.toFixed(2)}</div>
        <div class="meta">5등급으로 치면 ${fiveOf(x.c70).text} (70%컷)</div>
      </li>`).join('');
    return `
      <p class="meta">${esc(tg.basis)}</p>
      <div class="uni-tscore">
        ${mine}
        <p class="meta">목표 범위(회사 추정): 5등급 평균 ${tg.target.grade5[0].toFixed(1)}~${tg.target.grade5[1].toFixed(1)} + 성취도 전부 A ≈ ${T[0]}~${T[1]}점. 근거: ${esc(tg.target.why)}.</p>
        <p class="meta">점수 = 등급점수(1→70, 2→63, 3→45, 4→25, 5→0) + 성취도점수(A→30, B→27, C→20, D→10, E→0), 학점 가중평균. ${esc(tg.score.note)}</p>
      </div>
      <div class="uni-rules uni-warnbox"><strong>수능최저 주의</strong><p>${esc(tg.minimum)}</p></div>
      <details class="uni-tdetail"${u.tOpen ? ' open' : ''} data-t-open="1">
        <summary>전형별 인원·방법·수능최저</summary>
        <ul class="list">${tg.routes.map((x) => `<li class="item"><div><strong>${esc(x.name)}</strong> <span class="tag">${x.n}명</span><div class="meta">${esc(x.how)}</div><div class="meta">수능최저: ${esc(x.min)}</div></div></li>`).join('')}</ul>
        <p class="meta">${esc(tg.routeNote)}</p>
      </details>
      <h3>입시결과 (예전 9등급)</h3>
      <ul class="uni-results">${res}</ul>
      <p class="meta">${esc(tg.resultNote)} 9등급→5등급은 공식 환산표가 없어 회사가 추정한 범위예요.</p>
      <p class="meta">할 일은 아래 '고1 할 일'의 ${esc(tg.short)} 칸에 있어요.</p>
      <p class="meta">출처: ${tg.sources.map((s) => (s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>` : esc(s.name))).join(' · ')}</p>`;
  }

  function targetCard() {
    const tg = targetOf();
    return `
      <section class="card" id="uni-target">
        <h2>목표 대학</h2>
        ${targetPicker()}
        ${tg ? targetBody(tg) : '<p class="sub">목표 대학·학과를 고르면 남은 학기에 무엇이 필요한지 보여 줘요.</p>'}
        <p class="uni-note">참고용 · 합격 예측 아님</p>
      </section>`;
  }

  function calCard() {
    const t = today();
    const items = D.calendar.map((x) => Object.assign({}, x));
    items.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    const dateText = (x) => {
      const y = x.from.slice(0, 4);
      return `${y}. ${prettyDate(x.from)}${x.to ? ` ~ ${prettyDate(x.to)}` : ''}`;
    };
    return `
      <section class="card" id="uni-cal">
        <h2>입시 달력</h2>
        <p class="sub">${D.year}학년도 대입 (예정)</p>
        <ul class="list uni-cal">${items.map((x) => {
          const past = (x.to || x.from) < t;
          const dd = diffDays(t, x.from);
          return `<li class="item${past ? ' uni-past' : ''}"><div><strong>${esc(x.name)}</strong><div class="meta">${dateText(x)}</div></div>${!past && dd >= 0 ? `<span class="tag">D-${dd || 'Day'}</span>` : ''}</li>`;
        }).join('')}</ul>
        <p class="meta">언론 보도 기준 예정 일정이에요. 확정은 대교협 발표를 확인하세요.</p>
      </section>`;
  }

  function nineCard() {
    const avg = overallAvg();
    let body = '<p class="sub">성적을 넣으면 보여요.</p>';
    if (avg != null) {
      const n = nineOf(avg);
      body = `<p class="uni-big">내 평균 ${avg.toFixed(2)} → 대략 상위 ${Math.round(n.p)}% → 예전 9등급으로 <strong>약 ${n.g}등급</strong>${n.lo !== n.hi ? ` <span class="meta">(${n.lo}~${n.hi}등급 사이)</span>` : ''}</p>`;
    }
    const row = (cum) => cum.map((c, i) => `<span>${i + 1}등급 ~${c}%</span>`).join('');
    return `
      <details class="card fold uni-nine"${u.nineOpen ? ' open' : ''}>
        <summary>예전 9등급으로 치면 (참고)</summary>
        ${body}
        <p class="meta">5등급 누적</p><div class="uni-scale">${row(D.grade5Cum)}</div>
        <p class="meta">9등급 누적</p><div class="uni-scale">${row(D.grade9Cum)}</div>
        <p class="meta">등급 구간의 가운데를 이어 짐작한 값이에요. 대학이 환산하는 방식과 다릅니다.</p>
      </details>`;
  }

  function icons(look) {
    return `<span class="uni-icons">${D.looks.map((name, i) => `<span class="uni-ic${look[i] === 2 ? ' on' : look[i] === 1 ? ' half' : ''}">${name} ${SYM[look[i]]}</span>`).join('')}</span>`;
  }

  const f1 = (v) => Number(v).toFixed(1);

  function shareBars() {
    const sh = D.share;
    return `
      <div class="uni-share">
        <p class="meta">2028학년도 기준 수시 비중: 전국 ${f1(sh.susiAll)}% (${sh.susiAllPeople.toLocaleString()}명) · 수도권 약 ${f1(sh.susiMetro)}%. 정시는 전국 ${f1(sh.jeongsiAll)}%.</p>
        <p class="meta">수시 안에서 전형별 비중 (2028학년도 기준) <span class="uni-key"><i class="all"></i>전국 <i class="metro"></i>수도권</span></p>
        ${sh.rows.map((r) => `
          <div class="uni-bar-row">
            <span>${r.name}</span>
            <div>
              <div class="progress thin"><div style="width:${r.all}%"></div></div>
              ${r.metro != null ? `<div class="progress thin metro"><div style="width:${r.metro}%"></div></div>` : ''}
            </div>
            <small>${f1(r.all)}%${r.metro != null ? `<br>${f1(r.metro)}%` : ''}</small>
          </div>`).join('')}
      </div>`;
  }

  function routeCard() {
    return `
      <section class="card" id="uni-routes">
        <h2>수시 전형 지도</h2>
        <p class="sub">수시는 크게 8가지예요. 눌러서 펼쳐 보세요.</p>
        <div class="uni-rules">
          <strong>모든 전형 공통</strong>
          <ul>${D.rules.slice(0, 3).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
          <details><summary>바뀐 제도 더 보기</summary><ul>${D.rules.slice(3).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>
        </div>
        ${shareBars()}
        <p class="uni-legend meta">보는 것: ● 중요 · △ 대학마다 · ○ 안 봄</p>
        ${D.routes.map((r) => `
          <details class="uni-route" data-route="${r.key}"${u.openRoute === r.key ? ' open' : ''}>
            <summary><strong>${esc(r.name)}</strong>${icons(r.look)}</summary>
            <p>${esc(r.line)}</p>
            ${r.lookNote ? `<p class="meta">${esc(r.lookNote)}</p>` : ''}
            <p><span class="tag">이런 학생에게</span>${esc(r.who)}</p>
            ${r.prep.some(Boolean) ? `<ul class="uni-prep">${r.prep.map((p, i) => (p ? `<li><span class="tag">고${i + 1}</span>${esc(p)}</li>` : '')).join('')}</ul>` : ''}
            <p class="meta">규모: ${esc(r.size)}</p>
            ${r.memo ? `<p class="meta">${esc(r.memo)}</p>` : ''}
            ${r.key === 'jiyeok' ? '' : `<button class="btn small" data-action="uni-route-todo" data-id="${r.cat || '전체'}">이 전형 할 일 보기 →</button>`}
          </details>`).join('')}
      </section>`;
  }

  // ---------- 전형 찾기 ----------

  function avgBucket(avg) {
    if (avg == null) return null;
    if (avg < 1.5) return 'a';
    if (avg < 2.0) return 'b';
    if (avg < 3.0) return 'c';
    return 'd';
  }

  function scoreQuiz(ans) {
    const score = { gyogwa: 0, jigyun: 0, jonghap: 0, nonsul: 0, silgi: 0 };
    const why = {};
    const notes = [];
    D.quiz.forEach((q) => {
      if (q.multi) return;
      const o = q.options.find((x) => x.v === ans[q.id]);
      if (!o) return;
      Object.keys(o.add).forEach((k) => {
        score[k] += o.add[k];
        // 가장 크게 더해 준 질문의 이유를 남긴다
        if (o.add[k] > 0 && o.why && (!why[k] || o.add[k] > why[k].n)) why[k] = { n: o.add[k], t: o.why };
      });
      if (o.note) notes.push(o.note);
    });
    const ranked = D.tieOrder
      .filter((k) => score[k] > 0 && (k !== 'silgi' || ans.art === 'yes'))
      .sort((a, b) => score[b] - score[a] || D.tieOrder.indexOf(a) - D.tieOrder.indexOf(b))
      .slice(0, 3)
      .map((k) => ({ key: k, score: score[k], why: why[k] ? why[k].t : '' }));
    const check = [];
    if ((ans.elig || []).length) check.push('gihoe');
    return { ranked, check, notes };
  }

  function routeName(key) {
    const r = D.routes.find((x) => x.key === key);
    return r ? r.name : key;
  }

  function quizResult(res, date) {
    return `
      <div class="uni-result">
        <p class="meta">${date ? `${prettyDate(date)}에 저장한 결과` : ''}</p>
        <h3>살펴볼 전형</h3>
        <ol class="uni-rank">${res.ranked.map((x) => `<li><strong>${esc(routeName(x.key))}</strong>${x.why ? `<span class="meta">${esc(x.why)}</span>` : ''}</li>`).join('') || '<li class="empty">답을 보면 한 전형에 몰리지 않아요. 학교 선생님과 같이 골라 보세요.</li>'}</ol>
        <h3>확인해 볼 전형</h3>
        <ul class="uni-check">
          ${res.check.includes('gihoe') ? '<li><strong>기회균형 · 고른기회</strong> <span class="meta">고른 자격이 맞는지 학교에서 확인해 보세요.</span></li>' : ''}
          <li><strong>지역인재</strong> <span class="meta">경기(수도권) 학생은 해당 없음</span></li>
        </ul>
        ${res.notes.map((x) => `<p class="warn-text">${esc(x)}</p>`).join('')}
        <p>${esc(D.quizEnd)}</p>
        <p class="meta">${esc(D.counsel)}</p>
      </div>`;
  }

  function quizCard() {
    const saved = state.uniQuiz;
    let body;
    if (u.quizStep == null) {
      body = saved && saved.result
        ? `${quizResult(saved.result, saved.date)}<button class="btn wide" data-action="uni-quiz-start">다시 하기</button>`
        : '<p class="sub">질문 7개에 답하면 살펴볼 전형을 골라 드려요. 1분이면 돼요.</p><button class="btn primary big wide" data-action="uni-quiz-start">시작하기</button>';
    } else {
      const q = D.quiz[u.quizStep];
      const ans = u.quizAns;
      const auto = q.auto ? avgBucket(overallAvg()) : null;
      const pctDone = Math.round((u.quizStep / D.quiz.length) * 100);
      const picked = q.multi ? (ans.elig || []) : [];
      body = `
        <div class="uni-q">
          <p class="meta">${u.quizStep + 1} / ${D.quiz.length}</p>
          <div class="progress"><div style="width:${pctDone}%"></div></div>
          <h3>${esc(q.q)}</h3>
          ${auto ? `<p class="meta">넣은 성적 평균 ${overallAvg().toFixed(2)} → 표시한 답이 맞아요.</p>` : ''}
          <div class="uni-q-opts">${q.options.map((o) => (q.multi
    ? `<button class="btn big${picked.includes(o.v) ? ' primary' : ''}" data-action="uni-quiz-multi" data-id="${o.v}" aria-pressed="${picked.includes(o.v)}">${esc(o.label)}</button>`
    : `<button class="btn big${(ans[q.id] || auto) === o.v ? ' primary' : ''}" data-action="uni-quiz-ans" data-id="${o.v}">${esc(o.label)}</button>`)).join('')}</div>
          ${q.multi ? `<button class="btn primary big wide" data-action="uni-quiz-done">${picked.length ? '결과 보기' : '해당 없음 · 결과 보기'}</button>` : ''}
          <div class="actions">${u.quizStep ? '<button class="btn small" data-action="uni-quiz-back">← 이전</button>' : ''}<button class="btn small" data-action="uni-quiz-quit">그만하기</button></div>
        </div>`;
    }
    return `
      <section class="card" id="uni-quiz">
        <h2>나에게 맞는 전형 찾기</h2>
        ${body}
      </section>`;
  }

  // ---------- 겨울방학 계획 ----------
  // 규칙 숫자는 data.js의 winter에 있다. 계획 만들기는 winterPlan() 한 곳.

  const W = D.winter;
  const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

  function hm(min) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h && m ? `${h}시간 ${m}분` : h ? `${h}시간` : `${m}분`;
  }

  function addDay(key, n) {
    const d = parse(key);
    d.setDate(d.getDate() + n);
    return toKey(d);
  }

  function winterDefaults() {
    return { start: W.start, end: W.end, hours: W.defaultHours, offDays: [], offDates: [] };
  }

  // 1) 과목 비중: 기본 + 최고 과목과의 차이 + 목표까지의 차이
  function winterWeights() {
    const ga = groupAvgs();
    const have = GROUPS.filter((x) => ga[x] != null);
    const w = Object.assign({}, W.base);
    const why = {};
    if (!have.length) return { w, why, weak: [], graded: false };
    const best = Math.min(...have.map((x) => ga[x]));
    have.forEach((x) => {
      const step = W.gap.find(([g]) => ga[x] - best >= g - 1e-9);
      if (step) {
        w[x] += step[1];
        why[x] = `최고 과목보다 ${(ga[x] - best).toFixed(1)}등급 낮아서 +${step[1]}`;
      }
    });
    // 약한 순서: 평균이 클수록 약함 (같으면 국·영·수·사·과 순)
    const weak = have.slice().sort((a, b) => ga[b] - ga[a] || GROUPS.indexOf(a) - GROUPS.indexOf(b));
    const g = goalCalc();
    const done = SUSI_SEMS.filter((k) => sumOf(grades()[k] || []).c > 0);
    const cur = sumOf(allRows(done)).avg;
    if (g.need != null && cur != null && cur - g.need >= W.goalPush.gap - 1e-9) {
      weak.slice(0, W.goalPush.count).forEach((x) => {
        w[x] += W.goalPush.add;
        why[x] = `${why[x] ? `${why[x]}, ` : ''}목표 ${g.goal.toFixed(1)}까지 올려야 해서 +${W.goalPush.add}`;
      });
    }
    return { w, why, weak, graded: true, ga };
  }

  // 하루 시간을 비중대로 30분 단위로 나눈다 (남는 칸은 소수점이 큰 과목부터)
  function splitMinutes(w, minutes) {
    const units = Math.round(minutes / 30);
    const total = GROUPS.reduce((a, x) => a + w[x], 0);
    const q = GROUPS.map((x, i) => ({ x, i, v: (units * w[x]) / total }));
    q.forEach((o) => { o.n = Math.floor(o.v); });
    let left = units - q.reduce((a, o) => a + o.n, 0);
    q.slice().sort((a, b) => (b.v - b.n) - (a.v - a.n) || a.i - b.i).forEach((o) => {
      if (left > 0) { o.n += 1; left -= 1; }
    });
    const out = {};
    q.forEach((o) => { out[o.x] = o.n * 30; });
    return out;
  }

  // 2) 기간 나누기: 앞 = 복습, 가운데 = 예습, 마지막 2주 = 3월 학평 (짧으면 비율로)
  function phaseOf(i, n) {
    const mock = n >= W.shortDays ? W.mockDays : Math.max(1, Math.round(n * 0.2));
    const review = Math.round((n - mock) / 2);
    if (i < review) return 'review';
    if (i < n - mock) return 'preview';
    return 'mock';
  }

  function subjectTask(phase, x) {
    if (phase === 'review') return `고1 약한 단원 — ${W.phases.review.how}`;
    if (phase === 'preview') return `${W.preview[x]} 예습 (학교 편성표 확인)`;
    return W.phases.mock.how;
  }

  function winterPlan(set) {
    const { w, why, weak, graded, ga } = winterWeights();
    const daily = splitMinutes(w, set.hours * 60);
    const n = diffDays(set.start, set.end) + 1;
    const off = (k) => set.offDays.includes(parse(k).getDay()) || set.offDates.includes(k);
    const weeks = [];
    for (let i = 0; i < n; i++) {
      const date = addDay(set.start, i);
      if (i % 7 === 0) weeks.push({ from: date, to: date, phases: [], days: [] });
      const wk = weeks[weeks.length - 1];
      wk.to = date;
      const phase = phaseOf(i, n);
      if (!wk.phases.includes(phase)) wk.phases.push(phase);
      wk.days.push({ date, phase, type: off(date) ? 'off' : 'study' });
    }
    weeks.forEach((wk, wi) => {
      const study = wk.days.filter((d) => d.type === 'study');
      // 4) 주 1회 '밀린 것 채우기' 반나절 (그 주 마지막 공부 날)
      if (study.length >= 2) study[study.length - 1].type = 'catchup';
      // 3) 매주 1번 학종 시간 1시간 (그 주 첫 공부 날)
      const hj = (targetOf() && targetOf().hakjong) || W.hakjong;
      wk.hakjong = wi < hj.length ? hj[wi] : W.hakjongMore;
      const first = wk.days.find((d) => d.type === 'study');
      if (first) first.hakjong = true;
      wk.study = study.length;
      wk.off = wk.days.filter((d) => d.type === 'off').length;
    });
    const mockStart = (weeks.flatMap((x) => x.days).find((d) => d.phase === 'mock') || {}).date;
    const previewStart = (weeks.flatMap((x) => x.days).find((d) => d.phase === 'preview') || {}).date;
    const mockDays = weeks.flatMap((x) => x.days).filter((d) => d.phase === 'mock').length;
    // 이번 방학 핵심 3가지
    const keys = [];
    if (graded) {
      const top = weak[0];
      keys.push(`${top}${/[가-힣]/.test(top) && (top.charCodeAt(top.length - 1) - 0xac00) % 28 ? '이' : '가'} 가장 약해요 (평균 ${ga[top].toFixed(2)}) → 매일 ${hm(daily[top])}`);
    } else {
      keys.push('국·영·수 중심으로 매일 고르게 (성적을 넣으면 약한 과목에 시간을 더 줘요)');
    }
    const pv = graded ? (weak.find((x) => ['국어', '영어', '수학'].includes(x)) || '수학') : '수학';
    if (previewStart) keys.push(`고2 ${W.preview[pv]} 예습 시작 (${prettyDate(previewStart)}부터, 학교 편성표 확인)`);
    if (mockStart) keys.push(`3월 학력평가 대비 ${mockDays >= 14 ? `${Math.round(mockDays / 7)}주` : `${mockDays}일`} (${prettyDate(mockStart)}부터)`);
    return { set: JSON.parse(JSON.stringify(set)), w, why, daily, weeks, keys, graded, made: today(), sig: winterSig() };
  }

  // 계획을 만들 때 쓴 입력(성적·목표·목표 대학). 달라지면 "다시 짜기"를 안내한다
  function winterSig() {
    const g = grades();
    const rows = SEMS.map((k) => (g[k] || []).map((r) => [r.name, r.credit, r.grade, r.ach]));
    const t = state.target || null;
    return JSON.stringify({ rows, goal: Number(state.uniGoal) || null, target: t && [t.key, t.goal5 || null] });
  }

  function winterSet() {
    return (state.winter && state.winter.set) || winterDefaults();
  }

  function dayItems(plan, d) {
    if (d.type === 'off') return ['쉬는 날'];
    const out = [];
    if (d.type === 'catchup') out.push('밀린 것 채우기 (반나절) — 이번 주 못 한 과목부터');
    else GROUPS.forEach((x) => { if (plan.daily[x]) out.push(`${x} ${hm(plan.daily[x])}: ${subjectTask(d.phase, x)}`); });
    if (d.hakjong) out.push(`학종 시간 1시간: ${plan.weeks.find((wk) => wk.days.includes(d)).hakjong}`);
    return out;
  }

  // 주차 카드·복사용 짧은 한 줄 (자세한 할 일은 이번 주 초점에 한 번만)
  function dayShort(plan, wk, d) {
    if (d.type === 'off') return '쉬는 날';
    let line = d.type === 'catchup' ? '밀린 것 채우기 (반나절)'
      : GROUPS.filter((x) => plan.daily[x]).map((x) => `${x} ${hm(plan.daily[x])}`).join(' · ');
    if (d.type !== 'catchup' && wk.phases.length > 1) line = `[${W.phases[d.phase].name}] ${line}`;
    if (d.hakjong) line += ' + 학종 1시간';
    return line;
  }

  function focusLines(phase) {
    if (phase === 'preview') return `${W.phases.preview.name}: ${GROUPS.map((x) => `${x} ${W.preview[x]}`).join(' · ')} (학교 편성표 확인)`;
    return `${W.phases[phase].name}: ${W.phases[phase].how}`;
  }

  function planText(plan) {
    const lines = [`겨울방학 계획 (${plan.set.start} ~ ${plan.set.end}, 하루 ${plan.set.hours}시간)`, '', '[이번 방학 핵심 3가지]'];
    plan.keys.forEach((k, i) => lines.push(`${i + 1}. ${k}`));
    lines.push('', '[하루 과목별 시간]', GROUPS.filter((x) => plan.daily[x]).map((x) => `${x} ${hm(plan.daily[x])}`).join(' · '));
    plan.weeks.forEach((wk, i) => {
      lines.push('', `${i + 1}주차 ${prettyDate(wk.from)} ~ ${prettyDate(wk.to)} · ${wk.phases.map((p) => W.phases[p].name).join(' → ')}`);
      wk.phases.forEach((ph) => lines.push(`  초점 — ${focusLines(ph)}`));
      lines.push(`  학종 시간: ${wk.hakjong}`);
      wk.days.forEach((d) => lines.push(`  ${prettyDate(d.date)} ${dayShort(plan, wk, d)}`));
    });
    lines.push('', W.hakjongNote, W.foot);
    return lines.join('\n');
  }

  function winterForm() {
    const s = u.wDraft || winterSet();
    return `
      <div class="inline-form uni-wform">
        <div class="uni-wdates">
          <label>방학 시작<input type="date" data-w="start" value="${s.start}"></label>
          <label>방학 끝<input type="date" data-w="end" value="${s.end}"></label>
        </div>
        <p class="meta">하루 공부 시간</p>
        <div class="chips">${W.hours.map((h) => `<button class="chip-btn uni-pick${s.hours === h ? ' on' : ''}" data-action="uni-w-hours" data-id="${h}">${h}시간</button>`).join('')}</div>
        <p class="meta">매주 쉬는 요일</p>
        <div class="chips">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<button class="chip-btn uni-pick${s.offDays.includes(d) ? ' on' : ''}" data-action="uni-w-offday" data-id="${d}" aria-pressed="${s.offDays.includes(d)}">${DAY_NAMES[d]}</button>`).join('')}</div>
        <p class="meta">쉬는 날짜 더하기 · ${esc(W.holidayNote)}</p>
        <div class="uni-woff">
          <input type="date" data-w="offAdd" value="${u.wOffAdd || ''}" aria-label="쉬는 날짜">
          <button class="btn" data-action="uni-w-offadd">추가</button>
        </div>
        ${s.offDates.length ? `<div class="chips uni-woff-list">${s.offDates.slice().sort().map((k) => `<button class="chip-btn" data-action="uni-w-offdel" data-id="${k}" aria-label="${k} 쉬는 날 빼기">${prettyDate(k)} ✕</button>`).join('')}</div>` : ''}
        <div class="actions uni-edit-actions">
          <button class="btn primary" data-action="uni-w-make">계획 짜기</button>
          ${state.winter && state.winter.plan ? '<button class="btn" data-action="uni-w-cancel">닫기</button>' : ''}
        </div>
      </div>`;
  }

  function weekCard(plan, wk, i) {
    const max = Math.max(...GROUPS.map((x) => plan.daily[x]), 30);
    return `
      <details class="uni-week"${u.wOpen === i ? ' open' : ''} data-week="${i}">
        <summary>
          <strong>${i + 1}주차 · ${prettyDate(wk.from)} ~ ${prettyDate(wk.to)}</strong>
          <span class="meta">${wk.phases.map((p) => W.phases[p].name).join(' → ')} · 공부 ${wk.study}일${wk.off ? ` · 쉬는 날 ${wk.off}일` : ''}</span>
        </summary>
        <div class="uni-wbars">${GROUPS.filter((x) => plan.daily[x]).map((x) => `
          <div class="uni-bar-row"><span>${x}</span><div class="progress thin"><div style="width:${Math.round((plan.daily[x] / max) * 100)}%"></div></div><small>${hm(plan.daily[x])}</small></div>`).join('')}</div>
        <ul class="uni-wfocus">${wk.phases.map((ph) => `<li>${esc(focusLines(ph))}</li>`).join('')}<li>학종 시간 (1시간): ${esc(wk.hakjong)}</li><li>밀린 것 채우기: 그 주 마지막 공부 날 반나절, 못 한 과목부터</li></ul>
        <ul class="uni-wdays">${wk.days.map((d) => `<li class="${d.type === 'off' ? 'uni-past' : ''}"><strong>${prettyDate(d.date)}</strong> ${esc(dayShort(plan, wk, d))}</li>`).join('')}</ul>
      </details>`;
  }

  function todayBox(plan) {
    const t = today();
    const all = plan.weeks.flatMap((x) => x.days);
    let d = all.find((x) => x.date === t);
    let title = '오늘 할 일';
    if (!d && t < plan.set.start) {
      d = all.find((x) => x.type !== 'off');
      title = `방학 첫 공부 날 (${d ? prettyDate(d.date) : ''})`;
    }
    if (!d) return '<p class="meta">방학 기간이 끝났어요. 새 방학이면 "다시 짜기"로 날짜를 바꿔요.</p>';
    return `
      <div class="uni-today">
        <h3>${title}</h3>
        <ul>${dayItems(plan, d).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>`;
  }

  function winterCard() {
    if (demo && !state.winter) state.winter = { set: winterDefaults(), plan: null };
    // 예시 모드는 그릴 때마다 다시 계산 (성적·목표를 바꿔 보면 바로 따라온다)
    if (demo) state.winter.plan = winterPlan(state.winter.set);
    const plan = state.winter && state.winter.plan;
    const stale = !demo && plan && plan.sig !== winterSig();
    const dropped = plan ? GROUPS.filter((x) => !plan.daily[x]) : [];
    const noGrades = overallAvg() == null;
    let body;
    if (!plan || u.wEdit) {
      body = `${noGrades ? '<p class="warn-text">성적을 먼저 넣으면 내게 맞게 짜 줘요. 지금은 기본 계획으로 짜요.</p>' : '<p class="sub">넣은 성적의 국·영·수·사·과 평균과 목표를 보고 과목별 시간을 나눠요.</p>'}${winterForm()}`;
    } else {
      body = `
        ${stale ? '<div class="uni-rules uni-warnbox uni-stale"><p>성적·목표가 바뀌었어요. 이 계획은 바뀌기 전 기준이에요.</p><button class="btn small" data-action="uni-w-remake">다시 짜기</button></div>' : ''}
        ${plan.graded ? '' : '<p class="warn-text">성적을 먼저 넣으면 내게 맞게 짜 줘요. 지금은 기본 계획이에요.</p>'}
        ${dropped.length ? `<p class="meta">이번 계획에서는 ${dropped.join('·')}${(dropped[dropped.length - 1].charCodeAt(1) - 0xac00) % 28 ? '이' : '가'} 빠졌어요 (하루 시간을 늘리면 들어가요).</p>` : ''}
        <div class="uni-rules">
          <strong>이번 방학 핵심 3가지</strong>
          <ol>${plan.keys.map((k) => `<li>${esc(k)}</li>`).join('')}</ol>
        </div>
        <p class="meta">${prettyDate(plan.set.start)} ~ ${prettyDate(plan.set.end)} · 하루 ${plan.set.hours}시간 · 과목 비중 ${GROUPS.map((x) => `${x} ${plan.w[x]}`).join(' · ')}</p>
        ${Object.keys(plan.why).length ? `<p class="meta">${GROUPS.filter((x) => plan.why[x]).map((x) => `${x}: ${esc(plan.why[x])}`).join(' / ')}</p>` : ''}
        ${todayBox(plan)}
        ${plan.weeks.map((wk, i) => weekCard(plan, wk, i)).join('')}
        <p class="meta">${esc(W.hakjongNote)}</p>
        <div class="actions uni-edit-actions">
          <button class="btn" data-action="uni-w-copy">계획 복사하기</button>
          <button class="btn" data-action="uni-w-print">인쇄</button>
          <button class="btn" data-action="uni-w-edit">다시 짜기</button>
        </div>
        ${u.wCopy ? `<textarea class="uni-wcopy" readonly aria-label="계획 글">${esc(u.wCopy)}</textarea><p class="meta">복사가 안 돼서 글상자에 담았어요. 길게 눌러 전체 선택 후 복사하세요.</p>` : ''}`;
    }
    return `
      <section class="card" id="uni-winter">
        <h2>겨울방학 계획</h2>
        ${body}
        <p class="meta">${esc(W.foot)}</p>
      </section>`;
  }

  function todoCard() {
    const done = state.uniTodo || {};
    const tg = targetOf();
    const extra = tg && tg.todos ? tg.todos.map((x) => Object.assign({ cats: [tg.short] }, x)) : [];
    const filters = FILTERS.concat(extra.length ? [tg.short] : []);
    if (!filters.includes(u.filter)) u.filter = '전체';
    const every = D.todos.concat(extra);
    const list = every.filter((x) => u.filter === '전체' || x.cats.includes(u.filter) || (x.cats.includes('공통') && u.filter !== tg?.short));
    const count = every.filter((x) => done[x.id]).length;
    return `
      <section class="card" id="uni-todo">
        <div class="plan-top"><h2>고1 할 일</h2><span class="meta">${count}/${every.length}</span></div>
        <div class="chips">${filters.map((f) => `<button class="chip-btn${u.filter === f ? ' on' : ''}" data-action="uni-filter" data-id="${f}">${f}</button>`).join('')}</div>
        ${u.filter === '실기' ? '<p class="sub uni-todo-note">실기 전형은 전문 실기 준비가 따로 필요해요. 예체능 선생님과 상담하세요. 아래는 모든 전형 공통이에요.</p>' : ''}
        <ul class="list uni-todo">${list.map((x) => `
          <li class="item">
            <button class="todo-check${done[x.id] ? ' on' : ''}" data-action="uni-todo" data-id="${x.id}" aria-pressed="${!!done[x.id]}" aria-label="${esc(x.text)}">${done[x.id] ? '✓' : ''}</button>
            <div><span>${esc(x.text)}</span> <span class="tag">${x.cats.join('·')}</span>${x.note ? `<div class="meta">${esc(x.note)}</div>` : ''}</div>
          </li>`).join('')}</ul>
      </section>`;
  }

  function foot() {
    return `
      <footer class="uni-foot">
        <p>참고용이에요. 합격을 예측하지 않아요. 지원 전에는 꼭 대학 모집요강과 학교 선생님 상담으로 확인하세요.</p>
        <p>출처</p>
        <ul>${D.sources.map((s) => `<li>${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>` : esc(s.name)}</li>`).join('')}</ul>
        <p>${esc(D.basis)}</p>
        <p class="uni-local">성적은 이 기기에만 저장돼요. 로그인·동기화 없이, 어디로도 보내지 않아요.</p>
      </footer>`;
  }

  const NAV = [['uni-grades', '내신'], ['uni-goal', '목표'], ['uni-target', '대학'], ['uni-cal', '일정'], ['uni-routes', '전형 지도'], ['uni-quiz', '전형 찾기'], ['uni-winter', '방학'], ['uni-todo', '할 일']];

  function render() {
    topBar();
    document.getElementById('uni-nav').innerHTML = NAV.map(([id, label]) => `<button class="chip-btn" data-action="uni-scroll" data-id="${id}">${label}</button>`).join('');
    document.getElementById('view').innerHTML = banner() + glance() + gradeCard() + goalCard() + targetCard() + calCard() + nineCard() + routeCard() + quizCard() + winterCard() + todoCard() + foot();
  }

  // ---------- 동작 ----------

  function rerender() {
    render();
  }

  function openSem(k) {
    u.sem = k;
    u.editing = true;
    u.draft = (grades()[k] || []).map((r) => Object.assign({}, r));
  }

  function action(name, el) {
    const id = el.dataset.id;
    switch (name) {
      case 'uni-scroll': {
        const card = document.getElementById(id);
        if (card) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      }
      case 'uni-edit':
        openSem(u.sem);
        break;
      case 'uni-sem':
        openSem(id);
        break;
      case 'uni-cancel':
        u.editing = false;
        u.draft = null;
        break;
      case 'uni-row-add':
        u.draft.push({ name: '', credit: 4, grade: null, ach: '' });
        break;
      case 'uni-row-del':
        u.draft.splice(Number(id), 1);
        break;
      case 'uni-basics': {
        const no = u.sem.endsWith('-1') ? 1 : 2;
        const have = new Set(u.draft.map((r) => r.name));
        D.basics.forEach((b) => {
          const name = `${b.name}${no}`;
          if (!have.has(name)) u.draft.push({ name, credit: b.credit, grade: null, ach: '' });
        });
        toast('기본 과목을 넣었어요. 등급을 골라 주세요.');
        break;
      }
      case 'uni-save': {
        const rows = u.draft
          .map((r) => ({ name: String(r.name || '').trim(), credit: Number(r.credit) || 1, grade: r.grade == null || r.grade === '' ? null : Number(r.grade), ach: r.ach || '' }))
          .filter((r) => r.name);
        if (rows.length) grades()[u.sem] = rows;
        else delete grades()[u.sem];
        u.editing = false;
        u.draft = null;
        save();
        toast(demo ? '예시 모드라 저장되지 않아요.' : `${u.sem} 성적을 저장했어요.`);
        break;
      }
      case 'uni-goal':
        state.uniGoal = Number(id);
        save();
        break;
      case 'uni-route-todo':
        u.filter = FILTERS.includes(id) ? id : '전체';
        rerender();
        document.getElementById('uni-todo').scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      case 'uni-quiz-start':
        u.quizStep = 0;
        u.quizAns = {};
        break;
      case 'uni-quiz-ans':
        u.quizAns[D.quiz[u.quizStep].id] = id;
        u.quizStep += 1;
        break;
      case 'uni-quiz-multi': {
        const list = u.quizAns.elig || [];
        u.quizAns.elig = list.includes(id) ? list.filter((x) => x !== id) : list.concat(id);
        break;
      }
      case 'uni-quiz-back':
        u.quizStep = Math.max(0, u.quizStep - 1);
        break;
      case 'uni-quiz-quit':
        u.quizStep = null;
        u.quizAns = null;
        break;
      case 'uni-quiz-done': {
        const answers = Object.assign({ elig: [] }, u.quizAns);
        state.uniQuiz = { answers, result: scoreQuiz(answers), date: today() };
        u.quizStep = null;
        u.quizAns = null;
        save();
        toast(demo ? '예시 모드라 저장되지 않아요.' : '결과를 저장했어요.');
        rerender();
        document.getElementById('uni-quiz').scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      }
      case 'uni-filter':
        u.filter = id;
        break;
      case 'uni-todo': {
        state.uniTodo = state.uniTodo || {};
        if (state.uniTodo[id]) delete state.uniTodo[id];
        else state.uniTodo[id] = true;
        save();
        break;
      }
      case 'uni-target':
        if (id === 'custom') {
          u.tCustom = true;
          u.tDraft = null;
        } else {
          u.tCustom = false;
          if (id) state.target = { key: id };
          else delete state.target;
          save();
        }
        break;
      case 'uni-target-save': {
        const d = u.tDraft || {};
        const goal5 = Number(d.goal5);
        if (!String(d.univ || '').trim() || !(goal5 >= 1 && goal5 <= 5)) { toast('대학 이름과 1.0~5.0 사이 목표 평균을 넣어 주세요.'); return; }
        state.target = { key: 'custom', univ: d.univ.trim(), major: String(d.major || '').trim(), goal5: Math.round(goal5 * 100) / 100 };
        state.uniGoal = state.target.goal5; // 목표 계산에 연결
        u.tCustom = false;
        u.tDraft = null;
        save();
        toast(demo ? '예시 모드라 저장되지 않아요.' : '목표 대학을 저장했어요.');
        break;
      }
      case 'uni-target-cancel':
        u.tCustom = false;
        u.tDraft = null;
        break;
      case 'uni-w-hours':
        winterDraft().hours = Number(id);
        break;
      case 'uni-w-offday': {
        const s = winterDraft();
        const d = Number(id);
        s.offDays = s.offDays.includes(d) ? s.offDays.filter((x) => x !== d) : s.offDays.concat(d);
        break;
      }
      case 'uni-w-offadd': {
        const s = winterDraft();
        const k = u.wOffAdd;
        if (!k) { toast('쉬는 날짜를 먼저 골라 주세요.'); return; }
        if (k < s.start || k > s.end) { toast('방학 기간 안의 날짜를 골라 주세요.'); return; }
        if (!s.offDates.includes(k)) s.offDates.push(k);
        u.wOffAdd = '';
        break;
      }
      case 'uni-w-offdel': {
        const s = winterDraft();
        s.offDates = s.offDates.filter((x) => x !== id);
        break;
      }
      case 'uni-w-make': {
        const s = winterDraft();
        if (!s.start || !s.end || s.end < s.start) { toast('끝 날짜가 시작보다 뒤여야 해요.'); return; }
        if (diffDays(s.start, s.end) > 120) { toast('방학은 120일 안으로 넣어 주세요.'); return; }
        s.offDates = s.offDates.filter((k) => k >= s.start && k <= s.end);
        state.winter = { set: s, plan: winterPlan(s) };
        u.wEdit = false;
        u.wDraft = null;
        u.wCopy = '';
        u.wOpen = null;
        save();
        toast(demo ? '예시 모드라 저장되지 않아요.' : '겨울방학 계획을 짰어요.');
        rerender();
        document.getElementById('uni-winter').scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      }
      case 'uni-w-remake': {
        // 같은 방학 설정으로 지금 성적·목표에 맞춰 다시 짠다
        const set = winterSet();
        state.winter = { set, plan: winterPlan(set) };
        u.wCopy = '';
        save();
        toast('지금 성적·목표로 다시 짰어요.');
        break;
      }
      case 'uni-w-edit':
        u.wEdit = true;
        u.wDraft = JSON.parse(JSON.stringify(winterSet()));
        u.wCopy = '';
        break;
      case 'uni-w-cancel':
        u.wEdit = false;
        u.wDraft = null;
        break;
      case 'uni-w-copy': {
        const text = planText(state.winter.plan);
        const fail = () => { u.wCopy = text; rerender(); };
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(() => toast('계획을 복사했어요. 메모·카톡에 붙여 넣으세요.'), fail);
        } else fail();
        return;
      }
      case 'uni-w-print': {
        // 인쇄할 때는 모든 주를 펼쳐서 찍고, 끝나면 원래대로
        const keep = u.wOpen;
        document.querySelectorAll('details.uni-week').forEach((d) => { d.open = true; });
        document.body.classList.add('printing-winter');
        window.print();
        setTimeout(() => {
          document.body.classList.remove('printing-winter');
          u.wOpen = keep;
          rerender();
        }, 500);
        return;
      }
      case 'uni-demo-on':
        demo = demoState();
        state = demo;
        resetUi();
        rerender();
        window.scrollTo(0, 0);
        return;
      case 'uni-demo-off':
        demo = null;
        state = real;
        resetUi();
        if (/[?&]demo=1/.test(location.search)) history.replaceState(null, '', location.pathname);
        rerender();
        window.scrollTo(0, 0);
        toast('예시를 껐어요. 내 기록으로 돌아왔어요.');
        return;
      default:
        return;
    }
    rerender();
  }

  // 성적 입력 칸: 바뀔 때마다 임시본에 적어 둔다 (저장을 눌러야 기록된다)
  function onField(e) {
    const el = e.target;
    if (el.dataset && el.dataset.t) {
      const t = state.target && state.target.key === 'custom' ? state.target : {};
      if (!u.tDraft) u.tDraft = { univ: t.univ || '', major: t.major || '', goal5: t.goal5 || '' };
      u.tDraft[el.dataset.t] = el.value;
      return;
    }
    if (el.dataset && el.dataset.w) {
      if (el.dataset.w === 'offAdd') u.wOffAdd = el.value;
      else if (el.value) winterDraft()[el.dataset.w] = el.value;
      return;
    }
    if (!el.dataset || !el.dataset.uni || !u.draft) return;
    const [i, field] = el.dataset.uni.split(':');
    const r = u.draft[Number(i)];
    if (!r) return;
    if (field === 'grade') r.grade = el.value === '' ? null : Number(el.value);
    else if (field === 'credit') r.credit = Number(el.value);
    else r[field] = el.value;
  }
  document.addEventListener('input', onField);
  document.addEventListener('change', onField);

  // 전형 지도는 한 번에 하나만 펼친다 (toggle은 위로 퍼지지 않아서 capture로 받는다)
  document.addEventListener('toggle', (e) => {
    const el = e.target;
    if (el.classList && el.classList.contains('uni-nine')) u.nineOpen = el.open;
    if (el.classList && el.classList.contains('uni-tdetail')) u.tOpen = el.open;
    if (el.classList && el.classList.contains('uni-week')) {
      if (el.open) u.wOpen = Number(el.dataset.week);
      else if (u.wOpen === Number(el.dataset.week)) u.wOpen = null;
    }
    if (!el.classList || !el.classList.contains('uni-route')) return;
    if (el.open) {
      u.openRoute = el.dataset.route;
      document.querySelectorAll('details.uni-route[open]').forEach((d) => { if (d !== el) d.open = false; });
    } else if (u.openRoute === el.dataset.route) {
      u.openRoute = null;
    }
  }, true);

  function winterDraft() {
    if (!u.wDraft) u.wDraft = JSON.parse(JSON.stringify(winterSet()));
    return u.wDraft;
  }

  function resetUi() {
    Object.assign(u, { tCustom: false, tDraft: null, wEdit: false, wDraft: null, wCopy: '', wOpen: null, wOffAdd: '',  sem: '1-1', editing: false, draft: null, openRoute: null, quizStep: null, quizAns: null, filter: '전체' });
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.tagName === 'INPUT' || el.tagName === 'SELECT') return;
    action(el.dataset.action, el);
  });

  // 다른 탭에서 같은 앱을 고치면 따라간다
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY) return;
    real = loadReal();
    if (!demo) {
      state = real;
      if (!u.editing) rerender();
    }
  });

  window.uni = { render, _calc: { sumOf, goalCalc, nineOf, scoreQuiz, groupOf, winterWeights, splitMinutes, winterPlan, phaseOf, fiveOf, targetScore }, isDemo: () => !!demo, getState: () => state };
  render();

  // 오프라인에서도 열리게. 실패해도 앱은 그대로 돈다 (미리보기 등)
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).catch(() => {});
  }
}());
