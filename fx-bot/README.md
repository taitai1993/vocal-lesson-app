# FX Bot（GMOコイン 外国為替FX × Claude）

AI（Claude）が相場を見て売買の判断をし、GMOコインの外国為替FXで自動で注文するツールです。
数秒ごとにレートを見続け、15分足が確定するたび（と急に大きく動いたとき）に Claude に判断を聞きます。
**損切り・利確・損失の上限などの安全装置は、AI ではなくプログラムが必ず守らせます。**

> ⚠️ **大切なこと**
> - FX は元本を失うおそれがあります。このツールは利益を約束しません。AI の判断も間違えます。
> - いきなり本番で動かさず、**バックテスト → ペーパートレード（お金を使わない練習）→ 少額の本番** の順で試してください。
> - 投資の判断と結果は、使う人ご自身の責任です。

---

## しくみ

```
 数秒ごと    レートを取得 ─┬─ ペーパー: 損切り・利確に届いたか判定
                          ├─ 本番: 30秒ごとに GMO の建玉を見回り（利確・損切りされたか、守りの注文があるか）
                          └─ 1日の損失上限・週末前の決済のチェック

 15分足の確定  最新の足を取得 → 指標を計算 → Claude に判断を聞く（BUY / SELL / HOLD / CLOSE）
 （急変動時も）              → リスク管理のチェック → 通れば注文
```

- **判断するのは Claude**：ローソク足（15分足と1時間足）、EMA・RSI・MACD・ボリンジャーバンド・ATR・ADX、保有ポジション、その日の成績、直近の自分の判断を渡し、「売買の方向・確信度・損切り価格・利確価格・理由」を決まった形（構造化出力）で返してもらいます。
- **本番の損切り・利確は GMO 側に置きます**：建てた直後に、損切り＋利確の OCO 決済注文を GMOコインに出します。Bot が止まっても、パソコンが落ちても、損切り・利確は GMO 側で実行されます。
- **ペーパートレード**：本物のレートを使い、お金を動かさずに「注文したことにして」成績を記録します。

## 安全装置（AI がどう判断しても、ここは越えません）

| 安全装置 | 内容（初期値） |
|---|---|
| ポジションは1つまで | 同時に持つのは1つ。結果を確かめ中の注文があるうちも新規注文しない |
| 損切り・利確は必須 | 損切り幅 5〜50 pips、利確幅は損切り幅の 1.0 倍以上でないと注文しない |
| 確信度 | AI の確信度が 60 未満なら注文しない |
| スプレッド | 1.5 pips より広いときは注文しない |
| 価格のずれ（スリッページ） | 成行注文は、見ていた価格より 3 pips 以上不利なら約定させない |
| 1日の損失上限 | 確定＋含み損が 3,000円 に達したら全決済し、その日（朝6:00まで）は新規注文しない |
| 連敗の休止 | 3連敗したら 120分 新規注文を休む |
| 時間帯 | 早朝 5:00〜8:00（スプレッドが広がりやすい）は新規注文しない |
| 週末 | 金曜 23:00 以降は新規注文しない。土曜 4:00 に全決済（週明けの窓開け対策） |
| AI の費用 | Claude を呼ぶのは1日 150回まで。ポジションが無く新規注文もできない時間は呼ばない |
| 緊急停止 | `STOP` という名前のファイルを作ると新規注文を止める（消すと再開） |
| 守りの注文の見回り | OCO が無い建玉を見つけたら置き直す。置けなければすぐ決済して通知 |
| 手動の取引には触らない | Bot が建てていない建玉は決済しない |

時刻はすべて日本時間です。数値は `config.json` で変えられます。

---

## 必要なもの

1. **Node.js 22 以上**（https://nodejs.org/ ）
2. **Claude を使うための準備**（AI が判断するために必要。どちらか一方）
   - 自分のパソコンで動かすなら：Anthropic の公式 CLI `ant` で `ant auth login` を実行してサインイン（ブラウザで Claude Console にログインします。APIキーを作る必要はありません）
     - `ant` の入れ方：Mac は `brew install anthropics/tap/ant`、Go が入っていれば `go install github.com/anthropics/anthropic-cli/v2/cmd/ant@latest`、Linux / WSL は https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart のコマンド
     - このサインインは数週間で期限が切れます。24時間ずっと動かすなら、下の APIキーの方が安心です
   - VPS・Docker で動かすなら：https://platform.claude.com/keys/api-keys で APIキーを作り、`.env` の `ANTHROPIC_API_KEY` に書く
   - Claude Console は claude.ai（チャット）とは別のアカウントで、API の利用料も別に請求されます（Max・Team などのプランには、毎月の API クレジットが付くものがあります）
3. **GMOコインの外国為替FX口座と APIキー**（本番だけ。バックテストとペーパートレードには不要）
4. **ずっと動かしておけるパソコンか VPS**（スリープすると止まります。下の「24時間動かすには」を参照）

## はじめかた

```bash
cd fx-bot
npm install

# 1. 設定（そのままでも動きます。変えたいときだけ）
cp config.example.json config.json   # 数値を好みに書き換える
cp .env.example .env                 # APIキーなどを書き込む

# 2. 確認（設定・GMO への接続・最新のレート）
npm run check
npm run check -- --ai               # Claude に1回だけ判断させてみる（約 5〜12円）

# 3. 過去のデータで試す（AI なしのテクニカル戦略なら無料）
npm run backtest -- --from 2026-10-01 --to 2026-12-18

# 4. ペーパートレード（お金は動きません）。Ctrl+C で止める
npm run paper

# 5. 本番（GMOコインの APIキーが必要）。始まる前に10秒の確認があります
npm run live
```

### GMOコインの APIキーの作り方

1. GMOコインの会員ページにログインし、「API」のページで **外国為替FX** の APIキーを作ります
2. 使う機能（パーミッション）にチェックを入れます。この Bot が使うのは次の機能です
   - 照会：資産残高、注文情報、有効注文一覧、約定情報、最新の約定一覧、建玉一覧
   - 取引：注文、決済注文、注文の複数キャンセル
3. できれば **IP アドレスの制限** をかけてください（Bot を動かすパソコン・VPS の IP だけ許可）
4. APIキーとシークレットを `.env` の `GMO_API_KEY` / `GMO_API_SECRET` に書きます。人に見せたり、Git にコミットしたりしないでください（`.env` は `.gitignore` 済み）

> **API の手数料について**（GMOコインの取引ルール・API ドキュメントより。2026年12月時点）
> - 会員ページ・アプリからの取引手数料は無料ですが、**API 経由の注文は、約定するたびに 約定金額の 0.002% の API 手数料** がかかります（非対円の通貨ペアは円に換算した金額の 0.002%）
> - 例：ドル円 1,000通貨 × 150円 = 15万円 → 1回の約定で **約3円**。新規と決済で2回かかるので **1往復 約6円（0.6 pips 相当）**
> - APIキーを作ってから **30日間はトライアルで無料** です
> - この Bot は、ペーパートレードとバックテストでもこの手数料を差し引いて計算します（`apiFeePercent`）。本番は GMO が実際の手数料を差し引き、Bot の記録にも含まれます
> - 料金は変わることがあるので、本番の前に GMOコインの「外国為替FX 取引ルール」のページで確認してください

## コマンド

| コマンド | すること |
|---|---|
| `npm run paper` | ペーパートレードで監視・売買（`data/state-paper.json` に続きを保存） |
| `npm run live` | 本番の売買（`-- --yes` で開始前の10秒の確認を省略） |
| `npm run check` | 設定・接続・レート・口座（APIキーがあれば）を確認。`-- --ai` で Claude の判断を1回試す |
| `npm run backtest -- --from 日付 --to 日付` | 過去の足で検証。`--strategy ai` で Claude を使う（費用がかかるので `--max-ai-calls` で上限。初期値 50回） |
| `npm run close-all` | ペーパーのポジションを全決済（本番は `npm run close-all -- --live`） |
| `npm test` | 自動テスト（GMO と Claude は偽物を使うので、お金も費用もかかりません） |

**止め方**
- `Ctrl+C`：Bot を止めます。本番のポジションは OCO（損切り・利確の注文）で守られたまま残ります。次に起動すると続きから管理します
- `STOP` ファイル（`touch STOP`、Windows なら `type nul > STOP`）：Bot は動いたまま、新規注文だけ止めます。消すと再開します
- すぐに全部決済したい：`npm run close-all -- --live`（または GMOコインのアプリで決済）

## 設定（config.json）

`config.example.json` をコピーして、変えたいところだけ書き換えます（書いていない項目は初期値）。

| 項目 | 初期値 | 説明 |
|---|---|---|
| `symbol` | `USD_JPY` | 通貨ペア（`EUR_JPY`、`EUR_USD` など GMOコインで扱うもの） |
| `timeframe` | `15min` | 判断する足（`1min` `5min` `10min` `15min` `30min` `1hour`） |
| `higherTimeframe` | `1hour` | 大きな流れを見る足（`timeframe` の整数倍） |
| `strategy` | `ai` | `ai`（Claude）または `technical`（決まったルール・費用なし） |
| `pollSeconds` | `5` | レートを見に行く間隔（秒） |
| `apiFeePercent` | `0.002` | API 手数料（約定金額に対する %）。ペーパーとバックテストの損益に含める |
| `ai.model` | `claude-opus-5-5` | 使う Claude のモデル |
| `ai.effort` | `medium` | 考える深さ（`low` `medium` `high` `xhigh` `max`。深いほど費用と時間がかかる） |
| `ai.maxCallsPerDay` | `150` | 1日に Claude を呼ぶ回数の上限 |
| `ai.volatilityTriggerAtr` | `1.0` | 前回の判断から ATR の何倍動いたら判断し直すか（`0` で無効） |
| `risk.sizing` | `fixed` | `fixed`＝毎回 `units` 通貨、`risk`＝損切りで失うのが資金の `riskPercent`% になる数量 |
| `risk.units` | `1000` | 1回の注文数量（通貨）。ドル円 1,000通貨なら 1銭 = 10円 |
| `risk.riskPercent` | `1` | `sizing: "risk"` のときの1回のリスク（%） |
| `risk.maxUnits` | `10000` | 1回の注文数量の上限 |
| `risk.minConfidence` | `60` | これ未満の確信度では注文しない |
| `risk.minStopPips` / `maxStopPips` | `5` / `50` | 損切り幅の範囲 |
| `risk.minRiskReward` | `1.0` | 利確幅 ÷ 損切り幅 の最小値 |
| `risk.maxSpreadPips` | `1.5` | これより広いスプレッドでは注文しない |
| `risk.maxDailyLossJpy` | `3000` | 1日の損失上限（円） |
| `risk.maxConsecutiveLosses` / `cooldownMinutes` | `3` / `120` | 何連敗で何分休むか |
| `risk.maxSlippagePips` | `3` | 成行注文で許す価格のずれ |
| `schedule.noEntryTimesJst` | `["05:00-08:00"]` | 新規注文しない時間帯（日本時間） |
| `schedule.noNewEntriesFromJst` | `FRI 23:00` | これ以降は週明けまで新規注文しない |
| `schedule.closeAllAtJst` | `SAT 04:00` | 週末前に全決済する時刻（`""` で無効） |
| `paper.initialBalanceJpy` | `100000` | ペーパートレードの最初の資金 |

`.env` には秘密の情報を書きます（`.env.example` を参照）：`GMO_API_KEY`、`GMO_API_SECRET`、`ANTHROPIC_API_KEY`、`NOTIFY_WEBHOOK_URL`（スマホ通知用。Discord か Slack の Webhook URL・任意）。

## 費用の目安

**Claude の利用料**（初期設定：Claude Opus 5.5・effort medium・15分足）

- 1回の判断で、入力 約5,000トークン＋出力（考えた分も含む）1,000〜3,000トークンほど → **約 3〜8セント（5〜12円）**
- 15分足ごとに判断すると、平日1日 最大80回前後 → **1日 約2〜6ドル、1か月 約50〜130ドル**
- 実際の金額は、判断のたびにログに出ます（「AI 費用 約$0.045・今日 12回 約$0.52」のように）。上限は `ai.maxCallsPerDay` で決められます

小さな数量（1,000通貨）で取引すると、**AI の費用が取引の利益より大きくなりやすい**ので注意してください。費用を抑えたいときは、

- `timeframe` を `1hour`（`higherTimeframe` は `4hour`）にする → 呼ぶ回数が約4分の1
- `ai.effort` を `low` にする
- `ai.model` を安いモデル（`claude-sonnet-5-5` や `claude-haiku-5-5`）にする（判断の質は変わります）
- `ai.maxCallsPerDay` を下げる

などの方法があります。どれを選ぶかは、バックテストとペーパートレードで比べて決めてください。

**安全確認で断られたときの引き継ぎ**：Claude の安全確認で判断を断られたときに、API 側で別のモデルが自動で引き継ぐ設定（server-side fallback）を有効にしています。引き継いだモデルでも断られたときは、その回は何もしません（HOLD）。

**GMOコイン**：API 手数料が 1往復 約6円（ドル円 1,000通貨のとき・0.6 pips 相当）。ほかにスプレッドとスワップがかかります。損切り幅が狭いほど、この費用の割合が大きくなります。

## バックテストについて

```bash
npm run backtest -- --from 2026-10-01 --to 2026-12-18                     # テクニカル戦略（無料）
npm run backtest -- --from 2026-12-01 --to 2026-12-18 --strategy ai --max-ai-calls 100   # Claude（有料）
```

- 足が確定したら判断 → 次の足の始値で約定、損切り・利確は足の高値・安値で判定します（同じ足で両方に届いたら損切りとみなす控えめな計算）
- 本番と同じリスク管理（確信度・損切り幅・時間帯・損失上限・連敗の休止・週末前の決済）を通します
- API 手数料は差し引きます。急変動での判断し直し、損切りのすべり、スワップは再現しません
- **AI のバックテストは楽観的になりやすい**です。Claude はその時期の相場の値動きを学習で知っている可能性があり、過去の期間では実際より成績がよく見えることがあります。AI の実力は、学習した時期より後の期間か、ペーパートレードで確かめてください
- 参考：2026年10月1日〜12月18日のドル円15分足で、AI を使わないテクニカル戦略は 53回取引・勝率 30%・API 手数料込みで **−2,117円（−2.1%）**（うち手数料 約340円）でした。単純なルールでは勝てないことの方が普通です

## 24時間動かすには

FX の市場は平日ほぼ24時間開いています（月曜 7:00 〜 土曜 5:59。クリスマス・年末年始などは変わることがあります）。Bot を動かすパソコンが眠ると止まります。

- **自分のパソコン**：スリープしない設定にして、`npm run paper` / `npm run live` を動かしたままにします
- **VPS（Linux）**：Node.js を入れて同じように動かすか、Docker を使います

```bash
# Docker（状態ファイル・記録は fxbot-data ボリュームに残ります）
docker build -t fx-bot .
docker run -d --name fx-bot --restart unless-stopped --env-file .env \
  -v "$(pwd)/config.json:/app/config.json:ro" -v fxbot-data:/app/data \
  fx-bot node dist/src/main.js run           # 本番は run --live --yes
docker logs -f fx-bot                         # ログを見る
docker exec fx-bot touch /app/data/STOP       # 新規注文だけ止める
```

本番で止まったままになっても、建玉は OCO で守られています。ただし **週末前の決済** や **AI の決済判断** は Bot が動いていないと行われないので、通知（`NOTIFY_WEBHOOK_URL`）を設定しておくと安心です。

## 記録

`data/` フォルダに保存されます。

| ファイル | 中身 |
|---|---|
| `state-paper.json` / `state-live.json` | ポジション・その日の成績など（再起動しても続きから動くため） |
| `trades-paper.csv` / `trades-live.csv` | 決済した取引の一覧（Excel で開けます） |
| `journal-paper.jsonl` / `journal-live.jsonl` | AI の判断・理由・注文・エラーの記録 |
| `backtest-*.csv` | バックテストの取引一覧 |

## うまくいかないとき

| 表示・エラー | よくある原因 |
|---|---|
| `ERR-5008` / `ERR-5009` | パソコンの時計がずれています。時刻を自動で合わせる設定にしてください |
| `ERR-5010` / `ERR-5012` | APIキー・シークレットの間違い、または IP 制限 |
| `ERR-5014` | GMOコインの会員ページに、確認・同意が必要なお知らせがあります |
| `ERR-201` | 取引余力（証拠金）が足りません。`risk.units` を減らすか入金してください |
| `ERR-5126` | 数量が最小・最大の範囲外です（API の最小数量はアプリと違うことがあります） |
| `ERR-5218` | 取引時間外です |
| `ERR-5201` / `ERR-5202` | GMOコインのメンテナンス中です。Bot は終わるまで待ちます |
| `Claude の APIキーが正しくありません` | `ANTHROPIC_API_KEY` の間違い、または `ant auth login` の期限切れ |
| `Your credit balance is too low` | Claude Console のクレジット残高が足りません |
| `状態ファイル … は paper / USD_JPY のものです` | 通貨ペアを変えた。ポジションを決済してから `data/state-*.json` の名前を変えてください |

## 注意

- **Bot が使う通貨ペアを、同じ口座で手動でも取引しない**でください。Bot は手動の建玉には触りませんが、証拠金は共通です
- 本番とペーパーは別々に記録します。同じ口座で Bot を2つ以上同時に動かさないでください
- ニュースや経済指標の発表は AI に渡していません。大きな発表の前後は `STOP` ファイルで新規注文を止めるのも一つの方法です
- 設定ファイルに書き間違い（存在しない項目など）があると、起動時にエラーで知らせます

## ファイル構成

```
src/
  main.ts            コマンドの入口（run / check / backtest / close-all）
  bot.ts             監視ループ
  risk.ts            リスク管理（安全装置）
  backtest.ts        バックテスト
  strategy/claude.ts Claude に判断を聞く部分（AI に渡す文章・返事の形）
  strategy/technical.ts AI を使わないテクニカル戦略
  broker/live.ts     本番の注文（OCO・見回り・通信が切れたときの照合）
  broker/paper.ts    ペーパートレード
  gmo/client.ts      GMOコイン 外国為替FX API（署名・回数制限・やり直し）
  market/            ローソク足の取得・指標の計算
test/                自動テスト（GMO と Claude の偽物を使う）
```
