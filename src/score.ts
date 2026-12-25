// 音階練習の採点ロジック

import { median } from "./util";

export interface NoteResult {
  target: number; // お手本の音（MIDI 番号）
  cents: number | null; // お手本からのずれ（中央値）。声が出ていなければ null
  score: number; // 0〜100
  octaveOff: boolean; // 1オクターブ上/下で歌っていた
  voiced: number; // 歌っている時間のうち、声を検出できた割合（0〜1）
}

/**
 * 1音ぶんの採点
 * @param samples 歌う時間の各フレームの音程（MIDI 番号、小数あり）。検出できなかったフレームは null
 */
export function scoreNote(target: number, samples: (number | null)[]): NoteResult {
  const valid = samples.filter((s): s is number => s !== null);
  const voiced = samples.length ? valid.length / samples.length : 0;
  if (voiced < 0.3) return { target, cents: null, score: 0, octaveOff: false, voiced };

  // 声の高さが男女で違っても採点できるよう、オクターブ違いは同じ音として扱う
  let octaveCount = 0;
  const diffs = valid.map((s) => {
    let d = s - target;
    const k = Math.round(d / 12);
    if (k !== 0) octaveCount++;
    d -= 12 * k;
    return d * 100; // セント
  });

  const cents = median(diffs);
  const a = Math.abs(cents);
  const accuracy = a <= 10 ? 100 : Math.max(0, 100 - ((a - 10) * 100) / 90);

  // 音程がふらついているほど少し減点
  const mean = diffs.reduce((x, y) => x + y, 0) / diffs.length;
  const sd = Math.sqrt(diffs.reduce((x, y) => x + (y - mean) ** 2, 0) / diffs.length);
  const penalty = Math.min(20, Math.max(0, (sd - 15) * 0.5));

  // 声が途切れがちなら、その分だけ点数を下げる
  const score = Math.round(Math.max(0, accuracy - penalty) * Math.min(1, voiced / 0.6));
  return { target, cents, score, octaveOff: octaveCount > valid.length / 2, voiced };
}

export function totalScore(results: NoteResult[]): number {
  if (!results.length) return 0;
  return Math.round(results.reduce((s, r) => s + r.score, 0) / results.length);
}

/** 点数と傾向から、ひとことアドバイスを作る */
export function adviceFor(results: NoteResult[]): string {
  const total = totalScore(results);
  const sung = results.filter((r) => r.cents !== null);
  const lines: string[] = [];

  if (sung.length < results.length / 2) {
    return "声がうまく聞き取れませんでした。静かな場所で、スマホのマイクに向かってはっきり「あー」と歌ってみましょう。";
  }
  if (total >= 90) lines.push("すばらしい！音程がとても正確です。");
  else if (total >= 75) lines.push("いい感じです！ほとんどの音がしっかり取れています。");
  else if (total >= 50) lines.push("あと少し！赤や黄色の音を意識して、もう一度。");
  else lines.push("まずはお手本をよく聴いて、ゆっくり合わせてみましょう。");

  const avg = sung.reduce((s, r) => s + (r.cents ?? 0), 0) / sung.length;
  if (avg > 15) lines.push("全体的に音が高め（上ずりぎみ）です。少し力を抜いてみましょう。");
  else if (avg < -15) lines.push("全体的に音が低め（ぶら下がりぎみ）です。音の頭から狙った高さを意識しましょう。");

  // 上がっていく所と下がっていく所、どちらが苦手か
  const peak = results.reduce((best, r, i) => (r.target > results[best].target ? i : best), 0);
  const up = results.slice(1, peak + 1).filter((r) => r.cents !== null);
  const down = results.slice(peak + 1).filter((r) => r.cents !== null);
  const meanAbs = (rs: NoteResult[]) => rs.reduce((s, r) => s + Math.abs(r.cents ?? 0), 0) / rs.length;
  if (up.length && down.length) {
    const u = meanAbs(up);
    const d = meanAbs(down);
    if (u - d > 10) lines.push("音が上がっていく所でずれやすいようです。");
    else if (d - u > 10) lines.push("音が下がっていく所でずれやすいようです。");
  }
  return lines.join("");
}

// ───────── ロングトーンの採点 ─────────

export interface LongToneResult {
  score: number;
  accuracy: number; // 音程の正確さ 0〜100
  stability: number; // 揺れの少なさ 0〜100
  sustain: number; // 声が続いた割合 0〜100
  cents: number | null; // お手本からのずれ（中央値）
  drift: number | null; // 前半→後半で音程がどれだけ変わったか（セント）
}

/** @param samples 歌う時間の各フレームの、お手本からのずれ（セント、オクターブ違いは折りたたみ済み）。声なしは null */
export function scoreLongTone(samples: (number | null)[]): LongToneResult {
  const valid = samples.filter((s): s is number => s !== null);
  const sustain = samples.length ? Math.round((valid.length / samples.length) * 100) : 0;
  if (valid.length < 10) return { score: 0, accuracy: 0, stability: 0, sustain, cents: null, drift: null };

  const cents = median(valid);
  // 1フレームずつの正確さの平均（途中で音がずれた時間も点数に入る）
  const acc = (c: number) => (Math.abs(c) <= 10 ? 100 : Math.max(0, 100 - ((Math.abs(c) - 10) * 100) / 90));
  const accuracy = Math.round(valid.reduce((x, c) => x + acc(c), 0) / valid.length);

  const mean = valid.reduce((x, y) => x + y, 0) / valid.length;
  const sd = Math.sqrt(valid.reduce((x, y) => x + (y - mean) ** 2, 0) / valid.length);
  const stability = Math.round(sd <= 8 ? 100 : Math.max(0, 100 - ((sd - 8) * 100) / 42));

  // 前半と後半を比べて、だんだん下がる／上がるクセを見る
  const half = Math.floor(samples.length / 2);
  const first = samples.slice(0, half).filter((s): s is number => s !== null);
  const second = samples.slice(half).filter((s): s is number => s !== null);
  const drift = first.length >= 10 && second.length >= 10 ? Math.round(median(second) - median(first)) : null;

  const score = Math.round(accuracy * 0.45 + stability * 0.35 + sustain * 0.2);
  return { score, accuracy, stability, sustain, cents: Math.round(cents), drift };
}

export function longToneAdvice(r: LongToneResult): string {
  if (r.cents === null) {
    return "声がうまく聞き取れませんでした。静かな場所で、スマホに向かって「あー」とまっすぐ伸ばしてみましょう。";
  }
  const lines: string[] = [];
  const steady = r.sustain >= 90 && r.stability >= 80 && (r.drift === null || Math.abs(r.drift) < 15);
  if (r.score >= 90 && steady) lines.push("すばらしい！まっすぐ安定したロングトーンです。");
  else if (r.score >= 70) lines.push("いい感じです！");
  if (r.sustain < 70) lines.push("途中で声が途切れています。始める前にしっかり息を吸い、少しずつ吐きながら伸ばしましょう。");
  if (r.drift !== null && r.drift <= -15) {
    lines.push("後半で音が下がっています。息が足りなくなると起きやすいので、お腹で息を支える意識を持ちましょう。");
  } else if (r.drift !== null && r.drift >= 15) {
    lines.push("後半で音が上がっています。のどに力が入りすぎていないか確かめましょう。");
  }
  if (r.stability < 60) lines.push("音が揺れています。同じ量の息を出し続けるイメージで伸ばしてみましょう。");
  if (r.accuracy < 70) lines.push(r.cents > 0 ? "全体的に少し高めです。" : "全体的に少し低めです。");
  if (lines.length === 0) lines.push("あと少し！お手本の音をよく聴いて、最初の高さを狙って入りましょう。");
  return lines.join("");
}
