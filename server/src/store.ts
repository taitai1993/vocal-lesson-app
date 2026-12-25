// 残り回数の保存場所
// - 本番：Firestore（サーバーが止まっても消えない）
// - 手元での開発・テスト：メモリ（止めると消える）

import { Firestore } from "@google-cloud/firestore";
import { addTickets, emptyAccount, type Account } from "./ledger.js";

export interface Store {
  read(number: string): Promise<Account>;
  /** 読み込み→計算→保存を、ほかの処理に割り込まれずに行う。dayTotal は全員の合計回数 */
  update<T>(number: string, day: string, fn: (a: Account, dayTotal: number) => { account: Account; dayTotal: number; result: T }): Promise<T>;
  /** チケットを付ける。同じ受付番号では1回しか付かない */
  grant(number: string, receiptId: string, count: number, source: string, now: number): Promise<"granted" | "duplicate" | "no_account">;
}

export class MemoryStore implements Store {
  private accounts = new Map<string, Account>();
  private totals = new Map<string, number>();
  private receipts = new Set<string>();

  async read(number: string) {
    return this.accounts.get(number) ?? emptyAccount();
  }

  async update<T>(number: string, day: string, fn: (a: Account, dayTotal: number) => { account: Account; dayTotal: number; result: T }) {
    // 途中に await をはさむと、同時に来た処理が同じ残り回数を読んでしまうので、続けて行う
    const r = fn(this.accounts.get(number) ?? emptyAccount(), this.totals.get(day) ?? 0);
    this.accounts.set(number, r.account);
    this.totals.set(day, r.dayTotal);
    return r.result;
  }

  async grant(number: string, receiptId: string, count: number, _source: string, now: number) {
    const a = this.accounts.get(number);
    if (!a) return "no_account" as const;
    if (this.receipts.has(receiptId)) return "duplicate" as const;
    this.receipts.add(receiptId);
    this.accounts.set(number, addTickets(a, receiptId, count, now));
    return "granted" as const;
  }
}

export class FirestoreStore implements Store {
  private db = new Firestore({ ignoreUndefinedProperties: true });
  private accounts = this.db.collection("accounts");
  private totals = this.db.collection("dailyTotals");
  private receipts = this.db.collection("receipts");

  async read(number: string) {
    const d = await this.accounts.doc(number).get();
    return { ...emptyAccount(), ...(d.data() as Partial<Account> | undefined) };
  }

  async update<T>(number: string, day: string, fn: (a: Account, dayTotal: number) => { account: Account; dayTotal: number; result: T }) {
    const ref = this.accounts.doc(number);
    const totalRef = this.totals.doc(day);
    return this.db.runTransaction(async (tx) => {
      const [acc, total] = await tx.getAll(ref, totalRef);
      const before = (total.data()?.count as number | undefined) ?? 0;
      const r = fn({ ...emptyAccount(), ...(acc.data() as Partial<Account> | undefined) }, before);
      tx.set(ref, r.account);
      if (r.dayTotal !== before) tx.set(totalRef, { count: r.dayTotal });
      return r.result;
    });
  }

  async grant(number: string, receiptId: string, count: number, source: string, now: number) {
    const ref = this.accounts.doc(number);
    const receiptRef = this.receipts.doc(receiptId);
    return this.db.runTransaction(async (tx) => {
      const [acc, receipt] = await tx.getAll(ref, receiptRef);
      if (!acc.exists) return "no_account" as const;
      if (receipt.exists) return "duplicate" as const;
      tx.create(receiptRef, { number, count, source, at: new Date(now) });
      tx.set(ref, addTickets({ ...emptyAccount(), ...(acc.data() as Partial<Account>) }, receiptId, count, now));
      return "granted" as const;
    });
  }
}

export const createStore = (): Store => (process.env.STORE === "firestore" ? new FirestoreStore() : new MemoryStore());
