// AI講評の回数の計算（プランの回数と、追加チケット）
// データベースに触らない計算だけを集めてあるので、自動テストで確かめられる

export type Plan = "free" | "light" | "standard" | "premium";
export type Kind = "advice" | "weekly";

/** プランに含まれる講評の回数。アプリの料金表（src/plans.ts）を変えたらここも合わせる */
export const PLAN_LIMIT: Record<Plan, { per: "day" | "month"; count: number; weekly: boolean }> = {
  free: { per: "month", count: 3, weekly: false },
  light: { per: "month", count: 10, weekly: false },
  standard: { per: "day", count: 1, weekly: true },
  premium: { per: "day", count: 3, weekly: true },
};

const WEEKLY_DAYS = 7; // 週間レポートは7日に1回
// 追加チケットの有効期限。6か月を超えると資金決済法の「前払式支払手段」にあたる可能性があるため、必ず6か月未満にする
export const TICKET_DAYS = 180;
const DAY = 86_400_000;

/** まとめて買ったチケットの1束 */
export interface Lot {
  id: string; // 受付番号（同じ支払いで二重に付けないため）
  left: number;
  expiresAt: number; // ミリ秒
}

export interface Account {
  plan?: Plan;
  day: string; // dayCount を数えた日（日本時間）
  dayCount: number;
  month: string;
  monthCount: number;
  weeklyAt: number | null; // 最後にプランの分で週間レポートを作った日時
  lots: Lot[];
}

export const emptyAccount = (): Account => ({ day: "", dayCount: 0, month: "", monthCount: 0, weeklyAt: null, lots: [] });

/** 日本時間の日付（"2026-12-25"） */
export const jstDay = (now: number) => new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);

/** 日本時間で数えて、最後のレポートから7日後の0時 */
function weeklyNextAt(a: Account): number | null {
  return a.weeklyAt === null ? null : Date.parse(`${jstDay(a.weeklyAt)}T00:00:00+09:00`) + WEEKLY_DAYS * DAY;
}

const liveLots = (a: Account, now: number) => a.lots.filter((l) => l.left > 0 && l.expiresAt > now).sort((x, y) => x.expiresAt - y.expiresAt);

function planLeft(a: Account, plan: Plan, now: number): number {
  const { per, count } = PLAN_LIMIT[plan];
  const today = jstDay(now);
  const used = per === "day" ? (a.day === today ? a.dayCount : 0) : a.month === today.slice(0, 7) ? a.monthCount : 0;
  return Math.max(0, count - used);
}

export interface Quota {
  plan: { left: number; limit: number; per: "day" | "month" };
  tickets: number;
  ticketsExpireAt: string | null; // 一番早く切れるチケットの期限
  weeklyNextAt: string | null; // 次にプランの分で週間レポートを作れる日時（今すぐ作れるなら null）
}

export function quotaOf(a: Account, defaultPlan: Plan, now: number): Quota {
  const plan = a.plan ?? defaultPlan;
  const lots = liveLots(a, now);
  const next = weeklyNextAt(a);
  return {
    plan: { left: planLeft(a, plan, now), limit: PLAN_LIMIT[plan].count, per: PLAN_LIMIT[plan].per },
    tickets: lots.reduce((s, l) => s + l.left, 0),
    ticketsExpireAt: lots.length ? new Date(lots[0].expiresAt).toISOString() : null,
    weeklyNextAt: next !== null && next > now ? new Date(next).toISOString() : null,
  };
}

/** 1回分を先に差し引いた記録。AIの呼び出しに失敗したら、これを使って元に戻す */
export interface Hold {
  kind: Kind;
  source: "plan" | "ticket";
  day: string;
  lotId?: string;
  prevWeeklyAt?: number | null;
}

export type Taken = { ok: true; account: Account; hold: Hold } | { ok: false; reason: "limit" | "not_in_plan" };

/**
 * 1回分を差し引く。まずプランの分から使い、なくなっていて useTicket のときだけチケットを使う
 * （本人が「チケットを使う」を選んでいないのに、買った分が減ることはない）
 */
export function take(a: Account, kind: Kind, useTicket: boolean, defaultPlan: Plan, now: number): Taken {
  const plan = a.plan ?? defaultPlan;
  const day = jstDay(now);
  const month = day.slice(0, 7);
  if (kind === "weekly" && !PLAN_LIMIT[plan].weekly) return { ok: false, reason: "not_in_plan" };

  if (kind === "weekly") {
    const next = weeklyNextAt(a);
    if (next === null || next <= now) {
      return { ok: true, account: { ...a, weeklyAt: now }, hold: { kind, source: "plan", day, prevWeeklyAt: a.weeklyAt } };
    }
  } else if (planLeft(a, plan, now) > 0) {
    return {
      ok: true,
      account: {
        ...a,
        day,
        dayCount: (a.day === day ? a.dayCount : 0) + 1,
        month,
        monthCount: (a.month === month ? a.monthCount : 0) + 1,
      },
      hold: { kind, source: "plan", day },
    };
  }

  const lot = liveLots(a, now)[0]; // 期限の近いものから使う
  if (!useTicket || !lot) return { ok: false, reason: "limit" };
  return {
    ok: true,
    account: { ...a, lots: a.lots.map((l) => (l.id === lot.id ? { ...l, left: l.left - 1 } : l)) },
    hold: { kind, source: "ticket", day, lotId: lot.id },
  };
}

/** 差し引いた1回分を戻す */
export function giveBack(a: Account, hold: Hold): Account {
  if (hold.source === "ticket") return { ...a, lots: a.lots.map((l) => (l.id === hold.lotId ? { ...l, left: l.left + 1 } : l)) };
  if (hold.kind === "weekly") return { ...a, weeklyAt: hold.prevWeeklyAt ?? null };
  // 待っている間に日や月が変わっていたら、数え直しが済んでいるので戻さない
  return {
    ...a,
    dayCount: a.day === hold.day ? Math.max(0, a.dayCount - 1) : a.dayCount,
    monthCount: a.month === hold.day.slice(0, 7) ? Math.max(0, a.monthCount - 1) : a.monthCount,
  };
}

/** 追加チケットを付ける。期限切れからしばらくたった束は、ここで片付ける */
export function addTickets(a: Account, receiptId: string, count: number, now: number): Account {
  return {
    ...a,
    lots: [...a.lots.filter((l) => l.expiresAt > now - 30 * DAY), { id: receiptId, left: count, expiresAt: now + TICKET_DAYS * DAY }],
  };
}
