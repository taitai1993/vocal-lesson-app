// 「週間AIレポート」：この7日間の練習のまとめを Claude に渡して、1週間の講評と来週のメニューをもらう

import { aiEnabled, fetchQuota, postCoach, renderAdvice, type Advice, type CoachRequestError } from "./ai";
import { weeklySummary } from "./analysis";
import { loadHistory } from "./history";
import { can, lockedMessage } from "./plans";
import { jpDate, periodName, renderShop, ticketText, type Quota } from "./quota";
import { $ } from "./util";

const KEY = "weekly-report";
const LABELS = { good: "👍 この1週間で伸びたこと", improve: "🎯 来週の課題", menu: "📅 来週の練習メニュー" };

interface Saved {
  at: string;
  advice: Advice;
}

export class WeeklyReport {
  private box = $("weekly");
  private btn = $<HTMLButtonElement>("weekly-btn");
  private out = $("weekly-out");
  private note = $("weekly-note");
  private busy = false;
  private useTicket = false;

  constructor() {
    this.btn.addEventListener("click", () => void this.request());
    renderShop($("quota-shop"));
  }

  private load(): Saved | null {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    } catch {
      return null;
    }
  }

  /** 記録の画面を開いたときに呼ぶ */
  render() {
    this.box.hidden = $("quota").hidden = !aiEnabled();
    if (this.box.hidden || this.busy) return;
    this.draw(null);
    void fetchQuota().then((q) => {
      this.drawQuota(q);
      if (q && !this.busy) this.draw(q);
    });
  }

  private draw(q: Quota | null) {
    const saved = this.load();
    if (saved) {
      renderAdvice(this.out, saved.advice, LABELS);
      const d = new Date(saved.at);
      this.note.textContent = `${d.getMonth() + 1}/${d.getDate()} に作ったレポートです。※ AIによる講評です。参考としてお使いください。`;
    } else {
      this.out.hidden = true;
      this.note.textContent = "この7日間の練習をまとめて、AIコーチが1週間の講評と来週の練習メニューを作ります。";
    }
    this.useTicket = false;
    this.btn.disabled = false;
    this.btn.textContent = "🤖 週間レポートを作る";
    const practiced = weeklySummary(loadHistory()).days.some((d) => d.scaleCount || d.longToneCount);
    if (!can("weeklyReport")) {
      this.btn.disabled = true;
      this.note.textContent = lockedMessage("weeklyReport");
    } else if (!practiced) {
      this.btn.disabled = true;
      this.note.textContent = "この7日間の練習記録がまだありません。音階練習かロングトーンをすると作れるようになります。";
    } else if (q?.weeklyNextAt) {
      const next = jpDate(q.weeklyNextAt);
      if (q.tickets > 0) {
        this.useTicket = true;
        this.btn.textContent = "🎟 追加チケットを1回使って作る";
        this.note.textContent += `（${next} からはチケットなしで作れます）`;
      } else {
        this.btn.disabled = true;
        this.btn.textContent = `次のレポートは ${next} から作れます`;
      }
    }
  }

  private drawQuota(q: Quota | null | undefined) {
    $("quota-note").textContent = q ? "プランの分を使い切ると、追加チケットを使えます。" : "残り回数を確認できませんでした。電波の良い所で開き直してください。";
    if (!q) return;
    $("quota-plan-label").textContent = `${periodName(q)}の分`;
    $("quota-plan").textContent = `${q.plan.left}回（${q.plan.limit}回中）`;
    $("quota-tickets").textContent = ticketText(q);
    $("quota-number").textContent = q.number;
  }

  private async request() {
    this.busy = true;
    this.btn.disabled = true;
    this.btn.textContent = "AIコーチが1週間をふり返っています…（10〜30秒ほど）";
    try {
      const { advice, quota } = await postCoach("/api/weekly", weeklySummary(loadHistory()), this.useTicket);
      localStorage.setItem(KEY, JSON.stringify({ at: new Date().toISOString(), advice } satisfies Saved));
      this.draw(quota ?? null);
      this.drawQuota(quota);
    } catch (e) {
      const quota = (e as CoachRequestError).quota;
      this.draw(quota ?? null);
      if (quota) this.drawQuota(quota);
      else this.note.textContent = (e as Error).message;
    } finally {
      this.busy = false;
    }
  }
}
