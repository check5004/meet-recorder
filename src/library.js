// 録画の一覧（PC のフォルダ／今回の録画）と、その状態の保存
import { idb, log, safeName } from './util.js';
import { store, downloadBlob } from './storage.js';
import { mediaDuration, thumbnailOf } from './media.js';

export const LIB = new Map(); // base -> entry
export const libEvents = new EventTarget();
export const libChanged = (e) => libEvents.dispatchEvent(new CustomEvent('change', { detail: e }));

const FILE_RE = /^(.+)_p(\d+)(_相手|_自分)?\.(mp4|m4a|webm)$/;
export const KIND_LABEL = { main: '動画', sys: '相手の声', mic: '自分の声' };
const mimeFromName = (n) => n.endsWith('.mp4') ? 'video/mp4' : n.endsWith('.m4a') ? 'audio/mp4' : /_(相手|自分)\./.test(n) ? 'audio/webm' : 'video/webm';
const kindOf = (n) => n.includes('_相手.') ? 'sys' : n.includes('_自分.') ? 'mic' : 'main';
const dateFromBase = (b) => { const m = b.match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null; };
const titleFromBase = (b) => b.replace(/_\d{4}-\d{2}-\d{2}_\d{4}(?=(_編集\d*)?$)/, '').replace(/_編集\d*$/, (m) => ' ' + m.slice(1)) || b;

function newEntry(base, extra) {
  return {
    base, title: titleFromBase(base), when: dateFromBase(base) || new Date(), recMs: 0, durSec: 0, files: [],
    fromDir: true, drive: { files: {}, pending: {} }, state: 'idle', isNew: false, edited: /_編集\d*$/.test(base),
    progress: null, thumbUrl: null, ...extra,
  };
}
async function loadState(e) {
  const d = await idb.get('drv:' + e.base);
  if (d?.drive) e.drive = { files: {}, pending: {}, ...d.drive };
  const m = await idb.get('meta:' + e.base);
  if (m) { if (m.title) e.title = m.title; if (m.recMs) e.recMs = m.recMs; if (m.durSec) e.durSec = m.durSec; }
}
export function saveState(e) {
  idb.set('drv:' + e.base, { drive: e.drive });
  idb.set('meta:' + e.base, { title: e.title, recMs: e.recMs, durSec: e.durSec });
}
export function sortedEntries() {
  return [...LIB.values()].sort((a, b) => (b.isNew - a.isNew) || (b.when - a.when));
}

/** 録画が終わったときに一覧へ追加 */
export async function addFinished(rec) {
  if (!rec.out.length) return null;
  const e = newEntry(rec.base, { title: rec.title || titleFromBase(rec.base), when: rec.startedDate, recMs: rec.recMs, durSec: rec.recMs / 1000, files: rec.out.slice(), fromDir: rec.useDir, isNew: true });
  await loadState(e);
  e.title = rec.title || e.title; e.recMs = rec.recMs; e.durSec = rec.recMs / 1000;
  saveState(e);
  for (const o of LIB.values()) o.isNew = false;
  LIB.set(e.base, e);
  libChanged(e);
  return e;
}
/** 書き出し結果などを一覧へ追加 */
export async function addEntryFromFiles(base, files, { fromDir, title, durSec }) {
  const e = newEntry(base, { files, fromDir, title: title || titleFromBase(base), durSec: durSec || 0, when: new Date(), edited: true });
  await loadState(e);
  if (title) e.title = title;
  if (durSec) e.durSec = durSec;
  saveState(e);
  LIB.set(e.base, e);
  libChanged(e);
  return e;
}

/** 保存先フォルダの中を読み込む */
export async function scanFolder({ interactive = false } = {}) {
  const dir = store.dir;
  if (!dir) return 0;
  try {
    if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') {
      if (!interactive || (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') return 0;
    }
    const groups = new Map();
    for await (const h of dir.values()) {
      if (h.kind !== 'file') continue;
      const m = h.name.match(FILE_RE); if (!m) continue;
      const f = await h.getFile();
      if (!f.size) continue;
      const g = groups.get(m[1]) || [];
      g.push({ name: h.name, kind: kindOf(h.name), part: +m[2], size: f.size, mime: mimeFromName(h.name), mtime: f.lastModified });
      groups.set(m[1], g);
    }
    for (const [base, files] of groups) {
      const old = LIB.get(base);
      if (old && !old.fromDir) continue;
      const e = old || newEntry(base, { fromDir: true, when: dateFromBase(base) || new Date(Math.min(...files.map((f) => f.mtime))) });
      e.files = files.sort((a, b) => a.part - b.part || a.name.localeCompare(b.name));
      if (!old) { await loadState(e); LIB.set(base, e); }
    }
    // フォルダから消えたものは一覧からも外す
    for (const [base, e] of LIB) if (e.fromDir && !groups.has(base) && e.state !== 'uploading') LIB.delete(base);
    libChanged();
    return groups.size;
  } catch (err) { log('フォルダを読み込めませんでした: ' + err.message); return 0; }
}

export async function fileBlob(e, f) {
  if (f.blob) return f.blob;
  if (!store.dir) throw new Error('保存先フォルダが選ばれていません');
  return (await store.dir.getFileHandle(f.name)).getFile();
}
export const partsOf = (e) => [...new Set(e.files.map((f) => f.part))].sort((a, b) => a - b);
export const filesOfKind = (e, k) => e.files.filter((f) => f.kind === k).sort((a, b) => a.part - b.part);
export const totalSize = (e) => e.files.reduce((a, f) => a + f.size, 0);

export function renameEntry(e, title) {
  // 表示名はそのまま残す（ファイル名にするときだけ safeName をかける）
  e.title = String(title).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120) || e.title; saveState(e); libChanged(e);
}
export async function deleteEntry(e) {
  if (e.fromDir && store.dir) {
    for (const f of e.files) { try { await store.dir.removeEntry(f.name); } catch (err) { log(`削除できませんでした ${f.name}: ${err.message}`); } }
  }
  if (e.thumbUrl) URL.revokeObjectURL(e.thumbUrl);
  LIB.delete(e.base);
  idb.del('drv:' + e.base); idb.del('meta:' + e.base); idb.del('thumb:' + e.base); idb.del('edit:' + e.base);
  log('削除: ' + e.title);
  libChanged();
}
export async function downloadEntry(e, kinds = new Set(['main'])) {
  for (const f of e.files.filter((x) => kinds.has(x.kind))) downloadBlob(await fileBlob(e, f), safeName(e.title) + f.name.slice(e.base.length));
}

/** 長さ（不明なら計算してキャッシュ） */
export async function ensureDuration(e) {
  if (e.durSec > 0) return e.durSec;
  try {
    let d = 0;
    for (const f of filesOfKind(e, 'main')) d += await mediaDuration(await fileBlob(e, f));
    e.durSec = d; saveState(e); libChanged(e);
  } catch {}
  return e.durSec;
}
export async function ensureThumb(e) {
  if (e.thumbUrl) return e.thumbUrl;
  let b = await idb.get('thumb:' + e.base);
  if (!b) {
    const f = filesOfKind(e, 'main')[0];
    if (!f || !f.mime.startsWith('video')) return null;
    try { b = await thumbnailOf(await fileBlob(e, f)); } catch {}
    if (b) idb.set('thumb:' + e.base, b);
  }
  if (b) { e.thumbUrl = URL.createObjectURL(b); libChanged(e); }
  return e.thumbUrl;
}
