// 本番：GMOコインに本当に注文する
//
// 新規の流れ
//   1. 成行注文（価格が maxSlippagePips 以上不利に動いていたら約定させない）
//   2. 約定を確認し、すぐに損切り＋利確の OCO 決済注文を GMO 側に置く
//      → Bot が止まっても、パソコンが落ちても、損切り・利確は GMO 側で実行される
//   3. OCO を置けなかったら、守りのないポジションを持たないよう、すぐに成行で決済する
//
// 決済の流れ（AI が CLOSE と判断したとき・週末前など）
//   1. OCO を取り消す → 2. 成行で決済 → 3. 約定から損益（手数料・スワップ込み）を記録
//
// 見回り（sync）
//   - GMO 側で利確・損切りされた建玉を見つけて記録する
//   - 守りの注文が無い建玉には OCO を置き直す
//   - 通信が切れて結果が分からなかった注文は、約定履歴の顧客注文IDで照らし合わせて引き取る
//   - Bot が建てていない建玉（手動の取引など）には触らない

import { CLIENT_ORDER_PREFIX, GmoApiError, GmoNetworkError, newClientOrderId, type GmoClient } from "../gmo/client.js";
import type { Execution, NewOrderRequest, OpenPosition, SymbolRule } from "../gmo/types.js";
import type { StateStore } from "../state.js";
import { errorText, log } from "../util/log.js";
import { formatPrice } from "../util/num.js";
import { MINUTE, sleep } from "../util/time.js";
import {
  exitPriceOf,
  opposite,
  pnlJpy,
  protectivePrices,
  quoteToJpy,
  type BotPosition,
  type Broker,
  type ClosedTrade,
  type OpenRequest,
  type PendingEntry,
  type PositionLeg,
  type Quote,
} from "./types.js";

export interface LiveBrokerOptions {
  maxSlippagePips: number;
  pipSize: number;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  /** 人に知らせたい重要なこと（通知に流す） */
  alert?: (message: string) => void;
}

export class LiveBroker implements Broker {
  readonly mode = "live" as const;
  private readonly symbol: string;
  private readonly tick: number;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly warnedForeign = new Set<number>();
  /** open() の中で起きた緊急決済など、次の見回りで返す取引 */
  private queuedTrades: ClosedTrade[] = [];

  constructor(
    private readonly gmo: GmoClient,
    private readonly store: StateStore,
    private readonly rule: SymbolRule,
    private readonly opts: LiveBrokerOptions,
  ) {
    this.symbol = rule.symbol;
    this.tick = Number(rule.tickSize);
    this.now = opts.now ?? (() => Date.now());
    this.sleepFn = opts.sleepFn ?? ((ms) => sleep(ms));
  }

  positions(): BotPosition[] {
    return this.store.state.positions;
  }

  async init(): Promise<void> {
    const assets = await this.gmo.assets();
    log.info(
      `GMOコインに接続しました: 時価評価総額 ${Math.round(assets.equity).toLocaleString("ja-JP")}円 / 取引余力 ${Math.round(assets.availableAmount).toLocaleString("ja-JP")}円 / 証拠金維持率 ${Number.isFinite(assets.marginRatio) ? `${assets.marginRatio}%` : "-"}`,
    );
  }

  // ---------------- 新規 ----------------

  async open(req: OpenRequest, q: Quote): Promise<BotPosition | null> {
    const clientOrderId = newClientOrderId();
    const slip = this.opts.maxSlippagePips * this.opts.pipSize;
    const body: NewOrderRequest = {
      symbol: this.symbol,
      side: req.side,
      size: String(req.units),
      executionType: "MARKET",
      clientOrderId,
    };
    if (req.side === "BUY") body.upperBound = formatPrice(q.ask + slip, this.rule.tickSize);
    else body.lowerBound = formatPrice(q.bid - slip, this.rule.tickSize);

    // 結果が分からなくなっても後で照らし合わせられるよう、送る前に記録しておく
    const pending: PendingEntry = { clientOrderId, side: req.side, units: req.units, stopDistance: req.stopDistance, takeDistance: req.takeDistance, reason: req.reason, time: this.now() };
    this.store.state.pendingEntries.push(pending);
    this.store.save();

    let orderId: number | null = null;
    try {
      const orders = await this.gmo.order(body);
      const o = orders[0];
      if (o?.status === "EXPIRED") {
        log.warn("価格が動きすぎていたため約定しませんでした（スリッページ保護）");
        this.dropPending(clientOrderId);
        return null;
      }
      orderId = o?.orderId ?? null;
      if (orderId !== null) {
        pending.orderId = orderId;
        this.store.save();
      }
    } catch (e) {
      if (e instanceof GmoNetworkError) {
        log.warn("新規注文の結果が分かりません。約定履歴で確認します", errorText(e));
      } else {
        this.dropPending(clientOrderId);
        throw e;
      }
    }

    const execs = await this.waitExecutions(orderId, clientOrderId, "OPEN");
    if (!execs.length) {
      if (orderId !== null && (await this.orderEnded(orderId))) {
        log.warn("新規注文は約定せずに終わりました（価格が動きすぎた・取り消されたなど）");
        this.dropPending(clientOrderId);
        return null;
      }
      log.warn("新規注文の約定を確認できませんでした。次の見回りで建玉と照らし合わせます");
      return null;
    }
    const pos = this.adopt(pending, execs);
    try {
      await this.protect(pos, pos.legs ?? []);
    } catch (e) {
      const msg = `損切り・利確の注文を置けませんでした。守りのないポジションを持たないよう、成行で決済します: ${errorText(e)}`;
      log.error(msg);
      this.opts.alert?.(`⚠️ ${msg}`);
      const t = await this.close(pos, "損切り・利確の注文を置けなかったため決済", q).catch((err) => {
        log.error("緊急の決済にも失敗しました。GMOコインの画面で建玉を確認してください", errorText(err));
        this.opts.alert?.("🚨 緊急の決済に失敗しました。GMOコインの画面で建玉を確認してください");
        return null;
      });
      if (t) this.queuedTrades.push(t);
      return null;
    }
    return pos;
  }

  /** 約定から Bot のポジションを作って記録する */
  private adopt(pending: PendingEntry, execs: Execution[]): BotPosition {
    const byId = new Map<number, { size: number; value: number }>();
    for (const e of execs) {
      const cur = byId.get(e.positionId) ?? { size: 0, value: 0 };
      cur.size += e.size;
      cur.value += e.size * e.price;
      byId.set(e.positionId, cur);
    }
    const legs: PositionLeg[] = [...byId.entries()].map(([positionId, v]) => ({ positionId, size: v.size }));
    const units = legs.reduce((s, l) => s + l.size, 0);
    const entryPrice = [...byId.values()].reduce((s, v) => s + v.value, 0) / units;
    // 新規の約定の手数料（GMO はマイナスで返す）。決済のときの損益に含める
    const openFeeJpy = -execs.reduce((s, e) => s + (Number.isFinite(e.fee) ? e.fee : 0), 0);
    const { stopLoss, takeProfit } = protectivePrices(pending.side, entryPrice, pending.stopDistance, pending.takeDistance, this.tick);
    const pos: BotPosition = {
      id: String(legs[0].positionId),
      symbol: this.symbol,
      side: pending.side,
      units,
      entryPrice: Number(entryPrice.toFixed(8)),
      stopLoss,
      takeProfit,
      openedAt: this.now(),
      legs,
      protectOrderIds: [],
      reason: pending.reason,
      openFeeJpy,
    };
    this.store.state.positions.push(pos);
    this.dropPending(pending.clientOrderId, false);
    this.store.save();
    return pos;
  }

  /** 損切り＋利確の OCO 決済注文を置く */
  private async protect(pos: BotPosition, legs: PositionLeg[]): Promise<void> {
    if (!legs.length) return;
    const clientOrderId = newClientOrderId();
    let rootId: number | undefined;
    try {
      const res = await this.gmo.closeOrder({
        symbol: this.symbol,
        side: opposite(pos.side),
        executionType: "OCO",
        limitPrice: formatPrice(pos.takeProfit, this.rule.tickSize),
        stopPrice: formatPrice(pos.stopLoss, this.rule.tickSize),
        settlePosition: legs.map((l) => ({ positionId: l.positionId, size: String(l.size) })),
        clientOrderId,
      });
      rootId = res[0]?.rootOrderId;
    } catch (e) {
      if (!(e instanceof GmoNetworkError)) throw e;
      // 結果が分からない → 有効注文の中に、いま送った注文があるか確かめる
      log.warn("損切り・利確の注文の結果が分かりません。有効注文で確認します", errorText(e));
      await this.sleepFn(1000);
      rootId = (await this.gmo.activeOrders(this.symbol)).find((o) => o.clientOrderId === clientOrderId)?.rootOrderId;
      if (rootId === undefined) throw e;
    }
    if (rootId !== undefined && Number.isFinite(rootId)) {
      pos.protectOrderIds = [...(pos.protectOrderIds ?? []), rootId];
      this.store.save();
    }
    log.info(`損切り ${formatPrice(pos.stopLoss, this.rule.tickSize)} / 利確 ${formatPrice(pos.takeProfit, this.rule.tickSize)} の OCO 注文を置きました`);
  }

  // ---------------- 決済 ----------------

  async close(pos: BotPosition, reason: string, q: Quote): Promise<ClosedTrade | null> {
    const legIds = new Set((pos.legs ?? []).map((l) => l.positionId));

    // 1. 守りの OCO を取り消す
    let cancelIds = pos.protectOrderIds ?? [];
    if (!cancelIds.length) {
      // 注文IDが分からないとき（通信が切れたときなど）は、この Bot が出した決済注文を有効注文から探す
      const active = await this.gmo.activeOrders(this.symbol).catch(() => []);
      cancelIds = [...new Set(active.filter((o) => o.settleType === "CLOSE" && o.clientOrderId?.startsWith(CLIENT_ORDER_PREFIX)).map((o) => o.rootOrderId))];
    }
    if (cancelIds.length) {
      try {
        await this.gmo.cancelOrders(cancelIds);
      } catch (e) {
        // 取消済み・約定済みなら先へ（利確・損切りがちょうど約定した場合など）
        if (!(e instanceof GmoApiError && e.isOrderAlreadyDone)) throw e;
      }
    }

    // 2. 取消が反映されるのを待って、残っている建玉を確かめる
    let alive: OpenPosition[] = [];
    for (let i = 0; i < 10; i++) {
      alive = (await this.gmo.openPositions(this.symbol)).filter((p) => legIds.has(p.positionId));
      if (alive.every((p) => p.orderedSize === 0)) break;
      await this.sleepFn(500);
    }
    if (!alive.length) return this.recordExternalClose(pos);
    if (alive.some((p) => p.orderedSize > 0)) {
      log.warn("損切り・利確の注文の取消が終わらないため、今回は決済を見送ります（守りの注文は残っています）");
      return null;
    }
    pos.protectOrderIds = [];
    pos.closingReason = reason;
    this.store.save();

    // 3. 成行で決済
    const clientOrderId = newClientOrderId();
    let orderId: number | null = null;
    try {
      const res = await this.gmo.closeOrder({
        symbol: this.symbol,
        side: opposite(pos.side),
        executionType: "MARKET",
        clientOrderId,
        settlePosition: alive.map((p) => ({ positionId: p.positionId, size: String(p.size) })),
      });
      orderId = res[0]?.orderId ?? null;
    } catch (e) {
      if (!(e instanceof GmoNetworkError)) {
        log.error("決済注文が通りませんでした。損切り・利確の注文を置き直します", errorText(e));
        delete pos.closingReason;
        this.store.save();
        await this.protect(pos, alive.map((p) => ({ positionId: p.positionId, size: p.size }))).catch((err) => {
          log.error("損切り・利確の注文を置き直せませんでした", errorText(err));
          this.opts.alert?.("🚨 決済も損切り・利確の置き直しもできませんでした。GMOコインの画面で建玉を確認してください");
        });
        return null;
      }
      log.warn("決済注文の結果が分かりません。約定履歴で確認します", errorText(e));
    }

    // 4. 約定から損益を記録
    const closes = (await this.waitExecutions(orderId, clientOrderId, "CLOSE")).filter((e) => legIds.has(e.positionId));
    if (!closes.length) {
      log.warn("決済の約定を確認できませんでした。次の見回りで確認します");
      return null;
    }
    return this.finish(pos, closes, reason, q);
  }

  // ---------------- 見回り ----------------

  async onTick(): Promise<ClosedTrade[]> {
    const t = this.queuedTrades;
    this.queuedTrades = [];
    return t;
  }

  async sync(q: Quote): Promise<ClosedTrade[]> {
    const trades: ClosedTrade[] = [...this.queuedTrades];
    this.queuedTrades = [];
    let open = await this.gmo.openPositions(this.symbol);
    // 結果が分からなかった新規注文を、約定履歴の顧客注文IDで引き取る（引き取って OCO を置いたら建玉を取り直す）
    if (await this.adoptPending(open)) open = await this.gmo.openPositions(this.symbol);
    const byId = new Map(open.map((p) => [p.positionId, p]));

    for (const pos of [...this.positions()]) {
      const legs = pos.legs ?? [];
      const alive = legs.filter((l) => byId.has(l.positionId));
      if (!alive.length) {
        trades.push(await this.recordExternalClose(pos));
        continue;
      }
      if (alive.length < legs.length) {
        log.warn(`建玉 ${pos.id} の一部が Bot 以外で決済されました。残りの ${alive.length}件だけを管理します（決済された分の損益は記録に入りません）`);
        pos.legs = alive.map((l) => ({ positionId: l.positionId, size: byId.get(l.positionId)!.size }));
        pos.units = pos.legs.reduce((s, l) => s + l.size, 0);
        this.store.save();
      }
      // 守りの注文が足りない建玉（注文中の数量 < 建玉の数量）
      const unprotected = alive
        .map((l) => byId.get(l.positionId)!)
        .filter((p) => p.orderedSize < p.size)
        .map((p) => ({ positionId: p.positionId, size: p.size - p.orderedSize }));
      if (!unprotected.length) continue;

      const exitNow = exitPriceOf(pos.side, q);
      const beyond = pos.side === "BUY" ? exitNow <= pos.stopLoss || exitNow >= pos.takeProfit : exitNow >= pos.stopLoss || exitNow <= pos.takeProfit;
      if (beyond) {
        log.warn("守りの注文が無いうちに損切り・利確の価格を越えていたため、成行で決済します");
        const t = await this.close(pos, "損切り・利確の価格を越えていたため決済", q);
        if (t) trades.push(t);
        continue;
      }
      log.warn(`建玉 ${pos.id} に損切り・利確の注文がありません。置き直します`);
      delete pos.closingReason;
      try {
        await this.protect(pos, unprotected);
      } catch (e) {
        log.error("損切り・利確の注文を置き直せませんでした", errorText(e));
        this.opts.alert?.(`⚠️ 建玉 ${pos.id} の損切り・利確の注文を置き直せませんでした: ${errorText(e)}`);
      }
    }

    // Bot が建てていない建玉には触らない（最初の1回だけ知らせる）
    const known = new Set(this.positions().flatMap((p) => (p.legs ?? []).map((l) => l.positionId)));
    for (const p of open) {
      if (known.has(p.positionId) || this.warnedForeign.has(p.positionId)) continue;
      this.warnedForeign.add(p.positionId);
      log.warn(`Bot が建てていない ${p.symbol} の建玉があります（ID ${p.positionId}）。Bot はこの建玉には触りません`);
    }
    return trades;
  }

  pendingCount(): number {
    return this.store.state.pendingEntries.length;
  }

  async equityJpy(): Promise<number | null> {
    const a = await this.gmo.assets();
    return Number.isFinite(a.equity) ? a.equity : null;
  }

  unrealizedJpy(q: Quote): number {
    const toJpy = quoteToJpy(q.symbol, q.rates);
    return this.positions().reduce((sum, p) => sum + pnlJpy(p.side, p.entryPrice, exitPriceOf(p.side, q), p.units, toJpy), 0);
  }

  // ---------------- 内部の道具 ----------------

  private dropPending(clientOrderId: string, save = true) {
    this.store.state.pendingEntries = this.store.state.pendingEntries.filter((p) => p.clientOrderId !== clientOrderId);
    if (save) this.store.save();
  }

  /** 注文IDか顧客注文IDで、約定が出てくるのを少し待つ */
  private async waitExecutions(orderId: number | null, clientOrderId: string, settleType: "OPEN" | "CLOSE"): Promise<Execution[]> {
    for (let i = 0; i < 10; i++) {
      const list = orderId !== null ? await this.gmo.executionsByOrder(orderId) : await this.gmo.latestExecutions(this.symbol, 100);
      const found = list.filter((e) => e.settleType === settleType && (orderId !== null ? e.orderId === orderId : e.clientOrderId === clientOrderId));
      if (found.length) return found;
      await this.sleepFn(i < 4 ? 500 : 1500);
    }
    return [];
  }

  /** 引き取った建玉があれば true */
  private async adoptPending(open: OpenPosition[]): Promise<boolean> {
    const pendings = this.store.state.pendingEntries;
    if (!pendings.length) return false;
    let adopted = false;
    const known = new Set(this.positions().flatMap((p) => (p.legs ?? []).map((l) => l.positionId)));
    const execs = await this.gmo.latestExecutions(this.symbol, 100);
    for (const pending of [...pendings]) {
      const mine = execs.filter((e) => e.settleType === "OPEN" && e.clientOrderId === pending.clientOrderId && !known.has(e.positionId));
      const stillOpen = mine.filter((e) => open.some((p) => p.positionId === e.positionId));
      if (stillOpen.length) {
        log.warn(`結果が分からなかった新規注文の建玉を見つけました（顧客注文ID ${pending.clientOrderId}）。Bot の管理に入れて損切り・利確を置きます`);
        const pos = this.adopt(pending, stillOpen);
        adopted = true;
        try {
          await this.protect(pos, pos.legs ?? []);
        } catch (e) {
          log.error("損切り・利確の注文を置けませんでした", errorText(e));
          this.opts.alert?.(`⚠️ 引き取った建玉 ${pos.id} の損切り・利確の注文を置けませんでした`);
        }
      } else if (mine.length || this.now() - pending.time > 30 * MINUTE || (pending.orderId !== undefined && (await this.orderEnded(pending.orderId)))) {
        // 約定していなかった（失効・取消、または既に決済済み）。30分たっても見つからなければあきらめる
        this.dropPending(pending.clientOrderId);
      }
    }
    return adopted;
  }

  /** 注文が約定せずに終わった（失効・取消）か */
  private async orderEnded(orderId: number): Promise<boolean> {
    try {
      const orders = await this.gmo.ordersByRootId([orderId]);
      return orders.length > 0 && orders.every((o) => o.status === "EXPIRED" || o.status === "CANCELED");
    } catch (e) {
      log.debug("注文の状態を確認できませんでした", errorText(e));
      return false;
    }
  }

  /** GMO 側で決済されていたポジション（利確・損切り・ロスカット・手動など）を記録する */
  private async recordExternalClose(pos: BotPosition): Promise<ClosedTrade> {
    const legIds = new Set((pos.legs ?? []).map((l) => l.positionId));
    const closes = (await this.gmo.latestExecutions(this.symbol, 100)).filter((e) => e.settleType === "CLOSE" && legIds.has(e.positionId));
    let reason = pos.closingReason ?? "決済済み（Bot 以外の決済・ロスカットなど）";
    if (pos.protectOrderIds?.length) {
      try {
        const orders = await this.gmo.ordersByRootId(pos.protectOrderIds);
        const done = orders.find((o) => o.status === "EXECUTED");
        if (done?.executionType === "LIMIT") reason = "利確";
        else if (done?.executionType === "STOP") reason = "損切り";
      } catch (e) {
        log.debug("OCO 注文の状態を確認できませんでした", errorText(e));
      }
    }
    if (!closes.length) {
      log.warn(`建玉 ${pos.id} は決済済みですが、約定履歴（直近1日）が見つからないため損益を 0 として記録します`);
      this.store.state.positions = this.positions().filter((p) => p.id !== pos.id);
      this.store.save();
      return { id: pos.id, symbol: pos.symbol, side: pos.side, units: pos.units, entryPrice: pos.entryPrice, exitPrice: NaN, openedAt: pos.openedAt, closedAt: this.now(), pnlJpy: 0, exitReason: `${reason}（損益不明）` };
    }
    return this.finish(pos, closes, reason, null);
  }

  private finish(pos: BotPosition, closes: Execution[], reason: string, q: Quote | null): ClosedTrade {
    const size = closes.reduce((s, e) => s + e.size, 0);
    const exitPrice = closes.reduce((s, e) => s + e.size * e.price, 0) / size;
    // 受渡金額 = 決済損益 + スワップ + 手数料
    let pnl = closes.reduce((s, e) => s + (Number.isFinite(e.amount) ? e.amount : e.lossGain + e.settledSwap + e.fee), 0);
    if (!Number.isFinite(pnl) && q) pnl = pnlJpy(pos.side, pos.entryPrice, exitPrice, size, quoteToJpy(q.symbol, q.rates));
    // 新規の約定でかかった手数料も、この取引の損益に含める
    pnl -= pos.openFeeJpy ?? 0;
    this.store.state.positions = this.positions().filter((p) => p.id !== pos.id);
    this.store.save();
    return {
      id: pos.id,
      symbol: pos.symbol,
      side: pos.side,
      units: size,
      entryPrice: pos.entryPrice,
      exitPrice: Number(exitPrice.toFixed(8)),
      openedAt: pos.openedAt,
      closedAt: this.now(),
      pnlJpy: Number.isFinite(pnl) ? pnl : 0,
      exitReason: reason,
    };
  }
}
