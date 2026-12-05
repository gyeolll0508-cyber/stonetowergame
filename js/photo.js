/**
 * js/photo.js — 돌탑 인증샷 (폴라로이드)
 *
 *  - 화면 오른쪽 아래 📷 버튼을 누르면 찰칵! 지금 화면을 폴라로이드 사진으로 만들어요.
 *  - 사진 아래에는 장소·날짜·닉네임(가까운 돌탑이 있으면 돌탑 정보)이 손글씨처럼 들어가요.
 *  - 💾 사진 저장: PNG 파일로 내려받아요 (폰에서 공유 기능이 있으면 📤 공유도 돼요).
 *  - 3D(Campus.snapshot)와 2D 지도(#campus 캔버스) 둘 다 동작해요.
 */
(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  let btn, overlay, img, saveBtn, shareBtn, closeBtn, flash;
  let lastBlob = null, lastUrl = '', lastName = '', lastTower = null;

  /* ---------------- 화면 만들기 ---------------- */

  function build() {
    btn = document.createElement('button');
    btn.id = 'btnPhoto';
    btn.className = 'photo-btn';
    btn.type = 'button';
    btn.title = '돌탑 인증샷 찍기 (P)';
    btn.setAttribute('aria-label', '돌탑 인증샷 찍기');
    btn.textContent = '📷';
    // 음악 버튼 옆 칸에 넣어요
    (document.querySelector('.zoom') || document.body).appendChild(btn);

    flash = document.createElement('div');
    flash.className = 'photo-flash';
    document.body.appendChild(flash);

    overlay = document.createElement('div');
    overlay.className = 'photo-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', '찍은 인증샷');
    overlay.innerHTML =
      '<div class="photo-card">' +
      '  <img class="photo-img" alt="돌탑 인증샷 폴라로이드 사진">' +
      '  <div class="photo-actions">' +
      '    <button class="btn" type="button" data-act="close">다시 찍기</button>' +
      '    <button class="btn" type="button" data-act="share" hidden>📤 공유</button>' +
      '    <button class="btn primary" type="button" data-act="save">💾 사진 저장</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(overlay);
    img = overlay.querySelector('.photo-img');
    saveBtn = overlay.querySelector('[data-act="save"]');
    shareBtn = overlay.querySelector('[data-act="share"]');
    closeBtn = overlay.querySelector('[data-act="close"]');

    btn.addEventListener('click', shoot);
    saveBtn.addEventListener('click', save);
    shareBtn.addEventListener('click', share);
    closeBtn.addEventListener('click', closeView);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closeView(); });
    window.addEventListener('keydown', onKey, true); // 사진을 보는 동안 다른 단축키는 막아요
  }

  function onKey(e) {
    const tg = e.target;
    if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA')) return;
    if (!overlay.hidden) {
      // 버튼 위 Enter/Space는 그대로 눌리고, 게임 단축키로는 안 넘어가요
      e.stopImmediatePropagation();
      if (e.code === 'Escape') closeView();
      return;
    }
    if (e.code === 'KeyP' && canShoot()) shoot();
  }

  function canShoot() {
    if (document.body.classList.contains('stacking')) return false;
    if (document.querySelector('.layer.open')) return false;
    return true;
  }

  /* ---------------- 촬영 ---------------- */

  function sourceCanvas() {
    if (window.Campus && Campus.snapshot) return Campus.snapshot();
    return $('campus');
  }

  function shoot() {
    if (!canShoot()) return;
    const src = sourceCanvas();
    if (!src || !src.width) { toast('지금은 사진을 찍을 수 없어요 😢'); return; }
    let out;
    try { out = compose(src); } catch (err) {
      console.warn('[인증샷]', err);
      toast('사진을 만들지 못했어요 😢');
      return;
    }
    // 찰칵 효과
    flash.classList.remove('go');
    void flash.offsetWidth;
    flash.classList.add('go');

    out.toBlob(function (blob) {
      if (!blob) { toast('사진을 만들지 못했어요 😢'); return; }
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      lastBlob = blob;
      lastUrl = URL.createObjectURL(blob);
      lastName = fileName();
      lastTower = null;
      img.src = lastUrl;
      shareBtn.hidden = !canShareFile(blob);
      openView();
    }, 'image/png');
  }

  // 폴라로이드: 흰 테두리 + 정사각형 사진 + 아래 넓은 여백에 손글씨
  function compose(src) {
    const W = 1080, PAD = 54, PH = W - PAD * 2, BOTTOM = 250;
    const H = PAD + PH + BOTTOM;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');

    // 종이
    g.fillStyle = '#fbf8f1';
    g.fillRect(0, 0, W, H);

    // 사진: 화면 가운데를 정사각형으로 잘라요 (위아래 HUD·버튼은 피해서 살짝 위쪽)
    const sw = src.width, sh = src.height;
    const side = Math.min(sw, sh) * (sw > sh ? 0.92 : 0.96);
    const sx = (sw - side) / 2;
    const sy = Math.max(0, Math.min(sh - side, (sh - side) / 2 - sh * 0.02));
    g.save();
    if ('filter' in g) g.filter = 'saturate(1.12) contrast(1.05) brightness(1.03)';
    g.drawImage(src, sx, sy, side, side, PAD, PAD, PH, PH);
    g.restore();

    // 필름 느낌: 따뜻한 빛 + 가장자리 어둡게
    g.save();
    g.globalCompositeOperation = 'soft-light';
    g.fillStyle = 'rgba(255, 196, 120, .35)';
    g.fillRect(PAD, PAD, PH, PH);
    g.restore();
    const vg = g.createRadialGradient(W / 2, PAD + PH / 2, PH * 0.35, W / 2, PAD + PH / 2, PH * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(40,25,10,.32)');
    g.fillStyle = vg;
    g.fillRect(PAD, PAD, PH, PH);
    g.strokeStyle = 'rgba(0,0,0,.08)';
    g.lineWidth = 2;
    g.strokeRect(PAD, PAD, PH, PH);

    // 글귀
    const info = caption();
    const y0 = PAD + PH;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#3d3229';
    g.font = '64px "Gowun Dodum", "Jua", sans-serif';
    fitText(g, info.title, W / 2, y0 + 92, W - PAD * 2, 64);
    g.fillStyle = '#8a7a68';
    g.font = '38px "Gowun Dodum", sans-serif';
    fitText(g, info.sub, W / 2, y0 + 172, W - PAD * 2, 38);
    // 작은 돌 도장
    g.font = '42px sans-serif';
    g.textAlign = 'right';
    g.fillText('🪨', W - PAD, y0 + 214);
    return c;
  }

  function fitText(g, text, x, y, maxW, size) {
    let s = size;
    const fam = g.font.replace(/^\d+px\s*/, '');
    while (s > 20 && g.measureText(text).width > maxW) {
      s -= 2;
      g.font = s + 'px ' + fam;
    }
    g.fillText(text, x, y);
  }

  function caption() {
    const loc = ($('locLabel') && $('locLabel').textContent.trim()) || '충북대학교';
    const name = ($('profileName') && $('profileName').textContent.trim()) || '';
    const d = new Date();
    const date = d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate());
    const tw = nearTower();
    let title = '📍 ' + loc;
    if (tw) title = '🪨 ' + (tw.name || '익명') + '의 돌탑' + (tw.best ? ' · ' + tw.best + '층' : '');
    const bits = [date];
    if (tw && tw.wish) bits.push('“' + tw.wish + '”');
    else if (tw) bits.push(loc);
    if (name && name !== '이름 없음') bits.push('with ' + name);
    return { title: title, sub: bits.join('  ·  ') };
  }

  // 내 캐릭터 가까이(화면 안)에 있는 돌탑
  function nearTower() {
    if (!window.Campus || !Campus.playerPos || !window.Store) return null;
    const p = Campus.playerPos();
    let best = null, bd = 160;
    (Store.towers() || []).forEach(function (t) {
      const d = Math.hypot(t.x - p.x, t.y - p.y);
      if (d < bd) { bd = d; best = t; }
    });
    return best;
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function fileName() {
    const d = new Date();
    return '돌탑인증샷_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' +
      pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.png';
  }

  /* ---------------- 보기 · 저장 ---------------- */

  function openView() {
    overlay.hidden = false;
    document.body.classList.add('photo-open');
    if (window.Campus && Campus.pause) Campus.pause();
    requestAnimationFrame(function () { overlay.classList.add('show'); });
    saveBtn.focus();
  }

  function closeView() {
    overlay.classList.remove('show');
    overlay.hidden = true;
    document.body.classList.remove('photo-open');
    if (window.Campus && Campus.resume) Campus.resume();
    btn.focus();
  }

  // 사진 저장: PNG 파일로 내려받기
  function save() {
    if (!lastBlob) return;
    const a = document.createElement('a');
    a.href = lastUrl;
    a.download = lastName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(lastTower ? '🖼 돌탑 카드를 저장했어요! 인스타 스토리에 올려 보세요' : '📸 인증샷을 저장했어요!');
  }

  function canShareFile(blob) {
    try {
      const f = new File([blob], 'photo.png', { type: 'image/png' });
      return !!(navigator.canShare && navigator.canShare({ files: [f] }));
    } catch (err) { return false; }
  }

  function share() {
    if (!lastBlob) return;
    const f = new File([lastBlob], lastName, { type: 'image/png' });
    // 모두의 캠퍼스에 세운 내 돌탑이 있으면 링크도 함께 (B5) — 받은 사람이 누르면 그 돌탑 앞으로 가요
    //  돌탑 카드를 공유할 때는 그 돌탑 링크
    const mine = window.Store && Store.myTower && Store.myTower();
    const t = lastTower || mine;
    const link = t && t.rid ? ' ' + towerUrl(t) : '';
    navigator.share({ files: [f], title: lastTower ? '돌탑 카드' : '돌탑 인증샷', text: (lastTower ? lastTower.name + '님의 돌탑 🪨' : '사이버 돌탑에서 찍은 인증샷 🪨') + link })
      .catch(function () { /* 취소 */ });
  }

  /* ---------------- 기록 공유 (B5) ----------------
   *  돌탑마다 주소 /t/<돌탑 번호> — Vercel 함수(api/t.js)가 미리보기 카드(Open Graph)를 만들고 게임으로 넘겨요.
   *  휴대폰은 공유 시트(카카오톡·인스타 DM 등), PC는 링크 복사로 대신해요.
   * ------------------------------------------------ */
  function towerUrl(t) {
    const local = location.protocol === 'file:' || /^(localhost|127\.|\[::1\])/.test(location.hostname);
    // 로컬에서는 /t/ 함수가 없어서 ?t= 주소로 바로 열어요
    return local ? location.origin + location.pathname + '?t=' + t.rid : location.origin + '/t/' + t.rid;
  }

  function copyText(s) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(s);
    return new Promise(function (resolve, reject) {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      if (ok) resolve(); else reject(new Error('copy'));
    });
  }

  function shareTower(t, mine) {
    if (!t || !t.rid) return;
    if (mine) refreshCard();   // 링크 미리보기 카드도 최신으로 (기다리지 않아요 — 공유 시트는 누른 순간에 열어야 해요)
    const url = towerUrl(t);
    const title = t.name + '님의 돌탑 ' + t.best + '층';
    const text = mine ? '충북대 사이버 돌탑에 내 소원을 쌓았어요 🪨 “' + t.wish + '” 나도 쌓으러 가기 →'
      : t.name + '님의 소원 “' + t.wish + '” 함께 응원해 주세요 🪨';
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (navigator.share && touch) {
      navigator.share({ title: title, text: text, url: url }).catch(function () { /* 취소 */ });
      return;
    }
    copyText(url).then(function () {
      toast('🔗 링크를 복사했어요! 카카오톡·DM에 붙여 넣어 보세요');
    }, function () {
      window.prompt('이 링크를 복사해 주세요', url);
    });
  }

  /* ---------------- 돌탑 카드 이미지 (B5) ----------------
   *  - 세로 카드 1080×1920: 인스타 스토리·저장용 (돌탑 창의 🖼 카드)
   *  - 가로 카드 1200×630 : 링크 미리보기(og:image)용 — 내 돌탑만, 공개 저장소에 올려요(Store.uploadCard)
   *  캠퍼스 화면을 찍지 않고 돌탑 정보로 그려서, 어디에 서 있든 같은 카드가 나와요.
   * ------------------------------------------------ */
  const TONE_COLORS = {   // js3d/tones.js와 같은 색
    pastel: ['#f6c1cf', '#bfe3f7', '#d9c8f0', '#bfeedd', '#fde7b0', '#f7d0b5'],
    rainbow: ['#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#4dabf7', '#5c7cfa', '#b197fc']
  };
  const NATURAL = ['#a39787', '#8f877d', '#b8ad9c', '#9a8f80', '#c4b9a7', '#857c71'];
  const CARD_STONES = 14;   // 카드에 그리는 돌은 많아야 14개 (높이는 숫자로 보여 줘요)

  function shade(hex, k) {
    const n = parseInt(hex.slice(1), 16);
    const f = function (v) { return Math.max(0, Math.min(255, Math.round(v * k))); };
    return 'rgb(' + f(n >> 16) + ',' + f((n >> 8) & 255) + ',' + f(n & 255) + ')';
  }

  // 아래(baseY)부터 위로 돌을 쌓아요. 돌 색은 3D와 같은 규칙(층 번호로 테마 색)
  function drawStones(g, cx, baseY, maxW, maxH, t) {
    const floors = Math.min(CARD_STONES, Math.max(0, t.best | 0));
    const n = floors + 1;   // 받침돌 포함
    const sh = Math.min(maxW * 0.3, maxH / n);
    const pal = TONE_COLORS[t.tone];
    let y = baseY;
    // 그림자
    g.fillStyle = 'rgba(40, 60, 30, .18)';
    g.beginPath(); g.ellipse(cx, baseY + sh * 0.05, maxW * 0.62, sh * 0.32, 0, 0, Math.PI * 2); g.fill();
    for (let i = 0; i < n; i++) {
      const w = maxW * (1 - i * 0.6 / Math.max(n, 6)) * (i % 2 ? 0.94 : 1);
      const h = sh * (i % 3 === 1 ? 0.92 : 1);
      const x = cx + (i % 2 ? 1 : -1) * maxW * 0.03 * (i % 3);
      const col = pal && i > 0 ? pal[(i - 1) % pal.length] : NATURAL[i % NATURAL.length];
      const cy = y - h / 2;
      g.fillStyle = col;
      g.strokeStyle = shade(col.charAt(0) === '#' ? col : '#999999', 0.62);
      g.lineWidth = Math.max(2, sh * 0.06);
      g.beginPath(); g.ellipse(x, cy, w / 2, h / 2, 0, 0, Math.PI * 2); g.fill(); g.stroke();
      // 윗면 빛
      g.fillStyle = 'rgba(255,255,255,.28)';
      g.beginPath(); g.ellipse(x - w * 0.1, cy - h * 0.18, w * 0.3, h * 0.16, 0, 0, Math.PI * 2); g.fill();
      y -= h * 0.82;
    }
    return y;
  }

  function wrapLines(g, text, maxW, maxLines) {
    const chars = Array.from(String(text || ''));
    const lines = [];
    let cur = '';
    chars.forEach(function (c) {
      if (g.measureText(cur + c).width > maxW && cur) { lines.push(cur); cur = c.trim() ? c : ''; } else cur += c;
    });
    if (cur) lines.push(cur);
    if (lines.length > maxLines) {
      lines.length = maxLines;
      let last = lines[maxLines - 1];
      while (last && g.measureText(last + '…').width > maxW) last = last.slice(0, -1);
      lines[maxLines - 1] = last + '…';
    }
    return lines;
  }

  function towerCard(t, W, H) {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const tall = H > W;
    // 하늘 → 잔디
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#bfe3f7');
    sky.addColorStop(0.55, '#fdf6e3');
    sky.addColorStop(0.56, '#cfe8b4');
    sky.addColorStop(1, '#a9d48c');
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);

    const cat = window.DATA && DATA.category ? DATA.category(t.cat) : { emoji: '✨', label: '' };
    const name = (t.name || '익명');
    const wish = '“' + (t.wish || '') + '”';
    const host = 'stonetower.net';   // 카드에는 늘 정식 주소만 (시험 주소·IP가 찍히지 않게)
    const font = '"Jua", "Gowun Dodum", sans-serif';
    const body = '"Gowun Dodum", sans-serif';
    g.textBaseline = 'middle';

    if (tall) {
      // 위: 글 · 아래: 돌탑
      g.textAlign = 'center';
      g.fillStyle = '#3d3229';
      g.font = '56px ' + body;
      g.fillText(cat.emoji + ' ' + cat.label, W / 2, 190);
      g.font = '96px ' + font;
      fitText(g, name + '님의 돌탑', W / 2, 320, W - 120, 96);
      g.font = '220px ' + font;
      g.fillStyle = '#e8892b';
      g.fillText((t.best | 0) + '층', W / 2, 530);
      g.fillStyle = '#3d3229';
      g.font = '60px ' + body;
      wrapLines(g, wish, W - 180, 3).forEach(function (ln, i) { g.fillText(ln, W / 2, 720 + i * 84); });
      drawStones(g, W / 2, H - 260, 420, 760, t);
      g.font = '46px ' + font;
      g.fillStyle = '#2f4a22';
      g.fillText('🪨 사이버 돌탑 쌓기 · 충북대', W / 2, H - 150);
      g.font = '38px ' + body;
      g.fillText(host, W / 2, H - 90);
    } else {
      // 왼쪽: 돌탑 · 오른쪽: 글
      drawStones(g, W * 0.24, H - 70, 300, H - 130, t);
      const x0 = W * 0.46, mw = W - x0 - 60;
      g.textAlign = 'left';
      g.fillStyle = '#3d3229';
      g.font = '40px ' + body;
      g.fillText(cat.emoji + ' ' + cat.label, x0, 92);
      g.font = '72px ' + font;
      fitText(g, name + '님의 돌탑', x0, 180, mw, 72);
      g.font = '150px ' + font;
      g.fillStyle = '#e8892b';
      g.fillText((t.best | 0) + '층', x0, 310);
      g.fillStyle = '#3d3229';
      g.font = '44px ' + body;
      wrapLines(g, wish, mw, 2).forEach(function (ln, i) { g.fillText(ln, x0, 430 + i * 60); });
      g.font = '34px ' + font;
      g.fillStyle = '#2f4a22';
      g.fillText('🪨 사이버 돌탑 쌓기 · ' + host, x0, H - 52);
    }
    return c;
  }

  function cardName(t) {
    return '돌탑카드_' + String(t.name || '익명').replace(/[\\/:*?"<>|\s]+/g, '') + '_' + (t.best | 0) + '층.png';
  }

  // 세로 카드 보기 (저장·공유는 인증샷 창과 같아요)
  function showCard(t) {
    if (!t) return;
    let out;
    try { out = towerCard(t, 1080, 1920); } catch (err) {
      console.warn('[카드]', err);
      toast('카드를 만들지 못했어요 😢');
      return;
    }
    out.toBlob(function (blob) {
      if (!blob) { toast('카드를 만들지 못했어요 😢'); return; }
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      lastBlob = blob;
      lastUrl = URL.createObjectURL(blob);
      lastName = cardName(t);
      lastTower = t;
      img.src = lastUrl;
      shareBtn.hidden = !canShareFile(blob);
      openView();
    }, 'image/png');
  }

  // 내 돌탑 링크 미리보기 카드(1200×630)를 올려요 — 바뀐 게 없으면 다시 올리지 않아요
  //  돌탑 목록이 바뀔 때마다 불려도 괜찮아요: 내용이 같으면 그냥 끝나고, 올리는 중이거나
  //  얼마 전에 실패했으면(저장소 SQL 전 등) 10분 동안은 다시 시도하지 않아요
  const CARD_SIG = 'cbnu-card-sig';
  let cardBusy = false, cardFailAt = 0;
  function refreshCard() {
    const t = window.Store && Store.myTower && Store.myTower();
    if (!t || !t.rid || t.pending || t.dirty || !Store.uploadCard) return Promise.resolve(false);
    const sig = [t.rid, t.name, t.wish, t.best, t.cat, t.tone || 'natural'].join('|');
    let old = '';
    try { old = window.localStorage.getItem(CARD_SIG) || ''; } catch (e) { /* 무시 */ }
    if (old === sig) return Promise.resolve(true);
    if (cardBusy || Date.now() - cardFailAt < 600000) return Promise.resolve(false);
    cardBusy = true;
    return new Promise(function (resolve) {
      let c;
      try { c = towerCard(t, 1200, 630); } catch (err) { cardBusy = false; cardFailAt = Date.now(); resolve(false); return; }
      c.toBlob(function (blob) {
        if (!blob) { cardBusy = false; cardFailAt = Date.now(); resolve(false); return; }
        Store.uploadCard(blob).then(function (r) {
          cardBusy = false;
          if (r && r.ok) { try { window.localStorage.setItem(CARD_SIG, sig); } catch (e) { /* 무시 */ } }
          else cardFailAt = Date.now();
          resolve(!!(r && r.ok));
        });
      }, 'image/png');
    });
  }

  window.Share = { tower: shareTower, url: towerUrl, card: showCard, refreshCard: refreshCard, drawCard: towerCard };

  function toast(msg) { if (window.App && App.toast) App.toast(msg); }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
