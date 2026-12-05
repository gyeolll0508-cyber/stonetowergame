/* =========================================================
 * loadtest/http_sync.js — 돌탑 목록 받아 오기: 전체 vs 변경분 (E3)
 *
 *  게임 클라이언트(js/store.js)가 30초마다 하는 요청을 N명 분량으로 흉내 내요.
 *   MODE=full  : stone_towers 전체 (order=id, limit=2000) — 예전 방식
 *   MODE=delta : 최근 40초(30초 주기 + 10초 겹침) 안에 바뀐 돌탑 + 지워진 돌탑 목록
 *  쓰기(WRITERS명)가 함께 돌면서 돌탑 높이를 바꿔서 "바뀐 돌탑"이 생기게 해요.
 *
 *  실행 예 (테스트 프로젝트만)
 *   node loadtest/seed.mjs --towers 2000          # 먼저 돌탑 T개 만들기
 *   k6 run -e URL=... -e KEY=... -e MODE=delta -e N=200 -e WRITERS=5 \
 *          --summary-export=results/E3_T2000_delta_r1.json loadtest/http_sync.js
 *
 *  환경 변수
 *   URL, KEY   테스트 프로젝트 주소와 publishable(anon) 키
 *   MODE       full | delta (기본 delta)
 *   N          동시 사용자 수 → 초당 N/30번 조회 (기본 100)
 *   WRITERS    돌탑을 고치는 사용자 수 (기본 5, 0이면 읽기만). 익명 로그인을 써서
 *              Supabase 대시보드의 익명 로그인 제한(시간당 IP별)에 걸리지 않게 적게 두세요.
 *   WRITE_EVERY 쓰는 사람 한 명이 고치는 간격(초, 기본 10)
 *   DURATION   유지 시간(초, 기본 300)
 *   LIMIT      전체 조회 최대 행 수 (기본 2000, 클라이언트와 같아요. T가 더 크면 크게)
 *
 *  변경분 조회의 기준 시각은 이 컴퓨터 시계가 아니라 서버 시각이에요.
 *  응답의 Date 헤더로 시계 차이를 계속 재서(sync_clock_offset_ms) 보정해요.
 *  (게임은 받은 행의 updated_at 중 가장 늦은 값, 즉 서버 시각을 기준으로 삼아요)
 * ========================================================= */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const URL = (__ENV.URL || '').replace(/\/+$/, '');
const KEY = __ENV.KEY || '';
const MODE = __ENV.MODE === 'full' ? 'full' : 'delta';
const N = parseInt(__ENV.N || '100', 10);
const WRITERS = parseInt(__ENV.WRITERS || '5', 10);
const WRITE_EVERY = parseInt(__ENV.WRITE_EVERY || '10', 10);
const DURATION = parseInt(__ENV.DURATION || '300', 10);
const T = parseInt(__ENV.T || '0', 10);   // 넣어 둔 돌탑 수 (전체 조회가 잘리지 않았는지 확인용)
const LIMIT = parseInt(__ENV.LIMIT || '2000', 10);
const POLL_S = 30;
const OVERLAP_S = 10;
const COLS = 'id,owner_id,nickname,wish,height,last_height,color,cat,x,y,created_at,updated_at,tone,server_id';

if (!URL || !KEY) throw new Error('URL과 KEY를 -e URL=... -e KEY=... 로 넣어 주세요 (테스트 프로젝트)');
if (/kwkimnlhqnmuxozqhdog/.test(URL)) throw new Error('운영 프로젝트에는 부하 실험을 하지 않아요. 테스트 프로젝트 주소를 넣어 주세요');

const scenarios = {
  poll: {
    executor: 'constant-arrival-rate',
    exec: 'poll',
    rate: Math.max(1, N),          // N명이 30초에 한 번씩 → 30초에 N번
    timeUnit: POLL_S + 's',
    duration: DURATION + 's',
    preAllocatedVUs: Math.max(10, Math.ceil(N / 10)),
    maxVUs: Math.max(50, N)
  }
};
if (WRITERS > 0) {
  scenarios.write = {
    executor: 'constant-vus',
    exec: 'write',
    vus: WRITERS,
    duration: DURATION + 's'
  };
}

export const options = {
  scenarios: scenarios,
  thresholds: {
    'http_req_duration{name:towers}': ['p(95)<500'],
    'http_req_failed{scenario:poll}': ['rate<0.01']
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max']
};

const respBytes = new Trend('sync_resp_bytes');      // 조회 한 번에 받은 응답 본문 바이트 (압축 푼 뒤, UTF-8)
const respRows = new Trend('sync_resp_rows');        // 조회 한 번에 받은 행 수
const pollMs = new Trend('sync_poll_ms', true);      // 조회 한 번(변경분은 요청 2개)의 전체 시간
const writes = new Counter('sync_writes');
const clockOffset = new Trend('sync_clock_offset_ms');  // 서버 시각 − 이 컴퓨터 시각 (Date 헤더, 1초 해상도)
const respChars = new Trend('sync_resp_chars');     // 응답 본문 글자 수 (예전 sync_resp_bytes와 같은 값)
let offset = null;   // VU마다 따로: 서버 시각 − 이 컴퓨터 시각 (ms)
function noteDate(r, sent, got) {
  const d = r && r.headers && (r.headers['Date'] || r.headers['date']);
  const t = d ? Date.parse(d) : NaN;
  if (isNaN(t)) return;
  // Date는 초 단위로 잘려 있어서 요청 중간 시각과 비교하고 +500ms로 가운데를 맞춰요
  const o = t + 500 - (sent + got) / 2;
  offset = offset === null ? o : offset * 0.8 + o * 0.2;
  clockOffset.add(o);
}

const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, Accept: 'application/json' };

// UTF-8 바이트 수 (k6에는 TextEncoder가 없어서 직접 세요)
function utf8(str) {
  str = str || ''; let b = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) b += 1; else if (c < 0x800) b += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { b += 4; i++; } else b += 3;
  }
  return b;
}

function rows(res) {
  try { const a = res.json(); return Array.isArray(a) ? a.length : 0; } catch (e) { return 0; }
}

export function poll() {
  const t0 = Date.now();
  let bytes = 0, chars = 0, n = 0;
  if (MODE === 'full') {
    const r = http.get(URL + '/rest/v1/stone_towers?select=' + COLS + '&order=id&limit=' + LIMIT, { headers: H, tags: { name: 'towers' } });
    noteDate(r, t0, Date.now());
    check(r, { 'full 200': function (x) { return x.status === 200; } });
    // Supabase API의 Max rows(기본 1000)에 잘리면 전체 조회가 아니게 돼요. T를 넘겨 확인해요
    if (T > 0) check(r, { 'full rows = min(LIMIT, T)': function (x) { return rows(x) === Math.min(LIMIT, T); } });
    bytes = utf8(r.body); chars = (r.body || '').length; n = rows(r);
  } else {
    if (offset === null) {   // 처음 한 번 서버 시각을 재요 (측정에 넣지 않아요)
      const a = Date.now();
      const h = http.request('HEAD', URL + '/rest/v1/stone_towers?select=id&limit=1', null, { headers: H, tags: { name: 'clock' } });
      noteDate(h, a, Date.now());
      if (offset === null) offset = 0;
    }
    const since = new Date(Date.now() + offset - (POLL_S + OVERLAP_S) * 1000).toISOString();
    const sent = Date.now();
    const res = http.batch([
      ['GET', URL + '/rest/v1/stone_towers?select=' + COLS + '&updated_at=gt.' + encodeURIComponent(since) + '&order=updated_at&limit=500', null, { headers: H, tags: { name: 'towers' } }],
      ['GET', URL + '/rest/v1/tower_deletions?select=tower_id,deleted_at&deleted_at=gt.' + encodeURIComponent(since) + '&limit=500', null, { headers: H, tags: { name: 'deletions' } }]
    ]);
    check(res[0], { 'delta 200': function (x) { return x.status === 200; } });
    check(res[1], { 'deletions 200': function (x) { return x.status === 200; } });
    noteDate(res[0], sent, Date.now());
    res.forEach(function (r) { bytes += utf8(r.body); chars += (r.body || '').length; n += rows(r); });
  }
  respBytes.add(bytes, { mode: MODE });
  respChars.add(chars, { mode: MODE });
  respRows.add(n, { mode: MODE });
  pollMs.add(Date.now() - t0, { mode: MODE });
}

// 쓰는 사람: 익명 로그인 → 내 돌탑 하나 세우기(간격 트리거에 걸리면 다른 자리) → 높이 바꾸기 반복
export function write() {
  const auth = http.post(URL + '/auth/v1/signup', JSON.stringify({}), { headers: { apikey: KEY, 'Content-Type': 'application/json' }, tags: { name: 'signup' } });
  if (!check(auth, { 'anon signup': function (x) { return x.status === 200; } })) { sleep(WRITE_EVERY); return; }
  const token = auth.json('access_token');
  const W = { apikey: KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  let id = null;
  for (let i = 0; i < 20 && !id; i++) {
    const body = { nickname: 'lt-w', wish: '[loadtest]', color: '#c76b4f', cat: 'study', x: 8000 + Math.floor(Math.random() * 3000), y: 8000 + Math.floor(Math.random() * 3000) };
    const r = http.post(URL + '/rest/v1/stone_towers?select=id', JSON.stringify(body), { headers: W, tags: { name: 'insert' } });
    if (r.status === 201) id = r.json()[0].id;
  }
  if (!id) { sleep(WRITE_EVERY); return; }
  const end = Date.now() + DURATION * 1000;
  let h = 1;
  while (Date.now() < end) {
    h = h % 30 + 1;
    const r = http.patch(URL + '/rest/v1/stone_towers?id=eq.' + id, JSON.stringify({ height: h, last_height: h }), { headers: W, tags: { name: 'update' } });
    if (r.status === 200) writes.add(1);
    sleep(WRITE_EVERY);
  }
}
