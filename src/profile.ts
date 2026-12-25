// 音域チェックの結果（声のプロフィール）。ほかの練習のおすすめ設定に使う

export interface VoiceProfile {
  low: number; // 出せた一番低い音（MIDI 番号）
  high: number; // 出せた一番高い音
  type: string; // 声の種類の目安
  scaleRoot: number; // 音階練習のおすすめのスタートの音
  longToneNote: number; // ロングトーンのおすすめの音
  at: string;
}

const KEY = "voice-profile";

export function loadProfile(): VoiceProfile | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") as VoiceProfile | null;
  } catch {
    return null;
  }
}

export function saveProfile(p: VoiceProfile) {
  localStorage.setItem(KEY, JSON.stringify(p));
}

// 声の種類ごとの、だいたいの音域（クラシックの目安。練習を始めたばかりの人は、これより狭いのがふつう）
const VOICE_TYPES = [
  { name: "バス（低い男声）", low: 40, high: 64 },
  { name: "バリトン（中くらいの男声）", low: 45, high: 69 },
  { name: "テノール（高い男声）", low: 48, high: 72 },
  { name: "アルト（低い女声）", low: 53, high: 77 },
  { name: "メゾソプラノ（中くらいの女声）", low: 57, high: 81 },
  { name: "ソプラノ（高い女声）", low: 60, high: 84 },
];

/** 出せた音域から、声のプロフィールを作る */
export function makeProfile(low: number, high: number): VoiceProfile {
  const mid = (low + high) / 2;
  const type = VOICE_TYPES.reduce((best, v) =>
    Math.abs((v.low + v.high) / 2 - mid) < Math.abs((best.low + best.high) / 2 - mid) ? v : best,
  ).name;
  // 5音スケール（スタート＋7半音）が、音域の端から少し余裕を持って収まるようにする
  const scaleRoot = Math.max(43, Math.min(72, Math.min(low + 3, high - 9)));
  // ロングトーンは、楽に出せる真ん中より少し下
  const longToneNote = Math.round(low + (high - low) * 0.4);
  return { low, high, type, scaleRoot, longToneNote, at: new Date().toISOString() };
}
