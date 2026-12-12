import assert from 'node:assert/strict';
import test from 'node:test';
import { bindStageSession } from '../src/session.ts';
import { production } from '../src/production.ts';

function session() {
  const shell = new EventTarget();
  function publish(viewKey, scope, account = 'a') {
    shell.scope = scope;
    shell.snapshot = {
      identity: account ? { status: 'signed-in', viewKey: account } : { status: 'signed-out' },
      runtime: scope ? { status: 'connected', scope } : { status: 'recovering' },
      webView: viewKey ? { viewKey, scope } : null,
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
