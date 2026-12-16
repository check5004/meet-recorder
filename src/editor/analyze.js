// 解析：音量の推移（波形）、映像の変化量、サムネイル
import { AudioSampleSink, CanvasSink } from 'mediabunny';
import { ENV_RATE } from './project.js';
import { idb, log } from '../util.js';

const THUMB_W = 160, THUMB_H = 90;

function cacheKey(P) { return 'ana:' + P.entry.base + ':' + P.entry.files.reduce((a, f) => a + f.size, 0); }

export async function loadCachedAnalysis(P) {
  const c = await idb.get(cacheKey(P));
  if (!c) return null;
  const thumbs = [];
  for (const t of c.thumbs || []) { try { thumbs.push({ t: t.t, img: await createImageBitmap(t.blob) }); } catch {} }
  return { env: c.env, motion: c.motion, thumbs, thumbStep: c.thumbStep, done: true };
}

/**
 * 解析を進める。途中経過は onUpdate(ana, progress0to1, text) で通知（波形は早めに出る）
 */
export async function analyze(P, onUpdate, signal) {
  const n = Math.ceil(P.duration * ENV_RATE) + 1;
  const ana = { env: {}, motion: null, thumbs: [], thumbStep: 0, done: false };
  const audioRows = P.rows.filter((r) => r.audio);
  for (const r of audioRows) ana.env[r.id] = new Float32Array(n).fill(-90);
  // --- 音声 ---
  const totalA = audioRows.length * P.parts.length || 1;
  let stepA = 0;
  for (const r of audioRows) {
    const sumSq = new Float64Array(n), cnt = new Uint32Array(n);
    for (const p of P.parts) {
      const pf = r.id === 'mix' ? p.main : p[r.id];
      stepA++;
      if (!pf?.at) continue;
      const sink = new AudioSampleSink(pf.at);
      let buf = new Float32Array(0);
      for await (const s of sink.samples()) {
        if (signal?.aborted) { s.close(); throw new DOMException('中止', 'AbortError'); }
        const frames = s.numberOfFrames, sr = s.sampleRate;
        if (buf.length < frames) buf = new Float32Array(frames);
        s.copyTo(buf, { planeIndex: 0, format: 'f32-planar' });
        const t0 = p.offset + s.timestamp;
        let bi = Math.floor(t0 * ENV_RATE), nextT = (bi + 1) / ENV_RATE;
        let nextFrame = Math.ceil((nextT - t0) * sr);
        let acc = 0, c = 0;
        for (let i = 0; i < frames; i++) {
          if (i >= nextFrame) {
            if (bi >= 0 && bi < n) { sumSq[bi] += acc; cnt[bi] += c; }
            acc = 0; c = 0; bi++; nextT = (bi + 1) / ENV_RATE; nextFrame = Math.ceil((nextT - t0) * sr);
          }
          const v = buf[i]; acc += v * v; c++;
        }
        if (bi >= 0 && bi < n) { sumSq[bi] += acc; cnt[bi] += c; }
        const ts = s.timestamp; s.close();
        onUpdate?.(ana, ((stepA - 1) + Math.min(1, ts / (p.dur || 1))) / totalA * 0.35, `音声を解析中（${r.label}）`);
      }
    }
    const env = ana.env[r.id];
    for (let i = 0; i < n; i++) env[i] = cnt[i] ? Math.max(-90, 10 * Math.log10(sumSq[i] / cnt[i] + 1e-12)) : -90;
    onUpdate?.(ana, stepA / totalA * 0.35, '音声の解析が終わりました');
  }
  // --- 映像：1 秒ごとの変化量とサムネイル ---
  if (P.hasVideo) {
    const secs = Math.ceil(P.duration);
    ana.motion = new Float32Array(secs).fill(0);
    ana.thumbStep = Math.max(2, Math.min(30, Math.round(P.duration / 400)));
    const small = new OffscreenCanvas(32, 18), sctx = small.getContext('2d', { willReadFrequently: true });
    let prev = null;
    for (const p of P.parts) {
      if (!p.main?.vt) { prev = null; continue; }
      const sink = new CanvasSink(p.main.vt, { width: THUMB_W, height: THUMB_H, fit: 'contain', poolSize: 2 });
      const times = [];
      for (let t = Math.ceil(p.offset) - p.offset; t < p.dur; t += 1) times.push(t);
      let k = 0;
      for await (const wc of sink.canvasesAtTimestamps(times)) {
        if (signal?.aborted) throw new DOMException('中止', 'AbortError');
        const lt = times[k++];
        if (!wc) continue;
        const gt = p.offset + lt, sec = Math.round(gt);
        sctx.drawImage(wc.canvas, 0, 0, 32, 18);
        const d = sctx.getImageData(0, 0, 32, 18).data;
        if (prev) {
          let diff = 0;
          for (let i = 0; i < d.length; i += 4) diff += Math.abs(d[i] - prev[i]) + Math.abs(d[i + 1] - prev[i + 1]) + Math.abs(d[i + 2] - prev[i + 2]);
          if (sec < secs) ana.motion[sec] = diff / (32 * 18 * 3);
        }
        prev = d;
        if (sec % ana.thumbStep === 0) {
          try { ana.thumbs.push({ t: gt, img: await createImageBitmap(wc.canvas) }); } catch {}
        }
        if (k % 20 === 0) onUpdate?.(ana, 0.35 + 0.65 * Math.min(1, gt / P.duration), '映像を解析中');
      }
    }
  }
  ana.done = true;
  onUpdate?.(ana, 1, '解析が終わりました');
  saveCache(P, ana).catch((e) => log('解析結果を保存できませんでした: ' + e.message));
  return ana;
}

async function saveCache(P, ana) {
  const thumbs = [];
  const c = new OffscreenCanvas(THUMB_W, THUMB_H), ctx = c.getContext('2d');
  for (const t of ana.thumbs) {
    ctx.drawImage(t.img, 0, 0);
    thumbs.push({ t: t.t, blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.7 }) });
  }
  await idb.set(cacheKey(P), { env: ana.env, motion: ana.motion, thumbStep: ana.thumbStep, thumbs });
}
