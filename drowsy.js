// ---------- 졸음 알림 ----------
// 공부 타이머가 도는 동안 앞 카메라로 눈을 본다. 두 눈을 오래 감고 있으면 깨운다.
// - 영상은 이 기기 안에서만 본다. 저장하지도, 어디로 보내지도 않는다.
// - 독서실: 이어폰으로만 소리를 낸다. 이어폰이 없거나 빠졌을 수 있으면 소리 없이 졸음 시간만 기록한다.
//   (이어폰 모드에서는 어떤 경우에도 스피커로 소리가 나면 안 된다. 의심되면 소리 없이)
// - 졸았던 시간은 공부 시간에서 빼고, 기록에 "졸음 ○분"으로 남긴다.
// app.js의 전역(state, ui, save, toast, esc, renderTimerBar)을 쓴다. app.js 다음에 불러온다.
(function () {
  // 기준 (필기하며 내려다보는 것을 졸음으로 잘못 보지 않게 넉넉하게)
  const CHECK_MS = 200; // 초당 약 5번 본다
  const CLOSED_SCORE = 0.5; // 두 눈 감김 점수가 둘 다 이보다 크면 "감음"
  const CLOSED_MS = 10000; // 이만큼 계속 감고 있으면 졸음
  const OPEN_BLIP_MS = 700; // 감는 중 잠깐 뜬 것처럼 보이는 건 무시
  const OPEN_MS = 2000; // 졸음 중에 이만큼 눈을 뜨고 있으면 졸음 끝 (알람은 "깼어요"까지)

  const VER = '1.5.0';
  const LOCAL = {
    bundle: 'vendor/mediapipe/vision_bundle.mjs',
    wasm: 'vendor/mediapipe/wasm',
    model: 'vendor/mediapipe/face_landmarker.task',
  };
  const CDN = {
    bundle: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/vision_bundle.mjs`,
    wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/wasm`,
    model: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  };
  const MODE_KEY = window.DEMO_STATE ? 'demoDrowsyMode' : 'drowsyMode';

  const d = {
    phase: 'off', // off | ask | loading | on | paused(앱이 뒤에 있음)
    gen: 0, // 켜기·끄기·숨김마다 올린다. 기다리던 일이 끝났을 때 값이 바뀌었으면 그 결과는 버린다
    stream: null,
    video: null,
    audio: null, // 깨우는 소리 (무음을 계속 틀어 두는 같은 요소)
    testAudio: null, // "시험 소리 듣기" 한 번용
    testTimer: null,
    wantPlaying: false, // 우리가 소리를 틀어 두려는 중인가
    lmPromise: null,
    landmarker: null,
    loop: null,
    wakeLock: null,
    closedSince: 0,
    openSince: 0,
    face: false,
    episode: null, // { start } 졸음이 시작된 때 (감기 시작한 때부터)
    alarm: false, // 알람 화면이 떠 있음 ("깼어요"까지)
    sound: false, // 지금 소리를 낼 수 있음 (이어폰 확인됨 또는 스피커 모드)
    earLost: false, // 소리를 다시 켜려면 사람이 눌러야 함
    note: '',
  };

  const url = (p) => new URL(p, location.href).href;
  const mode = () => {
    try { return localStorage.getItem(MODE_KEY) === 'speaker' ? 'speaker' : 'earphone'; } catch (e) { return 'earphone'; }
  };
  const setMode = (m) => {
    try { localStorage.setItem(MODE_KEY, m === 'speaker' ? 'speaker' : 'earphone'); } catch (e) { /* 저장 못 해도 기본값 */ }
  };
  const active = () => ['loading', 'on', 'paused'].includes(d.phase);

  // ---- 화면 조각 (app.js가 그린다) ----

  function barHtml() {
    if (!state || !state.timer) return '';
    if (d.phase === 'ask') return askHtml();
    const mins = Math.round((state.timer.drowsyMs || 0) / 60000);
    if (!active()) return '<button class="btn small drowsy-btn" data-action="drowsy-open">😴 졸음 알림</button>';
    const how = d.sound ? (mode() === 'speaker' ? '스피커' : '🎧 이어폰') : '소리 없이 기록만';
    return `
      <div class="drowsy-status">
        <span>😴 ${d.phase === 'on' ? `켜짐 · ${how}` : '준비 중…'}${mins ? ` · 졸음 ${mins}분` : ''}</span>
        ${d.earLost ? `<button class="linklike small" data-action="drowsy-rearm">${mode() === 'earphone' ? '🎧 다시 꽂았어요' : '🔊 소리 다시 켜기'}</button>` : ''}
        <button class="linklike small" data-action="drowsy-off">끄기</button>
      </div>
      ${d.note ? `<div class="drowsy-note">${esc(d.note)}</div>` : ''}`;
  }

  function askHtml() {
    const ear = mode() === 'earphone';
    return `
      <div class="drowsy-ask">
        <strong>😴 졸음 알림</strong>
        <p class="meta">앞 카메라로 눈을 보고, ${CLOSED_MS / 1000}초 넘게 감고 있으면 깨워 줘요. 영상은 저장·전송하지 않아요. 화면을 켠 채로 얼굴이 보이게 세워 두세요.</p>
        ${ear
    ? '<p class="drowsy-q">🎧 이어폰을 꽂고 <b>시험 소리 듣기</b>를 눌러 보세요. 소리가 <b>이어폰에서만</b> 들리면 켜요. 스피커로 나오면 이어폰 없이 켜 주세요.</p>'
    : '<p class="drowsy-q">🔊 스피커 모드예요 (집). 독서실이면 ⚙ 설정에서 "이어폰만"으로 바꿔 주세요.</p>'}
        <div class="timer-buttons">
          <button class="btn" data-action="drowsy-test">시험 소리 듣기</button>
          <button class="btn primary" data-action="drowsy-start">${ear ? '이어폰으로 들렸어요, 켜기' : '켜기'}</button>
          ${ear ? '<button class="btn" data-action="drowsy-start-quiet">이어폰 없이 (소리 없이 기록만)</button>' : ''}
          <button class="linklike small" data-action="drowsy-cancel">닫기</button>
        </div>
      </div>`;
  }

  function settingsCard() {
    const m = mode();
    const opt = (v, label) => `<label class="chip"><input type="radio" name="drowsy-mode" value="${v}" data-action="drowsy-mode"${m === v ? ' checked' : ''}><span>${label}</span></label>`;
    return `
    <section class="card">
      <h2>졸음 알림</h2>
      <p class="sub">공부 타이머를 켜고 "😴 졸음 알림"을 누르면, 눈을 ${CLOSED_MS / 1000}초 넘게 감고 있을 때 깨워 줘요. 졸았던 시간은 공부 시간에서 빠져요.</p>
      <div class="chips">${opt('earphone', '🎧 이어폰만 (독서실)')}${opt('speaker', '🔊 스피커도 (집)')}</div>
      <p class="meta">이어폰만: 이어폰이 없거나 빠졌을 수 있으면 소리를 내지 않고 졸음 시간만 기록해요. 이 기기에만 저장돼요.</p>
    </section>`;
  }

  // ---- 소리 ----
  // 깨우는 소리는 하나의 audio 요소로만 낸다. 켜 있는 동안 무음을 반복해 두고,
  // 우리가 틀어 두려는데 저절로 멈춰 있으면(아이폰은 이어폰이 빠지면 멈춘다) 이어폰이 빠진 것으로 본다.

  function audioEl() {
    if (d.audio) return d.audio;
    const a = document.createElement('audio');
    a.preload = 'auto';
    a.setAttribute('playsinline', '');
    a.loop = true;
    a.addEventListener('pause', () => {
      // 우리가 멈춘 것이거나, 이미 다시 재생 중이면(소리 바꾸기) 무시
      if (!d.wantPlaying || !a.paused) return;
      d.wantPlaying = false;
      if (!active() || !d.sound) return;
      d.sound = false;
      if (mode() === 'earphone') {
        d.earLost = true;
        d.note = '이어폰이 빠진 것 같아요. 소리 없이 졸음 시간만 기록해요.';
      } else {
        d.earLost = true;
        d.note = '소리가 멈췄어요. 소리 없이 기록해요.';
      }
      toast(d.note);
      refresh();
    });
    document.body.appendChild(a);
    d.audio = a;
    return a;
  }

  // 사람이 누른 순간(또는 이미 재생 중인 요소)에서만 부른다. 실패하면 false
  async function playTrack(name) {
    const a = audioEl();
    const src = url(`sounds/${name}.wav`);
    if (a.src !== src) a.src = src; // 바꾸는 순간 잠깐 멈춰도 바로 play()라 pause 처리에서 걸러진다
    a.currentTime = 0;
    d.wantPlaying = true;
    try {
      await a.play();
      if (a.paused) throw new Error('paused');
      return true;
    } catch (e) {
      d.wantPlaying = false;
      return false;
    }
  }

  function stopAudio() {
    d.wantPlaying = false; // pause 이벤트는 나중에 오므로 먼저 뜻을 바꿔 둔다
    if (d.audio && !d.audio.paused) d.audio.pause();
    stopTest();
  }

  function stopTest() {
    clearTimeout(d.testTimer);
    d.testTimer = null;
    if (d.testAudio && !d.testAudio.paused) d.testAudio.pause();
  }

  // 시험 소리: 따로 한 번만 (반복 없음)
  async function playTest() {
    stopTest();
    if (!d.testAudio) {
      d.testAudio = document.createElement('audio');
      d.testAudio.preload = 'auto';
      d.testAudio.setAttribute('playsinline', '');
      d.testAudio.loop = false;
      document.body.appendChild(d.testAudio);
    }
    const t = d.testAudio;
    t.src = url('sounds/alarm.wav');
    t.currentTime = 0;
    try {
      await t.play();
      return true;
    } catch (e) {
      return false;
    }
  }

  // 깨우는 소리. 이어폰 모드에서 소리 길이 확인되지 않았으면 내지 않는다
  async function alarmSound() {
    if (!d.sound) return;
    if (!d.audio || d.audio.paused) {
      d.sound = false;
      d.earLost = true;
      return;
    }
    if (!(await playTrack('alarm'))) {
      d.sound = false;
      d.earLost = true;
      refresh();
    }
  }

  // ---- 카메라 · 판단기 ----

  function loadLandmarker() {
    if (window.drowsyTestDetector) return Promise.resolve({ test: true });
    if (!d.lmPromise) {
      d.lmPromise = (async () => {
        let lastErr;
        for (const src of [LOCAL, CDN]) {
          try {
            const local = src === LOCAL;
            const vision = await import(local ? url(src.bundle) : src.bundle);
            const files = await vision.FilesetResolver.forVisionTasks(local ? url(src.wasm) : src.wasm);
            const make = (delegate) => vision.FaceLandmarker.createFromOptions(files, {
              baseOptions: { modelAssetPath: local ? url(src.model) : src.model, delegate },
              runningMode: 'VIDEO',
              numFaces: 1,
              outputFaceBlendshapes: true,
            });
            try {
              d.landmarker = await make('GPU');
            } catch (e) {
              d.landmarker = await make('CPU');
            }
            return d.landmarker;
          } catch (e) {
            lastErr = e;
          }
        }
        throw lastErr || new Error('load');
      })().catch((e) => {
        d.lmPromise = null; // 다음에 다시 시도
        throw e;
      });
    }
    return d.lmPromise;
  }

  // { face: 얼굴이 보이나, closed: 두 눈 감김 점수 중 작은 쪽 }
  function detect() {
    if (window.drowsyTestDetector) return window.drowsyTestDetector();
    const v = d.video;
    if (!v || v.readyState < 2 || !d.landmarker) return { face: false, closed: 0 };
    const res = d.landmarker.detectForVideo(v, performance.now());
    const shapes = res && res.faceBlendshapes && res.faceBlendshapes[0];
    if (!shapes) return { face: false, closed: 0 };
    const get = (n) => (shapes.categories.find((c) => c.categoryName === n) || {}).score || 0;
    return { face: true, closed: Math.min(get('eyeBlinkLeft'), get('eyeBlinkRight')) };
  }

  function camBox() {
    let box = document.getElementById('drowsy-cam');
    if (!box) {
      box = document.createElement('div');
      box.id = 'drowsy-cam';
      box.className = 'drowsy-cam';
      box.innerHTML = '<video muted playsinline autoplay></video><span class="drowsy-cam-tag">저장·전송 안 해요</span>';
      document.body.appendChild(box);
    }
    return box;
  }

  const stale = (g) => g !== d.gen;

  // 카메라를 켠다. 기다리는 사이 끄기·숨김·다시 켜기가 있었으면 받은 카메라를 바로 끄고 false
  async function startCamera(g) {
    if (d.stream) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nocam');
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } }, audio: false });
    if (stale(g) || d.stream || d.phase !== 'loading') {
      s.getTracks().forEach((t) => t.stop());
      return !stale(g) && !!d.stream;
    }
    d.stream = s;
    const box = camBox();
    box.hidden = false;
    d.video = box.querySelector('video');
    d.video.srcObject = s;
    try { await d.video.play(); } catch (e) { /* muted autoplay라 보통 된다 */ }
    return !stale(g);
  }

  function stopCamera() {
    clearInterval(d.loop);
    d.loop = null;
    if (d.stream) d.stream.getTracks().forEach((t) => t.stop());
    d.stream = null;
    const box = document.getElementById('drowsy-cam');
    if (box) box.hidden = true;
    if (d.video) d.video.srcObject = null;
    if (d.wakeLock) d.wakeLock.release().catch(() => {});
    d.wakeLock = null;
    d.closedSince = 0;
    d.openSince = 0;
  }

  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !d.wakeLock) {
        d.wakeLock = await navigator.wakeLock.request('screen');
        d.wakeLock.addEventListener('release', () => { d.wakeLock = null; });
      }
    } catch (e) { /* 안 되면 화면 자동 잠금을 길게 해 두어야 한다 */ }
  }

  // 카메라 + 판단기를 켜서 감지를 시작한다. 중간에 바뀌었으면 false
  async function bringUp(g) {
    if (!(await startCamera(g))) return false;
    await loadLandmarker();
    if (stale(g)) return false;
    d.phase = 'on';
    keepAwake();
    clearInterval(d.loop);
    d.loop = setInterval(tick, CHECK_MS);
    return true;
  }

  function tick() {
    if (!state || !state.timer) {
      stop(false);
      return;
    }
    if (d.phase !== 'on' || ui.timerAsk) return;
    let r;
    try {
      r = detect();
    } catch (e) {
      return;
    }
    const now = Date.now();
    d.face = !!r.face;
    const closed = r.face && r.closed > CLOSED_SCORE;
    if (closed) {
      d.openSince = 0;
      if (!d.closedSince) d.closedSince = now;
      if (!d.episode && now - d.closedSince >= CLOSED_MS) beginEpisode(d.closedSince);
      return;
    }
    if (!r.face) {
      // 얼굴이 안 보이면 자리 비움으로 본다 (졸음으로 치지 않음). 졸음 중이었으면 거기서 끝
      d.closedSince = 0;
      d.openSince = 0;
      if (d.episode) endEpisode(now);
      return;
    }
    if (!d.openSince) d.openSince = now;
    if (d.episode) {
      if (now - d.openSince >= OPEN_MS) endEpisode(d.openSince);
    } else if (d.closedSince && now - d.openSince >= OPEN_BLIP_MS) {
      d.closedSince = 0;
    }
  }

  function beginEpisode(start) {
    d.episode = { start };
    d.alarm = true;
    alarmSound();
    showAlarm();
  }

  // 졸음 끝: 졸았던 시간을 타이머에 쌓는다
  function endEpisode(end) {
    if (!d.episode) return;
    const ms = Math.max(0, end - d.episode.start);
    d.episode = null;
    d.closedSince = 0;
    if (state && state.timer) {
      state.timer.drowsyMs = (state.timer.drowsyMs || 0) + ms;
      state.timer.drowsyCount = (state.timer.drowsyCount || 0) + 1;
      save();
    }
    showAlarm();
  }

  function showAlarm() {
    let box = document.getElementById('drowsy-alarm');
    if (!d.alarm) {
      if (box) box.remove();
      refresh();
      return;
    }
    if (!box) {
      box = document.createElement('div');
      box.id = 'drowsy-alarm';
      box.className = 'drowsy-alarm';
      document.body.appendChild(box);
    }
    box.innerHTML = `
      <div class="drowsy-alarm-card">
        <div class="drowsy-alarm-face">😴</div>
        <h2>졸았어요!</h2>
        <p>${d.sound ? '' : '소리 없이 기록하는 중이에요. '}졸았던 시간은 공부 시간에서 빼요.</p>
        <button class="btn big primary wide" data-action="drowsy-awake">깼어요</button>
      </div>`;
  }

  async function awake() {
    if (d.episode) endEpisode(Date.now());
    d.alarm = false;
    d.closedSince = 0;
    d.openSince = 0;
    if (d.sound && !(await playTrack('silence'))) {
      d.sound = false;
      d.earLost = true;
    }
    showAlarm();
    toast('좋아요, 다시 해 봐요!');
  }

  // ---- 켜기 · 끄기 ----

  function failed(e) {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    toast(denied ? '카메라를 쓸 수 없어요. 설정에서 이 앱의 카메라를 허용해 주세요.' : '졸음 알림을 켜지 못했어요. 인터넷이 되는 곳에서 한 번 켜 주세요.');
    stop(true);
  }

  async function start(withSound) {
    if (!state || !state.timer || active()) return;
    stopAudio(); // 시험 소리 등 이전 소리를 먼저 끈다
    const g = ++d.gen;
    d.phase = 'loading';
    d.note = '';
    d.earLost = false;
    d.sound = false;
    // 소리 길을 먼저 연다 (누른 순간이어야 아이폰이 허락한다). 켜 있는 동안 무음을 계속 튼다
    if (withSound) {
      d.sound = await playTrack('silence');
      if (stale(g)) return;
      if (!d.sound) {
        stopAudio();
        d.earLost = true;
        d.note = '소리를 켜지 못했어요. 소리 없이 기록만 해요.';
      }
    }
    state.timer.drowsyOn = true;
    save();
    refresh();
    try {
      if (!(await bringUp(g))) return;
    } catch (e) {
      if (!stale(g)) failed(e);
      return;
    }
    refresh();
  }

  // full: 사람이 끈 것 (다음에 앱을 열어도 다시 켜지 않음)
  function stop(full = true) {
    d.gen += 1;
    if (d.episode) endEpisode(Date.now());
    d.alarm = false;
    showAlarm();
    stopCamera();
    stopAudio();
    d.phase = 'off';
    d.sound = false;
    d.earLost = false;
    d.note = '';
    if (full && state && state.timer && state.timer.drowsyOn) {
      state.timer.drowsyOn = false;
      save();
    }
    refresh();
  }

  // 타이머를 끝낼 때: 졸음을 마무리하고 끈다. 졸았던 분을 돌려준다
  function finish() {
    if (d.episode) endEpisode(Date.now());
    const ms = state && state.timer ? state.timer.drowsyMs || 0 : 0;
    stop(false);
    return Math.round(ms / 60000);
  }

  function refresh() {
    if (typeof renderTimerBar === 'function') renderTimerBar();
  }

  // 다시 켤 때 소리는 사람이 눌러야만 (이어폰이 그대로인지 모르니 스스로 켜지 않는다)
  function needRearm() {
    d.sound = false;
    d.earLost = true;
    d.note = mode() === 'earphone'
      ? '소리는 꺼져 있어요. 🎧 이어폰을 꽂고 "다시 꽂았어요"를 눌러 주세요.'
      : '소리는 꺼져 있어요. "소리 다시 켜기"를 눌러 주세요.';
  }

  // 앱이 뒤로 가면 카메라와 소리를 끄고, 돌아오면 카메라만 다시 켠다
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') {
      if (!active()) return;
      d.gen += 1; // 켜는 중이던 일은 버린다
      if (d.episode) endEpisode(Date.now());
      stopCamera();
      stopAudio();
      needRearm();
      d.phase = 'paused';
      return;
    }
    if (d.phase !== 'paused') return;
    if (!state || !state.timer) {
      stop(false);
      return;
    }
    const g = ++d.gen;
    d.phase = 'loading';
    refresh();
    try {
      if (!(await bringUp(g))) return;
    } catch (e) {
      if (!stale(g)) failed(e);
      return;
    }
    refresh();
  });

  async function action(name, el) {
    switch (name) {
      case 'drowsy-open': d.phase = 'ask'; break;
      case 'drowsy-cancel': stopAudio(); d.phase = 'off'; break;
      case 'drowsy-test':
        if (!(await playTest())) toast('소리를 낼 수 없어요. 무음 모드나 소리 크기를 확인해 주세요.');
        return;
      case 'drowsy-start': await start(true); return;
      case 'drowsy-start-quiet': await start(false); return;
      case 'drowsy-off': stop(true); return;
      case 'drowsy-awake': await awake(); return;
      case 'drowsy-rearm':
        if (!active()) return;
        d.sound = await playTrack('silence');
        d.earLost = !d.sound;
        d.note = d.sound ? '' : '소리를 켜지 못했어요.';
        if (d.sound) toast(mode() === 'earphone' ? '🎧 이어폰으로 다시 깨워 줄게요.' : '🔊 소리로 깨워 줄게요.');
        break;
      case 'drowsy-mode':
        setMode(el.value);
        // 켜 있는 동안 이어폰만으로 바꾸면 지금 소리 길은 믿지 않는다
        if (mode() === 'earphone' && active()) {
          stopAudio();
          needRearm();
        }
        return;
      default: return;
    }
    refresh();
  }

  document.addEventListener('change', (e) => {
    if (e.target && e.target.dataset && e.target.dataset.action === 'drowsy-mode') action('drowsy-mode', e.target);
  });

  // 졸음 알림을 켜 둔 채 닫았던 타이머면, 앱을 다시 열 때 이어서 켠다 (소리는 누를 때까지 없음)
  async function resume() {
    if (!state || !state.timer || !state.timer.drowsyOn || d.phase !== 'off') return;
    const g = ++d.gen;
    d.phase = 'loading';
    needRearm();
    refresh();
    try {
      if (!(await bringUp(g))) return;
    } catch (e) {
      if (!stale(g)) stop(true);
      return;
    }
    refresh();
  }

  window.drowsy = {
    barHtml, settingsCard, action, finish, resume,
    get info() { return { phase: d.phase, alarm: d.alarm, sound: d.sound, earLost: d.earLost, episode: !!d.episode, face: d.face, live: !!d.stream }; },
    CLOSED_MS, CLOSED_SCORE,
  };
}());
