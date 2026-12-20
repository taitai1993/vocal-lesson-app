// 戦略のテスト（Claude は偽物を使うので、API の費用はかからない）

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { buildSnapshot } from "../src/market/snapshot.js";
import { ClaudeStrategy, estimateCostUsd, normalizeAiDecision, renderPrompt, type AiDecision } from "../src/strategy/claude.js";
import { TechnicalStrategy } from "../src/strategy/technical.js";
import type { MarketSnapshot, PositionView } from "../src/strategy/types.js";
import { syntheticCandles, WED_10_JST } from "./helpers.js";

const M15 = 15 * 60_000;

function snapshot(position: PositionView | null = null, candles = syntheticCandles(700, WED_10_JST - M15)): MarketSnapshot {
  return buildSnapshot({
    symbol: "USD_JPY",
    now: WED_10_JST,
    trigger: "bar",
    timeframe: "15min",
    higherTimeframe: "1hour",
    candles,
    bid: 150.2,
    ask: 150.204,
    pipSize: 0.01,
    priceDecimals: 3,
    position,
    todayPnlJpy: -120,
    consecutiveLosses: 1,
    recentDecisions: [{ time: WED_10_JST - M15, action: "HOLD", confidence: 40, reason: "様子見" }],
    limits: { minStopPips: 5, maxStopPips: 50, minRiskReward: 1, minConfidence: 60 },
  });
}

const longPosition: PositionView = {
  side: "BUY",
  units: 1000,
  entryPrice: 150.1,
  stopLoss: 149.95,
  takeProfit: 150.4,
  openedAt: WED_10_JST - 4 * M15,
  unrealizedJpy: 100,
  unrealizedPips: 10,
};

const ai = (o: Partial<AiDecision>): AiDecision => ({
  market_view: "上昇の流れ",
  action: "HOLD",
  confidence: 50,
  stop_loss_price: 0,
  take_profit_price: 0,
  reason: "テスト",
  ...o,
});

describe("AI の返事を直す", () => {
  it("新規の判断はそのまま、損切り・利確つきで受け取る", () => {
    const d = normalizeAiDecision(ai({ action: "BUY", confidence: 72.6, stop_loss_price: 150.05, take_profit_price: 150.5 }), snapshot());
    assert.equal(d.action, "BUY");
    assert.equal(d.confidence, 73);
    assert.equal(d.stopLoss, 150.05);
    assert.equal(d.takeProfit, 150.5);
  });

  it("ポジションと反対の新規は『まず決済』に、同じ向きは『何もしない』に直す", () => {
    assert.equal(normalizeAiDecision(ai({ action: "SELL", stop_loss_price: 150.4, take_profit_price: 150 }), snapshot(longPosition)).action, "CLOSE");
    const same = normalizeAiDecision(ai({ action: "BUY", stop_loss_price: 150, take_profit_price: 150.5 }), snapshot(longPosition));
    assert.equal(same.action, "HOLD");
    assert.equal(same.stopLoss, undefined);
  });

  it("ポジションが無いのに決済と言われたら何もしない。確信度は 0〜100 に収める", () => {
    const d = normalizeAiDecision(ai({ action: "CLOSE", confidence: 250 }), snapshot());
    assert.equal(d.action, "HOLD");
    assert.equal(d.confidence, 100);
  });
});

describe("AI に渡す内容", () => {
  it("相場・指標・ポジション・ルール・直近の判断が入っている", () => {
    const text = renderPrompt(snapshot(longPosition), 60, 30);
    for (const word of ["USD_JPY", "150.200", "EMA", "RSI", "ATR", "保有ポジション", "買い", "149.950", "損切り幅", "様子見", "API手数料"]) {
      assert.ok(text.includes(word), `「${word}」が入っていません`);
    }
    // 足の一覧は指定した本数ぶん
    const rows = text.split("\n").filter((l) => /^\d{2}\/\d{2}\(.\) \d{2}:\d{2},/.test(l));
    assert.equal(rows.length, 60 + 30);
  });
});

describe("Claude 戦略（偽物の Claude で）", () => {
  function fakeClient(result: unknown | (() => never)) {
    const calls: Record<string, unknown>[] = [];
    const client = {
      beta: {
        messages: {
          parse: async (params: Record<string, unknown>) => {
            calls.push(params);
            if (typeof result === "function") return (result as () => never)();
            return result;
          },
        },
      },
    } as unknown as Anthropic;
    return { client, calls };
  }
  const options = { model: "claude-opus-5-5", effort: "medium" as const, candlesToSend: 60, higherCandlesToSend: 30 };

  it("構造化出力で判断を受け取り、費用の目安も出す", async () => {
    const { client, calls } = fakeClient({
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      usage: { input_tokens: 5000, output_tokens: 800 },
      parsed_output: ai({ action: "BUY", confidence: 75, stop_loss_price: 150.05, take_profit_price: 150.5, reason: "押し目" }),
    });
    const d = await new ClaudeStrategy({ ...options, client }).decide(snapshot());
    assert.equal(d.action, "BUY");
    assert.equal(d.error, undefined);
    assert.ok(Math.abs(d.usage!.costUsd! - 0.036) < 1e-9);
    const p = calls[0] as { model: string; betas: string[]; fallbacks: string; output_config: { effort: string; format: unknown }; messages: { content: string }[] };
    assert.equal(p.model, "claude-opus-5-5");
    assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
    assert.equal(p.fallbacks, "default");
    assert.equal(p.output_config.effort, "medium");
    assert.ok(p.output_config.format);
    assert.ok(p.messages[0].content.includes("USD_JPY"));
  });

  it("断られた・読めない・通信できないときは、何もしない（HOLD）", async () => {
    const refusal = fakeClient({ model: "claude-opus-5-5", stop_reason: "refusal", usage: { input_tokens: 10, output_tokens: 0 }, parsed_output: null });
    const d1 = await new ClaudeStrategy({ ...options, client: refusal.client }).decide(snapshot());
    assert.equal(d1.action, "HOLD");
    assert.match(d1.error ?? "", /断りました/);

    const empty = fakeClient({ model: "claude-opus-5-5", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 }, parsed_output: null });
    assert.equal((await new ClaudeStrategy({ ...options, client: empty.client }).decide(snapshot())).action, "HOLD");

    const broken = fakeClient(() => {
      throw new Error("ネットワークが切れました");
    });
    const d3 = await new ClaudeStrategy({ ...options, client: broken.client }).decide(snapshot());
    assert.equal(d3.action, "HOLD");
    assert.match(d3.error ?? "", /ネットワークが切れました/);
  });

  it("料金表にないモデルは費用を出さない", () => {
    assert.equal(estimateCostUsd("claude-unknown", 1000, 1000), undefined);
    assert.ok(estimateCostUsd("claude-haiku-5-5", 1_000_000, 0)! > 0);
  });
});

describe("テクニカル戦略", () => {
  it("動きのない相場では何もしない", async () => {
    const flat = syntheticCandles(700, WED_10_JST - M15).map((c) => ({ ...c, open: 150, high: 150.01, low: 149.99, close: 150 }));
    const d = await new TechnicalStrategy({ stopAtr: 1.5, takeAtr: 2.5, minAdx: 20 }).decide(snapshot(null, flat));
    assert.equal(d.action, "HOLD");
    assert.equal(d.source, "technical");
  });
});
