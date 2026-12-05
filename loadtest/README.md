# 부하 실험 (B8)

출시 전 부하 실험(E1 사용자 수, E2 서버 수, E3 변경분 동기화)에 쓰는 스크립트예요. **테스트용 Supabase 프로젝트(B7)에서만** 돌려요.
운영 프로젝트 주소를 넣으면 스크립트가 바로 멈춰요.

| 파일 | 하는 일 |
|---|---|
| `realtime.js` | k6. 실시간 위치 공유 부하 (E1 사용자 수, E2 서버 수) |
| `http_sync.js` | k6. 돌탑 목록 받기: 전체 vs 변경분 (E3) |
| `seed.mjs` | Node 18+. 실험용 돌탑 T개 넣기 / 지우기 |
| `summarize.py` | k6 결과 JSON 여러 개를 CSV 한 장으로 |

## 준비

1. 테스트 프로젝트를 만들고 SQL Editor에서 순서대로 실행해요.
   - `supabase/migrations/20261202000001_baseline.sql`
   - `supabase/migrations/20261202000002_release.sql`
2. Authentication → Sign In / Providers에서 **Anonymous sign-ins**를 켜요. `http_sync.js`의 쓰기 사용자가 써요.
3. Settings → API → **Max rows**를 5000 이상으로 올려요. 기본 1000이면 E3의 전체 조회가 1000개에서 잘려요.
   `http_sync.js`에 `-e T=$T`를 주면 잘렸는지 `full rows` check로 알려 줘요.
4. Authentication → Rate Limits에서 익명 로그인 한도를 넉넉히 올려요(E3 전체 반복에 약 120회 가입).
5. 서버를 여러 개로 실험하려면(E2) `servers` 표에 행을 넣어요. `seed.mjs`에 `SERVERS=4`를 주면 대신 넣어 줘요.
6. [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/)를 설치해요. Windows에서는 `winget install k6`.

키는 셸 환경 변수로만 넘기고, 파일에 저장하거나 커밋하지 않아요.

```bash
export URL=https://<test-ref>.supabase.co
export KEY=<publishable 키>                  # 실시간·조회용
export SUPABASE_URL=$URL
export SUPABASE_SERVICE_KEY=<secret 키>       # seed.mjs만 사용
mkdir -p results
```

## 실험

모든 조건은 **3번씩** 돌려요(`_r1`, `_r2`, `_r3`). 한 번은 1분 동안 사용자를 늘리고(RAMP) 5분 동안 유지해요(HOLD).
지연은 유지 구간만 따로 모아요(`rt_latency_ms{phase:hold}`). 기준은 p95 200ms예요.

### E1 · 사용자 수 (서버 1개)

```bash
for N in 5 10 20 40 80; do for r in 1 2 3; do
  k6 run -e URL=$URL -e KEY=$KEY -e N=$N -e K=1 -e P=0.5 \
    --summary-export=results/E1_N${N}_K1_r${r}.json loadtest/realtime.js
done; done
```

### E2 · 서버 수 × 전송 주기 (40명 고정)

전송 주기 1초(`SEND_MS=1000`)는 실험에서만 쓰는 조건이에요. 실제 게임은 0.3초 그대로예요.

```bash
for S in 300 1000; do for K in 1 2 4; do for r in 1 2 3; do
  k6 run -e URL=$URL -e KEY=$KEY -e N=40 -e K=$K -e P=0.5 -e SEND_MS=$S \
    --summary-export=results/E2_N40_K${K}_S${S}_r${r}.json loadtest/realtime.js
done; done; done
```

### E3 · 돌탑 수 × 조회 방식

```bash
for T in 500 1000 2000 5000; do
  node loadtest/seed.mjs --towers $T
  sleep 60   # 방금 넣은 행이 변경분 조회 범위(40초)를 벗어나게
  for MODE in full delta; do for r in 1 2 3; do
    k6 run -e URL=$URL -e KEY=$KEY -e MODE=$MODE -e N=200 -e WRITERS=5 -e LIMIT=$T -e T=$T \
      --summary-export=results/E3_T${T}_${MODE}_r${r}.json loadtest/http_sync.js
  done; done
done
node loadtest/seed.mjs --clean
```

`LIMIT=$T`를 주는 건 전체 조회가 T개를 다 받게 하려는 거예요. 게임 클라이언트는 지금 2000개까지만 받아요.

### 결과 모으기

```bash
HOLD=300 python loadtest/summarize.py results/*.json > results/summary.csv   # HOLD는 realtime.js에 준 값과 같게
```

## 확인할 점

- **할당량.** Supabase Realtime은 요금제마다 동시 연결 수와 초당 메시지 수 한도가 있어요.
  `realtime.js`는 한도에 걸린 오류를 `rt_errors`로 세요. 실험 전에 요금제 한도를 확인하고,
  한도에 걸린 조건은 결과 표에 따로 표시해요.
- **부하 발생기 성능.** 서버 1개에 400명이면 이론상 초당 수십만 건을 받아야 해요(받는 메시지 ≈ 보내는 수 × (N−1)).
  k6를 돌리는 컴퓨터의 CPU가 먼저 찰 수 있으니 CPU 사용률을 함께 기록하고, 100%에 닿은 조건은 따로 표시해요.
- **시계.** 지연은 보낸 VU와 받은 VU가 같은 컴퓨터에 있어서 같은 시계로 재요.
  k6를 여러 대로 나눠 돌리면 이 방법은 쓸 수 없어요.
- **익명 로그인 제한.** `http_sync.js`의 쓰기 사용자는 실행할 때마다 익명 로그인을 해요.
  대시보드의 IP당 익명 로그인 제한(기본 시간당 30회)을 넘지 않게 `WRITERS`를 작게 둬요.
- **요약 JSON의 태그 지표.** k6 요약에는 threshold가 걸린 태그 지표만 따로 들어가요.
  `summarize.py`가 읽는 `{phase:hold}`, `{name:towers}`는 스크립트에 threshold로 걸어 뒀어요.
  초당 송수신 건수(`recv_per_s`, `sent_per_s`)는 유지 구간 건수를 `HOLD`로 나눈 값이에요.
- **응답 크기.** `sync_resp_bytes`는 압축을 푼 응답 본문의 글자 수예요. 네트워크로 오간 바이트가 아니에요.
- **쓰기 실패.** 결과에서 `writes`가 0인 실행은 익명 가입 한도에 걸린 것이니 버리고 다시 돌려요.

## 게임 화면에서 직접 비교하기

- 주소에 `?sync=full`을 붙이면 예전처럼 매번 전체 목록을 받아요. 붙이지 않으면 변경분만 받아요.
- `?server=2`처럼 서버를 고정할 수 있어요.
- `?admin` → 📊 통계 탭 아래에 이 브라우저의 목록 받기 횟수, 받은 행 수와 바이트, 걸린 시간이 나와요.
  관리자 계정이 아니어도 이 줄은 보여요.
