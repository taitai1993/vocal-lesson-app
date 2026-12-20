// 戦略（売買の判断をする部分）の共通の型

import type { Side } from "../gmo/types.js";
import type { Candle } from "../market/candles.js";

export type Action = "BUY" | "SELL" | "HOLD" | "CLOSE";

export interface Decision {
  action: Action;
  /** 確信度 0〜100 */
  confidence: number;
  /** BUY / SELL のときの損切り・利確の価格 */
  stopLoss?: number;
  takeProfit?: number;
  reason: string;
  marketView?: string;
  source: "ai" | "technical";
  /** AI の呼び出しに失敗したときなど（このとき action は HOLD） */
  error?: string;
  /** AI の使用量 */
  usage?: { model: string; inputTokens: number; outputTokens: number; costUsd?: number };
}

/** 売買する足の指標（最新の確定足の値） */
export interface IndicatorSet {
  time: number;
  close: number;
  ema20: number;
  ema50: number;
  ema200: number;
  rsi14: number;
  atr14: number;
  macd: number;
  macdSignal: number;
  macdHist: number;
  bbUpper: number;
  bbMid: number;
  bbLower: number;
  adx14: number;
  plusDi: number;
  minusDi: number;
}

/** 上位足の指標 */
export interface HigherIndicatorSet {
  time: number;
  close: number;
  ema20: number;
  ema50: number;
  rsi14: number;
  atr14: number;
}

export interface PositionView {
  side: Side;
  units: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  openedAt: number;
  unrealizedJpy: number;
  unrealizedPips: number;
}

export interface DecisionMemo {
  time: number;
  action: Action;
  confidence: number;
  reason: string;
}

export interface MarketSnapshot {
  symbol: string;
  now: number;
  trigger: "bar" | "volatility";
  timeframe: string;
  higherTimeframe: string;
  /** 売買する足（Bid・確定足のみ・古い順） */
  candles: Candle[];
  /** 上位足（確定足のみ・古い順） */
  higherCandles: Candle[];
  bid: number;
  ask: number;
  spreadPips: number;
  pipSize: number;
  /** 価格の小数点以下の桁数（表示用） */
  priceDecimals: number;
  ind: IndicatorSet;
  indPrev: IndicatorSet;
  higher: HigherIndicatorSet;
  position: PositionView | null;
  todayPnlJpy: number;
  consecutiveLosses: number;
  recentDecisions: DecisionMemo[];
  limits: { minStopPips: number; maxStopPips: number; minRiskReward: number; minConfidence: number };
  /** 往復（新規＋決済）の API 手数料を pips に直したもの */
  roundTripFeePips: number;
}

export interface Strategy {
  readonly name: string;
  decide(snapshot: MarketSnapshot): Promise<Decision>;
}
