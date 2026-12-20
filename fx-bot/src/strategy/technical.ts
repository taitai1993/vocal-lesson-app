// 決まったルールで判断する戦略（AI を使わない。バックテストや比較用）
//   - 流れ: EMA50 と EMA200 の並び、上位足の EMA20 / EMA50 の並びが同じ向き
//   - きっかけ: 押し目・戻りから RSI が戻り、MACD ヒストグラムが流れの向きに増えた
//   - 損切り・利確: ATR の倍数
//   - ADX が低い（レンジ）ときは何もしない

import type { Decision, MarketSnapshot, Strategy } from "./types.js";

export interface TechnicalParams {
  stopAtr: number;
  takeAtr: number;
  minAdx: number;
}

export class TechnicalStrategy implements Strategy {
  readonly name = "technical";

  constructor(private readonly p: TechnicalParams) {}

  async decide(s: MarketSnapshot): Promise<Decision> {
    const { ind, indPrev, higher } = s;
    const hold = (reason: string): Decision => ({ action: "HOLD", confidence: 0, reason, source: "technical" });
    if (![ind.ema200, ind.atr14, ind.adx14, indPrev.rsi14, higher.ema50].every(Number.isFinite)) {
      return hold("指標を計算するための足がまだ足りません");
    }

    const up = ind.ema50 > ind.ema200 && ind.close > ind.ema200 && higher.ema20 > higher.ema50;
    const down = ind.ema50 < ind.ema200 && ind.close < ind.ema200 && higher.ema20 < higher.ema50;

    // ポジションがあるとき: 流れが反対になったら決済
    if (s.position) {
      if (s.position.side === "BUY" && down) {
        return { action: "CLOSE", confidence: 70, reason: "下降の並びに変わったため決済します", source: "technical" };
      }
      if (s.position.side === "SELL" && up) {
        return { action: "CLOSE", confidence: 70, reason: "上昇の並びに変わったため決済します", source: "technical" };
      }
      return hold("流れは変わっていないので保有を続けます");
    }

    if (ind.adx14 < this.p.minAdx) return hold(`ADX ${ind.adx14.toFixed(1)} でトレンドが弱いため見送ります`);

    const stop = ind.atr14 * this.p.stopAtr;
    const take = ind.atr14 * this.p.takeAtr;
    const confidence = Math.min(90, Math.round(55 + ind.adx14 / 2));

    if (up && indPrev.rsi14 < 45 && ind.rsi14 >= 45 && ind.macdHist > indPrev.macdHist) {
      return {
        action: "BUY",
        confidence,
        stopLoss: s.ask - stop,
        takeProfit: s.ask + take,
        reason: `上昇の流れの中で RSI が ${indPrev.rsi14.toFixed(1)} → ${ind.rsi14.toFixed(1)} と押し目から戻り、MACD も上向きです`,
        source: "technical",
      };
    }
    if (down && indPrev.rsi14 > 55 && ind.rsi14 <= 55 && ind.macdHist < indPrev.macdHist) {
      return {
        action: "SELL",
        confidence,
        stopLoss: s.bid + stop,
        takeProfit: s.bid - take,
        reason: `下降の流れの中で RSI が ${indPrev.rsi14.toFixed(1)} → ${ind.rsi14.toFixed(1)} と戻りから下げ、MACD も下向きです`,
        source: "technical",
      };
    }
    return hold(up ? "上昇の流れですが、押し目からの戻りのサインを待ちます" : down ? "下降の流れですが、戻りからの下げのサインを待ちます" : "流れがはっきりしないため見送ります");
  }
}
