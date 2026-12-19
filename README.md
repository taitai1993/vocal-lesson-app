# ボーカルレッスンアプリ

スマホのブラウザで動くボイトレ用 Web アプリ（PWA）です。

## いまできること（v0.1 ピッチメーター）

- マイクで歌うと、いまの音名（ドレミ）と音程のずれ（セント）をリアルタイムに表示
- ずれの大きさで色分け（緑：±10セント以内 / 黄：±25セント以内 / 赤：それ以上）
- 歌った音程の推移を横スクロールのグラフで表示
- 今回の音域（一番低い音〜一番高い音）を記録

## 使い方

1. 公開URL（GitHub Pages）を Safari / Chrome で開く
2. 「はじめる」を押してマイクを許可し、声を出す
3. 共有メニューの「ホーム画面に追加」で、アプリのように起動できます

## 開発メモ

- TypeScript + Vite。ピッチ検出は [pitchy](https://github.com/ianprime0509/pitchy)（McLeod Pitch Method）
- `npm run build` で `docs/` に出力 → GitHub Pages の公開元は「main ブランチの `/docs`」
- ローカル確認：`npm install && npm run dev`
