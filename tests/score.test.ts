import { describe, expect, it } from "vitest";
import { freqToMidi, labelJa } from "../src/notes";
import { scoreLongTone, scoreNote, totalScore } from "../src/score";

const steady = (midi: number, n = 40) => Array.from({ length: n }, () => midi);

describe("音名", () => {
  it("ラ4 = 440Hz = 69", () => {
    expect(freqToMidi(440)).toBeCloseTo(69);
    expect(labelJa(60)).toBe("ド4");
    expect(labelJa(61)).toBe("ド♯4");
  });
});

describe("音階練習の1音の採点", () => {
  it("ぴったりなら100点", () => {
    const r = scoreNote(60, steady(60));
    expect(r.score).toBe(100);
    expect(r.cents).toBe(0);
  });

  it("±10セント以内は100点", () => {
    expect(scoreNote(60, steady(60.08)).score).toBe(100);
  });

  it("ずれるほど点が下がり、半音ずれると0点", () => {
    const s30 = scoreNote(60, steady(60.3)).score;
    const s60 = scoreNote(60, steady(60.6)).score;
    expect(s30).toBeGreaterThan(s60);
    expect(scoreNote(60, steady(61)).score).toBe(0);
  });

  it("1オクターブ上で歌っても同じ音として採点", () => {
    const r = scoreNote(48, steady(60));
    expect(r.score).toBe(100);
    expect(r.octaveOff).toBe(true);
  });

  it("声がほとんど出ていなければ「声なし」", () => {
    const samples = [...steady(60, 5), ...Array(35).fill(null)];
    const r = scoreNote(60, samples);
    expect(r.cents).toBeNull();
    expect(r.score).toBe(0);
  });

  it("全体の点数は平均", () => {
    expect(totalScore([scoreNote(60, steady(60)), scoreNote(62, steady(63))])).toBe(50);
    expect(totalScore([])).toBe(0);
  });
});

describe("ロングトーンの採点", () => {
  it("まっすぐぴったり伸ばせば100点", () => {
    const r = scoreLongTone(Array(100).fill(0));
    expect(r).toMatchObject({ score: 100, accuracy: 100, stability: 100, sustain: 100, drift: 0 });
  });

  it("後半で下がると、正確さが下がり、下がった量がわかる", () => {
    const r = scoreLongTone([...Array(50).fill(0), ...Array(50).fill(-30)]);
    expect(r.accuracy).toBeLessThan(100);
    expect(r.drift).toBe(-30);
  });

  it("揺れていると安定度が下がる", () => {
    const wobbly = Array.from({ length: 100 }, (_, i) => (i % 2 ? 40 : -40));
    expect(scoreLongTone(wobbly).stability).toBeLessThan(30);
  });

  it("途中で途切れると「声が続いた割合」が下がる", () => {
    const r = scoreLongTone([...Array(60).fill(0), ...Array(40).fill(null)]);
    expect(r.sustain).toBe(60);
  });

  it("ほとんど声がなければ0点", () => {
    expect(scoreLongTone(Array(100).fill(null)).score).toBe(0);
  });
});
