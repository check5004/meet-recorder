// ビルド: node build.mjs  （src/ → app.js / app.css）
import { build } from 'esbuild';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--dev');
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
});
copyFileSync('src/styles.css', 'app.css');
console.log('built app.js / app.css');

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
