#!/usr/bin/env bash
# 追加チケットを手作業で付けるスクリプト（Cloud Shell で実行）
#   bash grant.sh <お客様番号> <回数> [受付番号]
#   例：bash grant.sh ABCD-EFGH-JKMN 5
set -euo pipefail
cd "$(dirname "$0")"
GOOGLE_CLOUD_PROJECT="${GOOGLE_CLOUD_PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}"
if [[ -z "${GOOGLE_CLOUD_PROJECT}" ]]; then
  echo "先に gcloud config set project <プロジェクトID> を実行してください"
  exit 1
fi
export GOOGLE_CLOUD_PROJECT
[[ -d node_modules/@google-cloud/firestore ]] || npm ci --silent
npm run build --silent
node dist/grant.js "$@"
