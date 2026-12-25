// AIコーチ（Claude）の講評を、自分たちのサーバー経由で受け取って表示する
// APIキーはサーバー側だけにあり、アプリには入っていない

import { accountKey } from "./account";
import { dayKey, loadHistory, type RangeRecord, type ScaleRecord } from "./history";
import { periodName, rememberQuota, renderShop, ticketText, type Quota } from "./quota";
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
  practice_menu: { title: string; how: string; benefit?: string }[]; // benefit は、前に保存した週間レポートにはない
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

export class CoachRequestError extends Error {
  constructor(
    message: string,
    readonly quota?: Quota,
  ) {
    super(message);
  }
}

async function call(path: string, init: RequestInit = {}): Promise<{ advice?: Advice; quota?: Quota }> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${accountKey()}` } });
  } catch {
    throw new CoachRequestError("サーバーにつながりませんでした。電波の良い所でもう一度お試しください。");
  }
  const data = (await res.json().catch(() => ({}))) as { advice?: Advice; quota?: Quota; error?: string };
  if (data.quota) rememberQuota(data.quota);
  if (!res.ok) throw new CoachRequestError(data.error ?? `エラーが起きました（${res.status}）`, data.quota);
  return data;
}

/** AIの講評を受け取る。useTicket は、本人が「チケットを使う」ボタンを押したときだけ true にする */
export async function postCoach(path: "/api/advice" | "/api/weekly", body: unknown, useTicket: boolean): Promise<{ advice: Advice; quota?: Quota }> {
  const data = await call(`${path}${useTicket ? "?ticket=1" : ""}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!data.advice) throw new CoachRequestError("AIの返答を読み取れませんでした。もう一度お試しください。");
  return { advice: data.advice, quota: data.quota };
}

/** 残り回数を聞く。つながらなければ null */
export async function fetchQuota(): Promise<Quota | null> {
  return (await call("/api/quota").catch(() => null))?.quota ?? null;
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
      if (p.benefit) li.append(para(`🎯 ${p.benefit}`, "ai-benefit"));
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
  private shop = $("ai-shop");
  private current: PracticeResult | null = null;
  private useTicket = false;
  private busy = false;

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
    this.showQuota(null);
    if (!API_URL) return;
    void fetchQuota().then((q) => {
      if (this.current === result && !this.busy) this.showQuota(q);
    });
  }

  /** 残り回数に合わせて、ボタンと案内を変える */
  private showQuota(q: Quota | null | undefined) {
    this.useTicket = false;
    this.shop.hidden = true;
    this.btn.disabled = false;
    this.btn.textContent = "🤖 AIコーチに講評してもらう";
    if (!q) {
      this.note.textContent = ""; // 残り回数が分からなくても押せる（最後はサーバーが判定する）
    } else if (q.plan.left > 0) {
      this.note.textContent = `${periodName(q)}はあと${q.plan.left}回使えます`;
    } else if (q.tickets > 0) {
      this.useTicket = true;
      this.btn.textContent = "🎟 追加チケットを1回使って講評してもらう";
      this.note.textContent = `${periodName(q)}の${q.plan.limit}回は使い切りました。追加チケットの残り：${ticketText(q)}`;
    } else {
      this.btn.disabled = true;
      this.note.textContent = `${periodName(q)}の${q.plan.limit}回を使い切りました。${q.plan.per === "day" ? "明日" : "来月"}また使えます。`;
      renderShop(this.shop);
      this.shop.hidden = false;
    }
  }

  private async request() {
    if (!this.current) return;
    const r = this.current;
    this.busy = true;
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
      const { advice, quota } = await postCoach("/api/advice", {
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
      }, this.useTicket);
      this.busy = false;
      if (this.current !== r) return this.showQuota(quota); // 待っている間に次の結果が出ていたら、前の講評は出さない
      renderAdvice(this.out, advice);
      this.note.textContent = `※ AIによる講評です。参考としてお使いください。${quota ? `（残り：${periodName(quota)}${quota.plan.left}回・追加チケット${quota.tickets}回）` : ""}`;
      this.btn.hidden = true;
    } catch (e) {
      this.busy = false;
      if (this.current !== r) return;
      const quota = (e as CoachRequestError).quota;
      if (quota) return this.showQuota(quota); // 回数がなかったときは、残り回数の案内に切り替える
      this.note.textContent = (e as Error).message;
      this.btn.disabled = false;
      this.btn.textContent = "🤖 もう一度ためす";
    }
  }
}
