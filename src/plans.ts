// 料金プランと、プランごとに使える機能
// いまはベータ版のため全機能を開放している（BETA = true）。
// 有料化するときは、ログイン後にサーバーから受け取ったプランを currentPlan() で返し、
// 費用がかかる機能（AI講評など）はサーバー側でも必ず同じ判定をする。

export type Plan = "free" | "light" | "standard" | "premium";

const BETA = true;

export const PLAN_INFO: Record<Plan, { name: string; price: number }> = {
  free: { name: "無料", price: 0 },
  light: { name: "ライト", price: 480 },
  standard: { name: "スタンダード", price: 980 },
  premium: { name: "プレミアム", price: 1980 },
};

const ORDER: Plan[] = ["free", "light", "standard", "premium"];

/** 機能ごとに、使えるようになる一番安いプラン */
export const FEATURE_PLAN = {
  allPatterns: "light", // 音階練習の全パターン（無料は3音スケールのみ）
  keyChange: "light", // スタートの音を変える
  longTone: "light", // ロングトーン練習
  rangeCheckRepeat: "light", // 音域チェックを2回以上
  historyUnlimited: "light", // 記録を7日より前まで見る
  weakNotes: "light", // ずれやすい音の分析
  weakDrill: "standard", // 苦手な音の集中練習
  customPattern: "standard", // 自分で作れる練習パターン
  recording: "standard", // 録音して聴き返す
  weeklyReport: "standard", // 週間AIレポート
  teacherShare: "premium", // 先生と共有（これから作る）
} as const satisfies Record<string, Plan>;

export type Feature = keyof typeof FEATURE_PLAN;

// AI講評の回数の上限は、サーバー側（server/src/ledger.ts の PLAN_LIMIT）で決めて数えている

/** 回数を使い切ったあとに買える追加チケット（1回あたりがプランより割安にならないようにする） */
export const TICKET_PACKS = [
  { count: 5, price: 200 },
  { count: 20, price: 700 },
];

export function isBeta(): boolean {
  return BETA;
}

export function currentPlan(): Plan {
  return BETA ? "premium" : "free";
}

export function can(feature: Feature): boolean {
  return ORDER.indexOf(currentPlan()) >= ORDER.indexOf(FEATURE_PLAN[feature]);
}

/** 使えない機能に出す案内文 */
export function lockedMessage(feature: Feature): string {
  const p = PLAN_INFO[FEATURE_PLAN[feature]];
  return `この機能は「${p.name}」プラン（月${p.price}円）以上で使えます。`;
}
