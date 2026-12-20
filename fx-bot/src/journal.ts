// 記録
//   journal-<mode>.jsonl : 判断・注文・エラーなどの出来事（1行1件の JSON）
//   trades-<mode>.csv    : 決済した取引の一覧（Excel で開ける）
//
// ダッシュボードに出すため、判断と決済の履歴はメモリにも持つ（起動時に jsonl から読み直す）

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ClosedTrade } from "./broker/types.js";
import { formatJst } from "./util/time.js";

/** ダッシュボードに出す判断の記録 */
export interface DecisionRecord {
  time: number;
  /** "bar"（足の確定）/ "volatility"（急変動） */
  trigger?: string;
  action: string;
  confidence: number;
  stopLoss?: number;
  takeProfit?: number;
  reason: string;
  marketView?: string;
  error?: string;
  costUsd?: number;
  model?: string;
  bid?: number;
  ask?: number;
  /** 判断のあとに何をしたか（新規・見送り・決済など） */
  result?: string;
}

const MAX_DECISIONS = 200;
const MAX_TRADES = 5000;
/** 起動時に読み直す jsonl の大きさの上限（これより大きければ後ろの方だけ読む） */
const MAX_LOAD_BYTES = 32 * 1024 * 1024;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export class Journal {
  /** 判断の履歴（古い順・最大 200件） */
  readonly decisions: DecisionRecord[] = [];
  /** 決済した取引（古い順） */
  readonly trades: ClosedTrade[] = [];
  private readonly eventsFile: string;
  private readonly tradesFile: string;

  constructor(
    private readonly dir: string | null,
    mode: "paper" | "live",
    private readonly now: () => number = () => Date.now(),
  ) {
    this.eventsFile = dir ? join(dir, `journal-${mode}.jsonl`) : "";
    this.tradesFile = dir ? join(dir, `trades-${mode}.csv`) : "";
    if (dir) {
      mkdirSync(dir, { recursive: true });
      this.load();
    }
  }

  event(type: string, data: Record<string, unknown> = {}) {
    const time = this.now();
    this.remember(type, time, data);
    if (!this.dir) return;
    appendFileSync(this.eventsFile, `${JSON.stringify({ time: new Date(time).toISOString(), type, ...data })}\n`);
  }

  /** 直前の判断のあとに何をしたか（新規・見送りなど）を記録する */
  decisionResult(result: string) {
    this.event("result", { result });
  }

  trade(t: ClosedTrade) {
    if (!this.dir) return;
    if (!existsSync(this.tradesFile)) {
      // 先頭の BOM で、Excel でも文字化けしない
      appendFileSync(this.tradesFile, "\uFEFF決済時刻,通貨ペア,売買,数量,建値,決済値,損益(円),決済の理由,建てた時刻,ID\n");
    }
    const cells = [
      formatJst(t.closedAt, true),
      t.symbol,
      t.side === "BUY" ? "買い" : "売り",
      t.units,
      t.entryPrice,
      t.exitPrice,
      Math.round(t.pnlJpy),
      `"${t.exitReason.replaceAll('"', '""')}"`,
      formatJst(t.openedAt, true),
      t.id,
    ];
    appendFileSync(this.tradesFile, `${cells.join(",")}\n`);
  }

  private remember(type: string, time: number, data: Record<string, unknown>) {
    if (type === "decision") {
      const usage = (data.usage ?? {}) as Record<string, unknown>;
      this.decisions.push({
        time,
        trigger: str(data.trigger),
        action: str(data.action) ?? "HOLD",
        confidence: num(data.confidence) ?? 0,
        stopLoss: num(data.stopLoss),
        takeProfit: num(data.takeProfit),
        reason: str(data.reason) ?? "",
        marketView: str(data.marketView),
        error: str(data.error),
        costUsd: num(usage.costUsd),
        model: str(usage.model),
        bid: num(data.bid),
        ask: num(data.ask),
      });
      if (this.decisions.length > MAX_DECISIONS) this.decisions.splice(0, this.decisions.length - MAX_DECISIONS);
    } else if (type === "result") {
      const last = this.decisions[this.decisions.length - 1];
      if (last && last.result === undefined) last.result = str(data.result);
    } else if (type === "close") {
      const t = data as Partial<ClosedTrade>;
      if (typeof t.id !== "string" || num(t.pnlJpy) === undefined || num(t.closedAt) === undefined) return;
      this.trades.push({
        id: t.id,
        symbol: str(t.symbol) ?? "",
        side: t.side === "SELL" ? "SELL" : "BUY",
        units: num(t.units) ?? 0,
        entryPrice: num(t.entryPrice) ?? NaN,
        exitPrice: num(t.exitPrice) ?? NaN,
        openedAt: num(t.openedAt) ?? t.closedAt!,
        closedAt: t.closedAt!,
        pnlJpy: t.pnlJpy!,
        exitReason: str(t.exitReason) ?? "",
      });
      if (this.trades.length > MAX_TRADES) this.trades.splice(0, this.trades.length - MAX_TRADES);
    }
  }

  /** 前回までの記録を読み直す（壊れた行は飛ばす） */
  private load() {
    if (!existsSync(this.eventsFile)) return;
    let text: string;
    const size = statSync(this.eventsFile).size;
    if (size > MAX_LOAD_BYTES) {
      const buf = Buffer.alloc(MAX_LOAD_BYTES);
      const fd = openSync(this.eventsFile, "r");
      try {
        readSync(fd, buf, 0, MAX_LOAD_BYTES, size - MAX_LOAD_BYTES);
      } finally {
        closeSync(fd);
      }
      text = buf.toString("utf8");
      text = text.slice(text.indexOf("\n") + 1); // 途中から始まる1行目は捨てる
    } else {
      text = readFileSync(this.eventsFile, "utf8");
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const time = Date.parse(String(e.time));
      if (!Number.isFinite(time) || typeof e.type !== "string") continue;
      const { time: _t, type, ...data } = e;
      this.remember(type as string, time, data);
    }
  }
}
