// デモ表示（架空のデータ）
//   市場が閉まっている週末でも、ダッシュボードの見た目と操作を試せるようにする。
//   数字・判断・取引はすべて作りもので、注文もしない（画面の上にもそう表示する）

import type { Config } from "../config.js";
import { intervalLabel } from "../market/candles.js";
import { tradingDay, tradingDayStart } from "../util/time.js";
import { describeSettings } from "./source.js";
import type { DashboardData, DashboardSource, DecisionView, TradeView } from "./types.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;

/** いつも同じ並びになる乱数 */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REASONS = {
  buy: "1時間足は上向きの流れが続いていて、15分足も EMA20 の上で一度下げてから反発しました。RSI は 55 前後で過熱していません。直近の安値の少し下に損切りを置けば、利確の幅を損切りの幅の2倍とれます。",
  hold: "方向がはっきりしません。15分足はボリンジャーバンドの真ん中あたりでもみ合っていて、ADX も 18 と弱いので、様子を見ます。",
  holdWithPosition: "上向きの流れは続いています。損切り・利確の位置はそのままにして、ポジションを持ち続けます。",
  sell: "15分足では上値が重くなってきましたが、1時間足の上向きの流れに逆らう形になるので、確信は持てません。",
  sellEntry: "150.30 付近で3回はね返され、15分足の MACD も下向きに変わりました。直近の高値の上に損切りを置き、150円ちょうどまでの下げを狙います。",
  view: "ドル円は 150円台の前半で底堅い動き。米国の金利が高いまま続いていてドルが買われやすい一方、150.50 付近では売りが出やすそうです。",
};

export class DemoSource implements DashboardSource {
  private readonly trades: TradeView[] = [];
  private readonly decisions: DecisionView[] = [];
  private readonly logs: DashboardData["logs"] = [];
  private stopSwitch = false;
  private position: { side: "BUY"; units: number; entryPrice: number; stopLoss: number; takeProfit: number; openedAt: number; reason: string } | null;
  private readonly startedAt: number;
  private realizedToday = 0;

  constructor(
    private readonly cfg: Config,
    private readonly now: () => number = () => Date.now(),
  ) {
    const t = this.now();
    this.startedAt = t - 6 * HOUR;
    const rand = seeded(20261221);
    const dayStart = tradingDayStart(tradingDay(t));

    // 過去3週間の取引（平日の日中だけ）
    let price = 149.2;
    for (let i = 34; i >= 1; i--) {
      let closedAt = t - 2 * HOUR - Math.round(i * 0.6 * DAY) - Math.round(rand() * 6 * HOUR);
      const wd = new Date(closedAt + JST).getUTCDay();
      if (wd === 0) closedAt -= 2 * DAY;
      if (wd === 6) closedAt -= DAY;
      if (closedAt >= dayStart) continue;
      price += (rand() - 0.42) * 0.25;
      const win = rand() < 0.52;
      const side = rand() < 0.6 ? "BUY" : "SELL";
      const pips = win ? 14 + rand() * 18 : -(8 + rand() * 9);
      const entry = Number(price.toFixed(3));
      const exit = Number((side === "BUY" ? entry + pips / 100 : entry - pips / 100).toFixed(3));
      this.trades.push({
        id: `demo-${35 - i}`,
        side,
        units: 1000,
        entryPrice: entry,
        exitPrice: exit,
        openedAt: closedAt - Math.round((0.5 + rand() * 4) * HOUR),
        closedAt,
        pnlJpy: Math.round(pips * 10 - 6),
        exitReason: win ? "利確" : rand() < 0.3 ? "判断による決済: 流れが変わったため" : "損切り",
      });
    }
    this.trades.sort((a, b) => a.closedAt - b.closedAt);

    // 今日の取引
    const today: [number, number, "BUY" | "SELL", string][] = [
      [5.2, 296, "BUY", "利確"],
      [3.4, -156, "SELL", "損切り"],
    ];
    const todayTrades: TradeView[] = [];
    for (const [hoursAgo, pnl, side, reason] of today) {
      const closedAt = Math.max(dayStart + 10 * MIN, t - hoursAgo * HOUR);
      const move = (pnl + 6) / 1000;
      const trade: TradeView = {
        id: `demo-today-${this.trades.length}`,
        side,
        units: 1000,
        entryPrice: 150.012,
        exitPrice: Number((side === "BUY" ? 150.012 + move : 150.012 - move).toFixed(3)),
        openedAt: closedAt - 70 * MIN,
        closedAt,
        pnlJpy: pnl,
        exitReason: reason,
      };
      this.trades.push(trade);
      todayTrades.push(trade);
      this.realizedToday += pnl;
    }

    // いま持っているポジション
    const openedAt = t - 80 * MIN;
    this.position = { side: "BUY", units: 1000, entryPrice: 150.004, stopLoss: 149.854, takeProfit: 150.304, openedAt, reason: REASONS.buy };

    // 判断の履歴（15分ごと）
    const bar = 15 * MIN;
    const lastBar = Math.floor(t / bar) * bar;
    const entries = [...todayTrades.map((x) => ({ side: x.side, openedAt: x.openedAt, closedAt: x.closedAt, price: x.entryPrice })), { side: "BUY" as const, openedAt, closedAt: Infinity, price: 150.004 }];
    for (let k = 23; k >= 0; k--) {
      const time = lastBar - k * bar + 6_000;
      const entry = entries.find((e) => Math.abs(time - e.openedAt) < bar / 2);
      const hasPos = entries.some((e) => time > e.openedAt && time < e.closedAt);
      let d: DecisionView;
      if (entry) {
        const buy = entry.side === "BUY";
        const sl = Number((buy ? entry.price - 0.15 : entry.price + 0.15).toFixed(3));
        const tp = Number((buy ? entry.price + 0.3 : entry.price - 0.3).toFixed(3));
        d = {
          time,
          trigger: "bar",
          action: entry.side,
          confidence: buy ? 72 : 64,
          stopLoss: sl,
          takeProfit: tp,
          reason: buy ? REASONS.buy : REASONS.sellEntry,
          marketView: REASONS.view,
          result: `新規: ${buy ? "買い" : "売り"} 1,000通貨 @${entry.price.toFixed(3)}（損切り ${sl.toFixed(3)} / 利確 ${tp.toFixed(3)}）`,
        };
      } else if (k === 9 && !hasPos) {
        d = { time, trigger: "bar", action: "SELL", confidence: 55, stopLoss: 150.18, takeProfit: 149.84, reason: REASONS.sell, marketView: REASONS.view, result: "見送り: 確信度 55 が基準 60 未満です" };
      } else if (k === 14 && !hasPos) {
        d = { time, trigger: "volatility", action: "HOLD", confidence: 50, reason: REASONS.hold, marketView: REASONS.view, result: "様子見" };
      } else {
        d = {
          time,
          trigger: "bar",
          action: "HOLD",
          confidence: 45 + Math.round(rand() * 15),
          reason: hasPos ? REASONS.holdWithPosition : REASONS.hold,
          marketView: REASONS.view,
          result: hasPos ? "ポジションを持ったまま様子見" : "様子見",
        };
      }
      d.costUsd = Number((0.028 + rand() * 0.015).toFixed(4));
      d.model = cfg.ai.model;
      this.decisions.unshift(d);
    }

    this.logs.push(
      { time: this.startedAt, level: "INFO", message: "監視を始めます（ペーパートレード / USD_JPY / 15分足 / 戦略: ai）" },
      { time: this.startedAt + 2_000, level: "INFO", message: "過去の足を読み込みました: 667本（15分足）" },
      { time: openedAt - 4_000, level: "INFO", message: "判断: BUY（確信度 72） 損切り 149.854 / 利確 150.304" },
      { time: openedAt, level: "INFO", message: "新規: 買い 1,000通貨 @150.004（損切り 149.854 / 利確 150.304）" },
      { time: t - 40 * MIN, level: "WARN", message: "スプレッドが一時的に広がっています（1.8 pips）" },
      { time: t - 30 * MIN, level: "INFO", message: "判断: HOLD（確信度 52） 上向きの流れは続いています。" },
    );
  }

  private livePrice(t: number): number {
    // ゆっくり揺れる、作りもののレート
    return 150.116 + 0.012 * Math.sin(t / 9_000) + 0.006 * Math.sin(t / 2_300);
  }

  async snapshot(): Promise<DashboardData> {
    const t = this.now();
    const bid = Number(this.livePrice(t).toFixed(3));
    const ask = Number((bid + 0.004).toFixed(3));
    const p = this.position;
    const current = p ? bid : null;
    const unrealized = p && current !== null ? Math.round((current - p.entryPrice) * p.units) : null;
    const balance = 100000 + this.trades.reduce((s, x) => s + x.pnlJpy, 0);
    const day = tradingDay(t);
    const todayTrades = this.trades.filter((x) => x.closedAt >= tradingDayStart(day));
    const bar = 15 * MIN;
    return {
      generatedAt: t,
      demo: true,
      bot: {
        mode: "paper",
        symbol: "USD_JPY",
        timeframe: intervalLabel("15min"),
        strategy: "ai",
        strategyLabel: `AI（${this.cfg.ai.model}）`,
        marketStatus: "OPEN",
        evaluating: false,
        startedAt: this.startedAt,
        lastEvalAt: this.decisions[0]?.time ?? null,
        nextBarCloseAt: Math.floor(t / bar) * bar + bar,
        lastError: null,
      },
      priceDecimals: 3,
      quote: { bid, ask, spreadPips: Math.round((ask - bid) * 1000) / 10, time: t },
      usdJpy: bid,
      today: {
        day,
        dayStart: tradingDayStart(day),
        realizedJpy: this.realizedToday,
        trades: todayTrades.length,
        wins: todayTrades.filter((x) => x.pnlJpy > 0).length,
        aiCalls: this.decisions.length + 7,
        aiCostUsd: this.decisions.reduce((s, d) => s + (d.costUsd ?? 0), 0) + 7 * 0.034,
      },
      limits: { maxDailyLossJpy: this.cfg.risk.maxDailyLossJpy, maxAiCallsPerDay: this.cfg.ai.maxCallsPerDay, minConfidence: this.cfg.risk.minConfidence },
      account: { balanceJpy: balance, equityJpy: balance + (unrealized ?? 0), unrealizedJpy: unrealized },
      entries: this.stopSwitch ? { state: "stopped", reason: "停止スイッチが入っています", stopSwitch: true } : { state: "open", reason: null, stopSwitch: false },
      position: p
        ? {
            id: "demo-open",
            side: p.side,
            units: p.units,
            entryPrice: p.entryPrice,
            stopLoss: p.stopLoss,
            takeProfit: p.takeProfit,
            openedAt: p.openedAt,
            currentPrice: current,
            unrealizedJpy: unrealized,
            unrealizedPips: current !== null ? Math.round((current - p.entryPrice) * 1000) / 10 : null,
            protected: null,
            reason: p.reason,
          }
        : null,
      pendingOrders: 0,
      decisions: this.decisions,
      trades: this.trades,
      logs: this.logs,
      settings: [{ label: "表示", value: "デモ（架空のデータ。注文はしません）" }, ...describeSettings(this.cfg)],
    };
  }

  async setEntries(enabled: boolean): Promise<string> {
    this.stopSwitch = !enabled;
    this.logs.push({ time: this.now(), level: "INFO", message: `ダッシュボードから: 新規注文を${enabled ? "再開" : "停止"}（デモ）` });
    return `${enabled ? "新規注文の受け付けを再開しました" : "新規注文を止めました"}（デモなので、実際には何も変わりません）`;
  }

  async closeAll(stopEntries: boolean): Promise<string> {
    if (stopEntries) this.stopSwitch = true;
    const p = this.position;
    if (!p) return "ポジションはありませんでした（デモ）";
    const t = this.now();
    const exit = Number(this.livePrice(t).toFixed(3));
    const pnl = Math.round((exit - p.entryPrice) * p.units - 6);
    this.trades.push({ id: "demo-closed", side: p.side, units: p.units, entryPrice: p.entryPrice, exitPrice: exit, openedAt: p.openedAt, closedAt: t, pnlJpy: pnl, exitReason: "ダッシュボードから全決済" });
    this.realizedToday += pnl;
    this.position = null;
    this.logs.push({ time: t, level: "INFO", message: `決済（デモ）: 買い 1,000通貨 損益 ${pnl}円` });
    return `1件 決済しました（デモ・損益 ${pnl >= 0 ? "+" : ""}${pnl}円）${stopEntries ? "。新規注文は止めています" : ""}`;
  }
}
