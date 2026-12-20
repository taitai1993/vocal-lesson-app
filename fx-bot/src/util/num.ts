// 数値・通貨ペアまわりの道具

/** "0.001" → 3、"1" → 0、"0.00001" → 5（小数点以下の桁数） */
export function decimalsOf(step: string | number): number {
  const s = typeof step === "number" ? String(step) : step;
  if (/e-/i.test(s)) return Number(s.split(/e-/i)[1]);
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}

/** 刻み（呼値・数量単位）にそろえる。浮動小数の誤差（155.12300000001 など）も取り除く */
export function roundToStep(value: number, step: number, mode: "round" | "floor" | "ceil" = "round"): number {
  const decimals = decimalsOf(step);
  const q = value / step;
  // 0.1 + 0.2 のような誤差で 1 つ下の刻みに落ちないよう、ほんの少しだけ余裕を持たせる
  const n = mode === "floor" ? Math.floor(q + 1e-9) : mode === "ceil" ? Math.ceil(q - 1e-9) : Math.round(q);
  return Number((n * step).toFixed(decimals));
}

/** 呼値（tickSize）にそろえた価格の文字列（API に送る形） */
export function formatPrice(value: number, tickSize: string): string {
  const tick = Number(tickSize);
  return roundToStep(value, tick).toFixed(decimalsOf(tickSize));
}

/** "USD_JPY" → ["USD", "JPY"] */
export function splitSymbol(symbol: string): [string, string] {
  const [base, quote] = symbol.split("_");
  if (!base || !quote) throw new Error(`通貨ペアの形式が正しくありません: ${symbol}`);
  return [base, quote];
}

/**
 * 1 pips の大きさ。円が後ろの通貨ペアは 0.01（=1銭）、それ以外は 0.0001。
 * （設定ファイルの pipSize で上書きできる）
 */
export function defaultPipSize(symbol: string): number {
  return splitSymbol(symbol)[1] === "JPY" ? 0.01 : 0.0001;
}

/** 価格差を pips に（表示用に小数1桁） */
export function toPips(priceDiff: number, pipSize: number): number {
  return Math.round((priceDiff / pipSize) * 10) / 10;
}

/** 3桁区切り（円の表示用） */
export function yen(n: number): string {
  const sign = n < 0 ? "-" : n > 0 ? "+" : "";
  return `${sign}${Math.abs(Math.round(n)).toLocaleString("ja-JP")}円`;
}

export function fixed(n: number, digits: number): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}
