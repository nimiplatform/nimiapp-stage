import { getNimiShell } from '@nimiplatform/app-shell';
import { runtimeAIConfigStructToJson } from '@nimiplatform/sdk/ai';
import type {
  NimiAppRuntimeClient,
  NimiLocalAppScenarioJobSpec,
} from '@nimiplatform/sdk/app';

export const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const slots: Record<string, string> = {
  image: 'image',
  video: 'video',
  speech: 'voiceover',
  sfx: 'effects',
  portrait: 'portrait',
  edit: 'transform',
  upscale: 'upscale',
};

export function productionSlot(kind: string, data: FormData) {
  if (kind !== 'voice') return slots[kind];
  const purpose = data.get('voiceScope');
  if (purpose !== 'clone' && purpose !== 'livevoice') throw new Error('Choose how you will use this voice.');
  return purpose;
}

const inputs: Record<string, string> = {
  portrait:
    '<label>Portrait<input name="source" type="file" accept="image/png,image/jpeg,image/webp" required></label><label>Driving speech<input name="sample" type="file" accept="audio/mpeg,audio/wav"></label><label>Spoken text<textarea name="prompt"></textarea></label><label>Action cue<input name="cue" placeholder="Wave to the audience"></label><label>Start and end (whole seconds)<input name="range" value="0,1"></label>',
  edit: '<label>Source video<input name="source" type="file" accept="video/mp4" required></label><label>Operation<select name="operation"><option value="style_transfer">Style transfer</option><option value="virtual_tryon">Virtual try-on</option><option value="subject_replacement">Replace subject</option><option value="background_replacement">Replace background</option><option value="lip_sync">Lip sync</option></select></label><label>Direction<textarea name="prompt"></textarea></label><label>Reference image or target face<input name="images" type="file" accept="image/png,image/jpeg,image/webp"></label><label>Lip sync audio<input name="sample" type="file" accept="audio/mpeg,audio/wav"></label>',
  upscale:
    '<label>Source video file<input name="source" type="file" accept="video/mp4"></label><label>Or video URL for cloud processing<input name="url" type="url" placeholder="https://"></label><label>Output size<select name="size"><option>1080p</option><option>2K</option><option>4K</option><option>8K</option><option value="2">2×</option><option value="4">4×</option></select></label>',
  image:
    '<label>Portrait description<textarea name="prompt" rows="5" required></textarea></label><label>Reference images<input name="images" type="file" multiple accept="image/png,image/jpeg,image/webp"></label>',
  video:
    '<label>Direction<textarea name="prompt" rows="4" required></textarea></label><label>Input mode<select name="mode"><option value="t2v">Text</option><option value="i2v-first-frame">First frame</option><option value="i2v-first-last">First and last frame</option><option value="i2v-reference">Image and audio references</option></select></label><label>Images in order<input name="images" type="file" multiple accept="image/png,image/jpeg,image/webp"></label><label>Audio references<input name="audio" type="file" multiple accept="audio/mpeg"></label>',
  speech:
    '<label>Script<textarea name="prompt" rows="5" required></textarea></label><label>Voice<select name="voiceSource"><option value="center">Nimi Center default</option><option value="preset">Preset for this job</option><option value="voice-asset">Your cloned voice for this job</option></select></label><label hidden>Voice ID<input name="voice" disabled></label><label>Emotion<input name="emotion"></label><label>Speed<input name="speed" type="number" step=".1" min=".5" max="2" value="1"></label><label>Volume<input name="volume" type="number" min="0" max="10"></label><label>Pitch<input name="pitch" type="number" min="-12" max="12"></label>',
  voice:
    '<label>Voice name<input name="name" required></label><label>Voice sample · at least 10 seconds<input name="sample" type="file" accept="audio/wav,audio/mpeg" required></label><label>Use this voice for<select name="voiceScope"><option value="clone">Offline voice-over</option><option value="livevoice">Hosted live dialogue</option></select></label><label>Preview text or live sample transcript<textarea name="voiceText" required></textarea></label>',
  sfx: '<label>Sound description<textarea name="prompt" rows="2"></textarea></label><label>Timed events, one per line (start, end, sound)<textarea name="cues" placeholder="0, 1, footsteps on wood"></textarea></label><label>Duration (seconds)<input name="duration" type="number" min="2" max="10" value="3"></label>',
};

export async function upload(client: NimiAppRuntimeClient, file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  const mime = file.type === 'audio/x-wav' ? 'audio/wav' : file.type;
  if (!['image/png', 'image/jpeg', 'image/webp', 'audio/mpeg', 'audio/wav', 'video/mp4'].includes(mime))
    throw new Error('This file format cannot be imported.');
  return client.ai.artifacts.uploadStream({
    signal,
    mimeType: mime as Parameters<typeof client.ai.artifacts.uploadStream>[0]['mimeType'],
    body: file,
  });
}

async function jobSpec(
  kind: string,
  data: FormData,
  client: NimiAppRuntimeClient,
  signal: AbortSignal,
): Promise<NimiLocalAppScenarioJobSpec> {
  const value = (name: string) => String(data.get(name) ?? '').trim();
  const files = (name: string) => data.getAll(name).filter((f): f is File => f instanceof File && f.size > 0);
  const prompt = value('prompt');
  if (kind === 'upscale') {
    const size = value('size'),
      url = value('url'),
      file = files('source')[0];
    if (Boolean(file) === Boolean(url)) throw new Error('Select a video file or enter one HTTPS video URL.');
    if (url && (new URL(url).protocol !== 'https:' || size === '2' || size === '4'))
      throw new Error('A video URL needs HTTPS and a target resolution.');
    const ref = file ? { artifactId: (await upload(client, file, signal)).artifactId } : { httpsUrl: url };
    const inputs = [{ role: 'source', mediaKind: 'video', ref }] as const;
    if (size === '2' || size === '4') return { type: 'video-upscale', inputs, scale: size === '2' ? 2 : 4 };
    return { type: 'video-upscale', inputs, targetResolution: size };
  }
  if (kind === 'portrait' || kind === 'edit') {
    const inputItems: Extract<NimiLocalAppScenarioJobSpec, { type: 'video-transform' }>['inputs'][number][] = [];
    const source = await upload(client, files('source')[0]!, signal);
    inputItems.push({
      role: 'source',
      mediaKind: kind === 'portrait' ? 'image' : 'video',
      ref: { artifactId: source.artifactId },
    });
    const audio = files('sample')[0];
    if (audio)
      inputItems.push({
        role: 'performance',
        mediaKind: 'audio',
        ref: { artifactId: (await upload(client, audio, signal)).artifactId },
      });
    if (kind === 'portrait') {
      if (!audio && !prompt) throw new Error('Select a recording or enter spoken text.');
      const [start, end] = value('range').split(',').map(Number);
      return {
        type: 'video-portrait-animate',
        inputs: inputItems,
        text: prompt,
        resolution: '720p',
        ...(value('cue')
          ? { timeline: [{ startMs: start * 1000, endMs: end * 1000, instruction: value('cue') }] }
          : {}),
      };
    }
    const transformKind = value('operation') as Extract<
      NimiLocalAppScenarioJobSpec,
      { type: 'video-transform' }
    >['transformKind'];
    if (transformKind === 'lip_sync' && !audio) throw new Error('Choose a driving voice recording.');
    const ref = files('images')[0];
    if (ref)
      inputItems.push({
        role: transformKind === 'lip_sync' ? 'identity' : 'reference',
        mediaKind: 'image',
        ref: { artifactId: (await upload(client, ref, signal)).artifactId },
      });
    return { type: 'video-transform', transformKind, inputs: inputItems, instruction: prompt };
  }
  if (kind === 'speech') {
    const source = value('voiceSource');
    const id = value('voice');
    if (!id || (source !== 'preset' && source !== 'voice-asset')) throw new Error('Enter a voice ID for this job.');
    return {
      type: 'speech-synthesize',
      text: prompt,
      language: '',
      audioFormat: '',
      speed: Number(value('speed')),
      ...(value('volume') ? { volume: Number(value('volume')) } : {}),
      ...(value('pitch') ? { pitch: Number(value('pitch')) } : {}),
      emotion: value('emotion'),
      voiceRef: { type: source, id },
      timingMode: 'none',
      voiceRenderHints: null,
    };
  }
  if (kind === 'sfx') {
    const timingCues = value('cues')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [from, to, ...description] = line.split(',');
        return { startSeconds: Number(from), endSeconds: Number(to), prompt: description.join(',').trim() };
      });
    return {
      type: 'sound-effect-generate',
      prompt,
      durationSeconds: Number(value('duration')),
      ...(timingCues.length ? { timingCues } : {}),
    };
  }
  if (kind === 'voice') {
    const sample = await upload(client, files('sample')[0]!, signal);
    return {
      type: 'voice-create',
      creationSource: 'reference-audio',
      inputs: [{ role: 'reference', mediaKind: 'audio', ref: { artifactId: sample.artifactId } }],
      preferredName: value('name'),
      languageHints: [],
      text: value('voiceText'),
    };
  }
  const images = files('images');
  const audio = files('audio');
  const mode = value('mode') as 't2v' | 'i2v-first-frame' | 'i2v-first-last' | 'i2v-reference';
  if (kind === 'video') {
    if (
      (mode === 't2v' && images.length) ||
      (mode === 'i2v-first-frame' && images.length !== 1) ||
      (mode === 'i2v-first-last' && images.length !== 2) ||
      (mode === 'i2v-reference' && images.length === 0) ||
      (mode !== 'i2v-reference' && audio.length)
    )
      throw new Error('Choose files that match the selected input mode.');
  }
  const refs = [];
  for (const [index, file] of images.entries()) {
    const role =
      mode === 'i2v-first-frame' || mode === 'i2v-first-last'
        ? index === 0
          ? 'first_frame'
          : 'last_frame'
        : 'reference';
    refs.push({
      role,
      mediaKind: 'image' as const,
      ref: { artifactId: (await upload(client, file, signal)).artifactId },
    } as const);
  }
  if (kind === 'image')
    return {
      type: 'image-generate',
      prompt,
      aspectRatio: '',
      quality: '',
      size: '',
      style: '',
      negativePrompt: '',
      inputs: refs,
    };
  for (const file of audio)
    refs.push({
      role: 'reference',
      mediaKind: 'audio',
      ref: { artifactId: (await upload(client, file, signal)).artifactId },
    } as const);
  return {
    type: 'video-generate',
    prompt,
    negativePrompt: '',
    mode,
    inputs: refs,
    options: { resolution: '720p', durationSeconds: 5, ratio: '' },
  };
}

export async function submitProduction(kind: string, data: FormData, client: NimiAppRuntimeClient, signal: AbortSignal) {
  signal.throwIfAborted();
  const slotId = productionSlot(kind, data);
  let expectedRevision: string | undefined;
  if (kind === 'speech' && data.get('voiceSource') === 'center') {
    const { config, revision } = await client.aiConfig.get({ slotId });
    signal.throwIfAborted();
    const intent = config?.capabilities.find(entry => entry.capabilityContract === 'audio.synthesize');
    const { voiceId } = runtimeAIConfigStructToJson(intent?.defaults);
    if (typeof voiceId !== 'string' || !voiceId.trim()) {
      throw new Error('Choose a default voice in Nimi Center or select a voice for this job.');
    }
    const voices = await client.aiConfig.listOptions({ kind: 'preset-voices', slotId });
    signal.throwIfAborted();
    if (voices.kind !== 'preset-voices' || !voices.options.some(voice => voice.voiceId === voiceId)) {
      throw new Error('The saved voice is not listed for this model. Choose a new default in Nimi Center or select a voice for this job.');
    }
    data.set('voiceSource', 'preset');
    data.set('voice', voiceId);
    expectedRevision = revision;
  }
  const spec = await jobSpec(kind, data, client, signal);
  signal.throwIfAborted();
  return client.ai.scenarioJobs.submit(spec, {
    clientSubmissionId: crypto.randomUUID(),
    selection: { slotId, ...(expectedRevision ? { expectedRevision } : {}) },
  });
}

export function production(
  getScope: () => { client: NimiAppRuntimeClient; signal: AbortSignal } | null,
  usePortrait: (id: string, url: string) => void,
) {
  const form = byId<HTMLFormElement>('job-form'),
    kind = byId<HTMLSelectElement>('job-kind');
  const submit = byId<HTMLButtonElement>('submit-job'),
    cancel = byId<HTMLButtonElement>('cancel-job');
  const status = byId('job-status'),
    output = byId('result');
  const check = byId<HTMLButtonElement>('check-job'),
    forget = byId<HTMLButtonElement>('forget-job'),
    model = byId<HTMLButtonElement>('job-model');
  let pending: AbortController | null = null,
    jobId = '',
    resultUrl = '';
  function controls() {
    const connected = Boolean(getScope());
    submit.disabled = Boolean(pending || jobId);
    cancel.disabled = !connected || !jobId;
    kind.disabled = Boolean(pending || jobId);
    model.disabled = false;
    check.hidden = forget.hidden = !jobId || Boolean(pending);
    check.disabled = forget.disabled = !connected;
  }
  // Only the active controls belong to the form and participate in validation or uploads.
  const drafts = new Map<string, Element[]>();
  const container = byId('job-fields');
  function updateModel() {
    const data = new FormData(form);
    const slotId = productionSlot(kind.value, data);
    const slot = getScope() ? getNimiShell()?.getSlotState(slotId) : null;
    model.textContent = slot?.modelName ? 'Model · ' + slot.modelName : 'Choose model';
    if (kind.value !== 'speech') return;
    const source = container.querySelector<HTMLSelectElement>('[name=voiceSource]')!;
    const voice = container.querySelector<HTMLInputElement>('[name=voice]')!;
    source.options[0].text = 'Nimi Center default' + (slot?.voiceName ? ' · ' + slot.voiceName : '');
    voice.disabled = voice.parentElement!.hidden = source.value === 'center';
    voice.required = !voice.disabled;
    model.textContent = 'Choose model and default voice';
  }
  function fields() {
    const draft = drafts.get(kind.value);
    if (draft) container.replaceChildren(...draft);
    else {
      container.innerHTML = inputs[kind.value]!;
      drafts.set(kind.value, Array.from(container.children));
    }
    updateModel();
  }
  kind.onchange = fields;
  container.onchange = event => {
    const field = event.target as HTMLInputElement;
    if (field.name === 'voiceScope' || field.name === 'voiceSource') updateModel();
  };
  model.onclick = () => {
    let slotId: string | undefined;
    try {
      slotId = productionSlot(kind.value, new FormData(form));
    } catch {}
    const shell = getNimiShell();
    if (!getScope()) {
      shell?.requireRuntime({ feature: 'Model selection', action: 'models', ...(slotId ? { slotId } : {}) });
      return;
    }
    shell?.openCenter({ section: 'models', ...(slotId ? { slotId } : {}) });
  };
  fields();
  function clearResult() {
    output.querySelectorAll('video, audio').forEach(media => (media as HTMLMediaElement).pause());
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = '';
    output.replaceChildren();
  }
  async function run(data?: FormData) {
    const scope = getScope();
    if (pending || (data ? jobId : !jobId)) return;
    if (!scope) {
      if (data) {
        let slotId: string | undefined;
        try {
          slotId = productionSlot(kind.value, data);
        } catch {}
        getNimiShell()?.requireRuntime({ feature: 'Production', action: 'ai', ...(slotId ? { slotId } : {}) });
      }
      return;
    }
    if (data) {
      let slotId: string | undefined;
      try {
        slotId = productionSlot(kind.value, data);
      } catch {}
      const shell = getNimiShell();
      if (shell && slotId) {
        const gate = shell.requireRuntime({ feature: 'Production', action: 'ai', slotId });
        if (!gate.ok && (gate.prompted || gate.reason === 'revoked' || gate.reason === 'signed-out' || gate.reason === 'disconnected')) {
          return;
        }
      }
    }
    const current = new AbortController();
    pending = current;
    const client = scope.client;
    const signal = AbortSignal.any([current.signal, scope.signal]);
    controls();
    status.textContent = data ? 'Preparing…' : 'Checking the original job…';
    try {
      if (data) {
        const submitted = await submitProduction(kind.value, data, client, signal);
        signal.throwIfAborted();
        jobId = submitted.job.jobId;
        controls();
      }
      let observed = await client.ai.scenarioJobs.get(jobId);
      signal.throwIfAborted();
      while (['submitted', 'queued', 'running'].includes(observed.job.status)) {
        status.textContent = observed.job.status + ' · ' + observed.job.progressPercent + '%';
        await new Promise((resolve) => setTimeout(resolve, 1000));
        signal.throwIfAborted();
        observed = await client.ai.scenarioJobs.get(jobId);
        signal.throwIfAborted();
      }
      if (observed.job.status !== 'completed') {
        jobId = '';
        throw new Error(observed.job.reasonDetail || observed.job.reasonCode || observed.job.status);
      }
      const artifact = observed.job.artifacts[0];
      if (!artifact && !observed.asset?.voiceAssetId) throw new Error('The job ended without a file or voice ID.');
      clearResult();
      if (observed.asset)
        output.textContent =
          'Voice ID · ' +
          observed.asset.voiceAssetId +
          (observed.asset.expiresAt
            ? ' · Expires ' + new Date(Number(observed.asset.expiresAt.seconds) * 1000).toLocaleString()
            : '');
      if (artifact) {
        const file = await client.ai.artifacts.read(artifact.artifactId);
        signal.throwIfAborted();
        resultUrl = URL.createObjectURL(new Blob([Uint8Array.from(file.bytes).buffer], { type: file.mimeType }));
        const el = document.createElement(
          file.mimeType.startsWith('image/') ? 'img' : file.mimeType.startsWith('audio/') ? 'audio' : 'video',
        );
        if (el instanceof HTMLMediaElement) el.controls = true;
        else el.alt = 'Generated portrait';
        el.src = resultUrl;
        output.append(el);
        const link = document.createElement('a');
        link.href = resultUrl;
        link.download = 'stage-' + artifact.artifactId + '.' + file.mimeType.split('/')[1];
        link.textContent = 'Save file';
        output.append(link);
        if (file.mimeType.startsWith('image/')) {
          const use = document.createElement('button');
          use.type = 'button';
          use.textContent = 'Use on stage';
          use.onclick = () => {
            if (getScope() !== scope) return;
            try {
              usePortrait(
                artifact.artifactId,
                URL.createObjectURL(new Blob([Uint8Array.from(file.bytes).buffer], { type: file.mimeType })),
              );
            } catch (error) {
              status.textContent = error instanceof Error ? error.message : 'Could not use portrait on stage.';
            }
          };
          output.append(use);
        }
      }
      jobId = '';
      status.textContent = 'Completed';
    } catch (error) {
      if (!signal.aborted) status.textContent = error instanceof Error ? error.message : 'Production failed.';
    } finally {
      if (current === pending) {
        pending = null;
        controls();
      }
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    return run(new FormData(form));
  };
  check.onclick = () => run();
  forget.onclick = () => {
    jobId = '';
    status.textContent = 'Dismissed. The original job may still be running.';
    controls();
  };
  cancel.onclick = async () => {
    const scope = getScope();
    const id = jobId;
    if (!scope || !id) return;
    try {
      const { job } = await scope.client.ai.scenarioJobs.cancel(id, 'Canceled in Stage');
      if (scope !== getScope() || id !== jobId || pending) return;
      if (job.status === 'canceled') jobId = '';
      status.textContent = job.status;
      controls();
    } catch (e) {
      if (scope === getScope() && id === jobId) status.textContent = e instanceof Error ? e.message : 'Cancellation failed.';
    }
  };
  controls();
  return {
    updateModel,
    connected() {
      if (jobId) status.textContent = 'Check the original job to see its progress or result.';
      updateModel();
      controls();
    },
    pause() {
      pending?.abort();
      pending = null;
      for (const fields of drafts.values()) {
        for (const field of fields) {
          for (const input of field.querySelectorAll<HTMLInputElement>('input[type=file]')) input.value = '';
        }
      }
      clearResult();
      status.textContent = '';
      updateModel();
      controls();
    },
    reset() {
      clearResult();
      drafts.clear();
      form.reset();
      fields();
      jobId = '';
      output.textContent = 'Completed media appears here.';
      status.textContent = '';
      controls();
    },
    portrait() {
      if (pending || jobId) return;
      if (kind.value !== 'image') {
        kind.value = 'image';
        fields();
      }
      form.querySelector('textarea')?.focus();
    },
  };
}
