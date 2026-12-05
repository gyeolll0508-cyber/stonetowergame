/* =========================================================
 * live.js — 같은 캠퍼스에 있는 사람끼리 실시간으로 보기 + 말풍선
 *  - 서버(논리 서버)마다 Supabase Realtime 채널을 따로 써요 (B3 서버 분리).
 *    서버 1은 예전 이름 'campus-live' 그대로, 서버 2부터는 'campus-live:2' …
 *    같은 서버에 있는 사람끼리만 위치·말풍선이 오가요. 돌탑은 모든 서버가 함께 봐요.
 *  - 서버 고르기: 주소의 ?server=N → 내 돌탑이 있는 서버(홈 서버) → 열린 서버 중 사람이 가장 적은 곳
 *    (서버가 둘 이상일 때만 로비 채널 'campus-lobby'에 들어가서 서버마다 몇 명인지 세요)
 *    (테이블이 필요 없고, 아무것도 서버에 저장하지 않아요)
 *  - 위치: 움직일 때만 0.3초마다 보내고, 가만히 있으면 5초마다 "살아 있어요" 신호
 *  - 말풍선: 보낸 순간 접속해 있는 사람에게만 보여요. 서버에는 남지 않고,
 *    내가 보낸 말·받은 말은 이 브라우저에만 최근 LOG_MAX개까지 기록해요(💬 창).
 *  - 내가 한 말 지우기: 내 기록과, 지금 접속해 있는 사람들의 기록에서 지워져요.
 *    말마다 열쇠(key)를 만들고 보낼 땐 열쇠의 해시(mid)만 보내요. 지울 때 열쇠를 보여 주면
 *    받은 쪽이 해시를 맞춰 보고 지워서, 남이 쓴 말은 지울 수 없어요.
 *  - Supabase 설정이 없거나 연결이 안 되면 조용히 꺼져요(게임은 그대로).
 * ========================================================= */
(function () {
  'use strict';

  const CHANNEL = 'campus-live';      // 서버 1 (예전 클라이언트와 함께 쓰려고 이름을 그대로 둬요)
  const LOBBY = 'campus-lobby';
  const LOBBY_WAIT_MS = 1500;          // 로비에서 서버별 인원을 기다리는 최대 시간
  const SEND_MS = 300;        // 움직이는 중 위치 전송 간격
  const BEAT_MS = 5000;       // 가만히 있을 때 신호 간격
  const STALE_MS = 20000;     // 이만큼 소식이 없으면 사라진 걸로
  const SAY_GAP_MS = 1500;    // 말풍선 도배 방지
  const SAY_MAX = 40;
  const LOG_KEY = 'cbnu-chat-log';
  const LOG_MAX = 50;

  // 아주 기본적인 욕설 가리기 (목록은 data.js BAD_WORDS — DB 금칙어 함수와 같아요)
  const BAD = (window.DATA && DATA.BAD_WORDS) || ['씨발', '시발', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '좆', '개새끼', '새끼', '지랄', 'fuck', 'shit'];

  // 받은 메시지 보호 (B9): 한 사람이 1초에 보낼 수 있는 메시지 수 — 넘으면 그 사람 메시지는 잠깐 무시해요
  //  (정상 화면은 위치 0.3초마다 + 가끔 말풍선·함께 쌓기 신호라 1초에 5개를 넘지 않아요)
  const PEER_MSG_PER_SEC = 12;
  // 비공개 채널(Realtime Authorization): SUPABASE_CONFIG.privateChannels = true 이고 DB 정책
  //  (supabase/migrations/…_release_guard.sql)이 들어가 있을 때만 켜요. 기본은 지금처럼 공개 채널.
  const PRIVATE = !!(window.SUPABASE_CONFIG && window.SUPABASE_CONFIG.privateChannels);

  const me = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const peers = new Map();    // id → { t: 마지막 소식 시각 }
  const muted = new Set();    // 말풍선을 숨긴 사람 (접속 id와 이름) — 이 기기에서만, 새로고침하면 풀려요
  const rate = new Map();     // id → { s: 초, n: 그 초에 받은 수 }
  function tooFast(id) {
    const s = Math.floor(Date.now() / 1000);
    let r = rate.get(id);
    if (!r || r.s !== s) { r = { s: s, n: 0 }; rate.set(id, r); }
    r.n++;
    return r.n > PEER_MSG_PER_SEC;
  }
  let channel = null, joined = false, h = {};
  let lobby = null, server = 1, serverName = '';
  function channelName(id) { return id === 1 ? CHANNEL : CHANNEL + ':' + id; }
  let last = null, lastSent = 0, lastSay = 0;

  // 말풍선 기록 (이 브라우저에만) — { at, name, text, me, mid?, key?(내 말만) }
  let log = [];
  try {
    const saved = JSON.parse(window.localStorage.getItem(LOG_KEY) || '[]');
    if (Array.isArray(saved)) log = saved.filter(function (e) { return e && typeof e.text === 'string'; }).slice(-LOG_MAX);
  } catch (e) { /* 무시 */ }

  /* ---- 지우기 열쇠 ---- */
  function hex(buf) { return Array.from(new Uint8Array(buf), function (b) { return (b + 256).toString(16).slice(1); }).join(''); }
  function canHash() { return !!(window.crypto && crypto.subtle && window.TextEncoder); }   // https·localhost에서만 돼요
  function hash(key) { return crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)).then(hex); }

  let nextKey = null;   // 다음 말에 쓸 { key, mid }
  function makeKey() {
    nextKey = null;
    if (!canHash()) return;
    const key = hex(crypto.getRandomValues(new Uint8Array(16)));
    hash(key).then(function (mid) { nextKey = { key: key, mid: mid }; }, function () { /* 없으면 내 기록에서만 지워져요 */ });
  }
  makeKey();

  function addLog(name, text, mine, mid, key, pid) {
    const e = { at: Date.now(), name: clip(name, 10) || '익명', text: text, me: !!mine };
    if (mid) e.mid = mid;
    if (key) e.key = key;
    if (pid) e.pid = pid;   // 보낸 사람 접속 id (숨기기·신고용)
    log.push(e);
    if (log.length > LOG_MAX) log = log.slice(-LOG_MAX);
    saveLog();
    if (h.onLog) h.onLog(e);
  }

  function saveLog() {
    try { window.localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch (err) { /* 저장 못 해도 괜찮아요 */ }
  }

  // 기록에서 빼고 화면에 알려요. newer = 이 말보다 뒤에 온 다른 사람 말의 수(안 읽음 표시용)
  function dropLog(e) {
    const i = log.indexOf(e);
    if (i < 0) return false;
    const newer = log.slice(i + 1).filter(function (x) { return !x.me; }).length;
    log.splice(i, 1);
    saveLog();
    if (h.onUnlog) h.onUnlog(e, newer);
    return true;
  }

  function clip(s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n); }
  function num(v, lo, hi) { v = Number(v); return isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null; }

  function clean(text) {
    let s = clip(text, SAY_MAX);
    BAD.forEach(function (w) { s = s.replace(new RegExp(w, 'gi'), '♡♡'); });
    return s;
  }

  function myState() {
    const p = (window.Store && Store.getProfile()) || { name: '익명', color: DATA.COLORS[0] };
    const s = h.getSelf ? h.getSelf() : { x: DATA.START.x, y: DATA.START.y, h: 0, m: false };
    const o = {
      id: me, n: clip(p.name, 10) || '익명', c: p.color, hr: p.hair, fc: p.face, hc: p.hairColor,
      x: Math.round(s.x), y: Math.round(s.y), h: Math.round(s.h * 100) / 100, m: !!s.m
    };
    if (s.b >= 0) o.b = s.b;   // 돌 쌓는 중이면 쌓은 층수
    const w = o.b >= 0 && window.Coop ? Coop.helping() : '';
    if (w) o.w = w;            // 친구를 돕는 중이면 돌탑 주인의 id
    return o;
  }

  function changed(a, b) {
    return !b || a.b !== b.b || a.w !== b.w || a.n !== b.n || a.c !== b.c || a.m !== b.m || a.hr !== b.hr || a.fc !== b.fc || a.hc !== b.hc ||
      Math.abs(a.x - b.x) > 2 || Math.abs(a.y - b.y) > 2 || Math.abs(a.h - b.h) > 0.15;
  }

  function sendState(force) {
    if (!joined) return;
    const s = myState();
    const now = Date.now();
    if (!force && !(changed(s, last) && now - lastSent >= SEND_MS) && now - lastSent < BEAT_MS) return;
    last = s;
    lastSent = now;
    channel.send({ type: 'broadcast', event: 'st', payload: s });
  }

  function emitCount() { if (h.onCount) h.onCount(peers.size); }

  function onState(p) {
    if (!p || typeof p.id !== 'string' || p.id === me || p.id.length > 40 || tooFast(p.id)) return;
    const x = num(p.x, 0, DATA.WORLD.w), y = num(p.y, 0, DATA.WORLD.h);
    if (x == null || y == null) return;
    const fresh = !peers.has(p.id);
    const name = clip(p.n, 10) || '익명';
    const old = peers.get(p.id);
    peers.set(p.id, { t: Date.now(), n: name, b: typeof p.b === 'number', lastSay: old ? old.lastSay : 0 });
    const look = DATA.normLook({ hair: p.hr, face: p.fc, hairColor: p.hc });
    if (h.onPeer) h.onPeer({
      id: p.id, hair: look.hair, face: look.face, hairColor: look.hairColor,
      name: name,
      color: DATA.COLORS.indexOf(p.c) >= 0 ? p.c : DATA.COLORS[0],
      x: x, y: y, heading: num(p.h, -10, 10) || 0, moving: !!p.m,
      build: typeof p.b === 'number' && isFinite(p.b) ? Math.round(num(p.b, 0, 999)) : -1,
      helping: typeof p.w === 'string' && p.w.length <= 40 ? p.w : ''
    });
    if (fresh) emitCount();
  }

  function onSay(p) {
    if (!p || typeof p.id !== 'string' || p.id === me || !peers.has(p.id) || tooFast(p.id)) return;
    const peer = peers.get(p.id);
    if (muted.has(p.id) || muted.has(peer.n)) return;
    // 같은 사람이 너무 자주 보내면(도배) 무시해요 — 정상 화면은 SAY_GAP_MS보다 빨리 못 보내요
    const now = Date.now();
    if (peer.lastSay && now - peer.lastSay < SAY_GAP_MS - 300) return;
    peer.lastSay = now;
    const text = clean(p.text);
    if (!text) return;
    if (h.onSay) h.onSay(p.id, text);
    addLog(peer.n, text, false, /^[0-9a-f]{64}$/.test(p.mid) ? p.mid : '', '', p.id);
  }

  // 다른 사람이 자기가 한 말을 지웠어요 (열쇠가 맞을 때만)
  function onDel(p) {
    if (!p || typeof p.key !== 'string' || !/^[0-9a-f]{32}$/.test(p.key) || !canHash()) return;
    hash(p.key).then(function (mid) {
      const e = log.find(function (x) { return !x.me && x.mid === mid; });
      if (!e) return;
      dropLog(e);
      if (typeof p.id === 'string' && peers.has(p.id) && h.onUnsay) h.onUnsay(p.id, e.text);
    }, function () { /* 무시 */ });
  }

  function drop(id) {
    rate.delete(id);
    if (!peers.delete(id)) return;
    if (h.onLeave) h.onLeave(id);
    emitCount();
  }

  function sweep() {
    const now = Date.now();
    peers.forEach(function (v, id) { if (now - v.t > STALE_MS) drop(id); });
  }

  /* ---- 서버 고르기 · 들어가기 (B3) ---- */
  function lobbyTally() {
    const counts = {};
    if (!lobby) return counts;
    const st = lobby.presenceState();
    Object.keys(st).forEach(function (k) {
      if (k === me) return;
      const m = st[k] && st[k][0];
      const id = m && (m.s | 0);
      if (id > 0) counts[id] = (counts[id] || 0) + 1;
    });
    return counts;
  }

  function enterLobby(client) {
    return new Promise(function (resolve) {
      let done = false;
      function finish() { if (!done) { done = true; resolve(lobbyTally()); } }
      lobby = client.channel(LOBBY, { config: { presence: { key: me }, private: PRIVATE } });
      lobby
        .on('presence', { event: 'sync' }, function () { if (h.onServers) h.onServers(); finish(); })
        .subscribe(function (status) {
          if (status !== 'SUBSCRIBED') { if (status !== 'CLOSED') finish(); return; }
          if (server) lobby.track({ s: server });
        });
      setTimeout(finish, LOBBY_WAIT_MS);
    });
  }

  // 어느 서버로 들어갈까 (B3)
  //  1) 주소의 ?server=N (시험·실험용으로 고정)
  //  2) 공유 링크(?t=돌탑 번호)로 왔으면 그 돌탑이 있는 서버
  //  3) 내 돌탑이 있는 서버
  //  4) 열린 서버 중 붐비지 않는(SERVER_PEOPLE명 미만) 곳에서 빈자리가 가장 많은 곳
  //  5) 다 붐비면 사람이 가장 적은 곳 (같으면 번호가 작은 곳)
  const SERVER_PEOPLE = Math.max(2, (window.SUPABASE_CONFIG && window.SUPABASE_CONFIG.serverPeople) | 0 || 10);
  function deepServer() {
    const rid = (new URLSearchParams(location.search).get('t') || '').replace(/[^0-9]/g, '').slice(0, 18);
    return rid && Store.towerServer ? Store.towerServer(rid) : Promise.resolve(null);
  }
  function chooseServer(client) {
    const q = parseInt(new URLSearchParams(location.search).get('server'), 10);
    const home = Store.homeServer ? Store.homeServer() : null;
    const list0 = Store.servers ? Store.servers() : Promise.resolve([{ id: 1, name: '서버 1', is_open: true }]);
    return Promise.all([list0, q > 0 ? null : deepServer()]).then(function (res) {
      const list = res[0], deep = res[1];
      const find = function (id) { return list.find(function (x) { return x.id === id; }); };
      const open = list.filter(function (x) { return x.is_open; });
      let pick = null;
      if (q > 0) pick = q;
      else if (deep && find(deep)) pick = deep;
      else if (home) pick = home;
      else if (open.length <= 1) pick = (open[0] || list[0] || { id: 1 }).id;
      server = pick || 0;
      serverName = (find(pick) || {}).name || (pick ? '서버 ' + pick : '');
      if (list.length <= 1 && !(q > 1)) return pick || 1;     // 서버가 하나면 로비 없이
      return enterLobby(client).then(function (counts) {
        if (!pick) {
          const free = function (s) { return s.free_ratio == null ? 1 : Number(s.free_ratio); };
          const roomy = open.filter(function (s) { return (counts[s.id] || 0) < SERVER_PEOPLE; });
          if (roomy.length) roomy.sort(function (a, b) { return free(b) - free(a) || (counts[a.id] || 0) - (counts[b.id] || 0) || a.id - b.id; });
          else open.sort(function (a, b) { return (counts[a.id] || 0) - (counts[b.id] || 0) || a.id - b.id; });
          const s = roomy[0] || open[0];
          pick = s.id;
          server = pick;
          serverName = s.name;
          if (lobby) lobby.track({ s: pick });
        }
        return pick;
      });
    });
  }

  // 서버가 하나일 때 들어와서 로비에 없던 사람도, 서버가 둘 이상이 되면 로비에 들어가 인원에 잡히게 해요
  function ensureLobby() {
    const client = Store.realtimeClient && Store.realtimeClient();
    if (lobby || !client) return Promise.resolve(false);
    return enterLobby(client).then(function () { return true; });
  }

  // 다른 서버로 옮기기 (서버 목록 창 · 빈자리 많은 서버로 · 친구 돌탑 찾기)
  //  지금 채널에서 나와 새 서버 채널에 들어가고, 돌탑 목록도 그 서버 것으로 다시 받아요(Store.setServer)
  function switchServer(id) {
    id = id | 0;
    const client = Store.realtimeClient && Store.realtimeClient();
    if (!client || id < 1) return Promise.resolve(false);
    if (id === server && channel) return Promise.resolve(true);
    Array.from(peers.keys()).forEach(drop);
    joined = false;
    if (channel) {
      try { channel.untrack(); } catch (e) { /* 무시 */ }
      try { client.removeChannel(channel); } catch (e) { /* 무시 */ }
      channel = null;
    }
    if (h.onStatus) h.onStatus(false);
    return Store.servers().then(function (list) {
      const s = list.find(function (x) { return x.id === id; });
      serverName = s ? s.name : '서버 ' + id;
      join(client, id);
      if (lobby) { try { lobby.track({ s: id }); } catch (e) { /* 무시 */ } }
      return true;
    });
  }

  function join(client, id) {
    server = id;
    if (!serverName) serverName = '서버 ' + id;
    if (Store.setServer) Store.setServer(id);
    channel = client.channel(channelName(id), { config: { broadcast: { self: false }, presence: { key: me }, private: PRIVATE } });
    const ch = channel;
    channel
      .on('broadcast', { event: 'st' }, function (m) { onState(m.payload); })
      .on('broadcast', { event: 'say' }, function (m) { onSay(m.payload); })
      .on('broadcast', { event: 'del' }, function (m) { onDel(m.payload); })
      // 친구와 함께 쌓기 (coop.js) — 나에게 온 것만
      .on('broadcast', { event: 'co' }, function (m) {
        const p = m.payload;
        if (!p || p.to !== me || typeof p.id !== 'string' || p.id === me || p.id.length > 40 || tooFast(p.id)) return;
        if (peers.has(p.id) && h.onCoop) h.onCoop(p);
      })
      // 누가 새로 들어오면 내 위치를 바로 알려 줘요
      .on('presence', { event: 'join' }, function (m) { if (m.key !== me) setTimeout(function () { sendState(true); }, 300); })
      .on('presence', { event: 'leave' }, function (m) { drop(m.key); })
      .subscribe(function (status) {
        if (ch !== channel) return;   // 서버를 옮겨서 나온 예전 채널 소식은 무시
        if (status === 'SUBSCRIBED') {
          joined = true;
          channel.track({ at: Date.now() });
          sendState(true);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          joined = false;
        }
        if (h.onStatus) h.onStatus(joined);
      });
    if (h.onServer) h.onServer(id, serverName);
  }

  const Live = {
    // 시작: 성공하면 true (Supabase가 없으면 false)
    start: function (handlers) {
      if (channel) return true;
      const client = window.Store && Store.realtimeClient && Store.realtimeClient();
      if (!client || !client.channel) return false;
      h = handlers || {};
      chooseServer(client).then(function (id) { join(client, id); }, function () { join(client, 1); });
      setInterval(function () { sendState(false); }, 100);
      setInterval(sweep, 3000);
      window.addEventListener('pagehide', function () {
        try { if (channel) channel.untrack(); if (lobby) lobby.untrack(); } catch (e) { /* 무시 */ }
      });
      return true;
    },

    // 말풍선 보내기 → { ok, text } 또는 { ok: false, reason }
    say: function (text) {
      const t = clean(text);
      if (!t) return { ok: false, reason: '할 말을 입력해 주세요 🙂' };
      if (!joined) return { ok: false, reason: '아직 연결 중이에요. 잠시 후 다시 보내 주세요' };
      const now = Date.now();
      if (now - lastSay < SAY_GAP_MS) return { ok: false, reason: '조금만 천천히 보내 주세요 🐢' };
      lastSay = now;
      sendState(true);
      const k = nextKey || {};
      makeKey();
      const msg = { id: me, text: t };
      if (k.mid) msg.mid = k.mid;
      channel.send({ type: 'broadcast', event: 'say', payload: msg });
      if (h.onSay) h.onSay('me', t);
      addLog(myState().n, t, true, k.mid, k.key);
      return { ok: true, text: t };
    },

    // 말풍선 기록 (오래된 것 → 최근 것)
    log: function () { return log.slice(); },
    // 내가 한 말 하나 지우기 (log()가 돌려준 항목을 그대로 넘겨요)
    //  → 'all' 지금 접속한 사람들에게도 지우라고 알림 / 'mine' 내 기록에서만 / false 못 지움
    removeLog: function (e) {
      if (!e || !e.me || !dropLog(e)) return false;
      if (h.onUnsay) h.onUnsay('me', e.text);
      if (!joined || !e.key) return 'mine';
      channel.send({ type: 'broadcast', event: 'del', payload: { id: me, key: e.key } });
      return 'all';
    },
    clearLog: function () {
      log = [];
      try { window.localStorage.removeItem(LOG_KEY); } catch (e) { /* 무시 */ }
    },

    // 다른 사람 말풍선 숨기기 (B9) — e: log()가 돌려준 다른 사람의 말. 그 사람의 지난 말도 내 기록에서 지워요
    mute: function (e) {
      if (!e || e.me) return;
      if (e.pid) muted.add(e.pid);
      muted.add(e.name);
      log.filter(function (x) { return !x.me && ((e.pid && x.pid === e.pid) || x.name === e.name); }).forEach(function (x) {
        dropLog(x);
        if (x.pid && h.onUnsay) h.onUnsay(x.pid, x.text);
      });
    },

    isOnline: function () { return joined; },
    // 지금 들어가 있는 서버 { id, name }
    server: function () { return { id: server || 1, name: serverName || '서버 ' + (server || 1) }; },
    // 다른 서버로 옮기기 → Promise<boolean>
    switchServer: switchServer,
    // 서버가 둘 이상이 된 뒤 로비에 들어가기 (서버별 인원 세기)
    ensureLobby: ensureLobby,
    // 로비에서 센 서버별 인원 (나 빼고) — 서버가 하나면 빈 객체
    serverCounts: function () { return lobby ? lobbyTally() : {}; },
    count: function () { return peers.size; },
    // 친구와 함께 쌓기 신호 보내기 (to: 받는 사람)
    sendCoop: function (to, m) {
      if (!joined) return false;
      m.id = me; m.to = to;
      channel.send({ type: 'broadcast', event: 'co', payload: m });
      return true;
    },
    nameOf: function (id) { return peers.has(id) ? peers.get(id).n : '친구'; },
    // 지금 접속해 있는 다른 사람들 { id, name, busy(돌 쌓는 중) }
    people: function () { return Array.from(peers, function (e) { return { id: e[0], name: e[1].n, busy: !!e[1].b }; }); },
    // 지금 접속해 있는 다른 사람들의 이름
    names: function () { return Array.from(peers.values(), function (v) { return v.n; }); }
  };

  window.Live = Live;
})();
