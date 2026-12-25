import "./style.css";
import { PitchListener } from "./audio";
import { LongToneMode } from "./longtone";
import { MeterMode } from "./meter";
import { currentPlan, isBeta, PLAN_INFO } from "./plans";
import { RangeCheckMode } from "./rangecheck";
import { RecordsView } from "./records";
import { ScaleMode } from "./scale";

// マイクは1つを画面どうしで共有する
const listener = new PitchListener();
const meter = new MeterMode(listener);
const scale = new ScaleMode(listener);
const longTone = new LongToneMode(listener);
const range = new RangeCheckMode(listener);
const records = new RecordsView();

// 音域チェックのおすすめを、音階練習とロングトーンに反映する
range.onApply = (p) => {
  scale.setRoot(p.scaleRoot);
  longTone.applyRecommended(p.longToneNote);
};

const VIEWS = {
  meter: "ピッチメーター",
  scale: "音階練習",
  longtone: "ロングトーン",
  range: "音域チェック",
  records: "練習の記録",
} as const;
type View = keyof typeof VIEWS;

const tabs = document.querySelectorAll<HTMLButtonElement>(".tab");
const title = document.getElementById("view-title")!;
const planChip = document.getElementById("plan-chip")!;
planChip.textContent = isBeta() ? "ベータ版・全機能" : `${PLAN_INFO[currentPlan()].name}プラン`;

async function stopAll() {
  await Promise.all([meter.stop(), scale.stop(), longTone.stop(), range.stop()]);
}

async function show(name: View) {
  await stopAll(); // 画面を切り替えるときは、動いている練習を止める
  for (const key of Object.keys(VIEWS)) document.getElementById(`view-${key}`)!.hidden = key !== name;
  tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.view === name)));
  title.textContent = VIEWS[name];
  if (name === "records") records.render(); // 表示したときに最新の記録で描き直す
  if (name === "scale") scale.applyPlan();
  if (name === "longtone") longTone.loadSettings();
  if (name === "range") range.refresh();
  localStorage.setItem("last-view", name);
}

tabs.forEach((t) => t.addEventListener("click", () => void show(t.dataset.view as View)));
const last = localStorage.getItem("last-view");
void show(last && last in VIEWS ? (last as View) : "meter");

// 別のアプリに切り替えたらマイクを止める（電池とプライバシーのため）
document.addEventListener("visibilitychange", () => {
  if (document.hidden) void stopAll();
});

// オフラインでも開けるようにする（公開版だけ。開発中は古い画面が残らないよう使わない）
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* 使えない環境では何もしない */
    });
  });
}
