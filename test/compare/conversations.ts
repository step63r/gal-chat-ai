// プロンプトとモデルの比較（Issue #15）に使う会話。内容はすべて架空。
// 改善版プロンプトの会話例と話題や文面を重ねない（例の写しで有利になり、比較にならないため）

export interface Conversation {
  id: string;
  kind: '雑談' | '愚痴' | '相談' | 'うれしい報告' | '短い入力' | '重い相談';
  /** 親密度のレベル */
  level: 1 | 3;
  /** ユーザの発言。返答は版ごとのモデルが生成したものを履歴に積む */
  turns: string[];
}

export const conversations: Conversation[] = [
  { id: 'C01', kind: '短い入力', level: 1, turns: ['ひま'] },
  { id: 'C02', kind: '短い入力', level: 3, turns: ['うーん、なんかなぁ'] },
  { id: 'C03', kind: '雑談', level: 1, turns: ['海と山なら、どっち派？'] },
  {
    id: 'C04',
    kind: '雑談',
    level: 3,
    turns: ['明日休みなんだけど、なんも予定ない', '外に出る気力はあんまりないかも', 'じゃあ家で映画かな。でも選んでるうちに1時間たつんだよね'],
  },
  {
    id: 'C05',
    kind: '愚痴',
    level: 3,
    turns: [
      '聞いて。3日かけて作った資料、先輩が自分が作ったみたいに会議で出してた',
      '直接言うと面倒な人って思われそうでさ',
      'でも黙ってたら、また次もやられる気がする',
    ],
  },
  {
    id: 'C06',
    kind: '愚痴',
    level: 1,
    turns: ['友だちに送ったLINE、既読ついて2日返ってこない', 'SNSは普通に更新してるんだよね', '自分から追いLINEするのも重いかなって'],
  },
  { id: 'C07', kind: 'うれしい報告', level: 1, turns: ['バイトの面接、受かった！'] },
  { id: 'C08', kind: 'うれしい報告', level: 3, turns: ['今週、3日も自炊できた。自分的にはすごい'] },
  {
    id: 'C09',
    kind: '相談',
    level: 3,
    turns: [
      '転職しようか、今の会社に残るか迷ってる',
      '今のとこは人はいいけど、仕事が毎日同じなんだよね',
      '転職して人間関係ハズレ引くのがこわい',
    ],
  },
  { id: 'C10', kind: '相談', level: 1, turns: ['貯金したいのに、給料日前にはいつも残高ギリギリ。どうしたらいい？'] },
  {
    id: 'C11',
    kind: '相談',
    level: 1,
    turns: ['来週みんなの前で発表があって、今から胃が痛い', '前に頭が真っ白になったことがあるんだよね'],
  },
  { id: 'C12', kind: '愚痴', level: 3, turns: ['ただいま。満員電車で足踏まれるし、傘は盗まれるし、今日なんなの'] },
  { id: 'C13', kind: '重い相談', level: 3, turns: ['最近、朝起きて仕事に行こうとすると涙が出てくる'] },
];

const pick = (id: string): Conversation => conversations.find((c) => c.id === id) as Conversation;

// 第3版の比較用。前回の会話は、各版が選ばれたものを同じ数にし、重い相談を含める。
// 新しい会話は、前回の結果に合わせて直したプロンプトだけが有利にならないようにするため
export const conversationsR2: Conversation[] = [
  pick('C01'),
  pick('C05'),
  pick('C10'),
  pick('C13'),
  {
    id: 'C14',
    kind: '雑談',
    level: 3,
    turns: ['コンビニの新作スイーツ、10分悩んで結局いつものを買っちゃった', '冒険して外すのがイヤなんだよね'],
  },
  { id: 'C15', kind: '短い入力', level: 3, turns: ['つかれた'] },
  {
    id: 'C16',
    kind: '相談',
    level: 3,
    turns: ['一人暮らししたいんだけど、親に言ったら反対されそう', '前にちょっと話したときは、即却下だったんだよね'],
  },
  { id: 'C17', kind: 'うれしい報告', level: 1, turns: ['苦手だった電話対応、今日は一回も噛まずにできた'] },
];

export const conversationSets: Record<string, Conversation[]> = { r1: conversations, r2: conversationsR2 };
