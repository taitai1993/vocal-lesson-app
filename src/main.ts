import "./style.css";
import { PitchListener } from "./audio";
import { BENEFITS, renderWhy } from "./benefits";
import { setupInstall } from "./install";
import { LongToneMode } from "./longtone";
import { MeterMode } from "./meter";
import { onRecordAdded } from "./history";
import { currentPlan, isBeta, PLAN_INFO } from "./plans";
import { RangeCheckMode } from "./rangecheck";
import { RecordsView } from "./records";
import { ScaleMode } from "./scale";
import { type Task } from "./today";
import { TodayView } from "./todayview";
import { $ } from "./util";

// マイクは1つを画面どうしで共有する
const listener = new PitchListener();
const meter = new MeterMode(listener);
const scale = new ScaleMode(listener);
const longTone = new LongToneMode(listener);
const range = new RangeCheckMode(listener);
const records = new RecordsView();
const today = new TodayView();

// 音域チェックのおすすめを、音階練習とロングトーンに反映する
range.onApply = (p) => {
  scale.setRoot(p.scaleRoot);
  longTone.applyRecommended(p.longToneNote);
};

const VIEWS = {
  today: "今日の練習",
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

// 今日のメニューから練習を始めたときだけ、終わったあとに「次へ」を出す
const nextBar = document.getElementById("next-bar") as HTMLButtonElement;
let guided = false;
let nextTask: Task | null = null;

async function openTask(task: Task) {
  if (task.kind === "scale") scale.setup(task.patternId, task.root);
  await show(task.kind);
  guided = true;
}

today.onOpen = (task) => void openTask(task);
document.getElementById("today-range")!.addEventListener("click", () => void show("range"));
$("after-records").addEventListener("click", () => void show("records"));
nextBar.addEventListener("click", async () => {
  if (nextTask) return openTask(nextTask);
  await show("today");
  $("after").scrollIntoView({ block: "start" }); // メニューの下にある「このあとは？」をすぐ見せる
});

onRecordAdded(() => {
  if (!guided) return;
  const tasks = today.menu();
  const left = tasks.filter((t) => !t.done);
  nextTask = left[0] ?? null;
  nextBar.textContent = nextTask
    ? `今日のメニュー ${tasks.length - left.length}/${tasks.length}　次：${nextTask.title} →`
    : "🎉 今日のメニュー完了！　このあとは？ →";
  nextBar.hidden = false;
});

async function show(name: View) {
  guided = false;
  nextBar.hidden = true;
  await stopAll(); // 画面を切り替えるときは、動いている練習を止める
  for (const key of Object.keys(VIEWS)) document.getElementById(`view-${key}`)!.hidden = key !== name;
  tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.view === (name === "range" ? "today" : name))));
  title.textContent = VIEWS[name];
  if (name === "today") today.render();
  if (name === "records") records.render(); // 表示したときに最新の記録で描き直す
  if (name === "scale") scale.applyPlan();
  if (name === "longtone") longTone.loadSettings();
  if (name === "range") range.refresh();
}

tabs.forEach((t) => t.addEventListener("click", () => void show(t.dataset.view as View)));
setupInstall();
renderWhy($("rc-why"), BENEFITS.range, "このチェックをすると");
$("meter-why").textContent = `🎯 ${BENEFITS.meter.gain}がつきます`;
void show("today"); // 開いたらまず、今日やることを見せる

// 別のアプリに切り替えたらマイクを止める（電池とプライバシーのため）
document.addEventListener("visibilitychange", () => {
  if (document.hidden) void stopAll();
  else if (!document.getElementById("view-today")!.hidden) today.render(); // 日付が変わっていたら新しいメニューにする
});

// オフラインでも開けるようにする（公開版だけ。開発中は古い画面が残らないよう使わない）
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* 使えない環境では何もしない */
    });
  });
}
