// 練習中の歌声を録音して、あとで聴き返せるようにする（録音は端末のメモリ上だけ。保存も送信もしない）

export class Recorder {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private url: string | null = null;

  static supported(): boolean {
    return typeof MediaRecorder !== "undefined";
  }

  start(stream: MediaStream) {
    if (!Recorder.supported()) return;
    // iPhone は mp4、Android・パソコンは webm が使えることが多い
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((t) => MediaRecorder.isTypeSupported?.(t));
    try {
      this.rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    } catch {
      this.rec = null;
      return;
    }
    this.chunks = [];
    this.rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.rec.start();
  }

  /** 録音を止めて、再生用のURLを返す（録音していなければ null） */
  async stop(): Promise<string | null> {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return null;
    if (rec.state !== "inactive") {
      await new Promise<void>((resolve) => {
        rec.onstop = () => resolve();
        rec.stop();
      });
    }
    if (this.url) URL.revokeObjectURL(this.url);
    const blob = new Blob(this.chunks, { type: rec.mimeType || "audio/webm" });
    this.chunks = [];
    this.url = blob.size ? URL.createObjectURL(blob) : null;
    return this.url;
  }
}
