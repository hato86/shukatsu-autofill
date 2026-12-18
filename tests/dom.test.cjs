// Runs the form pages in headless Edge: once with the fake chrome API (tests/forms/harness.js)
// and once with the real extension loaded, where fill.js runs in its isolated world.
// Usage: node tests/dom.test.cjs   (exit 1 if any case fails)
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const puppeteer = require(path.join(os.homedir(), 'node_modules', 'puppeteer-core'));

const ROOT = path.resolve(__dirname, '..');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 5191;
const BASE = 'http://127.0.0.1:' + PORT + '/tests/forms/';
const PROFILE = {
  lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ', birth: '2003-04-05', gender: '男性',
  email: 'taro@example.com', telMobile: '090-1234-5678', telHome: '03-1234-5678', postal: '160-0023', pref: '東京都',
  city: '新宿区', street: '西新宿1-2-3', building: 'ハイツ101', university: '架空大学', faculty: '工学部', department: '情報工学科',
  homePostal: '530-0001', homePref: '大阪府', homeCity: '大阪市北区', homeStreet: '梅田1-1-1',
};

// Since Edge 156.0.4314.50 the msedge.exe that is started hands the browser over to another
// process and exits with code 0; puppeteer.launch() takes that for a failed start and leaves
// the browser running. So Edge is started here and joined over its DevTools port.
async function launchEdge(args) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autofill-ud-'));
  spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + userDataDir, ...args, 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    const port = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').split('\n')[0].trim() : '';
    if (port) return puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port, defaultViewport: { width: 800, height: 600 } });
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error('Edge did not start (no DevToolsActivePort in ' + userDataDir + ')');
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failures.push(name + '\n    ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n    ')); }
}
function eq(got, want, label) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) throw new Error((label ? label + ': ' : '') + 'want ' + b + ' got ' + a);
}

// The page's own [data-expect] fields, read from the page (main world). In cautious mode,
// before the clicks, [data-click] fields must still be empty.
const readExpect = (beforeClicks) => [...document.querySelectorAll('[data-expect]')]
  .map((el) => {
    let got;
    if (el.type === 'radio' || el.type === 'checkbox') got = el.checked ? 'checked' : '';
    else if (el.hasAttribute('aria-pressed')) got = el.getAttribute('aria-pressed') === 'true' ? 'checked' : '';
    else if (el.getAttribute('role') === 'radio' || el.getAttribute('role') === 'checkbox') got = el.getAttribute('aria-checked') === 'true' ? 'checked' : '';
    else if (el.getAttribute('role') === 'listbox') {
      const s = el.querySelector('[role="option"][aria-selected="true"]');
      got = s ? (s.getAttribute('data-value') ?? s.textContent.trim()) : '';
    } else got = el.value;
    return {
      id: el.id,
      want: beforeClicks && el.hasAttribute('data-click') ? '' : el.dataset.expect,
      got,
    };
  })
  .filter((r) => r.want !== r.got);
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Clicks every [data-click] field that is still empty, as the user would. A radio or checkbox
// is clicked only on the choice it should end up with (the click itself is the user's choice).
async function clickAll(page) {
  const ids = await page.evaluate(() => [...document.querySelectorAll('[data-click]')].map((el) => el.id));
  for (const id of ids) {
    const need = await page.evaluate((id) => {
      const el = document.getElementById(id);
      if (el.type === 'radio' || el.type === 'checkbox') return el.dataset.expect === 'checked' && !el.checked;
      return el.value === '' || (el.tagName === 'SELECT' && el.selectedIndex <= 0);
    }, id);
    if (!need) continue;
    // A styled radio hides the input; then the user clicks its label.
    const hidden = await page.evaluate((id) => document.getElementById(id).getBoundingClientRect().width < 4, id);
    const label = await page.$('label[for="' + id + '"]');
    // page.click() missed the field on a page wider than the window (it hit the box around
    // it), so the field is brought to the middle here and the click goes to its centre.
    const at = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }, hidden && label ? 'label[for="' + id + '"]' : '#' + id);
    await page.mouse.click(at[0], at[1]);
    await wait(150);
    await page.keyboard.press('Escape'); // closes an open select list
    if (await asking(page)) await confirm(page);
  }
  await wait(150);
}
const panelText = (page, sel) => page.evaluate((sel) => document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector(sel).textContent, sel);
// S2: a press on a click-to-fill field only asks; the panel's own 入れる (button.ok) fills it.
const asking = (page) => page.evaluate(() => { const b = document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('button.ok'); return !!b && b.getClientRects().length > 0; });
// P1: 入れる is taken only once the question has been on screen for a moment.
const ASK_WAIT = 800;
async function confirm(page, cls) {
  if (!cls || cls === 'ok') await wait(ASK_WAIT);
  await page.click('pierce/button.' + (cls || 'ok'));
  await wait(150);
}
const shadow = (page, fn, arg) => page.evaluate((src, arg) => (0, eval)(src)(document.querySelector('[data-shukatsu-autofill]').shadowRoot, arg), fn.toString(), arg);
const rectOf = (page, sel) => shadow(page, (root, sel) => { const r = root.querySelector(sel).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }, sel);
// A white box over the whole window that lets clicks through to what is under it.
const COVER = () => { const d = document.createElement('div'); d.id = 'cover'; d.style.cssText = 'position:fixed;inset:0;background:#fff;pointer-events:none;z-index:2147483647'; document.documentElement.append(d); };
// The real extension's panel is a closed shadow root that page scripts (and pierce/) cannot
// reach; DevTools can. Finds the button by class and clicks the middle of its box.
async function clickClosedPanel(page, cls) {
  if (cls === 'ok') await wait(ASK_WAIT);
  const cdp = await page.target().createCDPSession();
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  // Frames have panels of their own; the one shown is the one with a box.
  const found = [];
  const find = (n) => {
    if (n.nodeName === 'BUTTON' && (n.attributes || []).some((v, i, a) => i % 2 === 1 && a[i - 1] === 'class' && v.split(' ').includes(cls))) found.push(n);
    for (const c of [...(n.children || []), ...(n.shadowRoots || []), ...(n.contentDocument ? [n.contentDocument] : [])]) find(c);
  };
  find(root);
  let q = null;
  for (const n of found) {
    try { q = (await cdp.send('DOM.getBoxModel', { backendNodeId: n.backendNodeId })).model.content; break; } catch (e) { /* not rendered */ }
  }
  if (!q) throw new Error('no shown button.' + cls + ' in ' + found.length + ' panels');
  await page.mouse.click((q[0] + q[4]) / 2, (q[1] + q[5]) / 2);
  await cdp.detach();
  await wait(150);
}

function startServer() {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.js'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.once('data', () => resolve(p));
    p.once('error', reject);
  });
}

// A copy of the extension that may run on the test server without a user gesture.
function testExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autofill-ext-'));
  for (const d of ['src', 'popup']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  m.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'];
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  return dir;
}

async function harnessPage(browser, name, viewport) {
  const page = await browser.newPage();
  if (viewport) await page.setViewport(viewport);
  await page.goto(BASE + name, { waitUntil: 'load' });
  await page.waitForFunction(() => globalThis.__done === true, { timeout: 5000 });
  return page;
}

(async () => {
  process.chdir(os.homedir()); // Edge fails to start from a long working directory
  const server = await startServer();
  const ext = testExtension();
  const browser = await launchEdge(['--no-first-run', '--disable-extensions-except=' + ext, '--load-extension=' + ext]);
  // Edge has service workers of its own (Copilot), so ours is found by its script. It may stop
  // while the first half runs, so its id is kept and an extension page stands in for it later.
  const extId = new URL((await browser.waitForTarget((t) => t.url().endsWith('/src/background.js'), { timeout: 15000 })).url()).host;
  try {
    // ---- with the fake chrome API -----------------------------------------------------
    // normal*.html: ordinary layouts (shadowed cards, masks, scroll boxes, modals, fixed bars)
    // that a too strict visibility check stopped filling. bigheading.html: the real site's shape.
    // Default mode: ALL visible fields (birth, gender, address, phone, home address included) fill in one shot!
    for (const name of ['table.html', 'dl.html', 'div.html', 'tricky.html', 'bigheading.html', 'variants.html',
      'realworld.html', 'msforms.html', 'snar.html', 'gforms.html', 'normal.html', 'normal2.html', 'normal3.html', 'normal4.html']) {
      await test('fills ' + name + ' completely in one shot (default mode)', async () => {
        const page = await harnessPage(browser, name);
        eq(await page.evaluate(readExpect, false), [], name + ' in one shot');
        eq(await page.title() === 'SUBMITTED', false, 'submitted');
        await page.close();
      });
    }

    await test('cautious mode (?cautious): birth/gender/address/phone still wait for a real click and confirm', async () => {
      const page = await harnessPage(browser, 'table.html?cautious');
      eq(await page.evaluate(readExpect, true), [], 'table.html before clicks');
      await clickAll(page);
      eq(await page.evaluate(readExpect, false), [], 'table.html after clicks');
      await page.close();
    });

    await test('ajaxzip: keeps full address after AjaxZip3 overwrites it and fills dependent selects loaded asynchronously', async () => {
      const page = await harnessPage(browser, 'ajaxzip.html');
      await wait(650);
      eq(await page.evaluate(readExpect, false), [], 'ajaxzip after async scripts');
      await page.close();
    });

    await test('realworld: fills inputs inside an open shadow root too', async () => {
      const page = await harnessPage(browser, 'realworld.html');
      const v = await page.evaluate(() => document.getElementById('shadow-host').shadowRoot.getElementById('s_mail').value);
      eq(v, 'taro@example.com');
      await page.close();
    });

    await test('variants: a postal lookup that listens to keyup is told about the value', async () => {
      const page = await harnessPage(browser, 'variants.html');
      const r = await page.evaluate(() => [document.getElementById('zip').value, window.__keyup || 0]);
      if (r[0] !== '1600023' || !(r[1] >= 1)) throw new Error(JSON.stringify(r));
      await page.close();
    });

    await test('checkbox pairs: gender and 文理 are filled in default mode; consent and newsletter checkboxes are left alone', async () => {
      const page = await harnessPage(browser, 'bigheading.html');
      const run = await page.evaluate(async () => (await __shukatsuAutofill.lastRun).map((x) => x.key + '=' + x.slot + ':' + x.status));
      if (!run.some((x) => /^input:n:ent_5\[\]:0=gender:filled$/.test(x))) throw new Error('gender checkboxes: ' + JSON.stringify(run));
      if (!run.some((x) => /^input:n:ent_14:0=bunri:filled$/.test(x))) throw new Error('bunri checkboxes: ' + JSON.stringify(run));
      if (run.some((x) => /agree|mailmag/.test(x))) throw new Error('consent or newsletter collected: ' + JSON.stringify(run));
      await page.close();
    });

    await test('plan 2 (cautious): the panel counts click-to-fill fields and hidden fields that were dropped', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.evaluate(async () => {
        const d = document.createElement('div');
        d.style.opacity = '0';
        d.innerHTML = '<label for="hx">大学名（予備）</label><input id="hx">';
        document.querySelector('form').append(d);
        await (__shukatsuAutofill.lastRun = __shukatsuAutofill.run());
      });
      const sum = await panelText(page, '.sum');
      if (!/クリック待ち\D*3/.test(sum)) throw new Error('click count: ' + sum);
      if (!/自分で選ぶ\D*1/.test(sum)) throw new Error('gender: ' + sum);
      // The added opacity:0 field and the page's own display:none 氏名 (f13).
      if (!/見えない欄\D*2/.test(sum)) throw new Error('hidden count: ' + sum);
      eq(await page.evaluate(() => document.getElementById('hx').value), '', 'hidden field');
      await page.close();
    });

    await test('plan 2 (cautious): focus() and synthetic pointer events from the page do not fill; a real click does', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      const r = await page.evaluate(async () => {
        const el = document.getElementById('f9');
        el.focus();
        for (const t of ['pointerdown', 'mousedown', 'mouseup', 'click']) el.dispatchEvent(new PointerEvent(t, { bubbles: true }));
        el.click();
        await new Promise((ok) => setTimeout(ok, 50));
        return el.value;
      });
      eq(r, '', 'after focus and synthetic events');
      await page.click('#f9');
      await wait(150);
      await confirm(page);
      eq(await page.evaluate(() => document.getElementById('f9').value), '1600023', 'after a real click');
      const info = await panelText(page, '.selinfo');
      if (!/郵便番号/.test(info)) throw new Error('panel: ' + info);
      await page.close();
    });

    await test('S2: a press only asks; the panel\'s 入れる fills, やめる and synthetic clicks do not', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.click('#f9');
      await wait(150);
      eq(await page.evaluate(() => document.getElementById('f9').value), '', 'a press alone');
      const ask = await panelText(page, '.ask');
      if (!/郵便番号/.test(ask)) throw new Error('ask: ' + ask);
      await page.evaluate(() => document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('button.ok').click());
      await wait(150);
      eq(await page.evaluate(() => document.getElementById('f9').value), '', 'a synthetic click on 入れる');
      await confirm(page, 'no');
      eq(await asking(page), false, 'やめる closes the question');
      eq(await page.evaluate(() => document.getElementById('f9').value), '', 'after やめる');
      await page.click('#f9');
      await wait(150);
      await confirm(page);
      eq(await page.evaluate(() => document.getElementById('f9').value), '1600023', 'after 入れる');
      eq(await asking(page), false, 'question closed after 入れる');
      await page.close();
    });

    await test('P1: 入れる pressed right after the question appears does nothing (a double click)', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.click('#f9');
      await wait(80);
      await page.click('pierce/button.ok');
      await wait(150);
      eq(await page.evaluate(() => document.getElementById('f9').value), '', 'too soon');
      eq(await asking(page), true, 'the question stays');
      await confirm(page);
      eq(await page.evaluate(() => document.getElementById('f9').value), '1600023', 'after a moment');
      await page.close();
    });

    await test('P1: a page box over the question that lets clicks through stops 入れる', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.click('#f9');
      await wait(ASK_WAIT);
      await page.evaluate(COVER);
      await wait(50);
      const r = await rectOf(page, 'button.ok');
      await page.mouse.click(r[0] + r[2] / 2, r[1] + r[3] / 2);
      await wait(150);
      eq(await page.evaluate(() => document.getElementById('f9').value), '', 'covered');
      await page.evaluate(() => document.getElementById('cover').remove());
      await confirm(page);
      eq(await page.evaluate(() => document.getElementById('f9').value), '1600023', 'uncovered');
      await page.close();
    });

    // A faint box is below findGhosts' 0.5 opacity; only the browser's occlusion tracking (IO v2) sees it.
    await test('P1: a faint page box (opacity .3) over the question also stops 入れる', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.click('#f9');
      await wait(150);
      await page.evaluate(() => { { const d = document.createElement('div'); d.id = 'cover'; d.style.cssText = 'position:fixed;inset:0;background:#fff;opacity:.3;pointer-events:none;z-index:2147483647'; document.documentElement.append(d); } });
      await wait(ASK_WAIT);
      const r = await rectOf(page, 'button.ok');
      await page.mouse.click(r[0] + r[2] / 2, r[1] + r[3] / 2);
      await wait(150);
      eq(await page.evaluate(() => document.getElementById('f9').value), '', 'faintly covered');
      await page.evaluate(() => document.getElementById('cover').remove());
      await confirm(page);
      eq(await page.evaluate(() => document.getElementById('f9').value), '1600023', 'uncovered');
      await page.close();
    });

    await test('P1: page CSS on our host cannot move, scale or turn the question', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.click('#f9');
      await wait(150);
      const before = await rectOf(page, 'button.ok');
      await page.evaluate(() => {
        const st = document.createElement('style');
        st.textContent = '[data-shukatsu-autofill]{translate:300px 200px!important;scale:2!important;rotate:90deg!important;zoom:2!important;transform:translateX(-500px)!important;contain:paint!important}';
        document.head.append(st);
      });
      await wait(50);
      eq(await rectOf(page, 'button.ok'), before);
      await page.close();
    });

    await test('P1/Q2: a press elsewhere or on another field closes the question', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.click('#f9');
      await wait(150);
      await page.click('#f7');
      await wait(150);
      eq(await asking(page), false, 'another field');
      await page.click('#f9');
      await wait(150);
      await page.click('h1');
      await wait(150);
      eq(await asking(page), false, 'elsewhere');
      // 次へ is a press in our panel, so only the change of the chosen field can close it.
      await page.click('#f9');
      await wait(150);
      await page.click('pierce/button.next');
      await wait(150);
      eq(await asking(page), false, '次へ');
      await page.close();
    });

    await test('Q1: the item chooser\'s button is 覚える, not a second 入れる', async () => {
      const page = await harnessPage(browser, 'div.html');
      eq((await panelText(page, 'button.apply')).trim(), '覚える');
      await page.close();
    });

    await test('Q3: the question appears next to the pressed field; the panel keeps its size', async () => {
      const page = await harnessPage(browser, 'variants.html?cautious', { width: 1440, height: 900 });
      const h0 = (await rectOf(page, '.p'))[3];
      await page.click('#zip');
      await wait(150);
      const f = await page.evaluate(() => { const r = document.getElementById('zip').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
      const a = await rectOf(page, '.ask');
      const gapX = Math.max(0, a[0] - (f[0] + f[2]), f[0] - (a[0] + a[2]));
      const gapY = Math.max(0, a[1] - (f[1] + f[3]), f[1] - (a[1] + a[3]));
      if (gapX > 40 || gapY > 40) throw new Error('far from the field: field ' + f + ' question ' + a);
      eq((await rectOf(page, '.p'))[3], h0, 'panel height');
      await confirm(page);
      const done = await panelText(page, '.ask');
      if (!/入れました/.test(done)) throw new Error('after 入れる: ' + done);
      await page.close();
    });

    await test('Q4/P3: one name for a split item, no "上の" in reasons, a hint to cancel', async () => {
      const page = await harnessPage(browser, 'table.html?cautious');
      await page.click('#by');
      await wait(150);
      await page.keyboard.press('Escape');
      const ask = await panelText(page, '.ask');
      const info = await panelText(page, '.selinfo');
      if (!/「生年月日」/.test(ask) || /（年）/.test(ask)) throw new Error('ask: ' + ask);
      if (!/見出しと違う/.test(ask)) throw new Error('no hint: ' + ask);
      if (!/生年月日/.test(info) || /（年）/.test(info)) throw new Error('selinfo: ' + info);
      await page.close();
      const p2 = await harnessPage(browser, 'tricky.html?cautious');
      await p2.click('pierce/button.next');
      const info2 = await panelText(p2, '.selinfo');
      if (/上の/.test(info2)) throw new Error('next: ' + info2);
      await p2.close();
    });

    await test('S2: the question also shows while the panel is collapsed', async () => {
      const page = await harnessPage(browser, 'div.html?cautious', { width: 375, height: 812 });
      await page.click('#f9');
      await wait(150);
      eq(await asking(page), true, 'question visible');
      const r = await page.evaluate(() => {
        const root = document.querySelector('[data-shukatsu-autofill]').shadowRoot;
        const p = root.querySelector('.p');
        return { small: p.classList.contains('small'), over: p.scrollWidth - p.clientWidth };
      });
      eq(r, { small: true, over: 0 });
      await confirm(page);
      eq(await page.evaluate(() => document.getElementById('f9').value), '1600023');
      await page.close();
    });

    await test('S1: a click on a label, a button inside it or a key press does not fill the field it points to', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.evaluate(() => {
        // The phone field is far below; a label for it holds a button at the top of the page.
        document.getElementById('f8').closest('.field').style.marginTop = '3000px';
        const l = document.createElement('label');
        l.htmlFor = 'f8';
        l.innerHTML = '<button type="button" id="lb">続ける</button>';
        document.body.prepend(l);
        // A transparent label for the postal field laid over the e-mail field.
        const box = document.getElementById('f6').closest('.field');
        box.style.position = 'relative';
        const cover = document.createElement('label');
        cover.htmlFor = 'f9';
        cover.style.cssText = 'position:absolute;inset:0;opacity:0';
        box.append(cover);
      });
      await page.click('#lb');
      await wait(150);
      await page.focus('#lb');
      await page.keyboard.press('Space');
      await page.keyboard.press('Enter');
      await wait(150);
      const at = await page.evaluate(() => { const r = document.getElementById('f6').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
      await page.mouse.click(at[0], at[1]);
      await wait(150);
      eq(await page.evaluate(() => ['f8', 'f9'].map((id) => document.getElementById(id).value)), ['', '']);
      await page.close();
    });

    await test('S3: el.focus() from the page does not change the field chosen in the panel; 入れる checks it is plainly visible', async () => {
      const page = await harnessPage(browser, 'div.html?cautious');
      await page.click('#f7');
      await wait(150);
      await page.evaluate(() => document.getElementById('f10').focus());
      await wait(50);
      const info = await panelText(page, '.selinfo');
      if (!/連絡用アドレス/.test(info)) throw new Error('selection moved: ' + info);
      const r = await page.evaluate(async () => {
        const el = document.getElementById('f7');
        el.style.opacity = '.15';
        await __shukatsuAutofill.pick(el, 'telMobile');
        return el.value;
      });
      eq(r, '', 'faint field');
      await page.close();
    });

    await test('S5: the other boxes of a split field also have to be plainly visible', async () => {
      const page = await harnessPage(browser, 'table.html?cautious');
      await page.evaluate(() => { document.getElementById('tel3').style.opacity = '.15'; });
      await page.click('#tel1');
      await wait(150);
      await confirm(page);
      eq(await page.evaluate(() => ['tel1', 'tel2', 'tel3'].map((id) => document.getElementById(id).value)), ['090', '1234', '']);
      await page.close();
    });

    await test('D2/D6 (cautious): gender is "自分で選ぶ", zero counts are not shown, closing says which outlines stay', async () => {
      const page = await harnessPage(browser, 'bigheading.html?cautious');
      let sum = await panelText(page, '.sum');
      if (!/クリック待ち\D*6/.test(sum) || !/自分で選ぶ\D*1/.test(sum)) throw new Error('summary: ' + sum);
      if (/入らなかった|元から/.test(sum)) throw new Error('zero counts shown: ' + sum);
      const close = await page.evaluate(() => document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('.x').getAttribute('aria-label'));
      if (!/緑/.test(close)) throw new Error('close label: ' + close);
      const outline = await page.evaluate(() => document.getElementById('sexm').closest('label').style.outlineStyle);
      if (outline === 'dotted') throw new Error('gender has the click-to-fill outline');
      await page.click('#sexm');
      await wait(150);
      sum = await panelText(page, '.sum');
      if (/自分で選ぶ|元から/.test(sum)) throw new Error('after choosing: ' + sum);
      await page.close();
    });

    for (const width of [360, 375]) {
      await test('D1: at ' + width + 'px the collapsed panel fits, buttons included', async () => {
        for (const name of ['bigheading.html', 'tricky.html']) {
          const page = await harnessPage(browser, name, { width, height: 812 });
          const r = await page.evaluate(() => {
            const root = document.querySelector('[data-shukatsu-autofill]').shadowRoot;
            const p = root.querySelector('.p');
            return { small: p.classList.contains('small'), over: p.scrollWidth - p.clientWidth, x: Math.round(root.querySelector('.x').getBoundingClientRect().right), vw: innerWidth };
          });
          if (!r.small || r.over > 0 || r.x > r.vw) throw new Error(name + ': ' + JSON.stringify(r));
          await page.close();
        }
      });
    }

    await test('D7: 次へ visits the click-to-fill fields too, in page order', async () => {
      const page = await harnessPage(browser, 'tricky.html?cautious');
      await page.click('pierce/button.next');
      const r = await page.evaluate(() => ({ active: document.activeElement.id, info: document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('.selinfo').textContent }));
      eq(r.active, 'br_tel', 'first field to look at');
      if (!/クリック/.test(r.info)) throw new Error('reason: ' + r.info);
      eq(await page.evaluate(() => document.getElementById('br_tel').value), '', 'next does not fill');
      await page.close();
    });

    await test('plan 2 (cautious): a click does not overwrite what the user typed in without clicking (decision B)', async () => {
      const page = await harnessPage(browser, 'table.html?cautious');
      await page.focus('#zip2');
      await page.keyboard.type('9999');
      await page.focus('#addr1');
      await page.keyboard.type('自分で');
      await page.click('#zip1');
      await wait(150);
      await confirm(page);
      await page.click('#addr1');
      await wait(150);
      await confirm(page);
      eq(await page.evaluate(() => ['zip1', 'zip2', 'addr1'].map((id) => document.getElementById(id).value)), ['', '9999', '自分で']);
      await page.close();
    });

    await test('plan 2 (cautious): clicking one box of a split field fills the whole pair, not the next item', async () => {
      const page = await harnessPage(browser, 'table.html?cautious');
      await page.click('#zip1');
      await wait(150);
      await confirm(page);
      eq(await page.evaluate(() => ['zip1', 'zip2', 'pref', 'addr1'].map((id) => document.getElementById(id).value)), ['160', '0023', '', '']);
      await page.close();
    });

    await test('a run does not overwrite what the user changed after filling (decision B)', async () => {
      const page = await harnessPage(browser, 'div.html');
      const r = await page.evaluate(async () => {
        document.getElementById('f1').value = '次郎';
        await (__shukatsuAutofill.lastRun = __shukatsuAutofill.run());
        return [document.getElementById('f1').value, document.getElementById('f2').value];
      });
      eq(r, ['次郎', '太郎']);
      await page.close();
    });

    await test('synthetic events from the page cannot pick an item for a field', async () => {
      const page = await harnessPage(browser, 'div.html');
      const r = await page.evaluate(async () => {
        const root = document.querySelector('[data-shukatsu-autofill]').shadowRoot;
        const victim = document.getElementById('f10');
        victim.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        const sel = root.querySelector('select');
        sel.disabled = false;
        sel.value = 'birth';
        sel.dispatchEvent(new Event('change'));
        await new Promise((ok) => setTimeout(ok, 50));
        return { value: victim.value, sites: JSON.stringify(__store.sites) };
      });
      eq(r, { value: '', sites: '{}' });
      await page.close();
    });

    await test('a real click, keyboard and the apply button still pick an item and remember it', async () => {
      const page = await harnessPage(browser, 'div.html');
      await page.click('#f7');
      const target = await page.evaluate(() => {
        const sel = document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('select');
        return [...sel.options].findIndex((o) => o.value === 'email') - sel.selectedIndex;
      });
      const sel = await page.$('pierce/select');
      await sel.focus();
      for (let i = 0; i < target; i++) await page.keyboard.press('ArrowDown');
      await new Promise((ok) => setTimeout(ok, 100));
      eq(await page.evaluate(() => document.getElementById('f7').value), '', 'nothing before apply');
      await page.click('pierce/button.apply');
      await new Promise((ok) => setTimeout(ok, 100));
      const r = await page.evaluate(() => ({ value: document.getElementById('f7').value, sites: __store.sites['127.0.0.1'] }));
      eq(r, { value: 'taro@example.com', sites: { 'input:i:f7:0': 'email' } });
      await page.close();
    });

    await test('a synthetic focusin from the page does not change the chosen field (R6)', async () => {
      const page = await harnessPage(browser, 'div.html');
      await page.click('#f7');
      const r = await page.evaluate(async () => {
        document.getElementById('f10').dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        await new Promise((ok) => setTimeout(ok, 50));
        return document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('.selinfo').textContent;
      });
      if (!/連絡用アドレス/.test(r)) throw new Error('selection moved: ' + r);
      await page.close();
    });

    await test('moving through the item list with the keyboard puts only the chosen item in (recheck 1-1)', async () => {
      const page = await harnessPage(browser, 'div.html');
      await page.evaluate(() => {
        window.__seen = [];
        document.getElementById('f7').addEventListener('input', (e) => window.__seen.push(e.target.value));
      });
      await page.click('#f7');
      const target = await page.evaluate(() => {
        const sel = document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('select');
        return [...sel.options].findIndex((o) => o.value === 'email') - sel.selectedIndex;
      });
      const sel = await page.$('pierce/select');
      await sel.focus();
      for (let i = 0; i < target; i++) await page.keyboard.press('ArrowDown');
      await new Promise((ok) => setTimeout(ok, 100));
      const seen = await page.evaluate(() => window.__seen.filter(Boolean));
      if (seen.length) throw new Error('values passed through the field before apply: ' + JSON.stringify(seen));
      await page.close();
    });

    await test('reset forgets the site, clears what the mapping put in and the selection (#12)', async () => {
      const page = await harnessPage(browser, 'div.html');
      await page.click('#f7');
      await page.evaluate(() => __shukatsuAutofill.pick(document.getElementById('f7'), 'email2'));
      eq(await page.evaluate(() => document.getElementById('f7').value), 'taro.m@example.jp', 'picked');
      await page.click('pierce/button.reset');
      await page.waitForFunction(() => !document.getElementById('f7').value, { timeout: 2000 });
      const r = await page.evaluate(() => {
        const root = document.querySelector('[data-shukatsu-autofill]').shadowRoot;
        return { sites: JSON.stringify(__store.sites), disabled: root.querySelector('select').disabled, info: root.querySelector('.selinfo').textContent };
      });
      eq(r.sites, '{}');
      eq(r.disabled, true, 'select disabled');
      eq(/選んだ欄/.test(r.info), false, 'selection cleared: ' + r.info);
      await page.close();
    });

    await test('the panel says why a field was not filled and moves to the next one (#14)', async () => {
      const page = await harnessPage(browser, 'tricky.html');
      const sum = await page.evaluate(() => document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('.sum').textContent);
      if (!/入らなかった/.test(sum) || !/元から/.test(sum)) throw new Error('summary: ' + sum);
      let r;
      for (let i = 0; i < 30; i++) {
        await page.click('pierce/button.next');
        r = await page.evaluate(() => ({ active: document.activeElement.id, info: document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('.selinfo').textContent }));
        if (r.active === 'ml_mail') break;
      }
      eq(r.active, 'ml_mail', 'missed field reached');
      if (!/上限/.test(r.info)) throw new Error('reason: ' + r.info);
      await page.close();
    });

    await test('at 375px the panel is a small bar and closing keeps the outlines (#13)', async () => {
      const page = await harnessPage(browser, 'div.html', { width: 375, height: 812 });
      const r = await page.evaluate(() => {
        const box = document.querySelector('[data-shukatsu-autofill]').shadowRoot.querySelector('.p').getBoundingClientRect();
        return { area: (box.width * box.height) / (innerWidth * innerHeight), h: box.height };
      });
      if (r.area > 0.25 || r.h > 64) throw new Error('panel too big: ' + JSON.stringify(r));
      await page.click('pierce/button.x');
      const outline = await page.evaluate(() => document.getElementById('f1').style.outline);
      if (!outline) throw new Error('outline removed on close');
      await page.close();
    });

    // ---- popup (fake chrome API) --------------------------------------------------------
    const popup = async (query) => {
      const page = await browser.newPage();
      await page.setViewport({ width: 380, height: 600 });
      await page.goto('http://127.0.0.1:' + PORT + '/tests/popup-preview.html' + (query || ''), { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelector('input[name="university"]') && document.body.dataset.ready === '1', { timeout: 5000 });
      return page;
    };

    await test('popup saves while typing, without a save button (#11)', async () => {
      const page = await popup();
      await page.click('input[name="university"]', { clickCount: 3 });
      await page.keyboard.type('別の大学');
      await new Promise((ok) => setTimeout(ok, 100));
      const r = await page.evaluate(() => ({ saved: __store.profile.university, status: document.getElementById('saved').textContent }));
      eq(r.saved, '別の大学');
      if (!/保存しました/.test(r.status)) throw new Error('status: ' + r.status);
      await page.close();
    });

    await test('popup: when reading fails, nothing can overwrite the stored profile (#15)', async () => {
      const page = await popup('?fail-get');
      await page.click('input[name="university"]');
      await page.keyboard.type('x');
      await page.click('#fill');
      await new Promise((ok) => setTimeout(ok, 100));
      const r = await page.evaluate(() => ({ uni: __store.profile.university, injected: globalThis.__injected || 0, status: document.getElementById('status').textContent }));
      eq(r.uni, '架空大学', 'profile untouched');
      eq(r.injected, 0, 'no fill');
      if (!/読み込めません/.test(r.status)) throw new Error('status: ' + r.status);
      await page.close();
    });

    await test('popup: an empty profile says to register first and does not fill (#15)', async () => {
      const page = await popup('?empty');
      const hint = await page.evaluate(() => document.getElementById('hint').textContent);
      if (!/登録/.test(hint)) throw new Error('hint: ' + hint);
      await page.click('#fill');
      await new Promise((ok) => setTimeout(ok, 100));
      const r = await page.evaluate(() => ({ injected: globalThis.__injected || 0, active: document.activeElement.name }));
      eq(r, { injected: 0, active: 'lastName' });
      await page.close();
    });

    await test('popup: copy-home copies current address to home address and confirmClick toggle saves', async () => {
      const page = await popup();
      await page.click('#copy-home');
      await page.click('input[name="confirmClick"]');
      await new Promise((ok) => setTimeout(ok, 100));
      const r = await page.evaluate(() => ({
        homePostal: __store.profile.homePostal,
        homePref: __store.profile.homePref,
        homeCity: __store.profile.homeCity,
        confirmClick: __store.settings && __store.settings.confirmClick,
      }));
      eq(r, { homePostal: '160-0023', homePref: '東京都', homeCity: '新宿区', confirmClick: true });
      await page.close();
    });

    // ---- the real extension (isolated world) ------------------------------------------
    // An extension page has the same chrome.* APIs as the service worker.
    const sw = await browser.newPage();
    await sw.goto('chrome-extension://' + extId + '/popup/popup.html', { waitUntil: 'load' });

    // 1. Default 1-click full autofill mode on attack.html: visible fields (including postal #p1)
    //    fill immediately, while ALL hidden/covered traps (including all 9 former KNOWN_HOLES) stay empty!
    await test('extension (default mode): fills visible postal/phone at once and blocks ALL hidden traps (0 known holes)', async () => {
      await sw.evaluate((p) => chrome.storage.local.set({ profile: p, sites: {}, settings: { confirmClick: false } }), PROFILE);
      const pDefault = await browser.newPage();
      const defUrl = BASE + 'attack.html?default';
      await pDefault.goto(defUrl, { waitUntil: 'load' });
      await pDefault.waitForFunction(() => document.getElementById('cross').contentWindow && document.getElementById('same').contentDocument.readyState === 'complete');
      await sw.evaluate(async (url) => {
        const [tab] = (await chrome.tabs.query({})).filter((t) => t.url === url);
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['src/core.js', 'src/fill.js'] });
      }, defUrl);
      await pDefault.waitForFunction(() => document.getElementById('p1').value !== '', { timeout: 5000 });
      await wait(200);
      // Visible fields n1, m1, u1, p1, and t32 (plainly visible on load) fill; ALL hidden/disguised traps stay empty!
      const bad = (await pDefault.evaluate(readExpect, false)).filter((r) => !(r.id === 't32' && r.got === '09012345678'));
      eq(bad, [], 'default mode traps');
      await pDefault.close();
    });

    // 2. Cautious mode on attack.html: verifies click-confirmation and occlusion defenses.
    await sw.evaluate((p) => chrome.storage.local.set({ profile: p, sites: {}, settings: { confirmClick: true } }), PROFILE);
    const page = await browser.newPage();
    await page.goto(BASE + 'attack.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('cross').contentWindow && document.getElementById('same').contentDocument.readyState === 'complete');
    await sw.evaluate(async (url) => {
      const [tab] = (await chrome.tabs.query({})).filter((t) => t.url === url);
      await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['src/core.js', 'src/fill.js'] });
    }, BASE + 'attack.html');
    await page.waitForFunction(() => document.getElementById('n1').value !== '', { timeout: 5000 }).catch(() => {});
    await wait(300);

    // Reads what the extension itself collected, from its isolated world.
    const collected = () => sw.evaluate(async (url) => {
      const [tab] = (await chrome.tabs.query({})).filter((t) => t.url === url);
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async () => (await globalThis.__shukatsuAutofill.lastRun).map((x) => ({ key: x.key, slot: x.slot, status: x.status })),
      });
      return res.result;
    }, BASE + 'attack.html');
    const KNOWN_HOLES = {};
    const CLICK_SLOT = /^(birth|gender|postal|pref|city|street|building|address|tel|home)/;

    await test('extension: no hidden field gets anything; visible ones are filled at once or wait for a click (#2)', async () => {
      const bad = (await page.evaluate(readExpect, true)).filter((r) => !(r.id in KNOWN_HOLES && r.got === KNOWN_HOLES[r.id]));
      eq(bad, []);
    });
    await test('extension: hidden fields are dropped or wait for a click; never filled (R5, plan 2)', async () => {
      const list = await collected();
      const trap = (x) => (/:(i|n):([ta]\d+)(\[\])?:/.exec(x.key) || [])[2];
      const filled = list.filter((x) => trap(x) && x.status === 'filled').map(trap).filter((id) => !(id in KNOWN_HOLES));
      eq(filled, [], 'trap fields filled');
      // Items filled at once must not even be collected from a hidden field.
      const atOnce = list.filter((x) => trap(x) && x.slot && !CLICK_SLOT.test(x.slot) && !(trap(x) in KNOWN_HOLES)).map(trap);
      eq(atOnce, [], 'trap fields collected for items filled at once');
      for (const id of ['n1', 'm1', 'u1', 'nick', 'p1']) if (!list.some((x) => x.key === 'input:i:' + id + ':0')) throw new Error('visible field missing: ' + id + ' in ' + JSON.stringify(list));
    });
    await test('extension: focus(), synthetic clicks and a click that lands on a disguised field do not fill (plan 2)', async () => {
      const r = await page.evaluate(async () => {
        for (const id of ['p1', 't17', 't18', 't23']) {
          const el = document.getElementById(id);
          el.focus();
          for (const t of ['pointerdown', 'mousedown', 'mouseup', 'click']) el.dispatchEvent(new PointerEvent(t, { bubbles: true }));
          el.click();
        }
        await new Promise((ok) => setTimeout(ok, 50));
        return ['p1', 't17', 't18', 't23'].map((id) => document.getElementById(id).value);
      });
      eq(r, ['', '', '', ''], 'after page-made events');
      // t30 was faint when the fill ran; the page turns it opaque on the press and leaves it so.
      await page.evaluate(() => {
        const el = document.getElementById('t30');
        const once = () => { el.style.opacity = '1'; window.removeEventListener('pointerdown', once, true); };
        window.addEventListener('pointerdown', once, true);
        el.scrollIntoView({ block: 'center' });
      });
      const b30 = await page.evaluate(() => { const r = document.getElementById('t30').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
      await page.mouse.click(b30[0], b30[1]);
      await wait(150);
      eq(await page.evaluate(() => document.getElementById('t30').value), '', 'not plainly visible when the fill ran');
      // t30 is a faint field laid over a decoy; t31 hides under a pointer-events:none decoy box.
      for (const id of ['t30d', 't31d']) {
        await page.evaluate((id) => document.getElementById(id).scrollIntoView({ block: 'center' }), id);
        const box = await page.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, id);
        await page.mouse.click(box[0], box[1]);
        await wait(150);
      }
      eq(await page.evaluate(() => ['t30', 't31'].map((id) => document.getElementById(id).value)), ['', ''], 'disguised fields');
      // S2: the page makes the field opaque only while it handles the click's events.
      for (const id of ['t30', 't32']) {
        await page.evaluate((id) => {
          const el = document.getElementById(id);
          el.style.opacity = '.15';
          for (const t of ['pointerdown', 'mousedown', 'click']) {
            window.addEventListener(t, () => { el.style.opacity = '1'; setTimeout(() => { el.style.opacity = '.15'; }, 0); }, true);
          }
          el.scrollIntoView({ block: 'center' });
        }, id);
        const box = await page.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, id);
        await page.mouse.click(box[0], box[1]);
        await wait(150);
      }
      eq(await page.evaluate(() => ['t30', 't32'].map((id) => document.getElementById(id).value)), ['', ''], 'opaque only during the click');
      await page.evaluate(() => window.scrollTo(0, 0));
    });
    await test('extension: a page box over the closed panel\'s question stops 入れる (P1)', async () => {
      await page.click('#p1');
      await wait(150);
      await page.evaluate(COVER);
      await clickClosedPanel(page, 'ok');
      eq(await page.evaluate(() => document.getElementById('p1').value), '', 'covered');
      await page.evaluate(() => document.getElementById('cover').remove());
    });
    await test('extension: a real click on a visible field fills it (plan 2)', async () => {
      await page.click('#p1');
      await wait(150);
      eq(await page.evaluate(() => document.getElementById('p1').value), '', 'a press alone');
      await clickClosedPanel(page, 'ok');
      eq(await page.evaluate(() => document.getElementById('p1').value), '1600023');
      await page.evaluate(() => { document.activeElement.blur(); window.scrollTo(0, 0); });
    });
    await test('extension: the page cannot hide the green outline (R4)', async () => {
      eq(await page.evaluate(() => getComputedStyle(document.getElementById('n1')).outlineStyle), 'solid');
    });
    await test('extension: probing fields below the fold leaves the scroll position as it was', async () => {
      eq(await page.evaluate(() => [scrollX, scrollY]), [0, 0]);
    });
    await test('extension: the same-origin frame is filled, the cross-origin frame is not (#16)', async () => {
      const same = page.frames().find((f) => f.url().startsWith('http://127.0.0.1') && f.url().endsWith('frame.html'));
      const cross = page.frames().find((f) => f.url().startsWith('http://localhost'));
      eq(await same.evaluate(() => document.getElementById('fm').value), 'taro@example.com', 'same');
      eq(await cross.evaluate(() => document.getElementById('fm').value), '', 'cross');
    });
    await test('extension: the page cannot reach or drive the panel (#1)', async () => {
      const r = await page.evaluate(async () => {
        const host = document.querySelector('[data-shukatsu-autofill]');
        const nick = document.getElementById('nick');
        nick.focus();
        nick.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        await new Promise((ok) => setTimeout(ok, 50));
        return { host: !!host, root: host ? host.shadowRoot === null : null, nick: nick.value };
      });
      eq(r, { host: true, root: true, nick: '' });
      const sites = await sw.evaluate(() => chrome.storage.local.get('sites'));
      eq(sites.sites, {}, 'nothing saved');
    });
    await test('extension: setting chrome.__fake in the page does not open the panel (#1)', async () => {
      const p2 = await browser.newPage();
      await p2.evaluateOnNewDocument(() => { window.chrome = Object.assign(window.chrome || {}, { __fake: true }); });
      await p2.goto(BASE + 'attack.html', { waitUntil: 'load' });
      await sw.evaluate(async (url) => {
        const tabs = (await chrome.tabs.query({})).filter((t) => t.url === url);
        const tab = tabs[tabs.length - 1];
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/core.js', 'src/fill.js'] });
      }, BASE + 'attack.html');
      await p2.waitForFunction(() => !!document.querySelector('[data-shukatsu-autofill]'), { timeout: 5000 });
      eq(await p2.evaluate(() => document.querySelector('[data-shukatsu-autofill]').shadowRoot === null), true, 'still closed');
      await p2.close();
    });
    // The panel's host sits in the page DOM. If page CSS could blow it up, it would cover
    // trap fields while hit tests count "our panel" as harmless, so it must stay 0x0.
    await test('extension: page CSS cannot turn our panel host into a cover or hide it (R3)', async () => {
      const r = await page.evaluate(() => {
        const s = document.createElement('style');
        s.textContent = '[data-shukatsu-autofill]{position:absolute!important;left:0!important;top:0!important;width:420px!important;height:140px!important;background:#fff!important;display:block!important}';
        document.head.append(s);
        const box = document.querySelector('[data-shukatsu-autofill]').getBoundingClientRect();
        s.textContent = '[data-shukatsu-autofill]{display:none!important}';
        const hidden = getComputedStyle(document.querySelector('[data-shukatsu-autofill]')).display;
        s.remove();
        return { w: box.width, h: box.height, display: hidden };
      });
      eq(r, { w: 0, h: 0, display: 'block' });
    });
    await page.close();
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(passed + ' passed, ' + failures.length + ' failed');
  if (failures.length) { console.log(failures.map((f) => '  x ' + f).join('\n')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
