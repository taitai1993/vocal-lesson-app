// このアプリの「鍵」。残り回数と追加チケットをサーバーで見分けるために使う
// 名前やメールアドレスは使わず、最初に作るランダムな文字列だけで見分ける

const KEY = "account-key";
const FORMAT = /^[A-Za-z0-9_-]{43}$/;

export const validKey = (v: unknown): v is string => typeof v === "string" && FORMAT.test(v);

export function accountKey(): string {
  const saved = localStorage.getItem(KEY);
  if (validKey(saved)) return saved;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  localStorage.setItem(KEY, key);
  return key;
}

/** まだ鍵を作っていなければ null（バックアップ用） */
export function savedKey(): string | null {
  const v = localStorage.getItem(KEY);
  return validKey(v) ? v : null;
}

export function restoreKey(key: string) {
  localStorage.setItem(KEY, key);
}
