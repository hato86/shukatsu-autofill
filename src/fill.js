// Content script: reads the form on the current page, fills it from the saved profile
// and shows a small panel for fixing guesses. Injected on demand (popup or shortcut).
// It never submits the form.
(function () {
  'use strict';
  const C = globalThis.AutofillCore;

  // Personal data goes only into frames whose ancestors all share their origin;
  // an ad or widget iframe from another origin is left alone.
  if (window !== window.top) {
    const ao = location.ancestorOrigins;
    if (!ao || !ao.length || [...ao].some((o) => o !== location.origin)) return;
  }

  const self = globalThis.__shukatsuAutofill;
  if (self && typeof self.run === 'function') { self.lastRun = self.run(); return; }

  // Test pages load this file next to a fake chrome API, without an isolated world. In the
  // extension `chrome` is the isolated world's own object, which a page cannot change.
  const TEST = !!(globalThis.chrome && globalThis.chrome.__fake === true);

  const TEXT_TYPES = ['', 'text', 'email', 'tel', 'number', 'date', 'month'];
  const CONTROL = 'input, select, textarea';
  const MAX_ROW_TEXT = 40;
  const MIN_SIZE = 8;
  const MISSED = ['unknown', 'nodata', 'nomatch', 'toolong'];
  // Only units count as text after a field; anything longer is usually the next field's label.
  const UNIT = /^(年|月|日|歳|才|〒|[-－ー〜~])/;

  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  const state = {
    fields: [],          // [{ els, kind, tag, type, key, clues, auto, slot, mapped, run, status }]
    profile: {},
    sites: {},
    host: location.hostname,
    filled: new WeakMap(), // first element -> value we put in; a different value is the user's
    savedOutline: new Map(),
    selected: null,
    panel: null,
    collapsed: null,
  };

  // ---- reading the page -------------------------------------------------------------

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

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

  // A field counts only if the user can see it, so a page cannot collect data through
  // fields that are transparent, off the page, clipped, tiny, filtered or covered.
  // Hiding tricks cannot all be listed; anything this cannot confirm counts as hidden.
  function shown(el, hitTargets) {
    if (el.closest('[inert], [aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < MIN_SIZE || r.height < MIN_SIZE) return false;
    const de = document.documentElement;
    const docW = Math.max(de.scrollWidth, innerWidth), docH = Math.max(de.scrollHeight, innerHeight);
    if (r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || r.left + scrollX >= docW || r.top + scrollY >= docH) return false;
    let opacity = 1;
    for (let n = el; n && n.nodeType === Node.ELEMENT_NODE; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility !== 'visible') return false;
      // Nested opacities multiply: .2 three times is .008.
      opacity *= Number(cs.opacity);
      if (opacity < 0.1) return false;
      if (cs.filter && cs.filter !== 'none') return false;
      if ((cs.maskImage && cs.maskImage !== 'none') || (cs.webkitMaskImage && cs.webkitMaskImage !== 'none')) return false;
      if (cs.clipPath && cs.clipPath !== 'none') return false;
      if (cs.clip && cs.clip !== 'auto') return false;
      if (n !== el && n !== document.body && n !== de && /hidden|clip/.test(cs.overflowX + ' ' + cs.overflowY)) {
        const p = n.getBoundingClientRect();
        if (Math.min(r.right, p.right) - Math.max(r.left, p.left) < MIN_SIZE ||
            Math.min(r.bottom, p.bottom) - Math.max(r.top, p.top) < MIN_SIZE) return false;
      }
    }
    // A text box whose text cannot be seen (transparent or tiny letters) is hidden too.
    if (el.matches('input:not([type="radio"]), select, textarea')) {
      const cs = getComputedStyle(el);
      if (alpha(cs.color) < 0.1 || parseFloat(cs.fontSize) < 6) return false;
    }
    return !covered(el, hitTargets);
  }

  function alpha(color) {
    const m = String(color).match(/rgba?\(([^)]+)\)/);
    if (!m) return 1;
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    return parts.length >= 4 ? Number(parts[3]) : 1;
  }

  // Covered by another element (our own panel counts as a cover too: the user cannot see
  // what is under it). elementFromPoint only sees the viewport, so a field below the fold
  // is scrolled to and back within the same task (nothing is painted in between). A field
  // that cannot be brought on screen at all (fixed below the viewport) counts as hidden.
  function covered(el, hitTargets) {
    const probe = () => {
      const r = el.getBoundingClientRect();
      let onScreen = 0, hit = 0;
      for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.3], [0.8, 0.3], [0.2, 0.7], [0.8, 0.7]]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        onScreen++;
        const top = document.elementFromPoint(x, y);
        if (top && hitTargets.some((t) => t === top || t.contains(top)) && !ghostAt(x, y, el)) hit++;
      }
      return { onScreen, hit };
    };
    let res = probe();
    if (res.onScreen === 0) {
      // Remember every scroll position scrollIntoView may change, then put them back.
      const saved = [];
      for (let n = el.parentElement; n; n = n.parentElement) if (n.scrollTop || n.scrollLeft || n.scrollHeight > n.clientHeight) saved.push([n, n.scrollLeft, n.scrollTop]);
      const sx = scrollX, sy = scrollY;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      res = probe();
      for (const [n, l, t] of saved) { n.scrollLeft = l; n.scrollTop = t; }
      window.scrollTo({ left: sx, top: sy, behavior: 'instant' });
    }
    return res.onScreen === 0 || res.hit === 0;
  }

  // elementFromPoint looks straight through pointer-events:none, so an opaque box with it
  // can cover a field unseen by the hit test. These boxes are listed once per collect().
  let ghosts = [];
  function findGhosts() {
    const out = [];
    for (const n of document.body ? document.body.querySelectorAll('*') : []) {
      if (n.matches(CONTROL)) continue;
      const cs = getComputedStyle(n);
      if (cs.pointerEvents !== 'none' || cs.visibility !== 'visible' || Number(cs.opacity) < 0.5) continue;
      if (alpha(cs.backgroundColor) < 0.5 && cs.backgroundImage === 'none') continue;
      const r = n.getBoundingClientRect();
      if (r.width < MIN_SIZE || r.height < MIN_SIZE) continue;
      out.push(n);
    }
    return out;
  }
  function ghostAt(x, y, field) {
    return ghosts.some((g) => {
      if (g.contains(field)) return false; // a background behind the field, not a cover
      const r = g.getBoundingClientRect();
      return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    });
  }

  function usable(el) {
    if (el.disabled || el.readOnly || el.type === 'hidden') return false;
    const labels = [...(el.labels || [])];
    // Styled radios hide the real input; then the label is what the user sees. For other
    // fields the box itself must be on top: a label stretched over it is a cover.
    if (el.type === 'radio') return shown(el, [el, ...labels]) || labels.some((l) => shown(l, [l, el]));
    return shown(el, [el]);
  }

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

  // Cell positions of a table, with rowspan/colspan expanded (cached per collect()).
  let grids = new WeakMap();
  function tableGrid(table) {
    let g = grids.get(table);
    if (g) return g;
    const grid = [], pos = new Map();
    [...table.rows].slice(0, 300).forEach((tr, r) => {
      grid[r] = grid[r] || [];
      let c = 0;
      for (const cell of tr.cells) {
        while (grid[r][c]) c++;
        const rs = Math.min(Math.max(cell.rowSpan || 1, 1), 50), cs = Math.min(Math.max(cell.colSpan || 1, 1), 50);
        for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) (grid[r + i] = grid[r + i] || [])[c + j] = cell;
        pos.set(cell, { r, c });
        c += cs;
      }
    });
    g = { grid, pos };
    grids.set(table, g);
    return g;
  }

  // Headings of a table cell: the cells to its left up to the previous field (rowspan
  // headings included), then the nearest heading row above in the same column, so that
  // "現住所 | 帰省先" side by side and rowspan blocks are told apart.
  function tableHeadings(cell) {
    const { grid, pos } = tableGrid(cell.closest('table'));
    const p = pos.get(cell);
    if (!p) return [];
    const out = [];
    let prev = null;
    for (let c = p.c - 1; c >= 0; c--) {
      const x = grid[p.r][c];
      if (!x || x === prev) continue;
      prev = x;
      if (hasControl(x)) break;
      const t = clean(textOf(x));
      if (t && t.length <= MAX_ROW_TEXT) out.push(t);
    }
    for (let r = p.r - 1; r >= 0; r--) {
      const x = grid[r] && grid[r][p.c];
      if (!x || x === cell) continue;
      if (x.tagName === 'TH' && !hasControl(x)) {
        const t = clean(textOf(x));
        if (t && t.length <= MAX_ROW_TEXT) out.push(t);
        break;
      }
    }
    return out;
  }

  // Heading of the row/section: table headings, then the nearest earlier sibling without
  // controls at each ancestor level (dt for dd, label for a div row, legend for a fieldset).
  function rowInfo(el) {
    const texts = [];
    let group = null;
    let node = el;
    const cell = el.closest('td, th');
    if (cell && cell.closest('table')) {
      texts.push(...tableHeadings(cell));
      group = cell;
      node = cell.closest('table');
    }
    for (let level = 0; level < 6 && node && node !== document.body; level++) {
      const parent = node.parentElement;
      if (!parent) break;
      if (node !== el) {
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
    return { row: texts.slice(0, 3).join(' '), near: texts[0] || '', group: group || el.parentElement };
  }

  function labelText(el) {
    const parts = [];
    if (el.labels) for (const l of el.labels) parts.push(textOf(l));
    parts.push(el.getAttribute('aria-label'));
    const by = el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/\s+/)) { const n = document.getElementById(id); if (n) parts.push(textOf(n)); }
    return clean(parts.filter(Boolean).join(' '));
  }

  function radioText(r) {
    return clean([...(r.labels || [])].map(textOf).join(' ')) || adjacentText(r, 1) || r.value;
  }

  function optionRange(sel) {
    const nums = [...sel.options].map((o) => Number(String(o.value || o.text).normalize('NFKC').replace(/\D/g, ''))).filter((n) => String(n) !== 'NaN' && n > 0);
    // Only meaningful when most options are numbers (year/month/day lists).
    if (nums.length < 3 || nums.length < sel.options.length - 2) return null;
    return { min: Math.min(...nums), max: Math.max(...nums) };
  }

  const formOf = (el) => el.form || el.closest('form') || null;

  // The form being worked on: the one with the focused field, else the one with the most
  // recognised fields. Other forms on the page (newsletter, search, hidden traps) are left alone.
  function chooseScope(fields, classified) {
    const active = document.activeElement;
    const focused = fields.find((f) => f.els.includes(active));
    if (focused) return formOf(focused.els[0]);
    const count = new Map();
    fields.forEach((f, i) => {
      if (!classified[i]) return;
      const form = formOf(f.els[0]);
      count.set(form, (count.get(form) || 0) + 1);
    });
    let best = null, most = 0;
    for (const [form, n] of count) if (n > most) { best = form; most = n; }
    return best;
  }

  function collect() {
    grids = new WeakMap();
    ghosts = findGhosts();
    let fields = [];
    const radioGroups = new Map();
    for (const el of document.querySelectorAll(CONTROL)) {
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? (el.getAttribute('type') || '').toLowerCase() : tag;
      if (tag === 'input' && type !== 'radio' && !TEXT_TYPES.includes(type)) continue;
      if (!usable(el)) continue;
      if (type === 'radio') {
        // Same name in the same form is one group; unnamed radios group by their parent.
        const owner = el.name ? (el.form || document) : el.parentElement;
        const byName = radioGroups.get(owner) || new Map();
        radioGroups.set(owner, byName);
        const g = byName.get(el.name);
        if (g) { g.els.push(el); continue; }
        const f = { kind: 'radio', els: [el], tag, type };
        byName.set(el.name, f);
        fields.push(f);
        continue;
      }
      fields.push({ kind: tag === 'select' ? 'select' : 'text', els: [el], tag, type });
    }

    const groups = new Map();
    for (const f of fields) {
      const el = f.els[0];
      const info = rowInfo(f.kind === 'radio' ? (el.closest('label') || el) : el);
      const label = f.kind === 'radio' ? '' : labelText(el);
      let options = '', range = null;
      if (f.kind === 'select') {
        options = [...el.options].slice(0, 60).map((o) => o.text).join(' ');
        range = optionRange(el);
      } else if (f.kind === 'radio') {
        options = f.els.map(radioText).join(' ');
      }
      const after = f.kind === 'radio' ? '' : adjacentText(el, 1);
      f.clues = {
        own: f.kind === 'radio' ? '' : clean([label, el.getAttribute('title'), el.getAttribute('placeholder')].join(' ')),
        // With a real label, the text before the box is usually the previous field's leftovers.
        before: f.kind === 'radio' || label ? '' : adjacentText(el, -1),
        after: UNIT.test(after) ? after.match(UNIT)[0] : '',
        row: info.row, near: info.near,
        attr: [el.name, el.id].filter(Boolean).join(' '),
        autocomplete: el.getAttribute('autocomplete') || '',
        options, optionRange: range, type: f.type,
      };
      if (!groups.has(info.group)) groups.set(info.group, groups.size);
      f.group = groups.get(info.group);
    }

    let classified = fields.map((f) => C.classify(f.clues));
    const scope = chooseScope(fields, classified);
    const keep = fields.map((f) => formOf(f.els[0]) === scope);
    fields = fields.filter((_, i) => keep[i]);
    classified = classified.filter((_, i) => keep[i]).map((r, i) => (r ? { base: r.base, part: r.part, group: fields[i].group } : null));

    const slots = C.assignSlots(classified);
    const runs = C.runIds(classified);
    const keys = C.fieldKeys(fields.map((f) => ({
      tag: f.tag, name: f.els[0].name, id: f.els[0].id, path: location.pathname,
      label: [f.clues.near, f.clues.own, f.clues.before].join(' '),
    })));
    fields.forEach((f, i) => { f.auto = slots[i]; f.run = runs[i]; f.key = keys[i]; });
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

  function current(f) {
    if (f.kind === 'radio') { const i = f.els.findIndex((r) => r.checked); return i < 0 ? '' : i + ':' + f.els[i].value; }
    return f.els[0].value;
  }
  function isEmpty(f) {
    const el = f.els[0];
    if (f.kind === 'radio') return !f.els.some((r) => r.checked);
    if (f.kind === 'select') return el.selectedIndex <= 0 || el.value === '';
    return el.value.trim() === '';
  }
  // Ours only while it still holds what we put in (decision B: a value the user changed stays).
  const isOurs = (f) => state.filled.has(f.els[0]) && state.filled.get(f.els[0]) === current(f);

  // Returns 'filled' | 'unknown' | 'skip' | 'nodata' | 'nomatch' | 'toolong'.
  function fillField(f) {
    if (f.slot === 'skip') return 'skip';
    if (!f.slot) return 'unknown';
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
      const i = C.matchOption(f.els.map((r) => ({ value: r.value, text: radioText(r) })), f.slot, value);
      if (i < 0) return 'nomatch';
      if (!f.els[i].checked) f.els[i].click();
      fire(f.els[i]);
    } else {
      // Decision C: a value that does not fit is not cut short; the field is left for the user.
      if (el.maxLength > 0 && value.length > el.maxLength) return 'toolong';
      setNativeValue(el, value);
      fire(el);
    }
    state.filled.set(el, current(f));
    return 'filled';
  }

  function clearField(f) {
    if (f.kind === 'radio') f.els.forEach((r) => { r.checked = false; });
    else if (f.kind === 'select') f.els[0].selectedIndex = 0;
    else setNativeValue(f.els[0], '');
    fire(f.els[0]);
    state.filled.delete(f.els[0]);
  }

  const OUTLINE = { filled: '2px solid #1a7f37', unknown: '2px dashed #9a6700', nodata: '2px dashed #9a6700', nomatch: '2px dashed #9a6700', toolong: '2px dashed #9a6700' };
  // !important so a page cannot hide which fields were filled (outline:none!important).
  const OUTLINE_PROPS = ['outline', 'outline-offset'];
  function mark(f) {
    for (const e of f.els) {
      const target = f.kind === 'radio' && e.labels && e.labels[0] ? e.labels[0] : e;
      if (!state.savedOutline.has(target)) {
        state.savedOutline.set(target, OUTLINE_PROPS.map((p) => [p, target.style.getPropertyValue(p), target.style.getPropertyPriority(p)]));
      }
      if (OUTLINE[f.status]) {
        target.style.setProperty('outline', OUTLINE[f.status], 'important');
        target.style.setProperty('outline-offset', '1px', 'important');
      } else {
        for (const [p, v, prio] of state.savedOutline.get(target)) target.style.setProperty(p, v, prio);
      }
    }
  }
  function unmarkAll() {
    for (const [t, props] of state.savedOutline) for (const [p, v, prio] of props) t.style.setProperty(p, v, prio);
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
    .p { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; width: 320px; max-width: calc(100vw - 32px);
      max-height: calc(100vh - 32px); overflow: auto; box-sizing: border-box; padding: 10px 14px 14px; border-radius: 12px;
      background: #fff; color: #1f2328; border: 1px solid #d0d7de; box-shadow: 0 8px 24px rgba(0,0,0,.18);
      font: 14px/1.6 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", sans-serif; }
    .p.small { width: auto; padding: 8px 10px 8px 14px; }
    .hd { display: flex; align-items: center; gap: 8px; }
    .ttl { font-weight: 700; font-size: 14px; white-space: nowrap; }
    .short { display: none; font-size: 13px; white-space: nowrap; }
    .small .short { display: inline; }
    .small .body { display: none; }
    .sp { flex: 1; }
    .sum { margin: 6px 0 0; }
    .sum b { font-size: 18px; margin: 0 2px; }
    .note { margin: 6px 0 0; color: #59636e; font-size: 12px; }
    details { margin-top: 6px; font-size: 13px; }
    summary { cursor: pointer; color: #0969da; }
    ul { margin: 4px 0 0; padding-left: 18px; color: #1f2328; }
    .sel { margin-top: 10px; padding-top: 10px; border-top: 1px solid #d0d7de; }
    .selinfo { margin: 0 0 6px; font-size: 12px; color: #1f2328; white-space: pre-line; overflow-wrap: anywhere; }
    select { width: 100%; min-height: 36px; font: inherit; padding: 4px 6px; border-radius: 6px; border: 1px solid #8c959f; background: #fff; color: #1f2328; }
    .row { display: flex; gap: 8px; margin-top: 8px; align-items: center; }
    .row span { font-size: 12px; color: #59636e; }
    button { flex: none; min-height: 36px; min-width: 44px; padding: 0 12px; font: inherit; border-radius: 6px; border: 1px solid #8c959f; background: #f6f8fa; color: #1f2328; cursor: pointer; }
    button[aria-disabled="true"] { color: #59636e; cursor: default; }
    button:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid #0969da; outline-offset: 2px; }
    .x { min-width: 36px; padding: 0; font-size: 18px; line-height: 1; }
    .p { pointer-events: auto; }
    .msg { margin: 8px 0 0; font-size: 12px; color: #9a6700; }
    .msg:empty { display: none; }
  `;

  const DEFAULT_SELINFO = '直したい欄をクリックすると、その欄に入れる項目をここで選べます。';
  const REASON = {
    filled: (f) => '入れた項目: ' + C.SLOTS[f.slot],
    unknown: () => '何の項目か判定できませんでした。下で選ぶと入ります。',
    nodata: (f) => '「' + C.SLOTS[f.slot] + '」がプロフィールに登録されていません。',
    nomatch: (f) => '「' + C.SLOTS[f.slot] + '」に合う選択肢がありませんでした。',
    toolong: (f) => '文字数の上限（' + f.els[0].maxLength + '字）を超えるので入れていません。',
    kept: () => '元から入っていたので触っていません。',
    skip: () => '「入れない」にしています。',
  };

  function el(tag, attrs, text) {
    const n = document.createElement(tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }
  // Every control in the panel acts only on real user input; a page can dispatch
  // synthetic events at any element it can reach.
  const trusted = (fn) => (e) => { if (e.isTrusted) fn(e); };

  // The host element sits in the page's DOM, so page CSS can style it. Inline !important
  // pins it to a zero-size box: the page cannot hide it, or blow it up into a cover over
  // its own trap fields. The visible panel (.p) lives in the closed root, out of reach.
  const HOST_STYLE = {
    display: 'block', position: 'fixed', top: 'auto', left: 'auto', right: '0', bottom: '0',
    width: '0', height: '0', margin: '0', padding: '0', border: '0', background: 'transparent',
    transform: 'none', filter: 'none', opacity: '1', visibility: 'visible', 'clip-path': 'none',
    'pointer-events': 'none', 'z-index': '2147483647', overflow: 'visible',
  };

  function buildPanel() {
    const host = el('div', { 'data-shukatsu-autofill': '' });
    for (const k in HOST_STYLE) host.style.setProperty(k, HOST_STYLE[k], 'important');
    // Closed, so page scripts cannot reach the panel. Test pages keep it open to read it.
    const root = host.attachShadow({ mode: TEST ? 'open' : 'closed' });
    const box = el('section', { class: 'p', role: 'dialog', 'aria-label': '就活オートフィル' });

    const hd = el('div', { class: 'hd' });
    const short = el('span', { class: 'short' });
    const toggle = el('button', { class: 'toggle', type: 'button' });
    const close = el('button', { class: 'x', type: 'button', 'aria-label': '閉じる（枠は残ります）' }, '×');
    hd.append(el('span', { class: 'ttl' }, '就活オートフィル'), short, el('span', { class: 'sp' }), toggle, close);

    const body = el('div', { class: 'body' });
    const sum = el('p', { class: 'sum', 'aria-live': 'polite' });
    const nextRow = el('div', { class: 'row' });
    const next = el('button', { class: 'next', type: 'button' }, '次へ');
    const nextNote = el('span');
    nextRow.append(next, nextNote);
    const details = el('details');
    const list = el('ul');
    details.append(el('summary', null, '入れた項目'), list);
    const note = el('p', { class: 'note' }, '送信の前に、入った内容を見直してください。緑の枠が入れた欄、点線の枠が入らなかった欄です。');
    const sel = el('div', { class: 'sel' });
    const selInfo = el('p', { class: 'selinfo', 'aria-live': 'polite' }, DEFAULT_SELINFO);
    const select = el('select', { 'aria-label': '選んだ欄に入れる項目' });
    select.disabled = true;
    select.append(el('option', { value: '' }, '自動（判定まかせ）'));
    select.append(el('option', { value: 'skip' }, '入れない'));
    for (const k of Object.keys(C.SLOTS)) select.append(el('option', { value: k }, C.SLOTS[k]));
    // Choosing only previews; nothing goes into the page until 入れる is pressed. Moving
    // through the list with arrow keys fires change for every item passed.
    const applyRow = el('div', { class: 'row' });
    const apply = el('button', { class: 'apply', type: 'button', 'aria-disabled': 'true' }, '入れる');
    const applyNote = el('span', null, '選んだ項目をこの欄に入れて、このサイト用に覚えます');
    applyRow.append(apply, applyNote);
    sel.append(selInfo, select, applyRow);
    const resetRow = el('div', { class: 'row' });
    const reset = el('button', { class: 'reset', type: 'button' }, 'リセット');
    resetRow.append(reset, el('span', null, 'このサイトで選び直した項目を消します'));
    const msg = el('p', { class: 'msg', role: 'status' });
    body.append(sum, nextRow, details, note, sel, resetRow, msg);
    box.append(hd, body);
    root.append(el('style', null, PANEL_CSS), box);

    toggle.addEventListener('click', trusted(() => { state.collapsed = !state.collapsed; refreshPanel(); }));
    close.addEventListener('click', trusted(closePanel));
    next.addEventListener('click', trusted(goNext));
    select.addEventListener('change', trusted(() => preview(select.value)));
    apply.addEventListener('click', trusted(() => { if (apply.getAttribute('aria-disabled') !== 'true') onPick(select.value); }));
    reset.addEventListener('click', trusted(onReset));
    return { host, box, short, toggle, sum, next, nextNote, list, selInfo, select, apply, msg };
  }

  function counts() {
    const n = (pred) => state.fields.filter(pred).length;
    return {
      filled: n((f) => f.status === 'filled'),
      missed: n((f) => MISSED.includes(f.status)),
      kept: n((f) => f.status === 'kept'),
    };
  }

  function refreshPanel() {
    const p = state.panel;
    if (!p) return;
    if (state.collapsed == null) state.collapsed = innerWidth < 600 || innerHeight < 500;
    const c = counts();
    p.box.classList.toggle('small', state.collapsed);
    p.toggle.textContent = state.collapsed ? '開く' : '畳む';
    p.short.textContent = '入れた' + c.filled + '・入らなかった' + c.missed;
    p.sum.textContent = '';
    p.sum.append('入れた', el('b', null, String(c.filled)), '・入らなかった', el('b', null, String(c.missed)), '・元から入っていた', el('b', null, String(c.kept)));
    p.next.setAttribute('aria-disabled', c.missed ? 'false' : 'true');
    p.nextNote.textContent = c.missed ? '入らなかった欄へ順に移ります' : '入らなかった欄はありません';
    p.list.textContent = '';
    const names = [...new Set(state.fields.filter((f) => f.status === 'filled').map((f) => C.SLOTS[f.slot]))];
    for (const name of names) p.list.append(el('li', null, name));
  }

  function showPanel() {
    if (!state.panel) {
      state.panel = buildPanel();
      document.addEventListener('focusin', onFocusEvent, true);
    }
    if (!state.panel.host.isConnected) document.documentElement.append(state.panel.host);
    refreshPanel();
  }

  // Closing keeps the outlines so the user can still see what to check.
  function closePanel() {
    document.removeEventListener('focusin', onFocusEvent, true);
    if (state.panel) state.panel.host.remove();
    state.panel = null;
    state.selected = null;
  }

  function clearSelection() {
    state.selected = null;
    const p = state.panel;
    if (!p) return;
    p.selInfo.textContent = DEFAULT_SELINFO;
    p.select.value = '';
    p.select.disabled = true;
    p.apply.setAttribute('aria-disabled', 'true');
    p.msg.textContent = '';
  }

  function fieldOf(target) {
    return state.fields.find((f) => f.els.includes(target) ||
      (f.kind === 'radio' && f.els.some((r) => [...(r.labels || [])].some((l) => l.contains(target)))));
  }

  // Only real focus changes pick the field to fix; a page can dispatch focusin at will.
  const onFocusEvent = trusted((e) => select(fieldOf(e.target)));

  const fieldLabel = (f) => clean([f.clues.near, f.clues.own || f.clues.before].join(' ')).slice(0, 40) || '見出しのない欄';

  function select(f) {
    const p = state.panel;
    if (!f || !p) return;
    state.selected = f;
    p.selInfo.textContent = '選んだ欄: ' + fieldLabel(f) + '\n' + (REASON[f.status] ? REASON[f.status](f) : '');
    p.select.disabled = false;
    const map = hasOwn(state.sites, state.host) ? state.sites[state.host] : {};
    p.select.value = hasOwn(map, f.key) ? map[f.key] : '';
    p.apply.setAttribute('aria-disabled', 'true');
  }

  // A choice in the list only says what 入れる would do; the field is not touched.
  function preview(value) {
    const f = state.selected;
    const p = state.panel;
    if (!f || !p) return;
    const what = value === 'skip' ? '何も入れない' : value ? '「' + C.SLOTS[value] + '」を入れる' : '自動の判定に戻す';
    p.selInfo.textContent = '選んだ欄: ' + fieldLabel(f) + '\n「入れる」を押すと、' + what + '。';
    p.apply.setAttribute('aria-disabled', 'false');
  }

  function goNext() {
    const missed = state.fields.filter((f) => MISSED.includes(f.status));
    if (!missed.length) return;
    const from = state.selected ? state.fields.indexOf(state.selected) : -1;
    const f = missed.find((x) => state.fields.indexOf(x) > from) || missed[0];
    const target = f.els[0];
    target.scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
    select(f);
  }

  function setMsg(text) { if (state.panel) state.panel.msg.textContent = text; }

  async function onPick(value) {
    const f = state.selected;
    if (!f || !state.panel) return;
    if (value && value !== 'skip' && !hasOwn(C.SLOTS, value)) return;

    // Remember the choice for this site, within the storage limits.
    let note = '';
    const has = hasOwn(state.sites, state.host);
    if (!C.validHost(state.host)) note = 'このページでは選んだ項目を覚えられません（次に開いたときは元に戻ります）。';
    else if (value) {
      if (!has && Object.keys(state.sites).length >= C.MAX_SITES) note = '覚えられるサイトの数（' + C.MAX_SITES + '）を超えたので、このサイトの選択は保存していません。';
      else {
        const map = has ? state.sites[state.host] : (state.sites[state.host] = {});
        if (!hasOwn(map, f.key) && Object.keys(map).length >= C.MAX_FIELDS_PER_SITE) note = '1つのサイトで覚えられる欄の数を超えたので、保存していません。';
        else map[f.key] = value;
      }
    } else if (has) {
      delete state.sites[state.host][f.key];
      if (!Object.keys(state.sites[state.host]).length) delete state.sites[state.host];
    }

    f.mapped = !!value;
    f.slot = value || f.auto;
    if (f.slot === 'skip' || !f.slot) {
      if (isOurs(f)) clearField(f);
      f.status = f.slot ? 'skip' : 'unknown';
    } else {
      f.status = fillField(f);
    }
    mark(f);
    refreshPanel();
    select(f);
    if (note) { setMsg(note); return; }
    try {
      await saveSiteMap();
      setMsg('');
    } catch (err) {
      setMsg('保存できませんでした。次に開いたときは元に戻ります。（' + (err && err.message || err) + '）');
    }
  }

  async function onReset() {
    if (hasOwn(state.sites, state.host)) {
      const map = state.sites[state.host];
      // Values that only the site choices put in go away with them.
      for (const f of state.fields) if (hasOwn(map, f.key) && isOurs(f)) clearField(f);
      delete state.sites[state.host];
    }
    try {
      await saveSiteMap();
    } catch (err) {
      setMsg('消せませんでした。（' + (err && err.message || err) + '）');
      return;
    }
    await (api.lastRun = run());
  }

  // ---- main -------------------------------------------------------------------------

  async function run() {
    try {
      await load();
    } catch (err) {
      state.fields = [];
      showPanel();
      setMsg('プロフィールを読み込めませんでした。（' + (err && err.message || err) + '）');
      return [];
    }
    unmarkAll();
    clearSelection();
    state.fields = collect();
    // Frames without any form fields stay silent so iframes show no panel.
    if (!state.fields.length) return [];
    const siteMap = hasOwn(state.sites, state.host) ? state.sites[state.host] : {};
    for (const f of state.fields) {
      f.mapped = hasOwn(siteMap, f.key);
      f.slot = f.mapped ? siteMap[f.key] : f.auto;
    }
    // Decision A: a split field (姓+名, 郵便番号 3+4) with any box the user filled is left alone whole.
    const keptRuns = new Set(state.fields.filter((f) => f.run != null && !isEmpty(f) && !isOurs(f)).map((f) => f.run));
    for (const f of state.fields) {
      if (!isEmpty(f) && !isOurs(f)) f.status = 'kept';
      else if (!f.mapped && f.run != null && keptRuns.has(f.run)) f.status = 'kept';
      else f.status = fillField(f);
      mark(f);
    }
    showPanel();
    if (!Object.keys(state.profile).length) {
      setMsg('プロフィールがまだありません。ツールバーの拡張機能ボタンから登録してください。');
    }
    return state.fields.map((f) => ({ key: f.key, slot: f.slot, status: f.status }));
  }

  const api = { run };
  if (TEST) {
    // Lets test pages choose an item without a real select interaction.
    api.pick = (target, slot) => { const f = fieldOf(target); if (!f) return null; state.selected = f; return onPick(slot); };
  }
  globalThis.__shukatsuAutofill = api;
  api.lastRun = run();
})();
