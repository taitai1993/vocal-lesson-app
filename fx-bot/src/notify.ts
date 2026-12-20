// スマホへの通知（任意）。Discord か Slack の Webhook URL を NOTIFY_WEBHOOK_URL に入れると届く

import { errorText, log } from "./util/log.js";

export class Notifier {
  private readonly recent = new Map<string, number>();

  constructor(
    private readonly url?: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  get enabled() {
    return Boolean(this.url);
  }

  /** key を付けると、同じ内容の通知は minIntervalMs の間に1回まで */
  async send(text: string, key?: string, minIntervalMs = 10 * 60_000): Promise<void> {
    if (!this.url) return;
    if (key) {
      const last = this.recent.get(key) ?? 0;
      if (Date.now() - last < minIntervalMs) return;
      this.recent.set(key, Date.now());
    }
    const body = this.url.includes("hooks.slack.com") ? { text } : { content: text.slice(0, 1900) };
    try {
      const res = await this.fetchFn(this.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) log.warn(`通知を送れませんでした（HTTP ${res.status}）`);
    } catch (e) {
      log.warn("通知を送れませんでした", errorText(e));
    }
  }
}
