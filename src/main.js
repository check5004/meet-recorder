// アプリの骨組み：サイドバー・画面切り替え・録画完了シート・PWA
import { h, icon, $, toast, fmtClock, log, closeModals } from './util.js';
import { cfg } from './settings.js';
import { R, S, startTicker, setSysTrack } from './recorder.js';
import { initStorage, store } from './storage.js';
import { addFinished, scanFolder, LIB, libEvents } from './library.js';
import { preloadGIS } from './drive.js';
import { mountRecord } from './views/record.js';
import { mountLibrary } from './views/library.js';
import { mountEditor } from './views/editor.js';
import { mountSettings } from './views/settings.js';
import { showFinishSheet } from './views/dialogs.js';
import { initPWA } from './pwa.js';
import { APP_VERSION, GUIDE_URL } from './version.js';
import { initDebugLog, stateLine, exportLogs } from './debuglog.js';

const NAV = [
  { id: 'record', label: '録画', icon: 'record' },
  { id: 'library', label: 'ライブラリ', icon: 'library' },
  { id: 'edit', label: '編集', icon: 'edit' },
];
export const DEBUG = new URLSearchParams(location.search).has('debug');
let current = null; // { id, unmount }

function buildShell() {
  const side = h('nav', { id: 'side' },
    // アプリ名はメニューと見分けがつくよう区切り線で分け、押すと録画画面へ
    h('a', { class: 'brand', href: '#/record', title: '会議レコーダー（録画画面へ）' }, h('span', { class: 'logo' }), h('span', null, '会議', h('br'), 'レコーダー')),
    h('div', { class: 'nav-group' },
      NAV.map((n) => h('a', { class: 'nav', href: '#/' + n.id, 'data-nav': n.id }, icon(n.icon, 22), h('span', null, n.label), n.id === 'library' ? h('i', { class: 'badge', id: 'libBadge' }) : null))),
    h('div', { class: 'grow' }),
    h('div', { class: 'nav-group' },
      // rel=opener：インストール版でも、アプリの画面を置き換えずに別の窓で開く（録画は続く）
      h('a', { class: 'nav', href: GUIDE_URL, target: '_blank', rel: 'opener', title: '使い方（別の窓で開きます）' }, icon('help', 22), h('span', null, '使い方')),
      h('a', { class: 'nav', href: '#/settings', 'data-nav': 'settings' }, icon('settings', 22), h('span', null, '設定'))),
    h('a', { class: 'ver', href: '#/settings', title: 'バージョン（押すと更新内容）', onClick: () => setTimeout(() => document.getElementById('changelog')?.scrollIntoView({ block: 'start' }), 50) }, 'v' + APP_VERSION),
  );
  const pill = h('a', { id: 'recPill', href: '#/record', hidden: true }, h('span', { class: 'dot' }), h('span', { class: 'txt' }));
  document.body.append(h('div', { id: 'app' }, side, h('main', { id: 'view' })), pill);
}

function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'record';
  const [id, ...rest] = hash.split('/');
  const arg = rest.length ? decodeURIComponent(rest.join('/')) : null;
  const key = id + (arg ? '/' + arg : '');
  if (current?.key === key) return;
  closeModals();
  current?.unmount?.();
  const view = $('#view');
  view.replaceChildren();
  view.className = 'view-' + id;
  let unmount;
  if (id === 'library') unmount = mountLibrary(view);
  else if (id === 'edit') unmount = mountEditor(view, arg);
  else if (id === 'settings') unmount = mountSettings(view);
  else unmount = mountRecord(view);
  current = { key, id, unmount };
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === (id === 'edit' ? 'edit' : id)));
  updatePill();
}

function updatePill() {
  const pill = $('#recPill'); if (!pill) return;
  const rec = S.rec;
  pill.hidden = !rec || current?.id === 'record';
  if (rec) {
    const warn = S.warnings.length > 0;
    pill.classList.toggle('warn', warn);
    pill.classList.toggle('paused', rec.state !== 'recording');
    pill.querySelector('.txt').textContent = (warn ? '⚠ ' : '') + (rec.state === 'recording' ? '録画中 ' : '一時停止 ') + fmtClock(rec.recMs);
  }
  // タブ名（タスクバー）も録画状態を表す
  if (rec) {
    const warn = S.warnings.length > 0, blink = Math.floor(performance.now() / 800) % 2 === 0;
    document.title = (warn ? (blink ? '⚠⚠ 音声警告' : '⚠ 音声警告') : rec.state === 'recording' ? '● 録画中' : '一時停止') + ' ' + fmtClock(rec.recMs) + ' - 会議レコーダー';
    setFavicon(warn ? 'warn' : 'rec');
  } else if (!document.title.startsWith('会議レコーダー')) { document.title = '会議レコーダー'; setFavicon('normal'); }
}
const ICO = {
  normal: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='6' fill='%23ef4444'/%3E%3C/svg%3E",
  rec: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='7' fill='%23fff'/%3E%3Ccircle cx='8' cy='8' r='5' fill='%23ef4444'/%3E%3C/svg%3E",
  warn: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M8 1L15 15H1z' fill='%23f59e0b'/%3E%3Ctext x='8' y='14' font-size='9' text-anchor='middle' fill='black' font-weight='bold'%3E!%3C/text%3E%3C/svg%3E",
};
let curIco = '';
function setFavicon(k) {
  if (k === curIco) return; curIco = k;
  let l = document.querySelector('link[rel=icon]');
  if (!l) { l = h('link', { rel: 'icon' }); document.head.append(l); }
  l.href = ICO[k];
}
/** 「ライブラリ」のバッジ：数字＝まだ見ていない録画の数、↑＝ドライブへ送信中 */
function updateBadge() {
  const b = $('#libBadge'); if (!b) return;
  const all = [...LIB.values()], n = all.filter((e) => e.isNew).length, up = !n && all.some((e) => e.state === 'uploading');
  b.textContent = n ? String(n) : up ? '↑' : ''; b.hidden = !n && !up;
  b.classList.toggle('up', up);
  b.parentElement.title = n ? `まだ見ていない録画が ${n} 件あります` : up ? 'ドライブへ送っています' : '';
}

async function init() {
  initDebugLog();
  buildShell();
  await initStorage();
  startTicker();
  R.addEventListener('tick', updatePill);
  R.addEventListener('change', updatePill);
  R.addEventListener('finished', async (ev) => {
    const e = await addFinished(ev.detail);
    if (e) showFinishSheet(e);
    updateBadge();
  });
  libEvents.addEventListener('change', updateBadge);
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', (e) => { if (S.rec || [...LIB.values()].some((x) => x.state === 'uploading' || (!x.fromDir && x.files.some((f) => f.blob)))) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('click', () => { if (S.ac?.state === 'suspended') S.ac.resume(); });
  if (store.dir) await scanFolder();
  route();
  preloadGIS();
  initPWA();
  const problems = [];
  if (!navigator.mediaDevices?.getDisplayMedia) problems.push('画面の取り込み');
  if (!('MediaRecorder' in window)) problems.push('録画');
  if (!('VideoEncoder' in window)) problems.push('編集の書き出し');
  if (problems.length) log('使えない機能: ' + problems.join('・'), 'warn');
  if (problems.length) toast(`このブラウザでは ${problems.join('・')} が使えません。Chrome か Edge の最新版で開いてください。`, 'error', 12000);
  if (DEBUG) window.__mr = { S, R, cfg, LIB, store, setSysTrack, scanFolder, stateLine, exportLogs };
}
init();
