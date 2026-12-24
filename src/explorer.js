// 保存先フォルダをエクスプローラーで開く
// ブラウザ（Web アプリ）はそのままではエクスプローラーを起動できないため、
// 最初の 1 回だけ「meetrec-folder:」というリンクで explorer.exe が開くようにする設定（.reg）を入れてもらう。
// ・設定は HKEY_CURRENT_USER のみ（管理者権限は不要）
// ・開くフォルダは .reg の中に固定で書く。リンク側から場所やコマンドを渡す仕組みにはしない
//   （ほかのサイトがこのリンクを踏ませても、そのフォルダが開くだけ）
import { downloadBlob } from './storage.js';

export const PROTO = 'meetrec-folder';
const KEY = 'meetRecorder.explorer';
export const REG_NAME = 'recorder-open-folder.reg';

export const isWindows = () => /Win/i.test(navigator.userAgentData?.platform || navigator.platform || '');

/** 設定済みの内容 { path, name } */
export function explorerSetup() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
export const explorerEvents = new EventTarget();
export function saveExplorerSetup(path, name) { localStorage.setItem(KEY, JSON.stringify({ path, name, at: Date.now() })); explorerEvents.dispatchEvent(new Event('change')); }
export function clearExplorerSetup() { localStorage.removeItem(KEY); }
/** 今の保存先フォルダについて設定済みか */
export const explorerReady = (dirName) => { const s = explorerSetup(); return !!(s?.path && (!dirName || s.name === dirName)); };

/** 初期値：ビデオ フォルダの中の「（フォルダ名）」 */
export const guessPath = (dirName) => `%USERPROFILE%\\Videos\\${dirName || '録画'}`;

/**
 * 貼り付けられた場所を整える。ファイルのパス（Ctrl+Shift+C の "…\xx.mp4"）ならフォルダにする。
 * 返り値 { path, error, warn }
 */
export function normalizePath(raw, dirName) {
  let p = String(raw || '').trim().replace(/^"+|"+$/g, '').trim();
  if (!p) return { error: 'フォルダの場所を入れてください' };
  if (/["\r\n<>|*?]/.test(p)) return { error: '場所に使えない文字が入っています' };
  if (/\.(mp4|m4a|webm|txt)$/i.test(p)) p = p.replace(/\\[^\\]+$/, '');
  if (p.length > 3) p = p.replace(/\\+$/, '');
  if (!/^([a-z]:\\|\\\\|%[a-z0-9_]+%)/i.test(p)) return { error: '「C:\\Users\\…」のような場所を入れてください（エクスプローラーのアドレス欄をクリックするとコピーできます）' };
  // 録画のフォルダの中からコピーしたときは、1 つ上（保存先フォルダ）を開くようにする
  const parts = p.split('\\');
  if (dirName && parts.at(-1) !== dirName && parts.at(-2) === dirName) { parts.pop(); p = parts.join('\\'); }
  const last = parts.at(-1);
  const warn = dirName && last !== dirName ? `アプリで選んでいるフォルダ名は「${dirName}」ですが、入力した場所の最後は「${last}」です。合っているか確認してください。` : null;
  return { path: p, warn };
}

function utf16le(s) {
  const b = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[i * 2] = c & 255; b[i * 2 + 1] = c >> 8; }
  return b;
}
/** REG_EXPAND_SZ を .reg の hex(2) 形式で（%USERPROFILE% などを展開させるため） */
function hex2(s) {
  const bytes = [...utf16le(s + '\0')].map((x) => x.toString(16).padStart(2, '0'));
  const lines = [];
  for (let i = 0; i < bytes.length; i += 24) lines.push(bytes.slice(i, i + 24).join(','));
  return 'hex(2):' + lines.join(',\\\r\n  ');
}
export function regText(path) {
  const cmd = `"%SystemRoot%\\explorer.exe" "${path}"`;
  return [
    'Windows Registry Editor Version 5.00',
    '',
    '; 会議レコーダー：ボタンから録画フォルダをエクスプローラーで開くための設定',
    `; 開くフォルダ: ${path}`,
    `[HKEY_CURRENT_USER\\Software\\Classes\\${PROTO}]`,
    '@="URL:会議レコーダー（録画フォルダを開く）"',
    '"URL Protocol"=""',
    '',
    `[HKEY_CURRENT_USER\\Software\\Classes\\${PROTO}\\shell\\open\\command]`,
    '@=' + hex2(cmd),
    '',
  ].join('\r\n');
}
export const UNINSTALL_REG = ['Windows Registry Editor Version 5.00', '', `[-HKEY_CURRENT_USER\\Software\\Classes\\${PROTO}]`, ''].join('\r\n');

/** .reg を UTF-16LE（BOM 付き）でダウンロード。クリックの中で呼ぶこと */
export function downloadReg(text, name = REG_NAME) {
  const body = utf16le(text);
  const blob = new Blob([new Uint8Array([0xff, 0xfe]), body], { type: 'application/octet-stream' });
  downloadBlob(blob, name);
}

/**
 * エクスプローラーを開く（クリックの中で呼ぶこと）。
 * 開いたかどうか（ウィンドウが裏に回ったか）を onResult(true/false) で知らせる
 */
export function launchExplorer(onResult) {
  let done = false;
  const finish = (ok) => { if (done) return; done = true; window.removeEventListener('blur', onBlur); clearTimeout(t); onResult?.(ok); };
  const onBlur = () => finish(true);
  window.addEventListener('blur', onBlur);
  // ブラウザの「開きますか？」の確認を待つ時間も見ておく
  const t = setTimeout(() => finish(!document.hasFocus()), 15000);
  const a = document.createElement('a');
  a.href = PROTO + ':open';
  document.body.append(a); a.click(); a.remove();
}
