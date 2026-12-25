// 「音域チェック」画面：一番低い声と一番高い声を測って、声の種類の目安とおすすめの練習設定を出す

import type { PitchListener } from "./audio";
import { addRecord } from "./history";
import { freqToMidi, labelJa } from "./notes";
import { can, lockedMessage } from "./plans";
import { loadProfile, makeProfile, saveProfile, type VoiceProfile } from "./profile";
import { shareCard } from "./share";
import { $, keepScreenOn, median, micErrorMessage } from "./util";

const STEP_SEC = 8; // 低い声・高い声それぞれを測る時間
const PAUSE_SEC = 2; // 低い声と高い声の間の休み
const HOLD_SEC = 0.4; // この時間以上同じ音が続いたら「出せた」とみなす

/** 半音の数を「2オクターブと7半音」のように表す */
function spanText(span: number): string {
  const oct = Math.floor(span / 12);
  if (!oct) return `${span}半音`;
  return span % 12 ? `${oct}オクターブと${span % 12}半音` : `${oct}オクターブ`;
}

type Step = "low" | "pause" | "high";

export class RangeCheckMode {
  private introEl = $("rc-intro");
  private stageEl = $("rc-stage");
  private stepEl = $("rc-step");
  private guideEl = $("rc-guide");
  private noteEl = $("rc-note");
  private foundEl = $("rc-found");
  private timeFill = $("rc-timebar-fill");
  private resultEl = $("rc-result");
  private errorEl = $("rc-error");
  private toggleBtn = $<HTMLButtonElement>("rc-toggle");
  private statusEl = $("status");

  private running = false;
  private rafId = 0;
  private t0 = 0;
  private recent: number[] = [];
  private holdNote: number | null = null;
  private holdSince = 0;
  private low: number | null = null;
  private high: number | null = null;

  /** おすすめ設定を練習画面に反映するときに呼ばれる */
  onApply: (p: VoiceProfile) => void = () => {};

  constructor(private listener: PitchListener) {
    this.toggleBtn.addEventListener("click", () => {
      if (this.running) void this.stop();
      else void this.start();
    });
    $("rc-apply").addEventListener("click", () => {
      const p = loadProfile();
      if (!p) return;
      this.onApply(p);
      $("rc-applied").textContent = "✅ 音階練習とロングトーンに設定しました";
    });
    $("rc-share").addEventListener("click", () => {
      const p = loadProfile();
      if (!p) return;
      void shareCard({
        label: "わたしの音域",
        main: `${labelJa(p.low)} 〜 ${labelJa(p.high)}`,
        sub: [spanText(p.high - p.low), p.type],
        keys: { low: p.low, high: p.high },
      });
    });
    this.refresh();
  }

  /** 画面を開いたときの表示（前回の結果があれば出す） */
  refresh(showPrevious = true) {
    const p = loadProfile();
    if (p && !this.running && showPrevious) this.showResult(p, false);
    const locked = !!p && !can("rangeCheckRepeat");
    this.toggleBtn.disabled = locked;
    this.errorEl.hidden = !locked;
    this.errorEl.textContent = locked ? lockedMessage("rangeCheckRepeat") : "";
    this.toggleBtn.textContent = p ? "もう一度チェックする" : "チェックをはじめる";
  }

  private step(t: number): Step {
    if (t < STEP_SEC) return "low";
    if (t < STEP_SEC + PAUSE_SEC) return "pause";
    return "high";
  }

  private loop = () => {
    const ac = this.listener.audioContext;
    if (!ac) return;
    const t = ac.currentTime - this.t0;
    if (t >= STEP_SEC * 2 + PAUSE_SEC) {
      void this.finish();
      return;
    }
    const step = this.step(t);
    const { freq } = this.listener.read();
    let midi: number | null = null;
    if (freq !== null) {
      this.recent.push(freqToMidi(freq));
      if (this.recent.length > 5) this.recent.shift();
      midi = Math.round(median(this.recent));
    } else {
      this.recent = [];
    }

    // 同じ音がしばらく続いたら、その音を「出せた音」として記録する
    if (midi !== this.holdNote) {
      this.holdNote = midi;
      this.holdSince = t;
    } else if (midi !== null && t - this.holdSince >= HOLD_SEC) {
      if (step === "low" && (this.low === null || midi < this.low)) this.low = midi;
      if (step === "high" && (this.high === null || midi > this.high)) this.high = midi;
    }

    if (step === "low") {
      this.stepEl.textContent = "① 低い声";
      this.guideEl.textContent = "楽な高さで「あー」と出し、ゆっくり下げて、一番低いところで止めてください";
      this.timeFill.style.width = `${(t / STEP_SEC) * 100}%`;
      this.foundEl.textContent = this.low === null ? "　" : `いちばん低い音：${labelJa(this.low)}`;
    } else if (step === "pause") {
      this.stepEl.textContent = "ひと休み";
      this.guideEl.textContent = "次は高い声です。息を吸って準備してください";
      this.timeFill.style.width = "0%";
    } else {
      const local = t - STEP_SEC - PAUSE_SEC;
      this.stepEl.textContent = "② 高い声";
      this.guideEl.textContent = "楽な高さから、ゆっくり上げて、無理なく出せる一番高いところで止めてください";
      this.timeFill.style.width = `${(local / STEP_SEC) * 100}%`;
      this.foundEl.textContent = this.high === null ? "　" : `いちばん高い音：${labelJa(this.high)}`;
    }
    this.noteEl.textContent = midi === null || step === "pause" ? "–" : labelJa(midi);
    this.rafId = requestAnimationFrame(this.loop);
  };

  private async finish() {
    const low = this.low;
    const high = this.high;
    await this.stop(true);
    if (low === null || high === null || high - low < 3) {
      this.errorEl.hidden = false;
      this.errorEl.textContent =
        "うまく測れませんでした。静かな場所で、低い声・高い声をそれぞれ少し長めに伸ばして、もう一度試してください。";
      return;
    }
    const p = makeProfile(low, high);
    saveProfile(p);
    addRecord({ type: "range", at: p.at, low, high });
    this.showResult(p, true);
    this.refresh(false);
  }

  private showResult(p: VoiceProfile, fresh: boolean) {
    this.resultEl.hidden = false;
    this.introEl.hidden = true;
    $("rc-title").textContent = fresh ? "今回の結果" : `前回の結果（${new Date(p.at).getMonth() + 1}/${new Date(p.at).getDate()}）`;
    $("rc-range").textContent = `${labelJa(p.low)} 〜 ${labelJa(p.high)}`;
    const span = p.high - p.low;
    $("rc-span").textContent = `${spanText(span)}（${span}半音）`;
    $("rc-type").textContent = p.type;
    $("rc-reco").replaceChildren(`音階練習のスタート：${labelJa(p.scaleRoot)}`, document.createElement("br"), `ロングトーン：${labelJa(p.longToneNote)}`);
    $("rc-applied").textContent = "";
  }

  async start() {
    this.errorEl.hidden = true;
    this.toggleBtn.disabled = true;
    try {
      await this.listener.start();
    } catch (e) {
      this.errorEl.hidden = false;
      this.errorEl.textContent = micErrorMessage(e);
      await this.listener.stop();
      this.toggleBtn.disabled = false;
      return;
    }
    this.t0 = this.listener.audioContext!.currentTime + 0.3;
    this.low = null;
    this.high = null;
    this.holdNote = null;
    this.recent = [];
    this.running = true;
    this.introEl.hidden = true;
    this.resultEl.hidden = true;
    this.stageEl.hidden = false;
    this.toggleBtn.disabled = false;
    this.toggleBtn.textContent = "やめる";
    this.toggleBtn.classList.add("stop");
    this.statusEl.textContent = "チェック中";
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
    this.stageEl.hidden = true;
    this.toggleBtn.classList.remove("stop");
    this.statusEl.textContent = "停止中";
    this.statusEl.classList.remove("on");
    if (!finished) {
      this.introEl.hidden = !!loadProfile();
    }
    this.refresh();
  }
}
