#!/usr/bin/env bash
# AI講評サーバーを Google Cloud Run にデプロイするスクリプト
# 使い方（Cloud Shell で）:
#   git clone https://github.com/taitai1993/vocal-lesson-app.git
#   cd vocal-lesson-app/server
#   bash deploy.sh
# 何度実行しても大丈夫です（2回目以降はアップデートになります）。
set -euo pipefail

REGION="${REGION:-asia-northeast1}"            # 東京
SERVICE="${SERVICE:-vocal-coach-api}"
SECRET="${SECRET:-anthropic-api-key}"
ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-https://taitai1993.github.io}"
DEFAULT_PLAN="${DEFAULT_PLAN:-premium}"          # ベータ版は全員プレミアム扱い

PROJECT_ID="$(gcloud config get-value project 2>/dev/null || true)"
if [[ -z "${PROJECT_ID}" ]]; then
  echo "Google Cloud のプロジェクトが選ばれていません。次を実行してから、もう一度このスクリプトを実行してください:"
  echo "  gcloud config set project <プロジェクトID>"
  exit 1
fi
echo "▶ プロジェクト: ${PROJECT_ID} / リージョン: ${REGION}"

echo "▶ 必要なサービスを有効にしています（初回は1〜2分かかります）"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com firestore.googleapis.com --quiet

PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
RUNTIME_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

if ! gcloud secrets describe "${SECRET}" >/dev/null 2>&1; then
  echo "▶ Claude の APIキーを Secret Manager に保存します"
  read -rsp "  APIキー（sk-ant-…）を貼り付けて Enter（画面には表示されません）: " KEY
  echo
  if [[ -z "${KEY}" ]]; then echo "APIキーが空です。中止します。"; exit 1; fi
  printf '%s' "${KEY}" | gcloud secrets create "${SECRET}" --replication-policy=automatic --data-file=- --quiet
  unset KEY
else
  echo "▶ APIキーは保存済みです（変更したいときは README の手順を参照）"
fi

# AI講評の残り回数と追加チケットを保存するデータベース
if ! gcloud firestore databases describe --database="(default)" >/dev/null 2>&1; then
  echo "▶ データベース（Firestore）を作っています"
  gcloud firestore databases create --database="(default)" --location="${REGION}" --type=firestore-native --quiet >/dev/null
fi

echo "▶ 権限を設定しています"
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNTIME_SA}" --role=roles/datastore.user --condition=None --quiet >/dev/null
gcloud secrets add-iam-policy-binding "${SECRET}" \
  --member="serviceAccount:${RUNTIME_SA}" --role=roles/secretmanager.secretAccessor --quiet >/dev/null
# ソースからのビルドに使うアカウントにビルド権限を付ける（新しいプロジェクトで必要）
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNTIME_SA}" --role=roles/run.builder --condition=None --quiet >/dev/null

echo "▶ ビルドしてデプロイしています（3〜5分かかります）"
gcloud run deploy "${SERVICE}" \
  --source "$(cd "$(dirname "$0")" && pwd)" \
  --region "${REGION}" \
  --allow-unauthenticated \
  --max-instances 1 \
  --memory 512Mi \
  --timeout 120 \
  --set-secrets "ANTHROPIC_API_KEY=${SECRET}:latest" \
  --set-env-vars "^@^ALLOWED_ORIGINS=${ALLOWED_ORIGINS}@STORE=firestore@DEFAULT_PLAN=${DEFAULT_PLAN}" \
  --quiet

URL="$(gcloud run services describe "${SERVICE}" --region "${REGION}" --format='value(status.url)')"
echo
echo "✅ 完了しました。動作確認:"
if curl -fsS --retry 5 --retry-delay 3 --retry-all-errors "${URL}/health"; then
  echo
  echo "→ サーバーは動いています"
else
  echo "→ サーバーから返事がありませんでした。この画面を Claude に見せてください"
fi
echo
echo "このURLを Claude に伝えてください → ${URL}"
