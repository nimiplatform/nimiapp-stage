import type {
  NimiAppRuntimeClient,
  NimiLocalAppScenarioJobSpec,
} from '@nimiplatform/sdk/app';

export const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const slots: Record<string, string> = {
  image: 'image',
  video: 'video',
  speech: 'voiceover',
  voice: 'clone',
  sfx: 'effects',
  portrait: 'portrait',
  edit: 'transform',
  upscale: 'upscale',
};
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
    '<label>Script<textarea name="prompt" rows="5" required></textarea></label><label>Voice ID<input name="voice" required></label><label>Voice source<select name="voiceSource"><option value="preset">Preset</option><option value="voice-asset">Your cloned voice</option></select></label><label>Emotion<input name="emotion"></label><label>Speed<input name="speed" type="number" step=".1" min=".5" max="2" value="1"></label><label>Volume<input name="volume" type="number" min="0" max="10"></label><label>Pitch<input name="pitch" type="number" min="-12" max="12"></label>',
  voice:
    '<label>Voice name<input name="name" required></label><label>Voice sample · at least 10 seconds<input name="sample" type="file" accept="audio/wav,audio/mpeg" required></label><label>Use this voice for<select name="voiceScope"><option value="clone">Offline voice-over</option><option value="livevoice">Hosted live dialogue</option></select></label><label>Preview text or live sample transcript<textarea name="voiceText" required></textarea></label>',
  sfx: '<label>Sound description<textarea name="prompt" rows="2"></textarea></label><label>Timed events, one per line (start, end, sound)<textarea name="cues" placeholder="0, 1, footsteps on wood"></textarea></label><label>Duration (seconds)<input name="duration" type="number" min="2" max="10" value="3"></label>',
};

export async function upload(client: NimiAppRuntimeClient, file: File, signal: AbortSignal) {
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
  form: HTMLFormElement,
  client: NimiAppRuntimeClient,
  signal: AbortSignal,
): Promise<NimiLocalAppScenarioJobSpec> {
  const data = new FormData(form);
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
  if (kind === 'speech')
    return {
      type: 'speech-synthesize',
      text: prompt,
      language: '',
      audioFormat: '',
      speed: Number(value('speed')),
      ...(value('volume') ? { volume: Number(value('volume')) } : {}),
      ...(value('pitch') ? { pitch: Number(value('pitch')) } : {}),
      emotion: value('emotion'),
      voiceRef: { type: value('voiceSource') === 'preset' ? 'preset' : 'voice-asset', id: value('voice') },
      timingMode: 'none',
      voiceRenderHints: null,
    };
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
      aspectRatio: '1:1',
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
  let busy = false,
    jobId = '',
    resultUrl = '',
    run = 0;
  function controls() {
    submit.disabled = !getScope() || busy;
    cancel.disabled = !jobId;
    kind.disabled = busy;
  }
  // Only the active controls belong to the form and participate in validation or uploads.
  const drafts = new Map<string, Element[]>();
  const container = byId('job-fields');
  function fields() {
    const draft = drafts.get(kind.value);
    if (draft) {
      container.replaceChildren(...draft);
      return;
    }
    container.innerHTML = inputs[kind.value]!;
    drafts.set(kind.value, Array.from(container.children));
  }
  kind.onchange = fields;
  fields();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const scope = getScope();
    if (!scope || busy) return;
    const current = ++run,
      selected = kind.value;
    const { client, signal } = scope;
    busy = true;
    controls();
    status.textContent = 'Preparing…';
    try {
      const slotId = selected === 'voice' ? String(new FormData(form).get('voiceScope')) : slots[selected];
      const spec = await jobSpec(selected, form, client, signal);
      signal.throwIfAborted();
      const submitted = await client.ai.scenarioJobs.submit(spec, {
        clientSubmissionId: crypto.randomUUID(),
        selection: { slotId },
      });
      signal.throwIfAborted();
      jobId = submitted.job.jobId;
      controls();
      let observed = await client.ai.scenarioJobs.get(jobId);
      while (['submitted', 'queued', 'running'].includes(observed.job.status)) {
        status.textContent = observed.job.status + ' · ' + observed.job.progressPercent + '%';
        await new Promise((resolve) => setTimeout(resolve, 1000));
        signal.throwIfAborted();
        observed = await client.ai.scenarioJobs.get(jobId);
      }
      signal.throwIfAborted();
      if (observed.job.status !== 'completed')
        throw new Error(observed.job.reasonDetail || observed.job.reasonCode || observed.job.status);
      const artifact = observed.job.artifacts[0];
      if (!artifact && !observed.asset?.voiceAssetId) throw new Error('The job ended without a file or voice ID.');
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultUrl = '';
      output.replaceChildren();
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
          use.onclick = () =>
            usePortrait(
              artifact.artifactId,
              URL.createObjectURL(new Blob([Uint8Array.from(file.bytes).buffer], { type: file.mimeType })),
            );
          output.append(use);
        }
      }
      status.textContent = 'Completed';
    } catch (error) {
      if (!signal.aborted) status.textContent = error instanceof Error ? error.message : 'Production failed.';
    } finally {
      if (current === run) {
        busy = false;
        jobId = '';
        controls();
      }
    }
  };
  cancel.onclick = async () => {
    const scope = getScope();
    if (!scope || !jobId) return;
    try {
      await scope.client.ai.scenarioJobs.cancel(jobId, 'Canceled in Stage');
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : 'Cancellation failed.';
    }
  };
  controls();
  return {
    reset() {
      run++;
      drafts.clear();
      form.reset();
      fields();
      busy = false;
      jobId = '';
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultUrl = '';
      output.textContent = 'Completed media appears here.';
      status.textContent = '';
      controls();
    },
    portrait() {
      if (busy) return;
      if (kind.value !== 'image') {
        kind.value = 'image';
        fields();
      }
      form.querySelector('textarea')?.focus();
    },
  };
}
