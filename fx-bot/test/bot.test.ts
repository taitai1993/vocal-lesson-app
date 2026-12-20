// 監視ループとバックテストのテスト（時計・相場・戦略を偽物にして動かす）

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runBacktest, summarize, checkExit, type BacktestData } from "../src/backtest.js";
import { Bot, type CandleSource, type MarketSource } from "../src/bot.js";
import { PaperBroker } from "../src/broker/paper.js";
import type { Config } from "../src/config.js";
import type { MarketStatus, Ticker } from "../src/gmo/types.js";
import { Journal } from "../src/journal.js";
import type { Candle } from "../src/market/candles.js";
import { Notifier } from "../src/notify.js";
import { RiskManager } from "../src/risk.js";
import { freshState, StateStore } from "../src/state.js";
import type { Decision, MarketSnapshot, Strategy } from "../src/strategy/types.js";
import { MINUTE, SECOND } from "../src/util/time.js";
import { RULE, syntheticCandles, testConfig } from "./helpers.js";

const M15 = 15 * MINUTE;
const jst = (y: number, mo: number, d: number, h: number, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h - 9, mi, s);

class FakeMarket implements MarketSource {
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

class FakeFeed implements CandleSource {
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
class ScriptedStrategy implements Strategy {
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

const buyNow = (s: MarketSnapshot): Partial<Decision> => ({ action: "BUY", confidence: 80, stopLoss: Number((s.ask - 0.15).toFixed(3)), takeProfit: Number((s.ask + 0.3).toFixed(3)) });

function setup(start: number, next: (s: MarketSnapshot, n: number) => Partial<Decision>, cfgOverrides: unknown = {}) {
  let now = start;
  const clock = () => now;
  const cfg: Config = testConfig(cfgOverrides);
  const store = new StateStore(null, freshState("paper", "USD_JPY", start, 100000));
  const market = new FakeMarket();
  const feed = new FakeFeed(start);
  const strategy = new ScriptedStrategy(next);
  const risk = new RiskManager(cfg, store.state.risk, 0.01, null);
  const broker = new PaperBroker(store, RULE, clock);
  const bot = new Bot({ cfg, market, broker, strategy, risk, store, journal: new Journal(null, "paper"), notifier: new Notifier(), feed, rule: RULE, pipSize: 0.01, now: clock });
  return {
    bot,
    market,
    feed,
    strategy,
    risk,
    broker,
    store,
    advance: (ms: number) => {
      now += ms;
    },
    /** 1回見回って、判断が終わるのを待つ */
    tick: async () => {
      await bot.step();
      await bot.idle();
    },
  };
}

describe("監視ループ", () => {
  // 2026-12-16（水）10:15:06 日本時間 — 10:00 の15分足が確定した直後
  const T = jst(2026, 12, 16, 10, 15, 6);

  it("足が確定したら判断して建て、利確に届いたら決済する。同じ足では二度判断しない", async () => {
    const t = setup(T, (s, n) => (n === 1 ? buyNow(s) : {}));
    await t.bot.start();
    await t.tick();
    assert.equal(t.strategy.calls.length, 1);
    assert.equal(t.broker.positions().length, 1);
    assert.equal(t.broker.positions()[0].entryPrice, 150.004);
    assert.equal(t.risk.state.aiCalls, 1);

    t.advance(5 * SECOND);
    await t.tick();
    assert.equal(t.strategy.calls.length, 1); // 同じ足

    t.market.set(150.31);
    t.advance(5 * SECOND);
    await t.tick();
    assert.equal(t.broker.positions().length, 0);
    assert.ok(Math.abs(t.risk.state.realizedJpy - 300) < 1e-6);
    assert.equal(t.risk.state.wins, 1);
  });

  it("ポジションがあるときは、AI の CLOSE で決済する", async () => {
    const t = setup(T, (s, n) => (n === 1 ? buyNow(s) : { action: "CLOSE", confidence: 70, reason: "流れが変わった" }));
    await t.bot.start();
    await t.tick();
    assert.equal(t.broker.positions().length, 1);
    t.market.set(150.05);
    t.advance(15 * MINUTE);
    await t.tick();
    assert.equal(t.strategy.calls.length, 2);
    assert.equal(t.broker.positions().length, 0);
    assert.ok(Math.abs(t.risk.state.realizedJpy - 46) < 1e-6);
  });

  it("新規注文できない時間帯でポジションが無ければ、AI を呼ばない（費用の節約）", async () => {
    const t = setup(jst(2026, 12, 16, 6, 15, 6), () => ({ action: "BUY" }));
    await t.bot.start();
    await t.tick();
    assert.equal(t.strategy.calls.length, 0);
    assert.equal(t.risk.state.aiCalls, 0);
  });

  it("市場が閉まっている間は何もしない", async () => {
    const t = setup(T, buyNow);
    t.market.status_ = "CLOSE";
    await t.bot.start();
    await t.tick();
    assert.equal(t.strategy.calls.length, 0);
  });

  it("1日の損失上限に達したら全決済して、その日は新規注文しない", async () => {
    const t = setup(T, (s, n) => (n === 1 ? buyNow(s) : { action: "BUY", confidence: 90, stopLoss: s.ask - 0.15, takeProfit: s.ask + 0.3 }));
    await t.bot.start();
    t.risk.state.realizedJpy = -2950;
    await t.tick();
    assert.equal(t.broker.positions().length, 1);
    t.market.set(149.9); // 含み損 -104円 → 合計 -3,054円
    t.advance(5 * SECOND);
    await t.tick();
    assert.equal(t.broker.positions().length, 0);
    assert.match(t.risk.state.haltedReason ?? "", /損失上限/);
    // 次の足では AI を呼ばない
    t.advance(15 * MINUTE);
    await t.tick();
    assert.equal(t.strategy.calls.length, 1);
  });

  it("週末前の時刻になったら全決済する", async () => {
    const t = setup(jst(2026, 12, 18, 22, 15, 6), (s, n) => (n === 1 ? buyNow(s) : {}));
    await t.bot.start();
    await t.tick();
    assert.equal(t.broker.positions().length, 1);
    t.advance(jst(2026, 12, 19, 4, 1) - jst(2026, 12, 18, 22, 15, 6));
    await t.tick();
    assert.equal(t.broker.positions().length, 0);
  });

  it("AI の呼び出しが1日の上限に達したら、それ以上は呼ばない", async () => {
    const t = setup(T, () => ({}), { ai: { maxCallsPerDay: 2 } });
    await t.bot.start();
    for (let i = 0; i < 4; i++) {
      await t.tick();
      t.advance(15 * MINUTE);
    }
    assert.equal(t.strategy.calls.length, 2);
  });

  it("前回の判断から ATR 以上動いたら、足の確定を待たずに判断し直す", async () => {
    const t = setup(T, () => ({}));
    await t.bot.start();
    await t.tick();
    assert.equal(t.strategy.calls.length, 1);
    const atr = t.strategy.calls[0].ind.atr14;
    t.market.set(Number((150 + atr * 1.5).toFixed(3)));
    t.advance(6 * MINUTE);
    await t.tick();
    assert.equal(t.strategy.calls.length, 2);
    assert.equal(t.strategy.calls[1].trigger, "volatility");
    // すぐにはもう一度は判断しない（5分あける）
    t.market.set(Number((150 + atr * 3).toFixed(3)));
    t.advance(1 * MINUTE);
    await t.tick();
    assert.equal(t.strategy.calls.length, 2);
  });

  it("停止ファイル（STOP）があるうちは新規注文しない。消せば再開する", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fxbot-"));
    const stopFile = join(dir, "STOP");
    const risk = new RiskManager(testConfig(), freshState("paper", "USD_JPY", T, 100000).risk, 0.01, stopFile);
    assert.equal(risk.entryBlockedReason(T), null);
    writeFileSync(stopFile, "");
    assert.match(risk.entryBlockedReason(T) ?? "", /停止ファイル/);
    rmSync(dir, { recursive: true });
    assert.equal(risk.entryBlockedReason(T), null);
  });
});

// ---------------------------------------------------------------------------

describe("バックテスト", () => {
  /** 月曜 08:00 から、平らな相場の15分足を n 本。edit で一部の足を書き換える */
  function flatData(n: number, edit: (i: number, c: Candle) => Candle = (_, c) => c): BacktestData {
    const t0 = jst(2026, 12, 14, 8, 0);
    const bid: Candle[] = [];
    const ask: Candle[] = [];
    for (let i = 0; i < n; i++) {
      const c = edit(i, { time: t0 + i * M15, open: 150, high: 150.02, low: 149.98, close: 150 });
      bid.push(c);
      ask.push({ time: c.time, open: c.open + 0.004, high: c.high + 0.004, low: c.low + 0.004, close: c.close + 0.004 });
    }
    return { bid, ask };
  }
  const cfg = testConfig({ apiFeePercent: 0 });
  const t0 = jst(2026, 12, 14, 8, 0);
  const from = t0 + 230 * M15; // 水曜 17:30
  const base = { cfg, rule: RULE, pipSize: 0.01, from, to: t0 + 300 * M15, quoteToJpy: 1, maxAiCalls: 1000 };

  it("判断した足の次の足の始値で建て、利確に届いたら利確価格で決済する", async () => {
    const data = flatData(300, (i, c) => (i === 233 ? { ...c, high: 150.35 } : c));
    const strategy = new ScriptedStrategy((s, n) => (n === 1 ? buyNow(s) : {}), "technical");
    const r = await runBacktest({ ...base, data, strategy });
    assert.equal(r.trades.length, 1);
    const t = r.trades[0];
    assert.equal(t.entryPrice, 150.004);
    assert.equal(t.exitPrice, 150.304);
    assert.equal(t.exitReason, "利確");
    assert.equal(t.openedAt, t0 + 231 * M15);
    const s = summarize(r);
    assert.ok(Math.abs(s.netJpy - 300) < 1e-6);
    assert.equal(s.winRate, 1);
  });

  it("API 手数料（新規・決済の約定ごとに 0.002%）を損益から差し引く", async () => {
    const data = flatData(300, (i, c) => (i === 233 ? { ...c, high: 150.35 } : c));
    const strategy = new ScriptedStrategy((s, n) => (n === 1 ? buyNow(s) : {}), "technical");
    const r = await runBacktest({ ...base, cfg: testConfig(), data, strategy });
    // 300円 − 新規 1000×150.004×0.002% − 決済 1000×150.304×0.002%（約6円）
    assert.ok(Math.abs(r.trades[0].pnlJpy - (300 - 3.00008 - 3.00608)) < 1e-6);
  });

  it("同じ足で損切りと利確の両方に届いたら、損切りとみなす（控えめな見積もり）", async () => {
    const data = flatData(300, (i, c) => (i === 233 ? { ...c, high: 150.4, low: 149.8 } : c));
    const strategy = new ScriptedStrategy((s, n) => (n === 1 ? buyNow(s) : {}), "technical");
    const r = await runBacktest({ ...base, data, strategy });
    assert.equal(r.trades[0].exitReason, "損切り");
    assert.ok(Math.abs(r.trades[0].pnlJpy - -150) < 1e-6);
  });

  it("窓を開けて損切りを越えたら、始値で決済する", () => {
    const pos = { side: "BUY" as const, units: 1000, entryPrice: 150, stopLoss: 149.85, takeProfit: 150.3, openedAt: 0, id: "x", openFeeJpy: 0 };
    const gap = { time: 0, open: 149.7, high: 149.75, low: 149.6, close: 149.7 };
    assert.deepEqual(checkExit(pos, gap, gap), { price: 149.7, reason: "損切り（窓開け）" });
  });

  it("AI の呼び出し回数の上限で打ち切る", async () => {
    const strategy = new ScriptedStrategy(() => ({}), "ai");
    const r = await runBacktest({ ...base, data: flatData(300), strategy, maxAiCalls: 3 });
    assert.equal(r.aiCalls, 3);
    assert.ok(r.stoppedEarly);
    assert.ok(Math.abs(r.aiCostUsd - 0.03) < 1e-9);
  });
});
