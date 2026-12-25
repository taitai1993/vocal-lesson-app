// 記録の分析（画面どうしで共有する）

import { dayKey, type LongToneRecord, type PracticeRecord, type ScaleRecord } from "./history";
import { patternIdFromName } from "./patterns";


/** 最近の音階練習から、ずれやすい音を探す */
export function weakNotes(recs: ScaleRecord[]) {
  const byNote = new Map<number, number[]>();
  for (const r of recs.slice(-20)) {
    for (const n of r.notes) {
      if (n.cents === null) continue;
      byNote.set(n.target, [...(byNote.get(n.target) ?? []), n.cents]);
    }
  }
  return [...byNote.entries()]
    .filter(([, cs]) => cs.length >= 2)
    .map(([midi, cs]) => ({
      midi,
      avg: cs.reduce((a, b) => a + b, 0) / cs.length,
      avgAbs: cs.reduce((a, b) => a + Math.abs(b), 0) / cs.length,
    }))
    .filter((w) => w.avgAbs > 10)
    .sort((a, b) => b.avgAbs - a.avgAbs)
    .slice(0, 3);
}

// ───────── 週間レポート用のまとめ ─────────


const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export interface WeeklySummary {
  days: {
    weekday: number;
    scaleCount: number;
    scaleAvg: number | null;
    scaleBest: number | null;
    longToneCount: number;
    longToneAvg: number | null;
    low: number | null;
    high: number | null;
  }[];
  patterns: { patternId: string; count: number }[];
  longTone: { accuracy: number; stability: number; sustain: number; drift: number | null } | null;
  weakNotes: { midi: number; avgCents: number }[];
  prevWeek: { sessions: number; scaleAvg: number | null } | null;
}

/** 今日までの7日間の練習をまとめる（サーバーに送るのは、この数字だけ） */
export function weeklySummary(all: PracticeRecord[], now = new Date()): WeeklySummary {
  const keys: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    keys.push(dayKey(d.toISOString()));
  }
  const days = keys.map((k) => {
    const recs = all.filter((r) => dayKey(r.at) === k);
    const scale = recs.filter((r) => r.type === "scale").map((r) => r.score);
    const lt = recs.filter((r) => r.type === "longtone").map((r) => r.score);
    const ranges = recs.filter((r) => r.type === "range");
    const [y, m, d] = k.split("-").map(Number);
    return {
      weekday: new Date(y, m - 1, d).getDay(),
      scaleCount: scale.length,
      scaleAvg: avg(scale),
      scaleBest: scale.length ? Math.max(...scale) : null,
      longToneCount: lt.length,
      longToneAvg: avg(lt),
      low: ranges.length ? Math.min(...ranges.map((r) => r.low)) : null,
      high: ranges.length ? Math.max(...ranges.map((r) => r.high)) : null,
    };
  });

  const inWeek = all.filter((r) => keys.includes(dayKey(r.at)));
  const counts = new Map<string, number>();
  for (const r of inWeek) {
    if (r.type !== "scale") continue;
    const id = patternIdFromName(r.pattern);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const lts = inWeek.filter((r): r is LongToneRecord => r.type === "longtone");
  const drifts = lts.map((r) => r.drift).filter((d): d is number => d !== null);
  const longTone = lts.length
    ? {
        accuracy: avg(lts.map((r) => r.accuracy))!,
        stability: avg(lts.map((r) => r.stability))!,
        sustain: avg(lts.map((r) => r.sustain))!,
        drift: avg(drifts),
      }
    : null;

  const scaleAll = all.filter((r): r is ScaleRecord => r.type === "scale");
  const weak = weakNotes(scaleAll).map((w) => ({ midi: w.midi, avgCents: Math.max(-600, Math.min(600, Math.round(w.avg))) }));

  // 先週（8〜14日前）
  const start = new Date(now);
  start.setDate(start.getDate() - 13);
  start.setHours(0, 0, 0, 0);
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - 6);
  weekStart.setHours(0, 0, 0, 0);
  const prev = all.filter((r) => {
    const t = new Date(r.at).getTime();
    return t >= start.getTime() && t < weekStart.getTime() && r.type !== "range";
  });
  const prevScale = prev.filter((r) => r.type === "scale").map((r) => r.score);

  return {
    days,
    patterns: [...counts.entries()].map(([patternId, count]) => ({ patternId, count })),
    longTone,
    weakNotes: weak,
    prevWeek: prev.length ? { sessions: prev.length, scaleAvg: avg(prevScale) } : null,
  };
}

/** 練習した日が今日（または昨日）まで何日続いているか */
export function streakDays(days: Set<string>, now = new Date()): number {
  const d = new Date(now);
  if (!days.has(dayKey(d.toISOString()))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (days.has(dayKey(d.toISOString()))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

/** 同じ練習の、はじめの3回と最近の3回の平均点。6回たまるまでは比べられないので null */
export function growth(scores: number[]): { first: number; recent: number } | null {
  if (scores.length < 6) return null;
  const avg3 = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
  return { first: avg3(scores.slice(0, 3)), recent: avg3(scores.slice(-3)) };
}
