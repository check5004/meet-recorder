// 会議名の履歴と入力候補
//   ・録画が終わったとき／名前を変えたときに覚える（localStorage）
//   ・候補は「最近」「よく使う」「単語」。ライブラリにある録画の名前も候補に混ぜる
import { cfg } from './settings.js';
import { LIB } from './library.js';
import { stripEdit } from './naming.js';

const KEY = 'meetRecorder.titleHistory';
const MAX_ITEMS = 200;
const MAX_LEN = 120;

/** @returns {{items: {t:string,n:number,at:number}[], hidden: string[]}} */
function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && Array.isArray(v.items)) return { items: v.items.filter((x) => x && typeof x.t === 'string'), hidden: Array.isArray(v.hidden) ? v.hidden : [] };
  } catch {}
  return { items: [], hidden: [] };
}
function save(d) {
  // 古くて使っていないものから捨てる
  if (d.items.length > MAX_ITEMS) d.items = d.items.sort((a, b) => score(b) - score(a)).slice(0, MAX_ITEMS);
  d.hidden = d.hidden.slice(-MAX_ITEMS);
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch {}
}
const DAY = 86_400_000;
/** よく使う順の点数（回数を重視しつつ、最近のものを少し上げる） */
const score = (x) => x.n + Math.max(0, 1 - (Date.now() - x.at) / (30 * DAY));

export const normTitle = (t) => stripEdit(String(t || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, MAX_LEN);
const key = (t) => t.normalize('NFKC').toLowerCase();

/** 覚えても役に立たない名前（自動で付いた既定名・Meet の会議コードなど） */
function junk(t) {
  if (!t) return true;
  if (t === (cfg.prefix || '会議') || t === '会議' || t === '録画') return true;
  if (/^(Google Meet|Zoom)$/i.test(t)) return true;
  if (/^Meet [a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(t)) return true;
  return false;
}

/** 名前を使ったことを覚える。replace を渡すと、その名前の回数を 1 減らす（付け直したとき） */
export function rememberTitle(title, { replace } = {}) {
  const t = normTitle(title);
  const d = load();
  if (replace != null) {
    const o = normTitle(replace);
    if (o && key(o) !== key(t)) {
      const i = d.items.findIndex((x) => key(x.t) === key(o));
      if (i >= 0 && --d.items[i].n <= 0) d.items.splice(i, 1);
    }
  }
  if (!junk(t) && !(replace != null && key(normTitle(replace)) === key(t))) {
    const x = d.items.find((y) => key(y.t) === key(t));
    if (x) { x.n++; x.at = Date.now(); x.t = t; } else d.items.push({ t, n: 1, at: Date.now() });
    d.hidden = d.hidden.filter((h) => h !== key(t));
  }
  save(d);
}

/** 候補から消す（ライブラリにある録画の名前でも、以後は出さない） */
export function forgetTitle(title) {
  const k = key(normTitle(title));
  const d = load();
  d.items = d.items.filter((x) => key(x.t) !== k);
  if (!d.hidden.includes(k)) d.hidden.push(k);
  save(d);
}

/** 履歴＋ライブラリの名前を合わせた一覧 */
function allTitles() {
  const d = load();
  const map = new Map(d.items.map((x) => [key(x.t), { ...x }]));
  const hidden = new Set(d.hidden);
  for (const e of LIB.values()) {
    const t = normTitle(e.title);
    if (junk(t)) continue;
    const k = key(t);
    if (hidden.has(k)) continue;
    const at = +e.when || 0;
    const x = map.get(k);
    // 履歴に無い名前は、ライブラリにある件数を回数として使う
    if (x) { if (x.fromLib) x.n++; x.at = Math.max(x.at, at); }
    else map.set(k, { t, n: 1, at, fromLib: true });
  }
  return [...map.values()];
}

// 単語の区切り（空白・記号・かっこなど）
const SEP = /[\s\u3000_・･/／|｜、,，.。()（）【】「」『』［］\[\]<>〈〉《》:：;；~〜～+＋&＆#＃!！?？"'“”‘’\-–—]+/u;
const isWord = (w) => [...w].length >= 2 && !/^[\d.:\-_/]+$/.test(w) && !/^\d+(年|月|日|時|分|回)?$/.test(w) && !/^p\d+$/i.test(w);
export const splitWords = (t) => String(t || '').split(SEP).filter(Boolean);

/**
 * 入力候補
 * @param {string} query 今の入力
 * @param {{browse?: boolean}} [o] browse: 入力済みの名前があっても、絞り込まずに一覧を出す（フォーカスした直後）
 * @returns {{ matches: object[], recent: object[], frequent: object[], words: string[] }}
 */
export function suggest(query = '', { browse = false } = {}) {
  const all = allTitles();
  const q = key(query.trim());
  const cur = key(normTitle(query));
  const byRecent = all.slice().sort((a, b) => b.at - a.at);
  const byScore = all.slice().sort((a, b) => score(b) - score(a) || b.at - a.at);

  // 単語：使った回数で重み付け
  const wc = new Map();
  for (const x of all) {
    for (const w of new Set(splitWords(x.t))) {
      if (!isWord(w)) continue;
      const k = key(w), o = wc.get(k);
      wc.set(k, { w, n: (o?.n || 0) + x.n, at: Math.max(o?.at || 0, x.at) });
    }
  }
  const used = new Set(splitWords(query).map(key));
  const last = key(splitWords(query.endsWith(' ') ? '' : query).pop() || '');
  let words = [...wc.values()].filter((x) => !used.has(key(x.w)) || (last && key(x.w) !== last && key(x.w).startsWith(last)));
  // 打ちかけの言葉に続く単語を先に
  // 打ちかけの言葉があれば、それを含む単語だけ（前方一致を先に）
  if (last && !browse) words = words.filter((x) => key(x.w) !== last && key(x.w).includes(last));
  words.sort((a, b) => (last ? (key(b.w).startsWith(last) - key(a.w).startsWith(last)) : 0) || b.n - a.n || b.at - a.at);
  words = words.filter((x) => x.n >= 2 || (last && !browse)).slice(0, 14).map((x) => x.w);

  if (!q || browse) {
    const recent = byRecent.filter((x) => key(x.t) !== cur).slice(0, 3);
    const seen = new Set([cur, ...recent.map((x) => key(x.t))]);
    const frequent = byScore.filter((x) => x.n >= 2 && !seen.has(key(x.t))).slice(0, 5);
    return { matches: [], recent, frequent, words };
  }
  // 入力があるとき：その文字を含む名前（前方一致・単語の頭に一致を上に）
  const rank = (x) => {
    const k = key(x.t);
    if (k === cur) return -1;
    if (k.startsWith(q)) return 3;
    if (splitWords(x.t).some((w) => key(w).startsWith(q))) return 2;
    if (k.includes(q)) return 1;
    // 空白区切りの言葉がすべて含まれる
    const parts = q.split(/\s+/).filter(Boolean);
    return parts.length > 1 && parts.every((p) => k.includes(p)) ? 0.5 : 0;
  };
  const matches = all.map((x) => ({ x, r: rank(x) })).filter((m) => m.r > 0)
    .sort((a, b) => b.r - a.r || score(b.x) - score(a.x) || b.x.at - a.x.at).slice(0, 8).map((m) => m.x);
  return { matches, recent: [], frequent: [], words };
}
