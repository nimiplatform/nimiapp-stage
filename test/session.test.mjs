import assert from 'node:assert/strict';
import test from 'node:test';
import { bindStageSession } from '../src/session.ts';
import { production } from '../src/production.ts';

function session() {
  const shell = new EventTarget();
  function publish(viewKey, scope, account = 'a') {
    shell.scope = scope;
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: account ? { status: 'signed-in', viewKey: account } : { status: 'signed-out' },
      runtime: scope ? { status: 'connected', scope } : { status: 'recovering' },
      view: viewKey ? { viewKey, scope } : null,
    };
    shell.dispatchEvent(new Event('nimi:state-change'));
  }
  publish(null, null);
  return { shell, publish };
}

test('only the same admitted Web view can keep drafts when the connection changes', () => {
  const { shell, publish } = session();
  const events = [];
  const first = new AbortController();
  const a = { viewKey: 'first', signal: first.signal };
  const b = { viewKey: 'second', signal: new AbortController().signal };
  bindStageSession(shell, {
    connect: scope => events.push(scope.viewKey),
    pause: () => events.push('pause'),
    reset: () => events.push('reset'),
  });
  publish('view', a);
  publish('view', a);
  first.abort();
  publish('view', null);
  publish('view', b);
  assert.deepEqual(events, ['first', 'pause', 'second']);
  publish('view', null);
  publish('other', null);
  assert.deepEqual(events.slice(-2), ['pause', 'reset']);
  publish('other', b);
  publish('other', null, null);
  assert.deepEqual(events.slice(-3), ['second', 'pause', 'reset']);
  publish(null, b);
  publish(null, null);
  assert.deepEqual(events.slice(-3), ['second', 'pause', 'reset']);
  publish('view', b);
  shell.dispatchEvent(new Event('nimi:revoked'));
  publish('view', b);
  assert.deepEqual(events.slice(-3), ['second', 'pause', 'reset']);
});

test('production resumes only on request, queries the existing ID and discards late results and cross-view work', async t => {
  const { shell, publish } = session();
  const controls = new Map();
  const field = id => {
    if (!controls.has(id)) controls.set(id, {
      children: [], querySelectorAll: () => [], replaceChildren() { this.textContent = ''; }, reset() {},
    });
    return controls.get(id);
  };
  const nativeForm = globalThis.FormData;
  globalThis.FormData = class extends nativeForm {
    constructor() { super(); this.set('prompt', 'A portrait'); }
  };
  globalThis.document = { getElementById: field, querySelector: () => null };
  t.after(() => { globalThis.FormData = nativeForm; delete globalThis.document; });
  // A typed source URL belongs to the draft, unlike an open file selection.
  const url = { type: 'url', value: 'https://example.org/draft.mp4' };
  const file = { type: 'file', value: 'sample.mp4' };
  field('job-fields').children = [{
    querySelectorAll(selector) {
      return [url, file].filter(input => selector.includes('type=' + input.type));
    },
  }];
  field('job-form').reset = () => { url.value = ''; };
  field('job-kind').value = 'image';
  let scope = null;
  const studio = production(() => scope, () => assert.fail('no portrait expected'));
  bindStageSession(shell, {
    connect(next) { scope = next; studio.connected(); },
    pause() { scope = null; studio.pause(); },
    reset() { studio.reset(); },
  });
  const sent = [], observed = [];
  const waiting = Promise.withResolvers(), stale = Promise.withResolvers();
  const connection = (name, get) => ({
    viewKey: name, signal: new AbortController().signal, client: { ai: { scenarioJobs: {
      submit: async () => { sent.push(name); return { job: { jobId: 'original' } }; },
      get: async id => { observed.push([name, id]); return get(); },
    } } },
  });
  const done = id => ({ job: { status: 'completed', artifacts: [] }, asset: { voiceAssetId: id } });
  const first = connection('old', () => { waiting.resolve(); return stale.promise; });
  const second = connection('new', () => done('current'));
  publish('view', first);
  const run = field('job-form').onsubmit({ preventDefault() {} });
  await waiting.promise;
  publish('view', null);
  assert.equal(url.value, 'https://example.org/draft.mp4');
  assert.equal(file.value, '');
  assert.equal(field('submit-job').disabled, true);
  assert.equal(field('check-job').disabled, true);
  assert.equal(field('cancel-job').disabled, true);
  publish('view', second);
  assert.deepEqual(sent, ['old']);
  assert.deepEqual(observed, [['old', 'original']]);
  assert.equal(field('check-job').hidden, false);
  await field('check-job').onclick();
  stale.resolve(done('stale'));
  await run;
  assert.deepEqual(observed, [['old', 'original'], ['new', 'original']]);
  assert.deepEqual(sent, ['old']);
  assert.match(field('result').textContent, /current/);
  assert.equal(field('check-job').hidden, true);
  const lost = connection('later', () => Promise.reject(new Error('temporary outage')));
  publish('view', lost);
  await field('job-form').onsubmit({ preventDefault() {} });
  assert.equal(field('check-job').hidden, false);
  publish('other', second);
  assert.equal(url.value, '');
  assert.equal(field('check-job').hidden, true);
  await field('check-job').onclick();
  assert.equal(observed.length, 3);
});

test('0.27 scope-change retained/reason handles transient disconnect, manual disconnect, revocation latch, explicit signed-out and cross-account viewKey switches', () => {
  const shell = new EventTarget();
  const events = [];
  function emit({ account = 'acc-1', webViewKey = 'view-1', scope = null, runtimeStatus, runtimeReason, issue = null, retained, reason, fireRevoked = false }) {
    shell.scope = scope;
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: account ? { status: 'signed-in', viewKey: account } : { status: 'signed-out' },
      runtime: scope
        ? { status: 'connected', scope }
        : { status: runtimeStatus ?? 'disconnected', ...(runtimeReason ? { reason: runtimeReason } : {}) },
      view: webViewKey ? { viewKey: webViewKey, scope } : null,
      issue,
      revoked: false,
      busy: 'none',
    };
    if (fireRevoked) shell.dispatchEvent(new CustomEvent('nimi:revoked', { detail: { reasonCode: issue?.reasonCode } }));
    if (reason) {
      shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
        detail: { scope, viewKey: webViewKey ?? scope?.viewKey ?? null, retained, reason },
      }));
    }
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
  }

  emit({ account: null, webViewKey: null, scope: null });
  const unbind = bindStageSession(shell, {
    connect: scope => events.push(['connect', scope.viewKey]),
    pause: () => events.push('pause'),
    reset: () => events.push('reset'),
  });

  const s1 = { viewKey: 'conn-1', signal: new AbortController().signal };
  const s2 = { viewKey: 'conn-2', signal: new AbortController().signal };
  const s3 = { viewKey: 'conn-3', signal: new AbortController().signal };
  const s4 = { viewKey: 'conn-4', signal: new AbortController().signal };

  // Initial connect
  emit({ scope: s1, retained: false, reason: 'connected' });
  assert.deepEqual(events, [['connect', 'conn-1']]);

  // Transient disconnect retains workspace (pause only, no reset)
  emit({ scope: null, runtimeStatus: 'recovering', retained: true, reason: 'transient-disconnect' });
  assert.deepEqual(events, [['connect', 'conn-1'], 'pause']);

  // Reconnect same viewKey preserves workspace (no reset)
  emit({ scope: s2, retained: true, reason: 'connected' });
  assert.deepEqual(events, [['connect', 'conn-1'], 'pause', ['connect', 'conn-2']]);

  // Revocation latches and resets ONCE across nimi:revoked + nimi:scope-change + nimi:state-change
  emit({
    revoked: true,
    scope: null,
    webViewKey: null,
    issue: { area: 'runtime', message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
    retained: false,
    reason: 'revoked',
    fireRevoked: true,
  });
  assert.deepEqual(events.slice(-2), ['pause', 'reset']);
  const countAfterRevoke = events.length;

  // Stale disconnected snapshot with same view stays locked (no reconnect, no duplicate reset)
  emit({ scope: null, runtimeStatus: 'recovering', webViewKey: 'view-1', issue: null });
  assert.equal(events.length, countAfterRevoke);

  // Explicit signed-out clears revokedLatch cleanly (no duplicate reset when already cleared)
  emit({ account: null, webViewKey: null, scope: null, runtimeReason: 'signed-out', retained: false, reason: 'signed-out' });
  assert.equal(events.length, countAfterRevoke);

  // Fresh sign-in & connect succeeds after explicit signed-out cleared revokedLatch
  emit({ account: 'acc-1', webViewKey: 'view-1', scope: s3, retained: false, reason: 'connected' });
  assert.deepEqual(events.slice(-1), [['connect', 'conn-3']]);

  // Cross-account switch (identity viewKey changes even if webViewKey collides) MUST pause and reset before connecting
  emit({ account: 'acc-2', webViewKey: 'view-1', scope: s4, retained: true, reason: 'connected' });
  assert.deepEqual(events.slice(-3), ['pause', 'reset', ['connect', 'conn-4']]);

  // Manual disconnect resets private workspace state
  emit({ account: 'acc-2', webViewKey: null, scope: null, runtimeReason: 'manual-disconnect', retained: false, reason: 'manual-disconnect' });
  assert.deepEqual(events.slice(-2), ['pause', 'reset']);

  unbind();
});

test('guest-preview production actions gate on demand via requireRuntime without submitting or showing error toasts', async t => {
  const controls = new Map();
  const field = id => {
    if (!controls.has(id)) controls.set(id, {
      children: [], querySelectorAll: () => [], replaceChildren() { this.textContent = ''; }, reset() {},
    });
    return controls.get(id);
  };
  const prompts = [];
  const mockShell = {
    getSlotState: () => null,
    requireRuntime(options) {
      prompts.push(options);
      return { ok: false, reason: 'signed-out', reasonCode: 'NIMI_CONNECTION_REQUIRED', prompted: true, slotId: options.slotId };
    },
    openCenter() {
      assert.fail('disconnected guest should use requireRuntime, not direct openCenter');
    },
  };
  const nativeForm = globalThis.FormData;
  globalThis.FormData = class extends nativeForm {
    constructor() { super(); this.set('prompt', 'Stage portrait'); }
  };
  globalThis.document = {
    getElementById: field,
    querySelector: selector => (selector === 'nimi-shell' ? mockShell : null),
  };
  t.after(() => { globalThis.FormData = nativeForm; delete globalThis.document; });

  field('job-kind').value = 'image';
  production(() => null, () => assert.fail('no portrait expected'));

  assert.equal(field('submit-job').disabled, false);
  assert.equal(field('job-model').disabled, false);
  assert.equal(field('check-job').disabled, true);
  assert.equal(field('cancel-job').disabled, true);

  field('job-model').onclick();
  await field('job-form').onsubmit({ preventDefault() {} });

  assert.deepEqual(prompts, [
    { feature: 'Model selection', action: 'models', slotId: 'image' },
    { feature: 'Production', action: 'ai', slotId: 'image' },
  ]);
  assert.equal(field('job-status').textContent, undefined);
});

test('desktop managed-web connect (view === null) does not trigger spurious pause or reset on synchronous state-change', () => {
  const shell = new EventTarget();
  const events = [];
  shell.scope = null;
  shell.snapshot = {
    webView: null,
    pendingRevocation: false,
    identity: { status: 'signed-out' },
    runtime: { status: 'disconnected' },
    view: null,
    issue: null,
    revoked: false,
    busy: 'none',
  };

  const unbind = bindStageSession(shell, {
    connect: scope => events.push(['connect', scope.viewKey]),
    pause: () => events.push('pause'),
    reset: () => events.push('reset'),
  });

  const s1 = { viewKey: 'connection-1', signal: new AbortController().signal };
  shell.scope = s1;
  shell.snapshot = {
    webView: null,
    pendingRevocation: false,
    identity: { status: 'signed-in', viewKey: 'identity-1' },
    runtime: { status: 'connected', scope: s1 },
    view: { viewKey: s1.viewKey, scope: s1 },
    issue: null,
    revoked: false,
    busy: 'none',
  };
  shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
    detail: { scope: s1, viewKey: 'connection-1', retained: false, reason: 'connected' },
  }));
  shell.dispatchEvent(new CustomEvent('nimi:state-change', {
    detail: { snapshot: shell.snapshot },
  }));

  assert.deepEqual(events, [['connect', 'connection-1']]);

  // Repeated state-change while connected on Desktop stays a no-op
  shell.dispatchEvent(new CustomEvent('nimi:state-change', {
    detail: { snapshot: shell.snapshot },
  }));
  assert.deepEqual(events, [['connect', 'connection-1']]);

  // Disconnect on Desktop clears cleanly once, then reconnect connects once
  shell.scope = null;
  shell.snapshot = {
    webView: null,
    pendingRevocation: false,
    identity: { status: 'signed-in', viewKey: 'identity-1' },
    runtime: { status: 'disconnected' },
    view: null,
    issue: null,
    revoked: false,
    busy: 'none',
  };
  shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
    detail: { scope: null, viewKey: null, retained: false, reason: 'session-changed' },
  }));
  shell.dispatchEvent(new CustomEvent('nimi:state-change', {
    detail: { snapshot: shell.snapshot },
  }));
  assert.deepEqual(events, [['connect', 'connection-1'], 'pause', 'reset']);

  const s2 = { viewKey: 'connection-2', signal: new AbortController().signal };
  shell.scope = s2;
  shell.snapshot = {
    webView: null,
    pendingRevocation: false,
    identity: { status: 'signed-in', viewKey: 'identity-1' },
    runtime: { status: 'connected', scope: s2 },
    view: { viewKey: s2.viewKey, scope: s2 },
    issue: null,
    revoked: false,
    busy: 'none',
  };
  shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
    detail: { scope: s2, viewKey: 'connection-2', retained: false, reason: 'connected' },
  }));
  shell.dispatchEvent(new CustomEvent('nimi:state-change', {
    detail: { snapshot: shell.snapshot },
  }));
  assert.deepEqual(events, [['connect', 'connection-1'], 'pause', 'reset', ['connect', 'connection-2']]);

  unbind();
});
