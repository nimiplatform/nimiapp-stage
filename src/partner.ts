import type { NimiAppRuntimeClient, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import { extractNimiErrorFields } from '@nimiplatform/sdk';
import type { joinAvatarPresentation, AvatarPresentationPlayer } from '@nimiplatform/kit/features/avatar/visual-presentation';
import { microphoneWav, speechPCM } from './audio';
import { closePresentation, interruptPresentation, openPresentation, type Opening, type SessionEnd } from './presentation';

type Conversation = NimiAppRuntimeClient['conversation'];
type Anchor = { agentHandle: NimiLocalAppAgentHandle; conversationAnchorId: string };
type Message = (text: string) => void;

export class PartnerPerformance {
  private generation: string;
  private sequence = 0;
  private turn?: AbortController;
  private turnId?: string;
  private presentedTurnId?: string;
  private presentationStarted = false;
  private closed = false;
  private pendingSend?: Promise<{ readonly turnId: string }>;
  private interrupting?: Promise<void>;

  private constructor(
    private readonly client: NimiAppRuntimeClient,
    private readonly anchor: Anchor,
    private readonly id: string,
    generation: string,
    private readonly player: AvatarPresentationPlayer,
    readonly terminal: Promise<SessionEnd>,
    private readonly message: Message,
    private readonly onAudioStarted: () => void,
  ) {
    this.generation = generation;
  }

  static async open(
    client: NimiAppRuntimeClient,
    agentHandle: NimiLocalAppAgentHandle,
    portraitArtifactId: string,
    video: HTMLVideoElement,
    opening: Opening,
    message: Message,
    onAudioStarted: () => void,
    join?: typeof joinAvatarPresentation,
  ) {
    const anchor = await client.conversation.open({ agentHandle });
    opening.signal.throwIfAborted();
    const { visualSessionId, generation, player, terminal } = await openPresentation(
      client.ai.visualSessions,
      { portraitArtifactId, resolution: '720p', selection: { slotId: 'portrait' } },
      video,
      opening,
      join,
    );
    return new PartnerPerformance(
      client,
      { agentHandle, conversationAnchorId: anchor.conversationAnchorId },
      visualSessionId,
      generation,
      player,
      terminal,
      message,
      onAudioStarted,
    );
  }

  async interrupt(): Promise<void> {
    if (this.closed) return;
    this.turn?.abort();
    if (this.interrupting) return this.interrupting;
    this.player.suspend();
    const generation = this.generation;
    const pending = this.pendingSend;
    const active = this.turnId ?? this.presentedTurnId;
    this.interrupting = (async () => {
      const interruptPartner = async () => {
        const expectedTurnId = active ?? (await pending)?.turnId;
        if (expectedTurnId && !this.closed) {
          try {
            await this.client.conversation.interruptTurn({ ...this.anchor, expectedTurnId });
          } catch (error) {
            // Voice can still be playing after the formal partner turn has committed.
            if (extractNimiErrorFields(error).reasonCode !== 'AGENT_TURN_NOT_ACTIVE') throw error;
          }
        }
      };
      const [visual, partner] = await Promise.allSettled([
        interruptPresentation(this.client.ai.visualSessions, this.id, generation),
        interruptPartner(),
      ]);
      if (visual.status === 'rejected') throw visual.reason;
      this.generation = visual.value;
      this.sequence = 0;
      this.presentationStarted = false;
      this.turnId = undefined;
      this.presentedTurnId = undefined;
      this.pendingSend = undefined;
      if (partner.status === 'rejected') throw partner.reason;
    })();
    try {
      await this.interrupting;
    } finally {
      this.interrupting = undefined;
    }
  }

  async transcribe(take: Blob): Promise<string> {
    const audioBytes = await microphoneWav(take);
    if (this.closed) throw new Error('The performance has ended.');
    const result = await this.client.conversation.transcribeVoice({
      ...this.anchor,
      requestId: crypto.randomUUID(),
      mimeType: 'audio/wav',
      audioBytes,
    });
    return result.text;
  }

  async send(text: string, acknowledge: () => void) {
    if (this.closed) throw new Error('The performance has ended.');
    // A second interrupt must be able to cancel this message while the previous turn is still stopping.
    const stillPlaying = this.presentationStarted || (this.turn && !this.turn.signal.aborted);
    const previous = this.interrupting ?? (stillPlaying ? this.interrupt() : undefined);
    const turn = new AbortController();
    this.turn = turn;
    const { signal } = turn;
    let subscription: Awaited<ReturnType<Conversation['subscribe']>> | undefined;
    const cancelSubscription = () => {
      const current = subscription;
      subscription = undefined;
      return current?.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancelSubscription, { once: true });
    try {
      if (previous) {
        await previous;
        signal.throwIfAborted();
      }
      subscription = await this.client.conversation.subscribe(this.anchor);
      signal.throwIfAborted();
      const sent = this.client.conversation.send({
        ...this.anchor,
        requestId: crypto.randomUUID(),
        parts: [{ kind: 'text', text }],
      });
      this.pendingSend = sent;
      const { turnId } = await sent;
      signal.throwIfAborted();
      this.turnId = turnId;
      acknowledge();
      // Snapshot covers an immediately completed reply. The already opened
      // subscription covers turns that are still being generated.
      let snapshot = await this.client.conversation.snapshot(this.anchor);
      signal.throwIfAborted();
      if (!snapshot.turns.some((t) => t.turnId === turnId && t.status === 'completed')) {
        const existing = snapshot.turns.find((t) => t.turnId === turnId);
        if (existing && ['failed', 'interrupted'].includes(existing.status))
          throw new Error(existing.message || existing.status);
        let complete = false;
        for await (const event of subscription) {
          signal.throwIfAborted();
          if (!('turnId' in event) || event.turnId !== turnId) continue;
          if (event.type === 'turn-completed') {
            complete = true;
            break;
          }
          if (event.type === 'turn-failed') throw new Error(event.message || event.reasonCode);
          if (event.type === 'turn-interrupted') throw new Error('Partner turn interrupted.');
        }
        if (!complete) throw new Error('The conversation ended before a reply was delivered.');
        signal.throwIfAborted();
        snapshot = await this.client.conversation.snapshot(this.anchor);
      }
      signal.throwIfAborted();
      this.turnId = undefined;
      this.pendingSend = undefined;
      const reply = [...snapshot.messages]
        .reverse()
        .find((m) => m.turnId === turnId && m.role === 'assistant' && !m.partial);
      if (!reply) throw new Error('The partner did not deliver a complete reply.');
      const replyText = reply.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');
      this.presentedTurnId = turnId;
      this.message(replyText);
      const voice = await this.client.conversation.renderVoice({
        ...this.anchor,
        messageId: reply.messageId,
        requestId: crypto.randomUUID(),
      });
      signal.throwIfAborted();
      if (voice.status !== 'ready') throw new Error(voice.message || voice.reasonCode);
      const asset = await this.client.conversation.readArtifact({ ...this.anchor, artifactId: voice.artifactId });
      signal.throwIfAborted();
      const pcm = await speechPCM(asset.bytes);
      signal.throwIfAborted();
      const generation = this.generation;
      await this.client.ai.visualSessions.append({
        visualSessionId: this.id,
        generation,
        sequence: String(++this.sequence),
        kind: 'reply-text',
        text: replyText,
      });
      for (let offset = 0; offset < pcm.length; offset += 4800) {
        signal.throwIfAborted();
        const began = performance.now();
        await this.client.ai.visualSessions.append({
          visualSessionId: this.id,
          generation,
          sequence: String(++this.sequence),
          kind: 'pcm',
          pcm: pcm.subarray(offset, offset + 4800),
        });
        signal.throwIfAborted();
        if (offset === 0) {
          this.player.resume();
          this.presentationStarted = true;
          this.onAudioStarted();
        }
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, 100 - (performance.now() - began))));
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      signal.removeEventListener('abort', cancelSubscription);
      await cancelSubscription();
      if (this.turn === turn) {
        this.turn = undefined;
        this.turnId = undefined;
        this.pendingSend = undefined;
      }
    }
  }

  async changeScene(referenceKind: 'object' | 'garment' | 'background', imageArtifactId: string, instruction: string) {
    if (this.closed) throw new Error('The performance has ended.');
    await this.client.ai.visualSessions.append({
      visualSessionId: this.id,
      generation: this.generation,
      sequence: String(++this.sequence),
      kind: 'scene',
      referenceKind,
      imageArtifactId,
      instruction,
    });
  }

  async releaseMedia() {
    this.closed = true;
    this.turn?.abort();
    this.player.suspend();
    await this.player.close();
  }

  close() {
    return closePresentation(this.client.ai.visualSessions, this.id, this.releaseMedia());
  }
}
