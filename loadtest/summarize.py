"""loadtest/summarize.py — k6 --summary-export 결과(JSON)를 표(CSV)로 모아요.

    python loadtest/summarize.py results/*.json > results/summary.csv

파일 이름에 실험 조건을 넣어 두면 그대로 칸으로 나눠요.
  E1_N100_K1_r1.json   → exp=E1, N=100, K=1, run=1
  E3_T2000_delta_r2.json → exp=E3, T=2000, mode=delta, run=2

값이 없는 칸은 비워 둬요. 측정하지 않은 숫자는 만들지 않아요.
"""
import csv
import json
import os
import re
import sys

COLS = [
    'file', 'exp', 'N', 'K', 'S', 'T', 'mode', 'run',
    # 실시간 (realtime.js)
    'lat_p50', 'lat_p95', 'lat_p99', 'lat_max', 'recv_per_s', 'sent_per_s', 'join_ok', 'join_p95', 'errors',
    # 목록 받기 (http_sync.js)
    'poll_p50', 'poll_p95', 'bytes_avg', 'rows_avg', 'towers_p95', 'req_failed', 'writes',
]


def metric(m, name):
    """k6 요약의 metric 이름은 태그가 붙으면 'name{tag:val}' 형태예요."""
    d = m.get(name) or {}
    return d.get('values', d)   # 새 요약 형식이면 값이 values 아래에 있어요


def get(d, *keys):
    for k in keys:
        if k in d:
            return d[k]
    return ''


HOLD = float(os.environ.get('HOLD', 300))   # realtime.js에 준 HOLD와 같게


def per_s(d):
    c = d.get('count')
    return '' if c is None else round(c / HOLD, 2)


def parse_name(path):
    base = os.path.splitext(os.path.basename(path))[0]
    row = {'file': base}
    parts = base.split('_')
    if parts:
        row['exp'] = parts[0]
    for p in parts[1:]:
        m = re.fullmatch(r'([NKST])(\d+)', p)
        if m:
            row[m.group(1)] = m.group(2)
        elif re.fullmatch(r'r(\d+)', p):
            row['run'] = p[1:]
        elif p in ('full', 'delta'):
            row['mode'] = p
    return row


def summarize(path):
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    m = data.get('metrics', {})
    row = parse_name(path)
    lat = metric(m, 'rt_latency_ms{phase:hold}') or metric(m, 'rt_latency_ms')
    row.update({
        'lat_p50': get(lat, 'med'), 'lat_p95': get(lat, 'p(95)'), 'lat_p99': get(lat, 'p(99)'), 'lat_max': get(lat, 'max'),
        # 유지 구간(HOLD초)만의 초당 건수. Counter의 rate는 램프·종료까지 나눈 값이라 쓰지 않아요
        'recv_per_s': per_s(metric(m, 'rt_msgs_recv{phase:hold}')),
        'sent_per_s': per_s(metric(m, 'rt_msgs_sent{phase:hold}')),
        'join_ok': get(metric(m, 'rt_join_ok'), 'value', 'rate'),
        'join_p95': get(metric(m, 'rt_join_ms'), 'p(95)'),
        'errors': get(metric(m, 'rt_errors'), 'count'),
        'poll_p50': get(metric(m, 'sync_poll_ms'), 'med'),
        'poll_p95': get(metric(m, 'sync_poll_ms'), 'p(95)'),
        'bytes_avg': get(metric(m, 'sync_resp_bytes'), 'avg'),
        'rows_avg': get(metric(m, 'sync_resp_rows'), 'avg'),
        'towers_p95': get(metric(m, 'http_req_duration{name:towers}'), 'p(95)'),
        'req_failed': get(metric(m, 'http_req_failed{scenario:poll}') or metric(m, 'http_req_failed'), 'value', 'rate'),
        'writes': get(metric(m, 'sync_writes'), 'count'),
    })
    return row


def main(paths):
    w = csv.DictWriter(sys.stdout, fieldnames=COLS, extrasaction='ignore')
    w.writeheader()
    for p in sorted(paths):
        w.writerow(summarize(p))


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1:])
