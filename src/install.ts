// 「ホーム画面に追加」の案内
// iPhone の Safari は、7日間開かなかったサイトのデータを自動で消すことがある（ホーム画面に追加したアプリは対象外）。
// 練習記録や追加チケットが消えないよう、早めに追加してもらう

import { $ } from "./util";

const DISMISSED = "install-dismissed";

interface InstallPrompt extends Event {
  prompt(): Promise<unknown>;
}

export function setupInstall() {
  // 端末の空きが少ないときにも記録を消さないよう、ブラウザに頼んでおく
  void navigator.storage?.persist?.().catch(() => false);

  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  if (standalone || localStorage.getItem(DISMISSED)) return;

  const box = $("install");
  const add = $<HTMLButtonElement>("install-add");
  $("install-close").addEventListener("click", () => {
    localStorage.setItem(DISMISSED, "1");
    box.hidden = true;
  });

  if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
    $("install-text").textContent =
      "Safari の共有ボタン（□に↑）→「ホーム画面に追加」を押し、次からはそのアイコンで開いてください。しばらく開かないと、Safari が練習記録を消してしまうことがあるためです。すでに記録がある人は、先に「記録」タブで書き出しておくと、追加したあとに読み込めます。";
    box.hidden = false;
    return;
  }
  // Android の Chrome などは、ブラウザから合図が来たときだけボタンを出す
  let event: InstallPrompt | null = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    event = e as InstallPrompt;
    $("install-text").textContent = "アプリのようにすぐ開けて、練習を続けやすくなります。";
    add.hidden = false;
    box.hidden = false;
  });
  add.addEventListener("click", () => {
    void event?.prompt();
    box.hidden = true;
  });
}
