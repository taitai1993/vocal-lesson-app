// コマンドの入口
//   run [--live]   監視・自動売買（既定はペーパートレード）
//   check [--ai]   設定と接続の確認
//   backtest       過去データでの検証
//   close-all      Bot のポジションをすべて決済
//   demo           ダッシュボードの見本（架空のデータ）を開く

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runBacktest, summarize, loadBacktestData, type BacktestResult } from "./backtest.js";
import { Bot } from "./bot.js";
import { LiveBroker } from "./broker/live.js";
import { PaperBroker } from "./broker/paper.js";
import { quoteToJpy, type Broker, type Quote } from "./broker/types.js";
import { loadConfig, loadEnvFile, loadSecrets, type Config } from "./config.js";
import { DemoSource } from "./dashboard/demo.js";
import { startDashboard, type DashboardServer } from "./dashboard/server.js";
import { BotDashboardSource } from "./dashboard/source.js";
import type { DashboardSource } from "./dashboard/types.js";
import { GmoClient } from "./gmo/client.js";
import type { SymbolRule } from "./gmo/types.js";
import { Journal } from "./journal.js";
import { CandleFeed, fetchRecent, intervalLabel, type BaseInterval } from "./market/candles.js";
import { buildSnapshot } from "./market/snapshot.js";
import { Notifier } from "./notify.js";
import { RiskManager } from "./risk.js";
import { freshState, StateStore } from "./state.js";
import { ClaudeStrategy, renderPrompt, type Effort } from "./strategy/claude.js";
import { TechnicalStrategy } from "./strategy/technical.js";
import type { Strategy } from "./strategy/types.js";
import { errorText, log, setDebug } from "./util/log.js";
import { decimalsOf, defaultPipSize, fixed, toPips, yen } from "./util/num.js";
import { DAY, formatJst, sleep, tradingDay, tradingDayStart } from "./util/time.js";

const HELP = `FX Bot（GMOコイン 外国為替FX × Claude）

使い方:
  npm run paper                  ペーパートレード（お金は動かない）で監視・売買を始める
  npm run live                   本番の売買を始める（GMOコインの APIキーが必要）
  npm run check                  設定と接続を確認する
  npm run check -- --ai          さらに Claude に1回だけ判断させてみる（数円かかります）
  npm run backtest -- --from 2026-11-01 --to 2026-12-18 [--strategy technical|ai] [--max-ai-calls 30]
  npm run close-all              ペーパーのポジションをすべて決済する（本番は --live）
  npm run demo                   ダッシュボードの見本（架空のデータ）を開く

動いている間は、ブラウザで http://localhost:3939 を開くと様子が見られます（ダッシュボード）
  --port 3940 で番号を変える / --no-dashboard で出さない

止めるとき: Ctrl+C（本番のポジションは、損切り・利確の注文で守られたまま残ります）
新規注文だけ止めたいとき: ダッシュボードの「新規注文を止める」か、このフォルダに STOP という名前のファイルを作る（消すと再開）
`;

type Mode = "paper" | "live";

async function setup(mode: Mode) {
  const { config: cfg, source } = loadConfig();
  const secrets = loadSecrets();
  const gmo = new GmoClient({ apiKey: secrets.gmoApiKey, apiSecret: secrets.gmoApiSecret });
  const rules = await gmo.symbols();
  const rule = rules.find((r) => r.symbol === cfg.symbol);
  if (!rule) throw new Error(`GMOコインの外国為替FXに ${cfg.symbol} はありません。使える通貨ペア: ${rules.map((r) => r.symbol).join(", ")}`);
  if (cfg.risk.sizing === "fixed" && cfg.risk.units < rule.minOpenOrderSize) {
    throw new Error(`risk.units（${cfg.risk.units}通貨）が、${cfg.symbol} の最小注文数量（${rule.minOpenOrderSize}通貨）より小さいです`);
  }
  const pipSize = cfg.pipSize || defaultPipSize(cfg.symbol);
  const dataDir = resolve(cfg.dataDir);
  mkdirSync(dataDir, { recursive: true });
  const store = new StateStore(join(dataDir, `state-${mode}.json`), freshState(mode, cfg.symbol, Date.now(), cfg.paper.initialBalanceJpy));
  const risk = new RiskManager(cfg, store.state.risk, pipSize, resolve(process.env.FXBOT_STOP_FILE || "STOP"));
  const journal = new Journal(dataDir, mode);
  const notifier = new Notifier(secrets.notifyWebhookUrl);
  return { cfg, source, secrets, gmo, rule, pipSize, store, risk, journal, notifier, dataDir };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

function makeStrategy(cfg: Config, name = cfg.strategy): Strategy {
  if (name === "technical") return new TechnicalStrategy(cfg.technical);
  if (name !== "ai") throw new Error(`戦略の名前が正しくありません: ${name}（ai か technical）`);
  return new ClaudeStrategy({
    model: cfg.ai.model,
    effort: cfg.ai.effort as Effort,
    candlesToSend: cfg.ai.candlesToSend,
    higherCandlesToSend: cfg.ai.higherCandlesToSend,
  });
}

function makeBroker(mode: Mode, ctx: Ctx): Broker {
  if (mode === "live") {
    return new LiveBroker(ctx.gmo, ctx.store, ctx.rule, {
      maxSlippagePips: ctx.cfg.risk.maxSlippagePips,
      pipSize: ctx.pipSize,
      alert: (m) => void ctx.notifier.send(m),
    });
  }
  return new PaperBroker(ctx.store, ctx.rule, () => Date.now(), ctx.cfg.apiFeePercent / 100);
}

async function currentQuote(gmo: GmoClient, symbol: string): Promise<Quote & { status: string }> {
  const tickers = await gmo.tickers();
  const t = tickers.find((x) => x.symbol === symbol);
  if (!t) throw new Error(`${symbol} のレートが見つかりません`);
  return { symbol, bid: t.bid, ask: t.ask, time: Date.now(), status: t.status, rates: new Map(tickers.map((x) => [x.symbol, { bid: x.bid, ask: x.ask }])) };
}

function describeConfig(ctx: Ctx, strategyName: string) {
  const { cfg } = ctx;
  const r = cfg.risk;
  const sizing = r.sizing === "fixed" ? `毎回 ${r.units.toLocaleString("ja-JP")}通貨` : `損切り時の損失が資金の ${r.riskPercent}%（上限 ${r.maxUnits.toLocaleString("ja-JP")}通貨）`;
  log.info(`設定: ${ctx.source}`);
  log.info(`  ${cfg.symbol} / ${intervalLabel(cfg.timeframe)}で判断（上位足 ${intervalLabel(cfg.higherTimeframe)}）/ 戦略 ${strategyName === "ai" ? `AI（${cfg.ai.model}・effort ${cfg.ai.effort}・1日 ${cfg.ai.maxCallsPerDay}回まで）` : "テクニカル（AIなし）"}`);
  log.info(`  数量: ${sizing} / 損切り ${r.minStopPips}〜${r.maxStopPips}pips / 確信度 ${r.minConfidence} 以上 / スプレッド ${r.maxSpreadPips}pips 以下`);
  log.info(`  1日の損失上限 ${r.maxDailyLossJpy.toLocaleString("ja-JP")}円 / ${r.maxConsecutiveLosses}連敗で ${r.cooldownMinutes}分休む / 週末前の決済 ${cfg.schedule.closeAllAtJst || "しない"}`);
}

// ---------------- ダッシュボード ----------------

function dashboardPort(cfg: Config, flag: string | undefined): number {
  if (flag === undefined) return cfg.dashboard.port;
  const port = Number(flag);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port には 0〜65535 の番号を書いてください: ${flag}`);
  return port;
}

/** ダッシュボードを開く。開けなくても Bot は止めない */
async function openDashboard(source: DashboardSource, port: number): Promise<DashboardServer | null> {
  try {
    const server = await startDashboard(source, { port });
    log.info(`ダッシュボード: ブラウザで ${server.url} を開いてください（このパソコンからだけ開けます）`);
    return server;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
      log.warn(`ダッシュボードの番号 ${port} がほかで使われているため、画面なしで続けます（--port 3940 や config.json の dashboard.port で変えられます）`);
    } else {
      log.warn("ダッシュボードを開けなかったため、画面なしで続けます", errorText(e));
    }
    return null;
  }
}

// ---------------- run ----------------

async function cmdRun(live: boolean, yes: boolean, dashboard: { enabled: boolean; port?: string }) {
  const mode: Mode = live ? "live" : "paper";
  const ctx = await setup(mode);
  describeConfig(ctx, ctx.cfg.strategy);
  if (live) {
    if (!ctx.gmo.hasCredentials) throw new Error("本番には GMO_API_KEY と GMO_API_SECRET が必要です（.env に書いてください）");
    const r = ctx.cfg.risk;
    console.log(
      [
        "",
        "==================================================================",
        "  本番モード: GMOコインの口座で、実際にお金を使って注文します",
        `  ${ctx.cfg.symbol} / 1回 ${r.sizing === "fixed" ? `${r.units.toLocaleString("ja-JP")}通貨` : `資金の ${r.riskPercent}% のリスク`} / 1日の損失上限 ${r.maxDailyLossJpy.toLocaleString("ja-JP")}円`,
        "  新規注文だけ止める: STOP ファイルを作る / Bot を止める: Ctrl+C",
        yes ? "" : "  10秒後に始めます。やめるなら今 Ctrl+C を押してください",
        "==================================================================",
        "",
      ].join("\n"),
    );
    if (!yes) await sleep(10_000);
  }
  if (ctx.cfg.strategy === "ai" && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    log.warn("ANTHROPIC_API_KEY が設定されていません（ant auth login でサインイン済みなら問題ありません）");
  }
  const strategy = makeStrategy(ctx.cfg);
  const broker = makeBroker(mode, ctx);
  const bot = new Bot({
    cfg: ctx.cfg,
    market: ctx.gmo,
    broker,
    strategy,
    risk: ctx.risk,
    store: ctx.store,
    journal: ctx.journal,
    notifier: ctx.notifier,
    feed: new CandleFeed(ctx.gmo, ctx.cfg.symbol, ctx.cfg.timeframe as BaseInterval),
    rule: ctx.rule,
    pipSize: ctx.pipSize,
  });
  const ac = new AbortController();
  const stop = () => {
    if (ac.signal.aborted) process.exit(1); // 2回押したらすぐ終了
    log.info("停止の合図を受け取りました（もう一度押すとすぐ終了します）");
    ac.abort();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const port = dashboardPort(ctx.cfg, dashboard.port);
  const server =
    dashboard.enabled && ctx.cfg.dashboard.enabled
      ? await openDashboard(
          new BotDashboardSource({ bot, cfg: ctx.cfg, risk: ctx.risk, broker, store: ctx.store, journal: ctx.journal, rule: ctx.rule, pipSize: ctx.pipSize, configSource: ctx.source }),
          port,
        )
      : null;
  try {
    await bot.run(ac.signal);
  } finally {
    await server?.close();
  }
}

// ---------------- demo ----------------

async function cmdDemo(portFlag: string | undefined) {
  const { config: cfg } = loadConfig();
  const port = dashboardPort(cfg, portFlag);
  let server: DashboardServer;
  try {
    server = await startDashboard(new DemoSource(cfg), { port });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") throw new Error(`番号 ${port} がほかで使われています（Bot が動いていませんか？）。--port 3940 のように別の番号を指定してください`);
    throw e;
  }
  log.info(`デモのダッシュボード: ブラウザで ${server.url} を開いてください`);
  log.info("表示はすべて架空のデータです（注文はしません）。終わるときは Ctrl+C");
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
  await server.close();
}

// ---------------- check ----------------

async function cmdCheck(live: boolean, withAi: boolean) {
  const ctx = await setup(live ? "live" : "paper");
  const { cfg, gmo, rule } = ctx;
  describeConfig(ctx, cfg.strategy);
  log.info(`取引ルール（${rule.symbol}）: 最小 ${rule.minOpenOrderSize.toLocaleString("ja-JP")}通貨 / 最大 ${rule.maxOrderSize.toLocaleString("ja-JP")}通貨 / 呼値 ${rule.tickSize}`);

  const status = await gmo.status();
  const q = await currentQuote(gmo, cfg.symbol);
  const dec = decimalsOf(rule.tickSize);
  log.info(`市場: ${status} / ${cfg.symbol} 売 ${fixed(q.bid, dec)} 買 ${fixed(q.ask, dec)}（スプレッド ${toPips(q.ask - q.bid, ctx.pipSize)} pips）`);

  const now = Date.now();
  const candles = await fetchRecent(gmo, cfg.symbol, "BID", cfg.timeframe as BaseInterval, 650, now);
  const last = candles[candles.length - 1];
  log.info(`ローソク足: ${candles.length}本 取得（最新 ${last ? formatJst(last.time) : "-"}）`);

  if (gmo.hasCredentials) {
    try {
      const a = await gmo.assets();
      const positions = await gmo.openPositions();
      log.info(`GMOコインの口座: 時価評価総額 ${Math.round(a.equity).toLocaleString("ja-JP")}円 / 取引余力 ${Math.round(a.availableAmount).toLocaleString("ja-JP")}円 / 建玉 ${positions.length}件`);
    } catch (e) {
      log.error("GMOコインの Private API に接続できません（APIキー・権限・IP制限を確認してください）", errorText(e));
    }
  } else {
    log.info("GMOコインの APIキー: 未設定（ペーパートレードとバックテストには不要です）");
  }

  log.info(`Claude: ${process.env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY 設定済み" : "ANTHROPIC_API_KEY 未設定（ant auth login 済みなら不要）"}`);
  log.info(`通知: ${ctx.notifier.enabled ? "設定済み（テスト通知を送ります）" : "未設定（任意）"}`);
  if (ctx.notifier.enabled) await ctx.notifier.send("✅ FX Bot からのテスト通知です");

  if (withAi) {
    const strategy = makeStrategy(cfg, "ai");
    const snapshot = buildSnapshot({
      symbol: cfg.symbol,
      now,
      trigger: "bar",
      timeframe: cfg.timeframe,
      higherTimeframe: cfg.higherTimeframe,
      candles,
      bid: q.bid,
      ask: q.ask,
      pipSize: ctx.pipSize,
      priceDecimals: dec,
      position: null,
      todayPnlJpy: 0,
      consecutiveLosses: 0,
      recentDecisions: [],
      limits: { minStopPips: cfg.risk.minStopPips, maxStopPips: cfg.risk.maxStopPips, minRiskReward: cfg.risk.minRiskReward, minConfidence: cfg.risk.minConfidence },
      apiFeeRate: cfg.apiFeePercent / 100,
    });
    log.debug(renderPrompt(snapshot, cfg.ai.candlesToSend, cfg.ai.higherCandlesToSend));
    log.info("Claude に判断を聞いています（注文はしません）…");
    const d = await strategy.decide(snapshot);
    if (d.error) log.error(`AI: ${d.error}`);
    else {
      log.info(`AI の判断: ${d.action}（確信度 ${d.confidence}）${d.stopLoss ? ` 損切り ${fixed(d.stopLoss, dec)} / 利確 ${fixed(d.takeProfit ?? NaN, dec)}` : ""}`);
      log.info(`理由: ${d.reason}`);
      if (d.marketView) log.info(`相場の見立て: ${d.marketView}`);
    }
    if (d.usage) log.info(`使用量: 入力 ${d.usage.inputTokens} / 出力 ${d.usage.outputTokens} トークン${d.usage.costUsd !== undefined ? `（約 $${d.usage.costUsd.toFixed(4)}）` : ""}（${d.usage.model}）`);
  }
  log.info("確認が終わりました");
}

// ---------------- close-all ----------------

async function cmdCloseAll(live: boolean) {
  const mode: Mode = live ? "live" : "paper";
  const ctx = await setup(mode);
  const broker = makeBroker(mode, ctx);
  await broker.init(null);
  const q = await currentQuote(ctx.gmo, ctx.cfg.symbol);
  if (q.status !== "OPEN") log.warn("市場が閉まっているため、本番では決済できないことがあります");
  const handle = (t: Awaited<ReturnType<Broker["close"]>>) => {
    if (!t) return;
    ctx.risk.onTradeClosed(t.pnlJpy, Date.now());
    ctx.journal.trade(t);
    ctx.journal.event("close", { ...t });
    log.info(`決済: ${t.side === "BUY" ? "買い" : "売り"} ${t.units}通貨 ${t.entryPrice} → ${t.exitPrice} 損益 ${yen(t.pnlJpy)}（${t.exitReason}）`);
  };
  if (live) for (const t of await broker.sync(q)) handle(t);
  const positions = [...broker.positions()];
  if (!positions.length) log.info("Bot のポジションはありません");
  for (const p of positions) handle(await broker.close(p, "手動で全決済（close-all）", q));
  ctx.store.save();
  log.info(`残りのポジション: ${broker.positions().length}件`);
}

// ---------------- backtest ----------------

function printBacktest(r: BacktestResult, cfg: Config, label: string) {
  const s = summarize(r);
  const pf = Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "∞";
  console.log(
    [
      "",
      `===== バックテストの結果（${label}）=====`,
      `判断した足: ${r.decisions} / 対象の足: ${r.bars}`,
      `取引回数: ${s.trades}（勝ち ${s.wins} / 負け ${s.losses}・勝率 ${(s.winRate * 100).toFixed(1)}%）`,
      `損益合計: ${yen(s.netJpy)}（資金 ${cfg.paper.initialBalanceJpy.toLocaleString("ja-JP")}円 に対して ${s.returnPct.toFixed(2)}%）`,
      `プロフィットファクター: ${pf}（総利益 ${yen(s.grossProfitJpy)} ÷ 総損失 ${yen(-s.grossLossJpy)}）`,
      `平均の勝ち: ${yen(s.avgWinJpy)} / 平均の負け: ${yen(s.avgLossJpy)}`,
      `最大ドローダウン: ${yen(-s.maxDrawdownJpy)} / 最大連敗: ${s.maxLosingStreak}回`,
      r.aiCalls ? `AI の呼び出し: ${r.aiCalls}回（約 $${r.aiCostUsd.toFixed(2)}）` : "",
      r.stoppedEarly ? `※ ${r.stoppedEarly}` : "",
      `※ API 手数料（約定金額の ${cfg.apiFeePercent}%）は含みます。損切りのすべり・スワップ・急変動での判断し直しは含みません`,
      "※ 過去の成績は将来の利益を約束しません",
      "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

async function cmdBacktest(values: Record<string, string | boolean | undefined>) {
  const { config: cfg } = loadConfig();
  const gmo = new GmoClient();
  const rules = await gmo.symbols();
  const rule = rules.find((r) => r.symbol === cfg.symbol) as SymbolRule | undefined;
  if (!rule) throw new Error(`GMOコインの外国為替FXに ${cfg.symbol} はありません`);
  const pipSize = cfg.pipSize || defaultPipSize(cfg.symbol);

  const yesterday = tradingDay(Date.now() - DAY);
  const toDay = (values.to as string | undefined) ?? yesterday;
  const to = tradingDayStart(toDay) + DAY; // --to の日を含める
  const fromDay = (values.from as string | undefined) ?? tradingDay(to - 31 * DAY);
  const from = tradingDayStart(fromDay);
  if (!(from < to)) throw new Error("--from は --to より前の日付にしてください");
  const strategyName = (values.strategy as string | undefined) ?? "technical";
  const maxAiCalls = Number(values["max-ai-calls"] ?? 50);
  const strategy = makeStrategy(cfg, strategyName as Config["strategy"]);

  log.info(`バックテスト: ${cfg.symbol} ${intervalLabel(cfg.timeframe)} ${fromDay} 〜 ${toDay} / 戦略 ${strategyName}`);
  if (strategyName === "ai") {
    log.warn(`AI のバックテストは足ごとに Claude を呼ぶため費用がかかります（上限 ${maxAiCalls}回。--max-ai-calls で変更）`);
    log.warn("また AI は学習した時期の相場を知っている可能性があり、過去の期間では成績がよく見えることがあります");
  }
  process.stdout.write("過去の足を取得しています");
  const data = await loadBacktestData(gmo, cfg.symbol, cfg.timeframe as BaseInterval, from, to, () => process.stdout.write("."));
  process.stdout.write(`\n${data.bid.length}本 取得しました\n`);

  const q = await currentQuote(gmo, cfg.symbol);
  let lastPct = -1;
  const result = await runBacktest({
    data,
    cfg,
    strategy,
    rule,
    pipSize,
    from,
    to,
    quoteToJpy: quoteToJpy(cfg.symbol, q.rates),
    maxAiCalls,
    onProgress: (done, total) => {
      const pct = Math.floor((done / total) * 10) * 10;
      if (strategyName === "ai" && pct !== lastPct) {
        lastPct = pct;
        log.info(`進み具合 ${pct}%`);
      }
    },
  });
  printBacktest(result, cfg, `${strategyName} / ${fromDay}〜${toDay}`);

  const dir = resolve(cfg.dataDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `backtest-${strategyName}-${fromDay}-${toDay}.csv`);
  const dec = decimalsOf(rule.tickSize);
  const rows = result.trades.map((t) =>
    [formatJst(t.openedAt), formatJst(t.closedAt), t.side === "BUY" ? "買い" : "売り", t.units, fixed(t.entryPrice, dec), fixed(t.exitPrice, dec), Math.round(t.pnlJpy), t.exitReason].join(","),
  );
  writeFileSync(file, `\uFEFF建てた時刻,決済時刻,売買,数量,建値,決済値,損益(円),決済の理由\n${rows.join("\n")}\n`);
  log.info(`取引の一覧を保存しました: ${file}`);
}

// ---------------- 入口 ----------------

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      live: { type: "boolean" },
      yes: { type: "boolean" },
      ai: { type: "boolean" },
      debug: { type: "boolean" },
      from: { type: "string" },
      to: { type: "string" },
      strategy: { type: "string" },
      "max-ai-calls": { type: "string" },
      port: { type: "string" },
      "no-dashboard": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  loadEnvFile();
  if (values.debug) setDebug(true);
  const cmd = values.help ? "help" : (positionals[0] ?? "help");
  switch (cmd) {
    case "run":
      return cmdRun(Boolean(values.live), Boolean(values.yes), { enabled: !values["no-dashboard"], port: values.port });
    case "check":
      return cmdCheck(Boolean(values.live), Boolean(values.ai));
    case "backtest":
      return cmdBacktest(values);
    case "close-all":
      return cmdCloseAll(Boolean(values.live));
    case "demo":
      return cmdDemo(values.port);
    default:
      console.log(HELP);
  }
}

main().catch((e) => {
  log.error(errorText(e));
  process.exitCode = 1;
});
