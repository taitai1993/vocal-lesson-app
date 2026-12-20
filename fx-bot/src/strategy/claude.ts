// Claude（AI）が相場データを読んで売買を判断する戦略
//   - 足が確定するたび（と急な値動きのとき）に、ローソク足・指標・保有状況を渡して判断してもらう
//   - 返事は決まった形（構造化出力）で受け取り、注文してよいかはプログラム側のリスク管理が最終判断する
//   - 呼び出しに失敗したときは HOLD（何もしない）。ポジションは損切り・利確の注文で守られている

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { intervalLabel } from "../market/candles.js";
import { errorText } from "../util/log.js";
import { fixed, splitSymbol, yen } from "../util/num.js";
import { formatJst, formatJstShort, weekdayJa } from "../util/time.js";
import type { Decision, MarketSnapshot, Strategy } from "./types.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

const AiDecision = z.object({
  market_view: z.string(),
  action: z.enum(["BUY", "SELL", "HOLD", "CLOSE"]),
  confidence: z.number(),
  stop_loss_price: z.number(),
  take_profit_price: z.number(),
  reason: z.string(),
});
export type AiDecision = z.infer<typeof AiDecision>;

export const SYSTEM_PROMPT = `あなたは為替（FX）の短期売買を担当する、慎重なトレーダーです。
自動売買プログラムから、通貨ペアの最新の相場データ（ローソク足・テクニカル指標）と、いまの保有ポジション・本日の成績が渡されます。
それを読んで、次の行動を1つ決めてください。あなたの判断は、プログラムのリスク管理のルールを通ったうえで、実際の注文になります。

## 選べる行動
- BUY: 新しく買う（ポジションがないときだけ）
- SELL: 新しく売る（ポジションがないときだけ）
- HOLD: 何もしない。ポジションがあれば、そのまま持ち続ける（損切り・利確の注文はすでに置いてあります）
- CLOSE: 持っているポジションを今すぐ決済する（ポジションがあるときだけ）

## 判断の進め方
1. 上位足で大きな流れ（上昇・下降・レンジ）をつかむ
2. 売買する足で、流れに沿った押し目・戻り、ブレイク、反転のサインがあるかを見る
3. 損切りの価格（直近の高値・安値の少し外側など「そこまで行ったら見立てが間違い」という価格）と、利確の目標（次の節目など）を決める
4. 損切り幅に対して利確幅が十分か、スプレッドや値動きの大きさ（ATR）に対して無理がないかを確かめる

## 大事な考え方
- 優位性がはっきりしないときは HOLD。取引しないことも立派な判断です。取引の回数を増やす必要はありません
- 一つの指標だけで決めず、複数の根拠がそろったときだけ BUY / SELL にする
- 損切りは必ず置く。浅すぎると普段の値動き（ATR）で刈られ、深すぎると1回の損失が大きくなります。ATR の 1〜2 倍程度が目安です
- ポジションを持っているとき: 見立てが崩れた（流れが反転した、根拠が消えた）なら CLOSE、まだ見立てどおりなら HOLD。損切り・利確の注文はすでに置いてあるので、小さな逆行だけで CLOSE しない
- 持っているポジションと反対方向に入りたいときは、まず CLOSE を選ぶ（反対の売買は次の判断で）
- 経済指標の発表予定やニュースは渡されません。急な値動き（きっかけが「急変動」）のときは、とくに慎重に
- 直近の自分の判断も参考にして、理由なく判断をころころ変えない

## 出力のルール
- action: BUY / SELL / HOLD / CLOSE のどれか
- confidence: その判断への確信度（0〜100 の整数）。BUY / SELL は根拠がそろっているときだけ高くする
- stop_loss_price / take_profit_price: BUY / SELL のときの損切り・利確の価格。HOLD / CLOSE のときは 0
  - BUY は「損切り < いまの買値(Ask) < 利確」、SELL は「利確 < いまの売値(Bid) < 損切り」
  - 損切り幅・利確幅は、渡される「ルール」の範囲に収める
- market_view: いまの相場の見立てを1〜2文
- reason: その行動を選んだ理由を2〜3文。どの根拠を重く見たかを具体的に
- 文章は日本語の です・ます調 で簡潔に`;

/** 1M トークンあたりの料金（米ドル）。費用の目安の計算に使う */
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-fable-5-2": { input: 8, output: 40 },
};

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number | undefined {
  const p = PRICES[model];
  if (!p) return undefined;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

const num = (v: number, d: number) => fixed(v, d);

/** AI に渡す相場データの文章 */
export function renderPrompt(s: MarketSnapshot, candlesToSend: number, higherCandlesToSend: number): string {
  const d = s.priceDecimals;
  const pips = (diff: number) => fixed(diff / s.pipSize, 1);
  const [, quote] = splitSymbol(s.symbol);
  const tf = intervalLabel(s.timeframe);
  const htf = intervalLabel(s.higherTimeframe);
  const { ind, indPrev, higher } = s;
  const row = (c: { time: number; open: number; high: number; low: number; close: number }) =>
    `${formatJstShort(c.time)},${num(c.open, d)},${num(c.high, d)},${num(c.low, d)},${num(c.close, d)}`;

  const lines: string[] = [];
  lines.push("判断をお願いします。", "");
  lines.push("# いまの状況");
  lines.push(`- 時刻: ${formatJst(s.now)}（日本時間・${weekdayJa(s.now)}曜）`);
  lines.push(`- きっかけ: ${s.trigger === "bar" ? `${tf}が確定` : "急変動（前回の判断から大きく動いた）"}`);
  lines.push(`- 通貨ペア: ${s.symbol}（1 pips = ${s.pipSize}${quote === "JPY" ? "円" : ` ${quote}`}）`);
  lines.push(`- レート: 売値(Bid) ${num(s.bid, d)} / 買値(Ask) ${num(s.ask, d)} / スプレッド ${fixed(s.spreadPips, 1)} pips`);
  lines.push("");

  lines.push("# 保有ポジション");
  if (!s.position) {
    lines.push("なし");
  } else {
    const p = s.position;
    const held = Math.round((s.now - p.openedAt) / 60000);
    lines.push(
      `${p.side === "BUY" ? "買い" : "売り"} ${p.units.toLocaleString("ja-JP")}通貨 / 建値 ${num(p.entryPrice, d)} / 損切り ${num(p.stopLoss, d)} / 利確 ${num(p.takeProfit, d)} / 保有 ${held}分 / 含み損益 ${fixed(p.unrealizedPips, 1)} pips（${yen(p.unrealizedJpy)}）`,
    );
  }
  lines.push("");

  lines.push("# 本日の成績（日本時間 朝6:00 区切り）");
  lines.push(`確定損益 ${yen(s.todayPnlJpy)} / 連敗 ${s.consecutiveLosses}回`);
  lines.push("");

  lines.push("# ルール（プログラムが守らせる条件）");
  lines.push(`- 新規の損切り幅は ${s.limits.minStopPips}〜${s.limits.maxStopPips} pips、利確幅は損切り幅の ${s.limits.minRiskReward} 倍以上`);
  lines.push(`- 確信度 ${s.limits.minConfidence} 未満の BUY / SELL は発注されません`);
  lines.push(`- 取引コスト: スプレッド ${fixed(s.spreadPips, 1)} pips ＋ API手数料 往復 約${fixed(s.roundTripFeePips, 1)} pips（この分を差し引いても見合う値幅があるときだけ新規にしてください）`);
  lines.push("");

  lines.push(`# ${tf}の指標（最新の確定足 ${formatJstShort(ind.time)}）`);
  lines.push(`終値 ${num(ind.close, d)}`);
  lines.push(`EMA20 ${num(ind.ema20, d)} / EMA50 ${num(ind.ema50, d)} / EMA200 ${num(ind.ema200, d)}`);
  lines.push(`RSI14 ${fixed(ind.rsi14, 1)}（1本前 ${fixed(indPrev.rsi14, 1)}）`);
  lines.push(`ATR14 ${pips(ind.atr14)} pips`);
  lines.push(`ADX14 ${fixed(ind.adx14, 1)}（+DI ${fixed(ind.plusDi, 1)} / -DI ${fixed(ind.minusDi, 1)}）`);
  lines.push(
    `MACD ${num(ind.macd, d + 1)} / シグナル ${num(ind.macdSignal, d + 1)} / ヒストグラム ${num(ind.macdHist, d + 1)}（1本前 ${num(indPrev.macdHist, d + 1)}）`,
  );
  lines.push(`ボリンジャーバンド(20, 2σ) 上 ${num(ind.bbUpper, d)} / 中 ${num(ind.bbMid, d)} / 下 ${num(ind.bbLower, d)}`);
  lines.push("");

  lines.push(`# ${htf}の指標（最新の確定足 ${Number.isFinite(higher.time) ? formatJstShort(higher.time) : "-"}）`);
  lines.push(
    `終値 ${num(higher.close, d)} / EMA20 ${num(higher.ema20, d)} / EMA50 ${num(higher.ema50, d)} / RSI14 ${fixed(higher.rsi14, 1)} / ATR14 ${pips(higher.atr14)} pips`,
  );
  lines.push("");

  const hc = s.higherCandles.slice(-higherCandlesToSend);
  lines.push(`# ${htf} 直近${hc.length}本（日本時間・古い順。時刻,始値,高値,安値,終値）`);
  for (const c of hc) lines.push(row(c));
  lines.push("");

  const mc = s.candles.slice(-candlesToSend);
  lines.push(`# ${tf} 直近${mc.length}本（日本時間・古い順。時刻,始値,高値,安値,終値）`);
  for (const c of mc) lines.push(row(c));
  lines.push("");

  lines.push("# あなたの直近の判断（新しい順）");
  if (!s.recentDecisions.length) lines.push("まだありません");
  for (const r of s.recentDecisions.slice(0, 5)) {
    lines.push(`- ${formatJstShort(r.time)} ${r.action}（確信度 ${r.confidence}）: ${r.reason}`);
  }
  return lines.join("\n");
}

/** AI の返事を、プログラムで扱える判断に直す（矛盾した指示を安全側に直す） */
export function normalizeAiDecision(out: AiDecision, s: MarketSnapshot): Decision {
  let action = out.action;
  let reason = out.reason.trim();
  const confidence = Math.max(0, Math.min(100, Math.round(Number.isFinite(out.confidence) ? out.confidence : 0)));
  if (s.position && (action === "BUY" || action === "SELL")) {
    if (action !== s.position.side) {
      action = "CLOSE";
      reason = `（反対方向のサインのため、まず決済します）${reason}`;
    } else {
      action = "HOLD";
      reason = `（同じ方向の買い増し・売り増しはしません）${reason}`;
    }
  }
  if (!s.position && action === "CLOSE") action = "HOLD";
  const entry = action === "BUY" || action === "SELL";
  return {
    action,
    confidence,
    stopLoss: entry && out.stop_loss_price > 0 ? out.stop_loss_price : undefined,
    takeProfit: entry && out.take_profit_price > 0 ? out.take_profit_price : undefined,
    reason: reason.slice(0, 600),
    marketView: out.market_view.trim().slice(0, 400),
    source: "ai",
  };
}

export interface ClaudeStrategyOptions {
  model: string;
  effort: Effort;
  candlesToSend: number;
  higherCandlesToSend: number;
  /** テスト用に差し替え可 */
  client?: Anthropic;
}

export class ClaudeStrategy implements Strategy {
  readonly name = "ai";
  private readonly client: Anthropic;

  constructor(private readonly opts: ClaudeStrategyOptions) {
    // APIキーは環境変数 ANTHROPIC_API_KEY（または ant auth login のサインイン）から読む
    this.client = opts.client ?? new Anthropic({ timeout: 120_000, maxRetries: 2 });
  }

  async decide(s: MarketSnapshot): Promise<Decision> {
    const hold = (error: string): Decision => ({
      action: "HOLD",
      confidence: 0,
      reason: "AI の判断を得られなかったため、今回は何もしません",
      source: "ai",
      error,
    });

    let response;
    try {
      response = await this.client.beta.messages.parse({
        model: this.opts.model,
        max_tokens: 16000,
        // 安全確認で断られたときは、API 側で別のモデルが自動で引き継ぐ
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: this.opts.effort, format: betaZodOutputFormat(AiDecision) },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: renderPrompt(s, this.opts.candlesToSend, this.opts.higherCandlesToSend) }],
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) return hold("Claude の APIキーが正しくありません（ANTHROPIC_API_KEY を確認してください）");
      if (e instanceof Anthropic.PermissionDeniedError) return hold(`Claude API の権限エラー: ${e.message}`);
      if (e instanceof Anthropic.RateLimitError) return hold("Claude API が混み合っています（回数制限）");
      if (e instanceof Anthropic.APIConnectionError) return hold(`Claude API に接続できません: ${e.message}`);
      if (e instanceof Anthropic.APIError) return hold(`Claude API のエラー（${e.status ?? "-"}）: ${e.message}`);
      return hold(`Claude の呼び出しに失敗しました: ${errorText(e)}`);
    }

    const usage = {
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      costUsd: estimateCostUsd(response.model, response.usage.input_tokens, response.usage.output_tokens),
    };
    if (response.stop_reason === "refusal") return { ...hold("AI が今回の判断を断りました"), usage };
    if (response.stop_reason === "max_tokens") return { ...hold("AI の返事が長すぎて途中で切れました"), usage };
    const out = response.parsed_output;
    if (!out) return { ...hold("AI の返事を読み取れませんでした"), usage };
    return { ...normalizeAiDecision(out, s), usage };
  }
}
