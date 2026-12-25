import { describe, expect, it } from "vitest";
import { accountNumber, normalizeNumber } from "../src/account.js";
import { addTickets, emptyAccount, giveBack, jstDay, quotaOf, take, TICKET_DAYS, type Account, type Hold, type Kind, type Plan } from "../src/ledger.js";

const at = (s: string) => Date.parse(`${s}+09:00`);
const now = at("2026-12-25T20:00:00");
const DAY = 86_400_000;

function use(a: Account, opt: { kind?: Kind; ticket?: boolean; plan?: Plan; now?: number } = {}): { a: Account; hold: Hold } {
  const t = take(a, opt.kind ?? "advice", opt.ticket ?? false, opt.plan ?? "standard", opt.now ?? now);
  if (!t.ok) throw new Error(t.reason);
  return { a: t.account, hold: t.hold };
}
const refused = (a: Account, opt: { kind?: Kind; ticket?: boolean; plan?: Plan; now?: number } = {}) => {
  const t = take(a, opt.kind ?? "advice", opt.ticket ?? false, opt.plan ?? "standard", opt.now ?? now);
  return t.ok ? null : t.reason;
};

describe("プランの回数", () => {
  it("スタンダードは1日1回。日本時間の0時に戻る", () => {
    const { a } = use(emptyAccount(), { now: at("2026-12-25T23:59:00") });
    expect(refused(a, { now: at("2026-12-25T23:59:59") })).toBe("limit");
    expect(refused(a, { now: at("2026-12-26T00:00:00") })).toBeNull();
  });
  it("無料は月3回。翌月に戻る", () => {
    let a = emptyAccount();
    for (const d of ["01", "02", "30"]) a = use(a, { plan: "free", now: at(`2026-12-${d}T10:00:00`) }).a;
    expect(refused(a, { plan: "free", now: at("2026-12-31T23:59:59") })).toBe("limit");
    expect(refused(a, { plan: "free", now: at("2027-01-01T00:00:00") })).toBeNull();
  });
  it("週間レポートは7日に1回で、講評の回数とは別。無料プランでは使えない", () => {
    const { a } = use(emptyAccount(), { kind: "weekly" });
    expect(quotaOf(a, "standard", now)).toMatchObject({ plan: { left: 1 }, weeklyNextAt: new Date(at("2027-01-01T00:00:00")).toISOString() });
    expect(refused(a, { kind: "weekly", now: now + 5 * DAY })).toBe("limit");
    expect(refused(a, { kind: "weekly", now: at("2027-01-01T00:00:00") })).toBeNull();
    expect(refused(addTickets(emptyAccount(), "r", 5, now), { kind: "weekly", plan: "free", ticket: true })).toBe("not_in_plan");
  });
});

describe("追加チケット", () => {
  const withTickets = addTickets(emptyAccount(), "r1", 2, now);

  it("プランの分が残っているうちは減らない", () => {
    const { a, hold } = use(withTickets, { ticket: true });
    expect(hold.source).toBe("plan");
    expect(quotaOf(a, "standard", now).tickets).toBe(2);
  });
  it("本人が「使う」を選ばない限り減らない", () => {
    const { a } = use(withTickets);
    expect(refused(a)).toBe("limit");
    const { a: b, hold } = use(a, { ticket: true });
    expect(hold.source).toBe("ticket");
    expect(quotaOf(b, "standard", now).tickets).toBe(1);
  });
  it("使い切ったら断る", () => {
    let a = use(withTickets).a;
    a = use(a, { ticket: true }).a;
    a = use(a, { ticket: true }).a;
    expect(refused(a, { ticket: true })).toBe("limit");
  });
  it("翌日になっても残っている", () => {
    expect(quotaOf(use(withTickets).a, "standard", now + DAY)).toMatchObject({ tickets: 2, plan: { left: 1 } });
  });
  it("期限の近い束から使い、期限が切れたら使えない", () => {
    let a = addTickets(emptyAccount(), "old", 1, now - 100 * DAY);
    a = addTickets(a, "new", 1, now);
    a = use(use(a).a, { ticket: true }).a;
    expect(a.lots.find((l) => l.id === "old")!.left).toBe(0);
    expect(quotaOf(a, "standard", now + TICKET_DAYS * DAY - 1).tickets).toBe(1);
    expect(quotaOf(a, "standard", now + TICKET_DAYS * DAY).tickets).toBe(0);
  });
  it("有効期限は必ず6か月（最短181日）未満", () => expect(TICKET_DAYS).toBeLessThan(181));
});

describe("失敗したときに戻す", () => {
  it("プラン・チケット・週間レポートとも、使う前と同じ残り回数に戻る", () => {
    const start = addTickets(emptyAccount(), "r", 1, now);
    const q = (a: Account) => quotaOf(a, "standard", now);
    const plan = use(start);
    expect(q(giveBack(plan.a, plan.hold))).toEqual(q(start));
    const ticket = use(plan.a, { ticket: true });
    expect(q(giveBack(ticket.a, ticket.hold))).toEqual(q(plan.a));
    const weekly = use(start, { kind: "weekly" });
    expect(q(giveBack(weekly.a, weekly.hold))).toEqual(q(start));
  });
  it("日付をまたいで失敗しても、翌日の回数は増えない", () => {
    const y = use(emptyAccount(), { now: at("2026-12-25T23:59:50") });
    const t = use(y.a, { now: at("2026-12-26T00:00:05") });
    expect(quotaOf(giveBack(t.a, y.hold), "standard", at("2026-12-26T00:00:10")).plan.left).toBe(0);
  });
});

describe("お客様番号", () => {
  const key = "a".repeat(43);
  it("同じ鍵からは同じ番号。形のおかしい鍵は断る", () => {
    const n = accountNumber(`Bearer ${key}`)!;
    expect(n).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(accountNumber(`Bearer ${key}`)).toBe(n);
    expect(accountNumber(`Bearer ${"b".repeat(43)}`)).not.toBe(n);
    for (const bad of [undefined, "", `Bearer ${key}x`, "Bearer ../../x", key]) expect(accountNumber(bad)).toBeNull();
    expect(normalizeNumber(n.toLowerCase().replaceAll("-", ""))).toBe(n);
  });
  it("入力まちがいは断る", () => {
    for (const bad of ["", "ABCD", "ABCD-EFGH-JKM", "ABCD/EFGH/JKMN"]) expect(normalizeNumber(bad)).toBeNull();
  });
  it("日本時間で日付を数える", () => expect(jstDay(Date.parse("2026-12-24T15:00:00Z"))).toBe("2026-12-25"));
});
