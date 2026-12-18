// Content script: reads the form on the current page, fills it from the saved profile
// and shows a small panel for fixing guesses. Injected on demand (popup or shortcut).
// It never submits the form.
(function () {
  'use strict';
  const C = globalThis.AutofillCore;

  // Personal data goes only into frames whose ancestors all share their origin, or into well-known
  // embedded form providers (Google Forms, Microsoft Forms, Formrun, Tayori); unknown ad/widget iframes are left alone.
  const TRUSTED_EMBED = /(^|\.)(forms\.cloud\.microsoft|forms\.office\.com|docs\.google\.com|form\.run|tayori\.com)$/i;
  if (window !== window.top && !TRUSTED_EMBED.test(location.hostname)) {
    const ao = location.ancestorOrigins;
    if (!ao || !ao.length || [...ao].some((o) => o !== location.origin)) return;
  }

  const self = globalThis.__shukatsuAutofill;
  if (self && typeof self.run === 'function') { self.lastRun = self.run(); return; }

  // Test pages load this file next to a fake chrome API, without an isolated world. In the
  // extension `chrome` is the isolated world's own object, which a page cannot change.
  const TEST = !!(globalThis.chrome && globalThis.chrome.__fake === true);

  const TEXT_TYPES = ['', 'text', 'email', 'tel', 'url', 'number', 'date', 'month'];
  const CONTROL = 'input, select, textarea, [role="radio"], [role="checkbox"], [role="listbox"], button[aria-pressed], [role="button"][aria-pressed]';
  const VISIBLE_CONTROL = 'input:not([type="hidden"]), select, textarea, [role="radio"], [role="checkbox"], [role="listbox"], button[aria-pressed], [role="button"][aria-pressed]';
  const MAX_ROW_TEXT = 40;
  const MIN_SIZE = 8;
  const MISSED = ['unknown', 'nodata', 'nomatch', 'toolong', 'unclear'];
  // Only units count as text after a field; anything longer is usually the next field's label.
  const UNIT = /^(年|月|日|歳|才|〒|[-－ー〜~])/;

  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  const state = {
    fields: [],          // [{ els, kind, tag, type, key, clues, auto, slot, mapped, run, status }]
    profile: {},
    sites: {},
    settings: { confirmClick: false },
    host: location.hostname,
    filled: new WeakMap(), // first element -> value we put in; a different value is the user's
    savedOutline: new Map(),
    selected: null,
    panel: null,
    collapsed: null,
    unseen: 0,           // recognised fields of the form that were dropped as hidden
    ask: null,           // { f, run } while the panel asks whether to fill a pressed field
    stopWatch: null,     // cancels the short post-fill watcher (AjaxZip3 / dependent selects)
  };

  // ---- reading the page -------------------------------------------------------------

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // Text of an element without the text of controls inside it (option lists etc.).
  // includeSelfButton lets radioText() read the label text inside <button role="radio">...</button>.
  function textOf(node, includeSelfButton) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    if (node.matches('select, textarea, script, style, option')) return '';
    if (!includeSelfButton && node.matches('button')) return '';
    let s = '';
    for (const c of node.childNodes) s += ' ' + textOf(c, false);
    return s;
  }
  // Hidden inputs (ASP.NET WebForms / Sonar ATS embed them inside label cells) are not user controls.
  const hasControl = (node) => node.nodeType === Node.ELEMENT_NODE && (node.matches(VISIBLE_CONTROL) || !!node.querySelector(VISIBLE_CONTROL));

  // A field counts only if the user can see it, so a page cannot collect data through
  // fields that are transparent, off the page, clipped, tiny, filtered or covered.
  // Hiding tricks cannot all be listed (plan 2 keeps birth, gender, address and phone out of
  // this: they need a click). This check must not get so strict that ordinary layouts
  // (drop shadows, fading scroll boxes, backgrounds) stop being filled: tests/forms/normal*.html.
  // minOpacity is stricter for the field the user clicked, where a faint field over a decoy
  // would take the click.
  const parentOf = (n) => n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
  function queryControls(root) {
    const out = [];
    const walk = (r) => {
      for (const el of r.querySelectorAll('*')) {
        if (el.hasAttribute('data-shukatsu-autofill')) continue;
        if (el.matches(CONTROL)) out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root);
    return out;
  }

  function shown(el, hitTargets, minOpacity) {
    if (el.closest('[inert], [aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < MIN_SIZE || r.height < MIN_SIZE) return false;
    const de = document.documentElement;
    let opacity = 1, scrollXBox = false, scrollYBox = false, negZ = false;
    for (let n = el; n && n.nodeType === Node.ELEMENT_NODE; n = parentOf(n)) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility !== 'visible') return false;
      const zi = parseInt(cs.zIndex, 10);
      if (zi < 0 && cs.position !== 'static') negZ = true;
      else if (negZ && n !== el && alpha(cs.backgroundColor) >= 0.5) return false;
      if (n !== el && n !== document.body && n !== de) {
        if (/auto|scroll/.test(cs.overflowX)) scrollXBox = true;
        if (/auto|scroll/.test(cs.overflowY)) scrollYBox = true;
      }
      // Nested opacities multiply: .2 three times is .008.
      opacity *= Number(cs.opacity);
      if (opacity < (minOpacity || 0.5)) return false;
      if (filterHides(cs.filter)) return false;
      if (maskHides(cs.maskImage) || maskHides(cs.webkitMaskImage)) return false;
      if (cs.clipPath && cs.clipPath !== 'none') return false;
      if (cs.clip && cs.clip !== 'auto') return false;
      if (n !== el && n !== document.body && n !== de) {
        // Check each axis on its own overflow; an inner scroll box (e.g. overflow-x:hidden; overflow-y:auto
        // inside a 100vh overflow:hidden shell like Microsoft Forms) is verified by covered() after scrollIntoView.
        const clipX = /hidden|clip/.test(cs.overflowX) && !scrollXBox;
        const clipY = /hidden|clip/.test(cs.overflowY) && !scrollYBox;
        if (clipX || clipY) {
          const p = n.getBoundingClientRect();
          if (clipX && Math.min(r.right, p.right) - Math.max(r.left, p.left) < MIN_SIZE) return false;
          if (clipY && Math.min(r.bottom, p.bottom) - Math.max(r.top, p.top) < MIN_SIZE) return false;
        }
      }
    }
    const inScrollBox = scrollXBox || scrollYBox;
    // Outside the page. A field in a scroll box (a modal, a wide table) can lie outside the
    // page's own size and still be scrolled to; covered() scrolls there and looks.
    const docW = Math.max(de.scrollWidth, innerWidth), docH = Math.max(de.scrollHeight, innerHeight);
    if (!inScrollBox && (r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || r.left + scrollX >= docW || r.top + scrollY >= docH)) return false;
    // A text box whose text cannot be seen (transparent, same colour as the box, pushed off by text-indent, or tiny letters) is hidden too.
    if (el.matches('input:not([type="radio"]):not([type="checkbox"]), select, textarea')) {
      const cs = getComputedStyle(el);
      if (alpha(cs.color) < 0.1 || parseFloat(cs.fontSize) < 6) return false;
      if (Math.abs(parseFloat(cs.textIndent) || 0) >= r.width) return false;
      if (cs.webkitTextFillColor && alpha(cs.webkitTextFillColor) < 0.1) return false;
      const bg = backgroundOf(el);
      if (bg && contrast(cs.webkitTextFillColor && alpha(cs.webkitTextFillColor) >= 0.1 ? cs.webkitTextFillColor : cs.color, bg) < 1.5) return false;
    }
    return !covered(el, hitTargets);
  }

  // A filter that leaves the field readable (drop-shadow, grayscale...) is fine.
  function filterHides(filter) {
    if (!filter || filter === 'none') return false;
    const fn = (name) => [...filter.matchAll(new RegExp(name + '\\(([^)]*)\\)', 'g'))].map((m) => parseFloat(m[1]) * (/%/.test(m[1]) ? 0.01 : 1));
    return fn('opacity').some((v) => v < 0.1) || fn('brightness').some((v) => v < 0.1) ||
      fn('contrast').some((v) => v < 0.2) || fn('blur').some((v) => v > 3);
  }
  // A gradient mask that keeps some part opaque (a scroll box fading at the edge) is fine;
  // one with no opaque stop, or an image mask, may hide the whole field.
  function maskHides(mask) {
    if (!mask || mask === 'none') return false;
    if (!/gradient\(/.test(mask) || /url\(/.test(mask)) return true;
    return !hasOpaqueStop(mask);
  }
  // Computed gradients list their colours as rgb()/rgba(); named colours are kept for safety.
  function hasOpaqueStop(gradient) {
    const colors = gradient.match(/(rgba?|hsla?|oklch|oklab|lab|lch|color)\([^)]*\)|#[0-9a-f]{3,8}\b|\b(black|white|transparent)\b/gi) || [];
    return colors.some((c) => alpha(c) >= 0.5);
  }

  // Alpha of a computed colour: rgb(), rgba(), and the "/ a" form of the newer colour functions.
  function alpha(color) {
    const s = String(color).trim();
    if (s === 'transparent') return 0;
    const m = s.match(/^[a-z-]+\(([^)]*)\)$/i);
    if (!m) return 1;
    const slash = m[1].split('/');
    if (slash.length > 1) { const a = slash[1].trim(); return /%$/.test(a) ? parseFloat(a) / 100 : parseFloat(a); }
    const parts = m[1].split(/[\s,]+/).filter(Boolean);
    return /^rgba?$|^hsla?$/i.test(s.split('(')[0]) && parts.length >= 4 ? Number(parts[3]) : 1;
  }
  const rgb = (color) => { const m = String(color).match(/^rgba?\(([^)]*)\)$/); return m ? m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number) : null; };
  // The first opaque background behind the field, or null when an image or an unknown colour
  // is in the way (then the contrast cannot be told and the field is not judged by it).
  function backgroundOf(el) {
    for (let n = el; n && n.nodeType === Node.ELEMENT_NODE; n = parentOf(n)) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
      const a = alpha(cs.backgroundColor);
      if (a >= 0.95) return rgb(cs.backgroundColor) ? cs.backgroundColor : null;
      if (a > 0.05) return null;
    }
    return 'rgb(255, 255, 255)';
  }
  function contrast(fg, bg) {
    const a = rgb(fg), b = rgb(bg);
    if (!a || !b) return 21;
    const lum = (c) => { const [r, g, b2] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b2; };
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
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
        const rn = el.getRootNode();
        const top = (rn && typeof rn.elementFromPoint === 'function' ? rn : document).elementFromPoint(x, y);
        if (top && hitTargets.some((t) => t === top || (t.contains(top) && !isBlankCover(top, t))) && !ghostAt(x, y, el)) hit++;
      }
      return { onScreen, hit };
    };
    let res = probe();
    // Off screen, or scrolled out of a scroll box (a modal, a long terms box): bring it in view.
    if (res.onScreen === 0 || res.hit < Math.min(3, res.onScreen)) {
      // Remember every scroll position scrollIntoView may change, then put them back.
      const saved = [];
      for (let n = parentOf(el); n; n = parentOf(n)) if (n.scrollTop || n.scrollLeft || n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth) saved.push([n, n.scrollLeft, n.scrollTop]);
      const sx = scrollX, sy = scrollY;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      res = probe();
      for (const [n, l, t] of saved) { n.scrollLeft = l; n.scrollTop = t; }
      window.scrollTo({ left: sx, top: sy, behavior: 'instant' });
    }
    return res.onScreen === 0 || res.hit < Math.min(3, res.onScreen);
  }

  function isBlankCover(top, host) {
    if (top === host || clean(textOf(top)) || top.matches('input, svg, img') || top.querySelector('input, svg, img')) return false;
    const cs = getComputedStyle(top);
    if ((cs.position !== 'absolute' && cs.position !== 'fixed') || alpha(cs.backgroundColor) < 0.8) return false;
    const tr = top.getBoundingClientRect(), hr = host.getBoundingClientRect();
    return tr.width >= hr.width * 0.8 && tr.height >= hr.height * 0.8;
  }

  // elementFromPoint looks straight through pointer-events:none (including SVG rects, inset shadows,
  // thick borders and ::before/::after overlays), and ignores huge spread box-shadows / outlines on 1px spans.
  let ghosts = [];
  function hasOpaqueColor(str) {
    const colors = String(str || '').match(/(rgba?|hsla?|oklch|oklab|lab|lch|color)\([^)]*\)|#[0-9a-f]{3,8}\b|\b(black|white)\b/gi) || [];
    return colors.some((c) => alpha(c) >= 0.5);
  }
  function isOpaqueSurface(cs, tag) {
    if (tag === 'rect') return !!(cs.fill && cs.fill !== 'none' && alpha(cs.fill) >= 0.5);
    const img = cs.backgroundImage;
    const opaqueImg = !!(img && img !== 'none' && (!/gradient\(/.test(img) || /url\(/.test(img) || hasOpaqueStop(img)));
    if (alpha(cs.backgroundColor) >= 0.5 || opaqueImg) return true;
    if (cs.boxShadow && cs.boxShadow !== 'none' && /\binset\b/.test(cs.boxShadow) && hasOpaqueColor(cs.boxShadow)) return true;
    if ((parseFloat(cs.borderTopWidth) >= MIN_SIZE || parseFloat(cs.borderLeftWidth) >= MIN_SIZE) &&
        cs.borderTopStyle !== 'none' && alpha(cs.borderTopColor) >= 0.5) return true;
    return false;
  }
  function clipToAncestors(n, left, top, right, bottom) {
    const de = document.documentElement;
    for (let p = n.parentElement; p && p !== document.body && p !== de; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/hidden|clip/.test(cs.overflowX + ' ' + cs.overflowY)) {
        const pr = p.getBoundingClientRect();
        if (/hidden|clip/.test(cs.overflowX)) { left = Math.max(left, pr.left); right = Math.min(right, pr.right); }
        if (/hidden|clip/.test(cs.overflowY)) { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); }
      }
    }
    return { left, top, right, bottom };
  }
  function findGhosts() {
    const out = [];
    for (const n of document.documentElement.querySelectorAll('body *, html > :not(head):not(body)')) {
      if (n.hasAttribute('data-shukatsu-autofill')) continue;
      const cs = getComputedStyle(n);
      if (cs.visibility === 'visible' && Number(cs.opacity) >= 0.5 && !(parseInt(cs.zIndex, 10) < 0)) {
        const tag = n.tagName.toLowerCase();
        if (cs.pointerEvents === 'none' && isOpaqueSurface(cs, tag)) {
          const r = n.getBoundingClientRect();
          if (r.width >= MIN_SIZE && r.height >= MIN_SIZE) out.push({ el: n, overInside: false });
        }
        if (cs.outlineStyle && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 20 && alpha(cs.outlineColor) >= 0.5) {
          out.push({ el: n, overInside: false, pad: parseFloat(cs.outlineWidth) });
        }
        if (cs.boxShadow && cs.boxShadow !== 'none' && !/\binset\b/.test(cs.boxShadow) && hasOpaqueColor(cs.boxShadow)) {
          const m = cs.boxShadow.match(/(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px/);
          if (m && Number(m[4]) >= 20) out.push({ el: n, overInside: false, pad: Number(m[4]) });
        }
      }
      for (const pseudo of ['::before', '::after']) {
        const ps = getComputedStyle(n, pseudo);
        if (!ps.content || /^(none|normal)$/.test(ps.content)) continue;
        if (ps.visibility !== 'visible' || Number(ps.opacity) < 0.5 || parseInt(ps.zIndex, 10) < 0) continue;
        if (ps.position !== 'absolute' && ps.position !== 'fixed') continue;
        if ((parseFloat(ps.width) || 0) >= MIN_SIZE && (parseFloat(ps.height) || 0) >= MIN_SIZE && isOpaqueSurface(ps, '')) {
          out.push({ el: n, overInside: true, pseudo });
        }
      }
    }
    return out;
  }
  function ghostAt(x, y, field) {
    return ghosts.some((g) => {
      if (!g.overInside && g.el.contains(field)) return false; // a background behind the field, not a cover
      let r;
      if (g.pseudo) {
        const nr = g.el.getBoundingClientRect(), ps = getComputedStyle(g.el, g.pseudo);
        const left = (ps.position === 'fixed' ? 0 : nr.left) + (parseFloat(ps.left) || 0);
        const top = (ps.position === 'fixed' ? 0 : nr.top) + (parseFloat(ps.top) || 0);
        r = { left, top, right: left + (parseFloat(ps.width) || 0), bottom: top + (parseFloat(ps.height) || 0) };
      } else if (g.pad) {
        const nr = g.el.getBoundingClientRect();
        r = clipToAncestors(g.el, nr.left - g.pad, nr.top - g.pad, nr.right + g.pad, nr.bottom + g.pad);
      } else {
        r = g.el.getBoundingClientRect();
      }
      return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    });
  }

  const isPressedChoice = (el) => (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') && el.hasAttribute('aria-pressed');
  const isAriaChoice = (el) => (el.tagName !== 'INPUT' && (el.getAttribute('role') === 'radio' || el.getAttribute('role') === 'checkbox') && !el.querySelector('input[type="radio"], input[type="checkbox"]')) || isPressedChoice(el);
  const isAriaListbox = (el) => el.tagName !== 'SELECT' && el.getAttribute('role') === 'listbox' && el.querySelectorAll('[role="option"]').length >= 2;
  const listboxOpts = (el) => [...el.querySelectorAll('[role="option"]')];
  const isChoice = (el) => el.type === 'radio' || el.type === 'checkbox' || isAriaChoice(el);
  const choiceType = (el) => (el.tagName === 'INPUT' ? (el.getAttribute('type') || '').toLowerCase() : isPressedChoice(el) ? 'pressed' : (el.getAttribute('role') || '').toLowerCase());
  const isChecked = (el) => (el.tagName === 'INPUT' ? !!el.checked : isPressedChoice(el) ? el.getAttribute('aria-pressed') === 'true' : el.getAttribute('aria-checked') === 'true');
  const enabled = (el) => !el.disabled && !el.readOnly && el.type !== 'hidden' && el.getAttribute('aria-disabled') !== 'true';
  function seen(el, minOpacity) {
    const labels = [...(el.labels || [])];
    // Styled radios hide the real input; then the label is what the user sees. For other
    // fields the box itself must be on top: a label stretched over it is a cover.
    if (isChoice(el)) return shown(el, [el], minOpacity) || labels.some((l) => shown(l, [l, el], minOpacity));
    return shown(el, [el], minOpacity);
  }

  // Inline text next to the field, stopping at the previous / next control.
  function adjacentText(el, dir, maxLen) {
    let out = '';
    let node = el;
    for (let level = 0; level < 3 && node && !out; level++) {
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
      if (!parent || parent.querySelectorAll(VISIBLE_CONTROL).length > 1 || parent.matches('form, td, dd, fieldset, body')) break;
      node = parent;
    }
    return dir < 0 ? out.slice(-(maxLen || 20)) : out.slice(0, maxLen || 10);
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

  const HEADING_TAG = /^(TH|DT|LEGEND|LABEL|H[1-6])$/;
  const BLOCK_SIB = /^(DIV|P|H[1-6]|DT|LEGEND|HEADER|LABEL|SPAN|STRONG|B|EM)$/;
  const PUNCT_ONLY = /^[\s\-－ー〜~・/／:：*※()（）]+$/;
  // Real sites often place notes or examples inside <th>/<dt> or heading divs (> 40 chars).
  // Keep explicit headings up to 120 chars and generic siblings up to 100 chars (or their first short child).
  function headingText(node, isHeading) {
    const t = clean(textOf(node));
    if (!t) return '';
    if (t.length <= MAX_ROW_TEXT) return t;
    if (isHeading || HEADING_TAG.test(node.tagName)) return t.slice(0, 120);
    if (t.length <= 100) return t;
    if (t.length <= 300 && node.firstElementChild) {
      const first = clean(textOf(node.firstElementChild));
      if (first && first.length <= MAX_ROW_TEXT) return first;
    }
    return '';
  }

  // Headings of a table cell: the cells to its left up to the previous field (rowspan
  // headings included), then the nearest heading row above in the same column, so that
  // "現住所 | 帰省先" side by side and rowspan blocks are told apart.
  // When a row splits one item across several <td> cells (<th>郵便番号</th><td><input></td><td>-</td><td><input></td>),
  // the later <td>s scan past earlier <td> controls to reach the row's <th> and share it as their group anchor.
  function tableHeadings(cell) {
    const { grid, pos } = tableGrid(cell.closest('table'));
    const p = pos.get(cell);
    if (!p) return { texts: [], anchor: null };
    const out = [];
    let anchor = null;
    let prev = null;
    let crossedControl = false;
    for (let c = p.c - 1; c >= 0; c--) {
      const x = grid[p.r][c];
      if (!x || x === prev) continue;
      prev = x;
      if (hasControl(x)) {
        if (out.length > 0 || x.tagName === 'TH') break;
        crossedControl = true;
        continue;
      }
      if (crossedControl && x.tagName !== 'TH') continue;
      const t = headingText(x, x.tagName === 'TH');
      if (t && !PUNCT_ONLY.test(t)) {
        out.push(t);
        if (!anchor && x.tagName === 'TH') anchor = x;
      }
    }
    for (let r = p.r - 1; r >= 0; r--) {
      const x = grid[r] && grid[r][p.c];
      if (!x || x === cell) continue;
      if (x.tagName === 'TH' && !hasControl(x)) {
        const t = headingText(x, true);
        if (t) out.push(t);
        break;
      }
      if (!out.length && r === p.r - 1 && x.tagName === 'TD' && !hasControl(x)) {
        const t = headingText(x, false);
        if (t && !PUNCT_ONLY.test(t)) { out.push(t); anchor = x; }
        break;
      }
    }
    return { texts: out, anchor };
  }

  // Heading of the row/section: table headings, <dl>/<dt> headings, then the nearest earlier
  // siblings without controls at each ancestor level (label + note for a div row, legend for a fieldset).
  function rowInfo(el) {
    const texts = [];
    let group = null;
    let node = el;
    const cell = el.closest('td, th');
    if (cell && cell.closest('table')) {
      const th = tableHeadings(cell);
      texts.push(...th.texts);
      group = th.anchor || cell;
      node = cell.closest('table');
    }
    const dd = !cell && el.closest('dd');
    if (dd && dd.parentElement && dd.parentElement.tagName === 'DL') {
      let sib = dd.previousElementSibling;
      while (sib && sib.tagName === 'DD') sib = sib.previousElementSibling;
      if (sib && sib.tagName === 'DT' && !hasControl(sib)) {
        const t = headingText(sib, true);
        if (t) { texts.push(t); group = sib; }
      }
      node = dd.parentElement;
    }
    for (let level = 0; level < 10 && node && node !== document.body; level++) {
      const parent = node.parentElement;
      if (!parent) break;
      const parts = [];
      let sib = node.previousElementSibling;
      for (let k = 0; k < 3 && sib; k++, sib = sib.previousElementSibling) {
        if (hasControl(sib) || sib.tagName === 'BR') break;
        if (node === el && !BLOCK_SIB.test(sib.tagName)) continue;
        const hd = sib.querySelector && sib.querySelector('[role="heading"], [data-automation-id="questionTitle"]');
        const t = headingText(hd || sib, !!hd);
        if (t && !PUNCT_ONLY.test(t)) parts.push(t);
        if (hd) {
          const full = headingText(sib, true);
          if (full && full !== t) parts.unshift(full);
        }
      }
      if (parts.length) {
        texts.push(...parts.reverse());
        if (!group) group = parent;
      }
      const role = parent.getAttribute('role');
      if (role === 'radiogroup' || role === 'group') {
        const aria = labelledbyTexts(parent);
        if (aria.length) { texts.push(...aria); if (!group) group = parent; }
      }
      if (parent.tagName === 'FIELDSET') {
        const lg = parent.querySelector(':scope > legend');
        if (lg) { const t = headingText(lg, true); if (t) { texts.push(t); if (!group) group = parent; } }
      }
      if (parent.tagName === 'FORM') break;
      node = parent;
    }
    return { row: texts.slice(0, 3).join(' '), near: texts[0] || '', group: group || el.parentElement };
  }

  function labelledbyTexts(node) {
    const out = [];
    const by = node.getAttribute('aria-labelledby');
    if (by) {
      for (const id of by.split(/\s+/)) {
        const n = document.getElementById(id);
        if (!n) continue;
        const hd = n.querySelector('[role="heading"], [data-automation-id="questionTitle"]');
        const t = headingText(hd || n, true);
        if (t) out.push(t);
        if (hd) { const full = headingText(n, true); if (full && full !== t) out.push(full); }
      }
    }
    const al = clean(node.getAttribute('aria-label'));
    if (!out.length && al) out.push(al);
    return out;
  }

  function labelText(el) {
    const parts = [];
    if (el.labels) for (const l of el.labels) parts.push(textOf(l));
    parts.push(el.getAttribute('aria-label'));
    const by = el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/\s+/)) {
      const n = document.getElementById(id);
      if (!n) continue;
      const hd = n.querySelector('[role="heading"], [data-automation-id="questionTitle"]');
      parts.push(textOf(hd || n));
    }
    return clean(parts.filter(Boolean).join(' '));
  }

  function radioText(r) {
    if (isAriaChoice(r)) return clean(r.getAttribute('aria-label') || r.getAttribute('data-value') || textOf(r, true)) || adjacentText(r, 1, 60);
    return clean([...(r.labels || [])].map((l) => textOf(l)).join(' ')) || adjacentText(r, 1, 60) || r.value;
  }

  function optionListRange(items) {
    // An era year ("平成15年") counts as its western year, so the list reads as years, not days.
    const num = (o) => C.yearsIn(o.text)[0] || Number(String(o.value || o.text).normalize('NFKC').replace(/\D/g, ''));
    const nums = items.map(num).filter((n) => String(n) !== 'NaN' && n > 0);
    // Only meaningful when most options are numbers (year/month/day lists).
    if (nums.length < 3 || nums.length < items.length - 2) return null;
    return { min: Math.min(...nums), max: Math.max(...nums) };
  }
  const optionRange = (sel) => optionListRange([...sel.options]);

  function formOf(el) {
    if (el.form) return el.form;
    for (let n = el; n; n = parentOf(n)) if (n.tagName === 'FORM') return n;
    return null;
  }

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

  // Checkboxes and toggle-button groups are taken only as a choice between items of the profile
  // (□男性 □女性, □文系 □理系, [27卒][28卒]), never a single box such as "利用規約に同意する".
  const CHECK_SLOTS = ['gender', 'bunri', 'schoolType', 'schoolFounder', 'grade', 'grad'];
  const SEP_ONLY = /^[-－ー〜~/／\s]+$/;

  // Walks up from an option element while its wrapper only holds that single option,
  // so <ul><li><input type="radio"></li><li>...</li></ul> groups at <ul>.
  function choiceContainer(el, sel) {
    const explicit = el.closest('[role="radiogroup"], [role="group"], [role="list"], fieldset');
    if (explicit) return explicit;
    let node = el.closest('label') || el;
    for (let i = 0; i < 3 && node.parentElement && node.parentElement !== document.body; i++) {
      const p = node.parentElement;
      if (p.querySelectorAll(sel).length >= 2) return p;
      node = p;
    }
    return (el.closest('label') || el).parentElement;
  }

  function collect() {
    grids = new WeakMap();
    ghosts = findGhosts();
    let fields = [];
    const choiceGroups = new Map();
    for (const el of queryControls(document)) {
      const tag = el.tagName.toLowerCase();
      const ariaChoice = isAriaChoice(el);
      const ariaList = !ariaChoice && isAriaListbox(el);
      if (!ariaChoice && !ariaList && tag !== 'input' && tag !== 'select' && tag !== 'textarea') continue;
      const type = ariaChoice ? choiceType(el) : ariaList ? 'listbox' : tag === 'input' ? (el.getAttribute('type') || '').toLowerCase() : tag;
      if (tag === 'input' && !isChoice(el) && !TEXT_TYPES.includes(type)) continue;
      if (!enabled(el)) continue;
      // Inline "Other" write-in box inside a radio group (e.g. Microsoft Forms / Google Forms)
      // is not a standalone profile field.
      if (!isChoice(el) && el.closest('[role="radiogroup"]')) continue;
      // Hidden fields are read too, only to be counted in the panel; nothing goes into them.
      const visible = seen(el);
      if (isChoice(el)) {
        const ctype = choiceType(el);
        // Same name in the same form is one group; ARIA choices and unnamed ones group by their list/row container.
        const owner = ariaChoice
          ? choiceContainer(el, ctype === 'pressed' ? 'button[aria-pressed], [role="button"][aria-pressed]' : '[role="' + ctype + '"]')
          : (el.name ? (el.form || document) : choiceContainer(el, 'input[type="' + ctype + '"]'));
        const byName = choiceGroups.get(owner) || new Map();
        choiceGroups.set(owner, byName);
        const id = ctype + ':' + (ariaChoice ? '' : el.name);
        const g = byName.get(id);
        if (g) { g.els.push(el); g.visible = g.visible || visible; continue; }
        const kind = ctype === 'radio' ? 'radio' : 'check';
        const f = { kind, els: [el], tag, type: ctype, visible };
        byName.set(id, f);
        fields.push(f);
        continue;
      }
      fields.push({ kind: ariaList ? 'listbox' : tag === 'select' ? 'select' : 'text', els: [el], tag, type, visible });
    }

    const groups = new Map();
    for (const f of fields) {
      const el = f.els[0];
      const choice = f.kind === 'radio' || f.kind === 'check';
      const info = rowInfo(choice ? (el.closest('label') || el) : el);
      const label = choice ? '' : labelText(el);
      let options = '', range = null;
      if (f.kind === 'select') {
        options = [...el.options].slice(0, 60).map((o) => o.text).join(' ');
        range = optionRange(el);
      } else if (f.kind === 'listbox') {
        const items = listboxOpts(el).map((o) => ({ value: o.getAttribute('data-value') || '', text: o.getAttribute('aria-label') || clean(textOf(o)) }));
        options = items.slice(0, 60).map((o) => o.text).join(' ');
        range = optionListRange(items);
      } else if (choice) {
        options = f.els.map(radioText).join(' ');
      }
      const rawBefore = choice ? '' : adjacentText(el, -1);
      const after = choice ? '' : adjacentText(el, 1);
      f.rawBefore = rawBefore;
      f.clues = {
        own: choice ? '' : clean([label, el.getAttribute('title'), el.getAttribute('placeholder')].join(' ')),
        // With a real label, the text before the box is usually the previous field's leftovers.
        before: choice || label ? '' : rawBefore,
        after: UNIT.test(after) ? after.match(UNIT)[0] : '',
        row: info.row, near: info.near,
        attr: [el.getAttribute('name'), el.id].filter(Boolean).join(' '),
        autocomplete: el.getAttribute('autocomplete') || '',
        options, optionRange: range, type: f.type,
      };
      if (!groups.has(info.group)) groups.set(info.group, groups.size);
      f.group = groups.get(info.group);
    }

    let classified = fields.map((f) => C.classify(f.clues));
    // Split boxes joined only by "-" / "/" inside a multi-field cell (e.g. <th>現住所</th><td>〒 [ ] - [ ]<br>都道府県...</td>)
    // inherit the left box's splittable base instead of falling back to the outer cell's "現住所".
    for (let i = 1; i < fields.length; i++) {
      const prev = classified[i - 1];
      if (!prev || !C.PARTS[prev.base] || fields[i].group !== fields[i - 1].group) continue;
      if (!fields[i].clues.own && SEP_ONLY.test(fields[i].rawBefore)) {
        classified[i] = { base: prev.base, part: null };
      }
    }
    // A checkbox group that is not a profile choice is dropped as if it were not there.
    const isField = fields.map((f, i) => f.kind !== 'check' || (f.els.length >= 2 && !!classified[i] && CHECK_SLOTS.includes(classified[i].base)));
    fields = fields.filter((_, i) => isField[i]);
    classified = classified.filter((_, i) => isField[i]);
    const shownFields = fields.filter((f) => f.visible);
    const scope = chooseScope(shownFields, classified.filter((_, i) => fields[i].visible));
    // Recognised fields of the form in use that were dropped as hidden, for the panel.
    state.unseen = fields.filter((f, i) => !f.visible && classified[i] && formOf(f.els[0]) === scope).length;
    const keep = fields.map((f) => f.visible && formOf(f.els[0]) === scope);
    fields = fields.filter((_, i) => keep[i]);
    classified = classified.filter((_, i) => keep[i]).map((r, i) => (r ? { base: r.base, part: r.part, group: fields[i].group } : null));

    const slots = C.refineConfirm(C.refineNames(C.refineAddress(C.assignSlots(classified))), fields.map((f) => f.clues));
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

  // keyup & InputEvent too: React/Vue/Angular/Fluent UI and postal code lookups (AjaxZip3) rely on them.
  function fire(el, text) {
    el.dispatchEvent(new FocusEvent('focus'));
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
    const ev = typeof InputEvent === 'function' && text !== undefined
      ? new InputEvent('input', { bubbles: true, composed: true, inputType: text ? 'insertText' : 'deleteContentBackward', data: text || null })
      : new Event('input', { bubbles: true, composed: true });
    el.dispatchEvent(ev);
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
  }

  // Frameworks (React etc.) watch the value property and _valueTracker on the element;
  // resetting _valueTracker after the prototype setter guarantees React commits the change.
  function setNativeValue(el, value) {
    const prev = el.value;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    if (el._valueTracker && typeof el._valueTracker.setValue === 'function') el._valueTracker.setValue(prev);
  }

  const isGroup = (f) => f.kind === 'radio' || f.kind === 'check';
  function listboxSelected(el) {
    return listboxOpts(el).find((o) => o.getAttribute('aria-selected') === 'true') || null;
  }
  function current(f) {
    if (isGroup(f)) return f.els.map((r, i) => (isChecked(r) ? i + ':' + (r.value || radioText(r)) : '')).filter(Boolean).join(',');
    if (f.kind === 'listbox') { const s = listboxSelected(f.els[0]); return s ? (s.getAttribute('data-value') ?? clean(textOf(s))) : ''; }
    return f.els[0].value;
  }
  function isEmpty(f) {
    const el = f.els[0];
    if (isGroup(f)) return !f.els.some(isChecked);
    if (f.kind === 'select') return el.selectedIndex <= 0 || el.value === '';
    if (f.kind === 'listbox') {
      const s = listboxSelected(el);
      if (!s) return true;
      const dv = s.getAttribute('data-value');
      if (dv !== null) return dv === '';
      return /^(選択|--|未選択|choose|select)/i.test(clean(textOf(s)));
    }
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
    } else if (f.kind === 'listbox') {
      const opts = listboxOpts(el);
      const i = C.matchOption(opts.map((o) => ({ value: o.getAttribute('data-value') ?? clean(textOf(o)), text: o.getAttribute('aria-label') || clean(textOf(o)) })), f.slot, value);
      if (i < 0) return 'nomatch';
      if (el.getAttribute('aria-expanded') === 'false') el.click();
      opts[i].click();
      fire(el);
    } else if (isGroup(f)) {
      const i = C.matchOption(f.els.map((r) => ({ value: r.value || r.getAttribute('data-value') || '', text: radioText(r) })), f.slot, value);
      if (i < 0) return 'nomatch';
      // A checkbox / toggle pair may already have the other option active; only the chosen one stays.
      const clickChoice = (r) => {
        if (r.tagName === 'INPUT' && r.labels && r.labels[0] && !shown(r, [r])) r.labels[0].click();
        else r.click();
      };
      if (f.kind === 'check') f.els.forEach((r, k) => { if (k !== i && isChecked(r)) clickChoice(r); });
      if (!isChecked(f.els[i])) clickChoice(f.els[i]);
      fire(f.els[i]);
    } else {
      // Decision C: a value that does not fit is not cut short; the field is left for the user.
      // A postal code or phone number may drop its hyphens to fit.
      const fit = C.fitLength(f.slot, value, el.maxLength);
      if (fit == null) return 'toolong';
      setNativeValue(el, fit);
      fire(el, fit);
    }
    state.filled.set(el, current(f));
    return 'filled';
  }

  function clearField(f) {
    if (isGroup(f)) f.els.forEach((r) => { if (r.tagName === 'INPUT') r.checked = false; else if (isChecked(r)) r.click(); });
    else if (f.kind === 'select') f.els[0].selectedIndex = 0;
    else if (f.kind === 'listbox') { const first = listboxOpts(f.els[0])[0]; if (first) first.click(); }
    else setNativeValue(f.els[0], '');
    fire(f.els[0], '');
    state.filled.delete(f.els[0]);
  }

  const OUTLINE = {
    filled: '2px solid #1a7f37', click: '2px dotted #0969da',
    unknown: '2px dashed #9a6700', nodata: '2px dashed #9a6700', nomatch: '2px dashed #9a6700', toolong: '2px dashed #9a6700',
    unclear: '2px dashed #9a6700',
  };
  // !important so a page cannot hide which fields were filled (outline:none!important).
  const OUTLINE_PROPS = ['outline', 'outline-offset'];
  function mark(f) {
    for (const e of f.els) {
      const target = isGroup(f) && e.labels && e.labels[0] ? e.labels[0] : e;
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
    const got = await chrome.storage.local.get(['profile', 'sites', 'settings']);
    state.profile = C.sanitizeProfile(got.profile);
    state.sites = C.sanitizeSites(got.sites);
    state.settings = C.sanitizeSettings(got.settings);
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
    .short { display: none; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .small .short { display: block; flex: 1; }
    .small .sp { display: none; }
    @media (max-width: 420px) { .small .ttl { display: none; } }
    .small .body { display: none; }
    .sp { flex: 1; }
    .sum { margin: 8px 0 0; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .badge { display: inline-flex; align-items: baseline; gap: 3px; padding: 2px 8px; border-radius: 6px; font-size: 12px; line-height: 1.5; border: 1px solid #d0d7de; background: #f6f8fa; color: #1f2328; }
    .badge.filled { border: 2px solid #1a7f37; background: #dafbe1; color: #116329; }
    .badge.missed { border: 2px dashed #9a6700; background: #fff8c5; color: #7d4e00; }
    .badge.click { border: 2px dotted #0969da; background: #ddf4ff; color: #0550ae; }
    .sum b { margin: 0 1px; font-size: 14px; }
    .sum b.act { font-size: 16px; }
    .todo { margin: 6px 0 0; font-size: 12px; color: #1f2328; }
    .todo:empty { display: none; }
    .ask { display: none; position: fixed; left: 0; top: 0; z-index: 2147483647; width: 280px; max-width: calc(100vw - 16px);
      box-sizing: border-box; padding: 8px 10px; border-radius: 8px; background: #ddf4ff; border: 1px solid #54aeff; color: #1f2328;
      box-shadow: 0 4px 12px rgba(0,0,0,.18); pointer-events: auto;
      font: 14px/1.5 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", sans-serif; }
    .ask.on { display: block; }
    .askttl { margin: 0; font-size: 12px; color: #59636e; }
    .asktext { margin: 0; font-size: 14px; font-weight: 700; overflow-wrap: anywhere; }
    .askhint { margin: 2px 0 0; font-size: 12px; color: #59636e; }
    .askhint:empty { display: none; }
    .ask .row { margin-top: 6px; }
    .ask .ok { background: #0969da; border-color: #0969da; color: #fff; }
    .ask.done .row { display: none; }
    .note { margin: 6px 0 0; color: #59636e; font-size: 12px; }
    details { margin-top: 6px; font-size: 13px; }
    summary { cursor: pointer; color: #0969da; }
    ul { margin: 4px 0 0; padding-left: 18px; color: #1f2328; }
    .sel { margin-top: 8px; padding-top: 8px; border-top: 1px solid #d0d7de; }
    .fix { margin-top: 8px; padding-top: 8px; border-top: 1px solid #d0d7de; }
    .fix summary { font-weight: 600; }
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
    click: (f) => 'この欄をクリックすると、「' + itemName(f.slot) + '」を入れるか聞きます。',
    choose: (f) => '「' + C.SLOTS[f.slot] + '」は自動では入れません。自分で選んでください。',
    chosen: () => '自分で選んだので、触っていません。',
    unclear: () => 'この欄ははっきり見えていないので、入れていません。',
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
  // `all` comes first and resets every property; the ones after it are set on top. translate,
  // scale, rotate, zoom and contain are named again so that the question cannot be moved
  // under the cursor, or trapped in a box, by the page's CSS (P1).
  const HOST_STYLE = {
    all: 'initial', translate: 'none', scale: 'none', rotate: 'none', zoom: '1', contain: 'none',
    'content-visibility': 'visible', 'mix-blend-mode': 'normal', 'backdrop-filter': 'none', perspective: 'none',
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
    const close = el('button', { class: 'x', type: 'button', 'aria-label': '閉じる（緑と茶色の枠は残ります）' }, '×');
    hd.append(el('span', { class: 'ttl' }, '就活オートフィル'), short, el('span', { class: 'sp' }), toggle, close);

    const body = el('div', { class: 'body' });
    const sum = el('p', { class: 'sum', 'aria-live': 'polite' });
    const todo = el('p', { class: 'todo' });
    const nextRow = el('div', { class: 'row' });
    const next = el('button', { class: 'next', type: 'button' }, '次へ');
    const nextNote = el('span');
    nextRow.append(next, nextNote);
    const details = el('details');
    const list = el('ul');
    details.append(el('summary', null, '入れた項目'), list);
    const note = el('p', { class: 'note' }, '自動入力の結果です。緑の枠＝入力済み／茶色の点線＝未入力です。送信の前に見直してください。');
    const fix = el('details', { class: 'fix' });
    fix.append(el('summary', null, '空欄・誤入力を直す（記憶させる）'));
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
    const apply = el('button', { class: 'apply', type: 'button', 'aria-disabled': 'true' }, '覚える');
    const applyNote = el('span', null, '選んだ項目をこの欄に入れて、このサイト用に覚えます');
    applyRow.append(apply, applyNote);
    sel.append(selInfo, select, applyRow);
    const resetRow = el('div', { class: 'row' });
    const reset = el('button', { class: 'reset', type: 'button' }, 'リセット');
    resetRow.append(reset, el('span', null, 'このサイトで選び直した項目を消します'));
    fix.append(sel, resetRow);
    const msg = el('p', { class: 'msg', role: 'status' });
    body.append(sum, note, todo, nextRow, details, fix, msg);
    // The question after a press on a click-to-fill field. Outside .body, so it shows while
    // the panel is collapsed too.
    const askBox = el('div', { class: 'ask', role: 'group', 'aria-label': '就活オートフィルの確認' });
    const askText = el('p', { class: 'asktext', 'aria-live': 'polite' });
    const askHint = el('p', { class: 'askhint' });
    const askRow = el('div', { class: 'row' });
    const ok = el('button', { class: 'ok', type: 'button' }, '入れる');
    const no = el('button', { class: 'no', type: 'button' }, 'やめる');
    askRow.append(ok, no);
    askBox.append(el('p', { class: 'askttl' }, '就活オートフィル'), askText, askHint, askRow);
    box.append(hd, body);
    root.append(el('style', null, PANEL_CSS), box, askBox);
    ok.addEventListener('pointerdown', trusted(() => { if (state.ask) state.ask.downAt = performance.now(); }));
    ok.addEventListener('click', trusted(onConfirm));
    no.addEventListener('click', trusted(closeAsk));
    watchAsk(askBox);

    toggle.addEventListener('click', trusted(() => { state.collapsed = !state.collapsed; refreshPanel(); }));
    close.addEventListener('click', trusted(closePanel));
    next.addEventListener('click', trusted(goNext));
    select.addEventListener('change', trusted(() => preview(select.value)));
    apply.addEventListener('click', trusted(() => { if (apply.getAttribute('aria-disabled') !== 'true') onPick(select.value); }));
    reset.addEventListener('click', trusted(onReset));
    return { host, box, short, toggle, sum, todo, next, nextNote, list, note, fix, selInfo, select, apply, msg, askBox, askText, askHint, ok };
  }

  function counts() {
    const n = (pred) => state.fields.filter(pred).length;
    return {
      filled: n((f) => f.status === 'filled'),
      click: n((f) => f.status === 'click'),
      choose: n((f) => f.status === 'choose'),
      missed: n((f) => MISSED.includes(f.status)),
      kept: n((f) => f.status === 'kept'),
    };
  }

  // Each state has one name everywhere in the panel. Counts of zero are left out; the ones
  // the user has to act on are the large numbers.
  function countParts(c) {
    const unseen = state.settings && state.settings.confirmClick ? state.unseen : 0;
    return [
      ['入れた', c.filled, false, 'filled'], ['クリック待ち', c.click, true, 'click'],
      ['自分で選ぶ', c.choose, true, 'choose'], ['入らなかった', c.missed, true, 'missed'],
      ['元から入っていた', c.kept, false, 'kept'], ['見えない欄', unseen, false, 'unseen'],
    ].filter(([, n]) => n > 0);
  }

  function refreshPanel() {
    const p = state.panel;
    if (!p) return;
    if (state.collapsed == null) state.collapsed = innerWidth < 600 || innerHeight < 500;
    const c = counts();
    p.box.classList.toggle('small', state.collapsed);
    p.toggle.textContent = state.collapsed ? '開く' : '畳む';
    const parts = countParts(c);
    // Collapsed: what is left to do, else what was done.
    const act = parts.filter(([, , a]) => a);
    p.short.textContent = (act.length ? act : parts).map(([name, n]) => name + n).join('・') || '入れる欄なし';
    p.sum.textContent = '';
    if (!parts.length) p.sum.append('入れる欄が見つかりませんでした');
    parts.forEach(([name, n, a, cls]) => {
      const badge = el('span', { class: 'badge ' + cls }, name + ' ');
      badge.append(el('b', a ? { class: 'act' } : null, String(n)));
      p.sum.append(badge);
    });
    if (state.settings && state.settings.confirmClick && state.unseen) p.sum.append('（入れていません）');
    p.todo.textContent = [
      c.click ? '青い点線の枠をクリックすると、入れるか確認します。' : '',
      c.choose ? '性別は自分で選んでください。' : '',
    ].join('');
    const left = c.click + c.choose + c.missed;
    p.next.textContent = c.click ? '次の確認欄へ' : '次の未入力欄へ';
    p.next.setAttribute('aria-disabled', left ? 'false' : 'true');
    p.nextNote.textContent = left ? 'あと' + left + '件（クリックで移動）' : '見直す欄はありません';
    p.note.textContent = state.settings && state.settings.confirmClick
      ? '自動入力の結果です。緑＝入力済み／青い点線＝クリックで確認／茶色の点線＝未入力。送信前に見直してください。'
      : '自動入力の結果です。緑の枠＝入力済み／茶色の点線＝未入力（手動で確認）。送信の前に見直してください。';
    p.list.textContent = '';
    const names = [...new Set(state.fields.filter((f) => f.status === 'filled').map((f) => C.SLOTS[f.slot]))];
    for (const name of names) p.list.append(el('li', null, name));
  }

  function showPanel() {
    if (!state.panel) {
      state.panel = buildPanel();
      document.addEventListener('pointerdown', onUserPointer, true);
      document.addEventListener('click', onUserPointer, true);
    }
    if (!state.panel.host.isConnected) document.documentElement.append(state.panel.host);
    refreshPanel();
  }

  // Closing keeps the outlines so the user can still see what to check. Clicks no longer
  // fill, so the "click to fill" outlines go.
  function closePanel() {
    if (state.stopWatch) { state.stopWatch(); state.stopWatch = null; }
    document.removeEventListener('pointerdown', onUserPointer, true);
    document.removeEventListener('click', onUserPointer, true);
    if (state.panel) state.panel.host.remove();
    state.panel = null;
    state.selected = null;
    state.ask = null;
    for (const f of state.fields) if (f.status === 'click') { f.status = 'waiting'; mark(f); }
  }

  function clearSelection() {
    state.selected = null;
    closeAsk();
    const p = state.panel;
    if (!p) return;
    p.selInfo.textContent = DEFAULT_SELINFO;
    p.select.value = '';
    p.select.disabled = true;
    p.apply.setAttribute('aria-disabled', 'true');
    p.msg.textContent = '';
  }

  // The field (or radio/checkbox group, through its labels) an element belongs to. Only the
  // test hook uses the label route for text boxes.
  function fieldOf(target) {
    return state.fields.find((f) => f.els.includes(target) ||
      (f.kind === 'listbox' && f.els[0].contains(target)) ||
      (isGroup(f) && f.els.some((r) => r.contains(target) || [...(r.labels || [])].some((l) => l.contains(target)))));
  }

  // The field the user pressed with the pointer: the event's own target, at a point inside it.
  // A label (or a button inside one) points at its control with `for`, possibly a field far
  // away, so a label never stands for a text box (S1). A click made by a key (Enter, Space:
  // detail 0) is not a press. Radios and checkboxes may be pressed through their labels; they
  // are only selected, never filled by this.
  function pressedField(e) {
    if (e.type === 'click' && e.detail === 0) return null;
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    const f = fieldOf(target);
    if (!f) return null;
    if (isGroup(f)) return f;
    const box = f.kind === 'listbox' ? f.els[0] : target;
    const r = box.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    return (f.els[0] === target || (f.kind === 'listbox' && f.els[0].contains(target))) && inside ? f : null;
  }

  // Plan 2: birth, address and phone go only into a field the user pressed, with the other
  // boxes of the same split field (郵便番号 3+4, 電話 3つ). The signal is a real pointer press:
  // el.focus() from the page fires a trusted focusin, so focus is not enough, and only a real
  // press changes the field chosen in the panel (S3).
  // A press only asks; the value goes in when the user presses 入れる in our closed panel (S2).
  // Checking at the moment of a press whether the field is visible cannot be trusted: the
  // page's own listeners run first and can make a faint field opaque for exactly that moment.
  // The question names the item in our words, so a press on a decoy that asks for 携帯電話
  // shows the user what is going on. The visibility checks stay, to refuse plain traps early.
  const onUserPointer = trusted((e) => {
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    // A press anywhere but on the asked field or on our panel (the host, from outside) closes
    // the question, so it cannot wait for a later click.
    if (e.type === 'pointerdown' && state.ask && state.panel && e.target !== state.panel.host && !state.ask.f.els.includes(target)) closeAsk();
    const f = pressedField(e);
    if (!f) return;
    if (e.type === 'pointerdown') select(f);
    if (isGroup(f)) {
      // Ticking a choice is the user's own answer; it is left as they chose.
      if (f.status === 'choose' && e.type === 'click') setTimeout(() => { if (!isEmpty(f)) { f.status = 'chosen'; mark(f); refreshPanel(); select(f); } }, 0);
      return;
    }
    if (f.status !== 'click' || e.type !== 'pointerdown') return;
    ghosts = findGhosts();
    if (!f.clear || !seen(f.els[0], 0.5)) { refuse([f]); return; }
    const run = f.run == null ? [f] : state.fields.filter((g) => g.run === f.run && g.status === 'click');
    ask(f, run);
  });

  // The item a click-to-fill field takes, by one name: postal1 + postal2 is 郵便番号,
  // birthYear… is 生年月日.
  const itemName = (slot) => C.SLOTS[String(slot).replace(/[123]$|(Year|Month|Day)$/, '')] || C.SLOTS[slot];

  // P1: 入れる is a click in our closed panel, but a page can still lay a box that lets clicks
  // through over the question, move it under the cursor with CSS, or have a double click land
  // on it. So besides a real click, 入れる needs: the press on it began ASK_DELAY after the
  // question appeared or last moved; the browser's own occlusion tracking (IntersectionObserver
  // with trackVisibility) has seen the question unobstructed for that long; no box that lets
  // clicks through lies over the button now; and the question is where we put it.
  const ASK_DELAY = 600;
  let askIO = null, askSeenSince = 0;
  function watchAsk(box) {
    try {
      askIO = new IntersectionObserver((entries) => {
        for (const en of entries) {
          const vis = en.isVisible === undefined ? en.isIntersecting : en.isVisible;
          askSeenSince = vis ? (askSeenSince || performance.now()) : 0;
        }
      }, { trackVisibility: true, delay: 100 });
      askIO.observe(box);
    } catch (err) { askIO = null; }
  }

  function ask(f, run) {
    const p = state.panel;
    if (!p) return;
    clearTimeout(state.askDoneTimer);
    state.ask = { f, run, shownAt: performance.now(), downAt: 0, pos: null };
    p.askText.textContent = '「' + itemName(f.slot) + '」を入れます' + (run.length > 1 ? '（' + run.length + 'つの欄）' : '') + '。';
    p.askHint.textContent = '画面の見出しと違うときは「やめる」を押してください。';
    p.askBox.classList.remove('done');
    p.askBox.classList.add('on');
    placeAsk();
    addEventListener('scroll', placeAsk, true);
    addEventListener('resize', placeAsk);
  }

  // Q3: next to the pressed field (to its right, else below or above), not in the panel.
  // Moving it starts the wait again, so a page cannot scroll it under the cursor.
  function placeAsk() {
    const a = state.ask, p = state.panel;
    if (!a || !p) return;
    // Around all the boxes of the item, so the question covers none of them (3+4, 年月日).
    const rs = a.run.map((g) => g.els[0].getBoundingClientRect());
    const r = { left: Math.min(...rs.map((x) => x.left)), right: Math.max(...rs.map((x) => x.right)), top: Math.min(...rs.map((x) => x.top)), bottom: Math.max(...rs.map((x) => x.bottom)) };
    r.height = r.bottom - r.top;
    const box = p.askBox;
    const w = box.offsetWidth, h = box.offsetHeight, m = 8;
    let left, top;
    if (r.right + m + w <= innerWidth - m) { left = r.right + m; top = r.top + r.height / 2 - h / 2; }
    else { left = r.left; top = r.bottom + m + h <= innerHeight - m ? r.bottom + m : r.top - m - h; }
    left = Math.round(Math.min(Math.max(left, m), innerWidth - w - m));
    top = Math.round(Math.min(Math.max(top, m), innerHeight - h - m));
    box.style.left = left + 'px';
    box.style.top = top + 'px';
    if (!a.pos || a.pos[0] !== left || a.pos[1] !== top) a.shownAt = performance.now();
    a.pos = [left, top];
  }

  function closeAsk() {
    state.ask = null;
    removeEventListener('scroll', placeAsk, true);
    removeEventListener('resize', placeAsk);
    if (state.panel) state.panel.askBox.classList.remove('on', 'done');
  }

  function onConfirm(e) {
    const a = state.ask, p = state.panel;
    if (!a || !p) return;
    const now = performance.now();
    // A key press on the focused button has no pointer press; the key press is the moment.
    const pressedAt = e.detail > 0 ? a.downAt : now;
    const settled = pressedAt - a.shownAt >= ASK_DELAY;
    const seenLong = askIO ? askSeenSince > 0 && pressedAt - askSeenSince >= ASK_DELAY - 150 : true;
    ghosts = findGhosts();
    const r = p.ok.getBoundingClientRect();
    const covered = [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5]].some(([fx, fy]) => ghostAt(r.left + r.width * fx, r.top + r.height * fy, p.host));
    const q = p.askBox.getBoundingClientRect();
    const inPlace = !!a.pos && Math.abs(q.left - a.pos[0]) <= 2 && Math.abs(q.top - a.pos[1]) <= 2;
    if (!settled || !seenLong || covered || !inPlace) {
      p.askHint.textContent = '確かめてから、もう一度押してください。';
      a.shownAt = now;
      return;
    }
    const f = a.f;
    if (f.status !== 'click') { closeAsk(); return; }
    const ok = (g) => g.status === 'click' && g.clear && g.els[0].isConnected && seen(g.els[0], 0.5);
    if (!ok(f)) { closeAsk(); refuse(a.run); return; }
    // The user may have typed into a box without clicking it (Tab); as in decisions A and B,
    // a split field with any box of theirs is left alone whole.
    if (a.run.some((g) => !isEmpty(g))) {
      for (const g of a.run) { g.status = 'kept'; mark(g); }
    } else {
      for (const g of a.run) { g.status = ok(g) ? fillField(g) : 'unclear'; mark(g); }
    }
    refreshPanel();
    select(f);
    // Says what went in for a moment, where the user is looking.
    state.ask = null;
    p.askText.textContent = '「' + itemName(f.slot) + '」を入れました。';
    p.askHint.textContent = '';
    p.askBox.classList.add('done');
    state.askDoneTimer = setTimeout(() => { if (!state.ask) closeAsk(); }, 1200);
  }

  function refuse(fields) {
    for (const g of fields) { g.status = 'unclear'; mark(g); }
    refreshPanel();
    select(fields[0]);
    setMsg('この欄ははっきり見えていないので、入れていません。');
  }

  const fieldLabel = (f) => clean([f.clues.near, f.clues.own || f.clues.before].join(' ')).slice(0, 40) || '見出しのない欄';

  // P3: the heading is the page's own text, and says so.
  function select(f) {
    const p = state.panel;
    if (!f || !p) return;
    if (state.ask && state.ask.f !== f) closeAsk();
    state.selected = f;
    if (f.status !== 'click' && p.fix) p.fix.open = true;
    p.selInfo.textContent = '選んだ欄（ページの見出し）: ' + fieldLabel(f) + '\n' + (REASON[f.status] ? REASON[f.status](f) : '');
    p.select.disabled = false;
    const map = hasOwn(state.sites, state.host) ? state.sites[state.host] : {};
    p.select.value = hasOwn(map, f.key) ? map[f.key] : '';
    p.apply.setAttribute('aria-disabled', 'true');
  }

  // A choice in the list only says what 覚える would do; the field is not touched.
  function preview(value) {
    const f = state.selected;
    const p = state.panel;
    if (!f || !p) return;
    closeAsk();
    const what = value === 'skip' ? '何も入れない' : value ? '「' + C.SLOTS[value] + '」を入れる' : '自動の判定に戻す';
    p.selInfo.textContent = '選んだ欄（ページの見出し）: ' + fieldLabel(f) + '\n「覚える」を押すと、' + what + '。';
    p.apply.setAttribute('aria-disabled', 'false');
  }

  // Fields the user still has to look at: click to fill, choose, or not filled. Moving there
  // only focuses the field; it is not a press, so nothing goes in.
  const toLookAt = (f) => MISSED.includes(f.status) || f.status === 'click' || f.status === 'choose';
  function goNext() {
    const missed = state.fields.filter(toLookAt);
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
    // Birth, address and phone only into a field the user can plainly see (S3).
    ghosts = findGhosts();
    if (C.needsClick(value || f.auto) && !seen(f.els[0], 0.5)) { setMsg('この欄ははっきり見えていないので、入れていません。'); return; }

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

  // Brief post-fill watcher (1.5s) for real-site async scripts triggered by our own fill:
  // 1) Dependent <select>s (e.g. faculty -> department, pref -> city) whose options load after change.
  // 2) Postal lookups (e.g. AjaxZip3) that overwrite an address box with only "市区町村+町名", wiping 番地.
  // Never overwrites any field the user touched with a trusted event.
  const ADDR_RESTORE_SLOT = /^(home)?(city|street|cityStreet|cityRest|streetBuilding|prefCityStreet|address)$/;
  function watchPostFill() {
    if (state.stopWatch) { state.stopWatch(); state.stopWatch = null; }
    const pendingSelects = state.fields.filter((f) => f.kind === 'select' && f.status === 'nomatch');
    const filledPostal = state.fields.some((f) => f.status === 'filled' && /^(home)?postal/.test(f.slot || ''));
    const filledAddrs = filledPostal
      ? state.fields.filter((f) => f.kind === 'text' && f.status === 'filled' && ADDR_RESTORE_SLOT.test(f.slot || ''))
        .map((f) => ({ f, want: state.filled.get(f.els[0]) || '' })).filter((x) => x.want.length > 0)
      : [];
    if (!pendingSelects.length && !filledAddrs.length) return;

    const touched = new WeakSet();
    const onTouch = (e) => { if (e.isTrusted && e.target) touched.add(e.target); };
    document.addEventListener('input', onTouch, true);
    document.addEventListener('keydown', onTouch, true);
    document.addEventListener('change', onTouch, true);

    const retry = () => {
      let changed = false;
      for (const f of pendingSelects) {
        const el = f.els[0];
        if (f.status !== 'nomatch' || !el.isConnected || touched.has(el) || !isEmpty(f)) continue;
        const st = fillField(f);
        if (st === 'filled') { f.status = 'filled'; mark(f); changed = true; }
      }
      for (const item of filledAddrs) {
        const el = item.f.els[0];
        if (!el.isConnected || touched.has(el)) continue;
        const cur = el.value;
        // Restore only if a page script shortened our fuller address to a prefix (e.g. "新宿区西新宿1-2-3" -> "新宿区西新宿").
        if (cur && cur.length < item.want.length && item.want.startsWith(cur)) {
          if (fillField(item.f) === 'filled') { mark(item.f); changed = true; }
        }
      }
      if (changed) refreshPanel();
    };

    const obs = pendingSelects.length && typeof MutationObserver === 'function' ? new MutationObserver(retry) : null;
    if (obs) for (const f of pendingSelects) obs.observe(f.els[0], { childList: true });
    const t1 = setTimeout(retry, 450);
    const t2 = setTimeout(retry, 950);
    const done = setTimeout(() => { if (state.stopWatch) { state.stopWatch(); state.stopWatch = null; } }, 1500);
    state.stopWatch = () => {
      clearTimeout(t1); clearTimeout(t2); clearTimeout(done);
      if (obs) obs.disconnect();
      document.removeEventListener('input', onTouch, true);
      document.removeEventListener('keydown', onTouch, true);
      document.removeEventListener('change', onTouch, true);
    };
  }

  async function run() {
    if (state.stopWatch) { state.stopWatch(); state.stopWatch = null; }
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
    // Snapshot emptiness before filling anything: on sites like Sonar ATS (nttdata.snar.jp),
    // filling current address fires onchange handlers (msbSetKAddress) that copy current address
    // into home address mid-loop, which would otherwise make home address look pre-filled ('kept').
    const wasEmpty = new Map(state.fields.map((f) => [f, isEmpty(f)]));
    // Decision A: a split field (姓+名, 郵便番号 3+4) with any box the user filled is left alone whole.
    const keptRuns = new Set(state.fields.filter((f) => f.run != null && !wasEmpty.get(f) && !isOurs(f)).map((f) => f.run));
    const cautious = !!(state.settings && state.settings.confirmClick);
    for (const f of state.fields) {
      if (!wasEmpty.get(f) && !isOurs(f)) f.status = 'kept';
      else if (!f.mapped && f.run != null && keptRuns.has(f.run)) f.status = 'kept';
      // Optional cautious mode (Plan 2): birth, gender, address and phone wait for the user's click.
      // By default (cautious === false), all visible fields fill immediately in one shot.
      else if (cautious && C.needsClick(f.slot) && !isOurs(f)) f.status = isGroup(f) ? 'choose' : 'click';
      else if (!isEmpty(f) && !isOurs(f) && C.valueFor(f.slot, state.profile, hintsOf(f)) == null) f.status = 'nodata';
      else f.status = fillField(f);
    }
    // Whether each click-to-fill box is plainly visible now; a press only fills one that was (S2).
    ghosts = findGhosts();
    for (const f of state.fields) {
      if (f.status === 'click') f.clear = seen(f.els[0], 0.5);
      mark(f);
    }
    showPanel();
    if (!cautious) watchPostFill();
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
