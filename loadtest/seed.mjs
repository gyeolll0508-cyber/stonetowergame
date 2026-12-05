#!/usr/bin/env node
/* =========================================================
 * loadtest/seed.mjs — 테스트 프로젝트에 실험용 돌탑 T개 만들기 / 지우기 (E3)
 *
 *   node loadtest/seed.mjs --towers 2000            # 실험용 돌탑을 모두 지우고 2000개 새로
 *   node loadtest/seed.mjs --clean                  # 실험용 돌탑만 지우기
 *
 *  환경 변수 (테스트 프로젝트만)
 *   SUPABASE_URL          https://<test-ref>.supabase.co
 *   SUPABASE_SERVICE_KEY  service_role(secret) 키 — RLS를 건너뛰어 여러 사람 몫을 한 번에 넣어요.
 *                         이 키는 파일에 저장하거나 커밋하지 마세요.
 *   SERVERS               서버 수 (기본 1) — server_id를 1..SERVERS로 고르게 나눠요
 *
 *  - 실험용 돌탑은 wish = '[loadtest]' 로 표시해서 지울 때 그것만 지워요.
 *  - 돌탑 간격 트리거(tower_gap 55px)를 지키도록 60px 격자에 놓아요.
 *    지도(3000×2100)에는 55px 간격으로 약 2천 개만 들어가서, 그보다 많으면 지도 밖 좌표까지 써요.
 *    (목록 받아 오기 실험에는 좌표가 상관없어요. 지도가 차는 문제 자체가 서버 분리의 이유예요)
 * ========================================================= */
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const has = (k) => args.includes(k);
const val = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_KEY || '';
const SERVERS = Math.max(1, parseInt(process.env.SERVERS || '1', 10));
const T = parseInt(val('--towers', '0'), 10);
const MARK = '[loadtest]';
const GRID = 60;
const BATCH = 500;

if (!URL || !KEY) {
  console.error('SUPABASE_URL, SUPABASE_SERVICE_KEY 환경 변수를 넣어 주세요 (테스트 프로젝트)');
  process.exit(1);
}
if (/kwkimnlhqnmuxozqhdog/.test(URL)) {
  console.error('운영 프로젝트에는 실험용 돌탑을 넣지 않아요. 테스트 프로젝트 주소를 넣어 주세요');
  process.exit(1);
}

const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };
const CATS = ['study', 'job', 'health', 'love', 'etc'];
const COLORS = ['#c76b4f', '#5b7fb5', '#e0884f', '#8e6bb8', '#4f8f97', '#5f9e57'];

async function req(method, path, body, extra) {
  const r = await fetch(URL + path, { method, headers: { ...H, ...(extra || {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(method + ' ' + path + ' → ' + r.status + ' ' + (await r.text()));
  return r;
}

async function clean() {
  const r = await req('DELETE', '/rest/v1/stone_towers?wish=eq.' + encodeURIComponent(MARK), null, { Prefer: 'count=exact' });
  console.log('지운 실험용 돌탑:', r.headers.get('content-range') || '?');
  // 지운 기록도 비워요. 남아 있으면 다음 변경분 조회가 부풀어요 (테스트 프로젝트 전용)
  await req('DELETE', '/rest/v1/tower_deletions?tower_id=gte.0');
}

async function seed(n) {
  const cols = Math.ceil(Math.sqrt(n * 1.5));
  let done = 0;
  const t0 = Date.now();
  while (done < n) {
    const rows = [];
    for (let i = done; i < Math.min(n, done + BATCH); i++) {
      const gx = i % cols, gy = Math.floor(i / cols);
      const h = Math.floor(Math.random() * 25);
      rows.push({
        owner_id: randomUUID(),
        nickname: 'lt' + String(i).padStart(5, '0'),
        wish: MARK,
        height: h, last_height: h,
        color: COLORS[i % COLORS.length], cat: CATS[i % CATS.length],
        x: 100 + gx * GRID, y: 100 + gy * GRID,
        server_id: (i % SERVERS) + 1
      });
    }
    await req('POST', '/rest/v1/stone_towers', rows, { Prefer: 'return=minimal' });
    done += rows.length;
    process.stdout.write('\r넣은 돌탑 ' + done + ' / ' + n);
  }
  console.log('\n완료 (' + ((Date.now() - t0) / 1000).toFixed(1) + '초)');
}

(async () => {
  if (SERVERS > 1) {
    // 서버 행이 없으면 만들어요
    const list = [];
    for (let i = 1; i <= SERVERS; i++) list.push({ id: i, name: '서버 ' + i });
    await req('POST', '/rest/v1/servers?on_conflict=id', list, { Prefer: 'resolution=ignore-duplicates,return=minimal' });
  }
  if (has('--clean') || T > 0) await clean();
  if (T > 0) await seed(T);
  if (!has('--clean') && !(T > 0)) console.log('사용법: node loadtest/seed.mjs --towers 2000 | --clean');
})().catch((e) => { console.error(e.message); process.exit(1); });
