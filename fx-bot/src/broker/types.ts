// 注文を出す部分（ブローカー）の共通の型
//   - PaperBroker: 本物のレートを使って、注文したことにする（お金は動かない）
//   - LiveBroker : GMOコインに本当に注文する

import type { Side } from "../gmo/types.js";
import { roundToStep, splitSymbol } from "../util/num.js";

/** いまのレート（監視している通貨ペア ＋ 円への換算に使う全通貨ペア） */
export interface Quote {
  symbol: string;
  bid: number;
  ask: number;
  time: number;
  rates: Map<string, { bid: number; ask: number }>;
}

export interface PositionLeg {
  positionId: number;
  size: number;
}

/** Bot が管理しているポジション */
export interface BotPosition {
  id: string;
  symbol: string;
  side: Side;
  units: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  openedAt: number;
  /** 本番: GMO の建玉（成行注文が分かれて約定すると複数になる） */
  legs?: PositionLeg[];
  /** 本番: 損切り・利確の OCO 注文の親注文ID */
  protectOrderIds?: number[];
  reason?: string;
  /** 本番: 決済注文を送ったが結果を確かめきれていないときの決済理由（次の見回りで使う） */
  closingReason?: string;
  /** 新規の約定でかかった手数料（円・プラスの値）。決済時の損益から差し引く */
  openFeeJpy?: number;
}

/** 本番: 送ったが結果を確かめきれていない新規注文（通信が切れたときなど。次の見回りで建玉と照らし合わせる） */
export interface PendingEntry {
  clientOrderId: string;
  side: Side;
  units: number;
  stopDistance: number;
  takeDistance: number;
  reason: string;
  time: number;
  /** GMO の注文ID（応答を受け取れたときだけ） */
  orderId?: number;
}

export interface ClosedTrade {
  id: string;
  symbol: string;
  side: Side;
  units: number;
  entryPrice: number;
  exitPrice: number;
  openedAt: number;
  closedAt: number;
  /** 損益（円）。本番は手数料・スワップ込みの受渡金額 */
  pnlJpy: number;
  exitReason: string;
}

export interface OpenRequest {
  side: Side;
  units: number;
  /** 約定価格から損切り・利確までの値幅（価格の差） */
  stopDistance: number;
  takeDistance: number;
  reason: string;
}

export interface Broker {
  readonly mode: "paper" | "live";
  /** 起動時の準備（本番は実際の建玉との突き合わせ） */
  init(quote: Quote | null): Promise<void>;
  positions(): BotPosition[];
  open(req: OpenRequest, quote: Quote): Promise<BotPosition | null>;
  close(pos: BotPosition, reason: string, quote: Quote): Promise<ClosedTrade | null>;
  /** レートが届くたびに呼ぶ（ペーパーは損切り・利確の判定） */
  onTick(quote: Quote): Promise<ClosedTrade[]>;
  /** 定期的に呼ぶ（本番は建玉の突き合わせ・守りの注文の確認） */
  sync(quote: Quote): Promise<ClosedTrade[]>;
  /** 資金（円）。分からなければ null */
  equityJpy(quote: Quote): Promise<number | null>;
  /** 含み損益（円）の見積もり */
  unrealizedJpy(quote: Quote): number;
  /** 結果を確かめ中の新規注文の数（あるうちは新しい注文を出さない） */
  pendingCount(): number;
}

/** 決済通貨（USD_JPY なら JPY）1単位が何円か */
export function quoteToJpy(symbol: string, rates: Quote["rates"]): number {
  const [, quote] = splitSymbol(symbol);
  if (quote === "JPY") return 1;
  const r = rates.get(`${quote}_JPY`);
  if (!r) throw new Error(`${quote} を円に換算するレート（${quote}_JPY）が見つかりません`);
  return (r.bid + r.ask) / 2;
}

/**
 * API 手数料（円）。約定金額（数量 × 価格 × 円換算レート）× 手数料率。
 * 例: ドル円 1,000通貨 × 150円 × 0.002% = 3円
 */
export function apiFeeJpy(units: number, price: number, toJpy: number, feeRate: number): number {
  return units * price * toJpy * feeRate;
}

/** 損益（円） */
export function pnlJpy(side: Side, entry: number, exit: number, units: number, toJpy: number): number {
  const diff = side === "BUY" ? exit - entry : entry - exit;
  return diff * units * toJpy;
}

/** 約定価格から損切り・利確の価格を決める（呼値にそろえる） */
export function protectivePrices(side: Side, entry: number, stopDistance: number, takeDistance: number, tickSize: number) {
  if (side === "BUY") {
    return {
      stopLoss: roundToStep(entry - stopDistance, tickSize, "floor"),
      takeProfit: roundToStep(entry + takeDistance, tickSize, "ceil"),
    };
  }
  return {
    stopLoss: roundToStep(entry + stopDistance, tickSize, "ceil"),
    takeProfit: roundToStep(entry - takeDistance, tickSize, "floor"),
  };
}

/** いまのレートで決済したときの価格（買いは Bid で売る、売りは Ask で買い戻す） */
export function exitPriceOf(side: Side, quote: Quote): number {
  return side === "BUY" ? quote.bid : quote.ask;
}

export const opposite = (side: Side): Side => (side === "BUY" ? "SELL" : "BUY");
