// 保存先フォルダ（File System Access）と書き込み
import { idb, log, dlog, now } from './util.js';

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
