// 곡 목록 파일 백업 (서버 없이): 곡 제목·검색어·매주 고정만 작은 파일로 내보내고 다시 불러옵니다.
// 악보 사진과 예배 순서는 넣지 않습니다 (사진은 사진첩에 있으니 '사진 한꺼번에 넣기'로 다시 넣습니다).

const KIND = 'chanyang-akbo-songs';

function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 내보낼 파일 이름과 내용
export function songFileText(songs, now = new Date()) {
  const list = songs
    .filter((s) => s && String(s.title || '').trim())
    .sort((a, b) => String(a.title).localeCompare(String(b.title), 'ko'))
    .map((s) => {
      const o = { title: String(s.title).trim() };
      if (s.keywords) o.keywords = String(s.keywords);
      if (s.fixed) o.fixed = true;
      return o;
    });
  return {
    name: `찬양팀악보-곡목록-${ymd(now)}.json`,
    text: JSON.stringify({ kind: KIND, version: 1, exported: now.toISOString(), count: list.length, songs: list }, null, 1),
  };
}

// 파일 내용 읽기 → [{title, keywords, fixed}]. 이 앱의 곡 목록 파일이 아니면 Error
export function readSongFile(text) {
  let data;
  try { data = JSON.parse(String(text).replace(/^﻿/, '')); } catch (e) { throw new Error('곡 목록 파일이 아닙니다'); }
  const arr = Array.isArray(data) ? data : data && data.songs;
  if (!Array.isArray(arr)) throw new Error('곡 목록 파일이 아닙니다');
  return arr
    .filter((s) => s && typeof s.title === 'string' && s.title.trim())
    .map((s) => ({ title: s.title.trim().slice(0, 200), keywords: typeof s.keywords === 'string' ? s.keywords.slice(0, 500) : '', fixed: !!s.fixed }));
}

// 불러오기 계획: 악보함에 없는 곡만 새로 넣고, 이미 있는 곡은 그대로 (검색어가 비어 있으면 채움)
//  existing: [{id, title, keywords}], norm: 제목 비교용 (띄어쓰기 등 무시)
export function planImport(fileSongs, existing, norm) {
  const have = new Map();
  existing.forEach((s) => { const k = norm(s.title); if (k && !have.has(k)) have.set(k, s); });
  const add = [], fill = [];
  let same = 0;
  const seen = new Set();
  for (const s of fileSongs) {
    const k = norm(s.title);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    const old = have.get(k);
    if (!old) { add.push(s); continue; }
    same++;
    if (s.keywords && !String(old.keywords || '').trim()) fill.push({ id: old.id, keywords: s.keywords });
  }
  return { add, fill, same };
}
