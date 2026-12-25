import { PitchDetector } from "pitchy";

// 歌声として扱う周波数の範囲（低い男声〜高い女声）
const MIN_FREQ = 65; // ド2 あたり
const MAX_FREQ = 1400; // ファ6 あたり

export interface PitchReading {
  freq: number | null; // 検出できなければ null
  clarity: number;
  volumeDb: number;
}

/** マイクから音を取り、ピッチ（音の高さ）を読み取る */
export class PitchListener {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  private detector: PitchDetector<Float32Array> | null = null;

  get running(): boolean {
    return this.ctx !== null;
  }

  /** 録音に使うマイクの音声 */
  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  /** お手本の音を鳴らすときに使う */
  get audioContext(): AudioContext | null {
    return this.ctx;
  }

  /** 必ずボタンのタップ処理の中から呼ぶ（iPhone の制約） */
  async start(): Promise<void> {
    if (this.ctx) return;
    // iPhone: 録音しながら音も鳴らすモードにする（対応している iOS のみ）
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession) nav.audioSession.type = "play-and-record";

    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC();
    // iPhone では resume をタップ直後に呼ぶ必要がある
    const resumed = this.ctx.resume();

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // 音程を正しく測るため、端末側の加工はすべて切る
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    await resumed;

    const source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    source.connect(this.analyser);

    this.buffer = new Float32Array(this.analyser.fftSize);
    this.detector = PitchDetector.forFloat32Array(this.analyser.fftSize);
    this.detector.minVolumeDecibels = -50;
  }

  read(): PitchReading {
    if (!this.ctx || !this.analyser || !this.buffer || !this.detector) {
      return { freq: null, clarity: 0, volumeDb: -Infinity };
    }
    this.analyser.getFloatTimeDomainData(this.buffer);

    let sum = 0;
    for (let i = 0; i < this.buffer.length; i++) sum += this.buffer[i] * this.buffer[i];
    const rms = Math.sqrt(sum / this.buffer.length);
    const volumeDb = 20 * Math.log10(rms || 1e-12);

    const [freq, clarity] = this.detector.findPitch(this.buffer, this.ctx.sampleRate);
    const ok = clarity >= 0.9 && freq >= MIN_FREQ && freq <= MAX_FREQ;
    return { freq: ok ? freq : null, clarity, volumeDb };
  }

  async stop(): Promise<void> {
    this.stream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.stream = null;
    this.analyser = null;
    this.buffer = null;
    this.detector = null;
  }
}
