import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { joinAvatarPresentation, type AvatarPresentationPlayer } from '@nimiplatform/kit/features/avatar/visual-presentation';

export type SceneKind = 'garment' | 'object' | 'background';
type Mode = 'hosted-conversation' | 'camera-transform';
type SceneTransform = 'style_transfer' | 'virtual_tryon' | 'subject_replacement' | 'background_replacement';
export class CloudPerformance {
  private sequence = 0;
  private closed = false;
  private constructor(
    private readonly client: NimiAppRuntimeClient,
    readonly mode: Mode,
    private readonly visualSessionId: string,
    private generation: string,
    private readonly player: AvatarPresentationPlayer,
  ) {}

  static async open(
    client: NimiAppRuntimeClient,
    mode: Mode,
    portraitArtifactId: string,
    prompt: string,
    transformKind: SceneTransform,
    video: HTMLVideoElement,
    signal: AbortSignal,
    voiceAssetId?: string,
  ) {
    const opened = await client.ai.visualSessions.open(
      mode === 'camera-transform'
        ? { mode, instruction: prompt, transformKind, selection: { slotId: 'transform' } }
        : {
            mode,
            persona: prompt,
            portraitArtifactId,
            resolution: '720p',
            selection: { slotId: 'dialogue' },
            ...(voiceAssetId ? { voiceAssetId } : {}),
          },
    );
    let player: AvatarPresentationPlayer | undefined;
    try {
      signal.throwIfAborted();
      player = await joinAvatarPresentation(video, opened.presentation);
      signal.throwIfAborted();
      return new CloudPerformance(client, mode, opened.visualSessionId, opened.generation, player);
    } catch (error) {
      await Promise.all([player?.close(), client.ai.visualSessions.close({ visualSessionId: opened.visualSessionId })]);
      throw error;
    }
  }
  async enableCapture(onDeviceLost: () => void) {
    await this.player.startCapture(this.mode === 'camera-transform' ? 'camera' : 'microphone', onDeviceLost);
  }
  async send(text: string) {
    if (this.closed || this.mode !== 'hosted-conversation')
      throw new Error('This performance does not accept questions.');
    await this.client.ai.visualSessions.append({ kind: 'user-text', text, ...this.scope() });
    if (!this.closed) this.player.resume();
  }
  async interrupt() {
    this.player.suspend();
    const result = await this.client.ai.visualSessions.interrupt({
      visualSessionId: this.visualSessionId,
      generation: this.generation,
    });
    this.generation = result.generation;
    this.sequence = 0;
  }
  async changeScene(referenceKind: SceneKind, imageArtifactId: string, instruction: string) {
    if (this.mode === 'camera-transform') {
      const transformKind = (
        { garment: 'virtual_tryon', object: 'subject_replacement', background: 'background_replacement' } as const
      )[referenceKind];
      await this.client.ai.visualSessions.append({
        ...this.scope(),
        kind: 'camera-edit',
        transformKind,
        instruction,
        imageArtifactIds: [imageArtifactId],
      });
    } else {
      await this.client.ai.visualSessions.append({
        ...this.scope(),
        kind: 'scene',
        referenceKind,
        imageArtifactId,
        instruction,
      });
    }
  }
  async releaseMedia() {
    this.closed = true;
    this.player.suspend();
    await this.player.close();
  }
  async close() {
    const media = this.releaseMedia();
    const [receipt] = await Promise.all([
      this.client.ai.visualSessions.close({ visualSessionId: this.visualSessionId }),
      media,
    ]);
    return receipt;
  }
  private scope() {
    if (this.closed) throw new Error('The performance has ended.');
    return { visualSessionId: this.visualSessionId, generation: this.generation, sequence: String(++this.sequence) };
  }
}
