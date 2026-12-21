// ビルド: node build.mjs  （src/ → app.js / app.css、sw.js の VERSION も書き換える）
// バージョンは package.json の version がもと。上げるときは npm run release -- patch|minor|major
import { build } from 'esbuild';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readPkg, parseChangelog } from './scripts/version.mjs';

const watch = process.argv.includes('--dev');
const { version } = readPkg();
const log = parseChangelog();
if (log[0]?.v !== version) {
  console.error(`CHANGELOG.md のいちばん新しい版（${log[0]?.v || 'なし'}）が package.json の version（${version}）と違います。npm run release -- patch|minor|major で上げてください。`);
  process.exit(1);
}

await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'eof',
  outfile: 'app.js',
  logLevel: 'info',
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_DATE__: JSON.stringify(log[0].date),
    __CHANGELOG__: JSON.stringify(log),
  },
});
copyFileSync('src/styles.css', 'app.css');
console.log('built app.js / app.css  v' + version);

// sw.js の VERSION ＝「バージョン+中身のハッシュ」。中身が変われば必ずインストール版に更新が届く
if (!watch) {
  const hash = createHash('sha256');
  for (const f of ['index.html', 'app.js', 'app.css', 'manifest.webmanifest']) hash.update(readFileSync(f));
  const swVer = `${version}+${hash.digest('hex').slice(0, 8)}`;
  const sw = readFileSync('sw.js', 'utf8');
  const prev = sw.match(/const VERSION = '([^']*)'/)?.[1] || '';
  if (prev !== swVer) {
    writeFileSync('sw.js', sw.replace(/const VERSION = '[^']*'/, `const VERSION = '${swVer}'`));
    console.log(`sw.js VERSION: ${prev} → ${swVer}`);
    if (prev.split('+')[0] === version && prev.includes('+'))
      console.warn(`\n⚠ 中身が変わったのにバージョンが ${version} のままです。配る前に npm run release -- patch（または minor）で上げてください。\n`);
  }
}

// node build.mjs --single <出力先.html> ：1 ファイル版（PWA なし。ダブルクリックで開く用）
const si = process.argv.indexOf('--single');
if (si > 0) {
  const out = process.argv[si + 1] || 'meet-recorder.html';
  const js = readFileSync('app.js', 'utf8').replace(/<\/script/gi, '<\\/script');
  const css = readFileSync('app.css', 'utf8').replace(/<\/style/gi, '<\\/style');
  let html = readFileSync('index.html', 'utf8')
    .replace(/<link rel="manifest"[^>]*>\n?/, '')
    .replace(/<link rel="(icon|apple-touch-icon)"[^>]*>\n?/g, '')
    .replace('<link rel="stylesheet" href="app.css">', () => `<style>${css}</style>`)
    .replace('<script src="app.js" defer></script>', () => '')
    .replace('</body>', () => `<script>${js}</script>\n</body>`);
  writeFileSync(out, html);
  console.log('single file:', out);
}
