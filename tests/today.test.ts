import { describe, expect, it } from "vitest";
import { streakDays } from "../src/analysis";
import type { PracticeRecord, ScaleRecord } from "../src/history";
import { PATTERNS, WEAK_NAME } from "../src/patterns";
import type { VoiceProfile } from "../src/profile";
import { buildMenu, focusTask, tomorrowMenu, type Task } from "../src/today";

const now = new Date("2026-12-25T20:00:00");
const all = () => true;
const free = () => false;
const nameOf = (id: string) => PATTERNS.find((p) => p.id === id)!.name;
const scale = (at: string, score: number, pattern = nameOf("three"), cents = 0): ScaleRecord => ({
  type: "scale", at, pattern, root: 48, score,
  notes: [{ target: 52, cents, score }, { target: 52, cents, score }],
});
const longtone = (at: string, score = 80): PracticeRecord => ({
  type: "longtone", at, target: 57, seconds: 10, score, accuracy: 80, stability: 80, sustain: 80, drift: 0,
});
const profile = (at: string, high = 69): VoiceProfile => ({ low: 45, high, type: "x", scaleRoot: 48, longToneNote: 55, at });
const scaleTask = (ts: Task[]) => ts.find((t) => t.kind === "scale") as Extract<Task, { kind: "scale" }>;

describe("今日のメニュー", () => {
  it("初めての人は、音域チェック → ロングトーン → やさしい音階", () => {
    const m = buildMenu([], null, all, now);
    expect(m.map((t) => t.kind)).toEqual(["range", "longtone", "scale"]);
    expect(scaleTask(m)).toMatchObject({ patternId: "three", root: null });
    expect(m.every((t) => !t.done)).toBe(true);
  });

  it("音域を測った日は「済み」、翌日からは出さず、30日たったらまた出す", () => {
    const range = (at: string) => buildMenu([], profile(at), all, now).find((t) => t.kind === "range");
    expect(range("2026-12-25T10:00:00")?.done).toBe(true);
    expect(range("2026-12-24T10:00:00")).toBeUndefined();
    expect(range("2026-11-25T10:00:00")?.done).toBe(false);
  });

  it("ロングトーンは2回で済み。声が入らなかった回は数えない", () => {
    const lt = (rs: PracticeRecord[]) => buildMenu(rs, null, all, now).find((t) => t.kind === "longtone")!.done;
    expect(lt([longtone("2026-12-25T10:00:00")])).toBe(false);
    expect(lt([longtone("2026-12-25T10:00:00"), longtone("2026-12-25T10:01:00", 0)])).toBe(false);
    expect(lt([longtone("2026-12-25T10:00:00"), longtone("2026-12-25T10:01:00")])).toBe(true);
  });

  it("今日よい点を取っても、その日のメニューは変わらない", () => {
    const before = [scale("2026-12-24T10:00:00", 50)];
    const after = [...before, scale("2026-12-25T10:00:00", 100)];
    expect(scaleTask(buildMenu(before, null, all, now)).patternId).toBe("three");
    expect(scaleTask(buildMenu(after, null, all, now))).toMatchObject({ patternId: "three", done: true });
  });

  it("1オクターブは、点数が高く音域に余裕がある人にだけ出る", () => {
    const good = [scale("2026-12-20T10:00:00", 95)];
    const month = (high: number) =>
      Array.from({ length: 6 }, (_, i) => scaleTask(buildMenu(good, profile("2026-12-20T10:00:00", high), all, new Date(2026, 11, 21 + i, 12))).patternId);
    expect(new Set(month(69))).toEqual(new Set(["five", "arpeggio", "octave"]));
    expect(month(58)).not.toContain("octave");
  });

  it("苦手な音があれば集中練習を足す", () => {
    const recs = [scale("2026-12-24T10:00:00", 75, nameOf("three"), 35)];
    const weak = buildMenu(recs, null, all, now).at(-1)!;
    expect(weak).toMatchObject({ kind: "scale", patternId: "weak", done: false });
    const done = buildMenu([...recs, scale("2026-12-25T10:00:00", 90, WEAK_NAME)], null, all, now).at(-1)!;
    expect(done).toMatchObject({ patternId: "weak", done: true });
  });

  it("無料プランでは、使える練習だけが並ぶ", () => {
    const m = buildMenu([scale("2026-12-24T10:00:00", 95, nameOf("three"), 35)], profile("2026-01-01T10:00:00"), free, now);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ kind: "scale", patternId: "three", root: null });
  });
});

describe("連続日数", () => {
  it("今日まだ練習していなくても、昨日までの連続は残る", () => {
    expect(streakDays(new Set(["2026-12-22", "2026-12-23", "2026-12-24"]), now)).toBe(3);
    expect(streakDays(new Set(["2026-12-23", "2026-12-25"]), now)).toBe(1);
    expect(streakDays(new Set(), now)).toBe(0);
  });
});

describe("メニューを終えたあと", () => {
  const p = profile("2026-12-20T10:00:00");
  it("今日やった練習のうち、点数が低いものを次に伸ばす力にする", () => {
    const recs = [longtone("2026-12-25T10:00:00", 60), longtone("2026-12-25T10:01:00", 70), scale("2026-12-25T10:02:00", 90), scale("2026-12-24T10:00:00", 10)];
    expect(focusTask(buildMenu(recs, p, all, now), recs, now)?.kind).toBe("longtone");
    const other = [longtone("2026-12-25T10:00:00", 95), scale("2026-12-25T10:02:00", 60)];
    expect(focusTask(buildMenu(other, p, all, now), other, now)?.kind).toBe("scale");
  });
  it("点数の付く練習をしていなければ null", () => expect(focusTask(buildMenu([], p, all, now), [], now)).toBeNull());
  it("明日のメニューは、今日の結果をふまえて、まだ済んでいない状態で出す", () => {
    const recs = [scale("2026-12-25T10:00:00", 80), longtone("2026-12-25T10:01:00"), longtone("2026-12-25T10:02:00")];
    const m = tomorrowMenu(recs, p, all, now);
    expect(m.every((t) => !t.done)).toBe(true);
    expect(scaleTask(m).patternId).not.toBe("three"); // 平均70点を超えたので、次のパターンに進む
  });
});
