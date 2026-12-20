// 動いている Bot の中身を、ダッシュボードに出す形にまとめる

import type { Bot } from "../bot.js";
import { exitPriceOf, pnlJpy, quoteToJpy, type Broker, type Quote } from "../broker/types.js";
import type { Config } from "../config.js";
import type { SymbolRule } from "../gmo/types.js";
import type { Journal } from "../journal.js";
import { intervalLabel } from "../market/candles.js";
import type { RiskManager } from "../risk.js";
import type { StateStore } from "../state.js";
import { errorText, log, recentLogs } from "../util/log.js";
import { decimalsOf, toPips, yen } from "../util/num.js";
import { formatJstShort, tradingDayStart } from "../util/time.js";
import type { DashboardData, DashboardSource, EntryState, PositionView } from "./types.js";

export interface BotDashboardOptions {
  bot: Bot;
  cfg: Config;
  risk: RiskManager;
  broker: Broker;
  store: StateStore;
  journal: Journal;
  rule: SymbolRule;
  pipSize: number;
  /** 設定ファイルの場所（表示用） */
  configSource?: string;
  now?: () => number;
}

/** 本番の資金（GMO の時価評価総額）を取り直す間隔 */
const EQUITY_TTL_MS = 60_000;

export class BotDashboardSource implements DashboardSource {
  private readonly now: () => number;
  private equityCache: { at: number; value: number | null } | null = null;
  private equityLoading = false;

  constructor(private readonly o: BotDashboardOptions) {
    this.now = o.now ?? (() => Date.now());
  }

  async snapshot(): Promise<DashboardData> {
    const now = this.now();
    const { bot, cfg, risk, broker, journal, store } = this.o;
    const st = bot.status();
    const q = bot.latestQuote();
    const rs = risk.state;

    let unrealized: number | null = null;
    let position: PositionView | null = null;
    const pos = broker.positions()[0];
    if (q) {
      try {
        unrealized = broker.unrealizedJpy(q);
      } catch {
        unrealized = null;
      }
    }
    if (pos) {
      let current: number | null = null;
      let pnl: number | null = null;
      let pips: number | null = null;
      if (q) {
        current = exitPriceOf(pos.side, q);
        pips = (pos.side === "BUY" ? current - pos.entryPrice : pos.entryPrice - current) / this.o.pipSize;
        try {
          pnl = pnlJpy(pos.side, pos.entryPrice, current, pos.units, quoteToJpy(q.symbol, q.rates));
        } catch {
          pnl = null;
        }
      }
      position = {
        id: pos.id,
        side: pos.side,
        units: pos.units,
        entryPrice: pos.entryPrice,
        stopLoss: pos.stopLoss,
        takeProfit: pos.takeProfit,
        openedAt: pos.openedAt,
        currentPrice: current,
        unrealizedJpy: pnl,
        unrealizedPips: pips,
        protected: broker.mode === "live" ? Boolean(pos.protectOrderIds?.length) : null,
        reason: pos.reason,
      };
    }

    const balance = broker.mode === "paper" ? store.state.paper.balanceJpy : null;
    const equity = broker.mode === "paper" ? (balance ?? 0) + (unrealized ?? 0) : this.liveEquity(q);

    return {
      generatedAt: now,
      demo: false,
      bot: {
        mode: broker.mode,
        symbol: cfg.symbol,
        timeframe: intervalLabel(cfg.timeframe),
        strategy: st.strategy,
        strategyLabel: st.strategy === "ai" ? `AI（${cfg.ai.model}）` : "テクニカル（AI なし）",
        marketStatus: st.marketStatus,
        evaluating: st.evaluating,
        startedAt: st.startedAt,
        lastEvalAt: st.lastEvalAt,
        nextBarCloseAt: st.nextBarCloseAt,
        lastError: st.lastError,
      },
      priceDecimals: decimalsOf(this.o.rule.tickSize),
      quote: st.quote ? { bid: st.quote.bid, ask: st.quote.ask, spreadPips: toPips(st.quote.ask - st.quote.bid, this.o.pipSize), time: st.quote.time } : null,
      usdJpy: st.quote?.usdJpy ?? null,
      today: {
        day: rs.day,
        dayStart: tradingDayStart(rs.day),
        realizedJpy: rs.realizedJpy,
        trades: rs.trades,
        wins: rs.wins,
        aiCalls: rs.aiCalls,
        aiCostUsd: rs.aiCostUsd,
      },
      limits: {
        maxDailyLossJpy: cfg.risk.maxDailyLossJpy,
        maxAiCallsPerDay: cfg.ai.maxCallsPerDay,
        minConfidence: cfg.risk.minConfidence,
      },
      account: { balanceJpy: balance, equityJpy: equity, unrealizedJpy: pos ? unrealized : null },
      entries: this.entries(now),
      position,
      pendingOrders: broker.pendingCount(),
      decisions: journal.decisions
        .slice(-60)
        .reverse()
        .map((d) => ({
          time: d.time,
          trigger: d.trigger,
          action: d.action,
          confidence: d.confidence,
          stopLoss: d.stopLoss,
          takeProfit: d.takeProfit,
          reason: d.reason,
          marketView: d.marketView,
          error: d.error,
          costUsd: d.costUsd,
          model: d.model,
          result: d.result,
        })),
      trades: journal.trades.map((t) => ({
        id: t.id,
        side: t.side,
        units: t.units,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        openedAt: t.openedAt,
        closedAt: t.closedAt,
        pnlJpy: t.pnlJpy,
        exitReason: t.exitReason,
      })),
      logs: recentLogs()
        .filter((l) => l.level !== "DEBUG")
        .slice(-200),
      settings: describeSettings(cfg, this.o.configSource),
    };
  }

  async setEntries(enabled: boolean): Promise<string> {
    this.o.risk.setKillSwitch(!enabled);
    this.o.journal.event("manual", { action: enabled ? "resume-entries" : "stop-entries" });
    let msg = enabled ? "新規注文の受け付けを再開しました" : "新規注文を止めました（持っているポジションの損切り・利確は、そのまま動きます）";
    log.info(`ダッシュボードから: ${msg}`);
    const still = enabled ? this.entries(this.now()) : null;
    if (still && still.state !== "open" && still.reason) msg += `。ただし、いまは「${still.reason}」ため新規注文しません`;
    return msg;
  }

  async closeAll(stopEntries: boolean): Promise<string> {
    if (stopEntries) this.o.risk.setKillSwitch(true);
    const tail = stopEntries ? "。新規注文は止めています（再開するときは「新規注文を再開する」）" : "";
    if (!this.o.broker.positions().length) return `ポジションはありませんでした${tail}`;
    log.info(`ダッシュボードから: すべて決済します${stopEntries ? "（新規注文も止めます）" : ""}`);
    this.o.journal.event("manual", { action: "close-all", stopEntries });
    const r = await this.o.bot.requestCloseAll("ダッシュボードから全決済");
    const total = r.closed.reduce((s, t) => s + t.pnlJpy, 0);
    let msg = r.closed.length ? `${r.closed.length}件 決済しました（損益 ${yen(total)}）` : "決済の結果を確認しています。少しあとで表示が変わります";
    if (r.remaining && r.closed.length) msg += `。まだ ${r.remaining}件 残っています（ログを確認してください）`;
    return msg + tail;
  }

  private entries(now: number): DashboardData["entries"] {
    const { risk, cfg } = this.o;
    const stopSwitch = risk.killSwitchOn();
    let state: EntryState = "open";
    let reason: string | null = null;
    if (stopSwitch) {
      state = "stopped";
      reason = "停止スイッチが入っています";
    } else if (risk.state.haltedReason) {
      state = "halted";
      reason = risk.state.haltedReason;
    } else if (now < risk.state.cooldownUntil) {
      state = "cooldown";
      reason = `${cfg.risk.maxConsecutiveLosses}連敗したため、${formatJstShort(risk.state.cooldownUntil)} まで休んでいます`;
    } else {
      const r = risk.noEntryTimeReason(now);
      if (r) {
        state = "schedule";
        reason = r;
      }
    }
    return { state, reason, stopSwitch };
  }

  /** 本番の資金。GMO への問い合わせは1分に1回まで（待たずに前の値を返す） */
  private liveEquity(q: Quote | null): number | null {
    const now = this.now();
    const stale = !this.equityCache || now - this.equityCache.at >= EQUITY_TTL_MS;
    if (stale && !this.equityLoading && q) {
      this.equityLoading = true;
      this.o.broker
        .equityJpy(q)
        .then((value) => {
          this.equityCache = { at: this.now(), value };
        })
        .catch((e) => {
          log.debug("ダッシュボード用の資金を取得できませんでした", errorText(e));
          this.equityCache = { at: this.now(), value: this.equityCache?.value ?? null };
        })
        .finally(() => {
          this.equityLoading = false;
        });
    }
    return this.equityCache?.value ?? null;
  }
}

/** 設定の要約（画面の「設定」欄） */
export function describeSettings(cfg: Config, source?: string): { label: string; value: string }[] {
  const r = cfg.risk;
  const n = (v: number) => v.toLocaleString("ja-JP");
  const rows = [
    { label: "通貨ペア", value: cfg.symbol },
    { label: "判断する足", value: `${intervalLabel(cfg.timeframe)}（大きな流れは ${intervalLabel(cfg.higherTimeframe)}）` },
    {
      label: "戦略",
      value: cfg.strategy === "ai" ? `AI（${cfg.ai.model}・effort ${cfg.ai.effort}・1日 ${cfg.ai.maxCallsPerDay}回まで）` : "テクニカル（AI なし）",
    },
    { label: "1回の数量", value: r.sizing === "fixed" ? `${n(r.units)}通貨` : `損切りになったときの損失が資金の ${r.riskPercent}%（上限 ${n(r.maxUnits)}通貨）` },
    { label: "損切り幅", value: `${r.minStopPips}〜${r.maxStopPips} pips（利確幅は損切り幅の ${r.minRiskReward}倍以上）` },
    { label: "確信度の基準", value: `${r.minConfidence} 以上で新規注文` },
    { label: "スプレッドの上限", value: `${r.maxSpreadPips} pips` },
    { label: "1日の損失上限", value: `${n(r.maxDailyLossJpy)}円（確定＋含み。届いたら全決済して、その日は新規注文しない）` },
    { label: "連敗したとき", value: `${r.maxConsecutiveLosses}連敗で ${r.cooldownMinutes}分休む` },
    { label: "新規注文しない時間", value: cfg.schedule.noEntryTimesJst.length ? cfg.schedule.noEntryTimesJst.join("、") : "なし" },
    {
      label: "週末",
      value: `${cfg.schedule.noNewEntriesFromJst || "—"} から新規注文しない / ${cfg.schedule.closeAllAtJst ? `${cfg.schedule.closeAllAtJst} に全決済` : "全決済しない"}`,
    },
    { label: "API 手数料", value: `約定金額の ${cfg.apiFeePercent}%（ペーパーとバックテストの損益にも含めます）` },
  ];
  if (source) rows.push({ label: "設定ファイル", value: source });
  return rows;
}
