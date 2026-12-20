// 監視ループ：相場を見続けて、足が確定するたび（と急変動のとき）に判断し、注文する
//
//   数秒ごと   : レートを取る → ペーパーは損切り・利確の判定 / 本番は30秒ごとに建玉の見回り
//              → 1日の損失上限・週末前の決済のチェック
//   足の確定時 : 最新の足を取り直す → 戦略（AI）に判断を聞く → リスク管理のチェック → 注文
//   急変動時   : 前回の判断から ATR の何倍も動いたら、足の確定を待たずに判断し直す
//
// AI の返事を待っている間も、レートの監視（損切り・利確の判定など）は止めない

import type { Broker, ClosedTrade, Quote } from "./broker/types.js";
import { exitPriceOf, pnlJpy, quoteToJpy } from "./broker/types.js";
import type { Config } from "./config.js";
import { GmoApiError } from "./gmo/client.js";
import type { MarketStatus, SymbolRule, Ticker } from "./gmo/types.js";
import type { Journal } from "./journal.js";
import { intervalLabel, intervalMs, type Candle } from "./market/candles.js";
import { buildSnapshot, INDICATOR_WINDOW, MIN_CANDLES } from "./market/snapshot.js";
import type { Notifier } from "./notify.js";
import type { RiskManager } from "./risk.js";
import type { StateStore } from "./state.js";
import type { Decision, MarketSnapshot, Strategy } from "./strategy/types.js";
import { errorText, log } from "./util/log.js";
import { Mutex } from "./util/mutex.js";
import { decimalsOf, fixed, toPips, yen } from "./util/num.js";
import { HOUR, MINUTE, SECOND, sleep } from "./util/time.js";

/** 本番の建玉の見回り間隔 */
const SYNC_MS = 30 * SECOND;
/** 足の確定から、取り直しを始めるまでの待ち（API 側で足ができあがるのを待つ） */
const SETTLE_MS = 5 * SECOND;
/** 確定した足が取れなくても、これだけ待ったら手元の足で判断する */
const BAR_WAIT_MAX_MS = 90 * SECOND;
/** 急変動で判断し直したあと、次に急変動で判断するまでの最短の間隔 */
const VOLATILITY_COOLDOWN_MS = 5 * MINUTE;
const HEARTBEAT_MS = HOUR;

export interface CandleSource {
  candles: Candle[];
  init(minCount: number, now: number): Promise<void>;
  refresh(now: number): Promise<boolean>;
  expectedLastClosed(now: number): number;
}

export interface MarketSource {
  status(): Promise<MarketStatus>;
  tickers(): Promise<Ticker[]>;
}

export interface BotOptions {
  cfg: Config;
  market: MarketSource;
  broker: Broker;
  strategy: Strategy;
  risk: RiskManager;
  store: StateStore;
  journal: Journal;
  notifier: Notifier;
  feed: CandleSource;
  rule: SymbolRule;
  pipSize: number;
  now?: () => number;
}

/** ダッシュボードに出す Bot の様子 */
export interface BotStatus {
  mode: "paper" | "live";
  symbol: string;
  strategy: string;
  marketStatus: MarketStatus | "UNKNOWN";
  /** 最後に取得したレート（市場が閉まっている間は、閉まる前のもの） */
  quote: { bid: number; ask: number; time: number; usdJpy: number | null } | null;
  /** AI の返事を待っているか */
  evaluating: boolean;
  startedAt: number;
  lastEvalAt: number | null;
  /** 次に足が確定する時刻（その少しあとに判断する） */
  nextBarCloseAt: number;
  lastError: { time: number; message: string } | null;
}

const STATUS_LABEL: Record<string, string> = { OPEN: "取引できます", CLOSE: "市場が閉まっています", MAINTENANCE: "メンテナンス中です" };
const sideJa = (s: string) => (s === "BUY" ? "買い" : "売り");

export class Bot {
  private readonly now: () => number;
  private readonly barMs: number;
  private readonly lock = new Mutex();
  private marketStatus: MarketStatus | "UNKNOWN" = "UNKNOWN";
  private lastStatusAt = 0;
  private lastSyncAt = 0;
  private lastHeartbeat = 0;
  private lastQuote: Quote | null = null;
  private lastAtr = NaN;
  private evaluating: Promise<void> | null = null;
  private lastSkipReason = "";
  private aiLimitNotified = false;
  private startedAt = 0;
  private lastError: { time: number; message: string } | null = null;

  constructor(private readonly o: BotOptions) {
    this.now = o.now ?? (() => Date.now());
    this.barMs = intervalMs(o.cfg.timeframe);
  }

  private get state() {
    return this.o.store.state;
  }

  /** 起動時の準備：過去の足を読み込み、本番なら建玉を突き合わせる */
  async start(): Promise<void> {
    const now = this.now();
    await this.o.broker.init(null);
    const ratio = intervalMs(this.o.cfg.higherTimeframe) / this.barMs;
    await this.o.feed.init(Math.max(INDICATOR_WINDOW, Math.ceil(ratio * 120)) + 20, now);
    const q = await this.fetchQuote();
    if (q) await this.syncNow(q, now);
    this.o.journal.event("start", { mode: this.o.broker.mode, symbol: this.o.cfg.symbol, strategy: this.o.strategy.name });
  }

  /** 1回ぶんの見回り（テストからも直接呼ぶ） */
  async step(): Promise<void> {
    const now = this.now();
    const { risk, broker, store } = this.o;
    if (risk.rollDay(now)) {
      log.info("新しい取引日になりました（日本時間 朝6:00 区切り）。1日の集計をリセットします");
      this.aiLimitNotified = false;
      store.save();
    }

    // 市場が開いているか（1分ごとに確認。閉まっている間は何もしない）
    if (this.marketStatus === "UNKNOWN" || now - this.lastStatusAt >= MINUTE) {
      const status = await this.o.market.status();
      this.lastStatusAt = now;
      if (status !== this.marketStatus) {
        log.info(`市場の状態: ${STATUS_LABEL[status] ?? status}`);
        if (this.marketStatus !== "UNKNOWN") void this.o.notifier.send(`市場の状態: ${STATUS_LABEL[status] ?? status}`);
        this.marketStatus = status;
      }
    }
    if (this.marketStatus !== "OPEN") return;

    const q = await this.fetchQuote();
    if (!q) return;

    // 見回り（ペーパーの損切り・利確の判定、本番の建玉の突き合わせ）
    await this.lock.run(async () => {
      const closed = await broker.onTick(q);
      if (broker.mode === "live" && now - this.lastSyncAt >= SYNC_MS) {
        closed.push(...(await broker.sync(q)));
        this.lastSyncAt = now;
      }
      for (const t of closed) this.onClosed(t);
    });

    // 安全装置：1日の損失上限、週末前の全決済
    if (broker.positions().length) {
      if (risk.dailyLossHit(broker.unrealizedJpy(q))) {
        risk.halt("1日の損失上限に達したため、今日はもう新規注文しません");
        await this.closeAll("1日の損失上限に達したため決済", q);
      } else if (risk.isCloseAllTime(now)) {
        await this.closeAll("週末前の決済", q);
      }
    }

    this.heartbeat(now, q);

    // 足が確定したら判断する（判断中なら待つ）
    if (this.evaluating) return;
    const expected = this.o.feed.expectedLastClosed(now);
    if (expected > this.state.lastEvaluatedBar && now >= expected + this.barMs + SETTLE_MS) {
      const ready = await this.o.feed.refresh(now);
      if (!ready && now < expected + this.barMs + BAR_WAIT_MAX_MS) return; // 少し待ってから取り直す
      if (!ready) log.warn("確定した足をまだ取得できないため、手元の足で判断します");
      this.state.lastEvaluatedBar = expected;
      store.save();
      this.startEvaluation("bar");
    } else if (this.volatilityTriggered(q, now)) {
      this.startEvaluation("volatility");
    }
  }

  /** Ctrl+C などで止めるまで動き続ける */
  async run(signal: AbortSignal): Promise<void> {
    this.startedAt = this.now();
    await this.start();
    log.info(`監視を始めます（${this.o.broker.mode === "live" ? "本番" : "ペーパートレード"} / ${this.o.cfg.symbol} / ${intervalLabel(this.o.cfg.timeframe)} / 戦略: ${this.o.strategy.name}）`);
    void this.o.notifier.send(`▶️ FX Bot を起動しました（${this.o.broker.mode === "live" ? "本番" : "ペーパー"} / ${this.o.cfg.symbol}）`);
    let errors = 0;
    while (!signal.aborted) {
      try {
        await this.step();
        errors = 0;
      } catch (e) {
        errors += 1;
        if (e instanceof GmoApiError && e.isMaintenance) {
          if (this.marketStatus !== "MAINTENANCE") log.warn("GMOコインがメンテナンス中です。終わるまで待ちます");
          this.marketStatus = "MAINTENANCE";
          this.lastStatusAt = this.now();
          await sleep(MINUTE, signal);
          continue;
        }
        log.error("見回り中にエラーが起きました", errorText(e));
        this.lastError = { time: this.now(), message: errorText(e) };
        this.o.journal.event("error", { message: errorText(e) });
        if (errors === 5) void this.o.notifier.send(`⚠️ エラーが続いています: ${errorText(e)}`, "loop-error");
        await sleep(Math.min(MINUTE, 2 * SECOND * errors), signal);
        continue;
      }
      await sleep(this.marketStatus === "OPEN" ? this.o.cfg.pollSeconds * SECOND : 30 * SECOND, signal);
    }
    log.info("停止します（判断の途中なら、終わるのを待ちます）");
    if (this.evaluating) await this.evaluating;
    this.o.store.save();
    this.o.journal.event("stop", {});
    const pos = this.o.broker.positions();
    const note = pos.length ? (this.o.broker.mode === "live" ? "（ポジションは損切り・利確の注文で守られたまま残ります）" : "（ペーパーのポジションは次の起動で続きから見ます）") : "";
    log.info(`停止しました${note}`);
    await this.o.notifier.send(`⏹️ FX Bot を停止しました${note}`);
  }

  /** 判断を待つ（テスト用） */
  async idle(): Promise<void> {
    if (this.evaluating) await this.evaluating;
  }

  /** いまの様子（ダッシュボード用） */
  status(): BotStatus {
    const now = this.now();
    const q = this.lastQuote;
    let usdJpy: number | null = null;
    const r = q?.rates.get("USD_JPY");
    if (r) usdJpy = (r.bid + r.ask) / 2;
    return {
      mode: this.o.broker.mode,
      symbol: this.o.cfg.symbol,
      strategy: this.o.strategy.name,
      marketStatus: this.marketStatus,
      quote: q ? { bid: q.bid, ask: q.ask, time: q.time, usdJpy } : null,
      evaluating: this.evaluating !== null,
      startedAt: this.startedAt,
      lastEvalAt: this.state.lastEval?.time ?? null,
      nextBarCloseAt: Math.floor(now / this.barMs) * this.barMs + this.barMs,
      lastError: this.lastError,
    };
  }

  /** 最後に取得したレート（円への換算に使うほかの通貨ペアも入っている） */
  latestQuote(): Quote | null {
    return this.lastQuote;
  }

  /** Bot のポジションをすべて決済する（ダッシュボードの「すべて決済」） */
  async requestCloseAll(reason: string): Promise<{ closed: ClosedTrade[]; remaining: number }> {
    if (this.marketStatus !== "OPEN") throw new Error("市場が閉まっているため、いまは決済できません");
    const q = await this.fetchQuote();
    if (!q) throw new Error("いまは取引できない状態のため、決済できません");
    const closed = await this.closeAll(reason, q);
    return { closed, remaining: this.o.broker.positions().length };
  }

  // ---------------- 判断 ----------------

  private startEvaluation(trigger: "bar" | "volatility") {
    this.evaluating = this.evaluate(trigger)
      .catch((e) => {
        log.error("判断の処理でエラーが起きました", errorText(e));
        this.lastError = { time: this.now(), message: errorText(e) };
        this.o.journal.event("error", { message: errorText(e) });
      })
      .finally(() => {
        this.evaluating = null;
      });
  }

  private async evaluate(trigger: "bar" | "volatility"): Promise<void> {
    const now = this.now();
    const q = this.lastQuote;
    const { risk, broker, strategy } = this.o;
    if (!q) return;

    // 判断しないときも、急変動の基準の価格は今の価格に合わせておく
    const skip = () => {
      this.state.lastEval = { time: now, mid: (q.bid + q.ask) / 2 };
    };

    // ポジションが無く、いまは新規注文できないなら、AI を呼ばない（費用の節約）
    if (!broker.positions().length) {
      const blocked = risk.entryBlockedReason(now);
      if (blocked) {
        if (blocked !== this.lastSkipReason) log.info(`判断はお休みします: ${blocked}`);
        this.lastSkipReason = blocked;
        return skip();
      }
    }
    this.lastSkipReason = "";
    if (this.o.feed.candles.length < MIN_CANDLES) {
      log.warn(`足が ${this.o.feed.candles.length} 本しかないため、まだ判断しません（${MIN_CANDLES} 本必要）`);
      return skip();
    }
    if (strategy.name === "ai" && !risk.canCallAi()) {
      if (!this.aiLimitNotified) {
        const msg = `今日の AI の呼び出し回数が上限（${this.o.cfg.ai.maxCallsPerDay}回）に達しました。明日の朝6:00まで新しい判断はしません（損切り・利確は動きます）`;
        log.warn(msg);
        void this.o.notifier.send(`⚠️ ${msg}`);
        this.aiLimitNotified = true;
      }
      return skip();
    }
    if (trigger === "volatility") log.info("前回の判断から大きく動いたため、判断し直します");

    const snapshot = this.snapshot(trigger, q, now);
    this.lastAtr = snapshot.ind.atr14;
    const decision = await strategy.decide(snapshot);
    if (strategy.name === "ai") risk.recordAiCall(decision.usage?.costUsd ?? 0);
    this.remember(decision, snapshot, now);
    const result = await this.lock.run(() => this.act(decision, snapshot));
    this.o.journal.decisionResult(result);
    this.o.store.save();
  }

  private remember(d: Decision, s: MarketSnapshot, now: number) {
    const st = this.state;
    st.lastEval = { time: now, mid: (s.bid + s.ask) / 2 };
    if (!d.error) {
      st.recentDecisions.unshift({ time: now, action: d.action, confidence: d.confidence, reason: d.reason.slice(0, 200) });
      st.recentDecisions = st.recentDecisions.slice(0, 10);
    }
    const dec = s.priceDecimals;
    const levels = d.stopLoss !== undefined ? ` 損切り ${fixed(d.stopLoss, dec)} / 利確 ${fixed(d.takeProfit ?? NaN, dec)}` : "";
    const cost = d.usage?.costUsd !== undefined ? `（AI 費用 約$${d.usage.costUsd.toFixed(3)}・今日 ${this.o.risk.state.aiCalls}回 約$${this.o.risk.state.aiCostUsd.toFixed(2)}）` : "";
    if (d.error) log.warn(`判断できませんでした: ${d.error}`);
    else log.info(`判断: ${d.action}（確信度 ${d.confidence}）${levels} ${d.reason}${cost}`);
    if (d.marketView) log.info(`相場の見立て: ${d.marketView}`);
    if (d.error) void this.o.notifier.send(`⚠️ 判断できませんでした: ${d.error}`, "decision-error", 30 * MINUTE);
    this.o.journal.event("decision", {
      trigger: s.trigger,
      bid: s.bid,
      ask: s.ask,
      action: d.action,
      confidence: d.confidence,
      stopLoss: d.stopLoss,
      takeProfit: d.takeProfit,
      reason: d.reason,
      marketView: d.marketView,
      error: d.error,
      usage: d.usage,
    });
  }

  /** 判断を実行する（鍵をかけた中で呼ぶ）。何をしたかを短い文で返す */
  private async act(d: Decision, s: MarketSnapshot): Promise<string> {
    const now = this.now();
    const q = this.lastQuote ?? null;
    const { risk, broker } = this.o;
    if (d.error) return "判断できなかったため、何もしませんでした";
    if (!q) return "レートが分からないため、何もしませんでした";
    const positions = broker.positions();

    if (positions.length) {
      if (d.action === "CLOSE") {
        let total = 0;
        let count = 0;
        for (const p of [...positions]) {
          const t = await broker.close(p, `判断による決済: ${d.reason.slice(0, 80)}`, q);
          if (t) {
            this.onClosed(t);
            total += t.pnlJpy;
            count += 1;
          }
        }
        return count ? `決済しました（損益 ${yen(total)}）` : "決済の結果を確認しています";
      }
      return d.action === "HOLD" ? "ポジションを持ったまま様子見" : "ポジションがあるため、新規注文はしません";
    }
    if (d.action !== "BUY" && d.action !== "SELL") return d.action === "CLOSE" ? "ポジションがないため、何もしません" : "様子見";

    // AI の返事を待つ間に動いた分を反映するため、最新のレートでチェックし直す
    const fresh: MarketSnapshot = { ...s, bid: q.bid, ask: q.ask, spreadPips: toPips(q.ask - q.bid, this.o.pipSize) };
    const v = risk.checkEntry(d, fresh, positions.length + broker.pendingCount(), broker.unrealizedJpy(q), now);
    if (!v.ok) {
      log.info(`見送り: ${v.reason}`);
      this.o.journal.event("skip", { action: d.action, reason: v.reason });
      return `見送り: ${v.reason}`;
    }
    const equity = await broker.equityJpy(q);
    const size = risk.units(v.stopDistance, equity, quoteToJpy(q.symbol, q.rates), this.o.rule);
    if (!size.units) {
      log.info(`見送り: ${size.note}`);
      this.o.journal.event("skip", { action: d.action, reason: size.note });
      return `見送り: ${size.note}`;
    }
    const pos = await broker.open({ side: d.action, units: size.units, stopDistance: v.stopDistance, takeDistance: v.takeDistance, reason: d.reason }, q);
    if (!pos) return broker.pendingCount() ? "注文の結果を確認しています" : "注文が成立しませんでした（くわしくはログを見てください）";
    const dec = decimalsOf(this.o.rule.tickSize);
    const msg = `${sideJa(pos.side)} ${pos.units.toLocaleString("ja-JP")}通貨 @${fixed(pos.entryPrice, dec)}（損切り ${fixed(pos.stopLoss, dec)} / 利確 ${fixed(pos.takeProfit, dec)}）`;
    log.info(`新規: ${msg}`);
    this.o.journal.event("open", { ...pos });
    void this.o.notifier.send(`🟢 新規 ${this.o.cfg.symbol} ${msg}\n理由: ${d.reason}`);
    return `新規: ${msg}`;
  }

  private async closeAll(reason: string, q: Quote): Promise<ClosedTrade[]> {
    const closed: ClosedTrade[] = [];
    await this.lock.run(async () => {
      for (const p of [...this.o.broker.positions()]) {
        const t = await this.o.broker.close(p, reason, q);
        if (t) {
          this.onClosed(t);
          closed.push(t);
        }
      }
    });
    return closed;
  }

  private onClosed(t: ClosedTrade) {
    const now = this.now();
    const { risk, journal, store } = this.o;
    const cooldown = risk.onTradeClosed(t.pnlJpy, now);
    journal.trade(t);
    journal.event("close", { ...t });
    const dec = decimalsOf(this.o.rule.tickSize);
    const msg = `${sideJa(t.side)} ${t.units.toLocaleString("ja-JP")}通貨 ${fixed(t.entryPrice, dec)} → ${fixed(t.exitPrice, dec)} 損益 ${yen(t.pnlJpy)}（${t.exitReason}）`;
    log.info(`決済: ${msg} / 今日の確定損益 ${yen(risk.state.realizedJpy)}`);
    void this.o.notifier.send(`${t.pnlJpy >= 0 ? "🔵" : "🔴"} 決済 ${t.symbol} ${msg}\n今日の確定損益 ${yen(risk.state.realizedJpy)}`);
    if (cooldown) {
      const m = `${this.o.cfg.risk.maxConsecutiveLosses}連敗したため、${this.o.cfg.risk.cooldownMinutes}分間 新規注文を休みます`;
      log.warn(m);
      void this.o.notifier.send(`⏸️ ${m}`);
    }
    if (!risk.state.haltedReason && risk.dailyLossHit(0)) {
      risk.halt("1日の損失上限に達したため、今日はもう新規注文しません");
      log.warn(risk.state.haltedReason!);
      void this.o.notifier.send(`⛔ ${risk.state.haltedReason}`);
    }
    store.save();
  }

  // ---------------- 道具 ----------------

  private async fetchQuote(): Promise<Quote | null> {
    const tickers = await this.o.market.tickers();
    const t = tickers.find((x) => x.symbol === this.o.cfg.symbol);
    if (!t) throw new Error(`${this.o.cfg.symbol} のレートが見つかりません`);
    const rates = new Map(tickers.map((x) => [x.symbol, { bid: x.bid, ask: x.ask }]));
    const q: Quote = { symbol: t.symbol, bid: t.bid, ask: t.ask, time: this.now(), rates };
    this.lastQuote = q;
    return t.status === "OPEN" ? q : null;
  }

  private async syncNow(q: Quote, now: number) {
    if (this.o.broker.mode !== "live") return;
    await this.lock.run(async () => {
      for (const t of await this.o.broker.sync(q)) this.onClosed(t);
      this.lastSyncAt = now;
    });
  }

  private volatilityTriggered(q: Quote, now: number): boolean {
    const k = this.o.cfg.ai.volatilityTriggerAtr;
    const last = this.state.lastEval;
    if (!(k > 0) || !last || !Number.isFinite(this.lastAtr)) return false;
    if (now - last.time < VOLATILITY_COOLDOWN_MS) return false;
    return Math.abs((q.bid + q.ask) / 2 - last.mid) >= k * this.lastAtr;
  }

  private snapshot(trigger: "bar" | "volatility", q: Quote, now: number): MarketSnapshot {
    const pos = this.o.broker.positions()[0] ?? null;
    const toJpy = quoteToJpy(q.symbol, q.rates);
    const view = pos
      ? {
          side: pos.side,
          units: pos.units,
          entryPrice: pos.entryPrice,
          stopLoss: pos.stopLoss,
          takeProfit: pos.takeProfit,
          openedAt: pos.openedAt,
          unrealizedJpy: pnlJpy(pos.side, pos.entryPrice, exitPriceOf(pos.side, q), pos.units, toJpy),
          unrealizedPips: toPips(pos.side === "BUY" ? q.bid - pos.entryPrice : pos.entryPrice - q.ask, this.o.pipSize),
        }
      : null;
    const r = this.o.cfg.risk;
    return buildSnapshot({
      symbol: this.o.cfg.symbol,
      now,
      trigger,
      timeframe: this.o.cfg.timeframe,
      higherTimeframe: this.o.cfg.higherTimeframe,
      candles: this.o.feed.candles,
      bid: q.bid,
      ask: q.ask,
      pipSize: this.o.pipSize,
      priceDecimals: decimalsOf(this.o.rule.tickSize),
      position: view,
      todayPnlJpy: this.o.risk.state.realizedJpy,
      consecutiveLosses: this.o.risk.state.consecutiveLosses,
      recentDecisions: this.state.recentDecisions.slice(0, 5),
      limits: { minStopPips: r.minStopPips, maxStopPips: r.maxStopPips, minRiskReward: r.minRiskReward, minConfidence: r.minConfidence },
      apiFeeRate: this.o.cfg.apiFeePercent / 100,
    });
  }

  private heartbeat(now: number, q: Quote) {
    if (now - this.lastHeartbeat < HEARTBEAT_MS) return;
    this.lastHeartbeat = now;
    const pos = this.o.broker.positions();
    const posText = pos.length ? pos.map((p) => `${sideJa(p.side)} ${p.units.toLocaleString("ja-JP")}通貨 @${p.entryPrice}`).join(", ") : "なし";
    const rs = this.o.risk.state;
    log.info(
      `稼働中: ${this.o.cfg.symbol} ${q.bid}/${q.ask} / ポジション ${posText} / 含み損益 ${yen(this.o.broker.unrealizedJpy(q))} / 今日の確定損益 ${yen(rs.realizedJpy)}（${rs.trades}回）/ AI ${rs.aiCalls}回 約$${rs.aiCostUsd.toFixed(2)}`,
    );
  }
}
