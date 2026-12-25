import { describe, expect, it } from "vitest";
import { weakNotes, weeklySummary } from "../src/analysis";
import { validRecord } from "../src/backup";
import type { PracticeRecord, ScaleRecord } from "../src/history";
import { makeProfile } from "../src/profile";

const scale = (at: string, score: number, notes: [number, number | null][] = []): ScaleRecord => ({
  type: "scale",
  at,
  pattern: "3音スケール（ドレミレド）",
  root: 60,
  score,
  notes: notes.map(([target, cents]) => ({ target, cents, score: 80 })),
});

describe("ずれやすい音", () => {
  it("平均で10セントより大きくずれる音を、ずれの大きい順に出す", () => {
    const recs = [scale("2026-12-20T10:00:00", 80, [[60, 2], [64, 30], [62, -20]]), scale("2026-12-21T10:00:00", 80, [[60, -3], [64, 40], [62, -15]])];
    const w = weakNotes(recs);
    expect(w.map((x) => x.midi)).toEqual([64, 62]);
    expect(w[0].avg).toBe(35);
  });
});

describe("週間レポートのまとめ", () => {
  const now = new Date("2026-12-25T20:00:00");
  const all: PracticeRecord[] = [
    scale("2026-12-25T09:00:00", 80),
    scale("2026-12-25T09:10:00", 90),
    scale("2026-12-23T09:00:00", 70),
    { type: "longtone", at: "2026-12-24T09:00:00", target: 57, seconds: 10, score: 85, accuracy: 90, stability: 80, sustain: 95, drift: -12 },
    { type: "range", at: "2026-12-24T09:05:00", low: 45, high: 70 },
    scale("2026-12-15T09:00:00", 60), // 先週
    scale("2026-12-01T09:00:00", 10), // 対象外
  ];
  const w = weeklySummary(all, now);

  it("7日分を古い順に並べ、最後が今日", () => {
    expect(w.days).toHaveLength(7);
    expect(w.days[6]).toMatchObject({ scaleCount: 2, scaleAvg: 85, scaleBest: 90, weekday: 5 });
    expect(w.days[4]).toMatchObject({ scaleCount: 1, scaleAvg: 70 });
    expect(w.days[5]).toMatchObject({ longToneCount: 1, longToneAvg: 85, low: 45, high: 70 });
    expect(w.days[0].scaleCount).toBe(0);
  });

  it("パターン・ロングトーン・先週をまとめる", () => {
    expect(w.patterns).toEqual([{ patternId: "three", count: 3 }]);
    expect(w.longTone).toEqual({ accuracy: 90, stability: 80, sustain: 95, drift: -12 });
    expect(w.prevWeek).toEqual({ sessions: 1, scaleAvg: 60 });
  });
});

describe("音域チェックのプロフィール", () => {
  it("男性の音域ならバリトン付近、おすすめの音が音域の中に収まる", () => {
    const p = makeProfile(45, 69); // ラ2〜ラ4
    expect(p.type).toContain("バリトン");
    expect(p.scaleRoot).toBeGreaterThanOrEqual(45);
    expect(p.scaleRoot + 7).toBeLessThanOrEqual(69);
    expect(p.longToneNote).toBeGreaterThan(45);
    expect(p.longToneNote).toBeLessThan(69);
  });

  it("女性の音域ならソプラノ・メゾ付近", () => {
    expect(makeProfile(58, 82).type).toMatch(/メゾ|ソプラノ/);
  });
});

describe("バックアップの記録チェック", () => {
  it("正しい記録は通す", () => {
    expect(validRecord(scale("2026-12-25T09:00:00", 80, [[60, 5]]))).toBe(true);
    expect(validRecord({ type: "range", at: "2026-12-25T09:00:00", low: 45, high: 70 })).toBe(true);
  });

  it("おかしな記録ははじく", () => {
    expect(validRecord({ type: "range", at: "きのう", low: 45, high: 70 })).toBe(false);
    expect(validRecord({ type: "scale", at: "2026-12-25T09:00:00", pattern: "x", root: 60, score: 150, notes: [] })).toBe(false);
    expect(validRecord({ type: "hack", at: "2026-12-25T09:00:00" })).toBe(false);
    expect(validRecord(null)).toBe(false);
  });
});
