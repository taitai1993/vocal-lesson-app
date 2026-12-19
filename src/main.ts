import "./style.css";
import { PitchListener } from "./audio";
import { MeterMode } from "./meter";
import { RecordsView } from "./records";
import { ScaleMode } from "./scale";

// マイクは1つを画面どうしで共有する
const listener = new PitchListener();
const meter = new MeterMode(listener);
const scale = new ScaleMode(listener);
const records = new RecordsView();

const views = {
  meter: document.getElementById("view-meter")!,
  scale: document.getElementById("view-scale")!,
  records: document.getElementById("view-records")!,
};
const tabs = document.querySelectorAll<HTMLButtonElement>(".tab");

async function show(name: keyof typeof views) {
  // 画面を切り替えるときは、動いている練習を止める
  await meter.stop();
  await scale.stop();
  for (const [key, el] of Object.entries(views)) el.hidden = key !== name;
  tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.view === name)));
  if (name === "records") records.render(); // 表示したときに最新の記録で描き直す
  else localStorage.setItem("last-view", name);
}

tabs.forEach((t) => t.addEventListener("click", () => void show(t.dataset.view as keyof typeof views)));
void show(localStorage.getItem("last-view") === "scale" ? "scale" : "meter");

// 別のアプリに切り替えたらマイクを止める（電池とプライバシーのため）
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    void meter.stop();
    void scale.stop();
  }
});
