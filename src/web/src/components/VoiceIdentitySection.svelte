<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import {
    AudioLines,
    Check,
    Download,
    Edit3,
    GitMerge,
    Mic,
    Play,
    RefreshCw,
    Save,
    ShieldAlert,
    Square,
    Trash2,
    Upload,
    UserCheck,
    UserPlus,
    Users,
    X
  } from '@lucide/svelte';
  import type {
    MaskedAppConfig,
    VoiceIdentificationResult,
    VoiceIdentityConfig,
    VoiceIdentityEngine,
    VoiceProfileRole,
    VoiceProfileSummary
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    config: VoiceIdentityConfig;
    onSaved: (next: MaskedAppConfig) => void;
  }

  let { config, onSaved }: Props = $props();

  const ROLE_OPTIONS: ReadonlyArray<{ value: VoiceProfileRole; label: string }> = [
    { value: 'owner', label: 'Owner' },
    { value: 'member', label: 'Member' },
    { value: 'guest', label: 'Guest' },
    { value: 'unknown', label: 'Unknown' }
  ];

  // Settings state
  let enabled = $state(false);
  let autoCaptureUnknown = $state(true);
  let matchThreshold = $state(0.72);
  let clusterThreshold = $state(0.65);
  let maxUnknownProfiles = $state(15);
  let enforceOwnerOnlyCommands = $state(false);
  let savingConfig = $state(false);
  let configFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Profiles & engine state
  let profiles = $state<VoiceProfileSummary[]>([]);
  let activeEngine = $state<VoiceIdentityEngine>('Acoustic MFCC Voiceprint');
  let modelReady = $state(false);
  let modelDownloading = $state(false);
  let modelError = $state<string | null>(null);
  let onnxRuntimeAvailable = $state(false);
  let loadingProfiles = $state(false);
  let profilesError = $state<string | null>(null);
  let filterMode = $state<'all' | 'named' | 'unknown'>('all');
  let sampleCacheVersion = $state(1);

  // Inline card actions
  let playingProfileId = $state<number | null>(null);
  let editingProfileId = $state<number | null>(null);
  let editName = $state('');
  let editRole = $state<VoiceProfileRole>('member');
  let savingEdit = $state(false);

  let mergingProfileId = $state<number | null>(null);
  let mergeTargetId = $state<string>('');
  let savingMerge = $state(false);

  let deletingProfileId = $state<number | null>(null);
  let busyDeleteId = $state<number | null>(null);
  let listFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Enroll box state
  let enrollTarget = $state<string>('new');
  let enrollName = $state('');
  let enrollRole = $state<VoiceProfileRole>('owner');
  let enrolling = $state(false);
  let enrollRecording = $state(false);
  let enrollFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Identify test box state
  let identifying = $state(false);
  let identifyRecording = $state(false);
  let identifyError = $state<string | null>(null);
  let identifyResult = $state<VoiceIdentificationResult | null>(null);

  let activeRecorder: MediaRecorder | null = null;
  let activeStream: MediaStream | null = null;
  let recordedChunks: Blob[] = [];

  $effect(() => {
    enabled = config.enabled;
    autoCaptureUnknown = config.autoCaptureUnknown;
    matchThreshold = config.matchThreshold;
    clusterThreshold = config.clusterThreshold;
    maxUnknownProfiles = config.maxUnknownProfiles;
    enforceOwnerOnlyCommands = config.enforceOwnerOnlyCommands;
  });

  const namedProfiles = $derived(profiles.filter((p) => p.role !== 'unknown'));
  const unknownProfiles = $derived(profiles.filter((p) => p.role === 'unknown'));
  const filteredProfiles = $derived(
    filterMode === 'named'
      ? namedProfiles
      : filterMode === 'unknown'
        ? unknownProfiles
        : profiles
  );

  function stopAnyRecorder() {
    if (activeRecorder && activeRecorder.state !== 'inactive') {
      activeRecorder.stop();
    }
    if (activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
    activeRecorder = null;
    enrollRecording = false;
    identifyRecording = false;
  }

  onDestroy(() => {
    stopAnyRecorder();
  });

  function formatTimestamp(ts: number | null): string {
    if (!ts) return 'Never heard';
    return new Date(ts).toLocaleString();
  }

  function roleBadgeClass(role: VoiceProfileRole): string {
    switch (role) {
      case 'owner':
        return 'badge-primary';
      case 'member':
        return 'badge-info';
      case 'guest':
        return 'badge-warning';
      default:
        return 'badge-ghost';
    }
  }

  function roleLabel(role: VoiceProfileRole): string {
    return ROLE_OPTIONS.find((r) => r.value === role)?.label ?? 'Unknown';
  }

  async function loadProfiles() {
    loadingProfiles = true;
    profilesError = null;
    try {
      const res = await api.listVoiceProfiles();
      profiles = res.profiles;
      activeEngine = res.engine;
      modelReady = res.modelReady;
      modelDownloading = res.modelDownloading;
      modelError = res.modelError;
      onnxRuntimeAvailable = res.onnxRuntimeAvailable;
      sampleCacheVersion += 1;
    } catch (err) {
      profilesError = err instanceof Error ? err.message : 'Failed to load voice profiles.';
    } finally {
      loadingProfiles = false;
    }
  }

  async function handleSaveConfig(event: SubmitEvent) {
    event.preventDefault();
    savingConfig = true;
    configFeedback = null;
    try {
      const updated = await api.saveVoiceIdentity({
        enabled,
        autoCaptureUnknown,
        matchThreshold: Number(matchThreshold),
        clusterThreshold: Number(clusterThreshold),
        maxUnknownProfiles: Math.round(Number(maxUnknownProfiles)),
        enforceOwnerOnlyCommands
      });
      onSaved(updated);
      configFeedback = { kind: 'ok', text: 'Voice Identity settings saved.' };
    } catch (err) {
      configFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save Voice Identity settings.'
      };
    } finally {
      savingConfig = false;
    }
  }

  async function handlePrepareModel() {
    modelDownloading = true;
    modelError = null;
    configFeedback = null;
    try {
      const res = await api.prepareVoiceModel();
      profiles = res.profiles;
      activeEngine = res.engine;
      modelReady = res.modelReady;
      modelDownloading = res.modelDownloading;
      modelError = res.modelError;
      onnxRuntimeAvailable = res.onnxRuntimeAvailable;
      configFeedback = {
        kind: 'ok',
        text: `Active voiceprint engine upgraded to ${res.engine}.`
      };
    } catch (err) {
      modelError = err instanceof Error ? err.message : 'Failed to download ONNX speaker model.';
      configFeedback = { kind: 'err', text: modelError };
    } finally {
      modelDownloading = false;
    }
  }

  function startEdit(profile: VoiceProfileSummary) {
    editingProfileId = profile.id;
    mergingProfileId = null;
    deletingProfileId = null;
    editName = profile.role === 'unknown' ? '' : profile.name;
    editRole = profile.role === 'unknown' ? 'member' : profile.role;
    listFeedback = null;
  }

  function cancelEdit() {
    editingProfileId = null;
    editName = '';
  }

  async function saveEdit(profileId: number) {
    const cleanName = editName.trim();
    if (!cleanName) {
      listFeedback = { kind: 'err', text: 'Enter a speaker name before saving.' };
      return;
    }
    savingEdit = true;
    listFeedback = null;
    try {
      const res = await api.updateVoiceProfile(profileId, {
        name: cleanName,
        role: editRole
      });
      editingProfileId = null;
      listFeedback = {
        kind: 'ok',
        text: `Saved speaker "${res.profile.name}" (${roleLabel(res.profile.role)}).`
      };
      await loadProfiles();
    } catch (err) {
      listFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to update voice profile.'
      };
    } finally {
      savingEdit = false;
    }
  }

  function startMerge(profile: VoiceProfileSummary) {
    mergingProfileId = profile.id;
    editingProfileId = null;
    deletingProfileId = null;
    const candidates = profiles.filter((p) => p.id !== profile.id);
    const preferred = candidates.find((p) => p.role !== 'unknown') ?? candidates[0];
    mergeTargetId = preferred ? String(preferred.id) : '';
    listFeedback = null;
  }

  async function confirmMerge(sourceId: number) {
    const targetId = Number(mergeTargetId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      listFeedback = { kind: 'err', text: 'Select a target profile to merge into.' };
      return;
    }
    savingMerge = true;
    listFeedback = null;
    try {
      const res = await api.mergeVoiceProfile(sourceId, targetId);
      mergingProfileId = null;
      if (playingProfileId === sourceId) playingProfileId = null;
      listFeedback = {
        kind: 'ok',
        text: `Merged voice samples into "${res.profile.name}" (${res.profile.sampleCount} samples total).`
      };
      await loadProfiles();
    } catch (err) {
      listFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to merge voice profiles.'
      };
    } finally {
      savingMerge = false;
    }
  }

  async function confirmDelete(profile: VoiceProfileSummary) {
    busyDeleteId = profile.id;
    listFeedback = null;
    try {
      await api.deleteVoiceProfile(profile.id);
      deletingProfileId = null;
      if (playingProfileId === profile.id) playingProfileId = null;
      if (enrollTarget === String(profile.id)) enrollTarget = 'new';
      listFeedback = { kind: 'ok', text: `Deleted voice profile "${profile.name}".` };
      await loadProfiles();
    } catch (err) {
      listFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete voice profile.'
      };
    } finally {
      busyDeleteId = null;
    }
  }

  async function submitEnrollmentFile(file: File) {
    const isNew = enrollTarget === 'new';
    const cleanName = enrollName.trim();
    if (isNew && !cleanName) {
      enrollFeedback = { kind: 'err', text: 'Enter a speaker name before recording or uploading.' };
      return;
    }

    enrolling = true;
    enrollFeedback = null;
    try {
      const res = await api.enrollVoiceProfile(
        isNew
          ? { file, name: cleanName, role: enrollRole }
          : { file, profileId: Number(enrollTarget) }
      );
      if (isNew) {
        enrollName = '';
      }
      enrollFeedback = {
        kind: 'ok',
        text: isNew
          ? `Enrolled "${res.profile.name}" (${roleLabel(res.profile.role)}) with ${res.engine}.`
          : `Added sample #${res.profile.sampleCount} to "${res.profile.name}" with ${res.engine}.`
      };
      await loadProfiles();
    } catch (err) {
      enrollFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Voice enrollment failed.'
      };
    } finally {
      enrolling = false;
    }
  }

  async function submitIdentifyFile(file: File) {
    identifying = true;
    identifyError = null;
    identifyResult = null;
    try {
      identifyResult = await api.identifyVoiceProfile(file);
    } catch (err) {
      identifyError = err instanceof Error ? err.message : 'Voice identification failed.';
    } finally {
      identifying = false;
    }
  }

  async function handleEnrollFileInput(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    await submitEnrollmentFile(file);
    input.value = '';
  }

  async function handleIdentifyFileInput(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    await submitIdentifyFile(file);
    input.value = '';
  }

  async function toggleMicCapture(mode: 'enroll' | 'identify') {
    if (mode === 'enroll' && enrollRecording) {
      if (activeRecorder && activeRecorder.state !== 'inactive') {
        activeRecorder.stop();
      }
      enrollRecording = false;
      return;
    }
    if (mode === 'identify' && identifyRecording) {
      if (activeRecorder && activeRecorder.state !== 'inactive') {
        activeRecorder.stop();
      }
      identifyRecording = false;
      return;
    }

    if (mode === 'enroll' && enrollTarget === 'new' && !enrollName.trim()) {
      enrollFeedback = { kind: 'err', text: 'Enter a speaker name before recording a voice clip.' };
      return;
    }

    stopAnyRecorder();
    if (mode === 'enroll') {
      enrollFeedback = null;
    } else {
      identifyError = null;
      identifyResult = null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      activeStream = stream;
      recordedChunks = [];
      const recorder = new MediaRecorder(stream);
      activeRecorder = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunks.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (activeStream === stream) activeStream = null;
        if (activeRecorder === recorder) activeRecorder = null;
        const mime = recorder.mimeType || 'audio/webm';
        const blob = new Blob(recordedChunks, { type: mime });
        const ext = mime.includes('mp4') ? 'm4a' : 'webm';
        const file = new File([blob], `voice-${mode}.${ext}`, { type: mime });
        if (mode === 'enroll') {
          await submitEnrollmentFile(file);
        } else {
          await submitIdentifyFile(file);
        }
      };

      recorder.start();
      if (mode === 'enroll') {
        enrollRecording = true;
      } else {
        identifyRecording = true;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone permission denied or unavailable.';
      if (mode === 'enroll') {
        enrollFeedback = { kind: 'err', text: msg };
      } else {
        identifyError = msg;
      }
    }
  }

  onMount(() => {
    void loadProfiles();
  });
</script>

<section class="panel space-y-5" aria-label="Voice Identity and Speaker Profiles">
  <div class="panel-header">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <AudioLines size={18} class="text-primary shrink-0" />
        <span>Voice Identity &amp; Speaker Profiles</span>
      </h2>
      <p class="panel-desc">
        Identifies incoming Zello speakers in parallel with STT and auto-captures unknown voices for labeling.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <span class={`tag ${modelReady ? 'tag-ok' : ''}`} title="Active voiceprint extraction engine">
        <span>Engine: {activeEngine}</span>
      </span>
    </div>
  </div>

  {#if onnxRuntimeAvailable && !modelReady}
    <div class="alert bg-base-200 border border-base-300 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div class="space-y-0.5">
        <div class="font-medium text-base-content">
          Optional Neural Upgrade Available (3D-Speaker CAM++ ONNX, ~27 MB)
        </div>
        <div class="text-base-content/70">
          Acoustic MFCC Voiceprint is ready right now with low RAM. Download the ONNX model into persistent storage for higher speaker separation accuracy.
        </div>
      </div>
      <button
        type="button"
        class="btn btn-outline btn-sm min-h-11 gap-1.5 shrink-0"
        onclick={handlePrepareModel}
        disabled={modelDownloading}
      >
        <Download size={15} />
        <span>{modelDownloading ? 'Downloading Model...' : 'Download Neural Model'}</span>
      </button>
    </div>
  {/if}

  {#if modelError}
    <div class="banner banner-err" role="alert">
      Model download error: {modelError}
    </div>
  {/if}

  <form onsubmit={handleSaveConfig} class="form-grid two-col">
    <div class="field full-span space-y-1">
      <label class="checkbox-row">
        <input type="checkbox" class="toggle toggle-primary toggle-sm" bind:checked={enabled} />
        <span>Enable Voice Identity on incoming Zello voice clips</span>
      </label>

      <label class="checkbox-row">
        <input
          type="checkbox"
          class="toggle toggle-secondary toggle-sm"
          bind:checked={autoCaptureUnknown}
        />
        <span>Auto-capture unknown speakers into unlabeled profiles for later review</span>
      </label>

      <label class="checkbox-row">
        <input
          type="checkbox"
          class="toggle toggle-warning toggle-sm"
          bind:checked={enforceOwnerOnlyCommands}
        />
        <span class="flex items-center gap-1.5">
          <ShieldAlert size={15} class="text-warning shrink-0" />
          <span>Enforce Owner-only policy for sensitive server, SSH, vault, code-edit, and deploy commands</span>
        </span>
      </label>
    </div>

    <div class="field">
      <label for="vi-match-threshold" class="flex items-center justify-between gap-2">
        <span>Match Threshold</span>
        <span class="mono text-xs text-base-content/75">
          {matchThreshold.toFixed(2)} ({Math.round(matchThreshold * 100)}%)
        </span>
      </label>
      <input
        id="vi-match-threshold"
        type="range"
        min="0.40"
        max="0.95"
        step="0.01"
        class="range range-primary range-sm"
        bind:value={matchThreshold}
      />
      <p class="field-hint">Minimum cosine similarity required to recognize an enrolled speaker.</p>
    </div>

    <div class="field">
      <label for="vi-cluster-threshold" class="flex items-center justify-between gap-2">
        <span>Unknown Cluster Threshold</span>
        <span class="mono text-xs text-base-content/75">
          {clusterThreshold.toFixed(2)} ({Math.round(clusterThreshold * 100)}%)
        </span>
      </label>
      <input
        id="vi-cluster-threshold"
        type="range"
        min="0.40"
        max="0.95"
        step="0.01"
        class="range range-secondary range-sm"
        bind:value={clusterThreshold}
      />
      <p class="field-hint">Groups recurring unknown voices together before creating a new Unknown Speaker.</p>
    </div>

    <div class="field">
      <label for="vi-max-unknown">Max Auto-Captured Unknown Profiles</label>
      <input
        id="vi-max-unknown"
        class="input input-bordered mono"
        type="number"
        min="3"
        max="50"
        step="1"
        bind:value={maxUnknownProfiles}
      />
      <p class="field-hint">Oldest unknown profiles and their sample WAV files are pruned automatically.</p>
    </div>

    <div class="field full-span">
      {#if configFeedback}
        <div
          class={`banner ${configFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`}
          role="status"
        >
          {configFeedback.text}
        </div>
      {/if}

      <div class="actions-row">
        <button type="submit" class="btn btn-primary min-h-11 gap-2" disabled={savingConfig}>
          <Save size={16} />
          <span>{savingConfig ? 'Saving Voice Identity...' : 'Save Voice Identity Settings'}</span>
        </button>
      </div>
    </div>
  </form>

  <div class="divider my-1"></div>

  <!-- Profiles list -->
  <div class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <Users size={16} class="text-primary shrink-0" />
        <h3 class="text-sm font-semibold m-0">Speaker Profiles ({profiles.length})</h3>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          class={`btn btn-sm min-h-11 ${filterMode === 'all' ? 'btn-primary' : 'btn-outline'}`}
          onclick={() => (filterMode = 'all')}
        >
          All ({profiles.length})
        </button>
        <button
          type="button"
          class={`btn btn-sm min-h-11 ${filterMode === 'named' ? 'btn-primary' : 'btn-outline'}`}
          onclick={() => (filterMode = 'named')}
        >
          Named ({namedProfiles.length})
        </button>
        <button
          type="button"
          class={`btn btn-sm min-h-11 ${filterMode === 'unknown' ? 'btn-primary' : 'btn-outline'}`}
          onclick={() => (filterMode = 'unknown')}
        >
          Unknown ({unknownProfiles.length})
        </button>
        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={loadProfiles}
          disabled={loadingProfiles}
        >
          <RefreshCw size={14} />
          <span>Refresh</span>
        </button>
      </div>
    </div>

    {#if listFeedback}
      <div
        class={`banner ${listFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`}
        role="status"
      >
        {listFeedback.text}
      </div>
    {/if}

    {#if loadingProfiles && profiles.length === 0}
      <div class="p-4 rounded-lg bg-base-200 border border-base-300 flex items-center gap-3 text-sm text-base-content/75">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Loading speaker voice profiles...</span>
      </div>
    {:else if profilesError}
      <div class="p-4 rounded-lg bg-base-200 border border-error/40 space-y-3">
        <div class="text-sm text-base-content" role="alert">
          Failed to load speaker profiles: {profilesError}
        </div>
        <button type="button" class="btn btn-sm btn-primary min-h-11 gap-1.5" onclick={loadProfiles}>
          <RefreshCw size={14} />
          <span>Retry</span>
        </button>
      </div>
    {:else if filteredProfiles.length === 0}
      <div class="p-4 rounded-lg bg-base-200 border border-base-300 text-sm text-base-content/75">
        {#if profiles.length === 0}
          No speaker profiles yet. Record or upload a voice sample below, or enable Auto-Capture Unknown Speakers to collect voices from Zello.
        {:else if filterMode === 'unknown'}
          No unlabeled unknown speakers right now. Switch to All or Named to inspect enrolled profiles.
        {:else}
          No named speaker profiles yet. Label an auto-captured Unknown Speaker or enroll a new voice below.
        {/if}
      </div>
    {:else}
      <div class="space-y-2.5">
        {#each filteredProfiles as profile (profile.id)}
          {@const otherProfiles = profiles.filter((p) => p.id !== profile.id)}
          <div class="p-3.5 rounded-lg bg-base-200/70 border border-base-300 space-y-2.5">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class={`badge badge-sm font-medium ${roleBadgeClass(profile.role)}`}>
                    {roleLabel(profile.role)}
                  </span>
                  <span class="font-semibold text-sm truncate">{profile.name}</span>
                </div>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-base-content/70 mono">
                  <span>{profile.sampleCount} {profile.sampleCount === 1 ? 'sample' : 'samples'}</span>
                  <span>Last heard: {formatTimestamp(profile.lastHeardAt)}</span>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                {#if profile.hasSampleAudio}
                  <button
                    type="button"
                    class={`btn btn-sm min-h-11 gap-1.5 ${
                      playingProfileId === profile.id ? 'btn-primary' : 'btn-outline'
                    }`}
                    onclick={() =>
                      (playingProfileId = playingProfileId === profile.id ? null : profile.id)}
                  >
                    <Play size={14} />
                    <span>{playingProfileId === profile.id ? 'Hide Audio' : 'Play Sample'}</span>
                  </button>
                {/if}

                <button
                  type="button"
                  class="btn btn-sm btn-outline min-h-11 gap-1.5"
                  onclick={() =>
                    editingProfileId === profile.id ? cancelEdit() : startEdit(profile)}
                >
                  <Edit3 size={14} />
                  <span>{profile.role === 'unknown' ? 'Label Speaker' : 'Edit'}</span>
                </button>

                {#if profile.role === 'unknown' && otherProfiles.length > 0}
                  <button
                    type="button"
                    class="btn btn-sm btn-outline min-h-11 gap-1.5"
                    onclick={() =>
                      mergingProfileId === profile.id
                        ? (mergingProfileId = null)
                        : startMerge(profile)}
                  >
                    <GitMerge size={14} />
                    <span>Merge Into</span>
                  </button>
                {/if}

                {#if deletingProfileId === profile.id}
                  <button
                    type="button"
                    class="btn btn-sm btn-error min-h-11 gap-1.5"
                    onclick={() => confirmDelete(profile)}
                    disabled={busyDeleteId === profile.id}
                  >
                    <Check size={14} />
                    <span>{busyDeleteId === profile.id ? 'Deleting...' : 'Confirm Delete'}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost min-h-11"
                    onclick={() => (deletingProfileId = null)}
                  >
                    Cancel
                  </button>
                {:else}
                  <button
                    type="button"
                    class="btn btn-sm btn-outline btn-danger min-h-11 gap-1.5"
                    onclick={() => {
                      deletingProfileId = profile.id;
                      editingProfileId = null;
                      mergingProfileId = null;
                    }}
                  >
                    <Trash2 size={14} />
                    <span>Delete</span>
                  </button>
                {/if}
              </div>
            </div>

            {#if playingProfileId === profile.id && profile.hasSampleAudio}
              <div class="pt-1">
                <audio
                  controls
                  preload="metadata"
                  src={api.voiceProfileSampleUrl(profile.id, sampleCacheVersion)}
                  class="w-full"
                ></audio>
              </div>
            {/if}

            {#if editingProfileId === profile.id}
              <div class="p-3 rounded-md bg-base-100 border border-base-300 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div class="field sm:col-span-5">
                  <label for={`edit-name-${profile.id}`}>Speaker Name</label>
                  <input
                    id={`edit-name-${profile.id}`}
                    class="input input-bordered"
                    type="text"
                    placeholder="Speaker display name"
                    bind:value={editName}
                  />
                </div>
                <div class="field sm:col-span-4">
                  <label for={`edit-role-${profile.id}`}>Role</label>
                  <select id={`edit-role-${profile.id}`} class="select select-bordered" bind:value={editRole}>
                    {#each ROLE_OPTIONS as opt (opt.value)}
                      <option value={opt.value}>{opt.label}</option>
                    {/each}
                  </select>
                </div>
                <div class="sm:col-span-3 flex items-center gap-1.5">
                  <button
                    type="button"
                    class="btn btn-primary min-h-11 flex-1 gap-1.5"
                    onclick={() => saveEdit(profile.id)}
                    disabled={savingEdit}
                  >
                    <Check size={15} />
                    <span>{savingEdit ? 'Saving...' : 'Save'}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost min-h-11 btn-square"
                    aria-label="Cancel edit"
                    onclick={cancelEdit}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
            {/if}

            {#if mergingProfileId === profile.id && otherProfiles.length > 0}
              <div class="p-3 rounded-md bg-base-100 border border-base-300 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div class="field sm:col-span-8">
                  <label for={`merge-target-${profile.id}`}>Merge "{profile.name}" into existing profile</label>
                  <select
                    id={`merge-target-${profile.id}`}
                    class="select select-bordered"
                    bind:value={mergeTargetId}
                  >
                    {#each otherProfiles as target (target.id)}
                      <option value={String(target.id)}>
                        {target.name} ({roleLabel(target.role)}, {target.sampleCount} samples)
                      </option>
                    {/each}
                  </select>
                </div>
                <div class="sm:col-span-4 flex items-center gap-1.5">
                  <button
                    type="button"
                    class="btn btn-primary min-h-11 flex-1 gap-1.5"
                    onclick={() => confirmMerge(profile.id)}
                    disabled={savingMerge}
                  >
                    <GitMerge size={15} />
                    <span>{savingMerge ? 'Merging...' : 'Merge'}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost min-h-11 btn-square"
                    aria-label="Cancel merge"
                    onclick={() => (mergingProfileId = null)}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>

  <div class="divider my-1"></div>

  <!-- Enroll & Test Voice Box -->
  <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
    <div class="p-4 rounded-lg bg-base-200/60 border border-base-300 space-y-3">
      <div class="flex items-center gap-2">
        <UserPlus size={16} class="text-primary shrink-0" />
        <h3 class="text-sm font-semibold m-0">Enroll Voice Profile</h3>
      </div>

      <div class="field">
        <label for="enroll-target">Enrollment Target</label>
        <select id="enroll-target" class="select select-bordered" bind:value={enrollTarget}>
          <option value="new">Create New Speaker Profile</option>
          {#each profiles as p (p.id)}
            <option value={String(p.id)}>Add sample to: {p.name} ({roleLabel(p.role)})</option>
          {/each}
        </select>
      </div>

      {#if enrollTarget === 'new'}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div class="field">
            <label for="enroll-name">Speaker Name</label>
            <input
              id="enroll-name"
              class="input input-bordered"
              type="text"
              placeholder="Speaker display name"
              bind:value={enrollName}
            />
          </div>
          <div class="field">
            <label for="enroll-role">Role</label>
            <select id="enroll-role" class="select select-bordered" bind:value={enrollRole}>
              <option value="owner">Owner</option>
              <option value="member">Member</option>
              <option value="guest">Guest</option>
            </select>
          </div>
        </div>
      {/if}

      <div class="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          class={`btn min-h-11 gap-2 ${enrollRecording ? 'btn-error' : 'btn-primary'}`}
          onclick={() => toggleMicCapture('enroll')}
          disabled={enrolling || identifyRecording}
        >
          {#if enrollRecording}
            <Square size={15} />
            <span>Stop &amp; Enroll</span>
          {:else}
            <Mic size={16} />
            <span>Record Mic Clip</span>
          {/if}
        </button>

        <label class="btn btn-outline min-h-11 gap-2 cursor-pointer">
          <Upload size={15} />
          <span>Upload Audio</span>
          <input
            type="file"
            accept="audio/*"
            onchange={handleEnrollFileInput}
            disabled={enrolling || enrollRecording}
            hidden
          />
        </label>
      </div>

      {#if enrolling}
        <div class="banner banner-warn">Extracting voiceprint and saving profile...</div>
      {/if}
      {#if enrollFeedback}
        <div
          class={`banner ${enrollFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`}
          role="status"
        >
          {enrollFeedback.text}
        </div>
      {/if}
    </div>

    <div class="p-4 rounded-lg bg-base-200/60 border border-base-300 space-y-3">
      <div class="flex items-center gap-2">
        <UserCheck size={16} class="text-primary shrink-0" />
        <h3 class="text-sm font-semibold m-0">Test Voice Identification</h3>
      </div>

      <p class="text-xs text-base-content/70 m-0">
        Record or upload a short clip to test speaker matching without creating or modifying stored profiles.
      </p>

      <div class="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          class={`btn min-h-11 gap-2 ${identifyRecording ? 'btn-error' : 'btn-outline'}`}
          onclick={() => toggleMicCapture('identify')}
          disabled={identifying || enrollRecording}
        >
          {#if identifyRecording}
            <Square size={15} />
            <span>Stop &amp; Identify</span>
          {:else}
            <Mic size={16} />
            <span>Record &amp; Identify</span>
          {/if}
        </button>

        <label class="btn btn-outline min-h-11 gap-2 cursor-pointer">
          <Upload size={15} />
          <span>Upload &amp; Test</span>
          <input
            type="file"
            accept="audio/*"
            onchange={handleIdentifyFileInput}
            disabled={identifying || identifyRecording}
            hidden
          />
        </label>
      </div>

      {#if identifying}
        <div class="banner banner-warn">Running voiceprint identification...</div>
      {/if}
      {#if identifyError}
        <div class="banner banner-err" role="alert">{identifyError}</div>
      {/if}
      {#if identifyResult}
        <div
          class={`banner ${identifyResult.matched ? 'banner-ok' : 'banner-warn'} space-y-1`}
          role="status"
        >
          <div class="flex flex-wrap items-center gap-2">
            <strong>{identifyResult.matched ? identifyResult.name : 'No Match Above Threshold'}</strong>
            <span class={`badge badge-sm ${roleBadgeClass(identifyResult.role)}`}>
              {roleLabel(identifyResult.role)}
            </span>
          </div>
          <div class="text-xs mono">
            Confidence: {Math.round(identifyResult.score * 100)}% | Engine: {identifyResult.engine}
          </div>
        </div>
      {/if}
    </div>
  </div>
</section>
