import "./style.css";
import { PitchListener } from "./audio";
import { PitchGraph, accuracyColor } from "./graph";
import { freqToMidi, labelJa, noteInfo } from "./notes";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const noteEl = $("note");
const subEl = $("sub");
const needleEl = $("needle");
const judgeEl = $("judge");
const statusEl = $("status");
const rangeEl = $("range");
const errorEl = $("error");
const toggleBtn = $<HTMLButtonElement>("toggle");
const resetBtn = $<HTMLButtonElement>("reset");

const listener = new PitchListener();
const graph = new PitchGraph($<HTMLCanvasElement>("graph"));

let running = false;
let rafId = 0;
let wakeLock: { release(): Promise<void> } | null = null;

// 表示のチラつきを抑えるため、直近数フレームの中央値を使う
const SMOOTH_FRAMES = 5;
let recent: number[] = [];
let lastHeardAt = 0;

// 音域の記録（同じ音が一定時間続いたものだけ数える）
const STABLE_FRAMES = 12; // 約0.2秒
let stableMidi: number | null = null;
let stableCount = 0;
let lowest: number | null = null;
let highest: number | null = null;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function showError(msg: string | null) {
  errorEl.hidden = !msg;
  errorEl.textContent = msg ?? "";
}

function updateRangeText() {
  rangeEl.textContent = lowest === null || highest === null ? "–" : `${labelJa(lowest)} 〜 ${labelJa(highest)}`;
}

function trackRange(midi: number | null) {
  if (midi === null) {
    stableMidi = null;
    stableCount = 0;
    return;
  }
  const m = Math.round(midi);
  if (m === stableMidi) {
    stableCount++;
  } else {
    stableMidi = m;
    stableCount = 1;
  }
  if (stableCount === STABLE_FRAMES) {
    if (lowest === null || m < lowest) lowest = m;
    if (highest === null || m > highest) highest = m;
    updateRangeText();
  }
}

function render(midi: number | null, now: number) {
  if (midi === null) {
    // 一瞬途切れただけなら直前の表示を残す
    if (now - lastHeardAt > 0.4) {
      noteEl.textContent = "–";
      noteEl.style.color = "";
      subEl.textContent = running ? "声を出してください" : "「はじめる」を押して声を出してください";
      needleEl.style.opacity = "0";
      judgeEl.textContent = "　";
    }
    return;
  }
  const n = noteInfo(midi);
  const freq = 440 * Math.pow(2, (midi - 69) / 12);
  const color = accuracyColor(n.cents);
  noteEl.textContent = `${n.ja}${n.octave}`;
  noteEl.style.color = color;
  const sign = n.cents >= 0 ? "+" : "−";
  subEl.textContent = `${n.en}${n.octave} ・ ${freq.toFixed(1)} Hz ・ ${sign}${Math.abs(Math.round(n.cents))} セント`;

  needleEl.style.opacity = "1";
  needleEl.style.left = `${50 + n.cents}%`; // -50〜+50 セント → 0〜100%
  const a = Math.abs(n.cents);
  judgeEl.textContent = a <= 10 ? "ぴったり！" : n.cents > 0 ? (a <= 25 ? "少し高い" : "高い") : a <= 25 ? "少し低い" : "低い";
  judgeEl.style.color = color;
}

function loop() {
  const now = performance.now() / 1000;
  const { freq } = listener.read();

  let midi: number | null = null;
  if (freq !== null) {
    recent.push(freqToMidi(freq));
    if (recent.length > SMOOTH_FRAMES) recent.shift();
    midi = median(recent);
    lastHeardAt = now;
  } else if (now - lastHeardAt > 0.1) {
    recent = [];
  }

  graph.push(now, midi);
  graph.draw(now);
  trackRange(midi);
  render(midi, now);

  rafId = requestAnimationFrame(loop);
}

async function requestWakeLock() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } };
    wakeLock = (await nav.wakeLock?.request("screen")) ?? null;
  } catch {
    wakeLock = null; // 画面の自動消灯を止められなくても練習はできる
  }
}

async function start() {
  showError(null);
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showError("このブラウザではマイクが使えません。https のページを Safari か Chrome で開いてください。");
    return;
  }
  toggleBtn.disabled = true;
  try {
    await listener.start();
  } catch (e) {
    const name = (e as DOMException)?.name;
    showError(
      name === "NotAllowedError"
        ? "マイクの使用が許可されませんでした。ブラウザの設定でこのサイトのマイクを「許可」にしてから、もう一度押してください。"
        : name === "NotFoundError"
          ? "マイクが見つかりませんでした。"
          : `マイクを開始できませんでした（${name ?? "不明なエラー"}）。`,
    );
    await listener.stop();
    toggleBtn.disabled = false;
    return;
  }
  running = true;
  toggleBtn.disabled = false;
  toggleBtn.textContent = "とめる";
  toggleBtn.classList.add("stop");
  statusEl.textContent = "聴いています";
  statusEl.classList.add("on");
  subEl.textContent = "声を出してください";
  await requestWakeLock();
  loop();
}

async function stop() {
  running = false;
  cancelAnimationFrame(rafId);
  await listener.stop();
  await wakeLock?.release().catch(() => {});
  wakeLock = null;
  recent = [];
  lastHeardAt = 0;
  render(null, Infinity);
  toggleBtn.textContent = "はじめる";
  toggleBtn.classList.remove("stop");
  statusEl.textContent = "停止中";
  statusEl.classList.remove("on");
}

toggleBtn.addEventListener("click", () => {
  if (running) void stop();
  else void start();
});

resetBtn.addEventListener("click", () => {
  lowest = null;
  highest = null;
  updateRangeText();
  graph.clear();
});

// 別のアプリに切り替えたらマイクを止める（電池とプライバシーのため）
document.addEventListener("visibilitychange", () => {
  if (document.hidden && running) void stop();
});

graph.draw(performance.now() / 1000);
