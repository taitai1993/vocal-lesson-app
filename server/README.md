# AI講評サーバー（vocal-coach-api）

音階練習の結果を受け取り、Claude（`claude-opus-5-5`）に講評を書いてもらって返す、小さな API サーバーです。
アプリ（GitHub Pages）から直接 Claude を呼ぶと APIキーが漏れるため、間にこのサーバーを置いています。

```
スマホのアプリ ──(練習結果の数字だけ)──▶ このサーバー（Cloud Run） ──▶ Claude API
                                       └ APIキーは Secret Manager に保管
```

## 安全のための仕組み
| 対策 | 内容 |
|---|---|
| APIキーの保管 | Secret Manager に保存し、実行時に環境変数として渡す。コードや GitHub には入れない |
| 呼び出し元の制限 | `ALLOWED_ORIGINS`（初期値: `https://taitai1993.github.io`）以外のサイトからは 403 |
| 入力チェック | 決まった形の数字データだけ受け付ける（自由な文章は受け付けない）。10KB 超は拒否 |
| 使いすぎ防止 | 1つの IP から1時間に10回まで、全体で1日50回まで（環境変数で変更可） |
| 台数の固定 | `--max-instances 1`（上の回数制限を確実に効かせるため） |

## デプロイ手順（Google Cloud Run）

### 事前に用意するもの
1. **Google Cloud のプロジェクト**（請求先アカウントの設定が必要。Cloud Run は少量なら無料枠に収まります）
2. **Claude の APIキー**：Claude Console（https://platform.claude.com）にログイン → API Keys → Create Key
   - Console で**月の利用上限**を設定しておくと、使いすぎを防げて安心です

### 実行
Google Cloud Console 右上の「Cloud Shell をアクティブにする」（`>_` ボタン）を押し、次を順に実行します。

```bash
gcloud config set project <プロジェクトID>
git clone https://github.com/taitai1993/vocal-lesson-app.git
cd vocal-lesson-app/server
bash deploy.sh
```

- 途中で APIキーを聞かれたら貼り付けて Enter（画面には表示されません）
- 最後に表示される `https://vocal-coach-api-xxxx.a.run.app` のような URL を Claude に伝えると、アプリ側の設定をして完成です

### 2回目以降（コードを更新したとき）
```bash
cd vocal-lesson-app && git pull && cd server && bash deploy.sh
```

## よく使う操作
```bash
# APIキーを差し替える
printf '%s' '新しいキー' | gcloud secrets versions add anthropic-api-key --data-file=-
gcloud run services update vocal-coach-api --region asia-northeast1 --set-secrets ANTHROPIC_API_KEY=anthropic-api-key:latest

# 回数制限を変える（例：1日100回、1時間に20回）
gcloud run services update vocal-coach-api --region asia-northeast1 --update-env-vars DAILY_LIMIT=100,PER_IP_PER_HOUR=20

# ログを見る（講評ごとのトークン数も出ます）
gcloud run services logs read vocal-coach-api --region asia-northeast1 --limit 50
```

## 設定できる環境変数
| 名前 | 初期値 | 説明 |
|---|---|---|
| `ANTHROPIC_API_KEY` | （必須） | Claude の APIキー。Secret Manager から渡す |
| `ALLOWED_ORIGINS` | `https://taitai1993.github.io,…localhost` | 呼び出しを許可するサイト（カンマ区切り） |
| `DAILY_LIMIT` | `50` | 1日あたりの講評回数の上限（全体） |
| `PER_IP_PER_HOUR` | `10` | 1つの IP からの1時間あたりの上限 |
| `COACH_MODEL` | `claude-opus-5-5` | 使う Claude のモデル |
| `COACH_EFFORT` | `medium` | 考える深さ（`low` / `medium` / `high`）。`low` にすると速く・安くなる |

## 費用の目安
講評1回あたり、入力 約1,000トークン・出力 約1,000〜2,000トークン（考える分を含む）で、**1回あたり数円〜10円程度**です
（Claude Opus 5.5：入力 $4 / 出力 $20 ／100万トークン）。実際の値はログのトークン数で確認できます。

## ローカルで動かす
```bash
npm install
ANTHROPIC_API_KEY=sk-ant-... npm run dev   # http://localhost:8080
```

## API
`POST /api/advice`
```json
{
  "patternId": "five",
  "root": 48,
  "score": 75,
  "notes": [{ "target": 48, "cents": 0, "score": 100 }],
  "recentScores": [55, 66, 75],
  "range": { "low": 45, "high": 67 }
}
```
→ `{ "advice": { "summary", "good_points", "improvements", "practice_menu": [{ "title", "how" }], "encouragement" } }`

`POST /api/weekly`（週間レポート）
```json
{
  "days": [
    { "weekday": 6, "scaleCount": 1, "scaleAvg": 74, "scaleBest": 74, "longToneCount": 1, "longToneAvg": 80, "low": null, "high": null }
    // … 古い日から順に、ちょうど7日分（最後が今日）
  ],
  "patterns": [{ "patternId": "five", "count": 5 }],
  "longTone": { "accuracy": 88, "stability": 75, "sustain": 92, "drift": -14 },
  "weakNotes": [{ "midi": 52, "avgCents": 28 }],
  "prevWeek": { "sessions": 4, "scaleAvg": 66 }
}
```
→ 返り値は `/api/advice` と同じ形です。回数の上限（1時間・1日）は2つのAPIで共通です。
