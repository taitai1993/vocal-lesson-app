# VPS などで 24時間動かすためのコンテナ定義
#   docker build -t fx-bot .
#   docker run -d --name fx-bot --restart unless-stopped --env-file .env --network host \
#     -v "$(pwd)/config.json:/app/config.json:ro" -v fxbot-data:/app/data fx-bot
# --network host（Linux）は、ダッシュボードを VPS の localhost:3939 で開けるようにするため。
# 外には公開されないので、手元のパソコンから ssh -N -L 3939:localhost:3939 ユーザー名@VPS でつないで見る
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY test ./test
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
# 状態ファイル・取引履歴はボリュームに置く。STOP ファイルもそこで見る
ENV FXBOT_STOP_FILE=/app/data/STOP
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME ["/app/data"]
USER node
# 既定はペーパートレード。本番は CMD を上書き: docker run ... fx-bot node dist/src/main.js run --live --yes
CMD ["node", "dist/src/main.js", "run"]
