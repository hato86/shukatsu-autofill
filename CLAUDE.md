# 就活オートフィル（shukatsu-autofill）

ジャンル: Webサイト・Webアプリ（ブラウザ拡張機能）

就活サイトの入力フォームに、登録したプロフィールを入れる拡張機能（Manifest V3）。使う人は Comet（Chromium 系）で使う。送信はしない。

## 作り

- `src/core.js` … 欄の判定（`classify`）、分かれた欄の割り当て（`assignSlots`）、値の整形（`valueFor`）、プルダウンの選択（`matchOption`）、保存データの整形。DOM に触らない。
- `src/fill.js` … ページの欄を集めて見出しを読み、入力して、右下にパネルを出す。パネルで選び直した項目は、ホスト名ごとに `chrome.storage.local` の `sites` に保存し、次から自動の判定より優先する。生年月日・性別・住所・電話・帰省先は、利用者が本物のポインタで押した欄（と同じ組の欄）に、閉じたパネルの「入れる」で確定してから入れる（案2。`core.js` の `needsClick`）。見えない欄の判定は、その瞬間だけ見せるやり方で破られるので、大事な項目の守りはパネルでの確定に置く。性別は自分で選ぶ（入れない）。
- `popup/` … プロフィールの登録と「入力」ボタン。`src/background.js` … ショートカット（Alt+Shift+J）。
- 権限は `storage`、`activeTab`、`scripting` だけ。全サイトへの常時アクセスは取らない。押したときにだけ、そのタブに入る。

## 動かし方

- 拡張機能として: `comet://extensions`（または `chrome://extensions`）でデベロッパーモードを入れ、「パッケージ化されていない拡張機能を読み込む」でこのフォルダを選ぶ。
- テスト: `node tests/core.test.js`（判定と整形）と `node tests/dom.test.cjs`（ヘッドレス Edge。テスト用ページの通し、ポップアップ、本物の拡張を読み込んだ状態での攻撃ページ `tests/forms/attack.html`）。どちらも変えたら両方回す。
- フォームを目で見る: `node tools/serve.js` を起動し、`http://127.0.0.1:5178/tests/forms/table.html`・`dl.html`・`div.html`・`tricky.html`・`bigheading.html`（本物のサイトの形）・`normal*.html`（普通の作り）を開く。下の欄に `OK n/n` が出れば合っている（`window.__check()` でも取れる）。期待値は各欄の `data-expect`。`data-click` の欄はクリックしてから入るので、それまでは「クリック待ち」と数える。
- テスト用ページは `chrome.__fake` を立てた偽の API で動き、パネルの Shadow DOM が open になり `__shukatsuAutofill.pick()` が使える。本物の拡張では closed で、パネルは `isTrusted` のイベントしか受けない。
- ポップアップの見た目: `http://127.0.0.1:5178/tests/popup-preview.html`（偽の chrome API で動く。開発用）。
- ブラウザペインで欄を選ぶ確認は、JS の `focus()` ではなく本物のクリックで行う（ペインにフォーカスがないと focusin が来ない）。

## UI の方針（デザイン担当が先に読む）

ポップアップ（幅 380px）と、ページ右下のパネル。ボタンは1語、説明はボタンの横の文に書く。パネルは他社のページの上に出るので、Shadow DOM で閉じ込め、ページの CSS に左右されないこと。入った欄は緑の実線、クリックすると入る欄は青い点の枠、入らなかった欄は茶色の点線の枠。

## 守るべきデータ（セキュリティ担当が先に読む）

- プロフィール（氏名・生年月日・住所・電話・メール・学歴）は個人情報。`chrome.storage.local` にだけ置き、外へ送らない。リポジトリに本物の値を入れない（テストの値は架空）。
- ページの文字（見出し）をパネルに出すときは `textContent` だけを使う。
- 拡張機能はどの会社のページにも入るので、ページ側の JS から拡張の保存データを読めないこと。
