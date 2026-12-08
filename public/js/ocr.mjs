// 악보 사진 맨 위의 곡 제목을 아이패드 안에서 글자 인식으로 읽습니다.
// 사진은 어디로도 보내지 않습니다. 글자 인식 도구(Tesseract)만 처음 쓸 때 한 번 인터넷에서 받아 옵니다.
// 받은 도구는 기기의 보관함(BOX)에, 한글·영어 글자 자료는 Tesseract가 기기 저장소에 넣어 두어 그다음부터는 인터넷 없이 읽습니다.
// (앱 화면 파일 보관함 sw.js는 다른 주소의 파일을 다루지 않으므로, 여기서 직접 보관합니다)
const VER = '5.1.1';
const LIB = `https://cdn.jsdelivr.net/npm/tesseract.js@${VER}/dist/tesseract.min.js`;
const WORKER = `https://cdn.jsdelivr.net/npm/tesseract.js@v${VER}/dist/worker.min.js`;
const CORE = (simd) => `https://cdn.jsdelivr.net/npm/tesseract.js-core@v${VER}/tesseract-core-${simd ? 'simd-lstm' : 'lstm'}.wasm.js`;
const BOX = 'chanyang-ocr-v' + VER;   // 앱 버전이 바뀌어도 그대로 두는 보관함 (sw.js는 'chanyang-akbo-'만 지움)
const TOP = 0.25;      // 사진 위쪽 몇 %에서 제목을 찾을지
const WIDTH = 1600;    // 글자 인식용 너비 (크게 키울수록 작은 제목도 잘 읽음)

let workerP = null;
let used = false;   // 사진 등록에서 실제로 쓰기 시작했는지 (미리 받기만 한 것과 구별)
const READY = BOX + '.ready';   // 글자 자료(한글·영어)까지 한 번 받아 두었다는 표시

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('글자 인식 도구를 받지 못했습니다'));
    document.head.appendChild(s);
  });
}

// 보관함에 있으면 그것을, 없으면 인터넷에서 받아 보관한 뒤 이 기기 안의 주소(blob)로 돌려줌
async function keep(url) {
  let box = null, res = null;
  try { box = await caches.open(BOX); res = await box.match(url); } catch (e) { box = null; }
  if (!res) {
    let r;
    try { r = await fetch(url, { mode: 'cors' }); } catch (e) { r = null; }
    if (!r || !r.ok) throw new Error('글자 인식 도구를 받지 못했습니다 (처음 한 번은 인터넷이 필요합니다)');
    if (box) { try { await box.put(url, r.clone()); } catch (e) { /* 공간이 모자라면 보관만 건너뜀 */ } }
    res = r;
  }
  return URL.createObjectURL(new Blob([await res.blob()], { type: 'application/javascript' }));
}

// 예전 판의 글자 인식 도구 보관함 지우기
function dropOldBoxes() {
  try { caches.keys().then((ks) => ks.filter((k) => k.startsWith('chanyang-ocr-') && k !== BOX).forEach((k) => caches.delete(k))).catch(() => {}); } catch (e) { /* 없음 */ }
}

// 이 기기가 빠른 계산(SIMD)을 지원하는지 (Tesseract가 고르는 것과 같은 방법)
function hasSimd() {
  try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch (e) { return false; }
}

function getWorker() {
  if (!workerP) {
    workerP = (async () => {
      dropOldBoxes();
      const [lib, workerPath, core] = await Promise.all([window.Tesseract ? null : keep(LIB), keep(WORKER), keep(CORE(hasSimd()))]);
      if (lib) await loadScript(lib);
      // corePath가 'js'로 끝나야 그 파일을 그대로 씀 → blob 주소 뒤에 이름표(#)를 붙임 (# 뒤는 무시됨)
      const w = await window.Tesseract.createWorker(['kor', 'eng'], 1, { workerPath, workerBlobURL: false, corePath: core + '#core.wasm.js' });
      await w.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '11' });   // 11: 흩어진 글자 찾기 (짧은 제목도 잘 읽음)
      return w;
    })();
    workerP.catch(() => { workerP = null; });   // 실패하면 다음에 다시 시도
  }
  return workerP;
}

// 사진을 고르는 동안 미리 받아 두기
export function warmUp() { used = true; getWorker().catch(() => {}); }

// 앱을 열 때 인터넷이 되면 글자 인식 도구를 조용히 미리 받아 둠 → 처음부터 인터넷 없이 제목 읽기
// 이미 받아 두었으면 바로 끝. 받은 뒤에는 기억 공간을 비우려고 인식기를 닫아 둠 (쓸 때 보관본으로 다시 엶)
export async function prefetch() {
  try {
    if (!navigator.onLine) return false;
    const net = navigator.connection;
    if (net && (net.saveData || net.type === 'cellular')) return false;   // 데이터 절약·휴대폰 데이터면 다음에 (알 수 있는 기기만)
    const box = await caches.open(BOX);
    const have = (await Promise.all([LIB, WORKER, CORE(hasSimd())].map((u) => box.match(u)))).every(Boolean);
    if (have && localStorage.getItem(READY) === VER) return true;
    const mine = !workerP;
    const w = await getWorker();   // 도구 파일은 BOX에, 글자 자료는 Tesseract가 기기 저장소에 넣음
    try { localStorage.setItem(READY, VER); } catch (e) { /* 표시만 못 함 */ }
    if (mine && !used) { workerP = null; await w.terminate(); }
    return true;
  } catch (e) { return false; }
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('사진을 열 수 없습니다')); };
    img.src = url;
  });
}

// 악보 사진(여백을 잘라 낸 것)에서 제목을 읽어 돌려줍니다. 못 읽으면 ''.
// frac: 그림의 위쪽 몇 %를 볼지 (제목 부분 사본을 줄 때는 그에 맞춰 더 크게)
export async function readTitle(blob, frac = TOP) {
  return (await readHead(blob, frac)).title;
}

// 제목 줄과, 사진 위쪽에서 읽은 글 전부 { title, text } (악보함의 곡과 맞출 때 씀)
export async function readHead(blob, frac = TOP) {
  used = true;
  const worker = await getWorker();
  const img = await loadImage(blob);
  const sw = img.naturalWidth, sh = Math.max(1, Math.round(img.naturalHeight * Math.min(1, frac)));
  const k = Math.min(2, WIDTH / sw);
  const c = document.createElement('canvas');
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, sw, sh, 0, 0, c.width, c.height);
  const original = ctx.getImageData(0, 0, c.width, c.height);
  try {
    // 1차: 그림자·누런 바탕·오선을 걷어 낸 흑백 사진으로 읽기
    ctx.putImageData(cleanImage(original), 0, 0);
    let lines = linesOf((await worker.recognize(c)).data);
    let title = pickTitle(lines);
    let text = lines.map((l) => l.text || '').join(' ');
    // 2차: 못 읽었으면 원래 사진으로 한 번 더
    if (!title) {
      ctx.putImageData(original, 0, 0);
      lines = linesOf((await worker.recognize(c)).data);
      title = pickTitle(lines);
      text += ' ' + lines.map((l) => l.text || '').join(' ');
    }
    return { title, text: text.slice(0, 300) };
  } finally {
    c.width = 0; c.height = 0;
  }
}

// 사진(ImageData)을 글자 인식이 잘 되는 흑백으로 바꿔 새 ImageData로 돌려줍니다.
function cleanImage(src) {
  const { width: w, height: h, data } = src;
  const gray = new Uint8Array(w * h);
  // 빨강·파랑 글씨도 진하게 보이도록 세 색 중 가장 어두운 값을 씀
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = Math.min(data[j], data[j + 1], data[j + 2]);
  const bw = binarize(gray, w, h);
  const out = new ImageData(w, h);
  const o = out.data;
  for (let i = 0, j = 0; i < bw.length; i++, j += 4) { o[j] = o[j + 1] = o[j + 2] = bw[i]; o[j + 3] = 255; }
  return out;
}

function linesOf(data) {
  if (data.lines && data.lines.length) return data.lines;
  const out = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) out.push(l);
  return out;
}

// ---- 아래는 화면과 상관없는 계산 (테스트함) ----

// 흑백 값(0~255) 배열을 글자는 검정(0), 바탕은 흰색(255)으로 나눕니다.
// - 주변 밝기와 비교해서 나누므로 그림자나 누런 종이도 바탕으로 처리됨
// - 바탕이 어둡고 글씨가 흰 경우는 뒤집음
// - 오선·밑줄처럼 가로로 길게 이어진 선은 지움 (글자로 잘못 읽히지 않게)
export function binarize(gray, w, h) {
  const n = w * h;
  let total = 0;
  for (let i = 0; i < n; i++) total += gray[i];
  if (total / n < 70) gray = gray.map((v) => 255 - v);   // 바탕이 아주 어두우면(흰 글씨) 뒤집어서 읽음 — 그림자 정도로는 뒤집지 않음
  const sum = new Float64Array((w + 1) * (h + 1));   // 누적 합 (빠르게 주변 평균 구하기)
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.max(w, h) / 16));   // 주변 범위 (굵은 제목 글씨보다 넓게)
  const out = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const area = (x1 - x0) * (y1 - y0);
      const s = sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0];
      const v = gray[y * w + x];
      const isInk = v * area < s * 0.85 && v < 200;   // 주변보다 15% 넘게 어두우면 글씨
      out[y * w + x] = isInk ? 0 : 255;
    }
  }
  const long = Math.max(20, Math.round(w * 0.3));
  for (let y = 0; y < h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const ink = x < w && out[y * w + x] === 0;
      if (ink && start < 0) start = x;
      if (!ink && start >= 0) {
        if (x - start >= long) out.fill(255, y * w + start, y * w + x);
        start = -1;
      }
    }
  }
  return out;
}

// 인식된 글줄 하나를 제목다운 글자로 다듬기
export function cleanTitle(t) {
  let s = String(t || '')
    .replace(/[^\p{L}\p{N} ,.'!?&()\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s,.\-'!?&()]+|[\s,.\-'&(]+$/g, '');
  // 한글이 '주 하 나 님'처럼 한 글자씩 띄어 읽히면 붙임
  const parts = s.split(' ');
  const single = parts.filter((p) => /^[가-힣]$/.test(p)).length;
  if (parts.length >= 3 && single / parts.length >= 0.7) s = parts.join('');
  return s;
}

const META = /작사|작곡|편곡|작시|번역|Words|Music|Lyrics|Arr\b|Arranged|Composed|Key\s*[=:]|Capo|Tempo|BPM|=\s*\d/i;

// 글줄들 중 글자가 가장 큰 줄을 제목으로 고름 (악보 제목은 보통 맨 위의 가장 큰 글씨)
export function pickTitle(lines) {
  let best = null;
  for (const l of lines || []) {
    const text = cleanTitle(l.text);
    const letters = (text.match(/[가-힣A-Za-z]/g) || []).length;
    if (letters < 2) continue;
    if (META.test(text) || META.test(String(l.text || ''))) continue;   // 작사·작곡·조성 같은 줄은 제목이 아님
    const conf = l.confidence == null ? 60 : l.confidence;
    if (conf < 45) continue;
    const h = l.bbox ? l.bbox.y1 - l.bbox.y0 : 0;
    const score = h * (0.5 + conf / 200);
    if (!best || score > best.score) best = { text, score };
  }
  return best ? best.text.slice(0, 40).trim() : '';
}
