// 共通の小物：DOM 生成、書式、保存（IndexedDB）、通知、ダイアログ、アイコン

export const now = () => performance.now();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 小さな DOM ビルダー: h('div', {class:'x', onClick: fn}, 'text', child) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}
/** replaceChildren の null を無視する版 */
export function fill(el, ...children) { el.replaceChildren(); append(el, children); return el; }
function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export function icon(name, size = 18) {
  const s = h('span', { class: 'ic', html: ICONS[name] || '' });
  s.style.width = s.style.height = size + 'px';
  return s;
}

// ---------- 書式 ----------
const p2 = (n) => String(n).padStart(2, '0');
/** 秒 → 1:02:03 / 2:03 */
export function fmtDur(sec, withFrac = false) {
  if (!isFinite(sec)) return '--:--';
  const neg = sec < 0; sec = Math.abs(sec);
  const t = Math.floor(sec), hh = Math.floor(t / 3600), mm = Math.floor(t / 60) % 60, ss = t % 60;
  let s = hh ? `${hh}:${p2(mm)}:${p2(ss)}` : `${mm}:${p2(ss)}`;
  if (withFrac) s += '.' + Math.floor((sec - t) * 10);
  return (neg ? '-' : '') + s;
}
/** ミリ秒 → 00:00:00 */
export function fmtClock(ms) {
  const s = Math.floor(ms / 1000);
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}`;
}
export function fmtMB(b) {
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB';
  if (b >= 100 * 1024 ** 2) return Math.round(b / 1024 ** 2) + ' MB';
  return (b / 1024 ** 2).toFixed(1) + ' MB';
}
export function fmtDate(d) {
  return `${d.getFullYear()}/${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
export function stamp(d = new Date()) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
}
/** ファイル名・フォルダ名に使える形にする。目に見えない制御文字（絵文字をつなぐ文字など）は、ブラウザが名前に使わせないので落とす */
export function safeName(s) { return (s || '').replace(/[\\/:*?"<>|\n\r\t]/g, '_').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim() || '録画'; }
export function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---------- ログ ----------
// 画面のログ欄に出すほか、IndexedDB にも残す（再読み込み・クラッシュ・ブラウザの再起動のあとでも原因を追えるように）
// level: 'debug'（詳しい状態）| 'info' | 'warn' | 'error'
const LOGS = [];
const logListeners = new Set();
const LV = { debug: 'D', info: 'I', warn: 'W', error: 'E' };
export const LOG_SESSION = Date.now().toString(36);
const p3 = (n) => String(n).padStart(3, '0');
const hms = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
/** 書き出し用の 1 行（日付・ミリ秒・レベル付き） */
export function fmtLogEntry(e) {
  const d = new Date(e.t);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${hms(d)}.${p3(d.getMilliseconds())} [${LV[e.l] || 'I'}] ${e.m}`;
}
/** 画面のログ欄用の 1 行 */
const fmtShort = (e) => `[${hms(new Date(e.t))}]${e.l === 'info' ? '' : ' ' + ({ debug: '·', warn: '⚠', error: '✖' }[e.l] || '')} ${e.m}`;
export function log(msg, level = 'info') {
  const e = { t: Date.now(), s: LOG_SESSION, l: LV[level] ? level : 'info', m: String(msg) };
  LOGS.push(e); if (LOGS.length > 2000) LOGS.shift();
  (e.l === 'error' ? console.error : e.l === 'warn' ? console.warn : e.l === 'debug' ? console.debug : console.log)('[会議レコーダー]', e.m);
  logQueue.push(e);
  if (e.l === 'error' || e.l === 'warn') flushLogs(); else if (!flushTimer) flushTimer = setTimeout(flushLogs, 2000);
  const line = fmtShort(e);
  logListeners.forEach((f) => f(line, e));
}
export const dlog = (msg) => log(msg, 'debug');
export function getLogs() { return LOGS.map(fmtShort); }
export function onLog(f) { logListeners.add(f); return () => logListeners.delete(f); }

let logQueue = [], flushTimer = 0, logStoreOk = true;
// ログは設定などとは別のデータベースに置く（既存のデータベースの版を上げると、開いたままの古い画面があるときに止まるため）
let ldbp = null, ldbConn = null;
function logDb() {
  return ldbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('meetRecorderLogs', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('logs', { autoIncrement: true });
    r.onsuccess = () => { ldbConn = r.result; r.result.onversionchange = () => { r.result.close(); ldbp = null; ldbConn = null; }; res(r.result); };
    r.onerror = () => { ldbp = null; rej(r.error); };
    r.onblocked = () => { ldbp = null; rej(new Error('blocked')); };
  });
}
export async function flushLogs() {
  clearTimeout(flushTimer); flushTimer = 0;
  if (!logQueue.length || !logStoreOk) return;
  const batch = logQueue; logQueue = [];
  try {
    // 開いていればすぐ書く（ページを閉じる直前でも書き込みが間に合うように、await を挟まない）
    const d = ldbConn || await logDb();
    await new Promise((res) => { const tx = d.transaction('logs', 'readwrite'); const os = tx.objectStore('logs'); batch.forEach((e) => os.add(e)); tx.oncomplete = res; tx.onerror = res; tx.onabort = res; });
  } catch (err) { logStoreOk = false; console.warn('[会議レコーダー] ログを保存できません', err); }
}
// ページを閉じる直前は IndexedDB の書き込みが間に合わないことがあるので、localStorage に退避して次の起動で取り込む
const STASH_KEY = 'meetRecorder.logStash';
export function stashLogs() {
  if (!logQueue.length) return;
  try {
    const prev = JSON.parse(localStorage.getItem(STASH_KEY) || '[]');
    localStorage.setItem(STASH_KEY, JSON.stringify(prev.concat(logQueue).slice(-500)));
    logQueue = []; clearTimeout(flushTimer); flushTimer = 0;
  } catch {}
}
export function restoreStashedLogs() {
  try {
    const st = JSON.parse(localStorage.getItem(STASH_KEY) || '[]');
    localStorage.removeItem(STASH_KEY);
    if (st.length) { logQueue = st.concat(logQueue); flushLogs(); }
  } catch {}
}
const LOG_KEEP_DAYS = 14, LOG_KEEP_MAX = 50_000;
/** 古いログを消す（14 日より前・5 万行を超えた分） */
export async function pruneLogs() {
  try {
    const d = await logDb();
    const cutoff = Date.now() - LOG_KEEP_DAYS * 86400_000;
    await new Promise((res) => {
      const tx = d.transaction('logs', 'readwrite'); const os = tx.objectStore('logs');
      const cr = os.count();
      cr.onsuccess = () => {
        let extra = cr.result - LOG_KEEP_MAX;
        os.openCursor().onsuccess = (ev) => {
          const c = ev.target.result; if (!c) return;
          if (extra > 0 || c.value.t < cutoff) { c.delete(); extra--; c.continue(); }
        };
      };
      tx.oncomplete = res; tx.onerror = res; tx.onabort = res;
    });
  } catch {}
}
/** 残っているログ（古い順）。sinceMs を渡すとそれ以降だけ */
export async function readStoredLogs(sinceMs = 0) {
  await flushLogs();
  try {
    const d = await logDb();
    return await new Promise((res) => {
      const r = d.transaction('logs').objectStore('logs').getAll();
      r.onsuccess = () => res(r.result.filter((e) => e.t >= sinceMs)); r.onerror = () => res([]);
    });
  } catch { return LOGS.filter((e) => e.t >= sinceMs); }
}
export async function clearStoredLogs() {
  logQueue = []; LOGS.length = 0;
  try { const d = await logDb(); await new Promise((res) => { const tx = d.transaction('logs', 'readwrite'); tx.objectStore('logs').clear(); tx.oncomplete = res; tx.onerror = res; }); } catch {}
}

// ---------- IndexedDB（小さなキー・バリュー） ----------
let dbp = null;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('meetRecorder', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = null; rej(r.error); };
  });
}
export const idb = {
  async get(k) {
    try { const d = await db(); return await new Promise((res) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); }); }
    catch { return undefined; }
  },
  async set(k, v) {
    try { const d = await db(); await new Promise((res) => { const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = res; }); } catch {}
  },
  async del(k) {
    try { const d = await db(); await new Promise((res) => { const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(k); tx.oncomplete = res; tx.onerror = res; }); } catch {}
  },
};

// ---------- トースト ----------
export function toast(msg, kind = 'info', ms = 4000) {
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
  const t = h('div', { class: 'toast ' + kind }, icon(kind === 'error' ? 'warn' : kind === 'ok' ? 'check' : 'info', 16), h('span', null, msg));
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

// ---------- モーダル ----------
const openModals = new Set();
/** 画面を移ったときに開いているモーダルを閉じる（locked のものは残す） */
export function closeModals() { for (const m of [...openModals]) if (!m.locked) m.close(); }
/** locked: 書き出し中など、外側クリック・Esc・画面移動で閉じない */
export function modal({ title, body, actions = [], wide = false, onClose, locked = false }) {
  const back = h('div', { class: 'modal-back' });
  const rec = { locked, close: () => close() };
  const close = () => { if (!back.isConnected) return; openModals.delete(rec); back.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape' && !locked) close(); };
  const box = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog' },
    h('div', { class: 'modal-head' }, h('h3', null, title), locked ? null : h('button', { class: 'icon-btn', title: '閉じる', onClick: close }, icon('x'))),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('div', { class: 'modal-foot' }, actions.map((a) =>
      h('button', { class: 'btn ' + (a.kind || ''), onClick: async () => { const keep = await a.onClick?.(); if (keep !== true) close(); } }, a.icon ? icon(a.icon, 16) : null, a.label))) : null);
  back.append(box);
  back.addEventListener('pointerdown', (e) => { if (e.target === back && !locked) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  openModals.add(rec);
  return { close, el: box };
}
export function confirmDialog(title, message, okLabel = 'OK', danger = false) {
  return new Promise((res) => {
    let done = false;
    const m = modal({
      title, body: h('p', { class: 'pre' }, message),
      actions: [
        { label: 'キャンセル', onClick: () => { done = true; res(false); } },
        { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => { done = true; res(true); } },
      ],
      onClose: () => { if (!done) res(false); },
    });
    m.el.querySelector('.modal-foot .btn:last-child')?.focus();
  });
}

// ---------- アイコン（線画 SVG） ----------
const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
export const ICONS = {
  expand: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  shrink: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
  record: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4" fill="currentColor"/>'),
  library: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 4v5M16 4v5"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  tab: svg('<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18M7 5v4"/>'),
  window: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8h18"/><circle cx="6" cy="6" r=".5" fill="currentColor"/><circle cx="8.5" cy="6" r=".5" fill="currentColor"/>'),
  monitor: svg('<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
  crop: svg('<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>'),
  mic: svg('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/>'),
  speaker: svg('<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
  mute: svg('<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M23 9l-6 6M17 9l6 6"/>'),
  play: svg('<path d="M7 4l13 8-13 8z" fill="currentColor"/>'),
  pause: svg('<rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/>'),
  stop: svg('<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/>'),
  scissors: svg('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12"/>'),
  split: svg('<path d="M12 2v20"/><path d="M8 6H4v12h4M16 6h4v12h-4"/>'),
  magic: svg('<path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5"/>'),
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'),
  redo: svg('<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>'),
  drive: svg('<path d="M8 3h8l6 11H14z"/><path d="M8 3L2 14l4 7 6-11"/><path d="M6 21h12l4-7"/>'),
  trash: svg('<path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15"/>'),
  external: svg('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  check: svg('<path d="M5 12l5 5L20 7"/>'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  warn: svg('<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.5"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8M12 16.6v.4"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>'),
  zoomIn: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5M8 11h6M11 8v6"/>'),
  zoomOut: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5M8 11h6"/>'),
  fit: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  download: svg('<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>'),
  export: svg('<path d="M12 15V3M7 8l5-5 5 5"/><path d="M4 14v6h16v-6"/>'),
  refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>'),
  back: svg('<path d="M15 18l-6-6 6-6"/>'),
  skipBack: svg('<path d="M19 20L9 12l10-8z" fill="currentColor"/><path d="M5 4v16"/>'),
  skipFwd: svg('<path d="M5 4l10 8-10 8z" fill="currentColor"/><path d="M19 4v16"/>'),
  film: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4"/>'),
  wave: svg('<path d="M2 12h2M6 8v8M10 5v14M14 8v8M18 10v4M22 12h-2"/>'),
  pip: svg('<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="12" width="8" height="6" rx="1" fill="currentColor"/>'),
  install: svg('<path d="M12 3v11M8 10l4 4 4-4"/><rect x="3" y="16" width="18" height="5" rx="1"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  star: svg('<path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1L3.2 9.4l6.1-.8z"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'),
  eye: svg('<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>'),
};
