// AI講評の残り回数と追加チケット。数えているのはサーバーで、ここでは受け取って表示するだけ

import { TICKET_PACKS } from "./plans";

/** サーバーが返す残り回数（server/src/ledger.ts の Quota と同じ形） */
export interface Quota {
  plan: { left: number; limit: number; per: "day" | "month" };
  tickets: number;
  ticketsExpireAt: string | null;
  weeklyNextAt: string | null;
  number: string; // お客様番号
}

const LAST = "last-quota";

/** 最後に受け取った残り回数を覚えておく（復元のときに、買ったチケットを消さないため） */
export function rememberQuota(q: Quota) {
  localStorage.setItem(LAST, JSON.stringify({ tickets: q.tickets }));
}

export function lastKnownTickets(): number {
  try {
    return Number(JSON.parse(localStorage.getItem(LAST) ?? "{}").tickets) || 0;
  } catch {
    return 0;
  }
}

export const forgetQuota = () => localStorage.removeItem(LAST);

export const periodName = (q: Quota) => (q.plan.per === "day" ? "今日" : "今月");

/** サーバーが日本時間で区切っているので、端末の設定によらず日本時間の日付で出す */
export const jpDate = (iso: string, year = false) =>
  new Date(iso).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", ...(year ? { year: "numeric" } : {}) });

export const ticketText = (q: Quota) => {
  if (!q.tickets) return "なし";
  return `${q.tickets}回${q.ticketsExpireAt ? `（最短 ${jpDate(q.ticketsExpireAt, true)} まで）` : ""}`;
};

/** 追加チケットの売り場。支払い方法が決まるまでは「準備中」と出す */
export function renderShop(el: HTMLElement) {
  const head = document.createElement("p");
  head.className = "shop-head";
  head.textContent = "🎟 追加チケット（販売は準備中です）";
  const packs = document.createElement("div");
  packs.className = "packs";
  packs.append(
    ...TICKET_PACKS.map((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pack";
      b.disabled = true;
      const n = document.createElement("strong");
      n.textContent = `${p.count}回`;
      const price = document.createElement("small");
      price.textContent = `${p.price}円（予定）`;
      b.append(n, price);
      return b;
    }),
  );
  el.replaceChildren(head, packs);
}
