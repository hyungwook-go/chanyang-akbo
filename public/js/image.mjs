// 사진첩에서 고른 사진을 악보용으로 다듬어 이 기기에 보관할 크기로 만듭니다.
import { findContentBox } from './trim.mjs';

// 화질: 사진의 원래 해상도를 그대로 둡니다. (예전에는 2400픽셀·85%로 줄여 사진첩보다 흐렸음)
// 다만 아이패드 그림판이 다룰 수 있는 크기(약 1677만 화소)를 넘는 아주 큰 사진만 그 안으로 줄입니다.
const LONG = 4096;          // 긴 변 최대 픽셀
const MAXPX = 16000000;     // 최대 화소 수
export const QUALITY = 0.95; // JPEG 화질 (눈으로는 원본과 구별이 안 되는 정도)
const THUMB = 240;   // 목록용 작은 그림 너비
export const HEAD = 0.28;   // 제목 부분: 사진 위쪽 28%
const HEADW = 1400;  // 제목 부분 사본의 너비 (화면 표시·제목 읽기용, 아이패드 메모리 절약)

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('사진을 열 수 없습니다')); };
    img.src = url;
  });
}

export function toBlob(canvas, q, type = 'image/jpeg') {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('사진을 저장할 수 없습니다'))), type, q);
  });
}

// 화면 캡처·PDF에서 만든 PNG 악보는 PNG 그대로 (글자·선이 번지지 않게), 카메라 사진은 고화질 JPEG
export function keepType(type) { return type === 'image/png' ? 'image/png' : 'image/jpeg'; }

function free(canvas) { canvas.width = 0; canvas.height = 0; }

export async function processFile(file) {
  const img = await loadImage(file);
  const sw = img.naturalWidth, sh = img.naturalHeight;

  // 1) 여백 찾기: 작게 줄인 흑백으로 계산
  const sc = Math.min(1, 500 / Math.max(sw, sh));
  const tw = Math.max(1, Math.round(sw * sc)), th = Math.max(1, Math.round(sh * sc));
  const t = document.createElement('canvas');
  t.width = tw; t.height = th;
  const tctx = t.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(img, 0, 0, tw, th);
  const px = tctx.getImageData(0, 0, tw, th).data;
  const lum = new Uint8Array(tw * th);
  for (let i = 0, j = 0; i < lum.length; i++, j += 4) lum[i] = (px[j] * 299 + px[j + 1] * 587 + px[j + 2] * 114) / 1000;
  free(t);
  const b = findContentBox(lum, tw, th);
  const cx = b.x0 / sc, cy = b.y0 / sc;
  const cw = Math.min(sw - cx, (b.x1 - b.x0) / sc), ch = Math.min(sh - cy, (b.y1 - b.y0) / sc);

  // 2) 잘라서 줄이기
  const k = Math.min(1, LONG / Math.max(cw, ch), Math.sqrt(MAXPX / (cw * ch)));
  const w = Math.round(cw * k), h = Math.round(ch * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, cx, cy, cw, ch, 0, 0, w, h);
  const blob = await toBlob(c, QUALITY, keepType(file.type));

  const { thumb, head } = await extras(c);
  free(c);
  return { blob, thumb, head, w, h };
}

// 다 그린 악보 그림에서 목록용 작은 그림과 제목 부분 사본을 만듭니다 (코드 고치기 뒤에도 씀)
export async function extras(c) {
  const w = c.width, h = c.height;
  const m = document.createElement('canvas');
  m.width = THUMB; m.height = Math.round((h / w) * THUMB);
  const mctx = m.getContext('2d');
  mctx.imageSmoothingQuality = 'high';
  mctx.drawImage(c, 0, 0, m.width, m.height);
  const thumb = await toBlob(m, 0.7);
  // 제목 부분만 작게 (여러 장을 한꺼번에 등록해도 아이패드 메모리가 모자라지 않게)
  const hk = Math.min(1, HEADW / w), hh = Math.max(1, Math.round(h * HEAD));
  const hc = document.createElement('canvas');
  hc.width = Math.round(w * hk); hc.height = Math.max(1, Math.round(hh * hk));
  const hctx = hc.getContext('2d');
  hctx.imageSmoothingQuality = 'high';
  hctx.drawImage(c, 0, 0, w, hh, 0, 0, hc.width, hc.height);
  const head = await toBlob(hc, 0.85);
  free(m); free(hc);
  return { thumb, head };
}

// 사진첩에 넣을 사진 파일을 미리 만들어 둡니다.
// (저장소에서 꺼낸 사진을 그대로 넘기면 iPad 공유 창이 사진으로 알아보지 못해 '이미지 저장'이 빠질 수 있어
//  내용을 새로 복사하고, 공유 창은 단추를 누른 그 순간에만 열 수 있어서 미리 준비합니다)
export async function makeShareFile(blob, title) {
  const buf = await blob.arrayBuffer();
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e;
  const base = String(title || '악보').replace(/[\\/:*?"<>|]/g, '').trim() || '악보';
  return new File([buf], base + (png ? '.png' : '.jpg'), { type: png ? 'image/png' : 'image/jpeg' });
}

// 공유 창 열기 → '이미지 저장'. 공유 창을 못 열면 onFail(이유)
export function shareImage(file, onFail) {
  let ok = false;
  try { ok = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { ok = false; }
  if (!ok) { onFail(null); return; }
  navigator.share({ files: [file] }).catch((err) => { if (!err || err.name !== 'AbortError') onFail(err); });
}

// 파일로 내려받기 (PC용)
export function downloadFile(file) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
}
