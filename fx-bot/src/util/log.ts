// 画面に出すログ（日本時間の時刻つき）

import { formatJst } from "./time.js";

export type Level = "INFO" | "WARN" | "ERROR" | "DEBUG";

export interface LogEntry {
  time: number;
  level: Level;
  message: string;
}

/** 最近のログ（ダッシュボードに出す） */
const HISTORY_MAX = 300;
const history: LogEntry[] = [];

let debugEnabled = process.env.FXBOT_DEBUG === "1";
let quiet = false;
let clock: () => number = () => Date.now();

export function setLogClock(fn: () => number) {
  clock = fn;
}
export function setDebug(on: boolean) {
  debugEnabled = on;
}
/** ログを出さない（テスト用） */
export function setLogQuiet(on: boolean) {
  quiet = on;
}

/** 最近のログ（古い順） */
export function recentLogs(): LogEntry[] {
  return history.slice();
}

function write(level: Level, message: string, detail?: unknown) {
  const time = clock();
  let text = message;
  if (detail !== undefined) {
    text += ` ${detail instanceof Error ? detail.message : typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  }
  history.push({ time, level, message: text });
  if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
  if (quiet) return;
  const line = `${formatJst(time, true)} [${level}] ${text}`;
  if (level === "ERROR" || level === "WARN") console.error(line);
  else console.log(line);
}

export const log = {
  info: (message: string, detail?: unknown) => write("INFO", message, detail),
  warn: (message: string, detail?: unknown) => write("WARN", message, detail),
  error: (message: string, detail?: unknown) => write("ERROR", message, detail),
  debug: (message: string, detail?: unknown) => {
    if (debugEnabled) write("DEBUG", message, detail);
  },
};

/** エラーを短い文字列に */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
