/* =========================================================
 * js3d/campus3d.js — 3D 캠퍼스 화면 (Three.js)
 *  2D 버전(js/campus.js)과 "똑같은 공개 API"를 가진 window.Campus를 만들어요.
 *  그래서 main.js·store.js·stack.js(돌 쌓기)는 고치지 않고 그대로 동작해요.
 *
 *  조작
 *   - 탭/클릭: 그곳으로 걷기 · 끌기(마우스·한 손가락): 시점 회전
 *   - WASD/방향키: 이동(카메라 기준) · Q/E: 좌우 360° 회전 · R/F: 위아래 기울이기
 *   - ⟲⟳▲▼ 버튼: 한 번 누르면 조금, 꾹 누르면 계속 돌아가요
 *   - 두 손가락: 시점 회전·확대
 *   - 휠 / ＋－ 버튼: 확대·축소
 *   - M / 미니맵 누르기: 전체 지도 (mapui.js)
 * ========================================================= */
import * as THREE from 'three';
import * as L from './logic.js?v=2026120301';
import { buildWorld } from './world.js?v=2026120301';
import { makeTower, makeCharacter, makeBuildSite } from './actors.js?v=2026120301';
import * as MapUI from './mapui.js?v=2026120301';
import * as Admin from './admin.js?v=2026120601';
const DATA = window.DATA;
const Store = window.Store;

const SPEED = 140;          // 플레이어 속도(px/초) = 14m/s (게임용으로 빠르게)
const NPC_SPEED = 55;
const DIST_MIN = 9, DIST_MAX = 120;
const PITCH_MIN = 0.1, PITCH_MAX = 1.5;   // 거의 땅높이 ~ 거의 바로 위에서
const YAW_RATE = 1.8, PITCH_RATE = 0.9;     // 키·버튼을 누르고 있을 때 초당 회전량
const camHold = { yaw: 0, pitch: 0 };       // 시점 버튼을 꾹 누르는 중인 방향

let renderer = null, scene, camera, world, canvas, labelLayer;
let opts = {};
let running = false, rafId = 0, lastT = 0, time = 0, firstFrame = true;
let trees = [];
let mobile = false;

// 처음 들어오면 정문 바로 안쪽, 길 한가운데에서 시작해요 (정문을 옮기면 같이 따라가요)
const ENTRY = (function () {
  const g = DATA.PLACES.find(function (p) { return p.type === 'gate'; });
  const e = g && { x: g.x + g.w / 2, y: g.y - 90 };
  return e && !L.blocked(e.x, e.y) ? e : DATA.START;
})();
const cam = { yaw: 0, yawT: 0, pitch: 0.714, dist: 36, x: 0, z: 0, free: false, fx: 0, fy: 0 };
const player = { x: ENTRY.x, y: ENTRY.y, tx: null, ty: null, name: '나', color: DATA.COLORS[0], walk: 0, moving: false, heading: Math.PI };
const npcs = [];
const peers = new Map();    // 실시간으로 함께 접속한 사람: id → 캐릭터
const BUBBLE_SEC = 5;
const keys = {};
const towers = new Map();   // id → { data, sig, obj, label }
let towerList = [];
let highlightId = null;
let lastLoc = '';
let buildRing = null, tapMark = null, buildCheckT = 0, lastBuildable;
let admin = null;           // 관리자 모드 (admin.js) — ?admin 으로 열었을 때만 버튼이 보여요
const ADMIN_DIST_MAX = 220; // 관리자 모드에서는 더 멀리서 내려다볼 수 있어요
let placeLabels = [];

function adminOn() { return !!(admin && admin.active()); }

const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), ndc = new THREE.Vector2();

/* ---------------- 이름표(HTML) ---------------- */

const labels = [];
function addLabel(cls, text, getPos) {
  const el = document.createElement('div');
  el.className = 'lb3 ' + cls;
  el.textContent = text;
  labelLayer.appendChild(el);
  const lb = { el: el, getPos: getPos, maxDist: cls === 'place' ? 200 : 75, shown: true };
  labels.push(lb);
  return lb;
}
function removeLabel(lb) {
  const i = labels.indexOf(lb);
  if (i >= 0) labels.splice(i, 1);
  lb.el.remove();
}
// 돌탑 이름표 정리 (B6): 위쪽 HUD에 가리는 이름표는 숨기고, 가까운 몇 개만, 겹치면 가까운 것 하나만 보여 줘요
//  내 돌탑·고른 돌탑 이름표는 늘 보여요
const TOWER_LABELS_MOBILE = 6, TOWER_LABELS_PC = 14;
let hudBottom = 0;
function measureHud() {
  const hud = document.querySelector('.hud');
  hudBottom = hud && !document.body.classList.contains('ui-folded') ? hud.getBoundingClientRect().bottom : 0;
}
function showLabel(lb, vis, x, y, d) {
  if (vis !== lb.shown) { lb.el.style.display = vis ? '' : 'none'; lb.shown = vis; }
  if (!vis) return;
  lb.el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) translate(-50%,-100%)';
  lb.el.style.zIndex = String(1000 - Math.round(d));
  if (!lb.w) { lb.w = lb.el.offsetWidth; lb.h = lb.el.offsetHeight; }
}
function updateLabels() {
  const w = window.innerWidth, h = window.innerHeight;
  const cands = [];
  labels.forEach(function (lb) {
    lb.getPos(tmpV);
    const d = tmpV.distanceTo(camera.position);
    tmpV.project(camera);
    const vis = !lb.off && tmpV.z < 1 && tmpV.z > -1 && Math.abs(tmpV.x) < 1.1 && Math.abs(tmpV.y) < 1.1 && d < lb.maxDist * (cam.dist / 36 + 0.4);
    const x = (tmpV.x + 1) / 2 * w, y = (1 - tmpV.y) / 2 * h;
    if (vis && lb.towerId) { lb.sx = x; lb.sy = y; lb.d = d; cands.push(lb); return; }
    showLabel(lb, vis, x, y, d);
  });
  if (!cands.length) return;
  cands.forEach(function (lb) { lb.pri = lb.mine ? 2 : (lb.towerId === highlightId ? 1 : 0); });
  cands.sort(function (a, b) { return b.pri - a.pri || a.d - b.d; });
  const max = mobile ? TOWER_LABELS_MOBILE : TOWER_LABELS_PC;
  const boxes = [];
  let n = 0;
  cands.forEach(function (lb) {
    const bw = lb.w || 90, bh = lb.h || 24;
    const box = [lb.sx - bw / 2, lb.sy - bh, lb.sx + bw / 2, lb.sy];
    let ok = true;
    if (!lb.pri) {
      ok = n < max && box[1] > hudBottom &&
        !boxes.some(function (o) { return box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]; });
    }
    if (ok) { boxes.push(box); n++; }
    showLabel(lb, ok, lb.sx, lb.sy, lb.d);
  });
}

/* ---------------- 이동 ---------------- */

function moveChar(c, dx, dy) {
  const nx = c.x + dx, ny = c.y + dy;
  if (c === player && L.outside(nx, ny)) MapUI.edgeWarn(); // 캠퍼스 끝에 막힘 → 안내
  if (!L.blocked(nx, ny)) { c.x = nx; c.y = ny; return true; }
  if (dx && !L.blocked(nx, c.y)) { c.x = nx; return true; }
  if (dy && !L.blocked(c.x, ny)) { c.y = ny; return true; }
  return false;
}

function face(c, dx, dy) {
  if (Math.abs(dx) + Math.abs(dy) > 0.01) {
    const target = Math.atan2(dx, dy);
    let diff = target - c.heading;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    c.heading += diff * 0.25;
  }
}

function stepChar(c, dt, speed) {
  if (c.tx == null) { c.moving = false; return; }
  const dx = c.tx - c.x, dy = c.ty - c.y;
  const d = Math.hypot(dx, dy);
  if (d < 4) { c.tx = c.ty = null; c.moving = false; return; }
  const s = Math.min(d, speed * dt);
  const ok = moveChar(c, dx / d * s, dy / d * s);
  face(c, dx, dy);
  c.moving = ok;
  if (ok) c.walk += dt;
  else { c.stuck = (c.stuck || 0) + dt; if (c.stuck > 0.3) { c.tx = c.ty = null; c.stuck = 0; } }
}

const npcRand = L.seeded(99);
// NPC 4명은 실제 접속자가 적을 때만 보여요 (B11, 팀이 정할 것 7번 추천안)
//  같은 서버에 나 말고 NPC_HIDE_AT명 이상 접속해 있으면 숨겨요. 늘 보이게 하려면 Infinity, 완전히 빼려면 0
const NPC_HIDE_AT = 3;
let npcShown = true;
function updateNpcs(dt) {
  const show = peers.size < NPC_HIDE_AT;
  if (show !== npcShown) {
    npcShown = show;
    npcs.forEach(function (n) { n.mesh.root.visible = show; if (n.label) n.label.off = !show; });
  }
  if (!show) return;
  npcs.forEach(function (n) {
    if (n.tx == null) {
      n.wait -= dt;
      if (n.wait <= 0) {
        const p = L.randomWalkable(npcRand);
        n.tx = n.x + (p.x - n.x) * 0.35;
        n.ty = n.y + (p.y - n.y) * 0.35;
        n.wait = 1.5 + npcRand() * 4;
      }
    }
    stepChar(n, dt, NPC_SPEED);
    placeChar(n);
  });
}

// 다른 접속자: 받은 위치로 부드럽게 따라가요
function updatePeers(dt) {
  const k = Math.min(1, dt * 7);
  peers.forEach(function (c) {
    const dx = c.tx - c.x, dy = c.ty - c.y;
    const d = Math.hypot(dx, dy);
    if (d > 400) { c.x = c.tx; c.y = c.ty; }
    else { c.x += dx * k; c.y += dy * k; }
    let diff = c.th - c.heading;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    c.heading += diff * k;
    c.moving = c.remoteMoving || d > 3;
    if (c.moving) c.walk += dt;
    placeChar(c);
    updateSite(c, dt);
    updateBubble(c);
  });
}

// 돌 쌓는 중인 사람: 캐릭터 앞에 쌓고 있는 돌탑을 보여 줘요
function isBuilding(c) { return c.build >= 0 && !c.moving; }
// 친구를 돕는 중이면 돌탑은 주인 앞에 하나만 보여 줘요
function ownSite(c) { return isBuilding(c) && !(c.helping && peers.has(c.helping)); }
function updateSite(c, dt) {
  if (ownSite(c) && !c.site) {
    c.site = makeBuildSite(c.id);
    const p = L.toV3(c.x, c.y);
    c.site.group.position.set(p.x + Math.sin(c.th) * 1.05, 0, p.z + Math.cos(c.th) * 1.05);
    c.site.group.rotation.y = c.th;
    scene.add(c.site.group);
  }
  if (!c.site) return;
  if (ownSite(c)) c.site.set(c.build);
  else c.site.close();
  c.site.update(dt);
  if (c.site.done()) clearSite(c);
}
function clearSite(c) {
  if (c.site) { scene.remove(c.site.group); c.site = null; }
}

// 머리 위 말풍선 (BUBBLE_SEC초 뒤에 사라짐)
function showBubble(c, text) {
  clearBubble(c);
  c.bubble = addLabel('bubble', text, function (v) {
    const p = L.toV3(c.x, c.y); v.set(p.x, 2.2, p.z);
  });
  c.bubble.maxDist = 110;
  c.bubbleUntil = time + BUBBLE_SEC;
}
function clearBubble(c) {
  if (c.bubble) { removeLabel(c.bubble); c.bubble = null; }
}
function updateBubble(c) {
  if (c.bubble && time > c.bubbleUntil) clearBubble(c);
}

function placeChar(c) {
  const p = L.toV3(c.x, c.y);
  c.mesh.root.position.set(p.x, 0, p.z);
  c.mesh.root.rotation.y = c.heading;
  c.mesh.animate(c.walk, c.moving, isBuilding(c) ? time + c.buildShift : null);
}

/* ---------------- 매 프레임 ---------------- */

function update(dt) {
  time += dt;

  // 키보드: 카메라가 보는 방향 기준으로 이동
  let f = 0, r = 0;
  if (keys.ArrowUp || keys.KeyW) f += 1;
  if (keys.ArrowDown || keys.KeyS) f -= 1;
  if (keys.ArrowRight || keys.KeyD) r += 1;
  if (keys.ArrowLeft || keys.KeyA) r -= 1;
  let yawIn = camHold.yaw, pitchIn = camHold.pitch;
  if (keys.KeyQ) yawIn += 1;
  if (keys.KeyE) yawIn -= 1;
  if (keys.KeyR) pitchIn += 1;
  if (keys.KeyF) pitchIn -= 1;
  if (yawIn) cam.yawT += yawIn * YAW_RATE * dt;
  if (pitchIn) setPitch(cam.pitch + pitchIn * PITCH_RATE * dt);
  if (adminOn()) {
    // 관리자 모드: 캐릭터는 가만히, WASD는 지도(카메라)를 움직여요
    player.moving = false;
    if (f || r) {
      const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw), sp = cam.dist * 14 * dt;
      cam.fx = Math.max(0, Math.min(L.W, cam.fx + (-f * sy + r * cy) * sp));
      cam.fy = Math.max(0, Math.min(L.H, cam.fy + (-f * cy - r * sy) * sp));
    }
  } else if (f || r) {
    const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
    let dx = -f * sy + r * cy, dy = -f * cy - r * sy;
    const l = Math.hypot(dx, dy);
    dx /= l; dy /= l;
    player.tx = player.ty = null;
    const ok = moveChar(player, dx * SPEED * dt, dy * SPEED * dt);
    player.moving = ok;
    if (ok) player.walk += dt;
    face(player, dx, dy);
  } else {
    stepChar(player, dt, SPEED);
  }
  if (player.moving) cam.free = false;
  placeChar(player);
  updateNpcs(dt);
  updatePeers(dt);
  updateBubble(player);

  // 카메라
  cam.yaw += (cam.yawT - cam.yaw) * (1 - Math.pow(0.001, dt));
  const target = L.toV3(cam.free ? cam.fx : player.x, cam.free ? cam.fy : player.y);
  const k = adminOn() ? 1 : 1 - Math.pow(0.003, dt);   // 관리자 모드: 끄는 대로 바로 따라와요
  cam.x += (target.x - cam.x) * k;
  cam.z += (target.z - cam.z) * k;
  if (firstFrame) { cam.x = target.x; cam.z = target.z; cam.yaw = cam.yawT; }
  const hd = cam.dist * Math.cos(cam.pitch);
  camera.position.set(cam.x + Math.sin(cam.yaw) * hd, 1.2 + cam.dist * Math.sin(cam.pitch), cam.z + Math.cos(cam.yaw) * hd);
  camera.lookAt(cam.x, 1.2, cam.z);

  // 플레이어를 가리는 건물은 반투명하게
  fadeOccluders(dt);

  // 돌탑들
  towers.forEach(function (tw, id) { tw.obj.update(time, id === highlightId); });

  // 돌탑 가능 여부 링 (아직 내 돌탑이 없을 때만)
  buildCheckT -= dt;
  if (buildCheckT <= 0) {
    buildCheckT = 0.2;
    const show = !!Store.getProfile() && !Store.myTower() && !adminOn();
    buildRing.visible = show;
    let ok = null;
    if (show) {
      ok = Campus.canBuildHere().ok;
      buildRing.material.color.set(ok ? 0x4fd17a : 0xff7a6b);
    }
    // ‘여기에 돌탑 쌓기’ 버튼을 미리 흐리게 (B6) — 바뀔 때만 알려요
    if (ok !== lastBuildable) { lastBuildable = ok; if (opts.onBuildable) opts.onBuildable(ok); }
  }
  if (buildRing.visible) {
    const p = L.toV3(player.x, player.y);
    buildRing.position.set(p.x, 0.08, p.z);
    buildRing.material.opacity = 0.55 + Math.sin(time * 4) * 0.2;
  }
  if (tapMark.userData.life > 0) {
    tapMark.userData.life -= dt * 1.4;
    tapMark.visible = tapMark.userData.life > 0;
    const s = 0.6 + (1 - tapMark.userData.life) * 0.8;
    tapMark.scale.set(s, 1, s);
    tapMark.material.opacity = Math.max(0, tapMark.userData.life);
  }

  world.update(time, camera, { x: cam.x, z: cam.z }, cam.dist * 1.3);

  const loc = L.locationName(player.x, player.y);
  if (loc !== lastLoc) { lastLoc = loc; if (opts.onLocation) opts.onLocation(loc); }
}

function fadeOccluders(dt) {
  const head = L.toV3(player.x, player.y);
  tmpV.set(head.x, 1.4, head.z);
  tmpV2.copy(tmpV).sub(camera.position);
  const len = tmpV2.length();
  raycaster.set(camera.position, tmpV2.normalize());
  raycaster.far = len;
  const hits = raycaster.intersectObjects(world.buildings.map(function (b) { return b.mesh; }), false);
  raycaster.far = Infinity;
  world.buildings.forEach(function (b) {
    const target = hits.some(function (h) { return h.object === b.mesh; }) ? 0.28 : 1;
    if (Math.abs(b.opacity - target) < 0.001) return;
    b.opacity += (target - b.opacity) * Math.min(1, dt * 8);
    if (Math.abs(b.opacity - target) < 0.01) b.opacity = target;
    const faded = b.opacity < 0.999;
    b.mats.forEach(function (m) {
      m.transparent = faded || !!m.userData.wasTransparent;
      m.opacity = b.opacity;
      m.depthWrite = !faded;
    });
  });
}

function loop(t) {
  if (!running) return;
  const dt = Math.min(0.05, (t - lastT) / 1000 || 0);
  lastT = t;
  update(dt);
  renderer.render(scene, camera);
  updateLabels();
  MapUI.frame();
  if (firstFrame) {
    firstFrame = false;
    document.body.classList.add('ready3d');
  }
  rafId = requestAnimationFrame(loop);
}

/* ---------------- 입력 ---------------- */

function setRay(clientX, clientY) {
  ndc.set(clientX / window.innerWidth * 2 - 1, -(clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
}

function groundAt(clientX, clientY) {
  setRay(clientX, clientY);
  if (!raycaster.ray.intersectPlane(groundPlane, tmpV)) return null;
  return L.fromV3(tmpV.x, tmpV.z);
}

function towerAtScreen(clientX, clientY) {
  setRay(clientX, clientY);
  const hits = raycaster.intersectObjects(Array.from(towers.values()).map(function (t) { return t.obj.hit; }), false);
  return hits.length ? hits[0].object.userData.towerId : null;
}

function setPitch(v) {
  cam.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, v));
}

// 시점 버튼: 짧게 누르면 한 칸, 꾹 누르면(0.25초 이상) 계속 돌아가요
function bindCamButton(el, axis, dir) {
  if (!el) return;
  let downAt = 0, timer = 0;
  function stop(e) {
    if (!downAt) return;
    clearTimeout(timer);
    if (camHold[axis] === 0 && e.type === 'pointerup') {
      if (axis === 'yaw') cam.yawT += dir * Math.PI / 6;   // 30°
      else setPitch(cam.pitch + dir * 0.18);
    }
    camHold[axis] = 0;
    downAt = 0;
  }
  el.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* 무시 */ }
    downAt = performance.now();
    timer = setTimeout(function () { camHold[axis] = dir; }, 250);
  });
  el.addEventListener('pointerup', stop);
  el.addEventListener('pointercancel', stop);
  el.addEventListener('lostpointercapture', stop);
  el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
}

function setTarget(p) {
  const b = L.BOUND;
  if (L.outside(p.x, p.y)) MapUI.edgeWarn(); // 울타리 밖을 눌렀어요
  player.tx = Math.max(b.x1 + 6, Math.min(b.x2 - 6, p.x));
  player.ty = Math.max(b.y1 + 6, Math.min(b.y2 - 6, p.y));
  player.stuck = 0;
}

const pointers = new Map();
let gesture = null;

function pinchInfo() {
  const ps = Array.from(pointers.values());
  return { d: Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), mx: (ps[0].x + ps[1].x) / 2, my: (ps[0].y + ps[1].y) / 2 };
}

function onDown(e) {
  if (!running) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 무시 */ }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    const rotate = e.button === 2 || e.button === 1 || e.shiftKey;
    gesture = { type: rotate ? 'rotate' : 'tap', id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY };
    // 관리자 모드: 왼쪽 버튼(한 손가락)은 건물 옮기기 / 지도 끌기
    if (!rotate && adminOn()) { gesture.type = 'admin'; admin.down(e); }
  } else if (pointers.size === 2) {
    if (gesture && gesture.type === 'admin') admin.up(e, true);
    player.tx = player.ty = null;
    const pi = pinchInfo();
    gesture = { type: 'pinch', d: pi.d, mx: pi.mx, my: pi.my };
  }
}

function onMove(e) {
  const p = pointers.get(e.pointerId);
  if (!p || !gesture) return;
  p.x = e.clientX; p.y = e.clientY;
  if (gesture.type === 'admin') { if (e.pointerId === gesture.id) admin.move(e); return; }
  // 한 손가락·왼쪽 버튼으로 끌면 시점을 돌려요 (탭은 그대로 걷기)
  if (gesture.type === 'tap' && Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy) > 10) {
    gesture.type = 'rotate';
    gesture.lx = e.clientX; gesture.ly = e.clientY;
  }
  // 끌기는 게임처럼 "끌어당긴 쪽으로 바라보기" — 왼쪽으로 끌면 Q를 누른 것처럼, 오른쪽으로 끌면 E처럼 돌아요 (B6)
  if (gesture.type === 'rotate' && e.pointerId === gesture.id) {
    cam.yawT -= (e.clientX - gesture.lx) * 0.006;
    cam.yaw = cam.yawT;
    setPitch(cam.pitch + (e.clientY - gesture.ly) * 0.004);
    gesture.lx = e.clientX; gesture.ly = e.clientY;
  } else if (gesture.type === 'pinch' && pointers.size >= 2) {
    const pi = pinchInfo();
    if (pi.d > 10) Campus.zoomBy(pi.d / gesture.d);
    cam.yawT -= (pi.mx - gesture.mx) * 0.006;
    cam.yaw = cam.yawT;
    setPitch(cam.pitch + (pi.my - gesture.my) * 0.004);
    gesture.d = pi.d; gesture.mx = pi.mx; gesture.my = pi.my;
  }
}

function onUp(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (!gesture) return;
  if (gesture.type === 'admin' && e.pointerId === gesture.id) {
    admin.up(e, false);
  } else if (gesture.type === 'tap' && e.pointerId === gesture.id) {
    const id = towerAtScreen(e.clientX, e.clientY);
    if (id) {
      if (opts.onTowerTap) opts.onTowerTap(id);
    } else {
      const g = groundAt(e.clientX, e.clientY);
      if (g) {
        setTarget(g);
        const p = L.toV3(player.tx, player.ty);
        tapMark.position.set(p.x, 0.09, p.z);
        tapMark.userData.life = 1;
        tapMark.visible = true;
      }
    }
  } else if (gesture.type === 'drag' && e.pointerId === gesture.id) {
    player.tx = player.ty = null;
  }
  if (pointers.size === 0) gesture = null;
  else if (gesture.type === 'pinch') gesture = { type: 'none' };
}

function isTyping(e) {
  const tg = e.target;
  return tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.isContentEditable);
}

const MOVE_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF'];
function onKey(e, down) {
  if (!running || isTyping(e)) return;
  if (MOVE_KEYS.indexOf(e.code) >= 0) {
    if (opts.blockKeys && opts.blockKeys()) { keys[e.code] = false; return; }
    keys[e.code] = down;
    if (e.code.indexOf('Arrow') === 0) e.preventDefault();
  }
}

function resize() {
  if (!renderer) return;
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.fov = w < h ? 58 : 45;   // 세로 화면은 시야를 넓게
  camera.updateProjectionMatrix();
  measureHud();
}

/* ---------------- 건물 이름표 (관리자 모드에서 바뀌면 다시 만들어요) ---------------- */

function syncPlaceLabels() {
  placeLabels.forEach(removeLabel);
  placeLabels = world.buildings.map(function (b) {
    return addLabel('place', (b.place.icon || '🏫') + ' ' + b.place.name, function (v) { v.set(b.center.x, b.height + 5, b.center.z); });
  });
}

/* ---------------- 돌탑 동기화 ---------------- */

function towerSig(t) {
  return [t.best, t.x, t.y, t.cat, t.color, t.name, Store.isMine(t.id), t.tone || 'natural'].join('|'); // 테마가 바뀌면 다시 그리기
}
function labelText(t) {
  const mine = Store.isMine(t.id);
  return (mine ? '⭐ ' : '') + DATA.category(t.cat).emoji + ' ' + t.name + ' · ' + t.best + '층';
}

function syncTowers(list) {
  const seen = {};
  list.forEach(function (t) {
    seen[t.id] = true;
    const sig = towerSig(t);
    let tw = towers.get(t.id);
    if (tw && tw.sig === sig) { tw.data = t; return; }
    if (tw) { scene.remove(tw.obj.group); tw.obj.dispose(); removeLabel(tw.label); }
    const obj = makeTower(t);
    scene.add(obj.group);
    const label = addLabel(Store.isMine(t.id) ? 'tower mine' : 'tower', labelText(t), function (v) {
      v.set(obj.group.position.x, Math.max(obj.topY + 0.5, 3.1), obj.group.position.z); // 캐릭터 이름표보다 위
    });
    label.towerId = t.id;            // 이름표 정리(updateLabels)에서 써요
    label.mine = Store.isMine(t.id);
    towers.set(t.id, { data: t, sig: sig, obj: obj, label: label });
  });
  towers.forEach(function (tw, id) {
    if (!seen[id]) { scene.remove(tw.obj.group); tw.obj.dispose(); removeLabel(tw.label); towers.delete(id); }
  });
}

/* ---------------- 준비 / 공개 API ---------------- */

// WebGL 사용 가능 여부 확인 + 렌더러 생성 (실패하면 예외 → 2D로 대체)
export function prepare(cv) {
  canvas = cv;
  const test = document.createElement('canvas');
  if (!test.getContext('webgl2')) throw new Error('WebGL2를 지원하지 않는 브라우저예요');
  mobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 700;
  renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: !mobile || window.devicePixelRatio < 2, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  window.Campus = Campus;
}

const Campus = {
  is3D: true,

  init: function (cv, o) {
    if (!renderer) prepare(cv);
    opts = o || {};
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(45, 1, 0.5, 4000);
    cam.dist = mobile ? 44 : 36;

    labelLayer = document.createElement('div');
    labelLayer.id = 'labels3d';
    document.body.appendChild(labelLayer);

    trees = L.buildTrees();
    world = buildWorld(scene, { trees: trees, mobile: mobile });

    // 건물 이름표
    syncPlaceLabels();
    const plazaC = L.toV3(L.PLAZA.x, L.PLAZA.y);
    addLabel('place plaza', '🪨 ' + L.PLAZA.name, function (v) { v.set(plazaC.x, 4, plazaC.z); });

    // 플레이어·NPC
    player.mesh = makeCharacter(player.color, player.look);
    scene.add(player.mesh.root);
    player.label = addLabel('me', player.name, function (v) {
      const p = L.toV3(player.x, player.y); v.set(p.x, 2.2, p.z);
    });
    const r = L.seeded(5);
    DATA.NPCS.forEach(function (n) {
      const p = L.randomWalkable(r);
      const npc = { name: n.name, color: n.color, x: p.x, y: p.y, tx: null, ty: null, walk: 0, moving: false, heading: r() * 6, wait: r() * 3 };
      npc.mesh = makeCharacter(n.color, n);
      scene.add(npc.mesh.root);
      npc.label = addLabel('npc', n.name, function (v) { const q = L.toV3(npc.x, npc.y); v.set(q.x, 2.1, q.z); });
      npcs.push(npc);
    });
    setInterval(measureHud, 1000);   // UI 접기·창 크기에 따라 HUD 높이가 바뀌어요

    // 돌탑 가능 여부 링 · 탭 표시
    buildRing = new THREE.Mesh(new THREE.RingGeometry(1.0, 1.3, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x4fd17a, transparent: true, opacity: 0.7, depthWrite: false }));
    buildRing.visible = false;
    scene.add(buildRing);
    tapMark = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.75, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    tapMark.visible = false;
    tapMark.userData.life = 0;
    scene.add(tapMark);

    resize();
    window.addEventListener('resize', resize);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', function (e) { pointers.delete(e.pointerId); if (!pointers.size) gesture = null; });
    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      Campus.zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    }, { passive: false });
    window.addEventListener('keydown', function (e) { onKey(e, true); });
    window.addEventListener('keyup', function (e) { onKey(e, false); });
    window.addEventListener('blur', function () { Object.keys(keys).forEach(function (k) { keys[k] = false; }); });

    // 3D 전용 버튼(있으면 연결)
    bindCamButton(document.getElementById('rotLeft'), 'yaw', 1);
    bindCamButton(document.getElementById('rotRight'), 'yaw', -1);
    bindCamButton(document.getElementById('tiltUp'), 'pitch', 1);
    bindCamButton(document.getElementById('tiltDown'), 'pitch', -1);

    // 미니맵·전체 지도·경계 안내 (mapui.js)
    MapUI.init({
      state: function () {
        return {
          x: player.x, y: player.y, heading: player.heading, yaw: cam.yaw, color: player.color,
          towers: towerList.length ? towerList : Store.towers()
        };
      },
      canOpen: function () { return running && !adminOn() && !(opts.blockKeys && opts.blockKeys()); },
      goTo: function (x, y, name, north) {
        const s = Campus.goTo(x, y, north);
        if (window.App) App.toast('🏃 ' + (name || L.locationName(s.x, s.y)) + (name ? ' 앞으로' : '(으)로') + ' 이동했어요');
      }
    });

    // 관리자 모드 (건물 배치 바꾸기·추가)
    admin = Admin.init({
      scene: scene, world: world, trees: trees, cam: cam, raycaster: raycaster,
      camera: function () { return camera; },
      setRay: setRay, groundAt: groundAt,
      towers: function () { return towerList.length ? towerList : Store.towers(); },
      syncLabels: syncPlaceLabels,
      towerAt: towerAtScreen,
      highlight: function (id) { highlightId = id; },
      enter: function () {
        // 위에서 내려다보는 시점으로
        cam.saved = { pitch: cam.pitch, dist: cam.dist };
        cam.free = true; cam.fx = player.x; cam.fy = player.y;
        setPitch(1.25);
        cam.dist = Math.max(cam.dist, 90);
        player.tx = player.ty = null;
        MapUI.closeFull();
      },
      exit: function () {
        if (cam.saved) { setPitch(cam.saved.pitch); cam.dist = cam.saved.dist; cam.saved = null; }
        cam.dist = Math.min(cam.dist, DIST_MAX);
        cam.free = false;
        // 새 건물 안에 갇혔으면 밖으로 꺼내요
        if (L.blocked(player.x, player.y)) Campus.teleport(player.x, player.y);
        npcs.forEach(function (n) {
          if (L.blocked(n.x, n.y)) { const q = L.randomWalkable(npcRand); n.x = q.x; n.y = q.y; n.tx = n.ty = null; }
        });
        lastLoc = '';
      }
    });

    syncTowers(Store.towers());
    Campus.resume();
  },

  setTowers: function (list) {
    towerList = list.slice();
    if (scene) syncTowers(towerList);
  },

  setPlayer: function (name, color, look) {
    player.name = name || '나';
    player.color = color || DATA.COLORS[0];
    player.look = DATA.normLook(look);
    if (player.mesh) { player.mesh.setColor(player.color); player.mesh.setLook(player.look); }
    if (player.label) player.label.el.textContent = player.name;
  },

  getPlayer: function () { return { x: player.x, y: player.y }; },

  /* ---- 실시간 함께 보기 (live.js에서 호출) ---- */
  getPlayerState: function () {
    const st = window.Stack && Stack.progress ? Stack.progress() : -1;   // 쌓는 중이면 층수
    return { x: player.x, y: player.y, h: player.heading, m: player.moving && running, b: st };
  },

  upsertPeer: function (p) {
    if (!scene) return;
    let c = peers.get(p.id);
    if (!c) {
      c = { id: p.id, name: p.name, color: p.color, x: p.x, y: p.y, tx: p.x, ty: p.y, heading: p.heading, th: p.heading, walk: 0, moving: false };
      c.lookKey = p.hair + '|' + p.face + '|' + p.hairColor;
      c.mesh = makeCharacter(p.color, p);
      scene.add(c.mesh.root);
      c.label = addLabel('peer', p.name, function (v) { const q = L.toV3(c.x, c.y); v.set(q.x, 2.2, q.z); });
      peers.set(p.id, c);
    }
    c.tx = p.x; c.ty = p.y; c.th = p.heading; c.remoteMoving = p.moving;
    if (!(c.build >= 0)) c.buildShift = Math.random() * 1.6;   // 여럿이 쌓을 때 동작이 똑같이 겹치지 않게
    c.helping = p.helping || '';
    c.build = p.build >= 0 ? p.build : -1;                      // 쌓은 층수, -1이면 쌓는 중이 아님
    if (c.color !== p.color) { c.color = p.color; c.mesh.setColor(p.color); }
    const lk = p.hair + '|' + p.face + '|' + p.hairColor;
    if (c.lookKey !== lk) { c.lookKey = lk; c.mesh.setLook(p); }
    if (c.name !== p.name) { c.name = p.name; c.label.el.textContent = p.name; }
  },

  removePeer: function (id) {
    const c = peers.get(id);
    if (!c) return;
    scene.remove(c.mesh.root);
    removeLabel(c.label);
    clearBubble(c);
    clearSite(c);
    peers.delete(id);
  },

  // id: 'me'(나) 또는 다른 접속자 id
  showBubble: function (id, text) {
    const c = id === 'me' ? player : peers.get(id);
    if (c) showBubble(c, text);
  },

  // 지운 말이 아직 머리 위에 떠 있으면 없애요
  hideBubble: function (id, text) {
    const c = id === 'me' ? player : peers.get(id);
    if (c && c.bubble && c.bubble.el.textContent === text) clearBubble(c);
  },

  zoomBy: function (f) {
    cam.dist = Math.max(DIST_MIN, Math.min(adminOn() ? ADMIN_DIST_MAX : DIST_MAX, cam.dist / f));
  },

  focus: function (x, y) {
    cam.free = true;
    cam.fx = x; cam.fy = y;
  },

  highlight: function (id) { highlightId = id; },

  // 해당 위치의 장소 이름 (예: "중앙도서관 앞")
  locationOf: function (x, y) { return L.locationName(x, y); },

  // 게임 좌표 → 화면 좌표(px). 카메라 뒤쪽이면 behind = true
  screenPos: function (x, y) {
    if (!camera) return null;
    const p = L.toV3(x, y);
    tmpV.set(p.x, 1.5, p.z).project(camera);
    const behind = tmpV.z > 1;
    const sx = behind ? -tmpV.x : tmpV.x, sy = behind ? -tmpV.y : tmpV.y;
    return { x: (sx + 1) / 2 * window.innerWidth, y: (1 - sy) / 2 * window.innerHeight, behind: behind };
  },

  // 플레이어를 (x, y) 근처의 걸을 수 있는 곳으로 순간이동 (카메라 쪽에 서서 돌탑을 바라봐요)
  teleport: function (x, y) {
    const pref = Math.atan2(Math.cos(cam.yaw), Math.sin(cam.yaw)); // 게임 좌표에서 카메라가 있는 방향
    const dists = [40, 55, 75, 100, 130];
    let spot = { x: x, y: y };
    search:
    for (let i = 0; i < dists.length; i++) {
      for (let k = 0; k < 16; k++) {
        const a = pref + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8;
        const px = x + Math.cos(a) * dists[i], py = y + Math.sin(a) * dists[i];
        if (!L.blocked(px, py)) { spot = { x: px, y: py }; break search; }
      }
    }
    player.x = spot.x; player.y = spot.y;
    player.tx = player.ty = null;
    player.moving = false;
    player.heading = Math.atan2(x - spot.x, y - spot.y);
    Object.keys(keys).forEach(function (k) { keys[k] = false; });
    cam.free = false;
    return spot;
  },

  // 지도에서 고른 자리로 이동 (막힌 곳이면 제일 가까운 빈자리로). north면 북쪽(건물)을 바라봐요
  goTo: function (x, y, north) {
    const b = L.BOUND;
    x = Math.max(b.x1 + 6, Math.min(b.x2 - 6, x));
    y = Math.max(b.y1 + 6, Math.min(b.y2 - 6, y));
    let spot = L.blocked(x, y) ? null : { x: x, y: y };
    for (let r = 8; r <= 600 && !spot; r += 8) {
      for (let k = 0; k < 24 && !spot; k++) {
        // 남쪽(앞)부터 좌우로 번갈아 살펴봐요
        const a = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 12;
        const px = x + Math.sin(a) * r, py = y + Math.cos(a) * r;
        if (!L.blocked(px, py)) spot = { x: px, y: py };
      }
    }
    if (!spot) spot = { x: ENTRY.x, y: ENTRY.y };
    player.x = spot.x; player.y = spot.y;
    player.tx = player.ty = null;
    player.moving = false;
    if (north) { player.heading = Math.PI; cam.yaw = cam.yawT = 0; }
    Object.keys(keys).forEach(function (k) { keys[k] = false; });
    cam.free = false;
    const v = L.toV3(spot.x, spot.y);
    cam.x = v.x; cam.z = v.z;
    return spot;
  },

  // 돌탑을 쌓는 사람(at: 자리와 방향)의 돌탑 맞은편으로 이동해서 돌탑을 바라봐요
  //  맞은편이 막혀 있으면 돌탑 둘레에서 가장 가까운 빈자리로
  joinBeside: function (at) {
    const R = 10.5;   // 사람과 쌓는 돌탑 사이 거리(px) — updateSite의 1.05m와 같아요
    const sx = at.x + Math.sin(at.h) * R, sy = at.y + Math.cos(at.h) * R;   // 돌탑 자리
    let spot = null;
    for (let k = 0; k < 13 && !spot; k++) {
      const a = at.h + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8;
      const px = sx + Math.sin(a) * R, py = sy + Math.cos(a) * R;
      if (!L.blocked(px, py)) spot = { x: px, y: py };
    }
    // 벽 앞이라 돌탑 둘레가 다 막혔으면 부른 사람 바로 옆에
    [1, -1].forEach(function (d) {
      const px = at.x + Math.cos(at.h) * 11 * d, py = at.y - Math.sin(at.h) * 11 * d;
      if (!spot && !L.blocked(px, py)) spot = { x: px, y: py };
    });
    if (!spot) { Campus.teleport(at.x, at.y); return; }
    player.x = spot.x; player.y = spot.y;
    player.tx = player.ty = null;
    player.moving = false;
    player.heading = Math.atan2(sx - spot.x, sy - spot.y);
    Object.keys(keys).forEach(function (k) { keys[k] = false; });
    cam.free = false;
    const v = L.toV3(spot.x, spot.y);
    cam.x = v.x; cam.z = v.z;   // 카메라도 바로 따라가게
  },

  canBuildHere: function (ignoreId) {
    const list = towerList.length ? towerList : Store.towers();
    return L.canBuild(player.x, player.y, list, trees.filter(function (t) { return !t.hidden; }), ignoreId);
  },

  // 가까운 빈자리(돌탑을 세울 수 있는 잔디) 찾기 → { x, y } 또는 null (B3·B6 "가까운 빈자리로")
  //  지금 자리에서 가까운 곳부터 둥글게 넓혀 가며 찾아요
  findBuildSpot: function () {
    const list = towerList.length ? towerList : Store.towers();
    const tr = trees.filter(function (t) { return !t.hidden; });
    const b = L.BOUND;
    for (let r = 12; r <= 900; r += 12) {
      const steps = Math.max(12, Math.round(r / 6));
      for (let k = 0; k < steps; k++) {
        const a = k / steps * Math.PI * 2;
        const px = player.x + Math.cos(a) * r, py = player.y + Math.sin(a) * r;
        if (px < b.x1 + 20 || px > b.x2 - 20 || py < b.y1 + 20 || py > b.y2 - 20) continue;
        if (L.blocked(px, py)) continue;
        if (L.canBuild(px, py, list, tr).ok) return { x: px, y: py };
      }
    }
    return null;
  },

  // 가까운 빈자리로 옮겨 가요 → 옮긴 자리 또는 null
  goToBuildSpot: function () {
    const s = Campus.findBuildSpot();
    if (!s) return null;
    player.x = s.x; player.y = s.y;
    player.tx = player.ty = null;
    player.moving = false;
    Object.keys(keys).forEach(function (k) { keys[k] = false; });
    cam.free = false;
    buildCheckT = 0;
    return s;
  },

  pause: function () {
    running = false;
    MapUI.closeFull();
    cancelAnimationFrame(rafId);
    Object.keys(keys).forEach(function (k) { keys[k] = false; });
    camHold.yaw = camHold.pitch = 0;
    pointers.clear();
    gesture = null;
    if (labelLayer) labelLayer.hidden = true;
  },

  resume: function () {
    if (running) return;
    running = true;
    if (labelLayer) labelLayer.hidden = false;
    lastT = performance.now();
    resize();
    rafId = requestAnimationFrame(loop);
  },

  // 인증샷용: 지금 화면을 한 번 더 그린 직후의 캔버스를 돌려줘요 (그린 직후라 바로 복사할 수 있어요)
  snapshot: function () {
    if (!renderer) return null;
    renderer.render(scene, camera);
    return canvas;
  },

  // 인증샷 글귀용: 지금 내 위치
  playerPos: function () { return { x: player.x, y: player.y }; },

  // 테스트·디버그용
  debug: function () {
    return { x: player.x, y: player.y, loc: lastLoc, peers: peers.size, yaw: cam.yaw, dist: cam.dist, towers: towers.size, calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
  }
};

export default Campus;
