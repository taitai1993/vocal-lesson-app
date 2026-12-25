import { describe, expect, it } from "vitest";
import type { PracticeRecord } from "../src/history";
import { PATTERNS, patternIdFromName, recordName, serverPatternId, shortName, validCustom, WEAK_NAME } from "../src/patterns";
import { monthlyReport } from "../src/report";

const mine = { id: "custom-abc1", name: "朝の声出し（低め）", steps: [0, 4, 7] };

describe("自作の練習パターン", () => {
  it("記録の名前から、もとからあるパターンと区別できる", () => {
    expect(patternIdFromName(recordName(mine))).toBe("custom");
    expect(patternIdFromName(recordName({ ...mine, name: PATTERNS[0].name }))).toBe("custom");
    expect(patternIdFromName(WEAK_NAME)).toBe("weak");
    expect(patternIdFromName(PATTERNS[0].name)).toBe("five");
  });
  it("自分で付けた名前は省略せず、AIのサーバーには送らない", () => {
    expect(shortName(recordName(mine))).toBe("自作：朝の声出し（低め）");
    expect(shortName(PATTERNS[1].name)).toBe("3音スケール");
    expect(serverPatternId(mine.id)).toBe("custom");
  });
  it("おかしなデータは読み込まない", () => {
    expect(validCustom(mine)).toBe(true);
    for (const bad of [{ ...mine, id: "five" }, { ...mine, name: " " }, { ...mine, name: "あ".repeat(21) }, { ...mine, steps: [0] }, { ...mine, steps: [0, 13] }, { ...mine, steps: [0, 1.5] }, { ...mine, steps: Array(17).fill(0) }, null]) {
      expect(validCustom(bad)).toBe(false);
    }
  });
});

describe("先生に送る練習レポート", () => {
  const now = new Date("2026-12-25T20:00:00");
  const scale = (at: string, score: number, cents = 0): PracticeRecord => ({
    type: "scale", at, pattern: PATTERNS[1].name, root: 48, score, notes: [{ target: 52, cents, score }, { target: 52, cents, score }],
  });
  const all: PracticeRecord[] = [
    scale("2026-11-25T10:00:00", 10), // 31日前：対象外
    scale("2026-11-26T10:00:00", 60), // 30日の初日
    scale("2026-12-25T10:00:00", 80, -20),
    scale("2026-12-25T10:10:00", 90, -30),
    scale("2026-12-25T10:20:00", 0), // 声が入らなかった回
    { type: "longtone", at: "2026-12-20T10:00:00", target: 57, seconds: 10, score: 80, accuracy: 90, stability: 70, sustain: 95, drift: -20 },
    { type: "range", at: "2026-12-10T10:00:00", low: 45, high: 67 },
    { type: "range", at: "2026-12-20T10:00:00", low: 47, high: 69 },
  ];
  const r = monthlyReport(all, now);
  it("ちょうど30日分をまとめる", () => {
    expect(r.days).toHaveLength(30);
    expect([r.days[0].key, r.days[29].key]).toEqual(["2026-11-26", "2026-12-25"]);
    expect(r).toMatchObject({ practiceDays: 3, sessions: 4, scale: { count: 3, first: 60, second: 85, best: 90 } });
    expect(r.days[29]).toMatchObject({ count: 2, score: 85 });
  });
  it("音域・ずれやすい音・ロングトーンを入れる", () => {
    expect(r.range).toEqual({ low: 45, high: 69 });
    expect(r.weak).toEqual([{ midi: 52, avg: -17 }]);
    expect(r.longTone).toMatchObject({ count: 1, drift: -20 });
  });
  it("記録がなくても作れる", () => expect(monthlyReport([], now)).toMatchObject({ sessions: 0, range: null, longTone: null, weak: [] }));
});
