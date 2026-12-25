// 「今日の練習メニュー」：これまでの記録から、今日やる練習を自動で選ぶ

import { weakNotes } from "./analysis";
import { dayKey, type PracticeRecord, type ScaleRecord } from "./history";
import { labelJa } from "./notes";
import { PATTERNS, WEAK_ID, WEAK_NAME } from "./patterns";
import type { Feature } from "./plans";
import type { VoiceProfile } from "./profile";

export type Task =
  | { kind: "range"; title: string; detail: string; done: boolean }
  | { kind: "longtone"; title: string; detail: string; done: boolean }
  | { kind: "scale"; title: string; detail: string; done: boolean; patternId: string; root: number | null };

const LONGTONE_TIMES = 2; // ロングトーンは1日2回
const RANGE_INTERVAL_DAYS = 30; // 音域チェックは1か月に1回

const daysBetween = (a: string, b: string) => {
  const noon = (k: string) => new Date(`${k}T12:00:00`).getTime();
  return Math.round((noon(b) - noon(a)) / 86_400_000);
};

/** 最近の点数と音域に合う音階のパターンを選ぶ（同じ難しさのものは日替わり） */
function pickPattern(before: ScaleRecord[], profile: VoiceProfile | null, today: string, can: (f: Feature) => boolean): string {
  if (!can("allPatterns")) return "three";
  const last = before.slice(-5).map((r) => r.score);
  const avg = last.length ? last.reduce((a, b) => a + b, 0) / last.length : 0;
  if (avg < 70) return "three";
  const choices = ["five", "arpeggio"];
  // 1オクターブは、点数が高く、音域にも余裕がある人だけ
  if (avg >= 85 && profile && profile.scaleRoot + 12 <= profile.high) choices.push("octave");
  return choices[daysBetween("2026-01-01", today) % choices.length];
}

/**
 * 今日のメニューを作る。
 * 練習するたびに内容が変わらないよう、「昨日までの記録」で練習を選び、「今日の記録」で済んだかを決める
 */
export function buildMenu(all: PracticeRecord[], profile: VoiceProfile | null, can: (f: Feature) => boolean, now = new Date()): Task[] {
  const today = dayKey(now.toISOString());
  const todays = all.filter((r) => dayKey(r.at) === today);
  const isScale = (r: PracticeRecord): r is ScaleRecord => r.type === "scale";
  const scaleBefore = all.filter(isScale).filter((r) => dayKey(r.at) < today);
  // 声がまったく入らなかった回は、やったことに数えない
  const scaleToday = todays.filter(isScale).filter((r) => r.score > 0);
  const tasks: Task[] = [];

  const measured = profile ? dayKey(profile.at) : null;
  const rangeDone = measured === today;
  const rangeDue = !measured || (can("rangeCheckRepeat") && daysBetween(measured, today) >= RANGE_INTERVAL_DAYS);
  if (rangeDone || rangeDue) {
    tasks.push({
      kind: "range",
      title: "音域チェック",
      detail: "約20秒。あなたの声に合う練習の高さが決まります",
      done: rangeDone,
    });
  }

  if (can("longTone")) {
    const n = todays.filter((r) => r.type === "longtone" && r.score > 0).length;
    tasks.push({
      kind: "longtone",
      title: `ロングトーン ${LONGTONE_TIMES}回`,
      detail: n > 0 && n < LONGTONE_TIMES ? `あと${LONGTONE_TIMES - n}回。お手本を聴いて、まっすぐ伸ばします` : "声の準備運動。お手本を聴いて、まっすぐ伸ばします",
      done: n >= LONGTONE_TIMES,
    });
  }

  const patternId = pickPattern(scaleBefore, profile, today, can);
  const pattern = PATTERNS.find((p) => p.id === patternId)!;
  const root = profile && can("keyChange") ? profile.scaleRoot : null;
  const shortName = pattern.name.replace(/（.*）/, "");
  tasks.push({
    kind: "scale",
    title: shortName,
    detail: root === null ? "お手本を聴いて、同じ高さで歌います" : `${labelJa(root)}から。お手本を聴いて、同じ高さで歌います`,
    done: scaleToday.some((r) => r.pattern === pattern.name),
    patternId,
    root,
  });

  if (can("weakDrill")) {
    const done = scaleToday.some((r) => r.pattern === WEAK_NAME);
    const before = weakNotes(scaleBefore);
    // 今日の練習で苦手な音がなくなっていたら、メニューからも外す
    if (done || (before.length && weakNotes(all.filter(isScale)).length)) {
      tasks.push({
        kind: "scale",
        title: "苦手な音の集中練習",
        detail: before.length ? `${before.map((w) => labelJa(w.midi)).join("・")} がずれやすい音です` : "ずれやすい音をくり返し練習します",
        done,
        patternId: WEAK_ID,
        root: null,
      });
    }
  }
  return tasks;
}

/** 今日やった練習の中で、いちばん点数が低かったもの（＝次に伸ばしたい力）。点数の付く練習がなければ null */
export function focusTask(tasks: Task[], all: PracticeRecord[], now = new Date()): Task | null {
  const today = dayKey(now.toISOString());
  const todays = all.filter((r) => dayKey(r.at) === today);
  const scored = tasks.flatMap((t) => {
    if (t.kind === "range") return [];
    const name = t.kind === "scale" ? (t.patternId === WEAK_ID ? WEAK_NAME : PATTERNS.find((p) => p.id === t.patternId)?.name) : null;
    const scores = todays.flatMap((r) =>
      (t.kind === "longtone" && r.type === "longtone") || (r.type === "scale" && r.pattern === name) ? (r.score > 0 ? [r.score] : []) : [],
    );
    return scores.length ? [{ t, avg: scores.reduce((a, b) => a + b, 0) / scores.length }] : [];
  });
  return scored.sort((a, b) => a.avg - b.avg)[0]?.t ?? null;
}

/** 今日の記録をふまえた、明日のメニュー */
export function tomorrowMenu(all: PracticeRecord[], profile: VoiceProfile | null, can: (f: Feature) => boolean, now = new Date()): Task[] {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  return buildMenu(all, profile, can, d);
}
