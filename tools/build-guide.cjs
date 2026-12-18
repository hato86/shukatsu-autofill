// Generates an illustrated beginner-friendly A4 PDF manual (docs/guide.pdf)
// using real extension screenshots captured in headless Edge plus clean UI diagrams.
// Usage: node tools/build-guide.cjs
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const puppeteer = require(path.join(os.homedir(), 'node_modules', 'puppeteer-core'));

const ROOT = path.resolve(__dirname, '..');
const OUT_PDF = path.join(ROOT, 'docs', 'guide.pdf');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const safeRel = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
      const fullPath = path.join(ROOT, safeRel);
      if (!fullPath.startsWith(ROOT) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

async function launchEdge() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autofill-guide-'));
  spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + userDataDir, 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    const port = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').split('\n')[0].trim() : '';
    if (port) {
      const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port, defaultViewport: { width: 960, height: 600 } });
      return { browser, userDataDir };
    }
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error('Edge did not start (no DevToolsActivePort in ' + userDataDir + ')');
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function captureScreenshots(browser, port) {
  const base = 'http://127.0.0.1:' + port;

  // 1. Popup screenshot (fictional 山田 太郎 profile)
  const popupPage = await browser.newPage();
  await popupPage.setViewport({ width: 400, height: 560, deviceScaleFactor: 2 });
  await popupPage.goto(base + '/tests/popup-preview.html', { waitUntil: 'networkidle0' });
  await popupPage.waitForSelector('#profile input');
  await wait(250);
  const popupImg = (await popupPage.screenshot({ type: 'png' })).toString('base64');
  await popupPage.close();

  // 2. Filled realworld form screenshot (scrollable to 学校情報 + bottom-right panel)
  const formPage = await browser.newPage();
  await formPage.setViewport({ width: 960, height: 600, deviceScaleFactor: 2 });
  await formPage.goto(base + '/tests/forms/realworld.html', { waitUntil: 'networkidle0' });
  await formPage.waitForSelector('[data-shukatsu-autofill]');
  await wait(500);
  await formPage.evaluate(() => {
    const sec = document.querySelector('section');
    if (sec) sec.scrollIntoView({ block: 'start' });
  });
  await wait(200);
  const filledImg = (await formPage.screenshot({ type: 'png' })).toString('base64');

  // 3. Cropped bottom-right panel screenshot after clicking the missed #u_club field.
  // Use a taller viewport with scrollY=0 so fixed-position panel coords match clip coords.
  await formPage.setViewport({ width: 960, height: 1150, deviceScaleFactor: 2 });
  await formPage.evaluate(() => window.scrollTo(0, 0));
  await wait(150);
  await formPage.click('#u_club');
  await formPage.evaluate(() => window.scrollTo(0, 0));
  await wait(250);
  const rect = await formPage.evaluate(() => {
    const host = document.querySelector('[data-shukatsu-autofill]');
    const box = host && host.shadowRoot && host.shadowRoot.querySelector('.p');
    if (!box) return null;
    const r = box.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  if (!rect) throw new Error('Panel element .p not found in realworld.html');
  const clipX = Math.max(0, Math.floor(rect.left - 12));
  const clipY = Math.max(0, Math.floor(rect.top - 12));
  const clipW = Math.min(960 - clipX, Math.ceil(rect.width + 24));
  const clipH = Math.min(1150 - clipY, Math.ceil(rect.height + 24));
  const fixPanelImg = (await formPage.screenshot({
    type: 'png',
    clip: { x: clipX, y: clipY, width: clipW, height: clipH },
  })).toString('base64');
  await formPage.close();

  return { popupImg, filledImg, fixPanelImg };
}

function buildHtml({ popupImg, filledImg, fixPanelImg }) {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>就活オートフィル かんたん導入・使い方ガイド</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; background: #fff; color: #1f2328;
    font-family: "Yu Gothic UI", "Meiryo", "Hiragino Sans", sans-serif;
    font-size: 10pt; line-height: 1.55;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .page {
    width: 210mm; height: 297mm; padding: 11mm 13mm 10mm;
    page-break-after: always; overflow: hidden;
    display: flex; flex-direction: column; gap: 8px;
    position: relative;
  }
  .page:last-child { page-break-after: auto; }
  .phead {
    display: flex; justify-content: space-between; align-items: center;
    border-bottom: 2px solid #0969da; padding-bottom: 4px; margin-bottom: 2px;
    font-size: 9pt; color: #59636e;
  }
  .phead strong { color: #0969da; font-size: 10pt; }
  .pfoot {
    margin-top: auto; padding-top: 4px; border-top: 1px solid #d0d7de;
    display: flex; justify-content: space-between; font-size: 8.5pt; color: #59636e;
  }

  /* Cover */
  .hero {
    background: linear-gradient(135deg, #0969da 0%, #1a7f37 100%);
    color: #fff; border-radius: 12px; padding: 20px 22px; margin-top: 4px;
  }
  .hero .tag {
    display: inline-block; background: rgba(255,255,255,.22); padding: 2px 10px;
    border-radius: 999px; font-size: 9pt; font-weight: 700; margin-bottom: 8px;
  }
  .hero h1 { margin: 0 0 8px; font-size: 21pt; line-height: 1.25; }
  .hero p { margin: 0; font-size: 10.5pt; opacity: .96; }

  .sec-title {
    margin: 6px 0 2px; font-size: 12.5pt; font-weight: 700; color: #0969da;
    display: flex; align-items: center; gap: 8px;
  }
  .sec-title .step-pill {
    background: #0969da; color: #fff; border-radius: 6px; padding: 2px 8px; font-size: 9.5pt;
  }

  .card-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .card {
    border: 1px solid #d0d7de; border-radius: 10px; padding: 11px 12px; background: #f6f8fa;
  }
  .card .icon { font-size: 18pt; line-height: 1; margin-bottom: 6px; }
  .card h3 { margin: 0 0 5px; font-size: 10.5pt; color: #1f2328; }
  .card p { margin: 0; font-size: 9pt; color: #424a53; }

  .flow {
    display: grid; grid-template-columns: 1fr auto 1fr auto 1fr auto 1fr;
    gap: 5px; align-items: center; margin: 2px 0;
  }
  .flow-box {
    border: 1.5px solid #54aeff; background: #ddf4ff; border-radius: 10px;
    padding: 9px 7px; text-align: center;
  }
  .flow-num {
    display: inline-block; width: 20px; height: 20px; line-height: 20px;
    background: #0969da; color: #fff; border-radius: 50%; font-weight: 700; font-size: 9pt;
    margin-bottom: 4px;
  }
  .flow-box strong { display: block; font-size: 9.5pt; color: #0550ae; margin-bottom: 2px; }
  .flow-box span { font-size: 8.5pt; color: #1f2328; }
  .flow-arr { font-size: 14pt; color: #0969da; font-weight: 700; }

  .info-box {
    border: 1px solid #d0d7de; border-left: 4px solid #0969da;
    background: #f6f8fa; border-radius: 8px; padding: 9px 12px; font-size: 9.5pt;
  }
  .info-box strong { color: #0550ae; }
  .warn-box {
    border: 1.5px solid #d4a72c; border-left: 5px solid #bf8700;
    background: #fff8c5; border-radius: 8px; padding: 8px 12px; font-size: 9.2pt; color: #4d2d00;
  }
  .warn-box strong { color: #7d4e00; }

  .two-col { display: grid; grid-template-columns: 1.05fr 1fr; gap: 12px; align-items: start; }
  .two-col-even { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }

  /* Numbered callout badge */
  .badge {
    display: inline-flex; align-items: center; justify-content: center;
    width: 18px; height: 18px; border-radius: 50%; background: #cf222e; color: #fff;
    font-size: 9pt; font-weight: 700; line-height: 1; flex: none;
    box-shadow: 0 1px 3px rgba(0,0,0,.25);
  }
  .badge.abs { position: absolute; z-index: 5; }
  .steps { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; }
  .steps li { display: flex; gap: 7px; align-items: flex-start; font-size: 9.5pt; }
  .steps .txt { flex: 1; }
  .kbd {
    display: inline-block; padding: 1px 5px; border: 1px solid #afb8c1; border-bottom-width: 2px;
    border-radius: 4px; background: #f6f8fa; font-family: Consolas, monospace; font-size: 8.5pt;
  }
  .url-chip {
    display: inline-block; padding: 1px 6px; border-radius: 4px;
    background: #eaeef2; font-family: Consolas, monospace; font-size: 8.5pt; color: #0550ae;
  }

  /* Crisp UI Mockups */
  .mock {
    border: 1px solid #d0d7de; border-radius: 10px; background: #fff;
    overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,.07); position: relative;
  }
  .mock-bar {
    background: #eaeef2; border-bottom: 1px solid #d0d7de; padding: 5px 10px;
    display: flex; align-items: center; gap: 6px; font-size: 8.5pt; color: #59636e;
  }
  .dots { display: flex; gap: 4px; }
  .dots span { width: 8px; height: 8px; border-radius: 50%; background: #afb8c1; display: block; }
  .addr {
    flex: 1; background: #fff; border: 1px solid #d0d7de; border-radius: 12px;
    padding: 2px 9px; font-family: Consolas, monospace; font-size: 8pt; color: #1f2328;
  }
  .mock-body { padding: 10px 12px; position: relative; }

  /* GitHub mockup */
  .gh-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .gh-repo { font-weight: 700; color: #0969da; font-size: 9.5pt; }
  .gh-code-btn {
    background: #1f883d; color: #fff; font-weight: 700; font-size: 8.5pt;
    padding: 4px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px;
    position: relative;
  }
  .gh-grid { display: grid; grid-template-columns: 1fr 165px; gap: 8px; }
  .gh-files {
    border: 1px solid #d0d7de; border-radius: 6px; font-size: 8pt; color: #424a53;
  }
  .gh-files div { padding: 4px 8px; border-bottom: 1px solid #eaeef2; }
  .gh-files div:last-child { border-bottom: none; }
  .gh-menu {
    border: 1.5px solid #cf222e; border-radius: 8px; background: #fff;
    box-shadow: 0 4px 12px rgba(0,0,0,.12); padding: 6px; font-size: 8.2pt;
  }
  .gh-menu .mhead { font-weight: 700; color: #59636e; padding: 2px 4px 4px; border-bottom: 1px solid #eaeef2; }
  .gh-menu .mitem { padding: 4px 5px; border-radius: 4px; margin-top: 3px; }
  .gh-menu .mzip {
    background: #ddf4ff; border: 1px solid #54aeff; font-weight: 700; color: #0550ae;
    display: flex; align-items: center; justify-content: space-between;
  }

  /* Explorer ZIP mockup */
  .exp-grid { display: grid; grid-template-columns: 1fr 175px; gap: 10px; align-items: center; }
  .ctx-menu {
    border: 1px solid #afb8c1; border-radius: 6px; background: #f6f8fa;
    padding: 4px; font-size: 8.2pt; box-shadow: 0 3px 10px rgba(0,0,0,.12);
  }
  .ctx-menu div { padding: 3px 7px; border-radius: 4px; }
  .ctx-menu .hi {
    background: #ddf4ff; border: 1.5px solid #cf222e; font-weight: 700; color: #0550ae;
    display: flex; align-items: center; justify-content: space-between;
  }
  .extract-dlg {
    border: 1px solid #afb8c1; border-radius: 8px; background: #fff; padding: 8px 10px;
    font-size: 8.2pt;
  }
  .extract-dlg .pathbox {
    border: 1px solid #d0d7de; background: #f6f8fa; padding: 3px 6px; border-radius: 4px;
    font-family: Consolas, monospace; font-size: 7.5pt; margin: 5px 0 8px;
  }
  .extract-dlg .ebtn {
    display: inline-flex; align-items: center; gap: 4px; background: #0969da; color: #fff;
    padding: 3px 12px; border-radius: 5px; font-weight: 700; float: right;
  }

  /* Chrome/Edge extensions mockup */
  .ext-top {
    display: flex; justify-content: space-between; align-items: center; gap: 6px;
    padding: 7px 10px; background: #f6f8fa; border-bottom: 1px solid #d0d7de;
  }
  .load-btn {
    border: 1.5px solid #cf222e; background: #ddf4ff; color: #0550ae; font-weight: 700;
    padding: 4px 7px; border-radius: 6px; font-size: 7.4pt; display: inline-flex; align-items: center; gap: 4px;
    white-space: nowrap;
  }
  .dev-toggle { display: inline-flex; align-items: center; gap: 5px; font-size: 7.6pt; font-weight: 700; white-space: nowrap; }
  .switch {
    width: 30px; height: 16px; border-radius: 999px; background: #0969da; position: relative;
  }
  .switch::after {
    content: ""; position: absolute; right: 2px; top: 2px; width: 12px; height: 12px;
    border-radius: 50%; background: #fff;
  }
  .folder-compare { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 6px; }
  .fbox { border-radius: 8px; padding: 7px 8px; font-size: 7.4pt; font-family: Consolas, "Yu Gothic UI", monospace; line-height: 1.45; }
  .fbox.ng { border: 1.5px solid #cf222e; background: #ffebe9; color: #82071e; }
  .fbox.ok { border: 1.5px solid #1a7f37; background: #dafbe1; color: #116329; }

  /* Pinning toolbar mockup */
  .tb-wrap { padding: 8px 10px; }
  .tb-bar {
    display: flex; align-items: center; justify-content: flex-end; gap: 6px;
    background: #eaeef2; border: 1px solid #d0d7de; border-radius: 8px; padding: 5px 8px;
  }
  .tb-icon {
    width: 24px; height: 24px; border-radius: 6px; background: #fff; border: 1px solid #d0d7de;
    display: inline-flex; align-items: center; justify-content: center; font-size: 11pt; position: relative;
  }
  .tb-icon.puzzle { border: 1.5px solid #cf222e; background: #ddf4ff; }
  .tb-drop {
    margin-top: 6px; margin-left: auto; width: 230px; border: 1px solid #afb8c1;
    border-radius: 8px; background: #fff; box-shadow: 0 3px 10px rgba(0,0,0,.12); padding: 6px 8px;
    font-size: 8.5pt;
  }
  .tb-row {
    display: flex; align-items: center; justify-content: space-between;
    padding: 4px 6px; border-radius: 5px; background: #dafbe1; border: 1px solid #1a7f37;
    font-weight: 700; color: #116329;
  }

  /* Real screenshot framing */
  .shot-card {
    border: 1px solid #d0d7de; border-radius: 10px; padding: 6px; background: #f6f8fa;
    text-align: center;
  }
  .shot-card img {
    display: block; max-width: 100%; height: auto; margin: 0 auto;
    border: 1px solid #d0d7de; border-radius: 6px; background: #fff;
  }
  .legend { display: flex; flex-direction: column; gap: 5px; margin-top: 4px; }
  .leg-item {
    display: flex; align-items: center; gap: 8px; font-size: 9pt;
    padding: 4px 8px; border-radius: 6px; background: #f6f8fa; border: 1px solid #d0d7de;
  }
  .swatch { width: 28px; height: 14px; border-radius: 4px; flex: none; background: #fff; }
  .sw-green { border: 2px solid #1a7f37; background: #dafbe1; }
  .sw-brown { border: 2px dashed #9a6700; background: #fff8c5; }
  .sw-blue { border: 2px dotted #0969da; background: #ddf4ff; }

  .qa-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .qa-card {
    border: 1px solid #d0d7de; border-radius: 8px; padding: 8px 10px; background: #f6f8fa;
  }
  .qa-q { font-weight: 700; color: #0969da; font-size: 9.5pt; margin: 0 0 4px; }
  .qa-a { margin: 0; font-size: 8.8pt; color: #1f2328; }
</style>
</head>
<body>

<!-- PAGE 1: 表紙と全体像 -->
<section class="page">
  <div class="phead">
    <strong>就活オートフィル 説明書</strong>
    <span>1 / 5 ページ</span>
  </div>

  <div class="hero">
    <div class="tag">パソコン初心者さん向け・かんたん導入ガイド</div>
    <h1>就活オートフィル<br>インストール＆使い方説明書</h1>
    <p>マイナビ・企業マイページ・応募フォームへの入力を、ボタン1つでまとめて入れられる拡張機能です。</p>
  </div>

  <h2 class="sec-title">このツールでできること</h2>
  <div class="card-grid">
    <div class="card">
      <div class="icon">📝</div>
      <h3>日本の就活フォーム向け</h3>
      <p>姓名の分割、フリガナ（カタカナ・ひらがな・半角）、3分割の電話番号、和暦や「28卒」の選択までまとめて入れられます。</p>
    </div>
    <div class="card">
      <div class="icon">🛡️</div>
      <h3>勝手に送信しません</h3>
      <p>ボタンを押したときだけ動きます。すでに入力した欄や、自己PR・パスワード・同意チェックは上書きしません。</p>
    </div>
    <div class="card">
      <div class="icon">🔒</div>
      <h3>個人情報は自分のPC内だけ</h3>
      <p>登録したプロフィールはお使いのブラウザの中にだけ保存され、外部サーバーへ送信されることはありません。</p>
    </div>
  </div>

  <h2 class="sec-title">はじめての導入は4ステップ（目安 3〜5分）</h2>
  <div class="flow">
    <div class="flow-box">
      <div class="flow-num">1</div>
      <strong>ZIPをダウンロード</strong>
      <span>配布ページからファイルを保存します</span>
    </div>
    <div class="flow-arr">→</div>
    <div class="flow-box">
      <div class="flow-num">2</div>
      <strong>フォルダに展開</strong>
      <span>ZIPの中身を普通のフォルダに出します</span>
    </div>
    <div class="flow-arr">→</div>
    <div class="flow-box">
      <div class="flow-num">3</div>
      <strong>ブラウザに追加</strong>
      <span>拡張機能画面からフォルダを選びます</span>
    </div>
    <div class="flow-arr">→</div>
    <div class="flow-box">
      <div class="flow-num">4</div>
      <strong>登録して使う</strong>
      <span>自分の情報を入れてボタンを押します</span>
    </div>
  </div>

  <div class="info-box">
    <strong>使えるブラウザ（パソコン版のみ）:</strong><br>
    Google Chrome、Microsoft Edge、Comet など、Chrome と同じ仕組みのパソコン向けブラウザで使えます。スマートフォンやタブレットでは利用できません。
  </div>

  <div class="warn-box">
    <strong>準備の前に知っておいてほしいこと:</strong><br>
    この拡張機能はストアからではなく、ダウンロードしたフォルダを直接読み込んで使います。難しい設定やプログラミングの知識は不要で、次のページからの手順どおりにクリックしていけばすぐ使えます。
  </div>

  <div class="pfoot">
    <span>配布元: github.com/hato86/shukatsu-autofill</span>
    <span>ブラウザが勝手にフォームを送信することはありません</span>
  </div>
</section>

<!-- PAGE 2: STEP 1 & STEP 2 -->
<section class="page">
  <div class="phead">
    <strong>STEP 1〜2：ダウンロードとフォルダの展開</strong>
    <span>2 / 5 ページ</span>
  </div>

  <h2 class="sec-title"><span class="step-pill">STEP 1</span> プログラムの ZIP ファイルをダウンロードする</h2>
  <div class="two-col">
    <ul class="steps">
      <li><span class="badge">1</span><span class="txt">配布ページ（<span class="url-chip">github.com/hato86/shukatsu-autofill</span>）を開き、緑色の <strong>&lt;&gt; Code</strong> ボタンをクリックします。</span></li>
      <li><span class="badge">2</span><span class="txt">開いたメニューの一番下にある <strong>Download ZIP</strong> をクリックして保存します（ふつうは「ダウンロード」フォルダに入ります）。</span></li>
    </ul>
    <div class="mock">
      <div class="mock-bar"><div class="dots"><span></span><span></span><span></span></div><div class="addr">https://github.com/hato86/shukatsu-autofill</div></div>
      <div class="mock-body">
        <div class="gh-top">
          <span class="gh-repo">hato86 / shukatsu-autofill</span>
          <span class="gh-code-btn">&lt;&gt; Code ▾ <span class="badge">1</span></span>
        </div>
        <div class="gh-grid">
          <div class="gh-files">
            <div>📁 popup</div>
            <div>📁 src</div>
            <div>📄 manifest.json</div>
            <div>📄 README.md</div>
          </div>
          <div class="gh-menu">
            <div class="mhead">Local</div>
            <div class="mitem">HTTPS: https://github.com/...</div>
            <div class="mitem mzip"><span>📦 Download ZIP</span><span class="badge">2</span></div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <h2 class="sec-title"><span class="step-pill">STEP 2</span> ダウンロードした ZIP ファイルを展開（解凍）する</h2>
  <div class="two-col">
    <ul class="steps">
      <li><span class="badge">1</span><span class="txt">ダウンロードした <strong>shukatsu-autofill-main.zip</strong> の上で<strong>右クリック</strong>し、<strong>「すべて展開...」</strong> を選びます。<br><span style="font-size:8.5pt;color:#59636e;">※ Mac をお使いの場合は、ZIP をダブルクリックするだけで自動的に展開されます。</span></span></li>
      <li><span class="badge">2</span><span class="txt">出てきた画面の右下にある <strong>「展開」</strong> ボタンを押します。ファスナーが付いていない普通のフォルダが作られます。</span></li>
      <li><span class="badge">3</span><span class="txt">展開したフォルダは消したり移動したりしないよう、デスクトップやドキュメントなど分かりやすい場所へ置いておきます。</span></li>
    </ul>
    <div class="mock">
      <div class="mock-bar"><div class="dots"><span></span><span></span><span></span></div><div class="addr">ダウンロード &gt; shukatsu-autofill-main.zip</div></div>
      <div class="mock-body">
        <div class="exp-grid">
          <div class="ctx-menu">
            <div>開く</div>
            <div class="hi"><span>📂 すべて展開...</span><span class="badge">1</span></div>
            <div>切り取り / コピー</div>
            <div>削除</div>
          </div>
          <div class="extract-dlg">
            <strong>圧縮 (ZIP 形式) フォルダーの展開</strong>
            <div class="pathbox">...\\Downloads\\shukatsu-autofill-main</div>
            <span class="ebtn">展開 <span class="badge">2</span></span>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="warn-box">
    <strong>⚠️ ここがいちばん多いつまずきポイントです（必ずお読みください）:</strong><br>
    1. チャック（ファスナー）アイコンが付いた <strong>ZIP のままではブラウザに追加できません</strong>。必ず「すべて展開」して普通のフォルダにしてください。<br>
    2. ブラウザに追加したあとも、この展開したフォルダはブラウザが毎回読み込みます。<strong>追加したあとにこのフォルダをゴミ箱へ捨てると動かなくなる</strong>ので、そのまま残しておいてください。
  </div>

  <div class="pfoot">
    <span>ZIP 展開後に「shukatsu-autofill-main」フォルダができます</span>
    <span>次はブラウザへの登録に進みます →</span>
  </div>
</section>

<!-- PAGE 3: STEP 3 & STEP 4 -->
<section class="page">
  <div class="phead">
    <strong>STEP 3〜4：ブラウザへの追加とピン留め</strong>
    <span>3 / 5 ページ</span>
  </div>

  <h2 class="sec-title"><span class="step-pill">STEP 3</span> ブラウザの拡張機能画面からフォルダを追加する</h2>
  <div class="two-col">
    <ul class="steps">
      <li><span class="badge">1</span><span class="txt">ブラウザの一番上のアドレスバーに拡張機能ページの文字を打って <span class="kbd">Enter</span> を押します。<br>
        Chrome：<span class="url-chip">chrome://extensions</span><br>
        Edge：<span class="url-chip">edge://extensions</span><br>
        Comet：<span class="url-chip">comet://extensions</span></span></li>
      <li><span class="badge">2</span><span class="txt">画面の右上（Edge の場合は左下）にある <strong>「デベロッパー モード」</strong> のスイッチをクリックして <strong>オン</strong> にします。</span></li>
      <li><span class="badge">3</span><span class="txt">出てきた <strong>「パッケージ化されていない拡張機能を読み込む」</strong>（または「展開して読み込み」）を押します。</span></li>
      <li><span class="badge">4</span><span class="txt">STEP 2 で展開したフォルダを開き、中に <strong>manifest.json</strong> が見えるフォルダを選んで「フォルダーの選択」を押します。</span></li>
    </ul>
    <div>
      <div class="mock">
        <div class="mock-bar"><div class="dots"><span></span><span></span><span></span></div><div class="addr">chrome://extensions　<span class="badge" style="width:15px;height:15px;font-size:8pt;">1</span></div></div>
        <div class="ext-top">
          <span class="load-btn"><span class="badge">3</span> パッケージ化されていない拡張機能を読み込む</span>
          <span class="dev-toggle">デベロッパー モード <span class="switch"></span> <span class="badge">2</span></span>
        </div>
        <div class="mock-body" style="padding:8px 10px;">
          <div style="font-size:8.5pt;font-weight:700;margin-bottom:4px;"><span class="badge" style="width:15px;height:15px;font-size:8pt;">4</span> どのフォルダを選べばいい？</div>
          <div class="folder-compare">
            <div class="fbox ng">
              <strong>❌ 二重フォルダの外側</strong><br>
              📁 shukatsu-autofill-main<br>
              └ 📁 shukatsu-autofill-main<br>
              &nbsp;&nbsp;&nbsp;&nbsp;└ manifest.json<br>
              <span style="font-size:7.6pt;">※ 外側を選ぶとエラーになります</span>
            </div>
            <div class="fbox ok">
              <strong>⭕ このフォルダを選択！</strong><br>
              📁 shukatsu-autofill-main<br>
              ├ 📁 popup<br>
              ├ 📁 src<br>
              └ 📄 <strong>manifest.json</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <h2 class="sec-title"><span class="step-pill">STEP 4</span> ツールバーにアイコンを固定（ピン留め）する</h2>
  <div class="two-col">
    <ul class="steps">
      <li><span class="badge">1</span><span class="txt">追加できた直後はアイコンが隠れています。ブラウザ右上の <strong>パズルマーク（🧩）</strong> をクリックします。</span></li>
      <li><span class="badge">2</span><span class="txt">一覧にある「就活オートフィル」の横の <strong>ピンマーク（📌）</strong> をクリックしてオンにします。</span></li>
      <li><span class="badge">3</span><span class="txt">右上に「就活オートフィル」のアイコンが常に出るようになり、いつでも 1 クリックで開けるようになります。</span></li>
    </ul>
    <div class="mock">
      <div class="mock-bar"><div class="dots"><span></span><span></span><span></span></div><div class="addr">就活サイトを表示中...</div></div>
      <div class="tb-wrap">
        <div class="tb-bar">
          <span style="font-size:8pt;color:#59636e;margin-right:auto;">ブラウザ右上</span>
          <span class="tb-icon" style="background:#dafbe1;border-color:#1a7f37;" title="固定後">就</span>
          <span class="tb-icon puzzle">🧩 <span class="badge abs" style="top:-6px;right:-6px;">1</span></span>
        </div>
        <div class="tb-drop">
          <div style="font-size:8pt;color:#59636e;margin-bottom:4px;">拡張機能一覧</div>
          <div class="tb-row">
            <span>就活オートフィル</span>
            <span style="display:inline-flex;align-items:center;gap:4px;">📌 <span class="badge">2</span></span>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="pfoot">
    <span>もし「マニフェストが見つかりません」と出たら、もう1段階中にあるフォルダを選び直してください</span>
    <span>次は登録と実行に進みます →</span>
  </div>
</section>

<!-- PAGE 4: STEP 5 & STEP 6 -->
<section class="page">
  <div class="phead">
    <strong>STEP 5〜6：プロフィール登録と自動入力の実行</strong>
    <span>4 / 5 ページ</span>
  </div>

  <h2 class="sec-title"><span class="step-pill">STEP 5</span> アイコンを押して自分のプロフィールを登録する</h2>
  <div class="two-col" style="grid-template-columns: 235px 1fr;">
    <div class="shot-card">
      <img src="data:image/png;base64,${popupImg}" style="max-height: 92mm;" alt="ポップアップ画面">
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <ul class="steps">
        <li><span class="badge">1</span><span class="txt">ツールバーのアイコンをクリックすると左の画面が開きます。氏名・メール・電話・住所・大学名などを入力してください。</span></li>
        <li><span class="badge">2</span><span class="txt"><strong>保存ボタンはありません。</strong>文字を打った瞬間に自動で保存されます（画面下に「保存しました」と出ます）。</span></li>
        <li><span class="badge">3</span><span class="txt"><strong>「大学名（カナ）」</strong> と <strong>「設置区分（国立・公立・私立）」</strong> も入れておくと、マイナビや企業サイトの「学校名の頭文字」まで自動入力できます。</span></li>
        <li><span class="badge">4</span><span class="txt">帰省先が現住所と同じときは、下の「帰省先」欄にある <strong>「現住所をコピー」</strong> ボタンを押すと一瞬で写せます。</span></li>
      </ul>
      <div class="info-box">
        <strong>「慎重モード」について:</strong><br>
        ポップアップ下部の「クリックしてから入れる（慎重モード）」をオンにすると、生年月日・住所・電話番号はすぐには入らず、確認してから入れられるようになります。最初はオフ（1クリックでまとめて入力）のまま使うのがおすすめです。
      </div>
    </div>
  </div>

  <h2 class="sec-title"><span class="step-pill">STEP 6</span> 応募フォームを開いて「自動入力」を押す</h2>
  <div class="two-col" style="grid-template-columns: 1fr 225px;">
    <div class="shot-card">
      <img src="data:image/png;base64,${filledImg}" style="max-height: 95mm;" alt="自動入力されたフォームと右下パネル">
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <ul class="steps">
        <li><span class="badge">1</span><span class="txt">エントリーしたいフォームを開き、ポップアップの青い <strong>「自動入力」</strong> ボタンを押します（<span style="white-space:nowrap;"><span class="kbd">Alt</span>+<span class="kbd">Shift</span>+<span class="kbd">J</span></span> でも動きます）。</span></li>
        <li><span class="badge">2</span><span class="txt">入った欄と残った欄が色付きの枠線で囲まれ、右下に確認パネルが出ます。</span></li>
      </ul>
      <div class="legend">
        <div class="leg-item"><span class="swatch sw-green"></span><span><strong>緑の実線</strong>：自動で入った欄です</span></div>
        <div class="leg-item"><span class="swatch sw-brown"></span><span><strong>茶色の点線</strong>：入らなかった欄です（手動または記憶で補います）</span></div>
        <div class="leg-item"><span class="swatch sw-blue"></span><span><strong>青い点線</strong>：慎重モード時のクリック待ちです</span></div>
      </div>
    </div>
  </div>

  <div class="pfoot">
    <span>※ 例として架空のプロフィール（山田太郎・架空大学）を入れた画面を載せています</span>
    <span>最後は直し方と Q&amp;A です →</span>
  </div>
</section>

<!-- PAGE 5: 右下パネルの使い方 & Q&A -->
<section class="page">
  <div class="phead">
    <strong>右下パネルの使い方・よくある質問（Q&amp;A）</strong>
    <span>5 / 5 ページ</span>
  </div>

  <h2 class="sec-title">右下パネルの見方と「空欄・誤入力を直す」使い方</h2>
  <div class="two-col" style="grid-template-columns: 225px 1fr;">
    <div class="shot-card">
      <img src="data:image/png;base64,${fixPanelImg}" style="max-height: 112mm;" alt="右下パネルの詳細">
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <ul class="steps">
        <li><span class="badge">1</span><span class="txt">パネル上部の色付きバッジ（<strong>入れた</strong>／<strong>入らなかった</strong>）は、フォーム上の枠線の色に対応しています。</span></li>
        <li><span class="badge">2</span><span class="txt"><strong>「次の未入力欄へ」</strong> を押すと、茶色の点線の欄へ順番にスクロールします。送信前の確認にも便利です。</span></li>
        <li><span class="badge">3</span><span class="txt">茶色の点線の欄や、間違った項目が入った欄をクリックすると、下の <strong>「空欄・誤入力を直す（記憶させる）」</strong> が自動で開きます。</span></li>
        <li><span class="badge">4</span><span class="txt">ドロップダウンから正しい項目（「大学名」「郵便番号」「入れない」など）を選んで <strong>「覚える」</strong> を押すと、その場ですぐ入力され、次回からこのサイトでは同じ項目が入るようになります。</span></li>
      </ul>
      <div class="info-box">
        <strong>邪魔なときは畳んだり閉じたりできます:</strong><br>
        パネル右上の <strong>「畳む」</strong> で小さくでき、<strong>「×」</strong> を押すとパネルを消せます（見直ししやすいように、緑や茶色の枠線はそのまま残ります）。
      </div>
    </div>
  </div>

  <h2 class="sec-title" style="margin-top:6px;">よくある質問（Q&amp;A）</h2>
  <div class="qa-grid">
    <div class="qa-card">
      <p class="qa-q">Q1. ダウンロードしたフォルダは後で消していいですか？</p>
      <p class="qa-a">消さないでください。Chrome や Edge は拡張機能を使うたびにそのフォルダを読み込みます。ゴミ箱へ入れると拡張機能が動かなくなります。</p>
    </div>
    <div class="qa-card">
      <p class="qa-q">Q2. 新しいバージョンに更新したいときは？</p>
      <p class="qa-a">新しく ZIP をダウンロードして展開し、中身を前のフォルダへ上書きしてから、拡張機能画面（chrome://extensions）の更新ボタン（↻）を押します。登録したプロフィールは消えません。</p>
    </div>
    <div class="qa-card">
      <p class="qa-q">Q3. 登録した個人情報は外部に送られませんか？</p>
      <p class="qa-a">外部サーバーと通信する仕組みは入っていません。入力したデータはすべてお使いのパソコンのブラウザ内（chrome.storage.local）にだけ保存されます。</p>
    </div>
    <div class="qa-card">
      <p class="qa-q">Q4. 自動入力したあと勝手にフォームが送信されませんか？</p>
      <p class="qa-a">自動で「送信」「次へ」ボタンを押す処理は一切入れていません。最後に緑や茶色の枠線を見直してから、ご自身の操作で送信してください。</p>
    </div>
  </div>

  <div class="info-box" style="margin-top:2px;">
    <strong>ステップ式の長いフォームでの使い方:</strong> 「次へ」で次の画面に進んだら、そのページでもう一度アイコンの「自動入力」または <span style="white-space:nowrap;"><span class="kbd">Alt</span>+<span class="kbd">Shift</span>+<span class="kbd">J</span></span> を押してください。
  </div>

  <div class="pfoot">
    <span>困ったとき・不具合を見つけたときは GitHub（github.com/hato86/shukatsu-autofill）までどうぞ</span>
    <span>おわり（5 / 5 ページ）</span>
  </div>
</section>

</body>
</html>`;
}

async function main() {
  fs.mkdirSync(path.dirname(OUT_PDF), { recursive: true });
  const { server, port } = await startServer();
  let session;
  try {
    session = await launchEdge();
    const { browser } = session;

    const shots = await captureScreenshots(browser, port);
    const html = buildHtml(shots);

    const pdfPage = await browser.newPage();
    await pdfPage.setViewport({ width: 794, height: 1123, deviceScaleFactor: 1 });
    await pdfPage.setContent(html, { waitUntil: 'load' });
    await pdfPage.evaluate(async () => {
      await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
    });

    const checks = await pdfPage.evaluate(() => [...document.querySelectorAll('.page')].map((el, i) => ({
      page: i + 1,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    })));
    const overflow = checks.filter((c) => c.scrollHeight > c.clientHeight + 2);
    if (overflow.length) {
      throw new Error('Page overflow detected: ' + JSON.stringify(overflow));
    }

    await pdfPage.pdf({
      path: OUT_PDF,
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
    });
    await pdfPage.close();
    console.log('Generated:', OUT_PDF, checks.map((c) => `p${c.page}:${c.scrollHeight}/${c.clientHeight}`).join(' '));
  } finally {
    if (session && session.browser) await session.browser.close().catch(() => {});
    server.close();
    if (session && session.userDataDir) {
      await wait(300);
      try { fs.rmSync(session.userDataDir, { recursive: true, force: true }); } catch {}
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
