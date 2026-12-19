import assert from 'node:assert/strict';
import test from 'node:test';
import { performanceRequirement } from '../src/performance-setup.ts';
import { nimiRuntimeJsonToProtoStruct } from '@nimiplatform/sdk/ai';
import { submitProduction, upload } from '../src/production.ts';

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

test('voice-over follows the latest Center voice and keeps explicit preset and clone choices task-local', async () => {
  const submitted = [], queries = [];
  let voiceId = 'first';
  const client = {
    aiConfig: { async listOptions(query) {
      assert.deepEqual(query, { kind: 'preset-voices', slotId: 'voiceover' });
      return { kind: 'preset-voices', options: [{ voiceId: 'first' }, { voiceId: 'second' }] };
    }, async get(query) {
      queries.push(query);
      return { revision: 'current', config: { capabilities: [
        { capabilityContract: 'audio.synthesize', defaults: nimiRuntimeJsonToProtoStruct({ voiceId }) },
      ] } };
    } },
    ai: { scenarioJobs: { submit: async (spec, options) => submitted.push([spec.voiceRef, options.selection]) } },
  };
  const submit = (source, voice = '') => {
    const form = new FormData();
    form.set('voiceSource', source);
    form.set('voice', voice);
    form.set('prompt', 'A line to read');
    form.set('speed', '1');
    return submitProduction('speech', form, client, new AbortController().signal);
  };
  await submit('center');
  voiceId = 'second';
  await submit('center');
  await submit('preset', 'example');
  await submit('voice-asset', 'personal');
  voiceId = 'previous-model-only';
  await assert.rejects(submit('center'), /not listed for this model/);
  voiceId = '';
  await assert.rejects(submit('center'), /Choose a default voice/);
  assert.deepEqual(queries, Array(4).fill({ slotId: 'voiceover' }));
  assert.deepEqual(submitted, [
    [{ type: 'preset', id: 'first' }, { slotId: 'voiceover', expectedRevision: 'current' }],
    [{ type: 'preset', id: 'second' }, { slotId: 'voiceover', expectedRevision: 'current' }],
    [{ type: 'preset', id: 'example' }, { slotId: 'voiceover' }],
    [{ type: 'voice-asset', id: 'personal' }, { slotId: 'voiceover' }],
  ]);
});

test('the voice purpose controls submission, and invalid purposes never upload a sample', async () => {
  const submitted = [];
  let uploads = 0;
  const client = { ai: {
    artifacts: { async uploadStream() { uploads++; return { artifactId: 'reference' }; } },
    scenarioJobs: { async submit(spec, options) { submitted.push([spec.type, options.selection]); } },
  } };
  const data = new FormData();
  data.set('sample', new File(['test'], 'voice.wav', { type: 'audio/wav' }));
  for (const purpose of ['clone', 'livevoice']) {
    data.set('voiceScope', purpose);
    await submitProduction('voice', data, client, new AbortController().signal);
  }
  data.delete('voiceScope');
  await assert.rejects(submitProduction('voice', data, client, new AbortController().signal), /Choose how/);
  assert.equal(uploads, 2);
  assert.deepEqual(submitted, [['voice-create', { slotId: 'clone' }], ['voice-create', { slotId: 'livevoice' }]]);
});

test('disconnect during voice lookup does not submit with the old connection', async () => {
  const controller = new AbortController();
  const client = { aiConfig: { async get() { controller.abort(); return {}; } } };
  const data = new FormData();
  data.set('voiceSource', 'center');
  await assert.rejects(submitProduction('speech', data, client, controller.signal), { name: 'AbortError' });
});

test('image generation leaves geometry and style parameters empty so local and cloud models use configured defaults', async () => {
  const submitted = [];
  const client = { ai: {
    scenarioJobs: { async submit(spec, options) { submitted.push({ spec, options }); } },
  } };
  const data = new FormData();
  data.set('prompt', 'Stage portrait under warm rim light');
  await submitProduction('image', data, client, new AbortController().signal);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].spec.type, 'image-generate');
  assert.equal(submitted[0].spec.aspectRatio, '');
  assert.equal(submitted[0].spec.size, '');
  assert.equal(submitted[0].spec.quality, '');
  assert.equal(submitted[0].spec.style, '');
  assert.deepEqual(submitted[0].options.selection, { slotId: 'image' });
});
