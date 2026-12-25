// ファイルの共有と、SNSに載せる結果画像づくり

import { labelJa } from "./notes";

/** スマホなら共有メニューを開き、使えなければダウンロードする */
export async function shareOrDownload(file: File, title: string): Promise<"shared" | "downloaded" | "cancelled"> {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return "shared";
    } catch (e) {
      if ((e as Error).name === "AbortError") return "cancelled";
      // 共有できなかったときはダウンロードに切り替える
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "downloaded";
}

export interface ShareCard {
  label: string; // 例：音域チェック
  main: string; // 例：ラ2 〜 ミ5
  unit?: string; // 例：点
  sub: string[]; // 補足（2行まで）
  keys?: { low: number; high: number }; // 鍵盤に色を付ける範囲
  chips?: { text: string; color: string }[]; // 1音ごとの結果
}

const SIZE = 1080;
const FONT = 'system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif';
const BLACK = new Set([1, 3, 6, 8, 10]);

/** 枠に入るまで文字を小さくして、中央に描く */
function centerText(ctx: CanvasRenderingContext2D, text: string, y: number, size: number, weight: number, color: string, maxW = SIZE - 160) {
  let s = size;
  do {
    ctx.font = `${weight} ${s}px ${FONT}`;
    s -= 4;
  } while (ctx.measureText(text).width > maxW && s > 20);
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.fillText(text, SIZE / 2, y);
}

/** 鍵盤を描き、出せた音の範囲に色を付ける */
function drawKeys(ctx: CanvasRenderingContext2D, low: number, high: number, top: number) {
  // 端が白鍵になるよう、ドから始めてシで終わる範囲に広げる
  const from = Math.floor(low / 12) * 12;
  const to = Math.floor(high / 12) * 12 + 11;
  const whites: number[] = [];
  for (let m = from; m <= to; m++) if (!BLACK.has(m % 12)) whites.push(m);
  const left = 90;
  const w = (SIZE - left * 2) / whites.length;
  const h = 210;
  const inRange = (m: number) => m >= low && m <= high;
  whites.forEach((m, i) => {
    ctx.fillStyle = inRange(m) ? "#818cf8" : "#cbd5e1";
    ctx.beginPath();
    ctx.roundRect(left + i * w + 1.5, top, w - 3, h, [0, 0, 6, 6]);
    ctx.fill();
  });
  whites.forEach((m, i) => {
    if (!BLACK.has((m + 1) % 12) || m + 1 > to) return;
    ctx.fillStyle = inRange(m + 1) ? "#4338ca" : "#1e293b";
    ctx.beginPath();
    ctx.roundRect(left + (i + 1) * w - w * 0.3, top, w * 0.6, h * 0.6, [0, 0, 5, 5]);
    ctx.fill();
  });
  // 両端の音の名前
  ctx.font = `700 34px ${FONT}`;
  ctx.fillStyle = "#c7d2fe";
  const xOf = (m: number) => {
    const i = whites.findIndex((x) => x >= m);
    return left + (BLACK.has(m % 12) ? i * w : (i + 0.5) * w);
  };
  ctx.textAlign = "center";
  ctx.fillText(labelJa(low), Math.max(left + 30, xOf(low)), top + h + 48);
  ctx.fillText(labelJa(high), Math.min(SIZE - left - 30, xOf(high)), top + h + 48);
}

function drawChips(ctx: CanvasRenderingContext2D, chips: { text: string; color: string }[], top: number) {
  const perRow = 8;
  const w = 104;
  const h = 64;
  const gap = 10;
  for (let r = 0; r * perRow < chips.length; r++) {
    const row = chips.slice(r * perRow, (r + 1) * perRow);
    let x = (SIZE - (row.length * w + (row.length - 1) * gap)) / 2;
    const y = top + r * (h + gap);
    for (const c of row) {
      ctx.fillStyle = c.color;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 32);
      ctx.fill();
      ctx.fillStyle = "#0f172a";
      ctx.font = `700 30px ${FONT}`;
      ctx.textAlign = "center";
      ctx.fillText(c.text, x + w / 2, y + 43);
      x += w + gap;
    }
  }
}

export function drawCard(card: ShareCard): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;
  const bg = ctx.createLinearGradient(0, 0, SIZE, SIZE);
  bg.addColorStop(0, "#1e1b4b");
  bg.addColorStop(1, "#0f172a");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, SIZE, SIZE);

  centerText(ctx, card.label, 150, 46, 700, "#a5b4fc");
  centerText(ctx, card.main + (card.unit ?? ""), 350, 170, 800, "#f1f5f9");
  card.sub.slice(0, 2).forEach((s, i) => centerText(ctx, s, 450 + i * 64, 44, 700, "#cbd5e1"));
  if (card.keys) drawKeys(ctx, card.keys.low, card.keys.high, 610);
  if (card.chips) drawChips(ctx, card.chips, 610);
  centerText(ctx, "🎤 ボイトレ", 1000, 40, 700, "#94a3b8");
  return canvas;
}

/** 結果の画像を作って共有する */
export async function shareCard(card: ShareCard) {
  const blob = await new Promise<Blob | null>((r) => drawCard(card).toBlob(r, "image/png"));
  if (!blob) return;
  await shareOrDownload(new File([blob], "voitore-result.png", { type: "image/png" }), "ボイトレの結果");
}
