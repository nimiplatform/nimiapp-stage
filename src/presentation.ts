import type { NimiVisualSessionClient } from '@nimiplatform/sdk/app';
import { joinAvatarPresentation, type AvatarPresentationPlayer } from '@nimiplatform/kit/features/avatar/visual-presentation';

export type SessionEnd = Awaited<ReturnType<NimiVisualSessionClient['waitForEnd']>>['endReason'] | 'unavailable';

export async function openPresentation(
  sessions: NimiVisualSessionClient,
  input: Parameters<NimiVisualSessionClient['open']>[0],
  video: HTMLVideoElement,
  signal: AbortSignal,
  join = joinAvatarPresentation,
) {
  const { visualSessionId, generation, presentation } = await sessions.open(input);
  let player: AvatarPresentationPlayer | undefined;
  try {
    signal.throwIfAborted();
    // Subscribe before joining RTC. A lost event stream also makes continued capture unsafe.
    const terminal = sessions.waitForEnd({ visualSessionId }).then(
      ({ endReason }) => endReason,
      () => 'unavailable' as const,
    );
    player = await join(video, presentation);
    signal.throwIfAborted();
    return { visualSessionId, generation, player, terminal };
  } catch (error) {
    await Promise.all([player?.close(), sessions.close({ visualSessionId })]);
    throw error;
  }
}

export async function closePresentation(sessions: NimiVisualSessionClient, visualSessionId: string, media: Promise<void>) {
  // A terminal event precedes accounting. An RTC teardown failure cannot invalidate a provider receipt.
  const [provider, local] = await Promise.allSettled([sessions.close({ visualSessionId }), media]);
  return {
    receipt: provider.status === 'fulfilled' ? provider.value : null,
    mediaReleased: local.status === 'fulfilled',
  };
}
