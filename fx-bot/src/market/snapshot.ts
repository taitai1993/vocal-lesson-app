// 判断に使う「いまの相場」のまとめ（本番・ペーパー・バックテストで共通）

import type { DecisionMemo, HigherIndicatorSet, IndicatorSet, MarketSnapshot, PositionView } from "../strategy/types.js";
import { aggregate, intervalMs, type Candle } from "./candles.js";
import { adx, atr, bollinger, ema, macd, rsi } from "./indicators.js";

/** 指標の計算に使う足の本数（EMA200 が落ち着くのに十分な量） */
export const INDICATOR_WINDOW = 600;
/** 判断を始めるのに最低限ほしい足の本数 */
export const MIN_CANDLES = 220;

export function indicatorsOf(candles: Candle[]): { latest: IndicatorSet; prev: IndicatorSet } {
  const w = candles.slice(-INDICATOR_WINDOW);
  const closes = w.map((c) => c.close);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const e200 = ema(closes, 200);
  const r = rsi(closes, 14);
  const a = atr(w, 14);
  const m = macd(closes);
  const bb = bollinger(closes, 20, 2);
  const d = adx(w, 14);
  const at = (i: number): IndicatorSet => ({
    time: w[i]?.time ?? NaN,
    close: closes[i] ?? NaN,
    ema20: e20[i] ?? NaN,
    ema50: e50[i] ?? NaN,
    ema200: e200[i] ?? NaN,
    rsi14: r[i] ?? NaN,
    atr14: a[i] ?? NaN,
    macd: m.line[i] ?? NaN,
    macdSignal: m.signal[i] ?? NaN,
    macdHist: m.hist[i] ?? NaN,
    bbUpper: bb.upper[i] ?? NaN,
    bbMid: bb.mid[i] ?? NaN,
    bbLower: bb.lower[i] ?? NaN,
    adx14: d.adx[i] ?? NaN,
    plusDi: d.plusDi[i] ?? NaN,
    minusDi: d.minusDi[i] ?? NaN,
  });
  return { latest: at(w.length - 1), prev: at(w.length - 2) };
}

export function higherIndicatorsOf(candles: Candle[]): HigherIndicatorSet {
  const closes = candles.map((c) => c.close);
  const i = candles.length - 1;
  return {
    time: candles[i]?.time ?? NaN,
    close: closes[i] ?? NaN,
    ema20: ema(closes, 20)[i] ?? NaN,
    ema50: ema(closes, 50)[i] ?? NaN,
    rsi14: rsi(closes, 14)[i] ?? NaN,
    atr14: atr(candles, 14)[i] ?? NaN,
  };
}

export interface SnapshotInput {
  symbol: string;
  now: number;
  trigger: "bar" | "volatility";
  timeframe: string;
  higherTimeframe: string;
  candles: Candle[];
  bid: number;
  ask: number;
  pipSize: number;
  priceDecimals: number;
  position: PositionView | null;
  todayPnlJpy: number;
  consecutiveLosses: number;
  recentDecisions: DecisionMemo[];
  limits: MarketSnapshot["limits"];
  /** API 手数料率（0.002% なら 0.00002）。AI に取引コストとして伝える */
  apiFeeRate?: number;
}

export function buildSnapshot(input: SnapshotInput): MarketSnapshot {
  const mainMs = intervalMs(input.timeframe);
  const higherMs = intervalMs(input.higherTimeframe);
  // 上位足は売買する足をまとめて作る（未完成の最後の足は含めない）
  const higherSource = input.candles.slice(-Math.max(INDICATOR_WINDOW, Math.ceil((higherMs / mainMs) * 120)));
  const higherCandles = aggregate(higherSource, mainMs, higherMs);
  const { latest, prev } = indicatorsOf(input.candles);
  return {
    symbol: input.symbol,
    now: input.now,
    trigger: input.trigger,
    timeframe: input.timeframe,
    higherTimeframe: input.higherTimeframe,
    candles: input.candles,
    higherCandles,
    bid: input.bid,
    ask: input.ask,
    spreadPips: Math.round(((input.ask - input.bid) / input.pipSize) * 10) / 10,
    pipSize: input.pipSize,
    priceDecimals: input.priceDecimals,
    ind: latest,
    indPrev: prev,
    higher: higherIndicatorsOf(higherCandles),
    position: input.position,
    todayPnlJpy: input.todayPnlJpy,
    consecutiveLosses: input.consecutiveLosses,
    recentDecisions: input.recentDecisions,
    limits: input.limits,
    // 手数料は 約定金額 × 率 なので、値幅に直すと 価格 × 率（新規と決済の2回分）
    roundTripFeePips: Math.round(((2 * ((input.bid + input.ask) / 2) * (input.apiFeeRate ?? 0)) / input.pipSize) * 10) / 10,
  };
}
