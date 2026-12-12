import type { NimiAppScope, NimiShellElement } from '@nimiplatform/app-shell';

export function bindStageSession(shell: NimiShellElement, workspace: {
  connect(scope: NimiAppScope): void;
  pause(): void;
  reset(): void;
}) {
  let active: NimiAppScope | null = null;
  let viewKey: string | null = null;
  let revoked: AbortSignal | undefined;
  function pause() {
    if (!active) return;
    active.signal.removeEventListener('abort', pause);
    active = null;
    workspace.pause();
  }
  function sync() {
    const { identity, runtime, webView, pendingRevocation } = shell.snapshot;
    const admitted = identity.status === 'signed-in' && !pendingRevocation;
    const scope = admitted && runtime.status === 'connected' && runtime.scope.signal !== revoked && !runtime.scope.signal.aborted
      ? runtime.scope : null;
    // A technical connection can change while a verified Web view stays the same.
    // Without that admission, drafts last at most as long as the connection.
    const key = admitted && webView
      ? JSON.stringify([identity.viewKey, webView.viewKey])
      : scope?.viewKey ?? null;
    if (active === scope && key === viewKey) return;
    pause();
    if (viewKey !== null && key !== viewKey) workspace.reset();
    viewKey = key;
    if (scope) {
      revoked = undefined;
      active = scope;
      scope.signal.addEventListener('abort', pause, { once: true });
      workspace.connect(scope);
    }
  }
  shell.addEventListener('nimi:revoked', () => {
    revoked = shell.scope?.signal;
    pause();
    viewKey = null;
    workspace.reset();
  });
  shell.addEventListener('nimi:state-change', sync);
  sync();
}
