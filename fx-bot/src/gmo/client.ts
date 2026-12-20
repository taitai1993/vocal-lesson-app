// GMOコイン 外国為替FX API のクライアント
//   Public API : 認証なし（レート・ローソク足・取引ルール）
//   Private API: APIキーで署名（資産・建玉・注文）
// 公式ドキュメント: https://api.coin.z.com/fxdocs/

import { createHmac, randomBytes } from "node:crypto";
import { errorText } from "../util/log.js";
import { sleep } from "../util/time.js";
import type {
  Assets,
  CloseOrderRequest,
  Execution,
  KlineInterval,
  MarketStatus,
  NewOrderRequest,
  OpenPosition,
  OrderInfo,
  PriceType,
  RawKline,
  SymbolRule,
  Ticker,
} from "./types.js";

export const PUBLIC_BASE = "https://forex-api.coin.z.com/public";
export const PRIVATE_BASE = "https://forex-api.coin.z.com/private";

/** API がエラーを返した（注文は受け付けられていない） */
export class GmoApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail: string,
    public readonly httpStatus?: number,
  ) {
    super(`${code} ${detail}`.trim());
    this.name = "GmoApiError";
  }
  /** 定期・緊急メンテナンス中 */
  get isMaintenance() {
    return this.code === "ERR-5201" || this.code === "ERR-5202";
  }
  /** API 呼び出し回数の上限 */
  get isRateLimit() {
    return this.code === "ERR-5003";
  }
  /** 取引時間外 */
  get isMarketClosed() {
    return this.code === "ERR-5218";
  }
  /** 注文がすでに変更中・取消済・約定済など（または見つからない） */
  get isOrderAlreadyDone() {
    return this.code === "ERR-5122" || this.code === "ERR-5123";
  }
}

/** 通信が途中で切れた・時間切れ・サーバー障害。注文が通ったかどうか分からない */
export class GmoNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GmoNetworkError";
  }
}

/** 署名: HMAC-SHA256(シークレット, タイムスタンプ + メソッド + パス + ボディ) */
export function signRequest(secret: string, timestamp: string, method: string, path: string, body = ""): string {
  return createHmac("sha256", secret).update(timestamp + method + path + body).digest("hex");
}

/** この Bot が出した注文の顧客注文IDの頭につける文字 */
export const CLIENT_ORDER_PREFIX = "fxb";

/** 顧客注文ID（36文字以内の英数字） */
export function newClientOrderId(prefix = CLIENT_ORDER_PREFIX): string {
  return (prefix + Date.now().toString(36) + randomBytes(5).toString("hex")).slice(0, 36);
}

export interface GmoClientOptions {
  apiKey?: string;
  apiSecret?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Private GET の最小間隔（上限は 1秒6回） */
  minGetIntervalMs?: number;
  /** Private POST の最小間隔（上限は 1秒1回） */
  minPostIntervalMs?: number;
  /** Public API の最小間隔 */
  minPublicIntervalMs?: number;
  /** リトライ待ちなどに使う sleep（テスト用に差し替え可） */
  sleepFn?: (ms: number) => Promise<void>;
}

type Query = Record<string, string | number | undefined>;

const num = (v: unknown): number => (v === undefined || v === null || v === "" ? NaN : Number(v));

function listOf(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  const list = (data as { list?: unknown[] } | null)?.list;
  return Array.isArray(list) ? list : [];
}

function toOrder(o: any): OrderInfo {
  return {
    rootOrderId: num(o.rootOrderId),
    orderId: num(o.orderId),
    clientOrderId: o.clientOrderId,
    symbol: o.symbol,
    side: o.side,
    orderType: o.orderType,
    executionType: o.executionType,
    settleType: o.settleType,
    size: num(o.size),
    price: o.price === undefined ? undefined : num(o.price),
    status: o.status,
    cancelType: o.cancelType,
    timestamp: o.timestamp,
  };
}

function toExecution(e: any): Execution {
  return {
    executionId: num(e.executionId),
    orderId: num(e.orderId),
    positionId: num(e.positionId),
    clientOrderId: e.clientOrderId,
    symbol: e.symbol,
    side: e.side,
    settleType: e.settleType,
    size: num(e.size),
    price: num(e.price),
    lossGain: num(e.lossGain),
    fee: num(e.fee) || 0,
    settledSwap: num(e.settledSwap) || 0,
    amount: num(e.amount),
    timestamp: e.timestamp,
  };
}

/** API の返り値を読む。status=0 なら data を返し、それ以外は GmoApiError */
export function parseResponse<T>(text: string, httpStatus: number): T {
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new GmoApiError(`HTTP_${httpStatus}`, `応答を読み取れませんでした: ${text.slice(0, 200)}`, httpStatus);
  }
  if (json && json.status === 0) return json.data as T;
  const m = Array.isArray(json?.messages) ? json.messages[0] : undefined;
  if (m) throw new GmoApiError(String(m.message_code ?? "ERR"), String(m.message_string ?? ""), httpStatus);
  if (json?.status_code) throw new GmoApiError(`HTTP_${json.status_code}`, String(json.message ?? ""), httpStatus);
  throw new GmoApiError(`HTTP_${httpStatus}`, text.slice(0, 200), httpStatus);
}

export class GmoClient {
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly minGet: number;
  private readonly minPost: number;
  private readonly minPublic: number;
  // 呼び出しを1本の列に並べて、回数制限を守る
  private privateQueue: Promise<unknown> = Promise.resolve();
  private publicQueue: Promise<unknown> = Promise.resolve();
  private lastPrivateGet = 0;
  private lastPrivatePost = 0;
  private lastPublic = 0;

  constructor(private readonly opts: GmoClientOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.sleepFn = opts.sleepFn ?? ((ms) => sleep(ms));
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.minGet = opts.minGetIntervalMs ?? 250;
    this.minPost = opts.minPostIntervalMs ?? 1100;
    this.minPublic = opts.minPublicIntervalMs ?? 150;
  }

  get hasCredentials(): boolean {
    return Boolean(this.opts.apiKey && this.opts.apiSecret);
  }

  // ---------------- Public API ----------------

  async status(): Promise<MarketStatus> {
    const d = await this.call<{ status: MarketStatus }>("public", "GET", "/v1/status");
    return d.status;
  }

  async tickers(): Promise<Ticker[]> {
    const d = await this.call<any[]>("public", "GET", "/v1/ticker");
    return listOf(d).map((t: any) => ({
      symbol: t.symbol,
      ask: num(t.ask),
      bid: num(t.bid),
      timestamp: t.timestamp,
      status: t.status,
    }));
  }

  /** date: 1min〜1hour は YYYYMMDD（日本時間 朝6:00 切替）、4hour 以上は YYYY */
  async klines(symbol: string, priceType: PriceType, interval: KlineInterval, date: string): Promise<RawKline[]> {
    const d = await this.call<any[]>("public", "GET", "/v1/klines", { symbol, priceType, interval, date });
    return listOf(d).map((k: any) => ({
      openTime: num(k.openTime),
      open: num(k.open),
      high: num(k.high),
      low: num(k.low),
      close: num(k.close),
    }));
  }

  async symbols(): Promise<SymbolRule[]> {
    const d = await this.call<any[]>("public", "GET", "/v1/symbols");
    return listOf(d).map((s: any) => ({
      symbol: s.symbol,
      tickSize: String(s.tickSize),
      minOpenOrderSize: num(s.minOpenOrderSize),
      maxOrderSize: num(s.maxOrderSize),
      sizeStep: num(s.sizeStep),
    }));
  }

  // ---------------- Private API ----------------

  async assets(): Promise<Assets> {
    const d = await this.call<any>("private", "GET", "/v1/account/assets");
    const a = Array.isArray(d) ? d[0] : d;
    return {
      equity: num(a?.equity),
      availableAmount: num(a?.availableAmount),
      balance: num(a?.balance),
      margin: num(a?.margin),
      marginRatio: num(a?.marginRatio),
      positionLossGain: num(a?.positionLossGain),
    };
  }

  async openPositions(symbol?: string): Promise<OpenPosition[]> {
    const d = await this.call<any>("private", "GET", "/v1/openPositions", { symbol, count: 100 });
    return listOf(d).map((p: any) => ({
      positionId: num(p.positionId),
      symbol: p.symbol,
      side: p.side,
      size: num(p.size),
      orderedSize: num(p.orderedSize) || 0,
      price: num(p.price),
      lossGain: num(p.lossGain) || 0,
      totalSwap: num(p.totalSwap) || 0,
      timestamp: p.timestamp,
    }));
  }

  async activeOrders(symbol?: string): Promise<OrderInfo[]> {
    const d = await this.call<any>("private", "GET", "/v1/activeOrders", { symbol, count: 100 });
    return listOf(d).map(toOrder);
  }

  async ordersByRootId(rootOrderIds: number[]): Promise<OrderInfo[]> {
    const d = await this.call<any>("private", "GET", "/v1/orders", { rootOrderId: rootOrderIds.slice(0, 10).join(",") });
    return listOf(d).map(toOrder);
  }

  async executionsByOrder(orderId: number): Promise<Execution[]> {
    const d = await this.call<any>("private", "GET", "/v1/executions", { orderId });
    return listOf(d).map(toExecution);
  }

  /** 直近1日分から最新100件 */
  async latestExecutions(symbol: string, count = 100): Promise<Execution[]> {
    const d = await this.call<any>("private", "GET", "/v1/latestExecutions", { symbol, count });
    return listOf(d).map(toExecution);
  }

  /** 新規注文（成行・指値など） */
  async order(req: NewOrderRequest): Promise<OrderInfo[]> {
    const d = await this.call<any>("private", "POST", "/v1/order", undefined, req);
    return listOf(d).map(toOrder);
  }

  /** 決済注文（建玉IDを指定して、成行・OCO など） */
  async closeOrder(req: CloseOrderRequest): Promise<OrderInfo[]> {
    const d = await this.call<any>("private", "POST", "/v1/closeOrder", undefined, req);
    return listOf(d).map(toOrder);
  }

  /** 注文の取消（最大10件）。取消を受け付けた親注文IDを返す */
  async cancelOrders(rootOrderIds: number[]): Promise<number[]> {
    const d = await this.call<any>("private", "POST", "/v1/cancelOrders", undefined, { rootOrderIds: rootOrderIds.slice(0, 10) });
    const success = Array.isArray(d?.success) ? d.success : [];
    return success.map((s: any) => num(s.rootOrderId));
  }

  // ---------------- 共通処理 ----------------

  private call<T>(kind: "public" | "private", method: "GET" | "POST", path: string, query?: Query, body?: unknown): Promise<T> {
    if (kind === "private" && !this.hasCredentials) {
      return Promise.reject(new Error("GMOコインの APIキー（GMO_API_KEY / GMO_API_SECRET）が設定されていません"));
    }
    // 1本の列に並べる（前の呼び出しが失敗しても次は実行する）
    const run = () => this.send<T>(kind, method, path, query, body);
    if (kind === "private") {
      const p = this.privateQueue.then(run, run);
      this.privateQueue = p.catch(() => undefined);
      return p;
    }
    const p = this.publicQueue.then(run, run);
    this.publicQueue = p.catch(() => undefined);
    return p;
  }

  private async throttle(kind: "public" | "private", method: "GET" | "POST") {
    const now = Date.now();
    if (kind === "public") {
      const wait = this.lastPublic + this.minPublic - now;
      if (wait > 0) await this.sleepFn(wait);
      this.lastPublic = Date.now();
    } else if (method === "GET") {
      const wait = this.lastPrivateGet + this.minGet - now;
      if (wait > 0) await this.sleepFn(wait);
      this.lastPrivateGet = Date.now();
    } else {
      const wait = this.lastPrivatePost + this.minPost - now;
      if (wait > 0) await this.sleepFn(wait);
      this.lastPrivatePost = Date.now();
    }
  }

  private async send<T>(kind: "public" | "private", method: "GET" | "POST", path: string, query?: Query, body?: unknown): Promise<T> {
    const base = kind === "public" ? PUBLIC_BASE : PRIVATE_BASE;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") params.set(k, String(v));
    const qs = params.toString();
    const url = base + path + (qs ? `?${qs}` : "");
    const bodyText = body === undefined ? undefined : JSON.stringify(body);
    const maxAttempts = method === "GET" ? 4 : 3;

    for (let attempt = 1; ; attempt++) {
      await this.throttle(kind, method);
      const headers: Record<string, string> = {};
      if (bodyText !== undefined) headers["Content-Type"] = "application/json";
      if (kind === "private") {
        const timestamp = String(Date.now());
        headers["API-KEY"] = this.opts.apiKey!;
        headers["API-TIMESTAMP"] = timestamp;
        // 署名のパスは /v1 から（/private やクエリ文字列は含めない）
        headers["API-SIGN"] = signRequest(this.opts.apiSecret!, timestamp, method, path, bodyText ?? "");
      }

      let status = 0;
      let text: string;
      try {
        const res = await this.fetchFn(url, { method, headers, body: bodyText, signal: AbortSignal.timeout(this.timeoutMs) });
        status = res.status;
        text = await res.text();
      } catch (e) {
        // GET はやり直してよい。注文（POST）は通ったか分からないので、呼び出し元で確認する
        if (method === "GET" && attempt < maxAttempts) {
          await this.sleepFn(500 * 2 ** attempt);
          continue;
        }
        throw new GmoNetworkError(`通信エラー（${method} ${path}）: ${errorText(e)}`);
      }

      if (status >= 500 && method === "POST") {
        // サーバー側の障害。受け付けられたかどうか分からない
        throw new GmoNetworkError(`サーバーエラー HTTP ${status}（${method} ${path}）: ${text.slice(0, 200)}`);
      }

      try {
        return parseResponse<T>(text, status);
      } catch (e) {
        if (e instanceof GmoApiError && attempt < maxAttempts) {
          // 回数制限は注文でも「受け付けられていない」ので待ってやり直せる
          if (e.isRateLimit) {
            await this.sleepFn(1500 * attempt);
            continue;
          }
          if (method === "GET" && status >= 500 && !e.isMaintenance) {
            await this.sleepFn(500 * 2 ** attempt);
            continue;
          }
        }
        throw e;
      }
    }
  }
}
