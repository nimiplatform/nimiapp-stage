export class MicrophoneTake {
  private readonly chunks: Blob[] = [];
  private readonly recorder: MediaRecorder;
  private readonly finished: Promise<Blob>;

  private constructor(private readonly stream: MediaStream) {
    this.recorder = new MediaRecorder(stream);
    this.recorder.ondataavailable = (event) => {
      if (event.data.size) this.chunks.push(event.data);
    };
    this.finished = new Promise((resolve, reject) => {
      this.recorder.onstop = () => resolve(new Blob(this.chunks, { type: this.recorder.mimeType }));
      this.recorder.onerror = () => reject(new Error('Microphone recording failed.'));
    });
    this.recorder.start();
  }

  static async start() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    try {
      return new MicrophoneTake(stream);
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
  }

  stop(): Promise<Blob> {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    this.stream.getTracks().forEach((track) => track.stop());
    return this.finished;
  }
}

/** Mix down to one channel and resample before encoding signed little-endian PCM. */
export async function speechPCM(bytes: Uint8Array): Promise<Uint8Array> {
  const decoder = new OfflineAudioContext(1, 1, 24000);
  const audio = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
  const context = new OfflineAudioContext(1, audio.length, 24000);
  const source = context.createBufferSource();
  source.buffer = audio;
  source.connect(context.destination);
  source.start();
  const mono = (await context.startRendering()).getChannelData(0);
  const pcm = new Uint8Array(mono.length * 2);
  const samples = new DataView(pcm.buffer);
  for (let i = 0; i < mono.length; i++) {
    const value = Math.max(-1, Math.min(1, mono[i]!));
    samples.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return pcm;
}

export async function microphoneWav(blob: Blob): Promise<Uint8Array> {
  const pcm = await speechPCM(new Uint8Array(await blob.arrayBuffer()));
  const bytes = new Uint8Array(44 + pcm.length);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset);
  tag(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, pcm.length, true);
  bytes.set(pcm, 44);
  return bytes;
}
