// ダッシュボードのテスト：Web サーバーの守り、Bot のデータのまとめ方、ボタンの操作、記録の読み直し、表示の道具

import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Bot } from "../src/bot.js";
import type { ClosedTrade } from "../src/broker/types.js";
import { PaperBroker } from "../src/broker/paper.js";
import { DemoSource } from "../src/dashboard/demo.js";
import * as f from "../src/dashboard/format.js";
import { hostName, isLoopbackHost, startDashboard, type DashboardServer } from "../src/dashboard/server.js";
import { BotDashboardSource } from "../src/dashboard/source.js";
import type { DashboardData, DashboardSource } from "../src/dashboard/types.js";
import { Journal } from "../src/journal.js";
import { Notifier } from "../src/notify.js";
import { RiskManager } from "../src/risk.js";
import { freshState, StateStore } from "../src/state.js";
import type { Decision, MarketSnapshot } from "../src/strategy/types.js";
import { log, recentLogs } from "../src/util/log.js";
import { MINUTE, SECOND } from "../src/util/time.js";
import { FakeFeed, FakeMarket, RULE, ScriptedStrategy, testConfig } from "./helpers.js";

const jst = (y: number, mo: number, d: number, h: number, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h - 9, mi, s);
/** 2026-12-16（水）10:15:06 日本時間 — 10:00 の15分足が確定した直後 */
const T = jst(2026, 12, 16, 10, 15, 6);
const buyNow = (s: MarketSnapshot): Partial<Decision> => ({ action: "BUY", confidence: 80, stopLoss: Number((s.ask - 0.15).toFixed(3)), takeProfit: Number((s.ask + 0.3).toFixed(3)) });

// ---------------------------------------------------------------------------
// Web サーバー
// ---------------------------------------------------------------------------

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function call(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: { Host: `localhost:${port}`, ...opts.headers }, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

class StubSource implements DashboardSource {
  entries: boolean[] = [];
  closes: boolean[] = [];
  async snapshot(): Promise<DashboardData> {
    return { generatedAt: 123, demo: true } as unknown as DashboardData;
  }
  async setEntries(enabled: boolean) {
    this.entries.push(enabled);
    return enabled ? "再開しました" : "止めました";
  }
  async closeAll(stopEntries: boolean) {
    this.closes.push(stopEntries);
    return "決済しました";
  }
}

describe("ダッシュボードの Web サーバー", () => {
  let server: DashboardServer;
  const stub = new StubSource();
  let port = 0;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(port, path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-FXBot-Token": server.token, Origin: `http://localhost:${port}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  before(async () => {
    server = await startDashboard(stub, { port: 0 });
    port = server.port;
  });
  after(async () => {
    await server.close();
  });

  it("このパソコン（127.0.0.1）でだけ待ち受け、ページに合言葉と守りのヘッダーをつける", async () => {
    assert.equal(server.url, `http://localhost:${port}`);
    const r = await call(port, "/");
    assert.equal(r.status, 200);
    assert.match(r.headers["content-type"] ?? "", /text\/html/);
    assert.ok(r.body.includes(`<meta name="fxbot-token" content="${server.token}">`));
    assert.match(String(r.headers["content-security-policy"]), /script-src 'self'/);
    assert.match(String(r.headers["content-security-policy"]), /frame-ancestors 'none'/);
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["cache-control"], "no-store");
  });

  it("Host が localhost / 127.0.0.1 / [::1] 以外なら断る（名前を偽ったサイトからの読み取りを防ぐ）", async () => {
    assert.equal((await call(port, "/", { headers: { Host: `127.0.0.1:${port}` } })).status, 200);
    assert.equal((await call(port, "/", { headers: { Host: `[::1]:${port}` } })).status, 200);
    assert.equal((await call(port, "/", { headers: { Host: `evil.example:${port}` } })).status, 403);
    assert.equal((await call(port, "/api/status", { headers: { Host: "localhost.evil.example" } })).status, 403);
    assert.equal(hostName("LocalHost:3939"), "localhost");
    assert.equal(hostName("[::1]:3939"), "[::1]");
    assert.equal(isLoopbackHost("localhost"), true);
    assert.equal(isLoopbackHost("127.0.0.1.nip.io"), false);
    assert.equal(isLoopbackHost(undefined), false);
  });

  it("画面のスクリプト・CSS・データを返し、知らない場所は 404", async () => {
    for (const path of ["/client.js", "/format.js"]) {
      const r = await call(port, path);
      assert.equal(r.status, 200, path);
      assert.match(r.headers["content-type"] ?? "", /javascript/);
    }
    assert.match((await call(port, "/app.css")).headers["content-type"] ?? "", /text\/css/);
    const s = await call(port, "/api/status");
    assert.equal(s.status, 200);
    assert.deepEqual(JSON.parse(s.body), { generatedAt: 123, demo: true });
    assert.equal((await call(port, "/../src/main.js")).status, 404);
    assert.equal((await call(port, "/nothing")).status, 404);
    assert.equal((await call(port, "/", { method: "PUT" })).status, 405);
  });

  it("ボタンの操作は、合言葉つきの JSON で、このページから送られたときだけ受け付ける", async () => {
    assert.equal((await post("/api/entries", { enabled: false }, { "X-FXBot-Token": "" })).status, 403);
    assert.equal((await post("/api/entries", { enabled: false }, { "X-FXBot-Token": "0".repeat(48) })).status, 403);
    assert.equal((await post("/api/entries", { enabled: false }, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await post("/api/entries", "enabled=false", { "Content-Type": "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await post("/api/entries", "{こわれた")).status, 400);
    assert.equal((await post("/api/entries", { enabled: "yes" })).status, 400);
    assert.equal((await post("/api/entries", { pad: "x".repeat(5000) })).status, 413);
    assert.deepEqual(stub.entries, []);

    const ok = await post("/api/entries", { enabled: false });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), { ok: true, message: "止めました" });
    assert.deepEqual(stub.entries, [false]);
  });

  it("「すべて決済」は、新規注文も止めるかどうかを渡す（指定がなければ止める）", async () => {
    assert.equal((await post("/api/close-all", { stopEntries: false })).status, 200);
    assert.equal((await post("/api/close-all", {})).status, 200);
    assert.deepEqual(stub.closes, [false, true]);
  });

  it("同じ番号がもう使われていたら、開くのに失敗する（Bot 本体は止めない側で扱う）", async () => {
    await assert.rejects(startDashboard(stub, { port }), (e: NodeJS.ErrnoException) => e.code === "EADDRINUSE");
  });
});

// ---------------------------------------------------------------------------
// 動いている Bot のデータ
// ---------------------------------------------------------------------------

function setupBot(next: (s: MarketSnapshot, n: number) => Partial<Decision>, stopFile: string | null = null) {
  let now = T;
  const clock = () => now;
  const cfg = testConfig();
  const store = new StateStore(null, freshState("paper", "USD_JPY", T, 100000));
  const market = new FakeMarket();
  const feed = new FakeFeed(T);
  const strategy = new ScriptedStrategy(next);
  const risk = new RiskManager(cfg, store.state.risk, 0.01, stopFile);
  const broker = new PaperBroker(store, RULE, clock);
  const journal = new Journal(null, "paper", clock);
  const bot = new Bot({ cfg, market, broker, strategy, risk, store, journal, notifier: new Notifier(), feed, rule: RULE, pipSize: 0.01, now: clock });
  const source = new BotDashboardSource({ bot, cfg, risk, broker, store, journal, rule: RULE, pipSize: 0.01, configSource: "config.json", now: clock });
  return {
    bot,
    market,
    risk,
    broker,
    journal,
    source,
    advance: (ms: number) => {
      now += ms;
    },
    tick: async () => {
      await bot.step();
      await bot.idle();
    },
  };
}

describe("ダッシュボードに出す Bot のデータ", () => {
  it("ポジション・判断とその結果・今日の数字・資金をまとめる", async () => {
    const t = setupBot((s, n) => (n === 1 ? buyNow(s) : { action: "HOLD", confidence: 40, reason: "様子を見る" }));
    await t.bot.start();
    await t.tick();
    let d = await t.source.snapshot();
    assert.equal(d.demo, false);
    assert.equal(d.bot.mode, "paper");
    assert.equal(d.bot.marketStatus, "OPEN");
    assert.equal(d.bot.timeframe, "15分足");
    assert.equal(d.bot.nextBarCloseAt, jst(2026, 12, 16, 10, 30));
    assert.deepEqual(d.quote, { bid: 150, ask: 150.004, spreadPips: 0.4, time: T });
    assert.equal(d.priceDecimals, 3);
    assert.equal(d.position?.side, "BUY");
    assert.equal(d.position?.entryPrice, 150.004);
    assert.equal(d.position?.currentPrice, 150);
    assert.equal(d.position?.protected, null);
    assert.ok(Math.abs((d.position?.unrealizedJpy ?? 0) - -4) < 1e-6);
    assert.ok(Math.abs((d.position?.unrealizedPips ?? 0) - -0.4) < 1e-6);
    assert.equal(d.decisions.length, 1);
    assert.equal(d.decisions[0].action, "BUY");
    assert.match(d.decisions[0].result ?? "", /^新規: 買い 1,000通貨 @150\.004/);
    assert.equal(d.decisions[0].costUsd, 0.01);
    assert.equal(d.today.aiCalls, 1);
    assert.equal(d.entries.state, "open");
    assert.equal(d.account.balanceJpy, 100000);
    assert.ok(Math.abs((d.account.equityJpy ?? 0) - 99996) < 1e-6);
    assert.ok(d.settings.some((s) => s.label === "1日の損失上限"));

    // 次の足では HOLD。ポジションはそのまま
    t.advance(15 * MINUTE);
    await t.tick();
    d = await t.source.snapshot();
    assert.equal(d.decisions.length, 2);
    assert.equal(d.decisions[0].result, "ポジションを持ったまま様子見");
  });

  it("見送った判断は、見送った理由を結果として残す", async () => {
    const t = setupBot((s) => ({ ...buyNow(s), confidence: 30 }));
    await t.bot.start();
    await t.tick();
    const d = await t.source.snapshot();
    assert.equal(d.position, null);
    assert.match(d.decisions[0].result ?? "", /^見送り: 確信度 30 が基準 60 未満/);
  });

  it("「新規注文を止める・再開する」で STOP ファイルを作る・消す", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fxbot-dash-"));
    const stopFile = join(dir, "STOP");
    try {
      const t = setupBot(() => ({}), stopFile);
      await t.bot.start();
      assert.match(await t.source.setEntries(false), /止めました/);
      assert.ok(existsSync(stopFile));
      assert.match(t.risk.entryBlockedReason(T) ?? "", /停止ファイル/);
      assert.deepEqual((await t.source.snapshot()).entries, { state: "stopped", reason: "停止スイッチが入っています", stopSwitch: true });
      assert.match(await t.source.setEntries(true), /再開しました/);
      assert.ok(!existsSync(stopFile));
      assert.equal((await t.source.snapshot()).entries.state, "open");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("再開しても、ほかの理由（時間帯など）で止まっているなら、そう伝える", async () => {
    const t = setupBot(() => ({}));
    t.advance(jst(2026, 12, 17, 6, 0) - T); // 木曜 朝6:00（新規注文しない時間帯）
    const msg = await t.source.setEntries(true);
    assert.match(msg, /新規注文しない時間帯/);
    assert.equal((await t.source.snapshot()).entries.state, "schedule");
  });

  it("「すべて決済」で Bot のポジションを決済し、新規注文も止める", async () => {
    const t = setupBot((s, n) => (n === 1 ? buyNow(s) : {}));
    await t.bot.start();
    await t.tick();
    t.market.set(150.1);
    t.advance(5 * SECOND);
    const msg = await t.source.closeAll(true);
    assert.match(msg, /^1件 決済しました（損益 \+96円）/);
    assert.equal(t.broker.positions().length, 0);
    assert.equal(t.risk.killSwitchOn(), true);
    const d = await t.source.snapshot();
    assert.equal(d.trades.length, 1);
    assert.equal(d.trades[0].exitReason, "ダッシュボードから全決済");
    assert.equal(d.today.trades, 1);
    assert.equal(d.entries.state, "stopped");
    // ポジションがなければ何もしない
    assert.match(await t.source.closeAll(false), /ポジションはありませんでした/);
  });

  it("市場が閉まっているときは「すべて決済」を断る", async () => {
    const t = setupBot((s, n) => (n === 1 ? buyNow(s) : {}));
    await t.bot.start();
    await t.tick();
    t.market.status_ = "CLOSE";
    t.advance(MINUTE + SECOND);
    await t.tick();
    assert.equal((await t.source.snapshot()).bot.marketStatus, "CLOSE");
    await assert.rejects(t.source.closeAll(false), /市場が閉まっている/);
    assert.equal(t.broker.positions().length, 1);
  });

  it("最近のログを覚えておく（画面のログ欄に出す）", () => {
    log.warn("ダッシュボードのテスト用の注意");
    const last = recentLogs().at(-1);
    assert.equal(last?.level, "WARN");
    assert.equal(last?.message, "ダッシュボードのテスト用の注意");
  });
});

// ---------------------------------------------------------------------------
// 記録の読み直し
// ---------------------------------------------------------------------------

describe("記録（journal）", () => {
  it("再起動しても、jsonl から判断（とその結果）と決済した取引を読み直す", () => {
    const dir = mkdtempSync(join(tmpdir(), "fxbot-journal-"));
    try {
      const clock = () => T;
      const j1 = new Journal(dir, "paper", clock);
      j1.event("start", { mode: "paper" });
      j1.event("decision", { trigger: "bar", action: "SELL", confidence: 65, stopLoss: 150.2, takeProfit: 149.7, reason: "上値が重い", usage: { model: "m", costUsd: 0.03 } });
      j1.decisionResult("見送り: スプレッドが広すぎます");
      const trade: ClosedTrade = { id: "paper-1", symbol: "USD_JPY", side: "BUY", units: 1000, entryPrice: 150, exitPrice: 150.3, openedAt: T - 3600_000, closedAt: T, pnlJpy: 294, exitReason: "利確" };
      j1.trade(trade);
      j1.event("close", { ...trade });
      appendFileSync(join(dir, "journal-paper.jsonl"), "{こわれた行\n\n");

      const j2 = new Journal(dir, "paper");
      assert.equal(j2.decisions.length, 1);
      assert.deepEqual(
        { ...j2.decisions[0] },
        { time: T, trigger: "bar", action: "SELL", confidence: 65, stopLoss: 150.2, takeProfit: 149.7, reason: "上値が重い", marketView: undefined, error: undefined, costUsd: 0.03, model: "m", bid: undefined, ask: undefined, result: "見送り: スプレッドが広すぎます" },
      );
      assert.deepEqual(j2.trades, [trade]);
      // ペーパーと本番の記録は混ざらない
      assert.equal(new Journal(dir, "live").trades.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 表示の道具・デモ
// ---------------------------------------------------------------------------

describe("ダッシュボードの表示の道具", () => {
  it("金額・pips・時間の形", () => {
    assert.equal(f.signedYen(1234.4), "+1,234円");
    assert.equal(f.signedYen(-56), `${f.MINUS}56円`);
    assert.equal(f.signedYen(0.4), "0円");
    assert.equal(f.yen(102306.6), "102,307円");
    assert.equal(f.signedPips(11.34), "+11.3 pips");
    assert.equal(f.signedPips(-0.4), `${f.MINUS}0.4 pips`);
    assert.equal(f.tone(5), "profit");
    assert.equal(f.tone(-5), "loss");
    assert.equal(f.tone(0.2), "");
    assert.equal(f.duration(45 * SECOND), "45秒");
    assert.equal(f.duration(80 * MINUTE), "1時間20分");
    assert.equal(f.duration(26 * 60 * MINUTE), "1日2時間");
    assert.equal(f.ago(80 * MINUTE), "1時間前");
    assert.equal(f.dateTime(T), "12/16(水) 10:15");
    assert.equal(f.clock(T, true), "10:15:06");
    assert.equal(f.smartTime(T, T + MINUTE), "10:15");
    assert.equal(f.smartTime(T, T + 24 * 60 * MINUTE), "12/16(水) 10:15");
    assert.equal(f.usd(0.0345), "$0.035");
    assert.equal(f.usd(1.234), "$1.23");
    assert.equal(f.actionLabel("SELL"), "売り");
  });

  it("グラフの目盛りは、きりのよい数で 0 を含む", () => {
    const ticks = f.niceTicks(-120, 2194, 5);
    assert.deepEqual(ticks, [-500, 0, 500, 1000, 1500, 2000, 2500]);
    assert.deepEqual(f.niceTicks(0, 0, 5), [-100, -50, 0, 50, 100]);
    assert.ok(!Object.is(f.niceTicks(-1, 1)[1], -0));
  });

  it("時間の目盛りは日本時間のきりのよい時刻（週は月曜）", () => {
    const day = f.timeTicks(jst(2026, 12, 16, 6, 0), jst(2026, 12, 16, 18, 0), 6);
    assert.deepEqual(
      day.map((x) => x.label),
      ["06:00", "09:00", "12:00", "15:00", "18:00"],
    );
    // 7週間を 6本までで → 2週ごと（どれも月曜）
    const weeks = f.timeTicks(jst(2026, 11, 1, 0, 0), jst(2026, 12, 20, 0, 0), 6);
    assert.deepEqual(
      weeks.map((x) => x.label),
      ["11/9", "11/23", "12/7"],
    );
    assert.ok(weeks.every((x) => new Date(x.t + 9 * 3600_000).getUTCDay() === 1));
    // 本数に余裕があれば毎週
    assert.equal(f.timeTicks(jst(2026, 11, 1, 0, 0), jst(2026, 12, 20, 0, 0), 11)[0].label, "11/2");
  });

  it("累計は期間の始まりから足し上げる", () => {
    const trades = [
      { closedAt: 10, pnlJpy: 100 },
      { closedAt: 20, pnlJpy: -30 },
      { closedAt: 30, pnlJpy: 50 },
    ];
    assert.deepEqual(
      f.cumulative(trades, 0).map((x) => x.cum),
      [100, 70, 120],
    );
    assert.deepEqual(
      f.cumulative(trades, 15).map((x) => x.cum),
      [-30, 20],
    );
  });

  it("損切り〜利確の間の位置は、買いでも売りでも左が損・右が益", () => {
    assert.equal(f.ladderPercent("BUY", 149.85, 150.3, 149.85), 0);
    assert.equal(f.ladderPercent("BUY", 149.85, 150.3, 150.3), 100);
    assert.ok(Math.abs(f.ladderPercent("BUY", 149.85, 150.3, 150) - 33.333) < 0.01);
    assert.equal(f.ladderPercent("SELL", 150.15, 149.7, 150.15), 0);
    assert.equal(f.ladderPercent("SELL", 150.15, 149.7, 149.7), 100);
    assert.equal(f.ladderPercent("SELL", 150.15, 149.7, 151), 0);
  });

  it("デモは架空のデータであることを示し、操作も試せる", async () => {
    let now = T;
    const demo = new DemoSource(testConfig(), () => now);
    const d = await demo.snapshot();
    assert.equal(d.demo, true);
    assert.ok(d.position);
    assert.ok(d.trades.length > 20);
    assert.ok(d.trades.every((t, i) => i === 0 || d.trades[i - 1].closedAt <= t.closedAt));
    assert.ok(d.decisions.some((x) => x.result?.startsWith("新規: 買い")));
    assert.equal(d.today.realizedJpy, d.trades.filter((t) => t.closedAt >= d.today.dayStart).reduce((s, t) => s + t.pnlJpy, 0));
    now += 10 * SECOND;
    assert.match(await demo.closeAll(true), /決済しました（デモ/);
    const after = await demo.snapshot();
    assert.equal(after.position, null);
    assert.equal(after.entries.state, "stopped");
  });
});
