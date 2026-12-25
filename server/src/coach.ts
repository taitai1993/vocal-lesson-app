// Claude に練習結果を渡して、講評を書いてもらう

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { describe, describeWeekly, type AdviceRequest, type WeeklyRequest } from "./input.js";

const MODEL = process.env.COACH_MODEL ?? "claude-opus-5-5";
const EFFORT = (process.env.COACH_EFFORT ?? "medium") as "low" | "medium" | "high";

// APIキーは環境変数 ANTHROPIC_API_KEY から読む（Cloud Run では Secret Manager から渡す）
const client = new Anthropic({ timeout: 60_000, maxRetries: 2 });

const Advice = z.object({
  summary: z.string(),
  good_points: z.array(z.string()),
  improvements: z.array(z.string()),
  practice_menu: z.array(z.object({ title: z.string(), how: z.string(), benefit: z.string() })),
  encouragement: z.string(),
});
export type Advice = z.infer<typeof Advice>;

const DATA_GUIDE = `結果データの読み方：
- 音名は「ド4」のように書きます。ド4はピアノの真ん中のドです。
- セントは音程のずれで、100セントが半音です。＋は高すぎ、−は低すぎ。±10セント以内ならほぼ正確です。
- 1オクターブ上や下で歌った場合も、同じ音として採点しています。
- 「声を検出できず」は、その音で声が小さかったか出ていなかったことを表します。
- ロングトーンは、1つの音を数秒まっすぐ伸ばす練習です。安定度は音の揺れの少なさ、前半から後半への変化がマイナスなら後半で音が下がっています。`;

const APP_GUIDE = `このアプリでできること（練習メニューでは、ここにある使い方だけを案内し、ない機能や操作は書かないでください）：
- ピッチメーター：自由に声を出すと、今の音の名前とずれが針で表示されます。お手本の音は鳴りません。
- 音階練習：お手本を1音ずつ聴いて、同じ高さで歌います。パターン（5音スケール、3音スケール、アルペジオ、1オクターブ、自分で作ったパターン）、スタートの音、速さ（ゆっくり・ふつう・はやい）を選べます。
- 苦手な音の集中練習：音階練習のパターンの1つです。ずれやすい音は、これまでの記録からアプリが自動で選びます。自分で音を選ぶことはできません。
- ロングトーン：伸ばす音と秒数を選び、お手本を聴いてからまっすぐ伸ばします。狙った音だけを練習したいときに向いています。
- 音域チェック：出せる一番低い音と高い音を調べます。
- 練習中は、音階練習でもロングトーンでも、その画面にずれが表示されます。ピッチメーターと同時には使えません。`;

const STYLE_GUIDE = `- 読み手は歌の初心者です。専門用語は避けるか、使うならひとことで説明してください。
- 初心者は「この練習で何がうまくなるのか」が分からないと続けられません。practice_menu の benefit には、その練習で何がうまくなり、歌のどんな場面で役立つかを、短い1文で書いてください（例：サビの長い音が、最後まで下がらずに伸びるようになります）。how と同じことは書かないでください。
- それぞれの文は短く、です・ます調で。病気や喉の不調の診断はしないでください。`;

const SYSTEM_WEEKLY = `あなたは、歌の初心者に寄り添うボーカルトレーナーです。
ボイトレアプリで記録された1週間分の練習のまとめを受け取り、本人に向けた「週間レポート」を日本語で書きます。

${DATA_GUIDE}

${APP_GUIDE}

レポートの書き方：
${STYLE_GUIDE}
- 練習した日数・回数の多さや続け方も、点数と同じくらい大事にしてほめてください。練習が少ない週も責めず、続けやすい工夫を伝えてください。
- 点数の推移、音域、ずれやすい音、ロングトーンの傾向から、この1週間で何が伸びて、何が課題かを具体的に伝えてください。先週のデータがあれば比べてください。
- summary は1週間のまとめを2〜3文。good_points は伸びたこと・できていることを1〜3個。improvements は来週の課題を1〜3個（優先度の高い順）。
- practice_menu は来週の練習メニューを2〜3個。title は短い名前、how はやり方と頻度（例：毎日5分）を1〜2文で。上の「このアプリでできること」を使ってください。
- encouragement は来週に向けた前向きなひとことを1文。`;

const SYSTEM = `あなたは、歌の初心者に寄り添うボーカルトレーナーです。
ボイトレアプリの「音階練習」の結果を受け取り、本人に向けた講評を日本語で書きます。

${DATA_GUIDE}

${APP_GUIDE}

講評の書き方：
${STYLE_GUIDE}
- 数字をなぞるだけでなく、ずれ方の傾向（高め・低め、上りと下りの違い、特定の音、点数の推移）から、何が起きていそうかを具体的に伝えてください。
- summary は全体のまとめを1〜2文。good_points はできていることを1〜3個。improvements は直すとよい点を1〜3個（優先度の高い順）。
- practice_menu は、今日すぐできる練習を2〜3個。title は短い名前、how はやり方を1〜2文で。上の「このアプリでできること」を使う練習を含めてください。
- encouragement は前向きなひとことを1文。`;

export class CoachError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function ask(kind: string, system: string, userText: string): Promise<Advice> {
  let response;
  try {
    response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      // 安全確認で断られたときは、API 側で別のモデルが自動で引き継ぐ
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: EFFORT, format: betaZodOutputFormat(Advice) },
      system,
      messages: [{ role: "user", content: userText }],
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error(JSON.stringify({ severity: "ERROR", message: "Claude API key is invalid" }));
      throw new CoachError(500, "サーバーの設定に問題があります（APIキー）。");
    }
    if (error instanceof Anthropic.RateLimitError) {
      throw new CoachError(503, "AIが混み合っています。少し時間をおいてもう一度お試しください。");
    }
    if (error instanceof Anthropic.APIError) {
      console.error(JSON.stringify({ severity: "ERROR", message: "Claude API error", status: error.status, detail: error.message }));
      throw new CoachError(502, "AIの呼び出しに失敗しました。少し時間をおいてもう一度お試しください。");
    }
    throw error;
  }

  if (response.stop_reason === "refusal") {
    throw new CoachError(502, "今回はAIが講評を作れませんでした。もう一度お試しください。");
  }
  const advice = response.parsed_output;
  if (!advice) {
    throw new CoachError(502, "AIの返答を読み取れませんでした。もう一度お試しください。");
  }

  console.log(
    JSON.stringify({
      severity: "INFO",
      message: "advice generated",
      kind,
      model: response.model,
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
    }),
  );

  // 画面が崩れないよう、長さと個数をそろえて返す
  const clip = (s: string) => s.trim().slice(0, 300);
  return {
    summary: clip(advice.summary),
    good_points: advice.good_points.slice(0, 3).map(clip),
    improvements: advice.improvements.slice(0, 3).map(clip),
    practice_menu: advice.practice_menu.slice(0, 3).map((p) => ({ title: clip(p.title), how: clip(p.how), benefit: clip(p.benefit) })),
    encouragement: clip(advice.encouragement),
  };
}

export function getAdvice(req: AdviceRequest): Promise<Advice> {
  return ask("advice", SYSTEM, `今回の練習結果です。講評をお願いします。\n\n${describe(req)}`);
}

export function getWeeklyReport(req: WeeklyRequest): Promise<Advice> {
  return ask("weekly", SYSTEM_WEEKLY, `この1週間の練習のまとめです。週間レポートをお願いします。\n\n${describeWeekly(req)}`);
}
