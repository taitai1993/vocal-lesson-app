// AI講評 API のサーバー本体
//   POST /api/advice  … 練習結果を受け取り、Claude の講評を返す
//   POST /api/weekly  … 1週間の練習のまとめを受け取り、週間レポートを返す
//     どちらも、?ticket=1 を付けると、プランの回数がないときに追加チケットを使う
//   GET  /api/quota   … 残り回数・追加チケット・お客様番号を返す
//   GET  /healthz     … 動作確認用

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { accountNumber } from "./account.js";
import { CoachError, getAdvice, getWeeklyReport, type Advice } from "./coach.js";
import { AdviceRequest, WeeklyRequest } from "./input.js";
import { giveBack, jstDay, PLAN_LIMIT, quotaOf, take, type Kind, type Plan, type Taken } from "./ledger.js";
import { createStore } from "./store.js";

const PORT = Number(process.env.PORT ?? 8080);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "https://taitai1993.github.io,http://localhost:5173,http://localhost:4173")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const PER_IP_PER_HOUR = Number(process.env.PER_IP_PER_HOUR ?? 10);
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT ?? 50);
const MAX_BODY = 10_000; // バイト

const DEFAULT_PLAN = (process.env.DEFAULT_PLAN ?? "premium") as Plan; // ベータ版は全員プレミアム扱い
if (!(DEFAULT_PLAN in PLAN_LIMIT)) throw new Error(`DEFAULT_PLAN が正しくありません: ${DEFAULT_PLAN}`);
const store = createStore();

// 短い時間の連打を防ぐ（1台で動かす前提で、メモリ上で数える）
const hits = new Map<string, number[]>();
function tooMany(key: string, perHour: number): boolean {
  const hourAgo = Date.now() - 3600_000;
  if (hits.size > 10_000) for (const [k, ts] of hits) if (ts[ts.length - 1] < hourAgo) hits.delete(k);
  const times = (hits.get(key) ?? []).filter((t) => t > hourAgo);
  if (times.length >= perHour) return true;
  times.push(Date.now());
  hits.set(key, times);
  return false;
}

/** 送り元の IP。先頭は送る側が自由に書けるので、Cloud Run が付け足す最後の値を使う */
function clientIp(req: IncomingMessage): string {
  return String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown").split(",").pop()!.trim();
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function setCors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "600");
    return true;
  }
  return false;
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new CoachError(413, "送信データが大きすぎます。");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function quota(number: string) {
  return { ...quotaOf(await store.read(number), DEFAULT_PLAN, Date.now()), number };
}

/** 回数を先に差し引いてからAIを呼び、失敗したり相手に届かなかったりしたら元に戻す */
async function advise(number: string, kind: Kind, useTicket: boolean, res: ServerResponse, run: () => Promise<Advice>) {
  const now = Date.now();
  const day = jstDay(now);
  const taken = await store.update<Taken | { ok: false; reason: "busy" }>(number, day, (a, total) => {
    const t = take(a, kind, useTicket, DEFAULT_PLAN, now);
    if (!t.ok) return { account: a, dayTotal: total, result: t };
    // 全体の1日の上限はプランの分だけにかける（買ったチケットは、ほかの人の使用量に関係なく使える）
    if (t.hold.source === "ticket") return { account: t.account, dayTotal: total, result: t };
    if (total >= DAILY_LIMIT) return { account: a, dayTotal: total, result: { ok: false, reason: "busy" } };
    return { account: t.account, dayTotal: total + 1, result: t };
  });
  if (!taken.ok) {
    if (taken.reason === "busy") return send(res, 429, { error: "今日のAI講評の受付は終わりました。また明日お試しください。" });
    if (taken.reason === "not_in_plan") return send(res, 403, { error: "週間レポートは、今のプランでは使えません。", quota: await quota(number) });
    return send(res, 402, { error: "使える回数がありません。", quota: await quota(number) });
  }

  // 全体の合計は戻さない（AIを呼んだ費用は、失敗しても届かなくてもかかっているため）
  const refund = () => store.update(number, day, (a, total) => ({ account: giveBack(a, taken.hold), dayTotal: total, result: null }));
  let advice: Advice;
  try {
    advice = await run();
  } catch (e) {
    await refund();
    throw e;
  }
  if (res.destroyed) return void (await refund()); // 待っている間に通信が切れた
  send(res, 200, { advice, quota: await quota(number).catch(() => undefined) }); // 残り回数が読めなくても、講評は必ず届ける
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, { ok: true });

    const method = { "/api/quota": "GET", "/api/advice": "POST", "/api/weekly": "POST" }[url.pathname];
    if (!method) return send(res, 404, { error: "見つかりません。" });

    const corsOk = setCors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(corsOk ? 204 : 403);
      return res.end();
    }
    if (req.method !== method) return send(res, 405, { error: `${method} で呼び出してください。` });
    // このアプリ以外のサイトからの呼び出しは断る
    if (!corsOk) return send(res, 403, { error: "このサイトからは利用できません。" });
    const number = accountNumber(req.headers.authorization);
    if (!number) return send(res, 401, { error: "アプリを開き直してから、もう一度お試しください。" });
    const ip = clientIp(req);

    if (url.pathname === "/api/quota") {
      if (tooMany(`q:${ip}`, 300)) return send(res, 429, { error: "少し時間をおいてお試しください。" });
      return send(res, 200, { quota: await quota(number) });
    }

    const raw = await readBody(req);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return send(res, 400, { error: "送信データの形式が正しくありません。" });
    }
    const badInput = () => send(res, 400, { error: "送信データの内容が正しくありません。" });
    let kind: Kind;
    let run: () => Promise<Advice>;
    if (url.pathname === "/api/weekly") {
      const parsed = WeeklyRequest.safeParse(json);
      if (!parsed.success) return badInput();
      kind = "weekly";
      run = () => getWeeklyReport(parsed.data);
    } else {
      const parsed = AdviceRequest.safeParse(json);
      if (!parsed.success) return badInput();
      kind = "advice";
      run = () => getAdvice(parsed.data);
    }

    if (tooMany(ip, PER_IP_PER_HOUR)) {
      return send(res, 429, { error: "短い時間にたくさん使われたため、少し休憩してからお試しください（1時間あたりの上限）。" });
    }
    await advise(number, kind, url.searchParams.get("ticket") === "1", res, run);
  } catch (e) {
    if (e instanceof CoachError) return send(res, e.status, { error: e.message });
    console.error(JSON.stringify({ severity: "ERROR", message: "unexpected error", detail: String(e) }));
    if (!res.headersSent) return send(res, 500, { error: "サーバーでエラーが起きました。" });
  }
});

server.listen(PORT, () => {
  console.log(JSON.stringify({ severity: "INFO", message: `listening on ${PORT}`, allowedOrigins: ALLOWED_ORIGINS, store: process.env.STORE ?? "memory", defaultPlan: DEFAULT_PLAN }));
});
