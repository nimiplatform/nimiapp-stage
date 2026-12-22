import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiScopeChangeReason,
  NimiShellElement,
} from '@nimiplatform/app-shell';

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

function isRevokedSnapshot(snapshot: NimiAppSessionSnapshot | undefined): boolean {
  if (!snapshot) return false;
  return Boolean(snapshot.pendingRevocation || REVOCATION_REASON_CODES.has(snapshot.issue?.reasonCode ?? ''));
}

function computeViewKey(
  snapshot: NimiAppSessionSnapshot | undefined,
  scope: NimiAppScope | null,
  fallbackViewKey: string | null = null,
): string | null {
  const rawKey = snapshot?.webView?.viewKey ?? fallbackViewKey ?? scope?.viewKey ?? null;
  if (!rawKey) return null;
  return snapshot?.identity.status === 'signed-in'
    ? JSON.stringify([snapshot.identity.viewKey, rawKey])
    : rawKey;
}

export function bindStageSession(shell: NimiShellElement, workspace: {
  connect(scope: NimiAppScope): void;
  pause(): void;
  reset(): void;
}): () => void {
  let active: NimiAppScope | null = null;
  let viewKey: string | null = null;
  let revokedLatch = false;
  let revokedSignal: AbortSignal | undefined;

  function pause() {
    if (!active) return;
    active.signal.removeEventListener('abort', pause);
    active = null;
    workspace.pause();
  }

  function resetIfNeeded(force = false) {
    if (viewKey !== null || force) {
      viewKey = null;
      workspace.reset();
    }
  }

  function latchRevoked(signal?: AbortSignal) {
    const wasLatched = revokedLatch;
    revokedLatch = true;
    if (signal) revokedSignal = signal;
    pause();
    resetIfNeeded(!wasLatched);
  }

  function apply(nextScope: NimiAppScope | null, nextKey: string | null, retainCurrentView: boolean) {
    const effectiveKey = nextScope || retainCurrentView ? nextKey : null;
    if (active === nextScope && effectiveKey === viewKey && (retainCurrentView || viewKey === null)) return;
    pause();
    if (viewKey !== null && (!retainCurrentView || effectiveKey !== viewKey)) {
      workspace.reset();
    }
    viewKey = effectiveKey;
    if (nextScope) {
      revokedLatch = false;
      revokedSignal = undefined;
      active = nextScope;
      nextScope.signal.addEventListener('abort', pause, { once: true });
      workspace.connect(nextScope);
    }
  }

  function syncFromSnapshot() {
    const snapshot = shell.snapshot;
    if (!snapshot) return;
    const { identity, runtime } = snapshot;

    // Explicit sign-out clears any prior revocation latch and private workspace state.
    if (identity.status === 'signed-out' && runtime.status === 'disconnected' && runtime.reason === 'signed-out') {
      revokedLatch = false;
      revokedSignal = undefined;
      apply(null, null, false);
      return;
    }

    if (isRevokedSnapshot(snapshot)) {
      latchRevoked(active?.signal ?? (runtime.status === 'connected' ? runtime.scope.signal : undefined));
      return;
    }

    // Explicit manual disconnect never retains private workspace state.
    if (runtime.status === 'disconnected' && runtime.reason === 'manual-disconnect') {
      apply(null, null, false);
      return;
    }

    const admitted = identity.status === 'signed-in';
    const candidateScope = admitted && runtime.status === 'connected' && !runtime.scope.signal.aborted
      ? runtime.scope
      : null;

    if (revokedLatch) {
      if (!candidateScope || candidateScope.signal === revokedSignal) {
        pause();
        resetIfNeeded(false);
        return;
      }
      revokedLatch = false;
      revokedSignal = undefined;
    }

    const scope = candidateScope && candidateScope.signal !== revokedSignal ? candidateScope : null;
    // A technical connection can change while a verified Web view stays the same.
    // Without that admission, drafts last at most as long as the connection.
    const key = admitted ? computeViewKey(snapshot, scope) : null;
    apply(scope, key, key !== null && key === viewKey);
  }

  function handleScopeChange(event: Event) {
    const detail = (event as CustomEvent<{
      readonly scope: NimiAppScope | null;
      readonly viewKey: string | null;
      readonly retained: boolean;
      readonly reason: NimiScopeChangeReason;
    }>).detail;
    if (!detail) {
      syncFromSnapshot();
      return;
    }
    const { scope, viewKey: detailViewKey, retained, reason } = detail;
    if (reason === 'revoked') {
      latchRevoked(active?.signal ?? shell.scope?.signal);
      return;
    }
    if (reason === 'signed-out') {
      revokedLatch = false;
      revokedSignal = undefined;
      apply(null, null, false);
      return;
    }
    if (reason === 'manual-disconnect' || reason === 'session-changed') {
      apply(null, null, false);
      return;
    }
    if (reason === 'transient-disconnect') {
      if (revokedLatch || isRevokedSnapshot(shell.snapshot)) {
        latchRevoked(active?.signal ?? shell.scope?.signal);
        return;
      }
      const key = retained ? computeViewKey(shell.snapshot, null, detailViewKey) : null;
      apply(null, key, retained);
      return;
    }
    // reason === 'connected'
    if (isRevokedSnapshot(shell.snapshot)) {
      latchRevoked(active?.signal ?? scope?.signal);
      return;
    }
    const validScope = scope && !scope.signal.aborted && scope.signal !== revokedSignal ? scope : null;
    if (revokedLatch && !validScope) {
      pause();
      resetIfNeeded(false);
      return;
    }
    const key = validScope ? computeViewKey(shell.snapshot, validScope, detailViewKey) : null;
    apply(validScope, key, retained);
  }

  const handleRevoked = () => {
    latchRevoked(active?.signal ?? shell.scope?.signal);
  };

  shell.addEventListener('nimi:revoked', handleRevoked);
  shell.addEventListener('nimi:scope-change', handleScopeChange);
  shell.addEventListener('nimi:state-change', syncFromSnapshot);
  syncFromSnapshot();

  return () => {
    pause();
    shell.removeEventListener('nimi:revoked', handleRevoked);
    shell.removeEventListener('nimi:scope-change', handleScopeChange);
    shell.removeEventListener('nimi:state-change', syncFromSnapshot);
  };
}
