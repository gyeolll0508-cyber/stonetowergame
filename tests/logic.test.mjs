// tests/logic.test.mjs — js3d/logic.js 규칙 단위 테스트 (B7)
//  실행: node --test tests/logic.test.mjs
//  브라우저 없이 data.js(window.DATA)를 읽고, logic.js를 그대로 불러와서 검사해요.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

globalThis.window = globalThis;
vm.runInThisContext(fs.readFileSync(new URL('../js/data.js', import.meta.url), 'utf8'));
const src = fs.readFileSync(new URL('../js3d/logic.js', import.meta.url), 'utf8');
const L = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(src));
const DATA = globalThis.DATA;

// 돌탑을 세울 수 있는 자리 하나 찾기 (나무·돌탑 없이)
function someBuildable(trees) {
  for (let y = 100; y < L.H - 100; y += 37) {
    for (let x = 100; x < L.W - 100; x += 41) {
      if (!L.blocked(x, y) && L.canBuild(x, y, [], trees).ok) return { x, y };
    }
  }
  return null;
}

test('게임 좌표 ↔ 3D 좌표는 서로 되돌릴 수 있어요', () => {
  const v = L.toV3(1234, 567);
  const p = L.fromV3(v.x, v.z);
  assert.ok(Math.abs(p.x - 1234) < 1e-9 && Math.abs(p.y - 567) < 1e-9);
});

test('울타리 밖은 걸어갈 수 없어요', () => {
  assert.equal(L.blocked(-10, 500), true);
  assert.equal(L.blocked(500, L.H + 10), true);
  assert.equal(L.outside(L.BOUND.x1 + 1, L.BOUND.y1 + 1), false);
});

test('길 위에는 돌탑을 쌓을 수 없어요', () => {
  const r = DATA.ROADS[0];
  const r2 = L.canBuild((r.x1 + r.x2) / 2, (r.y1 + r.y2) / 2, [], []);
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /길 위/);
});

test('다른 돌탑과 TOWER_GAP보다 가까우면 막혀요', () => {
  const s = someBuildable([]);
  assert.ok(s, '세울 수 있는 자리가 하나는 있어야 해요');
  const near = [{ id: 'a', name: '다람쥐', x: s.x + DATA.TOWER_GAP - 1, y: s.y }];
  const r = L.canBuild(s.x, s.y, near, []);
  assert.equal(r.ok, false);
  assert.match(r.reason, /다람쥐/);
  // 자기 돌탑은 무시(다시 쌓기)
  assert.equal(L.canBuild(s.x, s.y, near, [], 'a').ok, true);
  // 간격보다 멀면 그 돌탑 때문에 막히지는 않아요
  const far = [{ id: 'b', name: '토끼', x: s.x + DATA.TOWER_GAP + 1, y: s.y }];
  assert.equal(L.canBuild(s.x, s.y, far, []).ok, true);
});

test('나무 아래는 막혀요', () => {
  const s = someBuildable([]);
  const r = L.canBuild(s.x, s.y, [], [{ x: s.x + 10, y: s.y }]);
  assert.equal(r.ok, false);
});

test('나무 배치는 매번 같고, 비워 둔 자리(TREE_FREE)에는 나무가 없어요', () => {
  const a = L.buildTrees(), b = L.buildTrees();
  assert.deepEqual(a, b);
  assert.ok(a.length > 50);
  a.forEach((t) => {
    DATA.TREE_FREE.forEach((f) => assert.ok(Math.hypot(t.x - f[0], t.y - f[1]) >= 80));
    assert.ok(Math.hypot(t.x - L.PLAZA.x, t.y - L.PLAZA.y) > L.PLAZA.r);
  });
});

test('예시 돌탑은 더 없어요 (B11)', () => {
  assert.equal(DATA.DEMO_TOWERS, undefined);
});

test('금칙어 검사 (DB has_banned_word와 같은 목록)', () => {
  assert.equal(DATA.hasBadWord('시 발'), true);   // 띄어 써도 잡아요
  assert.equal(DATA.hasBadWord('FUCK'), true);
  assert.equal(DATA.hasBadWord('전공 A+ 받게 해 주세요'), false);
});
