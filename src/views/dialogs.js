// 共通ダイアログ：録画完了シート・ドライブ保存・削除確認
import { h, icon, modal, toast, confirmDialog, fmtClock, fmtMB, fmtDur, fill } from '../util.js';
import { baseFor } from '../naming.js';
import { cfg, saveCfg } from '../settings.js';
import { KIND_LABEL, filesOfKind, totalSize, renameEntry, deleteEntry, downloadEntry, saveToFolder } from '../library.js';
import { store, canPickFolder } from '../storage.js';
import { uploadEntry, driveConfigured } from '../drive.js';
import { titleBox } from './titlebox.js';
import { openFiles, openFolder, canOpenFolder, hasFolder } from './open.js';

function kindPicker(e, initial) {
  const kinds = ['main', 'sys', 'mic'].filter((k) => e.files.some((f) => f.kind === k));
  const sel = new Set(kinds.filter((k) => initial[k] ?? k === 'main'));
  const el = h('div', { class: 'kind-picker' }, kinds.map((k) => {
    const fs = filesOfKind(e, k);
    const saved = fs.every((f) => e.drive.files[f.name]);
    const label = k === 'main' && fs[0]?.mime.startsWith('audio') ? '音声（混ぜたもの）' : KIND_LABEL[k] + (k === 'main' ? '' : 'だけ');
    const cb = h('input', { type: 'checkbox', checked: sel.has(k), onChange: (ev) => { ev.target.checked ? sel.add(k) : sel.delete(k); } });
    return h('label', { class: 'kind' + (saved ? ' saved' : '') }, cb,
      h('span', { class: 'k-name' }, label), h('span', { class: 'k-meta' }, `${fs.length} ファイル・${fmtMB(fs.reduce((a, f) => a + f.size, 0))}`),
      saved ? h('span', { class: 'chip ok' }, '保存済み') : null);
  }));
  return { el, sel };
}

/** Google ドライブに保存するダイアログ */
export function openDriveDialog(e) {
  if (!driveConfigured()) {
    modal({
      title: 'Google ドライブ連携の初期設定がまだです',
      body: h('div', null,
        h('p', null, 'ドライブに保存するには、最初の 1 回だけ Google の「OAuth クライアント ID」を作って設定画面に入れる必要があります（10 分ほど）。'),
        h('p', null, h('a', { href: 'https://github.com/check5004/meet-recorder#readme', target: '_blank', rel: 'noopener' }, '手順を見る'))),
      actions: [{ label: '閉じる' }, { label: '設定を開く', kind: 'primary', onClick: () => { location.hash = '#/settings'; } }],
    });
    return;
  }
  const title = titleBox({ value: e.title, cls: 'input lg', placeholder: '会議名' });
  const picker = kindPicker(e, cfg.gPick);
  const dest = h('div', { class: 'hint' }, 'マイドライブ ／ ', cfg.gRoot || '会議レコーダー', cfg.gPerMeeting ? ' ／ （会議名のフォルダ）' : '');
  modal({
    title: 'Google ドライブに保存',
    body: h('div', { class: 'form' },
      h('label', { class: 'field' }, h('span', null, '会議名（ドライブ上の名前になります）'), title.el),
      h('div', { class: 'field' }, h('span', null, '保存するもの'), picker.el),
      h('div', { class: 'field' }, h('span', null, '保存先'), dest),
      cfg.gDeleteLocal && e.fromDir ? h('p', { class: 'hint warn' }, '保存できたら PC 側のファイルは削除されます（設定で変更できます）') : null),
    actions: [
      { label: 'キャンセル' },
      { label: 'ドライブに保存', kind: 'primary', icon: 'drive', onClick: async () => {
        if (!picker.sel.size) { toast('保存するものを選んでください', 'error'); return true; }
        if (title.value.trim() && title.value.trim() !== e.title) await renameEntry(e, title.value, { files: !location.hash.startsWith('#/edit/') });
        cfg.gPick = { main: picker.sel.has('main'), sys: picker.sel.has('sys'), mic: picker.sel.has('mic') }; saveCfg();
        uploadEntry(e, new Set(picker.sel))
          .then((ok) => { if (ok) toast(`「${e.title}」をドライブに保存しました`, 'ok'); })
          .catch((err) => toast(err.message, 'error', 8000));
        // 進み具合はライブラリのカードに出るので、録画画面からはライブラリへ移る
        if (!/^#\/(library|edit)/.test(location.hash)) location.hash = '#/library';
        toast('ドライブへの保存を始めました', 'info');
      } },
    ],
  });
  setTimeout(() => title.focus({ open: false }), 50);
}

/** 録画が終わったときのシート */
export function showFinishSheet(e) {
  const title = titleBox({ value: e.title, cls: 'input lg', placeholder: '会議名', onInput: () => updName() });
  // 名前を変えたら PC のファイル名も「日時_会議名」に付け替える（終わってから次へ進む）
  const namePreview = h('span', { class: 'name-preview' });
  const updName = () => fill(namePreview, 'ファイル名：', h('code', null, baseFor(e.when, title.value.trim() || e.title) + '_p01.' + (filesOfKind(e, 'main')[0]?.name.split('.').pop() || 'mp4')));
  updName();
  const save = async () => { if (title.value.trim() && title.value.trim() !== e.title) await renameEntry(e, title.value, { files: true }); };
  const nMain = filesOfKind(e, 'main').length;
  const summary = h('div', { class: 'finish-summary' },
    h('div', null, h('b', null, fmtClock(e.recMs)), h('span', null, '録画時間')),
    h('div', null, h('b', null, fmtMB(totalSize(e))), h('span', null, '合計サイズ')),
    h('div', null, h('b', null, String(nMain)), h('span', null, nMain > 1 ? 'ファイル（分割）' : 'ファイル')),
    h('div', { class: e.fromDir ? '' : 'warn' }, h('b', null, e.fromDir ? 'PC に保存済み' : 'まだ PC に未保存'), h('span', null, e.fromDir ? (store.dir?.name || '保存先フォルダ') : 'アプリを閉じると消えます')));
  const choice = (ic, label, desc, fn, kind = '') => h('button', { class: 'choice ' + kind, onClick: async () => { m.close(); await save(); fn(); } },
    icon(ic, 26), h('span', { class: 'c-label' }, label), h('span', { class: 'c-desc' }, desc));
  const m = modal({
    title: '録画が終わりました',
    wide: true,
    body: h('div', { class: 'finish' },
      h('label', { class: 'field' }, h('span', null, '会議名'), title.el, namePreview),
      summary,
      h('p', { class: 'hint' }, 'ドライブには自動で送りません。残したいときだけ保存してください。'),
      h('div', { class: 'choices' },
        choice('edit', '編集する', '無音カット・分割・サイズ調整', () => { location.hash = '#/edit/' + encodeURIComponent(e.base); }),
        choice('drive', 'Google ドライブに保存', '選んだものだけ送ります', () => openDriveDialog(e), 'primary'),
        e.fromDir
          ? choice('check', 'PC に置いておく', 'あとでライブラリから操作できます', () => {})
          : canPickFolder()
            ? choice('folder', 'PC のフォルダに保存', store.dir ? `「${store.dir.name || '保存先フォルダ'}」に保存します` : '保存先フォルダを選んで保存します', () => saveToFolderUI(e))
            : choice('download', 'ダウンロード', '動画を PC に保存', () => downloadEntry(e)),
      ),
      h('div', { class: 'finish-foot' },
        h('button', { class: 'btn ghost', onClick: () => openFiles(e) }, icon('play', 14), 'ファイルを開く'),
        hasFolder(e) && canOpenFolder() ? h('button', { class: 'btn ghost', onClick: () => openFolder() }, icon('folder', 16), 'フォルダを開く') : null,
        !e.fromDir && canPickFolder() ? h('button', { class: 'btn ghost', onClick: async () => { await save(); downloadEntry(e); } }, icon('download', 16), 'ダウンロードする') : null,
        h('button', { class: 'btn ghost danger', onClick: async () => {
          if (await confirmDialog('この録画を削除しますか？', `「${title.value || e.title}」（${fmtDur(e.durSec)}）を削除します。元に戻せません。`, '削除する', true)) { m.close(); deleteEntry(e); }
        } }, icon('trash', 16), '不要なので削除'))),
  });
  setTimeout(() => title.focus({ select: true, open: false }), 50);
}

export async function confirmDelete(e) {
  const unsaved = e.files.some((f) => !e.drive.files[f.name]);
  const ok = await confirmDialog('録画を削除しますか？',
    `「${e.title}」のファイル ${e.files.length} 個を${e.fromDir ? ' PC から' : ''}削除します。` + (unsaved ? '\nドライブに保存していないファイルも含まれます。' : '') + '\n元に戻せません。', '削除する', true);
  if (ok) await deleteEntry(e);
  return ok;
}

/** 未保存の録画を PC のフォルダへ（結果をトーストで知らせる） */
export async function saveToFolderUI(e) {
  try {
    if (await saveToFolder(e)) toast(`「${e.title}」を PC のフォルダに保存しました`, 'ok');
    else toast('保存先フォルダが選ばれていないため、保存しませんでした', 'error');
  } catch (err) { toast('PC に保存できませんでした：' + err.message, 'error', 10000); }
}
