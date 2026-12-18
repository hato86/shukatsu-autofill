// Pure logic shared by the content script, the popup and the Node tests.
// Nothing here touches the DOM or chrome.* so it can be tested with plain Node.
(function (root) {
  'use strict';

  const PREFS = ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県',
    '埼玉県', '千葉県', '東京都', '神奈川県', '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
    '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県', '鳥取県', '島根県',
    '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県',
    '大分県', '宮崎県', '鹿児島県', '沖縄県'];

  // Items edited in the popup. Order here is the order on screen.
  const PROFILE_FIELDS = [
    { key: 'lastName', label: '姓', section: '氏名', example: '山田' },
    { key: 'firstName', label: '名', section: '氏名', example: '太郎' },
    { key: 'lastNameKana', label: 'セイ', section: '氏名', example: 'ヤマダ' },
    { key: 'firstNameKana', label: 'メイ', section: '氏名', example: 'タロウ' },
    { key: 'lastNameRoma', label: '姓（ローマ字）', section: '氏名', example: 'Yamada' },
    { key: 'firstNameRoma', label: '名（ローマ字）', section: '氏名', example: 'Taro' },
    { key: 'birth', label: '生年月日', section: '基本', type: 'date' },
    { key: 'gender', label: '性別', section: '基本', options: ['', '男性', '女性', 'その他', '回答しない'] },
    { key: 'email', label: 'メール', section: '連絡先', type: 'email', example: 'taro@example.com' },
    { key: 'email2', label: 'サブのメール', section: '連絡先', type: 'email', example: '携帯のアドレスなど' },
    { key: 'telMobile', label: '携帯電話', section: '連絡先', type: 'tel', example: '090-1234-5678' },
    { key: 'telHome', label: '自宅電話', section: '連絡先', type: 'tel', example: '03-1234-5678' },
    { key: 'postal', label: '郵便番号', section: '現住所', example: '160-0023' },
    { key: 'pref', label: '都道府県', section: '現住所', options: [''].concat(PREFS) },
    { key: 'city', label: '市区町村', section: '現住所', example: '新宿区' },
    { key: 'street', label: '町名・番地', section: '現住所', example: '西新宿1-2-3' },
    { key: 'building', label: '建物名・部屋番号', section: '現住所', example: 'ハイツ西新宿101' },
    { key: 'addressKana', label: '住所（カナ）', section: '現住所', example: 'トウキョウトシンジュククニシシンジュク' },
    { key: 'nearestStation', label: '最寄駅', section: '現住所', example: '新宿駅' },
    { key: 'university', label: '大学名', section: '学歴', example: '〇〇大学' },
    { key: 'universityKana', label: '大学名（カナ）', section: '学歴', example: '〇〇ダイガク' },
    { key: 'schoolType', label: '学校種別', section: '学歴', options: ['', '大学', '大学院（修士）', '大学院（博士）', '高等専門学校', '短期大学', '専門学校'] },
    { key: 'schoolFounder', label: '設置区分', section: '学歴', options: ['', '国立', '公立', '私立', '日本国外'] },
    { key: 'faculty', label: '学部', section: '学歴', example: '工学部' },
    { key: 'department', label: '学科・専攻', section: '学歴', example: '情報工学科' },
    { key: 'lab', label: '研究室・ゼミ', section: '学歴', example: '〇〇研究室' },
    { key: 'research', label: '研究テーマ・専門分野', section: '学歴', example: '情報科学（機械学習など）' },
    { key: 'grade', label: '学年', section: '学歴', options: ['', '学部1年', '学部2年', '学部3年', '学部4年', '修士1年', '修士2年', '博士1年', '博士2年', '博士3年', '高専4年', '高専5年'] },
    { key: 'bunri', label: '文理', section: '学歴', options: ['', '文系', '理系'] },
    { key: 'enroll', label: '入学年月', section: '学歴', type: 'month' },
    { key: 'grad', label: '卒業予定', section: '学歴', type: 'month' },
    { key: 'github', label: 'GitHub / ポートフォリオURL', section: '連絡先', type: 'url', example: 'https://github.com/username' },
    { key: 'homePostal', label: '郵便番号', section: '帰省先', example: '530-0001' },
    { key: 'homePref', label: '都道府県', section: '帰省先', options: [''].concat(PREFS) },
    { key: 'homeCity', label: '市区町村', section: '帰省先', example: '大阪市北区' },
    { key: 'homeStreet', label: '町名・番地', section: '帰省先', example: '梅田1-1-1' },
    { key: 'homeBuilding', label: '建物名・部屋番号', section: '帰省先', example: '' },
    { key: 'homeTel', label: '電話', section: '帰省先', type: 'tel', example: '06-1234-5678' },
  ];
  const PROFILE_KEYS = PROFILE_FIELDS.map((f) => f.key);
  const MAX_VALUE_LENGTH = 200;

  // Everything a form field can be mapped to. Labels are shown in the in-page panel.
  const SLOTS = {
    fullName: '氏名（姓と名をまとめて）', lastName: '姓', firstName: '名',
    fullNameKana: 'フリガナ（まとめて）', lastNameKana: 'セイ', firstNameKana: 'メイ',
    fullNameRoma: 'ローマ字（まとめて）', lastNameRoma: '姓（ローマ字）', firstNameRoma: '名（ローマ字）',
    birth: '生年月日', birthYear: '生年月日（年）', birthMonth: '生年月日（月）', birthDay: '生年月日（日）',
    age: '年齢', gender: '性別',
    email: 'メール', emailConfirm: 'メール（確認用）', email2: 'サブのメール', github: 'GitHub / ポートフォリオURL',
    telMobile: '携帯電話', telMobile1: '携帯電話（1つ目）', telMobile2: '携帯電話（2つ目）', telMobile3: '携帯電話（3つ目）',
    telHome: '自宅電話', telHome1: '自宅電話（1つ目）', telHome2: '自宅電話（2つ目）', telHome3: '自宅電話（3つ目）',
    postal: '郵便番号', postal1: '郵便番号（前3桁）', postal2: '郵便番号（後4桁）',
    pref: '都道府県', city: '市区町村', street: '町名・番地', building: '建物名・部屋番号',
    cityStreet: '市区町村と番地', cityRest: '市区町村以下（まとめて）', streetBuilding: '番地と建物名', prefCityStreet: '都道府県から番地まで',
    address: '住所（まとめて）', addressKana: '住所（カナ）', nearestStation: '最寄駅',
    university: '大学名', universityKana: '大学名（カナ）', universityInitial: '学校名の頭文字',
    schoolType: '学校種別', schoolFounder: '設置区分', faculty: '学部', department: '学科・専攻', facultyDepartment: '学部・学科（まとめて）',
    lab: '研究室・ゼミ', research: '研究テーマ・専門分野',
    grade: '学年', bunri: '文理',
    enroll: '入学年月', enrollYear: '入学年月（年）', enrollMonth: '入学年月（月）',
    grad: '卒業予定', gradYear: '卒業予定（年）', gradMonth: '卒業予定（月）',
    homePostal: '帰省先 郵便番号', homePostal1: '帰省先 郵便番号（前3桁）', homePostal2: '帰省先 郵便番号（後4桁）',
    homePref: '帰省先 都道府県', homeCity: '帰省先 市区町村', homeStreet: '帰省先 町名・番地',
    homeBuilding: '帰省先 建物名', homeCityStreet: '帰省先 市区町村と番地', homeCityRest: '帰省先 市区町村以下（まとめて）',
    homeStreetBuilding: '帰省先 番地と建物名', homePrefCityStreet: '帰省先 都道府県から番地まで', homeAddress: '帰省先 住所（まとめて）',
    homeTel: '帰省先 電話', homeTel1: '帰省先 電話（1つ目）', homeTel2: '帰省先 電話（2つ目）', homeTel3: '帰省先 電話（3つ目）',
  };

  // How a base splits when the form uses several boxes for it.
  const PARTS = {
    name: ['lastName', 'firstName'], nameKana: ['lastNameKana', 'firstNameKana'], nameRoma: ['lastNameRoma', 'firstNameRoma'],
    birth: ['birthYear', 'birthMonth', 'birthDay'], enroll: ['enrollYear', 'enrollMonth'], grad: ['gradYear', 'gradMonth'],
    postal: ['postal1', 'postal2'], homePostal: ['homePostal1', 'homePostal2'],
    telMobile: ['telMobile1', 'telMobile2', 'telMobile3'], telHome: ['telHome1', 'telHome2', 'telHome3'],
    homeTel: ['homeTel1', 'homeTel2', 'homeTel3'],
  };
  const WHOLE = { name: 'fullName', nameKana: 'fullNameKana', nameRoma: 'fullNameRoma' };

  // NFKC folds full-width letters/digits; symbols become spaces so \b and token checks work.
  function normalize(text) {
    return String(text == null ? '' : text)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/必須|任意|required|optional/g, ' ')
      .replace(/[\s※*()\[\]{}「」【】『』<>:;・/\\\-_.,、。|]+/g, ' ')
      .trim();
  }

  const has = (re, s) => re.test(s);
  // Japanese has no word boundaries; a token is a run between spaces.
  const token = (words, s) => new RegExp('(^| )(' + words + ')( |$)').test(s);

  // clues: { own, before, after, row, attr, type, tag, options }
  //   own     label / aria-label / placeholder / title of the field itself
  //   before  inline text just before the field, after: just after
  //   row     heading of the row or section the field sits in
  //   attr    name, id and autocomplete attributes
  //   options option texts of a select or labels of a radio group
  //   near    the nearest heading only (row without the headings further up)
  // Returns { base, part } or null. part is an explicit slot when the clues name one.
  // The visible words decide first; name/id attributes only when the words say nothing,
  // so <label>番地</label><input name="address1"> is a street, not a city.
  // Among the words, the nearest heading comes first. The row can reach a heading above the
  // whole table that lists several topics ("お名前、性別、生年", "…ログインするためのユーザーID"),
  // so it is used only when the nearest heading and the field's own label say nothing.
  function classify(clues) {
    const own = normalize([clues.own, clues.before, clues.after].join(' '));
    const row = normalize(clues.row);
    const attr = normalize(clues.attr);
    const opts = normalize(clues.options);
    const auto = normalize(clues.autocomplete);
    const near = normalize(clues.near != null ? clues.near : clues.row);
    const close = [near, own, attr].join(' ');
    const all = [row, own, attr].join(' ');

    // A form title such as "エントリー希望の方" or "ログイン情報" further up must not switch off
    // the fields under it, so "someone else" and "not personal data" use the close words only.
    // "大学院名" alone is skipped, but "大学・大学院名" (where 大学 appears separately) is the user's university.
    if (SKIP.test(close) || OTHER_PERSON.test(close) || (/大学院/.test(close) && !/大学(?!院)/.test(close))) return null;
    if (/頭文字|イニシャル|initial/.test(close) && !/大学|学校|school|univ/.test(close)) return null;

    const fromAuto = classifyAutocomplete(auto);
    if (fromAuto) return fromAuto;

    // 帰省先 is usually the heading of a whole section, so it is read from the far headings too.
    const home = /帰省|休暇中|実家/.test(all);
    // When one cell holds several sub-fields (e.g. <th>現住所</th><td>〒 [ ] 都道府県 [ ] 電話番号 [ ]</td>),
    // the sub-field's own inline label decides first unless the heading qualifies name/address script (カナ / ローマ字).
    const qualified = /カナ|かな|フリガナ|ふりがな|ガナ|がな|kana|furigana|ローマ字|romaji|(^| )roma|英字|alphabet|アルファベット/.test(near);
    const ownIsExample = /^例(\s|[：:)）])|〇〇/.test(String(clues.own || '').trim());
    const fromOwn = own && !qualified && !ownIsExample ? baseFrom(own, { all: close, clues, home }) : null;
    const nearKnown = baseFrom(near + ' ' + own, { all: close, clues, home });
    const rowUsable = !near || QUALIFIER_ONLY.test(near);
    const res = fromOwn ||
      nearKnown ||
      (rowUsable ? baseFrom(row + ' ' + own, { all, clues, home }) : null) ||
      baseFrom(attr, { all, clues, home }) || baseFromOptions(opts, { home }) ||
      baseFromType(clues, { all, home });
    // Multi-line <textarea> is almost always an essay or free-text prompt; only allow address or research/lab.
    if (res && clues.type === 'textarea' && !TEXTAREA_BASE.test(res.base)) return null;
    return res;
  }

  const TEXTAREA_BASE = /^((home)?(address|city|street|prefCityStreet)|addressKana|research|lab)/i;

  // Not the user's own data, or not personal data at all.
  // "user" alone is not here: frameworks name fields user[email], user[last_name].
  const SKIP = /fax|ファックス|ファクス|パスワード|password|captcha|検索|search|クーポン|coupon|ニックネーム|nickname|username|user ?id|login|ログイン|課程|(卒業|修了).{0,6}過程|学位|(大学|学校)の?所在地|(大学|学校).{0,4}(都道府県|住所)|対象年齢|応募年齢|クラブ|サークル|部活|課外活動|趣味|特技|資格|免許|toeic|toefl|英検|語学|賞罰|長所|短所|自己pr|志望|ガクチカ|アルバイト|職歴|職務経歴|配偶者|扶養|通勤時間|通学時間|居住形態|障がい|障害|配慮|健康|備考|自由記[述入載]|頑張った|力を入れた|学んだ|経験|エピソード|理由|動機|意気込み|抱負|アピール|質問|要望|メッセージ|コメント|感想|将来像|キャリアプラン/;
  // Other people (guardian, emergency contact...), other schools and wishes look like the user's
  // fields word for word; filling them with the user's data is wrong, so they are left alone.
  const OTHER_PERSON = /保護者|父|母|家族|親族|配偶者|緊急|保証人|推薦者|紹介者|指導教員|勤務先|会社|前職|高校|高等学校|中学|小学|出身(地|県|都道府県|高校)|希望|本籍|parent|guardian|emergency|father|mother|company|employer|highschool|high school|graduate school/;
  // Only fall back to ancestor headings (`row`) when `near` is empty or just a format/qualifier label;
  // otherwise an unrecognized row ("クラブ・サークル") inside "学校情報" would match the section header.
  const QUALIFIER_ONLY = /^(必須|任意|全角|半角|数字|英字|英数字|カタカナ|ひらがな|カナ|かな|入力|例|※|\d+桁|\d+文字|自宅|固定|携帯|pc|確認用?|再入力|もう一度|西暦|和暦|ハイフン\S*|\s)+$/;

  function baseFrom(t, ctx) {
    if (!t.trim()) return null;
    const all = ctx.all;
    const home = ctx.home;
    const r = (base, part) => ({ base: base, part: part || null });
    const H = (name) => (home ? 'home' + name[0].toUpperCase() + name.slice(1) : name);

    if (has(/github|ギットハブ|ポートフォリオ|portfolio/, t)) return r('github');
    if (has(/最寄|最寄り|nearest ?station/, t)) return r('nearestStation');
    if (has(/メール|mail/, t)) {
      if (has(/確認|再入力|もう一度|confirm|again|retype|verify|(^| )conf( |$)/, all)) return r('emailConfirm');
      if (has(/サブ|予備|第2|携帯|スマ|sub|mobile|keitai|mail ?2/, all)) return r('email2');
      return r('email');
    }
    if (has(/郵便|〒|zip|postal|post ?code|postcode|yubin/, t)) return r(home ? 'homePostal' : 'postal');
    if (has(/(住所|address|addr|jusho).*(カナ|かな|ガナ|がな|kana|furigana)|(カナ|かな|ガナ|がな|kana|furigana).*(住所|address|addr|jusho)/, t)) return r('addressKana');
    // Combined headings first, so "市区町村・番地" keeps both parts.
    const CITY = '市区町村|市区郡|市町村', STREET = '番地|町名|町域|丁目', BLDG = '建物|マンション|アパート|部屋|方書|ビル|号室';
    if (has(new RegExp('(' + CITY + '|市).{0,2}(以下|以降|から)'), t)) return r(H('cityRest'));
    if (has(new RegExp('(' + CITY + ').*(' + STREET + ')'), t)) return r(H(has(new RegExp(BLDG), t) ? 'cityRest' : 'cityStreet'));
    if (has(new RegExp('(' + STREET + ').*(' + BLDG + ')'), t)) return r(H('streetBuilding'));
    if (has(new RegExp('(' + STREET + ').{0,2}(以下|以降)'), t)) return r(H('streetBuilding'));
    if (has(/都道府県|(^| )pref(ecture)?( |$)|todofuken|address level1/, t)) return r(H('pref'));
    if (has(new RegExp(CITY + '|(^| )city( |$)|address level2|address ?1( |$)'), t)) return r(H('city'));
    if (has(new RegExp(BLDG + '|building|bldg|address ?3( |$)|address line2'), t)) return r(H('building'));
    if (has(new RegExp(STREET + '|street|banchi|address ?2( |$)|address line1'), t)) return r(H('street'));
    if (has(/住所|所在地|address|addr|jusho/, t)) return r(H('address'));
    if (has(/電話|(^| )tel|phone|携帯|ケータイ|スマホ|スマートフォン|mobile|keitai|denwa/, t)) {
      if (home) return r('homeTel');
      if (has(/自宅|固定|home|house|jitaku/, all)) return r('telHome');
      return r('telMobile');
    }
    if (has(/生年月日|生まれ|(^|[^学])生年|誕生|birth|bday|dob|seinengappi/, t)) return r('birth', datePart(ctx.clues, ['birthYear', 'birthMonth', 'birthDay']));
    if (has(/(^| )満?年齢( |$)|(^| )age( |$)/, t)) return r('age');
    if (has(/性別|gender|(^| )sex|seibetsu/, t)) return r('gender');
    if (has(/入学|enroll|matriculat|nyugaku/, t)) return r('enroll', datePart(ctx.clues, ['enrollYear', 'enrollMonth', null]));
    if (has(/卒業|修了(予定|見込|年月)|graduat|(^| )grad|sotsugyo|卒年/, t)) return r('grad', datePart(ctx.clues, ['gradYear', 'gradMonth', null]));
    if (has(/文理|文系|理系|bunri/, t)) return r('bunri');
    if (has(/設置区分|国公私立|国・公・私立/, t)) return r('schoolFounder');
    if (has(/学校(区分|種別|の種類)|(最終)?学歴区分/, t)) return r('schoolType');
    if (has(/(^| )(在籍)?学年( |$)|grade/, t)) return r('grade');
    if (has(/研究(テーマ|内容|概要|課題|領域)|専門分野|専攻分野|卒論|修論|卒業論文|修士論文|research ?(topic|theme|area|field)/, t)) return r('research');
    if (has(/研究室|ゼミ|ゼミナール|laboratory|seminar|(^| )lab( |$)/, t)) return r('lab');
    if (has(/学部|研究科|学群|faculty|gakubu/, t) && has(/学科|専攻|学類|専修|department|gakka/, t)) return r('facultyDepartment');
    if (has(/学科|専攻|学類|専修|department|major|gakka|senko/, t)) return r('department');
    if (has(/学部|研究科|学群|faculty|gakubu/, t)) return r('faculty');
    if (has(/大学|学校|school|univ/, t) && has(/頭文字|イニシャル|initial/, t)) return r('universityInitial');
    if (has(/大学|学校名|在籍校|出身校|school|univ/, t) && has(/フリガナ|ふりがな|カナ|かな|kana|furigana|yomi|読み|よみ/, t)) return r('universityKana');
    if (has(/大学|学校名|在籍校|出身校|最終学歴|school|univ|college|gakko|daigaku/, t) || token('学校', t)) return r('university');
    if (has(/ローマ字|romaji|(^| )roma|英字|alphabet|アルファベット|eiji/, t) ||
        (has(/英語表記|english/, t) && has(/名|name/, t))) {
      return r('nameRoma', namePart(ctx.clues, 'Roma'));
    }
    if (has(/フリガナ|ふりがな|カナ|かな|kana|furigana|yomi|読み|よみ/, t) || token('セイ|メイ|せい|めい', t)) {
      return r('nameKana', namePart(ctx.clues, 'Kana'));
    }
    if (has(/氏名|名前|姓名|お名前|苗字|名字|shimei|namae|last ?name|first ?name|family ?name|given ?name|surname|(^| )lname|(^| )fname|(漢字|全角|半角)の?(姓|名|セイ|メイ|せい|めい)|(^| )(kj|kn)?(sei|mei)( |$)/, t) ||
        token('姓|名|name|sei|mei', t)) {
      return r('name', namePart(ctx.clues, ''));
    }
    return null;
  }

  // Fallback for inputs with explicit HTML type="email" or type="tel" under a generic label.
  function baseFromType(clues, ctx) {
    if (clues.type === 'email') {
      if (has(/確認|再入力|もう一度|confirm|again|retype|verify|(^| )conf( |$)/, ctx.all)) return { base: 'emailConfirm', part: null };
      if (has(/サブ|予備|第2|携帯|スマ|sub|mobile|keitai|mail ?2/, ctx.all)) return { base: 'email2', part: null };
      return { base: 'email', part: null };
    }
    if (clues.type === 'tel') {
      if (ctx.home) return { base: 'homeTel', part: null };
      if (has(/自宅|固定|home|house|jitaku/, ctx.all)) return { base: 'telHome', part: null };
      return { base: 'telMobile', part: null };
    }
    return null;
  }

  // A select or radio group with no usable label: guess from what it offers.
  function baseFromOptions(opts, ctx) {
    if (isPrefOptions(opts)) return { base: ctx.home ? 'homePref' : 'pref', part: null };
    if (has(/男.*女|male.*female/, opts)) return { base: 'gender', part: null };
    if (has(/文系.*理系|理系.*文系/, opts)) return { base: 'bunri', part: null };
    return null;
  }

  function classifyAutocomplete(auto) {
    if (!auto || auto === 'on' || auto === 'off') return null;
    const map = {
      'family name': 'lastName', 'given name': 'firstName', name: null,
      email: 'email', tel: 'telMobile', 'tel national': 'telMobile', 'postal code': 'postal',
      'address level1': 'pref', 'address level2': 'city', 'address line1': 'street', 'address line2': 'building',
      'street address': 'address', bday: 'birth', 'bday year': 'birthYear', 'bday month': 'birthMonth', 'bday day': 'birthDay',
      sex: 'gender',
    };
    // autocomplete may carry section/shipping prefixes; the field name is the tail.
    const keys = Object.keys(map).sort((a, b) => b.length - a.length);
    for (const k of keys) {
      if (auto === k || auto.endsWith(' ' + k)) {
        const slot = map[k];
        if (k === 'name') return { base: 'name', part: null };
        if (slot === 'lastName' || slot === 'firstName') return { base: 'name', part: slot };
        if (/^birth(Year|Month|Day)$/.test(slot)) return { base: 'birth', part: slot };
        return { base: slot, part: null };
      }
    }
    return null;
  }

  function isPrefOptions(opts) {
    return /東京都/.test(opts) && /大阪府/.test(opts) && /北海道/.test(opts);
  }

  // Year/month/day of a split date. A select's option range is the most reliable sign,
  // then the unit text right after the box (Japanese forms write "[  ]年[  ]月").
  function datePart(clues, slots) {
    const range = clues.optionRange;
    if (range && isFinite(range.max)) {
      if (range.max >= 1900) return slots[0];
      if (range.max <= 12 && range.min >= 0) return slots[1];
      if (range.max <= 31 && range.min >= 0 && slots[2]) return slots[2];
    }
    const after = normalize(clues.after);
    const own = normalize([clues.own, clues.attr].join(' '));
    const marks = (s) => [/^年|(^| )(year|yyyy|yy|y)( |$)/.test(s), /^月|(^| )(month|mm|m)( |$)/.test(s), !!slots[2] && /^日|(^| )(day|dd|d)( |$)/.test(s)];
    const pick = (s) => {
      const m = marks(s);
      // "YYYY/MM/DD" names every part: it is one box for the whole date.
      if (m.filter(Boolean).length !== 1) return null;
      return slots[m.indexOf(true)];
    };
    return pick(after) || pick(own) || null;
  }

  // 姓/名 of a split name. The field's own words come first (the row usually says "氏名"
  // for both boxes); the row is used only when it names exactly one of the two.
  function namePart(clues, suffix) {
    const LAST = '姓|せい|セイ|苗字|名字|みょうじ|surname', FIRST = '名|めい|メイ';
    const LAST_CMP = /(漢字|全角|半角|カナ|かな|フリガナ|ふりがな|カタカナ|ひらがな|ローマ字|英字)の?(姓|せい|セイ)/;
    const FIRST_CMP = /(漢字|全角|半角|カナ|かな|フリガナ|ふりがな|カタカナ|ひらがな|ローマ字|英字)の?(名|めい|メイ)/;
    const own = normalize([clues.own, clues.before].join(' '));
    const near = normalize(clues.near);
    const attr = normalize(clues.attr);
    const isLast = (s) => token(LAST, s) || LAST_CMP.test(s);
    const isFirst = (s) => token(FIRST, s) || FIRST_CMP.test(s);
    // lname/fname only as their own word: "fullname" contains "lname".
    if (isLast(own) && !isFirst(own)) return 'lastName' + suffix;
    if (isFirst(own) && !isLast(own)) return 'firstName' + suffix;
    if (has(/last|family|surname|(^| )lname|(^| )(kj|kn|rm)?sei( |$)|(sei)$/, attr)) return 'lastName' + suffix;
    if (has(/first|given|(^| )fname|(^| )(kj|kn|rm)?mei( |$)|(mei)$/, attr)) return 'firstName' + suffix;
    if (near) {
      const nl = isLast(near), nf = isFirst(near);
      if (nl !== nf) return (nl ? 'lastName' : 'firstName') + suffix;
    }
    const row = normalize(clues.row);
    const last = isLast(row), first = isFirst(row);
    if (last !== first) return (last ? 'lastName' : 'firstName') + suffix;
    return null;
  }

  // fields: [{ base, part, group }] in page order. Consecutive fields with the same base
  // and group are one split field; each gets the part slot for its position.
  function assignSlots(fields) {
    const out = new Array(fields.length).fill(null);
    for (const [i, j] of runs(fields)) {
      const f = fields[i];
      const run = fields.slice(i, j);
      const parts = PARTS[f.base];
      if (run.length === 1) {
        out[i] = f.part || WHOLE[f.base] || f.base;
      } else if (parts) {
        // Explicit parts are trusted only when they do not collide; otherwise go by order.
        const named = run.map((x) => x.part).filter(Boolean);
        const trust = new Set(named).size === named.length;
        const used = new Set(trust ? named : []);
        const free = parts.filter((p) => p && !used.has(p));
        run.forEach((x, k) => { out[i + k] = (trust && x.part) || free.shift() || null; });
      } else {
        // Same base twice in a row without parts (e.g. two "住所" boxes): fill the first only.
        out[i] = f.base;
      }
    }
    return out;
  }

  // [start, end) of each run of consecutive fields with the same base and group.
  function runs(fields) {
    const out = [];
    let i = 0;
    while (i < fields.length) {
      const f = fields[i];
      if (!f || !f.base) { i++; continue; }
      let j = i + 1;
      while (j < fields.length && fields[j] && fields[j].base === f.base && fields[j].group === f.group) j++;
      out.push([i, j]);
      i = j;
    }
    return out;
  }

  // Run number of each field (null when unclassified); a half-filled pair is one run.
  function runIds(fields) {
    const out = new Array(fields.length).fill(null);
    runs(fields).forEach(([i, j], n) => { for (let k = i; k < j; k++) out[k] = n; });
    return out;
  }

  // Parts of an address that each slot holds. A combined box drops the parts that the same
  // address block asks for in a box of their own: with a 都道府県 select and a マンション名 box
  // next to it, "住所" is only the city and street (otherwise the building is entered twice).
  const ADDRESS_PARTS = {
    pref: ['pref'], city: ['city'], street: ['street'], building: ['building'],
    cityStreet: ['city', 'street'], cityRest: ['city', 'street', 'building'], streetBuilding: ['street', 'building'],
    prefCityStreet: ['pref', 'city', 'street'], address: ['pref', 'city', 'street', 'building'],
  };
  const IN_ADDRESS_BLOCK = /^(postal[12]?|addressKana)$/;
  // 'homeCityRest' -> { home: true, key: 'cityRest' }
  function addressSlot(slot) {
    if (typeof slot !== 'string') return null;
    const home = /^home[A-Z]/.test(slot);
    const key = home ? slot[4].toLowerCase() + slot.slice(5) : slot;
    if (!hasOwnKey(ADDRESS_PARTS, key) && !IN_ADDRESS_BLOCK.test(key)) return null;
    return { home, key };
  }
  const hasOwnKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // slots: the auto slots of one form in page order. A block is a run of consecutive address
  // slots (postal codes included); anything else ends it. Current and home addresses are apart.
  function refineAddress(slots) {
    const out = slots.slice();
    let i = 0;
    while (i < slots.length) {
      if (!addressSlot(slots[i])) { i++; continue; }
      let j = i;
      while (j < slots.length && addressSlot(slots[j])) j++;
      for (const home of [false, true]) {
        const members = [];
        for (let k = i; k < j; k++) { const a = addressSlot(slots[k]); if (a.home === home) members.push([k, a.key]); }
        const own = new Set(members.filter(([, key]) => ADDRESS_PARTS[key] && ADDRESS_PARTS[key].length === 1).map(([, key]) => key));
        for (const [k, key] of members) {
          const parts = ADDRESS_PARTS[key];
          if (!parts || parts.length === 1) continue;
          const rest = parts.filter((x) => !own.has(x));
          if (!rest.length || rest.length === parts.length) continue;
          const to = Object.keys(ADDRESS_PARTS).find((n) => ADDRESS_PARTS[n].join() === rest.join());
          if (to) out[k] = home ? 'home' + to[0].toUpperCase() + to.slice(1) : to;
        }
      }
      i = j;
    }
    return out;
  }

  // "苗字" on one row and "名前" on the next, or 4 boxes in one 氏名 cell ("漢字 姓/名" + "カナ 姓/名"):
  // right after a family-name box, a given-name or whole-name box adopts the same script.
  function refineNames(slots) {
    const out = slots.slice();
    for (let i = 1; i < out.length; i++) {
      const prev = out[i - 1], cur = out[i] || '';
      if (prev === 'lastNameKana' && /^(fullName|firstName)(Kana)?$/.test(cur)) { out[i] = 'firstNameKana'; continue; }
      if (prev === 'lastNameRoma' && /^(fullName|firstName)(Roma)?$/.test(cur)) { out[i] = 'firstNameRoma'; continue; }
      const m = /^fullName(Kana|Roma)?$/.exec(cur);
      if (m && prev === 'lastName' + (m[1] || '')) out[i] = 'firstName' + (m[1] || '');
    }
    return out;
  }

  // A "確認用" / "もう一度入力" box right after an e-mail box is the e-mail confirmation,
  // even when its own heading does not repeat the word "メール".
  function refineConfirm(slots, cluesList) {
    const out = slots.slice();
    for (let i = 1; i < out.length; i++) {
      const prev = out[i - 1];
      if (prev !== 'email' && prev !== 'email2') continue;
      if (out[i] === 'emailConfirm' && prev === 'email2') { out[i] = 'email2'; continue; }
      if (out[i] != null) continue;
      const c = (cluesList && cluesList[i]) || {};
      const t = normalize([c.near, c.own, c.before, c.attr].join(' '));
      if (/確認|再入力|もう一度|confirm|again|retype|verify|(^| )conf( |$)/.test(t)) {
        out[i] = prev === 'email2' ? 'email2' : 'emailConfirm';
      }
    }
    return out;
  }

  // Plan 2: items that could hurt if a page collected them through a field the user cannot
  // see go only into a field the user clicked. Names, school and e-mail are filled at once.
  function needsClick(slot) {
    return typeof slot === 'string' && /^(birth|age|gender|postal|pref|city|street|building|address|tel|home)/.test(slot);
  }

  // Keys that identify a field across visits, for the per-site choices.
  // Fields without a usable name/id are keyed by page path and label, then position among those.
  const MAX_KEY_LENGTH = 200;
  function fieldKeys(list) {
    const seen = new Map();
    return list.map((f) => {
      let ident;
      if (f.name) ident = 'n:' + f.name;
      else if (f.id && !/\d{3,}|^:r/.test(f.id)) ident = 'i:' + f.id;
      else ident = 'p:' + String(f.path || '').slice(0, 80) + '|' + normalize(f.label).slice(0, 40);
      const k = (String(f.tag || '') + ':' + ident).slice(0, MAX_KEY_LENGTH - 8);
      const n = seen.get(k) || 0;
      seen.set(k, n + 1);
      return k + ':' + n;
    });
  }

  function toHiragana(s) {
    return String(s).replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  }
  function toKatakana(s) {
    return String(s).replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  }
  const FULL_KANA = 'ァアィイゥウェエォオカキクケコサシスセソタチッツテトナニヌネノハヒフヘホマミムメモャヤュユョヨラリルレロワヲンー・';
  const HALF_KANA = 'ｧｱｨｲｩｳｪｴｫｵｶｷｸｹｺｻｼｽｾｿﾀﾁｯﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓｬﾔｭﾕｮﾖﾗﾘﾙﾚﾛﾜｦﾝｰ･';
  function toHalfKana(s) {
    return toKatakana(s).normalize('NFD').replace(/[\s\S]/g, (c) => {
      if (c === '゙') return 'ﾞ';
      if (c === '゚') return 'ﾟ';
      if (c === '　') return ' ';
      const k = FULL_KANA.indexOf(c);
      return k >= 0 ? HALF_KANA[k] : c;
    }).normalize('NFC');
  }

  // hints: { type, placeholder, maxLength, text } where text is the field's label/row words.
  // Explicit words (カタカナ / ひらがな / 半角) win over the heading word: "ふりがな（カタカナ）" is katakana.
  function kanaStyle(hints) {
    const ph = String(hints.placeholder || '');
    const t = normalize(hints.text);
    const phBody = ph.replace(/例|姓|名/g, '');
    if (/[ｦ-ﾝ]/.test(ph)) return 'half';
    if (/[ぁ-ゖ]/.test(phBody) && !/[一-龥]/.test(phBody)) return 'hira';
    if (/[ァ-ヶ]/.test(phBody) && !/[一-龥]/.test(phBody)) return 'kata';
    if (/全角.{0,4}(カナ|カタカナ)/.test(t)) return 'kata';
    if (/半角/.test(t) && /カナ|カタカナ/.test(t) && !/半角.{0,10}(不可|禁止|ng|使え|利用でき|入力でき|お控え|避け|以外|なし|無し)/.test(t)) return 'half';
    if (/カタカナ|(^| )カナ( |$)/.test(t)) return 'kata';
    if (/ひらがな/.test(t)) return 'hira';
    if (/ふりがな|よみがな|(^| )かな( |$)/.test(t)) return 'hira';
    return 'kata';
  }
  function kana(s, hints) {
    const style = kanaStyle(hints);
    if (style === 'hira') return toHiragana(s);
    if (style === 'half') return toHalfKana(s);
    return toKatakana(s);
  }

  // Whether a single box wants hyphens. Explicit words win over the placeholder's shape,
  // except type="number" inputs cannot hold hyphens in the browser.
  function wantsHyphen(hints) {
    if (hints && hints.type === 'number') return false;
    const raw = String(hints.text || '') + ' ' + String(hints.placeholder || '');
    if (/ハイフン.{0,8}(なし|無し|不要|除|抜|入れず|入れない|いらない|含めない|入力しない|入力せず|つけず|付けず|省いて)|ハイフン無|[-－ー][)）」』]?(なし|無し|不要|含めない|入れない|入れず)/.test(raw)) return false;
    if (/ハイフン.{0,6}(あり|有り|付|含|入れて)/.test(raw)) return true;
    if (/\d-\d/.test(String(hints.placeholder || '').normalize('NFKC'))) return true;
    return false;
  }

  const digits = (s) => String(s || '').normalize('NFKC').replace(/\D/g, '');

  function splitTel(tel) {
    const s = String(tel || '').normalize('NFKC');
    if (/\d-\d/.test(s)) return s.split(/-+/).map(digits);
    const d = digits(s);
    if (d.length === 11) return [d.slice(0, 3), d.slice(3, 7), d.slice(7)];
    if (d.length === 10 && /^0[36]/.test(d)) return [d.slice(0, 2), d.slice(2, 6), d.slice(6)];
    if (d.length === 10) return [d.slice(0, 3), d.slice(3, 6), d.slice(6)];
    return [d];
  }

  function parseDate(s) {
    const m = String(s || '').normalize('NFKC').match(/^(\d{4})\D+(\d{1,2})(?:\D+(\d{1,2}))?/);
    if (!m) return null;
    return { y: m[1], m: String(Number(m[2])), d: m[3] ? String(Number(m[3])) : '' };
  }
  const pad2 = (n) => String(n).padStart(2, '0');

  function wantsPad(hints) {
    const ph = String(hints.placeholder || '').normalize('NFKC');
    return /^0\d$|^mm$|^dd$/i.test(ph.trim()) || Number(hints.maxLength) === 2;
  }

  function formatDate(p, hints, withDay) {
    if (!p) return null;
    const mm = pad2(p.m), dd = pad2(p.d);
    if (hints.type === 'date') return withDay ? p.y + '-' + mm + '-' + dd : null;
    if (hints.type === 'month') return p.y + '-' + mm;
    // The placeholder often carries a prefix ("例）20000101", "西暦8桁（例：…）"), so look inside it.
    const ph = String(hints.placeholder || '').normalize('NFKC').toLowerCase();
    const text = String(hints.text || '').normalize('NFKC');
    if (/\d年|y+年/.test(ph)) return withDay ? p.y + '年' + p.m + '月' + p.d + '日' : p.y + '年' + p.m + '月';
    const packed = withDay ? /(^|\D)\d{8}(\D|$)|yyyymmdd|8桁/ : /(^|\D)\d{6}(\D|$)|yyyymm|6桁/;
    if (packed.test(ph) || packed.test(text) || hints.type === 'number') return p.y + mm + (withDay ? dd : '');
    if (/\d{4}-\d|yyyy-/.test(ph)) return p.y + '-' + mm + (withDay ? '-' + dd : '');
    return p.y + '/' + mm + (withDay ? '/' + dd : '');
  }

  const join = (parts, sep) => parts.filter((x) => x).join(sep);

  function nameSep(h, def) {
    const raw = String(h.text || '') + ' ' + String(h.placeholder || '');
    if (/(スペース|空白).{0,5}(なし|無し|不要|除|抜|入れず|入れない)|詰めて/.test(raw)) return '';
    if (/半角(スペース|空白)/.test(raw)) return ' ';
    if (/全角(スペース|空白)/.test(raw)) return '　';
    return def;
  }
  function romaCase(s, h) {
    const ph = String(h.placeholder || '').trim();
    const raw = String(h.text || '');
    if (/^[A-Z][A-Z\s]*$/.test(ph) || /すべて大文字|全て大文字|英大文字|大文字で/.test(raw)) return s.toUpperCase();
    if ((/^[a-z][a-z\s]*$/.test(ph) && !/example/.test(ph)) || /すべて小文字|全て小文字|英小文字|小文字で/.test(raw)) return s.toLowerCase();
    return s;
  }

  // The value to put into a field for the given slot, or null when the profile has nothing.
  function valueFor(slot, profile, hints) {
    const p = profile || {};
    const h = hints || {};
    const v = (k) => String(p[k] || '').trim();
    let out;
    switch (slot) {
      case 'fullName': out = join([v('lastName'), v('firstName')], nameSep(h, '　')); break;
      case 'lastName': case 'firstName': out = v(slot); break;
      case 'fullNameKana': out = kana(join([v('lastNameKana'), v('firstNameKana')], nameSep(h, '　')), h); break;
      case 'lastNameKana': case 'firstNameKana': out = kana(v(slot), h); break;
      case 'fullNameRoma': out = romaCase(join([v('lastNameRoma'), v('firstNameRoma')], nameSep(h, ' ')), h); break;
      case 'lastNameRoma': case 'firstNameRoma': out = romaCase(v(slot), h); break;
      case 'birth': out = formatDate(parseDate(v('birth')), h, true); break;
      case 'age': {
        const d = parseDate(v('birth'));
        if (!d || !d.d) return null;
        const ref = h.today ? parseDate(h.today) : (() => { const n = new Date(); return { y: String(n.getFullYear()), m: String(n.getMonth() + 1), d: String(n.getDate()) }; })();
        if (!ref) return null;
        let a = Number(ref.y) - Number(d.y);
        if (Number(ref.m) < Number(d.m) || (Number(ref.m) === Number(d.m) && Number(ref.d) < Number(d.d))) a--;
        out = a >= 0 && a < 130 ? String(a) : '';
        break;
      }
      case 'birthYear': case 'birthMonth': case 'birthDay': case 'enrollYear': case 'enrollMonth': case 'gradYear': case 'gradMonth': {
        const src = slot.startsWith('birth') ? 'birth' : slot.startsWith('enroll') ? 'enroll' : 'grad';
        const d = parseDate(v(src));
        if (!d) return null;
        const n = /Year$/.test(slot) ? d.y : /Month$/.test(slot) ? d.m : d.d;
        out = /Year$/.test(slot) || !wantsPad(h) ? n : pad2(n);
        break;
      }
      case 'enroll': out = formatDate(parseDate(v('enroll')), h, false); break;
      case 'grad': out = formatDate(parseDate(v('grad')), h, false); break;
      case 'email': case 'emailConfirm': out = v('email'); break;
      case 'postal': case 'homePostal': {
        const d = digits(v(slot));
        out = d.length === 7 && wantsHyphen(h) ? d.slice(0, 3) + '-' + d.slice(3) : d;
        break;
      }
      case 'postal1': case 'postal2': case 'homePostal1': case 'homePostal2': {
        const d = digits(v(slot.slice(0, -1)));
        out = slot.endsWith('1') ? d.slice(0, 3) : d.slice(3);
        break;
      }
      case 'telMobile': case 'telHome': case 'homeTel': {
        const parts = splitTel(v(slot));
        // "+81-90-…": the country code takes the place of the leading 0.
        if (/\+81/.test(String(h.placeholder || '') + ' ' + String(h.text || '')) && parts[0]) {
          const rest = [parts[0].replace(/^0/, '')].concat(parts.slice(1));
          out = '+81' + (wantsHyphen(h) ? '-' + rest.join('-') : rest.join(''));
        } else {
          out = wantsHyphen(h) ? parts.join('-') : parts.join('');
        }
        break;
      }
      case 'cityStreet': out = v('city') + v('street'); break;
      case 'prefCityStreet': out = v('pref') + v('city') + v('street'); break;
      case 'homePrefCityStreet': out = v('homePref') + v('homeCity') + v('homeStreet'); break;
      case 'homeCityStreet': out = v('homeCity') + v('homeStreet'); break;
      case 'cityRest': out = join([v('city') + v('street'), v('building')], ' '); break;
      case 'homeCityRest': out = join([v('homeCity') + v('homeStreet'), v('homeBuilding')], ' '); break;
      case 'streetBuilding': out = join([v('street'), v('building')], ' '); break;
      case 'homeStreetBuilding': out = join([v('homeStreet'), v('homeBuilding')], ' '); break;
      case 'address': out = join([v('pref') + v('city') + v('street'), v('building')], ' '); break;
      case 'homeAddress': out = join([v('homePref') + v('homeCity') + v('homeStreet'), v('homeBuilding')], ' '); break;
      case 'addressKana': out = kana(v('addressKana'), h); break;
      case 'facultyDepartment': out = join([v('faculty'), v('department')], ' '); break;
      case 'universityKana': out = kana(v('universityKana'), h); break;
      case 'universityInitial': {
        if (v('schoolFounder') === '日本国外') { out = ''; break; }
        const uk = v('universityKana').trim();
        if (!uk) { out = ''; break; }
        const k = kana(uk.normalize('NFKC'), h).replace(/\s+/g, '');
        out = /^[ｦ-ﾝ][ﾞﾟ]/.test(k) ? k.slice(0, 2) : k.slice(0, 1);
        break;
      }
      case 'schoolType': {
        out = v('schoolType');
        if (!out) {
          const g = v('grade'), u = v('university');
          if (/^修士/.test(g)) out = '大学院（修士）';
          else if (/^博士/.test(g)) out = '大学院（博士）';
          else if (/^高専/.test(g)) out = '高等専門学校';
          else if (/^学部/.test(g)) out = '大学';
          else if (/大学院/.test(u)) out = '大学院（修士）';
          else if (/短期大学|短大/.test(u)) out = '短期大学';
          else if (/高等専門|高専/.test(u)) out = '高等専門学校';
          else if (/専門/.test(u)) out = '専門学校';
          else if (/大学/.test(u)) out = '大学';
        }
        break;
      }
      default: {
        const tel = slot.match(/^(telMobile|telHome|homeTel)([123])$/);
        if (tel) { out = splitTel(v(tel[1]))[Number(tel[2]) - 1] || ''; break; }
        out = PROFILE_KEYS.includes(slot) ? v(slot) : '';
      }
    }
    if (out && ADDRESS_TEXT.test(slot) && /全角(?!カナ|カタカナ)/.test(String(h.text || ''))) out = toFullWidth(out);
    return out ? String(out) : null;
  }

  // Address boxes that may ask for full-width letters and digits ("全角で入力").
  const ADDRESS_TEXT = /^(home)?(city|street|building|cityStreet|cityRest|streetBuilding|prefCityStreet|address)$/i;
  const toFullWidth = (s) => String(s).replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xFEE0)).replace(/ /g, '　');

  // A value that does not fit maxlength is not cut short (decision C), except that a postal
  // code or phone number may drop its hyphens to fit. Returns the value to put in, or null.
  function fitLength(slot, value, maxLength) {
    if (!(maxLength > 0) || value.length <= maxLength) return value;
    const bare = value.replace(/-/g, '');
    return /^(postal|homePostal|telMobile|telHome|homeTel)$/.test(slot) && bare.length <= maxLength ? bare : null;
  }

  // Western years named in an option: "2003", "平成15年", "H15", "昭和64年／平成元年", "28卒" (2028).
  const ERAS = { 明治: 1867, 大正: 1911, 昭和: 1925, 平成: 1988, 令和: 2018, m: 1867, t: 1911, s: 1925, h: 1988, r: 2018 };
  function yearsIn(text) {
    const t = String(text || '').normalize('NFKC');
    const out = (t.match(/1[89]\d\d|20\d\d/g) || []).map(Number);
    for (const m of t.matchAll(/(明治|大正|昭和|平成|令和|(?<![a-z])[mtshr])\s*(元|\d{1,2})(?!\d)/gi)) {
      out.push(ERAS[m[1].toLowerCase()] + (m[2] === '元' ? 1 : Number(m[2])));
    }
    for (const m of t.matchAll(/(?<!\d)([23]\d)\s*卒/g)) out.push(2000 + Number(m[1]));
    return out;
  }

  // Index of the option to choose in a select (or radio group) for this slot, or -1.
  // options: [{ value, text }]
  function matchOption(options, slot, value) {
    if (value == null || value === '') return -1;
    const want = normalize(value);
    const list = options.map((o) => ({ v: normalize(o.value), t: normalize(o.text) }));
    let i = list.findIndex((o) => o.t === want || o.v === want);
    if (i >= 0) return i;
    if (slot === 'grad' || slot === 'enroll') {
      const p = parseDate(value);
      if (p) {
        const y = Number(p.y), m = Number(p.m);
        i = options.findIndex((o) => {
          const raw = String(o.text || '') + ' ' + String(o.value || '');
          if (!yearsIn(raw).includes(y)) return false;
          const rest = raw.normalize('NFKC').replace(new RegExp(p.y, 'g'), ' ').replace(/[23]\d\s*卒/g, ' ');
          const ms = rest.match(/\d{1,2}/g) || [];
          return ms.some((x) => Number(x) === m);
        });
        if (i >= 0) return i;
        // Year-only graduation options: "28卒", "2028年卒", "2028年度".
        i = options.findIndex((o) => {
          const raw = String(o.text || '') + ' ' + String(o.value || '');
          if (!yearsIn(raw).includes(y)) return false;
          const rest = raw.normalize('NFKC').replace(new RegExp(p.y, 'g'), ' ').replace(/[23]\d\s*卒/g, ' ');
          return !(rest.match(/\d{1,2}\s*月/));
        });
        if (i >= 0) return i;
      }
    }
    if (/Year$/.test(slot)) {
      const y = Number(digits(value));
      i = options.findIndex((o) => yearsIn(o.text).includes(y) || yearsIn(o.value).includes(y));
      if (i >= 0) return i;
    }
    if (/Year$|Month$|Day$/.test(slot)) {
      const n = Number(digits(value));
      i = list.findIndex((o) => (digits(o.t) !== '' && Number(digits(o.t)) === n) || (digits(o.v) !== '' && Number(digits(o.v)) === n && o.t !== ''));
      return i;
    }
    if (slot === 'gender') {
      const kind = /^男|^male/.test(want) ? /^男|^male|^m$/
        : /^女|^female/.test(want) ? /^女|^female|^f$/
        : /回答しない|無回答/.test(want) ? /回答しない|無回答|答えない|選択しない|prefer not/
        : /^その他|^other/.test(want) ? /^その他|^other/
        : null;
      if (kind) return list.findIndex((o) => kind.test(o.t) || kind.test(o.v));
    }
    if (slot === 'bunri') {
      const kind = /^文/.test(want) ? /^文(系|科|理系なし)?$|^文系|^文科/ : /^理/.test(want) ? /^理(系|科)?$|^理系|^理科/ : null;
      if (kind) return list.findIndex((o) => kind.test(o.t) || kind.test(o.v));
    }
    if (slot === 'schoolType') {
      if (want === '大学') return list.findIndex((o) => /(^|4年制|四年制)大学(?!院)|^学部|学士/.test(o.t));
      if (/修士/.test(want)) return list.findIndex((o) => /修士|博士前期|大学院/.test(o.t));
      if (/博士/.test(want)) return list.findIndex((o) => /博士(後期)?|大学院/.test(o.t));
      if (/高等専門/.test(want)) return list.findIndex((o) => /高等専門|高専/.test(o.t));
      if (/短期大学/.test(want)) return list.findIndex((o) => /短期大学|短大/.test(o.t));
      if (/専門/.test(want)) return list.findIndex((o) => /専門(学校)?|専修/.test(o.t) && !/高等専門/.test(o.t));
    }
    if (slot === 'schoolFounder') {
      if (want === '国立') return list.findIndex((o) => /^国立|国公立/.test(o.t));
      if (want === '公立') return list.findIndex((o) => /^公立|国公立/.test(o.t));
      if (want === '私立') return list.findIndex((o) => /^私立/.test(o.t));
      if (/日本国外|海外|外国/.test(want)) return list.findIndex((o) => /日本国外|海外|外国/.test(o.t));
    }
    if (slot === 'faculty' || slot === 'department') {
      const stem = want.replace(/(学部|研究科|学群|学科|専攻|学類)$/, '');
      if (stem) {
        i = list.findIndex((o) => o.t === stem);
        if (i >= 0) return i;
      }
    }
    if (slot === 'grade') {
      const yr = digits(want);
      if (yr) {
        const deg = /修士/.test(want) ? /修士|博士前期|^m/ : /博士/.test(want) ? /博士(後期)?|^d/ : /高専/.test(want) ? /高専/ : /学部|大学|^b|^[\d]/;
        i = list.findIndex((o) => digits(o.t) === yr && deg.test(o.t));
        if (i >= 0) return i;
      }
    }
    if (/pref$|Pref$/.test(slot) || slot === 'pref') {
      // "13 東京都", "13：東京都": the number in front is a code, not part of the name.
      const stem = (t) => t.replace(/^[\d\s]+/, '').replace(/[都府県]$/, '');
      return list.findIndex((o) => stem(o.t) === stem(want));
    }
    if (want.length >= 2) return list.findIndex((o) => o.t.length >= 2 && (o.t.includes(want) || want.includes(o.t)));
    return -1;
  }

  // Stored data may be from an older version or edited by hand; keep only known string keys.
  function sanitizeProfile(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const k of PROFILE_KEYS) {
      if (typeof raw[k] === 'string') out[k] = raw[k].slice(0, MAX_VALUE_LENGTH);
    }
    return out;
  }

  const MAX_SITES = 300;
  const MAX_FIELDS_PER_SITE = 300;
  function sanitizeSites(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    let hosts = 0;
    for (const host of Object.keys(raw)) {
      if (hosts >= MAX_SITES) break;
      const m = raw[host];
      if (!validHost(host) || !m || typeof m !== 'object' || Array.isArray(m)) continue;
      const clean = {};
      let n = 0;
      for (const key of Object.keys(m)) {
        if (n >= MAX_FIELDS_PER_SITE) break;
        if (key.length > MAX_KEY_LENGTH) continue;
        if (m[key] === 'skip' || Object.prototype.hasOwnProperty.call(SLOTS, m[key])) { clean[key] = m[key]; n++; }
      }
      out[host] = clean;
      hosts++;
    }
    return out;
  }

  // A hostname as location.hostname gives it. Object property names such as "constructor"
  // are refused so a stored host can never reach Object.prototype.
  function validHost(host) {
    return typeof host === 'string' && host.length <= 253 && /^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/i.test(host) &&
      !Object.prototype.hasOwnProperty.call(Object.prototype, host);
  }

  function sanitizeSettings(raw) {
    return { confirmClick: !!(raw && typeof raw === 'object' && raw.confirmClick === true) };
  }

  const api = {
    PREFS, PROFILE_FIELDS, PROFILE_KEYS, PARTS, SLOTS, MAX_SITES, MAX_FIELDS_PER_SITE, MAX_KEY_LENGTH,
    normalize, classify, assignSlots, runIds, refineAddress, needsClick, fieldKeys, validHost, valueFor, matchOption,
    toHiragana, toKatakana, toHalfKana, kanaStyle, wantsHyphen, splitTel,
    sanitizeProfile, sanitizeSites, sanitizeSettings, fitLength, refineNames, refineConfirm, yearsIn,
  };
  root.AutofillCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
