// 「音階練習」画面：お手本の音を聴く → 同じ高さで歌う、を1音ずつ繰り返して採点する

import type { PitchListener } from "./audio";
import { accuracyColor } from "./graph";
import { freqToMidi, labelJa } from "./notes";
import { adviceFor, scoreNote, totalScore, type NoteResult } from "./score";
import { playNote } from "./synth";
import { AiCoach } from "./ai";
import { growth, weakNotes } from "./analysis";
import { renderGained, renderWhy, scaleBenefit } from "./benefits";
import { isCustomId, loadCustom, PATTERNS, recordName, serverPatternId, shortName, WEAK_ID, WEAK_NAME, type Pattern } from "./patterns";
import { PatternEditor } from "./patterneditor";
import { addRecord, loadHistory, type ScaleRecord } from "./history";
import { can, lockedMessage } from "./plans";
import { Recorder } from "./recorder";
import { shareCard } from "./share";
import { $, keepScreenOn, median, micErrorMessage } from "./util";

/** ずれやすい音を、下から・上から近づいて狙う並びにする */
function weakDrillNotes(): number[] {
  const scale = loadHistory().filter((r): r is ScaleRecord => r.type === "scale");
  return weakNotes(scale).flatMap((w) => [w.midi - 2, w.midi, w.midi + 2, w.midi]);
}

const ROOT_MIN = 43; // ソ2
const ROOT_MAX = 72; // ド5

// 1音ごとのタイミング（秒）
const LEAD_IN = 0.8; // スタートを押してから最初の音まで
interface Tempo {
  tone: number; // お手本の音の長さ
  start: number; // お手本が鳴り始めてから、歌い始めるまで
  sing: number; // 歌う時間
  skip: number; // 歌い出しの不安定な部分は採点しない
}
const TEMPOS: Record<string, Tempo> = {
  slow: { tone: 1.2, start: 1.4, sing: 2.2, skip: 0.4 },
  normal: { tone: 0.8, start: 1.0, sing: 1.6, skip: 0.35 },
  fast: { tone: 0.5, start: 0.6, sing: 1.0, skip: 0.25 },
};
const stepLen = (t: Tempo) => t.start + t.sing + 0.2; // 次の音まで

const STORE_KEY = "scale-settings";

export class ScaleMode {
  private patternSel = $<HTMLSelectElement>("pattern");
  private rootSel = $<HTMLSelectElement>("root");
  private tempoSel = $<HTMLSelectElement>("tempo");
  private editBtn = $<HTMLButtonElement>("ed-open");
  private editor = new PatternEditor();
  private tempo: Tempo = TEMPOS.normal;
  private settingsEl = $("scale-settings");
  private chipsEl = $("chips");
  private stageEl = $("stage");
  private phaseEl = $("phase");
  private targetEl = $("target");
  private youEl = $("you");
  private needleEl = $("s-needle");
  private judgeEl = $("s-judge");
  private timeFill = $("timebar-fill");
  private resultEl = $("result");
  private scoreEl = $("score");
  private commentEl = $("comment");
  private listEl = $("result-list");
  private errorEl = $("scale-error");
  private toggleBtn = $<HTMLButtonElement>("scale-toggle");
  private footEl = $("scale-foot");
  private statusEl = $("status");

  private running = false;
  private rafId = 0;
  private notes: number[] = [];
  private t0 = 0;
  private samples: (number | null)[][] = [];
  private results: (NoteResult | null)[] = [];
  private recent: number[] = [];
  private coach = new AiCoach();
  private recorder = new Recorder();
  private recBox = $("rec-box");
  private recAudio = $<HTMLAudioElement>("rec-audio");

  constructor(private listener: PitchListener) {
    for (let m = ROOT_MIN; m <= ROOT_MAX; m++) this.rootSel.add(new Option(labelJa(m), String(m)));

    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as { pattern?: string; root?: number; tempo?: string };
    this.fillPatterns(saved.pattern);
    this.rootSel.value = String(saved.root && saved.root >= ROOT_MIN && saved.root <= ROOT_MAX ? saved.root : 60);
    this.tempoSel.value = saved.tempo && saved.tempo in TEMPOS ? saved.tempo : "normal";

    const save = () => {
      localStorage.setItem(
        STORE_KEY,
        JSON.stringify({ pattern: this.patternSel.value, root: Number(this.rootSel.value), tempo: this.tempoSel.value }),
      );
      this.prepare();
    };
    this.patternSel.addEventListener("change", save);
    this.rootSel.addEventListener("change", save);
    this.tempoSel.addEventListener("change", save);

    this.editor.root = () => Number(this.rootSel.value);
    this.editBtn.addEventListener("click", () => {
      this.editor.open(isCustomId(this.patternSel.value) ? this.pattern : null);
      this.showEditor(true);
    });
    $("ed-new").addEventListener("click", () => {
      this.editor.open(null);
      this.showEditor(true);
    });
    this.editor.onClose = (id) => {
      this.showEditor(false);
      if (id === undefined) return;
      this.fillPatterns(id ?? PATTERNS[0].id);
      this.applyPlan();
      save();
    };

    this.toggleBtn.addEventListener("click", () => {
      if (this.running) void this.stop();
      else void this.start();
    });
    $("down").addEventListener("click", () => this.shiftAndStart(-1));
    $("up").addEventListener("click", () => this.shiftAndStart(1));
    $("scale-share").addEventListener("click", () => {
      const rs = this.results.filter((r): r is NoteResult => r !== null);
      if (!rs.length) return;
      void shareCard({
        label: "音階練習",
        main: String(totalScore(rs)),
        unit: "点",
        sub: [shortName(recordName(this.pattern)), `${labelJa(rs[0].target)} からスタート`],
        chips: rs.map((r) => ({ text: labelJa(r.target), color: r.cents === null ? "#64748b" : accuracyColor(r.cents) })),
      });
    });

    this.prepare();
  }

  get isRunning() {
    return this.running;
  }

  private get isWeak(): boolean {
    return this.patternSel.value === WEAK_ID;
  }

  private get pattern(): Pattern {
    const id = this.patternSel.value;
    if (id === WEAK_ID) return { id: WEAK_ID, name: WEAK_NAME, steps: [] };
    return [...PATTERNS, ...loadCustom()].find((p) => p.id === id) ?? PATTERNS[0];
  }

  /** 選べるパターンを並べ直す（自分で作ったものも入れる） */
  private fillPatterns(select?: string) {
    const all = [...PATTERNS, { id: WEAK_ID, name: WEAK_NAME }, ...loadCustom().map((p) => ({ id: p.id, name: `自作：${p.name}` }))];
    this.patternSel.replaceChildren(...all.map((p) => new Option(p.name, p.id)));
    this.patternSel.value = all.some((p) => p.id === select) ? select! : PATTERNS[0].id;
  }

  /** 作る画面を開いている間は、練習の表示を隠す */
  private showEditor(on: boolean) {
    this.settingsEl.hidden = on;
    this.chipsEl.hidden = on;
    this.footEl.hidden = on;
    this.stageEl.hidden = on;
    this.resultEl.hidden = true;
    if (!on) this.toggleBtn.textContent = "スタート";
  }

  /** 音域チェックのおすすめのスタートの音にする */
  setRoot(root: number) {
    this.rootSel.value = String(Math.min(ROOT_MAX, Math.max(ROOT_MIN, root)));
    this.rootSel.dispatchEvent(new Event("change"));
  }

  /** 今日のメニューから開いたときに、パターンとスタートの音を合わせる */
  setup(patternId: string, root: number | null) {
    this.patternSel.value = patternId;
    if (root !== null) this.rootSel.value = String(Math.min(ROOT_MAX, Math.max(ROOT_MIN, root)));
    this.patternSel.dispatchEvent(new Event("change"));
    this.resultEl.hidden = true;
    this.stageEl.hidden = false;
    this.toggleBtn.textContent = "スタート";
  }

  /** プランで使えないパターン・設定を選べないようにする */
  applyPlan() {
    this.fillPatterns(this.patternSel.value); // バックアップの読み込みなどで増えた分も出す
    for (const opt of this.patternSel.options) {
      const locked =
        opt.value === WEAK_ID ? !can("weakDrill") : isCustomId(opt.value) ? !can("customPattern") : opt.value !== "three" && !can("allPatterns");
      opt.disabled = locked;
      if (locked) opt.textContent += "（🔒）";
    }
    $("ed-new").hidden = !can("customPattern");
    if (this.patternSel.selectedOptions[0]?.disabled) this.patternSel.value = "three";
    this.rootSel.disabled = !can("keyChange") || this.isWeak;
    if (!can("keyChange")) this.rootSel.value = "60";
    this.prepare();
  }

  private showError(msg: string | null) {
    this.errorEl.hidden = !msg;
    this.errorEl.textContent = msg ?? "";
  }

  /** 選んだパターンとスタートの音から、練習する音の並びを作って表示する */
  private prepare() {
    renderWhy($("scale-why"), scaleBenefit(serverPatternId(this.pattern.id)));
    const root = Number(this.rootSel.value);
    this.notes = this.isWeak ? weakDrillNotes() : this.pattern.steps.map((s) => root + s);
    this.rootSel.disabled = !can("keyChange") || this.isWeak || this.running;
    this.showError(
      this.isWeak && !this.notes.length
        ? "まだ苦手な音のデータがありません。ほかのパターンで音階練習を何回かすると、ずれやすい音から自動で作れるようになります。"
        : null,
    );
    this.toggleBtn.disabled = this.isWeak && !this.notes.length;
    this.editBtn.hidden = !isCustomId(this.patternSel.value) || !can("customPattern");
    this.chipsEl.replaceChildren(
      ...this.notes.map((m) => {
        const c = document.createElement("span");
        c.className = "chip";
        c.textContent = labelJa(m);
        return c;
      }),
    );
    this.targetEl.textContent = this.notes.length ? labelJa(this.notes[0]) : "–";
    this.targetEl.style.color = "";
    this.phaseEl.textContent = "お手本の音を聴いてから、同じ高さで「あー」と歌います";
    this.youEl.textContent = "　";
    this.needleEl.style.opacity = "0";
    this.judgeEl.textContent = "　";
    this.timeFill.style.width = "0%";
  }

  private shiftAndStart(delta: number) {
    const next = Math.min(ROOT_MAX, Math.max(ROOT_MIN, Number(this.rootSel.value) + delta));
    this.rootSel.value = String(next);
    this.rootSel.dispatchEvent(new Event("change"));
    void this.start();
  }

  private chip(i: number): HTMLElement {
    return this.chipsEl.children[i] as HTMLElement;
  }

  private loop = () => {
    const ctx = this.listener.audioContext;
    if (!ctx) return;
    const { freq } = this.listener.read();
    const t = ctx.currentTime - this.t0;

    // 声の高さ（直近数フレームの中央値でなめらかにする）
    let midi: number | null = null;
    if (freq !== null) {
      this.recent.push(freqToMidi(freq));
      if (this.recent.length > 5) this.recent.shift();
      midi = median(this.recent);
    } else {
      this.recent = [];
    }

    if (t < 0) {
      this.phaseEl.textContent = "準備して…";
      this.rafId = requestAnimationFrame(this.loop);
      return;
    }

    const i = Math.floor(t / stepLen(this.tempo));
    // 直前の音の採点がまだなら、ここで確定させる
    for (let j = 0; j < Math.min(i, this.notes.length); j++) this.finishNote(j);

    if (i >= this.notes.length) {
      void this.finish();
      return;
    }

    const { start, sing, skip } = this.tempo;
    const local = t - i * stepLen(this.tempo);
    const target = this.notes[i];
    for (let j = 0; j < this.notes.length; j++) this.chip(j).classList.toggle("current", j === i);
    this.targetEl.textContent = labelJa(target);

    if (local < start) {
      this.phaseEl.textContent = "🎧 お手本を聴いて";
      this.stageEl.dataset.phase = "listen";
      this.timeFill.style.width = "0%";
      this.youEl.textContent = "　";
      this.needleEl.style.opacity = "0";
      this.judgeEl.textContent = "　";
    } else if (local < start + sing) {
      this.phaseEl.textContent = "🎤 歌って！";
      this.stageEl.dataset.phase = "sing";
      this.timeFill.style.width = `${((local - start) / sing) * 100}%`;
      if (local >= start + skip) this.samples[i].push(midi);
      this.showLive(midi, target);
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  /** 歌っている最中の、お手本とのずれ表示 */
  private showLive(midi: number | null, target: number) {
    if (midi === null) {
      this.youEl.textContent = "声が聞こえません";
      this.needleEl.style.opacity = "0";
      this.judgeEl.textContent = "　";
      return;
    }
    let d = midi - target;
    d -= 12 * Math.round(d / 12); // オクターブ違いは同じ音として扱う
    const cents = d * 100;
    const color = accuracyColor(cents);
    this.youEl.textContent = `あなた：${labelJa(Math.round(midi))}`;
    this.needleEl.style.opacity = "1";
    this.needleEl.style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
    const a = Math.abs(cents);
    this.judgeEl.textContent = a <= 10 ? "ぴったり！" : cents > 0 ? "↓ もう少し下" : "↑ もう少し上";
    this.judgeEl.style.color = color;
  }

  private finishNote(i: number) {
    if (this.results[i]) return;
    const r = scoreNote(this.notes[i], this.samples[i]);
    this.results[i] = r;
    const c = this.chip(i);
    c.classList.remove("current");
    c.style.background = r.cents === null ? "#475569" : accuracyColor(r.cents);
    c.style.color = "#0f172a";
  }

  private async finish() {
    const results = this.results.filter((r): r is NoteResult => r !== null);
    addRecord({
      type: "scale",
      at: new Date().toISOString(),
      pattern: recordName(this.pattern),
      root: this.notes[0],
      score: totalScore(results),
      notes: results.map((r) => ({ target: r.target, cents: r.cents === null ? null : Math.round(r.cents), score: r.score })),
    });
    await this.stop(true);
    this.showResults(results);
  }

  private showResults(results: NoteResult[]) {
    this.stageEl.hidden = true;
    this.resultEl.hidden = false;
    this.scoreEl.textContent = String(totalScore(results));
    this.commentEl.textContent = adviceFor(results);
    const name = recordName(this.pattern);
    const scores = loadHistory().flatMap((r) => (r.type === "scale" && r.pattern === name && r.score > 0 ? [r.score] : []));
    renderGained($("scale-gained"), scaleBenefit(serverPatternId(this.pattern.id)), growth(scores));
    this.listEl.replaceChildren(
      ...results.map((r) => {
        const li = document.createElement("li");
        const name = document.createElement("span");
        name.className = "r-name";
        name.textContent = labelJa(r.target);
        const bar = document.createElement("span");
        bar.className = "r-bar";
        const fill = document.createElement("span");
        fill.style.width = `${r.score}%`;
        fill.style.background = r.cents === null ? "#475569" : accuracyColor(r.cents);
        bar.append(fill);
        const detail = document.createElement("span");
        detail.className = "r-detail";
        if (r.cents === null) detail.textContent = "声なし";
        else {
          const c = Math.round(r.cents);
          detail.textContent = `${c > 0 ? "+" : c < 0 ? "−" : "±"}${Math.abs(c)}セント`;
          if (r.octaveOff) {
            const small = document.createElement("small");
            small.textContent = "オクターブ違い";
            detail.append(small);
          }
        }
        li.append(name, bar, detail);
        return li;
      }),
    );
    this.toggleBtn.textContent = "もう一回";
    this.coach.reset({ patternId: serverPatternId(this.pattern.id), root: this.notes[0], score: totalScore(results), results });
    this.resultEl.scrollIntoView({ block: "start" }); // 小さい画面でも結果がすぐ見えるように
  }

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
    const ctx = this.listener.audioContext!;

    this.prepare();
    this.samples = this.notes.map(() => []);
    this.results = this.notes.map(() => null);
    this.recent = [];
    this.tempo = TEMPOS[this.tempoSel.value] ?? TEMPOS.normal;
    this.t0 = ctx.currentTime + LEAD_IN;
    this.notes.forEach((m, i) => playNote(ctx, m, this.t0 + i * stepLen(this.tempo), this.tempo.tone));
    this.recBox.hidden = true;
    if (can("recording") && this.listener.mediaStream) this.recorder.start(this.listener.mediaStream);

    this.running = true;
    this.resultEl.hidden = true;
    this.stageEl.hidden = false;
    this.settingsEl.hidden = true; // 練習中は設定を隠して、お手本の表示を大きく見せる
    this.patternSel.disabled = true;
    this.rootSel.disabled = true;
    this.toggleBtn.disabled = false;
    this.toggleBtn.textContent = "やめる";
    this.toggleBtn.classList.add("stop");
    this.statusEl.textContent = "練習中";
    this.statusEl.classList.add("on");
    await keepScreenOn(true);
    this.loop();
  }

  /** @param finished 最後まで歌い終えたとき true（結果表示のため色付きの音を残す） */
  async stop(finished = false) {
    this.editor.close(undefined);
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    const recUrl = await this.recorder.stop(); // マイクを止める前に録音を締める
    await this.listener.stop(); // AudioContext を閉じるので、残りのお手本の音も止まる
    if (finished && recUrl) {
      this.recAudio.src = recUrl;
      this.recBox.hidden = false;
    }
    await keepScreenOn(false);
    this.settingsEl.hidden = false;
    this.patternSel.disabled = false;
    this.rootSel.disabled = !can("keyChange") || this.isWeak;
    this.toggleBtn.textContent = "スタート";
    this.toggleBtn.classList.remove("stop");
    this.statusEl.textContent = "停止中";
    this.statusEl.classList.remove("on");
    delete this.stageEl.dataset.phase;
    if (!finished) {
      this.stageEl.hidden = false;
      this.prepare();
    }
  }
}
