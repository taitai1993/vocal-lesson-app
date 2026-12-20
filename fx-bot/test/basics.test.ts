// 道具（時刻・数値）、GMO API クライアント、指標、ローソク足のテスト

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { GmoApiError, GmoClient, GmoNetworkError, newClientOrderId, parseResponse, signRequest } from "../src/gmo/client.js";
import { aggregate, closedCandles, mergeCandles, type Candle } from "../src/market/candles.js";
import { adx, atr, ema, macd, rsi, sma } from "../src/market/indicators.js";
import { buildSnapshot, MIN_CANDLES } from "../src/market/snapshot.js";
import { defaultPipSize, formatPrice, roundToStep, toPips, yen } from "../src/util/num.js";
import {
  gmoKlineDate,
  inTimeRangeJst,
  minutesOfWeekJst,
  parseTimeRange,
  parseWeeklyTime,
  tradingDay,
  tradingDayStart,
} from "../src/util/time.js";
import { syntheticCandles, WED_10_JST } from "./helpers.js";

const jst = (y: number, mo: number, d: number, h: number, mi = 0) => Date.UTC(y, mo - 1, d, h - 9, mi);

describe("時刻の道具", () => {
  it("GMO の足の日付は 日本時間 朝6:00 で切り替わる", () => {
    assert.equal(gmoKlineDate(jst(2026, 12, 18, 5, 59)), "20261217");
    assert.equal(gmoKlineDate(jst(2026, 12, 18, 6, 0)), "20261218");
    assert.equal(gmoKlineDate(jst(2026, 12, 19, 5, 45)), "20261218"); // 土曜の朝は金曜の日付
  });

  it("取引日も朝6:00 区切りで、その始まりの時刻に戻せる", () => {
    assert.equal(tradingDay(jst(2026, 12, 16, 3, 0)), "2026-12-15");
    assert.equal(tradingDay(jst(2026, 12, 16, 6, 0)), "2026-12-16");
    assert.equal(tradingDayStart("2026-12-16"), jst(2026, 12, 16, 6, 0));
  });

  it("時間帯（日をまたぐものも）を判定できる", () => {
    const r = parseTimeRange("05:00-08:00");
    assert.equal(inTimeRangeJst(jst(2026, 12, 16, 4, 59), r), false);
    assert.equal(inTimeRangeJst(jst(2026, 12, 16, 5, 0), r), true);
    assert.equal(inTimeRangeJst(jst(2026, 12, 16, 8, 0), r), false);
    const night = parseTimeRange("23:00-01:00");
    assert.equal(inTimeRangeJst(jst(2026, 12, 16, 23, 30), night), true);
    assert.equal(inTimeRangeJst(jst(2026, 12, 17, 0, 30), night), true);
    assert.equal(inTimeRangeJst(jst(2026, 12, 17, 1, 30), night), false);
    assert.throws(() => parseTimeRange("5時から8時"));
  });

  it("曜日つきの時刻を、日曜0:00からの分に直す", () => {
    assert.equal(parseWeeklyTime("FRI 23:00"), 5 * 1440 + 23 * 60);
    assert.equal(minutesOfWeekJst(jst(2026, 12, 18, 23, 0)), 5 * 1440 + 23 * 60); // 2026-12-18 は金曜
    assert.throws(() => parseWeeklyTime("金曜 23:00"));
  });
});

describe("数値の道具", () => {
  it("呼値・数量の刻みにそろえる", () => {
    assert.equal(roundToStep(150.12345, 0.001), 150.123);
    assert.equal(roundToStep(150.1231, 0.001, "ceil"), 150.124);
    assert.equal(roundToStep(1234.9, 1, "floor"), 1234);
    assert.equal(roundToStep(15555, 10, "floor"), 15550);
    assert.equal(formatPrice(150.1, "0.001"), "150.100");
    assert.equal(formatPrice(1.0849999, "0.00001"), "1.08500");
  });

  it("pips と円の表示", () => {
    assert.equal(defaultPipSize("USD_JPY"), 0.01);
    assert.equal(defaultPipSize("EUR_USD"), 0.0001);
    assert.equal(toPips(0.004, 0.01), 0.4);
    assert.equal(toPips(150.15 - 150.0, 0.01), 15);
    assert.equal(yen(1234.4), "+1,234円");
    assert.equal(yen(-50), "-50円");
  });
});

describe("GMO API クライアント", () => {
  it("署名は HMAC-SHA256(タイムスタンプ+メソッド+パス+ボディ)", () => {
    const expected = createHmac("sha256", "secret").update('1700000000000POST/v1/order{"a":1}').digest("hex");
    assert.equal(signRequest("secret", "1700000000000", "POST", "/v1/order", '{"a":1}'), expected);
  });

  it("顧客注文IDは36文字以内の英数字", () => {
    const id = newClientOrderId();
    assert.match(id, /^[A-Za-z0-9]{1,36}$/);
    assert.notEqual(id, newClientOrderId());
  });

  it("応答を読み、エラーは GmoApiError にする", () => {
    assert.deepEqual(parseResponse('{"status":0,"data":{"x":1}}', 200), { x: 1 });
    assert.throws(
      () => parseResponse('{"status":1,"messages":[{"message_code":"ERR-201","message_string":"Trading margin is insufficient."}]}', 200),
      (e: unknown) => e instanceof GmoApiError && e.code === "ERR-201",
    );
    assert.throws(
      () => parseResponse('{"status_code":404,"message":"Not found"}', 404),
      (e: unknown) => e instanceof GmoApiError && e.code === "HTTP_404",
    );
    const maint = new GmoApiError("ERR-5201", "maintenance", 200);
    assert.equal(maint.isMaintenance, true);
    assert.equal(new GmoApiError("ERR-5003", "limit", 200).isRateLimit, true);
  });

  const okResponse = (data: unknown) => new Response(JSON.stringify({ status: 0, data, responsetime: "" }), { status: 200 });

  it("Private API は署名ヘッダーをつけ、パスに /private やクエリを含めずに署名する", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return okResponse({ list: [] });
    }) as unknown as typeof fetch;
    const gmo = new GmoClient({ apiKey: "key", apiSecret: "secret", fetchFn, minGetIntervalMs: 0, sleepFn: async () => {} });
    await gmo.openPositions("USD_JPY");
    assert.equal(seen.length, 1);
    assert.match(seen[0].url, /^https:\/\/forex-api\.coin\.z\.com\/private\/v1\/openPositions\?symbol=USD_JPY/);
    const h = seen[0].init.headers as Record<string, string>;
    assert.equal(h["API-KEY"], "key");
    assert.equal(h["API-SIGN"], signRequest("secret", h["API-TIMESTAMP"], "GET", "/v1/openPositions"));
  });

  it("GET は通信エラーでやり直す", async () => {
    let n = 0;
    const fetchFn = (async () => {
      n += 1;
      if (n < 3) throw new TypeError("fetch failed");
      return okResponse({ status: "OPEN" });
    }) as unknown as typeof fetch;
    const gmo = new GmoClient({ fetchFn, minPublicIntervalMs: 0, sleepFn: async () => {} });
    assert.equal(await gmo.status(), "OPEN");
    assert.equal(n, 3);
  });

  it("注文（POST）は通信エラーでやり直さず、結果不明として GmoNetworkError を投げる", async () => {
    let n = 0;
    const fetchFn = (async () => {
      n += 1;
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const gmo = new GmoClient({ apiKey: "k", apiSecret: "s", fetchFn, minPostIntervalMs: 0, sleepFn: async () => {} });
    await assert.rejects(gmo.order({ symbol: "USD_JPY", side: "BUY", size: "1000", executionType: "MARKET" }), GmoNetworkError);
    assert.equal(n, 1);
  });

  it("注文が回数制限（ERR-5003）で断られたときは待ってやり直す", async () => {
    let n = 0;
    const fetchFn = (async () => {
      n += 1;
      if (n === 1) return new Response(JSON.stringify({ status: 4, messages: [{ message_code: "ERR-5003", message_string: "Requests are too many." }] }), { status: 200 });
      return okResponse([{ rootOrderId: 1, orderId: 1, symbol: "USD_JPY", side: "BUY", orderType: "NORMAL", executionType: "MARKET", settleType: "OPEN", size: "1000", status: "EXECUTED" }]);
    }) as unknown as typeof fetch;
    const gmo = new GmoClient({ apiKey: "k", apiSecret: "s", fetchFn, minPostIntervalMs: 0, sleepFn: async () => {} });
    const res = await gmo.order({ symbol: "USD_JPY", side: "BUY", size: "1000", executionType: "MARKET" });
    assert.equal(res[0].orderId, 1);
    assert.equal(res[0].size, 1000);
    assert.equal(n, 2);
  });

  it("APIキーが無いと Private API は呼ばない", async () => {
    const gmo = new GmoClient({ fetchFn: (async () => assert.fail("呼ばれてはいけない")) as unknown as typeof fetch });
    await assert.rejects(gmo.assets(), /APIキー/);
  });
});

describe("指標", () => {
  it("SMA・EMA", () => {
    assert.deepEqual(sma([1, 2, 3, 4, 5], 3).slice(2), [2, 3, 4]);
    assert.ok(Number.isNaN(sma([1, 2, 3], 3)[1]));
    const e = ema([1, 2, 3, 4, 5, 6], 3);
    assert.equal(e[2], 2); // 最初は SMA
    assert.equal(e[3], 3); // 4*0.5 + 2*0.5
    assert.equal(e[5], 5);
  });

  it("RSI は上がり続けると 100、下がり続けると 0", () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    const down = up.slice().reverse();
    assert.equal(rsi(up, 14).at(-1), 100);
    assert.equal(rsi(down, 14).at(-1), 0);
  });

  it("ATR は値幅が一定ならその値になる", () => {
    const c: Candle[] = Array.from({ length: 40 }, (_, i) => ({ time: i, open: 100, high: 100.5, low: 99.5, close: 100 }));
    assert.ok(Math.abs(atr(c, 14).at(-1)! - 1) < 1e-9);
  });

  it("MACD と ADX は上昇トレンドで正しい向きになる", () => {
    const c: Candle[] = Array.from({ length: 120 }, (_, i) => ({ time: i, open: 100 + i * 0.1, high: 100 + i * 0.1 + 0.08, low: 100 + i * 0.1 - 0.05, close: 100 + i * 0.1 + 0.05 }));
    const m = macd(c.map((x) => x.close));
    assert.ok(m.line.at(-1)! > 0);
    const d = adx(c, 14);
    assert.ok(d.plusDi.at(-1)! > d.minusDi.at(-1)!);
    assert.ok(d.adx.at(-1)! > 25);
  });
});

describe("ローソク足", () => {
  const M15 = 15 * 60_000;
  const H1 = 60 * 60_000;

  it("15分足を1時間足にまとめ、未完成の最後のまとまりは除く", () => {
    const base = Date.UTC(2026, 11, 16, 0, 0);
    const c: Candle[] = Array.from({ length: 6 }, (_, i) => ({ time: base + i * M15, open: 10 + i, high: 20 + i, low: 5 - i, close: 11 + i }));
    const h = aggregate(c, M15, H1);
    assert.equal(h.length, 1);
    assert.deepEqual(h[0], { time: base, open: 10, high: 23, low: 2, close: 14 });
  });

  it("重なった足は新しい方で上書きして時刻順に並べる", () => {
    const a: Candle[] = [{ time: 2, open: 1, high: 1, low: 1, close: 1 }, { time: 1, open: 1, high: 1, low: 1, close: 1 }];
    const b: Candle[] = [{ time: 2, open: 9, high: 9, low: 9, close: 9 }];
    const m = mergeCandles(a, b);
    assert.deepEqual(m.map((x) => [x.time, x.close]), [[1, 1], [2, 9]]);
  });

  it("まだ終わっていない足は使わない", () => {
    const c: Candle[] = [{ time: 0, open: 1, high: 1, low: 1, close: 1 }, { time: M15, open: 1, high: 1, low: 1, close: 1 }];
    assert.equal(closedCandles(c, M15, M15 + 60_000).length, 1);
    assert.equal(closedCandles(c, M15, 2 * M15).length, 2);
  });

  it("相場のまとめ（指標・上位足）を作れる", () => {
    const candles = syntheticCandles(700, WED_10_JST - M15);
    assert.ok(candles.length >= MIN_CANDLES);
    const s = buildSnapshot({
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
      position: null,
      todayPnlJpy: 0,
      consecutiveLosses: 0,
      recentDecisions: [],
      limits: { minStopPips: 5, maxStopPips: 50, minRiskReward: 1, minConfidence: 60 },
      apiFeeRate: 0.00002,
    });
    assert.equal(s.spreadPips, 0.4);
    assert.equal(s.roundTripFeePips, 0.6); // 150円 × 0.002% × 2回 = 0.6銭
    assert.ok(Number.isFinite(s.ind.ema200));
    assert.ok(Number.isFinite(s.ind.atr14) && s.ind.atr14 > 0);
    assert.ok(Number.isFinite(s.higher.ema50));
    assert.ok(s.higherCandles.length > 50);
    // 上位足は1時間ごと
    assert.equal((s.higherCandles.at(-1)!.time - s.higherCandles.at(-2)!.time) / H1, 1);
  });
});
