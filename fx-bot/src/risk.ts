// リスク管理：AI（や戦略）の判断を、本当に注文してよいかをプログラムで最終チェックする
//   AI がどんな判断をしても、ここで決めたルールの外には出ない

import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { Config } from "./config.js";
import type { SymbolRule } from "./gmo/types.js";
import type { Decision, MarketSnapshot } from "./strategy/types.js";
import { roundToStep } from "./util/num.js";
import { MINUTE, formatJstShort, inTimeRangeJst, minutesOfWeekJst, parseTimeRange, parseWeeklyTime, tradingDay } from "./util/time.js";

export interface RiskState {
  /** 取引日（日本時間 朝6:00 区切り） */
  day: string;
  realizedJpy: number;
  trades: number;
  wins: number;
  consecutiveLosses: number;
  cooldownUntil: number;
  aiCalls: number;
  aiCostUsd: number;
  /** その日の新規注文を止めた理由（損失上限など） */
  haltedReason?: string;
}

export function freshRiskState(now: number): RiskState {
  return { day: tradingDay(now), realizedJpy: 0, trades: 0, wins: 0, consecutiveLosses: 0, cooldownUntil: 0, aiCalls: 0, aiCostUsd: 0 };
}

export type EntryVerdict =
  | { ok: true; stopDistance: number; takeDistance: number; stopPips: number; takePips: number }
  | { ok: false; reason: string };

/** 週末前の全決済を受け付ける時間の長さ（この間に一度でも見回れば決済できる） */
const CLOSE_ALL_WINDOW_MIN = 120;

export class RiskManager {
  private readonly noEntry: { start: number; end: number }[];
  private readonly noNewFrom: number | null;
  private readonly closeAllAt: number | null;
  /** 停止ファイルを使わないとき（テストなど）の停止スイッチ */
  private stopFlag = false;

  constructor(
    private readonly cfg: Config,
    public state: RiskState,
    private readonly pipSize: number,
    /** このファイルがあると新規注文しない（緊急停止スイッチ）。null なら使わない */
    private readonly killSwitchPath: string | null = null,
  ) {
    this.noEntry = cfg.schedule.noEntryTimesJst.map(parseTimeRange);
    this.noNewFrom = cfg.schedule.noNewEntriesFromJst ? parseWeeklyTime(cfg.schedule.noNewEntriesFromJst) : null;
    this.closeAllAt = cfg.schedule.closeAllAtJst ? parseWeeklyTime(cfg.schedule.closeAllAtJst) : null;
  }

  /** 取引日が変わったら1日の集計をリセット。リセットしたら true */
  rollDay(now: number): boolean {
    const day = tradingDay(now);
    if (day === this.state.day) return false;
    // 状態ファイルと同じオブジェクトを使い続けるため、中身だけを入れ替える
    const { consecutiveLosses, cooldownUntil } = this.state;
    Object.assign(this.state, freshRiskState(now), { consecutiveLosses, cooldownUntil });
    delete this.state.haltedReason;
    return true;
  }

  killSwitchOn(): boolean {
    return this.killSwitchPath === null ? this.stopFlag : existsSync(this.killSwitchPath);
  }

  /** 新規注文の停止スイッチを入れる・切る（STOP ファイルを作る・消す） */
  setKillSwitch(on: boolean) {
    if (this.killSwitchPath === null) {
      this.stopFlag = on;
    } else if (on) {
      writeFileSync(this.killSwitchPath, "新規注文を止めています。このファイルを消すと再開します\n");
    } else {
      rmSync(this.killSwitchPath, { force: true });
    }
  }

  /** いま新規注文できない理由（停止ファイル・損失上限・連敗の休止・時間帯）。できるなら null */
  entryBlockedReason(now: number): string | null {
    if (this.killSwitchOn()) return "停止ファイル（STOP）があるため新規注文しません";
    if (this.state.haltedReason) return this.state.haltedReason;
    if (now < this.state.cooldownUntil) return `連敗のため ${formatJstShort(this.state.cooldownUntil)} まで休止中です`;
    return this.noEntryTimeReason(now);
  }

  /** 新規注文しない時間帯か（早朝・週末前） */
  noEntryTimeReason(now: number): string | null {
    for (const r of this.noEntry) {
      if (inTimeRangeJst(now, r)) return "新規注文しない時間帯（早朝など）です";
    }
    if (this.noNewFrom !== null) {
      const m = minutesOfWeekJst(now);
      if (m >= this.noNewFrom) return "週末前のため、週明けまで新規注文しません";
    }
    return null;
  }

  /** 週末前の全決済の時刻か */
  isCloseAllTime(now: number): boolean {
    if (this.closeAllAt === null) return false;
    const m = minutesOfWeekJst(now);
    return m >= this.closeAllAt && m < this.closeAllAt + CLOSE_ALL_WINDOW_MIN;
  }

  /** 1日の損失（確定＋含み）が上限に達したか */
  dailyLossHit(unrealizedJpy: number): boolean {
    return this.state.realizedJpy + Math.min(0, unrealizedJpy) <= -this.cfg.risk.maxDailyLossJpy;
  }

  halt(reason: string) {
    this.state.haltedReason = reason;
  }

  canCallAi(): boolean {
    return this.state.aiCalls < this.cfg.ai.maxCallsPerDay;
  }

  recordAiCall(costUsd = 0) {
    this.state.aiCalls += 1;
    this.state.aiCostUsd += costUsd;
  }

  /** 決済が終わったときに呼ぶ。連敗が続いたら休止を始める。休止を始めたら true */
  onTradeClosed(pnlJpy: number, now: number): boolean {
    this.state.realizedJpy += pnlJpy;
    this.state.trades += 1;
    if (pnlJpy > 0) {
      this.state.wins += 1;
      this.state.consecutiveLosses = 0;
      return false;
    }
    this.state.consecutiveLosses += 1;
    if (this.state.consecutiveLosses >= this.cfg.risk.maxConsecutiveLosses && this.cfg.risk.cooldownMinutes > 0) {
      this.state.cooldownUntil = now + this.cfg.risk.cooldownMinutes * MINUTE;
      this.state.consecutiveLosses = 0;
      return true;
    }
    return false;
  }

  /** 新規注文してよいか。よければ損切り・利確までの値幅を返す */
  checkEntry(d: Decision, s: MarketSnapshot, openCount: number, unrealizedJpy: number, now: number): EntryVerdict {
    const r = this.cfg.risk;
    const no = (reason: string): EntryVerdict => ({ ok: false, reason });
    if (d.action !== "BUY" && d.action !== "SELL") return no("新規注文の判断ではありません");
    const blocked = this.entryBlockedReason(now);
    if (blocked) return no(blocked);
    if (this.dailyLossHit(unrealizedJpy)) return no(`1日の損失が上限（${r.maxDailyLossJpy.toLocaleString("ja-JP")}円）に達しています`);
    // ポジションは同時に1つまで（結果を確かめ中の注文も数える）
    if (openCount > 0) return no("すでにポジション（または確認中の注文）があります");
    if (!(s.spreadPips <= r.maxSpreadPips)) return no(`スプレッドが広すぎます（${s.spreadPips} pips > ${r.maxSpreadPips} pips）`);
    if (d.confidence < r.minConfidence) return no(`確信度 ${d.confidence} が基準 ${r.minConfidence} 未満です`);
    if (d.stopLoss === undefined || d.takeProfit === undefined) return no("損切り・利確の価格がありません");

    // いまの価格から損切り・利確までの値幅（BUY は Ask、SELL は Bid が基準）
    const ref = d.action === "BUY" ? s.ask : s.bid;
    const stopDistance = d.action === "BUY" ? ref - d.stopLoss : d.stopLoss - ref;
    const takeDistance = d.action === "BUY" ? d.takeProfit - ref : ref - d.takeProfit;
    if (!(stopDistance > 0)) return no("損切りの価格が、いまの価格から見て逆側にあります");
    if (!(takeDistance > 0)) return no("利確の価格が、いまの価格から見て逆側にあります");
    const stopPips = stopDistance / this.pipSize;
    const takePips = takeDistance / this.pipSize;
    const round1 = (v: number) => Math.round(v * 10) / 10;
    if (stopPips < r.minStopPips) return no(`損切り幅 ${round1(stopPips)} pips が最小 ${r.minStopPips} pips より狭いです`);
    if (stopPips > r.maxStopPips) return no(`損切り幅 ${round1(stopPips)} pips が最大 ${r.maxStopPips} pips より広いです`);
    if (takeDistance / stopDistance < r.minRiskReward) {
      return no(`利確幅 ÷ 損切り幅 が ${round1(takeDistance / stopDistance)} で、基準 ${r.minRiskReward} 未満です`);
    }
    return { ok: true, stopDistance, takeDistance, stopPips: round1(stopPips), takePips: round1(takePips) };
  }

  /**
   * 注文数量を決める。0 を返したら「見送り」
   *   fixed: 設定の units
   *   risk : 損切りになったときの損失が 資金 × riskPercent% になる数量
   */
  units(stopDistance: number, equityJpy: number | null, quoteToJpy: number, rule: SymbolRule): { units: number; note?: string } {
    const r = this.cfg.risk;
    let units = r.units;
    if (r.sizing === "risk") {
      if (!equityJpy || !(equityJpy > 0)) return { units: 0, note: "資金の額が分からないため、数量を計算できません" };
      const lossPerUnit = stopDistance * quoteToJpy;
      units = (equityJpy * r.riskPercent) / 100 / lossPerUnit;
    }
    units = Math.min(units, r.maxUnits, rule.maxOrderSize);
    units = roundToStep(units, rule.sizeStep, "floor");
    if (units < rule.minOpenOrderSize) {
      return {
        units: 0,
        note: `計算した数量 ${units.toLocaleString("ja-JP")} 通貨が、最小注文数量 ${rule.minOpenOrderSize.toLocaleString("ja-JP")} 通貨を下回るため見送ります`,
      };
    }
    return { units };
  }
}
