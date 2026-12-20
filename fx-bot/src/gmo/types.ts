// GMOコイン 外国為替FX API の型（数値は API では文字列なので、受け取ったときに number に直す）

export type Side = "BUY" | "SELL";
export type MarketStatus = "OPEN" | "CLOSE" | "MAINTENANCE";
export type PriceType = "BID" | "ASK";
export type KlineInterval =
  | "1min"
  | "5min"
  | "10min"
  | "15min"
  | "30min"
  | "1hour"
  | "4hour"
  | "8hour"
  | "12hour"
  | "1day"
  | "1week"
  | "1month";

export interface Ticker {
  symbol: string;
  ask: number;
  bid: number;
  timestamp: string;
  status: string;
}

export interface SymbolRule {
  symbol: string;
  tickSize: string; // 呼値 例 "0.001"
  minOpenOrderSize: number; // 新規の最小数量（APIでの値）
  maxOrderSize: number;
  sizeStep: number;
}

export interface RawKline {
  openTime: number; // ミリ秒
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface Assets {
  equity: number; // 時価評価総額
  availableAmount: number; // 取引余力
  balance: number; // 現金残高
  margin: number; // 拘束証拠金
  marginRatio: number; // 証拠金維持率
  positionLossGain: number; // 評価損益
}

export interface OpenPosition {
  positionId: number;
  symbol: string;
  side: Side;
  size: number;
  orderedSize: number; // 決済注文を出している数量（OCO などで守られている数量）
  price: number;
  lossGain: number; // 評価損益（円）
  totalSwap: number;
  timestamp: string;
}

export interface OrderInfo {
  rootOrderId: number;
  orderId: number;
  clientOrderId?: string;
  symbol: string;
  side: Side;
  orderType: string; // NORMAL OCO IFD IFDOCO LOSSCUT
  executionType: string; // MARKET LIMIT STOP
  settleType: string; // OPEN CLOSE
  size: number;
  price?: number;
  status: string; // WAITING ORDERED MODIFYING CANCELED EXECUTED EXPIRED
  cancelType?: string;
  timestamp: string;
}

export interface Execution {
  executionId: number;
  orderId: number;
  positionId: number;
  clientOrderId?: string;
  symbol: string;
  side: Side;
  settleType: "OPEN" | "CLOSE";
  size: number;
  price: number;
  lossGain: number; // 決済損益
  fee: number; // 手数料（マイナスで返る）
  settledSwap: number;
  amount: number; // 受渡金額 = 決済損益 + スワップ + 手数料
  timestamp: string;
}

export interface NewOrderRequest {
  symbol: string;
  side: Side;
  size: string;
  executionType: "MARKET" | "LIMIT" | "STOP" | "OCO";
  clientOrderId?: string;
  limitPrice?: string;
  stopPrice?: string;
  lowerBound?: string;
  upperBound?: string;
}

export interface CloseOrderRequest {
  symbol: string;
  side: Side; // 決済注文の売買方向（買い建玉の決済なら SELL）
  executionType: "MARKET" | "LIMIT" | "STOP" | "OCO";
  clientOrderId?: string;
  size?: string;
  limitPrice?: string;
  stopPrice?: string;
  lowerBound?: string;
  upperBound?: string;
  settlePosition?: { positionId: number; size: string }[];
}
