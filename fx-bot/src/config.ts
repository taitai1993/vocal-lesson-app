// 設定の読み込み
//   config.json（無ければ初期値）＋ 環境変数（APIキーなどの秘密の情報）

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { BASE_INTERVALS, intervalMinutes } from "./market/candles.js";
import { parseTimeRange, parseWeeklyTime } from "./util/time.js";

export const DEFAULT_CONFIG = {
  /** 通貨ペア */
  symbol: "USD_JPY",
  /** 売買の判断をする足 */
  timeframe: "15min",
  /** 大きな流れを見る上位足（timeframe の整数倍） */
  higherTimeframe: "1hour",
  /** "ai"（Claude が判断）または "technical"（決まったルールで判断） */
  strategy: "ai",
  /** レートを見に行く間隔（秒） */
  pollSeconds: 5,
  /** 1pips の大きさ。0 なら自動（円が後ろの通貨ペアは 0.01、それ以外は 0.0001） */
  pipSize: 0,
  /** 記録（取引履歴・状態ファイル）を置くフォルダ */
  dataDir: "data",
  /**
   * GMOコインの API 手数料（約定金額に対する %）。新規・決済の約定ごとにかかる。
   * ペーパートレード・バックテストの損益に含める（本番は GMO が実際の手数料を差し引く）
   */
  apiFeePercent: 0.002,
  ai: {
    model: "claude-opus-5-5",
    /** 考える深さ low / medium / high / xhigh / max */
    effort: "medium",
    /** 1日（日本時間 朝6:00 区切り）に Claude を呼ぶ回数の上限（費用の上限） */
    maxCallsPerDay: 150,
    /** 前回の判断から ATR の何倍動いたら、足の確定を待たずに判断し直すか（0 で無効） */
    volatilityTriggerAtr: 1.0,
    /** AI に渡すローソク足の本数 */
    candlesToSend: 60,
    higherCandlesToSend: 30,
  },
  risk: {
    /** "fixed"（毎回 units 通貨）または "risk"（損切りになったときの損失が資金の riskPercent% になる数量） */
    sizing: "fixed",
    units: 1000,
    riskPercent: 1,
    /** 1回の注文数量の上限（どの計算方法でもこれを超えない） */
    maxUnits: 10000,
    /** AI の確信度がこれ未満なら発注しない（0〜100） */
    minConfidence: 60,
    minStopPips: 5,
    maxStopPips: 50,
    /** 利確幅 ÷ 損切り幅 の最小値 */
    minRiskReward: 1.0,
    /** スプレッドがこれより広いときは新規注文しない */
    maxSpreadPips: 1.5,
    /** 1日の損失（確定＋含み）がこの金額に達したら、全決済してその日は新規注文しない */
    maxDailyLossJpy: 3000,
    /** この回数続けて負けたら cooldownMinutes 分休む */
    maxConsecutiveLosses: 3,
    cooldownMinutes: 120,
    /** 本番の成行注文で許す価格のずれ（これより不利なら約定させない） */
    maxSlippagePips: 3,
  },
  schedule: {
    /** 新規注文しない時間帯（日本時間）。早朝はスプレッドが広がりやすい */
    noEntryTimesJst: ["05:00-08:00"],
    /** この時刻（日本時間）以降は、週明けまで新規注文しない */
    noNewEntriesFromJst: "FRI 23:00",
    /** この時刻（日本時間）にポジションを全部決済する（週末の窓開け対策）。"" で無効 */
    closeAllAtJst: "SAT 04:00",
  },
  technical: {
    stopAtr: 1.5,
    takeAtr: 2.5,
    minAdx: 20,
  },
  paper: {
    /** ペーパートレードの最初の資金（円） */
    initialBalanceJpy: 100000,
  },
  dashboard: {
    /** 動いている間、ブラウザで見られる画面（ダッシュボード）を出す */
    enabled: true,
    /** http://localhost:3939 で開く（このパソコンからだけ開けます） */
    port: 3939,
  },
};

const effort = z.enum(["low", "medium", "high", "xhigh", "max"]);
const positive = z.number().positive();
const nonNegative = z.number().min(0);

const ConfigSchema = z
  .strictObject({
    symbol: z.string().regex(/^[A-Z]{3}_[A-Z]{3}$/, "通貨ペアは USD_JPY の形で書いてください"),
    timeframe: z.enum(BASE_INTERVALS as [string, ...string[]]),
    higherTimeframe: z.enum(["5min", "10min", "15min", "30min", "1hour", "2hour", "4hour", "8hour", "12hour", "1day"]),
    strategy: z.enum(["ai", "technical"]),
    pollSeconds: z.number().min(1).max(60),
    pipSize: nonNegative,
    dataDir: z.string().min(1),
    apiFeePercent: z.number().min(0).max(1),
    ai: z.strictObject({
      model: z.string().min(1),
      effort,
      maxCallsPerDay: z.number().int().min(1),
      volatilityTriggerAtr: nonNegative,
      candlesToSend: z.number().int().min(10).max(300),
      higherCandlesToSend: z.number().int().min(5).max(200),
    }),
    risk: z.strictObject({
      sizing: z.enum(["fixed", "risk"]),
      units: positive,
      riskPercent: z.number().positive().max(10),
      maxUnits: positive,
      minConfidence: z.number().min(0).max(100),
      minStopPips: positive,
      maxStopPips: positive,
      minRiskReward: nonNegative,
      maxSpreadPips: positive,
      maxDailyLossJpy: positive,
      maxConsecutiveLosses: z.number().int().min(1),
      cooldownMinutes: nonNegative,
      maxSlippagePips: positive,
    }),
    schedule: z.strictObject({
      noEntryTimesJst: z.array(z.string()),
      noNewEntriesFromJst: z.string(),
      closeAllAtJst: z.string(),
    }),
    technical: z.strictObject({ stopAtr: positive, takeAtr: positive, minAdx: nonNegative }),
    paper: z.strictObject({ initialBalanceJpy: positive }),
    dashboard: z.strictObject({ enabled: z.boolean(), port: z.number().int().min(0).max(65535) }),
  });

export type Config = z.infer<typeof ConfigSchema>;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 初期値に、ユーザーの設定を上書きで重ねる（配列はまるごと置き換え） */
export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) return (override === undefined ? base : override) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = k in out ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

/** 設定の中身をチェックして、分かりやすいエラーにする */
export function validateConfig(raw: unknown): Config {
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".") || "(全体)"}: ${i.message}`);
    throw new Error(`設定ファイルの内容に問題があります:\n${lines.join("\n")}`);
  }
  const cfg = parsed.data;
  const problems: string[] = [];
  const main = intervalMinutes(cfg.timeframe);
  const higher = intervalMinutes(cfg.higherTimeframe);
  if (higher <= main || higher % main !== 0) problems.push(`higherTimeframe（${cfg.higherTimeframe}）は timeframe（${cfg.timeframe}）の2倍以上の整数倍にしてください`);
  if (cfg.risk.minStopPips >= cfg.risk.maxStopPips) problems.push("risk.minStopPips は risk.maxStopPips より小さくしてください");
  if (cfg.risk.units > cfg.risk.maxUnits) problems.push("risk.units が risk.maxUnits を超えています");
  for (const r of cfg.schedule.noEntryTimesJst) {
    try {
      parseTimeRange(r);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  for (const w of [cfg.schedule.noNewEntriesFromJst, cfg.schedule.closeAllAtJst]) {
    if (!w) continue;
    try {
      parseWeeklyTime(w);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  if (problems.length) throw new Error(`設定ファイルの内容に問題があります:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  return cfg;
}

export function loadConfig(path = process.env.FXBOT_CONFIG ?? "config.json"): { config: Config; source: string } {
  const full = resolve(path);
  let user: unknown = {};
  let source = "初期値（config.json なし）";
  if (existsSync(full)) {
    try {
      user = JSON.parse(readFileSync(full, "utf8"));
    } catch (e) {
      throw new Error(`設定ファイル ${full} を読み取れません（JSON の書き方を確認してください）: ${(e as Error).message}`);
    }
    source = full;
  } else if (process.env.FXBOT_CONFIG) {
    throw new Error(`設定ファイルが見つかりません: ${full}`);
  }
  return { config: validateConfig(deepMerge(DEFAULT_CONFIG, user)), source };
}

/** 環境変数（.env）から読む秘密の情報 */
export function loadSecrets() {
  return {
    gmoApiKey: process.env.GMO_API_KEY?.trim() || undefined,
    gmoApiSecret: process.env.GMO_API_SECRET?.trim() || undefined,
    notifyWebhookUrl: process.env.NOTIFY_WEBHOOK_URL?.trim() || undefined,
  };
}

/** .env ファイルがあれば読み込む（Node 標準の機能） */
export function loadEnvFile(path = ".env") {
  if (existsSync(path)) process.loadEnvFile(path);
}
