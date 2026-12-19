// 「ピッチメーター」画面：いまの音と音程のずれ、推移グラフ、音域を表示する

import type { PitchListener } from "./audio";
import { PitchGraph, accuracyColor } from "./graph";
import { freqToMidi, labelJa, noteInfo } from "./notes";
import { addRecord } from "./history";
import { $, keepScreenOn, median, micErrorMessage } from "./util";

// 表示のチラつきを抑えるため、直近数フレームの中央値を使う
const SMOOTH_FRAMES = 5;
// 音域の記録：同じ音が約0.2秒続いたものだけ数える
const STABLE_FRAMES = 12;

export class MeterMode {
  private noteEl = $("note");
  private subEl = $("sub");
  private needleEl = $("needle");
  private judgeEl = $("judge");
  private statusEl = $("status");
  private rangeEl = $("range");
  private errorEl = $("meter-error");
  private toggleBtn = $<HTMLButtonElement>("toggle");
  private graph = new PitchGraph($<HTMLCanvasElement>("graph"));

  private running = false;
  private rafId = 0;
  private recent: number[] = [];
  private lastHeardAt = 0;
  private stableMidi: number | null = null;
  private stableCount = 0;
  private lowest: number | null = null;
  private highest: number | null = null;

  constructor(private listener: PitchListener) {
    this.toggleBtn.addEventListener("click", () => {
      if (this.running) void this.stop();
      else void this.start();
    });
    $("reset").addEventListener("click", () => {
      this.lowest = null;
      this.highest = null;
      this.updateRangeText();
      this.graph.clear();
    });
    this.graph.draw(performance.now() / 1000);
  }

  get isRunning() {
    return this.running;
  }

  private showError(msg: string | null) {
    this.errorEl.hidden = !msg;
    this.errorEl.textContent = msg ?? "";
  }

  private updateRangeText() {
    this.rangeEl.textContent =
      this.lowest === null || this.highest === null ? "–" : `${labelJa(this.lowest)} 〜 ${labelJa(this.highest)}`;
  }

  private trackRange(midi: number | null) {
    if (midi === null) {
      this.stableMidi = null;
      this.stableCount = 0;
      return;
    }
    const m = Math.round(midi);
    if (m === this.stableMidi) this.stableCount++;
    else {
      this.stableMidi = m;
      this.stableCount = 1;
    }
    if (this.stableCount === STABLE_FRAMES) {
      if (this.lowest === null || m < this.lowest) this.lowest = m;
      if (this.highest === null || m > this.highest) this.highest = m;
      this.updateRangeText();
    }
  }

  private render(midi: number | null, now: number) {
    if (midi === null) {
      // 一瞬途切れただけなら直前の表示を残す
      if (now - this.lastHeardAt > 0.4) {
        this.noteEl.textContent = "–";
        this.noteEl.style.color = "";
        this.subEl.textContent = this.running ? "声を出してください" : "「はじめる」を押して声を出してください";
        this.needleEl.style.opacity = "0";
        this.judgeEl.textContent = "　";
      }
      return;
    }
    const n = noteInfo(midi);
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const color = accuracyColor(n.cents);
    this.noteEl.textContent = `${n.ja}${n.octave}`;
    this.noteEl.style.color = color;
    const sign = n.cents >= 0 ? "+" : "−";
    this.subEl.textContent = `${n.en}${n.octave} ・ ${freq.toFixed(1)} Hz ・ ${sign}${Math.abs(Math.round(n.cents))} セント`;

    this.needleEl.style.opacity = "1";
    this.needleEl.style.left = `${50 + n.cents}%`; // -50〜+50 セント → 0〜100%
    const a = Math.abs(n.cents);
    this.judgeEl.textContent =
      a <= 10 ? "ぴったり！" : n.cents > 0 ? (a <= 25 ? "少し高い" : "高い") : a <= 25 ? "少し低い" : "低い";
    this.judgeEl.style.color = color;
  }

  private loop = () => {
    const now = performance.now() / 1000;
    const { freq } = this.listener.read();

    let midi: number | null = null;
    if (freq !== null) {
      this.recent.push(freqToMidi(freq));
      if (this.recent.length > SMOOTH_FRAMES) this.recent.shift();
      midi = median(this.recent);
      this.lastHeardAt = now;
    } else if (now - this.lastHeardAt > 0.1) {
      this.recent = [];
    }

    this.graph.push(now, midi);
    this.graph.draw(now);
    this.trackRange(midi);
    this.render(midi, now);

    this.rafId = requestAnimationFrame(this.loop);
  };

  async start() {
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
    this.running = true;
    this.toggleBtn.disabled = false;
    this.toggleBtn.textContent = "とめる";
    this.toggleBtn.classList.add("stop");
    this.statusEl.textContent = "聴いています";
    this.statusEl.classList.add("on");
    this.subEl.textContent = "声を出してください";
    await keepScreenOn(true);
    this.loop();
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    // 今回の音域を記録に残す
    if (this.lowest !== null && this.highest !== null) {
      addRecord({ type: "range", at: new Date().toISOString(), low: this.lowest, high: this.highest });
    }
    cancelAnimationFrame(this.rafId);
    await this.listener.stop();
    await keepScreenOn(false);
    this.recent = [];
    this.lastHeardAt = 0;
    this.render(null, Infinity);
    this.toggleBtn.textContent = "はじめる";
    this.toggleBtn.classList.remove("stop");
    this.statusEl.textContent = "停止中";
    this.statusEl.classList.remove("on");
  }
}
