// 先生が手作業で追加チケットを付けるための道具（grant.sh から呼ばれる）
//   node dist/grant.js <お客様番号> <回数> [受付番号]
// カード決済などをつないだときも、同じ store.grant() を呼ぶ

import { normalizeNumber } from "./account.js";
import { jstDay, quotaOf } from "./ledger.js";
import { FirestoreStore } from "./store.js";

const [rawNumber = "", rawCount = "", memo] = process.argv.slice(2);
const number = normalizeNumber(rawNumber);
const count = Number(rawCount);

function stop(msg: string): never {
  console.error(msg);
  process.exit(1);
}
if (!number) stop("お客様番号の形が正しくありません。アプリの「記録」画面に出ている、12文字の番号を入れてください。");
if (!Number.isInteger(count) || count < 1 || count > 100) stop("回数は1〜100の整数で入れてください。");
if (memo !== undefined && !/^[A-Za-z0-9_-]{1,40}$/.test(memo)) stop("受付番号は英数字とハイフンで40文字までにしてください。");

const now = Date.now();
const store = new FirestoreStore();
// 同じ人に同じ回数を同じ日に付ける操作は、うっかり2回実行したものとみなして1回だけ付ける
const receipt = memo ? `manual-${memo}` : `manual-${jstDay(now)}-${number}-${count}`;
const result = await store.grant(number, receipt, count, "manual", now);
if (result === "no_account") stop("このお客様番号は見つかりません。番号を確かめるか、アプリでAI講評を1回使ってもらってから、もう一度試してください。");
if (result === "duplicate") {
  console.log("この受付番号の分はすでに付いています。二重には付けませんでした。");
  if (!memo) console.log("今日2回目の購入なら、最後に別の受付番号を付けて実行してください（例：… 5 second）");
}
const q = quotaOf(await store.read(number), "free", now);
console.log(`${result === "granted" ? `✅ ${count}回分を付けました。` : ""}${number} のチケット残り：${q.tickets}回`);
