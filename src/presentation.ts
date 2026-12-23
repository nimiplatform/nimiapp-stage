import type { NimiVisualSessionClient } from '@nimiplatform/sdk/app';
import { joinAvatarPresentation, type AvatarPresentationPlayer } from '@nimiplatform/kit/features/avatar/visual-presentation';

export type SessionEnd = Awaited<ReturnType<NimiVisualSessionClient['waitForEnd']>>['endReason'] | 'unavailable';
export type Opening = { signal: AbortSignal; onEnding: () => void };

export function terminalNotice(reason?: SessionEnd) {
  if (reason === 'remote-disconnected') return 'The performance service disconnected. ';
  if (reason === 'unavailable') return 'Lost contact with the performance service. ';
  return '';
}

export async function interruptPresentation(sessions: NimiVisualSessionClient, visualSessionId: string, generation: string) {
  const result = await sessions.interrupt({ visualSessionId, generation });
  if (!result.interruptSent) throw new Error('Playback paused locally. The service did not confirm the interruption.');
  return result.generation;
}

export async function openPresentation(
  sessions: NimiVisualSessionClient,
  input: Parameters<NimiVisualSessionClient['open']>[0],
  video: HTMLVideoElement,
  { signal, onEnding }: Opening,
  join = joinAvatarPresentation,
) {
  const { visualSessionId, generation, presentation } = await sessions.open(input);
  let cancel!: () => void;
  const cancelled = new Promise<'cancelled'>(resolve => { cancel = () => resolve('cancelled'); });
  let joining: Promise<AvatarPresentationPlayer> | undefined;
  let notice = '';
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    // Subscribe before joining RTC. A lost event stream also makes continued capture unsafe.
    const terminal = sessions.waitForEnd({ visualSessionId }).then(
      ({ endReason }) => endReason,
      () => 'unavailable' as const,
    );
    joining = join(video, presentation);
    const result = await Promise.race([joining, terminal, cancelled]);
    if (typeof result !== 'string') return { visualSessionId, generation, player: result, terminal };
    if (result !== 'cancelled') notice = terminalNotice(result);
  } catch (error) {
    if (!signal.aborted) notice = error instanceof Error ? error.message + ' ' : 'Could not join the performance. ';
  } finally {
    signal.removeEventListener('abort', cancel);
  }
  // Kit cannot cancel a pending join. Close the provider now and release the player if it arrives later.
  onEnding();
  const media = joining?.then(player => player.close(), () => {}) ?? Promise.resolve();
  const closure = await closePresentation(sessions, visualSessionId, media);
  throw new Error(notice + closureSummary(closure));
}

export function closureSummary({ receipt, mediaReleased }: Awaited<ReturnType<typeof closePresentation>>) {
  return (receipt?.ended
    ? 'Session ended.'
    : 'Session end unconfirmed. Check the provider’s usage record before restarting.')
    + (mediaReleased ? '' : ' Could not close local media. Close Stage to release your devices.');
}

export async function closePresentation(sessions: NimiVisualSessionClient, visualSessionId: string, media: Promise<void>) {
  // A terminal event precedes accounting. An RTC teardown failure cannot invalidate a provider receipt.
  const [provider, local] = await Promise.allSettled([sessions.close({ visualSessionId }), media]);
  return {
    receipt: provider.status === 'fulfilled' ? provider.value : null,
    mediaReleased: local.status === 'fulfilled',
  };
}
