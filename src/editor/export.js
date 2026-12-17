// 書き出し：カットを反映し、チャンクごとに MP4（または M4A）を作る
import {
  Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, StreamTarget, CanvasSource, AudioBufferSource,
  CanvasSink, AudioSampleSink, canEncodeVideo, canEncodeAudio,
} from 'mediabunny';
import { log } from '../util.js';
import { baseFor, stripEdit } from '../naming.js';
import { chunks } from './project.js';

const OUT_SR = 48000;
const even = (x) => Math.max(2, Math.round(x / 2) * 2);

export async function pickCodecs() {
  const v = (await canEncodeVideo('avc').catch(() => false)) ? 'avc' : (await canEncodeVideo('vp9').catch(() => false)) ? 'vp9' : 'vp8';
  const a = (await canEncodeAudio('aac').catch(() => false)) ? 'aac' : 'opus';
  const mp4 = v === 'avc' && (a === 'aac' || a === 'opus');
  return { v, a, mp4 };
}
export function outSizeFor(P, resH) {
  let w = P.width, h = P.height;
  if (resH && Math.min(w, h) > resH) { const s = resH / Math.min(w, h); w *= s; h *= s; }
  return { w: even(w), h: even(h) };
}
/** 書き出し後のおおよそのサイズ（バイト） */
export function estimateBytes(P, o, seconds) {
  const v = o.kind === 'video' && P.hasVideo ? (o.vkbps || 600) : 0;
  return (v + o.akbps) * 1000 / 8 * seconds;
}

/** 音声の読み手：指定区間をモノラル 48kHz で順に読む */
class AudioReader {
  constructor(at, start, end) {
    this.it = new AudioSampleSink(at).samples(Math.max(0, start), end);
    this.pos = start; this.buf = null; this.bufStart = 0; this.done = false;
  }
  async read(n, out, gain) {
    let filled = 0;
    while (filled < n) {
      if (!this.buf || this.pos >= this.bufStart + this.buf.length / OUT_SR) {
        if (this.done) break;
        const r = await this.it.next();
        if (r.done) { this.done = true; break; }
        const s = r.value;
        const frames = s.numberOfFrames, ch = s.numberOfChannels, sr = s.sampleRate;
        const tmp = new Float32Array(frames), mono = new Float32Array(frames);
        for (let c = 0; c < ch; c++) { s.copyTo(tmp, { planeIndex: c, format: 'f32-planar' }); for (let i = 0; i < frames; i++) mono[i] += tmp[i] / ch; }
        this.bufStart = s.timestamp; s.close();
        this.buf = sr === OUT_SR ? mono : resample(mono, sr, OUT_SR);
        continue;
      }
      // pos が buf の前（隙間）なら無音で埋める
      if (this.pos < this.bufStart) {
        const gap = Math.min(n - filled, Math.round((this.bufStart - this.pos) * OUT_SR));
        filled += gap; this.pos += gap / OUT_SR;
        if (gap === 0) this.pos = this.bufStart;
        continue;
      }
      const idx = Math.round((this.pos - this.bufStart) * OUT_SR);
      const take = Math.min(n - filled, this.buf.length - idx);
      if (take <= 0) { this.pos = this.bufStart + this.buf.length / OUT_SR; continue; }
      for (let i = 0; i < take; i++) out[filled + i] += this.buf[idx + i] * gain;
      filled += take; this.pos += take / OUT_SR;
    }
    this.pos = Math.max(this.pos, this.pos); // 残りは無音（out はゼロ初期化）
  }
}
function resample(x, from, to) {
  const n = Math.round(x.length * to / from), y = new Float32Array(n), r = from / to;
  for (let i = 0; i < n; i++) { const p = i * r, i0 = Math.floor(p), f = p - i0; y[i] = (x[i0] || 0) * (1 - f) + (x[i0 + 1] || 0) * f; }
  return y;
}

/** 部分区間（元の時間 a〜b）をファイル（part）単位に分ける */
function pieces(P, segs) {
  const res = [];
  for (const [a, b] of segs) for (const p of P.parts) {
    const s = Math.max(a, p.offset), e = Math.min(b, p.offset + p.dur);
    if (e - s > 0.005) res.push({ part: p, a: s, b: e });
  }
  return res;
}

/**
 * opts: { kind:'video'|'audio', resH, fps, vkbps, akbps, rows:[{id,gain}], baseName, dir, separate }
 * 戻り値: [{ name, size, blob?, kind, part, mime, durSec }]
 */
export async function exportProject(P, opts, onProgress, signal) {
  const codecs = await pickCodecs();
  const list = chunks(P);
  const nSep = opts.separate ? P.rows.filter((r) => r.id === 'sys' || r.id === 'mic').length : 0;
  const total = list.reduce((s, c) => s + c.len, 0) * (1 + 0.15 * nSep);
  let doneSec = 0;
  const results = [];
  const tick = (sec, text) => onProgress?.(Math.min(1, (doneSec + sec) / total), text);
  for (const [i, ch] of list.entries()) {
    const no = String(i + 1).padStart(2, '0');
    const label = `${i + 1}/${list.length}`;
    const video = opts.kind === 'video' && P.hasVideo;
    // 音声だけのファイルは常に .m4a（AAC が無い環境では Opus 入り m4a）
    const ext = video ? (codecs.mp4 ? 'mp4' : 'webm') : 'm4a';
    const name = `${opts.baseName}_p${no}.${ext}`;
    const r = await renderOne(P, ch, { ...opts, video, codecs, ext }, name, (s) => tick(s, `書き出し中 ${label}`), signal);
    results.push({ ...r, kind: 'main', part: i + 1, durSec: ch.len });
    doneSec += ch.len;
    if (opts.separate) {
      // 別ファイルはミュートに関係なく、元の「相手の声」「自分の声」をそのまま書き出す
      for (const row of P.rows.filter((r) => r.id === 'sys' || r.id === 'mic')) {
        const suffix = row.id === 'sys' ? '_相手' : row.id === 'mic' ? '_自分' : null;
        if (!suffix) continue;
        const aext = 'm4a';
        const an = `${opts.baseName}_p${no}${suffix}.${aext}`;
        const rr = await renderOne(P, ch, { ...opts, rows: [{ id: row.id, gain: 1 }], video: false, codecs, ext: aext }, an, (s) => tick(s * 0.15, `書き出し中 ${label}（${suffix.slice(1)}）`), signal);
        results.push({ ...rr, kind: row.id, part: i + 1, durSec: ch.len });
        doneSec += ch.len * 0.15;
      }
    }
  }
  onProgress?.(1, '書き出しが終わりました');
  return results;
}

async function renderOne(P, ch, o, name, onSec, signal) {
  const useDir = !!o.dir;
  let target, fh = null;
  if (useDir) { fh = await o.dir.getFileHandle(name, { create: true }); target = new StreamTarget(await fh.createWritable(), { chunked: true }); }
  else target = new BufferTarget();
  const format = o.ext === 'webm' ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: useDir ? false : 'in-memory' });
  const output = new Output({ format, target });
  let vsrc = null, canvas = null, cctx = null, W = 0, H = 0;
  if (o.video) {
    ({ w: W, h: H } = outSizeFor(P, o.resH));
    canvas = new OffscreenCanvas(W, H); cctx = canvas.getContext('2d', { alpha: false }); cctx.imageSmoothingQuality = 'high';
    vsrc = new CanvasSource(canvas, { codec: o.codecs.v, bitrate: (o.vkbps || 600) * 1000, keyFrameInterval: 5 });
    output.addVideoTrack(vsrc);
  }
  const asrc = new AudioBufferSource({ codec: o.ext === 'webm' ? 'opus' : o.codecs.a, bitrate: o.akbps * 1000 });
  output.addAudioTrack(asrc);
  await output.start();
  const abort = async () => { await output.cancel().catch(() => {}); if (fh) { try { await o.dir.removeEntry(name); } catch {} } throw new DOMException('中止しました', 'AbortError'); };

  const pcs = pieces(P, ch.segs);
  // 映像と音声を交互に少しずつ進める（ファイル内で偏らないように）
  const vgen = o.video ? videoFrames(P, pcs, o.fps) : null;
  const agen = audioBlocks(P, pcs, o.rows);
  let vNext = vgen ? await vgen.next() : { done: true };
  let aNext = await agen.next();
  let lastFrameT = -1;
  while (!vNext.done || !aNext.done) {
    if (signal?.aborted) await abort();
    const vt = vNext.done ? Infinity : vNext.value.t;
    const at = aNext.done ? Infinity : aNext.value.t;
    if (vt <= at) {
      const f = vNext.value;
      // 縦横比を保って描く
      const s = Math.min(W / f.canvas.width, H / f.canvas.height), dw = f.canvas.width * s, dh = f.canvas.height * s;
      cctx.fillStyle = '#000'; cctx.fillRect(0, 0, W, H);
      cctx.drawImage(f.canvas, (W - dw) / 2, (H - dh) / 2, dw, dh);
      const dur = Math.max(0.001, f.dur);
      if (f.t > lastFrameT) { await vsrc.add(f.t, dur); lastFrameT = f.t; }
      vNext = await vgen.next();
    } else {
      await asrc.add(aNext.value.buffer);
      onSec(aNext.value.t);
      aNext = await agen.next();
    }
  }
  await output.finalize();
  let blob = null, size = 0;
  if (useDir) size = (await fh.getFile()).size;
  else { blob = new Blob([target.buffer], { type: o.ext === 'mp4' ? 'video/mp4' : o.ext === 'm4a' ? 'audio/mp4' : (o.video ? 'video/webm' : 'audio/webm') }); size = blob.size; }
  log(`書き出し: ${name}（${(size / 1048576).toFixed(1)} MB）`);
  return { name, size, blob, mime: o.ext === 'mp4' ? 'video/mp4' : o.ext === 'm4a' ? 'audio/mp4' : (o.video ? 'video/webm' : 'audio/webm') };
}

/** 出力時間 t に並べた映像フレーム（カットのつなぎ目で極端に短いフレームを作らない） */
async function* videoFrames(P, pcs, fps) {
  let outBase = 0;
  const minGap = fps ? 1 / fps * 0.999 : 0.02;
  let pending = null;
  const copy = (src) => { const c = new OffscreenCanvas(src.width, src.height); c.getContext('2d').drawImage(src, 0, 0); return c; };
  for (const pc of pcs) {
    const p = pc.part;
    if (p.main?.vt) {
      const sink = new CanvasSink(p.main.vt, { poolSize: 2 });
      const la = pc.a - p.offset, lb = pc.b - p.offset;
      let first = true;
      for await (const wc of sink.canvases(la, lb)) {
        const t = outBase + Math.max(0, wc.timestamp - la);
        if (pending && t - pending.t < minGap) {
          // つなぎ目の最初のフレームは、直前の短いフレームと差し替える（内容はカット後のものを優先）
          if (first) pending.canvas = copy(wc.canvas);
          first = false;
          continue;
        }
        first = false;
        if (pending) yield { ...pending, dur: t - pending.t };
        // キャンバスはプールで再利用されるので複製する
        pending = { t, canvas: copy(wc.canvas) };
      }
    }
    outBase += pc.b - pc.a;
  }
  if (pending) yield { ...pending, dur: Math.max(0.001, outBase - pending.t) };
}

/** 出力時間に並べた音声（1 秒ずつ、ミックス済み） */
async function* audioBlocks(P, pcs, rows) {
  let outT = 0;
  const BLOCK = OUT_SR; // 1 秒
  for (const pc of pcs) {
    const p = pc.part;
    const readers = rows.map((r) => {
      const pf = r.id === 'mix' ? p.main : p[r.id];
      return pf?.at ? { rd: new AudioReader(pf.at, pc.a - p.offset, pc.b - p.offset), gain: r.gain } : null;
    }).filter(Boolean);
    let remain = Math.round((pc.b - pc.a) * OUT_SR);
    while (remain > 0) {
      const n = Math.min(BLOCK, remain);
      const mix = new Float32Array(n);
      for (const r of readers) await r.rd.read(n, mix, r.gain);
      for (let i = 0; i < n; i++) { const v = mix[i]; mix[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
      const buffer = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: OUT_SR });
      buffer.copyToChannel(mix, 0);
      yield { t: outT, buffer };
      outT += n / OUT_SR; remain -= n;
    }
  }
}

/** 書き出しの名前：「日時_会議名_編集」（同じ名前があれば _編集2, _編集3 …）と表示名 */
export function exportBaseName(P, existing) {
  const e = P.entry;
  const base = baseFor(e.when, stripEdit(e.title)) + '_編集';
  let name = base, k = 1;
  while (existing.has(name)) name = base + ++k;
  return { base: name, title: stripEdit(e.title) + (k > 1 ? `（編集${k}）` : '（編集）') };
}
