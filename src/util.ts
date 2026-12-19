// いくつかの画面で共通に使う小さな関数

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

type WakeLockSentinelLike = { release(): Promise<void> };
let wakeLock: WakeLockSentinelLike | null = null;

/** 練習中に画面が自動で消えないようにする（対応していない端末では何もしない） */
export async function keepScreenOn(on: boolean) {
  try {
    if (on) {
      const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> } };
      wakeLock = (await nav.wakeLock?.request("screen")) ?? null;
    } else {
      await wakeLock?.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}

/** マイク開始に失敗したときの日本語メッセージ */
export function micErrorMessage(e: unknown): string {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return "このブラウザではマイクが使えません。https のページを Safari か Chrome で開いてください。";
  }
  const name = (e as DOMException)?.name;
  if (name === "NotAllowedError") {
    return "マイクの使用が許可されませんでした。ブラウザの設定でこのサイトのマイクを「許可」にしてから、もう一度押してください。";
  }
  if (name === "NotFoundError") return "マイクが見つかりませんでした。";
  return `マイクを開始できませんでした（${name ?? "不明なエラー"}）。`;
}
