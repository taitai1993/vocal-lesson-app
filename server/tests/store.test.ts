// 保存場所のテスト。Firestore の作り物（エミュレーター）が動いていれば、そちらでも同じ内容を確かめる
//   FIRESTORE_EMULATOR_HOST=localhost:8085 GOOGLE_CLOUD_PROJECT=demo-test npm test
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { quotaOf, take } from "../src/ledger.js";
import { FirestoreStore, MemoryStore, type Store } from "../src/store.js";

const now = Date.parse("2026-12-25T20:00:00+09:00");
const takeOne = (s: Store, n: string, day: string, ticket = false) =>
  s.update(n, day, (a, total) => {
    const t = take(a, "advice", ticket, "premium", now);
    return t.ok ? { account: t.account, dayTotal: total + 1, result: true } : { account: a, dayTotal: total, result: false };
  });

const kinds: [string, () => Store, boolean][] = [
  ["メモリ", () => new MemoryStore(), true],
  ["Firestore", () => new FirestoreStore(), !!process.env.FIRESTORE_EMULATOR_HOST],
];
for (const [name, make, enabled] of kinds) {
  describe.runIf(enabled)(name, () => {
    it("同時に10回押しても、上限の3回しか通らない。全体の合計も合う", async () => {
      const s = make();
      const [n, day] = [randomUUID(), randomUUID()];
      const r = await Promise.all(Array.from({ length: 10 }, () => takeOne(s, n, day)));
      expect(r.filter(Boolean)).toHaveLength(3);
      expect(quotaOf(await s.read(n), "premium", now).plan.left).toBe(0);
      expect(await s.update(n, day, (a, total) => ({ account: a, dayTotal: total, result: total }))).toBe(3);
    }, 30_000);

    it("チケットは同じ受付番号で1回だけ付き、使った分だけ減る", async () => {
      const s = make();
      const [n, day, receipt] = [randomUUID(), randomUUID(), randomUUID()];
      expect(await s.grant(n, receipt, 5, "test", now)).toBe("no_account");
      for (let i = 0; i < 3; i++) await takeOne(s, n, day);
      const results = await Promise.all([1, 2, 3].map(() => s.grant(n, receipt, 5, "test", now)));
      expect(results.sort()).toEqual(["duplicate", "duplicate", "granted"]);
      expect(await takeOne(s, n, day)).toBe(false);
      expect(await takeOne(s, n, day, true)).toBe(true);
      expect(quotaOf(await s.read(n), "premium", now).tickets).toBe(4);
    }, 30_000);
  });
}
