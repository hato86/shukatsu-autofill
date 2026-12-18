// Popup: edit the profile (saved as you type) and fill the current tab.
(function () {
  'use strict';
  const C = globalThis.AutofillCore;
  const form = document.getElementById('profile');
  const statusEl = document.getElementById('status');
  const savedEl = document.getElementById('saved');
  const hintEl = document.getElementById('hint');
  const fillBtn = document.getElementById('fill');

  // Fields that read naturally at full width; the rest sit two per row.
  const WIDE = new Set(['email', 'email2', 'github', 'street', 'building', 'addressKana', 'university', 'universityKana', 'department', 'lab', 'research', 'homeStreet', 'homeBuilding']);

  // Set when the stored profile could not be read: saving now would replace it with blanks.
  let loadFailed = false;
  let shortcut = '';

  function setStatus(el, text, isError) {
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  }

  function build() {
    const sections = new Map();
    for (const f of C.PROFILE_FIELDS) {
      if (!sections.has(f.section)) {
        const fs = document.createElement('fieldset');
        const lg = document.createElement('legend');
        lg.textContent = f.section;
        if (f.section === '帰省先') {
          const copyBtn = document.createElement('button');
          copyBtn.type = 'button';
          copyBtn.className = 'sub-btn';
          copyBtn.id = 'copy-home';
          copyBtn.textContent = '現住所をコピー';
          copyBtn.addEventListener('click', copyAddressToHome);
          lg.append(copyBtn);
        }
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
          opt.textContent = o || '未登録';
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
    const optFs = document.createElement('fieldset');
    const optLg = document.createElement('legend');
    optLg.textContent = '動作設定';
    const optLabel = document.createElement('label');
    optLabel.className = 'opt-check';
    const optCheck = document.createElement('input');
    optCheck.type = 'checkbox';
    optCheck.name = 'confirmClick';
    const optText = document.createElement('span');
    optText.textContent = '慎重モード（生年月日・性別・住所・電話は欄をクリックしてから入れる）';
    optLabel.append(optCheck, optText);
    optFs.append(optLg, optLabel);
    form.append(optFs);
  }

  function copyAddressToHome() {
    const pairs = [['postal', 'homePostal'], ['pref', 'homePref'], ['city', 'homeCity'], ['street', 'homeStreet'], ['building', 'homeBuilding']];
    for (const [src, dst] of pairs) form.elements[dst].value = form.elements[src].value;
    if (!form.elements.homeTel.value) form.elements.homeTel.value = form.elements.telHome.value || form.elements.telMobile.value;
    onEdit();
  }

  function readSettings() {
    return C.sanitizeSettings({ confirmClick: !!(form.elements.confirmClick && form.elements.confirmClick.checked) });
  }

  function read() {
    const out = {};
    for (const k of C.PROFILE_KEYS) {
      const v = form.elements[k].value.trim();
      if (v) out[k] = v;
    }
    return C.sanitizeProfile(out);
  }

  const isEmptyProfile = () => !Object.keys(read()).length;

  // The fill button explains itself next to it instead of being disabled (it stays reachable by Tab).
  function refreshHint() {
    let reason = '';
    if (loadFailed) reason = '保存済みのプロフィールを読み込めないので、自動入力と保存を止めています。';
    else if (isEmptyProfile()) reason = 'まず下の項目を登録してください。登録すると、開いているページのフォームに入れられます。';
    fillBtn.setAttribute('aria-disabled', reason ? 'true' : 'false');
    hintEl.textContent = reason || '開いているページのフォームに入れます。送信はしません。' + (shortcut ? 'ショートカット: ' + shortcut : '');
  }

  async function load() {
    const got = await chrome.storage.local.get(['profile', 'settings']);
    const p = C.sanitizeProfile(got.profile);
    const s = C.sanitizeSettings(got.settings);
    for (const k of C.PROFILE_KEYS) form.elements[k].value = p[k] || '';
    if (form.elements.confirmClick) form.elements.confirmClick.checked = s.confirmClick;
  }

  let pending = Promise.resolve();
  function save() {
    if (loadFailed) return Promise.reject(new Error('読み込めていないので保存しません'));
    // Queue writes so an older value never lands after a newer one.
    pending = pending.catch(() => {}).then(() => chrome.storage.local.set({ profile: read(), settings: readSettings() }));
    return pending;
  }

  form.addEventListener('submit', (e) => e.preventDefault());
  const onEdit = async () => {
    refreshHint();
    if (loadFailed) return;
    setStatus(savedEl, '保存中…');
    try {
      await save();
      setStatus(savedEl, '保存しました。');
    } catch (err) {
      setStatus(savedEl, '保存できませんでした: ' + (err && err.message || err), true);
    }
  };
  form.addEventListener('input', onEdit);
  form.addEventListener('change', onEdit);

  fillBtn.addEventListener('click', async () => {
    if (loadFailed) {
      setStatus(statusEl, '保存済みのプロフィールを読み込めません。拡張機能を読み込み直してから試してください。', true);
      return;
    }
    if (isEmptyProfile()) {
      setStatus(statusEl, 'まだプロフィールがありません。氏名から登録してください。', true);
      form.elements.lastName.focus();
      return;
    }
    try {
      await save();
    } catch (err) {
      setStatus(statusEl, '保存できなかったので自動入力を止めました: ' + (err && err.message || err), true);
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
      setStatus(statusEl, 'このページには入力できません（ブラウザの設定画面などは対象外です）。', true);
    }
  });

  // The suggested shortcut is dropped when another extension already uses it.
  chrome.commands.getAll().then((cmds) => {
    const c = cmds.find((x) => x.name === 'fill-form');
    shortcut = c && c.shortcut ? c.shortcut : '';
    refreshHint();
  }).catch(() => {});

  build();
  load()
    .catch((err) => {
      loadFailed = true;
      setStatus(statusEl, '保存済みのプロフィールを読み込めません: ' + (err && err.message || err), true);
    })
    .finally(() => {
      refreshHint();
      document.body.dataset.ready = '1';
    });
})();
