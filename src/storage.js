// 保存先フォルダ（File System Access）と書き込み
import { idb, log, dlog, now } from './util.js';
import { isRecDir } from './naming.js';

export const store = { dir: null, candidate: null };
const listeners = new Set();
export function onStore(f) { listeners.add(f); return () => listeners.delete(f); }
const emit = () => listeners.forEach((f) => f(store));

export async function initStorage() {
  try { store.candidate = (await idb.get('dir')) || null; } catch {}
  // インストール版などで許可が残っていれば、そのまま使う
  try {
    if (store.candidate && (await store.candidate.queryPermission({ mode: 'readwrite' })) === 'granted') store.dir = store.candidate;
  } catch {}
  emit();
}
export const canPickFolder = () => 'showDirectoryPicker' in window;

/** 保存先を選ぶ（前回のフォルダがあれば再許可を優先） */
export async function chooseDir({ forceNew = false, candidateOnly = false } = {}) {
  if (!canPickFolder()) { log('このブラウザはフォルダ保存に対応していません'); return null; }
  try {
    if (!forceNew && store.candidate && !store.dir) {
      const p = await store.candidate.requestPermission({ mode: 'readwrite' });
      if (p === 'granted') { store.dir = store.candidate; emit(); log('保存先: ' + store.dir.name); return store.dir; }
    }
    if (candidateOnly) return null;
    const d = await window.showDirectoryPicker({ id: 'meetRecorder', mode: 'readwrite', startIn: 'videos' });
    store.dir = store.candidate = d;
    await idb.set('dir', d);
    log('保存先: ' + d.name);
    emit();
    return d;
  } catch (e) {
    if (e.name !== 'AbortError') log('フォルダを選べませんでした: ' + e.message, 'warn');
    return null;
  }
}
export async function ensureDirPermission() {
  if (!store.dir) return false;
  try {
    if ((await store.dir.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
    return (await store.dir.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch { return false; }
}

// ---------- 録画ごとのフォルダ（保存先フォルダの 1 つ下） ----------
/** 保存先フォルダの中のフォルダ。name が空なら保存先そのもの（フォルダに分ける前の録画は直下にある） */
export const subDir = async (name, opts) => (name ? store.dir.getDirectoryHandle(name, opts) : store.dir);
/** 録画のフォルダを用意して、その名前を返す。使えなければ ''（録画を失わないよう、保存先の直下に入れる） */
export async function makeSubDir(name) {
  try {
    const d = await subDir(name, { create: true });
    // 保存先が深い場所にあると、フォルダは作れても中のファイルが Windows の長さの上限（260 文字）を超えることがある。
    // 録画のファイルより長い名前で、先に試しておく
    const test = `${name}_test_0123456789abcdef.tmp`;
    await d.getFileHandle(test, { create: true });
    await d.removeEntry(test).catch(() => {});
    return name;
  } catch (e) {
    log(`フォルダ「${name}」を使えないので、保存先の直下に入れます: ${e.name} ${e.message}`, 'warn');
    await removeIfEmpty(name);
    return '';
  }
}
/** 録画のフォルダ（日時_会議名）が空なら消す。何か残っていれば（編集版・自分で入れたメモなど）ブラウザが断るので、そのまま残る */
export async function removeIfEmpty(name) {
  if (!isRecDir(name)) return;
  // removeEntry はファイルも消すので、同じ名前のファイルではないことを先に確かめる
  try { await store.dir.getDirectoryHandle(name); await store.dir.removeEntry(name); } catch {}
}
/** dir の中に同じ名前のファイルかフォルダがあるか */
export const exists = (dir, name) => dir.getFileHandle(name).then(() => true, (e) => e.name === 'TypeMismatchError');
/** 画面に出す保存場所（例：録画 ／ 2026-12-17_0903_週次定例） */
export const placeName = (sub) => (store.dir?.name || '保存先フォルダ') + (sub ? ` ／ ${sub}` : '');

const CHECKPOINT_MS = 5 * 60 * 1000; // 録画中のファイルを定期的に確定（ブラウザが落ちても失わない）

/** 録画データを少しずつフォルダに書く */
export class FileSink {
  constructor(dir, name) {
    this.name = name; this.bytes = 0; this.pos = 0; this.err = null; this.lastCp = now();
    this.q = (async () => { this.fh = await dir.getFileHandle(name, { create: true }); this.w = await this.fh.createWritable(); })();
    this.q.catch((e) => this.fail(e));
  }
  fail(e) { if (!this.err) { this.err = e; log(`書き込みエラー(${this.name}): ${e.name} ${e.message}`, 'error'); } }
  write(blob) {
    this.bytes += blob.size;
    this.q = this.q.then(async () => {
      if (this.err) return;
      await this.w.write(blob); this.pos += blob.size;
      if (now() - this.lastCp > CHECKPOINT_MS) {
        this.lastCp = now(); await this.w.close();
        this.w = await this.fh.createWritable({ keepExistingData: true }); await this.w.seek(this.pos);
        dlog(`途中保存(${this.name}): ${(this.pos / 1048576).toFixed(1)}MB`);
      }
    }).catch((e) => this.fail(e));
  }
  close() { return (this.q = this.q.then(() => this.w?.close()).catch((e) => this.fail(e))); }
}

/** フォルダを使わない場合：メモリに溜めて最後にダウンロード */
export class DownloadSink {
  constructor(name, mime, autoDownload = true) { this.name = name; this.mime = mime; this.parts = []; this.bytes = 0; this.auto = autoDownload; }
  write(blob) { this.parts.push(blob); this.bytes += blob.size; }
  async close() {
    this.blob = new Blob(this.parts, { type: this.mime.split(';')[0] }); this.parts = [];
    if (this.auto && this.blob.size) downloadBlob(this.blob, this.name);
  }
}
export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
