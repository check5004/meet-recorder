// 録画の一覧（PC のフォルダ／今回の録画）と、その状態の保存
import { idb, log, safeName } from './util.js';
import { parseBase, baseFor } from './naming.js';
import { store, downloadBlob, chooseDir, ensureDirPermission } from './storage.js';
import { mediaDuration, thumbnailOf } from './media.js';
import { rememberTitle } from './titles.js';

export const LIB = new Map(); // base -> entry
export const libEvents = new EventTarget();
export const libChanged = (e) => libEvents.dispatchEvent(new CustomEvent('change', { detail: e }));

const FILE_RE = /^(.+)_p(\d+)(_相手|_自分)?\.(mp4|m4a|webm)$/;
export const KIND_LABEL = { main: '動画', sys: '相手の声', mic: '自分の声' };
const mimeFromName = (n) => n.endsWith('.mp4') ? 'video/mp4' : n.endsWith('.m4a') ? 'audio/mp4' : /_(相手|自分)\./.test(n) ? 'audio/webm' : 'video/webm';
const kindOf = (n) => n.includes('_相手.') ? 'sys' : n.includes('_自分.') ? 'mic' : 'main';
const dateFromBase = (b) => parseBase(b).when;
const titleFromBase = (b) => parseBase(b).title;
/** ダウンロードやドライブで使う名前（日時_会議名）。ファイル名の土台 base とは別に、今の会議名から作る */
export const fileStem = (e) => baseFor(e.when, e.title);
export const outName = (e, f) => fileStem(e) + f.name.slice(e.base.length);

// isNew：まだ見ていない録画（左メニューの件数になる）。見たら markSeen で外す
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
  return [...LIB.values()].sort((a, b) => b.when - a.when);
}
/** 録画を見た（ライブラリに並んだ・開いた・編集した・ドライブに送った）。左メニューの件数から外す */
export function markSeen(e) {
  if (!e.isNew) return;
  e.isNew = false; libChanged(e);
}

/** 録画が終わったときに一覧へ追加 */
export async function addFinished(rec) {
  if (!rec.out.length) return null;
  const e = newEntry(rec.base, { title: rec.title || titleFromBase(rec.base), when: rec.startedDate, recMs: rec.recMs, durSec: rec.recMs / 1000, files: rec.out.slice(), fromDir: rec.useDir, isNew: true });
  await loadState(e);
  e.title = rec.title || e.title; e.recMs = rec.recMs; e.durSec = rec.recMs / 1000;
  saveState(e);
  LIB.set(e.base, e);
  rememberTitle(e.title);
  // 録画中に会議名を変えていたら、PC のファイル名も今の名前に付け替える
  if (e.fromDir && fileStem(e) !== e.base) await renameFiles(e).catch((err) => log('ファイル名を変えられませんでした: ' + err.message));
  libChanged(e);
  return e;
}
/** 書き出し結果などを一覧へ追加 */
export async function addEntryFromFiles(base, files, { fromDir, title, durSec, when }) {
  const e = newEntry(base, { files, fromDir, title: title || titleFromBase(base), durSec: durSec || 0, when: when || dateFromBase(base) || new Date(), edited: true });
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

/**
 * 名前を変える。files: true なら PC のフォルダ内のファイル名も「日時_新しい名前」に付け替える
 * （編集画面で開いている録画では files を付けないこと）
 */
export async function renameEntry(e, title, { files = false } = {}) {
  // 表示名はそのまま残す（ファイル名にするときだけ safeName をかける）
  const t = String(title).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
  if (!t) return;
  if (!e.edited) rememberTitle(t, { replace: e.title });
  e.title = t; saveState(e); libChanged(e);
  if (files) await renameFiles(e).catch((err) => log('ファイル名を変えられませんでした: ' + err.message));
}

const IDB_KEYS = ['drv:', 'meta:', 'thumb:', 'edit:', 'ana:'];

/** 土台名（base）を付け替えたあとの後始末：ドライブの記録・IndexedDB・一覧のキー */
async function moveMeta(e, nb, renames) {
  const ob = e.base;
  for (const { f, from, to } of renames) {
    f.name = to;
    for (const m of [e.drive.files, e.drive.pending]) if (m && from in m) { m[to] = m[from]; delete m[from]; }
  }
  for (const k of IDB_KEYS) { const v = await idb.get(k + ob); if (v != null) { await idb.set(k + nb, v); await idb.del(k + ob); } }
  LIB.delete(ob); e.base = nb; LIB.set(nb, e);
}

/** まだ PC に保存していない録画（メモリ上）を、保存先フォルダに書き込む。フォルダが無ければ選んでもらう */
export async function saveToFolder(e) {
  if (e.fromDir) return true;
  if (!store.dir) await chooseDir();
  if (!store.dir || !(await ensureDirPermission())) return false;
  const dir = store.dir;
  // 名前は今の会議名に合わせる（録画後に名前を変えていても反映）
  let nb = fileStem(e);
  if (nb !== e.base && LIB.has(nb)) nb = e.base;
  const plan = e.files.map((f) => ({ f, from: f.name, to: nb + f.name.slice(e.base.length) }));
  for (const p of plan) {
    if (!p.f.blob) throw new Error(`${p.from} のデータがありません（アプリを開き直した可能性があります）`);
    if (await dir.getFileHandle(p.to).then(() => true, () => false)) throw new Error(`同じ名前のファイルがフォルダにあります：${p.to}`);
  }
  e.progress = { text: 'PC のフォルダに保存しています…', ratio: 0 }; libChanged(e);
  const written = [];
  try {
    const total = plan.reduce((a, p) => a + p.f.blob.size, 0); let done = 0;
    for (const p of plan) {
      const fh = await dir.getFileHandle(p.to, { create: true }); written.push(p.to);
      const w = await fh.createWritable(); await w.write(p.f.blob); await w.close();
      done += p.f.blob.size; e.progress = { text: 'PC のフォルダに保存しています…', ratio: done / total }; libChanged(e);
    }
  } catch (err) {
    for (const n of written) await dir.removeEntry(n).catch(() => {});
    e.progress = { text: 'PC に保存できませんでした：' + err.message, error: true }; libChanged(e);
    throw err;
  }
  if (nb !== e.base) await moveMeta(e, nb, plan);
  for (const p of plan) delete p.f.blob; // メモリを空ける（以後はフォルダから読む）
  e.fromDir = true; e.progress = { text: `「${dir.name || '保存先フォルダ'}」に保存しました` };
  saveState(e);
  log(`PC に保存: ${e.base}（${plan.length} ファイル）`);
  setTimeout(() => { if (e.progress && !e.progress.ratio && !e.progress.error && e.state !== 'uploading') { e.progress = null; libChanged(e); } }, 6000);
  libChanged();
  return true;
}
/** PC に保存していない録画（アプリを閉じると消える） */
export const unsavedEntries = () => [...LIB.values()].filter((e) => !e.fromDir && e.files.some((f) => f.blob));
/** PC のファイル名を今の会議名に合わせる。できないとき（古いブラウザ・同名あり・保存中）は何もしない */
async function renameFiles(e) {
  const nb = fileStem(e);
  if (nb === e.base || !e.fromDir || !store.dir || e.state === 'uploading' || LIB.has(nb)) return false;
  if ((await store.dir.queryPermission({ mode: 'readwrite' })) !== 'granted') return false;
  const plan = [];
  for (const f of e.files) {
    const h = await store.dir.getFileHandle(f.name).catch(() => null);
    if (!h || typeof h.move !== 'function') return false;
    const to = nb + f.name.slice(e.base.length);
    if (await store.dir.getFileHandle(to).then(() => true, () => false)) return false;
    plan.push({ f, h, from: f.name, to });
  }
  const done = [];
  try {
    for (const p of plan) { await p.h.move(p.to); done.push(p); }
  } catch (err) {
    for (const p of done.reverse()) await p.h.move(p.from).catch(() => {});
    throw err;
  }
  const ob = e.base;
  await moveMeta(e, nb, plan);
  saveState(e);
  log(`ファイル名を変更: ${ob} → ${nb}`);
  libChanged();
  return true;
}
export async function deleteEntry(e) {
  if (e.fromDir && store.dir) {
    for (const f of e.files) { try { await store.dir.removeEntry(f.name); } catch (err) { log(`削除できませんでした ${f.name}: ${err.message}`); } }
  }
  if (e.thumbUrl) URL.revokeObjectURL(e.thumbUrl);
  LIB.delete(e.base);
  for (const k of IDB_KEYS) idb.del(k + e.base);
  log('削除: ' + e.title);
  libChanged();
}
export async function downloadEntry(e, kinds = new Set(['main'])) {
  for (const f of e.files.filter((x) => kinds.has(x.kind))) downloadBlob(await fileBlob(e, f), outName(e, f));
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
