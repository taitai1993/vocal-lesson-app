// 「記録」画面：練習の続き具合、点数の推移、音域の推移、苦手な音、履歴を表示する

import { streakDays, weakNotes } from "./analysis";
import { exportBackup, importBackup } from "./backup";
import { WeeklyReport } from "./weekly";
import { shortName } from "./patterns";
import { monthlyReport, shareReport } from "./report";
import { can, lockedMessage } from "./plans";
import { clearHistory, dayKey, loadHistory, type RangeRecord, type ScaleRecord } from "./history";
import { isNatural, labelJa } from "./notes";
import { $ } from "./util";

const SVG = "http://www.w3.org/2000/svg";
const ACCENT = "#818cf8"; // グラフの線と棒の色（暗い背景で見やすいことを確認済み）
const SURFACE = "#1e293b"; // カードの背景色（点のまわりのふち取りに使う）
const GRID = "rgba(255,255,255,0.08)";
const AXIS_TEXT = "#94a3b8";

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.append(e);
  return e;
}

function text(parent: Element, x: number, y: number, s: string, anchor = "start") {
  const t = el("text", { x, y, fill: AXIS_TEXT, "font-size": 11, "text-anchor": anchor, "dominant-baseline": "middle" }, parent);
  t.textContent = s;
  return t;
}

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};
const fmtDateTime = (iso: string) => {
  const d = new Date(iso);
  return `${fmtDate(iso)} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** グラフ上の吹き出し（値を太字で先に、説明を後に） */
class Tooltip {
  private box = document.createElement("div");
  private value = document.createElement("strong");
  private label = document.createElement("span");
  constructor(private host: HTMLElement) {
    this.box.className = "tip";
    this.box.hidden = true;
    this.box.append(this.value, this.label);
    host.append(this.box);
  }
  show(x: number, y: number, value: string, label: string) {
    this.value.textContent = value;
    this.label.textContent = label;
    this.box.hidden = false;
    const w = this.box.offsetWidth;
    const maxX = this.host.clientWidth - w - 4;
    this.box.style.left = `${Math.max(4, Math.min(maxX, x - w / 2))}px`;
    // 上に入りきらないときは、点の下に出して線を隠さないようにする
    const h = this.box.offsetHeight;
    this.box.style.top = `${y - h - 10 >= 0 ? y - h - 10 : y + 14}px`;
  }
  hide() {
    this.box.hidden = true;
  }
}

function emptyMessage(host: HTMLElement, msg: string) {
  const p = document.createElement("p");
  p.className = "empty";
  p.textContent = msg;
  host.replaceChildren(p);
}

/** 音階練習の点数の推移（折れ線） */
function drawScoreChart(host: HTMLElement, recs: ScaleRecord[]) {
  if (!recs.length) return emptyMessage(host, "音階練習をすると、ここに点数の推移が表示されます。");
  host.replaceChildren();
  const W = host.clientWidth || 340;
  const H = 180;
  const m = { l: 34, r: 14, t: 14, b: 24 };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img", "aria-label": "音階練習の点数の推移" }, host);
  const x = (i: number) => (recs.length === 1 ? (m.l + W - m.r) / 2 : m.l + (i / (recs.length - 1)) * (W - m.l - m.r));
  const y = (v: number) => m.t + (1 - v / 100) * (H - m.t - m.b);

  for (const v of [0, 50, 100]) {
    el("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: GRID, "stroke-width": 1 }, svg);
    text(svg, m.l - 8, y(v), String(v), "end");
  }
  text(svg, x(0), H - 8, fmtDate(recs[0].at), recs.length === 1 ? "middle" : "start");
  if (recs.length > 1) text(svg, x(recs.length - 1), H - 8, fmtDate(recs[recs.length - 1].at), "end");

  const d = recs.map((r, i) => `${i ? "L" : "M"}${x(i)},${y(r.score)}`).join(" ");
  el("path", { d, fill: "none", stroke: ACCENT, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);
  const dots = recs.map((r, i) =>
    el("circle", { cx: x(i), cy: y(r.score), r: 4, fill: ACCENT, stroke: SURFACE, "stroke-width": 2 }, svg),
  );

  // なぞる・タップすると、近い回の点数を表示（縦の補助線つき）
  const hair = el("line", { y1: m.t, y2: H - m.b, stroke: "rgba(255,255,255,0.35)", "stroke-width": 1, visibility: "hidden" }, svg);
  const tip = new Tooltip(host);
  const hit = el("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent" }, svg);
  const pick = (ev: PointerEvent) => {
    const px = ((ev.clientX - svg.getBoundingClientRect().left) / svg.getBoundingClientRect().width) * W;
    let best = 0;
    recs.forEach((_, i) => {
      if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    });
    const r = recs[best];
    hair.setAttribute("x1", String(x(best)));
    hair.setAttribute("x2", String(x(best)));
    hair.setAttribute("visibility", "visible");
    dots.forEach((c, i) => c.setAttribute("r", i === best ? "6" : "4"));
    const scale = svg.getBoundingClientRect().width / W;
    tip.show(x(best) * scale, y(r.score) * scale, `${r.score}点`, `${fmtDateTime(r.at)} ・ ${shortName(r.pattern)} ・ ${labelJa(r.root)}から`);
  };
  hit.addEventListener("pointermove", pick);
  hit.addEventListener("pointerdown", pick);
  hit.addEventListener("pointerleave", () => {
    hair.setAttribute("visibility", "hidden");
    dots.forEach((c) => c.setAttribute("r", "4"));
    tip.hide();
  });
}

/** 日ごとの音域（一番低い音〜一番高い音の縦棒） */
function drawRangeChart(host: HTMLElement, recs: RangeRecord[]) {
  const byDay = new Map<string, { day: string; at: string; low: number; high: number }>();
  for (const r of recs) {
    const k = dayKey(r.at);
    const cur = byDay.get(k);
    if (!cur) byDay.set(k, { day: k, at: r.at, low: r.low, high: r.high });
    else {
      cur.low = Math.min(cur.low, r.low);
      cur.high = Math.max(cur.high, r.high);
    }
  }
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-14);
  if (!days.length) return emptyMessage(host, "ピッチメーターで声を出すと、ここに日ごとの音域が表示されます。");

  host.replaceChildren();
  const W = host.clientWidth || 340;
  const H = 220;
  const m = { l: 40, r: 10, t: 10, b: 24 };
  let lo = Math.min(...days.map((d) => d.low)) - 1;
  let hi = Math.max(...days.map((d) => d.high)) + 1;
  if (hi - lo < 12) {
    const mid = (hi + lo) / 2;
    lo = Math.floor(mid - 6);
    hi = Math.ceil(mid + 6);
  }
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img", "aria-label": "日ごとの音域" }, host);
  const y = (midi: number) => m.t + ((hi - midi) / (hi - lo)) * (H - m.t - m.b);
  const slot = (W - m.l - m.r) / days.length;
  const cx = (i: number) => m.l + slot * (i + 0.5);

  // 縦軸：ドとソ（音域が狭いときは白鍵すべて）に目盛り
  const dense = hi - lo <= 16;
  for (let n = Math.ceil(lo); n <= Math.floor(hi); n++) {
    const pc = ((n % 12) + 12) % 12;
    if (!(dense ? isNatural(n) : pc === 0 || pc === 7)) continue;
    el("line", { x1: m.l, x2: W - m.r, y1: y(n), y2: y(n), stroke: pc === 0 ? "rgba(255,255,255,0.16)" : GRID, "stroke-width": 1 }, svg);
    text(svg, m.l - 6, y(n), labelJa(n), "end");
  }

  const tip = new Tooltip(host);
  const barW = Math.min(22, slot * 0.6);
  days.forEach((d, i) => {
    const top = y(d.high + 0.5);
    const bottom = y(d.low - 0.5);
    const bar = el("rect", { x: cx(i) - barW / 2, y: top, width: barW, height: bottom - top, rx: 4, fill: ACCENT }, svg);
    if (days.length <= 7 || i === 0 || i === days.length - 1) text(svg, cx(i), H - 8, fmtDate(d.at), "middle");
    // タップしやすいよう、棒の周り（列全体）を当たり判定にする
    const hit = el("rect", { x: cx(i) - slot / 2, y: m.t, width: slot, height: H - m.t - m.b, fill: "transparent" }, svg);
    const show = () => {
      bar.setAttribute("fill", "#a5b4fc");
      const scale = svg.getBoundingClientRect().width / W;
      tip.show(cx(i) * scale, top * scale, `${labelJa(d.low)} 〜 ${labelJa(d.high)}`, `${fmtDate(d.at)} ・ 幅 ${d.high - d.low} 半音`);
    };
    hit.addEventListener("pointerenter", show);
    hit.addEventListener("pointerdown", show);
    hit.addEventListener("pointerleave", () => {
      bar.setAttribute("fill", ACCENT);
      tip.hide();
    });
  });
}

export class RecordsView {
  private weekly = new WeeklyReport();

  constructor() {
    const msg = $("backup-msg");
    const fileInput = $<HTMLInputElement>("backup-file");
    $("backup-export").addEventListener("click", async () => {
      const r = await exportBackup();
      msg.textContent = r === "cancelled" ? "" : "✅ 書き出しました。ファイルを大切に保管してください。";
    });
    $("report-share").addEventListener("click", async () => {
      const out = $("report-msg");
      const report = monthlyReport(loadHistory());
      if (!report.sessions) {
        out.textContent = "この30日間の練習記録がまだありません。";
        return;
      }
      const r = await shareReport(report);
      out.textContent = { shared: "✅ 送りました。", downloaded: "✅ 画像を保存しました。", cancelled: "", failed: "画像を作れませんでした。もう一度お試しください。" }[r];
    });
    $("backup-import").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const r = await importBackup(file);
        msg.textContent =
          (r.added ? `✅ ${r.added}件の記録を読み込みました。` : "新しく足す記録はありませんでした（すでに入っています）。") +
          (r.tickets === "moved" ? "AI講評の残り回数とチケットも引き継ぎました。" : "") +
          (r.tickets === "kept" ? "このスマホに追加チケットが残っているため、チケットは今のものをそのまま使います。" : "");
        this.render();
      } catch (e) {
        msg.textContent = (e as Error).message;
      }
    });
    $("clear-history").addEventListener("click", () => {
      if (confirm("練習記録をすべて消します。元に戻せません。よろしいですか？")) {
        clearHistory();
        this.render();
      }
    });
    let timer = 0;
    window.addEventListener("resize", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!$("view-records").hidden) this.render();
      }, 150);
    });
  }

  render() {
    this.weekly.render();
    // 無料プランは直近7日分だけ表示する（ベータ版では全期間）
    const cutoff = can("historyUnlimited") ? 0 : Date.now() - 7 * 24 * 3600 * 1000;
    const all = loadHistory().filter((r) => new Date(r.at).getTime() >= cutoff);
    const scale = all.filter((r): r is ScaleRecord => r.type === "scale");
    const ranges = all.filter((r): r is RangeRecord => r.type === "range");

    // 数字のまとめ
    const days = new Set(all.map((r) => dayKey(r.at)));
    const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
    $("stat-streak").textContent = String(streakDays(days));
    $("stat-week").textContent = String(all.filter((r) => new Date(r.at).getTime() >= weekAgo).length);
    $("stat-best").textContent = scale.length ? String(Math.max(...scale.map((r) => r.score))) : "–";

    drawScoreChart($("chart-score"), scale.slice(-30));
    drawRangeChart($("chart-range"), ranges);

    // 苦手な音
    const weak = weakNotes(scale);
    const weakEl = $("weak-notes");
    if (!can("weakNotes")) {
      emptyMessage(weakEl, lockedMessage("weakNotes"));
    } else if (!scale.length) {
      emptyMessage(weakEl, "音階練習をすると、ずれやすい音がここに表示されます。");
    } else if (!weak.length) {
      emptyMessage(weakEl, "目立ってずれやすい音はありません。いい調子です！");
    } else {
      weakEl.replaceChildren(
        ...weak.map((w) => {
          const li = document.createElement("div");
          li.className = "weak";
          const name = document.createElement("strong");
          name.textContent = labelJa(w.midi);
          const desc = document.createElement("span");
          const dir = w.avg > 5 ? "高め" : w.avg < -5 ? "低め" : "上下にぶれやすい";
          desc.textContent = `平均 ${Math.round(w.avgAbs)}セントのずれ（${dir}）`;
          li.append(name, desc);
          return li;
        }),
      );
    }

    // 最近の練習（表）
    const list = $("history-list");
    const recent = [...all].reverse().slice(0, 20);
    if (!recent.length) {
      emptyMessage(list, "まだ記録がありません。");
    } else {
      list.replaceChildren(
        ...recent.map((r) => {
          const row = document.createElement("div");
          row.className = "h-row";
          const when = document.createElement("span");
          when.className = "h-when";
          when.textContent = fmtDateTime(r.at);
          const what = document.createElement("span");
          what.className = "h-what";
          const val = document.createElement("strong");
          if (r.type === "scale") {
            what.textContent = `${shortName(r.pattern)}（${labelJa(r.root)}〜）`;
            val.textContent = `${r.score}点`;
          } else if (r.type === "longtone") {
            what.textContent = `ロングトーン（${labelJa(r.target)}・${r.seconds}秒）`;
            val.textContent = `${r.score}点`;
          } else {
            what.textContent = "音域";
            val.textContent = `${labelJa(r.low)}〜${labelJa(r.high)}`;
          }
          row.append(when, what, val);
          return row;
        }),
      );
    }
  }
}
