// ローソク足の取得・まとめ
//   GMO の KLine は「日本時間 朝6:00 で日付が切り替わる」1日ぶんずつしか取れないので、日付ごとに取ってつなげる

import { GmoApiError, type GmoClient } from "../gmo/client.js";
import type { KlineInterval, PriceType } from "../gmo/types.js";
import { log } from "../util/log.js";
import { DAY, MINUTE, gmoKlineDate, gmoKlineWeekday } from "../util/time.js";

export interface Candle {
  time: number; // 足の始まりの時刻（ミリ秒）
  open: number;
  high: number;
  low: number;
  close: number;
}

/** YYYYMMDD で取れる足（このツールで使う足） */
export type BaseInterval = "1min" | "5min" | "10min" | "15min" | "30min" | "1hour";
export const BASE_INTERVALS: BaseInterval[] = ["1min", "5min", "10min", "15min", "30min", "1hour"];

const MINUTES: Record<string, number> = {
  "1min": 1,
  "5min": 5,
  "10min": 10,
  "15min": 15,
  "30min": 30,
  "1hour": 60,
  "2hour": 120,
  "4hour": 240,
  "8hour": 480,
  "12hour": 720,
  "1day": 1440,
};

export function intervalMinutes(interval: string): number {
  const m = MINUTES[interval];
  if (!m) throw new Error(`足の種類が正しくありません: ${interval}`);
  return m;
}

export function intervalMs(interval: string): number {
  return intervalMinutes(interval) * MINUTE;
}

/** 表示用 "15分足" / "1時間足" */
export function intervalLabel(interval: string): string {
  const m = intervalMinutes(interval);
  return m % 1440 === 0 ? `${m / 1440}日足` : m % 60 === 0 ? `${m / 60}時間足` : `${m}分足`;
}

/** 確定した足だけ（始まり + 足の長さ ≦ 現在） */
export function closedCandles(candles: Candle[], ms: number, now: number): Candle[] {
  return candles.filter((c) => c.time + ms <= now);
}

/** つなげて重複を除き、時刻順に並べる（同じ時刻なら後ろのリストを優先） */
export function mergeCandles(...lists: Candle[][]): Candle[] {
  const map = new Map<number, Candle>();
  for (const list of lists) for (const c of list) map.set(c.time, c);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

/**
 * 足をまとめる（例: 15分足 → 1時間足）。境界は UTC の時刻で区切る（日本時間でも同じ区切りになる）。
 * 元の足がまとまりの終わりまで届いていない最後のまとまり（未完成）は除く。
 */
export function aggregate(candles: Candle[], sourceMs: number, targetMs: number): Candle[] {
  if (targetMs === sourceMs) return candles.slice();
  if (targetMs < sourceMs || targetMs % sourceMs !== 0) throw new Error("まとめる先の足は元の足の整数倍にしてください");
  const out: Candle[] = [];
  let cur: Candle | null = null;
  for (const c of candles) {
    const start = Math.floor(c.time / targetMs) * targetMs;
    if (!cur || cur.time !== start) {
      if (cur) out.push(cur);
      cur = { time: start, open: c.open, high: c.high, low: c.low, close: c.close };
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
    }
  }
  if (cur) {
    const last = candles[candles.length - 1];
    const complete = last.time + sourceMs >= cur.time + targetMs;
    if (complete) out.push(cur);
  }
  return out;
}

/** GMO の1日ぶん（朝6:00区切り）を取る。土日の日付（市場が閉まっている）は取らずに空を返す */
export async function fetchDay(
  gmo: GmoClient,
  symbol: string,
  priceType: PriceType,
  interval: BaseInterval,
  at: number,
): Promise<Candle[]> {
  const wd = gmoKlineWeekday(at);
  if (wd === 0 || wd === 6) return [];
  try {
    const rows = await gmo.klines(symbol, priceType, interval as KlineInterval, gmoKlineDate(at));
    return rows.map((r) => ({ time: r.openTime, open: r.open, high: r.high, low: r.low, close: r.close }));
  } catch (e) {
    // まだ始まっていない日付などは 404 が返る
    if (e instanceof GmoApiError && e.code === "HTTP_404") return [];
    throw e;
  }
}

/** 期間 [from, to) の足を取る（バックテスト用） */
export async function fetchRange(
  gmo: GmoClient,
  symbol: string,
  priceType: PriceType,
  interval: BaseInterval,
  from: number,
  to: number,
  onDay?: (date: string, count: number) => void,
): Promise<Candle[]> {
  let all: Candle[] = [];
  for (let t = from; t < to + DAY; t += DAY) {
    const date = gmoKlineDate(t);
    const rows = await fetchDay(gmo, symbol, priceType, interval, t);
    onDay?.(date, rows.length);
    all = mergeCandles(all, rows);
  }
  return all.filter((c) => c.time >= from && c.time < to);
}

/** 直近の確定足を count 本以上そろえる（さかのぼるのは最大 maxDays 日） */
export async function fetchRecent(
  gmo: GmoClient,
  symbol: string,
  priceType: PriceType,
  interval: BaseInterval,
  count: number,
  now: number,
  maxDays = 40,
): Promise<Candle[]> {
  const ms = intervalMs(interval);
  let all: Candle[] = [];
  for (let i = 0; i < maxDays; i++) {
    const rows = await fetchDay(gmo, symbol, priceType, interval, now - i * DAY);
    all = mergeCandles(rows, all);
    if (closedCandles(all, ms, now).length >= count) break;
  }
  return closedCandles(all, ms, now);
}

/** 監視中に使う足の入れ物。足が確定するたびに refresh() で取り直す */
export class CandleFeed {
  candles: Candle[] = [];
  private readonly ms: number;

  constructor(
    private readonly gmo: GmoClient,
    private readonly symbol: string,
    private readonly interval: BaseInterval,
    private readonly keep = 2000,
  ) {
    this.ms = intervalMs(interval);
  }

  async init(minCount: number, now: number): Promise<void> {
    this.candles = (await fetchRecent(this.gmo, this.symbol, "BID", this.interval, minCount, now)).slice(-this.keep);
    log.info(`過去の足を読み込みました: ${this.candles.length}本（${intervalLabel(this.interval)}）`);
  }

  /** 直近に確定しているはずの足の始まりの時刻 */
  expectedLastClosed(now: number): number {
    return Math.floor(now / this.ms) * this.ms - this.ms;
  }

  lastClosedTime(): number {
    return this.candles.length ? this.candles[this.candles.length - 1].time : 0;
  }

  /** 最新の足を取り直す。直近の確定足がそろっていれば true */
  async refresh(now: number): Promise<boolean> {
    const expected = this.expectedLastClosed(now);
    // 朝6:00の直後は、直前の足が前日の日付に入っているので、その日付も取る
    const times = new Set([gmoKlineDate(expected), gmoKlineDate(now)]);
    let merged = this.candles;
    for (const date of times) {
      const at = date === gmoKlineDate(now) ? now : expected;
      merged = mergeCandles(merged, await fetchDay(this.gmo, this.symbol, "BID", this.interval, at));
    }
    this.candles = closedCandles(merged, this.ms, now).slice(-this.keep);
    return this.lastClosedTime() >= expected;
  }
}
