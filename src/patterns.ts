// 音階練習のパターン

export interface Pattern {
  id: string;
  name: string;
  steps: number[]; // スタートの音からの半音数
}

export const PATTERNS: Pattern[] = [
  { id: "five", name: "5音スケール（ドレミファソファミレド）", steps: [0, 2, 4, 5, 7, 5, 4, 2, 0] },
  { id: "three", name: "3音スケール（ドレミレド）", steps: [0, 2, 4, 2, 0] },
  { id: "arpeggio", name: "アルペジオ（ドミソミド）", steps: [0, 4, 7, 4, 0] },
  { id: "octave", name: "1オクターブ（ド〜高いド〜ド）", steps: [0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5, 4, 2, 0] },
];

// 苦手な音の集中練習：記録から自動で作る（スタートの音は使わない）
export const WEAK_ID = "weak";
export const WEAK_NAME = "苦手な音の集中練習（記録から自動作成）";

/** 記録に保存したパターン名から、パターンの ID を探す */
export function patternIdFromName(name: string): string | null {
  if (name === WEAK_NAME) return WEAK_ID;
  return PATTERNS.find((p) => p.name === name)?.id ?? null;
}
