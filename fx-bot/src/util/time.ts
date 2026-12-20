// 時刻まわりの小さな道具
// - GMOコインの KLine は「日本時間 朝6:00」で日付が切り替わる
// - このツールの「1日」（損失上限などの集計）も同じく 朝6:00 区切りにしている

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const JST_OFFSET = 9 * HOUR;
const DAY_SWITCH = 6 * HOUR; // 朝6:00

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const WEEKDAY_CODES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** 日本時間での年月日・時分・曜日（0=日曜） */
export function jstParts(t: number) {
  const d = new Date(t + JST_OFFSET);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay(),
  };
}

/** 2026-12-21 09:15 のような日本時間の表示 */
export function formatJst(t: number, withSeconds = false): string {
  const p = jstParts(t);
  const base = `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
  return withSeconds ? `${base}:${pad(p.second)}` : base;
}

/** 12/21(月) 09:15 のような短い表示 */
export function formatJstShort(t: number): string {
  const p = jstParts(t);
  return `${p.month}/${p.day}(${WEEKDAYS[p.weekday]}) ${pad(p.hour)}:${pad(p.minute)}`;
}

export function weekdayJa(t: number): string {
  return WEEKDAYS[jstParts(t).weekday];
}

/** KLine API の date パラメータ（YYYYMMDD）。日本時間 朝6:00 に日付が切り替わる */
export function gmoKlineDate(t: number): string {
  const d = new Date(t + JST_OFFSET - DAY_SWITCH);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

/** gmoKlineDate の日付の曜日（0=日曜）。土日の日付には足が無い */
export function gmoKlineWeekday(t: number): number {
  return new Date(t + JST_OFFSET - DAY_SWITCH).getUTCDay();
}

/** 損益などを集計する「取引日」 例: "2026-12-21"（日本時間 朝6:00 区切り） */
export function tradingDay(t: number): string {
  const d = new Date(t + JST_OFFSET - DAY_SWITCH);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** "2026-12-01" → その日（日本時間 朝6:00 区切りの取引日）の開始時刻 */
export function tradingDayStart(day: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`日付の形式が正しくありません（YYYY-MM-DD）: ${day}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - JST_OFFSET + DAY_SWITCH;
}

/** 日曜 0:00（日本時間）からの経過分 */
export function minutesOfWeekJst(t: number): number {
  const p = jstParts(t);
  return p.weekday * 1440 + p.hour * 60 + p.minute;
}

/** "FRI 23:00" → 日曜 0:00 からの経過分 */
export function parseWeeklyTime(s: string): number {
  const m = /^\s*(SUN|MON|TUE|WED|THU|FRI|SAT)\s+(\d{1,2}):(\d{2})\s*$/i.exec(s);
  if (!m) throw new Error(`曜日と時刻の形式が正しくありません（例: "FRI 23:00"）: ${s}`);
  const wd = WEEKDAY_CODES.indexOf(m[1].toUpperCase());
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 23 || min > 59) throw new Error(`時刻が正しくありません: ${s}`);
  return wd * 1440 + h * 60 + min;
}

/** "05:00-08:00" → { start: 300, end: 480 }（分）。日をまたぐ "22:00-02:00" も可 */
export function parseTimeRange(s: string): { start: number; end: number } {
  const m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(s);
  if (!m) throw new Error(`時間帯の形式が正しくありません（例: "05:00-08:00"）: ${s}`);
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  if (start > 1440 || end > 1440) throw new Error(`時刻が正しくありません: ${s}`);
  return { start, end };
}

/** 日本時間の時刻 t が時間帯 range に入っているか */
export function inTimeRangeJst(t: number, range: { start: number; end: number }): boolean {
  const p = jstParts(t);
  const m = p.hour * 60 + p.minute;
  if (range.start <= range.end) return m >= range.start && m < range.end;
  return m >= range.start || m < range.end; // 日をまたぐ時間帯
}

/** 中断（Ctrl+C など）に対応した sleep */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
