// お手本の音を鳴らす（ピアノに近い、やわらかい音）

const HARMONICS = [1, 0.45, 0.2, 0.1]; // 倍音の強さ

export function playNote(ctx: AudioContext, midi: number, start: number, duration: number) {
  const freq = 440 * Math.pow(2, (midi - 69) / 12);
  const out = ctx.createGain();
  out.connect(ctx.destination);

  // 音量の変化：すっと立ち上がり、少し減衰して保持、最後にフェードアウト
  out.gain.setValueAtTime(0.0001, start);
  out.gain.exponentialRampToValueAtTime(0.32, start + 0.02);
  out.gain.exponentialRampToValueAtTime(0.18, start + 0.35);
  out.gain.setValueAtTime(0.18, start + duration - 0.12);
  out.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  HARMONICS.forEach((amp, i) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq * (i + 1);
    g.gain.value = amp;
    osc.connect(g).connect(out);
    osc.start(start);
    osc.stop(start + duration + 0.05);
  });
}
