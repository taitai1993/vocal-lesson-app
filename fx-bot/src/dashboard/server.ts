// ダッシュボードの Web サーバー（Node 標準の http だけで動く）
//
// 安全のための決まり:
//   - このパソコン（127.0.0.1）でだけ待ち受ける。ほかのパソコンやスマホからは開けない
//   - Host が localhost / 127.0.0.1 / [::1] 以外のリクエストは断る（悪いサイトが名前を偽って近づく手口への対策）
//   - ボタンの操作（POST）は、このページに埋め込んだ合言葉（token）がついた JSON のときだけ受け付ける
//   - ほかのサイトのスクリプトの読み込みや、埋め込み表示（iframe）はさせない（Content-Security-Policy）

import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { errorText, log } from "../util/log.js";
import { PAGE_CSS, renderPage } from "./page.js";
import type { DashboardSource } from "./types.js";

export interface DashboardServer {
  url: string;
  port: number;
  /** ボタン操作に必要な合言葉（起動のたびに変わる） */
  token: string;
  close(): Promise<void>;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_BODY_BYTES = 4096;
/** ブラウザに渡すスクリプト（tsc が dist/src/dashboard に出力したもの） */
const SCRIPTS = ["client.js", "format.js"];

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** Host ヘッダーの名前の部分（"localhost:3939" → "localhost"） */
export function hostName(host: string | undefined): string | null {
  if (!host) return null;
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.exec(host.trim());
  return m ? m[1].toLowerCase() : null;
}

export function isLoopbackHost(host: string | undefined): boolean {
  const name = hostName(host);
  return name !== null && LOOPBACK.has(name);
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, body: string | Buffer) {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, data: unknown) {
  send(req, res, status, "application/json; charset=utf-8", JSON.stringify(data));
}

function tokenMatches(given: string | string[] | undefined, token: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "送られてきたデータが大きすぎます");
    chunks.push(chunk as Buffer);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "データの形式が正しくありません");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "データの形式が正しくありません");
  return body as Record<string, unknown>;
}

export async function startDashboard(source: DashboardSource, opts: { port: number; host?: string }): Promise<DashboardServer> {
  const token = randomBytes(24).toString("hex");
  const page = renderPage(token);
  const scripts = new Map<string, Buffer>();
  for (const name of SCRIPTS) scripts.set(`/${name}`, readFileSync(new URL(`./${name}`, import.meta.url)));
  let closing = false;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // このパソコンの名前で開かれたときだけ答える
    if (!isLoopbackHost(req.headers.host)) throw new HttpError(403, "このページは、Bot を動かしているパソコンの http://localhost からだけ開けます");
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (req.method === "GET" || req.method === "HEAD") {
      if (path === "/" || path === "/index.html") return send(req, res, 200, "text/html; charset=utf-8", page);
      if (path === "/app.css") return send(req, res, 200, "text/css; charset=utf-8", PAGE_CSS);
      const js = scripts.get(path);
      if (js) return send(req, res, 200, "text/javascript; charset=utf-8", js);
      if (path === "/api/status") return sendJson(req, res, 200, await source.snapshot());
      throw new HttpError(404, "見つかりません");
    }

    if (req.method === "POST") {
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://${req.headers.host}`) throw new HttpError(403, "このページ以外からの操作は受け付けません");
      if (!tokenMatches(req.headers["x-fxbot-token"], token)) throw new HttpError(403, "ページを読み込み直してから、もう一度操作してください");
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "JSON で送ってください");
      const body = await readJson(req);
      if (path === "/api/entries") {
        if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled（true か false）が必要です");
        return sendJson(req, res, 200, { ok: true, message: await source.setEntries(body.enabled) });
      }
      if (path === "/api/close-all") {
        if (closing) throw new HttpError(409, "決済の処理中です。少し待ってください");
        closing = true;
        try {
          return sendJson(req, res, 200, { ok: true, message: await source.closeAll(body.stopEntries !== false) });
        } finally {
          closing = false;
        }
      }
      throw new HttpError(404, "見つかりません");
    }

    res.setHeader("Allow", "GET, HEAD, POST");
    throw new HttpError(405, "この操作には対応していません");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) log.error("ダッシュボードの処理でエラーが起きました", errorText(e));
      if (res.headersSent) return void res.end();
      const message = errorText(e);
      if (req.url?.startsWith("/api/")) sendJson(req, res, status, { ok: false, error: message });
      else send(req, res, status, "text/plain; charset=utf-8", message);
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host ?? "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://localhost:${port}`,
    port,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
