// ╔══════════════════════════════════════════════════════════════════════════════════════╗
// ║  ⚠ 바꾸지 말 것 — 블로그 사진 보관 장소 (2026-12-24 회장님 승인)                          ║
// ║  ARTPLAY 블로그에 올라간 글의 사진은 이 주소를 그대로 보여 준다 (네이버가 가져가지 않음).        ║
// ║  ① 사진 주소 모양: /api/img/<id>.jpg  — 앱 버전·파일 구조가 바뀌어도 이 모양을 바꾸지 않는다.   ║
// ║  ② 저장소 이름: Netlify Blobs "artplay-photos-v1" (사진 전용. 앱의 다른 기록과 섞지 않는다).     ║
// ║     1.7.3까지 쓰던 "artplay-img"는 읽기용으로 계속 확인한다 (그 안 사진도 계속 보이게).          ║
// ║  ③ 사진을 지우는 코드를 넣지 않는다. 이 사이트(Netlify 사이트)를 지우면 블로그 사진이 모두 깨진다. ║
// ║  사진을 옮겨야 하면: 앱 [설정] → [사진 장부 내려받기]로 어느 글에 어느 사진을 썼는지 보고 다시 올린다. ║
// ╚══════════════════════════════════════════════════════════════════════════════════════╝
// 블로그 사진 보관 (노트북 [그림과 글 함께 복사]·[네이버에 올리기]용)
//   POST /api/img            몸통 = 사진 1장 (image/jpeg, 1.5MB까지)  → { ok, id, path: "/api/img/<id>.jpg", left }
//   GET  /api/img/<id>.jpg   그 사진 (image/jpeg, 1년 캐시 — 내용이 바뀌지 않는 주소)
// 왜: 네이버 블로그 PC 편집기는 data: 그림을 "허용되지 않는 사진"으로 막고, https 주소 그림은 받아 준다.
// 1.8.0 (2026-12-24 회장님 지시 "이렇게 올려도 남아있게 해줘"): 네이버가 붙여 넣은 사진을 자기 서버로 가져가지 않고
//   우리 주소를 그대로 보여 주는 것을 확인 → 24시간 뒤 지우던 것을 멈추고 **지우지 않고 계속 보관**한다.
//   같은 사진(같은 내용)을 다시 올리면 새로 저장하지 않고 같은 주소를 돌려준다 (저장 용량이 덜 늘게).
// 올리기(POST)는 접속 코드가 맞을 때만 (머리글 x-shop-code, 틀리면 401). 같은 IP 하루 60장, 앱 전체 하루 1500장까지.
import crypto from "node:crypto";
import { getGuardStore, kstDate, NO_STORE, checkCode } from "../lib/guard.mjs";
import { json, clientIp } from "../lib/claude.mjs";

export const MAX_BYTES = 1.5e6;        // 한 장 최대 1.5MB
export const IP_DAILY = 60;            // 같은 IP 하루 60장
export const ALL_DAILY = 1500;         // 앱 전체 하루 1500장 (마지막 안전줄)
const ID_RE = /^([0-9a-z]{6,11})-([A-Za-z0-9_-]{22})$/;

export const PHOTO_STORE = "artplay-photos-v1"; // 사진 전용 저장소 (새로 올리는 사진). 이름을 바꾸지 않는다
export const OLD_STORE = "artplay-img";         // 1.7.3까지의 저장소 (읽기만)
const memImg = {}; // 내 컴퓨터 시험(dev-server.mjs)에서만 쓰는 임시 사진 보관 (저장소 이름마다)
function memImgStore(name) {
  if (!memImg[name]) {
    const m = new Map();
    memImg[name] = {
      async set(k, buf) { m.set(k, Buffer.from(buf)); },
      async get(k) { return m.has(k) ? m.get(k) : null; }
    };
  }
  return memImg[name];
}
const imgStores = {};
function getImgStore(name = PHOTO_STORE) {
  const t = globalThis.__ARTPLAY_TEST_IMG_STORES__; if (t && t[name]) return Promise.resolve(t[name]);
  if (process.env.ARTPLAY_LOCAL_DEV === "1") return Promise.resolve(memImgStore(name));
  if (!imgStores[name]) {
    imgStores[name] = (async () => {
      try {
        const { getStore } = await import("@netlify/blobs");
        const s = getStore({ name });
        return {   // 지우기(delete)는 일부러 만들지 않는다
          async set(k, buf) { await s.set(k, new Blob([buf], { type: "image/jpeg" })); },
          async get(k) { const v = await s.get(k, { type: "arrayBuffer" }); return v ? Buffer.from(v) : null; }
        };
      } catch (e) {
        console.error("[img] Netlify Blobs를 쓸 수 없어요:", e && e.message);
        imgStores[name] = null;
        const err = new Error("no_store"); err.code = "no_store"; throw err;
      }
    })();
  }
  return imgStores[name];
}
// 사진 읽기: 사진 전용 저장소 → 없으면 예전 저장소
async function readPhoto(id) {
  const b = await (await getImgStore(PHOTO_STORE)).get(id);
  if (b) return b;
  try { return await (await getImgStore(OLD_STORE)).get(id); } catch (_) { return null; }
}

// id = 올린 시각(36진수) + "-" + 무작위 22글자 (짐작할 수 없음). 시각은 기록용 (지우는 데는 쓰지 않음)
export function newId(now = Date.now()) { return now.toString(36) + "-" + crypto.randomBytes(16).toString("base64url"); }
export function idTime(id) { const m = ID_RE.exec(String(id || "")); return m ? parseInt(m[1], 36) : NaN; }
export function isJpeg(buf) { return !!buf && buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff; }
// 같은 사진 찾기: 내용 해시 → 처음 저장한 id ("h-…" 키, 사진 주소로는 열리지 않음)
export function hashKey(buf) { return "h-" + crypto.createHash("sha256").update("artplay-img|").update(buf).digest("hex").slice(0, 40); }
function ipKey(ip) { return crypto.createHash("sha256").update("artplay-img|" + (ip || "unknown")).digest("hex").slice(0, 24); }

export default async (req, context) => {
  try { return await handle(req, context); }
  catch (e) { if (e && e.code === "no_store") return json(503, NO_STORE); console.error(e); return json(500, { error: "server", message: "잠시 문제가 생겼어요. 다시 해 주세요." }); }
};

async function handle(req, context) {
  const url = new URL(req.url);
  if (req.method === "GET") return serve(url.pathname);
  if (req.method !== "POST" || !/^\/api\/img\/?$/.test(url.pathname)) return json(405, { error: "method", message: "잘못된 요청이에요." });

  // 접속 코드 먼저 (코드 없음·틀림 401, 여러 번 틀리면 잠금 423, 코드 설정 없음 503)
  const c = await checkCode(req.headers.get("x-shop-code"), clientIp(req, context));
  if (!c.ok) return json(c.status, { error: c.error, message: c.message });

  const type = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (type !== "image/jpeg") return json(415, { error: "bad_type", message: "JPEG 사진만 올릴 수 있어요." });
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_BYTES) return json(413, { error: "too_big", message: "사진 한 장이 너무 커요 (1.5MB까지)." });
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > MAX_BYTES) return json(413, { error: "too_big", message: "사진 한 장이 너무 커요 (1.5MB까지)." });
  if (!isJpeg(buf)) return json(415, { error: "bad_type", message: "JPEG 사진만 올릴 수 있어요." });

  // 하루 한도 (같은 IP, 앱 전체) — 숫자만 기록
  const guard = await getGuardStore();
  const day = kstDate();
  const kIp = "img:" + day + ":" + ipKey(clientIp(req, context)), kAll = "img:" + day + ":_all";
  const ipN = Number(((await guard.get(kIp)) || {}).n) || 0;
  const allN = Number(((await guard.get(kAll)) || {}).n) || 0;
  if (ipN >= IP_DAILY) return json(429, { error: "img_limit", message: "오늘 올릴 수 있는 사진(" + IP_DAILY + "장)을 다 썼어요. 내일 다시 해 주세요. 지금은 한 칸씩 복사를 써 주세요." });
  if (allN >= ALL_DAILY) return json(429, { error: "img_all_limit", message: "오늘은 사진 올리기가 많아 잠시 멈췄어요. 한 칸씩 복사를 써 주세요." });
  await guard.setJSON(kIp, { n: ipN + 1 });
  await guard.setJSON(kAll, { n: allN + 1 });

  const store = await getImgStore();
  const left = Math.max(0, IP_DAILY - ipN - 1), hk = hashKey(buf);
  // 같은 사진이 이미 있으면 같은 주소를 다시 쓴다
  try {
    const prev = await store.get(hk), pid = prev ? prev.toString("utf8") : "";
    if (pid && Number.isFinite(idTime(pid)) && await readPhoto(pid)) return json(200, { ok: true, id: pid, path: "/api/img/" + pid + ".jpg", left, same: true });
  } catch (_) {}
  const id = newId();
  await store.set(id, buf);
  try { await store.set(hk, Buffer.from(id, "utf8")); } catch (_) {}
  return json(200, { ok: true, id, path: "/api/img/" + id + ".jpg", left });
}

async function serve(pathname) {
  const m = /^\/api\/img\/([^/]+)\.jpg$/.exec(pathname);
  const id = m && m[1];
  const t = idTime(id);
  const gone = () => new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  if (!Number.isFinite(t)) return gone();
  const buf = await readPhoto(id);   // 1.8.0: 오래됐다고 지우지 않는다. 새 저장소 → 예전 저장소 순으로 찾는다
  if (!buf) return gone();
  return new Response(buf, {
    status: 200,
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(buf.length),
      // 사진 내용은 바뀌지 않으니 오래 캐시해, 블로그 손님이 볼 때마다 함수가 돌지 않게
      "netlify-cdn-cache-control": "public, max-age=31536000, immutable",
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin"
    }
  });
}

export const config = { path: ["/api/img", "/api/img/*"], method: ["GET", "POST"] };
