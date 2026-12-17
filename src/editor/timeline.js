// タイムライン：映像のサムネイル、音声の波形、カット・候補・分割点・再生位置を描く
import { h, icon, fmtDur, clamp, fill } from '../util.js';
import { ENV_RATE, commit, setMix } from './project.js';

const RULER = 28, MINI = 34;
// 画面の高さが低いときは行を詰めて、プレビューを大きく残す
const rowH = (id) => (window.innerHeight < 820 ? (id === 'video' ? 48 : 36) : (id === 'video' ? 64 : 50));
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

export class Timeline extends EventTarget {
  constructor(host, P) {
    super();
    this.P = P; this.viewStart = 0; this.pps = 1; this.t = 0; this.sel = null; this.hoverT = null;
    this.selCut = -1; this.selSplit = -1; this.drag = null; this.proposals = []; this.threshold = null; this.dirty = true;
    this.labels = h('div', { class: 'tl-labels' });
    this.canvas = h('canvas', { class: 'tl-canvas' });
    this.mini = h('canvas', { class: 'tl-mini', title: '全体：ドラッグで表示位置を移動' });
    this.tip = h('div', { class: 'tl-tip' });
    this.el = h('div', { class: 'tl' },
      h('div', { class: 'tl-main' }, this.labels, h('div', { class: 'tl-area' }, this.canvas, this.tip)),
      h('div', { class: 'tl-mini-wrap' }, h('div', { class: 'tl-mini-label' }, '全体'), this.mini));
    host.append(this.el);
    this.ctx = this.canvas.getContext('2d'); this.mctx = this.mini.getContext('2d');
    this.hatch = makeHatch('rgba(239,68,68,0.55)'); this.hatchY = makeHatch('rgba(245,158,11,0.6)');
    this.buildLabels();
    this.ro = new ResizeObserver(() => { this.resize(); }); this.ro.observe(this.el);
    this.bind();
    this.loop = () => { if (this.dirty) { this.dirty = false; this.draw(); } this.raf = requestAnimationFrame(this.loop); };
    this.raf = requestAnimationFrame(this.loop);
  }
  destroy() { cancelAnimationFrame(this.raf); this.ro.disconnect(); this.el.remove(); }
  invalidate() { this.dirty = true; }
  get rowsLayout() {
    let y = RULER; const out = [];
    for (const r of this.P.rows) { const hh = rowH(r.id); out.push({ ...r, y, h: hh }); y += hh; }
    return out;
  }
  get contentH() { return this.rowsLayout.reduce((a, r) => a + r.h, RULER); }
  buildLabels() {
    fill(this.labels, h('div', { class: 'tl-lab ruler', style: { height: RULER + 'px' } }));
    for (const r of this.rowsLayout) {
      const lab = h('div', { class: 'tl-lab', style: { height: r.h + 'px' } },
        h('span', { class: 'dot', style: { background: r.color } }), h('span', { class: 'name' }, r.label));
      if (r.audio) {
        const b = h('button', { class: 'icon-btn sm', title: 'この音をプレビューと書き出しから外す／戻す' });
        const upd = () => { const m = this.P.edits.muted[r.id]; fill(b, icon(m ? 'mute' : 'speaker', 16)); b.classList.toggle('off', m); lab.classList.toggle('muted', m); };
        b.addEventListener('click', () => { setMix(this.P, (e) => { e.muted[r.id] = !e.muted[r.id]; }); upd(); this.invalidate(); });
        upd(); lab.append(b);
      }
      this.labels.append(lab);
    }
  }
  resize() {
    const dpr = devicePixelRatio || 1;
    const area = this.canvas.parentElement;
    const w = area.clientWidth, hh = this.contentH;
    this.W = w; this.H = hh;
    this.canvas.width = w * dpr; this.canvas.height = hh * dpr; this.canvas.style.height = hh + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const mw = this.mini.clientWidth || w;
    this.mini.width = mw * dpr; this.mini.height = MINI * dpr; this.mini.style.height = MINI + 'px';
    this.mctx.setTransform(dpr, 0, 0, dpr, 0, 0); this.MW = mw;
    if (!this.fitted && w > 0) { this.fit(); this.fitted = true; }
    this.clampView(); this.invalidate();
  }
  // --- 表示範囲 ---
  get viewDur() { return this.W / this.pps; }
  fit() { this.pps = Math.max(1e-4, (this.W || 800) / Math.max(1, this.P.duration)); this.viewStart = 0; this.invalidate(); this.emitView(); }
  minPps() { return (this.W || 800) / Math.max(1, this.P.duration); }
  zoom(f, anchorX = this.W / 2) {
    const tAnchor = this.viewStart + anchorX / this.pps;
    this.pps = clamp(this.pps * f, this.minPps(), 200);
    this.viewStart = tAnchor - anchorX / this.pps;
    this.clampView(); this.invalidate(); this.emitView();
  }
  clampView() { this.viewStart = clamp(this.viewStart, 0, Math.max(0, this.P.duration - this.viewDur)); }
  emitView() { this.dispatchEvent(new Event('view')); }
  x(t) { return (t - this.viewStart) * this.pps; }
  tAt(x) { return clamp(this.viewStart + x / this.pps, 0, this.P.duration); }
  setTime(t, follow = false) {
    this.t = t;
    if (follow && (t < this.viewStart || t > this.viewStart + this.viewDur * 0.95)) { this.viewStart = t - this.viewDur * 0.1; this.clampView(); }
    this.invalidate();
  }
  reveal(a, b) {
    const d = b - a;
    if (d > this.viewDur * 0.8) this.pps = clamp(this.W / (d * 1.4), this.minPps(), 200);
    this.viewStart = (a + b) / 2 - this.viewDur / 2; this.clampView(); this.invalidate(); this.emitView();
  }
  get cuts() { return this.drag?.cuts || this.P.edits.cuts; }
  get splits() { return this.drag?.splits || this.P.edits.splits; }

  // --- 操作 ---
  bind() {
    const c = this.canvas;
    const pos = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const { x, y } = pos(e); const t = this.tAt(x);
      c.setPointerCapture(e.pointerId);
      const sp = this.hitSplit(x);
      if (sp >= 0) { this.selSplit = sp; this.selCut = -1; this.drag = { type: 'split', i: sp, splits: this.P.edits.splits.slice(), moved: false }; this.emitSel(); return; }
      if (y < RULER) { this.drag = { type: 'scrub' }; this.seek(t); return; }
      const edge = this.hitCutEdge(x);
      if (edge) { this.selCut = edge.i; this.drag = { type: 'edge', ...edge, cuts: this.P.edits.cuts.map((r) => r.slice()), moved: false }; this.emitSel(); return; }
      this.drag = { type: 'select', x0: x, t0: t, moved: false };
    });
    c.addEventListener('pointermove', (e) => {
      const { x, y } = pos(e); const t = this.tAt(x);
      this.hoverT = t; this.updateCursor(x, y); this.showTip(x, t);
      const d = this.drag; if (!d) { this.invalidate(); return; }
      if (d.type === 'scrub') this.seek(t);
      else if (d.type === 'split') { d.moved = true; d.splits[d.i] = t; }
      else if (d.type === 'edge') {
        d.moved = true; const r = d.cuts[d.i];
        if (d.side === 0) r[0] = Math.min(t, r[1] - 0.1); else r[1] = Math.max(t, r[0] + 0.1);
      } else if (d.type === 'select') {
        if (Math.abs(x - d.x0) > 3) d.moved = true;
        if (d.moved) { this.sel = { a: Math.min(d.t0, t), b: Math.max(d.t0, t) }; this.selCut = -1; this.selSplit = -1; this.emitSel(); }
        if (x > this.W - 20) { this.viewStart += 2 / this.pps * 10; this.clampView(); } else if (x < 20) { this.viewStart -= 2 / this.pps * 10; this.clampView(); }
      }
      this.invalidate();
    });
    const end = (e) => {
      const d = this.drag; this.drag = null; if (!d) return;
      const { x } = pos(e); const t = this.tAt(x);
      if (d.type === 'split' && d.moved) commit(this.P, '分割点の移動', (ed) => { ed.splits = d.splits; });
      else if (d.type === 'edge' && d.moved) commit(this.P, 'カットの調整', (ed) => { ed.cuts = d.cuts; });
      else if (d.type === 'select' && !d.moved) {
        const pi = this.proposals.findIndex((p) => t >= p.a && t < p.b);
        const ci = this.P.edits.cuts.findIndex(([a, b]) => t >= a && t < b);
        this.sel = null;
        if (pi >= 0) { this.proposals[pi].on = !this.proposals[pi].on; this.dispatchEvent(new Event('proposals')); }
        else if (ci >= 0) { this.selCut = ci; this.selSplit = -1; }
        else { this.selCut = -1; this.selSplit = -1; }
        this.seek(t); this.emitSel();
      }
      this.invalidate();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => { this.drag = null; this.invalidate(); });
    c.addEventListener('pointerleave', () => { this.hoverT = null; this.tip.style.display = 'none'; this.invalidate(); });
    c.addEventListener('dblclick', (e) => {
      const { x } = pos(e); const t = this.tAt(x);
      const sp = this.hitSplit(x);
      if (sp >= 0) { commit(this.P, '分割点の削除', (ed) => { ed.splits.splice(sp, 1); }); this.selSplit = -1; this.emitSel(); return; }
      const ci = this.P.edits.cuts.findIndex(([a, b]) => t >= a && t < b);
      if (ci >= 0) { commit(this.P, 'カットを戻す', (ed) => { ed.cuts.splice(ci, 1); }); this.selCut = -1; this.emitSel(); }
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { x } = pos(e);
      if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(-e.deltaY * 0.002), x);
      else { this.viewStart += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / this.pps; this.clampView(); this.invalidate(); this.emitView(); }
    }, { passive: false });
    // 全体表示（ミニマップ）
    let mdrag = null;
    const mt = (e) => { const r = this.mini.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * this.P.duration; };
    this.mini.addEventListener('pointerdown', (e) => {
      this.mini.setPointerCapture(e.pointerId);
      const t = mt(e);
      const inView = t >= this.viewStart && t <= this.viewStart + this.viewDur;
      mdrag = { off: inView ? t - this.viewStart : this.viewDur / 2 };
      this.viewStart = t - mdrag.off; this.clampView(); this.invalidate(); this.emitView();
    });
    this.mini.addEventListener('pointermove', (e) => { if (!mdrag) return; this.viewStart = mt(e) - mdrag.off; this.clampView(); this.invalidate(); this.emitView(); });
    this.mini.addEventListener('pointerup', () => { mdrag = null; });
  }
  seek(t) { this.t = t; this.dispatchEvent(new CustomEvent('seek', { detail: t })); this.invalidate(); }
  emitSel() { this.dispatchEvent(new Event('select')); }
  hitSplit(x) { const s = this.splits; for (let i = 0; i < s.length; i++) if (Math.abs(this.x(s[i]) - x) < 7) return i; return -1; }
  hitCutEdge(x) {
    const cs = this.cuts;
    for (let i = 0; i < cs.length; i++) {
      if (Math.abs(this.x(cs[i][0]) - x) < 5) return { i, side: 0 };
      if (Math.abs(this.x(cs[i][1]) - x) < 5) return { i, side: 1 };
    }
    return null;
  }
  updateCursor(x, y) {
    let cur = 'crosshair';
    if (this.hitSplit(x) >= 0) cur = 'ew-resize';
    else if (y < RULER) cur = 'pointer';
    else if (this.hitCutEdge(x)) cur = 'col-resize';
    this.canvas.style.cursor = cur;
  }
  showTip(x, t) {
    this.tip.style.display = 'block'; this.tip.textContent = fmtDur(t, this.pps > 20);
    this.tip.style.left = clamp(x - 30, 0, this.W - 70) + 'px';
  }

  // --- 描画 ---
  draw() {
    const ctx = this.ctx, W = this.W, H = this.H, P = this.P;
    if (!W) return;
    ctx.clearRect(0, 0, W, H);
    const t0 = this.viewStart, t1 = t0 + this.viewDur;
    const rows = this.rowsLayout;
    // 行の背景
    rows.forEach((r, i) => { ctx.fillStyle = i % 2 ? '#151a22' : '#121720'; ctx.fillRect(0, r.y, W, r.h); });
    // 範囲外（末尾以降）
    const xEnd = this.x(P.duration); if (xEnd < W) { ctx.fillStyle = '#0b0e13'; ctx.fillRect(xEnd, RULER, W - xEnd, H - RULER); }
    const ana = P.ana;
    for (const r of rows) {
      ctx.save(); ctx.beginPath(); ctx.rect(0, r.y, Math.min(W, xEnd), r.h); ctx.clip();
      if (r.id === 'video') this.drawVideoRow(r, t0, ana);
      else this.drawWave(r, t0, ana);
      ctx.restore();
    }
    // ファイルの境目
    ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(148,163,184,0.5)'; ctx.lineWidth = 1;
    for (const p of P.parts.slice(1)) {
      const x = this.x(p.offset); if (x < 0 || x > W) continue;
      ctx.beginPath(); ctx.moveTo(x + 0.5, RULER); ctx.lineTo(x + 0.5, H); ctx.stroke();
    }
    ctx.setLineDash([]);
    // 自動カット候補
    for (const p of this.proposals) {
      if (p.b < t0 || p.a > t1) continue;
      const x0 = this.x(p.a), x1 = this.x(p.b);
      if (p.on) { ctx.fillStyle = 'rgba(245,158,11,0.18)'; ctx.fillRect(x0, RULER, x1 - x0, H - RULER); ctx.fillStyle = this.hatchY; ctx.globalAlpha = 0.5; ctx.fillRect(x0, RULER, x1 - x0, H - RULER); ctx.globalAlpha = 1; }
      ctx.strokeStyle = p.on ? '#f59e0b' : 'rgba(245,158,11,0.5)'; ctx.setLineDash(p.on ? [] : [4, 3]);
      ctx.strokeRect(x0 + 0.5, RULER + 0.5, x1 - x0 - 1, H - RULER - 1); ctx.setLineDash([]);
    }
    // カット
    this.cuts.forEach(([a, b], i) => {
      if (b < t0 || a > t1) return;
      const x0 = this.x(a), x1 = this.x(b);
      ctx.fillStyle = 'rgba(8,10,14,0.72)'; ctx.fillRect(x0, RULER, x1 - x0, H - RULER);
      ctx.fillStyle = this.hatch; ctx.fillRect(x0, RULER, x1 - x0, H - RULER);
      ctx.fillStyle = i === this.selCut ? '#f87171' : '#ef4444';
      ctx.fillRect(x0, RULER, 2, H - RULER); ctx.fillRect(x1 - 2, RULER, 2, H - RULER);
      if (i === this.selCut) { ctx.strokeStyle = '#fca5a5'; ctx.lineWidth = 2; ctx.strokeRect(x0 + 1, RULER + 1, x1 - x0 - 2, H - RULER - 2); ctx.lineWidth = 1; }
      if (x1 - x0 > 46) { ctx.fillStyle = '#fecaca'; ctx.font = '600 11px "Segoe UI","Yu Gothic UI",sans-serif'; ctx.fillText('✂ ' + fmtDur(b - a), x0 + 6, RULER + 14); }
    });
    // 選択範囲
    if (this.sel) {
      const x0 = this.x(this.sel.a), x1 = this.x(this.sel.b);
      ctx.fillStyle = 'rgba(79,140,255,0.22)'; ctx.fillRect(x0, RULER, x1 - x0, H - RULER);
      ctx.fillStyle = '#4f8cff'; ctx.fillRect(x0, RULER, 1.5, H - RULER); ctx.fillRect(x1 - 1.5, RULER, 1.5, H - RULER);
    }
    // 自動カットのしきい値
    if (this.threshold != null) {
      for (const r of rows.filter((x) => x.audio)) {
        const y = r.y + r.h / 2 - norm(this.threshold) * (r.h / 2 - 3);
        ctx.strokeStyle = 'rgba(245,158,11,0.8)'; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); ctx.setLineDash([]);
      }
    }
    this.drawRuler(t0, t1);
    // 分割点
    this.splits.forEach((s, i) => {
      const x = this.x(s); if (x < -10 || x > W + 10) return;
      const sel = i === this.selSplit;
      ctx.strokeStyle = sel ? '#fdba74' : '#fb923c'; ctx.lineWidth = sel ? 3 : 2;
      ctx.beginPath(); ctx.moveTo(x, RULER - 6); ctx.lineTo(x, H); ctx.stroke(); ctx.lineWidth = 1;
      ctx.fillStyle = sel ? '#fdba74' : '#fb923c';
      ctx.beginPath(); ctx.roundRect(x - 1, 2, 24, 18, 4); ctx.fill();
      ctx.fillStyle = '#1c1917'; ctx.font = '700 11px "Segoe UI",sans-serif'; ctx.fillText(String(i + 2), x + 6, 15);
    });
    // 再生位置・カーソル
    if (this.hoverT != null && !this.drag) { const x = this.x(this.hoverT); ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(x, 0, 1, H); }
    const px = this.x(this.t);
    if (px >= -2 && px <= W + 2) {
      ctx.fillStyle = '#fff'; ctx.fillRect(px - 0.75, 0, 1.5, H);
      ctx.beginPath(); ctx.moveTo(px - 6, 0); ctx.lineTo(px + 6, 0); ctx.lineTo(px, 8); ctx.fill();
    }
    this.drawMini();
  }
  drawRuler(t0, t1) {
    const ctx = this.ctx, W = this.W;
    ctx.fillStyle = '#0f131a'; ctx.fillRect(0, 0, W, RULER);
    ctx.fillStyle = '#1f2632'; ctx.fillRect(0, RULER - 1, W, 1);
    const step = STEPS.find((s) => s * this.pps >= 80) || 3600;
    const minor = step / 5;
    ctx.fillStyle = '#4b5563';
    for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) { const x = Math.round(this.x(t)) + 0.5; ctx.fillRect(x, RULER - 5, 1, 4); }
    ctx.fillStyle = '#9aa3b2'; ctx.font = '11px "Segoe UI",sans-serif';
    for (let t = Math.floor(t0 / step) * step; t <= t1; t += step) {
      const x = Math.round(this.x(t)) + 0.5;
      ctx.fillRect(x, RULER - 10, 1, 9);
      ctx.fillText(fmtDur(t, step < 1), x + 4, 13);
    }
  }
  drawVideoRow(r, t0, ana) {
    const ctx = this.ctx, W = this.W;
    const tileW = Math.round(r.h * 16 / 9);
    if (!ana?.thumbs?.length) {
      const g = ctx.createLinearGradient(0, r.y, 0, r.y + r.h); g.addColorStop(0, '#1e293b'); g.addColorStop(1, '#0f172a');
      ctx.fillStyle = g; ctx.fillRect(0, r.y + 2, W, r.h - 4);
      ctx.fillStyle = '#475569'; ctx.font = '12px "Segoe UI","Yu Gothic UI",sans-serif';
      ctx.fillText(ana ? '' : '解析するとサムネイルが出ます', 10, r.y + r.h / 2 + 4);
    } else {
      const th = ana.thumbs, step = ana.thumbStep || 2;
      const startX = Math.floor(this.x(0) % tileW) - tileW;
      for (let x = startX; x < W; x += tileW) {
        const tc = this.tAt(Math.max(0, x + tileW / 2));
        let idx = Math.round(tc / step); idx = clamp(idx, 0, th.length - 1);
        // サムネイルの時刻は等間隔とは限らないので近いものを探す
        while (idx > 0 && th[idx].t > tc) idx--;
        while (idx < th.length - 1 && th[idx + 1].t <= tc) idx++;
        ctx.drawImage(th[idx].img, x, r.y + 2, tileW - 1, r.h - 4);
      }
    }
    // 映像の変化量（下端の細いグラフ）
    if (ana?.motion) {
      ctx.fillStyle = 'rgba(56,189,248,0.85)';
      for (let x = 0; x < W; x += 2) {
        const i = Math.floor(this.tAt(x)); const m = ana.motion[i] || 0;
        const hh = Math.min(10, m * 1.5);
        if (hh > 0.3) ctx.fillRect(x, r.y + r.h - 2 - hh, 2, hh);
      }
    }
  }
  drawWave(r, t0, ana) {
    const ctx = this.ctx, W = this.W, mid = r.y + r.h / 2, half = r.h / 2 - 3;
    const env = ana?.env?.[r.id];
    const muted = this.P.edits.muted[r.id];
    ctx.fillStyle = 'rgba(255,255,255,0.05)'; ctx.fillRect(0, mid, W, 1);
    if (!env) return;
    ctx.fillStyle = muted ? '#475569' : r.color;
    const per = 1 / this.pps * ENV_RATE; // 1px あたりのサンプル数
    for (let x = 0; x < W; x++) {
      const a = (t0 + x / this.pps) * ENV_RATE;
      const i0 = Math.floor(a), i1 = Math.max(i0 + 1, Math.floor(a + per));
      let m = -90;
      for (let i = i0; i < i1 && i < env.length; i++) if (env[i] > m) m = env[i];
      const hh = norm(m) * half;
      if (hh > 0.4) ctx.fillRect(x, mid - hh, 1, hh * 2);
    }
  }
  drawMini() {
    const ctx = this.mctx, W = this.MW, H = MINI, P = this.P, D = P.duration || 1;
    if (!W) return;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0f131a'; ctx.fillRect(0, 0, W, H);
    const env = P.ana?.env; const ids = Object.keys(env || {});
    if (ids.length) {
      ctx.fillStyle = '#334155';
      for (let x = 0; x < W; x++) {
        const i0 = Math.floor(x / W * D * ENV_RATE), i1 = Math.floor((x + 1) / W * D * ENV_RATE);
        let m = -90; for (const id of ids) { const a = env[id]; for (let i = i0; i < i1 && i < a.length; i++) if (a[i] > m) m = a[i]; }
        const hh = norm(m) * (H / 2 - 2); if (hh > 0.3) ctx.fillRect(x, H / 2 - hh, 1, hh * 2);
      }
    }
    ctx.fillStyle = 'rgba(239,68,68,0.65)';
    for (const [a, b] of this.cuts) ctx.fillRect(a / D * W, 0, Math.max(1, (b - a) / D * W), H);
    ctx.fillStyle = 'rgba(245,158,11,0.5)';
    for (const p of this.proposals) if (p.on) ctx.fillRect(p.a / D * W, H - 6, Math.max(1, (p.b - p.a) / D * W), 6);
    ctx.fillStyle = '#fb923c';
    for (const s of this.splits) ctx.fillRect(s / D * W - 1, 0, 2, H);
    const vx = this.viewStart / D * W, vw = Math.max(4, this.viewDur / D * W);
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1.5; ctx.strokeRect(vx + 0.75, 0.75, Math.min(vw, W - vx) - 1.5, H - 1.5); ctx.lineWidth = 1;
    ctx.fillStyle = '#fff'; ctx.fillRect(this.t / D * W, 0, 1, H);
  }
}
const norm = (db) => clamp((db + 60) / 60, 0, 1);
function makeHatch(color) {
  const c = document.createElement('canvas'); c.width = c.height = 10;
  const x = c.getContext('2d'); x.strokeStyle = color; x.lineWidth = 2;
  x.beginPath(); x.moveTo(-2, 12); x.lineTo(12, -2); x.stroke();
  return x.createPattern(c, 'repeat');
}
