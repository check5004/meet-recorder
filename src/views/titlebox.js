// 会議名の入力欄（フォーカスすると、最近の名前・よく使う名前・単語の候補を出す）
import { h, icon, fill } from '../util.js';
import { suggest, forgetTitle, splitWords } from '../titles.js';

/**
 * @param {object} o
 * @param {string} [o.value]
 * @param {string} [o.placeholder]
 * @param {string} [o.cls] input の class
 * @param {() => string|null} [o.getAuto] 「録っている画面の名前」など、履歴以外の候補
 * @param {(v: string) => void} [o.onInput] 値が変わるたび
 * @param {(v: string) => void} [o.onCommit] Enter・候補の決定・フォーカスが外れたとき
 */
/** 一致した部分を強調 */
function mark(text, q) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return text;
  return [text.slice(0, i), h('mark', null, text.slice(i, i + q.length)), text.slice(i + q.length)];
}

export function titleBox({ value = '', placeholder = '会議名', cls = 'input xl', getAuto, onInput, onCommit } = {}) {
  const input = h('input', { type: 'text', class: cls, value, placeholder, autocomplete: 'off', spellcheck: false, role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false' });
  const panel = h('div', { class: 'tb-panel', popover: 'manual', role: 'listbox' });
  const el = h('div', { class: 'title-box' }, input, panel);
  let open = false, items = [], active = -1, noOpenOnce = false, committed = value, typed = false;

  const changed = () => { onInput?.(input.value); };
  const commit = () => { if (input.value !== committed) { committed = input.value; onCommit?.(input.value); } };

  function place() {
    if (!el.isConnected) { hide(); return; }
    const r = input.getBoundingClientRect();
    const w = Math.max(r.width, 340);
    const left = Math.min(r.left, innerWidth - w - 8);
    const below = innerHeight - r.bottom - 12, above = r.top - 12;
    const up = below < 220 && above > below;
    Object.assign(panel.style, {
      left: Math.max(8, left) + 'px', width: Math.min(w, innerWidth - 16) + 'px',
      top: up ? '' : r.bottom + 4 + 'px', bottom: up ? innerHeight - r.top + 4 + 'px' : '',
      maxHeight: Math.max(160, Math.min(440, up ? above : below)) + 'px',
    });
  }
  function show() {
    if (!el.isConnected) return;
    render();
    if (!items.length) { hide(); return; }
    if (!open) { try { panel.showPopover(); } catch {} open = true; input.setAttribute('aria-expanded', 'true'); addEventListener('resize', place); addEventListener('scroll', place, true); }
    place();
  }
  function hide() {
    if (open) { try { panel.hidePopover(); } catch {} }
    open = false; active = -1; input.setAttribute('aria-expanded', 'false');
    removeEventListener('resize', place); removeEventListener('scroll', place, true);
  }

  /** 候補を選んだとき：名前なら置き換え、単語なら今の入力に足す */
  function pick(it) {
    if (it.kind === 'word') {
      const v = input.value;
      const lastTok = v.endsWith(' ') ? '' : (splitWords(v).pop() || '');
      let nv;
      if (lastTok && v.endsWith(lastTok) && it.text.toLowerCase().startsWith(lastTok.toLowerCase()) && it.text !== lastTok) nv = v.slice(0, v.length - lastTok.length) + it.text;
      else nv = (v.trim() ? v.replace(/\s+$/, '') + ' ' : '') + it.text;
      input.value = nv + ' ';
      typed = true; changed();
      input.focus(); input.setSelectionRange(input.value.length, input.value.length);
      show();
    } else {
      input.value = it.text;
      changed(); commit();
      input.focus(); input.setSelectionRange(input.value.length, input.value.length);
      hide();
    }
  }
  function setActive(i) {
    active = i;
    items.forEach((it, j) => it.el.classList.toggle('on', j === i));
    if (i >= 0) { items[i].el.scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', items[i].el.id); }
    else input.removeAttribute('aria-activedescendant');
  }

  let uid = 0;
  function render() {
    const q = input.value;
    // フォーカスした直後（まだ打っていない）は、入っている名前で絞り込まずに一覧を出す
    const s = suggest(q, { browse: !typed });
    items = [];
    const row = (text, kind, meta, removable) => {
      const it = { text, kind };
      const del = removable ? h('button', { class: 'tb-del', title: '候補から消す', tabIndex: -1, onPointerdown: (e) => { e.preventDefault(); e.stopPropagation(); forgetTitle(text); show(); } }, icon('x', 13)) : null;
      it.el = h('div', { class: 'tb-item', id: 'tb' + (++uid), role: 'option', onPointerdown: (e) => { e.preventDefault(); }, onClick: () => pick(it) },
        icon(kind === 'auto' ? 'tab' : kind === 'recent' ? 'clock' : kind === 'freq' ? 'star' : 'search', 15),
        h('span', { class: 'tb-text' }, kind === 'match' ? mark(text, q.trim()) : text), meta ? h('span', { class: 'tb-meta' }, meta) : null, del);
      items.push(it);
      return it.el;
    };
    const sec = (label, rows) => rows.length ? h('div', { class: 'tb-sec' }, h('div', { class: 'tb-head' }, label), rows) : null;
    const auto = getAuto?.();
    const autoRow = auto && auto !== q.trim() && (!q.trim() || auto.toLowerCase().includes(q.trim().toLowerCase())) ? row(auto, 'auto', '録っている画面の名前') : null;
    const times = (x) => x.n >= 2 ? `${x.n} 回` : null;
    const when = (x) => { if (!x.at) return null; const d = new Date(x.at); return `${d.getMonth() + 1}/${d.getDate()}`; };
    // 上から順に並べる（↑↓ の順番＝画面の順番）
    const secMatch = sec('候補', s.matches.map((x) => row(x.t, 'match', when(x), true)));
    const secRecent = sec('最近', s.recent.map((x) => row(x.t, 'recent', when(x), true)));
    const secFreq = sec('よく使う', s.frequent.map((x) => row(x.t, 'freq', times(x), true)));
    const chips = s.words.map((w) => {
      const it = { text: w, kind: 'word' };
      it.el = h('button', { class: 'tb-chip', id: 'tb' + (++uid), tabIndex: -1, role: 'option', onPointerdown: (e) => e.preventDefault(), onClick: () => pick(it) }, '＋', w);
      items.push(it);
      return it.el;
    });
    fill(panel,
      autoRow ? sec('この画面から', [autoRow]) : null,
      secMatch, secRecent, secFreq,
      chips.length ? h('div', { class: 'tb-sec' }, h('div', { class: 'tb-head' }, 'よく使う単語', h('small', null, '押すと名前に足します')), h('div', { class: 'tb-chips' }, chips)) : null,
      items.length ? h('div', { class: 'tb-foot' }, '↑↓ で選ぶ・Enter で決定・Esc で閉じる') : null);
    active = -1;
  }

  input.addEventListener('focus', () => { if (noOpenOnce) { noOpenOnce = false; return; } typed = false; show(); });
  input.addEventListener('pointerdown', () => { if (document.activeElement === input && !open) { typed = false; setTimeout(show); } });
  input.addEventListener('input', () => { typed = true; changed(); show(); });
  input.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== input) { hide(); commit(); } }); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // 日本語入力の変換中は触らない
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { typed = false; show(); if (open) setActive(e.key === 'ArrowDown' ? 0 : items.length - 1); return; }
      const n = items.length; if (!n) return;
      setActive(e.key === 'ArrowDown' ? (active + 1) % n : (active <= 0 ? n - 1 : active - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && active >= 0) pick(items[active]);
      else { hide(); commit(); }
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); e.stopPropagation(); hide(); }
    } else if (e.key === 'Tab') hide();
  });

  return {
    el, input,
    get value() { return input.value; },
    setValue(v) { input.value = v; committed = v; if (open) show(); },
    setPlaceholder(p) { input.placeholder = p; },
    /** 候補を開かずにフォーカスする（ダイアログを開いたときなど） */
    focus({ select = false, open: o = true } = {}) { if (!o) noOpenOnce = true; input.focus(); if (select) input.select(); if (!o) noOpenOnce = false; },
    /** 画面を描き直す前に呼んで、描き直したあとに戻す（入力中のフォーカスと候補を保つ） */
    saveState() { return document.activeElement === input ? { s: input.selectionStart, e: input.selectionEnd, open } : null; },
    restoreState(st) {
      if (!st || !input.isConnected) return;
      noOpenOnce = true; input.focus(); noOpenOnce = false;
      try { input.setSelectionRange(st.s, st.e); } catch {}
      open = false; // DOM から外れた時点で候補は閉じている
      if (st.open) show();
    },
    close: hide,
  };
}
