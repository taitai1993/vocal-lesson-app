// 自分で練習パターンを作る画面（鍵盤を押して音を並べる）

import {
  CUSTOM_MAX,
  CUSTOM_NAME_MAX,
  CUSTOM_NOTES_MAX,
  CUSTOM_NOTES_MIN,
  loadCustom,
  saveCustom,
  type Pattern,
} from "./patterns";
import { playNote } from "./synth";
import { $ } from "./util";

const NAMES = ["ド", "ド♯", "レ", "レ♯", "ミ", "ファ", "ファ♯", "ソ", "ソ♯", "ラ", "ラ♯", "シ", "高いド"];
const BLACK = new Set([1, 3, 6, 8, 10]);

export class PatternEditor {
  private box = $("editor");
  private nameEl = $<HTMLInputElement>("ed-name");
  private seqEl = $("ed-seq");
  private msgEl = $("ed-msg");
  private delBtn = $("ed-delete");
  private steps: number[] = [];
  private editing: Pattern | null = null;
  private ctx: AudioContext | null = null;

  /** 閉じたときに呼ばれる。保存したならそのパターンの id、消したなら null、何もしなかったなら undefined */
  onClose: (id: string | null | undefined) => void = () => {};
  /** お手本を鳴らす高さ */
  root: () => number = () => 60;

  constructor() {
    this.nameEl.maxLength = CUSTOM_NAME_MAX;
    const keys = $("ed-keys");
    let whites = 0;
    NAMES.forEach((name, step) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = BLACK.has(step) ? "key black" : "key";
      b.setAttribute("aria-label", name);
      if (BLACK.has(step)) b.style.left = `${(whites / 8) * 100}%`;
      else {
        b.textContent = name;
        whites++;
      }
      b.addEventListener("click", () => this.add(step));
      keys.append(b);
    });
    $("ed-back").addEventListener("click", () => {
      this.steps.pop();
      this.draw();
    });
    $("ed-play").addEventListener("click", () => this.play(this.steps));
    $("ed-save").addEventListener("click", () => this.save());
    $("ed-cancel").addEventListener("click", () => this.close(undefined));
    this.delBtn.addEventListener("click", () => {
      if (!this.editing || !confirm(`「${this.editing.name}」を消します。よろしいですか？（これまでの記録は残ります）`)) return;
      saveCustom(loadCustom().filter((p) => p.id !== this.editing!.id));
      this.close(null);
    });
  }

  get isOpen() {
    return !this.box.hidden;
  }

  open(p: Pattern | null) {
    this.editing = p;
    this.steps = p ? [...p.steps] : [];
    this.nameEl.value = p?.name ?? "";
    this.delBtn.hidden = !p;
    this.box.hidden = false;
    this.draw();
    this.box.scrollIntoView({ block: "start" });
  }

  close(result: string | null | undefined) {
    if (!this.isOpen) return;
    this.box.hidden = true;
    void this.ctx?.close();
    this.ctx = null;
    this.onClose(result);
  }

  private add(step: number) {
    this.play([step]);
    if (this.steps.length >= CUSTOM_NOTES_MAX) {
      this.msgEl.textContent = `音は${CUSTOM_NOTES_MAX}個までです。`;
      return;
    }
    this.steps.push(step);
    this.draw();
  }

  private play(steps: number[]) {
    void this.ctx?.close(); // 前の音が残っていたら止める
    const ctx = new AudioContext();
    this.ctx = ctx;
    void ctx.resume();
    steps.forEach((s, i) => playNote(ctx, this.root() + s, ctx.currentTime + 0.05 + i * 0.5, 0.48));
  }

  private draw() {
    this.msgEl.textContent = "";
    this.seqEl.replaceChildren(
      ...this.steps.map((s) => {
        const c = document.createElement("span");
        c.className = "chip";
        c.textContent = NAMES[s];
        return c;
      }),
    );
    if (!this.steps.length) this.seqEl.textContent = "下の鍵盤を押すと、ここに並びます";
  }

  private save() {
    const name = this.nameEl.value.trim();
    const list = loadCustom();
    let error = "";
    if (this.steps.length < CUSTOM_NOTES_MIN) error = `音を${CUSTOM_NOTES_MIN}個以上並べてください。`;
    else if (!name) error = "名前を付けてください。";
    else if (list.some((p) => p.name === name && p.id !== this.editing?.id)) error = "同じ名前のパターンがあります。別の名前にしてください。";
    else if (!this.editing && list.length >= CUSTOM_MAX) error = `作れるのは${CUSTOM_MAX}個までです。使わないものを消してから作ってください。`;
    if (error) {
      this.msgEl.textContent = error;
      return;
    }
    const p: Pattern = { id: this.editing?.id ?? `custom-${Date.now().toString(36)}`, name, steps: this.steps };
    saveCustom(this.editing ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]);
    this.close(p.id);
  }
}
