/* =========================================================
 * supabase-config.js — Supabase 연결 정보 (3D 버전 index3d.html에서 사용)
 *  Supabase 대시보드 → Project Settings → API Keys 에서 복사해 넣으세요.
 *   - url: Project URL (끝에 /rest/v1 없이, 예: https://abcdefgh.supabase.co)
 *   - key: Publishable key (sb_publishable_ 로 시작)
 *  ※ 값은 아래 window.SUPABASE_CONFIG 의 따옴표 안에 넣어야 적용돼요.
 *  ※ Publishable key는 웹페이지에 넣도록 만든 공개용 키예요.
 *  ※ Secret key(sb_secret_…)나 service_role 키는 절대 넣지 마세요.
 *  비워 두면 지금처럼 이 브라우저에만 저장하는 방식으로 동작해요.
 *
 *  운영/테스트 나누기 (B7): 브랜치 미리보기(*.vercel.app)나 내 컴퓨터(localhost)에서 시험해도
 *  실제 돌탑이 쌓이거나 지워지지 않게, 주소(hostname)를 보고 테스트용 Supabase를 골라요.
 *   - TEST를 비워 두면 지금처럼 어디서나 운영(PROD)을 써요.
 *   - 운영 주소는 PROD_HOSTS에 적어요. 그 밖의 주소는 TEST를 써요(TEST가 있을 때만).
 *   - 주소 끝에 ?db=prod 를 붙이면 그 탭에서만 운영을 써요 (급할 때 확인용).
 *  privateChannels: Realtime 비공개 채널(B9). DB 정책(…_release_guard.sql)을 넣고
 *   대시보드 Realtime → Settings에서 "Allow public access"를 끈 뒤에 true로 바꿔요.
 * ========================================================= */
(function () {
  'use strict';
  const PROD = {
    url: 'https://kwkimnlhqnmuxozqhdog.supabase.co',
    key: 'sb_publishable_e19ArgbuqZ1p2TwgMkNhyQ_KfsaluaC'
  };
  // 테스트용 Supabase 프로젝트 (만들면 채워 주세요. 비워 두면 운영을 써요)
  const TEST = { url: '', key: '' };
  // 운영 주소들 — 도메인을 연결하면(A7) 여기 있는 주소에서만 운영 DB를 써요
  const PROD_HOSTS = ['stonetower.net', 'www.stonetower.net'];
  // 운영 vercel.app 주소(예: 'my-project.vercel.app')도 운영으로 쓰려면 여기에 적어요
  const PROD_VERCEL = [];

  const host = location.hostname;
  let forceProd = false;
  try { forceProd = new URLSearchParams(location.search).get('db') === 'prod'; } catch (e) { /* 무시 */ }
  const isProd = forceProd || PROD_HOSTS.indexOf(host) >= 0 || PROD_VERCEL.indexOf(host) >= 0;
  const pick = !isProd && TEST.url && TEST.key ? TEST : PROD;

  window.SUPABASE_CONFIG = {
    url: pick.url,
    key: pick.key,
    env: pick === PROD ? 'prod' : 'test',
    privateChannels: false
  };
})();
