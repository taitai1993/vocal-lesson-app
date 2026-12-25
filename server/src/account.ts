// アプリごとの「鍵」と「お客様番号」
// - 鍵：アプリが最初に作るランダムな文字列。本人の証明に使うので、サーバーには保存もログ出力もしない
// - お客様番号：鍵から計算した短い番号。人に見せてもよく、番号から鍵は逆算できない

import { createHash } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // まちがえやすい I L O U は使わない

export function accountNumber(authorization: string | undefined): string | null {
  const key = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization ?? "")?.[1];
  if (!key) return null;
  const hash = createHash("sha256").update(key).digest();
  const s = Array.from(hash.subarray(0, 12), (b) => ALPHABET[b % 32]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** 手入力された番号をそろえる（小文字・ハイフンなしでもよい） */
export function normalizeNumber(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}` : null;
}
