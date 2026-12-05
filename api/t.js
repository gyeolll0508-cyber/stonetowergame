/* =========================================================
 * api/t.js — 돌탑 공유 링크 /t/<돌탑 번호> (B5, Vercel 함수)
 *  카카오톡·인스타 DM 같은 메신저는 링크를 받으면 이 주소의 HTML에서
 *  Open Graph 태그(제목·설명·이미지)를 읽어 미리보기 카드를 만들어요.
 *  사람이 누르면 바로 게임(/?t=<번호>)으로 넘어가서 그 돌탑 앞으로 가요.
 *
 *  필요한 환경 변수 (Vercel → Project → Settings → Environment Variables)
 *   - SUPABASE_URL      : https://<프로젝트>.supabase.co
 *   - SUPABASE_ANON_KEY : Publishable(anon) 키 — js/supabase-config.js의 key와 같은 공개용 키
 *  없으면 돌탑 정보 없이 기본 카드로 보여 줘요(링크는 그대로 동작).
 *  ※ service_role/secret 키는 넣지 마세요. 읽기만 하니 공개 키로 충분해요.
 * ========================================================= */
'use strict';

// 미리보기 이미지 (1200×630)
//  - 돌탑 주인이 게임에서 올린 카드(Supabase Storage tower-cards/<번호>.png, js/photo.js refreshCard)가 있으면 그것
//  - 없으면 기본 이미지 /og.png
const OG_IMAGE = '/og.png';
const CARD_BUCKET = 'tower-cards';
const SITE_NAME = '사이버 돌탑 쌓기';
const CATS = { study: '📚 학업', job: '💼 취업', love: '💘 연애', health: '🍀 건강', friend: '🤝 우정', etc: '✨ 기타' };   // js/data.js CATEGORIES와 같아요

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// 돌탑 카드 이미지가 있는지 (없으면 메신저에 깨진 이미지가 뜨지 않게 기본 이미지로)
async function cardImage(id, height) {
  const url = process.env.SUPABASE_URL;
  if (!url || !id) return null;
  const img = url.replace(/\/+$/, '') + '/storage/v1/object/public/' + CARD_BUCKET + '/' + id + '.png';
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, 1500);
  try {
    const r = await fetch(img, { method: 'HEAD', signal: ctrl.signal });
    // 높이가 바뀌면 주소도 바뀌게(?v=) — 메신저가 예전 카드를 계속 보여 주지 않도록
    return r.ok ? img + '?v=' + (height | 0) : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function loadTower(id) {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, 2500);
  try {
    const r = await fetch(url.replace(/\/+$/, '') + '/rest/v1/stone_towers?select=id,nickname,wish,height,cat&id=eq.' + id, {
      headers: { apikey: key, Authorization: 'Bearer ' + key, Accept: 'application/json' },
      signal: ctrl.signal
    });
    if (!r.ok) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function (req, res) {
  const id = String((req.query && req.query.id) || '').replace(/[^0-9]/g, '').slice(0, 18);
  const proto = (req.headers['x-forwarded-proto'] || 'https').split(',')[0];
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'stonetower.net';
  const origin = proto + '://' + host;
  const game = origin + '/' + (id ? '?t=' + id : '');
  const t = id ? await loadTower(id) : null;
  const card = t ? await cardImage(id, t.height) : null;
  const image = card || origin + OG_IMAGE;

  const title = t ? t.nickname + '님의 돌탑 ' + (t.height || 0) + '층' : SITE_NAME + ' · 충북대';
  const desc = t
    ? (CATS[t.cat] ? CATS[t.cat] + ' · ' : '') + '“' + String(t.wish || '').slice(0, 60) + '” — 나도 쌓으러 가기 🪨'
    : '충북대 3D 캠퍼스를 거닐며 소원을 담아 돌탑을 쌓아요 🪨';

  const html = '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + esc(title) + '</title>' +
    '<meta name="description" content="' + esc(desc) + '">' +
    '<meta property="og:type" content="website">' +
    '<meta property="og:site_name" content="' + esc(SITE_NAME) + '">' +
    '<meta property="og:title" content="' + esc(title) + '">' +
    '<meta property="og:description" content="' + esc(desc) + '">' +
    '<meta property="og:url" content="' + esc(origin + '/t/' + id) + '">' +
    '<meta property="og:image" content="' + esc(image) + '">' +
    '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">' +
    '<meta name="twitter:card" content="summary_large_image">' +
    '<meta http-equiv="refresh" content="0; url=' + esc(game) + '">' +
    '<link rel="canonical" href="' + esc(game) + '">' +
    '</head><body style="font-family:sans-serif;text-align:center;padding:40px">' +
    '<p>🪨 <a href="' + esc(game) + '">' + esc(title) + ' 보러 가기</a></p>' +
    '</body></html>';

  res.statusCode = 200;   // 없는 돌탑이어도 게임으로는 넘어가요
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // 메신저가 자주 다시 읽지 않게 10분 캐시 (높이가 바뀌어도 10분 안에 새로 반영)
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=600, stale-while-revalidate=86400');
  res.end(html);
};
