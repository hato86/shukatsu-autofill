// Test harness for the form pages. Loaded before core.js and fill.js.
// Stands in for chrome.storage with a fake profile, then compares every [data-expect]
// field after the fill. Results: window.__check() and the #result element.
(function () {
  'use strict';
  const PROFILE = {
    lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
    lastNameRoma: 'Yamada', firstNameRoma: 'Taro', birth: '2003-04-05', gender: '男性',
    email: 'taro@example.com', email2: 'taro.m@example.jp', telMobile: '090-1234-5678', telHome: '03-1234-5678',
    postal: '160-0023', pref: '東京都', city: '新宿区', street: '西新宿1-2-3', building: 'ハイツ101',
    addressKana: 'トウキョウトシンジュククニシシンジュク', nearestStation: '新宿駅',
    university: '架空大学', universityKana: 'カクウダイガク', schoolFounder: '国立', faculty: '工学部', department: '情報工学科', lab: '情報システム研究室', research: '自然言語処理', bunri: '理系', enroll: '2024-04', grad: '2027-03',
    github: 'https://github.com/taro-example',
    homePostal: '530-0001', homePref: '大阪府', homeCity: '大阪市北区', homeStreet: '梅田1-1-1', homeTel: '06-1111-2222',
  };
  const opts = document.currentScript.dataset;
  const cautious = new URLSearchParams(location.search).has('cautious') || !!opts.cautious;
  const store = {
    profile: opts.empty ? {} : PROFILE,
    sites: JSON.parse(opts.sites || '{}'),
    settings: { confirmClick: cautious },
  };
  globalThis.chrome = {
    // Tells fill.js it runs on a test page (no isolated world): the panel stays inspectable.
    __fake: true,
    storage: {
      local: {
        get: async (keys) => {
          if (opts.failGet) throw new Error('test: storage unavailable');
          const out = {};
          for (const k of [].concat(keys)) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
          return out;
        },
        set: async (obj) => { Object.assign(store, JSON.parse(JSON.stringify(obj))); },
      },
    },
    // Used only by the popup preview.
    commands: { getAll: async () => [{ name: 'fill-form', shortcut: 'Alt+Shift+J' }] },
    tabs: { query: async () => [{ id: 1 }] },
    scripting: { executeScript: async () => { globalThis.__injected = (globalThis.__injected || 0) + 1; } },
  };
  globalThis.__store = store;

  function actual(el) {
    if (el.type === 'radio' || el.type === 'checkbox') return el.checked ? 'checked' : '';
    if (el.hasAttribute('aria-pressed')) return el.getAttribute('aria-pressed') === 'true' ? 'checked' : '';
    const role = el.getAttribute('role');
    if (role === 'radio' || role === 'checkbox') return el.getAttribute('aria-checked') === 'true' ? 'checked' : '';
    if (role === 'listbox') {
      const s = el.querySelector('[role="option"][aria-selected="true"]');
      return s ? (s.getAttribute('data-value') ?? s.textContent.trim()) : '';
    }
    return el.value;
  }

  // In cautious mode (?cautious), [data-click] fields wait for a click; in default mode all fill at once.
  globalThis.__check = function () {
    const rows = [];
    for (const el of document.querySelectorAll('[data-expect]')) {
      const want = el.dataset.expect;
      const got = actual(el);
      const waiting = cautious && el.hasAttribute('data-click') && got === '';
      rows.push({ id: el.id || el.name, want, got, ok: want === got || waiting, waiting });
    }
    const failed = rows.filter((r) => !r.ok);
    const waiting = rows.filter((r) => r.waiting && r.want !== '').length;
    const out = document.getElementById('result');
    if (out) out.textContent = (failed.length ? 'NG ' + failed.length + '/' + rows.length + '\n' + failed.map((r) => r.id + ': want ' + JSON.stringify(r.want) + ' got ' + JSON.stringify(r.got)).join('\n') : 'OK ' + rows.length + '/' + rows.length) +
      (waiting ? '\nクリック待ち ' + waiting : '');
    return { total: rows.length, failed, waiting };
  };
  document.addEventListener('click', () => setTimeout(() => globalThis.__check(), 50), true);

  window.addEventListener('load', async () => {
    const self = globalThis.__shukatsuAutofill;
    if (self) await self.lastRun;
    globalThis.__check();
    globalThis.__done = true;
  });
})();
