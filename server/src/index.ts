// AI講評 API のサーバー本体
//   POST /api/advice  … 練習結果を受け取り、Claude の講評を返す
//   POST /api/weekly  … 1週間の練習のまとめを受け取り、週間レポートを返す
//   GET  /healthz     … 動作確認用

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { CoachError, getAdvice, getWeeklyReport } from "./coach.js";
import { AdviceRequest, WeeklyRequest } from "./input.js";

const PORT = Number(process.env.PORT ?? 8080);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "https://taitai1993.github.io,http://localhost:5173,http://localhost:4173")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const PER_IP_PER_HOUR = Number(process.env.PER_IP_PER_HOUR ?? 10);
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT ?? 50);
const MAX_BODY = 10_000; // バイト

// 使いすぎ防止（料金がかかりすぎないように）。インスタンスを1台に固定して使う前提の簡易版
const perIp = new Map<string, number[]>();
let day = new Date().toISOString().slice(0, 10);
let todayCount = 0;

function allow(ip: string): string | null {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    todayCount = 0;
    perIp.clear();
  }
  if (todayCount >= DAILY_LIMIT) return "今日のAI講評の上限に達しました。また明日お試しください。";
  const hourAgo = Date.now() - 3600_000;
  const times = (perIp.get(ip) ?? []).filter((t) => t > hourAgo);
  if (times.length >= PER_IP_PER_HOUR) return "短い時間にたくさん使われたため、少し休憩してからお試しください（1時間あたりの上限）。";
  times.push(Date.now());
  perIp.set(ip, times);
  todayCount++;
  return null;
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
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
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

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, { ok: true });

    if (url.pathname !== "/api/advice" && url.pathname !== "/api/weekly") return send(res, 404, { error: "見つかりません。" });

    const corsOk = setCors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(corsOk ? 204 : 403);
      return res.end();
    }
    if (req.method !== "POST") return send(res, 405, { error: "POST で呼び出してください。" });
    // このアプリ以外のサイトからの呼び出しは断る
    if (!corsOk) return send(res, 403, { error: "このサイトからは利用できません。" });

    const raw = await readBody(req);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return send(res, 400, { error: "送信データの形式が正しくありません。" });
    }
    const isWeekly = url.pathname === "/api/weekly";
    const parsed = (isWeekly ? WeeklyRequest : AdviceRequest).safeParse(json);
    if (!parsed.success) return send(res, 400, { error: "送信データの内容が正しくありません。" });

    const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown").split(",")[0].trim();
    const limited = allow(ip);
    if (limited) return send(res, 429, { error: limited });

    const advice = isWeekly
      ? await getWeeklyReport(parsed.data as WeeklyRequest)
      : await getAdvice(parsed.data as AdviceRequest);
    return send(res, 200, { advice });
  } catch (e) {
    if (e instanceof CoachError) return send(res, e.status, { error: e.message });
    console.error(JSON.stringify({ severity: "ERROR", message: "unexpected error", detail: String(e) }));
    return send(res, 500, { error: "サーバーでエラーが起きました。" });
  }
});

server.listen(PORT, () => {
  console.log(JSON.stringify({ severity: "INFO", message: `listening on ${PORT}`, allowedOrigins: ALLOWED_ORIGINS }));
});
