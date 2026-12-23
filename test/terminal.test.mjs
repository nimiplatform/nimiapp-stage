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
      append() {}, scrollIntoView() {},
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
        interrupt: async () => ({ generation: '2', interruptSent: true }),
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
  let joining;
  const join = async (_, grant) => {
    const room = rooms.get(grant.channelId);
    room.events.push('join');
    if (joining) await joining.promise;
    return {
      startCapture: (kind, lost) => {
        room.events.push(kind);
        room.lost = lost;
        return room.permission.promise;
      },
      suspend() {},
      resume() { room.events.push('resume'); },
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
  globalThis.document = {
    getElementById: field, querySelector: () => shell,
    createElement: field, createTextNode: text => text,
  };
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
  const resume = field('resume-playback'), device = field('publish-device'), mic = field('microphone-status');
  await field('start').onclick();
  assert.equal(screen.live, 'true', status.textContent);
  assert.equal(resume.hidden, true);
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
  assert.equal(resume.hidden, true);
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

  for (const delayed of ['success', 'failure']) {
    await t.test(`interrupted send with late ${delayed} cannot retire a later draft`, async () => {
      const actors = Promise.withResolvers();
      client.agents.listReferences = () => actors.promise;
      connect();
      await field('portrait').onchange();
      await field('start').onclick();
      const room = rooms.get(String(rooms.size));
      const statements = [Promise.withResolvers(), Promise.withResolvers()];
      const [old, latest] = statements;
      client.ai.visualSessions.append = () => statements.shift().promise;
      const submit = text => {
        field('message').value = text;
        return field('composer').onsubmit({ preventDefault() {} });
      };
      const a = submit('first');
      await field('interrupt').onclick();
      assert.equal(field('send').disabled, false);
      const b = submit('second');
      if (delayed === 'success') old.resolve();
      else old.reject(new Error('obsolete response'));
      await a;
      assert.equal(field('send').disabled, true);
      assert.equal(field('message').value, '');
      assert.doesNotMatch(status.textContent, /obsolete/);
      assert.ok(!room.events.includes('resume'));
      room.releaseError = delayed === 'failure' ? new Error('RTC cleanup failed') : null;
      room.event.resolve({ endReason: 'remote-disconnected' });
      room.receipt.resolve({ ended: delayed === 'failure' });
      await tick();
      latest.reject(new Error('session closed'));
      await b;
      assert.equal(field('message').value, 'second');
      const warning = status.textContent;
      assert.match(warning, delayed === 'success' ? /unconfirmed.*usage record/ : /Could not close local media/);
      if (delayed === 'success') actors.resolve([{ agentHandle: 'actor' }]);
      else actors.reject(new Error('list unavailable'));
      await tick();
      assert.equal(status.textContent, warning);
    });
  }

  for (const order of ['already live', 'permission pending', 'after interruption', 'never enabled']) {
    await t.test(`hosted playback resumes explicitly with the microphone ${order}`, async () => {
      client.agents.listReferences = async () => [];
      connect();
      await field('portrait').onchange();
      await field('start').onclick();
      const room = rooms.get(String(rooms.size));
      const old = Promise.withResolvers(), pause = Promise.withResolvers();
      room.permission = Promise.withResolvers();
      client.ai.visualSessions.append = () => old.promise;
      client.ai.visualSessions.interrupt = () => pause.promise;
      assert.equal(resume.hidden, true);
      assert.equal(mic.hidden, true);
      let capture;
      if (order === 'already live' || order === 'permission pending') capture = device.onclick();
      if (order === 'already live') {
        room.permission.resolve();
        await capture;
        assert.equal(mic.hidden, false);
      }
      field('message').value = 'old turn';
      const first = field('composer').onsubmit({ preventDefault() {} });
      const stopping = field('interrupt').onclick();
      assert.equal(device.disabled, true);
      assert.equal(resume.disabled, true);
      resume.onclick();
      await device.onclick();
      if (order === 'permission pending') {
        room.permission.resolve();
        await capture;
        assert.equal(mic.hidden, false);
        assert.match(status.textContent, /Interrupting/);
      }
      pause.resolve({ generation: '2', interruptSent: true });
      await stopping;
      if (order === 'after interruption') {
        room.permission.resolve();
        await device.onclick();
      }
      old.resolve();
      await first;
      assert.match(status.textContent, /Playback paused/);
      assert.equal(mic.hidden, order === 'never enabled');
      assert.equal(resume.hidden, false);
      assert.equal(resume.disabled, false);
      assert.ok(!room.events.includes('resume'));
      resume.onclick();
      assert.equal(resume.hidden, true);
      assert.match(status.textContent, /Playback resumed/);
      resume.onclick();
      assert.deepEqual(room.events, ['watch', 'join', ...(order === 'never enabled' ? [] : ['microphone']), 'resume']);

      const again = Promise.withResolvers();
      client.ai.visualSessions.interrupt = () => again.promise;
      const repeat = field('interrupt').onclick();
      resume.onclick();
      field('hangup').onclick();
      again.resolve({ generation: '3', interruptSent: true });
      room.receipt.resolve({ ended: true });
      await repeat;
      await tick();
      resume.onclick();
      assert.equal(resume.hidden, true);
      assert.equal(mic.hidden, true);
      assert.equal(status.textContent, 'Session ended.');
      assert.equal(room.events.filter(e => e === 'resume').length, 1);
    });
  }

  await t.test('a second interrupt withdraws resume until confirmed and a disconnected room never resumes', async () => {
    connect();
    await field('portrait').onchange();
    await field('start').onclick();
    const room = rooms.get(String(rooms.size));
    const pause = Promise.withResolvers();
    const attempts = [
      { generation: '2', interruptSent: true },
      pause.promise,
      { generation: '3', interruptSent: true },
    ];
    client.ai.visualSessions.interrupt = async () => attempts.shift();
    const interrupt = field('interrupt');
    await interrupt.onclick();
    assert.equal(resume.hidden, false);
    const second = interrupt.onclick();
    assert.equal(resume.disabled, true);
    resume.onclick();
    pause.resolve({ generation: '2', interruptSent: false });
    await second;
    assert.match(status.textContent, /did not confirm.*Interrupt again/);
    assert.equal(resume.hidden, true);
    assert.equal(device.disabled, true);
    resume.onclick();
    await interrupt.onclick();
    assert.equal(resume.hidden, false);
    assert.equal(device.disabled, false);
    room.event.resolve({ endReason: 'remote-disconnected' });
    await tick();
    assert.equal(resume.hidden, true);
    resume.onclick();
    room.receipt.resolve({ ended: true });
    await tick();
    assert.deepEqual(room.events, ['watch', 'join', 'release', 'close']);
    assert.match(status.textContent, /disconnected.*Session ended/);
  });

  for (const outcome of ['confirmed', 'rejected', 'not-sent', 'disconnected']) {
    await t.test(`hosted interrupt ${outcome} fences playback and submission from the click`, async () => {
      client.agents.listReferences = async () => [];
      connect();
      await field('portrait').onchange();
      await field('start').onclick();
      const room = rooms.get(String(rooms.size));
      const old = Promise.withResolvers(), pause = Promise.withResolvers();
      const inputs = [];
      let interrupts = 0;
      client.ai.visualSessions.append = input => {
        inputs.push(input);
        return inputs.length === 1 ? old.promise : Promise.resolve();
      };
      client.ai.visualSessions.interrupt = () => { interrupts++; return pause.promise; };
      const submit = () => field('composer').onsubmit({ preventDefault() {} });
      const draft = field('message');
      draft.value = 'first';
      const first = submit();
      const pressing = field('interrupt').onclick();
      if (outcome === 'confirmed') {
        old.resolve();
        await first;
      } else if (outcome === 'disconnected') {
        old.reject(new Error('obsolete input'));
        await first;
      }
      assert.ok(!room.events.includes('resume'));
      assert.equal(field('send').disabled, true);
      assert.equal(field('interrupt').disabled, true);
      assert.equal(field('hangup').disabled, false);
      if (outcome !== 'not-sent') draft.value = 'next draft';
      await submit();
      await field('interrupt').onclick();
      assert.equal(interrupts, 1);
      assert.equal(inputs.length, 1);
      if (outcome === 'disconnected') {
        room.event.resolve({ endReason: 'remote-disconnected' });
        room.receipt.resolve({ ended: false });
        await tick();
      }
      if (outcome === 'confirmed') pause.resolve({ generation: '2', interruptSent: true });
      else if (outcome === 'not-sent') pause.resolve({ generation: '1', interruptSent: false });
      else pause.reject(new Error('interrupt failed'));
      await pressing;
      old.resolve();
      await first;
      assert.ok(!room.events.includes('resume'));
      assert.equal(resume.hidden, outcome !== 'confirmed');
      if (outcome !== 'confirmed') {
        resume.onclick();
        assert.equal(device.disabled, true);
        assert.ok(!room.events.includes('resume'));
      }
      assert.equal(draft.value, outcome === 'not-sent' ? 'first' : 'next draft');
      if (outcome === 'disconnected') {
        assert.match(status.textContent, /disconnected.*unconfirmed/);
        assert.equal(field('send').disabled, true);
        return;
      }
      assert.equal(field('send').disabled, false);
      assert.equal(field('interrupt').disabled, false);
      if (outcome !== 'confirmed') assert.doesNotMatch(status.textContent, /Ready for the next turn/);
      await submit();
      assert.equal(inputs.length, 2);
      assert.equal(inputs[1].generation, outcome === 'confirmed' ? '2' : '1');
      assert.equal(inputs[1].sequence, outcome === 'confirmed' ? '1' : '2');
      assert.equal(room.events.filter(event => event === 'resume').length, 1);
      assert.equal(resume.hidden, true);
      assert.match(status.textContent, /Playback resumed/);
    });
  }

  for (const end of ['remote', 'manual']) {
    await t.test(`${end} termination during RTC join retains the closure receipt`, async () => {
      client.agents.listReferences = async () => [];
      connect();
      await field('portrait').onchange();
      joining = Promise.withResolvers();
      const opening = field('start').onclick();
      await tick();
      const room = rooms.get(String(rooms.size));
      if (end === 'remote') room.event.resolve({ endReason: 'remote-disconnected' });
      else field('hangup').onclick();
      await tick();
      const beforeJoin = status.textContent;
      const closeCalls = [...room.events];
      room.receipt.resolve({ ended: false });
      if (end === 'remote') joining.reject(new Error('could not join'));
      else joining.resolve();
      await opening;
      assert.match(status.textContent, /unconfirmed.*usage record/);
      assert.match(beforeJoin, /Ending/);
      assert.deepEqual(closeCalls, ['watch', 'join', 'close']);
      assert.equal(room.events.filter(e => e === 'close').length, 1);
      assert.equal(room.events.includes('release'), end === 'manual');
      assert.equal(screen.live, undefined);
      assert.equal(field('start').disabled, false);
    });
  }
});
