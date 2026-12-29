// 오프라인에서도 열리도록 앱 파일을 캐시한다 (네트워크 우선)
// app.js의 APP_VERSION과 같이 올린다
const CACHE = 'study-routine-v56';
// 졸음 알림의 얼굴 인식 파일(약 18MB)은 앱 버전과 따로 둔다. MediaPipe 버전이 바뀔 때만 새로 받는다
const MP_CACHE = 'mediapipe-1.5.0';
const FILES = ['./', 'index.html', 'style.css', 'planner.js', 'seed.js', 'app.js', 'drowsy.js', 'sounds/silence.wav', 'sounds/alarm.wav', 'firebase-config.js', 'cloud.js', 'sync.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png', 'vendor/anthropic-sdk.mjs'];

// 새 버전은 기다리지 않고 바로 자리를 잡는다 (앱이 이를 보고 한 번 새로 연다)
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

// 같은 주소의 다른 앱(진학 길잡이 uni/)의 캐시는 건드리지 않는다
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => (k.startsWith('study-routine-') && k !== CACHE) || (k.startsWith('mediapipe-') && k !== MP_CACHE)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  // 같은 주소의 앱 파일만 캐시한다. Firebase 통신은 건드리지 않는다
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  if (new URL(e.request.url).pathname.includes('/vendor/mediapipe/')) {
    // 캐시 먼저: 한 번 받으면 다시 받지 않는다
    e.respondWith(caches.open(MP_CACHE).then((c) => c.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.status === 200) c.put(e.request, res.clone()).catch(() => {});
      return res;
    }))));
    return;
  }
  // no-cache: GitHub Pages가 10분 동안 옛 파일을 주지 않게 매번 새 버전인지 확인한다
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        // 없는 파일(404)은 저장하지 않는다
        // 일부만 받은 응답(206)도 저장하지 않는다
        if (res.ok && res.status !== 206) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

// 매일 4시 반 "오늘 할 공부" 알림 (GitHub Actions → Firebase Cloud Messaging → 이 기기)
self.addEventListener('push', (e) => {
  let j = {};
  try {
    j = e.data ? e.data.json() : {};
  } catch (err) {
    j = { data: { body: e.data ? e.data.text() : '' } };
  }
  const d = j.data || {};
  const n = j.notification || {};
  const title = d.title || n.title || '공부 루틴';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || n.body || '오늘 할 공부를 확인해 보세요.',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: 'daily',
    data: { link: d.link || './?from=push' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = new URL((e.notification.data && e.notification.data.link) || './?from=push', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.registration.scope));
    if (open) return open.focus().then((c) => (c && 'navigate' in c ? c.navigate(link) : c));
    return self.clients.openWindow(link);
  }));
});
