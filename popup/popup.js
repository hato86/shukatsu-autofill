// Popup: edit the profile and fill the current tab.
(function () {
  'use strict';
  const C = globalThis.AutofillCore;
  const form = document.getElementById('profile');
  const statusEl = document.getElementById('status');

  // Fields that read naturally at full width; the rest sit two per row.
  const WIDE = new Set(['email', 'email2', 'street', 'building', 'addressKana', 'university', 'department', 'homeStreet', 'homeBuilding']);

  function setStatus(text, isError) {
    statusEl.textContent = text;
    statusEl.classList.toggle('error', !!isError);
  }

  function build() {
    const sections = new Map();
    for (const f of C.PROFILE_FIELDS) {
      if (!sections.has(f.section)) {
        const fs = document.createElement('fieldset');
        const lg = document.createElement('legend');
        lg.textContent = f.section;
        const grid = document.createElement('div');
        grid.className = 'grid';
        fs.append(lg, grid);
        form.append(fs);
        sections.set(f.section, grid);
      }
      const label = document.createElement('label');
      if (WIDE.has(f.key) || f.type === 'date' || f.type === 'month') label.className = 'wide';
      label.textContent = f.label;
      let input;
      if (f.options) {
        input = document.createElement('select');
        for (const o of f.options) {
          const opt = document.createElement('option');
          opt.value = o;
          opt.textContent = o || '選択しない';
          input.append(opt);
        }
      } else {
        input = document.createElement('input');
        input.type = f.type || 'text';
        if (f.example) input.placeholder = '例: ' + f.example;
        input.maxLength = 200;
      }
      input.name = f.key;
      label.append(input);
      sections.get(f.section).append(label);
    }
  }

  function read() {
    const out = {};
    for (const k of C.PROFILE_KEYS) {
      const v = form.elements[k].value.trim();
      if (v) out[k] = v;
    }
    return C.sanitizeProfile(out);
  }

  async function load() {
    const got = await chrome.storage.local.get('profile');
    const p = C.sanitizeProfile(got.profile);
    for (const k of C.PROFILE_KEYS) form.elements[k].value = p[k] || '';
  }

  async function save() {
    await chrome.storage.local.set({ profile: read() });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await save();
      setStatus('保存しました。');
    } catch (err) {
      setStatus('保存できませんでした: ' + (err && err.message || err), true);
    }
  });

  document.getElementById('fill').addEventListener('click', async () => {
    try {
      await save();
    } catch (err) {
      setStatus('保存できなかったので入力を止めました: ' + (err && err.message || err), true);
      return;
    }
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ['src/core.js', 'src/fill.js'],
      });
      window.close();
    } catch (err) {
      setStatus('このページには入力できません（ブラウザの設定画面などは対象外です）。', true);
    }
  });

  // The suggested shortcut is dropped when another extension already uses it.
  const line = document.getElementById('shortcut-line');
  line.hidden = true;
  chrome.commands.getAll().then((cmds) => {
    const c = cmds.find((x) => x.name === 'fill-form');
    if (c && c.shortcut) { document.getElementById('shortcut').textContent = c.shortcut; line.hidden = false; }
  }).catch(() => {});

  build();
  load().catch((err) => setStatus('読み込めませんでした: ' + (err && err.message || err), true));
})();
