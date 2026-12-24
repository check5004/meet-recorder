// Google ドライブ保存（drive.file 権限・再開可能アップロード）
import { cfg } from './settings.js';
import { log, now, sleep, safeName } from './util.js';
import { fileBlob, saveState, libChanged, outName, markSeen } from './library.js';
import { baseFor, stripEdit } from './naming.js';
import { store } from './storage.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink,size';
const CHUNK = 8 * 1024 * 1024;

export const G = { token: null, exp: 0, loading: null };
export const driveEvents = new EventTarget();
const changed = () => driveEvents.dispatchEvent(new Event('change'));
/** 1 ファイル版（file:）では Google のログインが通らないので、ドライブ保存は使えない */
export const driveSupported = location.protocol !== 'file:';
/** ドライブ保存を使えるか（初期設定が済んでいるか）。使えない間は、保存ボタンなどを画面に出さない */
export const driveConfigured = () => driveSupported && !!cfg.gClientId;
export const driveConnected = () => !!G.token && now() < G.exp;

export function preloadGIS() {
  if (!driveConfigured() || G.loading || !navigator.onLine) return G.loading;
  G.loading = new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
    sc.onload = () => res();
    sc.onerror = () => { G.loading = null; rej(new Error('Google のログイン部品を読み込めませんでした（オフライン？）')); };
    document.head.appendChild(sc);
  });
  G.loading.catch(() => {});
  return G.loading;
}
export async function getToken() {
  if (driveConnected() && now() < G.exp - 120_000) return G.token;
  if (!cfg.gClientId) { const e = new Error('Google ドライブの初期設定（OAuth クライアント ID）がまだです。設定画面で入力してください。'); e.code = 'noclient'; throw e; }
  await (preloadGIS() || Promise.reject(new Error('オフラインのため Google に接続できません')));
  return new Promise((res, rej) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: cfg.gClientId, scope: SCOPE,
      callback: (r) => {
        if (r.error) { rej(new Error('Google の許可が得られませんでした: ' + r.error)); return; }
        G.token = r.access_token; G.exp = now() + (Number(r.expires_in) || 3600) * 1000;
        changed(); res(G.token);
      },
      error_callback: (err) => rej(new Error(err?.type === 'popup_closed' ? 'ログイン画面が閉じられました' : `ログインできませんでした（${err?.type || 'error'}）。ポップアップがブロックされていないか確認してください`)),
    });
    client.requestAccessToken({ prompt: '' });
  });
}
export function disconnect() {
  try { if (G.token && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(G.token, () => {}); } catch {}
  G.token = null; changed(); log('Google ドライブとの接続を解除しました');
}
async function dfetch(url, opts = {}) {
  const token = await getToken();
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + token } });
  if (r.status === 401) { G.token = null; changed(); throw new Error('Google の接続が切れました。もう一度保存を押してください'); }
  return r;
}
const qEsc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
async function findOrCreateFolder(name, parent) {
  const q = `name='${qEsc(name)}' and mimeType='application/vnd.google-apps.folder' and trashed=false and '${parent}' in parents`;
  const r = await dfetch(`${API}?q=${encodeURIComponent(q)}&fields=files(id,webViewLink)&spaces=drive&pageSize=1`);
  if (!r.ok) throw new Error(`ドライブのフォルダを確認できません (${r.status})`);
  const j = await r.json();
  if (j.files?.length) return j.files[0];
  const c = await dfetch(`${API}?fields=id,webViewLink`, {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }),
  });
  if (!c.ok) throw new Error(`ドライブにフォルダを作れません (${c.status})`);
  return c.json();
}
async function folderAlive(id) {
  const r = await dfetch(`${API}/${encodeURIComponent(id)}?fields=id,trashed`);
  return r.ok && !(await r.json()).trashed;
}
async function ensureRoot() {
  const key = 'meetRecorder.rootFolder.' + cfg.gRoot;
  const cached = localStorage.getItem(key);
  if (cached && await folderAlive(cached)) return cached;
  const f = await findOrCreateFolder(cfg.gRoot || '会議レコーダー', 'root');
  localStorage.setItem(key, f.id);
  return f.id;
}

const rangeEnd = (r) => { const m = r.headers.get('Range')?.match(/bytes=0-(\d+)/); return m ? Number(m[1]) + 1 : null; };
async function queryOffset(session, size) {
  const r = await fetch(session, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` } });
  if (r.status === 308) return { start: rangeEnd(r) ?? 0 };
  if (r.ok) return { done: await r.json() };
  if (r.status === 404 || r.status === 410) return { expired: true };
  throw new Error(`アップロード状況を確認できません (${r.status})`);
}
async function uploadFile(e, f, blob, parentId, driveName, onBytes) {
  const pend = (e.drive.pending ||= {});
  let session = pend[f.name]?.session, start = 0;
  if (session) {
    const q = await queryOffset(session, blob.size).catch(() => ({ expired: true }));
    if (q.done) return q.done;
    if (q.expired) session = null; else start = q.start;
  }
  if (!session) {
    const r = await dfetch(UPLOAD, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': f.mime, 'X-Upload-Content-Length': String(blob.size) },
      body: JSON.stringify({ name: driveName, parents: [parentId], mimeType: f.mime }),
    });
    if (!r.ok) throw new Error(`アップロードを開始できません (${r.status})`);
    session = r.headers.get('Location');
    if (!session) throw new Error('アップロード先を受け取れませんでした');
    pend[f.name] = { session }; saveState(e);
  }
  let fails = 0;
  for (;;) {
    const end = Math.min(start + CHUNK, blob.size);
    onBytes(start);
    let r = null;
    try { r = await fetch(session, { method: 'PUT', headers: { 'Content-Range': `bytes ${start}-${end - 1}/${blob.size}` }, body: blob.slice(start, end) }); } catch {}
    if (r && r.status === 308) { start = rangeEnd(r) ?? end; fails = 0; continue; }
    if (r && r.ok) { delete pend[f.name]; return r.json(); }
    if (r && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
      if (r.status === 404 || r.status === 410) { delete pend[f.name]; saveState(e); }
      throw new Error(`アップロードに失敗しました (${r.status})`);
    }
    if (++fails > 6) throw new Error('通信が不安定でアップロードを完了できませんでした。あとで「続きから保存」を押してください');
    const wait = Math.min(60_000, 2000 * 2 ** (fails - 1));
    e.progress = { text: `通信エラー。${Math.round(wait / 1000)} 秒後に続きから再開します…`, ratio: e.progress?.ratio ?? 0 }; libChanged(e);
    await sleep(wait);
    try {
      const q = await queryOffset(session, blob.size);
      if (q.done) { delete pend[f.name]; return q.done; }
      if (q.expired) { delete pend[f.name]; saveState(e); throw new Error('アップロードの有効期限が切れました。もう一度保存してください'); }
      start = q.start;
    } catch (err) { if (/有効期限/.test(err.message)) throw err; }
  }
}

export let uploadsRunning = 0;
/** 録画（entry）のうち、選んだ種類のファイルをドライブへ */
export async function uploadEntry(e, kinds) {
  if (e.state === 'uploading') return;
  const todo = e.files.filter((f) => kinds.has(f.kind) && !e.drive.files[f.name]);
  if (!todo.length) { e.progress = { text: '選んだものはすべてドライブに保存済みです' }; libChanged(e); return; }
  markSeen(e); e.state = 'uploading'; uploadsRunning++;
  const total = todo.reduce((a, f) => a + f.size, 0); let doneBytes = 0;
  // フォルダ名は「日時_会議名」（編集版も元の録画と同じフォルダに入る）。ファイル名は「日時_会議名（編集）_p01.mp4」
  const folderName = baseFor(e.when, stripEdit(e.title));
  try {
    e.progress = { text: 'Google に接続しています…', ratio: 0 }; libChanged(e);
    await getToken();
    const root = await ensureRoot();
    let parent = root;
    if (cfg.gPerMeeting) {
      if (e.drive.folderId && await folderAlive(e.drive.folderId)) parent = e.drive.folderId;
      else { const fo = await findOrCreateFolder(folderName, root); parent = e.drive.folderId = fo.id; e.drive.folderLink = fo.webViewLink || `https://drive.google.com/drive/folders/${fo.id}`; }
    } else e.drive.folderLink = `https://drive.google.com/drive/folders/${root}`;
    saveState(e);
    for (const f of todo) {
      const blob = await fileBlob(e, f);
      const driveName = outName(e, f);
      const res = await uploadFile(e, f, blob, parent, driveName, (b) => {
        e.progress = { text: `アップロード中 ${driveName}`, ratio: (doneBytes + b) / total, bytes: doneBytes + b, total }; libChanged(e);
      });
      doneBytes += f.size;
      e.drive.files[f.name] = { id: res.id, link: res.webViewLink || '' };
      saveState(e);
      log('ドライブに保存: ' + driveName);
    }
    e.state = 'idle';
    e.progress = { text: `ドライブに保存しました（${todo.length} ファイル）`, done: true };
    if (cfg.gDeleteLocal && e.fromDir && store.dir) {
      for (const f of todo) { try { await store.dir.removeEntry(f.name); e.files = e.files.filter((x) => x !== f); } catch (err) { log(`PC 側を削除できませんでした ${f.name}: ${err.message}`); } }
    }
    return true;
  } catch (err) {
    e.state = 'error';
    e.progress = { text: err.message, error: true, code: err.code };
    log('ドライブ保存エラー: ' + err.message, 'error');
    throw err;
  } finally {
    uploadsRunning--;
    libChanged(e);
  }
}
export const entryDriveStatus = (e) => {
  const saved = e.files.filter((f) => e.drive.files[f.name]).length;
  return saved === 0 ? 'none' : saved === e.files.length ? 'all' : 'some';
};
