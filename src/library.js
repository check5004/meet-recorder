// 録画の一覧（PC のフォルダ／今回の録画）と、その状態の保存
import { idb, log, dlog, safeName } from './util.js';
import { parseBase, baseFor, dirName, editDirName, originalBase, isRecDir } from './naming.js';
import { store, downloadBlob, chooseDir, ensureDirPermission, subDir, makeSubDir, removeIfEmpty, exists, placeName } from './storage.js';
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
/** 録画が入っているフォルダ（保存先フォルダの 1 つ下）の名前。直下にあるなら '' */
export const dirOf = (e) => e.files.find((f) => f.dir)?.dir || '';
/** まだ使われていない土台名。同じ分に同じ名前で録り直しても、前の録画に重ねて書かないようにする（…_2、…_3） */
export async function freeBase(base) {
  for (let n = 1; ; n++) {
    const b = n > 1 ? `${base}_${n}` : base;
    if (!LIB.has(b) && !(store.dir && await exists(store.dir, dirName(b)))) return b;
  }
}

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
  // 録画中に会議名を変えていたら、PC のフォルダ名・ファイル名も今の名前に付け替える
  if (e.fromDir && rec.title !== rec.title0) await renameFiles(e).catch((err) => log('ファイル名を変えられませんでした: ' + err.message));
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

/** 保存先フォルダの直下と、その 1 つ下のフォルダにある録画のファイルを集める（土台名 → ファイル） */
async function listFiles(dir) {
  const groups = new Map(), subs = [];
  const read = async (d, sub) => {
    const found = [];
    for await (const h of d.values()) {
      if (h.kind !== 'file') { if (!sub) subs.push(h); continue; }
      const m = h.name.match(FILE_RE);
      // 下のフォルダには関係のない動画もありうるので、日時の付いた名前（このアプリの録画）だけを拾う
      if (m && (!sub || dateFromBase(m[1]) || dateFromBase(sub))) found.push([h, m]);
    }
    return Promise.all(found.map(async ([h, m]) => {
      const f = await h.getFile();
      return [m[1], { name: h.name, dir: sub, kind: kindOf(h.name), part: +m[2], size: f.size, mime: mimeFromName(h.name), mtime: f.lastModified }];
    }));
  };
  const lists = [await read(dir, '')];
  lists.push(...await Promise.all(subs.map((s) => read(s, s.name).catch((err) => { dlog(`フォルダ「${s.name}」を読み込めませんでした: ${err.message}`); return []; }))));
  for (const [base, f] of lists.flat()) {
    const g = groups.get(base) || [];
    if (!f.size || g.some((x) => x.name === f.name)) continue; // 同じファイルが 2 か所にあれば、先に見つけたほうを使う
    g.push(f); groups.set(base, g);
  }
  return groups;
}

// 読み込みと、名前の変更・削除は、重ならないように順番に行う（移している途中のフォルダを読むと、録画が欠けて見える）
let queue = Promise.resolve();
const inTurn = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

/** 保存先フォルダの中を読み込む */
export async function scanFolder({ interactive = false } = {}) {
  const dir = store.dir;
  if (!dir) return 0;
  try {
    if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') {
      if (!interactive || (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') return 0;
    }
    return await inTurn(() => readFolder(dir));
  } catch (err) { log('フォルダを読み込めませんでした: ' + err.message); return 0; }
}
async function readFolder(dir) {
  const known = new Map([...LIB].filter(([, e]) => e.fromDir)); // 読み込んでいる間に増えた録画には触らない
  const groups = await listFiles(dir);
  for (const [base, files] of groups) {
    const old = LIB.get(base);
    if (old !== known.get(base)) continue;
    const e = old || newEntry(base, { fromDir: true, when: dateFromBase(base) || dateFromBase(files[0].dir) || new Date(Math.min(...files.map((f) => f.mtime))) });
    e.files = files.sort((a, b) => a.part - b.part || a.name.localeCompare(b.name));
    if (!old) { await loadState(e); if (!LIB.has(base)) LIB.set(base, e); }
  }
  // フォルダから消えたものは一覧からも外す
  for (const [base, e] of known) if (LIB.get(base) === e && !groups.has(base) && e.state !== 'uploading') LIB.delete(base);
  libChanged();
  return groups.size;
}

export async function fileBlob(e, f) {
  if (f.blob) return f.blob;
  if (!store.dir) throw new Error('保存先フォルダが選ばれていません');
  return (await (await subDir(f.dir)).getFileHandle(f.name)).getFile();
}
export const partsOf = (e) => [...new Set(e.files.map((f) => f.part))].sort((a, b) => a - b);
export const filesOfKind = (e, k) => e.files.filter((f) => f.kind === k).sort((a, b) => a.part - b.part);
export const totalSize = (e) => e.files.reduce((a, f) => a + f.size, 0);

/**
 * 名前を変える。files: true なら PC のフォルダ名・ファイル名も「日時_新しい名前」に付け替える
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

/** まだ PC に保存していない録画（メモリ上）を、保存先フォルダの中の「日時_会議名」フォルダに書き込む。保存先が無ければ選んでもらう */
export async function saveToFolder(e) {
  if (e.fromDir) return true;
  if (!store.dir) await chooseDir();
  if (!store.dir || !(await ensureDirPermission())) return false;
  // 名前は今の会議名に合わせる（録画後に名前を変えていても反映）
  let nb = fileStem(e);
  if (nb !== e.base && LIB.has(nb)) nb = e.base;
  const plan = e.files.map((f) => ({ f, from: f.name, to: nb + f.name.slice(e.base.length) }));
  for (const p of plan) if (!p.f.blob) throw new Error(`${p.from} のデータがありません（アプリを開き直した可能性があります）`);
  const sub = await makeSubDir(e.edited ? editDirName(nb) : dirName(nb)), dir = await subDir(sub);
  for (const p of plan) if (await exists(dir, p.to)) throw new Error(`同じ名前のファイルがフォルダにあります：${p.to}`);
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
    await removeIfEmpty(sub);
    e.progress = { text: 'PC に保存できませんでした：' + err.message, error: true }; libChanged(e);
    throw err;
  }
  if (nb !== e.base) await moveMeta(e, nb, plan);
  for (const p of plan) { p.f.dir = sub; delete p.f.blob; } // メモリを空ける（以後はフォルダから読む）
  e.fromDir = true; e.progress = { text: `「${placeName(sub)}」に保存しました` };
  saveState(e);
  log(`PC に保存: ${placeName(sub)}（${plan.length} ファイル）`);
  setTimeout(() => { if (e.progress && !e.progress.ratio && !e.progress.error && e.state !== 'uploading') { e.progress = null; libChanged(e); } }, 6000);
  libChanged();
  return true;
}
/** PC に保存していない録画（アプリを閉じると消える） */
export const unsavedEntries = () => [...LIB.values()].filter((e) => !e.fromDir && e.files.some((f) => f.blob));
/** PC のファイル名とフォルダ名を今の会議名に合わせる。できないとき（古いブラウザ・同名あり・保存中）は何もしない */
const renameFiles = (e) => inTurn(async () => {
  const nb = fileStem(e), ob = e.base;
  if (nb === ob || !e.fromDir || !store.dir || e.state === 'uploading' || LIB.has(nb)) return false;
  if ((await store.dir.queryPermission({ mode: 'readwrite' })) !== 'granted') return false;
  const plan = [];
  for (const f of e.files) {
    const d = await subDir(f.dir), h = await d.getFileHandle(f.name).catch(() => null);
    if (!h || typeof h.move !== 'function') return false;
    const to = nb + f.name.slice(ob.length);
    if (await exists(d, to)) return false;
    plan.push({ f, h, d, from: f.name, to });
  }
  if (!(await moveFolder(ob, nb, plan))) await moveFiles(plan);
  await moveMeta(e, nb, plan);
  saveState(e);
  log(`ファイル名を変更: ${ob} → ${nb}`);
  libChanged();
  return true;
});
/** plan のとおりに名前を変える（toDir があればそのフォルダへ移す）。途中で失敗したら元に戻す */
async function moveFiles(plan, toDir) {
  const done = [];
  try {
    for (const p of plan) { await p.h.move(toDir || p.d, p.to); done.push(p); }
  } catch (err) {
    for (const p of done.reverse()) await p.h.move(p.d, p.from).catch(() => {});
    throw err;
  }
}
/**
 * 録画のフォルダ（名前が土台名と同じもの）を、中身ごと新しい名前にする。変えなかったら false。
 * ブラウザではフォルダの名前を変えられないので、新しいフォルダにファイルを移して、空になった元のフォルダを消す。
 * 編集版や自分で入れたメモなども一緒に移す。plan は、この録画のファイルの付け替え
 */
async function moveFolder(ob, nb, plan) {
  const from = dirName(ob), to = dirName(nb);
  const inside = [...LIB.values()].filter((x) => x.files.some((f) => f.dir === from));
  if (from === to || !plan.every((p) => p.f.dir === from) || inside.some((x) => x.state === 'uploading') || await exists(store.dir, to)) return false;
  const d = await subDir(from), all = plan.slice();
  for await (const h of d.values()) {
    if (h.kind !== 'file') return false; // 中にフォルダがあると移せない
    if (!plan.some((p) => p.from === h.name)) all.push({ h, d, from: h.name, to: h.name });
  }
  const made = await makeSubDir(to);
  if (!made) return false;
  try { await moveFiles(all, await subDir(made)); }
  catch (err) { log(`フォルダの名前を変えられませんでした: ${err.message}`, 'warn'); await removeIfEmpty(made); return false; }
  for (const x of inside) for (const f of x.files) if (f.dir === from) f.dir = made;
  await removeIfEmpty(from);
  return true;
}
/** 保存先の直下にある、フォルダに分ける前の録画。名前に日時の無いファイルは、このアプリの録画とは限らないので数えない */
export const looseEntries = () => (store.dir && 'move' in FileSystemFileHandle.prototype
  ? [...LIB.values()].filter((e) => e.fromDir && isRecDir(editDirName(e.base)) && e.files.some((f) => !f.dir)) : []);
/**
 * フォルダに分ける前の録画を、今の録画と同じ「日時_会議名」のフォルダに入れる。ファイルの名前は変えない。
 * 1 件ずつ移し、動かせなかった録画は元の場所に残して次へ進む。{ done: まとめた件数, failed: [{ e, why }] } を返す
 */
export async function gatherLoose(onProgress = () => {}) {
  const list = looseEntries().sort((a, b) => (a.base < b.base ? -1 : 1)); // 元の録画を、その編集版より先に
  const failed = [];
  for (const [i, e] of list.entries()) {
    onProgress(e, i, list.length);
    const why = await gatherOne(e);
    if (why) failed.push({ e, why });
  }
  const done = list.filter((e) => e.files.every((f) => f.dir)).length;
  log(`以前の録画をフォルダにまとめました: ${done} 件${failed.length ? `（動かせなかった録画 ${failed.length} 件）` : ''}`);
  return { done, failed };
}
/** 1 件をフォルダに移す。動かせなければ、その理由（画面に出す文）を返す */
const gatherOne = (e) => inTurn(async () => {
  const files = e.files.filter((f) => !f.dir);
  if (LIB.get(e.base) !== e || !files.length) return ''; // 順番を待つ間に、削除や移動が済んでいた
  if (e.state === 'uploading') return 'ドライブへ送っている途中です';
  // 一部がもうフォルダにあるなら、そこへ。編集版は、元の録画があるフォルダへ
  const sub = await makeSubDir(dirOf(e) || dirOf(LIB.get(originalBase(e.base)) || e) || editDirName(e.base));
  if (!sub) return 'フォルダを作れませんでした。保存先が深い場所にあると、名前が長すぎて作れないことがあります';
  try {
    const dir = await subDir(sub), plan = [];
    for (const f of files) {
      if (await exists(dir, f.name)) return '同じ名前のファイルが、もうフォルダにあります';
      plan.push({ f, h: await store.dir.getFileHandle(f.name), d: store.dir, from: f.name, to: f.name });
    }
    await moveFiles(plan, dir);
  } catch (err) {
    log(`フォルダに移せませんでした: ${e.base}（${err.name} ${err.message}）`, 'warn');
    await removeIfEmpty(sub);
    return '動かせませんでした。ほかのアプリで開いていたら、閉じてからもう一度押してください';
  }
  for (const f of files) f.dir = sub;
  dlog(`フォルダに移動: ${e.base} → ${sub}（${files.length} ファイル）`);
  libChanged(e);
  return '';
});
/** PC のファイルを消し、空になった録画のフォルダも消す。消せたファイルを返す */
export const removeFiles = (files) => inTurn(async () => {
  const gone = [];
  for (const f of files) {
    try { await (await subDir(f.dir)).removeEntry(f.name); gone.push(f); } catch (err) { log(`削除できませんでした ${f.name}: ${err.message}`); }
  }
  for (const d of new Set(gone.map((f) => f.dir))) await removeIfEmpty(d);
  return gone;
});
export async function deleteEntry(e) {
  if (e.fromDir && store.dir) await removeFiles(e.files);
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
