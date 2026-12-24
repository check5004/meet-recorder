// 録画を開く：アプリ内で再生（ファイルを開く）／保存先フォルダを開く
// ブラウザからはエクスプローラーや既定のプレーヤーを直接起動できないため、
// ・ファイル … アプリ内のプレーヤーで再生（新しいタブでも開ける）
// ・フォルダ … エクスプローラーで開く（最初の 1 回だけ設定が要る。../explorer.js）
import { h, icon, modal, toast, fmtMB, fill } from '../util.js';
import { KIND_LABEL, fileBlob, outName, markSeen, dirOf } from '../library.js';
import { store, placeName } from '../storage.js';
import { REG_NAME, isWindows, explorerReady, explorerSetup, saveExplorerSetup, guessPath, normalizePath, regText, downloadReg, launchExplorer } from '../explorer.js';

const ORDER = { main: 0, sys: 1, mic: 2 };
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
  markSeen(e);
  const items = itemsOf(e);
  const i = Math.max(0, items.findIndex((x) => x.f === (start || items.find((y) => y.f.kind === 'main')?.f)));
  openPlayer({ title: e.title, items, index: i, folder: hasFolder(e) ? placeName(dirOf(e)) : '' });
}

/** 汎用プレーヤー（items: { name, label, audio, size, get() }、folder: ファイルの置き場所。PC に無ければ ''） */
function openPlayer({ title, items, index = 0, folder = '' }) {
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
      folder ? h('p', { class: 'hint' }, `PC の「${folder}」フォルダに入っています。`) : null),
    actions: [
      folder ? { label: 'フォルダを開く', icon: 'folder', onClick: () => { m.close(); openFolder(); } } : null,
      { label: '新しいタブで開く', icon: 'external', onClick: newTab },
      { label: '閉じる', kind: 'primary' },
    ].filter(Boolean),
    onClose: () => { seq++; stage.querySelector('video,audio')?.pause(); if (url) URL.revokeObjectURL(url); },
  });
  if (items[index]) show(items[index]);
  return m;
}

/**
 * 保存先フォルダをエクスプローラーで開く。
 * 最初の 1 回（またはフォルダを変えたとき）は、エクスプローラーで開けるようにする設定を案内する
 */
export function openFolder() {
  if (!store.dir) { toast('保存先フォルダがまだ選ばれていません', 'error'); return; }
  const name = store.dir.name;
  if (!isWindows()) { toast(`保存先は「${name}」フォルダです`, 'info', 8000); return; }
  if (!explorerReady(name)) { explorerSetupDialog(); return; }
  launchExplorer((ok) => {
    if (!ok) toast('エクスプローラーが開かないときは、設定 →「保存先（PC）」→「エクスプローラーで開く」をやり直してください', 'info', 10000);
  });
}

/** エクスプローラーで開けるようにする設定（最初の 1 回だけ） */
export function explorerSetupDialog() {
  const name = store.dir?.name || '';
  const cur = explorerSetup();
  const input = h('input', { type: 'text', class: 'input wide', value: cur?.path && cur.name === name ? cur.path : guessPath(name), spellcheck: false });
  const msg = h('p', { class: 'hint' });
  const check = () => {
    const r = normalizePath(input.value, name);
    msg.className = 'hint' + (r.error || r.warn ? ' warn' : '');
    msg.textContent = r.error || r.warn || (r.path.startsWith('%USERPROFILE%') ? 'ふつうはこのままで大丈夫です（「ビデオ」フォルダの中の「' + name + '」）。' : '');
    return r;
  };
  input.addEventListener('input', check);
  let downloaded = false;
  modal({
    title: 'エクスプローラーで開けるようにする（最初の 1 回だけ）',
    wide: true,
    body: h('div', { class: 'form explorer-setup' },
      h('p', null, 'ブラウザで動くアプリは、そのままではエクスプローラーを起動できません。この PC に「会議レコーダーから録画フォルダを開いてよい」という設定を 1 回だけ入れると、次からはボタンを押すだけでエクスプローラーが開きます。'),
      h('label', { class: 'field' }, h('span', null, `「${name}」フォルダの場所`), input, msg),
      h('p', { class: 'hint' }, '違う場所に作ったとき（または開いたフォルダが違ったとき）は、エクスプローラーでそのフォルダを開いて上のアドレス欄をクリックし、出てきた文字（C:\\Users\\… など）を貼り付けてください。'),
      h('ol', { class: 'steps' },
        h('li', null, '下の「設定ファイルをダウンロード」を押す'),
        h('li', null, `ダウンロードした「${REG_NAME}」を開き、「はい」→「OK」`),
        h('li', null, '「開いてみる」を押す。ブラウザに「開きますか？」と出たら、「常に許可」にチェックを入れて「開く」')),
      h('p', { class: 'hint' }, '設定は自分の Windows アカウントの中だけ（管理者権限は不要）。開くフォルダはこの設定ファイルに書いた 1 か所だけです。')),
    actions: [
      { label: 'キャンセル' },
      { label: '設定ファイルをダウンロード', icon: 'download', onClick: () => {
        const r = check(); if (r.error) { input.focus(); return true; }
        downloadReg(regText(r.path));
        saveExplorerSetup(r.path, name); downloaded = true;
        toast('ダウンロードしたファイルを開いて「はい」を押してください', 'info', 8000);
        return true;
      } },
      { label: '開いてみる', kind: 'primary', icon: 'folder', onClick: () => {
        const r = check(); if (r.error) { input.focus(); return true; }
        if (!downloaded && !explorerReady(name)) { toast('先に「設定ファイルをダウンロード」して、そのファイルを開いてください', 'error', 6000); return true; }
        launchExplorer((ok) => { if (!ok) toast('開きませんでした。ダウンロードした .reg を開いて「はい」を押したか確認してください', 'error', 10000); });
      } },
    ],
  });
  check();
}
