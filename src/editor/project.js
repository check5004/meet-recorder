// 編集プロジェクト：1 つの録画（複数ファイルに分かれていても 1 本のタイムラインとして扱う）
import { openInput } from '../media.js';
import { fileBlob, partsOf } from '../library.js';
import { idb, clamp } from '../util.js';
import { cfg } from '../settings.js';

export const ENV_RATE = 10; // 音量の記録間隔：1 秒あたり 10 点（100ms）

export const ROW_META = {
  video: { label: '映像', color: '#64748b' },
  sys: { label: '相手の声', color: '#2dd4bf' },
  mic: { label: '自分の声', color: '#a78bfa' },
  mix: { label: '音声', color: '#60a5fa' },
};

async function openFile(entry, f) {
  const blob = await fileBlob(entry, f);
  const input = openInput(blob);
  const vt = await input.getPrimaryVideoTrack();
  const at = await input.getPrimaryAudioTrack();
  const dur = await input.computeDuration();
  let width = 0, height = 0;
  if (vt) { width = await vt.getDisplayWidth(); height = await vt.getDisplayHeight(); }
  return { file: f, blob, input, vt, at, dur, width, height };
}

export async function openProject(entry, onStatus = () => {}) {
  const parts = [];
  let offset = 0;
  const nums = partsOf(entry);
  for (const [i, pn] of nums.entries()) {
    onStatus(`ファイルを読み込み中（${i + 1}/${nums.length}）`);
    const get = (k) => entry.files.find((f) => f.part === pn && f.kind === k);
    const p = { no: pn, offset };
    for (const k of ['main', 'sys', 'mic']) { const f = get(k); if (f) p[k] = await openFile(entry, f); }
    p.dur = p.main?.dur || Math.max(p.sys?.dur || 0, p.mic?.dur || 0);
    offset += p.dur;
    parts.push(p);
  }
  const first = parts.find((p) => p.main?.vt)?.main;
  const hasSep = parts.some((p) => p.sys || p.mic);
  const rows = [];
  if (first) rows.push({ id: 'video', ...ROW_META.video });
  if (parts.some((p) => p.sys)) rows.push({ id: 'sys', ...ROW_META.sys, audio: true });
  if (parts.some((p) => p.mic)) rows.push({ id: 'mic', ...ROW_META.mic, audio: true });
  if (!hasSep && parts.some((p) => p.main?.at)) rows.push({ id: 'mix', ...ROW_META.mix, audio: true });

  const P = {
    entry, parts, duration: offset, hasVideo: !!first, width: first?.width || 0, height: first?.height || 0, rows,
    edits: { cuts: [], splits: [], gains: { sys: 1, mic: 1, mix: 1 }, muted: { sys: false, mic: false, mix: false } },
    proposals: [], ana: null, history: [], future: [], listeners: new Set(),
  };
  const saved = await idb.get('edit:' + entry.base);
  if (saved) {
    P.edits = { ...P.edits, ...saved, gains: { ...P.edits.gains, ...(saved.gains || {}) }, muted: { ...P.edits.muted, ...(saved.muted || {}) } };
    P.edits.cuts = normalizeCuts(P, P.edits.cuts || []);
  }
  return P;
}
export function closeProject(P) {
  for (const p of P.parts) for (const k of ['main', 'sys', 'mic']) p[k]?.input?.dispose?.();
}

// ---------- 変更・取り消し ----------
export function onProject(P, f) { P.listeners.add(f); return () => P.listeners.delete(f); }
export function emitProject(P, what) { P.listeners.forEach((f) => f(what)); }
let saveTimer = 0;
function persist(P) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => idb.set('edit:' + P.entry.base, { cuts: P.edits.cuts, splits: P.edits.splits, gains: P.edits.gains, muted: P.edits.muted }), 300);
}
const snap = (P) => JSON.stringify({ cuts: P.edits.cuts, splits: P.edits.splits });
/** 取り消しできる変更 */
export function commit(P, label, fn) {
  P.history.push({ label, s: snap(P) });
  if (P.history.length > 200) P.history.shift();
  P.future = [];
  fn(P.edits);
  P.edits.cuts = normalizeCuts(P, P.edits.cuts);
  P.edits.splits = normalizeSplits(P, P.edits.splits);
  persist(P); emitProject(P, 'edits');
}
export function setMix(P, fn) { fn(P.edits); persist(P); emitProject(P, 'mix'); }
export function undo(P) {
  const h = P.history.pop(); if (!h) return null;
  P.future.push({ label: h.label, s: snap(P) });
  Object.assign(P.edits, JSON.parse(h.s)); persist(P); emitProject(P, 'edits');
  return h.label;
}
export function redo(P) {
  const h = P.future.pop(); if (!h) return null;
  P.history.push({ label: h.label, s: snap(P) });
  Object.assign(P.edits, JSON.parse(h.s)); persist(P); emitProject(P, 'edits');
  return h.label;
}

// ---------- カット（削除する区間） ----------
export function normalizeCuts(P, cuts) {
  const c = cuts.map(([a, b]) => [clamp(Math.min(a, b), 0, P.duration), clamp(Math.max(a, b), 0, P.duration)])
    .filter(([a, b]) => b - a >= 0.05).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const r of c) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 0.02) last[1] = Math.max(last[1], r[1]); else out.push([r[0], r[1]]);
  }
  return out;
}
export function addCut(P, a, b, label = 'カット') { commit(P, label, (e) => { e.cuts.push([a, b]); }); }
export function removeCut(P, i) { commit(P, 'カットを戻す', (e) => { e.cuts.splice(i, 1); }); }
export function cutAt(P, t) { return P.edits.cuts.findIndex(([a, b]) => t >= a && t < b); }
/** 残す区間 */
export function keptSegments(P, from = 0, to = P.duration) {
  const segs = []; let cur = from;
  for (const [a, b] of P.edits.cuts) {
    if (b <= from || a >= to) continue;
    if (a > cur) segs.push([cur, Math.min(a, to)]);
    cur = Math.max(cur, b);
  }
  if (cur < to) segs.push([cur, to]);
  return segs.filter(([a, b]) => b - a > 0.01);
}
export const cutTotal = (P) => P.edits.cuts.reduce((s, [a, b]) => s + (b - a), 0);
export const outDuration = (P) => P.duration - cutTotal(P);
export function srcToOut(P, t) {
  let removed = 0;
  for (const [a, b] of P.edits.cuts) { if (b <= t) removed += b - a; else if (a < t) removed += t - a; }
  return t - removed;
}
export function outToSrc(P, u) {
  let t = 0, acc = 0;
  for (const [a, b] of keptSegments(P)) {
    if (u <= acc + (b - a)) return a + (u - acc);
    acc += b - a; t = b;
  }
  return t;
}
/** 次に残る位置（カットの中なら、その終わり） */
export function skipCut(P, t) {
  for (const [a, b] of P.edits.cuts) if (t >= a && t < b) return b;
  return t;
}

// ---------- 分割ポイント ----------
export function normalizeSplits(P, s) {
  const out = [];
  for (const t of [...s].sort((a, b) => a - b)) {
    const u = skipCut(P, clamp(t, 0, P.duration));
    if (u <= 0.5 || u >= P.duration - 0.5) continue;
    if (out.length && u - out[out.length - 1] < 1) continue;
    out.push(u);
  }
  return out;
}
/** チャンク（書き出す単位）の一覧 */
export function chunks(P) {
  const b = [0, ...P.edits.splits, P.duration];
  const res = [];
  for (let i = 0; i < b.length - 1; i++) {
    const segs = keptSegments(P, b[i], b[i + 1]);
    const len = segs.reduce((s, [x, y]) => s + (y - x), 0);
    if (len > 0.2) res.push({ start: b[i], end: b[i + 1], segs, len });
  }
  return res;
}

// ---------- 音量（解析結果）を使う道具 ----------
/** t 秒（元の時間）の音量 dB（有効なトラックの最大） */
export function levelAt(P, t, rowIds) {
  const env = P.ana?.env; if (!env) return -90;
  const i = Math.floor(t * ENV_RATE);
  let m = -90;
  for (const id of rowIds) { const a = env[id]; if (a && i >= 0 && i < a.length) m = Math.max(m, a[i]); }
  return m;
}
export const audioRowIds = (P) => P.rows.filter((r) => r.audio && !P.edits.muted[r.id]).map((r) => r.id);

/** 自動カット候補：無音（＋映像の変化なし）が一定以上続く区間 */
export function proposeCuts(P, o = cfg.autoCut) {
  const env = P.ana?.env; if (!env) return [];
  const ids = audioRowIds(P).length ? audioRowIds(P) : P.rows.filter((r) => r.audio).map((r) => r.id);
  const n = Math.ceil(P.duration * ENV_RATE);
  const motion = P.ana.motion;
  const useMotion = o.useMotion && P.hasVideo && motion;
  const res = [];
  let runStart = -1;
  const flush = (end) => {
    if (runStart < 0) return;
    const a = runStart / ENV_RATE, b = end / ENV_RATE;
    if (b - a >= o.minSilence) {
      const ca = a + o.pad, cb = b - o.pad;
      if (cb - ca >= 0.5) res.push([ca, Math.min(cb, P.duration)]);
    }
    runStart = -1;
  };
  for (let i = 0; i < n; i++) {
    let lv = -90;
    for (const id of ids) { const a = env[id]; if (a && i < a.length) lv = Math.max(lv, a[i]); }
    let idle = lv < o.thresholdDb;
    if (idle && useMotion) { const m = motion[Math.floor(i / ENV_RATE)]; if (m != null && m > o.motionThreshold) idle = false; }
    if (idle) { if (runStart < 0) runStart = i; } else flush(i);
  }
  flush(n);
  // すでにカット済みの区間と同じものは除く
  return res.filter(([a, b]) => !P.edits.cuts.some(([x, y]) => a >= x && b <= y));
}

/** 自動分割：最大 maxMin 分以内で均等に分け、近くの静かな位置に寄せる */
export function autoSplits(P, maxMin, snap = true) {
  const maxOut = maxMin * 60, total = outDuration(P);
  if (!(maxOut > 0) || total <= maxOut) return [];
  const n = Math.ceil(total / maxOut), step = total / n;
  const ids = P.rows.filter((r) => r.audio).map((r) => r.id);
  const out = [];
  for (let k = 1; k < n; k++) {
    let u = step * k;
    if (snap && P.ana?.env) {
      const win = Math.max(0, Math.min(90, (maxOut - step) / 2));
      let best = u, bestLv = Infinity;
      for (let x = u - win; x <= u + win; x += 0.5) {
        const t = outToSrc(P, x);
        let lv = 0; // 前後 1 秒の平均
        for (let d = -1; d <= 1; d += 0.25) lv += levelAt(P, t + d, ids);
        lv = lv / 9 + Math.abs(x - u) * 0.02; // 目標から離れすぎない
        if (lv < bestLv) { bestLv = lv; best = x; }
      }
      u = best;
    }
    out.push(outToSrc(P, u));
  }
  return out;
}
