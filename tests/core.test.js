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
  assert.equal(base({ row: '住所（市区町村以下）' }), 'cityRest');
  assert.equal(base({ row: '帰省先 市区町村以降' }), 'homeCityRest');
  assert.equal(C.valueFor('cityRest', { city: '新宿区', street: '西新宿1-2-3', building: 'ハイツ101' }, {}), '新宿区西新宿1-2-3 ハイツ101');
});
test('combined address headings keep every part they name (QA #8)', () => {
  assert.equal(base({ row: '市区町村・番地' }), 'cityStreet');
  assert.equal(base({ row: '番地・建物名' }), 'streetBuilding');
  assert.equal(base({ row: '帰省先 市区町村・番地' }), 'homeCityStreet');
  const p = { city: '新宿区', street: '西新宿1-2-3', building: 'ハイツ101' };
  assert.equal(C.valueFor('cityStreet', p, {}), '新宿区西新宿1-2-3');
  assert.equal(C.valueFor('streetBuilding', p, {}), '西新宿1-2-3 ハイツ101');
});
test('the label beats the attribute; address1-3 alone are city/street/building', () => {
  assert.equal(base({ own: '番地', attr: 'address1' }), 'street');
  assert.equal(base({ attr: 'address1' }), 'city');
  assert.equal(base({ attr: 'address2' }), 'street');
  assert.equal(base({ attr: 'address3' }), 'building');
  assert.equal(base({ row: 'メールアドレス', attr: 'mail_conf' }), 'emailConfirm');
});
test('fields about other people, other schools or wishes are left alone (QA #2)', () => {
  for (const row of ['保護者氏名', '緊急連絡先 氏名', '緊急連絡先 電話番号', '高等学校名', '学校名（高校）', '大学院名',
    '出身地（都道府県）', '希望勤務地（都道府県）', '保証人 住所', '高校 卒業年月', '父 氏名', '推薦者 氏名']) {
    assert.equal(base({ row }), null, row);
  }
  assert.equal(base({ row: '出身大学' }), 'university');
});
test('kana style: an explicit カタカナ/ひらがな beats the word ふりがな (QA #4)', () => {
  const K = { lastNameKana: 'ヤマダ' };
  const v = (text) => C.valueFor('lastNameKana', K, { text });
  assert.equal(v('ふりがな（カタカナ）'), 'ヤマダ');
  assert.equal(v('ふりがな（全角カナ）'), 'ヤマダ');
  assert.equal(v('よみがな（全角カタカナ）'), 'ヤマダ');
  assert.equal(v('フリガナ（ひらがな）'), 'やまだ');
  assert.equal(v('ふりがな'), 'やまだ');
  assert.equal(v('フリガナ（半角カナ）'), 'ﾔﾏﾀﾞ');
  assert.equal(v('フリガナ 全角カタカナで入力してください。半角カタカナやひらがなは使えません。'), 'ヤマダ');
  assert.equal(v('フリガナ（半角カナ不可）'), 'ヤマダ');
  assert.equal(C.valueFor('fullNameKana', { lastNameKana: 'ヤマダ', firstNameKana: 'タロウ' }, { text: '氏名のフリガナを教えてください', placeholder: '回答を入力してください' }), 'ヤマダ　タロウ');
});
test('date formats from placeholders anywhere in the text (QA #5)', () => {
  const val = (slot, hints) => C.valueFor(slot, { birth: '2003-04-05', grad: '2027-03' }, hints);
  assert.equal(part({ row: '生年月日', own: 'YYYY/MM/DD' }), null);
  assert.equal(part({ row: '生年月日', own: 'yyyy-mm-dd' }), null);
  assert.equal(part({ row: '卒業予定', own: 'yyyy/mm' }), null);
  assert.equal(val('birth', { placeholder: 'YYYY/MM/DD' }), '2003/04/05');
  assert.equal(val('birth', { placeholder: 'yyyy-mm-dd' }), '2003-04-05');
  assert.equal(val('birth', { placeholder: '例）20000101' }), '20030405');
  assert.equal(val('birth', { placeholder: '西暦8桁（例：20000101）' }), '20030405');
  assert.equal(val('grad', { placeholder: '例）202703' }), '202703');
  assert.equal(val('grad', { placeholder: 'yyyy/mm' }), '2027/03');
});
test('field keys: positional keys carry the path and label (QA #7)', () => {
  const keys = C.fieldKeys([
    { tag: 'input', name: 'mail' }, { tag: 'input', name: 'mail' },
    { tag: 'input', id: 'school' }, { tag: 'input', id: 'f-12345' },
    { tag: 'input', path: '/a', label: '学校名' }, { tag: 'input', path: '/a', label: '学校名' },
    { tag: 'input', path: '/b', label: '学校名' }, { tag: 'input', path: '/a', label: '生年月日' },
  ]);
  assert.equal(keys[0], 'input:n:mail:0');
  assert.equal(keys[1], 'input:n:mail:1');
  assert.equal(keys[2], 'input:i:school:0');
  assert.notEqual(keys[4], keys[5]);
  assert.notEqual(keys[4], keys[6]);
  assert.notEqual(keys[4], keys[7]);
  assert.ok(keys[3].startsWith('input:p:'), 'generated ids fall back to position');
  assert.ok(keys.every((k) => k.length <= C.MAX_KEY_LENGTH));
  assert.ok(C.fieldKeys([{ tag: 'input', name: 'x'.repeat(1000) }])[0].length <= C.MAX_KEY_LENGTH);
});
test('runIds group split fields so a half-filled pair is treated as one (decision A)', () => {
  assert.deepEqual(C.runIds([{ base: 'name', group: 1 }, { base: 'name', group: 1 }, null, { base: 'email', group: 2 }, { base: 'name', group: 3 }]), [0, 0, null, 1, 2]);
});
test('sanitizeSites cannot be used to set a prototype', () => {
  const s = C.sanitizeSites(JSON.parse('{"__proto__":{"k":"email"},"constructor":{"k":"email"},"ok.example.jp":{"k":"email"}}'));
  assert.equal(s.k, undefined);
  assert.deepEqual(Object.keys(s), ['ok.example.jp']);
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

// Headings copied from a real sign-up form (clover-navi.com). The table's top heading
// lists several topics, so it must only be used when the nearest heading says nothing.
test('the nearest heading decides before the big heading above the table (site 2a)', () => {
  const big = 'お名前[必須] 全角 お名前、性別、生年';
  assert.deepEqual(C.classify({ near: 'お名前[必須] 全角', row: big, before: '姓' }), { base: 'name', part: 'lastName' });
  assert.equal(base({ near: 'お名前[必須] 全角カナ', row: 'お名前[必須] 全角カナ お名前、性別、生年', before: 'セイ' }), 'nameKana');
  assert.deepEqual(C.classify({ near: '生まれた年[必須] 半角数字・4桁', row: '生まれた年[必須] 半角数字・4桁 お名前、性別、生年', before: '西暦', after: '年' }), { base: 'birth', part: 'birthYear' });
  assert.equal(base({ near: 'メールアドレス 半角英数で入力', row: 'メールアドレス 半角英数で入力 メールアドレス（クローバーナビにログインするためのユーザーIDになります）', own: 'PCメールアドレス' }), 'email');
  // The big heading still helps when the near one is empty or says nothing usable.
  assert.equal(base({ near: '', row: '性別' }), 'gender');
  assert.equal(base({ near: '（半角）', row: '（半角） 携帯電話番号' }), 'telMobile');
  // SKIP and other people are judged on the near heading, own label and attributes only.
  assert.equal(base({ near: 'ログインID', row: 'ログインID 会員情報' }), null);
  assert.equal(base({ near: '保護者氏名', row: '保護者氏名 基本情報' }), null);
  assert.equal(base({ near: '氏名', row: '氏名 保護者の方も確認してください' }), 'name');
});
test('"生まれた年" and "生年" are the birth date (site 2b)', () => {
  assert.equal(base({ row: '生まれた年' }), 'birth');
  assert.equal(base({ row: '生年' }), 'birth');
  assert.equal(part({ row: '生まれた月', after: '月' }), 'birthMonth');
});

// Site 2c: a combined address box must not repeat what the form asks for separately.
test('refineAddress drops parts the same address block asks for separately', () => {
  assert.deepEqual(C.refineAddress(['postal', 'pref', 'address', 'building']), ['postal', 'pref', 'cityStreet', 'building']);
  assert.deepEqual(C.refineAddress(['postal', 'pref', 'address']), ['postal', 'pref', 'cityRest']);
  assert.deepEqual(C.refineAddress(['address', 'building']), ['prefCityStreet', 'building']);
  assert.deepEqual(C.refineAddress(['pref', 'city', 'address']), ['pref', 'city', 'streetBuilding']);
  assert.deepEqual(C.refineAddress(['pref', 'cityRest', 'building']), ['pref', 'cityStreet', 'building']);
  assert.deepEqual(C.refineAddress(['streetBuilding', 'building']), ['street', 'building']);
  // Home and current addresses are separate; other items end the block.
  assert.deepEqual(C.refineAddress(['pref', 'homeAddress', 'homeBuilding']), ['pref', 'homePrefCityStreet', 'homeBuilding']);
  assert.deepEqual(C.refineAddress(['address', 'email', 'building']), ['address', 'email', 'building']);
  assert.deepEqual(C.refineAddress(['address', null, 'pref']), ['address', null, 'pref']);
  assert.deepEqual(C.refineAddress(['postal1', 'postal2', 'homePostal', 'address', 'homeAddress']), ['postal1', 'postal2', 'homePostal', 'address', 'homeAddress']);
  const p = { pref: '東京都', city: '新宿区', street: '西新宿1-2-3', building: 'ハイツ101', homePref: '大阪府', homeCity: '大阪市北区', homeStreet: '梅田1-1-1' };
  assert.equal(C.valueFor('prefCityStreet', p, {}), '東京都新宿区西新宿1-2-3');
  assert.equal(C.valueFor('homePrefCityStreet', p, {}), '大阪府大阪市北区梅田1-1-1');
});

// Plan 2: these go only into a field the user clicked.
test('needsClick covers birth, gender, address, phone and the home address', () => {
  for (const s of ['birth', 'birthYear', 'birthDay', 'gender', 'postal', 'postal2', 'pref', 'city', 'street', 'building',
    'cityStreet', 'cityRest', 'streetBuilding', 'prefCityStreet', 'address', 'addressKana', 'telMobile', 'telMobile3', 'telHome', 'telHome1',
    'homePostal', 'homePostal1', 'homePref', 'homeCity', 'homeAddress', 'homeTel', 'homeTel2', 'homePrefCityStreet']) {
    assert.equal(C.needsClick(s), true, s);
  }
  for (const s of ['fullName', 'lastName', 'firstNameKana', 'fullNameRoma', 'email', 'emailConfirm', 'email2', 'university',
    'faculty', 'department', 'facultyDepartment', 'bunri', 'grad', 'gradYear', 'skip', null, '']) {
    assert.equal(C.needsClick(s), false, String(s));
  }
  for (const s of Object.keys(C.SLOTS)) assert.equal(typeof C.needsClick(s), 'boolean');
});

// Common wordings found on Japanese sign-up forms.
test('more heading wordings: 苗字, ケータイ, スマホ, 方書, 号室; schoolType and grade', () => {
  assert.deepEqual(C.classify({ row: '苗字' }), { base: 'name', part: 'lastName' });
  assert.equal(base({ row: 'ケータイ番号' }), 'telMobile');
  assert.equal(base({ row: 'スマートフォン番号' }), 'telMobile');
  assert.equal(base({ row: '方書' }), 'building');
  assert.equal(base({ row: '号室' }), 'building');
  assert.equal(base({ row: 'ビル名' }), 'building');
  assert.equal(base({ row: '学校区分' }), 'schoolType');
  assert.equal(base({ row: '学校種別', options: '大学 大学院 短期大学' }), 'schoolType');
  assert.equal(base({ row: '学年' }), 'grade');
});
test('refineNames: "名前" right after a 姓 box is the given name (苗字 / 名前 on two rows)', () => {
  assert.deepEqual(C.refineNames(['lastName', 'fullName', 'email']), ['lastName', 'firstName', 'email']);
  assert.deepEqual(C.refineNames(['lastNameKana', 'fullNameKana']), ['lastNameKana', 'firstNameKana']);
  assert.deepEqual(C.refineNames(['homeTel', 'fullName']), ['homeTel', 'fullName']);
  assert.deepEqual(C.refineNames(['fullName', 'lastName']), ['fullName', 'lastName']);
  assert.deepEqual(C.refineNames(['lastName', null, 'fullName']), ['lastName', null, 'fullName']);
});
test('yearsIn reads western and era years', () => {
  assert.deepEqual(C.yearsIn('平成15年'), [2003]);
  assert.deepEqual(C.yearsIn('2003'), [2003]);
  assert.deepEqual(C.yearsIn('12月'), []);
  assert.deepEqual(C.yearsIn('S63'), [1988]);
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

test('year options in the Japanese era (和暦) and prefecture options with numbers', () => {
  assert.equal(C.matchOption(opts(['選択', '平成14年', '平成15年', '平成16年']), 'birthYear', '2003'), 2);
  assert.equal(C.matchOption(opts(['選択', 'H14', 'H15']), 'birthYear', '2003'), 2);
  assert.equal(C.matchOption(opts(['選択', '平成15年(2003年)', '平成16年(2004年)']), 'birthYear', '2003'), 1);
  assert.equal(C.matchOption(opts(['選択', '令和元年', '令和2年']), 'gradYear', '2019'), 1);
  assert.equal(C.matchOption(opts(['選択', '昭和64年／平成元年', '平成2年']), 'birthYear', '1989'), 1);
  assert.equal(C.matchOption(opts(['選択', '13 東京都', '26 京都府']), 'pref', '京都府'), 2);
  assert.equal(C.matchOption(opts(['選択', '13：東京都', '26：京都府']), 'pref', '東京都'), 1);
  assert.equal(C.matchOption(opts(['選択', '東京都', '京都府']), 'homePref', '京都府'), 2);
});
test('+81 phone numbers, 全角 addresses, and hyphens dropped to fit maxlength', () => {
  assert.equal(val('telMobile', { placeholder: '+81-90-1234-5678' }), '+81-90-1234-5678');
  assert.equal(val('telMobile', { placeholder: '+819012345678' }), '+819012345678');
  assert.equal(val('telHome', { text: '国際電話番号（+81から）' }), '+81312345678');
  assert.equal(val('street', { text: '番地（全角で入力）' }), '西新宿１－２－３');
  assert.equal(val('cityRest', { text: '市区町村以下 全角' }), '新宿区西新宿１－２－３　ハイツ１０１');
  assert.equal(val('street', { text: '番地（半角英数字は全角で）' }), '西新宿１－２－３');
  assert.equal(val('street', { text: '番地' }), '西新宿1-2-3');
  assert.equal(C.fitLength('postal', '160-0023', 7), '1600023');
  assert.equal(C.fitLength('telMobile', '090-1234-5678', 11), '09012345678');
  assert.equal(C.fitLength('telMobile', '090-1234-5678', 10), null);
  assert.equal(C.fitLength('street', '西新宿1-2-3', 5), null);
  assert.equal(C.fitLength('email', 'taro@example.com', 0), 'taro@example.com');
  assert.equal(C.fitLength('street', '西新宿1-2-3', 20), '西新宿1-2-3');
});

// Real-world Japanese job-hunting site patterns (Mynavi, corporate registration forms, etc.).
test('大学・大学院名 is university, while 大学院名 alone stays null', () => {
  assert.equal(base({ row: '大学・大学院名' }), 'university');
  assert.equal(base({ row: '学校名（大学・大学院・短大）' }), 'university');
  assert.equal(base({ row: '在籍校' }), 'university');
  assert.equal(base({ row: '最終学歴' }), 'university');
  assert.equal(base({ row: '大学院名' }), null);
  assert.equal(base({ row: '出身高校' }), null);
});
test('more academic & address & English wordings', () => {
  assert.equal(base({ row: '学部・研究科' }), 'faculty');
  assert.equal(base({ row: '学群' }), 'faculty');
  assert.equal(base({ row: '学類' }), 'department');
  assert.equal(base({ row: '専修' }), 'department');
  assert.equal(base({ row: '学部・学科・専攻' }), 'facultyDepartment');
  assert.equal(base({ row: '番地以降' }), 'streetBuilding');
  assert.equal(base({ row: '町名・番地以降' }), 'streetBuilding');
  assert.deepEqual(C.classify({ own: 'Surname' }), { base: 'name', part: 'lastName' });
});
test('type=email and type=tel fall back when label is generic, but still respect SKIP/OTHER_PERSON', () => {
  assert.equal(base({ row: '連絡先', type: 'email' }), 'email');
  assert.equal(base({ row: '日中連絡先', type: 'tel' }), 'telMobile');
  assert.equal(base({ row: '帰省先 連絡先', type: 'tel' }), 'homeTel');
  assert.equal(base({ row: '保護者 連絡先', type: 'email' }), null);
  assert.equal(base({ row: 'ログインID', type: 'email' }), null);
});
test('refineConfirm fills 確認用 / 再入力 right after an email box, not after password', () => {
  assert.deepEqual(
    C.refineConfirm(['email', null, null, null], [
      { near: 'メールアドレス' },
      { near: '確認用' },
      { near: 'パスワード' },
      { near: '確認用' },
    ]),
    ['email', 'emailConfirm', null, null],
  );
  assert.deepEqual(
    C.refineConfirm(['email2', null], [{ near: '携帯メール' }, { near: 'もう一度入力' }]),
    ['email2', 'email2'],
  );
  assert.deepEqual(
    C.refineConfirm(['email2', 'emailConfirm'], [{ near: 'サブメールアドレス' }, { near: '再入力' }]),
    ['email2', 'email2'],
  );
});
test('matchOption handles combined grad year+month selects and 28卒 options', () => {
  assert.equal(C.matchOption(opts(['選択してください', '2026年3月', '2027年3月', '2028年3月']), 'grad', '2027/03'), 2);
  assert.equal(C.matchOption(opts(['選択', '2027年03月卒業予定', '2028年03月卒業予定']), 'grad', '2027/03'), 1);
  assert.equal(C.matchOption(opts(['2027年3月に卒業（修了）見込み', 'その他の回答']), 'grad', '2027/03'), 0);
  assert.equal(C.matchOption(opts(['27卒', '28卒', '29卒']), 'grad', '2028/03'), 1);
  assert.equal(C.matchOption(opts(['2027年卒', '2028年卒']), 'grad', '2028/03'), 1);
  assert.equal(C.matchOption(opts(['選択', '短期大学', '4年制大学', '大学院']), 'schoolType', '大学'), 2);
  assert.equal(C.matchOption(opts(['選択', '大学院（修士）', '大学']), 'schoolType', '大学院（修士）'), 1);
  assert.equal(C.matchOption(opts(['選択', '大学1年', '大学2年', '大学3年', '大学4年']), 'grade', '学部3年'), 3);
  assert.equal(base({ row: '卒業・修了予定の過程を教えてください' }), null);
  assert.equal(base({ row: '卒業予定の課程' }), null);
});
test('single-cell sub-field priority, 4-box kanji+kana refineNames, no-space names, and uppercase romaji', () => {
  assert.equal(base({ near: '現住所・連絡先', before: '電話番号' }), 'telMobile');
  assert.equal(base({ near: '現住所', before: '〒' }), 'postal');
  assert.equal(base({ near: 'フリガナ', before: '姓' }), 'nameKana');
  assert.deepEqual(C.refineNames(['lastName', 'firstName', 'lastNameKana', 'firstName']), ['lastName', 'firstName', 'lastNameKana', 'firstNameKana']);
  assert.equal(val('fullName', { text: '氏名（スペースなしで入力）' }), '山田太郎');
  assert.equal(val('fullName', { text: '氏名（半角スペース）' }), '山田 太郎');
  assert.equal(val('fullNameRoma', { text: 'ローマ字（すべて大文字で入力）' }), 'YAMADA TARO');
});
test('new job-hunting fields (station, lab, research, github) and type=number hyphen suppression', () => {
  assert.equal(base({ row: '最寄駅' }), 'nearestStation');
  assert.equal(base({ row: '所属研究室・ゼミ' }), 'lab');
  assert.equal(base({ row: '指導教員 氏名' }), null);
  assert.equal(base({ row: 'ご自身の専門分野や研究テーマについて、簡単に教えてください' }), 'research');
  assert.equal(base({ row: 'GitHub URL' }), 'github');
  assert.equal(base({ row: 'ポートフォリオサイト' }), 'github');
  assert.equal(C.valueFor('postal', { postal: '160-0023' }, { type: 'number', placeholder: '123-4567' }), '1600023');
  assert.equal(C.valueFor('telMobile', { telMobile: '090-1234-5678' }, { type: 'number', text: 'ハイフンあり' }), '09012345678');
  assert.equal(C.matchOption(opts(['文', '理']), 'bunri', '理系'), 1);
  assert.equal(C.matchOption(opts(['文科系', '理科系']), 'bunri', '文系'), 0);
  assert.equal(C.matchOption(opts(['男性', '女性', 'その他']), 'gender', 'その他'), 2);
});
test('i-web 学校情報 & 漢字名/カナ名 compound wrappers: 設置区分, 学校名の頭文字, 大学名カナ, 漢字名', () => {
  assert.deepEqual(C.classify({ near: '学校名の頭文字', row: '学校名の頭文字 学校情報' }), { base: 'universityInitial', part: null });
  assert.equal(base({ near: 'クラブ・サークル', row: 'クラブ・サークル 学校情報' }), null);
  assert.deepEqual(C.classify({ near: '設置区分', row: '設置区分 学校情報', options: '国立 公立 私立' }), { base: 'schoolFounder', part: null });
  assert.equal(base({ near: 'イニシャル' }), null);
  assert.equal(base({ near: '趣味・特技', row: '趣味・特技 基本情報' }), null);
  assert.equal(base({ near: '学校区分', row: '学校区分 学校情報', options: '大学院 大学 短期大学' }), 'schoolType');
  assert.equal(C.valueFor('schoolType', { university: '架空大学' }, {}), '大学');
  assert.equal(C.valueFor('schoolType', { university: '架空大学大学院' }, {}), '大学院（修士）');
  assert.equal(C.valueFor('universityInitial', { universityKana: 'カクウダイガク' }, {}), 'カ');
  assert.equal(C.valueFor('universityInitial', { universityKana: 'がくしゅうだいがく' }, {}), 'ガ');
  assert.equal(C.valueFor('universityInitial', { university: '架空大学' }, {}), null);
  assert.equal(C.valueFor('universityInitial', { universityKana: 'カクウダイガク', schoolFounder: '日本国外' }, {}), null);
  assert.equal(C.matchOption(opts(['国立', '公立', '私立', '日本国外']), 'schoolFounder', '国立'), 0);
  assert.deepEqual(C.classify({ near: '漢字姓', own: '漢字姓', row: '漢字氏名 漢字姓' }), { base: 'name', part: 'lastName' });
  assert.deepEqual(C.classify({ near: '漢字名', own: '漢字名', row: '漢字氏名 漢字名' }), { base: 'name', part: 'firstName' });
  assert.deepEqual(C.classify({ near: 'カナ名', own: 'カナ名', row: 'カナ氏名 カナ名' }), { base: 'nameKana', part: 'firstNameKana' });
});
test('recheck: school location is not the home address; age, enrollment date; placeholder examples do not override the heading', () => {
  assert.equal(base({ near: '大学所在地（都道府県）' }), null);
  assert.equal(base({ near: '学校の所在地' }), null);
  assert.equal(base({ near: '年齢' }), 'age');
  assert.equal(C.valueFor('age', { birth: '2003-04-05' }, { today: '2026-04-04' }), '22');
  assert.equal(C.valueFor('age', { birth: '2003-04-05' }, { today: '2026-04-05' }), '23');
  assert.deepEqual(C.classify({ near: '入学年月', after: '年', optionRange: { min: 2018, max: 2026 } }), { base: 'enroll', part: 'enrollYear' });
  assert.equal(C.valueFor('enrollYear', { enroll: '2024-04' }, {}), '2024');
  assert.equal(C.valueFor('enroll', { enroll: '2024-04' }, { type: 'month' }), '2024-04');
  assert.equal(C.matchOption(opts(['選択', '2023年4月', '2024年4月']), 'enroll', '2024/04'), 2);
  assert.equal(base({ near: '住所（番地・建物名）', own: '例）1-2-3 〇〇マンション101' }), 'streetBuilding');
  assert.equal(C.needsClick('age'), true);
  assert.equal(base({ near: '大学で頑張ったこと', type: 'textarea' }), null);
  assert.equal(base({ near: '大学のゼミ・授業で学んだこと', type: 'textarea' }), null);
  assert.equal(base({ near: '大学名', type: 'textarea' }), null);
  assert.equal(base({ near: '現住所', type: 'textarea' }), 'address');
  assert.equal(base({ near: '研究テーマ', type: 'textarea' }), 'research');
});

console.log(passed + ' passed, ' + failures.length + ' failed');
if (failures.length) { console.log(failures.map((f) => '  x ' + f).join('\n')); process.exit(1); }
