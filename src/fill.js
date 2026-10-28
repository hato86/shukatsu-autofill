// Content script: reads the form on the current page, fills it from the saved profile
// and shows a small panel for fixing guesses. Injected on demand (popup or shortcut).
// It never submits the form.
(function () {
  'use strict';
  const C = globalThis.AutofillCore;
  const self = globalThis.__shukatsuAutofill;
  if (self) { self.lastRun = self.run(); return; }

  const TEXT_TYPES = ['', 'text', 'email', 'tel', 'number', 'date', 'month'];
  const CONTROL = 'input, select, textarea';
  const MAX_ROW_TEXT = 40;

  const state = {
    fields: [],          // [{ els, kind, key, clues, auto, slot, status }]
    profile: {},
    sites: {},
    host: location.hostname,
    filledByUs: new WeakSet(),
    savedOutline: new Map(),
    selected: null,
    panel: null,
  };

  // ---- reading the page -------------------------------------------------------------

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function visible(el) {
    if (el.disabled || el.readOnly) return false;
    if (el.type === 'hidden') return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    // Radios are often visually hidden behind a styled label; keep them if the label shows.
    if (el.type === 'radio' && el.labels && el.labels.length) return el.labels[0].getClientRects().length > 0;
    return el.getClientRects().length > 0;
  }

  // Text of an element without the text of controls inside it (option lists etc.).
  function textOf(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    if (node.matches('select, textarea, script, style, option, button')) return '';
    let s = '';
    for (const c of node.childNodes) s += ' ' + textOf(c);
    return s;
  }
  const hasControl = (node) => node.nodeType === Node.ELEMENT_NODE && (node.matches(CONTROL) || !!node.querySelector(CONTROL));

  // Inline text next to the field, stopping at the previous / next control.
  function adjacentText(el, dir) {
    let out = '';
    let node = el;
    for (let level = 0; level < 2 && node && !out; level++) {
      let sib = dir < 0 ? node.previousSibling : node.nextSibling;
      const parts = [];
      while (sib) {
        if (hasControl(sib)) break;
        parts.push(textOf(sib));
        sib = dir < 0 ? sib.previousSibling : sib.nextSibling;
      }
      out = clean((dir < 0 ? parts.reverse() : parts).join(' '));
      // A wrapper like <span><input></span> has no text of its own; look one level up.
      const parent = node.parentElement;
      if (!parent || parent.querySelectorAll(CONTROL).length > 1 || parent.matches('form, td, dd, fieldset, body')) break;
      node = parent;
    }
    return dir < 0 ? out.slice(-20) : out.slice(0, 10);
  }

  // Heading of the row/section: the nearest earlier sibling without controls at each
  // ancestor level (th for td, dt for dd, label for a div row, legend for a fieldset).
  function rowInfo(el) {
    const texts = [];
    let group = null;
    let node = el;
    for (let level = 0; level < 6 && node && node !== document.body; level++) {
      const parent = node.parentElement;
      if (!parent) break;
      if (level > 0) {
        let sib = node.previousElementSibling;
        for (let k = 0; k < 2 && sib; k++, sib = sib.previousElementSibling) {
          if (hasControl(sib)) break;
          const t = clean(textOf(sib));
          if (t && t.length <= MAX_ROW_TEXT) { texts.push(t); if (!group) group = parent; break; }
        }
      }
      if (parent.tagName === 'FIELDSET') {
        const lg = parent.querySelector(':scope > legend');
        if (lg) { texts.push(clean(textOf(lg))); if (!group) group = parent; }
      }
      if (parent.tagName === 'FORM') break;
      node = parent;
    }
    return { row: texts.slice(0, 3).join(' '), group: group || el.parentElement };
  }

  function ownText(el) {
    const parts = [];
    if (el.labels) for (const l of el.labels) parts.push(textOf(l));
    parts.push(el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder'));
    const by = el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/\s+/)) { const n = document.getElementById(id); if (n) parts.push(textOf(n)); }
    return clean(parts.filter(Boolean).join(' '));
  }

  function optionRange(sel) {
    const nums = [...sel.options].map((o) => Number(String(o.value || o.text).normalize('NFKC').replace(/\D/g, ''))).filter((n) => String(n) !== 'NaN' && n > 0);
    // Only meaningful when most options are numbers (year/month/day lists).
    if (nums.length < 3 || nums.length < sel.options.length - 2) return null;
    return { min: Math.min(...nums), max: Math.max(...nums) };
  }

  function collect() {
    const groups = new Map();
    const fields = [];
    const radioSeen = new Map();
    const seenKeys = new Map();
    for (const el of document.querySelectorAll(CONTROL)) {
      if (el.closest('[data-shukatsu-autofill]')) continue;
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? (el.getAttribute('type') || '').toLowerCase() : tag;
      if (tag === 'input' && type !== 'radio' && !TEXT_TYPES.includes(type)) continue;
      if (!visible(el)) continue;

      if (type === 'radio') {
        const gkey = (el.form ? 'f' : 'd') + ':' + el.name;
        if (el.name && radioSeen.has(gkey)) { radioSeen.get(gkey).els.push(el); continue; }
        const f = { kind: 'radio', els: [el], tag, type };
        if (el.name) radioSeen.set(gkey, f);
        fields.push(f);
        continue;
      }
      fields.push({ kind: tag === 'select' ? 'select' : 'text', els: [el], tag, type });
    }

    for (const f of fields) {
      const el = f.els[0];
      const info = f.kind === 'radio' ? rowInfo(el.closest('label') || el) : rowInfo(el);
      let options = '';
      let range = null;
      if (f.kind === 'select') {
        options = [...el.options].slice(0, 60).map((o) => o.text).join(' ');
        range = optionRange(el);
      } else if (f.kind === 'radio') {
        options = f.els.map((r) => clean([...(r.labels || [])].map(textOf).join(' ')) || r.value).join(' ');
      }
      f.clues = {
        own: f.kind === 'radio' ? '' : ownText(el),
        before: f.kind === 'radio' ? '' : adjacentText(el, -1),
        after: f.kind === 'radio' ? '' : adjacentText(el, 1),
        row: info.row,
        attr: [el.name, el.id].filter(Boolean).join(' '),
        autocomplete: el.getAttribute('autocomplete') || '',
        options, optionRange: range, type: f.type,
      };
      if (!groups.has(info.group)) groups.set(info.group, groups.size);
      f.group = groups.get(info.group);

      // A key that survives reloads: name first, id next, else position among unnamed fields.
      const ident = el.name ? 'n:' + el.name : el.id && !/\d{3,}|^:r/.test(el.id) ? 'i:' + el.id : 'p';
      const idx = seenKeys.get(ident) || 0;
      seenKeys.set(ident, idx + 1);
      f.key = f.tag + ':' + ident + ':' + idx;
    }

    const classified = fields.map((f) => {
      const r = C.classify(f.clues);
      return r ? { base: r.base, part: r.part, group: f.group } : null;
    });
    const slots = C.assignSlots(classified);
    fields.forEach((f, i) => { f.auto = slots[i]; });
    return fields;
  }

  // ---- writing values ---------------------------------------------------------------

  function hintsOf(f) {
    const el = f.els[0];
    return {
      type: f.type,
      placeholder: el.getAttribute('placeholder') || '',
      maxLength: el.maxLength > 0 ? el.maxLength : undefined,
      text: [f.clues.own, f.clues.before, f.clues.after, f.clues.row].join(' '),
    };
  }

  function fire(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  }

  // Frameworks (React etc.) watch the value property on the element; the prototype setter
  // bypasses that wrapper so the framework sees a real change.
  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  }

  function isEmpty(f) {
    const el = f.els[0];
    if (f.kind === 'radio') return !f.els.some((r) => r.checked);
    if (f.kind === 'select') return el.selectedIndex <= 0 || el.value === '';
    return el.value === '';
  }

  // Returns 'filled' | 'nodata' | 'nomatch' | 'kept'.
  function fillField(f, force) {
    if (!f.slot || f.slot === 'skip') return f.slot === 'skip' ? 'skip' : 'unknown';
    const ours = f.els.some((e) => state.filledByUs.has(e));
    if (!force && !ours && !isEmpty(f)) return 'kept';
    const value = C.valueFor(f.slot, state.profile, hintsOf(f));
    if (value == null) return 'nodata';
    const el = f.els[0];
    if (f.kind === 'select') {
      const i = C.matchOption([...el.options].map((o) => ({ value: o.value, text: o.text })), f.slot, value);
      if (i < 0) return 'nomatch';
      setNativeValue(el, el.options[i].value);
      el.selectedIndex = i;
      fire(el);
    } else if (f.kind === 'radio') {
      const opts = f.els.map((r) => ({ value: r.value, text: clean([...(r.labels || [])].map(textOf).join(' ')) }));
      const i = C.matchOption(opts, f.slot, value);
      if (i < 0) return 'nomatch';
      if (!f.els[i].checked) f.els[i].click();
      fire(f.els[i]);
    } else {
      setNativeValue(el, value);
      fire(el);
    }
    f.els.forEach((e) => state.filledByUs.add(e));
    return 'filled';
  }

  const OUTLINE = { filled: '2px solid #1a7f37', nodata: '2px dashed #9a6700', nomatch: '2px dashed #9a6700', unknown: '2px dashed #9a6700' };
  function mark(f) {
    for (const e of f.els) {
      const target = f.kind === 'radio' && e.labels && e.labels[0] ? e.labels[0] : e;
      if (!state.savedOutline.has(target)) state.savedOutline.set(target, [target.style.outline, target.style.outlineOffset]);
      target.style.outline = OUTLINE[f.status] || '';
      target.style.outlineOffset = OUTLINE[f.status] ? '1px' : '';
    }
  }
  function unmarkAll() {
    for (const [t, [o, off]] of state.savedOutline) { t.style.outline = o; t.style.outlineOffset = off; }
    state.savedOutline.clear();
  }

  // ---- storage ----------------------------------------------------------------------

  async function load() {
    const got = await chrome.storage.local.get(['profile', 'sites']);
    state.profile = C.sanitizeProfile(got.profile);
    state.sites = C.sanitizeSites(got.sites);
  }
  async function saveSiteMap() {
    await chrome.storage.local.set({ sites: state.sites });
  }

  // ---- panel ------------------------------------------------------------------------

  const PANEL_CSS = `
    :host { all: initial; }
    .p { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; width: 300px; max-width: calc(100vw - 32px);
      box-sizing: border-box; padding: 14px 16px; border-radius: 12px; background: #fff; color: #1f2328;
      border: 1px solid #d0d7de; box-shadow: 0 8px 24px rgba(0,0,0,.18);
      font: 14px/1.6 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", sans-serif; }
    .hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
    .ttl { font-weight: 700; font-size: 14px; }
    .sum { margin: 0 0 4px; }
    .sum b { font-size: 18px; }
    .note { margin: 0; color: #59636e; font-size: 12px; }
    .sel { margin-top: 10px; padding-top: 10px; border-top: 1px solid #d0d7de; }
    .sel p { margin: 0 0 6px; font-size: 12px; color: #59636e; overflow-wrap: anywhere; }
    select { width: 100%; min-height: 36px; font: inherit; padding: 4px 6px; border-radius: 6px; border: 1px solid #8c959f; background: #fff; color: #1f2328; }
    .row { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
    button { min-height: 36px; min-width: 44px; padding: 0 12px; font: inherit; border-radius: 6px; border: 1px solid #8c959f; background: #f6f8fa; color: #1f2328; cursor: pointer; }
    button:focus-visible, select:focus-visible { outline: 2px solid #0969da; outline-offset: 2px; }
    .x { min-width: 36px; padding: 0; font-size: 18px; line-height: 1; }
    .row span { font-size: 12px; color: #59636e; }
    .msg { margin: 8px 0 0; font-size: 12px; color: #9a6700; }
    .msg:empty { display: none; }
  `;

  function el(tag, attrs, text) {
    const n = document.createElement(tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }

  function buildPanel() {
    const host = el('div', { 'data-shukatsu-autofill': '' });
    // Open mode so the test pages can drive the panel; it only holds item names and counts.
    const root = host.attachShadow({ mode: 'open' });
    const style = el('style', null, PANEL_CSS);
    const box = el('section', { class: 'p', role: 'dialog', 'aria-label': '就活オートフィル' });
    const hd = el('div', { class: 'hd' });
    hd.append(el('span', { class: 'ttl' }, '就活オートフィル'));
    const close = el('button', { class: 'x', type: 'button', 'aria-label': '閉じる' }, '×');
    hd.append(close);
    const sum = el('p', { class: 'sum' });
    const note = el('p', { class: 'note' }, '送信の前に、入った内容を見直してください。枠が点線の欄は入っていません。');
    const sel = el('div', { class: 'sel' });
    const selInfo = el('p', null, '直したい欄をクリックすると、ここで入れる項目を選べます。');
    const select = el('select', { 'aria-label': '選んだ欄に入れる項目' });
    select.disabled = true;
    select.append(el('option', { value: '' }, '（自動で判定）'));
    select.append(el('option', { value: 'skip' }, '入れない'));
    for (const k of Object.keys(C.SLOTS)) select.append(el('option', { value: k }, C.SLOTS[k]));
    sel.append(selInfo, select);
    const row = el('div', { class: 'row' });
    const reset = el('button', { type: 'button' }, 'リセット');
    row.append(reset, el('span', null, 'このサイトで選び直した項目を消します'));
    const msg = el('p', { class: 'msg', role: 'status' });
    box.append(hd, sum, note, sel, row, msg);
    root.append(style, box);

    close.addEventListener('click', closePanel);
    select.addEventListener('change', () => onPick(select.value));
    reset.addEventListener('click', onReset);
    return { host, sum, selInfo, select, msg };
  }

  function showPanel() {
    if (!state.panel) {
      state.panel = buildPanel();
      document.addEventListener('focusin', onFocus, true);
    }
    if (!state.panel.host.isConnected) document.documentElement.append(state.panel.host);
    const filled = state.fields.filter((f) => f.status === 'filled').length;
    const missed = state.fields.filter((f) => f.status !== 'filled' && f.status !== 'skip' && f.status !== 'kept').length;
    const sum = state.panel.sum;
    sum.textContent = '';
    sum.append(el('b', null, String(filled)), document.createTextNode(' 欄に入れました'));
    if (missed) sum.append(document.createTextNode('（入らなかった欄 ' + missed + '）'));
  }

  function closePanel() {
    unmarkAll();
    document.removeEventListener('focusin', onFocus, true);
    if (state.panel) state.panel.host.remove();
    state.panel = null;
    state.selected = null;
  }

  function onFocus(e) {
    const f = state.fields.find((x) => x.els.includes(e.target));
    if (!f || !state.panel) return;
    state.selected = f;
    const p = state.panel;
    const label = clean([f.clues.row, f.clues.own || f.clues.before].join(' ')).slice(0, 40) || '（見出しのない欄）';
    const now = f.slot && f.slot !== 'skip' ? C.SLOTS[f.slot] : f.slot === 'skip' ? '入れない' : 'わからない';
    p.selInfo.textContent = '選んだ欄: ' + label + ' → ' + now;
    p.select.disabled = false;
    const saved = (state.sites[state.host] || {})[f.key];
    p.select.value = saved || '';
  }

  async function onPick(value) {
    const f = state.selected;
    if (!f) return;
    const map = state.sites[state.host] || (state.sites[state.host] = {});
    if (value) map[f.key] = value; else delete map[f.key];
    if (!Object.keys(map).length) delete state.sites[state.host];
    f.slot = value || f.auto;
    if (f.slot === 'skip' && f.els.some((e) => state.filledByUs.has(e))) clearField(f);
    f.status = fillField(f, true);
    mark(f);
    showPanel();
    onFocus({ target: f.els[0] });
    try {
      await saveSiteMap();
      state.panel.msg.textContent = '';
    } catch (err) {
      state.panel.msg.textContent = '保存できませんでした。次に開いたときは元に戻ります。（' + (err && err.message || err) + '）';
    }
  }

  function clearField(f) {
    if (f.kind === 'radio') { f.els.forEach((r) => { r.checked = false; }); return; }
    const e = f.els[0];
    if (f.kind === 'select') { e.selectedIndex = 0; } else { setNativeValue(e, ''); }
    fire(e);
  }

  async function onReset() {
    delete state.sites[state.host];
    try {
      await saveSiteMap();
      state.panel.msg.textContent = '';
    } catch (err) {
      state.panel.msg.textContent = '消せませんでした。（' + (err && err.message || err) + '）';
      return;
    }
    await run();
  }

  // ---- main -------------------------------------------------------------------------

  async function run() {
    try {
      await load();
    } catch (err) {
      state.fields = [];
      showPanel();
      state.panel.msg.textContent = 'プロフィールを読み込めませんでした。（' + (err && err.message || err) + '）';
      return;
    }
    unmarkAll();
    state.fields = collect();
    // Frames without any form fields stay silent so iframes (ads etc.) show no panel.
    if (!state.fields.length) return;
    const siteMap = state.sites[state.host] || {};
    for (const f of state.fields) {
      f.slot = siteMap[f.key] || f.auto;
      f.status = fillField(f, false);
      if (f.status !== 'kept') mark(f);
    }
    showPanel();
    if (!Object.keys(state.profile).length) {
      state.panel.msg.textContent = 'プロフィールがまだありません。ツールバーの拡張機能ボタンから登録してください。';
    }
    return state.fields.map((f) => ({ key: f.key, slot: f.slot, status: f.status }));
  }

  globalThis.__shukatsuAutofill = { run };
  globalThis.__shukatsuAutofill.lastRun = run();
})();
