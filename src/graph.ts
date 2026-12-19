import { isNatural, labelJa } from "./notes";

interface Point {
  t: number; // 秒
  midi: number | null;
}

const WINDOW_SEC = 8; // 画面に表示する秒数
const SPAN = 14; // 縦軸に表示する半音の数
const LABEL_W = 46; // 左側の音名ラベルの幅(px)

export function accuracyColor(cents: number): string {
  const a = Math.abs(cents);
  if (a <= 10) return "#34d399"; // 緑：ぴったり
  if (a <= 25) return "#fbbf24"; // 黄：少しずれ
  return "#f87171"; // 赤：ずれている
}

/** 歌った音程を横スクロールの線グラフで描く */
export class PitchGraph {
  private points: Point[] = [];
  private center = 60; // 縦軸の中心（ド4）
  private ctx: CanvasRenderingContext2D;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  push(t: number, midi: number | null) {
    this.points.push({ t, midi });
    const cutoff = t - WINDOW_SEC - 1;
    while (this.points.length && this.points[0].t < cutoff) this.points.shift();
  }

  clear() {
    this.points = [];
  }

  draw(now: number) {
    const ctx = this.ctx;
    const w = this.canvas.getBoundingClientRect().width;
    const h = this.canvas.getBoundingClientRect().height;
    ctx.clearRect(0, 0, w, h);

    // 縦軸の中心を、最近歌った音の中央値にゆっくり合わせる
    const recent = this.points
      .filter((p) => p.midi !== null && p.t > now - WINDOW_SEC)
      .map((p) => p.midi as number)
      .sort((a, b) => a - b);
    if (recent.length > 5) {
      const target = recent[Math.floor(recent.length / 2)];
      this.center += (target - this.center) * 0.04;
    }
    const top = this.center + SPAN / 2;
    const bottom = this.center - SPAN / 2;
    const y = (m: number) => (h * (top - m)) / SPAN;
    const x = (t: number) => LABEL_W + (w - LABEL_W) * (1 - (now - t) / WINDOW_SEC);

    // 半音ごとの横線と音名
    ctx.font = "12px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    for (let m = Math.ceil(bottom); m <= Math.floor(top); m++) {
      const yy = y(m);
      const natural = isNatural(m);
      const isC = ((m % 12) + 12) % 12 === 0;
      ctx.strokeStyle = isC ? "rgba(255,255,255,0.28)" : natural ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.05)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(LABEL_W, yy);
      ctx.lineTo(w, yy);
      ctx.stroke();
      if (natural) {
        ctx.fillStyle = isC ? "rgba(255,255,255,0.85)" : "rgba(255,255,255,0.5)";
        ctx.fillText(labelJa(m), 6, yy);
      }
    }

    // 歌った音程の線（ずれの大きさで色分け）
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    let prev: Point | null = null;
    for (const p of this.points) {
      if (p.midi === null) {
        prev = null;
        continue;
      }
      const cents = (p.midi - Math.round(p.midi)) * 100;
      ctx.strokeStyle = accuracyColor(cents);
      ctx.beginPath();
      // 音が飛んだ所は縦線でつながず、すき間にする
      if (prev && prev.midi !== null && p.t - prev.t < 0.15 && Math.abs(p.midi - prev.midi) < 1) {
        ctx.moveTo(x(prev.t), y(prev.midi));
      } else {
        ctx.moveTo(x(p.t) - 0.5, y(p.midi));
      }
      ctx.lineTo(x(p.t), y(p.midi));
      ctx.stroke();
      prev = p;
    }
  }
}
