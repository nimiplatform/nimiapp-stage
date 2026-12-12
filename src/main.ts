import { bindStageSession } from './session';
import { getNimiShell, waitForNimiShell, type NimiAppScope } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { MicrophoneTake } from './audio';
import { PartnerPerformance } from './partner';
import { CloudPerformance, type SceneKind } from './cloud-performance';
import { byId, production, upload } from './production';
import { performanceRequirement } from './performance-setup';
import './stage.css';

async function main() {
  const shell = await waitForNimiShell();
  let activeScope: NimiAppScope | null = null;
  let pendingMessage = '';
  const model = byId<HTMLButtonElement>('live-model');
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
    characterDirection = byId<HTMLTextAreaElement>('direction'),
    cameraDirection = byId<HTMLTextAreaElement>('camera-direction');
  const direction = () => mode.value === 'camera-transform' ? cameraDirection.value : characterDirection.value;
  const requirement = () => performanceRequirement(mode.value, Boolean(portraitId), Boolean(select.value), direction());
  let partnerStatus = 'Loading partners…';
  function showSetup() {
    if (live || opening || ending || !activeScope) return;
    if (mode.value === 'partner' && !select.value) {
      liveStatus.textContent = partnerStatus;
      return;
    }
    liveStatus.textContent = requirement() ?? (mode.value === 'camera-transform'
      ? 'Go live, then enable your camera.'
      : 'Ready to go live.');
  }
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
    const connected = Boolean(activeScope),
      changing = Boolean(opening || ending);
    const partnerMode = mode.value === 'partner',
      camera = mode.value === 'camera-transform';
    model.disabled = !connected || changing || Boolean(live);
    start.disabled = !connected || Boolean(requirement()) || changing || Boolean(live);
    byId('direction-field').hidden = mode.value !== 'hosted-conversation';
    byId('camera-direction-field').hidden = !camera;
    byId('portrait-field').hidden = camera;
    byId('create-portrait').hidden = camera;
    byId('dialogue-heading').hidden = camera;
    dialogue.hidden = camera;
    preview.hidden = camera || !portraitId;
    const stageHint = byId('no-portrait');
    stageHint.hidden = Boolean(live) || (!camera && Boolean(portraitId));
    stageHint.textContent = camera ? 'Your camera stays off until you enable it.' : 'Choose a portrait to take the stage.';
    characterDirection.disabled = cameraDirection.disabled = changing || Boolean(live);
    byId<HTMLInputElement>('cloud-voice').disabled = changing || Boolean(live);
    byId<HTMLSelectElement>('edit-op').disabled = changing || Boolean(live);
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
    if (speaker === 'You') pendingMessage = '';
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
    if (mode.value === 'camera-transform') mode.value = 'partner';
    controls();
    showSetup();
    tab('live');
  }
  const studio = production(() => activeScope, selectPortrait);
  model.onclick = () => {
    if (!activeScope) return;
    const slotId = mode.value === 'partner' ? 'portrait' : mode.value === 'camera-transform' ? 'transform' : 'dialogue';
    getNimiShell()?.openCenter({ section: 'models', slotId });
  };
  byId('live-tab').onclick = () => tab('live');
  byId('studio-tab').onclick = () => tab('studio');
  byId('create-portrait').onclick = () => {
    tab('studio');
    studio.portrait();
  };
  portrait.onchange = async () => {
    const file = portrait.files?.[0],
      scope = activeScope,
      pending = ++pendingPortrait;
    if (!file || !scope) return;
    try {
      const asset = await upload(scope.client, file, scope.signal);
      if (scope.signal.aborted || pending !== pendingPortrait) return;
      selectPortrait(asset.artifactId, URL.createObjectURL(file));
    } catch (error) {
      if (scope === activeScope) report(error);
    }
  };
  start.onclick = async () => {
    const scope = activeScope,
      partner = references.find((p) => p.agentHandle === select.value);
    if (!scope || (mode.value === 'partner' && !partner) || live || opening) return;
    const attempt = new AbortController();
    opening = attempt;
    controls();
    liveStatus.textContent = 'Preparing the performance…';
    try {
      const signal = AbortSignal.any([attempt.signal, scope.signal]);
      const opened =
        mode.value === 'partner'
          ? await PartnerPerformance.open(scope.client, partner!.agentHandle, portraitId, video, signal, log, () => {
              liveStatus.textContent = 'Presenting partner audio…';
            })
          : await CloudPerformance.open(
              scope.client,
              mode.value as 'hosted-conversation' | 'camera-transform',
              portraitId,
              direction().trim(),
              byId<HTMLSelectElement>('edit-op').value as
                'style_transfer' | 'virtual_tryon' | 'subject_replacement' | 'background_replacement',
              video,
              signal,
              byId<HTMLInputElement>('cloud-voice').value.trim(),
            );
      if (signal.aborted || opening !== attempt) {
        await opened.releaseMedia();
        return;
      }
      live = opened;
      dialogue.replaceChildren();
      video.dataset.live = 'true';
      liveStatus.textContent =
        mode.value === 'partner'
          ? 'Live · ready for your message'
          : mode.value === 'camera-transform'
            ? 'Live · enable your camera to start editing.'
            : 'Live · type a message or enable your microphone.';
    } catch (error) {
      if (scope === activeScope && opening === attempt) report(error);
    } finally {
      if (opening === attempt) opening = null;
      controls();
    }
  };
  function stopRecording() {
    const take = recording;
    recording = null;
    if (take) void take.stop().catch(() => {});
  }
  async function close() {
    opening?.abort();
    stopRecording();
    const current = live;
    if (!current || ending) {
      controls();
      return;
    }
    ending = true;
    controls();
    liveStatus.textContent = 'Ending the session…';
    try {
      const receipt = await current.close();
      if (live !== current) return;
      if (!receipt.ended) throw new Error('The provider has not confirmed that the session ended.');
      liveStatus.textContent = 'Ended';
      live = null;
    } catch (error) {
      if (live === current) report(error);
    } finally {
      if (ending && (!live || live === current)) {
        ending = false;
        turnBusy = false;
        publishing = false;
        delete video.dataset.live;
        controls();
      }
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
      if (live === current) report(error);
    }
    controls();
  };
  select.onchange = mode.onchange = characterDirection.oninput = cameraDirection.oninput = () => {
    controls();
    showSetup();
  };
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
        const scope = activeScope;
        await close();
        if (scope === activeScope) report(error);
      }
    }
  };
  scene.onclick = async () => {
    const current = live,
      scope = activeScope,
      file = byId<HTMLInputElement>('scene-image').files?.[0];
    if (!current || !scope || !file) {
      liveStatus.textContent = 'Choose a scene reference image.';
      return;
    }
    scene.disabled = true;
    liveStatus.textContent = 'Applying the scene reference…';
    try {
      const result = await upload(scope.client, file, scope.signal);
      if (current !== live) return;
      await current.changeScene(
        byId<HTMLSelectElement>('scene-kind').value as SceneKind,
        result.artifactId,
        byId<HTMLInputElement>('scene-note').value,
      );
      if (current === live) liveStatus.textContent = 'Scene change confirmed';
    } catch (error) {
      if (current === live) report(error);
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
    pendingMessage = text;
    message.value = '';
    turnBusy = true;
    controls();
    try {
      await current.send(text);
      if (current === live && current instanceof CloudPerformance) log('You', text);
    } catch (error) {
      if (current === live) {
        if (!message.value) message.value = text;
        report(error);
      }
    } finally {
      if (current === live) {
        pendingMessage = '';
        turnBusy = false;
        controls();
      }
    }
  };
  async function reviewRecordedQuestion(current: PartnerPerformance, audio: Blob) {
    if (live !== current) return;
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
      if (live === current) startingMic = false;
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
        if (live === current) startingMic = false;
        controls();
      }
      return;
    }
    startingMic = true;
    controls();
    // Request the device synchronously within the click's transient activation.
    const capture = MicrophoneTake.start().then(take => {
      if (current !== live || ending) {
        void take.stop().catch(() => {});
        return null;
      }
      recording = take;
      return take;
    });
    const [mic, barge] = await Promise.allSettled([capture, current.interrupt()]);
    if (mic.status === 'fulfilled' && mic.value && barge.status === 'fulfilled' && live === current && !ending) {
      turnBusy = false;
      liveStatus.textContent = 'Recording your question…';
    } else {
      if (live === current) {
        stopRecording();
        if (mic.status === 'rejected') report(mic.reason);
        else if (barge.status === 'rejected') report(barge.reason);
      }
    }
    if (live === current) startingMic = false;
    controls();
  };
  let casting = '';
  function pause() {
    activeScope = null;
    pendingPortrait++;
    opening?.abort();
    opening = null;
    const current = live;
    live = null;
    if (current && !ending) void current.releaseMedia().catch(() => {});
    stopRecording();
    publishing = ending = startingMic = turnBusy = false;
    delete video.dataset.live;
    video.pause();
    video.srcObject = null;
    if (pendingMessage && !message.value) message.value = pendingMessage;
    pendingMessage = '';
    if (select.value) casting = select.value;
    references = [];
    select.replaceChildren();
    portraitId = '';
    preview.removeAttribute('src');
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    for (const input of byId('live-panel').querySelectorAll<HTMLInputElement>('input[type=file]')) input.value = '';
    liveStatus.textContent = '';
    studio.pause();
    controls();
  }
  function reset() {
    casting = '';
    for (const field of byId('live-panel').querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
      field.value = field.defaultValue;
    }
    for (const field of byId('live-panel').querySelectorAll('select')) field.selectedIndex = 0;
    dialogue.replaceChildren();
    studio.reset();
    tab('live');
    controls();
  }
  async function connect(scope: NimiAppScope) {
    activeScope = scope;
    partnerStatus = 'Loading partners…';
    studio.connected();
    controls();
    showSetup();
    try {
      const partners = await scope.client.agents.listReferences();
      if (activeScope !== scope) return;
      references = partners;
      for (const p of partners) select.add(new Option(p.displayName, p.agentHandle));
      if (casting && partners.some(p => p.agentHandle === casting)) select.value = casting;
      casting = '';
      partnerStatus = 'Add a partner in Nimi Home or switch to hosted conversation.';
      controls();
      showSetup();
    } catch {
      if (activeScope !== scope) return;
      partnerStatus = 'Could not load partners. Check your connection or switch modes.';
      showSetup();
    }
  }
  window.addEventListener('pagehide', () => {
    void close();
  });
  shell.addEventListener('nimi:slot-change', () => studio.updateModel());
  controls();
  bindStageSession(shell, { connect, pause, reset });
}
void main().catch((error) => {
  byId('live-status').textContent = error instanceof Error ? error.message : 'Could not connect Stage.';
});
