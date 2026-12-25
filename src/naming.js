// ファイル名・表示名の決め方
//   保存名 = 「日時_会議名」（例 2026-12-17_0903_週次定例_p01.mp4）
//   ・日時を先頭にして、フォルダやドライブで名前順＝時系列に並ぶようにする
//   ・PC の保存先でもドライブでも、録画ごとに「日時_会議名」のフォルダに分ける（編集版も元の録画と同じフォルダ）
//   ・会議名が空なら、録っているタブ／ウィンドウの名前から作る（Meet なら会議名や会議コード）
import { cfg } from './settings.js';
import { safeName, stamp } from './util.js';

const MAX_TITLE = 40;
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;
// 「… - Google Chrome」「… - プロファイル 1 - Microsoft Edge」などを外す
const BROWSER_SUFFIX = /(\s+[-–—]\s+[^-–—]{1,40})?\s+[-–—]\s+(Google Chrome|Microsoft\s*Edge|Chromium|Brave|Opera|Vivaldi|Mozilla Firefox)\s*$/i;

/** タブ名・ウィンドウ名から、会議名として使える部分を取り出す */
export function cleanLabel(label) {
  let s = String(label || '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(BROWSER_SUFFIX, '').trim();
  s = s.replace(/^\(\d+\+?\)\s*/, '').replace(/^[●•🔴]\s*/u, '').trim(); // 「(3) 」などの未読数・録画中マーク
  // Google Meet：「Meet - abc-defg-hij」「Meet – 週次定例」「週次定例 - Google Meet」
  let m = s.match(/^(?:Google\s+)?Meet\s*[-–—:|]\s*(.+)$/i) || s.match(/^(.+?)\s*[-–—|]\s*Google\s+Meet$/i);
  if (m) s = m[1].trim();
  else if (/^(Google\s+)?Meet$/i.test(s)) return 'Google Meet';
  if (MEET_CODE.test(s)) return 'Meet ' + s.toLowerCase();
  // Microsoft Teams：「会議名 | Microsoft Teams」
  m = s.match(/^(.+?)\s*\|\s*Microsoft Teams.*$/i); if (m) s = m[1].trim();
  // Zoom：「Zoom ミーティング」「Zoom Meeting」
  if (/^zoom( workplace)?( ミーティング| meeting)?$/i.test(s)) return 'Zoom';
  return s;
}
// 画面全体などで付く意味のないラベル
const useless = (s) => !s || /^(screen|window|web-contents-media-stream)\b/i.test(s) || /^(画面|ディスプレイ|display)\s*\d*$/i.test(s) || /^[\d\s:._-]+$/.test(s);
const clip = (s) => { const a = [...s]; return a.length > MAX_TITLE ? a.slice(0, MAX_TITLE - 1).join('').trimEnd() + '…' : s; };

/** 会議名が空のときの名前。info は sourceInfo() */
export function autoTitle(info) {
  if (cfg.autoName !== 'fixed' && info && (info.surface === 'browser' || info.surface === 'window')) {
    const s = cleanLabel(info.label);
    if (!useless(s)) return clip(s);
  }
  return cfg.prefix || '会議';
}

/** 「（編集）」「（編集2）」を外した名前 */
export const stripEdit = (t) => String(t || '').replace(/\s*（編集\d*）$/, '');

/** 保存名の土台（日時_会議名） */
export const baseFor = (when, title) => `${stamp(when)}_${safeName(clip(String(title || '')))}`;

/** 録画のフォルダの名前（日時_会議名）かどうか */
export const isRecDir = (name) => /^\d{4}-\d\d-\d\d_\d{4}_/.test(name);
/** 録画を入れるフォルダの名前（日時_会議名）。旧形式「会議名_日時」も日時を先頭にする。フォルダ名の末尾には「.」「~」や空白を使えないので落とす */
export const dirName = (base) => (isRecDir(base) ? base : base.replace(/^(.+?)_(\d{4}-\d\d-\d\d_\d{4})(?=_|$)/, '$2_$1')).replace(/[\s.~]+$/, '');
/** 編集版（…_編集、…（編集））の土台名から、元の録画の土台名を求める */
export const originalBase = (base) => base.replace(/(_編集\d*|（編集\d*）)$/, '');
/** 編集版を入れるフォルダの名前。元の録画と同じフォルダに入れる */
export const editDirName = (base) => dirName(originalBase(base));

/** 名前から日時と会議名を読む（旧形式「会議名_日時」にも対応） */
export function parseBase(b) {
  let ed = '';
  let s = b.replace(/_編集(\d*)$/, (_, n) => { ed = `（編集${n}）`; return ''; });
  let when = null;
  const dm = (x) => { const m = x.match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null; };
  let m = s.match(/^(\d{4}-\d{2}-\d{2}_\d{4})_(.+)$/);
  if (m) { when = dm(m[1]); s = m[2]; }
  else if ((m = s.match(/^(.+)_(\d{4}-\d{2}-\d{2}_\d{4})$/))) { when = dm(m[2]); s = m[1]; }
  else when = dm(s);
  return { when, title: (s || b) + ed };
}
