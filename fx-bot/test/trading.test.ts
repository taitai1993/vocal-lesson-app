// リスク管理・ペーパー・本番（GMO の偽物を相手に）のテスト

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LiveBroker } from "../src/broker/live.js";
import { PaperBroker } from "../src/broker/paper.js";
import type { OpenRequest } from "../src/broker/types.js";
import type { GmoClient } from "../src/gmo/client.js";
import { buildSnapshot } from "../src/market/snapshot.js";
import { freshRiskState, RiskManager } from "../src/risk.js";
import { freshState, StateStore } from "../src/state.js";
import type { Decision, MarketSnapshot } from "../src/strategy/types.js";
import { MINUTE } from "../src/util/time.js";
import { apiError, FakeGmo, networkError, quote, RULE, syntheticCandles, testConfig, WED_10_JST } from "./helpers.js";

const M15 = 15 * MINUTE;
const jst = (y: number, mo: number, d: number, h: number, mi = 0) => Date.UTC(y, mo - 1, d, h - 9, mi);

function snapshotAt(bid: number, ask: number, now = WED_10_JST): MarketSnapshot {
  return buildSnapshot({
    symbol: "USD_JPY",
    now,
    trigger: "bar",
    timeframe: "15min",
    higherTimeframe: "1hour",
    candles: syntheticCandles(700, now - M15),
    bid,
    ask,
    pipSize: 0.01,
    priceDecimals: 3,
    position: null,
    todayPnlJpy: 0,
    consecutiveLosses: 0,
    recentDecisions: [],
    limits: { minStopPips: 5, maxStopPips: 50, minRiskReward: 1, minConfidence: 60 },
  });
}

const buy = (stopLoss: number, takeProfit: number, confidence = 80): Decision => ({ action: "BUY", confidence, stopLoss, takeProfit, reason: "テスト", source: "ai" });

describe("リスク管理", () => {
  const cfg = testConfig();
  const newRisk = (now = WED_10_JST, c = cfg) => new RiskManager(c, freshRiskState(now), 0.01, null);
  const s = snapshotAt(150.0, 150.004);

  it("条件を満たす新規注文は通し、損切り・利確までの値幅を返す", () => {
    const v = newRisk().checkEntry(buy(149.854, 150.304), s, 0, 0, WED_10_JST);
    assert.equal(v.ok, true);
    if (v.ok) {
      assert.equal(v.stopPips, 15);
      assert.equal(v.takePips, 30);
    }
  });

  it("ルールの外の注文は止める", () => {
    const r = newRisk();
    const reason = (d: Decision, snap = s, open = 0, unreal = 0, now = WED_10_JST) => {
      const v = r.checkEntry(d, snap, open, unreal, now);
      return v.ok ? "OK" : v.reason;
    };
    assert.match(reason(buy(149.854, 150.304, 50)), /確信度/);
    assert.match(reason(buy(149.98, 150.304)), /最小/); // 2.4pips
    assert.match(reason(buy(149.0, 151.5)), /最大/); // 100pips
    assert.match(reason(buy(149.854, 150.05)), /利確幅/); // RR 0.3
    assert.match(reason(buy(150.1, 150.304)), /逆側/);
    assert.match(reason(buy(149.854, 150.304), s, 1), /すでにポジション/);
    assert.match(reason(buy(149.854, 150.304), snapshotAt(150.0, 150.03)), /スプレッド/);
    assert.match(reason({ ...buy(149.854, 150.304), stopLoss: undefined }), /損切り・利確の価格がありません/);
    assert.match(reason(buy(149.854, 150.304), s, 0, -3000), /1日の損失/);
    assert.match(reason(buy(149.854, 150.304), s, 0, 0, jst(2026, 12, 16, 6, 30)), /時間帯/);
    assert.match(reason(buy(149.854, 150.304), s, 0, 0, jst(2026, 12, 18, 23, 30)), /週末前/);
  });

  it("連敗が続いたら休み、休みの間は新規注文しない", () => {
    const r = newRisk();
    assert.equal(r.onTradeClosed(-100, WED_10_JST), false);
    assert.equal(r.onTradeClosed(-100, WED_10_JST), false);
    assert.equal(r.onTradeClosed(-100, WED_10_JST), true);
    assert.match(r.entryBlockedReason(WED_10_JST + 60 * MINUTE) ?? "", /連敗/);
    assert.equal(r.entryBlockedReason(WED_10_JST + 121 * MINUTE), null);
    assert.equal(r.state.realizedJpy, -300);
  });

  it("取引日が変わると1日の集計を同じオブジェクトのまま戻し、連敗の数は持ち越す", () => {
    const state = freshRiskState(WED_10_JST);
    const r = new RiskManager(cfg, state, 0.01, null);
    r.onTradeClosed(-100, WED_10_JST);
    r.recordAiCall(0.05);
    r.halt("テスト");
    assert.equal(r.rollDay(WED_10_JST + 1000), false);
    assert.equal(r.rollDay(jst(2026, 12, 17, 6, 0)), true);
    assert.equal(r.state, state);
    assert.equal(state.realizedJpy, 0);
    assert.equal(state.aiCalls, 0);
    assert.equal(state.haltedReason, undefined);
    assert.equal(state.consecutiveLosses, 1);
  });

  it("週末前の全決済の時刻を判定する", () => {
    const r = newRisk();
    assert.equal(r.isCloseAllTime(jst(2026, 12, 19, 3, 59)), false);
    assert.equal(r.isCloseAllTime(jst(2026, 12, 19, 4, 0)), true);
    assert.equal(r.isCloseAllTime(jst(2026, 12, 19, 5, 59)), true);
    assert.equal(r.isCloseAllTime(jst(2026, 12, 16, 4, 30)), false);
  });

  it("数量: 固定、または損切り時の損失が資金の一定割合になる数量", () => {
    assert.deepEqual(newRisk().units(0.15, 100000, 1, RULE), { units: 1000 });
    const rc = testConfig({ risk: { sizing: "risk", riskPercent: 1, maxUnits: 10000 } });
    // 100,000円の1% = 1,000円。15銭の損切りなら 6,666通貨
    assert.deepEqual(newRisk(WED_10_JST, rc).units(0.15, 100000, 1, RULE), { units: 6666 });
    // 上限で止める
    assert.deepEqual(newRisk(WED_10_JST, rc).units(0.05, 100000, 1, RULE), { units: 10000 });
    // 最小注文数量に届かなければ見送り
    assert.equal(newRisk(WED_10_JST, rc).units(0.5, 1000, 1, RULE).units, 0);
    assert.equal(newRisk(WED_10_JST, rc).units(0.15, null, 1, RULE).units, 0);
  });
});

describe("ペーパートレード", () => {
  const req: OpenRequest = { side: "BUY", units: 1000, stopDistance: 0.15, takeDistance: 0.3, reason: "テスト" };

  it("買いは Ask で建て、利確に届いたら利確価格で決済する", async () => {
    const store = new StateStore(null, freshState("paper", "USD_JPY", WED_10_JST, 100000));
    const b = new PaperBroker(store, RULE, () => WED_10_JST);
    const pos = await b.open(req, quote(150.0, 150.004));
    assert.ok(pos);
    assert.equal(pos.entryPrice, 150.004);
    assert.equal(pos.stopLoss, 149.854);
    assert.equal(pos.takeProfit, 150.304);
    assert.equal((await b.onTick(quote(150.2, 150.204))).length, 0);
    assert.ok(Math.abs(b.unrealizedJpy(quote(150.2, 150.204)) - 196) < 1e-6);
    const closed = await b.onTick(quote(150.31, 150.314));
    assert.equal(closed.length, 1);
    assert.equal(closed[0].exitReason, "利確");
    assert.ok(Math.abs(closed[0].pnlJpy - 300) < 1e-6);
    assert.ok(Math.abs(store.state.paper.balanceJpy - 100300) < 1e-6);
    assert.equal(b.positions().length, 0);
  });

  it("売りは Bid で建て、損切りは届いたときの Ask で決済する（窓開けも再現）", async () => {
    const store = new StateStore(null, freshState("paper", "USD_JPY", WED_10_JST, 100000));
    const b = new PaperBroker(store, RULE, () => WED_10_JST);
    const pos = await b.open({ ...req, side: "SELL" }, quote(150.0, 150.004));
    assert.ok(pos);
    assert.equal(pos.entryPrice, 150.0);
    assert.equal(pos.stopLoss, 150.15);
    const closed = await b.onTick(quote(150.196, 150.2));
    assert.equal(closed[0].exitReason, "損切り");
    assert.equal(closed[0].exitPrice, 150.2);
    assert.ok(Math.abs(closed[0].pnlJpy - -200) < 1e-6);
  });

  it("API 手数料をまねて、新規と決済の両方の手数料を損益から差し引く", async () => {
    const store = new StateStore(null, freshState("paper", "USD_JPY", WED_10_JST, 100000));
    const b = new PaperBroker(store, RULE, () => WED_10_JST, 0.00002);
    await b.open(req, quote(150.0, 150.004));
    const closed = await b.onTick(quote(150.31, 150.314));
    // 300円 − 新規 3.00008円 − 決済 3.00608円
    assert.ok(Math.abs(closed[0].pnlJpy - (300 - 3.00008 - 3.00608)) < 1e-6);
    assert.ok(Math.abs(store.state.paper.balanceJpy - (100000 + 300 - 3.00008 - 3.00608)) < 1e-6);
  });

  it("ドル円以外（EUR_USD）は円に直して損益を出す", async () => {
    const store = new StateStore(null, freshState("paper", "EUR_USD", WED_10_JST, 100000));
    const b = new PaperBroker(store, { ...RULE, symbol: "EUR_USD", tickSize: "0.00001" }, () => WED_10_JST);
    const q = { symbol: "EUR_USD", bid: 1.1, ask: 1.10002, time: WED_10_JST, rates: new Map([["EUR_USD", { bid: 1.1, ask: 1.10002 }], ["USD_JPY", { bid: 150, ask: 150 }]]) };
    await b.open({ side: "BUY", units: 1000, stopDistance: 0.0015, takeDistance: 0.003, reason: "" }, q);
    // 10pips（0.0010ドル）× 1000通貨 × 150円 = 150円
    assert.ok(Math.abs(b.unrealizedJpy({ ...q, bid: 1.10102, ask: 1.10104 }) - 150) < 1e-6);
  });
});

describe("本番（GMO の偽物を相手に）", () => {
  const req: OpenRequest = { side: "BUY", units: 1000, stopDistance: 0.15, takeDistance: 0.3, reason: "テスト" };
  const setup = (now = () => WED_10_JST) => {
    const gmo = new FakeGmo();
    const store = new StateStore(null, freshState("live", "USD_JPY", WED_10_JST, 100000));
    const alerts: string[] = [];
    const broker = new LiveBroker(gmo as unknown as GmoClient, store, RULE, {
      maxSlippagePips: 3,
      pipSize: 0.01,
      now,
      sleepFn: async () => {},
      alert: (m) => alerts.push(m),
    });
    return { gmo, store, broker, alerts };
  };
  const q = () => quote(150.0, 150.004);

  it("成行で建てたら、すぐに損切り・利確の OCO を GMO 側に置く", async () => {
    const { gmo, store, broker } = setup();
    const pos = await broker.open(req, q());
    assert.ok(pos);
    const order = gmo.calls.find((c) => c.name === "order")!.req as Record<string, unknown>;
    assert.equal(order.executionType, "MARKET");
    assert.equal(order.upperBound, "150.034"); // Ask + 3pips より不利なら約定させない
    const oco = gmo.calls.find((c) => c.name === "oco")!.req as Record<string, unknown>;
    assert.equal(oco.side, "SELL");
    assert.equal(oco.limitPrice, "150.304");
    assert.equal(oco.stopPrice, "149.854");
    assert.equal(pos.protectOrderIds?.length, 1);
    assert.equal(gmo.positions[0].orderedSize, 1000);
    assert.equal(store.state.pendingEntries.length, 0);
    assert.equal(broker.positions().length, 1);
  });

  it("スリッページ保護で約定しなかったら何もしない", async () => {
    const { gmo, store, broker } = setup();
    gmo.expireNextOrder = true;
    assert.equal(await broker.open(req, q()), null);
    assert.equal(gmo.count("oco"), 0);
    assert.equal(store.state.pendingEntries.length, 0);
  });

  it("受け付けられた成行注文があとで失効したら、確認中のまま残さない", async () => {
    const { gmo, store, broker } = setup();
    gmo.expireNextOrderLater = true;
    assert.equal(await broker.open(req, q()), null);
    assert.equal(gmo.count("ordersByRootId"), 1);
    assert.equal(store.state.pendingEntries.length, 0);
    assert.equal(broker.pendingCount(), 0);
  });

  it("OCO を置けなかったら、守りのないポジションを持たないよう成行で決済する", async () => {
    const { gmo, broker, alerts } = setup();
    gmo.fail.oco = apiError("ERR-5226", "stop price is invalid");
    assert.equal(await broker.open(req, q()), null);
    assert.equal(gmo.count("closeMarket"), 1);
    assert.equal(gmo.positions.length, 0);
    assert.equal(broker.positions().length, 0);
    assert.ok(alerts.some((a) => a.includes("損切り・利確の注文を置けませんでした")));
    // 決済した取引は次の見回りで記録される
    const trades = await broker.onTick();
    assert.equal(trades.length, 1);
    assert.equal(trades[0].exitReason, "損切り・利確の注文を置けなかったため決済");
  });

  it("OCO の結果が通信エラーで分からなくても、有効注文から見つけて守りを確認する", async () => {
    const { gmo, broker } = setup();
    gmo.fail.oco = networkError();
    gmo.failButApplied = true;
    const pos = await broker.open(req, q());
    assert.ok(pos);
    assert.equal(gmo.count("activeOrders"), 1);
    assert.deepEqual(pos.protectOrderIds, [gmo.ocos[0].rootOrderId]);
    assert.equal(gmo.count("closeMarket"), 0);
  });

  it("新規注文の結果が通信エラーで分からなくても、顧客注文IDで約定を見つけて引き取る", async () => {
    const { gmo, store, broker } = setup();
    gmo.fail.order = networkError();
    gmo.failButApplied = true;
    const pos = await broker.open(req, q());
    assert.ok(pos);
    assert.equal(gmo.count("oco"), 1);
    assert.equal(store.state.pendingEntries.length, 0);
  });

  it("新規注文が通っていなかったら、確認中のまま残し、30分たったらあきらめる", async () => {
    let now = WED_10_JST;
    const { gmo, store, broker } = setup(() => now);
    gmo.fail.order = networkError();
    assert.equal(await broker.open(req, q()), null);
    assert.equal(store.state.pendingEntries.length, 1);
    assert.equal(broker.pendingCount(), 1);
    await broker.sync(q());
    assert.equal(store.state.pendingEntries.length, 1);
    now += 31 * MINUTE;
    await broker.sync(q());
    assert.equal(store.state.pendingEntries.length, 0);
  });

  it("新規注文の結果確認が間に合わなくても、次の見回りで建玉を引き取って OCO を置く（二重に置かない）", async () => {
    const { gmo, store, broker, alerts } = setup();
    // 約定は通るが、確認では見えない（遅れている）ことにする
    const realLatest = gmo.latestExecutions.bind(gmo);
    let hide = true;
    gmo.latestExecutions = async () => (hide ? [] : realLatest());
    gmo.fail.order = networkError();
    gmo.failButApplied = true;
    assert.equal(await broker.open(req, q()), null);
    assert.equal(store.state.pendingEntries.length, 1);
    hide = false;
    await broker.sync(q());
    assert.equal(broker.positions().length, 1);
    assert.equal(store.state.pendingEntries.length, 0);
    assert.equal(gmo.positions[0].orderedSize, 1000);
    assert.equal(gmo.count("oco"), 1);
    assert.deepEqual(alerts, []);
  });

  it("決済: OCO を取り消してから成行で決済し、受渡金額を損益として記録する", async () => {
    const { gmo, broker } = setup();
    const pos = (await broker.open(req, q()))!;
    gmo.bid = 150.104;
    gmo.ask = 150.108;
    const t = await broker.close(pos, "判断による決済", quote(150.104, 150.108));
    assert.ok(t);
    assert.equal(gmo.count("cancel"), 1);
    assert.equal(t.exitPrice, 150.104);
    assert.equal(t.pnlJpy, 100);
    assert.equal(t.exitReason, "判断による決済");
    assert.equal(broker.positions().length, 0);
    assert.equal(gmo.positions.length, 0);
  });

  it("決済注文が断られたら、OCO を置き直して守りを戻す", async () => {
    const { gmo, broker } = setup();
    const pos = (await broker.open(req, q()))!;
    gmo.fail.closeMarket = apiError("ERR-5218", "market is closed");
    assert.equal(await broker.close(pos, "判断による決済", q()), null);
    assert.equal(gmo.count("oco"), 2);
    assert.equal(gmo.positions[0].orderedSize, 1000);
    assert.equal(broker.positions().length, 1);
    assert.equal(broker.positions()[0].closingReason, undefined);
  });

  it("GMO 側で利確されたら、見回りで見つけて『利確』として記録する", async () => {
    const { gmo, broker } = setup();
    const pos = (await broker.open(req, q()))!;
    gmo.triggerOco(pos.protectOrderIds![0], "LIMIT");
    const trades = await broker.sync(q());
    assert.equal(trades.length, 1);
    assert.equal(trades[0].exitReason, "利確");
    assert.equal(trades[0].pnlJpy, 300);
    assert.equal(broker.positions().length, 0);
  });

  it("損益には、決済の受渡金額に加えて、新規の約定の手数料も含める", async () => {
    const { gmo, broker } = setup();
    gmo.feePerExecution = 3;
    const pos = (await broker.open(req, q()))!;
    assert.equal(pos.openFeeJpy, 3);
    gmo.triggerOco(pos.protectOrderIds![0], "LIMIT");
    const trades = await broker.sync(q());
    assert.equal(trades[0].pnlJpy, 300 - 3 - 3);
  });

  it("GMO 側で損切りされたら『損切り』として記録する", async () => {
    const { gmo, broker } = setup();
    const pos = (await broker.open(req, q()))!;
    gmo.triggerOco(pos.protectOrderIds![0], "STOP");
    const trades = await broker.sync(q());
    assert.equal(trades[0].exitReason, "損切り");
    assert.equal(trades[0].pnlJpy, -150);
  });

  it("守りの注文が消えていたら置き直し、損切り価格を越えていたら成行で決済する", async () => {
    const { gmo, broker } = setup();
    const pos = (await broker.open(req, q()))!;
    // だれかが OCO を取り消した
    await gmo.cancelOrders(pos.protectOrderIds!);
    await broker.sync(q());
    assert.equal(gmo.count("oco"), 2);
    assert.equal(gmo.positions[0].orderedSize, 1000);

    await gmo.cancelOrders(broker.positions()[0].protectOrderIds!.slice(-1));
    gmo.bid = 149.8;
    gmo.ask = 149.804;
    const trades = await broker.sync(quote(149.8, 149.804));
    assert.equal(trades.length, 1);
    assert.equal(trades[0].exitReason, "損切り・利確の価格を越えていたため決済");
    assert.equal(gmo.positions.length, 0);
  });

  it("Bot が建てていない建玉には触らない", async () => {
    const { gmo, broker } = setup();
    gmo.addForeignPosition("SELL", 5000);
    const trades = await broker.sync(q());
    assert.equal(trades.length, 0);
    assert.equal(gmo.count("oco"), 0);
    assert.equal(gmo.count("closeMarket"), 0);
    assert.equal(gmo.positions.length, 1);
  });
});
