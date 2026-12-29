// ---------- 졸음 알림 ----------
// 공부 타이머가 도는 동안 앞 카메라로 눈을 본다. 두 눈을 오래 감고 있으면 깨운다.
// - 영상은 이 기기 안에서만 본다. 저장하지도, 어디로 보내지도 않는다.
// - 독서실: 이어폰으로만 소리를 낸다. 이어폰이 없거나 빠지면 소리 없이 졸음 시간만 기록한다.
// - 졸았던 시간은 공부 시간에서 빼고, 기록에 "졸음 ○분"으로 남긴다.
// app.js의 전역(state, ui, save, render, toast, esc)을 쓴다. app.js 다음에 불러온다.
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
    phase: 'off', // off | ask | loading | on
    stream: null,
    video: null,
    audio: null,
    landmarker: null,
    loop: null,
    wakeLock: null,
    closedSince: 0, // 두 눈을 감기 시작한 때
    openSince: 0, // 감는 중/졸음 중 눈을 뜨기 시작한 때
    face: false,
    episode: null, // { start } 졸음이 시작된 때 (감기 시작한 때부터)
    alarm: false, // 알람 화면이 떠 있음 ("깼어요"까지)
    sound: false, // 지금 소리를 낼 수 있음 (이어폰 확인됨 또는 스피커 모드)
    ourPause: false,
    earLost: false,
    note: '',
  };

  const url = (p) => new URL(p, location.href).href;
  const mode = () => {
    try { return localStorage.getItem(MODE_KEY) === 'speaker' ? 'speaker' : 'earphone'; } catch (e) { return 'earphone'; }
  };
  const setMode = (m) => {
    try { localStorage.setItem(MODE_KEY, m === 'speaker' ? 'speaker' : 'earphone'); } catch (e) { /* 저장 못 해도 기본값 */ }
  };

  // ---- 화면 조각 (app.js가 그린다) ----

  function barHtml() {
    if (!state || !state.timer) return '';
    const on = d.phase === 'on' || d.phase === 'loading';
    const mins = Math.round((state.timer.drowsyMs || 0) / 60000);
    if (d.phase === 'ask') return askHtml();
    if (!on) {
      return `<button class="btn small drowsy-btn" data-action="drowsy-open">😴 졸음 알림</button>`;
    }
    const how = d.sound ? (mode() === 'speaker' ? '스피커' : '🎧 이어폰') : '소리 없이 기록만';
    return `
      <div class="drowsy-status">
        <span>😴 ${d.phase === 'loading' ? '준비 중…' : `켜짐 · ${how}`}${mins ? ` · 졸음 ${mins}분` : ''}</span>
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
        ${ear ? '<p class="drowsy-q">🎧 이어폰 꽂았어요? 소리는 이어폰으로만 나가요.</p>' : '<p class="drowsy-q">🔊 스피커 모드예요 (집). 독서실이면 ⚙ 설정에서 "이어폰만"으로 바꿔 주세요.</p>'}
        <div class="timer-buttons">
          <button class="btn" data-action="drowsy-test">시험 소리 듣기</button>
          <button class="btn primary" data-action="drowsy-start">${ear ? '꽂았어요, 켜기' : '켜기'}</button>
          ${ear ? '<button class="btn" data-action="drowsy-start-quiet">이어폰 없이 (소리 없이 기록만)</button>' : ''}
          <button class="linklike small" data-action="drowsy-cancel">닫기</button>
        </div>
      </div>`;
  }

  function settingsCard() {
    const m = mode();
    const opt = (v, label, sub) => `
      <label class="chip"><input type="radio" name="drowsy-mode" value="${v}" data-action="drowsy-mode"${m === v ? ' checked' : ''}><span>${label}</span></label>${sub}`;
    return `
    <section class="card">
      <h2>졸음 알림</h2>
      <p class="sub">공부 타이머를 켜고 "😴 졸음 알림"을 누르면, 눈을 ${CLOSED_MS / 1000}초 넘게 감고 있을 때 깨워 줘요. 졸았던 시간은 공부 시간에서 빠져요.</p>
      <div class="chips">${opt('earphone', '🎧 이어폰만 (독서실)', '')}${opt('speaker', '🔊 스피커도 (집)', '')}</div>
      <p class="meta">이어폰만: 이어폰이 없거나 빠지면 소리를 내지 않고 졸음 시간만 기록해요. 이 기기에만 저장돼요.</p>
    </section>`;
  }

  // ---- 소리 (하나의 audio 요소로만. 이어폰 모드에서 스피커로 새지 않게) ----

  function audioEl() {
    if (d.audio) return d.audio;
    const a = document.createElement('audio');
    a.preload = 'auto';
    a.setAttribute('playsinline', '');
    a.loop = true;
    a.addEventListener('pause', () => {
      if (d.ourPause) return;
      // 우리가 멈추지 않았는데 멈췄다 = 아이폰에서 이어폰이 빠졌을 때 (또는 다른 앱이 소리를 가져감)
      if (d.phase !== 'on' && d.phase !== 'loading') return;
      if (mode() === 'earphone' && d.sound) {
        d.sound = false;
        d.earLost = true;
        d.note = '이어폰이 빠진 것 같아요. 소리 없이 졸음 시간만 기록해요.';
        toast(d.note);
        refresh();
      }
    });
    document.body.appendChild(a);
    d.audio = a;
    return a;
  }

  async function playTrack(name) {
    const a = audioEl();
    const src = url(`sounds/${name}.wav`);
    d.ourPause = true;
    if (a.src !== src) a.src = src;
    a.currentTime = 0;
    try {
      await a.play();
      return true;
    } catch (e) {
      return false;
    } finally {
      d.ourPause = false;
    }
  }

  function stopAudio() {
    if (!d.audio) return;
    d.ourPause = true;
    d.audio.pause();
    d.ourPause = false;
  }

  // ---- 카메라 · 판단기 ----

  async function loadLandmarker() {
    if (d.landmarker) return d.landmarker;
    if (window.drowsyTestDetector) {
      d.landmarker = { test: true };
      return d.landmarker;
    }
    let lastErr;
    for (const src of [LOCAL, CDN]) {
      try {
        const vision = await import(src === LOCAL ? url(src.bundle) : src.bundle);
        const files = await vision.FilesetResolver.forVisionTasks(src === LOCAL ? url(src.wasm) : src.wasm);
        const make = (delegate) => vision.FaceLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: src === LOCAL ? url(src.model) : src.model, delegate },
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
  }

  // { face: 얼굴이 보이나, closed: 두 눈 감김 점수 중 작은 쪽 }
  function detect() {
    if (window.drowsyTestDetector) return window.drowsyTestDetector();
    const v = d.video;
    if (!v || v.readyState < 2 || !d.landmarker || !d.landmarker.detectForVideo) return { face: false, closed: 0 };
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

  async function startCamera() {
    if (d.stream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nocam');
    d.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } }, audio: false });
    const box = camBox();
    box.hidden = false;
    d.video = box.querySelector('video');
    d.video.srcObject = d.stream;
    try { await d.video.play(); } catch (e) { /* autoplay muted이면 보통 된다 */ }
    keepAwake();
    clearInterval(d.loop);
    d.loop = setInterval(tick, CHECK_MS);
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
    } catch (e) { /* 안 되면 화면 자동 잠금을 길게 해 달라고 설명서에서 안내 */ }
  }

  function tick() {
    if (!state || !state.timer) {
      stop(false);
      return;
    }
    if (ui.timerAsk) return; // "끝"을 눌러 묻는 중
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
    // 눈을 뜸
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
    if (d.sound) playTrack('alarm');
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
    if (d.sound) await playTrack('silence');
    showAlarm();
    toast('좋아요, 다시 해 봐요!');
  }

  // ---- 켜기 · 끄기 ----

  async function start(withSound) {
    if (!state || !state.timer) return;
    d.phase = 'loading';
    d.note = '';
    d.earLost = false;
    // 소리 길을 먼저 연다 (누른 순간이어야 아이폰이 허락한다). 켜 있는 동안 무음을 계속 튼다
    d.sound = withSound ? await playTrack('silence') : false;
    if (withSound && !d.sound) d.note = '소리를 켜지 못했어요. 소리 없이 기록만 해요.';
    refresh();
    try {
      await startCamera();
      await loadLandmarker();
      d.phase = 'on';
      state.timer.drowsyOn = true;
      save();
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      toast(denied ? '카메라를 쓸 수 없어요. 설정에서 이 앱의 카메라를 허용해 주세요.' : '졸음 알림을 켜지 못했어요. 인터넷이 되는 곳에서 한 번 켜 주세요.');
      stop(false);
      return;
    }
    refresh();
  }

  // full: 사람이 끈 것 (다음에 앱을 열어도 다시 켜지 않음)
  function stop(full = true) {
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

  // 앱이 뒤로 가면 카메라를 끄고, 돌아오면 타이머가 돌고 있을 때 다시 켠다
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') {
      if (d.phase === 'on' || d.phase === 'loading') {
        if (d.episode) endEpisode(Date.now());
        stopCamera();
        d.phase = 'paused';
      }
      return;
    }
    if (d.phase === 'paused' || (d.phase === 'off' && state && state.timer && state.timer.drowsyOn)) {
      if (!state || !state.timer) {
        d.phase = 'off';
        return;
      }
      d.phase = 'loading';
      refresh();
      try {
        await startCamera();
        await loadLandmarker();
        d.phase = 'on';
        if (d.sound && d.audio && d.audio.paused) {
          // 소리 길이 닫혔으면 다시 확인받는다
          d.sound = await playTrack('silence');
          if (!d.sound) {
            d.earLost = mode() === 'earphone';
            d.note = '소리가 꺼졌어요. 소리 없이 기록해요.';
          }
        }
      } catch (e) {
        stop(false);
      }
      refresh();
    }
  });

  async function action(name, el) {
    switch (name) {
      case 'drowsy-open': d.phase = 'ask'; break;
      case 'drowsy-cancel': d.phase = 'off'; stopAudio(); break;
      case 'drowsy-test':
        if (!(await playTrack('alarm'))) toast('소리를 낼 수 없어요. 무음 모드나 소리 크기를 확인해 주세요.');
        else setTimeout(() => { if (d.phase === 'ask') stopAudio(); }, 2500);
        return;
      case 'drowsy-start': await start(true); return;
      case 'drowsy-start-quiet': await start(false); return;
      case 'drowsy-off': stop(true); break;
      case 'drowsy-awake': await awake(); return;
      case 'drowsy-rearm':
        d.sound = await playTrack('silence');
        d.earLost = !d.sound;
        d.note = d.sound ? '' : '소리를 켜지 못했어요.';
        if (d.sound) toast('🎧 이어폰으로 다시 깨워 줄게요.');
        break;
      case 'drowsy-mode': setMode(el.value); return;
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
    d.phase = 'loading';
    d.note = mode() === 'earphone' ? '소리는 꺼져 있어요. 🎧 이어폰을 꽂고 "다시 꽂았어요"를 눌러 주세요.' : '소리는 꺼져 있어요. "소리 다시 켜기"를 눌러 주세요.';
    d.earLost = true;
    refresh();
    try {
      await startCamera();
      await loadLandmarker();
      d.phase = 'on';
    } catch (e) {
      stop(false);
    }
    refresh();
  }

  window.drowsy = {
    barHtml, settingsCard, action, finish, resume,
    get info() { return { phase: d.phase, alarm: d.alarm, sound: d.sound, earLost: d.earLost, episode: !!d.episode, face: d.face }; },
    CLOSED_MS, CLOSED_SCORE,
  };
}());
