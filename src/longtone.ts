// 「ロングトーン」画面：お手本の音を聴いて、同じ高さで決めた秒数まっすぐ伸ばす

import type { PitchListener } from "./audio";
import { accuracyColor } from "./graph";
import { growth } from "./analysis";
import { BENEFITS, renderGained, renderWhy } from "./benefits";
import { addRecord, loadHistory } from "./history";
import { freqToMidi, labelJa } from "./notes";
import { can, lockedMessage } from "./plans";
import { loadProfile } from "./profile";
import { longToneAdvice, scoreLongTone, type LongToneResult } from "./score";
import { shareCard } from "./share";
import { playNote } from "./synth";
import { $, keepScreenOn, median, micErrorMessage } from "./util";

const NOTE_MIN = 40; // ミ2
const NOTE_MAX = 79; // ソ5
const LEAD_IN = 0.6;
const TONE_LEN = 1.5; // お手本の長さ
const SING_START = 1.8; // お手本が鳴り始めてから歌い始めるまで
const ATTACK_SKIP = 0.4; // 歌い出しは採点しない
const RANGE_CENTS = 100; // グラフの縦軸（±セント）
const STORE_KEY = "longtone-settings";

export class LongToneMode {
  private noteSel = $<HTMLSelectElement>("lt-note");
  private secSel = $<HTMLSelectElement>("lt-seconds");
  private settingsEl = $("lt-settings");
  private stageEl = $("lt-stage");
  private phaseEl = $("lt-phase");
  private targetEl = $("lt-target");
  private youEl = $("lt-you");
  private judgeEl = $("lt-judge");
  private remainEl = $("lt-remain");
  private canvas = $<HTMLCanvasElement>("lt-graph");
  private resultEl = $("lt-result");
  private errorEl = $("lt-error");
  private toggleBtn = $<HTMLButtonElement>("lt-toggle");
  private statusEl = $("status");

  private running = false;
  private rafId = 0;
  private t0 = 0;
  private target = 57;
  private seconds = 10;
  private samples: { t: number; cents: number | null }[] = [];
  private recent: number[] = [];
  private last: LongToneResult | null = null;

  constructor(private listener: PitchListener) {
    for (let m = NOTE_MIN; m <= NOTE_MAX; m++) this.noteSel.add(new Option(labelJa(m), String(m)));
    renderWhy($("lt-why"), BENEFITS.longtone);
    for (const s of [5, 10, 15, 20]) this.secSel.add(new Option(`${s}秒`, String(s)));
    this.loadSettings();
    const save = () =>
      localStorage.setItem(STORE_KEY, JSON.stringify({ note: Number(this.noteSel.value), seconds: Number(this.secSel.value) }));
    this.noteSel.addEventListener("change", save);
    this.secSel.addEventListener("change", save);
    this.toggleBtn.addEventListener("click", () => {
      if (this.running) void this.stop();
      else void this.start();
    });
    $("lt-share").addEventListener("click", () => {
      const r = this.last;
      if (!r) return;
      void shareCard({
        label: "ロングトーン",
        main: String(r.score),
        unit: "点",
        sub: [`${labelJa(this.target)} を ${this.seconds}秒`, `正確さ${r.accuracy} ・ 安定度${r.stability} ・ 持続${r.sustain}`],
      });
    });
    new ResizeObserver(() => this.draw(0)).observe(this.canvas);
  }

  /** 画面を開くたびに、音域チェックのおすすめを反映し直す */
  loadSettings() {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as { note?: number; seconds?: number };
    const profile = loadProfile();
    const note = saved.note ?? profile?.longToneNote ?? 57;
    this.noteSel.value = String(Math.min(NOTE_MAX, Math.max(NOTE_MIN, note)));
    this.secSel.value = String(saved.seconds ?? 10);
    const locked = !can("longTone");
    this.toggleBtn.disabled = locked;
    this.showError(locked ? lockedMessage("longTone") : null);
  }

  /** 音域チェックの結果をこの画面のおすすめにする */
  applyRecommended(note: number) {
    localStorage.setItem(STORE_KEY, JSON.stringify({ note, seconds: Number(this.secSel.value) || 10 }));
    this.loadSettings();
  }

  private showError(msg: string | null) {
    this.errorEl.hidden = !msg;
    this.errorEl.textContent = msg ?? "";
  }

  private resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    if (this.canvas.width !== Math.round(r.width * dpr)) {
      this.canvas.width = Math.round(r.width * dpr);
      this.canvas.height = Math.round(r.height * dpr);
    }
    const ctx = this.canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }

  /** 縦軸＝お手本からのずれ、横軸＝時間のグラフ */
  private draw(elapsed: number) {
    const { ctx, w, h } = this.resizeCanvas();
    if (!w) return;
    ctx.clearRect(0, 0, w, h);
    const y = (c: number) => h / 2 - (Math.max(-RANGE_CENTS, Math.min(RANGE_CENTS, c)) / RANGE_CENTS) * (h / 2 - 6);
    const x = (t: number) => (t / this.seconds) * w;

    // ±10セント（ぴったりの範囲）と、中心線
    ctx.fillStyle = "rgba(52, 211, 153, 0.12)";
    ctx.fillRect(0, y(10), w, y(-10) - y(10));
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y(0));
    ctx.lineTo(w, y(0));
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.font = "11px system-ui, sans-serif";
    ctx.fillText("高い", 6, 14);
    ctx.fillText("低い", 6, h - 6);

    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    let prev: { t: number; cents: number } | null = null;
    for (const s of this.samples) {
      if (s.cents === null) {
        prev = null;
        continue;
      }
      ctx.strokeStyle = accuracyColor(s.cents);
      ctx.beginPath();
      if (prev && s.t - prev.t < 0.15) ctx.moveTo(x(prev.t), y(prev.cents));
      else ctx.moveTo(x(s.t) - 0.5, y(s.cents));
      ctx.lineTo(x(s.t), y(s.cents));
      ctx.stroke();
      prev = { t: s.t, cents: s.cents };
    }
    if (elapsed > 0) {
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.beginPath();
      ctx.moveTo(x(elapsed), 0);
      ctx.lineTo(x(elapsed), h);
      ctx.stroke();
    }
  }

  private loop = () => {
    const ac = this.listener.audioContext;
    if (!ac) return;
    const { freq } = this.listener.read();
    let cents: number | null = null;
    if (freq !== null) {
      this.recent.push(freqToMidi(freq));
      if (this.recent.length > 5) this.recent.shift();
      let d = median(this.recent) - this.target;
      d -= 12 * Math.round(d / 12); // オクターブ違いは同じ音として扱う
      cents = d * 100;
    } else {
      this.recent = [];
    }

    const t = ac.currentTime - this.t0;
    if (t < SING_START) {
      this.phaseEl.textContent = t < 0 ? "準備して…" : "🎧 お手本を聴いて、息を吸って";
      this.stageEl.dataset.phase = "listen";
      this.remainEl.textContent = `${this.seconds}`;
    } else {
      const elapsed = t - SING_START;
      if (elapsed >= this.seconds) {
        void this.finish();
        return;
      }
      this.phaseEl.textContent = "🎤 まっすぐ伸ばして！";
      this.stageEl.dataset.phase = "sing";
      this.remainEl.textContent = String(Math.ceil(this.seconds - elapsed));
      if (elapsed >= ATTACK_SKIP) this.samples.push({ t: elapsed, cents });
      if (cents === null) {
        this.youEl.textContent = "声が聞こえません";
        this.judgeEl.textContent = "　";
      } else {
        const a = Math.abs(cents);
        this.youEl.textContent = `${cents >= 0 ? "+" : "−"}${Math.abs(Math.round(cents))} セント`;
        this.judgeEl.textContent = a <= 10 ? "ぴったり！" : cents > 0 ? "↓ もう少し下" : "↑ もう少し上";
        this.judgeEl.style.color = accuracyColor(cents);
      }
      this.draw(elapsed);
    }
    this.rafId = requestAnimationFrame(this.loop);
  };

  private async finish() {
    const r = scoreLongTone(this.samples.map((s) => s.cents));
    addRecord({
      type: "longtone",
      at: new Date().toISOString(),
      target: this.target,
      seconds: this.seconds,
      score: r.score,
      accuracy: r.accuracy,
      stability: r.stability,
      sustain: r.sustain,
      drift: r.drift,
    });
    await this.stop(true);
    this.showResult(r);
  }

  private showResult(r: LongToneResult) {
    this.last = r;
    this.resultEl.hidden = false;
    $("lt-score").textContent = String(r.score);
    $("lt-comment").textContent = longToneAdvice(r);
    renderGained($("lt-gained"), BENEFITS.longtone, growth(loadHistory().flatMap((x) => (x.type === "longtone" && x.score > 0 ? [x.score] : []))));
    const rows: [string, number, string][] = [
      ["音程の正確さ", r.accuracy, r.cents === null ? "–" : `${r.cents > 0 ? "+" : r.cents < 0 ? "−" : "±"}${Math.abs(r.cents)}セント`],
      ["安定度", r.stability, r.drift === null ? "" : `後半 ${r.drift > 0 ? "+" : r.drift < 0 ? "−" : "±"}${Math.abs(r.drift)}セント`],
      ["声が続いた割合", r.sustain, `${r.sustain}%`],
    ];
    $("lt-breakdown").replaceChildren(
      ...rows.map(([name, v, detail]) => {
        const li = document.createElement("li");
        const n = document.createElement("span");
        n.className = "r-name wide";
        n.textContent = name;
        const bar = document.createElement("span");
        bar.className = "r-bar";
        const fill = document.createElement("span");
        fill.style.width = `${v}%`;
        fill.style.background = v >= 80 ? "#34d399" : v >= 55 ? "#fbbf24" : "#f87171";
        bar.append(fill);
        const d = document.createElement("span");
        d.className = "r-detail";
        d.textContent = `${v}点`;
        if (detail) {
          const small = document.createElement("small");
          small.textContent = detail;
          d.append(small);
        }
        li.append(n, bar, d);
        return li;
      }),
    );
    this.toggleBtn.textContent = "もう一回";
    this.resultEl.scrollIntoView({ block: "start" });
  }

  async start() {
    if (!can("longTone")) return;
    this.showError(null);
    this.toggleBtn.disabled = true;
    try {
      await this.listener.start();
    } catch (e) {
      this.showError(micErrorMessage(e));
      await this.listener.stop();
      this.toggleBtn.disabled = false;
      return;
    }
    const ac = this.listener.audioContext!;
    this.target = Number(this.noteSel.value);
    this.seconds = Number(this.secSel.value);
    this.samples = [];
    this.recent = [];
    this.targetEl.textContent = labelJa(this.target);
    this.t0 = ac.currentTime + LEAD_IN;
    playNote(ac, this.target, this.t0, TONE_LEN);

    this.running = true;
    this.resultEl.hidden = true;
    this.settingsEl.hidden = true;
    this.youEl.textContent = "　";
    this.judgeEl.textContent = "　";
    this.toggleBtn.disabled = false;
    this.toggleBtn.textContent = "やめる";
    this.toggleBtn.classList.add("stop");
    this.statusEl.textContent = "練習中";
    this.statusEl.classList.add("on");
    await keepScreenOn(true);
    this.loop();
  }

  async stop(finished = false) {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    await this.listener.stop();
    await keepScreenOn(false);
    this.settingsEl.hidden = false;
    this.toggleBtn.textContent = "スタート";
    this.toggleBtn.classList.remove("stop");
    this.statusEl.textContent = "停止中";
    this.statusEl.classList.remove("on");
    delete this.stageEl.dataset.phase;
    this.phaseEl.textContent = "お手本を聴いたら、同じ高さで「あー」とまっすぐ伸ばします";
    if (!finished) {
      this.samples = [];
      this.draw(0);
    }
  }
}
