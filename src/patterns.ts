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
  if (name.startsWith(CUSTOM_PREFIX)) return "custom";
  return PATTERNS.find((p) => p.name === name)?.id ?? null;
}

// ───────── 自分で作った練習パターン（このスマホに保存） ─────────

const CUSTOM_KEY = "custom-patterns";
const CUSTOM_PREFIX = "自作："; // 記録に残す名前に付ける。もとからあるパターンと同じ名前でも区別できる
export const CUSTOM_MAX = 10; // 作れる数
export const CUSTOM_NOTES_MIN = 2;
export const CUSTOM_NOTES_MAX = 16; // 1つのパターンの音の数
export const CUSTOM_STEP_MAX = 12; // スタートの音から1オクターブ上まで
export const CUSTOM_NAME_MAX = 20;

/** 保存できる形かを確かめる（バックアップの読み込みでも使う） */
export function validCustom(p: unknown): p is Pattern {
  if (!p || typeof p !== "object") return false;
  const x = p as Record<string, unknown>;
  return (
    typeof x.id === "string" &&
    /^custom-[a-z0-9]{1,20}$/.test(x.id) &&
    typeof x.name === "string" &&
    x.name.trim().length > 0 &&
    x.name.length <= CUSTOM_NAME_MAX &&
    Array.isArray(x.steps) &&
    x.steps.length >= CUSTOM_NOTES_MIN &&
    x.steps.length <= CUSTOM_NOTES_MAX &&
    x.steps.every((s) => Number.isInteger(s) && s >= 0 && s <= CUSTOM_STEP_MAX)
  );
}

export function loadCustom(): Pattern[] {
  try {
    const v = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter(validCustom).slice(0, CUSTOM_MAX) : [];
  } catch {
    return [];
  }
}

export function saveCustom(list: Pattern[]) {
  localStorage.setItem(CUSTOM_KEY, JSON.stringify(list.slice(0, CUSTOM_MAX)));
}

export const isCustomId = (id: string) => id.startsWith("custom-");

/** 記録に残す名前 */
export const recordName = (p: Pattern) => (isCustomId(p.id) ? CUSTOM_PREFIX + p.name : p.name);

/** 画面に出す短い名前（もとからあるパターンの（ドレミ…）の説明を省く） */
export const shortName = (recorded: string) => (recorded.startsWith(CUSTOM_PREFIX) ? recorded : recorded.replace(/（.*）/, ""));

/** AIのサーバーに送る種類。自作の名前は自由に書けるので送らない */
export const serverPatternId = (id: string) => (isCustomId(id) ? "custom" : id);
