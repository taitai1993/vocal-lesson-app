// テスト用の道具：設定・レート・合成したローソク足・GMO の偽物（約定をまねる取引所）

import { deepMerge, DEFAULT_CONFIG, validateConfig, type Config } from "../src/config.js";
import type { Quote } from "../src/broker/types.js";
import { GmoApiError, GmoNetworkError } from "../src/gmo/client.js";
import type {
  Assets,
  CloseOrderRequest,
  Execution,
  NewOrderRequest,
  OpenPosition,
  OrderInfo,
  Side,
  SymbolRule,
} from "../src/gmo/types.js";
import type { CandleSource, MarketSource } from "../src/bot.js";
import type { MarketStatus, Ticker } from "../src/gmo/types.js";
import type { Candle } from "../src/market/candles.js";
import type { Decision, MarketSnapshot, Strategy } from "../src/strategy/types.js";
import { setLogQuiet } from "../src/util/log.js";

if (process.env.FXBOT_TEST_LOG !== "1") setLogQuiet(true);

export const RULE: SymbolRule = { symbol: "USD_JPY", tickSize: "0.001", minOpenOrderSize: 100, maxOrderSize: 500000, sizeStep: 1 };

/** 2026-12-16（水）10:00 日本時間 */
export const WED_10_JST = Date.UTC(2026, 11, 16, 1, 0, 0);

export function testConfig(overrides: unknown = {}): Config {
  return validateConfig(deepMerge(DEFAULT_CONFIG, overrides));
}

export function quote(bid: number, ask: number, time = WED_10_JST, symbol = "USD_JPY"): Quote {
  return { symbol, bid, ask, time, rates: new Map([[symbol, { bid, ask }]]) };
}

/** 決まった形のローソク足（なだらかな波＋小さなゆらぎ）。最後の足の始まりが lastTime */
export function syntheticCandles(count: number, lastTime: number, intervalMs = 15 * 60_000, base = 150): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const time = lastTime - (count - 1 - i) * intervalMs;
    const mid = base + Math.sin(i / 25) * 0.5 + Math.sin(i / 7) * 0.08 + i * 0.0005;
    const open = Number((mid - 0.01).toFixed(3));
    const close = Number((mid + 0.01 * Math.cos(i)).toFixed(3));
    const high = Number((Math.max(open, close) + 0.03).toFixed(3));
    const low = Number((Math.min(open, close) - 0.03).toFixed(3));
    out.push({ time, open, high, low, close });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 監視ループ用の偽物：相場・足・戦略
// ---------------------------------------------------------------------------

const M15 = 15 * 60_000;

export class FakeMarket implements MarketSource {
  status_: MarketStatus = "OPEN";
  bid = 150.0;
  ask = 150.004;
  async status() {
    return this.status_;
  }
  async tickers(): Promise<Ticker[]> {
    return [{ symbol: "USD_JPY", bid: this.bid, ask: this.ask, status: "OPEN", timestamp: "" }];
  }
  set(bid: number) {
    this.bid = bid;
    this.ask = Number((bid + 0.004).toFixed(3));
  }
}

export class FakeFeed implements CandleSource {
  candles: Candle[];
  refreshes = 0;
  constructor(now: number) {
    this.candles = syntheticCandles(700, Math.floor(now / M15) * M15 - M15);
  }
  async init() {}
  async refresh() {
    this.refreshes += 1;
    return true;
  }
  expectedLastClosed(now: number) {
    return Math.floor(now / M15) * M15 - M15;
  }
}

/** 決めた順に判断を返す戦略 */
export class ScriptedStrategy implements Strategy {
  readonly name: string;
  calls: MarketSnapshot[] = [];
  constructor(
    private readonly next: (s: MarketSnapshot, n: number) => Partial<Decision>,
    name = "ai",
  ) {
    this.name = name;
  }
  async decide(s: MarketSnapshot): Promise<Decision> {
    this.calls.push(s);
    const d = this.next(s, this.calls.length);
    return { action: "HOLD", confidence: 50, reason: "テスト", source: "ai", usage: { model: "fake", inputTokens: 1, outputTokens: 1, costUsd: 0.01 }, ...d };
  }
}

// ---------------------------------------------------------------------------
// GMO の偽物：成行は ask/bid で約定、OCO は建玉の orderedSize を増やす
// ---------------------------------------------------------------------------

interface FakeOco {
  rootOrderId: number;
  clientOrderId?: string;
  side: Side;
  limitPrice: number;
  stopPrice: number;
  legs: { positionId: number; size: number }[];
  status: "ORDERED" | "CANCELED" | "EXECUTED";
  executedType?: "LIMIT" | "STOP";
}

type Failure = Error | ((req: unknown) => Error | undefined);

export class FakeGmo {
  bid = 150.0;
  ask = 150.004;
  positions: OpenPosition[] = [];
  executions: Execution[] = [];
  ocos: FakeOco[] = [];
  calls: { name: string; req?: unknown }[] = [];
  /** 次の呼び出しを失敗させる（1回だけ）。"order" / "oco" / "closeMarket" / "cancel" */
  fail: Partial<Record<"order" | "oco" | "closeMarket" | "cancel", Failure>> = {};
  /** true にすると、失敗させても取引所側では処理されたことにする（通信が切れた場合のまね） */
  failButApplied = false;
  /** 成行の新規注文を EXPIRED にする（スリッページ保護） */
  expireNextOrder = false;
  /** 成行の新規注文を受け付けた（WAITING）あとで失効させる */
  expireNextOrderLater = false;
  normalOrders: OrderInfo[] = [];
  /** 約定ごとの手数料（円）。GMO と同じくマイナスで返す */
  feePerExecution = 0;
  private id = 1000;
  private nextId() {
    return ++this.id;
  }

  count(name: string) {
    return this.calls.filter((c) => c.name === name).length;
  }

  private takeFailure(key: keyof FakeGmo["fail"], req: unknown): Error | undefined {
    const f = this.fail[key];
    if (!f) return undefined;
    delete this.fail[key];
    return typeof f === "function" ? f(req) : f;
  }

  async assets(): Promise<Assets> {
    this.calls.push({ name: "assets" });
    return { equity: 100000, availableAmount: 90000, balance: 100000, margin: 0, marginRatio: NaN, positionLossGain: 0 };
  }

  async openPositions(): Promise<OpenPosition[]> {
    this.calls.push({ name: "openPositions" });
    return this.positions.map((p) => ({ ...p }));
  }

  async activeOrders(): Promise<OrderInfo[]> {
    this.calls.push({ name: "activeOrders" });
    return this.ocos
      .filter((o) => o.status === "ORDERED")
      .flatMap((o) => [
        this.ocoOrderInfo(o, "LIMIT", "ORDERED"),
        this.ocoOrderInfo(o, "STOP", "ORDERED"),
      ]);
  }

  async ordersByRootId(ids: number[]): Promise<OrderInfo[]> {
    this.calls.push({ name: "ordersByRootId", req: ids });
    const normal = this.normalOrders.filter((o) => ids.includes(o.rootOrderId));
    if (normal.length) return normal;
    return this.ocos
      .filter((o) => ids.includes(o.rootOrderId))
      .flatMap((o) => [
        this.ocoOrderInfo(o, "LIMIT", o.status === "EXECUTED" ? (o.executedType === "LIMIT" ? "EXECUTED" : "CANCELED") : o.status),
        this.ocoOrderInfo(o, "STOP", o.status === "EXECUTED" ? (o.executedType === "STOP" ? "EXECUTED" : "CANCELED") : o.status),
      ]);
  }

  async executionsByOrder(orderId: number): Promise<Execution[]> {
    this.calls.push({ name: "executionsByOrder", req: orderId });
    return this.executions.filter((e) => e.orderId === orderId);
  }

  async latestExecutions(): Promise<Execution[]> {
    this.calls.push({ name: "latestExecutions" });
    return [...this.executions].reverse();
  }

  async order(req: NewOrderRequest): Promise<OrderInfo[]> {
    this.calls.push({ name: "order", req });
    const failure = this.takeFailure("order", req);
    if (failure && !this.failButApplied) throw failure;
    const orderId = this.nextId();
    if (this.expireNextOrder) {
      this.expireNextOrder = false;
      return [this.orderInfo(orderId, req.side, "MARKET", "OPEN", Number(req.size), "EXPIRED", req.clientOrderId)];
    }
    if (this.expireNextOrderLater) {
      this.expireNextOrderLater = false;
      this.normalOrders.push(this.orderInfo(orderId, req.side, "MARKET", "OPEN", Number(req.size), "EXPIRED", req.clientOrderId));
      return [this.orderInfo(orderId, req.side, "MARKET", "OPEN", Number(req.size), "WAITING", req.clientOrderId)];
    }
    const price = req.side === "BUY" ? this.ask : this.bid;
    const positionId = this.nextId();
    const size = Number(req.size);
    this.positions.push({ positionId, symbol: req.symbol, side: req.side, size, orderedSize: 0, price, lossGain: 0, totalSwap: 0, timestamp: "" });
    this.executions.push(this.execution(orderId, positionId, req.side, "OPEN", size, price, 0, req.clientOrderId));
    if (failure) throw failure;
    return [this.orderInfo(orderId, req.side, "MARKET", "OPEN", size, "EXECUTED", req.clientOrderId)];
  }

  async closeOrder(req: CloseOrderRequest): Promise<OrderInfo[]> {
    this.calls.push({ name: req.executionType === "OCO" ? "oco" : "closeMarket", req });
    const legs = (req.settlePosition ?? []).map((l) => ({ positionId: l.positionId, size: Number(l.size) }));
    if (req.executionType === "OCO") {
      const failure = this.takeFailure("oco", req);
      if (failure && !this.failButApplied) throw failure;
      const oco: FakeOco = {
        rootOrderId: this.nextId(),
        clientOrderId: req.clientOrderId,
        side: req.side,
        limitPrice: Number(req.limitPrice),
        stopPrice: Number(req.stopPrice),
        legs,
        status: "ORDERED",
      };
      for (const l of legs) {
        const p = this.positions.find((x) => x.positionId === l.positionId);
        if (!p) throw new GmoApiError("ERR-254", "建玉がありません", 200);
        // 本物と同じく、すでに決済注文が出ている分には重ねて出せない
        if (p.orderedSize + l.size > p.size) throw new GmoApiError("ERR-423", "決済できる数量が足りません", 200);
      }
      for (const l of legs) this.positions.find((x) => x.positionId === l.positionId)!.orderedSize += l.size;
      this.ocos.push(oco);
      if (failure) throw failure;
      return [this.ocoOrderInfo(oco, "LIMIT", "ORDERED"), this.ocoOrderInfo(oco, "STOP", "ORDERED")];
    }
    // 成行決済
    const failure = this.takeFailure("closeMarket", req);
    if (failure && !this.failButApplied) throw failure;
    const orderId = this.nextId();
    for (const l of legs) {
      const p = this.positions.find((x) => x.positionId === l.positionId);
      if (!p) throw new GmoApiError("ERR-254", "建玉がありません", 200);
      if (p.orderedSize > 0) throw new GmoApiError("ERR-761", "注文中の建玉です", 200);
      const price = p.side === "BUY" ? this.bid : this.ask;
      this.settle(p, l.size, price, orderId, req.clientOrderId);
    }
    if (failure) throw failure;
    return [this.orderInfo(orderId, req.side, "MARKET", "CLOSE", legs.reduce((s, l) => s + l.size, 0), "EXECUTED", req.clientOrderId)];
  }

  async cancelOrders(ids: number[]): Promise<number[]> {
    this.calls.push({ name: "cancel", req: ids });
    const failure = this.takeFailure("cancel", ids);
    if (failure) throw failure;
    const ok: number[] = [];
    for (const o of this.ocos) {
      if (!ids.includes(o.rootOrderId) || o.status !== "ORDERED") continue;
      o.status = "CANCELED";
      for (const l of o.legs) {
        const p = this.positions.find((x) => x.positionId === l.positionId);
        if (p) p.orderedSize = Math.max(0, p.orderedSize - l.size);
      }
      ok.push(o.rootOrderId);
    }
    return ok;
  }

  /** OCO の片方を約定させる（利確 LIMIT / 損切り STOP） */
  triggerOco(rootOrderId: number, which: "LIMIT" | "STOP") {
    const o = this.ocos.find((x) => x.rootOrderId === rootOrderId);
    if (!o || o.status !== "ORDERED") throw new Error("OCO がありません");
    o.status = "EXECUTED";
    o.executedType = which;
    const orderId = this.nextId();
    for (const l of o.legs) {
      const p = this.positions.find((x) => x.positionId === l.positionId)!;
      p.orderedSize = 0;
      this.settle(p, l.size, which === "LIMIT" ? o.limitPrice : o.stopPrice, orderId, undefined);
    }
  }

  /** 手動の取引などで、Bot が知らない建玉を作る */
  addForeignPosition(side: Side, size: number): number {
    const positionId = this.nextId();
    this.positions.push({ positionId, symbol: "USD_JPY", side, size, orderedSize: 0, price: side === "BUY" ? this.ask : this.bid, lossGain: 0, totalSwap: 0, timestamp: "" });
    return positionId;
  }

  private settle(p: OpenPosition, size: number, price: number, orderId: number, clientOrderId: string | undefined) {
    const lossGain = Math.round((p.side === "BUY" ? price - p.price : p.price - price) * size);
    this.executions.push(this.execution(orderId, p.positionId, p.side === "BUY" ? "SELL" : "BUY", "CLOSE", size, price, lossGain, clientOrderId));
    p.size -= size;
    if (p.size <= 0) this.positions = this.positions.filter((x) => x.positionId !== p.positionId);
  }

  private execution(orderId: number, positionId: number, side: Side, settleType: "OPEN" | "CLOSE", size: number, price: number, lossGain: number, clientOrderId?: string): Execution {
    const fee = -this.feePerExecution;
    return {
      executionId: this.nextId(),
      orderId,
      positionId,
      clientOrderId,
      symbol: "USD_JPY",
      side,
      settleType,
      size,
      price,
      lossGain,
      fee,
      settledSwap: 0,
      amount: lossGain + fee,
      timestamp: "",
    };
  }

  private orderInfo(orderId: number, side: Side, executionType: string, settleType: string, size: number, status: string, clientOrderId?: string): OrderInfo {
    return { rootOrderId: orderId, orderId, clientOrderId, symbol: "USD_JPY", side, orderType: "NORMAL", executionType, settleType, size, status, timestamp: "" };
  }

  private ocoOrderInfo(o: FakeOco, executionType: "LIMIT" | "STOP", status: string): OrderInfo {
    return {
      rootOrderId: o.rootOrderId,
      orderId: o.rootOrderId + (executionType === "LIMIT" ? 0 : 1) * 100000,
      clientOrderId: o.clientOrderId,
      symbol: "USD_JPY",
      side: o.side,
      orderType: "OCO",
      executionType,
      settleType: "CLOSE",
      size: o.legs.reduce((s, l) => s + l.size, 0),
      price: executionType === "LIMIT" ? o.limitPrice : o.stopPrice,
      status,
      timestamp: "",
    };
  }
}

export const networkError = () => new GmoNetworkError("通信エラー（テスト）");
export const apiError = (code = "ERR-5226", message = "テストのエラー") => new GmoApiError(code, message, 200);
