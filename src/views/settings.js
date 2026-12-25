// 設定画面
import { h, icon, toast, getLogs, onLog, fill, modal, confirmDialog, clearStoredLogs, fmtDate } from '../util.js';
import { exportLogs } from '../debuglog.js';
import { APP_VERSION, APP_DATE, CHANGELOG, GUIDE_URL } from '../version.js';
import { cfg, saveCfg, PRESETS, applyPreset } from '../settings.js';
import { store, chooseDir, canPickFolder, onStore, ensureDirPermission, placeName } from '../storage.js';
import { libEvents, libChanged, scanFolder, looseEntries, gatherLoose } from '../library.js';
import { driveSupported, driveConfigured, driveConnected, driveEvents, getToken, disconnect, preloadGIS, G } from '../drive.js';
import { pwa } from '../pwa.js';
import { S, pickMime } from '../recorder.js';
import { isWindows, explorerReady, explorerSetup, explorerEvents } from '../explorer.js';
import { openFolder, explorerSetupDialog } from './open.js';


export function mountSettings(root) {
  const page = h('div', { class: 'page settings' });
  root.append(page);
  const loose = looseRow();
  const render = () => {
    fill(page, 
      h('header', { class: 'page-head' }, h('h1', null, '設定')),
      section('録画の画質', [
        field('プリセット', sel(Object.entries(PRESETS).map(([k, p]) => [k, `${p.label}（${p.desc}）`]).concat([['custom', 'カスタム']]), cfg.preset, (v) => { if (v !== 'custom') applyPreset(v); else { cfg.preset = 'custom'; saveCfg(); } render(); })),
        field('解像度の上限', sel([[0, '元のまま'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [540, '540p']], cfg.resH, (v) => setC({ resH: Number(v), preset: 'custom' }))),
        field('フレームレート', num(cfg.fps, 1, 60, (v) => setC({ fps: v, preset: 'custom' }), 'fps')),
        field('映像ビットレート', num(cfg.vkbps, 50, 20000, (v) => setC({ vkbps: v, preset: 'custom' }), 'kbps')),
        field('音声ビットレート', num(cfg.akbps, 32, 256, (v) => setC({ akbps: v, preset: 'custom' }), 'kbps')),
        field('ファイル形式', sel([['auto', '自動（MP4 を優先）'], ['mp4', 'MP4 / M4A'], ['webm', 'WebM']], cfg.format, (v) => setC({ format: v }))),
        field('分割', num(cfg.splitMin, 0, 600, (v) => setC({ splitMin: v }), '分ごと（0 で分割しない）')),
        h('p', { class: 'hint' }, `この PC で使える形式：動画 ${pickMime('video') || 'なし'} ／ 音声 ${pickMime('audio') || 'なし'}`),
      ]),
      section('録画中の自動一時停止（無音カット）', [
        check('無音が続く間は録画を止める（あとから編集でカットすることもできます）', cfg.idleCut, (v) => setC({ idleCut: v })),
        field('この秒数以上', num(cfg.idleSec, 5, 3600, (v) => setC({ idleSec: v }), '秒')),
        field('判定', sel([['both', '無音 かつ 画面が動かないとき'], ['audio', '無音なら画面が動いていても']], cfg.idleMode, (v) => setC({ idleMode: v }))),
      ]),
      section('音声の警告', [
        field('相手の声がこの秒数入らなかったら', num(cfg.sysWarnSec, 10, 3600, (v) => setC({ sysWarnSec: v }), '秒')),
        field('自分の声がこの秒数入らなかったら', num(cfg.micWarnSec, 10, 7200, (v) => setC({ micWarnSec: v }), '秒')),
        check('Windows の通知も出す', cfg.notify, async (v) => { setC({ notify: v }); if (v && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission(); }),
        check('警告音を鳴らす（このアプリの音は録音されません。スピーカーだとマイクに入ることがあります）', cfg.beep, (v) => setC({ beep: v })),
        h('p', { class: 'hint' }, '警告はこのアプリの画面・タブ名（タスクバー）・小窓モニターに出ます。会議のタブやウィンドウを録っていれば録画には映りません。'),
      ]),
      section('保存先（PC）', [
        h('div', { class: 'kv' }, h('span', null, 'フォルダ'), h('span', { class: 'v' }, icon('folder', 16), store.dir ? (store.dir.name || '選んだフォルダ') : '未選択（ダウンロード保存）'),
          canPickFolder() ? h('button', { class: 'btn sm', onClick: () => chooseDir({ forceNew: !!store.dir }) }, store.dir ? '変更' : 'フォルダを選ぶ') : null),
        store.dir && isWindows() ? h('div', { class: 'kv' }, h('span', null, 'エクスプローラーで開く'),
          h('span', { class: 'v' }, explorerReady(store.dir.name) ? h('span', { class: 'chip ok' }, '設定済み') : h('span', { class: 'chip' }, '未設定'),
            explorerReady(store.dir.name) ? h('code', { class: 'path' }, explorerSetup().path) : null),
          h('button', { class: 'btn sm', onClick: () => explorerSetupDialog() }, explorerReady(store.dir.name) ? 'やり直す' : '設定する'),
          explorerReady(store.dir.name) ? h('button', { class: 'btn sm', onClick: () => openFolder() }, icon('folder', 14), '開く') : null) : null,
        h('p', { class: 'hint' }, '録画ごとに「日時_会議名」のフォルダ（例：2026-12-17_0903_週次定例）を作り、動画や編集版をまとめて入れます。ファイル名は「日時_会議名_p01.mp4」です。日時が先頭なので、名前順に並べると時系列になります。'),
        loose.el,
        field('会議名が空のとき', sel([['source', '録っているタブ／ウィンドウの名前を使う（会議名や会議コードなど）'], ['fixed', '下の名前を使う']], cfg.autoName, (v) => setC({ autoName: v }))),
        field('決まった名前（名前が取れないときも）', text(cfg.prefix, (v) => setC({ prefix: v || '会議' }))),
      ]),
      // 使えるようになる（クライアント ID が入る）まで、保存の設定は出さない
      driveSupported ? section('Google ドライブ', [
        h('div', { class: 'kv' }, h('span', null, '状態'),
          h('span', { class: 'chip ' + (driveConnected() ? 'ok' : '') }, !driveConfigured() ? '未設定' : driveConnected() ? '接続中' : '未接続（保存するときに接続します）'),
          driveConfigured() ? (driveConnected() ? h('button', { class: 'btn sm', onClick: disconnect }, '切断') : h('button', { class: 'btn sm', onClick: () => getToken().then(() => toast('接続しました', 'ok')).catch((e) => toast(e.message, 'error')) }, '接続テスト')) : null),
        field('OAuth クライアント ID', text(cfg.gClientId, (v) => { setC({ gClientId: v.trim() }); G.token = null; preloadGIS(); render(); }, 'xxxxxxxx.apps.googleusercontent.com', 'wide')),
        driveConfigured() ? [
          field('保存先フォルダ名', h('span', null, 'マイドライブ ／ ', text(cfg.gRoot, (v) => setC({ gRoot: v || '会議レコーダー' })))),
          check('会議ごとにフォルダを分ける', cfg.gPerMeeting, (v) => setC({ gPerMeeting: v })),
          check('ドライブに保存できたら PC 側のファイルを削除する', cfg.gDeleteLocal, (v) => setC({ gDeleteLocal: v })),
        ] : null,
        h('p', { class: 'hint' }, driveConfigured()
          ? 'このアプリが作ったファイル以外、ドライブの中身は見えません（drive.file 権限）。'
          : 'クライアント ID を入れると、録画完了の画面・ライブラリ・書き出しに、ドライブに保存するボタンが出ます。',
          'クライアント ID の作り方は ', h('a', { href: GUIDE_URL + '#drive', target: '_blank', rel: 'opener' }, '使い方'), ' を見てください。'),
      ]) : null,
      section('アプリ', [
        h('div', { class: 'kv' }, h('span', null, 'バージョン'), h('span', { class: 'v' }, h('b', null, APP_VERSION), APP_DATE ? `（${APP_DATE} 公開）` : '', pwa.installed ? '・インストール版' : '')),
        pwa.updateReady ? h('div', { class: 'kv' }, h('span', null, '新しいバージョン'), h('span', { class: 'v' }, h('span', { class: 'chip ok' }, pwa.nextVersion ? pwa.nextVersion + ' があります' : 'あります'))) : null,
        pwa.canInstall ? h('button', { class: 'btn primary', onClick: () => pwa.install() }, icon('install', 16), 'アプリとしてインストール') : null,
        pwa.updateReady ? h('button', { class: 'btn primary', onClick: () => pwa.applyUpdate() }, icon('refresh', 16), '新しいバージョンに更新') : null,
        h('p', { class: 'hint' }, 'インストールするとスタートメニューから専用ウィンドウで起動でき、オフラインでも録画・編集できます。'),
        changelogBox(),
      ]),
      section('ログ', [
        h('p', { class: 'hint' }, '録画の開始・停止の理由、1 分ごとの録画の状態、エラーや音声・画面の途切れを記録しています（この PC のブラウザ内に 14 日分）。録画が勝手に止まったなどの不具合のときは「ログを保存」で .txt を書き出して送ってください。会議の音声や画面の中身は記録しません。'),
        h('div', { class: 'log-btns' },
          h('button', { class: 'btn primary sm', onClick: () => exportLogs(3).then((n) => toast('ダウンロードに保存しました: ' + n, 'ok')).catch((e) => toast('保存できませんでした: ' + e.message, 'error')) }, icon('download', 16), 'ログを保存（直近 3 日）'),
          h('button', { class: 'btn sm', onClick: () => exportLogs(14).then((n) => toast('ダウンロードに保存しました: ' + n, 'ok')).catch((e) => toast('保存できませんでした: ' + e.message, 'error')) }, '14 日分'),
          h('button', { class: 'btn sm', onClick: async () => { if (await confirmDialog('ログを消しますか？', 'この PC に残っているログをすべて消します。', '消す', true)) { await clearStoredLogs(); render(); } } }, 'ログを消す')),
        h('pre', { class: 'log' }, getLogs().join('\n')),
      ]),
    );
    const lg = page.querySelector('.log'); if (lg) lg.scrollTop = lg.scrollHeight;
  };
  const setC = (patch) => { Object.assign(cfg, patch); saveCfg(); };
  render();
  const scan = () => { scanFolder(); }; // フォルダに分ける前の録画が残っているかを調べる
  scan();
  const offS = onStore(() => { render(); scan(); });
  libEvents.addEventListener('change', loose.update);
  driveEvents.addEventListener('change', render);
  pwa.addEventListener('change', render);
  explorerEvents.addEventListener('change', render);
  const offL = onLog((line) => { const lg = page.querySelector('.log'); if (lg) { lg.textContent += '\n' + line; lg.scrollTop = lg.scrollHeight; } });
  return () => { offS(); offL(); libEvents.removeEventListener('change', loose.update); driveEvents.removeEventListener('change', render); pwa.removeEventListener('change', render); explorerEvents.removeEventListener('change', render); };
}

const section = (title, body) => h('section', { class: 'card set' }, h('h2', null, title), body);
const field = (label, ctl) => h('label', { class: 'field row' }, h('span', { class: 'f-label' }, label), ctl);
function sel(opts, value, onChange) {
  const s = h('select', { class: 'input', onChange: (e) => onChange(e.target.value) }, opts.map(([v, l]) => h('option', { value: v }, l)));
  s.value = String(value); return s;
}
const num = (value, min, max, onChange, unit) => h('span', null, h('input', { type: 'number', class: 'input num', min, max, value, onChange: (e) => onChange(Number(e.target.value) || 0) }), unit ? ' ' + unit : '');
const text = (value, onChange, placeholder = '', cls = '') => h('input', { type: 'text', class: 'input ' + cls, value, placeholder, onChange: (e) => onChange(e.target.value) });
const check = (label, value, onChange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onChange: (e) => onChange(e.target.checked) }), h('span', null, label));

// ---------- フォルダに分ける前の録画をまとめる ----------
let gathering = ''; // まとめている間の表示（途中で画面を移っても続く）
/** フォルダに分ける前の録画が残っているときだけ出す、控えめな 1 行 */
function looseRow() {
  const el = h('p', { class: 'hint' });
  const update = () => {
    const n = looseEntries().length;
    el.hidden = !n && !gathering;
    fill(el, gathering || [`フォルダに分かれていない以前の録画が ${n} 件あります。`, h('button', { class: 'link', onClick: gather }, 'フォルダにまとめる')]);
  };
  update();
  return { el, update };
}
async function gather() {
  if (S.rec) { toast('録画中はまとめられません。録画を止めてから押してください。', 'error'); return; }
  if (!(await confirmDialog('以前の録画をフォルダにまとめますか？',
    `「${placeName('')}」に直接入っている録画 ${looseEntries().length} 件を、録画ごとの「日時_会議名」フォルダに移します。編集版は、元の録画と同じフォルダに入ります。\n\nファイルの名前と中身は変わりません。録画ではないファイルや、名前に日時の無いファイルは動かしません。`, 'まとめる'))) return;
  if (gathering || !(await ensureDirPermission())) return;
  const { done, failed } = await gatherLoose((e, i, all) => { gathering = `フォルダにまとめています…（${i} / ${all} 件）`; libChanged(e); }).finally(() => { gathering = ''; libChanged(); });
  await scanFolder();
  if (!failed.length) { toast(`${done} 件の録画をフォルダにまとめました`, 'ok'); return; }
  modal({
    title: done ? `${done} 件をまとめました（${failed.length} 件はそのまま）` : 'まとめられませんでした',
    body: [h('p', null, '次の録画は、元の場所に残しています。'),
      h('ul', { class: 'files' }, failed.map(({ e, why }) => h('li', null, h('span', null, h('b', null, e.title), ` ${fmtDate(e.when)}`, h('br'), h('span', { class: 'hint' }, why)))))],
    actions: [{ label: '閉じる', kind: 'primary' }],
  });
}

// 更新内容：新しい 3 版は開いて、それより前は畳んでおく
function changelogBox() {
  if (!CHANGELOG.length) return null;
  const entry = (c) => h('div', { class: 'cl-entry' + (c.v === APP_VERSION ? ' cur' : '') },
    h('div', { class: 'cl-head' }, h('b', null, c.v), h('span', null, c.date), c.v === APP_VERSION ? h('span', { class: 'chip ok' }, 'いまの版') : null),
    h('ul', null, c.items.map((t) => h('li', null, t))));
  const recent = CHANGELOG.slice(0, 3), older = CHANGELOG.slice(3);
  return h('div', { class: 'changelog', id: 'changelog' },
    h('div', { class: 'cl-title' }, '更新内容'),
    recent.map(entry),
    older.length ? h('details', { class: 'cl-older' }, h('summary', null, `それより前（${older.length} 版）`), older.map(entry)) : null);
}
