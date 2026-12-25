// AIコーチ（Claude）の講評を、自分たちのサーバー経由で受け取って表示する
// APIキーはサーバー側だけにあり、アプリには入っていない

import { aiQuota, countAiUse } from "./aiusage";
import { dayKey, loadHistory, type RangeRecord, type ScaleRecord } from "./history";
import type { NoteResult } from "./score";
import { $ } from "./util";

// サーバーのURL（ビルド時に .env.production の VITE_COACH_API_URL から入る）
const API_URL = (import.meta.env.VITE_COACH_API_URL as string | undefined)?.replace(/\/$/, "") ?? "";

/** AIのサーバーが用意されているか（未設定ならAIのボタンは出さない） */
export function aiEnabled(): boolean {
  return !!API_URL;
}

export interface Advice {
  summary: string;
  good_points: string[];
  improvements: string[];
  practice_menu: { title: string; how: string }[];
  encouragement: string;
}

export interface PracticeResult {
  patternId: string;
  root: number;
  score: number;
  results: NoteResult[];
}

function section(title: string, items: HTMLElement[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "ai-sec";
  const h = document.createElement("h3");
  h.textContent = title;
  box.append(h, ...items);
  return box;
}

function para(text: string, cls?: string): HTMLElement {
  const p = document.createElement("p");
  if (cls) p.className = cls;
  p.textContent = text;
  return p;
}

function list(items: string[]): HTMLElement {
  const ul = document.createElement("ul");
  for (const t of items) {
    const li = document.createElement("li");
    li.textContent = t;
    ul.append(li);
  }
  return ul;
}

/** 自分たちのサーバーを呼んで、AIの講評を受け取る */
export async function postCoach(path: "/api/advice" | "/api/weekly", body: unknown): Promise<Advice> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("サーバーにつながりませんでした。電波の良い所でもう一度お試しください。");
  }
  const data = (await res.json().catch(() => ({}))) as { advice?: Advice; error?: string };
  if (!res.ok || !data.advice) throw new Error(data.error ?? `エラーが起きました（${res.status}）`);
  return data.advice;
}

/** 講評を画面に描く（文字は textContent で入れるので、HTMLとして解釈されない） */
export function renderAdvice(out: HTMLElement, a: Advice, labels = { good: "👍 できていること", improve: "🎯 直すとよいところ", menu: "📝 今日の練習メニュー" }) {
  const blocks: HTMLElement[] = [para(a.summary, "ai-summary")];
  if (a.good_points.length) blocks.push(section(labels.good, [list(a.good_points)]));
  if (a.improvements.length) blocks.push(section(labels.improve, [list(a.improvements)]));
  if (a.practice_menu.length) {
    const ol = document.createElement("ol");
    for (const p of a.practice_menu) {
      const li = document.createElement("li");
      const t = document.createElement("strong");
      t.textContent = p.title;
      li.append(t, para(p.how));
      ol.append(li);
    }
    blocks.push(section(labels.menu, [ol]));
  }
  blocks.push(para(a.encouragement, "ai-cheer"));
  out.replaceChildren(...blocks);
  out.hidden = false;
}

export class AiCoach {
  private box = $("ai");
  private btn = $<HTMLButtonElement>("ai-btn");
  private out = $("ai-out");
  private note = $("ai-note");
  private current: PracticeResult | null = null;

  constructor() {
    this.btn.addEventListener("click", () => void this.request());
  }

  /** 結果画面を出すときに呼ぶ */
  reset(result: PracticeResult) {
    this.current = result;
    this.box.hidden = !API_URL; // サーバーを用意するまではボタンを出さない
    this.out.hidden = true;
    this.out.replaceChildren();
    this.btn.hidden = false;
    this.btn.textContent = "🤖 AIコーチに講評してもらう";
    this.showQuota();
  }

  /** 残り回数を表示し、使い切っていたらボタンを押せなくする */
  private showQuota() {
    const q = aiQuota();
    this.btn.disabled = q.left === 0;
    this.note.textContent =
      q.left > 0
        ? `${q.unit}はあと${q.left}回使えます`
        : `${q.unit}の${q.limit}回を使い切りました。${q.unit === "今日" ? "明日" : "来月"}また使えます。`;
  }

  private async request() {
    if (!this.current) return;
    const r = this.current;
    const history = loadHistory();
    const recentScores = history
      .filter((h): h is ScaleRecord => h.type === "scale")
      .slice(-10)
      .map((h) => h.score);
    // 直近の日の音域（あれば）
    const ranges = history.filter((h): h is RangeRecord => h.type === "range");
    let range: { low: number; high: number } | null = null;
    if (ranges.length) {
      const lastDay = dayKey(ranges[ranges.length - 1].at);
      const sameDay = ranges.filter((x) => dayKey(x.at) === lastDay);
      range = { low: Math.min(...sameDay.map((x) => x.low)), high: Math.max(...sameDay.map((x) => x.high)) };
    }

    this.btn.disabled = true;
    this.btn.textContent = "AIコーチが考えています…（10〜30秒ほど）";
    this.note.textContent = "";
    try {
      const advice = await postCoach("/api/advice", {
        patternId: r.patternId,
        root: r.root,
        score: r.score,
        notes: r.results.map((n) => ({
          target: n.target,
          cents: n.cents === null ? null : Math.round(n.cents),
          score: n.score,
        })),
        recentScores,
        range,
      });
      countAiUse();
      if (this.current !== r) return this.showQuota(); // 待っている間に次の結果が出ていたら、前の講評は出さない
      renderAdvice(this.out, advice);
      this.note.textContent = `※ AIによる講評です。参考としてお使いください。（${aiQuota().unit}の残り${aiQuota().left}回）`;
      this.btn.hidden = true;
    } catch (e) {
      if (this.current !== r) return;
      this.note.textContent = (e as Error).message;
      this.btn.disabled = false;
      this.btn.textContent = "🤖 もう一度ためす";
    }
  }
}
