// 記録のバックアップ（ファイルに書き出す）と復元（ファイルから読み込む）
// 機種変更やブラウザのデータ削除に備えるため。ファイルはこのスマホに保存され、どこにも送らない

import { loadHistory, saveHistory, type PracticeRecord } from "./history";
import { loadProfile, saveProfile, type VoiceProfile } from "./profile";

const APP_ID = "vocal-lesson-app";

interface BackupFile {
  app: typeof APP_ID;
  version: 1;
  exportedAt: string;
  history: PracticeRecord[];
  profile: VoiceProfile | null;
}

export async function exportBackup(): Promise<"shared" | "downloaded" | "cancelled"> {
  const data: BackupFile = {
    app: APP_ID,
    version: 1,
    exportedAt: new Date().toISOString(),
    history: loadHistory(),
    profile: loadProfile(),
  };
  const d = new Date();
  const name = `voitore-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });

  // スマホでは「共有」メニューから「ファイルに保存」などを選べるようにする
  const file = new File([blob], name, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "ボイトレの記録" });
      return "shared";
    } catch (e) {
      if ((e as Error).name === "AbortError") return "cancelled";
      // 共有できなかったときはダウンロードに切り替える
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "downloaded";
}

// ───────── 読み込み：形が正しい記録だけを取り込む ─────────

const isInt = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isMidi = (v: unknown) => isInt(v, 24, 108);
const isScore = (v: unknown) => isInt(v, 0, 100);
const isCents = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1200);
const isDate = (v: unknown) => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));

export function validRecord(r: unknown): r is PracticeRecord {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  if (!isDate(x.at)) return false;
  switch (x.type) {
    case "scale":
      return (
        typeof x.pattern === "string" &&
        x.pattern.length <= 100 &&
        isMidi(x.root) &&
        isScore(x.score) &&
        Array.isArray(x.notes) &&
        x.notes.length <= 30 &&
        x.notes.every((n: Record<string, unknown>) => n && isMidi(n.target) && isCents(n.cents) && isScore(n.score))
      );
    case "range":
      return isMidi(x.low) && isMidi(x.high);
    case "longtone":
      return (
        isMidi(x.target) &&
        isInt(x.seconds, 1, 120) &&
        isScore(x.score) &&
        isScore(x.accuracy) &&
        isScore(x.stability) &&
        isScore(x.sustain) &&
        isCents(x.drift)
      );
    default:
      return false;
  }
}

function validProfile(p: unknown): p is VoiceProfile {
  if (!p || typeof p !== "object") return false;
  const x = p as Record<string, unknown>;
  return isMidi(x.low) && isMidi(x.high) && isMidi(x.scaleRoot) && isMidi(x.longToneNote) && typeof x.type === "string" && x.type.length <= 50 && isDate(x.at);
}

/** バックアップを読み込んで、今の記録に足す（同じ記録は二重にしない）。足した件数を返す */
export async function importBackup(file: File): Promise<number> {
  if (file.size > 5_000_000) throw new Error("ファイルが大きすぎます。");
  let data: Partial<BackupFile>;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error("このファイルは読み込めませんでした。書き出したバックアップのファイルを選んでください。");
  }
  if (data?.app !== APP_ID || !Array.isArray(data.history)) {
    throw new Error("このアプリのバックアップではないようです。");
  }
  const current = loadHistory();
  const seen = new Set(current.map((r) => `${r.type}|${r.at}`));
  const added = data.history.filter(validRecord).filter((r) => {
    const k = `${r.type}|${r.at}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  saveHistory([...current, ...added]);

  const now = loadProfile();
  if (validProfile(data.profile) && (!now || data.profile.at > now.at)) saveProfile(data.profile);
  return added.length;
}
