import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { MicrophoneTake } from '../src/audio.ts';
import { CloudPerformance } from '../src/cloud-performance.ts';
import { PartnerPerformance } from '../src/partner.ts';

test('live controls follow the visual session independently of the PC connection', async t => {
  const fields = new Map();
  function field(id) {
    if (!fields.has(id)) fields.set(id, {
      value: '', children: [], parentElement: {}, dataset: {},
      replaceChildren() {}, removeAttribute() {}, querySelectorAll: () => [], pause() {},
      add(option) { this.value = option.value; },
    });
    return fields.get(id);
  }
  const shell = new EventTarget();
  shell.ready = true;
  shell.getSlotState = () => null;
  shell.requireRuntime = () => ({ ok: true, scope: shell.scope });
  const rooms = new Map();
  const client = {
    agents: { listReferences: async () => [{ agentHandle: 'actor' }] },
    conversation: { open: async () => ({ conversationAnchorId: 'anchor' }) },
    ai: {
      artifacts: { uploadStream: async () => ({ artifactId: 'portrait' }) },
      visualSessions: {
        open: async () => {
          const visualSessionId = String(rooms.size + 1);
          rooms.set(visualSessionId, {
            event: Promise.withResolvers(), receipt: Promise.withResolvers(), events: [],
          });
          return { visualSessionId, generation: '1', presentation: { channelId: visualSessionId } };
        },
        waitForEnd: ({ visualSessionId }) => {
          const room = rooms.get(visualSessionId);
          room.events.push('watch');
          return room.event.promise;
        },
        interrupt: async () => ({ generation: '2' }),
        close: ({ visualSessionId }) => {
          const room = rooms.get(visualSessionId);
          room.events.push('close');
          return room.receipt.promise;
        },
      },
    },
  };
  function connect() {
    const connection = new AbortController();
    shell.scope = { client, signal: connection.signal };
    shell.snapshot = {
      identity: { status: 'signed-in', viewKey: 'account' }, view: { viewKey: 'workspace' },
      runtime: { status: 'connected', scope: shell.scope }, revoked: false,
    };
    shell.dispatchEvent(new Event('nimi:state-change'));
    return connection;
  }
  const first = connect();
  const join = async (_, grant) => {
    const room = rooms.get(grant.channelId);
    room.events.push('join');
    return {
      startCapture: (kind, lost) => {
        room.events.push(kind);
        room.lost = lost;
        return room.permission.promise;
      },
      suspend() {},
      close: async () => {
        room.events.push('release');
        if (room.releaseError) throw room.releaseError;
      },
    };
  };
  for (const Performance of [CloudPerformance, PartnerPerformance]) {
    const open = Performance.open;
    t.mock.method(Performance, 'open', (...args) => open(...args, join));
  }
  const nativeForm = globalThis.FormData;
  globalThis.FormData = class extends nativeForm { constructor() { super(); } };
  globalThis.Option = class { constructor(_, value) { this.value = value; } };
  globalThis.document = { getElementById: field, querySelector: () => shell };
  globalThis.window = new EventTarget();
  const css = registerHooks({
    load: (url, context, next) => url.endsWith('/stage.css')
      ? { format: 'module', source: '', shortCircuit: true } : next(url, context),
  });
  t.after(() => {
    css.deregister();
    globalThis.FormData = nativeForm;
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.Option;
  });
  field('job-kind').value = 'image';
  field('live-mode').value = 'camera-transform';
  field('camera-direction').value = 'Change the background';
  await import('../src/main.ts');
  await tick();
  const status = field('live-status'), screen = field('performance').dataset;
  await field('start').onclick();
  assert.equal(screen.live, 'true', status.textContent);
  const camera = rooms.get('1');
  camera.permission = Promise.withResolvers();
  const startCamera = field('publish-device').onclick();
  camera.event.resolve({ endReason: 'remote-disconnected' });
  await tick();
  assert.deepEqual(camera.events, ['watch', 'join', 'camera', 'release', 'close']);
  assert.equal(screen.live, undefined);
  assert.equal(field('start').disabled, true);
  assert.equal(field('publish-device').hidden, true);
  assert.match(status.textContent, /disconnected.*Ending/);
  camera.lost();
  camera.permission.resolve();
  await startCamera;
  assert.doesNotMatch(status.textContent, /Device is live/);
  camera.receipt.resolve({ ended: false });
  await tick();
  assert.match(status.textContent, /unconfirmed.*usage record/);
  assert.equal(field('start').disabled, false);
  assert.equal(camera.events.filter(event => event === 'close').length, 1);

  field('live-mode').value = 'partner';
  field('portrait').files = [new File([], 'portrait.png', { type: 'image/png' })];
  await field('portrait').onchange();
  await field('start').onclick();
  assert.equal(screen.live, 'true', status.textContent);
  const partner = rooms.get('2');
  t.mock.method(MicrophoneTake, 'start', async () => ({ stop: async () => partner.events.push('stop recording') }));
  await field('record').onclick();
  assert.match(status.textContent, /Recording/);
  partner.event.resolve({ endReason: 'remote-disconnected' });
  await tick();
  assert.deepEqual(partner.events, ['watch', 'join', 'stop recording', 'release', 'close']);
  assert.equal(field('send').disabled, true);
  assert.equal(field('record').disabled, true);
  assert.equal(screen.live, undefined);

  // A new connection can start a different performance before the old accounting RPC returns.
  first.abort();
  connect();
  field('live-mode').value = 'camera-transform';
  await field('start').onclick();
  const next = rooms.get('3');
  partner.receipt.resolve({ ended: false });
  await tick();
  assert.equal(screen.live, 'true');
  assert.match(status.textContent, /^Live/);
  next.releaseError = new Error('RTC cleanup failed');
  field('hangup').onclick();
  next.event.resolve({ endReason: 'closed' });
  await tick();
  assert.match(status.textContent, /Ending/);
  next.receipt.resolve({ ended: true });
  await tick();
  assert.deepEqual(next.events, ['watch', 'join', 'release', 'close']);
  assert.match(status.textContent, /Session ended.*Could not close local media/);

  await field('start').onclick();
  const lost = rooms.get('4');
  lost.event.reject(new Error('event stream failed'));
  await tick();
  assert.equal(screen.live, undefined);
  assert.deepEqual(lost.events, ['watch', 'join', 'release', 'close']);
  lost.receipt.reject(new Error('no receipt'));
  await tick();
  assert.match(status.textContent, /Lost contact.*unconfirmed/);

  field('live-mode').value = 'hosted-conversation';
  field('direction').value = 'Answer questions';
  await field('portrait').onchange();
  await field('start').onclick();
  const hosted = rooms.get('5');
  const sending = Promise.withResolvers();
  client.ai.visualSessions.append = () => sending.promise;
  field('message').value = 'A question';
  const send = field('composer').onsubmit({ preventDefault() {} });
  assert.equal(field('message').value, '');
  hosted.event.resolve({ endReason: 'closed' });
  await tick();
  assert.equal(field('message').value, 'A question');
  assert.deepEqual(hosted.events, ['watch', 'join', 'release', 'close']);
  hosted.receipt.resolve({ ended: true });
  sending.resolve();
  await send;
  await tick();
  assert.equal(status.textContent, 'Session ended.');
  assert.equal(field('message').value, 'A question');
  shell.scope.signal.throwIfAborted();
});
