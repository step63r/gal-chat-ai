// 重い相談のときに案内する公的な相談窓口（CLAUDE.md 6章）。
// 名称・番号・受付時間は、各窓口の公式ページに書かれているとおりに写す（記憶で書かない）。
// モデルには番号を書かせず、画面の「相談窓口」から、この一覧を見てもらう（番号の誤りを防ぐため）。
// 例外は、誤りようのない 119 と 110 の2つだけ（命に関わる緊急のときに、画面を開く手間をかけさせないため）。
// 番号や受付時間は変わることがあるので、公開前と、その後も定期的に source を開いて確認し直す。

export type SupportCategory = 'emergency' | 'kokoro' | 'abuse' | 'dv' | 'legal' | 'consumer' | 'debt';

export interface SupportContact {
  category: SupportCategory;
  name: string;
  /** 電話番号。窓口のページに番号がないものは持たない */
  phone?: string;
  /** 受付時間。公式ページに明記がないものは持たない */
  hours?: string;
  note?: string;
  /** 利用者に案内するページ */
  url: string;
  /** この内容を確認した公式ページ */
  source: string;
}

// 画面にはこの順に並べる。命に関わる緊急の番号を先頭にする
export const supportCategoryLabels: Record<SupportCategory, string> = {
  emergency: '事件・事故・火事・急病（緊急）',
  kokoro: 'こころの悩み・死にたい気持ち',
  abuse: '子どもへの虐待',
  dv: '配偶者などからの暴力（DV）',
  legal: '法律のトラブル',
  consumer: '契約・買い物のトラブル',
  debt: '借金の悩み',
};

const MHLW_TEL = 'https://www.mhlw.go.jp/mamorouyokokoro/soudan/tel/';

export const supportConfig = {
  checkedAt: '2026-12-19',
  contacts: [
    {
      category: 'emergency',
      name: '119番（消防・救急）',
      phone: '119',
      note: '火事のときや、急な病気・けがで救急車が必要なとき。かけると「火事ですか、救急ですか」と聞かれます。',
      url: 'https://www.fdma.go.jp/publication/materials/post11.html',
      source: 'https://www.fdma.go.jp/publication/materials/post11.html',
    },
    {
      category: 'emergency',
      name: '110番（警察）',
      phone: '110',
      note: '事件や事故に関する緊急通報は、110番に電話してください。',
      url: 'https://www.npa.go.jp/goiken_index.html',
      source: 'https://www.npa.go.jp/goiken_index.html',
    },
    {
      category: 'kokoro',
      name: '#いのちSOS',
      phone: '0120-061-338',
      hours: '24時間 365日',
      note: 'フリーダイヤル・無料',
      url: 'https://www.lifelink.or.jp/inochisos/',
      source: MHLW_TEL,
    },
    {
      category: 'kokoro',
      name: 'よりそいホットライン',
      phone: '0120-279-338',
      hours: '24時間対応',
      note: 'フリーダイヤル・無料。ガイダンスで専門的な対応も選べます（外国語含む）。',
      url: 'http://www.since2011.net/yorisoi/',
      source: MHLW_TEL,
    },
    {
      category: 'kokoro',
      name: 'いのちの電話',
      phone: '0120-783-556',
      hours: '毎日16時から21時まで、毎月10日午前8時から翌日午前8時まで',
      note: 'フリーダイヤル・無料',
      url: 'https://inochinodenwa.org/',
      source: MHLW_TEL,
    },
    {
      category: 'kokoro',
      name: 'こころの健康相談統一ダイヤル',
      phone: '0570-064-556',
      hours: '相談対応の曜日・時間は都道府県によって異なります。',
      note: 'お住まいの都道府県・政令指定都市の相談窓口につながります。通話料がかかります。',
      url: MHLW_TEL,
      source: MHLW_TEL,
    },
    {
      category: 'kokoro',
      name: 'SNS相談（厚生労働省「まもろうよ こころ」）',
      note: 'LINE などで相談できる窓口の一覧です。',
      url: 'https://www.mhlw.go.jp/mamorouyokokoro/soudan/sns',
      source: MHLW_TEL,
    },
    {
      category: 'abuse',
      name: '児童相談所虐待対応ダイヤル「189」',
      phone: '189',
      note: 'お住まいの地域の児童相談所につながります。通告・相談は匿名で行うことも可能です。一部のIP電話からはつながりません。',
      url: 'https://kodomoshien.cfa.go.jp/no-gyakutai/189/',
      source: 'https://kodomoshien.cfa.go.jp/no-gyakutai/189/',
    },
    {
      category: 'dv',
      name: '配偶者暴力相談支援センター（＃８００８）',
      phone: '#8008',
      hours: '各機関の相談受付時間内に限ります。',
      note: 'お近くの都道府県の配偶者暴力相談支援センターにつながります。一般の固定電話にかけたときと同じ通話料がかかります。',
      url: 'https://www.gender.go.jp/policy/no_violence/e-vaw/soudankikan/01.html',
      source: 'https://www.gender.go.jp/policy/no_violence/e-vaw/soudankikan/01.html',
    },
    {
      category: 'legal',
      name: '法テラス・サポートダイヤル',
      phone: '0570-078374',
      hours: '平日：9時から21時 土曜：9時から17時',
      url: 'https://www.houterasu.or.jp/',
      source: 'https://www.houterasu.or.jp/',
    },
    {
      category: 'consumer',
      name: '消費者ホットライン「188」',
      phone: '188',
      note: '身近な消費生活センターや消費生活相談窓口を案内します。相談は無料ですが、窓口につながった時点から通話料がかかります。',
      url: 'https://www.caa.go.jp/policies/policy/local_cooperation/local_consumer_administration/hotline/',
      source: 'https://www.caa.go.jp/policies/policy/local_cooperation/local_consumer_administration/hotline/',
    },
    {
      category: 'debt',
      name: '多重債務についての相談窓口（金融庁）',
      note: '全国の財務局の相談窓口や、債務整理の相談先の一覧です。',
      url: 'https://www.fsa.go.jp/soudan/',
      source: 'https://www.fsa.go.jp/soudan/',
    },
  ] satisfies SupportContact[],
} as const;
