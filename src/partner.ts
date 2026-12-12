import type { NimiAppRuntimeClient, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import { extractNimiErrorFields } from '@nimiplatform/sdk';
import { joinAvatarPresentation, type AvatarPresentationPlayer } from '@nimiplatform/kit/features/avatar/visual-presentation';
import { microphoneWav, speechPCM } from './audio';

type Conversation = NimiAppRuntimeClient['conversation'];
type Anchor = { agentHandle: NimiLocalAppAgentHandle; conversationAnchorId: string };
type CloseReceipt = Awaited<ReturnType<NimiAppRuntimeClient['ai']['visualSessions']['close']>>;
type Message = (speaker: 'You' | 'Partner', text: string) => void;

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
    signal: AbortSignal,
    message: Message,
    onAudioStarted: () => void,
    join: typeof joinAvatarPresentation = joinAvatarPresentation,
  ) {
    const anchor = await client.conversation.open({ agentHandle });
    signal.throwIfAborted();
    const opened = await client.ai.visualSessions.open({
      portraitArtifactId,
      resolution: '720p',
      selection: { slotId: 'portrait' },
    });
    let player: AvatarPresentationPlayer | undefined;
    try {
      signal.throwIfAborted();
      player = await join(video, opened.presentation);
      signal.throwIfAborted();
      return new PartnerPerformance(
        client,
        { agentHandle, conversationAnchorId: anchor.conversationAnchorId },
        opened.visualSessionId,
        opened.generation,
        player,
        message,
        onAudioStarted,
      );
    } catch (error) {
      await Promise.all([player?.close(), client.ai.visualSessions.close({ visualSessionId: opened.visualSessionId })]);
      throw error;
    }
  }

  async interrupt(): Promise<void> {
    if (this.closed) return;
    if (this.interrupting) return this.interrupting;
    this.player.suspend();
    this.turn?.abort();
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
        this.client.ai.visualSessions.interrupt({ visualSessionId: this.id, generation }),
        interruptPartner(),
      ]);
      if (visual.status === 'rejected') throw visual.reason;
      this.generation = visual.value.generation;
      this.sequence = 0;
      this.presentationStarted = false;
      this.turnId = undefined;
      this.presentedTurnId = undefined;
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

  async send(text: string) {
    if (this.closed) throw new Error('The performance has ended.');
    if (this.interrupting) await this.interrupting;
    else if (this.turn || this.presentationStarted) await this.interrupt();
    if (this.closed) return;
    const turn = new AbortController();
    this.turn = turn;
    const { signal } = turn;
    let subscription: Awaited<ReturnType<Conversation['subscribe']>> | undefined;
    const cancelSubscription = () => {
      void subscription?.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancelSubscription, { once: true });
    try {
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
      this.message('You', text);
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
      this.message('Partner', replyText);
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
      await subscription?.cancel().catch(() => {});
      if (this.turn === turn) {
        this.turn = undefined;
        this.turnId = undefined;
        this.pendingSend = undefined;
      }
    }
  }

  async changeScene(referenceKind: 'object' | 'garment' | 'background', imageArtifactId: string, instruction: string) {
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

  async close(): Promise<CloseReceipt> {
    const media = this.releaseMedia();
    const results = await Promise.allSettled([
      this.client.ai.visualSessions.close({ visualSessionId: this.id }),
      media,
    ]);
    if (results[0].status === 'rejected') throw results[0].reason;
    if (results[1].status === 'rejected') throw results[1].reason;
    return results[0].value;
  }
}
