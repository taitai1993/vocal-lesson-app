// 「今日」画面：今日の練習メニューと連続日数、声のプロフィールを表示する

import { streakDays } from "./analysis";
import { BENEFITS, taskBenefit } from "./benefits";
import { dayKey, loadHistory } from "./history";
import { labelJa } from "./notes";
import { can } from "./plans";
import { loadProfile } from "./profile";
import { buildMenu, focusTask, tomorrowMenu, type Task } from "./today";
import { $ } from "./util";

export class TodayView {
  /** メニューの練習が押されたときに呼ばれる */
  onOpen: (task: Task) => void = () => {};

  menu(): Task[] {
    return buildMenu(loadHistory(), loadProfile(), can);
  }

  /** 今日のメニューを終えた人に、このあと何をすればよいかを案内する */
  private renderAfter(tasks: Task[], finished: boolean) {
    $("after").hidden = !finished;
    if (!finished) return;
    const all = loadHistory();
    const focus = focusTask(tasks, all);
    const b = focus ? taskBenefit(focus) : BENEFITS.range;
    $("after-gain").textContent = focus ? `今日の練習の中で、これから一番伸ばせるのは「${b.gain}」です。` : "";
    $("after-song").textContent = b.trySong;
    $("after-tomorrow").textContent = tomorrowMenu(all, loadProfile(), can)
      .map((t) => t.title)
      .join("・");
  }

  render() {
    const tasks = this.menu();
    const done = tasks.filter((t) => t.done).length;
    $("today-count").textContent = `${done}/${tasks.length}`;
    $("today-fill").style.width = `${(done / tasks.length) * 100}%`;
    $("today-msg").textContent = done === tasks.length ? "🎉 今日のメニューをすべて終えました！おつかれさまでした。" : "";

    this.renderAfter(tasks, done === tasks.length);

    const next = tasks.find((t) => !t.done);
    $("today-tasks").replaceChildren(
      ...tasks.map((t, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `task${t.done ? " done" : ""}${t === next ? " next" : ""}`;
        const mark = document.createElement("span");
        mark.className = "task-mark";
        mark.textContent = t.done ? "✓" : String(i + 1);
        const text = document.createElement("span");
        const name = document.createElement("strong");
        name.textContent = t.title;
        const detail = document.createElement("small");
        detail.textContent = t.detail;
        const gain = document.createElement("small");
        gain.className = "task-gain";
        gain.textContent = `🎯 ${taskBenefit(t).gain}`;
        text.append(name, gain, detail);
        const go = document.createElement("span");
        go.className = "task-go";
        go.textContent = t.done ? "もう一度" : "はじめる";
        b.append(mark, text, go);
        b.addEventListener("click", () => this.onOpen(t));
        return b;
      }),
    );

    const days = new Set(loadHistory().map((r) => dayKey(r.at)));
    const streak = streakDays(days);
    $("today-streak").textContent = String(streak);
    $("today-streak-msg").textContent = days.has(dayKey(new Date().toISOString()))
      ? "今日も練習できました。明日も少しだけ続けましょう。"
      : streak
        ? "今日ひとつ練習すると、記録がのびます。"
        : "1日5分でも大丈夫です。まずひとつやってみましょう。";

    const p = loadProfile();
    $("today-voice").textContent = p ? `${labelJa(p.low)} 〜 ${labelJa(p.high)}　${p.type}` : "まだ測っていません";
  }
}
