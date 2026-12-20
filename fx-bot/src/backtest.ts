// バックテスト：過去のローソク足で、戦略とリスク管理を動かしてみる
//   - 足の確定時に判断 → 次の足の始値で約定（買いは Ask、売りは Bid）
//   - 損切り・利確は足の高値・安値で判定（同じ足で両方に届いたら、損切りを先とみなす＝控えめな見積もり）
//   - 本番と同じリスク管理（確信度・損切り幅・時間帯・1日の損失上限・連敗の休止・週末前の決済）を通す
//   - API 手数料（新規・決済の約定ごと）は差し引く
//   - 急変動での判断し直しは再現しない。損切りのすべり（スリッページ）は含まない

import type { Config } from "./config.js";
import type { GmoClient } from "./gmo/client.js";
import type { Side, SymbolRule } from "./gmo/types.js";
import type { ClosedTrade } from "./broker/types.js";
import { apiFeeJpy, pnlJpy, protectivePrices } from "./broker/types.js";
import { fetchRange, intervalMs, type BaseInterval, type Candle } from "./market/candles.js";
import { buildSnapshot, MIN_CANDLES } from "./market/snapshot.js";
import { freshRiskState, RiskManager } from "./risk.js";
import type { DecisionMemo, PositionView, Strategy } from "./strategy/types.js";
import { decimalsOf, toPips } from "./util/num.js";
import { DAY } from "./util/time.js";

export interface BacktestData {
  bid: Candle[];
  ask: Candle[];
}

/** 判断に必要な過去の足（ウォームアップ）を含めて取る */
export async function loadBacktestData(
  gmo: GmoClient,
  symbol: string,
  interval: BaseInterval,
  from: number,
  to: number,
  onDay?: (date: string, count: number) => void,
): Promise<BacktestData> {
  const warmupDays = Math.ceil(((MIN_CANDLES + 400) * intervalMs(interval)) / DAY / 5) * 7 + 3;
  const start = from - warmupDays * DAY;
  const bid = await fetchRange(gmo, symbol, "BID", interval, start, to, onDay);
  const ask = await fetchRange(gmo, symbol, "ASK", interval, start, to);
  return { bid, ask };
}

interface SimPosition {
  side: Side;
  units: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  openedAt: number;
  id: string;
  openFeeJpy: number;
}

export interface BacktestResult {
  trades: ClosedTrade[];
  decisions: number;
  aiCalls: number;
  aiCostUsd: number;
  stoppedEarly?: string;
  initialBalanceJpy: number;
  finalBalanceJpy: number;
  equityCurve: { time: number; balance: number }[];
  bars: number;
}

export interface BacktestOptions {
  data: BacktestData;
  cfg: Config;
  strategy: Strategy;
  rule: SymbolRule;
  pipSize: number;
  from: number;
  to: number;
  /** 決済通貨を円に直すレート（円が後ろの通貨ペアは 1。それ以外は現在のレートで近似） */
  quoteToJpy: number;
  /** AI の呼び出し回数の上限（費用がかかるため） */
  maxAiCalls: number;
  onProgress?: (done: number, total: number) => void;
}

/** 足の中で損切り・利確に届いたか */
export function checkExit(pos: SimPosition, bid: Candle, ask: Candle): { price: number; reason: string } | null {
  if (pos.side === "BUY") {
    // 買いの決済は Bid で売る
    if (bid.open <= pos.stopLoss) return { price: bid.open, reason: "損切り（窓開け）" };
    if (bid.open >= pos.takeProfit) return { price: bid.open, reason: "利確" };
    if (bid.low <= pos.stopLoss) return { price: pos.stopLoss, reason: "損切り" };
    if (bid.high >= pos.takeProfit) return { price: pos.takeProfit, reason: "利確" };
  } else {
    // 売りの決済は Ask で買い戻す
    if (ask.open >= pos.stopLoss) return { price: ask.open, reason: "損切り（窓開け）" };
    if (ask.open <= pos.takeProfit) return { price: ask.open, reason: "利確" };
    if (ask.high >= pos.stopLoss) return { price: pos.stopLoss, reason: "損切り" };
    if (ask.low <= pos.takeProfit) return { price: pos.takeProfit, reason: "利確" };
  }
  return null;
}

export async function runBacktest(o: BacktestOptions): Promise<BacktestResult> {
  const { cfg, rule, pipSize, strategy } = o;
  const ms = intervalMs(cfg.timeframe);
  const tick = Number(rule.tickSize);
  const dec = decimalsOf(rule.tickSize);
  const askByTime = new Map(o.data.ask.map((c) => [c.time, c]));
  const bid = o.data.bid;
  const risk = new RiskManager(cfg, freshRiskState(o.from), pipSize, null);
  const limits = { minStopPips: cfg.risk.minStopPips, maxStopPips: cfg.risk.maxStopPips, minRiskReward: cfg.risk.minRiskReward, minConfidence: cfg.risk.minConfidence };
  const feeRate = cfg.apiFeePercent / 100;

  let balance = cfg.paper.initialBalanceJpy;
  let pos: SimPosition | null = null;
  let pendingEntry: { side: Side; units: number; stopDistance: number; takeDistance: number } | null = null;
  let pendingClose = false;
  let decisions = 0;
  let aiCalls = 0;
  let aiCostUsd = 0;
  let stoppedEarly: string | undefined;
  let nextId = 1;
  const trades: ClosedTrade[] = [];
  const equityCurve: { time: number; balance: number }[] = [];
  let recent: DecisionMemo[] = [];

  const close = (price: number, reason: string, time: number) => {
    if (!pos) return;
    const fees = pos.openFeeJpy + apiFeeJpy(pos.units, price, o.quoteToJpy, feeRate);
    const pnl = pnlJpy(pos.side, pos.entryPrice, price, pos.units, o.quoteToJpy) - fees;
    balance += pnl;
    trades.push({ id: pos.id, symbol: cfg.symbol, side: pos.side, units: pos.units, entryPrice: pos.entryPrice, exitPrice: price, openedAt: pos.openedAt, closedAt: time, pnlJpy: pnl, exitReason: reason });
    equityCurve.push({ time, balance });
    risk.onTradeClosed(pnl, time);
    if (!risk.state.haltedReason && risk.dailyLossHit(0)) risk.halt("1日の損失上限");
    pos = null;
  };

  const start = Math.max(MIN_CANDLES, bid.findIndex((c) => c.time >= o.from));
  if (bid.findIndex((c) => c.time >= o.from) < 0) throw new Error("指定した期間の足がありません");
  const total = bid.length - start;

  for (let i = start; i < bid.length; i++) {
    const b = bid[i];
    const a = askByTime.get(b.time);
    if (!a) continue;
    const closeTime = b.time + ms;
    risk.rollDay(b.time);

    // 1. 前の足で決めた注文を、この足の始値で約定させる
    if (pendingClose && pos) {
      close(pos.side === "BUY" ? b.open : a.open, "判断による決済", b.time);
    }
    pendingClose = false;
    if (pendingEntry && !pos) {
      const price = pendingEntry.side === "BUY" ? a.open : b.open;
      const { stopLoss, takeProfit } = protectivePrices(pendingEntry.side, price, pendingEntry.stopDistance, pendingEntry.takeDistance, tick);
      pos = {
        side: pendingEntry.side,
        units: pendingEntry.units,
        entryPrice: price,
        stopLoss,
        takeProfit,
        openedAt: b.time,
        id: `bt-${nextId++}`,
        openFeeJpy: apiFeeJpy(pendingEntry.units, price, o.quoteToJpy, feeRate),
      };
    }
    pendingEntry = null;

    // 2. この足の中で損切り・利確に届いたか
    if (pos) {
      const exit = checkExit(pos, b, a);
      if (exit) close(exit.price, exit.reason, closeTime);
    }

    // 3. 足が確定した時点での安全装置
    risk.rollDay(closeTime);
    if (pos) {
      const exitNow = pos.side === "BUY" ? b.close : a.close;
      const unreal = pnlJpy(pos.side, pos.entryPrice, exitNow, pos.units, o.quoteToJpy);
      if (risk.dailyLossHit(unreal)) {
        risk.halt("1日の損失上限");
        close(exitNow, "1日の損失上限に達したため決済", closeTime);
      } else if (risk.isCloseAllTime(closeTime)) {
        close(exitNow, "週末前の決済", closeTime);
      }
    }
    o.onProgress?.(i - start + 1, total);
    if (i === bid.length - 1) break; // 最後の足では新しく判断しない

    // 4. 判断（本番と同じく、新規注文できないときは判断しない）
    if (!pos && risk.entryBlockedReason(closeTime)) continue;
    if (strategy.name === "ai" && aiCalls >= o.maxAiCalls) {
      stoppedEarly = `AI の呼び出し回数の上限（${o.maxAiCalls}回）に達したため、${new Date(closeTime).toISOString()} で打ち切りました`;
      break;
    }
    const view: PositionView | null = pos
      ? {
          side: pos.side,
          units: pos.units,
          entryPrice: pos.entryPrice,
          stopLoss: pos.stopLoss,
          takeProfit: pos.takeProfit,
          openedAt: pos.openedAt,
          unrealizedJpy: pnlJpy(pos.side, pos.entryPrice, pos.side === "BUY" ? b.close : a.close, pos.units, o.quoteToJpy),
          unrealizedPips: toPips(pos.side === "BUY" ? b.close - pos.entryPrice : pos.entryPrice - a.close, pipSize),
        }
      : null;
    const snapshot = buildSnapshot({
      symbol: cfg.symbol,
      now: closeTime,
      trigger: "bar",
      timeframe: cfg.timeframe,
      higherTimeframe: cfg.higherTimeframe,
      candles: bid.slice(Math.max(0, i - 1999), i + 1),
      bid: b.close,
      ask: a.close,
      pipSize,
      priceDecimals: dec,
      position: view,
      todayPnlJpy: risk.state.realizedJpy,
      consecutiveLosses: risk.state.consecutiveLosses,
      recentDecisions: recent.slice(0, 5),
      limits,
      apiFeeRate: feeRate,
    });
    const d = await strategy.decide(snapshot);
    decisions += 1;
    if (strategy.name === "ai") {
      aiCalls += 1;
      aiCostUsd += d.usage?.costUsd ?? 0;
    }
    if (!d.error) recent = [{ time: closeTime, action: d.action, confidence: d.confidence, reason: d.reason.slice(0, 200) }, ...recent].slice(0, 10);

    if (pos) {
      if (d.action === "CLOSE") pendingClose = true;
      continue;
    }
    if (d.action !== "BUY" && d.action !== "SELL") continue;
    const v = risk.checkEntry(d, snapshot, 0, 0, closeTime);
    if (!v.ok) continue;
    const size = risk.units(v.stopDistance, balance, o.quoteToJpy, rule);
    if (!size.units) continue;
    pendingEntry = { side: d.action, units: size.units, stopDistance: v.stopDistance, takeDistance: v.takeDistance };
  }

  // 最後まで残ったポジションは、最後の終値で決済したことにする
  const last = bid[bid.length - 1];
  const lastAsk = last ? askByTime.get(last.time) : undefined;
  if (pos && last && lastAsk) {
    const p = pos as SimPosition;
    close(p.side === "BUY" ? last.close : lastAsk.close, "期間の終わり", last.time + ms);
  }

  return {
    trades,
    decisions,
    aiCalls,
    aiCostUsd,
    stoppedEarly,
    initialBalanceJpy: cfg.paper.initialBalanceJpy,
    finalBalanceJpy: balance,
    equityCurve,
    bars: total,
  };
}

export interface BacktestSummary {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netJpy: number;
  grossProfitJpy: number;
  grossLossJpy: number;
  profitFactor: number;
  avgWinJpy: number;
  avgLossJpy: number;
  maxDrawdownJpy: number;
  maxLosingStreak: number;
  returnPct: number;
}

export function summarize(r: BacktestResult): BacktestSummary {
  const wins = r.trades.filter((t) => t.pnlJpy > 0);
  const losses = r.trades.filter((t) => t.pnlJpy <= 0);
  const grossProfit = wins.reduce((s, t) => s + t.pnlJpy, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.pnlJpy, 0);
  let peak = r.initialBalanceJpy;
  let balance = r.initialBalanceJpy;
  let maxDd = 0;
  let streak = 0;
  let maxStreak = 0;
  for (const t of r.trades) {
    balance += t.pnlJpy;
    peak = Math.max(peak, balance);
    maxDd = Math.max(maxDd, peak - balance);
    streak = t.pnlJpy <= 0 ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  const net = r.finalBalanceJpy - r.initialBalanceJpy;
  return {
    trades: r.trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: r.trades.length ? wins.length / r.trades.length : 0,
    netJpy: net,
    grossProfitJpy: grossProfit,
    grossLossJpy: grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    avgWinJpy: wins.length ? grossProfit / wins.length : 0,
    avgLossJpy: losses.length ? -grossLoss / losses.length : 0,
    maxDrawdownJpy: maxDd,
    maxLosingStreak: maxStreak,
    returnPct: (net / r.initialBalanceJpy) * 100,
  };
}
