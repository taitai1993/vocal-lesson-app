// ダッシュボードとブラウザの間でやりとりするデータの形
//   サーバー（Node）とブラウザの両方から読むので、ここには型だけを書く

export type LogLevel = "INFO" | "WARN" | "ERROR" | "DEBUG";
export type MarketState = "OPEN" | "CLOSE" | "MAINTENANCE" | "UNKNOWN";
/** 新規注文の受け付け状態 */
export type EntryState = "open" | "stopped" | "halted" | "cooldown" | "schedule";

export interface DecisionView {
  time: number;
  trigger?: string;
  action: string;
  confidence: number;
  stopLoss?: number;
  takeProfit?: number;
  reason: string;
  marketView?: string;
  error?: string;
  costUsd?: number;
  model?: string;
  result?: string;
}

export interface TradeView {
  id: string;
  side: "BUY" | "SELL";
  units: number;
  entryPrice: number;
  exitPrice: number;
  openedAt: number;
  closedAt: number;
  pnlJpy: number;
  exitReason: string;
}

export interface PositionView {
  id: string;
  side: "BUY" | "SELL";
  units: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  openedAt: number;
  /** いま決済したときの価格（買いは売値、売りは買値） */
  currentPrice: number | null;
  unrealizedJpy: number | null;
  unrealizedPips: number | null;
  /** 本番: 損切り・利確の注文が GMO に出ているか。ペーパーは null */
  protected: boolean | null;
  reason?: string;
}

export interface DashboardData {
  generatedAt: number;
  /** デモ表示（架空のデータ）なら true */
  demo: boolean;
  bot: {
    mode: "paper" | "live";
    symbol: string;
    /** "15分足" など */
    timeframe: string;
    strategy: "ai" | "technical" | string;
    /** "AI（claude-opus-5-5）" など */
    strategyLabel: string;
    marketStatus: MarketState;
    evaluating: boolean;
    startedAt: number;
    lastEvalAt: number | null;
    nextBarCloseAt: number;
    lastError: { time: number; message: string } | null;
  };
  priceDecimals: number;
  quote: { bid: number; ask: number; spreadPips: number; time: number } | null;
  /** AI の費用（ドル）を円に直すためのレート */
  usdJpy: number | null;
  today: {
    /** 取引日（日本時間 朝6:00 区切り）"2026-12-21" */
    day: string;
    dayStart: number;
    realizedJpy: number;
    trades: number;
    wins: number;
    aiCalls: number;
    aiCostUsd: number;
  };
  limits: {
    maxDailyLossJpy: number;
    maxAiCallsPerDay: number;
    minConfidence: number;
  };
  account: {
    /** ペーパー: 残高（確定した損益を反映）。本番: null */
    balanceJpy: number | null;
    /** 資金（ペーパー: 残高＋含み損益、本番: GMO の時価評価総額） */
    equityJpy: number | null;
    unrealizedJpy: number | null;
  };
  entries: {
    state: EntryState;
    /** 受け付けていない理由 */
    reason: string | null;
    /** 停止スイッチ（STOP ファイル）が入っているか */
    stopSwitch: boolean;
  };
  position: PositionView | null;
  /** 本番: 結果を確かめ中の新規注文の数 */
  pendingOrders: number;
  /** 新しい順 */
  decisions: DecisionView[];
  /** 古い順（グラフ用） */
  trades: TradeView[];
  /** 古い順 */
  logs: { time: number; level: LogLevel; message: string }[];
  settings: { label: string; value: string }[];
}

/** ダッシュボードにデータを渡し、ボタンの操作を受け取る側 */
export interface DashboardSource {
  snapshot(): Promise<DashboardData>;
  /** 新規注文を受け付ける（true）・止める（false）。結果の文を返す */
  setEntries(enabled: boolean): Promise<string>;
  /** Bot のポジションをすべて決済する。stopEntries なら新規注文も止める */
  closeAll(stopEntries: boolean): Promise<string>;
}
