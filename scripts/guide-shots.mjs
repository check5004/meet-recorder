// 使い方ページ（guide/）の画面写真を撮り直す： node scripts/guide-shots.mjs [名前…]
//   アプリの見た目を変えたら実行する。名前（setup, recording など）を渡すと、その写真だけ書き換える。
//   会議の映像・声・録画ファイルは、guide/index.html の登場人物を使って作る見本。
//   必要なもの：Playwright（Chromium）、ffmpeg、日本語フォント
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const OUT = join(ROOT, 'guide/img');
const TMP = mkdtempSync(join(tmpdir(), 'guide-shots-'));
const only = new Set(process.argv.slice(2));
const FONT = '"Noto Sans CJK JP","Noto Sans JP","Yu Gothic UI",sans-serif';
const ffmpeg = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);

// ---------------- 見本の会議の映像 ----------------
const people = readFileSync(join(ROOT, 'guide/index.html'), 'utf8').match(/<svg id="defs"[\s\S]*?\n<\/svg>/)[0];
const CAST = { aoi: ['葵', '#cfe9e5'], ren: ['蓮', '#d5dceb'], mio: ['澪', '#fbe6bd'], gen: ['源', '#d3e2ec'], me: ['自分', '#ddd3fb'] };
const tile = (id, x, y, w, h, on) => `
  <svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="${w}" height="${h}" rx="18" fill="${CAST[id][1]}"/>
    <svg x="${w / 2 - h * 0.46}" y="${h * 0.08}" width="${h * 0.92}" height="${h * 0.92}"><use href="#p-${id}"/></svg>
    <rect x="14" y="${h - 50}" width="${CAST[id][0].length * 24 + 28}" height="36" rx="10" fill="#111827" opacity=".82"/>
    <text x="28" y="${h - 24}" font-size="22" fill="#fff">${CAST[id][0]}</text>
    ${on ? `<rect x="4" y="4" width="${w - 8}" height="${h - 8}" rx="15" fill="none" stroke="#2dd4bf" stroke-width="8"/>` : ''}
  </svg>`;
const column = (talk) => ['aoi', 'ren', 'mio', 'me'].map((p, i) => tile(p, 1500, 40 + i * 253, 380, 238, p === talk)).join('');
const slide = (title, body) => `<rect x="40" y="40" width="1430" height="997" rx="18" fill="#fff"/>
  <rect x="40" y="40" width="26" height="997" rx="13" fill="#4f8cff"/><text x="120" y="150" font-size="62" font-weight="700" fill="#111827">${title}</text>${body}`;
const bars = [38, 46, 44, 58, 66, 83].map((v, i) => `<rect x="${170 + i * 205}" y="${880 - v * 7}" width="120" height="${v * 7}" rx="10" fill="${i === 5 ? '#e5383b' : '#a9c4fb'}"/>
  <text x="${230 + i * 205}" y="${858 - v * 7}" font-size="34" font-weight="700" fill="#111827" text-anchor="middle">${v}</text><text x="${230 + i * 205}" y="935" font-size="30" fill="#5b6475" text-anchor="middle">${i + 7}月</text>`).join('');
const plan = [['設計', 0, 3, '#4f8cff'], ['実装', 2, 5, '#14a89a'], ['テスト', 5, 3, '#f2b134'], ['公開', 8, 1, '#e5383b']].map(([t, s, l, c], i) =>
  `<text x="120" y="${370 + i * 150}" font-size="38" fill="#111827">${t}</text><rect x="${290 + s * 122}" y="${318 + i * 150}" width="${l * 122 - 14}" height="76" rx="14" fill="${c}"/>`).join('')
  + Array.from({ length: 9 }, (_, i) => `<text x="${345 + i * 122}" y="260" font-size="28" fill="#5b6475" text-anchor="middle">${i + 1}週</text><path d="M${284 + i * 122} 285V920" stroke="#e3e7ee" stroke-width="3"/>`).join('');
const todo = ['見積もりを金曜までに送る（蓮）', '新しい画面の案を 2 つ出す（葵）', '次回は 1 月 12 日 10:00 から'].map((t, i) =>
  `<circle cx="150" cy="${330 + i * 170}" r="30" fill="#14a89a"/><path d="M136 ${330 + i * 170}l10 11 20-22" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><text x="215" y="${344 + i * 170}" font-size="44" fill="#111827">${t}</text>`).join('');
const SCENES = {
  sales: slide('月ごとの申し込み数', `<path d="M120 880H1400" stroke="#cfd5df" stroke-width="4"/>${bars}`) + column('aoi'),
  plan: slide('公開までの予定', plan) + column('ren'),
  todo: slide('決まったこと', todo) + column('mio'),
  faces: ['aoi', 'ren', 'mio', 'gen'].map((p, i) => tile(p, 40 + (i % 2) * 925, 40 + (i >> 1) * 508, 910, 490, p === 'gen')).join(''),
};

// ---------------- 見本の会議の声 ----------------
const EDITOR = !only.size || ['autocut', 'edited', 'export'].some((n) => only.has(n)); // 編集画面を撮らないなら短い録画で足りる
const LEN = EDITOR ? 72 * 60 : 60, PART1 = EDITOR ? 59 * 60 : 40, RATE = 16000;
// 誰も話していない時間（秒）。自動カットの見本になる
const QUIET = [[0, 75], [930, 1050], [1985, 2075], [2760, 2990], [3890, 3960]];
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** 話し声らしい音量の波。who: 'sys' | 'mic' */
function voice(who) {
  const pcm = new Int16Array(LEN * RATE);
  let t = 0;
  while (t < LEN) {
    const q = QUIET.find(([a, b]) => t >= a && t < b);
    if (q) { t = q[1]; continue; }
    const talk = rnd() < (who === 'sys' ? 0.75 : 0.28);
    const len = talk ? 1.5 + rnd() * 5 : 0.5 + rnd() * 1.5, end = Math.min(LEN, t + len, ...QUIET.map(([a]) => (a > t ? a : Infinity)));
    if (talk) {
      const f0 = who === 'sys' ? 150 + rnd() * 90 : 125, vol = 0.12 + rnd() * 0.2, syl = 3.5 + rnd() * 2;
      for (let i = Math.floor(t * RATE), n = Math.floor(end * RATE), a = i; i < n; i++) {
        const s = (i - a) / RATE, env = Math.abs(Math.sin(Math.PI * syl * s)) * (0.6 + 0.4 * Math.sin(s * 1.7));
        pcm[i] = 32767 * vol * env * (((s * f0) % 1) * 1.2 - 0.6 + (Math.random() - 0.5) * 0.3);
      }
    }
    t = end + 0.2 + rnd() * (who === 'sys' ? 0.6 : 6);
  }
  const head = Buffer.alloc(44), bytes = pcm.length * 2;
  head.write('RIFF', 0); head.writeUInt32LE(36 + bytes, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(bytes, 40);
  writeFileSync(join(TMP, who + '.wav'), Buffer.concat([head, Buffer.from(pcm.buffer)]));
}

const MEDIA = [];
function makeMedia() {
  voice('sys'); voice('mic');
  // 場面ごとに 20 秒だけ作り、つなげて 72 分にする（全部をエンコードすると時間がかかる）
  const list = [['faces', 300], ['sales', 1100], ['plan', 1300], ['faces', 500], ['todo', 1120]];
  for (const k of Object.keys(SCENES)) ffmpeg('-loop', '1', '-framerate', '1', '-i', join(TMP, k + '.png'), '-t', '20', '-vf', 'scale=1280:720,format=yuv420p', '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-g', '20', join(TMP, k + '.mp4'));
  writeFileSync(join(TMP, 'list.txt'), list.map(([k, d]) => `file '${k}.mp4'\n`.repeat(d / 20)).join(''));
  ffmpeg('-f', 'concat', '-safe', '0', '-i', join(TMP, 'list.txt'), '-c', 'copy', join(TMP, 'v.mp4'));
  const base = '2026-12-22_1000_週次定例';
  for (const [p, ss, len] of [['p01', 0, PART1], ['p02', PART1, LEN - PART1]]) {
    const cut = ['-ss', String(ss), '-t', String(len)], aud = ['-c:a', 'libopus', '-b:a', '32k', '-compression_level', '0'];
    ffmpeg(...cut, '-i', join(TMP, 'v.mp4'), ...cut, '-i', join(TMP, 'sys.wav'), ...cut, '-i', join(TMP, 'mic.wav'),
      '-filter_complex', '[1:a][2:a]amix=2:normalize=0[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'copy', ...aud, join(TMP, `${base}_${p}.mp4`));
    ffmpeg(...cut, '-i', join(TMP, 'sys.wav'), ...aud, '-f', 'mp4', join(TMP, `${base}_${p}_相手.m4a`));
    ffmpeg(...cut, '-i', join(TMP, 'mic.wav'), ...aud, '-f', 'mp4', join(TMP, `${base}_${p}_自分.m4a`));
    MEDIA.push(`${base}_${p}.mp4`, `${base}_${p}_相手.m4a`, `${base}_${p}_自分.m4a`);
  }
  // ライブラリに並べるほかの録画（短い映像。一覧の長さは撮影時に入れる）
  for (const [name, scene] of [['2026-12-21_1500_デザインレビュー', 'plan'], ['2026-12-18_1300_お客様との打ち合わせ', 'faces']]) {
    ffmpeg('-loop', '1', '-i', join(TMP, scene + '.png'), '-f', 'lavfi', '-i', 'anullsrc=r=16000', '-t', '20', '-vf', 'scale=1280:720,format=yuv420p', '-r', '2', '-c:v', 'libvpx-vp9', '-c:a', 'libopus', join(TMP, `${name}_p01.mp4`));
    MEDIA.push(`${name}_p01.mp4`);
  }
}

// ---------------- 画面の取り込み・マイクの代わり（アプリのページの中で動く） ----------------
function fakeDevices() {
  const f = window.__fake = { sys: true, scene: 'sales' };
  const talk = (ac, base) => {
    const dest = ac.createMediaStreamDestination(), g = ac.createGain(), o = ac.createOscillator(), lfo = ac.createOscillator(), lg = ac.createGain();
    o.type = 'sawtooth'; o.frequency.value = base; lfo.frequency.value = 0.6; g.gain.value = 0.22; lg.gain.value = 0.08;
    lfo.connect(lg).connect(g.gain); o.connect(g).connect(dest); o.start(); lfo.start();
    return dest.stream.getAudioTracks()[0];
  };
  const label = (t, name, extra) => {
    Object.defineProperty(t, 'label', { value: name });
    const org = t.getSettings.bind(t); t.getSettings = () => ({ ...org(), ...extra });
    return t;
  };
  navigator.mediaDevices.getDisplayMedia = async (o) => {
    const c = document.createElement('canvas'); c.width = 1920; c.height = 1080;
    const x = c.getContext('2d'), img = new Image();
    img.src = `/__tmp/${f.scene}.png`; await img.decode();
    const draw = () => x.drawImage(img, 0, 0); draw(); setInterval(draw, 100);
    const s = c.captureStream(10), surface = o.video.displaySurface || 'browser';
    label(s.getVideoTracks()[0], surface === 'monitor' ? '画面 1' : '週次定例', { displaySurface: surface });
    if (f.sys) s.addTrack(talk(new AudioContext(), 190));
    return s;
  };
  navigator.mediaDevices.getUserMedia = async () => new MediaStream([label(talk(new AudioContext(), 120), 'ヘッドセットのマイク', {})]);
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'a1', label: 'ヘッドセットのマイク' }];
  window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('録画', { create: true });
}

// ---------------- 撮影 ----------------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer((q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  const file = p.startsWith('/__tmp/') ? join(TMP, p.slice(7)) : join(ROOT, p === '/' ? 'index.html' : p);
  if (!existsSync(file)) { r.writeHead(404).end(); return; }
  r.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const URL0 = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

const sp = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
for (const [k, body] of Object.entries(SCENES)) {
  await sp.setContent(`<body style="margin:0;background:#1b2130">${people}<svg width="1920" height="1080" style="display:block" font-family='${FONT}'>${body}</svg>`);
  await sp.screenshot({ path: join(TMP, k + '.png') });
}
await sp.close();
makeMedia();

const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' });
await ctx.addInitScript(fakeDevices);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('ページのエラー:', e.message));
page.on('dialog', (d) => d.accept());
await page.clock.install({ time: new Date('2026-12-23T10:00:00+09:00') });
await page.clock.resume();
const css = () => page.addStyleTag({ content: `:root{--font:${FONT}} #toasts,.toast{display:none!important}` });
const shot = async (name, target = page, opt = {}) => {
  if (only.size && !only.has(name)) return;
  await page.evaluate(() => { document.getElementById('view').scrollTop = 0; });
  const png = join(TMP, name + '_shot.png');
  await target.screenshot({ path: png, ...opt });
  ffmpeg('-i', png, '-c:v', 'libwebp', '-quality', '84', join(OUT, name + '.webp'));
  console.log('撮影:', name);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await wait(600); };

// フォルダと過去の録画・会議名の履歴を用意
await page.goto(URL0 + '?debug');
await page.evaluate(async (names) => {
  const d = await window.showDirectoryPicker();
  for (const n of names) {
    const w = await (await d.getFileHandle(n, { create: true })).createWritable();
    await w.write(await (await fetch('/__tmp/' + encodeURIComponent(n))).blob()); await w.close();
  }
  const day = 864e5, now = Date.now();
  localStorage.setItem('meetRecorder.titleHistory', JSON.stringify({ hidden: [], items: [
    { t: '週次定例', n: 9, at: now - day }, { t: 'デザインレビュー', n: 4, at: now - 2 * day }, { t: 'お客様との打ち合わせ', n: 3, at: now - 5 * day }, { t: '1on1', n: 2, at: now - 6 * day }] }));
}, MEDIA);

// 1. 準備
await css();
await page.getByRole('button', { name: /フォルダを選ぶ|前回のフォルダ/ }).first().click();
await page.locator('.tile').first().click();
await wait(1500);
await page.mouse.move(5, 790);
await page.setViewportSize({ width: 1280, height: 1024 });
await wait(400);
await shot('setup');
await page.setViewportSize({ width: 1280, height: 800 });
await page.getByRole('button', { name: '範囲を指定', exact: true }).click();
await wait(700);
const box = await page.locator('.crop-wrap').boundingBox();
await page.mouse.move(box.x + box.width * 0.045, box.y + box.height * 0.06);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.76, box.y + box.height * 0.93, { steps: 8 });
await page.mouse.up();
await shot('region');
await page.getByRole('button', { name: '範囲なし（全体）' }).click();
await wait(500);

// 2. 録画中（少し録ってから、時計だけ進んだ見た目にする）
await page.locator('.rec-btn').click();
await page.locator('.big-clock').waitFor();
await wait(4000);
// 24 分録ったことにする（大きさは「議事録向け」の目安どおり）
await page.evaluate((min) => {
  const r = window.__mr.S.rec; r.recMs += min * 60000; r.startedAt -= min * 60000;
  r.seg.recs.forEach((x, i) => { x.sink.bytes += min * (i ? 0.48e6 : 2.73e6); });
}, 24.3);
await wait(700);
await page.setViewportSize({ width: 1280, height: 940 });
await wait(300);
await shot('recording');
await page.locator('.rec-name input').click();
await wait(500);
await shot('titles', page, { clip: { x: 88, y: 0, width: 1192, height: 420 } });
await page.keyboard.press('Escape');

// 3. 相手の声が入っていないとき
await page.evaluate(() => { const { S } = window.__mr; S.sysNode.disconnect(); S.lastSysSound = performance.now() - 200e3; });
await wait(1600);
await page.mouse.move(5, 790);
await shot('warning');

// 4. 録画完了
await page.setViewportSize({ width: 1280, height: 800 });
await page.locator('.btn.danger', { hasText: '停止' }).click();
await page.locator('.finish').waitFor();
await wait(800);
await shot('finish');
await page.keyboard.press('Escape');

// 5. ライブラリ
await page.evaluate(() => { window.__mr.cfg.gClientId = 'x'; }); // ドライブの初期設定が済んだ見た目にする
await go('#/library');
await wait(1500);
await page.evaluate(() => {
  const { LIB } = window.__mr;
  // 見本の録画は軽いので、長さと大きさを「議事録向け」で録ったときの値にする
  for (const e of LIB.values()) {
    const sec = /^2026-12-23/.test(e.base) ? 1467 : /レビュー/.test(e.title) ? 2894 : /打ち合わせ/.test(e.title) ? 3412 : 4320;
    e.durSec = sec;
    for (const f of e.files) f.size = sec * (e.files.length > 3 ? 0.5 : 1) * (f.kind === 'main' ? 45500 : 8000);
    if (/レビュー/.test(e.title)) for (const f of e.files) e.drive.files[f.name] = { id: 'x' };
  }
  document.querySelector('.library input[type=search]').dispatchEvent(new Event('input'));
});
await wait(300);
await shot('library');

// 6. 編集
if (EDITOR) {
  await page.setViewportSize({ width: 1280, height: 1060 });
  await go('#/edit/' + encodeURIComponent('2026-12-22_1000_週次定例'));
  await page.waitForFunction(() => window.__mr.ed?.P.ana?.done, null, { timeout: 300000 });
  await page.evaluate(() => window.__mr.ed.player.seek(1400));
  await page.getByRole('button', { name: '候補を探す' }).click();
  await wait(1200);
  await shot('autocut');
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.getByRole('button', { name: /か所をカット/ }).click();
  await page.getByRole('button', { name: '分割', exact: true }).click();
  await wait(400);
  await page.evaluate(() => window.__mr.ed.player.seek(2300));
  await wait(900);
  await shot('edited');
  await page.getByRole('button', { name: '書き出し', exact: true }).click();
  await wait(600);
  await shot('export');
}

await browser.close();
server.close();
rmSync(TMP, { recursive: true, force: true });
