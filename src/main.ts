import { waitForNimiShell } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { MicrophoneTake } from './audio';
import { PartnerPerformance } from './partner';
import { CloudPerformance, type SceneKind } from './cloud-performance';
import { byId, production, upload } from './production';
import './stage.css';

async function main() {
  const shell = await waitForNimiShell();
  const liveStatus = byId('live-status'),
    dialogue = byId('dialogue');
  const select = byId<HTMLSelectElement>('partner'),
    portrait = byId<HTMLInputElement>('portrait');
  const preview = byId<HTMLImageElement>('portrait-preview'),
    video = byId<HTMLVideoElement>('performance');
  const start = byId<HTMLButtonElement>('start'),
    end = byId<HTMLButtonElement>('hangup');
  const send = byId<HTMLButtonElement>('send'),
    record = byId<HTMLButtonElement>('record');
  const interrupt = byId<HTMLButtonElement>('interrupt'),
    message = byId<HTMLTextAreaElement>('message');
  const questionAudio = byId<HTMLInputElement>('question-audio');
  const transcribeRecording = byId<HTMLButtonElement>('transcribe-question');
  let references: Awaited<ReturnType<NimiAppRuntimeClient['agents']['listReferences']>> = [];
  const mode = byId<HTMLSelectElement>('live-mode'),
    direction = byId<HTMLTextAreaElement>('direction');
  const device = byId<HTMLButtonElement>('publish-device'),
    scene = byId<HTMLButtonElement>('apply-scene');
  let live: PartnerPerformance | CloudPerformance | null = null,
    opening: AbortController | null = null;
  let publishing = false;
  let portraitId = '',
    previewUrl = '',
    pendingPortrait = 0;
  let recording: MicrophoneTake | null = null,
    startingMic = false,
    ending = false,
    turnBusy = false;

  function tab(which: 'live' | 'studio') {
    for (const name of ['live', 'studio']) {
      byId(name + '-panel').hidden = which !== name;
      if (name === which) byId(name + '-tab').setAttribute('aria-current', 'page');
      else byId(name + '-tab').removeAttribute('aria-current');
    }
  }
  function controls() {
    const connected = Boolean(shell.scope),
      changing = Boolean(opening || ending);
    const partnerMode = mode.value === 'partner',
      camera = mode.value === 'camera-transform';
    start.disabled =
      !connected ||
      (!portraitId && !camera) ||
      (partnerMode && !select.value) ||
      (!partnerMode && !direction.value.trim()) ||
      changing ||
      Boolean(live);
    byId('direction-field').hidden = partnerMode;
    byId('recorded-input').hidden = !partnerMode;
    transcribeRecording.disabled =
      !(live instanceof PartnerPerformance) || changing || startingMic || Boolean(recording) || !questionAudio.files?.length;
    byId('edit-field').hidden = !camera;
    byId('cloud-voice-field').hidden = mode.value !== 'hosted-conversation';
    mode.disabled = changing || Boolean(live);
    select.parentElement!.hidden = !partnerMode;
    device.hidden = !live || partnerMode;
    device.disabled = publishing || ending;
    device.textContent = camera ? 'Enable camera' : 'Enable microphone';
    scene.disabled = !live || changing;
    record.hidden = !partnerMode;
    interrupt.hidden = camera;
    byId('composer').hidden = camera;
    select.disabled = portrait.disabled = changing || Boolean(live);
    end.disabled = ending || (!opening && !live);
    send.disabled = !live || changing || turnBusy || Boolean(recording);
    record.disabled = !live || changing || startingMic;
    interrupt.disabled = !live || changing;
    record.textContent = recording ? 'Finish & transcribe' : 'Speak';
  }
  function log(speaker: 'You' | 'Partner', text: string) {
    const li = document.createElement('li'),
      name = document.createElement('strong');
    name.textContent = speaker;
    li.append(name, document.createTextNode(text));
    dialogue.append(li);
    li.scrollIntoView({ block: 'nearest' });
  }
  function report(error: unknown) {
    liveStatus.textContent = error instanceof Error ? error.message : 'Operation failed.';
  }
  function selectPortrait(id: string, url: string) {
    if (live || opening) {
      URL.revokeObjectURL(url);
      throw new Error('End the current performance before changing the portrait.');
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = url;
    portraitId = id;
    preview.src = url;
    preview.hidden = false;
    byId('no-portrait').hidden = true;
    controls();
    tab('live');
  }
  const studio = production(() => shell.scope, selectPortrait);
  byId('live-tab').onclick = () => tab('live');
  byId('studio-tab').onclick = () => tab('studio');
  byId('create-portrait').onclick = () => {
    tab('studio');
    studio.portrait();
  };
  portrait.onchange = async () => {
    const file = portrait.files?.[0],
      scope = shell.scope,
      pending = ++pendingPortrait;
    if (!file || !scope) return;
    try {
      const asset = await upload(scope.client, file);
      if (scope.signal.aborted || pending !== pendingPortrait) return;
      selectPortrait(asset.artifactId, URL.createObjectURL(file));
    } catch (error) {
      if (!scope.signal.aborted) report(error);
    }
  };
  start.onclick = async () => {
    const scope = shell.scope,
      partner = references.find((p) => p.agentHandle === select.value);
    if (!scope || (mode.value === 'partner' && !partner) || live || opening) return;
    const attempt = new AbortController();
    opening = attempt;
    controls();
    liveStatus.textContent = 'Preparing the performance…';
    try {
      const signal = AbortSignal.any([attempt.signal, scope.signal]);
      live =
        mode.value === 'partner'
          ? await PartnerPerformance.open(scope.client, partner!.agentHandle, portraitId, video, signal, log, () => {
              liveStatus.textContent = 'Presenting partner audio…';
            })
          : await CloudPerformance.open(
              scope.client,
              mode.value as 'hosted-conversation' | 'camera-transform',
              portraitId,
              direction.value.trim(),
              byId<HTMLSelectElement>('edit-op').value as
                'style_transfer' | 'virtual_tryon' | 'subject_replacement' | 'background_replacement',
              video,
              signal,
              byId<HTMLInputElement>('cloud-voice').value.trim(),
            );
      dialogue.replaceChildren();
      video.dataset.live = 'true';
      liveStatus.textContent =
        mode.value === 'partner'
          ? 'Live · ready for your message'
          : 'Connected · enable capture to publish your device';
    } catch (error) {
      if (!scope.signal.aborted) report(error);
    } finally {
      if (opening === attempt) opening = null;
      controls();
    }
  };
  async function close() {
    opening?.abort();
    const take = recording;
    recording = null;
    if (take) void take.stop().catch(report);
    const current = live;
    if (!current || ending) {
      controls();
      return;
    }
    ending = true;
    controls();
    liveStatus.textContent = 'Ending the session…';
    try {
      const bill = await current.close();
      if (!bill.ended) throw new Error('The provider has not confirmed that the session ended.');
      if (live === current) live = null;
      liveStatus.textContent = [
        'Ended',
        bill.billedSeconds !== undefined ? bill.billedSeconds + ' billed seconds' : '',
        bill.creditsCost !== undefined ? bill.creditsCost + ' credits' : '',
      ]
        .filter(Boolean)
        .join(' · ');
    } catch (error) {
      report(error);
    } finally {
      ending = false;
      turnBusy = false;
      publishing = false;
      delete video.dataset.live;
      controls();
    }
  }
  end.onclick = () => void close();
  interrupt.onclick = async () => {
    const current = live;
    if (!current) return;
    try {
      const interrupted = current.interrupt();
      liveStatus.textContent = 'Playback paused locally. Interrupting the turn…';
      await interrupted;
      if (live !== current || ending) return;
      turnBusy = false;
      liveStatus.textContent = 'Playback paused. Ready for the next turn.';
    } catch (error) {
      report(error);
    }
    controls();
  };
  select.onchange = controls;
  mode.onchange = () => {
    direction.value =
      mode.value === 'camera-transform'
        ? 'Replace the background with a small theatre stage.'
        : 'Speak naturally and keep answers short.';
    controls();
  };
  direction.oninput = controls;
  device.onclick = async () => {
    if (!(live instanceof CloudPerformance) || publishing) return;
    const current = live;
    publishing = true;
    controls();
    try {
      await current.enableCapture(() => {
        if (live === current) void close();
      });
      if (live === current) liveStatus.textContent = 'Device is live';
    } catch (error) {
      if (live === current) {
        await close();
        report(error);
      }
    }
  };
  scene.onclick = async () => {
    const current = live,
      scope = shell.scope,
      file = byId<HTMLInputElement>('scene-image').files?.[0];
    if (!current || !scope || !file) {
      liveStatus.textContent = 'Choose a scene reference image.';
      return;
    }
    scene.disabled = true;
    liveStatus.textContent = 'Applying the scene reference…';
    try {
      const result = await upload(scope.client, file);
      if (current !== live) return;
      await current.changeScene(
        byId<HTMLSelectElement>('scene-kind').value as SceneKind,
        result.artifactId,
        byId<HTMLInputElement>('scene-note').value,
      );
      liveStatus.textContent = 'Scene change confirmed';
    } catch (error) {
      report(error);
    } finally {
      controls();
    }
  };
  const composer = byId<HTMLFormElement>('composer');
  composer.onkeydown = (event) => {
    if (event.isComposing || event.repeat) return;
    if (event.key === 'Escape' && !interrupt.disabled) {
      event.preventDefault();
      interrupt.click();
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !send.disabled) {
      event.preventDefault();
      composer.requestSubmit(send);
    }
  };
  composer.onsubmit = async (event) => {
    event.preventDefault();
    const text = message.value.trim(),
      current = live;
    if (!text || !current || turnBusy) return;
    message.value = '';
    turnBusy = true;
    controls();
    try {
      await current.send(text);
      if (current instanceof CloudPerformance) log('You', text);
    } catch (error) {
      if (current === live) report(error);
    } finally {
      if (current === live) {
        turnBusy = false;
        controls();
      }
    }
  };
  async function reviewRecordedQuestion(current: PartnerPerformance, audio: Blob) {
    const text = await current.transcribe(audio);
    if (live !== current) return;
    message.value = text;
    message.focus();
    liveStatus.textContent = 'Review your transcript, then send.';
  }
  questionAudio.onchange = controls;
  transcribeRecording.onclick = async () => {
    const current = live;
    const file = questionAudio.files?.[0];
    if (!(current instanceof PartnerPerformance) || !file || transcribeRecording.disabled) return;
    startingMic = true;
    controls();
    try {
      await current.interrupt();
      await reviewRecordedQuestion(current, file);
    } catch (error) {
      if (live === current) report(error);
    } finally {
      startingMic = false;
      controls();
    }
  };
  record.onclick = async () => {
    const current = live;
    if (!(current instanceof PartnerPerformance) || startingMic) return;
    if (recording) {
      const take = recording;
      recording = null;
      startingMic = true;
      controls();
      try {
        await reviewRecordedQuestion(current, await take.stop());
      } catch (error) {
        if (live === current) report(error);
      } finally {
        startingMic = false;
        controls();
      }
      return;
    }
    startingMic = true;
    controls();
    // Request the device synchronously within the click's transient activation.
    const capture = MicrophoneTake.start();
    const [mic, barge] = await Promise.allSettled([capture, current.interrupt()]);
    if (mic.status === 'fulfilled' && barge.status === 'fulfilled' && live === current && !ending) {
      recording = mic.value;
      turnBusy = false;
      liveStatus.textContent = 'Recording your question…';
    } else {
      if (mic.status === 'fulfilled') void mic.value.stop().catch(report);
      if (live === current) {
        if (mic.status === 'rejected') report(mic.reason);
        else if (barge.status === 'rejected') report(barge.reason);
      }
    }
    startingMic = false;
    controls();
  };
  async function bind() {
    const scope = shell.scope;
    references = [];
    select.replaceChildren();
    studio.reset();
    controls();
    if (!scope) {
      liveStatus.textContent = 'Connect to your Nimi Runtime to begin.';
      return;
    }
    const cancel = () => {
      pendingPortrait++;
      void close();
      portraitId = '';
      portrait.value = '';
      preview.hidden = true;
      preview.removeAttribute('src');
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = '';
      byId('no-portrait').hidden = false;
      dialogue.replaceChildren();
      controls();
    };
    scope.signal.addEventListener('abort', cancel, { once: true });
    try {
      const partners = await scope.client.agents.listReferences();
      if (scope.signal.aborted) return;
      references = partners;
      for (const p of partners) select.add(new Option(p.displayName, p.agentHandle));
      liveStatus.textContent = partners.length
        ? 'Choose a portrait and go live.'
        : 'Add a partner in Nimi Home to begin.';
      controls();
    } catch (error) {
      if (!scope.signal.aborted) report(error);
    }
  }
  window.addEventListener('pagehide', () => {
    void close();
  });
  shell.addEventListener('nimi:scope-change', () => void bind());
  await bind();
}
void main().catch((error) => {
  byId('live-status').textContent = error instanceof Error ? error.message : 'Could not connect Stage.';
});
