// 記録
//   journal-<mode>.jsonl : 判断・注文・エラーなどの出来事（1行1件の JSON）
//   trades-<mode>.csv    : 決済した取引の一覧（Excel で開ける）

import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ClosedTrade } from "./broker/types.js";
import { formatJst } from "./util/time.js";

export class Journal {
  private readonly eventsFile: string;
  private readonly tradesFile: string;

  constructor(
    private readonly dir: string | null,
    mode: "paper" | "live",
  ) {
    this.eventsFile = dir ? join(dir, `journal-${mode}.jsonl`) : "";
    this.tradesFile = dir ? join(dir, `trades-${mode}.csv`) : "";
    if (dir) mkdirSync(dir, { recursive: true });
  }

  event(type: string, data: Record<string, unknown> = {}) {
    if (!this.dir) return;
    appendFileSync(this.eventsFile, `${JSON.stringify({ time: new Date().toISOString(), type, ...data })}\n`);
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
}
