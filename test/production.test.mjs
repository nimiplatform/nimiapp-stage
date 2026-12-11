import assert from 'node:assert/strict';
import test from 'node:test';
import { performanceRequirement } from '../src/performance-setup.ts';
import { upload } from '../src/production.ts';

test('recorded WAV uploads preserve the file bytes and the session cancellation signal', async () => {
  const file = new File([Uint8Array.of(1, 2, 3)], 'voice.wav', { type: 'audio/x-wav' });
  const controller = new AbortController();
  const client = { ai: { artifacts: {
    async uploadStream({ body, mimeType, signal }) {
      assert.equal(body, file);
      assert.equal(mimeType, 'audio/wav');
      assert.equal(signal, controller.signal);
      signal.throwIfAborted();
      assert.deepEqual(new Uint8Array(await body.arrayBuffer()), Uint8Array.of(1, 2, 3));
      return { artifactId: 'voice', mimeType, sizeBytes: 3 };
    },
  } } };
  assert.equal((await upload(client, file, controller.signal)).artifactId, 'voice');
  controller.abort();
  await assert.rejects(upload(client, file, controller.signal), { name: 'AbortError' });
});

test('camera edits require a direction and no portrait or partner', () => {
  assert.match(performanceRequirement('camera-transform', true, true, '  '), /camera edit/);
  assert.equal(performanceRequirement('camera-transform', false, false, 'Snowy hills'), null);
});

test('a missing partner does not block a hosted conversation', () => {
  assert.match(performanceRequirement('partner', true, false, ''), /partner/);
  assert.equal(performanceRequirement('partner', true, true, ''), null);
  assert.match(performanceRequirement('hosted-conversation', false, false, 'Storyteller'), /portrait/);
  assert.match(performanceRequirement('hosted-conversation', true, false, ''), /character/);
  assert.equal(performanceRequirement('hosted-conversation', true, false, 'Storyteller'), null);
});
