// 記録の分析（画面どうしで共有する）

import type { ScaleRecord } from "./history";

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
