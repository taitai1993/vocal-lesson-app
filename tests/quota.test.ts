import { describe, expect, it } from "vitest";
import { jpDate, ticketText, type Quota } from "../src/quota";

describe("残り回数の表示", () => {
  it("端末の時差によらず日本時間の日付を出す", () => {
    expect(jpDate("2026-12-31T15:00:00.000Z")).toBe("1/1");
    expect(jpDate("2026-12-31T15:00:00.000Z", true)).toBe("2027/1/1");
  });
  it("チケットがなければ「なし」", () => {
    const q: Quota = { plan: { left: 0, limit: 3, per: "day" }, tickets: 0, ticketsExpireAt: null, weeklyNextAt: null, number: "" };
    expect(ticketText(q)).toBe("なし");
    expect(ticketText({ ...q, tickets: 4, ticketsExpireAt: "2027-06-23T10:00:00Z" })).toBe("4回（最短 2027/6/23 まで）");
  });
});
