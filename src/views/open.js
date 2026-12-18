// 録画を開く：アプリ内で再生（ファイルを開く）／保存先フォルダを開く
// ブラウザからはエクスプローラーや既定のプレーヤーを直接起動できないため、
// ・ファイル … アプリ内のプレーヤーで再生（新しいタブでも開ける）
// ・フォルダ … Windows のファイル選択画面を保存先フォルダで開く（右クリック→開く・アドレス欄のコピーができる）
import { h, icon, modal, toast, fmtMB, fill } from '../util.js';
import { LIB, KIND_LABEL, fileBlob, outName } from '../library.js';
import { store } from '../storage.js';

const ORDER = { main: 0, sys: 1, mic: 2 };
export const canOpenFolder = () => 'showOpenFilePicker' in window;
/** この録画のファイルが入っているフォルダを開けるか */
export const hasFolder = (e) => !!(e?.fromDir && store.dir);

function itemsOf(e) {
  const files = e.files.slice().sort((a, b) => a.part - b.part || ORDER[a.kind] - ORDER[b.kind]);
  const multi = new Set(files.map((f) => f.part)).size > 1;
  return files.map((f) => ({
    f,
    name: e.fromDir ? f.name : outName(e, f),
    label: (multi ? `${String(f.part).padStart(2, '0')}  ` : '') + (f.kind === 'main' && f.mime.startsWith('audio') ? '音声（混ぜたもの）' : KIND_LABEL[f.kind]),
    audio: f.mime.startsWith('audio'),
    size: f.size,
    get: () => fileBlob(e, f),
  }));
}

/** 録画のファイルを開く（start: 最初に再生するファイル。省略時は動画の 1 つ目） */
export function openFiles(e, start) {
  const items = itemsOf(e);
  const i = Math.max(0, items.findIndex((x) => x.f === (start || items.find((y) => y.f.kind === 'main')?.f)));
  openPlayer({ title: e.title, items, index: i, folder: hasFolder(e) });
}

/** 汎用プレーヤー（items: { name, label, audio, size, get() }） */
function openPlayer({ title, items, index = 0, folder = false }) {
  let cur = null, url = null, seq = 0;
  const stage = h('div', { class: 'player-stage' });
  const nameEl = h('div', { class: 'player-name' });
  const list = items.length > 1 ? h('div', { class: 'open-list' }) : null;
  const btns = items.map((it) => h('button', { class: 'open-item', title: it.name, onClick: () => show(it) },
    icon(it.audio ? 'wave' : 'film', 15), h('span', { class: 'oi-label' }, it.label), h('span', { class: 'oi-size' }, fmtMB(it.size))));
  if (list) list.append(...btns);
  async function show(it) {
    const my = ++seq; cur = it;
    btns.forEach((b, k) => b.classList.toggle('on', items[k] === it));
    nameEl.textContent = it.name;
    try {
      const blob = await it.get();
      if (my !== seq) return;
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      fill(stage, it.audio
        ? h('div', { class: 'player-audio' }, icon('wave', 40), h('audio', { src: url, controls: true, autoplay: true }))
        : h('video', { src: url, controls: true, autoplay: true, playsInline: true }));
    } catch (err) {
      if (my === seq) fill(stage, h('p', { class: 'alert yellow' }, '開けませんでした：' + err.message + (store.dir ? '' : '（保存先フォルダの許可が切れているかもしれません）')));
    }
  }
  const newTab = async () => {
    if (!cur) return true;
    // 先にタブを開いておく（あとから開くとポップアップとしてブロックされる）
    const w = window.open('', '_blank');
    try {
      const u = URL.createObjectURL(await cur.get());
      if (w) w.location.href = u; else window.open(u, '_blank');
      setTimeout(() => URL.revokeObjectURL(u), 3 * 3600_000);
    } catch (err) { w?.close(); toast('開けませんでした：' + err.message, 'error'); }
    return true;
  };
  const m = modal({
    title,
    wide: true,
    body: h('div', { class: 'player' }, stage, nameEl, list,
      folder ? h('p', { class: 'hint' }, `PC の「${store.dir?.name || '保存先フォルダ'}」フォルダに入っています。`) : null),
    actions: [
      folder && canOpenFolder() ? { label: 'フォルダを開く', icon: 'folder', onClick: () => { m.close(); openFolder(); } } : null,
      { label: '新しいタブで開く', icon: 'external', onClick: newTab },
      { label: '閉じる', kind: 'primary' },
    ].filter(Boolean),
    onClose: () => { seq++; stage.querySelector('video,audio')?.pause(); if (url) URL.revokeObjectURL(url); },
  });
  if (items[index]) show(items[index]);
  return m;
}

/**
 * 保存先フォルダを開く。Windows のファイル選択画面がそのフォルダで開く。
 * そこでファイルを選ぶとアプリ内で再生する（右クリック→「開く」なら普段のプレーヤーで開ける）
 */
export async function openFolder() {
  if (!store.dir) { toast('保存先フォルダがまだ選ばれていません', 'error'); return; }
  if (!canOpenFolder()) { toast(`保存先は「${store.dir.name}」フォルダです（このブラウザではフォルダを開けません）`, 'info', 8000); return; }
  toast(`「${store.dir.name}」フォルダを開きます。ファイルを選ぶとここで再生します`, 'info', 7000);
  let fh;
  try {
    [fh] = await window.showOpenFilePicker({
      startIn: store.dir,
      types: [{ description: '録画（動画・音声）', accept: { 'video/*': ['.mp4', '.webm'], 'audio/*': ['.m4a'] } }],
    });
  } catch (err) {
    if (err.name !== 'AbortError') toast('フォルダを開けませんでした：' + err.message, 'error');
    return;
  }
  // 保存先フォルダの録画なら、その録画として開く（ほかのファイルも切り替えられる）
  const inDir = await store.dir.resolve(fh).catch(() => null);
  const e = inDir?.length === 1 ? [...LIB.values()].find((x) => x.fromDir && x.files.some((f) => f.name === fh.name)) : null;
  if (e) { openFiles(e, e.files.find((f) => f.name === fh.name)); return; }
  const file = await fh.getFile();
  openPlayer({ title: file.name, items: [{ name: file.name, label: file.name, audio: file.type.startsWith('audio') || file.name.endsWith('.m4a'), size: file.size, get: async () => file }] });
}
