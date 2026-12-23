import test from 'node:test';
import assert from 'node:assert/strict';
import { PartnerPerformance } from '../src/partner.ts';

test('an interrupt during partner speech rendering mutes now and fences the old reply in the same room', async () => {
  const rendering = Promise.withResolvers();
  const voice = Promise.withResolvers();
  const interrupted = [];
  const sent = [];
  const audioFrames = [];
  const playback = [];
  const closed = [];
  const anchor = { agentHandle: 'test-agent', conversationAnchorId: 'test-conversation' };
  const client = {
    conversation: {
      open: async () => anchor,
      subscribe: async () => ({ cancel: async () => {} }),
      send: async (request) => { sent.push(request); return { turnId: 'first-turn' }; },
      snapshot: async () => ({
        turns: [{ turnId: 'first-turn', status: 'completed' }],
        messages: [{ role: 'assistant', turnId: 'first-turn', messageId: 'reply',
          parts: [{ kind: 'text', text: 'My first reply.' }] }],
      }),
      renderVoice: async () => { rendering.resolve(); return voice.promise; },
      interruptTurn: async (request) => { interrupted.push(request); },
    },
    ai: { visualSessions: {
      open: async () => ({ visualSessionId: 'room', generation: '1', presentation: {} }),
      waitForEnd: () => new Promise(() => {}),
      append: async (request) => { audioFrames.push(request); },
      interrupt: async (request) => { interrupted.push(request); return { generation: '2', interruptSent: true }; },
      close: async (request) => { closed.push(request); return { ended: true }; },
    } },
  };
  const player = { suspend: () => playback.push('muted'), resume: () => playback.push('playing'),
    close: async () => playback.push('closed') };
  const room = await PartnerPerformance.open(client, anchor.agentHandle, 'portrait', {},
    { signal: new AbortController().signal, onEnding: () => assert.fail('unexpected end during join') },
    () => {}, () => assert.fail('stale voice was presented'), async () => player);
  const first = room.send('A question', () => {});
  await rendering.promise;
  const interrupt = room.interrupt();
  assert.deepEqual(playback, ['muted']);
  await interrupt;
  voice.resolve({ status: 'ready', artifactId: 'stale-voice' });
  await first;
  assert.deepEqual(audioFrames, []);
  assert.deepEqual(interrupted, [{ visualSessionId: 'room', generation: '1' }, { ...anchor, expectedTurnId: 'first-turn' }]);
  assert.equal(sent[0].conversationAnchorId, anchor.conversationAnchorId);
  await room.changeScene('garment', 'reference', '');
  assert.deepEqual(audioFrames[0], { visualSessionId: 'room', generation: '2', sequence: '1',
    kind: 'scene', referenceKind: 'garment', imageArtifactId: 'reference', instruction: '' });
  assert.deepEqual(await room.close(), { receipt: { ended: true }, mediaReleased: true });
  assert.deepEqual(closed, [{ visualSessionId: 'room' }]);
});

test('connection loss stops partner playback and the turn stream while ignoring a late reply', async () => {
  const waiting = Promise.withResolvers(), response = Promise.withResolvers();
  const events = [];
  const client = {
    conversation: {
      open: async () => ({ conversationAnchorId: 'test-conversation' }),
      subscribe: async () => ({ cancel: async () => events.push('unsubscribe') }),
      send: async () => ({ turnId: 'first-turn' }),
      snapshot: () => { waiting.resolve(); return response.promise; },
      renderVoice: async () => assert.fail('stale reply must not start a new voice request'),
    },
    ai: { visualSessions: {
      open: async () => ({ visualSessionId: 'room', generation: '1', presentation: {} }),
      waitForEnd: () => new Promise(() => {}),
      close: async () => assert.fail('a disconnected scope cannot send a new request'),
    } },
  };
  const player = { suspend: () => events.push('mute'), close: async () => events.push('release') };
  const room = await PartnerPerformance.open(client, 'test-agent', 'portrait', {},
    { signal: new AbortController().signal, onEnding: () => assert.fail('unexpected end during join') },
    text => events.push(['Partner', text]), () => assert.fail('stale voice'), async () => player);
  const pending = room.send('Question', () => events.push('acknowledged'));
  await waiting.promise;
  await room.releaseMedia();
  assert.deepEqual(events, ['acknowledged', 'unsubscribe', 'mute', 'release']);
  response.resolve({
    turns: [{ turnId: 'first-turn', status: 'completed' }],
    messages: [{ role: 'assistant', turnId: 'first-turn', messageId: 'late', parts: [{ kind: 'text', text: 'Late' }] }],
  });
  await pending;
  assert.equal(events.some(event => event[0] === 'Partner'), false);
  assert.equal(events.filter(event => event === 'unsubscribe').length, 1);
  await assert.rejects(room.send('New turn', () => assert.fail('closed turn')), /ended/);
});

test('a second interrupt cancels the partner message waiting for the previous turn to clear', async () => {
  const initialSubscription = Promise.withResolvers(), interrupt = Promise.withResolvers();
  const subscription = { cancel: async () => {} };
  const sent = [];
  let subscribed = false;
  const client = {
    conversation: {
      open: async () => ({ conversationAnchorId: 'anchor' }),
      subscribe: async () => {
        if (subscribed) return subscription;
        subscribed = true;
        return initialSubscription.promise;
      },
      send: async request => { sent.push(request); throw new Error('unexpected send'); },
    },
    ai: { visualSessions: {
      open: async () => ({ visualSessionId: 'room', generation: '1', presentation: {} }),
      waitForEnd: () => new Promise(() => {}),
      interrupt: async ({ generation }) => generation === '1' ? { generation: '2', interruptSent: true } : interrupt.promise,
    } },
  };
  const room = await PartnerPerformance.open(client, 'test-agent', 'portrait', {},
    { signal: new AbortController().signal, onEnding: () => assert.fail('unexpected end during join') },
    () => {}, () => {}, async () => ({ suspend() {}, close: async () => {} }));
  const first = room.send('First', () => assert.fail('first acknowledged'));
  await room.interrupt();
  const next = room.send('Second', () => assert.fail('second acknowledged'));
  const pause = room.interrupt();
  interrupt.resolve({ generation: '3', interruptSent: true });
  initialSubscription.resolve(subscription);
  await Promise.all([first, next, pause]);
  assert.deepEqual(sent, []);
  await room.releaseMedia();
});
