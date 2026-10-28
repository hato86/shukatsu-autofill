// Run: node tests/core.test.js
'use strict';
const assert = require('node:assert/strict');
const C = require('../src/core.js');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(name + '\n    ' + e.message.split('\n').join('\n    ')); }
}

const base = (clues) => { const r = C.classify(clues); return r && r.base; };
const part = (clues) => { const r = C.classify(clues); return r && r.part; };

// --- classify: which item a field is -------------------------------------------------
const cases = [
  [{ row: '氏名', before: '姓' }, 'name'],
  [{ row: 'フリガナ', before: 'セイ' }, 'nameKana'],
  [{ row: 'ふりがな' }, 'nameKana'],
  [{ own: 'セイ' }, 'nameKana'],
  [{ row: 'お名前（ローマ字）' }, 'nameRoma'],
  [{ row: '資格・英語' }, null],
  [{ attr: 'last_name' }, 'name'],
  [{ attr: 'name' }, 'name'],
  [{ attr: 'username' }, null],
  [{ row: '会社名' }, null],
  [{ row: 'メールアドレス' }, 'email'],
  [{ row: 'メールアドレス（確認用）' }, 'emailConfirm'],
  [{ row: '携帯メールアドレス' }, 'email2'],
  [{ attr: 'email2' }, 'email2'],
  [{ row: '郵便番号' }, 'postal'],
  [{ before: '〒' }, 'postal'],
  [{ row: '都道府県' }, 'pref'],
  [{ options: '選択してください 北海道 青森県 東京都 大阪府' }, 'pref'],
  [{ row: '住所', own: '市区町村' }, 'city'],
  [{ row: '住所', own: '番地' }, 'street'],
  [{ row: '住所', own: '建物名' }, 'building'],
  [{ row: '現住所' }, 'address'],
  [{ row: '住所（フリガナ）' }, 'addressKana'],
  [{ row: '帰省先住所', own: '郵便番号' }, 'homePostal'],
  [{ row: '休暇中の連絡先 電話番号' }, 'homeTel'],
  [{ row: '携帯電話番号' }, 'telMobile'],
  [{ row: '自宅電話番号' }, 'telHome'],
  [{ row: '電話番号' }, 'telMobile'],
  [{ row: 'FAX番号' }, null],
  [{ row: '生年月日', after: '年' }, 'birth'],
  [{ row: '性別' }, 'gender'],
  [{ options: '男性 女性' }, 'gender'],
  [{ row: '大学名' }, 'university'],
  [{ row: '学校名' }, 'university'],
  [{ row: '学部名' }, 'faculty'],
  [{ row: '学科・専攻' }, 'department'],
  [{ row: '学部・学科' }, 'facultyDepartment'],
  [{ row: '文理区分' }, 'bunri'],
  [{ row: '卒業予定年月' }, 'grad'],
  [{ row: 'パスワード' }, null],
  [{ row: '自己PR' }, null],
  [{ autocomplete: 'family-name' }, 'name'],
  [{ autocomplete: 'section-a shipping postal-code' }, 'postal'],
];
for (const [clues, want] of cases) {
  test('classify ' + JSON.stringify(clues) + ' -> ' + want, () => assert.equal(base(clues), want));
}

test('name part from own label', () => {
  assert.equal(part({ row: '氏名', before: '姓' }), 'lastName');
  assert.equal(part({ row: '氏名', before: '名' }), 'firstName');
  assert.equal(part({ row: 'フリガナ', before: 'メイ' }), 'firstNameKana');
  assert.equal(part({ attr: 'first_name_kana' }), 'firstNameKana');
});
test('fullname attribute is not a part (lname inside fulLNAMe)', () => {
  assert.equal(part({ row: '氏名 姓と名の間は全角スペース', attr: 'fullname' }), null);
  assert.equal(part({ attr: 'lname' }), 'lastName');
  assert.equal(part({ attr: 'p_fname' }), 'firstName');
});
test('"市区町村以下" is everything after the prefecture', () => {
  assert.equal(base({ row: '住所（市区町村以下）' }), 'cityStreet');
  assert.equal(base({ row: '帰省先 市区町村以降' }), 'homeCityStreet');
  assert.equal(C.valueFor('cityStreet', { city: '新宿区', street: '西新宿1-2-3', building: 'ハイツ101' }, {}), '新宿区西新宿1-2-3 ハイツ101');
});
test('name part from the row when the row names only one', () => {
  assert.equal(part({ row: 'お名前（姓）' }), 'lastName');
  assert.equal(part({ row: 'お名前（姓・名）' }), null);
});
test('date part from select range beats text', () => {
  assert.equal(part({ row: '生年月日', optionRange: { min: 1980, max: 2010 } }), 'birthYear');
  assert.equal(part({ row: '生年月日', optionRange: { min: 1, max: 12 } }), 'birthMonth');
  assert.equal(part({ row: '生年月日', optionRange: { min: 1, max: 31 } }), 'birthDay');
  assert.equal(part({ row: '生年月日', after: '月' }), 'birthMonth');
  assert.equal(part({ row: '卒業予定', optionRange: { min: 1, max: 12 } }), 'gradMonth');
});

// --- assignSlots: split boxes --------------------------------------------------------
test('split name by order', () => {
  assert.deepEqual(C.assignSlots([{ base: 'name', group: 1 }, { base: 'name', group: 1 }]), ['lastName', 'firstName']);
});
test('single name box is the full name', () => {
  assert.deepEqual(C.assignSlots([{ base: 'name', group: 1 }]), ['fullName']);
});
test('explicit parts win, even reversed', () => {
  assert.deepEqual(C.assignSlots([{ base: 'name', part: 'firstName', group: 1 }, { base: 'name', part: 'lastName', group: 1 }]), ['firstName', 'lastName']);
});
test('colliding explicit parts fall back to order', () => {
  assert.deepEqual(C.assignSlots([{ base: 'name', part: 'lastName', group: 1 }, { base: 'name', part: 'lastName', group: 1 }]), ['lastName', 'firstName']);
});
test('different groups are not merged', () => {
  assert.deepEqual(C.assignSlots([{ base: 'name', group: 1 }, { base: 'name', group: 2 }]), ['fullName', 'fullName']);
});
test('postal and tel split', () => {
  assert.deepEqual(C.assignSlots([{ base: 'postal', group: 1 }, { base: 'postal', group: 1 }]), ['postal1', 'postal2']);
  assert.deepEqual(C.assignSlots([{ base: 'telMobile', group: 1 }, { base: 'telMobile', group: 1 }, { base: 'telMobile', group: 1 }]), ['telMobile1', 'telMobile2', 'telMobile3']);
});
test('unknown fields stay null and do not break runs', () => {
  assert.deepEqual(C.assignSlots([null, { base: 'email', group: 1 }, null]), [null, 'email', null]);
});

// --- valueFor: formatting ------------------------------------------------------------
const P = {
  lastName: '山田', firstName: '太郎', lastNameKana: 'やまだ', firstNameKana: 'タロウ',
  lastNameRoma: 'Yamada', firstNameRoma: 'Taro', birth: '2003-04-05', gender: '男性',
  email: 'taro@example.com', telMobile: '090-1234-5678', telHome: '0312345678',
  postal: '160-0023', pref: '東京都', city: '新宿区', street: '西新宿1-2-3', building: 'ハイツ101',
  addressKana: 'トウキョウト', grad: '2027-03', faculty: '工学部', department: '情報工学科',
};
const val = (slot, hints) => C.valueFor(slot, P, hints || {});
test('names', () => {
  assert.equal(val('fullName'), '山田　太郎');
  assert.equal(val('fullNameKana'), 'ヤマダ　タロウ');
  assert.equal(val('lastNameKana', { text: 'ふりがな' }), 'やまだ');
  assert.equal(val('firstNameKana', { placeholder: 'たろう' }), 'たろう');
  assert.equal(val('lastNameKana', { text: '全角カタカナ' }), 'ヤマダ');
  assert.equal(val('firstNameKana', { text: '半角カナ' }), 'ﾀﾛｳ');
  assert.equal(val('fullNameRoma'), 'Yamada Taro');
  assert.equal(val('lastNameRoma', { placeholder: 'YAMADA' }), 'YAMADA');
});
test('half-width kana round-trips through NFKC (checks the conversion table)', () => {
  const full = 'ガギグゲゴパピプペポヴァッキャー';
  assert.equal(C.toHalfKana(full).normalize('NFKC'), full);
  assert.equal(C.toHalfKana('アイウエオ'), 'ｱｲｳｴｵ');
});
test('postal', () => {
  assert.equal(val('postal'), '1600023');
  assert.equal(val('postal', { placeholder: '123-4567' }), '160-0023');
  assert.equal(val('postal', { text: 'ハイフンなし', placeholder: '123-4567' }), '1600023');
  assert.equal(val('postal1'), '160');
  assert.equal(val('postal2'), '0023');
});
test('tel', () => {
  assert.equal(val('telMobile'), '09012345678');
  assert.equal(val('telMobile', { text: 'ハイフンありで入力' }), '090-1234-5678');
  assert.equal(val('telMobile2'), '1234');
  assert.equal(val('telHome1'), '03');
  assert.equal(val('telHome3'), '5678');
  assert.deepEqual(C.splitTel('09012345678'), ['090', '1234', '5678']);
  assert.deepEqual(C.splitTel('０９０－１２３４－５６７８'), ['090', '1234', '5678']);
});
test('dates', () => {
  assert.equal(val('birth', { type: 'date' }), '2003-04-05');
  assert.equal(val('birth'), '2003/04/05');
  assert.equal(val('birth', { placeholder: '19990101' }), '20030405');
  assert.equal(val('birth', { placeholder: '2000年1月1日' }), '2003年4月5日');
  assert.equal(val('birthYear'), '2003');
  assert.equal(val('birthMonth'), '4');
  assert.equal(val('birthMonth', { maxLength: 2 }), '04');
  assert.equal(val('grad', { type: 'month' }), '2027-03');
  assert.equal(val('gradMonth'), '3');
});
test('address and misc', () => {
  assert.equal(val('address'), '東京都新宿区西新宿1-2-3 ハイツ101');
  assert.equal(val('addressKana', { text: 'ふりがな' }), 'とうきょうと');
  assert.equal(val('emailConfirm'), 'taro@example.com');
  assert.equal(val('facultyDepartment'), '工学部 情報工学科');
  assert.equal(val('email2'), null);
  assert.equal(val('homeTel'), null);
});

// --- matchOption ---------------------------------------------------------------------
const opts = (arr) => arr.map((t) => (typeof t === 'string' ? { value: t, text: t } : t));
test('select options', () => {
  assert.equal(C.matchOption(opts(['選択', '2002', '2003']), 'birthYear', '2003'), 2);
  assert.equal(C.matchOption(opts(['--', '01月', '02月', '03月', '04月']), 'birthMonth', '4'), 4);
  assert.equal(C.matchOption([{ value: '', text: '選択' }, { value: '4', text: '4' }], 'birthDay', '4'), 1);
  assert.equal(C.matchOption(opts(['選択', '北海道', '東京', '大阪']), 'pref', '東京都'), 2);
  assert.equal(C.matchOption(opts(['男', '女']), 'gender', '女性'), 1);
  assert.equal(C.matchOption([{ value: 'M', text: '' }, { value: 'F', text: '' }], 'gender', '男性'), 0);
  assert.equal(C.matchOption(opts(['文系', '理系']), 'bunri', '理系'), 1);
  assert.equal(C.matchOption(opts(['選択してください']), 'bunri', '理系'), -1);
  assert.equal(C.matchOption(opts(['a', 'b']), 'pref', ''), -1);
});

// --- stored data shape ---------------------------------------------------------------
test('sanitizeProfile keeps only known strings and caps length', () => {
  assert.deepEqual(C.sanitizeProfile(null), {});
  assert.deepEqual(C.sanitizeProfile('x'), {});
  assert.deepEqual(C.sanitizeProfile([1]), {});
  const p = C.sanitizeProfile({ lastName: '山田', firstName: 5, evil: 'x', email: 'a'.repeat(500) });
  assert.deepEqual(Object.keys(p).sort(), ['email', 'lastName']);
  assert.equal(p.email.length, 200);
});
test('sanitizeSites drops unknown slots and caps sizes', () => {
  assert.deepEqual(C.sanitizeSites(null), {});
  const s = C.sanitizeSites({ 'a.jp': { k1: 'postal', k2: 'nope', k3: 'skip', k4: 5 }, 'b.jp': 'x', 'c.jp': [] });
  assert.deepEqual(s, { 'a.jp': { k1: 'postal', k3: 'skip' } });
  const many = {};
  for (let i = 0; i < 400; i++) many['h' + i] = { k: 'email' };
  assert.equal(Object.keys(C.sanitizeSites(many)).length, C.MAX_SITES);
  const big = {};
  for (let i = 0; i < 400; i++) big['k' + i] = 'email';
  assert.equal(Object.keys(C.sanitizeSites({ h: big }).h).length, C.MAX_FIELDS_PER_SITE);
});
test('every profile key and part slot has a label', () => {
  for (const k of C.PROFILE_KEYS) assert.ok(C.SLOTS[k], k);
});

console.log(passed + ' passed, ' + failures.length + ' failed');
if (failures.length) { console.log(failures.map((f) => '  x ' + f).join('\n')); process.exit(1); }
