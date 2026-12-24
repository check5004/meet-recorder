// 録画画面：準備（何を録る・音声・保存）→ 録画中 → 完了シート
import { h, icon, $, toast, modal, confirmDialog, fmtClock, fmtMB, clamp, fill } from '../util.js';
import { cfg, saveCfg, PRESETS, applyPreset, isAudioOnly, estimateMBPerHour } from '../settings.js';
import {
  R, S, pickDisplay, pickSystemAudio, connectMic, listMics, startRecording, stopRecording, togglePause,
  sourceInfo, surfaceName, setGains, segBytes, outputSize, setRecTitle, setRecordingCrop,
} from '../recorder.js';
import { store, chooseDir, canPickFolder, onStore, placeName } from '../storage.js';
import { autoTitle, baseFor } from '../naming.js';
import { titleBox } from './titlebox.js';

const MODES = [
  { id: 'tab', surface: 'browser', icon: 'tab', label: '会議のタブ', desc: '相手の声だけをきれいに録れる', badge: 'おすすめ' },
  { id: 'window', surface: 'window', icon: 'window', label: 'アプリのウィンドウ', desc: '会議アプリや別ウィンドウ' },
  { id: 'monitor', surface: 'monitor', icon: 'monitor', label: '画面全体', desc: 'ディスプレイ 1 枚ぶん' },
  { id: 'region', surface: 'monitor', icon: 'crop', label: '画面の一部', desc: '範囲を指定して録る' },
];
let mode = localStorage.getItem('meetRecorder.mode') || 'tab';
let meetingName = '';
const preview = h('video', { class: 'src-preview', muted: true, playsInline: true, autoplay: true });
let mini = null;
// 会議名の入力欄は準備画面と録画中で同じものを使い回す（描き直しても入力中の文字・フォーカス・候補が消えないように）
let nameBox = null, nameFor = undefined, onName = null;
function getNameBox() {
  if (!nameBox) nameBox = titleBox({
    value: meetingName,
    getAuto: () => { const a = autoTitle(sourceInfo()); return a !== (cfg.prefix || '会議') ? a : null; },
    onInput: (v) => { if (S.rec) setRecTitle(v); else meetingName = v; onName?.(); },
  });
  // 録画の開始／終了で中身を切り替える
  const want = S.rec || null;
  if (nameFor !== want) { nameFor = want; nameBox.setValue(want ? want.title : meetingName); }
  return nameBox;
}

const pct = (db) => clamp((db + 60) / 60 * 100, 0, 100);
const dbText = (db) => isFinite(db) ? `${db.toFixed(0)} dB` : '—';

export function mountRecord(root) {
  const refs = {};
  const render = () => {
    refs.meters = [];
    const nb = getNameBox(), st = nb.saveState();
    fill(root, S.rec ? renderRecording(refs, nb) : renderSetup(refs, render, nb));
    nb.restoreState(st);
    syncPreview();
  };
  const onTick = () => updateLive(refs);
  R.addEventListener('change', render);
  R.addEventListener('tick', onTick);
  R.addEventListener('devices', render);
  const offStore = onStore(render);
  render();
  // マイクは自動で接続する（初回だけブラウザの許可が出ます）。拒否されたら何度も聞かない
  if (cfg.useMic && S.micTrack?.readyState !== 'live' && !S.micAutoTried) { S.micAutoTried = true; connectMic(); }
  return () => { nameBox?.close(); onName = null; R.removeEventListener('change', render); R.removeEventListener('tick', onTick); R.removeEventListener('devices', render); offStore(); };
}
function syncPreview() {
  if (preview.srcObject !== S.display) { preview.srcObject = S.display; preview.play().catch(() => {}); }
}

// ============ 準備 ============
function renderSetup(refs, rerender, nb) {
  const info = sourceInfo();
  const audioOnly = isAudioOnly();
  // 会議名が空なら、録っているタブ／ウィンドウの名前から自動で付ける
  const auto = autoTitle(info);
  const namePreview = h('div', { class: 'name-preview' });
  const updName = () => fill(namePreview, '保存名：', h('code', null, `${baseFor(new Date(), meetingName.trim() || auto)}_p01.${audioOnly ? 'm4a' : 'mp4'}`),
    meetingName.trim() ? null : h('span', { class: 'hint' }, info?.live && auto !== (cfg.prefix || '会議') ? '（空欄なので、録っている画面の名前を使います）' : '（会議名を入れると分かりやすくなります）'));
  nb.setPlaceholder(`会議名（空欄なら「${auto}」）`);
  const name = nb.el;
  onName = updName;
  updName();

  // --- 1. 何を録る ---
  const tiles = h('div', { class: 'tiles' }, MODES.map((m) => h('button', {
    class: 'tile' + (mode === m.id ? ' on' : ''),
    onClick: async () => {
      mode = m.id; localStorage.setItem('meetRecorder.mode', mode);
      const ok = await pickDisplay(m.surface);
      if (ok && m.id === 'region') openCropEditor(); else S.cropOn = false;
      if (!ok) rerender();
    },
  }, icon(m.icon, 26), h('span', { class: 't-label' }, m.label, m.badge ? h('span', { class: 't-badge' }, m.badge) : null), h('span', { class: 't-desc' }, m.desc))));
  let srcBox;
  if (info?.live) {
    srcBox = h('div', { class: 'src-box' },
      h('div', { class: 'src-prev' }, preview, S.cropOn && S.crop ? cropOverlay() : null),
      h('div', { class: 'src-meta' },
        h('div', { class: 'src-name' }, icon('check', 16), `${surfaceName(info.surface)}：${info.label || ''}`),
        h('div', { class: 'hint' }, `${info.width}×${info.height}` + (S.cropOn && S.crop ? `　範囲 ${Math.round(S.crop.w * info.width)}×${Math.round(S.crop.h * info.height)}` : '')),
        h('div', { class: 'row' },
          h('button', { class: 'btn sm', onClick: () => pickDisplay(MODES.find((x) => x.id === mode)?.surface) }, '選び直す'),
          h('button', { class: 'btn sm', onClick: () => openCropEditor() }, icon('crop', 14), S.cropOn ? '範囲を変える' : '範囲を指定'),
          S.cropOn ? h('button', { class: 'btn sm ghost', onClick: () => { S.cropOn = false; S.crop = null; rerender(); } }, '範囲を解除') : null)));
  } else {
    srcBox = h('div', { class: 'src-empty' }, info ? '取り込みが終わりました。もう一度選んでください。' : '上のどれかを押すと、ブラウザの選択画面が開きます。選ばずに下の「録画開始」を押しても選べます。');
  }
  const card1 = card('1', '何を録る？', [tiles, srcBox, mode === 'tab' ? tipTab() : null], audioOnly ? '「音声のみ」でも、相手の声を取るために選んでください' : null);

  // --- 2. 音声 ---
  const sysOk = S.sysTrack?.readyState === 'live';
  const micOk = S.micTrack?.readyState === 'live';
  const micSel = h('select', { class: 'input', onChange: (e) => { cfg.micId = e.target.value; saveCfg(); connectMic(); } },
    h('option', { value: '' }, '既定のマイク'));
  listMics().then((ms) => { for (const d of ms) micSel.append(h('option', { value: d.deviceId }, d.label || 'マイク')); micSel.value = ms.some((d) => d.deviceId === cfg.micId) ? cfg.micId : ''; });
  const sysRow = audioRow(refs, 'sys', '相手の声', '内部音声', cfg.useSys, sysOk,
    sysOk ? ({ holder: 'システム全体の音', kept: '前に選んだタブ／画面の音' }[S.sysFrom] || '選んだタブ／画面の音') : '未取得',
    sysOk ? null : h('div', { class: 'fix' },
      h('span', null, info?.surface === 'browser' ? 'タブを選ぶとき「タブの音声も共有」を ON にしてください。' : 'ウィンドウ／画面では「システム音声を共有」を ON にします。'),
      h('button', { class: 'btn sm', onClick: async () => { const r = await pickSystemAudio(); if (r === 'noaudio') toast('音声が付いていませんでした。「画面全体」を選び、「システム音声を共有」を ON にしてください', 'error', 8000); } }, '相手の声だけ取り直す')),
    (v) => { cfg.useSys = v; saveCfg(); rerender(); }, 'sysGain');
  const micRow = audioRow(refs, 'mic', '自分の声', 'マイク', cfg.useMic, micOk, micOk ? (S.micTrack.label || '接続中') : '未接続',
    h('div', { class: 'fix' }, micOk ? null : h('div', { class: 'mic-alert' },
        icon('warn', 18),
        h('span', null, S.micError === 'NotAllowedError'
          ? 'マイクが許可されていません。アドレスバー左のアイコン（サイト情報）→「マイク」を「許可」にしてから押してください。'
          : S.micError === 'NotFoundError' ? 'マイクが見つかりません。つないでから押してください。'
          : 'このままだと自分の声が録音されません。'),
        h('button', { class: 'btn primary', onClick: connectMic }, icon('mic', 16), 'マイクに接続')),
      micSel),
    (v) => { cfg.useMic = v; saveCfg(); if (v && !S.micTrack) connectMic(); rerender(); }, 'micGain');
  const sep = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: cfg.separate, onChange: (e) => { cfg.separate = e.target.checked; saveCfg(); rerender(); } }),
    h('span', null, '相手の声・自分の声を', h('b', null, '別ファイルでも'), '残す',
      h('small', { class: 'hint' }, `${audioOnly ? '録音' : '動画'}には両方の声が入ります。編集で音量を別々に変えたいときは ON に`)));
  const card2 = card('2', '音声', [sysRow, micRow, sep], '会議側でミュートしていても、自分の声は録音されます。');

  // --- 3. 保存 ---
  const presets = h('div', { class: 'seg presets' }, Object.entries(PRESETS).map(([k, p]) =>
    h('button', { class: 'seg-btn' + (cfg.preset === k ? ' on' : ''), title: p.desc, onClick: () => { applyPreset(k); rerender(); } }, h('b', null, p.label), h('small', null, p.desc))));
  const est = estimateMBPerHour();
  const split = h('input', { type: 'number', class: 'input num', min: 0, max: 600, value: cfg.splitMin, onChange: (e) => { cfg.splitMin = Math.max(0, Number(e.target.value) || 0); saveCfg(); } });
  const dirRow = h('div', { class: 'kv' }, h('span', null, '保存先'),
    store.dir ? h('span', { class: 'v' }, icon('folder', 16), store.dir.name || '選んだフォルダ')
      : store.candidate ? h('span', { class: 'v' }, icon('folder', 16), `${store.candidate.name}（録画開始のときに許可を確認します）`)
      : h('span', { class: 'v warn' }, canPickFolder() ? '未選択（録画後に保存先を選べます）' : 'ダウンロード保存'),
    canPickFolder() ? h('button', { class: 'btn sm', onClick: () => chooseDir({ forceNew: !!store.dir }) }, store.dir ? '変更' : store.candidate ? '前回のフォルダを使う' : 'フォルダを選ぶ') : null);
  const card3 = card('3', '画質と保存', [presets,
    h('div', { class: 'kv' }, h('span', null, '分割'), h('span', { class: 'v' }, split, ' 分ごとに別ファイル（0 で分割しない）')),
    dirRow,
    h('div', { class: 'est' }, `目安：1 時間で約 ${Math.round(est.main)} MB` + (cfg.separate ? `（別ファイル込み 約 ${Math.round(est.total)} MB）` : '') + '。画面があまり動かなければもっと小さくなります。'),
  ], store.dir || store.candidate ? '録画ごとのフォルダ（日時_会議名）に分けて、録画中も少しずつ保存します。' : 'フォルダを選ぶと、録画中も少しずつ保存されるので安心です。');

  // --- 準備チェックと録画ボタン ---
  // 録画開始はいつでも押せる。まだ録るものを選んでいなければ、押したときにブラウザの選択画面を出す
  const checksNow = () => {
    const inf = sourceInfo(), sOk = S.sysTrack?.readyState === 'live', mOk = S.micTrack?.readyState === 'live';
    const cs = [];
    if (!audioOnly) cs.push([inf?.live ? true : null, inf?.live ? '映像 OK' : '録る画面は「録画開始」で選べます']);
    if (cfg.useSys) cs.push(sOk ? [true, '相手の声 OK'] : !inf?.live ? [null, '相手の声は選ぶときに「音声も共有」を ON'] : [false, '相手の声が取れていません']);
    if (cfg.useMic) cs.push([mOk, mOk ? '自分の声 OK' : 'マイクが未接続']);
    cs.push([!!store.dir || !!store.candidate || !canPickFolder() ? true : null, store.dir || store.candidate ? '保存先 OK' : '保存先は未選択（録画後に選べます）']);
    return cs;
  };
  const checks = checksNow();
  const ready = audioOnly || info?.live;
  const allOk = checks.every((c) => c[0] !== false && c[0] !== undefined);
  const recBtn = h('button', { class: 'rec-btn', disabled: S.starting, onClick: async () => {
    if (S.starting) return;
    S.starting = true; recBtn.disabled = true;
    try { await startFlow(); } finally { S.starting = false; if (!S.rec) rerender(); }
  } }, h('span', { class: 'rb-dot' }), h('span', null, ready ? '録画開始' : '画面を選んで録画開始'));
  const startFlow = async () => {
    // 前回の保存先フォルダの許可は、クリックした直後に取る（選択画面のあとだとブラウザが許可を出せない）
    if (!store.dir && store.candidate) await chooseDir({ candidateOnly: true });
    const needPick = audioOnly ? (cfg.useSys && S.sysTrack?.readyState !== 'live' && !sourceInfo()?.live) : !sourceInfo()?.live;
    if (needPick) {
      const m = MODES.find((x) => x.id === mode) || MODES[0];
      if (!(await pickDisplay(m.surface))) return;
      // 「画面の一部」は範囲を決めてから始める（閉じたら録画しない）
      if (m.id === 'region' && !audioOnly && !(await new Promise((res) => openCropEditor(res)))) return;
    }
    const missing = checksNow().filter((c) => c[0] === false || c[0] === undefined).map((c) => c[1]);
    if (missing.length && !(await confirmDialog('このまま録画しますか？', missing.join('\n'), '録画を始める'))) return;
    const ok = await startRecording({ title: meetingName.trim() || autoTitle(sourceInfo()) });
    if (!ok) toast('録画を始められませんでした。ログを確認してください', 'error');
  };
  const bar = h('div', { class: 'rec-bar' },
    h('div', { class: 'checks' }, checks.map(([ok, t]) => h('span', { class: 'chk ' + (ok ? 'ok' : ok === null ? 'mid' : 'ng') }, icon(ok ? 'check' : 'warn', 14), t))),
    recBtn,
    h('div', { class: 'hint' }, ready ? (allOk ? '準備ができました' : '注意があります（このままでも録画できます）')
      : `押すと「${(MODES.find((x) => x.id === mode) || MODES[0]).label}」の選択画面が開き、${mode === 'region' ? '範囲を決める' : '選ぶ'}とすぐ録画が始まります`));

  return h('div', { class: 'page record' },
    h('header', { class: 'page-head' }, h('h1', null, '新しい録画'), h('div', { class: 'name-box' }, name, namePreview)),
    h('div', { class: 'setup-grid' }, card1, card2, card3),
    bar);
}
function card(no, title, body, foot) {
  return h('section', { class: 'card step' }, h('h2', null, h('span', { class: 'no' }, no), title), h('div', { class: 'card-body' }, body), foot ? h('p', { class: 'hint foot' }, foot) : null);
}
function tipTab() {
  return h('details', { class: 'tip' }, h('summary', null, '会議のタブの選び方'),
    h('ol', null,
      h('li', null, '会議を Chrome / Edge で開いておく（このアプリとは別のウィンドウだと楽です）'),
      h('li', null, '「会議のタブ」を押す → 一覧から会議のタブを選ぶ'),
      h('li', null, h('b', null, '「タブの音声も共有する」を ON'), ' にして「共有」')),
    h('p', { class: 'hint' }, 'このアプリの画面は録画に映りません。自分が画面共有しても、会議の画面に映っていればそのまま録れます。'));
}
function audioRow(refs, kind, label, sub, enabled, ok, status, extra, onToggle, gainKey) {
  const bar = h('i'); const db = h('span', { class: 'db' }, '—');
  refs.meters.push({ kind, bar, db });
  const gain = h('input', { type: 'range', min: 0, max: 2, step: 0.05, value: cfg[gainKey], title: '動画に入れる音量',
    onInput: (e) => { cfg[gainKey] = Number(e.target.value); setGains(); gv.textContent = Math.round(cfg[gainKey] * 100) + '%'; }, onChange: saveCfg });
  const gv = h('span', { class: 'gv' }, Math.round(cfg[gainKey] * 100) + '%');
  return h('div', { class: 'arow' + (enabled ? '' : ' off') },
    h('div', { class: 'a-head' },
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: enabled, onChange: (e) => onToggle(e.target.checked) }), h('i')),
      icon(kind === 'sys' ? 'speaker' : 'mic', 18),
      h('span', { class: 'a-label' }, label, h('small', null, sub)),
      enabled ? h('span', { class: 'chip ' + (ok ? 'ok' : 'ng') }, status) : h('span', { class: 'chip' }, '録らない')),
    enabled ? h('div', { class: 'meter' }, h('div', { class: 'bar' }, bar), db) : null,
    enabled ? h('div', { class: 'gain' }, h('span', { class: 'hint' }, '動画の音量'), gain, gv) : null,
    enabled ? extra : null);
}
function cropOverlay() {
  const c = S.crop;
  return h('div', { class: 'crop-ov', style: { left: c.x * 100 + '%', top: c.y * 100 + '%', width: c.w * 100 + '%', height: c.h * 100 + '%' } });
}

/** 範囲の指定（大きなプレビューの上をドラッグ） */
function openCropEditor(onDone) {
  if (!S.videoTrack) { onDone?.(false); return; }
  let decided = false;
  const v = h('video', { muted: true, playsInline: true, autoplay: true }); v.srcObject = S.display;
  const box = h('div', { class: 'crop-box' });
  const wrap = h('div', { class: 'crop-wrap' }, v, box);
  let crop = S.crop ? { ...S.crop } : null, drag = null;
  const info = h('div', { class: 'hint' });
  const content = () => {
    const r = wrap.getBoundingClientRect(), vw = v.videoWidth || 16, vh = v.videoHeight || 9;
    const s = Math.min(r.width / vw, r.height / vh), w = vw * s, hh = vh * s;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - hh) / 2, width: w, height: hh, ox: (r.width - w) / 2, oy: (r.height - hh) / 2 };
  };
  const draw = () => {
    if (!crop) { box.style.display = 'none'; info.textContent = '映像の上をドラッグして、録りたい範囲を囲んでください'; return; }
    const c = content();
    Object.assign(box.style, { display: 'block', left: c.ox + crop.x * c.width + 'px', top: c.oy + crop.y * c.height + 'px', width: crop.w * c.width + 'px', height: crop.h * c.height + 'px' });
    info.textContent = `範囲：${Math.round(crop.w * v.videoWidth)}×${Math.round(crop.h * v.videoHeight)} px（ディスプレイの拡大率に関係なく実際の画素で切り抜きます）`;
  };
  const pt = (e) => { const c = content(); return { x: clamp((e.clientX - c.left) / c.width, 0, 1), y: clamp((e.clientY - c.top) / c.height, 0, 1) }; };
  wrap.addEventListener('pointerdown', (e) => { wrap.setPointerCapture(e.pointerId); drag = pt(e); });
  wrap.addEventListener('pointermove', (e) => { if (!drag) return; const p = pt(e); crop = { x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) }; draw(); });
  wrap.addEventListener('pointerup', () => { drag = null; if (crop && (crop.w < 0.02 || crop.h < 0.02)) crop = null; draw(); });
  v.addEventListener('loadedmetadata', draw);
  modal({
    title: '録る範囲を指定', wide: true,
    body: h('div', null, wrap, info),
    actions: [
      { label: '範囲なし（全体）', onClick: () => { decided = true; S.cropOn = false; S.crop = null; setRecordingCrop(); R.dispatchEvent(new Event('change')); } },
      { label: 'この範囲で決定', kind: 'primary', onClick: () => { if (!crop) { toast('範囲をドラッグしてください', 'error'); return true; } decided = true; S.crop = crop; S.cropOn = true; setRecordingCrop(); R.dispatchEvent(new Event('change')); } },
    ],
    onClose: () => { v.srcObject = null; onDone?.(decided); },
  });
  setTimeout(draw, 100);
}

// ============ 録画中 ============
function renderRecording(refs, nb) {
  const rec = S.rec;
  // 会議名：録画中でも変えられる。ファイルは止めたときに新しい名前へ付け替える
  nb.setPlaceholder(`会議名（空欄なら「${rec.title0}」）`);
  const namePreview = h('div', { class: 'name-preview' });
  const ext = rec.audioOnly ? 'm4a' : 'mp4';
  const updName = () => {
    const nb2 = rec.title === rec.title0 ? rec.base : baseFor(rec.startedDate, rec.title);
    fill(namePreview, '保存名：', h('code', null, `${nb2}_p01.${ext}`),
      nb2 !== rec.base ? h('span', { class: 'hint' }, rec.useDir ? '（停止したときにこの名前に付け替えます）' : '（保存するときにこの名前になります）') : null);
  };
  onName = updName;
  updName();
  const nameRow = h('div', { class: 'rec-name' }, h('div', { class: 'name-box' },
    h('div', { class: 'rec-name-label' }, icon('edit', 14), '会議名（録画中でも変えられます）'), nb.el, namePreview));
  const paused = rec.state !== 'recording';
  refs.clock = h('div', { class: 'big-clock' }, fmtClock(rec.recMs));
  refs.sub = h('div', { class: 'rec-sub' });
  refs.warn = h('div', { class: 'warn-list' });
  refs.state = h('div', { class: 'rec-state ' + (paused ? 'paused' : 'live') }, h('span', { class: 'dot' }), rec.state === 'idle' ? '自動一時停止（無音）' : paused ? '一時停止中' : '録画中');
  const meter = (kind, label, ic) => {
    const bar = h('i'), db = h('span', { class: 'db' }, '—');
    refs.meters.push({ kind, bar, db });
    return h('div', { class: 'big-meter ' + kind }, h('div', { class: 'bm-head' }, icon(ic, 20), label), h('div', { class: 'bar lg' }, bar), db);
  };
  return h('div', { class: 'page recording' },
    h('div', { class: 'rec-hero' },
      nameRow,
      refs.state, refs.clock, refs.sub,
      h('div', { class: 'rec-actions' },
        h('button', { class: 'btn xl', onClick: togglePause }, icon(rec.state === 'manual' ? 'play' : 'pause', 20), rec.state === 'manual' ? '再開' : '一時停止'),
        h('button', { class: 'btn xl danger', disabled: rec.stopping, onClick: () => stopRecording('停止ボタン') }, icon('stop', 20), rec.stopping ? '保存中…' : '停止して保存'),
        h('button', { class: 'btn xl ghost', onClick: openMini, title: '常に手前に出る小窓で、音量と警告を確認できます' }, icon('pip', 20), '小窓モニター'))),
    refs.warn,
    h('div', { class: 'rec-grid' },
      h('section', { class: 'card' }, h('h2', null, '音声'),
        cfg.useSys ? meter('sys', '相手の声', 'speaker') : h('p', { class: 'hint' }, '相手の声は録っていません'),
        cfg.useMic ? meter('mic', '自分の声', 'mic') : h('p', { class: 'hint' }, '自分の声は録っていません')),
      h('section', { class: 'card' }, h('h2', null, '録っているもの'),
        rec.audioOnly ? h('p', null, '音声のみ') : h('div', { class: 'src-prev sm' }, preview, S.cropOn && S.crop ? cropOverlay() : null),
        rec.audioOnly ? null : sourceSwitcher(rec),
        h('p', { class: 'hint' }, rec.audioOnly ? '' : `${rec.outW}×${rec.outH}・${cfg.fps}fps`),
        h('p', { class: 'hint' }, `保存先：${rec.useDir ? placeName(rec.sub) + '（少しずつ書き込み中）' : '停止後にダウンロード'}`))),
    h('p', { class: 'hint center' }, 'このアプリを閉じると録画は止まります。最小化や別のタブに切り替えるのは大丈夫です。'));
}

/** 録画中に、録る画面・ウィンドウ・タブを切り替える（録画は止めずに同じファイルへ続けて書く） */
function sourceSwitcher(rec) {
  const info = sourceInfo();
  const pick = async (m) => {
    mode = m.id; localStorage.setItem('meetRecorder.mode', mode);
    const ok = await pickDisplay(m.surface);
    if (ok && m.id === 'region') openCropEditor();
  };
  const sysNote = cfg.useSys && S.sysFrom === 'kept' && S.sysTrack?.readyState === 'live'
    ? h('p', { class: 'hint ok' }, icon('speaker', 14), '相手の声は、前に選んだタブ／画面から取り続けています')
    : null;
  return h('div', { class: 'src-switch' },
    info ? h('div', { class: 'src-name' + (info.live ? '' : ' ng') }, icon(info.live ? 'check' : 'warn', 16), `${surfaceName(info.surface)}：${info.label || ''}`) : null,
    h('div', { class: 'sw-label' }, '録画したまま切り替え'),
    h('div', { class: 'sw-btns' }, MODES.map((m) => h('button', { class: 'btn sm', title: m.desc, onClick: () => pick(m) }, icon(m.icon, 14), m.id === 'tab' ? 'タブ' : m.id === 'window' ? 'ウィンドウ' : m.label)),
      S.cropOn ? h('button', { class: 'btn sm ghost', onClick: () => openCropEditor() }, '範囲を変える') : null),
    sysNote,
    h('p', { class: 'hint' }, `切り替えても同じファイルに続けて録画します。${rec.switches ? `（${rec.switches} 回切り替え済み）` : ''}`
      + (info?.surface === 'browser' ? 'タブは Chrome 上部の「このタブを代わりに共有」でも切り替えられます。' : '')));
}

function updateLive(refs) {
  for (const m of refs.meters || []) {
    const v = S.lvl[m.kind];
    m.bar.style.setProperty('--v', pct(v) + '%');
    m.db.textContent = dbText(v);
  }
  const rec = S.rec;
  if (rec && refs.clock) {
    refs.clock.textContent = fmtClock(rec.recMs);
    refs.sub.textContent = `ファイル ${rec.segNo} 番目・${fmtMB(segBytes())}` + (cfg.splitMin > 0 ? `（${cfg.splitMin} 分で次のファイルへ）` : '') + `　開始から ${fmtClock(performance.now() - rec.startedAt)}`;
    const html = S.warnings.map(([lv, , msg]) => `<div class="alert ${lv}">⚠ ${msg}</div>`).join('');
    if (refs.warn.dataset.h !== html) { refs.warn.innerHTML = html; refs.warn.dataset.h = html; }
  }
  updateMini();
}

// ============ 小窓モニター（Document Picture-in-Picture） ============
async function openMini() {
  if (!('documentPictureInPicture' in window)) { toast('このブラウザは小窓モニターに対応していません', 'error'); return; }
  if (mini) { mini.focus(); return; }
  try {
    const w = await documentPictureInPicture.requestWindow({ width: 300, height: 160 });
    w.document.title = '会議レコーダー';
    w.document.body.innerHTML = `<style>body{margin:0;padding:10px 12px;font:13px "Segoe UI","Yu Gothic UI",sans-serif;background:#0f1115;color:#e8ebf0}
      .b{height:8px;background:#2a303b;border-radius:4px;overflow:hidden;margin:3px 0 7px}.b i{display:block;height:100%;width:0;background:#22c55e;transition:width .15s}
      #w{color:#fca5a5;font-weight:600;font-size:12px;line-height:1.4;white-space:pre-wrap}#s{font-weight:700}#c{font-variant-numeric:tabular-nums;float:right}</style>
      <div><span id="s">待機中</span><span id="c"></span></div><div>相手の声</div><div class="b"><i id="sb"></i></div><div>自分の声</div><div class="b"><i id="mb"></i></div><div id="w"></div>`;
    mini = w;
    w.addEventListener('pagehide', () => { mini = null; });
  } catch (e) { toast('小窓を開けませんでした: ' + e.message, 'error'); }
}
function updateMini() {
  if (!mini) return;
  const d = mini.document, rec = S.rec;
  d.getElementById('s').textContent = rec ? (rec.state === 'recording' ? '● 録画中' : '一時停止') : '待機中';
  d.getElementById('c').textContent = rec ? fmtClock(rec.recMs) : '';
  d.getElementById('sb').style.width = pct(S.lvl.sys) + '%';
  d.getElementById('mb').style.width = pct(S.lvl.mic) + '%';
  d.getElementById('w').textContent = S.warnings.map((w) => '⚠ ' + w[2]).join('\n');
  const red = S.warnings.some((w) => w[0] === 'red');
  d.body.style.background = red && Math.floor(performance.now() / 800) % 2 === 0 ? '#7f1d1d' : '#0f1115';
}
