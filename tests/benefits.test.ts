import { describe, expect, it } from "vitest";
import { growth } from "../src/analysis";
import { BENEFITS, scaleBenefit, taskBenefit } from "../src/benefits";
import { PATTERNS, serverPatternId, WEAK_ID } from "../src/patterns";
import { buildMenu } from "../src/today";

describe("この練習でうまくなること", () => {
  it("すべてのパターンに、それぞれの説明がある", () => {
    for (const p of PATTERNS) expect(scaleBenefit(p.id)).not.toBe(BENEFITS.custom);
    expect(scaleBenefit(WEAK_ID)).toBe(BENEFITS.weak);
    expect(scaleBenefit(serverPatternId("custom-abc"))).toBe(BENEFITS.custom);
    expect(new Set(Object.values(BENEFITS).map((b) => b.gain)).size).toBe(Object.keys(BENEFITS).length);
  });
  it("今日のメニューのどの練習にも説明が付く", () => {
    for (const t of buildMenu([], null, () => true)) expect(taskBenefit(t).gain).toBeTruthy();
  });
});

describe("はじめのころとの比較", () => {
  it("6回たまるまでは出さない", () => expect(growth([50, 60, 70, 80, 90])).toBeNull());
  it("はじめの3回と最近の3回を比べる（下がったときもそのまま出す）", () => {
    expect(growth([50, 60, 70, 0, 80, 90, 100])).toEqual({ first: 60, recent: 90 });
    expect(growth([90, 90, 90, 80, 80, 80])).toEqual({ first: 90, recent: 80 });
  });
});
