// ペーパートレード：本物のレートで「注文したことにする」。お金は動かない
//   - 新規: 買いは Ask、売りは Bid で約定したことにする
//   - 損切り: レートが損切り価格に届いたら、そのときのレートで決済（窓が開くと不利になるのも再現）
//   - 利確: レートが利確価格に届いたら、利確価格で決済
//   - API 手数料: 新規・決済の約定ごとに 約定金額 × 手数料率 を差し引く（本番と同じ）

import type { SymbolRule } from "../gmo/types.js";
import type { StateStore } from "../state.js";
import {
  apiFeeJpy,
  exitPriceOf,
  pnlJpy,
  protectivePrices,
  quoteToJpy,
  type BotPosition,
  type Broker,
  type ClosedTrade,
  type OpenRequest,
  type Quote,
} from "./types.js";

export class PaperBroker implements Broker {
  readonly mode = "paper" as const;

  constructor(
    private readonly store: StateStore,
    private readonly rule: SymbolRule,
    private readonly now: () => number = () => Date.now(),
    /** API 手数料率（0.002% なら 0.00002） */
    private readonly apiFeeRate = 0,
  ) {}

  async init(): Promise<void> {}

  positions(): BotPosition[] {
    return this.store.state.positions;
  }

  async open(req: OpenRequest, q: Quote): Promise<BotPosition | null> {
    const price = req.side === "BUY" ? q.ask : q.bid;
    const { stopLoss, takeProfit } = protectivePrices(req.side, price, req.stopDistance, req.takeDistance, Number(this.rule.tickSize));
    const s = this.store.state;
    const pos: BotPosition = {
      id: `paper-${s.paper.nextId++}`,
      symbol: q.symbol,
      side: req.side,
      units: req.units,
      entryPrice: price,
      stopLoss,
      takeProfit,
      openedAt: this.now(),
      reason: req.reason,
      openFeeJpy: apiFeeJpy(req.units, price, quoteToJpy(q.symbol, q.rates), this.apiFeeRate),
    };
    s.positions.push(pos);
    this.store.save();
    return pos;
  }

  async close(pos: BotPosition, reason: string, q: Quote): Promise<ClosedTrade | null> {
    return this.settle(pos, exitPriceOf(pos.side, q), reason, q);
  }

  async onTick(q: Quote): Promise<ClosedTrade[]> {
    const closed: ClosedTrade[] = [];
    for (const pos of [...this.positions()]) {
      if (pos.side === "BUY") {
        if (q.bid <= pos.stopLoss) closed.push(this.settle(pos, q.bid, "損切り", q));
        else if (q.bid >= pos.takeProfit) closed.push(this.settle(pos, pos.takeProfit, "利確", q));
      } else {
        if (q.ask >= pos.stopLoss) closed.push(this.settle(pos, q.ask, "損切り", q));
        else if (q.ask <= pos.takeProfit) closed.push(this.settle(pos, pos.takeProfit, "利確", q));
      }
    }
    return closed;
  }

  async sync(): Promise<ClosedTrade[]> {
    return [];
  }

  pendingCount(): number {
    return 0;
  }

  async equityJpy(q: Quote): Promise<number | null> {
    return this.store.state.paper.balanceJpy + this.unrealizedJpy(q);
  }

  unrealizedJpy(q: Quote): number {
    const toJpy = quoteToJpy(q.symbol, q.rates);
    return this.positions().reduce((sum, p) => sum + pnlJpy(p.side, p.entryPrice, exitPriceOf(p.side, q), p.units, toJpy), 0);
  }

  private settle(pos: BotPosition, exitPrice: number, reason: string, q: Quote): ClosedTrade {
    const s = this.store.state;
    const toJpy = quoteToJpy(q.symbol, q.rates);
    const fees = (pos.openFeeJpy ?? 0) + apiFeeJpy(pos.units, exitPrice, toJpy, this.apiFeeRate);
    const pnl = pnlJpy(pos.side, pos.entryPrice, exitPrice, pos.units, toJpy) - fees;
    s.paper.balanceJpy += pnl;
    s.positions = s.positions.filter((p) => p.id !== pos.id);
    this.store.save();
    return {
      id: pos.id,
      symbol: pos.symbol,
      side: pos.side,
      units: pos.units,
      entryPrice: pos.entryPrice,
      exitPrice,
      openedAt: pos.openedAt,
      closedAt: this.now(),
      pnlJpy: pnl,
      exitReason: reason,
    };
  }
}
