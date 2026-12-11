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
      append: async (request) => { audioFrames.push(request); },
      interrupt: async (request) => { interrupted.push(request); return { generation: '2' }; },
      close: async (request) => { closed.push(request); return { ended: true }; },
    } },
  };
  const player = { suspend: () => playback.push('muted'), resume: () => playback.push('playing'),
    close: async () => playback.push('closed') };
  const room = await PartnerPerformance.open(client, anchor.agentHandle, 'portrait', {}, new AbortController().signal,
    () => {}, () => assert.fail('stale voice was presented'), async () => player);
  const first = room.send('A question');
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
  assert.deepEqual(await room.close(), { ended: true });
  assert.deepEqual(closed, [{ visualSessionId: 'room' }]);
});
