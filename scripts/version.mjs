// バージョンの読み取り：package.json の version と CHANGELOG.md
import { readFileSync } from 'node:fs';

export const readPkg = () => JSON.parse(readFileSync('package.json', 'utf8'));

/** CHANGELOG.md を [{ v, date, items[] }] に（「## 未リリース」は含めない） */
export function parseChangelog(text = readFileSync('CHANGELOG.md', 'utf8')) {
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^##\s+(\d+\.\d+\.\d+)\s*\((\d{4}-\d{2}-\d{2})\)\s*$/);
    if (m) { cur = { v: m[1], date: m[2], items: [] }; out.push(cur); continue; }
    if (/^##\s/.test(line)) { cur = null; continue; }
    const it = line.match(/^\s*-\s+(.+)$/);
    if (cur && it) cur.items.push(it[1].replace(/\*\*(.+?)\*\*/g, '$1').trim());
  }
  return out;
}

/** 「## 未リリース」の項目 */
export function unreleasedItems(text = readFileSync('CHANGELOG.md', 'utf8')) {
  const m = text.match(/^##\s+未リリース\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
  return m ? m[1].split(/\r?\n/).filter((l) => /^\s*-\s+/.test(l)).map((l) => l.replace(/^\s*-\s+/, '').trim()) : [];
}

export const cmpVer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
