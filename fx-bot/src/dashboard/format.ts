// 表示の形をそろえる道具（ブラウザとテストの両方で使う。DOM も Node の機能も使わない）
//   時刻はすべて日本時間で表示する

const JST_OFFSET = 9 * 3600_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
/** 表示用のマイナス記号（ハイフンより読みやすい） */
export const MINUS = "\u2212";

const pad = (n: number) => String(n).padStart(2, "0");

function parts(t: number) {
  const d = new Date(t + JST_OFFSET);
  return { mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay() };
}

/** 12/21(月) 10:15 */
export function dateTime(t: number): string {
  const p = parts(t);
  return `${p.mo}/${p.d}(${WEEKDAYS[p.wd]}) ${pad(p.h)}:${pad(p.mi)}`;
}

/** 10:15 または 10:15:32 */
export function clock(t: number, seconds = false): string {
  const p = parts(t);
  return seconds ? `${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}` : `${pad(p.h)}:${pad(p.mi)}`;
}

/** 12/21 */
export function monthDay(t: number): string {
  const p = parts(t);
  return `${p.mo}/${p.d}`;
}

/** 今日なら 10:15、ほかの日なら 12/18(金) 10:15 */
export function smartTime(t: number, now: number): string {
  return monthDay(t) === monthDay(now) ? clock(t) : dateTime(t);
}

/** 3桁区切り */
export function grouped(n: number, digits = 0): string {
  return n.toLocaleString("ja-JP", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** +1,234円 / −1,234円 / 0円 */
export function signedYen(n: number): string {
  const r = Math.round(n);
  if (r === 0) return "0円";
  return `${r > 0 ? "+" : MINUS}${grouped(Math.abs(r))}円`;
}

/** 100,250円（残高など、符号をつけない金額） */
export function yen(n: number): string {
  const r = Math.round(n);
  return `${r < 0 ? MINUS : ""}${grouped(Math.abs(r))}円`;
}

/** 損益の向き（色分け用。色だけでなく符号もつける） */
export function tone(n: number): "profit" | "loss" | "" {
  const r = Math.round(n);
  return r > 0 ? "profit" : r < 0 ? "loss" : "";
}

export function price(n: number | null | undefined, decimals: number): string {
  return typeof n === "number" && Number.isFinite(n) ? n.toFixed(decimals) : "—";
}

/** +11.6 pips */
export function signedPips(n: number): string {
  const r = Math.round(n * 10) / 10;
  if (r === 0) return "0.0 pips";
  return `${r > 0 ? "+" : MINUS}${Math.abs(r).toFixed(1)} pips`;
}

/** 45秒 / 12分 / 1時間20分 / 3日4時間 */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}分`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}時間${m % 60}分` : `${h}時間`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}日${h % 24}時間` : `${d}日`;
}

/** たった今 / 3分前 / 2時間前 */
export function ago(ms: number): string {
  if (ms < 45_000) return "たった今";
  return `${duration(ms).replace(/(\d+[日時間分秒]+).*/u, "$1")}前`;
}

/** $0.43（小さい額は3桁） */
export function usd(n: number): string {
  return `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;
}

const ACTIONS: Record<string, string> = { BUY: "買い", SELL: "売り", HOLD: "様子見", CLOSE: "決済" };
export function actionLabel(action: string): string {
  return ACTIONS[action] ?? action;
}

export function sideLabel(side: string): string {
  return side === "SELL" ? "売り" : "買い";
}

export function triggerLabel(trigger?: string): string {
  if (trigger === "volatility") return "急な値動き";
  if (trigger === "bar") return "足の確定";
  return "";
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * きりのよい目盛り（min〜max を含む。0 も入る範囲なら 0 も目盛りになる）。
 * 目盛りの数が count + 2 本までに収まる、いちばん細かい刻みを選ぶ（上下の余白を少なくする）
 */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) {
    const pad = Math.max(100, Math.abs(max) * 0.2);
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  let step = 10 * mag;
  let lo = Math.floor(min / step + 1e-9);
  let hi = Math.ceil(max / step - 1e-9);
  for (const m of [0.5, 1, 2, 2.5, 5]) {
    const s = m * mag;
    const l = Math.floor(min / s + 1e-9);
    const h = Math.ceil(max / s - 1e-9);
    if (h - l <= count + 1) {
      step = s;
      lo = l;
      hi = h;
      break;
    }
  }
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) out.push(Number((i * step).toPrecision(12)) + 0); // + 0 で -0 を 0 に
  return out;
}

const TIME_STEPS = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 28 * DAY];

/** 時間の目盛り（日本時間のきりのよい時刻。週の目盛りは月曜） */
export function timeTicks(start: number, end: number, maxTicks = 6): { t: number; label: string }[] {
  const span = end - start;
  if (!(span > 0)) return [];
  const step = TIME_STEPS.find((s) => Math.floor(span / s) + 1 <= Math.max(2, maxTicks)) ?? 28 * DAY;
  // 1970-01-01 は木曜。週の目盛りは 4日ずらして月曜 0:00（日本時間）にそろえる
  const shift = step >= 7 * DAY ? 4 * DAY : 0;
  let t = Math.ceil((start + JST_OFFSET - shift) / step) * step - JST_OFFSET + shift;
  const out: { t: number; label: string }[] = [];
  for (; t <= end; t += step) {
    const p = parts(t);
    const label = step >= DAY || (p.h === 0 && p.mi === 0) ? monthDay(t) : clock(t);
    out.push({ t, label });
  }
  return out;
}

export type RangeKey = "today" | "week" | "month" | "all";
export const RANGES: { key: RangeKey; label: string }[] = [
  { key: "today", label: "今日" },
  { key: "week", label: "1週間" },
  { key: "month", label: "1か月" },
  { key: "all", label: "すべて" },
];

/** 期間の始まり。「すべて」は最初の取引を建てた時刻から */
export function rangeStart(key: RangeKey, now: number, dayStart: number, firstOpenedAt: number | null): number {
  if (key === "today") return dayStart;
  if (key === "week") return now - 7 * DAY;
  if (key === "month") return now - 30 * DAY;
  return firstOpenedAt ?? now - 7 * DAY;
}

/** 期間の中の取引を足し上げる（古い順） */
export function cumulative<T extends { closedAt: number; pnlJpy: number }>(trades: T[], from: number): (T & { cum: number })[] {
  let cum = 0;
  const out: (T & { cum: number })[] = [];
  for (const t of trades) {
    if (t.closedAt < from) continue;
    cum += t.pnlJpy;
    out.push({ ...t, cum });
  }
  return out;
}

/**
 * 損切り〜利確の間のどこにいるか（0 = 損切り、100 = 利確）。
 * 買いでも売りでも、左が損の側・右が益の側になるようにそろえる
 */
export function ladderPercent(side: "BUY" | "SELL", stopLoss: number, takeProfit: number, value: number): number {
  const span = side === "BUY" ? takeProfit - stopLoss : stopLoss - takeProfit;
  if (!(span > 0)) return 50;
  const p = side === "BUY" ? (value - stopLoss) / span : (stopLoss - value) / span;
  return clamp(p * 100, 0, 100);
}
