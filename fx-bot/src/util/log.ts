// 画面に出すログ（日本時間の時刻つき）

import { formatJst } from "./time.js";

type Level = "INFO" | "WARN" | "ERROR" | "DEBUG";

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

function write(level: Level, message: string, detail?: unknown) {
  if (quiet) return;
  const head = `${formatJst(clock(), true)} [${level}] ${message}`;
  let line = head;
  if (detail !== undefined) {
    const text = detail instanceof Error ? detail.message : typeof detail === "string" ? detail : JSON.stringify(detail);
    line += ` ${text}`;
  }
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
