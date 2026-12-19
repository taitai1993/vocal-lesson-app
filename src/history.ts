// 練習記録の保存（スマホのブラウザ内 = localStorage に保存。サーバーには送らない）

const KEY = "history-v1";
const MAX_RECORDS = 1000;

export interface ScaleRecord {
  type: "scale";
  at: string; // 練習した日時（ISO 形式）
  pattern: string; // パターン名
  root: number; // スタートの音（MIDI 番号）
  score: number;
  notes: { target: number; cents: number | null; score: number }[];
}

export interface RangeRecord {
  type: "range";
  at: string;
  low: number; // MIDI 番号
  high: number;
}

export type PracticeRecord = ScaleRecord | RangeRecord;

export function loadHistory(): PracticeRecord[] {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(data) ? (data as PracticeRecord[]) : [];
  } catch {
    return [];
  }
}

export function addRecord(rec: PracticeRecord) {
  const all = loadHistory();
  all.push(rec);
  localStorage.setItem(KEY, JSON.stringify(all.slice(-MAX_RECORDS)));
}

export function clearHistory() {
  localStorage.removeItem(KEY);
}

/** 日付ごとにまとめるためのキー（端末の時刻で "2026-12-19"） */
export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
