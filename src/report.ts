// 「先生に送る練習レポート」：この30日間の練習を1枚の画像にまとめる
// サーバーには送らず、スマホの中で画像を作る。名前や録音は入れない

import { weakNotes } from "./analysis";
import { dayKey, type LongToneRecord, type PracticeRecord, type RangeRecord, type ScaleRecord } from "./history";
import { labelJa } from "./notes";
import { shortName } from "./patterns";
import { shareOrDownload } from "./share";

const DAYS = 30;
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export interface MonthlyReport {
  days: { key: string; count: number; score: number | null }[]; // 古い日から30日分。score は音階練習の平均点
  practiceDays: number;
  sessions: number;
  scale: { count: number; first: number | null; second: number | null; best: number | null }; // 前半15日と後半15日の平均
  longTone: { count: number; accuracy: number; stability: number; sustain: number; drift: number | null } | null;
  range: { low: number; high: number } | null;
  weak: { midi: number; avg: number }[];
  patterns: { name: string; count: number }[];
}

export function monthlyReport(all: PracticeRecord[], now = new Date()): MonthlyReport {
  const keys = Array.from({ length: DAYS }, (_, i) => {
    const d = new Date(now);
    d.setDate(d.getDate() - (DAYS - 1 - i));
    return dayKey(d.toISOString());
  });
  const first = keys[0];
  const recs = all.filter((r) => dayKey(r.at) >= first && dayKey(r.at) <= keys[DAYS - 1]);
  // 声が入らなかった回は、点数の平均には入れない
  const scale = recs.filter((r): r is ScaleRecord => r.type === "scale" && r.score > 0);
  const lt = recs.filter((r): r is LongToneRecord => r.type === "longtone" && r.score > 0);
  const ranges = recs.filter((r): r is RangeRecord => r.type === "range");
  const practice = [...scale, ...lt];
  const half = keys[DAYS / 2];
  const days = keys.map((key) => ({
    key,
    count: practice.filter((r) => dayKey(r.at) === key).length,
    score: avg(scale.filter((r) => dayKey(r.at) === key).map((r) => r.score)),
  }));
  const counts = new Map<string, number>();
  for (const r of scale) counts.set(shortName(r.pattern), (counts.get(shortName(r.pattern)) ?? 0) + 1);
  return {
    days,
    practiceDays: days.filter((d) => d.count).length,
    sessions: practice.length,
    scale: {
      count: scale.length,
      first: avg(scale.filter((r) => dayKey(r.at) < half).map((r) => r.score)),
      second: avg(scale.filter((r) => dayKey(r.at) >= half).map((r) => r.score)),
      best: scale.length ? Math.max(...scale.map((r) => r.score)) : null,
    },
    longTone: lt.length
      ? {
          count: lt.length,
          accuracy: avg(lt.map((r) => r.accuracy))!,
          stability: avg(lt.map((r) => r.stability))!,
          sustain: avg(lt.map((r) => r.sustain))!,
          drift: avg(lt.map((r) => r.drift).filter((d): d is number => d !== null)),
        }
      : null,
    range: ranges.length ? { low: Math.min(...ranges.map((r) => r.low)), high: Math.max(...ranges.map((r) => r.high)) } : null,
    weak: weakNotes(scale).map((w) => ({ midi: w.midi, avg: Math.round(w.avg) })),
    patterns: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => ({ name, count })),
  };
}

// ───────── 画像を描く ─────────

const W = 1080;
const H = 1560;
const PAD = 70;
const FONT = 'system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif';
const TEXT = "#f1f5f9";
const MUTED = "#94a3b8";
const ACCENT = "#818cf8";
const PANEL = "#1e293b";

const md = (key: string) => `${Number(key.slice(5, 7))}/${Number(key.slice(8))}`;
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n)}`;

export function drawReport(r: MonthlyReport): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const text = (s: string, x: number, y: number, size: number, color = TEXT, weight = 700, align: CanvasTextAlign = "left", maxW = W - PAD * 2) => {
    let px = size;
    ctx.font = `${weight} ${px}px ${FONT}`;
    while (ctx.measureText(s).width > maxW && px > 18) ctx.font = `${weight} ${(px -= 2)}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(s, x, y);
  };
  const panel = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = PANEL;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 24);
    ctx.fill();
  };
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, W, H);

  text("練習レポート", PAD, 105, 56, TEXT, 800);
  text(`${md(r.days[0].key)} 〜 ${md(r.days[DAYS - 1].key)}（30日間）`, W - PAD, 102, 34, MUTED, 700, "right");

  // 数字3つ
  const sw = (W - PAD * 2 - 40) / 3;
  const { first, second, best } = r.scale;
  const stats: [string, string, string][] = [
    ["練習した日", `${r.practiceDays}日`, "30日のうち"],
    ["練習した回数", `${r.sessions}回`, `音階${r.scale.count}・ロングトーン${r.longTone?.count ?? 0}`],
    ["音階の平均点", second === null && first === null ? "–" : `${second ?? first}点`, first !== null && second !== null ? `前半${first}点 → 後半${second}点` : best === null ? "記録なし" : `最高${best}点`],
  ];
  stats.forEach(([label, value, sub], i) => {
    const x = PAD + i * (sw + 20);
    panel(x, 145, sw, 200);
    text(label, x + 24, 192, 27, MUTED);
    text(value, x + 24, 270, 64, TEXT, 800, "left", sw - 48);
    text(sub, x + 24, 318, 24, MUTED, 600, "left", sw - 40);
  });

  // 日ごとのグラフ（棒＝回数、線＝音階の平均点）
  const gx = PAD + 90;
  const gw = W - PAD * 2 - 90 - 30;
  const slot = gw / DAYS;
  const chart = (title: string, top: number, h: number) => {
    panel(PAD, top, W - PAD * 2, h);
    text(title, PAD + 24, top + 48, 28);
    return { y0: top + h - 56, gh: h - 135 };
  };
  const dates = (y: number) => {
    for (const i of [0, 7, 14, 21, 29]) text(md(r.days[i].key), gx + (i + 0.5) * slot, y + 36, 22, MUTED, 600, "center");
  };
  const gridline = (y: number, label: string) => {
    ctx.fillStyle = "#334155";
    ctx.fillRect(gx, y - 1, gw, 2);
    text(label, gx - 14, y + 8, 22, MUTED, 600, "right");
  };

  {
    const { y0, gh } = chart("日ごとの練習回数", 375, 290);
    const max = Math.max(4, ...r.days.map((d) => d.count));
    gridline(y0 - gh, String(max));
    gridline(y0, "0");
    r.days.forEach((d, i) => {
      if (!d.count) return;
      const bh = (d.count / max) * gh;
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.roundRect(gx + i * slot + 3, y0 - bh, slot - 6, bh, [5, 5, 0, 0]);
      ctx.fill();
    });
    dates(y0);
  }
  {
    const { y0, gh } = chart("音階練習の点数（1日の平均）", 695, 330);
    const y = (s: number) => y0 - (s / 100) * gh;
    for (const s of [0, 50, 100]) gridline(y(s), String(s));
    const pts = r.days.flatMap((d, i) => (d.score === null ? [] : [{ x: gx + (i + 0.5) * slot, y: y(d.score), s: d.score }]));
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    for (const p of pts) {
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
      ctx.fill();
    }
    const last = pts.at(-1);
    if (last) text(String(last.s), last.x, last.y - 18, 26, TEXT, 800, "center");
    else text("この期間の記録はありません", W / 2, y(50) - 14, 28, MUTED, 600, "center");
    dates(y0);
  }

  // 先生が見たい情報
  panel(PAD, 1055, W - PAD * 2, 400);
  const lt = r.longTone;
  const rows: [string, string][] = [
    ["出せた音域", r.range ? `${labelJa(r.range.low)} 〜 ${labelJa(r.range.high)}` : "記録なし"],
    ["ずれやすい音", r.weak.length ? r.weak.map((w) => `${labelJa(w.midi)}（${signed(w.avg)}）`).join("　") : r.scale.count ? "目立つものなし" : "記録なし"],
    ["ロングトーン", lt ? `正確さ${lt.accuracy}　安定度${lt.stability}　持続${lt.sustain}` : "記録なし"],
    ["　後半の音程", lt && lt.drift !== null ? `${signed(lt.drift)}セント${lt.drift <= -15 ? "（下がりやすい）" : lt.drift >= 15 ? "（上がりやすい）" : "（安定）"}` : "–"],
    ["よくした練習", r.patterns.length ? r.patterns.map((p) => `${p.name} ${p.count}回`).join("　") : "記録なし"],
  ];
  rows.forEach(([k, v], i) => {
    const y = 1122 + i * 72;
    text(k, PAD + 24, y, 29, MUTED);
    text(v, PAD + 270, y, 32, TEXT, 700, "left", W - PAD * 2 - 300);
  });

  text("ずれの単位はセント（100で半音）。＋は高め、−は低め。", PAD, 1500, 23, MUTED, 600);
  text("🎤 ボイトレ", W - PAD, 1500, 26, MUTED, 700, "right");
  return canvas;
}

export async function shareReport(r: MonthlyReport): Promise<"shared" | "downloaded" | "cancelled" | "failed"> {
  const blob = await new Promise<Blob | null>((ok) => drawReport(r).toBlob(ok, "image/png"));
  if (!blob) return "failed";
  const last = r.days[DAYS - 1].key.replaceAll("-", "");
  return shareOrDownload(new File([blob], `voitore-report-${last}.png`, { type: "image/png" }), "練習レポート");
}
