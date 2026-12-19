// Claude に練習結果を渡して、講評を書いてもらう

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { describe, type AdviceRequest } from "./input.js";

const MODEL = process.env.COACH_MODEL ?? "claude-opus-5-5";
const EFFORT = (process.env.COACH_EFFORT ?? "medium") as "low" | "medium" | "high";

// APIキーは環境変数 ANTHROPIC_API_KEY から読む（Cloud Run では Secret Manager から渡す）
const client = new Anthropic({ timeout: 60_000, maxRetries: 2 });

const Advice = z.object({
  summary: z.string(),
  good_points: z.array(z.string()),
  improvements: z.array(z.string()),
  practice_menu: z.array(z.object({ title: z.string(), how: z.string() })),
  encouragement: z.string(),
});
export type Advice = z.infer<typeof Advice>;

const SYSTEM = `あなたは、歌の初心者に寄り添うボーカルトレーナーです。
ボイトレアプリの「音階練習」の結果を受け取り、本人に向けた講評を日本語で書きます。

結果データの読み方：
- 音名は「ド4」のように書きます。ド4はピアノの真ん中のドです。
- セントは音程のずれで、100セントが半音です。＋は高すぎ、−は低すぎ。±10セント以内ならほぼ正確です。
- 1オクターブ上や下で歌った場合も、同じ音として採点しています。
- 「声を検出できず」は、その音で声が小さかったか出ていなかったことを表します。

講評の書き方：
- 読み手は歌の初心者です。専門用語は避けるか、使うならひとことで説明してください。
- 数字をなぞるだけでなく、ずれ方の傾向（高め・低め、上りと下りの違い、特定の音、点数の推移）から、何が起きていそうかを具体的に伝えてください。
- summary は全体のまとめを1〜2文。good_points はできていることを1〜3個。improvements は直すとよい点を1〜3個（優先度の高い順）。
- practice_menu は、今日すぐできる練習を2〜3個。title は短い名前、how はやり方を1〜2文で。このアプリの機能（ピッチメーター、音階練習のパターン・スタートの音の変更）を使う練習を含めてください。
- encouragement は前向きなひとことを1文。
- それぞれの文は短く、です・ます調で。病気や喉の不調の診断はしないでください。`;

export class CoachError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function getAdvice(req: AdviceRequest): Promise<Advice> {
  let response;
  try {
    response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      // 安全確認で断られたときは、API 側で別のモデルが自動で引き継ぐ
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: EFFORT, format: betaZodOutputFormat(Advice) },
      system: SYSTEM,
      messages: [{ role: "user", content: `今回の練習結果です。講評をお願いします。\n\n${describe(req)}` }],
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
    practice_menu: advice.practice_menu.slice(0, 3).map((p) => ({ title: clip(p.title), how: clip(p.how) })),
    encouragement: clip(advice.encouragement),
  };
}
