/* =========================================================
 * loadtest/realtime.js — 실시간 위치 공유 부하 실험 (E1 사용자 수 · E2 서버 수)
 *
 *  게임 클라이언트(js/live.js)와 같은 방식으로 Supabase Realtime에 붙어요.
 *   - 가상 사용자(VU)마다 웹소켓 1개 → 채널 1개 join → presence track
 *   - 서버 k개 중 하나로 고르게 나눠요 (서버 1 = 'campus-live', 2부터 'campus-live:2' …)
 *   - 움직이는 사람(비율 P)은 0.3초마다, 가만히 있는 사람은 5초마다 위치(st)를 보내요
 *   - 받은 st의 보낸 시각(ts)으로 지연을 재요. 모든 VU가 이 컴퓨터 한 대에서 돌아서 시계가 같아요.
 *   - 25초마다 phoenix heartbeat
 *
 *  실행 예 (테스트용 Supabase 프로젝트만! 운영 프로젝트에 돌리지 마세요)
 *   k6 run -e URL=https://<test-ref>.supabase.co -e KEY=<publishable key> \
 *          -e N=100 -e K=1 -e P=0.5 -e RAMP=60 -e HOLD=300 \
 *          --summary-export=results/E1_N100_K1_r1.json loadtest/realtime.js
 *
 *  환경 변수
 *   URL, KEY  테스트 프로젝트 주소와 publishable(anon) 키
 *   N         동시 사용자 수 (기본 50)
 *   K         서버 수 (기본 1)
 *   P         움직이는 사람 비율 0~1 (기본 0.5)
 *   RAMP      사용자를 늘리는 시간(초, 기본 60)
 *   HOLD      N명을 유지하는 시간(초, 기본 300) — 지연·처리량은 이 구간만 따로 봐요(phase:hold)
 *   MOVE_FLIP 움직임/멈춤을 다시 정하는 간격(초, 기본 10) — 사람마다 P 확률로 움직여요
 *   SEND_MS   움직일 때 보내는 간격(ms, 기본 300 = 실제 게임). E2에서 1000으로 바꿔 비교 (실험 조건일 뿐, 게임은 그대로)
 *   BEAT_MS   가만히 있을 때 신호 간격(ms, 기본 5000)
 *   REC       1이면 사용자마다 기록 한 줄(RTREC {...})을 로그에 남겨요:
 *             채널이 닫힌 시각(phx_close), 시스템 오류 문구와 시각, 1초 단위 받은 수
 * ========================================================= */
import ws from 'k6/ws';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const URL = (__ENV.URL || '').replace(/\/+$/, '');
const KEY = __ENV.KEY || '';
const N = parseInt(__ENV.N || '50', 10);
const K = Math.max(1, parseInt(__ENV.K || '1', 10));
const P = Math.max(0, Math.min(1, parseFloat(__ENV.P || '0.5')));
const RAMP = parseInt(__ENV.RAMP || '60', 10);
const HOLD = parseInt(__ENV.HOLD || '300', 10);
const MOVE_FLIP = parseInt(__ENV.MOVE_FLIP || '10', 10);

const SEND_MS = parseInt(__ENV.SEND_MS || '300', 10);    // 기본값 = js/live.js SEND_MS
const BEAT_MS = parseInt(__ENV.BEAT_MS || '5000', 10);   // 기본값 = js/live.js BEAT_MS
const HEARTBEAT_MS = 25000;

if (!URL || !KEY) throw new Error('URL과 KEY를 -e URL=... -e KEY=... 로 넣어 주세요 (테스트 프로젝트)');
if (/kwkimnlhqnmuxozqhdog/.test(URL)) throw new Error('운영 프로젝트에는 부하 실험을 하지 않아요. 테스트 프로젝트 주소를 넣어 주세요');

const WS_URL = URL.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(KEY) + '&vsn=1.0.0';

export const options = {
  scenarios: {
    live: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: RAMP + 's', target: N },
        { duration: HOLD + 's', target: N }
      ],
      gracefulRampDown: '5s',
      gracefulStop: '10s'
    }
  },
  thresholds: {
    // 목표: 유지 구간 p95 지연 200ms 이하
    'rt_latency_ms{phase:hold}': ['p(95)<200'],
    rt_join_ok: ['rate>0.99'],
    // 유지 구간만 따로 세려고 걸어 둔 threshold (항상 통과). 요약 JSON에 {phase:hold} 값이 들어가요
    'rt_msgs_recv{phase:hold}': ['count>=0'],
    'rt_msgs_sent{phase:hold}': ['count>=0']
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max']
};

const latency = new Trend('rt_latency_ms', true);
const joinMs = new Trend('rt_join_ms', true);
const joinOk = new Rate('rt_join_ok');
const sent = new Counter('rt_msgs_sent');
const recv = new Counter('rt_msgs_recv');
const errors = new Counter('rt_errors');
const chanClosed = new Counter('rt_chan_closed');        // 서버가 채널을 닫음(phx_close)
const recvAfterClose = new Counter('rt_recv_after_close'); // 채널이 닫힌 뒤에도 받은 위치 메시지

function topicOf(server) { return 'realtime:' + (server === 1 ? 'campus-live' : 'campus-live:' + server); }
function phase() {
  const t = (Date.now() - exec.scenario.startTime) / 1000;
  return t < RAMP ? 'ramp' : t < RAMP + HOLD ? 'hold' : 'end';
}

export default function () {
  const vu = exec.vu.idInTest;
  const me = 'k6-' + vu + '-' + exec.vu.iterationInScenario;
  const server = ((vu - 1) % K) + 1;   // 서버마다 고르게
  const topic = topicOf(server);
  const tags = { server: String(server) };
  let ref = 0;
  let joined = false;
  let moving = Math.random() < P;
  let x = 300 + Math.random() * 2400, y = 300 + Math.random() * 1500, hd = 0;
  let lastSent = 0;
  const joinRef = String(++ref);
  const t0 = Date.now();
  const start = exec.scenario.startTime;
  const sec = function () { return Math.floor((Date.now() - start) / 1000); };
  const rec = { vu: vu, k: server, join: null, close: null, sys: [], perr: [], sent: 0, recv: {} };
  let closed = false;

  function push(s, event, payload, jr) {
    const m = { topic: topic, event: event, payload: payload, ref: String(++ref) };
    if (jr) m.join_ref = jr;
    s.send(JSON.stringify(m));
  }

  const res = ws.connect(WS_URL, { tags: tags }, function (socket) {
    socket.on('open', function () {
      // phx_reply는 이 메시지의 ref로 돌아와요. 그래서 ref와 join_ref를 같은 값으로 보내요
      socket.send(JSON.stringify({ topic: topic, event: 'phx_join', ref: joinRef, join_ref: joinRef, payload: {
        config: { broadcast: { ack: false, self: false }, presence: { key: me, enabled: true }, postgres_changes: [], private: false }
      } }));
    });

    socket.on('message', function (raw) {
      let m;
      try { m = JSON.parse(raw); } catch (e) { return; }
      if (m.event === 'phx_reply' && m.ref === joinRef) {
        const ok = m.payload && m.payload.status === 'ok';
        joinOk.add(ok, tags);
        joinMs.add(Date.now() - t0, tags);
        if (!ok) { errors.add(1, { kind: 'join' }); socket.close(); return; }
        joined = true;
        rec.join = sec();
        push(socket, 'presence', { type: 'presence', event: 'track', payload: { at: Date.now() } }, joinRef);
        return;
      }
      if (m.event === 'broadcast' && m.payload && m.payload.event === 'st') {
        const p = m.payload.payload;
        if (p && p.ts && p.id !== me) {
          const ph = phase();
          latency.add(Date.now() - p.ts, { phase: ph, server: String(server) });
          recv.add(1, { phase: ph });
          const s1 = sec(); rec.recv[s1] = (rec.recv[s1] || 0) + 1;
          if (closed) recvAfterClose.add(1);
        }
        return;
      }
      if (m.event === 'phx_close' && m.topic === topic) {
        closed = true; rec.close = sec(); chanClosed.add(1, { phase: phase() });
        return;
      }
      if (m.event === 'system' && m.payload && m.payload.status === 'error') rec.sys.push([sec(), String(m.payload.message || '').slice(0, 80)]);
      if (m.event === 'phx_error') rec.perr.push(sec());
      // 채널 오류, 또는 할당량 초과 같은 시스템 오류 (예: 초당 메시지 수 제한)
      if (m.event === 'phx_error' || (m.event === 'system' && m.payload && m.payload.status === 'error')) {
        errors.add(1, { kind: m.event });
        if (__ENV.LOG_ERRORS) console.warn('rt error ' + m.event + ' ' + JSON.stringify(m.payload).slice(0, 200));
      }
    });

    socket.on('error', function (e) {
      errors.add(1, { kind: 'socket' });
      if (__ENV.LOG_ERRORS) console.warn('socket error ' + (e && e.error ? e.error() : e));
    });
    socket.on('close', function () {
      if (__ENV.LOG_ERRORS && phase() !== 'end') console.warn('socket closed early in ' + phase());
    });

    // 위치 보내기: js/live.js의 sendState와 같은 규칙 (100ms마다 확인)
    socket.setInterval(function () {
      if (!joined) return;
      const now = Date.now();
      if (moving) { hd += (Math.random() - 0.5) * 0.4; x += Math.cos(hd) * 12; y += Math.sin(hd) * 12; }
      if (!(moving && now - lastSent >= SEND_MS) && now - lastSent < BEAT_MS) return;
      lastSent = now;
      push(socket, 'broadcast', {
        type: 'broadcast', event: 'st',
        payload: { id: me, n: 'k6', c: '#c76b4f', x: Math.round(x), y: Math.round(y), h: Math.round(hd * 100) / 100, m: moving, ts: now }
      }, joinRef);
      sent.add(1, { phase: phase() });
      rec.sent++;
    }, 100);

    socket.setInterval(function () { moving = Math.random() < P; }, MOVE_FLIP * 1000);

    socket.setInterval(function () {
      socket.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++ref) }));
    }, HEARTBEAT_MS);

    // 유지 구간이 끝나는 순간 사용자 기록을 남겨요 (늦게 들어온 VU도 k6가 끊기 전에 남도록)
    if (__ENV.REC) socket.setTimeout(function () { rec.ws = 'open'; console.log('RTREC ' + JSON.stringify(rec)); },
      Math.max(0, start + (RAMP + HOLD) * 1000 - 300 - Date.now()));

    // 실험이 끝날 때까지 연결 유지 (k6가 끝에서 닫아요)
    socket.setTimeout(function () { socket.close(); }, (RAMP + HOLD + 5) * 1000);
  });

  check(res, { 'ws 101': function (r) { return r && r.status === 101; } });
  sleep(5);   // 일찍 끊겼을 때 바로 다시 붙는 폭주를 막아요 (정상 실행은 끝에서 끊겨서 영향 없음)
}
