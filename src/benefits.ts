// 「この練習で何がうまくなるのか」の説明。文章を直したいときは、このファイルだけを変えればよい

import type { Task } from "./today";

export interface Benefit {
  gain: string; // うまくなる力（短く）
  song: string; // 歌のどんな場面で役立つか
  tip: string; // 練習中に意識すること
  goal: string; // できるようになった目安
  trySong: string; // 練習のあと、好きな曲で試すこと
}

export const BENEFITS = {
  meter: {
    gain: "自分の声の高さに気づく力",
    song: "歌っている途中で「少し低いかも」と自分で気づき、直せるようになります。",
    tip: "楽な声で「あー」と出し、針が真ん中で止まる所を探します。",
    goal: "声を出してすぐに、針を真ん中に合わせられること。",
    trySong: "出だしの1音だけを、メーターで確かめてから歌ってみます。",
  },
  range: {
    gain: "自分に合う高さが分かる",
    song: "のどに無理のない高さで練習でき、歌う曲のキーを選ぶ目安にもなります。",
    tip: "がんばって限界を出すより、楽に出せる範囲を測ります。",
    goal: "1か月に1回測って、前より広がっているかを見ます。",
    trySong: "好きな曲を、測った音域に合うキーで歌ってみます。",
  },
  longtone: {
    gain: "声をまっすぐ伸ばす力",
    song: "サビの終わりなどの長い音が、ふるえたり下がったりせず、きれいに伸びるようになります。",
    tip: "はじめに息を使いすぎず、細く一定に吐き続けます。",
    goal: "10秒伸ばしても、最後まで音が下がらないこと。",
    trySong: "フレーズの終わりの長い音を1つ選び、最後まで下げずに伸ばしてみます。",
  },
  three: {
    gain: "となりの音へ正しく動く力",
    song: "メロディーには、となりの音へ動く所がたくさんあります。ここが合うと、歌全体の音程が安定します。",
    tip: "お手本を頭の中でくり返してから、声を出します。",
    goal: "平均70点を超えること。「今日の練習」が次のパターンに進みます。",
    trySong: "出だしの1フレーズを、1音ずつの高さを意識しながら、ゆっくり歌ってみます。",
  },
  five: {
    gain: "上がっても下がっても、音程を保つ力",
    song: "メロディーが続けて上がる所や、下りてくる所で、音がずれにくくなります。",
    tip: "下りは気がゆるんで低くなりやすいので、最後の音までていねいに。",
    goal: "上りと下りの同じ音が、同じくらい正確に出ること。",
    trySong: "メロディーが上がって下りてくる所を1つ選び、下りの音までていねいに歌ってみます。",
  },
  arpeggio: {
    gain: "離れた音に、一度で当てる力",
    song: "サビの出だしなど、音が大きく飛ぶ所で、狙った高さに一度で届きやすくなります。",
    tip: "次の音を頭の中で鳴らしてから、声を出します。",
    goal: "一番高い音に、下からすべり上げずに入れること。",
    trySong: "音が大きく飛ぶ所を1つ選び、飛んだ先の音を頭の中で鳴らしてから歌ってみます。",
  },
  octave: {
    gain: "低い声から高い声まで使う力",
    song: "音域の広い曲でも、低い所から高い所まで、音程を保って歌いやすくなります。",
    tip: "高い音ほど力まずに。苦しいときは、スタートの音を下げます。",
    goal: "高いドでも、のどが苦しくならずに歌えること。",
    trySong: "一番低い所と一番高い所を選び、どちらも楽な声で歌ってみます。",
  },
  weak: {
    gain: "いつもずれる音を、当てる力",
    song: "曲の中の「いつもここで外れる」が減っていきます。",
    tip: "下からと上からの両方で狙い、その音の高さを体で覚えます。",
    goal: "その音のずれが小さくなり、このメニューから消えること。",
    trySong: "いつも音が外れる所を1つ選び、そこだけをゆっくり3回歌ってみます。",
  },
  custom: {
    gain: "苦手な動きを、くり返して身につける力",
    song: "先生に習った発声や、曲の難しい部分を取り出して練習すると、本番でも歌いやすくなります。",
    tip: "一度にたくさんの音を入れず、短く区切ると覚えやすくなります。",
    goal: "ゆっくりで合うようになったら、「ふつう」「はやい」に上げていきます。",
    trySong: "練習した動きと似ている所を1つ選び、そこだけを歌ってみます。",
  },
} satisfies Record<string, Benefit>;

export type BenefitId = keyof typeof BENEFITS;

/** 音階練習のパターンの id（serverPatternId で直したもの）から探す */
export const scaleBenefit = (id: string): Benefit => BENEFITS[(id in BENEFITS ? id : "custom") as BenefitId];

export const taskBenefit = (t: Task): Benefit => (t.kind === "scale" ? scaleBenefit(t.patternId) : BENEFITS[t.kind]);

const p = (cls: string, text: string) => {
  const e = document.createElement("p");
  e.className = cls;
  e.textContent = text;
  return e;
};

/** 練習の画面に出す説明。コツと目安は、押すと開く */
export function renderWhy(el: HTMLElement, b: Benefit, label = "この練習でうまくなること") {
  const more = document.createElement("details");
  const sum = document.createElement("summary");
  sum.textContent = "コツと、できた目安を見る";
  more.append(sum, p("why-text", `💡 コツ：${b.tip}`), p("why-text", `🏁 目安：${b.goal}`));
  el.replaceChildren(p("why-label", `🎯 ${label}`), p("why-gain", b.gain), p("why-text", b.song), more);
}

/** 結果の画面に出す説明。はじめのころと比べられるときは、伸びも出す */
export function renderGained(el: HTMLElement, b: Benefit, g: { first: number; recent: number } | null) {
  el.replaceChildren(p("why-label", "🎯 今回きたえた力"), p("why-gain", b.gain), p("why-text", b.song));
  if (g) el.append(p("why-growth", `はじめの3回の平均 ${g.first}点 → 最近の3回 ${g.recent}点${g.recent > g.first ? " 📈" : ""}`));
  el.append(p("why-text", `🏁 目安：${b.goal}`));
}
