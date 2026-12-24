// 設定（localStorage に保存）

export const PRESETS = {
  light:    { label: '議事録向け', desc: '720p・5fps。資料の文字は読める程度', resH: 720,  fps: 5,  vkbps: 300,  akbps: 64 },
  standard: { label: '標準',       desc: '1080p・10fps',                       resH: 1080, fps: 10, vkbps: 1000, akbps: 96 },
  high:     { label: '高画質',     desc: '1440p・30fps',                       resH: 1440, fps: 30, vkbps: 4000, akbps: 128 },
  audio:    { label: '音声のみ',   desc: '映像なし。最小サイズ',               resH: 720,  fps: 5,  vkbps: 300,  akbps: 64 },
};

export const DEFAULTS = {
  rev: 1, // 設定の版。migrate() を増やしたら 1 つ上げる
  // 録画
  preset: 'light', resH: 720, fps: 5, vkbps: 300, akbps: 64, format: 'auto', splitMin: 59,
  separate: false, useSys: true, useMic: true, micId: '', sysGain: 1, micGain: 1, prefix: '会議', autoName: 'source',
  idleCut: false, idleSec: 60, idleMode: 'both',
  sysWarnSec: 90, micWarnSec: 300, notify: false, beep: false,
  // ドライブ
  gClientId: '', gRoot: '会議レコーダー', gPerMeeting: true, gDeleteLocal: false, gPick: { main: true, sys: false, mic: false },
  // 編集
  autoCut: { thresholdDb: -45, minSilence: 4, pad: 0.6, useMotion: true, motionThreshold: 1.5 },
  exportOpts: { kind: 'video', resH: 0, fps: 0, vkbps: 0, akbps: 96, chunkMin: 59, snapSilence: true, separate: false, toDrive: false },
};

const KEY = 'meetRecorder.settings.v1';
/**
 * 初期値の変更を、すでに使っている PC にも一度だけ反映する。
 * 設定は全部の項目をまとめて保存しているので、DEFAULTS を変えるだけでは、前の初期値が残っている PC では変わらない。
 * 保存した版が古いときだけ書き換える（そのあと自分で変えた値は、そのまま残る）
 */
function migrate(s) {
  if (!(s.rev >= 1)) delete s.separate; // 「別ファイルでも残す」の初期値をオンからオフに（2.13.0）
  s.rev = DEFAULTS.rev;
  return s;
}
function load() {
  try {
    const s = migrate(JSON.parse(localStorage.getItem(KEY)) || {});
    const c = { ...DEFAULTS, ...s };
    c.autoCut = { ...DEFAULTS.autoCut, ...(s.autoCut || {}) };
    c.exportOpts = { ...DEFAULTS.exportOpts, ...(s.exportOpts || {}) };
    c.gPick = { ...DEFAULTS.gPick, ...(s.gPick || {}) };
    return c;
  } catch { return structuredClone(DEFAULTS); }
}
export const cfg = load();
const listeners = new Set();
export function saveCfg() {
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch {}
  listeners.forEach((f) => f(cfg));
}
export function onCfg(f) { listeners.add(f); return () => listeners.delete(f); }
export function setCfg(patch) { Object.assign(cfg, patch); saveCfg(); }
export function applyPreset(key) {
  const p = PRESETS[key]; if (!p) return;
  Object.assign(cfg, { preset: key, resH: p.resH, fps: p.fps, vkbps: p.vkbps, akbps: p.akbps });
  saveCfg();
}
export const isAudioOnly = () => cfg.preset === 'audio';
export function estimateMBPerHour() {
  const v = isAudioOnly() ? 0 : cfg.vkbps;
  const main = (v + cfg.akbps) * 3600 / 8 / 1000;
  const sep = cfg.separate ? 2 * Math.min(cfg.akbps, 96) * 3600 / 8 / 1000 : 0;
  return { main, total: main + sep };
}
