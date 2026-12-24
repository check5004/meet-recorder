// 編集画面：プレビュー・タイムライン・自動カット・分割・音声・書き出し
import { h, icon, toast, modal, fmtDur, fmtMB, clamp, $, fill } from '../util.js';
import { cfg, saveCfg } from '../settings.js';
import { LIB, sortedEntries, markSeen, ensureThumb, totalSize, renameEntry, addEntryFromFiles, scanFolder, dirOf } from '../library.js';
import { store, canPickFolder, chooseDir, downloadBlob, subDir, makeSubDir, removeIfEmpty, placeName } from '../storage.js';
import { editDirName } from '../naming.js';
import {
  openProject, closeProject, onProject, commit, setMix, undo, redo, addCut, removeCut, keptSegments, outDuration, cutTotal,
  proposeCuts, autoSplits, chunks, srcToOut,
} from '../editor/project.js';
import { analyze, loadCachedAnalysis } from '../editor/analyze.js';
import { Player } from '../editor/player.js';
import { Timeline } from '../editor/timeline.js';
import { exportProject, exportBaseName, estimateBytes, outSizeFor } from '../editor/export.js';
import { uploadEntry, driveConfigured } from '../drive.js';
import { openDriveDialog } from './dialogs.js';
import { openFiles, openFolder, hasFolder } from './open.js';

export function mountEditor(root, base) {
  if (!base || !LIB.has(base)) return mountPicker(root, base);
  const entry = LIB.get(base);
  markSeen(entry);
  let offFs = null, P = null, player = null, tl = null, abort = new AbortController(), alive = true, offKeys = null, offP = null;
  const loading = h('div', { class: 'center-load' }, h('div', { class: 'spinner' }), h('p', null, '読み込み中…'));
  root.append(loading);

  (async () => {
    try {
      P = await openProject(entry, (s) => { loading.querySelector('p').textContent = s; });
    } catch (e) {
      fill(loading, icon('warn', 32), h('p', null, '読み込めませんでした：' + e.message), h('a', { class: 'btn', href: '#/library' }, 'ライブラリへ戻る'));
      return;
    }
    if (!alive) { closeProject(P); return; }
    build();
  })();

  function build() {
    loading.remove();
    // ---------- 上部バー ----------
    const title = h('input', { class: 'input title-in', value: entry.title, onChange: (e) => renameEntry(entry, e.target.value) });
    const stats = h('div', { class: 'ed-stats' });
    const btnUndo = h('button', { class: 'icon-btn', title: '元に戻す（Ctrl+Z）', onClick: () => doUndo() }, icon('undo'));
    const btnRedo = h('button', { class: 'icon-btn', title: 'やり直す（Ctrl+Shift+Z）', onClick: () => doRedo() }, icon('redo'));
    const top = h('header', { class: 'ed-top' },
      h('a', { class: 'icon-btn', href: '#/library', title: 'ライブラリへ' }, icon('back')),
      title, stats, h('div', { class: 'grow' }), btnUndo, btnRedo,
      h('button', { class: 'btn primary', onClick: openExport }, icon('export', 16), '書き出し'));

    // ---------- プレビュー ----------
    const canvas = h('canvas', { class: 'pv-canvas' });
    const pvBox = h('div', { class: 'pv-box' + (P.hasVideo ? '' : ' audio') }, P.hasVideo ? canvas : h('div', { class: 'pv-audio' }, icon('wave', 48), h('p', null, '音声のみ')));
    player = new Player(P, canvas);
    const btnPlay = h('button', { class: 'play-btn', title: '再生／停止（Space）', onClick: () => player.toggle() }, icon('play', 22));
    const timeText = h('div', { class: 'tc' });
    const skip = h('label', { class: 'check sm' }, h('input', { type: 'checkbox', checked: true, onChange: (e) => { player.skipCuts = e.target.checked; } }), h('span', null, 'カットを飛ばして再生'));
    const transport = h('div', { class: 'transport' },
      h('button', { class: 'icon-btn', title: '10 秒戻る（Shift+←）', onClick: () => player.seek(player.currentTime - 10) }, icon('skipBack')),
      btnPlay,
      h('button', { class: 'icon-btn', title: '10 秒進む（Shift+→）', onClick: () => player.seek(player.currentTime + 10) }, icon('skipFwd')),
      timeText, h('div', { class: 'grow' }), skip,
      P.hasVideo ? h('button', { class: 'icon-btn fs-btn', title: '大きく表示（F・ダブルクリック）', onClick: () => toggleFull() }, icon('expand')) : null);
    // 表示枠に合わせて、画面の実ピクセルで描き直す（見切れ・ぼやけ防止）
    const ro = new ResizeObserver(([en]) => player?.setBox(en.contentRect.width, en.contentRect.height));
    ro.observe(pvBox);
    pvBox.addEventListener('dblclick', () => toggleFull());
    const toggleFull = () => {
      const el = pvBox.parentElement;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else el.requestFullscreen?.().catch(() => {});
    };
    const onFs = () => { const b = transport.querySelector('.fs-btn'); if (b) fill(b, icon(document.fullscreenElement ? 'shrink' : 'expand')); };
    document.addEventListener('fullscreenchange', onFs);
    offFs = () => { ro.disconnect(); document.removeEventListener('fullscreenchange', onFs); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };

    // ---------- サイドパネル ----------
    const tabs = [
      { id: 'auto', label: '自動カット', icon: 'magic', render: renderAuto },
      { id: 'cuts', label: 'カット', icon: 'scissors', render: renderCuts },
      { id: 'split', label: '分割', icon: 'split', render: renderSplit },
      { id: 'audio', label: '音声', icon: 'speaker', render: renderAudio },
    ];
    let tab = localStorage.getItem('meetRecorder.edTab') || 'auto';
    const tabBar = h('div', { class: 'tabs' });
    const panel = h('div', { class: 'panel-body' });
    const renderPanel = () => {
      fill(tabBar, ...tabs.map((t) => h('button', { class: 'tab' + (t.id === tab ? ' on' : ''), onClick: () => { tab = t.id; localStorage.setItem('meetRecorder.edTab', tab); renderPanel(); } }, icon(t.icon, 16), t.label)));
      fill(panel, tabs.find((t) => t.id === tab).render());
      tl.threshold = tab === 'auto' ? cfg.autoCut.thresholdDb : null; tl.invalidate();
    };

    // ---------- タイムライン ----------
    const tlHost = h('div', { class: 'tl-host' });
    const anaBar = h('div', { class: 'ana-bar' }, h('span', { class: 'at' }), h('div', { class: 'pbar' }, h('i')));
    const tlTools = h('div', { class: 'tl-tools' },
      h('button', { class: 'btn sm', title: '選んだ範囲をカット（X）', onClick: cutSelection }, icon('scissors', 15), '範囲をカット'),
      h('button', { class: 'btn sm', title: '再生位置で分割（S）', onClick: addSplitHere }, icon('split', 15), 'ここで分割'),
      h('span', { class: 'sel-info hint' }),
      h('div', { class: 'grow' }),
      h('span', { class: 'hint keys' }, 'ドラッグで範囲選択 ・ クリックで移動 ・ Space 再生 ・ Ctrl+ホイールで拡大'),
      h('button', { class: 'icon-btn', title: '縮小（-）', onClick: () => tl.zoom(1 / 1.6) }, icon('zoomOut')),
      h('button', { class: 'icon-btn', title: '拡大（+）', onClick: () => tl.zoom(1.6) }, icon('zoomIn')),
      h('button', { class: 'icon-btn', title: '全体を表示（0）', onClick: () => tl.fit() }, icon('fit')));
    const layout = h('div', { class: 'page editor' }, top,
      h('div', { class: 'ed-main' },
        h('div', { class: 'ed-left' }, pvBox, transport),
        h('aside', { class: 'ed-panel' }, tabBar, panel)),
      h('div', { class: 'ed-bottom' }, anaBar, tlTools, tlHost));
    root.append(layout);
    tl = new Timeline(tlHost, P);
    if (window.__mr) window.__mr.ed = { P, player, tl, entry };

    // ---------- つなぎ ----------
    const updateStats = () => {
      const out = outDuration(P), cut = cutTotal(P), n = chunks(P).length;
      fill(stats, 
        h('span', null, '元 ', h('b', null, fmtDur(P.duration))),
        h('span', { class: 'arrow' }, '→'),
        h('span', null, '書き出し ', h('b', null, fmtDur(out))),
        cut > 0 ? h('span', { class: 'chip ng' }, '✂ ' + fmtDur(cut)) : null,
        h('span', { class: 'chip' }, n + ' ファイル'));
      btnUndo.disabled = !P.history.length; btnRedo.disabled = !P.future.length;
      btnUndo.title = P.history.length ? `元に戻す：${P.history[P.history.length - 1].label}（Ctrl+Z）` : '元に戻す';
    };
    const updateTime = (t) => {
      fill(timeText, h('b', null, fmtDur(t, true)), h('span', null, ' / ' + fmtDur(P.duration)), h('small', null, `（書き出し後 ${fmtDur(srcToOut(P, t))}）`));
      tl.setTime(t, player.playing);
    };
    player.addEventListener('time', (e) => updateTime(e.detail));
    player.addEventListener('state', () => fill(btnPlay, icon(player.playing ? 'pause' : 'play', 22)));
    tl.addEventListener('seek', (e) => player.seek(e.detail));
    tl.addEventListener('select', () => {
      const s = tl.sel, info = tlTools.querySelector('.sel-info');
      info.textContent = s ? `選択 ${fmtDur(s.a, true)} 〜 ${fmtDur(s.b, true)}（${fmtDur(s.b - s.a, true)}）` : tl.selCut >= 0 ? 'カットを選択中：Delete で戻す' : tl.selSplit >= 0 ? '分割点を選択中：Delete で削除・ドラッグで移動' : '';
    });
    tl.addEventListener('proposals', () => { if (tab === 'auto') renderPanel(); });
    offP = onProject(P, (what) => {
      updateStats(); tl.invalidate();
      if (what === 'mix') player.applyMix();
      if (what === 'edits' && tab !== 'auto') renderPanel();
      if (what === 'edits' && tab === 'auto') renderPanel();
    });
    updateStats(); updateTime(0); renderPanel(); player.drawStill(0);

    // ---------- 解析 ----------
    (async () => {
      const showAna = (p, text) => { anaBar.hidden = false; anaBar.querySelector('.at').textContent = text; anaBar.querySelector('i').style.width = Math.round(p * 100) + '%'; };
      const cached = await loadCachedAnalysis(P);
      if (cached) { P.ana = cached; tl.invalidate(); anaBar.hidden = true; renderPanel(); maybeDefaultSplits(); return; }
      showAna(0, '解析を始めます');
      let lastDraw = 0;
      try {
        P.ana = await analyze(P, (ana, p, text) => {
          P.ana = ana; showAna(p, text);
          if (performance.now() - lastDraw > 300) { lastDraw = performance.now(); tl.invalidate(); }
        }, abort.signal);
        anaBar.hidden = true; tl.invalidate(); renderPanel(); maybeDefaultSplits();
      } catch (e) {
        if (e.name !== 'AbortError') { showAna(1, '解析できませんでした：' + e.message); anaBar.classList.add('error'); }
      }
    })();
    function maybeDefaultSplits() {
      // 初めて開いたとき：長ければ自動で分割点を置く（取り消し可能）
      if (!P.edits.splits.length && !P.history.length && outDuration(P) > cfg.exportOpts.chunkMin * 60) {
        commit(P, '自動分割', (e) => { e.splits = autoSplits(P, cfg.exportOpts.chunkMin, cfg.exportOpts.snapSilence); });
        toast(`${cfg.exportOpts.chunkMin} 分以内になるよう分割点を置きました（「分割」で調整できます）`);
      }
    }

    // ---------- 操作 ----------
    function doUndo() { const l = undo(P); if (l) toast('元に戻しました：' + l); }
    function doRedo() { const l = redo(P); if (l) toast('やり直しました：' + l); }
    function cutSelection() {
      if (!tl.sel) { toast('タイムラインをドラッグして、カットする範囲を選んでください'); return; }
      addCut(P, tl.sel.a, tl.sel.b, '範囲をカット'); tl.sel = null; tl.dispatchEvent(new Event('select'));
    }
    function addSplitHere() {
      const t = player.currentTime;
      commit(P, '分割点の追加', (e) => { e.splits.push(t); });
      toast(`${fmtDur(t)} で分割しました`);
    }
    const onKey = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable]') || $('.modal-back')) return;
      const k = e.key;
      if (k === ' ') { e.preventDefault(); player.toggle(); }
      else if (k === 'ArrowLeft') { e.preventDefault(); player.seek(player.currentTime - (e.shiftKey ? 10 : 1)); }
      else if (k === 'ArrowRight') { e.preventDefault(); player.seek(player.currentTime + (e.shiftKey ? 10 : 1)); }
      else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); }
      else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') { e.preventDefault(); doRedo(); }
      else if (k === 'x' || k === 'X') cutSelection();
      else if (k === 's' || k === 'S') { if (!e.ctrlKey && !e.metaKey) addSplitHere(); }
      else if (k === 'Delete' || k === 'Backspace') {
        if (tl.selCut >= 0) { removeCut(P, tl.selCut); tl.selCut = -1; }
        else if (tl.selSplit >= 0) { commit(P, '分割点の削除', (ed) => { ed.splits.splice(tl.selSplit, 1); }); tl.selSplit = -1; }
        else if (tl.sel) cutSelection();
        tl.dispatchEvent(new Event('select'));
      }
      else if (k === '+' || k === '=') tl.zoom(1.6);
      else if (k === '-') tl.zoom(1 / 1.6);
      else if (k === '0') tl.fit();
      else if ((k === 'f' || k === 'F') && !e.ctrlKey && !e.metaKey) toggleFull();
      else if (k === 'Home') player.seek(0);
      else if (k === 'End') player.seek(P.duration);
      else if (k === 'Escape') { tl.sel = null; tl.selCut = tl.selSplit = -1; tl.invalidate(); tl.dispatchEvent(new Event('select')); }
    };
    document.addEventListener('keydown', onKey);
    offKeys = () => document.removeEventListener('keydown', onKey);

    // ---------- パネル：自動カット ----------
    function renderAuto() {
      const o = cfg.autoCut;
      const save = () => { saveCfg(); tl.threshold = o.thresholdDb; tl.invalidate(); };
      const slider = (label, key, min, max, step, fmt, help) => {
        const val = h('b', null, fmt(o[key]));
        return h('div', { class: 'sl' }, h('div', { class: 'sl-head' }, h('span', null, label), val),
          h('input', { type: 'range', min, max, step, value: o[key], onInput: (e) => { o[key] = Number(e.target.value); val.textContent = fmt(o[key]); save(); } }),
          help ? h('div', { class: 'hint' }, help) : null);
      };
      const props = tl.proposals;
      const onCount = props.filter((p) => p.on).length, onSum = props.filter((p) => p.on).reduce((s, p) => s + p.b - p.a, 0);
      const ready = !!P.ana?.env;
      const list = h('div', { class: 'plist' }, props.map((p, i) => h('div', { class: 'pitem' + (p.on ? ' on' : '') },
        h('input', { type: 'checkbox', checked: p.on, onChange: (e) => { p.on = e.target.checked; tl.invalidate(); renderPanel(); } }),
        h('button', { class: 'link', onClick: () => { tl.reveal(p.a - 3, p.b + 3); player.seek(Math.max(0, p.a - 2)); } }, `${fmtDur(p.a)} 〜 ${fmtDur(p.b)}`),
        h('span', { class: 'len' }, fmtDur(p.b - p.a)),
        h('button', { class: 'icon-btn sm', title: '前後を再生', onClick: () => { tl.reveal(p.a - 3, p.b + 3); player.seek(Math.max(0, p.a - 2)); player.play(); } }, icon('play', 12)))));
      return h('div', { class: 'auto' },
        h('p', { class: 'hint' }, '話していない（＋画面も動いていない）時間を探して、カットの候補にします。候補は確認してから適用します。'),
        slider('無音とみなす音量', 'thresholdDb', -70, -20, 1, (v) => `${v} dB 以下`, 'タイムラインのオレンジの点線。波形がこれより下なら無音'),
        slider('この長さ以上続いたら', 'minSilence', 1, 60, 1, (v) => `${v} 秒`),
        slider('前後に残す余白', 'pad', 0, 3, 0.1, (v) => `${v.toFixed(1)} 秒`, '話し始め・終わりが切れないように残す長さ'),
        P.hasVideo ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: o.useMotion, onChange: (e) => { o.useMotion = e.target.checked; save(); } }), h('span', null, '画面が動いている間はカットしない')) : null,
        h('button', { class: 'btn primary wide', disabled: !ready, onClick: () => {
          tl.proposals = proposeCuts(P, o).map(([a, b]) => ({ a, b, on: true }));
          tl.invalidate(); renderPanel();
          if (!tl.proposals.length) toast('条件に合う区間は見つかりませんでした');
        } }, icon('magic', 16), ready ? '候補を探す' : '解析中…'),
        props.length ? h('div', { class: 'psum' }, h('b', null, `${onCount} か所・${fmtDur(onSum)}`), ` を選択中（全 ${props.length} 件）`,
          h('div', { class: 'row' },
            h('button', { class: 'btn sm', onClick: () => { props.forEach((p) => { p.on = true; }); tl.invalidate(); renderPanel(); } }, 'すべて選ぶ'),
            h('button', { class: 'btn sm', onClick: () => { props.forEach((p) => { p.on = false; }); tl.invalidate(); renderPanel(); } }, 'すべて外す'),
            h('button', { class: 'btn sm ghost', onClick: () => { tl.proposals = []; tl.invalidate(); renderPanel(); } }, 'クリア'))) : null,
        props.length ? list : null,
        props.length ? h('button', { class: 'btn danger wide', disabled: !onCount, onClick: () => {
          const sel = props.filter((p) => p.on);
          commit(P, `自動カット（${sel.length} か所）`, (e) => { for (const p of sel) e.cuts.push([p.a, p.b]); });
          tl.proposals = []; tl.invalidate(); renderPanel();
          toast(`${sel.length} か所をカットしました（Ctrl+Z で戻せます）`, 'ok');
        } }, icon('scissors', 16), `選んだ ${onCount} か所をカット`) : null,
        props.length ? h('p', { class: 'hint' }, 'タイムライン上の黄色い枠をクリックしても、選ぶ／外すを切り替えられます。') : null);
    }
    // ---------- パネル：カット一覧 ----------
    function renderCuts() {
      const cs = P.edits.cuts;
      return h('div', null,
        h('p', { class: 'hint' }, 'タイムラインをドラッグして範囲を選び「範囲をカット」（X キー）。カットの端はドラッグで調整、ダブルクリックで戻せます。'),
        cs.length ? h('div', { class: 'plist' }, cs.map(([a, b], i) => h('div', { class: 'pitem cut' + (i === tl.selCut ? ' on' : '') },
          h('button', { class: 'link', onClick: () => { tl.selCut = i; tl.reveal(a - 3, b + 3); player.seek(Math.max(0, a - 2)); tl.dispatchEvent(new Event('select')); } }, `${fmtDur(a)} 〜 ${fmtDur(b)}`),
          h('span', { class: 'len' }, fmtDur(b - a)),
          h('button', { class: 'icon-btn sm', title: 'カット部分をつないで再生', onClick: () => { player.skipCuts = true; player.seek(Math.max(0, a - 3)); player.play(); } }, icon('play', 12)),
          h('button', { class: 'btn sm ghost', onClick: () => removeCut(P, i) }, '戻す')))) : h('div', { class: 'empty sm' }, 'まだカットはありません'),
        cs.length ? h('div', { class: 'psum' }, `合計 ${cs.length} か所・${fmtDur(cutTotal(P))}`,
          h('button', { class: 'btn sm ghost', onClick: () => commit(P, 'カットをすべて戻す', (e) => { e.cuts = []; }) }, 'すべて戻す')) : null);
    }
    // ---------- パネル：分割 ----------
    function renderSplit() {
      const eo = cfg.exportOpts;
      const list = chunks(P);
      const est = (len) => estimateBytes(P, { ...eo, vkbps: eo.vkbps || 600 }, len);
      const maxIn = h('input', { type: 'number', class: 'input num', min: 1, max: 600, value: eo.chunkMin, onChange: (e) => { eo.chunkMin = Math.max(1, Number(e.target.value) || 59); saveCfg(); renderPanel(); } });
      return h('div', null,
        h('p', { class: 'hint' }, 'AI に渡すとき 1 時間などの制限がある場合に、ファイルを分けます。オレンジの線が分割点で、ドラッグで動かせます。'),
        h('div', { class: 'kv' }, h('span', null, '1 ファイルの最大'), h('span', { class: 'v' }, maxIn, ' 分')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: eo.snapSilence, onChange: (e) => { eo.snapSilence = e.target.checked; saveCfg(); } }), h('span', null, '話の途中で切れないよう、近くの静かな所に寄せる')),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', onClick: () => { commit(P, '自動分割', (e) => { e.splits = autoSplits(P, eo.chunkMin, eo.snapSilence); }); toast(`${chunks(P).length} ファイルに分けました`); } }, icon('split', 16), '自動で分割'),
          h('button', { class: 'btn', onClick: addSplitHere }, '再生位置で分割'),
          P.edits.splits.length ? h('button', { class: 'btn ghost', onClick: () => commit(P, '分割をすべて解除', (e) => { e.splits = []; }) }, '解除') : null),
        h('div', { class: 'chunks' }, list.map((c, i) => {
          const over = c.len > eo.chunkMin * 60 + 0.5;
          return h('div', { class: 'chunk' + (over ? ' over' : '') },
            h('span', { class: 'cn' }, String(i + 1)),
            h('button', { class: 'link', onClick: () => { tl.reveal(c.start, c.end); player.seek(c.start); } }, `${fmtDur(c.start)} 〜 ${fmtDur(c.end)}`),
            h('span', { class: 'len' }, fmtDur(c.len)),
            h('span', { class: 'hint' }, '約 ' + fmtMB(est(c.len))),
            over ? h('span', { class: 'chip ng' }, `${eo.chunkMin} 分超え`) : null);
        })));
    }
    // ---------- パネル：音声 ----------
    function renderAudio() {
      const rows = P.rows.filter((r) => r.audio);
      return h('div', null,
        h('p', { class: 'hint' }, '書き出す動画に入れる音を調整します。プレビューにもすぐ反映されます。'),
        rows.map((r) => {
          const gv = h('b', null, Math.round((P.edits.gains[r.id] ?? 1) * 100) + '%');
          return h('div', { class: 'arow ed' + (P.edits.muted[r.id] ? ' off' : '') },
            h('div', { class: 'a-head' },
              h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: !P.edits.muted[r.id], onChange: (e) => { setMix(P, (ed) => { ed.muted[r.id] = !e.target.checked; }); tl.buildLabels(); renderPanel(); } }), h('i')),
              h('span', { class: 'dot', style: { background: r.color } }), h('span', { class: 'a-label' }, r.label), gv),
            h('input', { type: 'range', min: 0, max: 3, step: 0.05, value: P.edits.gains[r.id] ?? 1,
              onInput: (e) => { setMix(P, (ed) => { ed.gains[r.id] = Number(e.target.value); }); gv.textContent = Math.round(P.edits.gains[r.id] * 100) + '%'; } }));
        }),
        rows.length < 2 ? h('p', { class: 'hint' }, '相手の声と自分の声を別々に調整できるのは、録画画面の「音声」で「別ファイルでも残す」を ON にして録ったものだけです。') : null);
    }

    // ---------- 書き出し ----------
    function openExport() {
      player.pause();
      const eo = cfg.exportOpts;
      const list = chunks(P);
      const total = list.reduce((s, c) => s + c.len, 0);
      const srcSize = outSizeFor(P, 0);
      const name = exportBaseName(P, new Set(LIB.keys()));
      const body = h('div', { class: 'form export' });
      const draw = () => {
        const v = eo.kind === 'video' && P.hasVideo;
        const audio = P.rows.filter((r) => r.audio), used = audio.filter((r) => !P.edits.muted[r.id]);
        const est = estimateBytes(P, { ...eo, vkbps: eo.vkbps || 600 }, total);
        const sel = (key, opts) => { const s = h('select', { class: 'input', onChange: (e) => { eo[key] = Number(e.target.value); saveCfg(); draw(); } }, opts.map(([val, label]) => h('option', { value: val }, label))); s.value = String(eo[key]); return s; };
        const num = (key, min, max, step) => h('input', { type: 'number', class: 'input num', min, max, step, value: eo[key] || '', placeholder: '600', onChange: (e) => { eo[key] = Number(e.target.value) || 0; saveCfg(); draw(); } });
        fill(body, 
          h('div', { class: 'seg' },
            h('button', { class: 'seg-btn' + (v ? ' on' : ''), disabled: !P.hasVideo, onClick: () => { eo.kind = 'video'; saveCfg(); draw(); } }, h('b', null, '動画（MP4）'), h('small', null, '画面と音声')),
            h('button', { class: 'seg-btn' + (!v ? ' on' : ''), onClick: () => { eo.kind = 'audio'; saveCfg(); draw(); } }, h('b', null, '音声のみ（M4A）'), h('small', null, '議事録だけならこれが最小'))),
          h('div', { class: 'grid2' },
            v ? [
              h('span', null, '解像度'), sel('resH', [[0, `元のまま（${srcSize.w}×${srcSize.h}）`], [1080, '1080p'], [720, '720p'], [540, '540p'], [360, '360p']]),
              h('span', null, 'フレームレート'), sel('fps', [[0, '元のまま'], [10, '10 fps'], [5, '5 fps'], [2, '2 fps'], [1, '1 fps']]),
              h('span', null, '映像の画質'), h('span', null, num('vkbps', 50, 20000, 50), ' kbps（空欄で 600）')] : null,
            h('span', null, '音声の画質'), sel('akbps', [[48, '48 kbps（小）'], [64, '64 kbps'], [96, '96 kbps'], [128, '128 kbps']]),
            // 音が 1 本だけの録画では分かりきっているので、消しているときだけ出す
            audio.length > 1 || !used.length ? [h('span', null, '入れる音'), h('span', null, used.map((r) => r.label).join('・') || 'なし（「音声」タブで設定）')] : null),
          P.rows.some((r) => r.id === 'sys' || r.id === 'mic') ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: eo.separate, onChange: (e) => { eo.separate = e.target.checked; saveCfg(); } }), h('span', null, '相手の声・自分の声を別ファイルでも書き出す')) : null,
          h('div', { class: 'export-sum' },
            h('div', null, h('b', null, fmtDur(total)), h('span', null, '長さ')),
            h('div', null, h('b', null, String(list.length)), h('span', null, 'ファイル')),
            h('div', null, h('b', null, '約 ' + fmtMB(est)), h('span', null, '合計サイズ（目安）'))),
          h('div', { class: 'kv' }, h('span', null, '保存先'),
            store.dir ? h('span', { class: 'v' }, icon('folder', 16), placeName(dirOf(entry) || editDirName(name.base))) : h('span', { class: 'v' }, 'ダウンロード'),
            canPickFolder() && !store.dir ? h('button', { class: 'btn sm', onClick: async () => { await chooseDir(); draw(); } }, 'フォルダを選ぶ') : null),
          driveConfigured() ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: eo.toDrive, onChange: (e) => { eo.toDrive = e.target.checked; saveCfg(); } }), h('span', null, '書き出したら Google ドライブにも保存する')) : null,
          h('p', { class: 'hint' }, '元の録画はそのまま残ります。書き出したファイル名：', h('code', null, name.base + '_p01.' + (eo.kind === 'video' && P.hasVideo ? 'mp4' : 'm4a'))));
      };
      draw();
      modal({ title: '書き出し', wide: true, body, actions: [{ label: 'キャンセル' }, { label: '書き出す', kind: 'primary', icon: 'export', onClick: () => runExport() }] });
    }
    async function runExport() {
      const eo = cfg.exportOpts;
      const rows = P.rows.filter((r) => r.audio && !P.edits.muted[r.id]).map((r) => ({ id: r.id, gain: P.edits.gains[r.id] ?? 1 }));
      const existing = new Set([...LIB.keys()]);
      const { base: baseName, title: outTitle } = exportBaseName(P, existing);
      const ctrl = new AbortController();
      const bar = h('div', { class: 'pbar lg' }, h('i')), text = h('p', null, '準備中…'), pctT = h('b', { class: 'big-pct' }, '0%');
      const m = modal({ title: '書き出し中', body: h('div', { class: 'exporting' }, pctT, bar, text, h('p', { class: 'hint' }, 'この画面を開いたままにしてください。PC の性能や長さによっては数分かかります。')),
        locked: true,
        actions: [{ label: '中止', kind: 'danger', onClick: () => { ctrl.abort(); return true; } }] });
      const t0 = performance.now();
      let sub = '';
      try {
        const useDir = store.dir && (await store.dir.queryPermission({ mode: 'readwrite' })) === 'granted';
        if (useDir) sub = await makeSubDir(dirOf(entry) || editDirName(baseName)); // 元の録画と同じフォルダに入れる
        const res = await exportProject(P, {
          kind: eo.kind, resH: eo.resH, fps: eo.fps, vkbps: eo.vkbps || 600, akbps: eo.akbps, rows, baseName, dir: useDir ? await subDir(sub) : null, separate: eo.separate,
        }, (p, t) => {
          bar.firstChild.style.width = Math.round(p * 100) + '%'; pctT.textContent = Math.round(p * 100) + '%';
          const el = (performance.now() - t0) / 1000, rem = p > 0.03 ? el / p - el : null;
          text.textContent = t + (rem != null ? `　残り 約 ${fmtDur(rem)}` : '');
        }, ctrl.signal);
        m.close();
        const files = res.map((r) => ({ name: r.name, dir: sub, kind: r.kind, part: r.part, size: r.size, mime: r.mime, blob: r.blob }));
        const e2 = await addEntryFromFiles(baseName, files, { fromDir: !!useDir, title: outTitle, when: entry.when, durSec: res.filter((r) => r.kind === 'main').reduce((s, r) => s + r.durSec, 0) });
        if (!useDir) for (const r of res) downloadBlob(r.blob, r.name);
        showDone(e2, res);
        if (eo.toDrive && driveConfigured()) uploadEntry(e2, new Set(['main', ...(eo.separate ? ['sys', 'mic'] : [])])).then(() => toast('ドライブに保存しました', 'ok')).catch((err) => toast(err.message, 'error', 8000));
      } catch (err) {
        m.close();
        removeIfEmpty(sub);
        if (err.name === 'AbortError') toast('書き出しを中止しました');
        else { toast('書き出しに失敗しました：' + err.message, 'error', 10000); console.error(err); }
      }
    }
    function showDone(e2, res) {
      modal({
        title: '書き出しが終わりました',
        body: h('div', null,
          h('ul', { class: 'files' }, res.map((r) => h('li', null, icon(r.kind === 'main' ? 'film' : 'wave', 16), r.name, h('span', { class: 'hint' }, ` ${fmtMB(r.size)}・${fmtDur(r.durSec)}`)))),
          h('p', { class: 'hint' }, e2.fromDir ? `「${placeName(dirOf(e2))}」に保存しました。` : 'ダウンロードしました。')),
        actions: [
          { label: 'ファイルを開く', icon: 'play', onClick: () => openFiles(e2) },
          hasFolder(e2) ? { label: 'フォルダを開く', icon: 'folder', onClick: () => openFolder() } : null,
          { label: 'ライブラリで見る', onClick: () => { location.hash = '#/library'; } },
          cfg.exportOpts.toDrive || !driveConfigured() ? { label: '閉じる', kind: 'primary' } : { label: 'ドライブに保存', kind: 'primary', icon: 'drive', onClick: () => openDriveDialog(e2) },
        ].filter(Boolean),
      });
    }
  }

  return () => {
    alive = false; abort.abort(); offKeys?.(); offP?.(); offFs?.();
    player?.destroy(); tl?.destroy(); if (P) closeProject(P);
  };
}

/** 編集する録画を選ぶ画面 */
function mountPicker(root, missing) {
  const items = sortedEntries();
  const grid = h('div', { class: 'pick-grid' }, items.map((e) => {
    const th = h('div', { class: 'thumb' });
    ensureThumb(e).then((u) => { if (u) th.style.backgroundImage = `url("${u}")`; else fill(th, icon('wave', 28)); });
    return h('a', { class: 'pick', href: '#/edit/' + encodeURIComponent(e.base) }, th, h('b', null, e.title), h('span', { class: 'hint' }, `${fmtDur(e.durSec)} ・ ${fmtMB(totalSize(e))}`));
  }));
  root.append(h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', null, '編集')),
    missing ? h('p', { class: 'alert yellow' }, '開こうとした録画が見つかりませんでした（フォルダの許可が切れているかもしれません）。') : null,
    items.length ? h('p', { class: 'hint' }, '編集する録画を選んでください。') : h('div', { class: 'empty' }, icon('edit', 40), h('p', null, '編集できる録画がまだありません'),
      store.dir ? h('button', { class: 'btn', onClick: () => scanFolder({ interactive: true }).then(() => location.reload()) }, 'フォルダを読み込む') : h('a', { class: 'btn primary', href: '#/record' }, '録画を始める')),
    grid));
  return () => {};
}
