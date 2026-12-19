// 音名と周波数の変換まわり

const NAMES_JA = ["ド", "ド♯", "レ", "レ♯", "ミ", "ファ", "ファ♯", "ソ", "ソ♯", "ラ", "ラ♯", "シ"];
const NAMES_EN = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];

/** 周波数(Hz) → MIDI ノート番号（小数つき）。A4 = 440Hz = 69 */
export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

export interface NoteInfo {
  midi: number; // 一番近い半音（整数）
  cents: number; // その半音からのずれ（-50〜+50）
  ja: string; // 例: "ラ"
  en: string; // 例: "A"
  octave: number; // 例: 4（中央のド = ド4）
}

export function noteInfo(midiFloat: number): NoteInfo {
  const midi = Math.round(midiFloat);
  const cents = (midiFloat - midi) * 100;
  const pc = ((midi % 12) + 12) % 12;
  return {
    midi,
    cents,
    ja: NAMES_JA[pc],
    en: NAMES_EN[pc],
    octave: Math.floor(midi / 12) - 1,
  };
}

/** "ラ4" のような表記 */
export function labelJa(midi: number): string {
  const n = noteInfo(midi);
  return `${n.ja}${n.octave}`;
}

/** 白鍵（♯なし）かどうか。グラフの目盛り表示に使う */
export function isNatural(midi: number): boolean {
  return !NAMES_EN[((midi % 12) + 12) % 12].includes("♯");
}
