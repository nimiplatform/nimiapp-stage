import { bindStageSession } from './session';
import { waitForNimiShell, type NimiAppScope, type NimiRequireRuntimeAction } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { MicrophoneTake } from './audio';
import { PartnerPerformance } from './partner';
import { CloudPerformance, type SceneKind } from './cloud-performance';
import { closureSummary, terminalNotice, type SessionEnd } from './presentation';
import { byId, production, upload } from './production';
import { performanceRequirement } from './performance-setup';
import './stage.css';

async function main() {
  const shell = await waitForNimiShell();
  let activeScope: NimiAppScope | null = null;
  let submission: { draft: string; interrupting: boolean } | null = null;
  const model = byId<HTMLButtonElement>('live-model');
  const liveStatus = byId('live-status'),
    dialogue = byId('dialogue');
  const select = byId<HTMLSelectElement>('partner'),
    portrait = byId<HTMLInputElement>('portrait');
  const preview = byId<HTMLImageElement>('portrait-preview'),
    video = byId<HTMLVideoElement>('performance');
  const start = byId<HTMLButtonElement>('start'),
    end = byId<HTMLButtonElement>('hangup'),
    resume = byId<HTMLButtonElement>('resume-playback');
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
  const hasPortrait = () => Boolean(portraitId || localPortraitFile);
  const liveSlotId = () => mode.value === 'partner' ? 'portrait' : mode.value === 'camera-transform' ? 'transform' : 'dialogue';
  const requirement = () => performanceRequirement(mode.value, hasPortrait(), Boolean(select.value), direction());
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
    ending: PartnerPerformance | CloudPerformance | null = null,
    opening: AbortController | null = null;
  let capture: 'off' | 'starting' | 'live' = 'off';
  let portraitId = '',
    previewUrl = '',
    localPortraitFile: File | null = null,
    pendingPortrait = 0;
  let recording: MicrophoneTake | null = null,
    startingMic = false;

  function tab(which: 'live' | 'studio') {
    for (const name of ['live', 'studio']) {
      byId(name + '-panel').hidden = which !== name;
      if (name === which) byId(name + '-tab').setAttribute('aria-current', 'page');
      else byId(name + '-tab').removeAttribute('aria-current');
    }
  }
  function controls() {
    const connected = Boolean(activeScope),
      changing = Boolean(opening || ending || submission?.interrupting);
    const partnerMode = mode.value === 'partner',
      camera = mode.value === 'camera-transform';
    const portraitSelected = hasPortrait();
    model.disabled = changing || Boolean(live);
    start.disabled = changing || Boolean(live) || (connected && Boolean(requirement()));
    byId('direction-field').hidden = mode.value !== 'hosted-conversation';
    byId('camera-direction-field').hidden = !camera;
    byId('portrait-field').hidden = camera;
    byId('create-portrait').hidden = camera;
    byId('dialogue-heading').hidden = camera;
    dialogue.hidden = camera;
    preview.hidden = camera || !portraitSelected;
    const stageHint = byId('no-portrait');
    stageHint.hidden = Boolean(live) || (!camera && portraitSelected);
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
    const playback = live instanceof CloudPerformance ? live.playbackState : undefined;
    resume.hidden = resume.disabled = changing || playback !== 'paused';
    byId('microphone-status').hidden = camera || capture !== 'live';
    device.hidden = !live || partnerMode || (!camera && capture === 'live');
    device.disabled = !live || capture !== 'off' || changing || playback === 'unconfirmed';
    device.textContent = camera ? 'Enable camera' : capture === 'starting' ? 'Starting microphone…' : 'Enable microphone';
    scene.disabled = !live || changing;
    record.hidden = !partnerMode;
    interrupt.hidden = camera;
    byId('composer').hidden = camera;
    select.disabled = !connected || changing || Boolean(live);
    portrait.disabled = changing || Boolean(live);
    end.disabled = Boolean(ending) || (!opening && !live);
    send.disabled = !live || changing || startingMic || Boolean(submission || recording);
    record.disabled = !live || changing || startingMic;
    interrupt.disabled = !live || changing;
    record.textContent = recording ? 'Finish & transcribe' : 'Speak';
  }
  function log(speaker: string, text: string) {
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
  function gateAction(feature: string, action: NimiRequireRuntimeAction, slotId?: string): NimiAppScope | null {
    const scope = activeScope;
    const gate = shell.requireRuntime({ feature, action, ...(slotId ? { slotId } : {}) });
    if (!scope) return null;
    if (gate.ok) return gate.scope;
    if (gate.prompted || gate.reason === 'revoked' || gate.reason === 'signed-out' || gate.reason === 'disconnected') {
      return null;
    }
    return scope.signal.aborted ? null : scope;
  }
  function clearPortraitPreview() {
    localPortraitFile = null;
    portraitId = '';
    preview.removeAttribute('src');
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
  }
  function selectPortrait(id: string, url: string) {
    if (live || opening || ending) {
      URL.revokeObjectURL(url);
      throw new Error('End the current performance before changing the portrait.');
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    localPortraitFile = null;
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
    const slotId = liveSlotId();
    if (!activeScope) {
      shell.requireRuntime({ feature: 'Model selection', action: 'models', slotId });
      return;
    }
    shell.openCenter({ section: 'models', slotId });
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
    if (!file) return;
    if (live || opening || ending) {
      portrait.value = '';
      report(new Error('End the current performance before changing the portrait.'));
      return;
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      portrait.value = '';
      report(new Error('This file format cannot be imported.'));
      return;
    }
    if (!scope) {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(file);
      portraitId = '';
      localPortraitFile = file;
      preview.src = previewUrl;
      if (mode.value === 'camera-transform') mode.value = 'partner';
      liveStatus.textContent = '';
      controls();
      return;
    }
    try {
      const asset = await upload(scope.client, file, scope.signal);
      if (scope.signal.aborted || pending !== pendingPortrait || scope !== activeScope) return;
      selectPortrait(asset.artifactId, URL.createObjectURL(file));
    } catch (error) {
      if (scope === activeScope) report(error);
    }
  };
  start.onclick = async () => {
    if (live || opening || ending) return;
    const slotId = liveSlotId();
    const feature =
      mode.value === 'partner'
        ? 'Partner performance'
        : mode.value === 'camera-transform'
          ? 'Live camera edit'
          : 'Hosted conversation';
    const scope = gateAction(feature, mode.value === 'partner' ? 'partners' : 'ai', slotId);
    if (!scope) return;
    const partner = references.find((p) => p.agentHandle === select.value);
    if ((mode.value === 'partner' && !partner) || requirement()) {
      showSetup();
      return;
    }
    const attempt = new AbortController();
    opening = attempt;
    controls();
    liveStatus.textContent = 'Preparing the performance…';
    try {
      const signal = AbortSignal.any([attempt.signal, scope.signal]);
      if (mode.value !== 'camera-transform' && !portraitId && localPortraitFile) {
        const uploaded = await upload(scope.client, localPortraitFile, signal);
        if (signal.aborted || opening !== attempt) return;
        portraitId = uploaded.artifactId;
        localPortraitFile = null;
      }
      const partnerName = partner?.displayName?.trim() || 'Partner';
      const preparation = {
        signal,
        onEnding() {
          if (opening === attempt) liveStatus.textContent = 'Ending the session…';
        },
      };
      let opened: PartnerPerformance | CloudPerformance;
      const onPartnerMessage = (text: string) => {
        if (live !== opened) return;
        log(partnerName, text);
      };
      const onPartnerAudio = () => {
        if (live !== opened) return;
        liveStatus.textContent = `Presenting ${partnerName} audio…`;
      };
      opened =
        mode.value === 'partner'
          ? await PartnerPerformance.open(scope.client, partner!.agentHandle, portraitId, video, preparation, onPartnerMessage, onPartnerAudio)
          : await CloudPerformance.open(
              scope.client,
              mode.value as 'hosted-conversation' | 'camera-transform',
              portraitId,
              direction().trim(),
              byId<HTMLSelectElement>('edit-op').value as
                'style_transfer' | 'virtual_tryon' | 'subject_replacement' | 'background_replacement',
              video,
              preparation,
              byId<HTMLInputElement>('cloud-voice').value.trim(),
            );
      if (signal.aborted || opening !== attempt) {
        if (scope !== activeScope || scope.signal.aborted) await opened.releaseMedia();
        else {
          preparation.onEnding();
          const result = await opened.close();
          if (opening === attempt) liveStatus.textContent = closureSummary(result);
        }
        return;
      }
      live = opened;
      void opened.terminal.then(reason => {
        if (live === opened) void close(reason);
      });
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
  function detachPerformance() {
    live = null;
    stopRecording();
    capture = 'off';
    startingMic = false;
    delete video.dataset.live;
    if (submission?.draft && !message.value) message.value = submission.draft;
    submission = null;
  }
  async function close(reason?: SessionEnd | 'capture-failed' | 'device-lost') {
    opening?.abort();
    const current = live;
    if (!current) return;
    // Retire the room before awaiting the provider. Device and terminal callbacks may race the receipt.
    ending = current;
    detachPerformance();
    controls();
    const notice = reason === 'capture-failed' ? 'Could not start the device. '
      : reason === 'device-lost' ? 'The device disconnected. ' : terminalNotice(reason);
    liveStatus.textContent = notice + 'Ending the session…';
    const closure = await current.close();
    if (ending !== current) return;
    ending = null;
    liveStatus.textContent = notice + closureSummary(closure);
    controls();
  }
  end.onclick = () => void close();
  resume.onclick = () => {
    if (!(live instanceof CloudPerformance) || resume.disabled) return;
    live.resumePlayback();
    liveStatus.textContent = 'Playback resumed.';
    controls();
  };
  async function interruptTurn(current: PartnerPerformance | CloudPerformance) {
    // The interrupt owns this turn until its receipt arrives, even when the send settles first.
    const request = submission ??= { draft: '', interrupting: false };
    request.interrupting = true;
    controls();
    try {
      await current.interrupt();
    } catch (error) {
      if (submission === request && !message.value) message.value = request.draft;
      throw error;
    } finally {
      if (submission === request) {
        submission = null;
        controls();
      }
    }
  }
  interrupt.onclick = async () => {
    const current = live;
    if (!current || interrupt.disabled) return;
    try {
      const interrupted = interruptTurn(current);
      liveStatus.textContent = 'Playback paused locally. Interrupting the turn…';
      await interrupted;
      if (live !== current || ending) return;
      liveStatus.textContent = current instanceof CloudPerformance
        ? 'Playback paused. Resume playback or send a message.'
        : 'Playback paused. Ready for the next turn.';
    } catch (error) {
      if (live !== current) return;
      report(error);
      if (current instanceof CloudPerformance) liveStatus.textContent += ' Select Interrupt again or send a message to continue.';
    }
  };
  select.onchange = mode.onchange = characterDirection.oninput = cameraDirection.oninput = () => {
    controls();
    showSetup();
  };
  device.onclick = async () => {
    if (!(live instanceof CloudPerformance) || device.disabled) return;
    const current = live;
    capture = 'starting';
    controls();
    try {
      await current.enableCapture(() => {
        if (live === current) void close('device-lost');
      });
      if (live !== current) return;
      capture = 'live';
      if (current.playbackState === 'playing') liveStatus.textContent = 'Device is live';
      controls();
    } catch {
      if (live === current) await close('capture-failed');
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
      if (current !== live || submission?.interrupting) return;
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
    if (!text || !current || send.disabled) return;
    const request = { draft: text, interrupting: false };
    submission = request;
    message.value = '';
    controls();
    try {
      const resumed = await current.send(text, () => {
        if (submission !== request) return;
        request.draft = '';
        log('You', text);
      });
      if (resumed && submission === request && !request.interrupting) liveStatus.textContent = 'Playback resumed.';
    } catch (error) {
      if (submission === request) {
        if (!message.value) message.value = request.draft;
        if (!request.interrupting) report(error);
      }
    } finally {
      if (submission === request && !request.interrupting) {
        submission = null;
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
      await interruptTurn(current);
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
    if (!(current instanceof PartnerPerformance) || record.disabled) return;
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
    const [mic, barge] = await Promise.allSettled([capture, interruptTurn(current)]);
    if (mic.status === 'fulfilled' && mic.value && barge.status === 'fulfilled' && live === current && !ending) {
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
    ending = null;
    detachPerformance();
    if (current) void current.releaseMedia().catch(() => {});
    video.pause();
    video.srcObject = null;
    if (select.value) casting = select.value;
    references = [];
    select.replaceChildren();
    clearPortraitPreview();
    for (const input of byId('live-panel').querySelectorAll<HTMLInputElement>('input[type=file]')) input.value = '';
    liveStatus.textContent = '';
    studio.pause();
    controls();
  }
  function reset() {
    casting = '';
    references = [];
    select.replaceChildren();
    clearPortraitPreview();
    for (const field of byId('live-panel').querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
      field.value = field.defaultValue;
    }
    for (const field of byId('live-panel').querySelectorAll('select')) field.selectedIndex = 0;
    dialogue.replaceChildren();
    liveStatus.textContent = '';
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
      select.replaceChildren();
      for (const p of partners) select.add(new Option(p.displayName, p.agentHandle));
      if (casting && partners.some(p => p.agentHandle === casting)) select.value = casting;
      casting = '';
      partnerStatus = 'Add a partner in Nimi Home or switch to hosted conversation.';
      controls();
      if (mode.value === 'partner') showSetup();
    } catch {
      if (activeScope !== scope) return;
      partnerStatus = 'Could not load partners. Check your connection or switch modes.';
      if (mode.value === 'partner') showSetup();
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
