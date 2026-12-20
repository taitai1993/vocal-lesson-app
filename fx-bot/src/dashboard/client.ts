/// <reference lib="dom" />
// ダッシュボードの画面（ブラウザで動く部分）
//   約3秒ごとに /api/status を読み、変わったところだけ描き直す
//   データの文字はすべて textContent で入れる（HTML としては解釈させない）

import * as f from "./format.js";
import type { DashboardData, DecisionView, EntryState, MarketState, PositionView, TradeView } from "./types.js";

type Tone = "good" | "warning" | "serious" | "critical" | "neutral";
type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined>;
type Point = TradeView & { cum: number };

const POLL_MS = 3000;
const HIDDEN_POLL_MS = 15000;
const SVG_NS = "http://www.w3.org/2000/svg";

const token = document.querySelector<HTMLMetaElement>('meta[name="fxbot-token"]')?.content ?? "";
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------- 小さな道具 ----------------

function setAttrs(e: Element, attrs: Attrs | null) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    e.setAttribute(k, v === true ? "" : String(v));
  }
}

function append(e: Element, children: Child[]) {
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
}

/** HTML の要素を作る（文字は textContent として入る） */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  setAttrs(e, attrs);
  append(e, children);
  return e;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: Child[]): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  setAttrs(e, attrs);
  append(e, children);
  return e;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** 状態のアイコン（色だけでなく形でも区別できるように） */
function icon(tone: Tone, size = 16): SVGSVGElement {
  const root = svg("svg", { class: "icon", viewBox: "0 0 16 16", width: size, height: size, "aria-hidden": "true", focusable: "false" });
  if (tone === "good") {
    root.append(svg("circle", { class: "good", cx: 8, cy: 8, r: 7 }), svg("path", { class: "mark", d: "M4.7 8.3l2.2 2.2 4.4-4.8" }));
  } else if (tone === "warning") {
    root.append(svg("path", { class: "warning", d: "M8 1.3l7.2 12.9H.8z" }), svg("path", { class: "mark-dark", d: "M8 6.2v3.4M8 11.8v.1" }));
  } else if (tone === "serious") {
    root.append(
      svg("rect", { class: "serious", x: 2.8, y: 2.8, width: 10.4, height: 10.4, rx: 1.8, transform: "rotate(45 8 8)" }),
      svg("path", { class: "mark", d: "M8 5.2v3.4M8 10.8v.1" }),
    );
  } else if (tone === "critical") {
    root.append(svg("circle", { class: "critical", cx: 8, cy: 8, r: 7 }), svg("path", { class: "mark", d: "M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" }));
  } else {
    root.append(svg("circle", { class: "neutral", cx: 8, cy: 8, r: 6 }), svg("circle", { class: "dot", cx: 8, cy: 8, r: 2.2 }));
  }
  return root;
}

/** アイコン＋言葉の状態表示 */
function status(tone: Tone, text: string): HTMLElement {
  return h("span", { class: "status" }, icon(tone), h("span", null, text));
}

function meter(pct: number, label: string, mark?: { pct: number; label: string }): HTMLElement {
  const fill = h("div", { class: "meter-fill" });
  fill.style.width = `${f.clamp(pct, 0, 100)}%`;
  const m = h("div", { class: "meter", role: "meter", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(pct), "aria-label": label }, fill);
  if (mark) {
    const mk = h("div", { class: "meter-mark", title: mark.label });
    mk.style.left = `${f.clamp(mark.pct, 0, 100)}%`;
    m.append(mk);
  }
  return m;
}

function th(text: string, num = false) {
  return h("th", { scope: "col", class: num ? "num" : null }, text);
}

// ---------------- 状態 ----------------

let data: DashboardData | null = null;
let failing = false;
let busy = false;
/** 選んだ判断の時刻（null なら最新を表示） */
let selected: number | null = null;
let range: f.RangeKey = "all";
let view: "chart" | "table" = "chart";
let hoverIndex: number | null = null;
let firstLogs = true;
const memo = new Map<string, string>();

/** 前回と同じ内容なら false（描き直さない） */
function changed(key: string, deps: unknown): boolean {
  const sig = JSON.stringify(deps);
  if (memo.get(key) === sig) return false;
  memo.set(key, sig);
  return true;
}

function rerender() {
  if (data) render(data);
}

// ---------------- 描画 ----------------

function render(d: DashboardData) {
  renderHeader(d);
  renderBanners(d);
  renderControls(d);
  renderKpis(d);
  renderPosition(d);
  renderDecision(d);
  renderChartCard(d);
  renderDecisionTable(d);
  renderTrades(d);
  renderLogs(d);
  renderSettings(d);
}

function marketStatus(m: MarketState): HTMLElement {
  if (m === "OPEN") return status("good", "取引時間中");
  if (m === "CLOSE") return status("neutral", "市場は閉まっています");
  if (m === "MAINTENANCE") return status("warning", "メンテナンス中");
  return status("neutral", "市場の状態を確認中");
}

function renderHeader(d: DashboardData) {
  const b = d.bot;
  if (changed("header", [b.mode, d.demo, b.symbol, b.timeframe, b.strategyLabel])) {
    const badge = byId("mode-badge");
    if (d.demo) badge.replaceChildren(icon("neutral"), "デモ（架空のデータ）");
    else if (b.mode === "live") badge.replaceChildren(icon("warning"), "本番（実際のお金）");
    else badge.replaceChildren(icon("neutral"), "ペーパー（お金は動きません）");
    byId("bot-summary").textContent = `${b.symbol.replace("_", "/")} · ${b.timeframe} · ${b.strategyLabel}`;
    document.title = `${d.demo ? "【デモ】" : b.mode === "live" ? "【本番】" : ""}FX Bot ダッシュボード`;
  }
  if (changed("market", b.marketStatus)) byId("market-status").replaceChildren(marketStatus(b.marketStatus));
}

function renderConnection() {
  const at = data?.generatedAt ?? 0;
  if (!changed("conn", [failing, at])) return;
  byId("conn-status").replaceChildren(failing ? status("critical", "Bot に接続できません") : status("good", `更新 ${f.clock(at, true)}`));
}

function renderBanners(d: DashboardData) {
  const items: [Tone, string, string][] = [];
  if (d.demo) items.push(["neutral", "デモ表示です。", "数字はすべて架空のもので、注文もしません。本物の画面は npm run paper（本番は npm run live）で Bot を動かしている間に開けます。"]);
  if (failing) items.push(["critical", "Bot と通信できません。", "Bot が止まっているか、パソコンがスリープしている可能性があります。表示は最後に受け取ったときのままです。"]);
  if (d.position && d.position.protected === false) {
    items.push(["critical", "損切り・利確の注文が出ていません。", "Bot が置き直しを試みています。GMOコインのアプリでもポジションを確認してください。"]);
  }
  if (d.pendingOrders > 0) items.push(["warning", "注文の結果を確認しています。", "通信が途切れた注文があります。次の見回りで GMOコインの建玉と照らし合わせます。"]);
  const err = d.bot.lastError;
  if (err && d.generatedAt - err.time < 10 * 60_000) items.push(["serious", `エラー（${f.clock(err.time)}）:`, err.message]);
  if (!changed("banners", items)) return;
  byId("banners").replaceChildren(
    ...items.map(([tone, title, body]) =>
      h("div", { class: "banner", role: tone === "critical" ? "alert" : "status" }, icon(tone), h("div", null, h("strong", null, title), " ", body)),
    ),
  );
}

const ENTRY_LABEL: Record<EntryState, [Tone, string]> = {
  open: ["good", "新規注文: 受け付けています"],
  stopped: ["warning", "新規注文: 止めています"],
  halted: ["critical", "新規注文: 今日は止まっています"],
  cooldown: ["warning", "新規注文: 休んでいます"],
  schedule: ["neutral", "新規注文: お休みの時間帯です"],
};

function renderControls(d: DashboardData) {
  const e = d.entries;
  const hasPos = d.position !== null;
  if (!changed("controls", [e, hasPos, busy, d.bot.marketStatus])) return;
  let [tone, label] = ENTRY_LABEL[e.state];
  let note: string;
  if (e.state === "stopped") note = "停止スイッチが入っています。持っているポジションの損切り・利確は、そのまま動きます";
  else if (e.reason) note = e.reason;
  else if (d.bot.marketStatus === "OPEN") note = "AI の判断がルールの条件を満たしたときだけ注文します";
  else {
    // 受け付けてはいるが、市場が開いていないので実際には注文しない
    tone = "neutral";
    if (d.bot.marketStatus === "CLOSE") {
      label = "新規注文: 市場が開くまでお休み";
      note = "市場が開いたら（ふだんは月曜 朝7:00）、判断と注文を始めます";
    } else if (d.bot.marketStatus === "MAINTENANCE") {
      label = "新規注文: メンテナンス中はお休み";
      note = "メンテナンスが終わったら、判断と注文を始めます";
    } else {
      label = "新規注文: 市場の状態を確認しています";
      note = "市場が開いていることを確かめてから注文します";
    }
  }
  byId("entry-status").replaceChildren(status(tone, label));
  byId("entry-note").textContent = note;
  const entriesBtn = byId<HTMLButtonElement>("entries-btn");
  entriesBtn.textContent = e.stopSwitch ? "新規注文を再開する" : "新規注文を止める";
  entriesBtn.disabled = busy;
  const closeBtn = byId<HTMLButtonElement>("close-all-btn");
  closeBtn.disabled = busy || !hasPos;
  closeBtn.title = hasPos ? "" : "ポジションはありません";
}

function renderKpis(d: DashboardData) {
  const p = d.position;
  const deps = [d.today, d.account, d.quote, d.usdJpy, p?.unrealizedJpy, p?.unrealizedPips, p?.side, p?.units, d.bot.strategy, d.bot.mode, d.limits, d.bot.marketStatus, d.priceDecimals];
  if (!changed("kpis", deps)) return;
  const t = d.today;
  const tiles: HTMLElement[] = [];

  // 今日の損益（確定）と、1日の損失上限までの残り
  const lossUsed = Math.max(0, -(t.realizedJpy + Math.min(0, d.account.unrealizedJpy ?? 0)));
  const maxLoss = d.limits.maxDailyLossJpy;
  tiles.push(
    h(
      "div",
      { class: "tile hero" },
      h("div", { class: "tile-label" }, "今日の損益（確定）"),
      h("div", { class: `tile-value ${f.tone(t.realizedJpy)}` }, f.signedYen(t.realizedJpy)),
      h("div", { class: "tile-sub" }, t.trades ? `${t.trades}回の取引（${t.wins}勝${t.trades - t.wins}敗）` : "今日はまだ取引していません"),
      meter(maxLoss > 0 ? (lossUsed / maxLoss) * 100 : 0, "1日の損失上限のうち、使った割合"),
      h("div", { class: "meter-caption" }, h("span", null, `損失の上限 ${f.yen(maxLoss)}`), h("span", null, `あと ${f.yen(Math.max(0, maxLoss - lossUsed))}`)),
    ),
  );

  // 含み損益
  tiles.push(
    h(
      "div",
      { class: "tile" },
      h("div", { class: "tile-label" }, "含み損益"),
      p && p.unrealizedJpy !== null ? h("div", { class: `tile-value ${f.tone(p.unrealizedJpy)}` }, f.signedYen(p.unrealizedJpy)) : h("div", { class: "tile-value muted" }, "—"),
      h(
        "div",
        { class: "tile-sub" },
        p ? `${f.sideLabel(p.side)} ${f.grouped(p.units)}通貨${p.unrealizedPips !== null ? `・${f.signedPips(p.unrealizedPips)}` : ""}` : "ポジションはありません",
      ),
    ),
  );

  // 資金
  const a = d.account;
  const fundsSub =
    d.bot.mode === "paper" && a.balanceJpy !== null
      ? `残高 ${f.yen(a.balanceJpy)}${p && a.unrealizedJpy ? `・含み損益 ${f.signedYen(a.unrealizedJpy)}` : ""}`
      : "GMOコインから1分ごとに取り直します";
  tiles.push(
    h(
      "div",
      { class: "tile" },
      h("div", { class: "tile-label" }, d.bot.mode === "live" ? "資金（時価評価総額）" : "資金（ペーパー）"),
      h("div", { class: "tile-value" }, a.equityJpy !== null ? f.yen(a.equityJpy) : "取得中…"),
      h("div", { class: "tile-sub" }, fundsSub),
    ),
  );

  // レート
  const q = d.quote;
  const dec = d.priceDecimals;
  tiles.push(
    h(
      "div",
      { class: "tile" },
      h("div", { class: "tile-label" }, `${d.bot.symbol.replace("_", "/")}（売値）`),
      h("div", { class: "tile-value" }, q ? f.price(q.bid, dec) : "—"),
      h(
        "div",
        { class: "tile-sub" },
        q ? `買値 ${f.price(q.ask, dec)}・スプレッド ${q.spreadPips.toFixed(1)} pips${quoteNote(d.bot.marketStatus)}` : "まだ取得していません",
      ),
    ),
  );

  // AI の利用
  if (d.bot.strategy === "ai") {
    const max = d.limits.maxAiCallsPerDay;
    tiles.push(
      h(
        "div",
        { class: "tile" },
        h("div", { class: "tile-label" }, "AI の利用（今日）"),
        h("div", { class: "tile-value" }, String(t.aiCalls), h("span", { class: "unit" }, `/ ${max}回`)),
        meter(max > 0 ? (t.aiCalls / max) * 100 : 0, "AI を呼んだ回数（1日の上限に対する割合）"),
        h("div", { class: "tile-sub" }, `費用 約 ${f.usd(t.aiCostUsd)}${d.usdJpy ? `（約 ${f.yen(t.aiCostUsd * d.usdJpy)}）` : ""}`),
      ),
    );
  } else {
    tiles.push(
      h(
        "div",
        { class: "tile" },
        h("div", { class: "tile-label" }, "AI の利用"),
        h("div", { class: "tile-value muted" }, "使っていません"),
        h("div", { class: "tile-sub" }, "テクニカル戦略（決まったルールで判断）"),
      ),
    );
  }
  byId("kpis").replaceChildren(...tiles);
}

function fact(label: string, value: string): HTMLElement {
  return h("div", null, h("dt", null, label), h("dd", null, value));
}

/** 損切り〜利確の間で、いまの値がどこにいるか */
function priceLadder(p: PositionView, dec: number): HTMLElement {
  const entryPct = f.ladderPercent(p.side, p.stopLoss, p.takeProfit, p.entryPrice);
  const lossZone = h("div", { class: "ladder-zone loss-zone" });
  lossZone.style.width = `${entryPct}%`;
  const profitZone = h("div", { class: "ladder-zone profit-zone" });
  profitZone.style.width = `${100 - entryPct}%`;
  const entry = h("div", { class: "ladder-entry" });
  entry.style.left = `${entryPct}%`;
  const children: Node[] = [h("div", { class: "ladder-track" }, lossZone, profitZone), entry];
  let label = `損切り ${f.price(p.stopLoss, dec)}、建値 ${f.price(p.entryPrice, dec)}、利確 ${f.price(p.takeProfit, dec)}`;
  if (p.currentPrice !== null) {
    const nowPct = f.ladderPercent(p.side, p.stopLoss, p.takeProfit, p.currentPrice);
    const marker = h("div", { class: "ladder-now" });
    marker.style.left = `${nowPct}%`;
    const nowLabel = h("div", { class: "ladder-now-label" }, `いま ${f.price(p.currentPrice, dec)}`);
    nowLabel.style.left = `${f.clamp(nowPct, 12, 88)}%`;
    children.push(marker, nowLabel);
    label += `。いまの値 ${f.price(p.currentPrice, dec)}`;
  }
  children.push(
    h("div", { class: "ladder-label left" }, "損切り ", h("strong", null, f.price(p.stopLoss, dec))),
    h("div", { class: "ladder-label right" }, "利確 ", h("strong", null, f.price(p.takeProfit, dec))),
  );
  const mid = h("div", { class: "ladder-label mid" }, "建値");
  mid.style.left = `${entryPct}%`;
  children.push(mid);
  return h("div", { class: "ladder", role: "img", "aria-label": label }, ...children);
}

/** 建値のラベルが端のラベルと重なるなら隠す（画面に置いたあとで測る） */
function hideOverlappingLabels(card: HTMLElement) {
  const mid = card.querySelector<HTMLElement>(".ladder-label.mid");
  if (!mid) return;
  const m = mid.getBoundingClientRect();
  for (const other of card.querySelectorAll<HTMLElement>(".ladder-label.left, .ladder-label.right")) {
    const o = other.getBoundingClientRect();
    if (m.left < o.right + 14 && o.left < m.right + 14) {
      mid.hidden = true;
      return;
    }
  }
}

function renderPosition(d: DashboardData) {
  const p = d.position;
  if (!changed("position", [p, d.priceDecimals, d.bot.marketStatus, Math.floor(d.generatedAt / 60_000)])) return;
  const card = byId("position-card");
  let badge: HTMLElement | null = null;
  if (p) {
    if (p.protected === null) badge = status("neutral", "損切り・利確は Bot が見張ります");
    else badge = p.protected ? status("good", "損切り・利確の注文あり") : status("critical", "損切り・利確の注文がありません");
  }
  const head = h("div", { class: "card-head" }, h("h2", { id: "position-title" }, "ポジション"), badge);
  if (!p) {
    card.replaceChildren(
      head,
      h(
        "div",
        { class: "empty" },
        h("strong", null, "ポジションはありません"),
        d.bot.marketStatus === "OPEN" ? "AI が「買い」か「売り」と判断し、ルールの条件を満たすと建てます" : "市場が開いたら、判断を始めます",
      ),
    );
    return;
  }
  const dec = d.priceDecimals;
  const main = h(
    "div",
    { class: "pos-main" },
    h("div", { class: "pos-side" }, f.sideLabel(p.side), h("span", { class: "muted" }, `${f.grouped(p.units)}通貨`)),
    p.unrealizedJpy !== null
      ? h("div", { class: `pos-pnl ${f.tone(p.unrealizedJpy)}` }, f.signedYen(p.unrealizedJpy), p.unrealizedPips !== null ? h("span", { class: "muted" }, f.signedPips(p.unrealizedPips)) : null)
      : null,
  );
  const facts = h(
    "dl",
    { class: "facts" },
    fact("建値", f.price(p.entryPrice, dec)),
    fact("いまの値", p.currentPrice !== null ? f.price(p.currentPrice, dec) : "—"),
    fact("建てた時刻", f.dateTime(p.openedAt)),
    fact("持っている時間", f.duration(d.generatedAt - p.openedAt)),
  );
  const nodes: Node[] = [head, main, priceLadder(p, dec), facts];
  if (p.reason) nodes.push(h("h3", null, "建てた理由"), h("p", { class: "reason-text" }, p.reason));
  card.replaceChildren(...nodes);
  hideOverlappingLabels(card);
}

/** 市場が開いていないときのレートは、取引できる値ではないので注記する */
function quoteNote(m: MarketState): string {
  if (m === "OPEN") return "";
  if (m === "CLOSE") return "（市場が閉まっている間の参考値）";
  if (m === "MAINTENANCE") return "（メンテナンス中の参考値）";
  return "（参考値）";
}

function nextText(d: DashboardData): string {
  if (d.bot.marketStatus === "CLOSE") return "市場が開いたら判断を始めます（ふだんは月曜 朝7:00 から）";
  if (d.bot.marketStatus !== "OPEN") return "市場の状態を確認しています";
  const next = `次の判断: ${f.clock(d.bot.nextBarCloseAt)} ごろ（${d.bot.timeframe}が確定したあと）`;
  if (!d.position && d.entries.state !== "open") return `${next}。いまは新規注文しないので、${d.bot.strategy === "ai" ? "AI は呼びません" : "判断はお休みです"}`;
  return next;
}

function renderDecision(d: DashboardData) {
  const list = d.decisions;
  const dec: DecisionView | null = (selected !== null ? list.find((x) => x.time === selected) : list[0]) ?? null;
  const latest = dec === null || dec === list[0];
  const deps = [dec, latest, d.bot.evaluating, d.bot.nextBarCloseAt, d.bot.marketStatus, d.entries.state, d.position === null, d.bot.strategy, d.limits.minConfidence, d.priceDecimals];
  if (!changed("decision", deps)) return;
  const card = byId("decision-card");
  const sub = dec ? `${f.dateTime(dec.time)}${dec.trigger ? `・${f.triggerLabel(dec.trigger)}` : ""}${latest ? "" : "（履歴から選んだ判断）"}` : "";
  let right: HTMLElement | null = null;
  if (!latest) {
    right = h("button", { class: "btn small", type: "button" }, "最新の判断を見る");
    right.addEventListener("click", () => {
      selected = null;
      rerender();
    });
  } else if (d.bot.evaluating) {
    right = status("neutral", d.bot.strategy === "ai" ? "AI が考えています…" : "判断しています…");
  }
  const head = h(
    "div",
    { class: "card-head" },
    h("div", null, h("h2", { id: "decision-title" }, d.bot.strategy === "ai" ? "AI の判断" : "判断（テクニカル）"), sub ? h("p", { class: "muted small" }, sub) : null),
    right,
  );
  const nodes: Node[] = [head];
  const dp = d.priceDecimals;
  if (!dec) {
    nodes.push(h("div", { class: "empty" }, h("strong", null, "まだ判断していません"), nextText(d)));
  } else if (dec.error) {
    nodes.push(h("div", { class: "dec-main" }, status("warning", "判断できませんでした")), h("p", { class: "reason-text" }, dec.error));
    if (dec.result) nodes.push(h("div", { class: "dec-result" }, h("span", { class: "muted" }, "そのあと: "), h("strong", null, dec.result)));
  } else {
    nodes.push(
      h(
        "div",
        { class: "dec-main" },
        h("span", { class: "dec-action" }, f.actionLabel(dec.action)),
        h("span", { class: "dec-conf" }, "確信度 ", h("strong", null, String(dec.confidence)), " / 100"),
      ),
      h(
        "div",
        { class: "conf-meter" },
        meter(dec.confidence, "確信度", { pct: d.limits.minConfidence, label: `基準 ${d.limits.minConfidence}` }),
        h("div", { class: "meter-caption" }, h("span", null, "確信度"), h("span", null, `基準 ${d.limits.minConfidence} 以上で新規注文`)),
      ),
    );
    if (dec.stopLoss !== undefined && dec.takeProfit !== undefined) {
      nodes.push(h("div", { class: "dec-levels" }, `損切り ${f.price(dec.stopLoss, dp)} / 利確 ${f.price(dec.takeProfit, dp)}`));
    }
    if (dec.result) nodes.push(h("div", { class: "dec-result" }, h("span", { class: "muted" }, "そのあと: "), h("strong", null, dec.result)));
    nodes.push(h("h3", null, "理由"), h("p", { class: "reason-text" }, dec.reason || "—"));
    if (dec.marketView) nodes.push(h("h3", null, "相場の見立て"), h("p", { class: "reason-text" }, dec.marketView));
  }
  const foot: string[] = [];
  if (dec?.costUsd !== undefined) foot.push(`AI 費用 約 ${f.usd(dec.costUsd)}${dec.model ? `（${dec.model}）` : ""}`);
  if (latest && dec) foot.push(nextText(d));
  if (foot.length) nodes.push(h("div", { class: "foot-note" }, ...foot.map((t) => h("span", null, t))));
  card.replaceChildren(...nodes);
}

// ---------------- グラフ ----------------

function renderSegments() {
  const rangeSeg = byId("range-seg");
  const viewSeg = byId("view-seg");
  if (!rangeSeg.childElementCount) {
    for (const r of f.RANGES) {
      const b = h("button", { type: "button", "data-key": r.key }, r.label);
      b.addEventListener("click", () => {
        range = r.key;
        hoverIndex = null;
        rerender();
      });
      rangeSeg.append(b);
    }
    for (const [key, label] of [
      ["chart", "グラフ"],
      ["table", "表"],
    ] as const) {
      const b = h("button", { type: "button", "data-key": key }, label);
      b.addEventListener("click", () => {
        view = key;
        rerender();
      });
      viewSeg.append(b);
    }
  }
  for (const b of rangeSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.key === range));
  for (const b of viewSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.key === view));
}

function renderChartCard(d: DashboardData) {
  renderSegments();
  const box = byId("chart");
  const table = byId("chart-table");
  const trades = d.trades;
  const width = Math.round(box.clientWidth);
  const deps = [trades.length, trades[trades.length - 1]?.id, range, view, Math.floor(d.generatedAt / 60_000), width, d.today.dayStart, d.priceDecimals];
  if (!changed("chart", deps)) return;
  const start = f.rangeStart(range, d.generatedAt, d.today.dayStart, trades[0]?.openedAt ?? null);
  const pts = f.cumulative(trades, start);
  box.hidden = view !== "chart";
  table.hidden = view !== "table";
  if (view === "chart") drawChart(box, pts, start, d);
  else drawChartTable(table, pts);
}

function drawChart(box: HTMLElement, pts: Point[], start: number, d: DashboardData) {
  if (!pts.length) {
    box.replaceChildren(
      h("div", { class: "chart-empty" }, range === "all" ? "まだ決済した取引はありません。決済すると、ここに損益の推移が出ます" : "この期間に決済した取引はありません"),
    );
    return;
  }
  const W = Math.max(320, Math.round(box.clientWidth || 800));
  const H = 260;
  const M = { top: 14, right: 86, bottom: 28, left: 78 };
  const pw = W - M.left - M.right;
  const ph = H - M.top - M.bottom;
  const last = pts[pts.length - 1];
  const end = Math.max(d.generatedAt, last.closedAt);
  const t0 = Math.min(start, pts[0].closedAt);
  const span = Math.max(1, end - t0);
  const values = pts.map((p) => p.cum);
  const ticks = f.niceTicks(Math.min(0, ...values), Math.max(0, ...values), 5);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const X = (t: number) => r1(M.left + ((t - t0) / span) * pw);
  const Y = (v: number) => r1(M.top + ((hi - v) / (hi - lo || 1)) * ph);

  const root = svg("svg", {
    viewBox: `0 0 ${W} ${H}`,
    width: W,
    height: H,
    role: "img",
    "aria-label": `損益の推移。${pts.length}件の取引で、累計 ${f.signedYen(last.cum)}。表で見るには「表」を選んでください`,
  });
  // 目盛り線（0 は点線の基準線として別に描く）
  for (const v of ticks) {
    if (v !== 0 && v !== lo) root.append(svg("line", { class: "grid-line", x1: M.left, x2: W - M.right, y1: Y(v), y2: Y(v) }));
    root.append(svg("text", { class: "axis-label", x: M.left - 8, y: Y(v) + 4, "text-anchor": "end" }, f.signedYen(v)));
  }
  if (lo !== 0) root.append(svg("line", { class: "axis-line", x1: M.left, x2: W - M.right, y1: Y(lo), y2: Y(lo) }));
  for (const tk of f.timeTicks(t0, end, Math.max(2, Math.floor(pw / 90)))) {
    root.append(svg("text", { class: "axis-label", x: X(tk.t), y: H - 6, "text-anchor": "middle" }, tk.label));
  }
  root.append(svg("line", { class: "zero-line", x1: M.left, x2: W - M.right, y1: Y(0), y2: Y(0) }));

  // 累計は決済したときだけ変わるので、階段の形で描く
  let line = `M${X(t0)},${Y(0)}`;
  for (const p of pts) line += `H${X(p.closedAt)}V${Y(p.cum)}`;
  line += `H${X(end)}`;
  root.append(svg("path", { class: "area", d: `${line}V${Y(0)}H${X(t0)}Z` }), svg("path", { class: "line", d: line }));
  root.append(svg("text", { class: "end-label", x: X(end) + 8, y: Y(last.cum) + 4 }, f.signedYen(last.cum)));

  // なぞると、その取引の中身を出す（矢印キーでも選べる）
  const cross = svg("line", { class: "crosshair", x1: 0, x2: 0, y1: M.top, y2: M.top + ph, visibility: "hidden" });
  const marker = svg("circle", { class: "marker", r: 5, cx: 0, cy: 0, visibility: "hidden" });
  const hit = svg("rect", {
    class: "hit",
    x: M.left - 12,
    y: M.top,
    width: pw + 24,
    height: ph,
    tabindex: 0,
    "aria-label": "グラフの取引を、左右の矢印キーで選べます",
  });
  root.append(cross, marker, hit);
  const tip = h("div", { class: "tooltip", hidden: true });
  box.replaceChildren(root, tip);

  const show = (i: number) => {
    hoverIndex = i;
    const p = pts[i];
    const x = X(p.closedAt);
    const y = Y(p.cum);
    cross.setAttribute("x1", String(x));
    cross.setAttribute("x2", String(x));
    cross.setAttribute("visibility", "visible");
    marker.setAttribute("cx", String(x));
    marker.setAttribute("cy", String(y));
    marker.setAttribute("visibility", "visible");
    tip.replaceChildren(
      h("div", { class: "tt-title" }, f.dateTime(p.closedAt)),
      h("div", { class: "muted" }, `${f.sideLabel(p.side)} ${f.grouped(p.units)}通貨・${p.exitReason}`),
      h("div", { class: "tt-row" }, h("span", null, "この取引"), h("span", null, f.signedYen(p.pnlJpy))),
      h("div", { class: "tt-row" }, h("span", null, "累計"), h("span", null, f.signedYen(p.cum))),
    );
    tip.hidden = false;
    const scale = root.getBoundingClientRect().width / W || 1;
    const tw = tip.offsetWidth;
    let left = x * scale + 14;
    if (left + tw > box.clientWidth) left = x * scale - 14 - tw;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${Math.max(0, Math.min(y * scale - 24, H * scale - tip.offsetHeight))}px`;
  };
  const hide = () => {
    hoverIndex = null;
    cross.setAttribute("visibility", "hidden");
    marker.setAttribute("visibility", "hidden");
    tip.hidden = true;
  };
  const nearest = (clientX: number) => {
    const rect = root.getBoundingClientRect();
    const x = (clientX - rect.left) * (W / rect.width);
    let best = 0;
    let bestDist = Infinity;
    pts.forEach((p, i) => {
      const dist = Math.abs(X(p.closedAt) - x);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    });
    return best;
  };
  hit.addEventListener("pointermove", (ev) => show(nearest(ev.clientX)));
  hit.addEventListener("pointerleave", hide);
  hit.addEventListener("focus", () => show(hoverIndex ?? pts.length - 1));
  hit.addEventListener("blur", hide);
  hit.addEventListener("keydown", (ev) => {
    const cur = hoverIndex ?? pts.length - 1;
    let next: number | null = null;
    if (ev.key === "ArrowLeft") next = Math.max(0, cur - 1);
    else if (ev.key === "ArrowRight") next = Math.min(pts.length - 1, cur + 1);
    else if (ev.key === "Home") next = 0;
    else if (ev.key === "End") next = pts.length - 1;
    else if (ev.key === "Escape") return hide();
    if (next === null) return;
    ev.preventDefault();
    show(next);
  });
  if (hoverIndex !== null && hoverIndex < pts.length) show(hoverIndex);
}

function drawChartTable(box: HTMLElement, pts: Point[]) {
  if (!pts.length) {
    box.replaceChildren(h("p", { class: "empty-row" }, "この期間に決済した取引はありません"));
    return;
  }
  const rows = pts.map((p) =>
    h(
      "tr",
      null,
      h("td", { class: "nowrap time" }, f.dateTime(p.closedAt)),
      h("td", { class: "nowrap" }, `${f.sideLabel(p.side)} ${f.grouped(p.units)}通貨`),
      h("td", { class: `num ${f.tone(p.pnlJpy)}` }, f.signedYen(p.pnlJpy)),
      h("td", { class: `num ${f.tone(p.cum)}` }, f.signedYen(p.cum)),
      h("td", { class: "clamp" }, h("div", { title: p.exitReason }, p.exitReason)),
    ),
  );
  box.replaceChildren(
    h(
      "table",
      { class: "data" },
      h("caption", { class: "muted small" }, `${pts.length}件の取引（古い順）・最後の累計 ${f.signedYen(pts[pts.length - 1].cum)}`),
      h("thead", null, h("tr", null, th("決済した時刻"), th("売買"), th("この取引", true), th("累計", true), th("決済の理由"))),
      h("tbody", null, ...rows),
    ),
  );
}

// ---------------- 表とログ ----------------

function renderDecisionTable(d: DashboardData) {
  const first = d.decisions[0];
  if (!changed("dtable", [d.decisions.length, first?.time, first?.result, selected, f.monthDay(d.generatedAt)])) return;
  const wrap = byId("decisions");
  if (!d.decisions.length) {
    wrap.replaceChildren(h("p", { class: "empty-row" }, "まだ判断していません"));
    return;
  }
  const rows = d.decisions.map((x, i) => {
    const isSelected = selected === null ? i === 0 : selected === x.time;
    const tr = h(
      "tr",
      { class: "clickable", tabindex: 0, "aria-selected": isSelected ? "true" : "false" },
      h("td", { class: "nowrap time" }, f.smartTime(x.time, d.generatedAt)),
      h("td", { class: "nowrap" }, x.error ? status("warning", "判断できず") : f.actionLabel(x.action)),
      h("td", { class: "num" }, x.error ? "—" : String(x.confidence)),
      h("td", { class: "clamp result" }, h("div", { title: x.result ?? "" }, x.result ?? "—")),
      h("td", { class: "clamp wide-only" }, h("div", { title: x.error ?? x.reason }, x.error ?? x.reason)),
    );
    const pick = () => {
      selected = i === 0 ? null : x.time;
      rerender();
      byId("decision-card").scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    tr.addEventListener("click", pick);
    tr.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        pick();
      }
    });
    return tr;
  });
  wrap.replaceChildren(
    h(
      "table",
      { class: "data" },
      h("thead", null, h("tr", null, th("時刻"), th("判断"), th("確信度", true), th("そのあと"), h("th", { scope: "col", class: "wide-only" }, "理由"))),
      h("tbody", null, ...rows),
    ),
  );
}

function renderTrades(d: DashboardData) {
  const last = d.trades[d.trades.length - 1];
  if (!changed("trades", [d.trades.length, last?.id, d.priceDecimals, f.monthDay(d.generatedAt)])) return;
  const wrap = byId("trades");
  if (!d.trades.length) {
    wrap.replaceChildren(h("p", { class: "empty-row" }, "まだ決済した取引はありません"));
    return;
  }
  const dec = d.priceDecimals;
  const rows = d.trades
    .slice(-100)
    .reverse()
    .map((t) =>
      h(
        "tr",
        null,
        h("td", { class: "nowrap time" }, f.dateTime(t.closedAt)),
        h("td", { class: "nowrap" }, `${f.sideLabel(t.side)} ${f.grouped(t.units)}`),
        h("td", { class: "num" }, `${f.price(t.entryPrice, dec)} → ${f.price(t.exitPrice, dec)}`),
        h("td", { class: `num ${f.tone(t.pnlJpy)}` }, f.signedYen(t.pnlJpy)),
        h(
          "td",
          { class: "clamp" },
          h("div", { title: t.exitReason }, t.exitReason),
          h("div", { class: "muted small" }, `${f.duration(t.closedAt - t.openedAt)} 持った`),
        ),
      ),
    );
  wrap.replaceChildren(
    h(
      "table",
      { class: "data" },
      h("thead", null, h("tr", null, th("決済した時刻"), th("売買・数量"), th("建値 → 決済値", true), th("損益", true), th("決済の理由"))),
      h("tbody", null, ...rows),
    ),
  );
}

function renderLogs(d: DashboardData) {
  const last = d.logs[d.logs.length - 1];
  if (!changed("logs", [d.logs.length, last?.time, last?.message])) return;
  const list = byId("logs");
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 32;
  if (!d.logs.length) {
    list.replaceChildren(h("li", { class: "muted" }, "まだログはありません"));
    return;
  }
  list.replaceChildren(
    ...d.logs.map((l) =>
      h(
        "li",
        null,
        h("time", null, f.clock(l.time, true)),
        l.level === "ERROR" ? h("span", { class: "lvl" }, icon("critical", 12), "エラー") : l.level === "WARN" ? h("span", { class: "lvl" }, icon("warning", 12), "注意") : null,
        h("span", { class: "msg" }, l.message),
      ),
    ),
  );
  if (atBottom || firstLogs) list.scrollTop = list.scrollHeight;
  firstLogs = false;
}

function renderSettings(d: DashboardData) {
  if (!changed("settings", d.settings)) return;
  byId("settings").replaceChildren(...d.settings.flatMap((s) => [h("dt", null, s.label), h("dd", null, s.value)]));
}

// ---------------- 操作 ----------------

function showMessage(tone: Tone, text: string) {
  byId("control-msg").replaceChildren(status(tone, text));
}

async function post(path: string, body: unknown): Promise<void> {
  busy = true;
  rerender();
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-FXBot-Token": token },
      body: JSON.stringify(body),
    });
    const r = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
    if (r.ok) showMessage("good", r.message ?? "完了しました");
    else showMessage("critical", r.error ?? `うまくいきませんでした（HTTP ${res.status}）`);
  } catch {
    showMessage("critical", "Bot に接続できませんでした");
  } finally {
    busy = false;
    await poll();
  }
}

async function onEntriesClick() {
  if (!data) return;
  const enable = data.entries.stopSwitch;
  if (enable && data.bot.mode === "live" && !data.demo && !window.confirm("本番の口座で、新規注文の受け付けを再開しますか？")) return;
  await post("/api/entries", { enabled: enable });
}

function openCloseDialog() {
  const p = data?.position;
  if (!data || !p) return;
  byId("close-desc").textContent = `${f.sideLabel(p.side)} ${f.grouped(p.units)}通貨${p.unrealizedJpy !== null ? `（含み損益 ${f.signedYen(p.unrealizedJpy)}）` : ""}を、いまのレートで決済します。`;
  const live = byId("close-live");
  if (data.bot.mode === "live" && !data.demo) {
    live.replaceChildren(icon("warning"), h("span", null, "本番の口座で、実際に成行で決済します。"));
    live.hidden = false;
  } else {
    live.hidden = true;
  }
  byId<HTMLDialogElement>("close-dialog").showModal();
}

// ---------------- 表示の明るさ ----------------

const THEMES = ["auto", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const THEME_LABEL: Record<Theme, string> = { auto: "表示: 自動", light: "表示: 明るい", dark: "表示: 暗い" };

function applyTheme(theme: Theme) {
  if (theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  byId("theme-btn").textContent = THEME_LABEL[theme];
  try {
    localStorage.setItem("fxbot-theme", theme);
  } catch {
    // 保存できなくても表示は切り替わる
  }
}

function savedTheme(): Theme {
  try {
    const t = localStorage.getItem("fxbot-theme");
    if (t === "light" || t === "dark" || t === "auto") return t;
  } catch {
    // 読めなければ自動
  }
  return "auto";
}

// ---------------- 読み込み ----------------

let timer: number | undefined;

async function poll(): Promise<void> {
  window.clearTimeout(timer);
  try {
    const res = await fetch("/api/status", { cache: "no-store", headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as DashboardData;
    failing = false;
    render(data);
  } catch {
    failing = true;
    if (data) renderBanners(data);
  }
  renderConnection();
  timer = window.setTimeout(() => void poll(), document.hidden ? HIDDEN_POLL_MS : POLL_MS);
}

function init() {
  let theme = savedTheme();
  applyTheme(theme);
  byId("theme-btn").addEventListener("click", () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    applyTheme(theme);
  });
  byId("entries-btn").addEventListener("click", () => void onEntriesClick());
  byId("close-all-btn").addEventListener("click", openCloseDialog);
  const dialog = byId<HTMLDialogElement>("close-dialog");
  byId("close-cancel").addEventListener("click", () => dialog.close());
  byId("close-confirm").addEventListener("click", () => {
    const stopEntries = byId<HTMLInputElement>("close-stop").checked;
    dialog.close();
    void post("/api/close-all", { stopEntries });
  });
  new ResizeObserver(() => {
    if (data) renderChartCard(data);
  }).observe(byId("chart-card"));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void poll();
  });
  void poll();
}

init();
