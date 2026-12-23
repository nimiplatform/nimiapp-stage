import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import type { joinAvatarPresentation, AvatarPresentationPlayer } from '@nimiplatform/kit/features/avatar/visual-presentation';
import { closePresentation, interruptPresentation, openPresentation, type Opening, type SessionEnd } from './presentation';

export type SceneKind = 'garment' | 'object' | 'background';
type Mode = 'hosted-conversation' | 'camera-transform';
type SceneTransform = 'style_transfer' | 'virtual_tryon' | 'subject_replacement' | 'background_replacement';
export class CloudPerformance {
  private sequence = 0;
  private pendingPlayback?: string;
  private playback: 'playing' | 'unconfirmed' | 'paused' = 'playing';
  private closed = false;
  private constructor(
    private readonly client: NimiAppRuntimeClient,
    readonly mode: Mode,
    private readonly visualSessionId: string,
    private generation: string,
    private readonly player: AvatarPresentationPlayer,
    readonly terminal: Promise<SessionEnd>,
  ) {}

  static async open(
    client: NimiAppRuntimeClient,
    mode: Mode,
    portraitArtifactId: string,
    prompt: string,
    transformKind: SceneTransform,
    video: HTMLVideoElement,
    opening: Opening,
    voiceAssetId?: string,
    join?: typeof joinAvatarPresentation,
  ) {
    const { visualSessionId, generation, player, terminal } = await openPresentation(
      client.ai.visualSessions,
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
      video,
      opening,
      join,
    );
    return new CloudPerformance(client, mode, visualSessionId, generation, player, terminal);
  }
  async enableCapture(onDeviceLost: () => void) {
    if (this.closed) throw new Error('The performance has ended.');
    await this.player.startCapture(this.mode === 'camera-transform' ? 'camera' : 'microphone', onDeviceLost);
  }
  get playbackState() {
    return this.playback;
  }
  resumePlayback() {
    if (this.closed || this.playback !== 'paused') return;
    this.play();
  }
  private play() {
    this.player.resume();
    this.playback = 'playing';
  }
  async send(text: string, acknowledge: () => void) {
    if (this.closed || this.mode !== 'hosted-conversation')
      throw new Error('This performance does not accept questions.');
    const input = this.scope();
    this.pendingPlayback = input.sequence;
    await this.client.ai.visualSessions.append({ kind: 'user-text', text, ...input });
    if (this.closed || input.generation !== this.generation) return;
    acknowledge();
    if (this.pendingPlayback === input.sequence && this.playback !== 'playing') {
      this.play();
      return true;
    }
  }
  async interrupt() {
    if (this.closed) return;
    // The append may succeed before the new generation arrives, or after an interrupt failure.
    this.pendingPlayback = undefined;
    this.playback = 'unconfirmed';
    this.player.suspend();
    this.generation = await interruptPresentation(this.client.ai.visualSessions, this.visualSessionId, this.generation);
    this.sequence = 0;
    // Capture and track subscriptions carry no turn identity. Only the user or a new accepted text can resume.
    this.playback = 'paused';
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
  close() {
    return closePresentation(this.client.ai.visualSessions, this.visualSessionId, this.releaseMedia());
  }
  private scope() {
    if (this.closed) throw new Error('The performance has ended.');
    return { visualSessionId: this.visualSessionId, generation: this.generation, sequence: String(++this.sequence) };
  }
}
