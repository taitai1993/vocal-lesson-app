// アプリから届く練習結果の形を決めて、それ以外は受け付けない（不正な入力や悪用を防ぐ）

import { z } from "zod";

export const PATTERNS = {
  five: "5音スケール（ドレミファソファミレド）",
  three: "3音スケール（ドレミレド）",
  arpeggio: "アルペジオ（ドミソミド）",
  octave: "1オクターブ（ド〜高いド〜ド）",
  weak: "苦手な音の集中練習（これまでの記録でずれやすかった音を、下と上から狙う練習）",
} as const;

const midi = z.number().int().min(24).max(108);

export const AdviceRequest = z
  .object({
    patternId: z.enum(Object.keys(PATTERNS) as [keyof typeof PATTERNS, ...(keyof typeof PATTERNS)[]]),
    root: midi,
    score: z.number().int().min(0).max(100),
    notes: z
      .array(
        z
          .object({
            target: midi,
            cents: z.number().min(-600).max(600).nullable(),
            score: z.number().int().min(0).max(100),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    recentScores: z.array(z.number().int().min(0).max(100)).max(30).optional(),
    range: z.object({ low: midi, high: midi }).strict().nullable().optional(),
  })
  .strict();

export type AdviceRequest = z.infer<typeof AdviceRequest>;

const NAMES_JA = ["ド", "ド♯", "レ", "レ♯", "ミ", "ファ", "ファ♯", "ソ", "ソ♯", "ラ", "ラ♯", "シ"];
export const labelJa = (m: number) => `${NAMES_JA[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;

/** 練習結果を、Claude に渡す読みやすい文章にする（ここで組み立てるので、利用者の自由文は入らない） */
export function describe(req: AdviceRequest): string {
  const lines = [
    `練習パターン：${PATTERNS[req.patternId]}`,
    `スタートの音：${labelJa(req.root)}`,
    `今回の点数：${req.score}点（100点満点）`,
    "",
    "音ごとの結果（順番どおり）：",
    ...req.notes.map((n, i) => {
      const c =
        n.cents === null ? "声を検出できず" : `${n.cents > 0 ? "+" : n.cents < 0 ? "−" : "±"}${Math.abs(Math.round(n.cents))}セント`;
      return `${i + 1}. ${labelJa(n.target)}：${c}、${n.score}点`;
    }),
  ];
  if (req.recentScores?.length) {
    lines.push("", `これまでの音階練習の点数（古い順、今回を含む）：${req.recentScores.join(", ")}`);
  }
  if (req.range) {
    lines.push("", `ピッチメーターで記録した音域：${labelJa(req.range.low)}〜${labelJa(req.range.high)}`);
  }
  return lines.join("\n");
}
