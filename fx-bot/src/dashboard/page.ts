// ダッシュボードの HTML と CSS
//   中身はブラウザ側（client.ts）が /api/status を読んで埋める
//   色は明るい表示・暗い表示それぞれに選んだもの（OS の設定に合わせるか、画面のボタンで切り替え）

/** 画面の骨組み。token はボタン操作（POST）のときにブラウザが送り返す合言葉 */
export function renderPage(token: string): string {
  if (!/^[0-9a-f]+$/.test(token)) throw new Error("token の形式が正しくありません");
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="fxbot-token" content="${token}">
<meta name="color-scheme" content="light dark">
<title>FX Bot ダッシュボード</title>
<link rel="icon" href="${FAVICON}">
<link rel="stylesheet" href="/app.css">
<script type="module" src="/client.js"></script>
</head>
<body>
<div class="app">
  <header class="top">
    <div class="brand">
      <h1>FX Bot</h1>
      <span id="mode-badge" class="badge"></span>
      <span id="bot-summary" class="muted"></span>
    </div>
    <div class="top-right">
      <span id="market-status"></span>
      <span id="conn-status"></span>
      <button id="theme-btn" class="btn ghost small" type="button"></button>
    </div>
  </header>

  <div id="banners"></div>

  <section class="card controls" aria-label="操作">
    <div class="controls-state">
      <div id="entry-status"></div>
      <p id="entry-note" class="muted"></p>
    </div>
    <div class="controls-buttons">
      <button id="entries-btn" class="btn" type="button" disabled>新規注文を止める</button>
      <button id="close-all-btn" class="btn" type="button" disabled>すべて決済…</button>
    </div>
    <p id="control-msg" class="control-msg" role="status" aria-live="polite"></p>
  </section>

  <section id="kpis" class="kpis" aria-label="いまの数字"></section>

  <div class="grid two">
    <section id="position-card" class="card" aria-labelledby="position-title"></section>
    <section id="decision-card" class="card" aria-labelledby="decision-title"></section>
  </div>

  <section id="chart-card" class="card" aria-labelledby="chart-title">
    <div class="card-head">
      <div>
        <h2 id="chart-title">損益の推移</h2>
        <p class="muted small">決済した取引の損益を足し上げたもの（API 手数料こみ）</p>
      </div>
      <div class="head-tools">
        <div id="range-seg" class="seg" role="group" aria-label="期間"></div>
        <div id="view-seg" class="seg" role="group" aria-label="表示の形"></div>
      </div>
    </div>
    <div id="chart" class="chart"></div>
    <div id="chart-table" class="table-wrap" hidden></div>
  </section>

  <section id="decisions-card" class="card" aria-labelledby="decisions-title">
    <div class="card-head">
      <div>
        <h2 id="decisions-title">判断の履歴</h2>
        <p class="muted small">行を選ぶと、上の「判断」の欄にくわしく出ます</p>
      </div>
    </div>
    <div id="decisions" class="table-wrap tall"></div>
  </section>

  <div class="grid two">
    <section id="trades-card" class="card" aria-labelledby="trades-title">
      <div class="card-head"><h2 id="trades-title">取引の履歴</h2></div>
      <div id="trades" class="table-wrap tall"></div>
    </section>
    <section id="logs-card" class="card" aria-labelledby="logs-title">
      <div class="card-head"><h2 id="logs-title">ログ</h2></div>
      <ol id="logs" class="logs"></ol>
    </section>
  </div>

  <details id="settings-card" class="card settings">
    <summary>設定</summary>
    <dl id="settings"></dl>
  </details>

  <footer class="muted small">
    このページは、Bot を動かしているパソコンからだけ開けます。表示は約3秒ごとに新しくなります。
  </footer>
</div>

<dialog id="close-dialog" aria-labelledby="close-title">
  <h2 id="close-title">すべて決済しますか？</h2>
  <p id="close-desc"></p>
  <p id="close-live" class="dialog-warn" hidden></p>
  <label class="check"><input type="checkbox" id="close-stop" checked> 新規注文も止める（おすすめ）</label>
  <div class="dialog-actions">
    <button id="close-cancel" class="btn" type="button">やめる</button>
    <button id="close-confirm" class="btn danger" type="button">決済する</button>
  </div>
</dialog>
</body>
</html>
`;
}

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#257de0"/><path d="M6 22l6-7 5 4 9-10" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  );

export const PAGE_CSS = `
:root {
  color-scheme: light;
  --page: #f9f9f9;
  --surface: #ffffff;
  --ink: #191919;
  --ink-2: #666666;
  --grid: #e7e7e7;
  --axis: #c2c2c2;
  --border: rgba(11, 11, 11, 0.10);
  --hover: rgba(11, 11, 11, 0.04);
  --selected: rgba(37, 125, 224, 0.10);
  --series-1: #257de0;
  --meter-track: #cce3fd;
  --profit: #006c10;
  --loss: #b42e2f;
  --zone-loss: rgba(236, 70, 71, 0.16);
  --zone-profit: rgba(37, 125, 224, 0.16);
  --good: #0aac23;
  --warning: #fbb315;
  --serious: #f18a59;
  --critical: #dc3c3d;
  --on-status: #ffffff;
  --on-warning: #0b0b0b;
  --danger-bg: #b42e2f;
  --shadow: 0 1px 2px rgba(11, 11, 11, 0.04);
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) {
    color-scheme: dark;
    --page: #0b0b0b;
    --surface: #191919;
    --ink: #efefef;
    --ink-2: #9c9c9c;
    --grid: #303030;
    --axis: #474747;
    --border: rgba(255, 255, 255, 0.10);
    --hover: rgba(255, 255, 255, 0.05);
    --selected: rgba(51, 140, 237, 0.16);
    --series-1: #338ced;
    --meter-track: #0e3d7e;
    --profit: #53c556;
    --loss: #f47174;
    --zone-loss: rgba(235, 98, 99, 0.22);
    --zone-profit: rgba(51, 140, 237, 0.22);
    --shadow: none;
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --page: #0b0b0b;
  --surface: #191919;
  --ink: #efefef;
  --ink-2: #9c9c9c;
  --grid: #303030;
  --axis: #474747;
  --border: rgba(255, 255, 255, 0.10);
  --hover: rgba(255, 255, 255, 0.05);
  --selected: rgba(51, 140, 237, 0.16);
  --series-1: #338ced;
  --meter-track: #0e3d7e;
  --profit: #53c556;
  --loss: #f47174;
  --zone-loss: rgba(235, 98, 99, 0.22);
  --zone-profit: rgba(51, 140, 237, 0.22);
  --shadow: none;
}

* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  background: var(--page);
  color: var(--ink);
  font: 14px/1.6 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif;
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3 { margin: 0; line-height: 1.3; }
h1 { font-size: 20px; font-weight: 700; }
h2 { font-size: 15px; font-weight: 650; }
h3 { font-size: 12px; font-weight: 600; color: var(--ink-2); margin: 14px 0 2px; }
p { margin: 0; }
button { font: inherit; color: inherit; }
.muted { color: var(--ink-2); }
.small { font-size: 12px; }
.num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.profit { color: var(--profit); }
.loss { color: var(--loss); }
:focus-visible { outline: 2px solid var(--series-1); outline-offset: 2px; border-radius: 4px; }
[hidden] { display: none !important; }

.app { max-width: 1240px; margin: 0 auto; padding: 20px 20px 40px; display: flex; flex-direction: column; gap: 16px; }

/* ヘッダー */
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 20px; }
.brand { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.top-right { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; }
.badge {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border);
  background: var(--surface); font-size: 12px; font-weight: 600;
}

/* 状態の表示（色だけでなく、形と言葉で伝える） */
.status { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
.status .icon { flex: none; }
.icon .good { fill: var(--good); }
.icon .warning { fill: var(--warning); }
.icon .serious { fill: var(--serious); }
.icon .critical { fill: var(--critical); }
.icon .neutral { fill: none; stroke: var(--ink-2); stroke-width: 1.5; }
.icon .mark { fill: none; stroke: var(--on-status); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.icon .mark-dark { fill: none; stroke: var(--on-warning); stroke-width: 1.8; stroke-linecap: round; }
.icon .dot { fill: var(--ink-2); }

/* お知らせの帯 */
#banners { display: flex; flex-direction: column; gap: 8px; }
#banners:empty { display: none; }
.banner {
  display: flex; align-items: flex-start; gap: 10px;
  padding: 10px 14px; border-radius: 10px; border: 1px solid var(--border);
  background: var(--surface); box-shadow: var(--shadow);
}
.banner .icon { margin-top: 3px; }
.banner strong { font-weight: 650; }

/* カード */
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
  padding: 16px 18px; box-shadow: var(--shadow); min-width: 0;
}
.card-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 16px; margin-bottom: 12px; }
.card-head .sub { margin-top: 2px; }
.head-tools { display: flex; flex-wrap: wrap; gap: 8px; }
.grid.two { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 16px; }
@media (max-width: 440px) {
  .grid.two { grid-template-columns: 1fr; }
  .app { padding: 12px; }
  .tile.hero .tile-value { font-size: 28px; }
  .tile-value { font-size: 22px; }
}
@media (max-width: 640px) { .wide-only { display: none; } }

/* 操作 */
.controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 20px; }
.controls-state { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.controls-state .status { font-size: 15px; font-weight: 600; }
.controls-buttons { display: flex; flex-wrap: wrap; gap: 8px; }
.control-msg { flex-basis: 100%; font-size: 13px; }
.control-msg:empty { display: none; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 36px; padding: 6px 14px; border-radius: 8px;
  border: 1px solid var(--axis); background: var(--surface); color: var(--ink);
  font-weight: 600; cursor: pointer;
}
.btn:hover:not(:disabled) { background: var(--hover); }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn.small { min-height: 30px; padding: 3px 10px; font-size: 12px; font-weight: 500; }
.btn.ghost { border-color: var(--border); }
.btn.danger { background: var(--danger-bg); border-color: var(--danger-bg); color: #ffffff; }
.btn.danger:hover:not(:disabled) { background: #9c2627; }
.link-btn { border: 0; background: none; padding: 2px 4px; color: var(--series-1); cursor: pointer; font-size: 12px; text-decoration: underline; }

/* 数字のタイル */
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 12px; }
.tile { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; box-shadow: var(--shadow); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tile-label { font-size: 12px; color: var(--ink-2); font-weight: 600; }
.tile-value { font-size: 26px; font-weight: 650; line-height: 1.25; letter-spacing: -0.01em; overflow-wrap: anywhere; }
.tile-value .unit { font-size: 14px; font-weight: 500; color: var(--ink-2); margin-left: 2px; }
.tile.hero .tile-value { font-size: 34px; }
.tile-sub { font-size: 12px; color: var(--ink-2); }
.tile .meter { margin-top: 8px; }

/* メーター（同じ青の濃淡で、残りを薄く） */
.meter { position: relative; height: 8px; border-radius: 4px; background: var(--meter-track); }
.meter-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 4px; background: var(--series-1); min-width: 0; }
.meter-mark { position: absolute; top: -4px; bottom: -4px; width: 2px; margin-left: -1px; background: var(--ink); border-radius: 1px; }
.meter-caption { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--ink-2); margin-top: 4px; }

/* ポジション */
.empty { color: var(--ink-2); padding: 18px 0 8px; }
.empty strong { display: block; color: var(--ink); font-size: 15px; font-weight: 600; margin-bottom: 2px; }
.pos-main { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 16px; margin-bottom: 14px; }
.pos-side { font-size: 24px; font-weight: 700; }
.pos-side .muted { font-size: 15px; font-weight: 500; margin-left: 6px; }
.pos-pnl { font-size: 24px; font-weight: 650; }
.pos-pnl .muted { font-size: 13px; font-weight: 500; margin-left: 6px; }
.ladder { position: relative; margin: 30px 4px 34px; }
.ladder-track { position: relative; height: 10px; border-radius: 5px; overflow: hidden; display: flex; }
.ladder-zone.loss-zone { background: var(--zone-loss); }
.ladder-zone.profit-zone { background: var(--zone-profit); }
.ladder-entry { position: absolute; top: -3px; height: 16px; width: 2px; margin-left: -1px; background: var(--ink-2); }
.ladder-now { position: absolute; top: -8px; height: 26px; width: 3px; margin-left: -1.5px; background: var(--ink); border-radius: 2px; }
.ladder-now-label { position: absolute; bottom: 22px; transform: translateX(-50%); white-space: nowrap; font-size: 12px; font-weight: 650; }
.ladder-label { position: absolute; top: 18px; font-size: 12px; color: var(--ink-2); white-space: nowrap; }
.ladder-label strong { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
.ladder-label.left { left: 0; }
.ladder-label.right { right: 0; text-align: right; }
.ladder-label.mid { transform: translateX(-50%); }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px 16px; margin: 0; }
.facts div { min-width: 0; }
.facts dt { font-size: 12px; color: var(--ink-2); }
.facts dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.reason-text { white-space: pre-wrap; overflow-wrap: anywhere; }

/* 判断 */
.dec-main { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; }
.dec-action { font-size: 24px; font-weight: 700; }
.dec-conf { font-size: 14px; color: var(--ink-2); }
.dec-conf strong { color: var(--ink); font-size: 18px; }
.dec-levels { margin-top: 4px; font-variant-numeric: tabular-nums; }
.dec-result { margin-top: 10px; padding: 8px 12px; border-radius: 8px; background: var(--hover); border: 1px solid var(--border); }
.dec-result strong { font-weight: 650; }
.conf-meter { margin-top: 10px; max-width: 420px; }
.foot-note { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 2px 14px; font-size: 12px; color: var(--ink-2); }

/* 切り替えボタン */
.seg { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--surface); }
.seg button { border: 0; background: none; padding: 4px 12px; min-height: 30px; font-size: 12px; cursor: pointer; color: var(--ink-2); }
.seg button + button { border-left: 1px solid var(--border); }
.seg button[aria-pressed="true"] { background: var(--selected); color: var(--ink); font-weight: 650; }
.seg button:hover { background: var(--hover); }

/* グラフ */
.chart { position: relative; min-height: 260px; }
.chart svg { display: block; width: 100%; height: auto; overflow: visible; }
.chart .grid-line { stroke: var(--grid); stroke-width: 1; shape-rendering: crispEdges; }
.chart .axis-line { stroke: var(--axis); stroke-width: 1; shape-rendering: crispEdges; }
.chart .zero-line { stroke: var(--ink-2); stroke-width: 1.5; stroke-dasharray: 5 4; }
.chart .axis-label { fill: var(--ink-2); font-size: 11px; font-variant-numeric: tabular-nums; }
.chart .ref-label { fill: var(--ink-2); font-size: 11px; }
.chart .area { fill: var(--series-1); fill-opacity: .10; stroke: none; }
.chart .line { fill: none; stroke: var(--series-1); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.chart .end-label { fill: var(--ink); font-size: 12px; font-weight: 650; font-variant-numeric: tabular-nums; }
.chart .crosshair { stroke: var(--ink-2); stroke-width: 1; }
.chart .marker { fill: var(--series-1); stroke: var(--surface); stroke-width: 2; }
.chart .hit { fill: transparent; cursor: crosshair; }
.chart-empty { display: flex; align-items: center; justify-content: center; min-height: 220px; color: var(--ink-2); text-align: center; }
.tooltip {
  position: absolute; pointer-events: none; z-index: 2; min-width: 180px;
  background: var(--surface); color: var(--ink); border: 1px solid var(--border); border-radius: 8px;
  padding: 8px 10px; font-size: 12px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
}
.tooltip .tt-title { font-weight: 650; margin-bottom: 2px; }
.tooltip .tt-row { display: flex; justify-content: space-between; gap: 16px; }
.tooltip .tt-row span:last-child { font-variant-numeric: tabular-nums; font-weight: 600; }

/* 表 */
.table-wrap { overflow: auto; }
.table-wrap.tall { max-height: 380px; }
table.data { width: 100%; border-collapse: collapse; font-size: 13px; }
table.data th { position: sticky; top: 0; z-index: 1; background: var(--surface); text-align: left; font-size: 12px; font-weight: 600; color: var(--ink-2); padding: 6px 10px; border-bottom: 1px solid var(--axis); white-space: nowrap; }
table.data th.num { text-align: right; }
table.data td { padding: 7px 10px; border-bottom: 1px solid var(--grid); vertical-align: top; }
table.data tr.clickable { cursor: pointer; }
table.data tr.clickable:hover td { background: var(--hover); }
table.data tr[aria-selected="true"] td { background: var(--selected); }
td.nowrap { white-space: nowrap; }
td.time { font-variant-numeric: tabular-nums; }
table.data caption { caption-side: top; text-align: left; padding: 0 0 6px; }
td.clamp > div { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
td.result { min-width: 140px; }
.empty-row { color: var(--ink-2); padding: 14px 10px; }

/* ログ */
.logs { list-style: none; margin: 0; padding: 0; max-height: 380px; overflow: auto; font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, "IPAGothic", monospace; }
.logs li { display: flex; gap: 8px; padding: 3px 0; border-bottom: 1px solid var(--grid); }
.logs time { color: var(--ink-2); flex: none; font-variant-numeric: tabular-nums; }
.logs .lvl { flex: none; display: inline-flex; align-items: center; gap: 4px; font-weight: 600; }
.logs .msg { overflow-wrap: anywhere; min-width: 0; }

/* 設定 */
.settings summary { cursor: pointer; font-weight: 650; font-size: 15px; }
.settings dl { display: grid; grid-template-columns: minmax(140px, max-content) 1fr; gap: 6px 20px; margin: 12px 0 0; }
.settings dt { color: var(--ink-2); }
.settings dd { margin: 0; overflow-wrap: anywhere; }

footer { text-align: center; padding-top: 8px; }

/* 確認の画面 */
dialog { border: 1px solid var(--border); border-radius: 14px; padding: 20px 22px; max-width: 440px; width: calc(100% - 32px); background: var(--surface); color: var(--ink); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25); }
dialog::backdrop { background: rgba(0, 0, 0, 0.45); }
dialog h2 { font-size: 17px; margin-bottom: 10px; }
dialog p { margin-bottom: 10px; }
.dialog-warn { display: flex; gap: 8px; align-items: flex-start; font-weight: 600; }
.check { display: flex; gap: 8px; align-items: center; margin: 8px 0 16px; cursor: pointer; }
.check input { width: 18px; height: 18px; }
.dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }

@media (forced-colors: active) {
  .meter, .ladder-track { border: 1px solid CanvasText; }
  .meter-fill, .ladder-now, .meter-mark { background: Highlight; }
}
`;
