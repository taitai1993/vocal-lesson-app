// アプリから届く練習結果の形を決めて、それ以外は受け付けない（不正な入力や悪用を防ぐ）

import { z } from "zod";

export const PATTERNS = {
  five: "5音スケール（ドレミファソファミレド）",
  three: "3音スケール（ドレミレド）",
  arpeggio: "アルペジオ（ドミソミド）",
  octave: "1オクターブ（ド〜高いド〜ド）",
  weak: "苦手な音の集中練習（これまでの記録でずれやすかった音を、下と上から狙う練習）",
  custom: "利用者が自分で作ったパターン（音の並びは、音ごとの結果のとおり）",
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

// ───────── 週間レポート ─────────

const score = z.number().int().min(0).max(100);
const cents = z.number().int().min(-600).max(600);

export const WeeklyRequest = z
  .object({
    // 古い日から順に7日分（最後が今日）
    days: z
      .array(
        z
          .object({
            weekday: z.number().int().min(0).max(6), // 0 = 日曜
            scaleCount: z.number().int().min(0).max(200),
            scaleAvg: score.nullable(),
            scaleBest: score.nullable(),
            longToneCount: z.number().int().min(0).max(200),
            longToneAvg: score.nullable(),
            low: midi.nullable(),
            high: midi.nullable(),
          })
          .strict(),
      )
      .length(7),
    patterns: z
      .array(z.object({ patternId: z.enum(Object.keys(PATTERNS) as [keyof typeof PATTERNS, ...(keyof typeof PATTERNS)[]]), count: z.number().int().min(1).max(200) }).strict())
      .max(6),
    longTone: z
      .object({ accuracy: score, stability: score, sustain: score, drift: cents.nullable() })
      .strict()
      .nullable(),
    weakNotes: z.array(z.object({ midi, avgCents: cents }).strict()).max(5),
    prevWeek: z.object({ sessions: z.number().int().min(0).max(1000), scaleAvg: score.nullable() }).strict().nullable(),
  })
  .strict();

export type WeeklyRequest = z.infer<typeof WeeklyRequest>;

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const signed = (c: number) => `${c > 0 ? "+" : c < 0 ? "−" : "±"}${Math.abs(c)}セント`;

/** 1週間の練習のまとめを、Claude に渡す文章にする */
export function describeWeekly(req: WeeklyRequest): string {
  const lines = ["この1週間の練習（古い日から順、最後が今日）："];
  req.days.forEach((d, i) => {
    const label = `${i === 6 ? "今日" : i === 5 ? "昨日" : `${6 - i}日前`}（${WEEKDAYS[d.weekday]}）`;
    const parts: string[] = [];
    if (d.scaleCount) parts.push(`音階練習${d.scaleCount}回（平均${d.scaleAvg}点・最高${d.scaleBest}点）`);
    if (d.longToneCount) parts.push(`ロングトーン${d.longToneCount}回（平均${d.longToneAvg}点）`);
    if (d.low !== null && d.high !== null) parts.push(`音域${labelJa(d.low)}〜${labelJa(d.high)}`);
    lines.push(`- ${label}：${parts.length ? parts.join("、") : "練習なし"}`);
  });
  if (req.patterns.length) {
    lines.push("", `音階練習で使ったパターン：${req.patterns.map((p) => `${PATTERNS[p.patternId]} ${p.count}回`).join("、")}`);
  }
  if (req.longTone) {
    const t = req.longTone;
    lines.push(
      "",
      `ロングトーンの平均：音程の正確さ${t.accuracy}点、安定度${t.stability}点、声が続いた割合${t.sustain}%` +
        (t.drift === null ? "" : `、前半から後半への音程の変化 平均${signed(t.drift)}`),
    );
  }
  if (req.weakNotes.length) {
    lines.push("", `ずれやすい音（最近の音階練習から）：${req.weakNotes.map((w) => `${labelJa(w.midi)}（平均${signed(w.avgCents)}）`).join("、")}`);
  }
  if (req.prevWeek) {
    lines.push(
      "",
      `先週：練習${req.prevWeek.sessions}回` + (req.prevWeek.scaleAvg === null ? "" : `、音階練習の平均${req.prevWeek.scaleAvg}点`),
    );
  }
  return lines.join("\n");
}
