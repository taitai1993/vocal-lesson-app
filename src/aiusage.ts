// AI講評の回数の管理（プランごとの上限）
// 回数はこのスマホの中に記録しているだけなので、目安の制限。
// 有料化してログインを付けたら、サーバー側でも同じ上限を必ず確かめる。

import { dayKey } from "./history";
import { AI_LIMIT, currentPlan, type Plan } from "./plans";

const KEY = "ai-usage";
export const WEEKLY_INTERVAL_DAYS = 7; // 週間レポートは7日に1回

function loadUses(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export interface Quota {
  left: number;
  limit: number;
  unit: "今日" | "今月";
}

/** 残り回数を数える */
export function quotaFor(plan: Plan, uses: string[], now = new Date()): Quota {
  const { perDay, perMonth } = AI_LIMIT[plan];
  const today = dayKey(now.toISOString());
  if (perDay !== undefined) {
    const used = uses.filter((u) => dayKey(u) === today).length;
    return { left: Math.max(0, perDay - used), limit: perDay, unit: "今日" };
  }
  const limit = perMonth ?? 0;
  const used = uses.filter((u) => dayKey(u).slice(0, 7) === today.slice(0, 7)).length;
  return { left: Math.max(0, limit - used), limit, unit: "今月" };
}

export const aiQuota = (): Quota => quotaFor(currentPlan(), loadUses());

/** 講評を受け取れたときだけ1回と数える（失敗した分は数えない） */
export function countAiUse() {
  // 数えるのに必要なのは今月分だけなので、古いものは捨てる
  localStorage.setItem(KEY, JSON.stringify([...loadUses(), new Date().toISOString()].slice(-100)));
}

/** 次に週間レポートを作れる日。今すぐ作れるなら null */
export function nextWeeklyDate(lastAt: string | null, now = new Date()): Date | null {
  if (!lastAt) return null;
  const next = new Date(lastAt);
  next.setHours(0, 0, 0, 0);
  next.setDate(next.getDate() + WEEKLY_INTERVAL_DAYS);
  return next.getTime() > now.getTime() ? next : null;
}
