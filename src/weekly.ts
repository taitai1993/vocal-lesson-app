// 「週間AIレポート」：この7日間の練習のまとめを Claude に渡して、1週間の講評と来週のメニューをもらう

import { aiEnabled, postCoach, renderAdvice, type Advice } from "./ai";
import { nextWeeklyDate } from "./aiusage";
import { weeklySummary } from "./analysis";
import { loadHistory } from "./history";
import { can, lockedMessage } from "./plans";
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

  constructor() {
    this.btn.addEventListener("click", () => void this.request());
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
    this.box.hidden = !aiEnabled();
    if (this.box.hidden || this.busy) return;
    const saved = this.load();
    if (saved) {
      renderAdvice(this.out, saved.advice, LABELS);
      const d = new Date(saved.at);
      this.note.textContent = `${d.getMonth() + 1}/${d.getDate()} に作ったレポートです。※ AIによる講評です。参考としてお使いください。`;
    } else {
      this.out.hidden = true;
      this.note.textContent = "この7日間の練習をまとめて、AIコーチが1週間の講評と来週の練習メニューを作ります。";
    }
    const week = weeklySummary(loadHistory());
    const practiced = week.days.some((d) => d.scaleCount || d.longToneCount);
    if (!can("weeklyReport")) {
      this.btn.disabled = true;
      this.note.textContent = lockedMessage("weeklyReport");
    } else if (!practiced) {
      this.btn.disabled = true;
      this.note.textContent = "この7日間の練習記録がまだありません。音階練習かロングトーンをすると作れるようになります。";
    } else {
      this.btn.disabled = false;
    }
    this.btn.textContent = "🤖 週間レポートを作る";
    const next = nextWeeklyDate(saved?.at ?? null);
    if (next && can("weeklyReport")) {
      this.btn.disabled = true;
      this.btn.textContent = `次のレポートは ${next.getMonth() + 1}/${next.getDate()} から作れます`;
    }
  }

  private async request() {
    this.busy = true;
    this.btn.disabled = true;
    this.btn.textContent = "AIコーチが1週間をふり返っています…（10〜30秒ほど）";
    try {
      const advice = await postCoach("/api/weekly", weeklySummary(loadHistory()));
      localStorage.setItem(KEY, JSON.stringify({ at: new Date().toISOString(), advice } satisfies Saved));
      this.busy = false;
      this.render();
    } catch (e) {
      this.busy = false;
      this.render();
      this.note.textContent = (e as Error).message;
    }
  }
}
