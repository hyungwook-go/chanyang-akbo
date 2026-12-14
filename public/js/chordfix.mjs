// 코드 고치기: 악보 사진 위의 코드(화음 기호)를 네모로 감싸 새 코드로 바꿉니다.
// PC용 '코드 수정 도구'의 계산을 이 앱 안에 따로 옮겨 만든 것입니다 (두 프로그램은 서로 독립).
//  - 처음 고칠 때 원본 사진을 그림 기록의 orig에 따로 둡니다. 원본은 [원본으로](완전히 처음으로 되돌리기)에만 씁니다.
//  - 다시 열면 마지막으로 고친 사진(blob)을 불러와 그 위에 이어서 고칩니다. 서체 고른 것(fix.def)만 따로 기억합니다.
import * as db from './db.mjs';
import { guardBack } from './back.mjs';
import { extras, toBlob, keepType, QUALITY } from './image.mjs';

// iPad에 있는 서체만 (Segoe UI → Avenir Next, Arial Narrow → Avenir Next Condensed). 뒤 이름은 PC 미리보기용 대신 서체
// 뒤쪽 이름은 그 서체가 없는 기기(안드로이드 등)에서 대신 쓸 비슷한 서체
const FONTS = [
  ["Arial,sans-serif", '고딕'],
  ["'Times New Roman',serif", '명조'],
  ["'Avenir Next','Segoe UI',sans-serif", '둥근 고딕'],
  ["Georgia,serif", 'Georgia'],
  ["'Avenir Next Condensed','Arial Narrow',sans-serif-condensed,sans-serif", '좁은 고딕'],
  ["Verdana,sans-serif", 'Verdana'],
];
// 예전에 저장한 서체 이름(대신 쓸 서체 없이)을 지금 이름으로
function fontName(f) { if (!f || FONTS.some((x) => x[0] === f)) return f; const m = FONTS.find((x) => x[0].startsWith(f + ',')); return m ? m[0] : f; }

/* =====================================================================
   계산 부분 (PC 도구에서 옮김)  — cur: 지금 고치는 쪽
   ===================================================================== */
let cur = null;      // {id, img, W, H, px, edits, def, hist, dirty, hadOrig}
let warns = new Set();

function store() { if (cur) cur.dirty = true; }
function pushHist() { cur.hist.push(JSON.stringify(cur.edits)); if (cur.hist.length > 100) cur.hist.shift(); }
function median(a) { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; }

/* ---------- 원본 분석 ---------- */
function isInk(d, i) { const r = d[i], g = d[i + 1], b = d[i + 2], l = .299 * r + .587 * g + .114 * b, s = Math.max(r, g, b) - Math.min(r, g, b); return l < 170 || (s > 80 && l < 215); }
function clampR(r) { const W = cur.W, H = cur.H, x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y)); return { x, y, w: Math.max(0, Math.min(W - x, Math.ceil(r.w))), h: Math.max(0, Math.min(H - y, Math.ceil(r.h))) }; }
function comps(R) { // 영역 안의 잉크 덩어리(글자 조각)들을 하나씩 떼어 낸다
  const { x: X, y: Y, w, h } = R, W = cur.W, d = cur.px, lab = new Int32Array(w * h), out = [], st = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) lab[j * w + i] = isInk(d, ((Y + j) * W + X + i) * 4) ? -1 : 0;
  let id = 0;
  for (let k = 0; k < w * h; k++) {
    if (lab[k] !== -1) continue; id++; const c = { id, x0: 1e9, x1: -1, y0: 1e9, y1: -1, n: 0 }; st.push(k); lab[k] = id;
    while (st.length) {
      const q = st.pop(), i = q % w, j = (q - i) / w; c.n++; if (i < c.x0) c.x0 = i; if (i > c.x1) c.x1 = i; if (j < c.y0) c.y0 = j; if (j > c.y1) c.y1 = j;
      if (i > 0 && lab[q - 1] === -1) { lab[q - 1] = id; st.push(q - 1); } if (i < w - 1 && lab[q + 1] === -1) { lab[q + 1] = id; st.push(q + 1); }
      if (j > 0 && lab[q - w] === -1) { lab[q - w] = id; st.push(q - w); } if (j < h - 1 && lab[q + w] === -1) { lab[q + w] = id; st.push(q + w); }
    }
    c.w = c.x1 - c.x0 + 1; c.h = c.y1 - c.y0 + 1; c.X = X + c.x0; c.Y = Y + c.y0; out.push(c);
  }
  return { list: out, lab, R };
}
function analyze(r0) { // 네모 안의 원래 코드를 글자 단위로 읽어 크기·기준선·색·굵기·서체를 잰다
  const r = clampR(r0); if (r.w < 3 || r.h < 3) return null;
  const pad = Math.round(r.h * .4), R = clampR({ x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 }), C = comps(R);
  const keep = C.list.filter((c) => {
    const cx = c.X + c.w / 2, cy = c.Y + c.h / 2;
    return c.n >= 4 && cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h && c.x0 > 0 && c.y0 > 0 && c.x1 < R.w - 1 && c.y1 < R.h - 1 && c.w < r.w * 1.2;
  });
  if (!keep.length) return null;
  const Hm = Math.max(...keep.map((c) => c.h)), letters = keep.filter((c) => c.h >= Hm * .45 && c.w <= c.h * 2.2);
  if (!letters.length) return null;
  const root = letters.reduce((a, c) => (c.x0 < a.x0 ? c : a));
  if (root.h < 6) return null;
  const d = cur.px, W = cur.W, mask = new Uint8Array(root.w * root.h); let cr = 0, cg = 0, cb = 0, n = 0; const runs = [];
  for (let j = 0; j < root.h; j++) {
    let run = 0; for (let i = 0; i <= root.w; i++) {
      const on = i < root.w && C.lab[(root.y0 + j) * R.w + root.x0 + i] === root.id;
      if (on) { mask[j * root.w + i] = 1; run++; const q = ((root.Y + j) * W + root.X + i) * 4; if (d[q] + d[q + 1] + d[q + 2] < 390) { cr += d[q]; cg += d[q + 1]; cb += d[q + 2]; n++; } }
      else if (run) { runs.push(run); run = 0; }
    }
  }
  runs.sort((a, b) => a - b); const sw = runs[runs.length >> 1] || 1;
  const col = n ? [cr / n, cg / n, cb / n] : [17, 17, 17], sat = Math.max(...col) - Math.min(...col);
  const ux0 = Math.min(...keep.map((c) => c.X)), uy0 = Math.min(...keep.map((c) => c.Y)),
    ux1 = Math.max(...keep.map((c) => c.X + c.w)), uy1 = Math.max(...keep.map((c) => c.Y + c.h));
  const guess = matchFont(mask, root.w, root.h), rc = colorOf(C, root);
  return {
    capH: root.h, base: root.Y + root.h, tx: root.X, ink: { x: ux0, y: uy0, w: ux1 - ux0, h: uy1 - uy0 },
    bold: guess ? guess.b : sw / root.h > .13, guess, color: rc || (sat > 60 ? 'rgb(' + col.map(Math.round).join(',') + ')' : '#111111'),
  };
}
const gCanvas = document.createElement('canvas'), gx = gCanvas.getContext('2d', { willReadFrequently: true });
const glyphCache = {};
function glyph(L, f, b, h) { // 글자 L을 원래 글자와 같은 높이로 그려 비트맵을 얻는다
  const gk = L + '|' + f + '|' + b + '|' + h; if (gk in glyphCache) return glyphCache[gk];
  const fs = h / letterRatio(L, f, b), S = Math.ceil(h * 3 + 20); gCanvas.width = S; gCanvas.height = S;
  gx.font = (b ? 'bold ' : '') + fs + 'px ' + f; gx.fillStyle = '#000'; gx.fillText(L, 10, Math.ceil(h * 2));
  const px = gx.getImageData(0, 0, S, S).data; let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) if (px[(j * S + i) * 4 + 3] > 110) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j; }
  if (x1 < 0) return null; const w = x1 - x0 + 1, hh = y1 - y0 + 1, m = new Uint8Array(w * hh);
  for (let j = 0; j < hh; j++) for (let i = 0; i < w; i++) m[j * w + i] = px[((y0 + j) * S + x0 + i) * 4 + 3] > 110 ? 1 : 0;
  return (glyphCache[gk] = { m, w, h: hh });
}
function matchFont(mask, w, h) { // 원래 근음 글자와 후보 서체 7글자(A~G)를 겹쳐 가장 닮은 것을 고른다
  if (h < 8) return null; let best = null; const fx = cur.def && cur.def.f;
  const fl = fx ? [[cur.def.f]] : FONTS, bl = fx ? [!!cur.def.b] : [false, true];
  for (const [f] of fl) for (const b of bl) for (const L of 'ABCDEFG') {
    const g = glyph(L, f, b, h); if (!g) continue; const Wm = Math.max(w, g.w), Hm = Math.max(h, g.h); let I = 0, U = 0;
    for (let j = 0; j < Hm; j++) for (let i = 0; i < Wm; i++) {
      const a = i < w && j >= Hm - h ? mask[(j - (Hm - h)) * w + i] : 0, c = i < g.w && j >= Hm - g.h ? g.m[(j - (Hm - g.h)) * g.w + i] : 0;
      if (a && c) I++; if (a || c) U++;
    }
    const sc = U ? I / U : 0; if (!best || sc > best.sc) best = { f, b, L, sc };
  }
  return best && best.sc > .35 ? best : null;
}
function colorOf(C, c) { // 글자 잉크 중 중간 진하기 픽셀의 평균 색
  const d = cur.px, W = cur.W, P = [];
  for (let j = 0; j < c.h; j++) for (let i = 0; i < c.w; i++) if (C.lab[(c.y0 + j) * C.R.w + c.x0 + i] === c.id) { const q = ((c.Y + j) * W + c.X + i) * 4; P.push([.299 * d[q] + .587 * d[q + 1] + .114 * d[q + 2], d[q], d[q + 1], d[q + 2]]); }
  if (!P.length) return null; P.sort((a, b) => a[0] - b[0]); const i0 = Math.floor(P.length * .3), i1 = Math.max(i0 + 1, Math.ceil(P.length * .6)); let r = 0, g = 0, b = 0;
  for (let i = i0; i < i1; i++) { r += P[i][1]; g += P[i][2]; b += P[i][3]; } const k = i1 - i0; r /= k; g /= k; b /= k;
  const sat = Math.max(r, g, b) - Math.min(r, g, b), l = .299 * r + .587 * g + .114 * b;
  return sat > 45 || l > 80 ? 'rgb(' + [r, g, b].map(Math.round).join(',') + ')' : '#111111';
}
function rowColor(base, capH, x) { // 같은 줄에서 x에 가장 가까운 원래 코드 글자의 색
  const R = clampR({ x: 0, y: base - capH * 1.9, w: cur.W, h: capH * 2.8 }); if (R.h < 4) return null; const C = comps(R);
  const L = C.list.filter((c) => c.n >= 6 && c.h >= capH * .75 && c.h <= capH * 1.3 && c.w <= capH * 1.6 && c.w >= capH * .25 && c.x0 > 0 && c.y0 > 0 && c.y1 < R.h - 1 && Math.abs(c.Y + c.h - base) < capH * .35);
  if (!L.length) return null; const n = L.reduce((a, c) => (Math.abs(c.X - x) < Math.abs(a.X - x) ? c : a)); return colorOf(C, n);
}
function rowLetters(base, capH, onlyAG) { // 같은 줄에 있는 다른 원래 코드 글자들의 기준선
  const R = clampR({ x: 0, y: base - capH * 1.9, w: cur.W, h: capH * 2.8 }); if (R.h < 4) return []; const C = comps(R);
  return C.list.filter((c) => c.n >= 6 && c.h >= capH * .75 && c.h <= capH * 1.3 && c.w <= capH * 1.6 && c.x0 > 0 && c.y0 > 0 && c.y1 < R.h - 1 && (!onlyAG || isLetter(C, c))).map((c) => ({ base: c.Y + c.h, h: c.h }));
}
function findRow(r) { // 네모 주변에서 원래 코드 글자(A~G)가 늘어선 줄을 직접 찾는다
  const pad = Math.max(r.h * 1.5, cur.W * .03), R = clampR({ x: 0, y: r.y - pad, w: cur.W, h: r.h + pad * 2 }); if (R.h < 6) return null; const C = comps(R);
  const hMin = Math.max(8, r.h * .3), hMax = Math.max(r.h * 2.5, cur.W * .04), t = r.y + r.h * .85;
  const L = C.list.filter((c) => c.n >= 10 && c.h >= hMin && c.h <= hMax && c.w >= c.h * .3 && c.w <= c.h * 1.6 && c.y0 > 0 && c.y1 < R.h - 1 && Math.abs(c.Y + c.h - t) <= Math.max(r.h, c.h) * 1.1)
    .sort((p, q) => Math.abs(p.Y + p.h - t) - Math.abs(q.Y + q.h - t)).slice(0, 40).filter((c) => isLetter(C, c));
  if (!L.length) return null; const groups = [];
  L.forEach((c) => { const b = c.Y + c.h, g = groups.find((g) => Math.abs(g.b - b) <= g.h * .25 && Math.abs(g.h - c.h) <= g.h * .25); if (g) g.l.push(c); else groups.push({ b, h: c.h, l: [c] }); });
  groups.forEach((g) => { g.b = median(g.l.map((c) => c.Y + c.h)); g.h = median(g.l.map((c) => c.h)); g.d = Math.abs(g.b - t) / g.h - Math.min(3, g.l.length) * .15; });
  const g = groups.sort((p, q) => p.d - q.d)[0];
  if (!(cur.def && cur.def.f)) {
    const ms = g.l.slice(0, 5).map((c) => matchFont(maskOf(C, c), c.w, c.h)).filter((m) => m && m.sc > .55);
    if (ms.length) {
      const v = {}; ms.forEach((m) => { const k = m.f + '|' + m.b; v[k] = (v[k] || 0) + m.sc; }); const [f, b] = Object.keys(v).sort((x, y) => v[y] - v[x])[0].split('|');
      cur.def = { ...cur.def, f, b: b === 'true', auto: true };
    }
  }
  const std = rowStd(g.b, g.h);
  return std ? { capH: std.capH, base: std.base } : { capH: g.h, base: g.b };
}
const ratioCache = {};
function letterRatio(L, f, b) {
  const k = L + f + b; if (!ratioCache[k]) {
    gx.font = (b ? 'bold ' : '') + '100px ' + f; const m = gx.measureText(L);
    ratioCache[k] = ((m.actualBoundingBoxAscent || 72) + Math.max(0, m.actualBoundingBoxDescent || 0)) / 100;
  } return ratioCache[k];
}
function capRatio(f, b) { return letterRatio('H', f, b); }
function fontOf(e) { const L = e.root && /[A-G]/.test(e.root) ? e.root : 'H'; return (e.b ? 'bold ' : '') + (e.capH * e.s / letterRatio(L, e.f, e.b)) + 'px ' + e.f; }

/* ---------- 근음 뒤에 붙는 글자(m, 7, ♭, ♯ …)의 크기·높이·굵기를 원래 악보에서 배운다 ---------- */
function swOf(C, c) {
  const runs = []; for (let j = 0; j < c.h; j++) {
    let run = 0; for (let i = 0; i <= c.w; i++) {
      if (i < c.w && C.lab[(c.y0 + j) * C.R.w + c.x0 + i] === c.id) run++; else if (run) { runs.push(run); run = 0; }
    }
  } return runs.length ? median(runs) : 1;
}
function maskOf(C, c) { const m = new Uint8Array(c.w * c.h); for (let j = 0; j < c.h; j++) for (let i = 0; i < c.w; i++) m[j * c.w + i] = C.lab[(c.y0 + j) * C.R.w + c.x0 + i] === c.id ? 1 : 0; return m; }
function isLetter(C, c) { const r = matchFont(maskOf(C, c), c.w, c.h); return !!r && r.sc > .62; }
function isSlash(C, c) {
  const t = Math.max(1, Math.floor(c.h / 4)); let a = 0, na = 0, b = 0, nb = 0;
  for (let j = 0; j < c.h; j++) { if (j >= t && j < c.h - t) continue; for (let i = 0; i < c.w; i++) if (C.lab[(c.y0 + j) * C.R.w + c.x0 + i] === c.id) { if (j < t) { a += i; na++; } else { b += i; nb++; } } }
  return na > 0 && nb > 0 && (a / na - b / nb) > c.w * .5;
}
const SFXV = 4;
function matchChars(mask, w, h, chars) { // 원래 글자 조각이 ♭·♯인지 숫자인지 모양으로 가린다
  const f = (cur.def && cur.def.f) || FONTS[0][0]; let best = null;
  for (const b of [true, false]) for (const L of chars) {
    const g = glyph(L, f, b, h); if (!g) continue; const Wm = Math.max(w, g.w), Hm = Math.max(h, g.h); let I = 0, U = 0;
    for (let j = 0; j < Hm; j++) for (let i = 0; i < Wm; i++) { const a = i < w && j >= Hm - h ? mask[(j - (Hm - h)) * w + i] : 0, c = i < g.w && j >= Hm - g.h ? g.m[(j - (Hm - g.h)) * g.w + i] : 0; if (a && c) I++; if (a || c) U++; }
    const sc = U ? I / U : 0; if (!best || sc > best.sc) best = { L, sc };
  }
  return best;
}
function learnRow(base, capH) {
  if (!cur || !(capH > 5)) return; cur.def = cur.def || {};
  const s = cur.def.sfx = cur.def.sfx && cur.def.sfx.v === SFXV ? cur.def.sfx : { v: SFXV, d: [], m: [], r: [], q: [], a: [], ab: [], aw: [], sl: [], sr: [], ag: [], rows: [] };
  s.rows = s.rows.filter((v) => Array.isArray(v));
  if (s.rows.some(([b, h]) => Math.abs(b - base) < capH * .5 && Math.abs(h - capH) < capH * .15)) return; let found = 0;
  const R = clampR({ x: 0, y: base - capH * 1.6, w: cur.W, h: capH * 2.1 }); if (R.h < 6) return; const C = comps(R);
  const L = C.list.filter((c) => c.n >= 4 && c.y0 > 0 && c.y1 < R.h - 1 && c.w < capH * 2.5).sort((p, q) => p.X - q.X);
  const isRoot = (c) => Math.abs(c.h - capH) <= capH * .13 && Math.abs(c.Y + c.h - base) <= capH * .15 && c.w <= capH * 1.5 && c.w >= capH * .3 && !isSlash(C, c);
  for (let i = 0; i < L.length; i++) {
    const r = L[i]; if (!isRoot(r) || !isLetter(C, r)) continue; found++; const rs = swOf(C, r) / capH; let right = r.X + r.w;
    for (let j = i + 1; j < L.length; j++) {
      const c = L[j]; if (c.X - right > capH * .5) break;
      if (c.Y + c.h > base + capH * .35 || c.Y < base - capH * 1.35) continue;
      if (c.h >= capH * .8 && isSlash(C, c)) {
        s.sl.push((c.X - right) / capH); const nx = L.slice(j + 1).find((o) => o.h >= capH * .6 && o.X > c.X + c.w * .5);
        if (nx && nx.X - (c.X + c.w) < capH) s.sr.push((nx.X - (c.X + c.w)) / capH); break;
      }
      if (isRoot(c) && isLetter(C, c)) break;
      const pr = right; right = Math.max(right, c.X + c.w); if (c.n < 5 || c.h < capH * .2) continue;
      const rb = (base - (c.Y + c.h)) / capH, q = (swOf(C, c) / c.h) / rs;
      if (c.h >= capH * .45 && c.h <= capH * 1.5 && c.w <= c.h * .8) {
        const g = matchChars(maskOf(C, c), c.w, c.h, ['♭', '♯', '7', '6', '9', '4', '5', '2', '1', '3']);
        if (g && (g.L === '♭' || g.L === '♯') && g.sc > .4) { if (pr === r.X + r.w) s.ag.push((c.X - pr) / capH); s.a.push(c.h / capH); s.ab.push(rb); s.aw.push(swOf(C, c) / capH); continue; }
      }
      if (c.w > c.h * 1.2 && c.h < capH * .9 && Math.abs(rb) < .1) { s.m.push(c.h / capH); s.q.push(q); }
      else if (c.w <= c.h * .85 && rb > -.06 && c.h <= capH * 1.05) { s.d.push(c.h / capH); s.r.push(rb); s.q.push(q); }
    }
  }
  if (found) { s.rows.push([Math.round(base), Math.round(capH)]); if (s.rows.length > 60) s.rows.shift(); }
  ['d', 'm', 'r', 'q', 'a', 'ab', 'aw', 'sl', 'sr', 'ag'].forEach((k) => { if (s[k].length > 40) s[k] = s[k].slice(-40); });
}
function learnSheet(capH, force) { // 이 줄에서 배울 게 없으면 악보 전체에서 코드 줄을 찾아 배운다
  const s = cur.def && cur.def.sfx; if (!s || s.v !== SFXV) return; if (!force && (s.d.length || s.m.length || (s.full && Math.abs(s.full - capH) < capH * .15))) return; s.full = Math.round(capH);
  const C = comps({ x: 0, y: 0, w: cur.W, h: cur.H });
  const cand = C.list.filter((c) => Math.abs(c.h - capH) <= capH * .13 && c.w >= capH * .3 && c.w <= capH * 1.5 && c.n >= capH * capH * .08).sort((p, q) => (p.Y + p.h) - (q.Y + q.h));
  const groups = []; cand.forEach((c) => { const b = c.Y + c.h, g = groups[groups.length - 1]; if (g && b - g.b <= capH * .3) g.l.push(c); else groups.push({ b, l: [c] }); });
  for (const g of groups) {
    if (g.l.length < 3) continue; let ok = 0;
    for (const c of g.l.slice(0, 6)) if (isLetter(C, c)) ok++;
    if (ok >= Math.min(3, g.l.length) * .67) learnRow(median(g.l.map((c) => c.Y + c.h)), capH);
  }
}
function sfxStyle(f, b) {
  const s = cur && cur.def && cur.def.sfx; if (!s || s.v !== SFXV || (!s.d.length && !s.m.length && !s.a.length && !s.sl.length)) return null;
  const Hr = letterRatio('H', f, b) * 100, q = s.q.length ? median(s.q) : 1, sb = !!b && q > .72;
  gx.font = (sb ? 'bold ' : '') + '100px ' + f; const D = gx.measureText('7').actualBoundingBoxAscent || 70, X = gx.measureText('x').actualBoundingBoxAscent || 50;
  const md = s.d.length ? median(s.d) : 0, mm = s.m.length ? median(s.m) : 0, rise = s.r.length ? median(s.r) : 0;
  let kd = md ? md * Hr / D : 0, ko = mm ? mm * Hr / X : 0; if (!kd && !ko) kd = ko = 1; if (!kd) kd = ko; if (!ko) ko = rise > .15 ? 1 : kd;
  const fix = (k) => { k = Math.max(.4, Math.min(1.05, k)); return k > .85 ? 1 : k; };
  const acc = s.a.length ? { h: median(s.a), b: median(s.ab), sw: median(s.aw) } : { h: 0, b: 0, sw: 0 };
  const gv = (a, d, lo, hi) => (a.length ? Math.max(lo, Math.min(hi, median(a))) : d);   // 악보에서 잘못 배워 붙거나 벌어지지 않게
  return { kd: fix(kd), ko: fix(ko), rise: rise > .06 ? rise : 0, sb, acc, gap: { ag: gv(s.ag, .1, .06, .16), sl: gv(s.sl, .05, -.05, .14), sr: gv(s.sr, .05, -.05, .14) } };
}
function pretty(s) { return String(s).replace(/([A-G])b/g, '$1♭').replace(/#/g, '♯'); }
function autoColor(e) { return (e.capH && rowColor(e.base + (e.ov || 0), e.capH, e.src ? e.src.x : e.tx)) || '#111111'; }

/* ---------- 그리기 ---------- */
const patches = new WeakMap();
function patchOf(e) { // 원래 코드 글자 모양만 골라 주변 종이색으로 메운 조각 (오선·음표는 그대로)
  let p = patches.get(e); if (p) return p;
  const s = e.src, R = clampR({ x: s.x - 10, y: s.y - 10, w: s.w + 20, h: s.h + 20 }), C = comps(R), W = cur.W, d = cur.px;
  const ids = new Set(C.list.filter((c) => c.X >= s.x - 3 && c.Y >= s.y - 3 && c.X + c.w <= s.x + s.w + 3 && c.Y + c.h <= s.y + s.h + 3).map((c) => c.id));
  const kill = new Uint8Array(R.w * R.h), rad = Math.max(2, Math.round(e.capH / 14));
  for (let j = 0; j < R.h; j++) for (let i = 0; i < R.w; i++) if (ids.has(C.lab[j * R.w + i]))
    for (let v = -rad; v <= rad; v++) for (let u = -rad; u <= rad; u++) { const x = i + u, y = j + v; if (x >= 0 && y >= 0 && x < R.w && y < R.h) kill[y * R.w + x] = 1; }
  let br = 0, bg = 0, bb = 0, n = 0;
  for (let j = 0; j < R.h; j++) for (let i = 0; i < R.w; i++) { const k = ((R.y + j) * W + R.x + i) * 4; if (!kill[j * R.w + i] && C.lab[j * R.w + i] === 0) { br += d[k]; bg += d[k + 1]; bb += d[k + 2]; n++; } }
  br = n ? br / n : 255; bg = n ? bg / n : 255; bb = n ? bb / n : 255;
  const pc = document.createElement('canvas'); pc.width = R.w; pc.height = R.h; const pctx = pc.getContext('2d'), im = pctx.createImageData(R.w, R.h);
  for (let j = 0; j < R.h; j++) for (let i = 0; i < R.w; i++) {
    const k = ((R.y + j) * W + R.x + i) * 4, o = (j * R.w + i) * 4;
    if (kill[j * R.w + i]) { im.data[o] = br; im.data[o + 1] = bg; im.data[o + 2] = bb; } else { im.data[o] = d[k]; im.data[o + 1] = d[k + 1]; im.data[o + 2] = d[k + 2]; } im.data[o + 3] = 255;
  }
  pctx.putImageData(im, 0, 0); p = { cv: pc, x: R.x, y: R.y }; patches.set(e, p); return p;
}
const gswCache = {};
function glyphSw(ch, bold, fam) {
  const k = ch + bold + fam; if (k in gswCache) return gswCache[k]; gCanvas.width = gCanvas.height = 200;
  gx.font = (bold ? 'bold ' : '') + '100px ' + fam; gx.fillStyle = '#000'; gx.fillText(ch, 50, 140); const p = gx.getImageData(0, 0, 200, 200).data, runs = [];
  for (let j = 0; j < 200; j++) { let r = 0; for (let i = 0; i <= 200; i++) { if (i < 200 && p[(j * 200 + i) * 4 + 3] > 110) r++; else if (r) { runs.push(r); r = 0; } } }
  return (gswCache[k] = (runs.length ? median(runs) : 8) / 100);
}
// 글자의 실제 잉크 범위를 직접 그려서 잰다 (measureText 대신).
// iPad(Safari)에서 Arial에 없는 ♭·♯를 다른 서체에서 빌려 올 때 measureText가 글자 옆 빈 여백을 잘못 알려 줘서
// 근음과 ♭·♯ 사이가 벌어지던 문제를 막는다. 서체·굵기·글자별로 한 번만 재고 크기에 비례해 씀
const inkCache = {};
function inkOf(c, fontStr, text) {
  const mt = fontStr.match(/^(bold )?([\d.]+)px\s*(.*)$/);
  const m = c.measureText(text);
  if (!mt) return m;
  const bold = !!mt[1], fs = parseFloat(mt[2]), fam = mt[3], key = text + '|' + bold + '|' + fam;
  let v = inkCache[key];
  if (v === undefined) {
    const S = 120, w = S * ([...text].length + 2), h = S * 2, ox = S / 2, oy = Math.round(S * 1.4);
    gCanvas.width = w; gCanvas.height = h;
    gx.font = (bold ? 'bold ' : '') + S + 'px ' + fam; gx.fillStyle = '#000'; gx.textBaseline = 'alphabetic'; gx.textAlign = 'left';
    gx.fillText(text, ox, oy);
    const p = gx.getImageData(0, 0, w, h).data; let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (p[(j * w + i) * 4 + 3] > 60) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j; }
    v = inkCache[key] = x1 < 0 ? null : { l: (ox - x0) / S, r: (x1 + 1 - ox) / S, a: (oy - y0) / S, d: (y1 + 1 - oy) / S };
  }
  if (!v) return m;
  return { width: m.width, actualBoundingBoxLeft: v.l * fs, actualBoundingBoxRight: v.r * fs, actualBoundingBoxAscent: v.a * fs, actualBoundingBoxDescent: v.d * fs };
}
// 근음·/·베이스음은 원래 크기로, 그 뒤 m·숫자·♭♯는 이 악보에서 배운 크기·높이·굵기로 그린다
function chordText(c, t, x, y, f, b) {
  const base = c.font, mt = base.match(/([\d.]+)px\s*(.*)$/), fs = mt ? parseFloat(mt[1]) : 20, fam = mt ? mt[2] : 'Arial';
  const capA = inkOf(c, (/bold/.test(base) ? 'bold ' : '') + fs + 'px ' + fam, 'H').actualBoundingBoxAscent || fs * .7, st = sfxStyle(f, b) || { kd: 1, ko: 1, rise: 0, sb: !!b, acc: { h: 0, b: 0, sw: 0 } };
  const font = (k, bold) => (bold ? 'bold ' : '') + fs * k + 'px ' + fam, ch = [...t], cls = [];
  for (let i = 0; i < ch.length; i++) {
    const a = ch[i], p = ch[i - 1] || '', n = ch[i + 1] || '';
    if ((/[A-G]/.test(a) && (i === 0 || p === '/')) || a === '/') cls.push('R');
    else if (/[0-9+()]/.test(a)) cls.push('D');
    else if (/[♭♯#]/.test(a) || (a === 'b' && (/[A-G]/.test(p) || /[0-9]/.test(n)))) cls.push(cls[i - 1] === 'R' && /[A-G]/.test(p) ? 'O' : /[0-9]/.test(n) ? 'D' : 'O');
    else cls.push('O');
  }
  const G = st.gap || { ag: .1, sl: .05, sr: .05 }; let pen = x, ink = x, tg = null, i = 0;
  while (i < ch.length) {
    const k0 = cls[i], k = k0 === 'R' ? 1 : k0 === 'D' ? st.kd : st.ko, bold = k0 === 'R' ? !!b : st.sb, yy = y - (k0 === 'D' ? st.rise * capA : 0);
    let fnow = font(k, bold); c.font = fnow;
    const M = (txt) => inkOf(c, fnow, txt);
    if (ch[i] === '♭' || ch[i] === '♯') {
      const A = st.acc || {}, own = k0 === 'O' && A.h > 0; let m = M(ch[i]); const H0 = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) || capA;
      const kk = (own ? A.h * capA : capA * k) / H0, fz = fs * k * kk; fnow = font(k * kk, bold); c.font = fnow; m = M(ch[i]);
      const by = yy - (own ? A.b * capA : 0) - m.actualBoundingBoxDescent, tSw = own && A.sw ? A.sw * capA : capA * k * (bold ? .15 : .09);
      const lw = Math.max(0, tSw - glyphSw(ch[i], bold, fam) * fz), left = (i ? ink + G.ag * capA : pen) + lw / 2, dx = left + m.actualBoundingBoxLeft;
      c.fillText(ch[i], dx, by); if (lw > .6) { c.lineWidth = lw; c.lineJoin = 'round'; c.strokeStyle = c.fillStyle; c.strokeText(ch[i], dx, by); }
      ink = pen = left + m.actualBoundingBoxLeft + m.actualBoundingBoxRight + lw / 2; tg = Math.max(G.ag, .12); i++; continue;
    }
    if (ch[i] === '/') {
      const m = M('/'), left = i ? ink + G.sl * capA : pen; c.fillText('/', left + m.actualBoundingBoxLeft, yy);
      ink = pen = left + m.actualBoundingBoxLeft + m.actualBoundingBoxRight; tg = G.sr; i++; continue;
    }
    let run = ''; while (i < ch.length && cls[i] === k0 && !/[♭♯/]/.test(ch[i])) { run += ch[i]; i++; }
    const m = M(run), dx = tg !== null ? ink + tg * capA + m.actualBoundingBoxLeft : pen;
    c.fillText(run, dx, yy); ink = dx + m.actualBoundingBoxRight; pen = dx + m.width; tg = null;
  }
  c.font = base; return pen - x;
}
function paint(c, e) {
  if (e.src) { const p = patchOf(e); c.drawImage(p.cv, p.x, p.y); }               // 원래 코드 글자만 지움
  else if (!e.t || !e.capH) { c.fillStyle = '#fff'; c.fillRect(e.x, e.y, e.w, e.h); } // 글자를 못 찾은 자리는 네모 전체를 흰색으로
  if (!e.t) return; const t = pretty(e.t);
  if (e.capH) {
    c.font = fontOf(e); c.fillStyle = e.c; c.textBaseline = 'alphabetic'; c.textAlign = 'left';
    if (e.sx && e.sx !== 1) { c.save(); c.translate(e.tx, e.base); c.scale(e.sx, 1); chordText(c, t, 0, 0, e.f, e.b); c.restore(); }
    else chordText(c, t, e.tx, e.base, e.f, e.b);
  } else { const fs = e.h * (e.s || .78); c.font = 'bold ' + fs + 'px ' + (e.f || FONTS[0][0]); c.fillStyle = e.c; c.textBaseline = 'middle'; c.fillText(t, e.x + e.h * .08, e.y + e.h / 2, e.w); }
}
function cleanCanvas(d) { // 수정 표시 없이 그 쪽의 완성본을 그린다
  const keep = cur; cur = d; const c = document.createElement('canvas'); c.width = d.W; c.height = d.H; const x = c.getContext('2d');
  x.drawImage(d.img, 0, 0); d.edits.forEach((e) => paint(x, e)); cur = keep; return c;
}

/* ---------- 고치기 ---------- */
function rect(d) { return { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) }; }
function hit(p, pad) { for (let i = cur.edits.length - 1; i >= 0; i--) { const e = cur.edits[i]; if (p.x >= e.x - pad && p.x <= e.x + e.w + pad && p.y >= e.y - pad && p.y <= e.y + e.h + pad) return i; } return -1; }
function snapBase(e, skip) { // 같은 줄의 원래 코드 글자들과 다른 수정 코드의 바닥선 중앙값에 맞춘다
  const raw = e.base + (e.ov || 0), tol = e.capH * .6, c = [];
  cur.edits.forEach((o, i) => { if (i !== skip && o.capH) { const ob = o.base + (o.ov || 0); if (Math.abs(ob - raw) < tol) c.push(ob); } });
  rowLetters(raw, e.capH).forEach((l) => { if (Math.abs(l.base - raw) < tol) c.push(l.base); });
  return c.length ? median(c) - (e.ov || 0) : null;
}
// ---- 코드 글자 덩어리 찾기: 네모가 코드를 자르지 않게 ----
function chordSpan() { return Math.max(40, cur.W * 0.06); }
// 영역 안의 글자 조각들 (오선처럼 긴 줄·영역 가장자리에 걸린 것은 빼기)
function partsIn(R, s) {
  return comps(R).list.filter((c) => c.n >= 4 && c.w < s * 1.5 && c.h < s && c.x0 > 0 && c.x1 < R.w - 1 && c.y0 > 0 && c.y1 < R.h - 1);
}
// 시작 조각들에서 옆으로 붙은 같은 줄 글자를 붙여 나가 코드 하나를 만든다.
// 작은 글자(7, m, ♯)에서 시작해도 큰 근음까지 잡히게, 덩어리가 커질수록 기준 높이(hRef)도 키운다
function growChord(L, seeds) {
  const used = new Set(seeds);
  let x0 = Math.min(...seeds.map((c) => c.X)), y0 = Math.min(...seeds.map((c) => c.Y));
  let x1 = Math.max(...seeds.map((c) => c.X + c.w)), y1 = Math.max(...seeds.map((c) => c.Y + c.h));
  let hRef = Math.max(6, ...seeds.map((c) => c.h)), grew = true;
  while (grew) {
    grew = false;
    for (const c of L) {
      if (used.has(c)) continue;
      const ov = Math.min(y1, c.Y + c.h) - Math.max(y0, c.Y);                  // 위아래로 겹치는 정도
      const gap = Math.max(c.X - x1, x0 - (c.X + c.w));                        // 옆 간격 (겹치면 음수)
      const near = gap < Math.max(4, hRef * 0.6);
      const sameRow = ov > Math.min(y1 - y0, c.h) * 0.25 && c.Y > y0 - hRef * 1.2 && c.Y + c.h < y1 + hRef * 1.2;
      if (near && sameRow && c.h < hRef * 2.4) {
        used.add(c); x0 = Math.min(x0, c.X); y0 = Math.min(y0, c.Y); x1 = Math.max(x1, c.X + c.w); y1 = Math.max(y1, c.Y + c.h);
        hRef = Math.max(hRef, c.h); grew = true;
      }
    }
  }
  return { x0, y0, x1, y1, hRef };
}
// 코드 둘레 여백: 넉넉하게, 특히 왼쪽·위는 더 (글자 높이 기준)
function padBox(g) {
  const lt = Math.max(8, g.hRef * 0.45), rb = Math.max(5, g.hRef * 0.3);
  const x = Math.max(0, g.x0 - lt), y = Math.max(0, g.y0 - lt);
  return { x, y, w: Math.min(cur.W, g.x1 + rb) - x, h: Math.min(cur.H, g.y1 + rb) - y };
}
// 누른 자리의 코드(예: Am7, C/E, D/F♯)를 찾아 그 둘레 네모를 돌려준다 (없으면 null)
function findChordAt(p) {
  const s = chordSpan();
  const R = clampR({ x: p.x - s * 2.5, y: p.y - s, w: s * 5, h: s * 2 });
  if (R.w < 4 || R.h < 4) return null;
  const L = partsIn(R, s);
  const dist = (c) => Math.hypot(Math.max(c.X - p.x, 0, p.x - (c.X + c.w)), Math.max(c.Y - p.y, 0, p.y - (c.Y + c.h)));
  let best = null, bd = 1e9;
  for (const c of L) { const d = dist(c); if (d < bd) { bd = d; best = c; } }
  if (!best || bd > s * 0.5) return null;
  const g = growChord(L, [best]);
  if (g.x1 - g.x0 > g.hRef * 9) return null;   // 너무 길면 코드가 아님 (가사·음표 줄)
  return padBox(g);
}
// 직접 그린 네모가 코드 글자에 걸쳐 있으면, 그 코드 전체가 들어가게 네모를 넓힌다 (잘리지 않게)
function snapRect(r) {
  const s = chordSpan();
  const R = clampR({ x: r.x - s * 2, y: r.y - s, w: r.w + s * 4, h: r.h + s * 2 });
  if (R.w < 4 || R.h < 4) return r;
  const L = partsIn(R, s);
  const hits = L.filter((c) => c.X < r.x + r.w && c.X + c.w > r.x && c.Y < r.y + r.h && c.Y + c.h > r.y);
  if (!hits.length) return r;   // 빈 자리 (새 코드 넣기)
  const g = growChord(L, hits);
  if (g.x1 - g.x0 > Math.max(r.w * 1.5, g.hRef * 12)) return r;
  const b = padBox(g), x0 = Math.min(r.x, b.x), y0 = Math.min(r.y, b.y);
  return { x: x0, y: y0, w: Math.max(r.x + r.w, b.x + b.w) - x0, h: Math.max(r.y + r.h, b.y + b.h) - y0 };
}
// 시험용: 미리보기에서 코드 찾기를 확인할 때만 씀
export function _testFindChordAt(doc, x, y) { const keep = cur; cur = doc; try { return findChordAt({ x, y }); } finally { cur = keep; } }
export function _testSnapRect(doc, r) { const keep = cur; cur = doc; try { return snapRect(r); } finally { cur = keep; } }
function makeEdit(r) {
  const a = analyze(r); let e; const def = cur.def || {};
  if (a) { // 원래 코드 자리: 그 글자의 높이·바닥선을 그대로 쓴다
    if (!def.f && a.guess && a.guess.sc > .55) { cur.def = { ...cur.def, f: a.guess.f, b: a.guess.b, auto: true }; def.f = a.guess.f; def.b = a.guess.b; }
    learnRow(a.base, a.capH); learnSheet(a.capH);
    const L = a.guess ? a.guess.L : 'H', f = def.f || (a.guess ? a.guess.f : FONTS[0][0]), b = def.b !== undefined ? def.b : a.bold;
    gx.font = (b ? 'bold ' : '') + '100px ' + f; const ov = Math.max(0, gx.measureText(L).actualBoundingBoxDescent || 0) / 100 * (a.capH / letterRatio(L, f, b));
    e = {
      x: Math.min(r.x, a.ink.x - 2), y: Math.min(r.y, a.ink.y - 2), w: 0, h: 0, t: '', s: 1, capH: a.capH, base: a.base - ov, ov, tx: a.tx, root: L,
      f, b, c: a.color, auto: true, src: a.ink, guess: a.guess ? a.guess.L : '',
    };
    e.w = Math.max(r.x + r.w, a.ink.x + a.ink.w + 2) - e.x; e.h = Math.max(r.y + r.h, a.ink.y + a.ink.h + 2) - e.y;
    return e;
  }
  // 빈 자리: 같은 줄에서 고친 코드, 없으면 같은 줄 원래 코드 글자들의 높이·바닥선을 따른다
  const row = cur.edits.filter((o) => o.capH && o.base > r.y - r.h * .3 && o.base < r.y + r.h * 1.6)
    .sort((p, q) => Math.abs(p.base - (r.y + r.h)) - Math.abs(q.base - (r.y + r.h)))[0];
  const near = row || cur.edits.find((o) => o.capH);
  let capH, base, ov = 0, root = 'H'; const ref = findRow(r);
  if (ref) { capH = ref.capH; base = ref.base; learnRow(base, capH); learnSheet(capH); }
  else if (row) { capH = row.capH; base = row.base; ov = row.ov || 0; root = row.root || 'H'; learnRow(base + ov, capH); learnSheet(capH); }
  else {
    const done = cur.edits.filter((o) => o.capH), gH = done.length ? median(done.map((o) => o.capH)) : r.h * .6;
    let ls = rowLetters(r.y + r.h * .8, gH, true).filter((l) => l.base > r.y && l.base < r.y + r.h * 1.6); if (!ls.length) ls = rowLetters(r.y + r.h * .8, gH).filter((l) => l.base > r.y && l.base < r.y + r.h * 1.6);
    if (ls.length) { capH = median(ls.map((l) => l.h)); base = median(ls.map((l) => l.base)); } else { capH = gH; base = r.y + r.h * .85; }
    if (ls.length || done.length) { learnRow(base, capH); learnSheet(capH); }
  }
  const df = cur.def || {};
  return {
    ...r, t: '', s: 1, capH, base, ov, tx: r.x + 2, root, f: df.f || (near ? near.f : FONTS[0][0]), b: df.b !== undefined ? df.b : (near ? near.b : true),
    c: rowColor(base + ov, capH, r.x) || (near ? near.c : '#111111'), auto: true, src: null, snap: !!(row || ref),
  };
}

/* ---------- 전체 점검·맞추기: 모든 수정 코드를 원래 코드 기준으로 한꺼번에 정리 ---------- */
function rowStd(base, capH) { // 이 줄 원래 코드 글자(A~G)의 평평한 글자 높이(H 기준)와 바닥선
  const R = clampR({ x: 0, y: base - capH * 1.9, w: cur.W, h: capH * 2.8 }); if (R.h < 4) return null; const C = comps(R), caps = [], bases = [];
  for (const c of C.list) {
    if (c.n < 6 || c.h < capH * .7 || c.h > capH * 1.35 || c.w > capH * 1.6 || c.w < capH * .25 || c.x0 <= 0 || c.y0 <= 0 || c.y1 >= R.h - 1 || Math.abs(c.Y + c.h - base) > capH * .45) continue;
    const r = matchFont(maskOf(C, c), c.w, c.h); if (!r || r.sc < .62) continue;
    const rL = letterRatio(r.L, r.f, r.b), rH = letterRatio('H', r.f, r.b); gx.font = (r.b ? 'bold ' : '') + '100px ' + r.f;
    const dR = Math.max(0, gx.measureText(r.L).actualBoundingBoxDescent || 0) / 100;
    caps.push(c.h * rH / rL); bases.push(c.Y + c.h - c.h * dR / rL);
  }
  return caps.length ? { capH: median(caps), base: median(bases), n: caps.length } : null;
}
const mctx = document.createElement('canvas').getContext('2d');
function chordWidth(e) { mctx.font = fontOf(e); return chordText(mctx, pretty(e.t), -9999, -9999, e.f, e.b) * (e.sx || 1); }
function fitRow(d, groups, rep) { // 옆 코드와 겹치면: 오른쪽으로 살짝 → 가로로 좁히기(85%) → 전체 크기 줄이기(60%)
  const bad = [];
  groups.forEach((g) => {
    const capH = median(g.map((e) => e.capH)), base = median(g.map((e) => e.base)), gap = capH * .4, warn = capH * .35;
    const R = clampR({ x: 0, y: base - capH * 1.6, w: cur.W, h: capH * 2.1 }); if (R.h < 4) return;
    const inSrc = (c) => d.edits.some((e) => e.src && c.X >= e.src.x - 3 && c.X + c.w <= e.src.x + e.src.w + 3 && c.Y >= e.src.y - 3 && c.Y + c.h <= e.src.y + e.src.h + 3);
    const items = comps(R).list.filter((c) => c.n >= 6 && c.h >= capH * .45 && c.h <= capH * 1.6 && c.w < capH * 2 && c.y0 > 0 && c.y1 < R.h - 1 && Math.abs(c.Y + c.h - base) < capH * .5 && !inSrc(c))
      .map((c) => ({ x0: c.X, x1: c.X + c.w, e: null }));
    g.forEach((e) => items.push({ x0: e.tx, x1: e.tx + chordWidth(e), e }));
    items.sort((a, b) => a.x0 - b.x0); let prev = null;
    items.forEach((it, i) => {
      if (!it.e) { prev = prev === null ? it.x1 : Math.max(prev, it.x1); return; }
      const e = it.e, next = items.slice(i + 1).find((o) => o.x0 > it.x0), nx = next ? next.x0 : cur.W - capH * .2; let left = e.tx;
      if (prev !== null && left < prev + gap) { const want = prev + gap; if (want - left <= capH * 1.2 && want + capH < nx) left = want; }
      const avail = nx - gap - left, w0 = chordWidth(e);
      if (w0 > avail && avail > 0) { const sx = Math.max(.85, avail / w0); e.sx = sx; if (w0 * sx > avail) e.s = Math.max(.6, avail / (w0 * sx)); rep.fit.push(e.t); }
      if (left !== e.tx) { e.x += left - e.tx; e.tx = left; rep.moved++; }
      const w = chordWidth(e); if (left + w > nx - warn || (prev !== null && left < prev + warn)) bad.push(e);
      prev = prev === null ? left + w : Math.max(prev, left + w);
    });
  });
  return bad;
}
function checkDoc(d, rep) {
  const keep = cur; cur = d; const E = d.edits.filter((e) => e.capH && e.t); if (!E.length) { cur = keep; return; }
  d.hist.push(JSON.stringify(d.edits));
  if (!(d.def && d.def.f)) for (const e of E) { findRow({ x: 0, y: e.y, w: cur.W, h: e.h }); if (d.def && d.def.f) break; }
  // 1) 붙은 글자(m·7·♭) 모양과 간격을 악보 전체 코드 줄에서 다시 배운다
  d.def = d.def || {}; delete d.def.sfx; E.forEach((e) => learnRow(e.base, e.capH)); learnSheet(median(E.map((e) => e.capH)), true);
  rep.rows += (d.def.sfx ? d.def.sfx.rows.length : 0);
  // 2) 서체·굵기는 악보 하나에 하나로
  const vote = (a) => { const m = {}; a.forEach((v) => { m[v] = (m[v] || 0) + 1; }); return Object.keys(m).sort((x, y) => m[y] - m[x])[0]; };
  const f = d.def.f || vote(E.map((e) => e.f)), b = d.def.b !== undefined ? !!d.def.b : vote(E.map((e) => String(!!e.b))) === 'true'; d.def.f = f; d.def.b = b;
  // 3) 줄별로 묶어 그 줄 원래 코드 기준에 맞춘다
  const sorted = [...E].sort((p, q) => p.base - q.base), groups = [];
  sorted.forEach((e) => { const g = groups[groups.length - 1]; if (g && Math.abs(e.base - median(g.map((o) => o.base))) < e.capH * .6) g.push(e); else groups.push([e]); });
  const stds = groups.map((g) => rowStd(median(g.map((o) => o.base)), median(g.map((o) => o.capH))));
  const okCaps = stds.filter(Boolean).map((t) => t.capH), sheetCap = okCaps.length ? median(okCaps) : null;
  groups.forEach((g, gi) => {
    let t = stds[gi];
    if (!t) { const y0 = Math.min(...g.map((e) => e.y)), y1 = Math.max(...g.map((e) => e.y + e.h)); t = findRow({ x: 0, y: y0, w: cur.W, h: y1 - y0 }); if (t) stds[gi] = t; }
    if (!t) { rep.noref += g.length; t = { capH: sheetCap || median(g.map((o) => o.capH * (o.s || 1))), base: median(g.map((o) => o.base)) }; }
    g.forEach((e) => {
      const oldH = e.capH * (e.s || 1) * letterRatio('H', e.f, e.b) / letterRatio(e.root && /[A-G]/.test(e.root) ? e.root : 'H', e.f, e.b);
      if (Math.abs(oldH - t.capH) > t.capH * .02) rep.size++;
      if (Math.abs(e.base - t.base) > Math.max(1, t.capH * .03)) rep.base++;
      if (e.f !== f || !!e.b !== b) rep.font++;
      const dy = t.base - e.base; e.y += dy; e.capH = t.capH; e.base = t.base; e.s = 1; e.sx = 1; e.root = 'H'; e.ov = 0; e.snap = true; e.f = f; e.b = b;
      if (e.auto) { const nc = autoColor(e); if (nc !== e.c) rep.color++; e.c = nc; }
      rep.n++;
    });
  });
  fitRow(d, groups, rep).forEach((e) => { warns.add(e); rep.over.push(e.t); });
  store(); cur = keep;
}

/* =====================================================================
   쪽 불러오기·저장 (이 앱의 사진 보관함)
   ===================================================================== */
function timeLimit(p, ms, msg) { return Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]); }
async function bitmap(blob) {
  if (window.createImageBitmap) { try { return await timeLimit(createImageBitmap(blob), 20000, '사진을 여는 데 너무 오래 걸립니다'); } catch (e) { /* 아래 방법으로 */ } }
  const u = URL.createObjectURL(blob), im = new Image();
  try { im.src = u; await timeLimit(im.decode(), 20000, '사진을 여는 데 너무 오래 걸립니다'); } finally { URL.revokeObjectURL(u); }
  return im;
}
// 보관함에서 꺼낸 사진을 같은 기록에 다시 넣으면 iPad(Safari)에서 나중에 못 읽는 일이 있어, 내용을 새로 복사해서 넣는다
async function copyBlob(blob) { return new Blob([await blob.arrayBuffer()], { type: blob.type || 'image/jpeg' }); }
// 쪽 하나를 불러온다: 마지막으로 고친 사진 그대로. canvas: 픽셀을 읽을 그림판 (화면용 그림판을 같이 써서 메모리를 아낌)
async function loadDoc(id, canvas) {
  const rec = await db.getImage(id);
  if (!rec) return null;
  const img = await bitmap(rec.blob);
  const W = img.width, H = img.height;
  canvas.width = W; canvas.height = H;
  const x = canvas.getContext('2d');
  if (!x) throw new Error('아이패드 메모리가 모자랍니다. 앱을 완전히 닫았다가 다시 열어 주세요.');
  x.drawImage(img, 0, 0);
  const px = x.getImageData(0, 0, W, H).data;
  return { id, img, W, H, px, edits: [], def: rec.fix && rec.fix.def ? { ...rec.fix.def, f: fontName(rec.fix.def.f) } : null, hist: [], dirty: false, hadOrig: !!rec.orig, blob: rec.blob };
}
function freeDoc(d) { if (!d) return; try { d.img.close && d.img.close(); } catch (e) { /* 무시 */ } d.px = null; }
// 이번에 고친 것을 마지막 사진 위에 그려 저장. 원본(orig)은 처음 고칠 때 한 번만 따로 둔다
async function saveDoc(d) {
  if (!d || !d.dirty) return false;
  d.dirty = false;
  const live = d.edits.filter((e) => !e.nw);
  if (!live.length) return false;
  const rec = await db.getImage(d.id); if (!rec) return false;
  const c = cleanCanvas({ ...d, edits: live });
  const blob = await toBlob(c, QUALITY, keepType(rec.blob && rec.blob.type));
  const ex = await extras(c);
  c.width = c.height = 0;
  const orig = await copyBlob(rec.orig || rec.blob);
  await db.putImage({ ...rec, blob, ...ex, w: d.W, h: d.H, orig, fix: { def: d.def } });
  d.hadOrig = true; d.blob = blob;
  return true;
}
// 완전히 처음 사진으로 (고친 것이 모두 사라짐)
async function restoreOrig(id) {
  const rec = await db.getImage(id); if (!rec || !rec.orig) return false;
  const { orig, fix, ...rest } = rec;
  const ob = await copyBlob(orig);
  const bm = await bitmap(ob);
  const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height;
  c.getContext('2d').drawImage(bm, 0, 0);
  const ex = await extras(c);
  await db.putImage({ ...rest, blob: ob, ...ex, w: bm.width, h: bm.height });
  c.width = c.height = 0; try { bm.close && bm.close(); } catch (e) { /* 무시 */ }
  return true;
}

/* =====================================================================
   화면
   ===================================================================== */
const ICON = {
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
  fit: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
};

/**
 * ids: 이 곡의 사진 id들(쪽 순서), start: 처음 열 쪽, title: 곡 제목
 * onClose(changedIds): 닫힌 뒤 바뀐 사진 id 목록
 */
export function openChordFix({ ids, start = 0, title = '', onClose }) {
  const root = document.createElement('div');
  root.className = 'chordfix';
  root.innerHTML = `
    <div class="cftop">
      <div class="cfnav ${ids.length > 1 ? '' : 'hidden'}">
        <button class="cfb icon" data-act="pprev" aria-label="앞 쪽">${ICON.prev}</button>
        <span class="cfpage"></span>
        <button class="cfb icon" data-act="pnext" aria-label="다음 쪽">${ICON.next}</button>
      </div>
      <div class="cftitle"></div>
      <button class="cfb" data-act="orig">원본으로</button>
      <button class="cfb primary" data-act="done">완료</button>
    </div>
    <div class="cfstage">
      <canvas></canvas>
      <div class="cfzoom">
        <button class="cfb icon" data-act="zin" aria-label="크게">${ICON.plus}</button>
        <button class="cfb icon" data-act="zout" aria-label="작게">${ICON.minus}</button>
        <button class="cfb icon" data-act="zfit" aria-label="폭에 맞추기">${ICON.fit}</button>
      </div>
      <div class="cfbusy hidden"><div></div></div>
    </div>
    <div class="cfreport hidden"><button class="cfb icon cfx" data-act="rclose" aria-label="닫기">✕</button><div></div></div>
    <div class="cfpanel">
      <div class="cfinfo"></div>
      <div class="cfrow">
        <input class="cftxt" type="text" placeholder="새 코드 (예: G7, Bb/D)" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">
        <button class="cfb" data-act="erase">코드 지우기</button>
        <button class="cfb" data-act="smaller">글자 −</button>
        <button class="cfb" data-act="bigger">글자 +</button>
        <button class="cfb" data-act="bold">굵게</button>
        <button class="cfb" data-act="del">이 수정 빼기</button>
      </div>
      <div class="cffontrow"><canvas class="cforig" width="240" height="88"></canvas><div class="cffonts"></div></div>
      <div class="cfrow">
        <button class="cfb" data-act="undo">되돌리기</button>
        <span class="grow"></span>
        <button class="cfb" data-act="check">전체 점검·맞추기</button>
      </div>
    </div>`;
  document.body.appendChild(root);
  // 길게 누를 때 iPad가 글자 선택이나 메뉴를 띄우지 않게 (입력칸은 빼고)
  const noSel = (e) => { if (!e.target.closest || !e.target.closest('input')) e.preventDefault(); };
  root.addEventListener('selectstart', noSel);
  root.addEventListener('contextmenu', noSel);

  const $ = (s) => root.querySelector(s);
  const stage = $('.cfstage'), cv = $('.cfstage canvas'), ctx = cv.getContext('2d'), txt = $('.cftxt');
  const busyEl = $('.cfbusy'), report = $('.cfreport');
  $('.cftitle').textContent = title;

  let pos = Math.max(0, Math.min(start, ids.length - 1));
  let sel = -1, drag = null, pinch = null, typed = false, penSeen = false, penDown = false, closed = false;
  const view = { k: 1, x: 0, y: 0 };
  const ptrs = new Map();
  const changed = new Set();

  function busy(text) { busyEl.firstElementChild.textContent = text || ''; busyEl.classList.toggle('hidden', !text); }
  // '저장 중…' 같은 글이 먼저 화면에 그려지게 한 박자 쉼 (화면이 가려져 있어도 멈추지 않게 시간 제한)
  const frame = () => new Promise((ok) => { let d = false; const go = () => { if (!d) { d = true; setTimeout(ok, 0); } }; requestAnimationFrame(go); setTimeout(go, 60); });

  /* ---- 보기 (확대·이동) ---- */
  function applyView() { cv.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`; }
  function kRange() { const w = stage.clientWidth, h = stage.clientHeight; const fitAll = Math.min(w / cur.W, h / cur.H); return [fitAll * .8, Math.max(2.5, (w / cur.W) * 6)]; }
  function clampView() {
    const w = stage.clientWidth, h = stage.clientHeight, iw = cur.W * view.k, ih = cur.H * view.k, m = 80;
    view.x = iw <= w ? Math.max(Math.min(view.x, w - iw), 0) : Math.min(m, Math.max(w - iw - m, view.x));
    view.y = ih <= h ? Math.max(Math.min(view.y, h - ih), 0) : Math.min(m, Math.max(h - ih - m, view.y));
  }
  function fitWidth() { const w = stage.clientWidth; view.k = (w - 16) / cur.W; view.x = 8; view.y = 8; clampView(); applyView(); draw(); }
  function zoomAt(sx, sy, k) {
    const [lo, hi] = kRange(); k = Math.max(lo, Math.min(hi, k));
    const ix = (sx - view.x) / view.k, iy = (sy - view.y) / view.k;
    view.k = k; view.x = sx - ix * k; view.y = sy - iy * k; clampView(); applyView(); draw();
  }
  function pt(ev) { const r = stage.getBoundingClientRect(); return { x: (ev.clientX - r.left - view.x) / view.k, y: (ev.clientY - r.top - view.y) / view.k }; }
  // 고르고 있는 네모가 화면(키보드 위)에 보이게 악보를 옮긴다
  function reveal() {
    const e = cur && cur.edits[sel]; if (!e) return;
    const w = stage.clientWidth, h = stage.clientHeight, k = view.k;
    const x0 = view.x + e.x * k, y0 = view.y + e.y * k, x1 = x0 + e.w * k, y1 = y0 + e.h * k, m = 24;
    let dx = 0, dy = 0;
    if (y1 > h - m || y0 < m) dy = h * .4 - (y0 + y1) / 2;
    if (x1 > w - m || x0 < m) dx = w / 2 - (x0 + x1) / 2;
    if (dx || dy) { view.x += dx; view.y += dy; clampView(); applyView(); }
  }

  /* ---- 그리기 ---- */
  function draw() {
    if (!cur) return;
    ctx.drawImage(cur.img, 0, 0);
    cur.edits.forEach((e) => paint(ctx, e));
    const lw = Math.max(1.5, 2.5 / view.k);
    cur.edits.forEach((e, i) => {
      ctx.lineWidth = lw; ctx.strokeStyle = i === sel ? '#1d5fd8' : 'rgba(29,95,216,.45)';
      ctx.setLineDash(i === sel ? [] : [8 / view.k, 6 / view.k]);
      if (warns.has(e) && i !== sel) { ctx.strokeStyle = '#d0312d'; ctx.setLineDash([]); ctx.lineWidth = lw * 1.6; }
      ctx.strokeRect(e.x, e.y, e.w, e.h); ctx.setLineDash([]);
    });
    if (drag && drag.mode === 'new') { const r = rect(drag); ctx.strokeStyle = '#1d5fd8'; ctx.lineWidth = lw; ctx.strokeRect(r.x, r.y, r.w, r.h); }
  }
  function sync() {
    const e = cur && cur.edits[sel];
    root.classList.toggle('picked', !!e);
    ['erase', 'smaller', 'bigger', 'bold', 'del'].forEach((a) => { $(`[data-act=${a}]`).disabled = !e; });
    txt.disabled = !e;
    if (document.activeElement !== txt || !e) txt.value = e ? e.t : '';
    $('[data-act=bold]').classList.toggle('on', !!(e && e.b));
    $('[data-act=undo]').disabled = !(cur && cur.hist.length);
    $('[data-act=orig]').disabled = !(cur && (cur.edits.length || cur.hadOrig));
    $('[data-act=pprev]').disabled = pos === 0;
    $('[data-act=pnext]').disabled = pos === ids.length - 1;
    $('.cfpage').textContent = `${pos + 1}/${ids.length}쪽`;
    $('.cfinfo').textContent = !e
      ? (penSeen ? '펜슬로 바꿀 코드를 톡 찍거나 네모로 감싸세요. 손가락으로 밀면 악보가 움직이고, 두 손가락으로 확대합니다.'
        : '손가락으로 밀면 악보가 움직입니다. 바꿀 코드를 손가락으로 잠깐 누르고 있으면 그 코드가 골라집니다 (누른 채 끌면 직접 네모를 그립니다).')
      : !e.t ? (e.nw ? '새 코드를 쓰고 완료(Enter)를 누르세요. 지우기만 하려면 [코드 지우기].' : '이 자리의 코드를 지웁니다 (오선·음표는 그대로).')
        : e.capH ? '원래 코드에 맞춤: 글자 높이 ' + Math.round(e.capH) + 'px' + (e.b ? ', 굵게' : '') + (e.snap ? ', 줄 높이 맞춤' : '') + (e.guess ? ', 원래 글자 ' + e.guess + ' 인식' : '') : '';
    drawFonts(e);
  }
  function drawFonts(e) {
    const oc = $('.cforig'), o = oc.getContext('2d'), box = $('.cffonts');
    o.clearRect(0, 0, oc.width, oc.height); box.innerHTML = '';
    $('.cffontrow').classList.toggle('hidden', !(e && e.capH));
    if (!e || !e.capH) return;
    if (e.src) { const s = e.src, k = Math.min(70 / s.h, 220 / s.w); o.drawImage(cur.img, s.x, s.y, s.w, s.h, 10, 9, s.w * k, s.h * k); }
    else { o.fillStyle = '#5b6270'; o.font = '22px sans-serif'; o.fillText('(빈 자리에 새 코드)', 8, 52); }
    const sample = pretty(e.t || 'G7');
    FONTS.forEach(([f, label]) => {
      const b = document.createElement('button'); b.className = 'cffont' + (f === e.f ? ' on' : '');
      const c = document.createElement('canvas'); c.width = 200; c.height = 60; const x = c.getContext('2d');
      x.font = (e.b ? 'bold ' : '') + (40 / capRatio(f, e.b)) + 'px ' + f; x.fillStyle = e.c; chordText(x, sample, 8, 52, f, e.b);
      const sp = document.createElement('span'); sp.textContent = label;
      b.append(c, sp);
      b.onclick = () => { pushHist(); e.f = f; cur.def = { ...cur.def, f, b: e.b }; store(); draw(); sync(); };
      box.appendChild(b);
    });
  }

  /* ---- 고르기 ---- */
  // 새로 감싼 뒤 아무것도 안 쓰고 다른 데를 누르면 그 네모는 없던 것으로 (실수로 지워지지 않게)
  function dropFresh(keep) {
    const e = cur.edits[sel];
    if (sel >= 0 && sel !== keep && e && e.nw) { cur.edits.splice(sel, 1); if (keep > sel) keep--; }
    return keep;
  }
  function select(i) { i = dropFresh(i); if (i !== sel) typed = false; sel = i; }
  function finishText() {
    const e = cur.edits[sel];
    if (e) e.nw = false;   // 비운 채 완료 = 그 자리 코드 지우기
    sel = -1; typed = false; txt.blur(); store(); draw(); sync();
  }

  /* ---- 손가락·펜슬 ---- */
  // 손가락: 밀면 악보 이동(손을 떼도 조금 미끄러짐), 톡 누르면 네모 고르기,
  //         잠깐(0.35초) 누르고 있다가 끌면 네모 그리기·옮기기. 펜슬을 쓴 뒤에는 손가락은 이동만 (손바닥 오작동 방지)
  // 펜슬·마우스: 바로 네모 그리기·옮기기
  const HOLD = 350;
  let fling = 0;
  function stopFling() { cancelAnimationFrame(fling); fling = 0; }
  function startFling(vx, vy) {
    stopFling();
    let last = performance.now();
    const step = (t) => {
      const dt = Math.min(40, t - last); last = t;
      view.x += vx * dt; view.y += vy * dt; clampView(); applyView();
      const f = Math.pow(0.94, dt / 16); vx *= f; vy *= f;
      if (Math.hypot(vx, vy) > 0.03) fling = requestAnimationFrame(step); else fling = 0;
    };
    if (Math.hypot(vx, vy) > 0.15) fling = requestAnimationFrame(step);
  }
  function cancelDrag() {
    if (drag && drag.timer) clearTimeout(drag.timer);
    if (drag && drag.mode === 'move' && drag.moved) Object.assign(cur.edits[sel], drag.o);
    if (drag && drag.mode === 'move') cur.hist.pop();
    drag = null; hideHold(); draw();
  }
  function startPinch() {
    const [a, b] = [...ptrs.values()], r = stage.getBoundingClientRect();
    pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, k0: view.k, mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top, vx: view.x, vy: view.y };
  }
  // 네모 그리기·옮기기 시작 (펜슬은 바로, 손가락은 길게 누른 뒤)
  function beginEdit(p, i) {
    if (i >= 0) {
      select(i); pushHist(); const e = cur.edits[sel]; warns.delete(e);
      drag = { mode: 'move', p0: p, o: { ...e }, moved: false };
    } else { select(-1); drag = { mode: 'new', px: p.x, py: p.y, x0: p.x, y0: p.y, x1: p.x, y1: p.y }; }
    draw(); sync();
  }
  const holdEl = document.createElement('div'); holdEl.className = 'cfhold hidden'; stage.appendChild(holdEl);
  function showHold(cx, cy) { const r = stage.getBoundingClientRect(); holdEl.style.left = (cx - r.left) + 'px'; holdEl.style.top = (cy - r.top) + 'px'; holdEl.classList.remove('hidden'); }
  function hideHold() { holdEl.classList.add('hidden'); }
  stage.addEventListener('pointerdown', (ev) => {
    if (!cur || ev.target.closest('.cfzoom, .cfbusy')) return;
    if (ev.pointerType === 'pen') { penSeen = true; penDown = true; } else if (penDown) return;   // 펜슬로 그리는 동안 손바닥 무시
    ev.preventDefault();
    stopFling();
    try { stage.setPointerCapture(ev.pointerId); } catch (e) { /* 무시 */ }
    ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (ptrs.size === 2) { cancelDrag(); startPinch(); return; }
    if (ptrs.size > 2 || pinch) return;
    const p = pt(ev), i = hit(p, (ev.pointerType === 'touch' ? 12 : 6) / view.k);
    if (ev.pointerType !== 'touch') { beginEdit(p, i); return; }
    drag = { mode: 'wait', sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y, p, i, trail: [[performance.now(), ev.clientX, ev.clientY]] };
    if (!penSeen) {
      drag.timer = setTimeout(() => {
        if (!drag || drag.mode !== 'wait') return;
        const d = drag; drag = null;
        showHold(d.sx, d.sy);
        beginEdit(d.p, d.i);
        if (drag && drag.mode === 'new') {   // 누른 자리의 코드를 저절로 감쌈 (크게 끌면 직접 그리기로)
          const a = findChordAt(d.p);
          if (a) { drag.auto = true; drag.x0 = a.x; drag.y0 = a.y; drag.x1 = a.x + a.w; drag.y1 = a.y + a.h; draw(); }
        }
      }, HOLD);
    }
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!ptrs.has(ev.pointerId)) return;
    ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pinch) {
      if (ptrs.size < 2) return;
      const [a, b] = [...ptrs.values()], r = stage.getBoundingClientRect();
      const [lo, hi] = kRange(), k = Math.max(lo, Math.min(hi, pinch.k0 * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0));
      const ix = (pinch.mx - pinch.vx) / pinch.k0, iy = (pinch.my - pinch.vy) / pinch.k0;
      const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      view.k = k; view.x = mx - ix * k; view.y = my - iy * k; clampView(); applyView();
      return;
    }
    if (!drag) return;
    if (drag.mode === 'wait') {
      if (Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < 8) return;
      clearTimeout(drag.timer); drag.timer = 0; drag.mode = 'pan';   // 밀기 시작 = 악보 이동
    }
    if (drag.mode === 'pan') {
      view.x = drag.vx + ev.clientX - drag.sx; view.y = drag.vy + ev.clientY - drag.sy; clampView(); applyView();
      const t = performance.now(); drag.trail.push([t, ev.clientX, ev.clientY]);
      while (drag.trail.length > 2 && t - drag.trail[0][0] > 100) drag.trail.shift();
      return;
    }
    const p = pt(ev);
    if (drag.mode === 'new') {
      if (drag.auto) {
        if (Math.hypot(p.x - drag.px, p.y - drag.py) * view.k < 30) return;   // 손가락이 흔들린 것은 무시 (크게 끌 때만 직접 그리기)
        drag.auto = false; drag.x0 = drag.px; drag.y0 = drag.py;
      }
      drag.x1 = p.x; drag.y1 = p.y;
    }
    else {
      const e = cur.edits[sel], o = drag.o, dx = p.x - drag.p0.x, dy = p.y - drag.p0.y;
      if (!drag.moved && Math.hypot(dx, dy) * view.k < 6) return;   // 살짝 누른 것은 옮기지 않음
      drag.moved = true; e.x = o.x + dx; e.y = o.y + dy; if (o.capH) { e.tx = o.tx + dx; e.base = o.base + dy; }
    }
    draw();
  });
  function pointerEnd(ev, cancel) {
    if (!ptrs.has(ev.pointerId)) return;
    ptrs.delete(ev.pointerId);
    if (ev.pointerType === 'pen') penDown = false;
    hideHold();
    if (pinch) { if (!ptrs.size) { pinch = null; draw(); } return; }
    if (!drag) return;
    if (cancel) { cancelDrag(); return; }
    const d = drag; drag = null;
    if (d.timer) clearTimeout(d.timer);
    if (d.mode === 'pan') {   // 손을 뗄 때의 빠르기로 조금 더 미끄러짐
      const tr = d.trail, a = tr[0], b = tr[tr.length - 1], dt = b[0] - a[0];
      if (dt > 0 && performance.now() - b[0] < 80) startFling((b[1] - a[1]) / dt, (b[2] - a[2]) / dt);
      return;
    }
    if (d.mode === 'wait') {   // 톡 누름: 네모 고르기 / 빈 곳이면 고르기 풀기
      select(d.i); draw(); sync();
      if (sel >= 0) { txt.focus(); txt.select(); setTimeout(reveal, 350); } else txt.blur();
      return;
    }
    if (d.mode === 'new') {
      let r = rect(d); const min = 12 / view.k;
      if (!(r.w > min && r.h > min)) { const a = findChordAt({ x: d.px, y: d.py }); if (a) r = a; }
      else if (!d.auto) r = snapRect(r);   // 직접 그린 네모: 걸친 코드가 잘리지 않게 넓힘
      if (r.w > min && r.h > min) {
        pushHist(); const e = makeEdit(r); e.nw = true; cur.edits.push(e); sel = cur.edits.length - 1; typed = false; store();
      }
    } else if (!d.moved) cur.hist.pop();
    else {
      const e = cur.edits[sel]; store();
      if (e.capH) { e.snap = false; const sb = snapBase(e, sel); if (sb !== null) { const dy = sb - e.base; e.base = sb; e.y += dy; e.snap = true; } }
    }
    draw(); sync();
    if (sel >= 0) { txt.focus(); txt.select(); setTimeout(reveal, 350); } else txt.blur();
  }
  stage.addEventListener('pointerup', (ev) => pointerEnd(ev, false));
  stage.addEventListener('pointercancel', (ev) => pointerEnd(ev, true));
  stage.addEventListener('wheel', (ev) => {   // PC 미리보기·트랙패드용
    if (!cur) return; ev.preventDefault();
    const r = stage.getBoundingClientRect();
    if (ev.ctrlKey || ev.metaKey) zoomAt(ev.clientX - r.left, ev.clientY - r.top, view.k * Math.exp(-ev.deltaY * .01));
    else { view.x -= ev.deltaX; view.y -= ev.deltaY; clampView(); applyView(); }
  }, { passive: false });

  /* ---- 글자칸 ---- */
  txt.addEventListener('input', () => {
    const e = cur.edits[sel]; if (!e) return;
    if (!typed) { pushHist(); typed = true; }
    e.t = txt.value.trim(); e.nw = false; store(); draw(); sync();
  });
  // 화면 키보드가 올라오고 내려갈 때 고르고 있는 네모가 가려지지 않게
  const vv = window.visualViewport;
  const onVV = () => requestAnimationFrame(() => { if (cur) { clampView(); applyView(); reveal(); } });
  if (vv) vv.addEventListener('resize', onVV);

  // 반주 화면의 넘기기 키 등이 끼어들지 않게, 이 화면이 열려 있는 동안 키는 여기서만 받음
  function onKey(ev) {
    if (closed) return;
    ev.stopPropagation();
    if (ev.target === txt) { if (ev.key === 'Enter') { ev.preventDefault(); finishText(); } return; }
    if (ev.target.closest && ev.target.closest('input, textarea')) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); undo(); }
    else if ((ev.key === 'Delete' || ev.key === 'Backspace') && sel >= 0) { ev.preventDefault(); delSel(); }
    else if (ev.key === 'Escape') { if (sel >= 0) { select(-1); draw(); sync(); } }
  }
  window.addEventListener('keydown', onKey, true);

  /* ---- 단추 ---- */
  function size(k) { const e = cur.edits[sel]; if (!e) return; pushHist(); e.s = Math.min(2, Math.max(.4, (e.s || 1) * k)); e.nw = false; store(); draw(); sync(); }
  function delSel() { if (sel < 0) return; pushHist(); cur.edits.splice(sel, 1); sel = -1; store(); txt.blur(); draw(); sync(); }
  function undo() { if (!cur.hist.length) return; cur.edits = JSON.parse(cur.hist.pop()); sel = -1; typed = false; store(); txt.blur(); draw(); sync(); }

  async function goPage(i) {
    if (i < 0 || i >= ids.length || i === pos) return;
    select(-1); txt.blur();
    busy('저장 중…'); await frame();
    try { if (await saveDoc(cur)) changed.add(cur.id); } catch (err) { busy(''); alert('저장하지 못했습니다: ' + err.message); return; }
    freeDoc(cur); cur = null;
    pos = i; await show();
  }
  async function show() {
    busy('악보 불러오는 중…'); await frame();
    try {
      cur = await loadDoc(ids[pos], cv);
      if (cur) cur.edits.forEach((e) => { if (e.auto && e.capH) e.c = autoColor(e); });
    } catch (err) {
      busy(''); alert('악보를 불러오지 못했습니다: ' + (err && err.message || err)); cur = null; return close();
    }
    busy('');
    if (!cur) { alert('이 기기에 이 쪽의 악보 사진이 없습니다.'); return close(); }
    sel = -1; warns = new Set(); report.classList.add('hidden');
    cv.style.width = cur.W + 'px'; cv.style.height = cur.H + 'px';
    fitWidth(); sync();
  }

  async function checkAll() {
    select(-1); txt.blur();
    const rep = { n: 0, size: 0, base: 0, font: 0, color: 0, noref: 0, rows: 0, over: [], fit: [], moved: 0 };
    warns = new Set(); const pages = 1;
    busy('전체 점검 중…'); await frame();
    try { checkDoc(cur, rep); } catch (err) { alert('점검하다 멈췄습니다: ' + err.message); }
    busy(''); draw(); sync();
    report.lastElementChild.innerHTML = rep.n ? '<b>전체 점검 결과</b> — 코드 ' + rep.n + '개' + (pages > 1 ? ' (' + pages + '쪽)' : '') + '<ul>' +
      '<li>글자 크기 맞춤: ' + rep.size + '개</li><li>줄 높이(바닥선) 맞춤: ' + rep.base + '개</li><li>서체·굵기 통일: ' + rep.font + '개</li><li>색 맞춤: ' + rep.color + '개</li>' +
      '<li>m·숫자·♭·♯ 모양과 간격: 원래 코드 줄 ' + rep.rows + '줄에서 다시 배워 모두 같게</li>' +
      (rep.noref ? '<li>주변에 원래 코드가 없어 악보 평균에 맞춘 코드: ' + rep.noref + '개</li>' : '') +
      (rep.fit.length ? '<li>옆 코드와 겹쳐서 <b>자동으로 줄인 코드: ' + rep.fit.length + '개</b> (' + esc(rep.fit.map(pretty).join(', ')) + ')</li>' : '') +
      (rep.moved ? '<li>왼쪽 코드와 붙어서 오른쪽으로 살짝 옮긴 코드: ' + rep.moved + '개</li>' : '') +
      (rep.over.length ? '<li class="bad"><b>줄여도 자리가 모자란 코드: ' + rep.over.length + '개</b> (' + esc(rep.over.map(pretty).join(', ')) + ') — 빨간 상자로 표시했습니다. 네모를 끌어 옮겨 주세요.</li>' : '<li>옆 코드와 겹치는 코드: 없음</li>') +
      '</ul>마음에 들지 않으면 <b>되돌리기</b>로 점검 전으로 돌아갑니다.'
      : '이번에 고친 코드가 없어 점검할 것이 없습니다. (지난번에 고쳐 저장한 코드는 이미 악보 사진에 들어가 있습니다. 다시 고치려면 그 코드를 네모로 감싸 새로 쓰세요.)';
    report.classList.remove('hidden');
  }

  root.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-act]'); if (!b || !cur) return;
    const act = b.dataset.act;
    const e = cur.edits[sel];
    const r = stage.getBoundingClientRect();
    if (act === 'done') finish();
    else if (act === 'pprev') goPage(pos - 1);
    else if (act === 'pnext') goPage(pos + 1);
    else if (act === 'zin') zoomAt(r.width / 2, r.height / 2, view.k * 1.4);
    else if (act === 'zout') zoomAt(r.width / 2, r.height / 2, view.k / 1.4);
    else if (act === 'zfit') fitWidth();
    else if (act === 'rclose') report.classList.add('hidden');
    else if (act === 'undo') undo();
    else if (act === 'check') checkAll();
    else if (act === 'del') delSel();
    else if (act === 'smaller') size(.94);
    else if (act === 'bigger') size(1.06);
    else if (act === 'erase' && e) { pushHist(); e.t = ''; e.nw = false; sel = -1; typed = false; store(); txt.blur(); draw(); sync(); }
    else if (act === 'bold' && e) { pushHist(); e.b = !e.b; e.nw = e.nw && !e.t; cur.def = { ...cur.def, f: e.f, b: e.b }; store(); draw(); sync(); }
    else if (act === 'orig') {
      if (!cur.hadOrig) { pushHist(); cur.edits = []; sel = -1; warns = new Set(); store(); txt.blur(); draw(); sync(); return; } // 아직 저장 전: 이번 수정만 비움
      if (!confirm('코드를 고치기 전의 처음 사진으로 되돌릴까요?\n그동안 이 쪽에서 고친 코드가 모두 사라지고, 다시 살릴 수 없습니다.')) return;
      select(-1); txt.blur(); busy('처음 사진으로 되돌리는 중…'); await frame();
      try { if (await restoreOrig(cur.id)) changed.add(cur.id); }
      catch (err) { busy(''); alert('원본 사진을 읽지 못했습니다: ' + (err && err.message || err)); return; }
      freeDoc(cur); cur = null; await show();
    }

  });

  async function finish() {
    select(-1); txt.blur();
    busy('저장 중…'); await frame();
    try { if (await saveDoc(cur)) changed.add(cur.id); }
    catch (err) { busy(''); alert('저장하지 못했습니다: ' + err.message); return; }
    close();
  }
  function close() {
    if (closed) return; closed = true;
    release();
    window.removeEventListener('keydown', onKey, true);
    if (vv) vv.removeEventListener('resize', onVV);
    freeDoc(cur); cur = null;
    cv.width = cv.height = 0;
    root.remove();
    for (const id of changed) document.dispatchEvent(new CustomEvent('akbo:image', { detail: id }));
    onClose && onClose([...changed]);
  }

  // 안드로이드 '뒤로': 완료와 같이 저장하고 닫음
  const release = guardBack(() => { if (!closed) finish(); });
  show();
  return { close };
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
