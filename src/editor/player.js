// プレビュー再生：映像は CanvasSink、音声はトラックごとに AudioBufferSink → WebAudio で鳴らす
import { CanvasSink, AudioBufferSink } from 'mediabunny';
import { sleep, clamp } from '../util.js';
import { skipCut } from './project.js';

export class Player extends EventTarget {
  constructor(P, canvas) {
    super();
    this.P = P; this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.t = 0; this.playing = false; this.skipCuts = true; this.token = 0; this.ac = null; this.gains = {}; this.nodes = new Set();
    this.raf = 0; this.stillReq = 0;
  }
  partAt(t) {
    const ps = this.P.parts;
    for (let i = ps.length - 1; i >= 0; i--) if (t >= ps[i].offset - 1e-6) return ps[i];
    return ps[0];
  }
  ensureAC() {
    if (!this.ac) {
      this.ac = new AudioContext();
      for (const r of this.P.rows.filter((x) => x.audio)) {
        const g = this.ac.createGain(); g.connect(this.ac.destination); this.gains[r.id] = g;
      }
      this.applyMix();
    }
    if (this.ac.state === 'suspended') this.ac.resume();
  }
  applyMix() {
    const e = this.P.edits;
    for (const [id, g] of Object.entries(this.gains)) g.gain.value = e.muted[id] ? 0 : (e.gains[id] ?? 1);
  }
  get currentTime() {
    if (!this.playing || !this.ac) return this.t;
    return this.tStart + Math.max(0, this.ac.currentTime - this.ctxStart);
  }
  emitTime() { this.dispatchEvent(new CustomEvent('time', { detail: this.currentTime })); }

  async seek(t) {
    this.t = clamp(t, 0, this.P.duration);
    if (this.playing) this.start(this.t);
    else { this.emitTime(); this.drawStill(this.t); }
  }
  toggle() { this.playing ? this.pause() : this.play(); }
  play() {
    if (this.playing) return;
    this.ensureAC();
    if (this.t >= this.P.duration - 0.05) this.t = 0;
    this.playing = true;
    this.dispatchEvent(new Event('state'));
    this.start(this.t);
  }
  pause() {
    if (!this.playing) return;
    this.t = this.currentTime;
    this.playing = false; this.token++;
    this.stopNodes(); cancelAnimationFrame(this.raf);
    this.dispatchEvent(new Event('state')); this.emitTime();
  }
  stopNodes() { for (const n of this.nodes) { try { n.stop(); } catch {} } this.nodes.clear(); }

  start(t) {
    const token = ++this.token;
    this.stopNodes(); cancelAnimationFrame(this.raf);
    if (this.skipCuts) t = skipCut(this.P, t);
    if (t >= this.P.duration - 0.02) { this.t = this.P.duration; this.playing = false; this.dispatchEvent(new Event('state')); this.emitTime(); return; }
    const part = this.partAt(t), local = t - part.offset;
    this.tStart = t; this.ctxStart = this.ac.currentTime + 0.08;
    this.segEnd = part.offset + part.dur;
    this.nextCut = this.skipCuts ? (this.P.edits.cuts.find(([a]) => a > t + 1e-3)?.[0] ?? Infinity) : Infinity;
    for (const r of this.P.rows.filter((x) => x.audio)) {
      const pf = r.id === 'mix' ? part.main : part[r.id];
      if (pf?.at) this.runAudio(token, pf, r.id, local);
    }
    if (part.main?.vt) this.runVideo(token, part, local);
    const loop = () => {
      if (token !== this.token) return;
      const ct = this.currentTime;
      if (ct >= this.nextCut) { this.start(this.nextCut); return; }
      if (ct >= this.segEnd - 0.01) { this.start(this.segEnd + 0.001); return; }
      this.emitTime();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }
  async runAudio(token, pf, id, local) {
    pf.abSink ||= new AudioBufferSink(pf.at);
    try {
      for await (const { buffer, timestamp } of pf.abSink.buffers(Math.max(0, local))) {
        if (token !== this.token) break;
        const node = this.ac.createBufferSource();
        node.buffer = buffer; node.connect(this.gains[id]);
        const when = this.ctxStart + (timestamp - local);
        const nowT = this.ac.currentTime;
        if (when >= nowT) node.start(when);
        else if (nowT - when < buffer.duration) node.start(nowT, nowT - when);
        else continue;
        this.nodes.add(node); node.onended = () => this.nodes.delete(node);
        while (token === this.token && timestamp - (local + this.ac.currentTime - this.ctxStart) > 1.5) await sleep(100);
      }
    } catch (e) { if (token === this.token) console.warn('audio', e); }
  }
  async runVideo(token, part, local) {
    part.main.cSink ||= new CanvasSink(part.main.vt, { poolSize: 3 });
    try {
      for await (const wc of part.main.cSink.canvases(Math.max(0, local))) {
        if (token !== this.token) break;
        const due = this.ctxStart + (wc.timestamp - local);
        while (token === this.token && this.ac.currentTime < due - 0.01) await sleep(Math.min(50, (due - this.ac.currentTime) * 1000));
        if (token !== this.token) break;
        this.draw(wc.canvas);
      }
    } catch (e) { if (token === this.token) console.warn('video', e); }
  }
  /** 表示枠の大きさ（CSS ピクセル）。枠に収まる大きさで、画面の実ピクセルに合わせて高品質に縮小して描く */
  setBox(w, h) {
    this.boxW = Math.max(1, w); this.boxH = Math.max(1, h);
    if (this.last) this.draw(this.last, true);
  }
  draw(src, redraw = false) {
    const c = this.canvas, ctx = this.ctx;
    const sw = src.width, sh = src.height;
    if (!redraw) {
      // 縮小し直し用に最後のフレームを持っておく（CanvasSink のキャンバスは使い回されるので複製）
      if (!this.lastC || this.lastC.width !== sw || this.lastC.height !== sh) { this.lastC = new OffscreenCanvas(sw, sh); this.lastCtx = this.lastC.getContext('2d'); }
      this.lastCtx.drawImage(src, 0, 0); this.last = this.lastC;
    }
    const bw = this.boxW || sw, bh = this.boxH || sh;
    const s = Math.min(bw / sw, bh / sh);               // 枠に収まる表示倍率
    const cssW = Math.max(1, Math.floor(sw * s)), cssH = Math.max(1, Math.floor(sh * s));
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.min(sw, Math.round(cssW * dpr)), ph = Math.min(sh, Math.round(cssH * dpr)); // 元より大きくはしない
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; ctx.imageSmoothingQuality = 'high'; }
    if (c.style.width !== cssW + 'px') { c.style.width = cssW + 'px'; c.style.height = cssH + 'px'; }
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.last, 0, 0, pw, ph);
  }
  async drawStill(t) {
    const req = ++this.stillReq;
    const part = this.partAt(t);
    if (!part.main?.vt) return;
    part.main.stillSink ||= new CanvasSink(part.main.vt, { poolSize: 1 });
    try {
      const wc = await part.main.stillSink.getCanvas(Math.max(0, t - part.offset));
      if (wc && req === this.stillReq && !this.playing) this.draw(wc.canvas);
    } catch {}
  }
  destroy() { this.pause(); this.token++; this.ac?.close(); }
}
