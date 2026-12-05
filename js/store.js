/* =========================================================
 * store.js — 저장소 (브라우저 localStorage + 선택: Supabase 공유)
 *  - 내 프로필(닉네임·색), 돌탑 목록, 좋아요, 응원을 저장해요.
 *  - localStorage를 쓸 수 없는 환경(사생활 보호 모드 등)에서도
 *    게임은 동작하고, 새로고침하면 기록만 사라져요.
 *  - window.SUPABASE_CONFIG(js/supabase-config.js)가 있으면
 *    돌탑을 Supabase에 올리고 다른 사람의 돌탑을 받아 와요.
 *    좋아요는 서버에 저장해서 모두에게 같은 숫자가 보여요(B6). 응원은 지금처럼 이 브라우저에만.
 *  - 예시 돌탑(가짜 돌탑 6개)은 없앴어요(B11). 예전에 저장된 예시 돌탑도 불러올 때 지워요.
 * ========================================================= */
(function () {
  'use strict';

  const KEY = 'cbnu-stonetower-v1';
  const TONE_IDS = ['natural', 'pastel', 'rainbow']; // 돌탑 꾸미기 테마 (3D)
  let storageOk = true;

  function seed() {
    return { version: 1, profile: null, myId: null, towers: {}, liked: {}, likedRid: {}, ox: 0, oy: 0 };
  }

  function load() {
    try {
      const raw = window.localStorage.getItem(KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s && s.towers && typeof s.towers === 'object') {
          s.liked = s.liked || {};
          s.likedRid = s.likedRid || {};
          // 예전 버전이 넣어 둔 예시 돌탑은 지워요 (B11)
          Object.keys(s.towers).forEach(function (k) {
            if (s.towers[k] && s.towers[k].demo) { delete s.towers[k]; delete s.liked[k]; }
          });
          if (s.myId && !s.towers[s.myId]) s.myId = null;
          return s;
        }
      }
    } catch (e) {
      storageOk = false;
    }
    return seed();
  }

  let state = load();

  function save() {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(state));
      storageOk = true;
    } catch (e) {
      storageOk = false;
    }
    return storageOk;
  }

  function uid() {
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  const Store = {
    isPersistent: function () { return storageOk; },

    getProfile: function () { return state.profile; },

    // look: { hair, face, hairColor } (캐릭터 꾸미기) — 없으면 지금 꾸민 모습 그대로
    setProfile: function (name, color, look) {
      const l = DATA.normLook(look || state.profile || null);
      state.profile = { name: name, color: color, hair: l.hair, face: l.face, hairColor: l.hairColor };
      const mine = Store.myTower();
      if (mine) { mine.name = name; mine.color = color; }
      save();
      if (mine) Online.push(mine);
    },

    myTower: function () {
      return state.myId ? state.towers[state.myId] || null : null;
    },

    isMine: function (id) { return !!state.myId && state.myId === id; },

    // 지금 서버의 돌탑만 (B3: 서버마다 지도가 따로예요)
    //  - 다른 서버에 세운 내 돌탑은 목록에 남겨 두지만(myTower) 이 지도에는 안 보여요
    //  - 아직 올리지 않은 돌탑·서버 번호를 모르는 돌탑(릴리즈 SQL 전)은 지금 서버로 봐요
    towers: function () {
      const cur = state.server || 1;
      return Object.keys(state.towers).map(function (k) { return state.towers[k]; })
        .filter(function (t) { return !t.server || t.server === cur; });
    },

    getTower: function (id) { return state.towers[id] || null; },

    createTower: function (o) {
      // 1인 1탑: 이미 내 돌탑이 있으면 새로 만들지 않아요 (서버도 UNIQUE(owner_id)로 막아요)
      if (Store.myTower()) return null;
      const p = state.profile || { name: '익명', color: DATA.COLORS[0] };
      const now = Date.now();
      const t = {
        id: uid(), name: p.name, color: p.color,
        x: Math.round(o.x), y: Math.round(o.y),
        cat: o.cat, wish: o.wish, best: 0, likes: 0, cheers: [],
        createdAt: now, updatedAt: now,
        // 게시 전(pending): 이 기기에서만 보이고, ‘모두의 캠퍼스에 세우기’를 눌러야 서버에 올라가요 (B1)
        pending: Online.needsPublish()
      };
      state.towers[t.id] = t;
      state.myId = t.id;
      save();
      Online.push(t);
      return t;
    },

    updateWish: function (id, cat, wish) {
      const t = state.towers[id];
      if (!t) return null;
      t.cat = cat;
      t.wish = wish;
      t.updatedAt = Date.now();
      save();
      if (id === state.myId) Online.push(t);
      return t;
    },

    // 쌓은 높이 기록 → 최고 기록이면 갱신
    recordHeight: function (id, h) {
      const t = state.towers[id];
      if (!t) return { best: 0, isRecord: false };
      const isRecord = h > t.best;
      if (isRecord) t.best = h;
      t.last = h;
      t.updatedAt = Date.now();
      save();
      if (id === state.myId) Online.push(t);
      return { best: t.best, isRecord: isRecord };
    },

    isLiked: function (id) {
      const t = state.towers[id];
      return t && t.rid ? !!state.likedRid[t.rid] : !!state.liked[id];
    },

    // 좋아요 누르기·취소 → { liked, count } (화면은 바로 바뀌고, 서버 결과가 오면 onChange로 다시 맞춰요)
    //  서버에 올라간 돌탑은 서버(toggle_like)에 저장해 모두에게 같은 숫자가 보여요 (B6)
    //  서버가 없거나 아직 안 올린 돌탑은 이 브라우저에만 저장해요
    toggleLike: function (id) {
      const t = state.towers[id];
      if (!t) return null;
      const liked = !Store.isLiked(id);
      if (t.rid) { if (liked) state.likedRid[t.rid] = true; else delete state.likedRid[t.rid]; }
      else if (liked) state.liked[id] = true;
      else delete state.liked[id];
      t.likes = Math.max(0, (t.likes || 0) + (liked ? 1 : -1));
      save();
      if (t.rid) Online.like(t, liked);
      return { liked: liked, count: t.likes };
    },

    addCheer: function (id, text) {
      const t = state.towers[id];
      if (!t) return null;
      const p = state.profile || { name: '익명' };
      const c = { name: p.name, text: text, t: Date.now() };
      t.cheers.unshift(c);
      if (t.cheers.length > 50) t.cheers.length = 50;
      save();
      return c;
    },

    // 개발·테스트용: 모든 기록 초기화
    reset: function () {
      state = seed();
      Store.setFrame(DATA.WORLD.ox || 0, DATA.WORLD.oy || 0);
      save();
    },

    // 돌탑 꾸미기 테마 저장 ('natural' 자연석톤 | 'pastel' 파스텔톤 | 'rainbow' 무지개톤)
    //  높이·닉네임·소원은 그대로 두고 테마만 바꿔요.
    setTone: function (id, tone) {
      const t = state.towers[id];
      if (!t) return null;
      const v = TONE_IDS.indexOf(tone) >= 0 ? tone : 'natural';
      if (t.tone === v || (!t.tone && v === 'natural')) return t; // 바뀐 게 없으면 저장 안 함
      t.tone = v;
      save();
      if (id === state.myId) Online.push(t);
      return t;
    },

    // 맵 기준점 맞추기 (layout.js가 불러요)
    //  관리자 모드에서 맵을 위쪽·왼쪽으로 넓히면 건물·길이 아래·오른쪽으로 밀려요.
    //  서버(stone_towers)의 돌탑 좌표는 그대로 두고, 게임 좌표 = 서버 좌표 + (ox, oy)로 바꿔서 보여 줘요.
    //  이 브라우저에 보관한 돌탑도 지금 기준점에 맞춰 함께 옮겨요.
    setFrame: function (ox, oy) {
      ox = ox | 0; oy = oy | 0;
      const dx = ox - (state.ox || 0), dy = oy - (state.oy || 0);
      if (!dx && !dy) return;
      Object.keys(state.towers).forEach(function (k) {
        state.towers[k].x += dx;
        state.towers[k].y += dy;
      });
      state.ox = ox; state.oy = oy;
      save();
    },

    // 관리자 모드: 돌탑 지우기 → Promise<{ ok, error }>
    //  서버에 올라간 돌탑은 서버에서 지워서 모두에게서 사라져요(7일 동안 되돌릴 수 있어요).
    //  이 브라우저에만 있는 돌탑은 이 브라우저에서만 지워져요.
    adminRemoveTower: function (id) {
      const t = state.towers[id];
      if (!t) return Promise.resolve({ ok: true });
      const job = t.rid ? Online.adminDelete(t.rid) : Promise.resolve({ ok: true, local: true });
      return job.then(function (r) {
        if (!r.ok) return r;
        delete state.towers[id];
        if (state.myId === id) state.myId = null;
        save();
        Online.emit();
        return r;
      });
    },

    // 내 돌탑 지우기 → Promise<{ ok, error }>
    //  서버(Supabase)에서 먼저 지우고, 성공했을 때만 이 브라우저에서도 지워요.
    //  (실패하면 아무것도 지우지 않아요)
    removeMyTower: function () {
      const t = Store.myTower();
      if (!t) return Promise.resolve({ ok: false, error: '지울 내 돌탑이 없어요' });
      return Online.removeOwn(t).then(function (r) {
        if (!r.ok) return r;
        delete state.towers[t.id];
        delete state.liked[t.id];
        if (state.myId === t.id) state.myId = null;
        save();
        Online.emit();
        return r;
      });
    },

    // 계정 (다른 기기에서 같은 사람으로 이어 하기)
    //  account(): { enabled, signedIn, anonymous, email, pendingEmail }
    account: function () { return Online.account(); },
    linkEmail: function (email) { return Online.linkEmail(email); },
    sendLoginCode: function (email) { return Online.sendLogin(email); },
    verifyCode: function (mode, email, code) { return Online.verifyCode(mode, email, code); },
    signOut: function () { return Online.signOut(); },
    reloadAccount: function () { return Online.reloadUser(); },
    linkGoogle: function () { return Online.linkGoogle(); },
    // 다른 기기에서 구글로 로그인 (구글을 연결해 둔 계정으로 들어가요)
    loginGoogle: function () { return Online.loginGoogle(); },
    // 화면에 띄울 안내 (예: 이미 돌탑이 있어서 새로 못 만듦)
    onNotice: function (fn) { Online.onNotice(fn); },

    // 게시 (B1): 내 돌탑이 아직 이 기기에만 있으면 true
    needsPublish: function () { const t = Store.myTower(); return !!(t && t.pending); },
    // 내 돌탑을 모두의 캠퍼스에 세우기 → Promise<{ ok, need?: 'account', error? }>
    //  계정(구글·이메일)이 연결되지 않았으면 { need: 'account' } — 연결이 끝나면 자동으로 이어서 세워요
    publishTower: function () { return Online.publish(); },
    cancelPublish: function () { state.publishQueued = false; save(); },

    // 방문 단계 기록 (B2): 0 입장 · 1 첫 돌 · 2 게시 버튼 · 3 계정 연결 · 4 게시 완료
    logStage: function (n) { Online.logStage(n); },
    // 누적 방문자(추정) 수 → Promise<number|null>
    visitCount: function () { return Online.visitCount(); },

    // 서버 (B3): 목록 → Promise<[{ id, name, is_open, tower_gap }]>
    servers: function () { return Online.servers(); },
    // 내 돌탑이 세워진 서버(없으면 null) — 그 서버로 접속해요
    homeServer: function () { const t = Store.myTower(); return t && t.rid && t.server ? t.server : null; },
    serverId: function () { return state.server || 1; },
    setServer: function (id) {
      const next = id | 0 || 1;
      const changed = next !== (state.server || 1);
      state.server = next;
      Online.applyGap();
      save();
      if (changed) Online.serverChanged();   // 다른 서버의 지도 → 돌탑 목록을 처음부터 다시 받아요
    },
    // 서버 목록 + 서버별 돌탑 수·빈자리 비율 (server_stats, B3)
    serverStats: function () { return Online.serverStats(); },
    // 모든 서버에서 돌탑 찾기 → [{ rid, name, wish, best, cat, server }] (B3·B6)
    searchTowers: function (q) { return Online.searchTowers(q); },
    // 돌탑 번호(rid)로 그 돌탑의 서버 번호 → 숫자 또는 null
    towerServer: function (rid) { return Online.towerServer(rid); },
    // 내 돌탑 미리보기 카드(1200×630) 올리기 (B5)
    uploadCard: function (blob) { return Online.uploadCard(blob); },
    cardUrl: function (rid) { return Online.cardUrl(rid); },

    // 돌탑 목록 받아 오기 통계 (B10, 실험 E3): { mode, polls, full, delta, rows, bytes, lastMs, totalMs }
    syncStats: function () { return Online.syncStats(); },

    // 서버 목록 다시 받기 (관리자가 서버를 바꾼 뒤)
    reloadServers: function () { return Online.reloadServers(); },

    // 관리자 (A1·B4)
    isAdmin: function () { return Online.isAdmin(); },
    // 관리자 패널을 열 수 있는지 → Promise<'yes' | 'no' | 'local'(서버 없음·릴리즈 SQL 실행 전이라 서버가 잠겨 있지 않음)>
    adminAccess: function () { return Online.adminAccess(); },
    visitStats: function (days) { return Online.visitStats(days); },
    adminLogs: function () { return Online.adminLogs(); },
    adminTrash: function () { return Online.adminTrash(); },            // 지운 돌탑(7일 보관) 목록
    adminRestore: function (rid) { return Online.adminRestore(rid); },   // 지운 돌탑 되돌리기
    adminSetServer: function (o) { return Online.adminSetServer(o); },   // 서버 열기·닫기·간격·추가
    clientErrors: function () { return Online.clientErrors(); },         // 화면 오류 (관리자)
    reports: function () { return Online.reports(); },                   // 신고 (관리자)

    // 실시간 채널에서 다른 사람 신고하기 (B9) → Promise<boolean>
    report: function (o) { return Online.report(o); },

    // 온라인 공유 상태: 'off'(설정 없음) | 'connecting' | 'online' | 'readonly'(구경만) | 'offline'
    onlineStatus: function () { return Online.status(); },

    // 서버에서 돌탑 목록이 바뀌었거나 연결 상태가 바뀌면 알려 줘요
    onChange: function (fn) { Online.listen(fn); },

    // 실시간 기능(live.js)이 같은 Supabase 연결을 쓰도록 (없으면 null)
    realtimeClient: function () { return Online.client(); }
  };

  /* ---------------- 온라인 공유 (Supabase) ----------------
   *  - 접속하면 익명 로그인(회원가입 없음) → 고유 ID로 "내 돌탑"을 구별
   *  - 돌탑 목록은 30초마다(화면이 보일 때) 받아 와요.
   *    처음 한 번은 전체, 그다음부터는 마지막으로 받은 뒤 바뀐 돌탑(updated_at)과
   *    지워진 돌탑(tower_deletions)만 받아요(변경분 조회, B10). 10분마다 한 번은 전체로 맞춰요.
   *    주소에 ?sync=full 을 붙이거나 SUPABASE_CONFIG.sync = 'full' 이면 예전처럼 매번 전체(비교 실험용).
   *  - 내 돌탑은 만들기·기록·소원 수정·프로필 변경 때 서버에 저장해요.
   *  - 서버에서 받은 돌탑도 이 브라우저에 보관해서, 연결이 끊겨도 보여요.
   *  - 실패하면 게임은 그대로 진행되고, 다음 갱신 때 다시 시도해요.
   * ------------------------------------------------------- */
  const Online = (function () {
    const cfg = window.SUPABASE_CONFIG || {};
    const lib = window.supabase;
    // URL 끝에 /rest/v1/ 이나 / 가 붙어 있어도 프로젝트 주소만 사용
    const url = String(cfg.url || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
    const key = String(cfg.key || '').trim();
    const enabled = !!(url && key && lib && lib.createClient);
    const TABLE = 'stone_towers';
    const COLS = 'id, owner_id, nickname, wish, height, last_height, color, cat, x, y, created_at, updated_at';
    // 꾸미기 테마(tone) 칸: SQL을 아직 실행하지 않아 칸이 없으면 자동으로 빼고 동작해요
    let hasTone = true;
    // 서버 번호(server_id) 칸: 릴리즈 SQL(supabase/migrations/…_release.sql)을 아직 실행하지 않았으면 빼고 동작해요
    let hasServer = true;
    // 좋아요 수(like_count) 칸: 두 번째 릴리즈 SQL(…_release_guard.sql) 전이면 빼고, 좋아요는 이 브라우저에만 저장해요
    let hasLikes = true;
    function cols() { return COLS + (hasTone ? ', tone' : '') + (hasServer ? ', server_id' : '') + (hasLikes ? ', like_count' : ''); }
    function missingCol(err, name) {
      return !!err && new RegExp(name).test(err.message || '') && (err.code === '42703' || err.code === 'PGRST204');
    }
    function missingTone(err) { return missingCol(err, 'tone'); }
    // 없는 칸 때문에 실패했으면 그 칸을 빼고 true (다시 시도하면 돼요)
    function dropMissing(err) {
      if (hasTone && missingTone(err)) { noToneColumn(err); return true; }
      if (hasServer && missingCol(err, 'server_id')) {
        hasServer = false;
        console.warn('[온라인] stone_towers에 server_id 칸이 없어요. 릴리즈 SQL을 실행하기 전까지 모두 서버 1로 봐요:', err.message);
        return true;
      }
      if (hasLikes && missingCol(err, 'like_count')) {
        hasLikes = false;
        console.warn('[온라인] stone_towers에 like_count 칸이 없어서 좋아요는 이 브라우저에만 저장해요:', err.message);
        return true;
      }
      return false;
    }
    // DB가 규칙으로 거절한 저장 (금칙어·기록 조작 검사 — supabase/migrations/…_release_guard.sql)
    function ruleError(err) {
      const s = err ? (err.message || '') + ' ' + (err.hint || '') : '';
      if (/banned_word/.test(s)) return 'banned_word';
      if (/tower_rule|stone_towers_(nickname|wish)_len/.test(s)) return 'tower_rule';
      return '';
    }
    // 함수·표가 아직 없을 때 (릴리즈 SQL 실행 전)
    function missingThing(err) {
      return !!err && (err.code === 'PGRST202' || err.code === 'PGRST205' || err.code === '42P01' || err.code === '42883');
    }
    function noToneColumn(err) {
      hasTone = false;
      console.warn('[온라인] stone_towers에 tone 칸이 없어서 꾸미기 테마는 이 브라우저에만 저장해요:', err.message);
    }
    const listeners = [];
    let client = null, userId = null, ready = null, authUser = null;
    const notices = [];       // 화면에 알릴 메시지 (Store.onNotice)
    const deletedRids = {};   // 방금 지운 내 돌탑 (지우기 전에 받아 온 목록에 다시 나타나지 않게)
    function notice(msg) { notices.forEach(function (fn) { try { fn(msg); } catch (e) { console.error(e); } }); }
    let status = enabled ? 'connecting' : 'off';
    const chains = {};

    function emit() {
      listeners.forEach(function (fn) { try { fn(); } catch (e) { console.error(e); } });
    }
    function setStatus(s) { if (status !== s) { status = s; emit(); } }
    function clip(s, n) { return String(s || '').trim().slice(0, n); }
    function clampH(h) { return Math.max(0, Math.min(100, h | 0)); }
    function time(s) { const t = Date.parse(s); return isNaN(t) ? Date.now() : t; }

    // 지금 로그인한 사용자 바꾸기
    //  이 브라우저가 기억하는 사용자(state.uid)와 다르면(다른 기기 로그인·로그아웃)
    //  예전 계정의 돌탑은 "내 돌탑"에서 떼어 내요. 서버의 돌탑은 그대로 예전 계정 것으로 남아요.
    //  → 반환값: 사용자가 바뀌었으면 true
    function setUser(user) {
      authUser = user || null;
      const uid = user ? user.id : null;
      if (!uid || uid === userId) return false;
      const before = userId;
      userId = uid;
      const prev = state.uid;
      state.uid = uid;
      let changed = !!before; // 접속 중에 다른 계정으로 바뀜
      if (prev && prev !== uid) {
        changed = true;
        const t = state.myId && state.towers[state.myId];
        if (t && t.rid) { t.dirty = false; state.myId = null; }
      }
      save();
      return changed;
    }

    // 익명 로그인 (이미 로그인돼 있으면 그대로 사용)
    function getReady() {
      if (!ready) {
        ready = client.auth.getSession().then(function (r) {
          if (r.data && r.data.session) return r.data.session;
          return client.auth.signInAnonymously().then(function (s) {
            if (s.error) throw s.error;
            return s.data.session;
          });
        }).then(function (session) {
          setUser(session.user);
        }).catch(function (e) {
          ready = null; // 다음에 다시 시도
          throw e;
        });
      }
      return ready;
    }

    // 서버 행 → 게임 돌탑 (좋아요·응원은 이 브라우저 기록 유지)
    function apply(row, t) {
      t.rid = row.id;
      t.name = row.nickname;
      t.color = row.color;
      t.x = row.x + (state.ox || 0);   // 서버 좌표 → 게임 좌표 (Store.setFrame 참고)
      t.y = row.y + (state.oy || 0);
      t.cat = row.cat;
      t.wish = row.wish;
      t.best = row.height;
      t.last = row.last_height;
      if ('tone' in row) t.tone = TONE_IDS.indexOf(row.tone) >= 0 ? row.tone : 'natural';
      if (row.server_id) t.server = row.server_id;
      t.pending = false;   // 서버에 있으면 이미 세운 돌탑
      t.createdAt = time(row.created_at);
      t.updatedAt = time(row.updated_at);
      // 좋아요 수는 서버 숫자로 (방금 누른 좋아요가 아직 가는 중이면 화면 숫자를 그대로 둬요)
      if ('like_count' in row && !likeBusy[row.id]) t.likes = Math.max(0, row.like_count | 0);
      t.likes = t.likes || 0;
      t.cheers = t.cheers || [];
      return t;
    }

    function ridIndex() {
      const m = {};
      Object.keys(state.towers).forEach(function (k) { const t = state.towers[k]; if (t.rid) m[t.rid] = t; });
      return m;
    }

    // 서버 행 반영. full = 전체 목록이라서, 목록에 없는 돌탑은 지워진 것으로 봐도 될 때
    function merge(rows, full) {
      const seen = {};
      const byRid = ridIndex();   // 돌탑이 많을 때(수천 개) 매번 전체를 훑지 않게
      rows.forEach(function (row) {
        if (deletedRids[row.id]) return;
        seen[row.id] = true;
        const mine = row.owner_id === userId;
        let t = byRid[row.id] || null;
        // 서버에 있는 내 돌탑과 이 브라우저의 (아직 안 올린) 내 돌탑을 연결
        if (!t && mine && state.myId && state.towers[state.myId] && !state.towers[state.myId].rid) {
          t = state.towers[state.myId];
        }
        if (t && (mine || t.id === state.myId)) {
          state.myId = t.id;
          // 이 브라우저 기록이 더 새롭거나 높으면(예: 2D 버전에서 쌓음) 서버로 올려요
          if (t.dirty || t.best > row.height || (t.updatedAt || 0) > time(row.updated_at) + 1000) {
            t.rid = row.id;
            t.pending = false;
            if (row.server_id) t.server = row.server_id;
            t.dirty = true;
            return;
          }
        }
        if (!t) t = { id: 'r' + row.id, likes: 0, cheers: [] };
        state.towers[t.id] = apply(row, t);
        byRid[row.id] = t;
        if (mine) state.myId = t.id;
      });
      // 서버에서 사라진 돌탑은 정리 (전체 목록을 받았을 때만 — 변경분은 dropRemoved가 해요)
      if (full) {
        Object.keys(state.towers).forEach(function (k) {
          const t = state.towers[k];
          if (t.rid && !seen[t.rid]) removeLocal(k);
        });
      }
      save();
    }

    // 서버에서 지워진 돌탑을 이 브라우저에서도 지워요
    //  내 돌탑도 서버에 올라간 적이 있는데(rid) 사라졌으면 관리자가 지운 거예요 → 새로 세울 수 있게
    //  (아직 올리는 중(dirty)인 건 빼고)
    function removeLocal(k) {
      if (k !== state.myId) delete state.towers[k];
      else if (!state.towers[k].dirty) { delete state.towers[k]; state.myId = null; }
    }
    function dropRemoved(list) {
      if (!list.length) return;
      const byRid = ridIndex();
      list.forEach(function (d) { const t = byRid[d.tower_id]; if (t) removeLocal(t.id); });
      save();
    }

    function insert(t) {
      // 높이·테마도 처음 저장에 함께 넣어요 (세우자마자 다시 고치면 DB의 기록 조작 검사(A2)에 걸릴 수 있어서)
      const body = {
        nickname: clip(t.name, 10) || '익명', wish: clip(t.wish, 60), color: t.color,
        cat: t.cat, x: Math.round(t.x - (state.ox || 0)), y: Math.round(t.y - (state.oy || 0)),
        height: clampH(t.best), last_height: clampH(t.last || 0)
      };
      if (hasServer) body.server_id = state.server || 1;
      if (hasTone && t.tone && t.tone !== 'natural') body.tone = t.tone;
      return client.from(TABLE).insert(body).select('id, created_at, height').single().then(function (r) {
        if (r.error && dropMissing(r.error)) return insert(t);
        const rule = ruleError(r.error);
        if (rule) { const e = new Error(rule); e.rule = rule; throw e; }
        if (r.error && r.error.code === '23505') {
          // 이미 서버에 내 돌탑이 있음(1인 1탑, UNIQUE(owner_id))
          //  - 같은 돌탑(올리다가 응답만 못 받은 경우) → 그 돌탑과 연결
          //  - 다른 돌탑(다른 기기에서 이미 세운 경우) → 서버 돌탑을 지키고, 방금 만든 돌탑은 취소
          return client.from(TABLE).select('id, nickname, wish').eq('owner_id', userId).single().then(function (q) {
            if (q.error) throw q.error;
            if (q.data.wish === clip(t.wish, 60) && q.data.nickname === (clip(t.name, 10) || '익명')) {
              t.rid = q.data.id;
              return;
            }
            const e = new Error('이미 돌탑이 있어요');
            e.duplicate = true;
            throw e;
          });
        }
        // 다른 돌탑과 너무 가까움 (DB 트리거 check_tower_gap) — 그사이 누가 옆에 세운 경우
        if (r.error && /tower_gap/.test((r.error.message || '') + (r.error.hint || ''))) {
          const e = new Error('다른 돌탑과 너무 가까워요');
          e.gap = true;
          throw e;
        }
        if (r.error) throw r.error;
        t.rid = r.data.id;
        t.server = body.server_id || 1;
        t.createdAt = time(r.data.created_at);
        // 한 번에 너무 높으면 DB가 한도까지만 저장해요 → 다음 갱신 때 마저 올려요(dirty)
        if (r.data.height != null && r.data.height < body.height) t.short = true;
      });
    }

    function update(t) {
      const body = {
        nickname: clip(t.name, 10) || '익명', wish: clip(t.wish, 60), color: t.color, cat: t.cat,
        height: clampH(t.best), last_height: clampH(t.last || 0)
      };
      if (hasTone && t.tone) body.tone = t.tone;
      return client.from(TABLE).update(body).eq('id', t.rid).select('height, updated_at').then(function (r) {
        // tone 칸이 없으면 테마만 빼고 다시 저장 (높이·소원 저장은 그대로)
        if (r.error && 'tone' in body && missingTone(r.error)) { noToneColumn(r.error); return update(t); }
        const rule = ruleError(r.error);
        if (rule) { const e = new Error(rule); e.rule = rule; throw e; }
        if (r.error) throw r.error;
        // RLS에 막히면 오류 없이 0행이 와요 → 실패로 처리
        if (!r.data || !r.data.length) throw new Error('돌탑을 수정할 권한이 없어요');
        // DB가 높이를 한도까지만 올렸으면(A2) 이 기기 기록은 그대로 두고 다음 갱신 때 마저 올려요
        if (r.data[0].height < body.height) t.short = true;
        t.best = Math.max(t.best, r.data[0].height);
        t.updatedAt = time(r.data[0].updated_at);
      });
    }

    // DB 규칙에 걸린 저장: 서버에 있는 내 돌탑 내용으로 되돌려요 (금칙어가 들어간 소원·닉네임 등)
    function resyncMine(t) {
      if (!t.rid) return Promise.resolve();
      return client.from(TABLE).select(cols()).eq('id', t.rid).then(function (r) {
        if (r.error || !r.data || !r.data.length) return;
        apply(r.data[0], t);
        t.dirty = false;
        save();
        emit();
      }, function () { /* 다음 갱신 때 다시 */ });
    }

    // 내 돌탑을 서버에 저장 (같은 돌탑의 저장은 순서대로) → Promise<{ ok, error? }>
    //  게시 전(pending) 돌탑은 올리지 않아요
    function push(t) {
      if (!enabled || !t || t.pending) return Promise.resolve({ ok: false, skipped: true });
      t.dirty = true;
      save();
      const job = (chains[t.id] || Promise.resolve()).then(getReady).then(function () {
        t.short = false;
        return t.rid ? update(t) : insert(t);
      }).then(function () {
        t.dirty = !!t.short;   // 한도까지만 저장됐으면 다음 갱신 때 마저
        save();
        setStatus('online');
        return { ok: true };
      }, function (err) {
        if (err && err.rule) {
          // DB 규칙에 걸림(A2·B9): 다시 보내도 또 걸리니 서버 내용으로 되돌려요
          t.dirty = false;
          if (!t.rid) t.pending = true;   // 세우려던 돌탑이면 게시 전으로
          save();
          notice(err.rule === 'banned_word' ? '닉네임이나 소원에 쓸 수 없는 말이 있어서 저장하지 못했어요. 바르고 고운 말로 바꿔 주세요 🙏'
            : '서버가 이 기록을 받지 않았어요. 서버에 있는 기록으로 맞출게요');
          resyncMine(t);
          emit();
          return { ok: false, error: err.rule };
        }
        if (err && err.duplicate) {
          // 1인 1탑: 이 기기에서 새로 만든 돌탑은 지우고 서버의 내 돌탑을 받아 와요
          delete state.towers[t.id];
          if (state.myId === t.id) state.myId = null;
          save();
          notice('이미 세운 돌탑이 있어서 새 돌탑은 만들 수 없어요. 원래 돌탑을 불러올게요 🪨');
          refresh(true);
          return { ok: false, error: 'duplicate' };
        }
        if (err && err.gap) {
          // 게시 전으로 되돌려요 (돌탑은 이 기기에 그대로)
          t.pending = true;
          t.dirty = false;
          save();
          emit();
          return { ok: false, error: 'gap' };
        }
        console.warn('[온라인] 저장하지 못했어요. 다음에 다시 시도해요:', err);
        setStatus(status === 'readonly' ? 'readonly' : 'offline');
        return { ok: false, error: 'offline' };
      });
      chains[t.id] = job;
      return job;
    }

    /* ----- 돌탑 목록 받아 오기: 전체 / 변경분 (B10) ----- */
    const qs = new URLSearchParams(location.search);
    const SYNC_MODE = (qs.get('sync') || cfg.sync || 'delta') === 'full' ? 'full' : 'delta';
    const FULL_LIMIT = 2000;      // 전체 조회 최대 행 수 (예전과 같아요)
    const DELTA_LIMIT = 500;      // 변경분이 이보다 많으면 전체로 다시 받아요
    const OVERLAP_MS = 10000;     // 변경분 조회 겹침 (늦게 커밋된 행·시계 차이 대비)
    const FULL_EVERY = 20;        // 변경분 20번(30초 × 20 = 10분)마다 한 번은 전체로 맞춰요
    let cursor = 0;               // 지금까지 받은 가장 늦은 updated_at (서버 시각, ms)
    let deltaOk = true;           // tower_deletions 표가 없으면 false → 늘 전체
    let sinceFull = 0;
    const sync = { mode: SYNC_MODE, polls: 0, full: 0, delta: 0, rows: 0, bytes: 0, lastMs: 0, totalMs: 0, lastRows: 0, lastBytes: 0 };

    function size(data) { try { return JSON.stringify(data || []).length; } catch (e) { return 0; } }
    function advance(rows) {
      rows.forEach(function (r) { const u = Date.parse(r.updated_at); if (u > cursor) cursor = u; });
    }

    // 지금 서버의 돌탑만 (+ 다른 서버에 있는 내 돌탑 — 1인 1탑이라 어디 있든 알아야 해요)
    function scoped(q) {
      if (!hasServer) return q;
      const sid = state.server || 1;
      return userId && /^[0-9a-f-]{36}$/i.test(userId) ? q.or('server_id.eq.' + sid + ',owner_id.eq.' + userId) : q.eq('server_id', sid);
    }

    // 받는 사이 서버를 옮겼으면 그 결과는 버려요 (예전 서버 지도가 덮어쓰지 않게)
    function stale(sid) { return hasServer && sid !== (state.server || 1); }
    const NOTHING = { rows: 0, bytes: 0 };

    function fetchFull() {
      const sid = state.server || 1;
      return scoped(client.from(TABLE).select(cols())).order('id').limit(FULL_LIMIT).then(function (r) {
        if (r.error && dropMissing(r.error)) return fetchFull();
        if (r.error) throw r.error;
        if (stale(sid)) return NOTHING;
        const rows = r.data || [];
        merge(rows, true);
        // 전체를 받은 시점부터 지워진 것만 보면 돼요 (돌탑이 하나도 없으면 지금 시각)
        advance(rows);
        if (!cursor) cursor = Date.now();
        sinceFull = 0;
        sync.full++;
        return { rows: rows.length, bytes: size(rows) };
      });
    }

    function fetchDelta() {
      const sid = state.server || 1;
      const since = new Date(cursor - OVERLAP_MS).toISOString();
      return Promise.all([
        scoped(client.from(TABLE).select(cols())).gt('updated_at', since).order('updated_at').limit(DELTA_LIMIT),
        client.from('tower_deletions').select('tower_id, deleted_at').gt('deleted_at', since).limit(DELTA_LIMIT)
      ]).then(function (res) {
        const a = res[0], d = res[1];
        if (d.error && missingThing(d.error)) {
          deltaOk = false;
          console.warn('[온라인] tower_deletions 표가 없어서 돌탑 목록을 매번 전체로 받아요 (릴리즈 SQL 실행 전):', d.error.message);
          return fetchFull();
        }
        if (a.error && dropMissing(a.error)) return fetchFull();
        if (a.error) throw a.error;
        if (d.error) throw d.error;
        if (stale(sid)) return NOTHING;
        const rows = a.data || [], dels = d.data || [];
        if (rows.length >= DELTA_LIMIT || dels.length >= DELTA_LIMIT) return fetchFull();  // 너무 많이 바뀜
        merge(rows, false);
        dropRemoved(dels);
        advance(rows);
        sinceFull++;
        sync.delta++;
        return { rows: rows.length + dels.length, bytes: size(rows) + size(dels) };
      });
    }

    // 돌탑 목록 받아 오기
    //  - 익명 로그인에 실패해도(대시보드에서 꺼져 있는 경우 등) 구경은 할 수 있게
    //    로그인 없이 목록을 읽고, 상태는 'readonly'(내 돌탑은 이 기기에만 저장)로 표시
    //  - forceFull: 계정이 바뀌었을 때처럼 내 돌탑을 처음부터 다시 맞춰야 할 때
    let firstDone = false;
    function refresh(forceFull) {
      let signedIn = true;
      const t0 = performance.now();
      return getReady().catch(function (err) {
        signedIn = false;
        console.warn('[온라인] 익명 로그인에 실패했어요. Supabase 대시보드에서 Anonymous sign-ins를 켜 주세요:', err);
      }).then(function () {
        const delta = SYNC_MODE === 'delta' && deltaOk && cursor && forceFull !== true && sinceFull < FULL_EVERY;
        return delta ? fetchDelta() : fetchFull();
      }).then(function (got) {
        const ms = performance.now() - t0;
        sync.polls++; sync.rows += got.rows; sync.bytes += got.bytes;
        sync.lastRows = got.rows; sync.lastBytes = got.bytes; sync.lastMs = Math.round(ms); sync.totalMs += ms;
        const mine = state.myId && state.towers[state.myId];
        if (signedIn && mine && (!mine.rid || mine.dirty)) push(mine);
        if (signedIn && hasLikes && (!likesLoaded || forceFull === true)) loadMyLikes();
        status = signedIn ? 'online' : 'readonly';
        if (!firstDone) {
          firstDone = true;
          // 입장 기록 (이미 세운 돌탑이 있는 사람인지도 함께)
          const m = state.myId && state.towers[state.myId];
          hadTower = !!(m && m.rid && !m.pending);
          logStage(0);
        }
        resumePublish();
        emit();
      }).catch(function (err) {
        console.warn('[온라인] 돌탑을 받아 오지 못했어요:', err);
        setStatus('offline');
      });
    }

    /* ----- 게시: 모두의 캠퍼스에 세우기 (B1) -----
     *  돌 쌓기는 로그인 없이 해요. 세울 때만 계정(구글 한 번 누르기, 안 되면 이메일 코드)을 연결해요.
     *  연결은 지금 익명 계정에 붙이는 방식이라(linkIdentity / updateUser) user.id가 그대로예요.
     *  SUPABASE_CONFIG.publishNeedsAccount = false 이면 계정 없이도 세워요.
     * ------------------------------------------------------- */
    const NEED_ACCOUNT = cfg.publishNeedsAccount !== false;
    function needsPublish() { return enabled; }

    function publish() {
      const t = state.myId && state.towers[state.myId];
      if (!t) return Promise.resolve({ ok: false, error: '세울 돌탑이 없어요' });
      if (!t.pending) return Promise.resolve({ ok: true, already: true });
      if (!enabled) return Promise.resolve(needOnline());
      return getReady().then(function () {
        if (NEED_ACCOUNT && account().anonymous) {
          state.publishQueued = true;   // 계정 연결이 끝나면(구글에서 돌아오거나 이메일 코드 확인) 이어서 세워요
          save();
          return { ok: false, need: 'account' };
        }
        return doPublish(t);
      }, function () { return { ok: false, error: '서버에 연결하지 못했어요. 잠시 후 다시 해 주세요' }; });
    }

    function doPublish(t) {
      state.publishQueued = false;
      t.pending = false;
      save();
      return push(t).then(function (r) {
        if (r.ok) { logStage(4); emit(); return r; }
        if (r.error === 'gap') return { ok: false, error: '그사이 누가 바로 옆에 돌탑을 세웠어요. 내 돌탑을 지우고 조금 떨어진 곳에 다시 세워 주세요' };
        if (r.error === 'duplicate') return { ok: false, error: '이 계정에는 이미 세운 돌탑이 있어요. 그 돌탑을 불러올게요' };
        if (r.error === 'banned_word') return { ok: false, error: '닉네임이나 소원에 쓸 수 없는 말이 있어요. 바꾼 뒤 다시 세워 주세요 🙏' };
        if (r.error === 'tower_rule') return { ok: false, error: '서버가 이 돌탑을 받지 않았어요. 잠시 후 다시 해 주세요' };
        t.pending = true;   // 연결 실패 → 게시 전으로 (다시 누르면 돼요)
        save();
        return { ok: false, error: '서버에 연결하지 못했어요. 잠시 후 다시 해 주세요' };
      });
    }

    // 계정 연결을 마치고 돌아왔으면 미뤄 둔 게시를 이어서 해요
    let resuming = false;
    function resumePublish() {
      if (!state.publishQueued || resuming || !authUser || account().anonymous) return;
      const t = state.myId && state.towers[state.myId];
      if (!t || !t.pending) { state.publishQueued = false; save(); return; }
      resuming = true;
      logStage(3);
      doPublish(t).then(function (r) {
        resuming = false;
        notice(r.ok ? '🔐 계정을 연결하고 🌏 모두의 캠퍼스에 돌탑을 세웠어요!' : r.error);
      });
    }

    /* ----- 방문·단계 기록 (B2) -----
     *  브라우저마다 무작위 id(browser_id)를 localStorage에 두고, 서버 함수 log_visit으로 보내요.
     *  같은 브라우저가 30분 안에 다시 오면 서버가 같은 방문으로 이어 붙여요.
     *  화면이 보이는 동안 2분마다 신호를 보내서 동시 접속 추정에 써요.
     * ------------------------------------------------------- */
    const BID_KEY = 'cbnu-stonetower-bid';
    const VISIT_BEAT_MS = 120000;
    const VISIT_GAP_MS = 30 * 60000;
    let bid = null;
    try { bid = window.localStorage.getItem(BID_KEY); } catch (e) { /* 무시 */ }
    if (!bid || !/^[a-z0-9]{8,64}$/.test(bid)) {
      bid = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      try { window.localStorage.setItem(BID_KEY, bid); } catch (e) { /* 무시 */ }
    }
    let visitOk = true, stage = 0, sentStage = -1, lastVisit = 0, hadTower = false;

    // beat: 2분 타이머의 신호 — 늘 보내요 (안 그러면 타이머가 몇 ms 일찍 돌 때 건너뛰어서 4분 간격이 돼요)
    function logStage(n, beat) {
      n = Math.max(0, Math.min(4, n | 0));
      if (!enabled || !visitOk) return;
      const now = Date.now();
      // 30분 넘게 아무 신호가 없었으면 새 방문으로 시작해요
      if (lastVisit && now - lastVisit > VISIT_GAP_MS) { stage = 0; sentStage = -1; }
      stage = Math.max(stage, n);
      if (!beat && stage <= sentStage && now - lastVisit < VISIT_BEAT_MS) return;
      sentStage = stage;
      lastVisit = now;
      const s = stage;
      getReady().catch(function () { /* 로그인 없이도 기록해요 */ }).then(function () {
        return client.rpc('log_visit', { p_browser: bid, p_stage: s, p_server: state.server || 1, p_had: hadTower });
      }).then(function (r) {
        if (r && r.error) {
          if (missingThing(r.error)) visitOk = false;   // 릴리즈 SQL 실행 전
          else console.warn('[방문 기록] 실패:', r.error.message);
        }
      }, function () { /* 다음 신호 때 다시 */ });
    }

    function visitCount() {
      if (!enabled) return Promise.resolve(null);
      return client.rpc('get_visit_count').then(function (r) { return r.error ? null : Number(r.data); }, function () { return null; });
    }

    /* ----- 서버 목록 (B3) ----- */
    let serverList = null;
    function fallbackServers() {
      const n = Math.max(1, Math.min(16, cfg.servers | 0 || 1));
      const list = [];
      for (let i = 1; i <= n; i++) list.push({ id: i, name: '서버 ' + i, is_open: true, tower_gap: BASE_GAP });
      return list;
    }
    // 서버 목록 [{ id, name, is_open, tower_gap, capacity?, towers?, free_ratio? }]
    //  server_stats(…_server_maps.sql)가 있으면 서버별 돌탑 수·빈자리 비율도 함께 받아요
    let statsAt = 0;
    function servers() {
      if (serverList) return serverList;
      statsAt = Date.now();
      serverList = !enabled ? Promise.resolve(fallbackServers())
        : client.rpc('server_stats').then(function (r) {
          if (!r.error && r.data && r.data.length) return r.data;
          return client.from('servers').select('id, name, is_open, tower_gap').order('id').then(function (q) {
            if (q.error || !q.data || !q.data.length) return fallbackServers();
            return q.data;
          });
        }).then(null, fallbackServers);
      serverList.then(function (list) { gaps = list; applyGap(); });
      return serverList;
    }
    function reloadServers() { serverList = null; return servers(); }
    // 서버 목록 창용: 30초 넘게 지났으면 새로 받아요
    function serverStats() {
      if (Date.now() - statsAt > 30000) serverList = null;
      return servers();
    }
    // 서버를 옮기면 지금 서버 돌탑 목록을 처음부터 (변경분 기준 시각도 새로)
    function serverChanged() {
      if (!enabled) { emit(); return; }
      cursor = 0;
      sinceFull = 0;
      refresh(true);
    }
    function searchTowers(q) {
      const text = String(q || '').trim().slice(0, 20);
      if (!text) return Promise.resolve([]);
      const local = function () {
        const k = text.toLowerCase();
        return Store.towers().filter(function (t) {
          return String(t.name || '').toLowerCase().indexOf(k) >= 0 || String(t.wish || '').toLowerCase().indexOf(k) >= 0;
        }).slice(0, 20).map(function (t) { return { rid: t.rid, name: t.name, wish: t.wish, best: t.best, cat: t.cat, server: t.server || state.server || 1 }; });
      };
      if (!enabled) return Promise.resolve(local());
      return client.rpc('search_towers', { p_q: text }).then(function (r) {
        if (r.error) return local();
        return (r.data || []).map(function (x) {
          return { rid: x.id, name: x.nickname, wish: x.wish, best: x.height, cat: x.cat, server: x.server_id || 1 };
        });
      }, local);
    }
    function towerServer(rid) {
      const id = String(rid || '').replace(/[^0-9]/g, '').slice(0, 18);
      if (!enabled || !id || !hasServer) return Promise.resolve(null);
      return client.from(TABLE).select('server_id').eq('id', id).maybeSingle().then(function (r) {
        return !r.error && r.data && r.data.server_id ? r.data.server_id : null;
      }, function () { return null; });
    }
    /* ----- 미리보기 카드 (B5): 내 돌탑 카드를 공개 저장소 tower-cards/<번호>.png에 올려요 ----- */
    const CARD_BUCKET = 'tower-cards';
    function cardUrl(rid) {
      return enabled && rid ? url + '/storage/v1/object/public/' + CARD_BUCKET + '/' + rid + '.png' : '';
    }
    function uploadCard(blob) {
      const t = state.myId && state.towers[state.myId];
      if (!enabled || !t || !t.rid || !blob) return Promise.resolve({ ok: false });
      return getReady().then(function () {
        return client.storage.from(CARD_BUCKET).upload(t.rid + '.png', blob, { upsert: true, contentType: 'image/png', cacheControl: '600' });
      }).then(function (r) {
        if (r.error) { console.warn('[온라인] 미리보기 카드를 올리지 못했어요:', r.error.message || r.error); return { ok: false }; }
        return { ok: true, url: cardUrl(t.rid) };
      }, function () { return { ok: false }; });
    }
    // 지금 서버의 돌탑 간격을 게임 규칙(DATA.TOWER_GAP)에 반영
    let gaps = null;
    const BASE_GAP = DATA.TOWER_GAP;
    function applyGap() {
      const s = gaps && gaps.find(function (x) { return x.id === (state.server || 1); });
      DATA.TOWER_GAP = s && s.tower_gap ? s.tower_gap : BASE_GAP;
    }

    /* ----- 관리자 (A1·B4) ----- */
    function isAdmin() {
      if (!enabled) return Promise.resolve(false);
      return getReady().then(function () { return client.rpc('is_admin'); })
        .then(function (r) { return !r.error && r.data === true; }, function () { return false; });
    }
    function rpcResult(p) {
      return p.then(function (r) {
        if (!r.error) return { ok: true, data: r.data };
        if (missingThing(r.error)) return { ok: false, error: 'Supabase에 릴리즈 SQL(supabase/migrations/)을 실행해 주세요' };
        if (r.error.code === '42501') return { ok: false, error: '관리자 계정으로 로그인해야 볼 수 있어요' };
        return { ok: false, error: '서버 오류: ' + (r.error.message || '') };
      }, function () { return { ok: false, error: '서버에 연결하지 못했어요' }; });
    }
    function visitStats(days) {
      if (!enabled) return Promise.resolve(needOnline());
      return rpcResult(client.rpc('get_visit_stats', { p_days: days || 30 }));
    }
    function adminLogs() {
      if (!enabled) return Promise.resolve(needOnline());
      return rpcResult(client.from('admin_logs').select('id, action, target, created_at').order('id', { ascending: false }).limit(30));
    }
    // 'yes' 관리자 | 'no' 관리자 아님 | 'local' 서버 없음·is_admin 함수 없음(릴리즈 SQL 전 — 서버도 잠겨 있지 않아요)
    function adminAccess() {
      if (!enabled) return Promise.resolve('local');
      return getReady().then(function () { return client.rpc('is_admin'); }).then(function (r) {
        if (!r.error) return r.data === true ? 'yes' : 'no';
        return missingThing(r.error) ? 'local' : 'no';
      }, function () { return 'no'; });
    }
    function adminTrash() {
      if (!enabled) return Promise.resolve(needOnline());
      return rpcResult(client.from('tower_trash')
        .select('tower_id, deleted_at, nickname:data->>nickname, wish:data->>wish, height:data->>height')
        .order('deleted_at', { ascending: false }).limit(30));
    }
    function adminRestore(rid) {
      if (!enabled) return Promise.resolve(needOnline());
      return rpcResult(client.rpc('admin_restore_tower', { p_id: String(rid) })).then(function (r) {
        if (!r.ok) return r;
        const d = r.data || {};
        if (d.ok) { refresh(); return { ok: true }; }
        return { ok: false, error: d.error === 'expired' ? '7일이 지나서 되돌릴 수 없어요'
          : d.error === 'owner_has_tower' ? '주인이 이미 새 돌탑을 세워서 되돌릴 수 없어요 (1인 1탑)'
            : d.error === 'tower_gap' ? '그 자리 바로 옆에 다른 돌탑이 생겨서 되돌릴 수 없어요'
              : '되돌리지 못했어요: ' + (d.error || '') };
      });
    }
    function adminSetServer(o) {
      if (!enabled) return Promise.resolve(needOnline());
      const args = {
        p_id: o.id | 0, p_name: o.name == null ? null : String(o.name),
        p_open: o.open == null ? null : !!o.open, p_gap: o.gap == null ? null : o.gap | 0
      };
      // 용량(capacity)은 …_server_maps.sql 뒤에만 있어요 → 바꿀 때만 보내요
      if (o.capacity != null) args.p_capacity = o.capacity | 0;
      return rpcResult(client.rpc('admin_set_server', args)).then(function (r) { if (r.ok) reloadServers(); return r; });
    }
    function clientErrors() {
      if (!enabled) return Promise.resolve(needOnline());
      return rpcResult(client.from('client_errors').select('id, message, url, user_agent, created_at').order('id', { ascending: false }).limit(30));
    }
    function reports() {
      if (!enabled) return Promise.resolve(needOnline());
      return rpcResult(client.from('reports').select('id, target_name, text, server_id, created_at').order('id', { ascending: false }).limit(30));
    }

    /* ----- 좋아요 (B6): 서버 함수 toggle_like, 내가 누른 좋아요는 tower_likes에서 ----- */
    const likeBusy = {};       // rid → 서버에 보내는 중
    let likesLoaded = false;
    function like(t, liked) {
      if (!enabled || !hasLikes || !t.rid) return;
      const rid = t.rid;
      likeBusy[rid] = (likeBusy[rid] || 0) + 1;
      let done = false;
      getReady().then(function () { return client.rpc('toggle_like', { p_tower: rid }); }).then(function (r) {
        likeBusy[rid]--;
        done = true;
        if (r.error) {
          if (missingThing(r.error)) { hasLikes = false; return; }   // SQL 실행 전 → 이 브라우저에만
          throw r.error;
        }
        const d = r.data || {};
        if (!d.ok) return;
        // 서버 결과가 내가 누른 것과 다르면(다른 탭에서 이미 누름 등) 서버를 따라요
        if (d.liked) state.likedRid[rid] = true; else delete state.likedRid[rid];
        t.likes = Math.max(0, d.count | 0);
        save();
        emit();
      }).catch(function (err) {
        if (!done) likeBusy[rid] = Math.max(0, (likeBusy[rid] || 1) - 1);
        // 실패하면 화면을 되돌려요
        if (liked) delete state.likedRid[rid]; else state.likedRid[rid] = true;
        t.likes = Math.max(0, (t.likes || 0) + (liked ? -1 : 1));
        save();
        emit();
        notice('좋아요를 저장하지 못했어요. 잠시 후 다시 눌러 주세요');
        console.warn('[좋아요] 실패:', err);
      });
    }
    function loadMyLikes() {
      likesLoaded = true;
      client.from('tower_likes').select('tower_id').eq('user_id', userId).limit(5000).then(function (r) {
        if (r.error) { if (missingThing(r.error)) hasLikes = false; else likesLoaded = false; return; }
        state.likedRid = {};
        (r.data || []).forEach(function (x) { state.likedRid[x.tower_id] = true; });
        save();
        emit();
      }, function () { likesLoaded = false; });
    }

    /* ----- 화면 오류 모으기 (B4) · 신고 (B9) ----- */
    let errSent = 0;
    const errSeen = {};
    function logError(msg, stack) {
      if (!enabled || errSent >= 5) return;
      const m = String(msg || '').slice(0, 500);
      if (!m || errSeen[m]) return;
      errSeen[m] = true;
      errSent++;
      client.rpc('log_client_error', {
        p_browser: bid, p_message: m, p_stack: stack ? String(stack).slice(0, 4000) : null,
        p_url: (location.pathname + location.search).slice(0, 300), p_ua: navigator.userAgent.slice(0, 300)
      }).then(function () {}, function () {});
    }
    function report(o) {
      if (!enabled) return Promise.resolve(false);
      return getReady().catch(function () {}).then(function () {
        return client.rpc('report_user', {
          p_browser: bid, p_name: String(o.name || '').slice(0, 20), p_peer: String(o.peer || '').slice(0, 40),
          p_text: o.text ? String(o.text).slice(0, 200) : null, p_server: state.server || 1
        });
      }).then(function (r) { return !!(r && !r.error && r.data); }, function () { return false; });
    }
    if (enabled) {
      window.addEventListener('error', function (e) {
        logError(e.message || 'error', e.error && e.error.stack);
      });
      window.addEventListener('unhandledrejection', function (e) {
        const r = e.reason;
        logError('unhandledrejection: ' + ((r && r.message) || String(r)), r && r.stack);
      });
    }

    if (enabled) {
      client = lib.createClient(url, key, {
        auth: { persistSession: true, autoRefreshToken: true, storageKey: 'cbnu-stonetower-auth' }
      });
      // 로그인 상태가 바뀌면(이메일 인증 완료·다른 기기 로그인·로그아웃) 내 돌탑을 다시 맞춰요
      //  (콜백 안에서 바로 Supabase를 부르면 멈출 수 있어서 setTimeout으로 미뤄요)
      client.auth.onAuthStateChange(function (event, session) {
        // 처음 열 때(세션 없음)는 아래 refresh()가 익명 로그인을 하고 있어요 → 또 하면 익명 계정이 2개 생겨요
        if (event === 'INITIAL_SESSION' && !session) return;
        setTimeout(function () {
          if (event === 'SIGNED_OUT' || !session) {
            authUser = null; userId = null; ready = null;
            refresh(true); // 새 익명 계정으로 다시 접속
            return;
          }
          switchTo(session.user);
        }, 0);
      });
      oauthError();
      refresh();
      servers();
      setInterval(function () { if (!document.hidden) refresh(); }, 30000);
      setInterval(function () { if (!document.hidden) logStage(0, true); }, VISIT_BEAT_MS);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    }

    // 구글 연결에서 돌아왔는데 실패했으면(주소에 error_code) 알려 주고 주소를 정리해요
    function oauthError() {
      const hp = new URLSearchParams(location.hash.replace(/^#/, ''));
      const code = qs.get('error_code') || hp.get('error_code');
      const desc = qs.get('error_description') || hp.get('error_description');
      if (!code && !desc) return;
      setTimeout(function () {
        notice(code === 'identity_already_exists'
          ? '이 구글 계정은 이미 다른 돌탑 계정에 연결돼 있어요. 그 계정으로 쓰려면 🔐 로그인 → 다른 기기에서 구글로 로그인을 써 주세요'
          : '구글 연결에 실패했어요. 이메일로 연결해 주세요 (' + (desc || code) + ')');
      }, 800);
      try {
        ['error', 'error_code', 'error_description'].forEach(function (k) { qs.delete(k); });
        const q = qs.toString();
        history.replaceState(null, '', location.pathname + (q ? '?' + q : ''));
      } catch (e) { /* 무시 */ }
    }

    // 관리자: 서버의 돌탑 지우기 (서버 함수 admin_delete_tower)
    function adminDelete(rid) {
      if (!enabled) return Promise.resolve({ ok: true });
      return client.rpc('admin_delete_tower', { p_id: String(rid) }).then(function (r) {
        if (!r.error) return { ok: true, count: r.data };
        const m = r.error.message || '';
        if (r.error.code === 'PGRST202' || /function/i.test(m)) return { ok: false, error: 'Supabase에 릴리즈 SQL(supabase/migrations/)을 실행해 주세요' };
        if (r.error.code === '42501' || /admin only/.test(m)) return { ok: false, error: '관리자 계정으로 로그인해야 지울 수 있어요' };
        return { ok: false, error: '서버 오류: ' + m };
      }, function () { return { ok: false, error: '서버에 연결하지 못했어요' }; });
    }

    // 내 돌탑 지우기 (RLS: owner_id = auth.uid() 인 행만 지워져요 — supabase/tower_management.sql)
    function removeOwn(t) {
      if (!enabled) return Promise.resolve({ ok: true, local: true });
      const job = (chains[t.id] || Promise.resolve()).then(getReady).then(function () {
        if (!t.rid) return { ok: true, local: true }; // 아직 서버에 안 올라간 돌탑
        const rid = t.rid;
        return client.from(TABLE).delete().eq('id', rid).eq('owner_id', userId).select('id').then(function (r) {
          if (r.error && r.error.code === '42501') return { ok: false, error: '서버에서 지울 권한이 없어요. Supabase에 supabase/tower_management.sql을 실행했는지 확인해 주세요' };
          if (r.error) return { ok: false, error: '서버 오류: ' + (r.error.message || '') };
          if (r.data && r.data.length) { deletedRids[rid] = true; return { ok: true }; }
          // 0행: 이미 없어졌거나(관리자 삭제 등) 삭제 권한(RLS)이 없음
          return client.from(TABLE).select('id').eq('id', rid).then(function (q) {
            if (!q.error && (!q.data || !q.data.length)) { deletedRids[rid] = true; return { ok: true }; }
            return { ok: false, error: '서버에서 지울 권한이 없어요. Supabase에 supabase/tower_management.sql을 실행했는지 확인해 주세요' };
          });
        });
      }).catch(function () {
        return { ok: false, error: '서버에 연결하지 못했어요. 잠시 후 다시 해 주세요' };
      });
      chains[t.id] = job;
      return job;
    }

    /* ----- 계정: 익명 계정에 이메일 연결 · 다른 기기 로그인 -----
     *  - 연결: auth.updateUser({ email }) → 익명 계정이 그대로 이메일 계정이 돼요(user.id 유지 → 돌탑 owner_id 유지)
     *  - 다른 기기: signInWithOtp({ shouldCreateUser: false }) → 연결해 둔 계정으로만 로그인(새 계정 안 만듦)
     *  - 메일의 링크를 누르거나, 메일에 있는 6자리 코드를 입력해서 인증해요
     * ------------------------------------------------------- */
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    function redirectTo() { return location.origin + location.pathname; }
    function authError(err) {
      const c = (err && err.code) || '';
      const m = (err && err.message) || '';
      if (c === 'email_exists' || /already (been )?registered/i.test(m)) return '이미 다른 계정에 연결된 이메일이에요. 그 계정으로 로그인하려면 “다른 기기에서 로그인”을 써 주세요';
      if (c === 'otp_disabled' || c === 'signup_disabled' || /signups not allowed/i.test(m)) return '이 이메일로 연결된 계정이 없어요. 먼저 원래 기기에서 이메일을 연결해 주세요';
      if (c === 'otp_expired' || /expired|invalid/i.test(m)) return '코드가 틀렸거나 만료됐어요. 메일을 다시 받아 주세요';
      if (c === 'over_email_send_rate_limit' || /rate limit|seconds/i.test(m)) return '메일을 너무 자주 보냈어요. 잠시 후 다시 해 주세요';
      if (c === 'email_provider_disabled') return 'Supabase에서 Email 로그인이 꺼져 있어요';
      return '인증 오류: ' + (m || '알 수 없음');
    }
    function authCall(p) {
      return p.then(function (r) {
        if (r.error) return { ok: false, error: authError(r.error) };
        return { ok: true, data: r.data };
      }, function (e) { return { ok: false, error: authError(e) }; });
    }
    function badEmail(email) { return !EMAIL_RE.test(email) ? { ok: false, error: '이메일 주소를 확인해 주세요' } : null; }
    function needOnline() { return enabled ? null : { ok: false, error: '온라인 연결이 없어서 쓸 수 없어요' }; }

    function account() {
      const u = authUser;
      return {
        enabled: enabled,
        signedIn: !!u,
        anonymous: !u || !!u.is_anonymous || !u.email,
        email: (u && u.email) || '',
        pendingEmail: (u && u.new_email) || ''
      };
    }

    // 지금 익명 계정에 이메일 연결 → 인증 메일 발송
    function linkEmail(email) {
      email = String(email || '').trim().toLowerCase();
      const bad = needOnline() || badEmail(email);
      if (bad) return Promise.resolve(bad);
      return getReady().then(function () {
        if (!account().anonymous) return { ok: false, error: '이미 이메일이 연결된 계정이에요' };
        return authCall(client.auth.updateUser({ email: email }, { emailRedirectTo: redirectTo() }));
      }, function () { return { ok: false, error: '서버에 연결하지 못했어요' }; });
    }

    // 다른 기기에서 로그인 → 인증 메일 발송 (연결된 계정이 없으면 새로 만들지 않아요)
    function sendLogin(email) {
      email = String(email || '').trim().toLowerCase();
      const bad = needOnline() || badEmail(email);
      if (bad) return Promise.resolve(bad);
      const acc = account();
      if (acc.signedIn && !acc.anonymous) {
        return Promise.resolve(acc.email === email
          ? { ok: false, error: '이미 이 이메일로 로그인돼 있어요' }
          : { ok: false, error: '먼저 로그아웃한 뒤 다른 이메일로 로그인해 주세요' });
      }
      // 이 기기의 익명 계정에 돌탑이 있으면 바꾸지 않아요(그 돌탑을 잃지 않게)
      const mine = state.myId && state.towers[state.myId];
      if (mine) {
        return Promise.resolve({ ok: false, error: '이 기기에서 세운 돌탑이 있어요. 이 돌탑을 지키려면 “이메일 연결”을 쓰고, 다른 계정으로 바꾸려면 먼저 이 돌탑을 지워 주세요' });
      }
      return authCall(client.auth.signInWithOtp({
        email: email,
        options: { shouldCreateUser: false, emailRedirectTo: redirectTo() }
      }));
    }

    // 메일의 6자리 코드 확인 (mode: 'link' 이메일 연결 | 'login' 다른 기기 로그인)
    function verifyCode(mode, email, code) {
      email = String(email || '').trim().toLowerCase();
      code = String(code || '').replace(/\s+/g, '');
      if (!enabled) return Promise.resolve(needOnline());
      if (!/^\d{6,10}$/.test(code)) return Promise.resolve({ ok: false, error: '메일에 있는 숫자 코드를 입력해 주세요' });
      return authCall(client.auth.verifyOtp({ email: email, token: code, type: mode === 'link' ? 'email_change' : 'email' }))
        .then(function (r) {
          if (r.ok && r.data && r.data.user) switchTo(r.data.user);
          return r;
        });
    }

    // 로그아웃 (이메일이 연결된 계정만) → 이 기기는 새 익명 방문자가 돼요. 돌탑은 이메일 계정에 남아요
    function signOut() {
      if (!enabled) return Promise.resolve(needOnline());
      if (account().anonymous) return Promise.resolve({ ok: false, error: '이메일을 연결하지 않은 계정은 로그아웃하면 돌탑을 다시 찾을 수 없어요' });
      return authCall(client.auth.signOut());
    }

    // 다른 탭에서 인증하면 이 탭의 계정 정보도 갱신
    function reloadUser() {
      if (!enabled || !authUser) return Promise.resolve();
      return client.auth.getUser().then(function (r) {
        if (r.data && r.data.user) switchTo(r.data.user);
      }, function () {});
    }

    // 계정 정보 반영 → 다른 계정이 됐으면 돌탑 목록을 처음부터 다시 받아 와요
    //  같은 계정에 이메일·구글이 연결된 경우엔 미뤄 둔 게시를 이어서 해요
    function switchTo(user) {
      if (setUser(user)) { ready = Promise.resolve(); refresh(true); } else { resumePublish(); emit(); }
    }

    // 지금 익명 계정에 구글 계정 연결 (페이지가 구글로 넘어갔다가 돌아와요)
    //  Supabase: Authentication → Providers → Google 켜기 + Manual linking 켜기가 필요해요
    function linkGoogle() {
      const bad = needOnline();
      if (bad) return Promise.resolve(bad);
      return getReady().then(function () {
        if (!account().anonymous) return { ok: false, error: '이미 계정이 연결돼 있어요' };
        if (!client.auth.linkIdentity) return { ok: false, error: '구글 연결을 쓸 수 없어요. 이메일로 연결해 주세요' };
        return client.auth.linkIdentity({ provider: 'google', options: { redirectTo: redirectTo() } }).then(function (r) {
          if (!r.error) return { ok: true };
          const m = r.error.message || '';
          if (/manual linking|provider is not enabled|unsupported provider/i.test(m)) return { ok: false, error: '구글 연결이 아직 준비되지 않았어요. 이메일로 연결해 주세요' };
          return { ok: false, error: authError(r.error) };
        }, function (e) { return { ok: false, error: authError(e) }; });
      }, function () { return { ok: false, error: '서버에 연결하지 못했어요' }; });
    }

    // 다른 기기에서 구글로 로그인 — 이 기기의 익명 계정에 돌탑이 있으면 바꾸지 않아요(sendLogin과 같은 규칙)
    //  구글이 아직 어느 계정에도 연결돼 있지 않으면 Supabase가 새 계정을 만들어요
    function loginGoogle() {
      const bad = needOnline();
      if (bad) return Promise.resolve(bad);
      const acc = account();
      if (acc.signedIn && !acc.anonymous) return Promise.resolve({ ok: false, error: '이미 로그인돼 있어요. 먼저 로그아웃해 주세요' });
      const mine = state.myId && state.towers[state.myId];
      if (mine) return Promise.resolve({ ok: false, error: '이 기기에서 세운 돌탑이 있어요. 이 돌탑을 지키려면 “구글 계정 연결”을 써 주세요' });
      return client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectTo() } }).then(function (r) {
        if (!r.error) return { ok: true };
        if (/provider is not enabled|unsupported provider/i.test(r.error.message || '')) return { ok: false, error: '구글 로그인이 아직 준비되지 않았어요. 이메일로 로그인해 주세요' };
        return { ok: false, error: authError(r.error) };
      }, function (e) { return { ok: false, error: authError(e) }; });
    }

    return {
      loginGoogle: loginGoogle,
      push: push,
      adminDelete: adminDelete,
      removeOwn: removeOwn,
      account: account,
      linkEmail: linkEmail,
      linkGoogle: linkGoogle,
      sendLogin: sendLogin,
      verifyCode: verifyCode,
      signOut: signOut,
      reloadUser: reloadUser,
      needsPublish: needsPublish,
      publish: publish,
      logStage: logStage,
      visitCount: visitCount,
      servers: servers,
      reloadServers: reloadServers,
      serverStats: serverStats,
      serverChanged: serverChanged,
      searchTowers: searchTowers,
      towerServer: towerServer,
      uploadCard: uploadCard,
      cardUrl: cardUrl,
      applyGap: applyGap,
      syncStats: function () { return Object.assign({ avgMs: sync.polls ? Math.round(sync.totalMs / sync.polls) : 0 }, sync); },
      isAdmin: isAdmin,
      adminAccess: adminAccess,
      visitStats: visitStats,
      adminLogs: adminLogs,
      adminTrash: adminTrash,
      adminRestore: adminRestore,
      adminSetServer: adminSetServer,
      clientErrors: clientErrors,
      reports: reports,
      report: report,
      like: like,
      onNotice: function (fn) { notices.push(fn); },
      emit: emit,
      client: function () { return client; },
      status: function () { return status; },
      listen: function (fn) { listeners.push(fn); }
    };
  })();

  window.Store = Store;
})();
