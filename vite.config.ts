import { defineConfig } from "vite";

// GitHub Pages は https://<user>.github.io/vocal-lesson-app/ で公開されるため base を合わせる。
// ビルド結果は docs/ に出力し、Pages の公開元を「main ブランチの /docs」にする。
export default defineConfig({
  base: "/vocal-lesson-app/",
  build: {
    outDir: "docs",
    emptyOutDir: true,
  },
});
