// アプリのバージョン（ビルド時に package.json と CHANGELOG.md から埋め込む。build.mjs の define）
/* global __APP_VERSION__, __APP_DATE__, __CHANGELOG__ */
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
export const APP_DATE = typeof __APP_DATE__ === 'string' ? __APP_DATE__ : '';
/** 紹介・使い方ページ（guide/）。1 ファイル版（file:）には付いていないので、公開しているものを開く */
export const GUIDE_URL = location.protocol === 'file:' ? 'https://rec.tates.app/guide/' : './guide/';
/** [{ v, date, items[] }]、新しい順 */
export const CHANGELOG = typeof __CHANGELOG__ !== 'undefined' ? __CHANGELOG__ : [];

const SEEN_KEY = 'meetRecorder.seenVersion';
/** 前回起動したときの版。今回の版を記録して、前回の版（初回は null）を返す */
export function takeSeenVersion() {
  let prev = null;
  try { prev = localStorage.getItem(SEEN_KEY); localStorage.setItem(SEEN_KEY, APP_VERSION); } catch {}
  return prev;
}
/** sw.js の VERSION（"2.10.0+abcd1234"）から表示用の番号だけ取り出す */
export const swVersionLabel = (v) => String(v || '').split('+')[0];
