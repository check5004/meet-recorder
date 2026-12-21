// デバッグ用ログ：ページ全体の出来事（エラー・タブが裏に回った・スリープ復帰など）と、
// 録画中の定期的な状態を記録する。書き出したテキストを見れば「いつ・なぜ止まったか」を追えるようにする。
import { log, dlog, LOG_SESSION, pruneLogs, flushLogs, stashLogs, restoreStashedLogs, readStoredLogs, fmtLogEntry, fmtMB, fmtClock, now } from './util.js';
import { cfg } from './settings.js';
import { S, R } from './recorder.js';
import { store, downloadBlob } from './storage.js';
import { APP_VERSION } from './version.js';

const HEARTBEAT_MS = 60_000;

const mb = (b) => (b / 1048576).toFixed(1) + 'MB';
const trackState = (t) => !t ? 'なし' : t.readyState === 'ended' ? '終了' : t.muted ? 'live(ミュート)' : t.enabled === false ? 'live(無効)' : 'live';

/** 環境の情報（ログの先頭に付ける） */
export function envSummary() {
  const n = navigator;
  const brands = n.userAgentData?.brands?.map((b) => `${b.brand} ${b.version}`).join(', ');
  const L = [
    `アプリ: 会議レコーダー ${APP_VERSION}（${matchMedia('(display-mode: standalone)').matches ? 'インストール版' : location.protocol === 'file:' ? '1 ファイル版' : 'ブラウザ'}）`,
    `URL: ${location.origin}${location.pathname}`,
    `ブラウザ: ${brands || ''} / ${n.userAgent}`,
    `OS: ${n.userAgentData?.platform || n.platform || '?'}  CPU: ${n.hardwareConcurrency || '?'} コア  メモリ: ${n.deviceMemory ? n.deviceMemory + 'GB 以上' : '?'}`,
    `画面: ${screen.width}x${screen.height} 倍率 ${devicePixelRatio}`,
    `機能: getDisplayMedia=${!!n.mediaDevices?.getDisplayMedia} MediaRecorder=${'MediaRecorder' in window} TrackProcessor=${'MediaStreamTrackProcessor' in window} VideoEncoder=${'VideoEncoder' in window} フォルダ保存=${'showDirectoryPicker' in window}`,
    `設定: ${JSON.stringify({ preset: cfg.preset, resH: cfg.resH, fps: cfg.fps, vkbps: cfg.vkbps, akbps: cfg.akbps, format: cfg.format, splitMin: cfg.splitMin, separate: cfg.separate, useSys: cfg.useSys, useMic: cfg.useMic, idleCut: cfg.idleCut, idleSec: cfg.idleSec, idleMode: cfg.idleMode })}`,
    `保存先: ${store.dir ? 'フォルダ「' + (store.dir.name || '') + '」' : 'ダウンロード（メモリに溜める）'}`,
  ];
  return L.join('\n');
}

/** 録画中の状態を 1 行に */
export function stateLine() {
  const rec = S.rec;
  const parts = [];
  if (rec) {
    parts.push(`録画 ${rec.state}${rec.stopping ? '(停止処理中)' : ''}${rec.rotating ? '(分割中)' : ''} 経過 ${fmtClock(rec.recMs)} 実時間 ${fmtClock(now() - rec.startedAt)}`);
    if (rec.seg) {
      parts.push(`ファイル${rec.seg.no} ${fmtClock(rec.seg.recMs)}`);
      for (const r of rec.seg.recs) {
        const ago = r.lastData ? Math.round((now() - r.lastData) / 1000) + '秒前' : 'まだ';
        parts.push(`${r.kind}=${r.mr.state} ${mb(r.sink.bytes)} 最終データ${ago}${r.sink.err ? ' 書込エラー' : ''}`);
      }
    }
  } else parts.push('録画なし');
  parts.push(`映像 ${trackState(S.videoTrack)}`, `相手音 ${trackState(S.sysTrack)}(${S.sysFrom || '-'})`, `マイク ${trackState(S.micTrack)}`);
  parts.push(`音声処理 ${S.ac ? S.ac.state : 'なし'}`, `レベル 相手${fmtDb(S.lvl.sys)}/自分${fmtDb(S.lvl.mic)}`);
  parts.push(`表示 ${document.visibilityState}${document.hasFocus() ? '・前面' : ''}`);
  const pm = performance.memory;
  if (pm) parts.push(`JSメモリ ${mb(pm.usedJSHeapSize)}/${mb(pm.jsHeapSizeLimit)}`);
  if (S.warnings?.length) parts.push(`警告 ${S.warnings.map((w) => w[1]).join(',')}`);
  return parts.join(' | ');
}
const fmtDb = (d) => isFinite(d) ? d.toFixed(0) : '-∞';

let hbTimer = 0;
function heartbeat() {
  if (!S.rec) return;
  dlog('状態: ' + stateLine());
  navigator.storage?.estimate?.().then((e) => {
    // 空きが少ないと書き込みが止まることがある
    if (e.quota && e.quota - e.usage < 2 * 1024 ** 3) log(`ブラウザの保存領域の空きが少なくなっています（残り ${fmtMB(e.quota - e.usage)}）`, 'warn');
  }).catch(() => {});
}

export function initDebugLog() {
  restoreStashedLogs();
  pruneLogs();
  log(`起動（セッション ${LOG_SESSION}）`);
  dlog('環境:\n' + envSummary());
  navigator.storage?.estimate?.().then((e) => dlog(`保存領域: 使用 ${fmtMB(e.usage)} / 上限 ${fmtMB(e.quota)}`)).catch(() => {});
  navigator.storage?.persisted?.().then((p) => dlog('保存領域の永続化: ' + (p ? 'あり' : 'なし'))).catch(() => {});

  // ページ全体のエラー
  addEventListener('error', (e) => log(`エラー: ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno}:${e.colno})${e.error?.stack ? '\n' + e.error.stack : ''}`, 'error'));
  addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    log(`未処理のエラー: ${r?.name || ''} ${r?.message || r}${r?.stack ? '\n' + r.stack : ''}`, 'error');
  });
  // タブが裏に回る・最小化・スリープ・閉じる（ブラウザがタイマーや処理を止める原因になる）
  document.addEventListener('visibilitychange', () => dlog(`表示状態: ${document.visibilityState}${S.rec ? '（録画中）' : ''}`));
  document.addEventListener('freeze', () => { log('ページが凍結されました（ブラウザの省電力）', 'warn'); flushLogs(); });
  document.addEventListener('resume', () => log('凍結から再開しました', 'warn'));
  addEventListener('pagehide', (e) => { log(`ページを閉じます（persisted=${e.persisted}）${S.rec ? ' ※録画中' : ''}`, 'debug'); stashLogs(); });
  addEventListener('online', () => dlog('ネットワーク: オンライン'));
  addEventListener('offline', () => dlog('ネットワーク: オフライン'));
  navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
    try {
      const d = await navigator.mediaDevices.enumerateDevices();
      dlog(`機器の変化: マイク ${d.filter((x) => x.kind === 'audioinput').length} / 出力 ${d.filter((x) => x.kind === 'audiooutput').length} / カメラ ${d.filter((x) => x.kind === 'videoinput').length}`);
    } catch { dlog('機器の変化'); }
  });
  // 電源（バッテリー駆動・省電力で処理が遅れることがある）
  navigator.getBattery?.().then((b) => {
    const say = () => dlog(`電源: ${b.charging ? '充電中' : 'バッテリー'} ${Math.round(b.level * 100)}%`);
    say(); b.addEventListener('chargingchange', say);
  }).catch(() => {});

  // 録画の開始・終了に合わせて定期的な状態ログを回す
  R.addEventListener('change', () => {
    if (S.rec && !hbTimer) { hbTimer = setInterval(heartbeat, HEARTBEAT_MS); dlog('状態: ' + stateLine()); }
    else if (!S.rec && hbTimer) { clearInterval(hbTimer); hbTimer = 0; }
  });
}

/** ログを .txt で保存する。days: 何日前までを含めるか */
export async function exportLogs(days = 3) {
  const since = Date.now() - days * 86400_000;
  const entries = await readStoredLogs(since);
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const head = [
    '==== 会議レコーダー ログ ====',
    `書き出し: ${d.toLocaleString('ja-JP')}（直近 ${days} 日・${entries.length} 行）`,
    envSummary(),
    '現在の状態: ' + stateLine(),
    '==============================',
    '',
  ].join('\n');
  let lastS = '';
  const body = entries.map((e) => {
    const sep = e.s !== lastS ? `\n---- セッション ${e.s} ----\n` : '';
    lastS = e.s;
    return sep + fmtLogEntry(e);
  }).join('\n');
  const name = `会議レコーダー_ログ_${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.txt`;
  downloadBlob(new Blob(['\ufeff' + head + body + '\n'], { type: 'text/plain' }), name);
  log(`ログを書き出しました: ${name}`);
  return name;
}
