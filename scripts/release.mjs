// 版を上げる: npm run release -- patch|minor|major
//   package.json / package-lock.json の version を上げ、CHANGELOG.md の「## 未リリース」に番号と日付を付けてビルドする。
//   「未リリース」が無ければエラー（何が変わったかを書かずに番号だけ上げない）
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { readPkg, unreleasedItems } from './version.mjs';

const kind = process.argv[2];
if (!['patch', 'minor', 'major'].includes(kind)) { console.error('使い方: npm run release -- patch|minor|major'); process.exit(1); }

const pkg = readPkg();
const [a, b, c] = pkg.version.split('.').map(Number);
const next = kind === 'major' ? `${a + 1}.0.0` : kind === 'minor' ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;

const md = readFileSync('CHANGELOG.md', 'utf8');
if (!unreleasedItems(md).length) { console.error('CHANGELOG.md に「## 未リリース」とその下の「- 変更点」を書いてから実行してください。'); process.exit(1); }
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
writeFileSync('CHANGELOG.md', md.replace(/^##\s+未リリース\s*$/m, `## ${next} (${today})`));

// package.json と package-lock.json は npm 自身に書き換えさせる（タグやコミットはしない）
execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['version', next, '--no-git-tag-version'], { stdio: 'inherit', shell: process.platform === 'win32' });
console.log(`${a}.${b}.${c} → ${next}`);
execFileSync(process.execPath, ['build.mjs'], { stdio: 'inherit' });
