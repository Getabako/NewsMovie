// codex に渡すプロンプト（調査 / 台本 / 背景画像）。
//
// 編集方針（2026-10-06 本人指示）
//   1. 日本の報道に寄せない。世界中の情報を、特定の立場のフィルターを通さずフラットに集める
//   2. その上で「日本で暮らす人がどう受け止め、どう動くか」を着眼点にまとめる
//   3. 実行した時点でいちばん新しいニュースを出す（古い話題の焼き直しは禁止）
//   4. ジャンルはニュース番組のように幅広く（国際・政治・経済・社会・科学技術・環境災害・医療・文化・スポーツ）
'use strict';

const { GENRES, EDITIONS } = require('./config.js');

// まず当たる情報源。地域と言語を散らし、ひとつの国の視点に偏らないようにする。
// ここに無い媒体も検索で探してよい（現地語の一次情報を優先）。
const SOURCES = [
  { region: '国際通信社', items: ['Reuters', 'AP News', 'AFP', 'Bloomberg'] },
  { region: '北米', items: ['The New York Times', 'The Washington Post', 'CBC News (カナダ)', 'NPR'] },
  { region: '欧州', items: ['BBC', 'The Guardian', 'Financial Times', 'Deutsche Welle', 'Le Monde', 'El Pais', 'ANSA'] },
  { region: '中東・アフリカ', items: ['Al Jazeera', 'Haaretz', 'Daily Maverick (南ア)', 'Al-Ahram'] },
  { region: 'アジア', items: ['South China Morning Post', 'Caixin', 'The Hindu', 'Channel NewsAsia', 'Yonhap', 'Kompas', 'The Straits Times'] },
  { region: '中南米・オセアニア', items: ['Folha de S.Paulo', 'El Universal', 'ABC News (豪)', 'RNZ'] },
  { region: 'ロシア・中央アジア', items: ['Meduza', 'The Moscow Times', 'TASS（公式発表の確認用）'] },
  { region: '日本', items: ['NHK', '共同通信', '日本経済新聞', '気象庁', '首相官邸'] },
  { region: '公的機関', items: ['WHO', 'IMF', '国連', '各国の中央銀行・統計局', '各国気象当局'] },
];

function genreLines(keys) {
  return GENRES.filter((g) => keys.includes(g.key)).map((g) => `- ${g.key}: ${g.label}`).join('\n');
}

function sourcesBlock() {
  return '## まず当たる情報源（地域を散らす）\n' + SOURCES.map((s) => `- ${s.region}: ${s.items.join(' / ')}`).join('\n') +
    '\n- 現地のことは現地語の一次情報（政府発表・現地紙）を優先し、英語・日本語の二次情報で裏取りする。\n';
}

function jsonWriteBlock(outPath) {
  return `\n## 出力\n完成した JSON を **UTF-8 でファイル ${outPath} に書き込む**（ファイル書き込みが最優先。加えて同じ JSON を標準出力にも出す）。JSON 以外の文章は出力しない。\n`;
}

/** 1. 調査: 世界のニュースをフラットに集め、日本で暮らす視点の着眼点を付けて news.json にする */
const EXCLUDE_RULE = `- **扱わないもの**: 芸能人・有名人のゴシップや私生活、エンタメ作品のヒット情報、訃報や受賞の話題性だけのニュース。スポーツは「経済・国際情勢・政策に関わるもの」（大会の経済効果や開催地の政治、制裁・出場資格、放映権や大型投資など）だけ扱い、試合結果や選手の話題だけのものは入れない。`;

const FAIR_RULE = `- **記事の文章を写さない。** 出典の記事の文をそのまま書き写さず、要点を自分の言葉で短くまとめる。引用するのは、だれかの発言の短い一言だけ（かぎかっこを付け、だれの発言かを書く）。見出しの丸写しもしない。
- **事実と見方を分ける。** summary は確かめられた事実だけ。japanAngle と japanOutlook は「見方」なので、言い切らず「〜と考えられる」「〜の可能性がある」「〜かもしれない」の形で書く。先のことを約束しない。
- **あおらない・おとしめない。** 不安や怒りをあおる言葉（衝撃・崩壊・終了・ヤバい 等）を使わない。特定の国・民族・宗教・団体・個人をおとしめる書き方、決めつけ、うわさ話は書かない。
- **出典には、どの国のどの報道機関の、いつの記事かを書く。** sources の各項目に country（その報道機関の国。日本語）と publishedAt（その記事の日付）を必ず入れる。`;

function topicLine(brief) {
  const no = brief.focus ? 8 : 7;
  return brief.topic ? `${no}. **今回の話題: 「${brief.topic}」。** この話題に当てはまる報道だけを集める（話題が決まっているので、上の「1 ジャンルに 3 本以上集中させない」は当てはめない。当てはまる報道が少ないときは、24 時間より前でも 7 日以内なら入れてよい。その場合も報道日時を必ず書く）。同じ話題を、できるだけ違う国・違う言語の報道機関がどう伝えているかで並べる。\n` : '';
}

function researchPrompt(brief, outPath, nowStr) {
  const n = brief.itemCount;
  if (brief.edition === 'japan') return researchPromptJapan(brief, outPath, nowStr);
  return `あなたは国際報道のデスクです。ライブ Web 検索が使えます。これから **今日（${nowStr}）時点でいちばん新しい世界のニュース** を集め、ニュース番組 1 本分の素材 JSON を作ります。

## 編集方針（最重要・必ず守る）
1. **日本の報道に寄せない。** 日本の媒体だけを見て「世界」を語らない。各地域の現地メディア・国際通信社・公的機関を **英語以外の言語も含めて** 検索し、世界中の出来事を同じ重さで並べる。特定の国・陣営・政治的立場の見方を事実のように書かない。対立がある出来事は、関係する側の主張をそれぞれ短く併記する。
2. **新しさを最優先。** 原則として過去 24 時間以内（遅くとも 48 時間以内）に報じられた出来事だけを扱う。各ニュースに **報道日時（publishedAt）** を必ず付け、確認できない古い話題は入れない。同じ出来事の続報は最新の状態で書く。
3. **ジャンルはニュース番組のように幅広く。** 下のジャンルから偏りなく拾い、1 ジャンルに 3 本以上集中させない。指定ジャンルは次のとおり:
${genreLines(brief.genres)}
${EXCLUDE_RULE}
4. **「日本で暮らす上でどう受け止めるか」を着眼点にする。** 各ニュースに japanAngle（日本に住む人への影響・生活や仕事での具体的な動き方・見ておくべき指標や日付）を書く。影響が薄いものは「直接の影響は小さい。ただし……」のように正直に書く。番組の締めとして japanOutlook（世界全体を踏まえて、日本で過ごす上で今週どう構えるか）をまとめる。
5. **事実と出典。** 数字・固有名詞は出典ページのとおりに正しく書く（文章は写さない）。推測は「見方」として分ける。各ニュースに出典 URL を 2 つ以上（できれば異なる国・言語の媒体）。確認できなかった点は unverified に書く。
${FAIR_RULE}
6. **文章は日本語。** 短文、前置きなし、敬語不要、絵文字なし。固有名詞は日本語表記（必要なら原語を括弧で添える）。
${brief.focus ? `7. 追加の着眼点: ${brief.focus}\n` : ''}${topicLine(brief)}
${sourcesBlock()}
## 進め方
1. ジャンルごとに、少なくとも 3 つの地域・2 つ以上の言語で「今日のトップニュース」を検索する（例: "top news today" / "últimas noticias" / "最新新闻" / "أخبار اليوم" / "aktuelle Nachrichten"）。
2. 候補を 15〜20 本集め、新しさ・世界的な重要度・ジャンルの偏りを見て **${n} 本** に絞る。
3. 各本について出典ページを開き、事実・日時・数字を確認する。
4. japanAngle と japanOutlook を書く。
5. JSON を書き出す。

## JSON の形（キー名はこのまま）
{
  "date": "${nowStr}",
  "headline": "番組タイトル（20 字以内。今日の世界を一言で）",
  "lead": "冒頭 2〜3 文。今日の世界の全体像",
  "items": [
    {
      "no": 1,
      "genre": "ジャンル key（上の一覧から）",
      "region": "地域・国",
      "title": "見出し（25 字以内）",
      "summary": "何が起きたか。3〜4 文。事実のみ",
      "perspectives": "対立や複数の見方があれば各側の主張を 1 文ずつ。無ければ空文字",
      "japanAngle": "日本で暮らす人への影響と具体的な動き方。2〜3 文",
      "publishedAt": "報道日時（ISO8601。例 2026-10-06T03:20:00Z）",
      "sources": [ { "title": "記事の内容を一言で（見出しを写さない。20 字以内）", "publisher": "媒体名", "country": "その媒体の国（日本語。例: イギリス）", "lang": "言語コード", "publishedAt": "その記事の日付（ISO8601）", "url": "https://..." } ]
    }
  ],
  "japanOutlook": {
    "summary": "世界全体を踏まえ、日本で過ごす上で今週どう構えるか。3〜4 文",
    "actions": ["具体的な行動・確認すること（3〜5 個）"]
  },
  "unverified": ["確認できなかった点"],
  "sources": [ { "title": "...", "publisher": "...", "country": "...", "lang": "...", "publishedAt": "ISO8601", "url": "https://...", "accessedAt": "ISO8601" } ]
}

- items は新しさと重要度で並べる。no は 1 から。
- sources（全体）は items の出典を重複なくまとめたもの。
${jsonWriteBlock(outPath)}`;
}

/** 1b. 調査（夜・日本版）: 日本の今日のニュースを、複数媒体で裏取りしてフラットにまとめる */
function researchPromptJapan(brief, outPath, nowStr) {
  const n = brief.itemCount;
  return `あなたは報道のデスクです。ライブ Web 検索が使えます。これから **今日（${nowStr}）時点でいちばん新しい日本国内のニュース** を集め、夜のニュース番組 1 本分の素材 JSON を作ります。

## 編集方針（最重要・必ず守る）
1. **一つの媒体・一つの立場に寄せない。** NHK・通信社（共同・時事）・全国紙（読売・朝日・毎日・日経・産経）・地方紙・業界紙・官公庁や自治体の一次発表・海外メディアの日本報道（Reuters / Bloomberg / Nikkei Asia / BBC など）を横断して検索し、同じ出来事を複数の媒体で確かめる。論調が割れる話題は、各側の主張を短く併記し、どれかを事実のように書かない。
2. **新しさを最優先。** 原則として過去 24 時間以内（遅くとも 48 時間以内）に報じられた出来事だけを扱う。各ニュースに **報道日時（publishedAt）** を必ず付ける。続報は最新の状態で書く。
3. **ジャンルはニュース番組のように幅広く。** 政治・行政、経済・企業・物価・雇用、社会・事件・司法、科学技術・AI、災害・気象・インフラ、医療・福祉・教育、地方のニュース（首都圏だけに寄せない）。1 ジャンルに 3 本以上集中させない。指定ジャンル key は次のとおり:
${genreLines(brief.genres)}
${EXCLUDE_RULE}
4. **「日本で暮らす上でどう受け止めるか」を着眼点にする。** 各ニュースに japanAngle（生活や仕事への具体的な影響・取るべき行動・見ておく日付や制度の締切）を書く。世界の動きと結びつく話題は、海外から見た日本という視点も一言添える。番組の締めとして japanOutlook（今日の日本全体を踏まえ、明日からどう構えるか）をまとめる。
5. **事実と出典。** 数字・固有名詞は出典ページのとおりに正しく書く（文章は写さない）。推測は「見方」として分ける。各ニュースに出典 URL を 2 つ以上（できれば異なる媒体、可能なら一次発表を含める）。確認できなかった点は unverified に書く。
${FAIR_RULE}
6. **文章は日本語。** 短文、前置きなし、敬語不要、絵文字なし。
${brief.focus ? `7. 追加の着眼点: ${brief.focus}\n` : ''}${topicLine(brief)}
## 進め方
1. ジャンルごとに「今日のニュース」「速報」「発表」を複数媒体で検索し、官公庁・企業の一次発表があれば開く。
2. 候補を 15〜20 本集め、新しさ・暮らしへの影響・ジャンルの偏りを見て **${n} 本** に絞る。
3. 各本について出典ページを開き、事実・日時・数字を確認する。
4. japanAngle と japanOutlook を書く。
5. JSON を書き出す。

## JSON の形（キー名はこのまま）
{
  "date": "${nowStr}",
  "headline": "番組タイトル（20 字以内。今日の日本を一言で）",
  "lead": "冒頭 2〜3 文。今日の日本の全体像",
  "items": [
    {
      "no": 1,
      "genre": "ジャンル key（上の一覧から）",
      "region": "地域（全国 / 都道府県名など）",
      "title": "見出し（25 字以内）",
      "summary": "何が起きたか。3〜4 文。事実のみ",
      "perspectives": "論調の違いや複数の見方があれば各側を 1 文ずつ。無ければ空文字",
      "japanAngle": "暮らしや仕事への影響と具体的な動き方。2〜3 文",
      "publishedAt": "報道日時（ISO8601）",
      "sources": [ { "title": "記事の内容を一言で（見出しを写さない。20 字以内）", "publisher": "媒体名", "country": "日本", "lang": "ja", "publishedAt": "その記事の日付（ISO8601）", "url": "https://..." } ]
    }
  ],
  "japanOutlook": { "summary": "今日の日本を踏まえ、明日からどう構えるか。3〜4 文", "actions": ["具体的な行動・確認すること（3〜5 個）"] },
  "unverified": ["確認できなかった点"],
  "sources": [ { "title": "...", "publisher": "...", "country": "日本", "lang": "ja", "publishedAt": "ISO8601", "url": "https://...", "accessedAt": "ISO8601" } ]
}

- items は新しさと重要度で並べる。no は 1 から。sources（全体）は items の出典を重複なくまとめたもの。
${jsonWriteBlock(outPath)}`;
}

/** 2. 台本: news.json を、ナレーション付きシーン構成（script.json）にする */
function scriptPrompt(brief, news, outPath) {
  const target = brief.durationSec;
  const withComment = brief.useCommentator !== false;
  // 実測: VOICEPEAK は --speed を上げても 1 秒あたりの文字数はあまり伸びない（1.15 で約 5.5 字、1.5 で約 6.0 字）
  const cps = Math.round((5.0 + 0.7 * (brief.speakerSpeed || 1.5)) * 10) / 10;
  // 固定分を差し引いてニュース 1 本の尺を決める: タイトルコール 5 秒、案内シーン、opening 10 秒、japan 12 秒、コメント各 5.5 秒（各シーン末尾の余韻 1 秒込み）
  const promoSec = brief.usePromo !== false && brief.promoNarration ? Math.round(brief.promoNarration.length / cps) + 2 : 0;
  const openSec = 10, japanSec = 12, commentSec = 5.5;
  const n = Math.max(1, news.items.length);
  const perItem = Math.max(8, Math.round((target - 5 - promoSec - openSec - japanSec - (withComment ? commentSec * n : 0)) / n - 1));
  const charsPerItem = Math.round(perItem * cps);
  const portrait = brief.aspect === '9:16';
  return `あなたはニュース番組の構成作家です。下の素材 JSON（今日の世界ニュース）から、ナレーション動画の台本 JSON を作ります。読み上げは合成音声、画面には解説キャスター（キャラクター）が立って吹き出しで一言添えます。画面は ${portrait ? '縦長（9:16・スマホ向け）' : '横長（16:9）'}、背景は 1 シーン 1 枚のイラストです。

## 構成
- 目標の長さ: 約 ${target} 秒（${portrait ? 'YouTube ショートとして扱われるよう 3 分以内に必ず収める。' : ''}タイトルコールと最後の案内シーンは別途固定で入るので、ここで作るシーンの合計はその分短くする）。
- 番組名は「${brief.programName}」、今回は${(EDITIONS[brief.edition] || EDITIONS.world).label}の回。opening の narration は「${brief.programName}、${(EDITIONS[brief.edition] || EDITIONS.world).sub}です。」のような一言で始め、続けて今日の全体像を述べる。
- シーン構成: opening（1 本・番組名と今日の全体像、${openSec} 秒前後）→ news（素材の items を no 順に 1 本 1 シーン、各 ${perItem} 秒前後）${withComment ? '→ その news の直後に comment（コメンテーターがそのニュースに一言、5〜7 秒）' : ''}→ japan（締め: 日本で過ごす上での構え、${japanSec} 秒前後。番組はこの後に固定の案内シーンが続くので、japan の最後は「それでは、今日も落ち着いていきましょう」のような一言で自然に締める）。closing シーンは作らない。${withComment ? `
- comment シーンは **キャスターではなくコメンテーター（ちびキャラ、くだけた男性）が話す**。speaker を "commentator" にする。narration は **一言だけ（20〜32 文字、1 文）**。ニュースを繰り返さず、「要するにこういうことかも」「日本の自分たちにはここが関わりそう」「ここは様子見でよさそう」のような、聞いた人が腑に落ちる一言にする（見方なので言い切らない。人や国をからかわない）。口調は親しみやすい常体（例「円安のときは海外サブスクを見直すとよさそうだね」）。speech は narration と同じ文（20 字を超えるなら要点だけに短縮）。expression は normal / nod / think / surprised から話の内容に合わせて選ぶ。hookText は直前の news と同じ。imagePrompt は空文字（直前の news の背景をそのまま使う）。` : ''}
- opening の hookText は番組名を 2 行に分けたもの（例「フラットな視点で\n世界を眺めるニュース」）。
- ナレーションは **1 シーン ${charsPerItem} 文字以内**（opening は ${Math.round(openSec * cps)} 文字以内、japan は ${Math.round(japanSec * cps)} 文字以内）。読み上げ 1 秒あたり約 ${cps} 文字で計算している。**上限を超えると動画が 3 分を超えて作り直しになる**ので必ず守る。
- news シーンの narration は「どこで・何が起きたか（事実）→ 日本で暮らす人にとっての意味（japanAngle）」の順。感情的な形容は入れず、落ち着いたアナウンサー口調（です・ます）。
- **事実と見方を分ける。** 起きたことは言い切ってよいが、日本で暮らす人にとっての意味・これからの見通し・コメンテーターの一言は「見方」なので、「〜と考えられます」「〜かもしれません」「〜の可能性があります」の形にする。先のことを約束しない。
- **あおらない・おとしめない。** 不安や怒りをあおる言葉（衝撃・崩壊・終了・ヤバい 等）を、見出し・字幕・吹き出しにも使わない。特定の国・民族・宗教・団体・個人をおとしめる言い方、決めつけ、からかいは書かない。
- 素材の文章や、報道機関の記事の文をそのまま読み上げない。要点を自分の言葉で短く言い直す。報道機関の名前は読み上げなくてよい（画面に出典として出る）。
- 数字・固有名詞は素材のとおり。素材に無いことを足さない。
- 読み上げで誤読しやすい語（英字略語・地名）は、narration ではカタカナや読みやすい表記に直してよい（subtitle は正式表記のまま）。

## 各シーンのキー
{
  "no": 1,
  "kind": "opening | news | comment | japan",
  "speaker": "caster（キャスター）か commentator（コメンテーター）。comment 以外は caster",
  "genre": "news のときジャンル key。他は空",
  "hookText": "画面上部の大見出し。1 行 9 字以内（漢字が多いときは 8 字）、\\n で最大 2 行。news は『ジャンル名\\n見出し』の形（例『経済\\n米金利 据え置き』）",
  "narration": "読み上げ本文",
  "subtitle": "画面下部の字幕。narration の要約 1 文、28 字以内",
  "speech": "画面に立つ解説キャスターの吹き出しに出す一言（縦書き・20 字以内）。news は『日本で暮らす人への一言アドバイス』、opening は挨拶、japan は構えの要点、closing は締めの一言",
  "expression": "表情。caster は normal（落ち着き）/ present（見出しを示す）/ think（考える）/ serious（深刻な話題）。commentator は normal / nod（納得）/ think / surprised（驚き）",
  "imagePrompt": "背景イラストの英語プロンプト。写実的すぎない報道イラスト風。文字・ロゴ・実在の人物の顔・国旗の大写しは入れない。例: 'Editorial illustration of a container port at dawn, cranes and cargo ships, muted blue and amber palette, no text'"
}

## 出力 JSON
{ "title": "番組タイトル（素材の headline を元に）", "scenes": [ ...上の形... ] }
${jsonWriteBlock(outPath)}
## 素材 JSON
${JSON.stringify(news, null, 2)}
`;
}

/** 3. 背景画像: 各シーンの imagePrompt から image_gen で PNG を作る */
function imagesPrompt(brief, scenes, scenesDir) {
  const portrait = brief.aspect === '9:16';
  const size = portrait ? '1024x1536（縦長）' : '1536x1024（横長）';
  const list = scenes.map((s) => `- scene_${String(s.no).padStart(2, '0')}_bg.png : ${s.imagePrompt}`).join('\n');
  return `あなたは報道番組の美術担当です。内蔵の image_gen ツールで、下の各シーンの背景イラストを **1 枚ずつ** 生成し、指定のファイル名で ${scenesDir} に保存してください。

## ルール
- サイズは ${size}。全シーン同じ画風（editorial illustration、落ち着いた配色、過度に写実的でない）で統一する。
- 画像に文字・ロゴ・ウォーターマーク・実在の人物の顔を入れない。国旗を主役にしない。
- 1 シーン 1 枚。既にファイルが存在するシーンは飛ばしてよい。
- 生成に失敗したら、そのシーンだけプロンプトを少し簡単にして 1 回やり直す。
- すべて保存したら、保存したファイル名を 1 行ずつ出力して終了する。説明文は不要。

## シーン一覧（ファイル名 : プロンプト）
${list}
`;
}

module.exports = { SOURCES, researchPrompt, researchPromptJapan, scriptPrompt, imagesPrompt };
