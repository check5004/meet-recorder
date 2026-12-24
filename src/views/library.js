// ライブラリ：録画の一覧・ドライブ保存・削除・編集へ
import { h, icon, toast, fmtDate, fmtDur, fmtMB, fill } from '../util.js';
import { unsavedEntries, LIB, libEvents, sortedEntries, markSeen, scanFolder, ensureThumb, ensureDuration, totalSize, renameEntry, downloadEntry, filesOfKind } from '../library.js';
import { store, chooseDir, canPickFolder, onStore } from '../storage.js';
import { driveConfigured, driveConnected, driveEvents, entryDriveStatus, getToken, disconnect } from '../drive.js';
import { openDriveDialog, confirmDelete, saveToFolderUI } from './dialogs.js';
import { openFiles, openFolder, hasFolder } from './open.js';

let query = '';

export function mountLibrary(root) {
  const cards = new Map();
  const fresh = new Set(); // 今回初めて並んだ録画。「新しい録画」の印を、カードを押すかライブラリを離れるまで付ける
  const list = h('div', { class: 'lib-list' });
  const empty = h('div', { class: 'empty' });
  const driveChip = h('span', { class: 'chip' });
  const driveBtn = h('button', { class: 'btn sm' });
  const head = h('header', { class: 'page-head' },
    h('h1', null, 'ライブラリ'),
    h('input', { type: 'search', class: 'input', placeholder: '会議名で探す', value: query, onInput: (e) => { query = e.target.value; renderList(); } }),
    h('div', { class: 'grow' }),
    h('button', { class: 'folder-chip', title: '保存先フォルダを開く', onClick: () => (store.dir ? openFolder() : chooseDir().then((d) => d && scanFolder({ interactive: true }))) }, icon('folder', 16), h('span', { class: 'fname' }), h('span', { class: 'fopen' })),
    canPickFolder() ? h('button', { class: 'btn sm', onClick: async () => { await chooseDir({ forceNew: !!store.dir }); await scanFolder({ interactive: true }); } }, store.dir ? 'フォルダを変更' : 'フォルダを選ぶ') : null,
    h('button', { class: 'btn sm', title: 'フォルダの中を読み直す', onClick: async () => { const n = await scanFolder({ interactive: true }); toast(`${n} 件の録画を読み込みました`); } }, icon('refresh', 16), '読み込み'),
    driveChip, driveBtn);
  // PC に保存していない録画があれば、まとめて保存できる帯を出す
  const banner = h('div', { class: 'unsaved-banner', hidden: true });
  const updBanner = () => {
    const us = unsavedEntries();
    banner.hidden = !us.length || !canPickFolder();
    if (banner.hidden) return;
    fill(banner, icon('warn', 18),
      h('span', null, `PC にまだ保存していない録画が ${us.length} 件あります。アプリを閉じると消えます。`),
      h('button', { class: 'btn primary sm', onClick: async () => { for (const e of unsavedEntries()) { await saveToFolderUI(e); if (!e.fromDir) break; } } },
        icon('folder', 15), store.dir ? `「${store.dir.name || '保存先フォルダ'}」にまとめて保存` : 'フォルダを選んでまとめて保存'));
  };
  root.append(h('div', { class: 'page library' }, head, banner, list, empty));

  const updDrive = () => {
    head.querySelector('.fname').textContent = store.dir ? (store.dir.name || '選んだフォルダ') : '保存先フォルダ未選択';
    head.querySelector('.fopen').textContent = store.dir ? 'を開く' : '（クリックで選ぶ）';
    if (!driveConfigured()) { driveChip.className = 'chip'; driveChip.textContent = 'ドライブ：未設定'; driveBtn.textContent = '設定'; driveBtn.onclick = () => { location.hash = '#/settings'; }; }
    else if (driveConnected()) { driveChip.className = 'chip ok'; driveChip.textContent = 'ドライブ：接続中'; driveBtn.textContent = '切断'; driveBtn.onclick = disconnect; }
    else { driveChip.className = 'chip'; driveChip.textContent = 'ドライブ：未接続'; driveBtn.textContent = '接続'; driveBtn.onclick = () => getToken().catch((e) => toast(e.message, 'error')); }
  };
  const renderList = () => {
    const q = query.trim().toLowerCase();
    const items = sortedEntries().filter((e) => !q || e.title.toLowerCase().includes(q));
    for (const [base, c] of cards) if (!LIB.has(base)) cards.delete(base);
    for (const e of items) if (e.isNew) fresh.add(e);
    fill(list, ...items.map((e) => { let c = cards.get(e.base); if (!c) { c = buildCard(e, fresh); cards.set(e.base, c); } c.update(); return c.el; }));
    for (const e of items) markSeen(e); // 一覧に並んだら既読（検索で隠れているものは未読のまま）
    updBanner();
    empty.replaceChildren();
    if (!items.length) {
      empty.append(icon('library', 40), h('p', null, LIB.size ? '見つかりませんでした' : 'まだ録画はありません'),
        !store.dir && canPickFolder() ? h('p', { class: 'hint' }, '保存先フォルダを選ぶと、そこにある過去の録画もここに並びます。') : null,
        h('a', { class: 'btn primary', href: '#/record' }, icon('record', 16), '録画を始める'));
    }
  };
  const onLib = (ev) => { const e = ev.detail; if (e && cards.has(e.base) && LIB.has(e.base)) cards.get(e.base).update(); else renderList(); };
  libEvents.addEventListener('change', onLib);
  driveEvents.addEventListener('change', updDrive);
  const offStore = onStore(() => { updDrive(); renderList(); });
  updDrive(); renderList();
  if (store.dir) scanFolder();
  return () => { libEvents.removeEventListener('change', onLib); driveEvents.removeEventListener('change', updDrive); offStore(); };
}

function buildCard(e, fresh) {
  const thumb = h('button', { class: 'thumb', title: '再生する', onClick: () => openFiles(e) });
  const playMark = h('span', { class: 'thumb-play' }, icon('play', 18));
  const title = h('div', { class: 'title', contentEditable: 'plaintext-only', spellcheck: false, title: 'クリックして名前を変える' });
  title.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); title.blur(); } });
  title.addEventListener('blur', () => { const v = title.textContent.trim(); if (v && v !== e.title) renameEntry(e, v, { files: true }); else title.textContent = e.title; });
  const meta = h('div', { class: 'meta' });
  const chips = h('div', { class: 'chips' });
  const prog = h('div', { class: 'prog' }, h('div', { class: 'ptext' }), h('div', { class: 'pbar' }, h('i')));
  const btnOpen = h('button', { class: 'btn', title: 'ファイルを再生・確認します', onClick: () => openFiles(e) }, icon('play', 14), '開く');
  const btnEdit = h('a', { class: 'btn', href: '#/edit/' + encodeURIComponent(e.base) }, icon('edit', 16), '編集');
  const btnDrive = h('button', { class: 'btn primary', onClick: () => openDriveDialog(e) }, icon('drive', 16), h('span', { class: 'lbl' }, 'ドライブへ'));
  const btnSave = h('button', { class: 'btn warn-btn', title: 'PC の保存先フォルダに書き込みます', onClick: () => saveToFolderUI(e) }, icon('folder', 16), 'PC に保存');
  const btnMore = h('button', { class: 'icon-btn', title: 'その他' }, h('span', { class: 'dots' }, '⋯'));
  const menu = h('div', { class: 'menu', hidden: true },
    h('button', { onClick: () => openFiles(e) }, icon('play', 14), 'ファイルを開く'),
    h('button', { class: 'm-folder', onClick: () => openFolder() }, icon('folder', 14), 'フォルダを開く'),
    h('button', { onClick: () => downloadEntry(e, new Set(['main'])) }, icon('download', 14), 'ダウンロード'),
    h('button', { class: 'danger', onClick: () => confirmDelete(e) }, icon('trash', 14), e.fromDir ? 'PC から削除' : '削除'));
  btnMore.addEventListener('click', (ev) => { ev.stopPropagation(); menu.hidden = !menu.hidden; if (!menu.hidden) setTimeout(() => document.addEventListener('click', () => { menu.hidden = true; }, { once: true })); });
  const el = h('article', { class: 'lib-card' },
    thumb,
    h('div', { class: 'body' }, title, meta, chips, prog),
    h('div', { class: 'actions' }, btnSave, btnOpen, btnEdit, btnDrive, h('div', { class: 'more' }, btnMore, menu)));
  el.addEventListener('click', () => { if (fresh.delete(e)) update(); });
  let thumbReq = false;
  const update = () => {
    el.classList.toggle('new', fresh.has(e));
    if (document.activeElement !== title) title.textContent = e.title;
    if (e.thumbUrl) { if (!thumb.style.backgroundImage) { thumb.style.backgroundImage = `url("${e.thumbUrl}")`; fill(thumb, playMark); } }
    else if (!thumbReq) { thumbReq = true; const audio = filesOfKind(e, 'main')[0]?.mime.startsWith('audio'); fill(thumb, icon(audio ? 'wave' : 'film', 28), playMark); if (!audio) ensureThumb(e); }
    if (!e.durSec) ensureDuration(e);
    meta.textContent = `${fmtDate(e.when)} ・ ${e.durSec ? fmtDur(e.durSec) : '—'} ・ ${fmtMB(totalSize(e))} ・ ${e.files.length} ファイル`;
    const ds = entryDriveStatus(e);
    fill(chips, 
      fresh.has(e) ? h('span', { class: 'chip accent' }, '新しい録画') : null,
      e.edited ? h('span', { class: 'chip violet' }, '編集版') : null,
      e.state === 'uploading' ? h('span', { class: 'chip busy' }, 'アップロード中') :
        e.state === 'error' ? h('span', { class: 'chip ng' }, 'ドライブ保存エラー') :
        ds === 'all' ? h('span', { class: 'chip ok' }, icon('check', 12), 'ドライブ保存済み') :
        ds === 'some' ? h('span', { class: 'chip ok' }, '一部ドライブ保存済み') : null,
      e.fromDir ? h('span', { class: 'chip' }, 'PC') : h('span', { class: 'chip warn' }, 'PC に未保存（閉じると消えます）'),
      e.drive.folderLink ? h('a', { class: 'chip link', href: e.drive.folderLink, target: '_blank', rel: 'noopener' }, 'ドライブで開く ↗') : null);
    const p = e.progress;
    prog.hidden = !p;
    if (p) {
      prog.querySelector('.ptext').textContent = p.text + (p.total ? `（${fmtMB(p.bytes)} / ${fmtMB(p.total)}）` : '');
      prog.classList.toggle('error', !!p.error);
      const bar = prog.querySelector('.pbar'); bar.hidden = p.ratio == null; bar.firstChild.style.width = Math.round((p.ratio || 0) * 100) + '%';
    }
    menu.querySelector('.m-folder').hidden = !hasFolder(e);
    btnDrive.disabled = e.state === 'uploading';
    btnSave.hidden = e.fromDir || !canPickFolder() || !e.files.some((f) => f.blob);
    btnDrive.querySelector('.lbl').textContent = e.state === 'error' ? '続きから保存' : ds === 'all' ? 'ドライブ（済）' : 'ドライブへ';
  };
  return { el, update };
}

