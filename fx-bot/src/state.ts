// Bot の状態（持っているポジション・1日の成績など）をファイルに保存する
//   再起動しても続きから動けるように、変わるたびに保存する

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BotPosition, PendingEntry } from "./broker/types.js";
import { freshRiskState, type RiskState } from "./risk.js";
import type { DecisionMemo } from "./strategy/types.js";

export interface BotState {
  version: 1;
  mode: "paper" | "live";
  symbol: string;
  positions: BotPosition[];
  /** 本番: 結果を確かめきれていない新規注文 */
  pendingEntries: PendingEntry[];
  risk: RiskState;
  paper: { balanceJpy: number; nextId: number };
  recentDecisions: DecisionMemo[];
  /** 判断済みの足（始まりの時刻）。同じ足で二度判断しないため */
  lastEvaluatedBar: number;
  /** 前回判断したときの時刻と価格（急変動の検知に使う） */
  lastEval?: { time: number; mid: number };
}

export function freshState(mode: "paper" | "live", symbol: string, now: number, initialBalanceJpy: number): BotState {
  return {
    version: 1,
    mode,
    symbol,
    positions: [],
    pendingEntries: [],
    risk: freshRiskState(now),
    paper: { balanceJpy: initialBalanceJpy, nextId: 1 },
    recentDecisions: [],
    lastEvaluatedBar: 0,
  };
}

export class StateStore {
  state: BotState;

  constructor(
    private readonly file: string | null,
    initial: BotState,
  ) {
    this.state = initial;
    if (file && existsSync(file)) {
      const loaded = JSON.parse(readFileSync(file, "utf8")) as BotState;
      if (loaded.symbol !== initial.symbol || loaded.mode !== initial.mode) {
        throw new Error(
          `状態ファイル ${file} は ${loaded.mode} / ${loaded.symbol} のものです。通貨ペアを変えるときは、ポジションを決済してからこのファイルを別の名前に変えてください`,
        );
      }
      this.state = { ...initial, ...loaded, risk: { ...initial.risk, ...loaded.risk }, paper: { ...initial.paper, ...loaded.paper } };
    }
  }

  /** 途中で止まっても壊れないよう、一時ファイルに書いてから置き換える */
  save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
  }
}
