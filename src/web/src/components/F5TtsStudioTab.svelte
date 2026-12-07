<script lang="ts">
  import {
    AudioLines,
    Check,
    Cpu,
    Eye,
    EyeOff,
    Mic,
    Pencil,
    Play,
    Plus,
    RefreshCw,
    Save,
    Square,
    Trash2,
    Upload,
    Volume2,
    X
  } from '@lucide/svelte';
  import type {
    F5TtsHealthSnapshot,
    F5TtsVoiceProfile,
    MaskedAppConfig,
    MaskedTtsConfig
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    ttsConfig: MaskedTtsConfig;
    onConfigSaved: (next: MaskedAppConfig) => void;
  }

  let { ttsConfig, onConfigSaved }: Props = $props();

  // Backend connection panel state
  let backendUrl = $state('http://100.71.188.56:50056');
  let backendApiKey = $state('');
  let revealKey = $state(false);
  let savingConn = $state(false);
  let connFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Health & voices state
  let loading = $state(true);
  let health = $state<F5TtsHealthSnapshot | null>(null);
  let healthError = $state<string | null>(null);
  let voices = $state<F5TtsVoiceProfile[]>([]);
  let voicesError = $state<string | null>(null);
  let sampleVersion = $state(1);

  // Create / upload voice profile form
  let newName = $state('');
  let newLanguage = $state<'id' | 'en'>('id');
  let newRefText = $state('');
  let newDescription = $state('');
  let newAutoTranscribe = $state(false);
  let newSpeed = $state(0.95);
  let newNfeStep = $state(32);
  let newCfgStrength = $state(2.2);
  let selectedFile = $state<File | null>(null);
  let recordedPreviewUrl = $state<string | null>(null);
  let recording = $state(false);
  let mediaRecorder: MediaRecorder | null = null;
  let recordedChunks: Blob[] = [];
  let creating = $state(false);
  let createFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Edit profile state
  let editingId = $state<string | null>(null);
  let editName = $state('');
  let editLanguage = $state<'id' | 'en'>('id');
  let editRefText = $state('');
  let editDescription = $state('');
  let editSpeed = $state(1.0);
  let editNfeStep = $state(28);
  let editCfgStrength = $state(2.0);
  let updating = $state(false);

  // Quick preview synthesis state
  let previewVoiceSlug = $state('');
  let previewText = $state('Halo, ini hasil tes suara dari server GPU lokal. Semua sistem terpantau aman dan siap digunakan.');
  let previewSpeed = $state(0.95);
  let previewNfeStep = $state(32);
  let previewCfgStrength = $state(2.2);
  let previewRemoveSilence = $state(false);
  let previewLoading = $state(false);
  let previewError = $state<string | null>(null);
  let previewAudioSrc = $state<string | null>(null);
  let previewMeta = $state<string | null>(null);

  // Action feedback
  let listFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);
  let deletingId = $state<string | null>(null);
  let activatingSlug = $state<string | null>(null);

  $effect(() => {
    if (ttsConfig.provider === 'f5_tts' && ttsConfig.baseUrl) {
      backendUrl = ttsConfig.baseUrl;
    }
  });

  async function refreshAll() {
    loading = true;
    healthError = null;
    voicesError = null;
    try {
      const [healthRes, voicesRes] = await Promise.allSettled([
        api.getF5TtsHealth(),
        api.listF5TtsVoices()
      ]);

      if (healthRes.status === 'fulfilled') {
        health = healthRes.value.health;
        if (ttsConfig.provider !== 'f5_tts' && healthRes.value.baseUrl) {
          backendUrl = healthRes.value.baseUrl;
        }
      } else {
        health = null;
        healthError =
          healthRes.reason instanceof Error
            ? healthRes.reason.message
            : 'Unable to reach F5-TTS GPU backend.';
      }

      if (voicesRes.status === 'fulfilled') {
        voices = voicesRes.value.items;
        if (!previewVoiceSlug && voices.length > 0) {
          previewVoiceSlug = voices[0].slug;
          previewSpeed = voices[0].defaultSpeed;
          previewNfeStep = voices[0].defaultNfeStep;
          previewCfgStrength = voices[0].defaultCfgStrength;
        }
      } else {
        voices = [];
        voicesError =
          voicesRes.reason instanceof Error
            ? voicesRes.reason.message
            : 'Failed to load voice profiles.';
      }
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void refreshAll();
  });

  async function handleSaveConnection(event: SubmitEvent) {
    event.preventDefault();
    connFeedback = null;
    const cleanUrl = backendUrl.trim();
    if (!cleanUrl) {
      connFeedback = { kind: 'err', text: 'Enter the F5-TTS GPU backend URL first.' };
      return;
    }
    savingConn = true;
    try {
      const activeVoice =
        ttsConfig.provider === 'f5_tts' && ttsConfig.voice
          ? ttsConfig.voice
          : previewVoiceSlug || voices[0]?.slug || 'nanas';

      const payload: Record<string, unknown> = {
        provider: 'f5_tts',
        baseUrl: cleanUrl,
        model: 'f5-tts-gpu',
        voice: activeVoice,
        languageType: 'Auto',
        f5TtsSpeed: ttsConfig.f5TtsSpeed ?? 1,
        f5TtsNfeStep: ttsConfig.f5TtsNfeStep ?? 28,
        f5TtsCfgStrength: ttsConfig.f5TtsCfgStrength ?? 2,
        f5TtsRemoveSilence: ttsConfig.f5TtsRemoveSilence ?? false,
        maxChunkChars: ttsConfig.maxChunkChars ?? 450,
        stripEmoji: ttsConfig.stripEmoji ?? true,
        radioFxEnabled: ttsConfig.radioFxEnabled ?? true,
        radioNoiseLevel: ttsConfig.radioNoiseLevel ?? 0.18,
        radioEndClickEnabled: ttsConfig.radioEndClickEnabled ?? true
      };
      if (backendApiKey.trim()) {
        payload.apiKey = backendApiKey.trim();
      }
      const updated = await api.saveTts(payload);
      onConfigSaved(updated);
      backendApiKey = '';
      revealKey = false;
      connFeedback = {
        kind: 'ok',
        text: `Connected F5-TTS GPU backend (${cleanUrl}) and activated F5-TTS provider.`
      };
      await refreshAll();
    } catch (err) {
      connFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save F5-TTS backend connection.'
      };
    } finally {
      savingConn = false;
    }
  }

  function handleAudioFilePick(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const picked = input.files?.[0] ?? null;
    if (!picked) return;
    if (recordedPreviewUrl) {
      URL.revokeObjectURL(recordedPreviewUrl);
    }
    selectedFile = picked;
    recordedPreviewUrl = URL.createObjectURL(picked);
    createFeedback = null;
  }

  async function toggleRecordReference() {
    if (recording && mediaRecorder) {
      mediaRecorder.stop();
      recording = false;
      return;
    }
    createFeedback = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordedChunks = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorder = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunks.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const mime = recorder.mimeType || 'audio/webm';
        const blob = new Blob(recordedChunks, { type: mime });
        const ext = mime.includes('mp4') ? 'm4a' : 'webm';
        const file = new File([blob], `voice-reference.${ext}`, { type: mime });
        if (recordedPreviewUrl) URL.revokeObjectURL(recordedPreviewUrl);
        selectedFile = file;
        recordedPreviewUrl = URL.createObjectURL(file);
      };
      recorder.start();
      recording = true;
    } catch (err) {
      createFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Microphone access denied or unavailable.'
      };
    }
  }

  async function handleCreateVoice(event: SubmitEvent) {
    event.preventDefault();
    createFeedback = null;
    if (!newName.trim()) {
      createFeedback = { kind: 'err', text: 'Enter a profile name before uploading.' };
      return;
    }
    if (!selectedFile) {
      createFeedback = { kind: 'err', text: 'Upload an audio file or record a 5 to 15 second voice clip first.' };
      return;
    }
    if (!newRefText.trim() && !newAutoTranscribe) {
      createFeedback = {
        kind: 'err',
        text: 'Enter the exact spoken transcript (Reference Text) or enable Auto-Transcribe.'
      };
      return;
    }

    creating = true;
    try {
      const res = await api.createF5TtsVoice({
        file: selectedFile,
        name: newName.trim(),
        refText: newRefText.trim(),
        language: newLanguage,
        description: newDescription.trim(),
        defaultSpeed: Number(newSpeed) || 1.0,
        defaultNfeStep: Number(newNfeStep) || 28,
        defaultCfgStrength: Number(newCfgStrength) || 2.0,
        autoTranscribe: newAutoTranscribe
      });
      createFeedback = {
        kind: 'ok',
        text: `Voice profile "${res.voice.name}" (${res.voice.slug}, ${res.voice.durationSec}s) created.`
      };
      newName = '';
      newRefText = '';
      newDescription = '';
      selectedFile = null;
      if (recordedPreviewUrl) {
        URL.revokeObjectURL(recordedPreviewUrl);
        recordedPreviewUrl = null;
      }
      previewVoiceSlug = res.voice.slug;
      sampleVersion += 1;
      await refreshAll();
    } catch (err) {
      createFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to create voice profile.'
      };
    } finally {
      creating = false;
    }
  }

  function startEdit(voice: F5TtsVoiceProfile) {
    editingId = voice.id;
    editName = voice.name;
    editLanguage = voice.language;
    editRefText = voice.refText;
    editDescription = voice.description;
    editSpeed = voice.defaultSpeed;
    editNfeStep = voice.defaultNfeStep;
    editCfgStrength = voice.defaultCfgStrength;
    listFeedback = null;
  }

  async function saveEdit(voiceId: string) {
    updating = true;
    listFeedback = null;
    try {
      const res = await api.updateF5TtsVoice(voiceId, {
        name: editName.trim(),
        language: editLanguage,
        refText: editRefText.trim(),
        description: editDescription.trim(),
        defaultSpeed: Number(editSpeed) || 1.0,
        defaultNfeStep: Number(editNfeStep) || 28,
        defaultCfgStrength: Number(editCfgStrength) || 2.0
      });
      editingId = null;
      listFeedback = { kind: 'ok', text: `Updated voice profile "${res.voice.name}".` };
      await refreshAll();
    } catch (err) {
      listFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to update voice profile.'
      };
    } finally {
      updating = false;
    }
  }

  async function handleDelete(voice: F5TtsVoiceProfile) {
    if (!confirm(`Delete voice profile "${voice.name}" (${voice.slug})? Its reference audio will be removed.`)) {
      return;
    }
    deletingId = voice.id;
    listFeedback = null;
    try {
      await api.deleteF5TtsVoice(voice.id);
      listFeedback = { kind: 'ok', text: `Deleted voice profile "${voice.name}".` };
      await refreshAll();
    } catch (err) {
      listFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete voice profile.'
      };
    } finally {
      deletingId = null;
    }
  }

  async function activateVoiceForZello(voice: F5TtsVoiceProfile) {
    activatingSlug = voice.slug;
    listFeedback = null;
    try {
      const updated = await api.saveTts({
        provider: 'f5_tts',
        baseUrl: backendUrl.trim() || 'http://100.71.188.56:50056',
        model: 'f5-tts-gpu',
        voice: voice.slug,
        languageType: voice.language === 'en' ? 'en' : 'id',
        f5TtsSpeed: voice.defaultSpeed,
        f5TtsNfeStep: voice.defaultNfeStep,
        f5TtsCfgStrength: voice.defaultCfgStrength,
        f5TtsRemoveSilence: ttsConfig.f5TtsRemoveSilence ?? false,
        maxChunkChars: ttsConfig.maxChunkChars ?? 450,
        stripEmoji: ttsConfig.stripEmoji ?? true,
        radioFxEnabled: ttsConfig.radioFxEnabled ?? true,
        radioNoiseLevel: ttsConfig.radioNoiseLevel ?? 0.18,
        radioEndClickEnabled: ttsConfig.radioEndClickEnabled ?? true
      });
      onConfigSaved(updated);
      listFeedback = {
        kind: 'ok',
        text: `Active Zello TTS set to F5-TTS voice "${voice.name}" (${voice.slug}).`
      };
    } catch (err) {
      listFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to activate voice profile.'
      };
    } finally {
      activatingSlug = null;
    }
  }

  function selectForPreview(voice: F5TtsVoiceProfile) {
    previewVoiceSlug = voice.slug;
    previewSpeed = voice.defaultSpeed;
    previewNfeStep = voice.defaultNfeStep;
    previewCfgStrength = voice.defaultCfgStrength;
    previewError = null;
  }

  async function runPreview(event: SubmitEvent) {
    event.preventDefault();
    if (!previewVoiceSlug || !previewText.trim()) return;
    previewLoading = true;
    previewError = null;
    previewMeta = null;
    try {
      const res = await api.previewF5TtsVoice({
        voice: previewVoiceSlug,
        text: previewText.trim(),
        speed: Number(previewSpeed) || 1.0,
        nfeStep: Number(previewNfeStep) || 28,
        cfgStrength: Number(previewCfgStrength) || 2.0,
        removeSilence: previewRemoveSilence
      });
      previewAudioSrc = `data:${res.contentType};base64,${res.audioBase64}`;
      previewMeta = `Voice: ${res.voiceSlug} · Model: ${res.modelUsed || 'f5-tts'} · ${res.latencyMs}ms${
        res.rtf !== null ? ` · RTF ${res.rtf.toFixed(3)}` : ''
      }`;
    } catch (err) {
      previewError = err instanceof Error ? err.message : 'F5-TTS preview synthesis failed.';
    } finally {
      previewLoading = false;
    }
  }

  function formatKb(bytes: number): string {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
</script>

<div class="studio-stack">
  <section class="panel" aria-label="F5-TTS GPU Server status and connection">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <AudioLines size={18} class="text-primary shrink-0" />
          <span>F5-TTS GPU Voice Studio</span>
        </h2>
        <p class="panel-desc">
          Create and manage custom F5-TTS voice cloning profiles, upload or record reference audio, test synthesis on your CUDA GPU server, and assign voices to Zello.
        </p>
      </div>
      <button
        type="button"
        class="btn btn-outline btn-compact gap-1.5"
        onclick={refreshAll}
        disabled={loading}
      >
        <RefreshCw size={14} class={loading ? 'animate-spin' : ''} />
        <span>{loading ? 'Refreshing...' : 'Refresh Status'}</span>
      </button>
    </div>

    {#if loading && !health && !healthError}
      <div class="banner banner-warn">Checking F5-TTS GPU server health and voice profiles...</div>
    {:else if healthError}
      <div class="banner banner-err" role="alert">
        GPU backend unreachable: {healthError}
      </div>
    {:else if health}
      <div class="gpu-stats-grid">
        <div class="stat-tile">
          <span class="stat-label">Accelerator</span>
          <span class="stat-value flex items-center gap-1.5">
            <Cpu size={14} class="text-primary shrink-0" />
            <span class="truncate">{health.gpuName || health.device.toUpperCase()}</span>
          </span>
        </div>
        <div class="stat-tile">
          <span class="stat-label">VRAM Usage</span>
          <span class="stat-value mono">
            {health.vramUsedMb !== null && health.vramTotalMb !== null
              ? `${health.vramUsedMb} / ${health.vramTotalMb} MB`
              : 'N/A'}
          </span>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Loaded Models</span>
          <span class="stat-value mono">
            ID: {health.models.indoReady ? 'Ready' : 'Lazy'} · EN: {health.models.enReady ? 'Ready' : 'Lazy'}
          </span>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Voice Profiles</span>
          <span class="stat-value mono">{health.voiceCount} saved</span>
        </div>
      </div>
    {/if}

    <form onsubmit={handleSaveConnection} class="form-grid two-col conn-form" autocomplete="off">
      <div class="field">
        <label for="f5-backend-url">F5-TTS Backend URL</label>
        <input
          id="f5-backend-url"
          class="input mono"
          type="text"
          placeholder="http://100.71.188.56:50056"
          bind:value={backendUrl}
        />
      </div>

      <div class="field">
        <label for="f5-backend-key">F5-TTS API Key (X-API-Key)</label>
        <div class="secret-input-row">
          <input
            id="f5-backend-key"
            class="input mono"
            type={revealKey ? 'text' : 'password'}
            autocomplete="new-password"
            placeholder={ttsConfig.provider === 'f5_tts' && ttsConfig.apiKey.configured
              ? `Saved: ${ttsConfig.apiKey.masked} (leave blank to keep)`
              : 'f5_...'}
            bind:value={backendApiKey}
          />
          <button
            type="button"
            class="btn btn-outline btn-compact gap-1.5"
            aria-pressed={revealKey}
            onclick={() => (revealKey = !revealKey)}
          >
            {#if revealKey}
              <EyeOff size={15} />
              <span>Hide</span>
            {:else}
              <Eye size={15} />
              <span>Show</span>
            {/if}
          </button>
        </div>
      </div>

      <div class="field full-span">
        {#if connFeedback}
          <div class={`banner ${connFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
            {connFeedback.text}
          </div>
        {/if}
        <div class="actions-row">
          <button type="submit" class="btn btn-primary gap-2" disabled={savingConn}>
            <Save size={15} />
            <span>{savingConn ? 'Connecting...' : 'Save & Activate F5-TTS Backend'}</span>
          </button>
        </div>
      </div>
    </form>
  </section>

  <section class="panel" aria-label="Create and upload F5-TTS voice profile">
    <div class="panel-header">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Plus size={18} class="text-primary shrink-0" />
          <span>Create Voice Profile (Upload or Record Audio)</span>
        </h3>
        <p class="panel-desc">
          Upload a clear 6 to 11 second solo voice sample (WAV, MP3, OGG, M4A, WebM) with minimal background noise. Longer clips are automatically trimmed at a silence pause to under 11.5 seconds so F5-TTS keeps crisp cadence.
        </p>
      </div>
    </div>

    <form onsubmit={handleCreateVoice} class="form-grid two-col">
      <div class="field">
        <label for="f5-new-name">Voice Profile Name</label>
        <input
          id="f5-new-name"
          class="input"
          type="text"
          placeholder="e.g. Nanas Radio Formal"
          bind:value={newName}
        />
      </div>

      <div class="field">
        <label for="f5-new-lang">Model Language</label>
        <select id="f5-new-lang" class="select" bind:value={newLanguage}>
          <option value="id">Indonesian (F5-TTS Indo v2)</option>
          <option value="en">English (F5-TTS Base EN)</option>
        </select>
      </div>

      <div class="field full-span">
        <span class="field-label">Reference Audio Clip (5 to 15 seconds recommended)</span>
        <div class="actions-row upload-row">
          <label class="btn btn-outline gap-2 file-btn">
            <Upload size={16} />
            <span>{selectedFile ? `Selected: ${selectedFile.name}` : 'Upload Audio File'}</span>
            <input type="file" accept="audio/*" onchange={handleAudioFilePick} hidden />
          </label>

          <button
            type="button"
            class="btn gap-2"
            class:btn-error={recording}
            class:btn-outline={!recording}
            onclick={toggleRecordReference}
          >
            {#if recording}
              <Square size={15} />
              <span>Stop Mic Recording</span>
            {:else}
              <Mic size={16} />
              <span>Record from Mic</span>
            {/if}
          </button>
        </div>
        {#if recordedPreviewUrl}
          <audio controls src={recordedPreviewUrl} class="audio-player mt-2"></audio>
        {/if}
      </div>

      <div class="field full-span">
        <label for="f5-new-reftext">Reference Transcript (exact text spoken in the audio)</label>
        <textarea
          id="f5-new-reftext"
          class="textarea"
          rows={3}
          placeholder="Type the exact sentence spoken in the uploaded or recorded clip..."
          bind:value={newRefText}
        ></textarea>
        <label class="checkbox-row mt-2">
          <input type="checkbox" bind:checked={newAutoTranscribe} />
          <span>Auto-transcribe with server Whisper if Reference Transcript is left blank</span>
        </label>
      </div>

      <div class="field full-span">
        <label for="f5-new-desc">Description (optional)</label>
        <input
          id="f5-new-desc"
          class="input"
          type="text"
          placeholder="Notes about tone, speaker, or best use case"
          bind:value={newDescription}
        />
      </div>

      <div class="field">
        <label for="f5-new-speed">Default Speed (0.5 to 1.6)</label>
        <input id="f5-new-speed" class="input mono" type="number" min="0.5" max="1.6" step="0.02" bind:value={newSpeed} />
      </div>

      <div class="field">
        <label for="f5-new-nfe">Default NFE Steps (8 to 64)</label>
        <input id="f5-new-nfe" class="input mono" type="number" min="8" max="64" step="2" bind:value={newNfeStep} />
      </div>

      <div class="field">
        <label for="f5-new-cfg">Default CFG Strength (0.5 to 4.0)</label>
        <input id="f5-new-cfg" class="input mono" type="number" min="0.5" max="4" step="0.1" bind:value={newCfgStrength} />
      </div>

      <div class="field full-span">
        {#if createFeedback}
          <div class={`banner ${createFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
            {createFeedback.text}
          </div>
        {/if}
        <div class="actions-row">
          <button type="submit" class="btn btn-primary gap-2" disabled={creating}>
            <Upload size={16} />
            <span>{creating ? 'Converting & Saving Voice...' : 'Upload & Create Voice Profile'}</span>
          </button>
        </div>
      </div>
    </form>
  </section>

  <section class="panel" aria-label="F5-TTS Voice Profiles Library">
    <div class="panel-header">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Volume2 size={18} class="text-primary shrink-0" />
          <span>Voice Profiles ({voices.length})</span>
        </h3>
        <p class="panel-desc">
          Play reference samples, edit transcripts or prosody defaults, test synthesis, or activate any profile for live Zello radio playback.
        </p>
      </div>
    </div>

    {#if listFeedback}
      <div class={`banner ${listFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
        {listFeedback.text}
      </div>
    {/if}

    {#if voicesError}
      <div class="banner banner-err" role="alert">{voicesError}</div>
    {:else if loading && voices.length === 0}
      <p class="field-hint">Loading voice profiles from GPU server...</p>
    {:else if voices.length === 0}
      <p class="field-hint">No voice profiles saved yet. Upload or record your first voice sample above.</p>
    {:else}
      <div class="voice-grid">
        {#each voices as voice (voice.id)}
          {@const isActiveZello = ttsConfig.provider === 'f5_tts' && ttsConfig.voice === voice.slug}
          <article class="voice-card" class:voice-card-active={isActiveZello}>
            {#if editingId === voice.id}
              <div class="form-grid two-col">
                <div class="field">
                  <label for={`edit-name-${voice.id}`}>Name</label>
                  <input id={`edit-name-${voice.id}`} class="input" type="text" bind:value={editName} />
                </div>
                <div class="field">
                  <label for={`edit-lang-${voice.id}`}>Language</label>
                  <select id={`edit-lang-${voice.id}`} class="select" bind:value={editLanguage}>
                    <option value="id">Indonesian (id)</option>
                    <option value="en">English (en)</option>
                  </select>
                </div>
                <div class="field full-span">
                  <label for={`edit-ref-${voice.id}`}>Reference Transcript</label>
                  <textarea id={`edit-ref-${voice.id}`} class="textarea" rows={2} bind:value={editRefText}></textarea>
                </div>
                <div class="field full-span">
                  <label for={`edit-desc-${voice.id}`}>Description</label>
                  <input id={`edit-desc-${voice.id}`} class="input" type="text" bind:value={editDescription} />
                </div>
                <div class="field">
                  <label for={`edit-speed-${voice.id}`}>Speed</label>
                  <input id={`edit-speed-${voice.id}`} class="input mono" type="number" min="0.5" max="1.6" step="0.02" bind:value={editSpeed} />
                </div>
                <div class="field">
                  <label for={`edit-nfe-${voice.id}`}>NFE / CFG</label>
                  <div class="dual-num">
                    <input class="input mono" type="number" min="8" max="64" step="2" bind:value={editNfeStep} aria-label="NFE steps" />
                    <input class="input mono" type="number" min="0.5" max="4" step="0.1" bind:value={editCfgStrength} aria-label="CFG strength" />
                  </div>
                </div>
                <div class="field full-span actions-row">
                  <button
                    type="button"
                    class="btn btn-primary btn-compact gap-1.5"
                    disabled={updating}
                    onclick={() => saveEdit(voice.id)}
                  >
                    <Check size={14} />
                    <span>{updating ? 'Saving...' : 'Save Changes'}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-outline btn-compact gap-1.5"
                    onclick={() => (editingId = null)}
                  >
                    <X size={14} />
                    <span>Cancel</span>
                  </button>
                </div>
              </div>
            {:else}
              <div class="voice-head">
                <div class="min-w-0">
                  <div class="voice-title-row">
                    <span class="font-semibold">{voice.name}</span>
                    <span class="tag mono">{voice.slug}</span>
                    <span class="tag mono">{voice.language.toUpperCase()}</span>
                    {#if isActiveZello}
                      <span class="tag tag-ok">Active TTS</span>
                    {/if}
                  </div>
                  {#if voice.description}
                    <p class="voice-desc">{voice.description}</p>
                  {/if}
                </div>
                <span class="mono text-xs text-secondary shrink-0">
                  {voice.durationSec.toFixed(1)}s · {formatKb(voice.fileSizeBytes)}
                </span>
              </div>

              <p class="voice-ref-text">"{voice.refText}"</p>

              <div class="voice-params mono">
                Speed {voice.defaultSpeed} · NFE {voice.defaultNfeStep} · CFG {voice.defaultCfgStrength}
              </div>

              <audio
                controls
                preload="none"
                src={api.f5TtsVoiceSampleUrl(voice.id, sampleVersion)}
                class="audio-player"
              ></audio>

              <div class="voice-actions">
                <button
                  type="button"
                  class="btn btn-primary btn-compact gap-1.5"
                  disabled={activatingSlug === voice.slug || isActiveZello}
                  onclick={() => activateVoiceForZello(voice)}
                >
                  <Check size={14} />
                  <span>{isActiveZello ? 'Active on Zello' : activatingSlug === voice.slug ? 'Activating...' : 'Use for Zello'}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-compact gap-1.5"
                  onclick={() => selectForPreview(voice)}
                >
                  <Play size={14} />
                  <span>Test Voice</span>
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-compact gap-1.5"
                  onclick={() => startEdit(voice)}
                >
                  <Pencil size={14} />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-compact gap-1.5 text-error"
                  disabled={deletingId === voice.id}
                  onclick={() => handleDelete(voice)}
                >
                  <Trash2 size={14} />
                  <span>{deletingId === voice.id ? 'Deleting...' : 'Delete'}</span>
                </button>
              </div>
            {/if}
          </article>
        {/each}
      </div>
    {/if}
  </section>

  <section class="panel" aria-label="Quick F5-TTS Synthesis Playground">
    <div class="panel-header">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Play size={18} class="text-primary shrink-0" />
          <span>Synthesis Playground</span>
        </h3>
        <p class="panel-desc">
          Preview any cloned voice profile directly in your browser and inspect real GPU latency and Real-Time Factor (RTF).
        </p>
      </div>
    </div>

    <form onsubmit={runPreview} class="form-grid two-col">
      <div class="field">
        <label for="f5-prev-voice">Voice Profile</label>
        <select id="f5-prev-voice" class="select mono" bind:value={previewVoiceSlug}>
          {#if voices.length === 0}
            <option value="">No voices available</option>
          {:else}
            {#each voices as v (v.id)}
              <option value={v.slug}>{v.name} ({v.slug} · {v.language.toUpperCase()})</option>
            {/each}
          {/if}
        </select>
      </div>

      <div class="field">
        <label for="f5-prev-speed">Speed / NFE / CFG</label>
        <div class="triple-num">
          <input id="f5-prev-speed" class="input mono" type="number" min="0.5" max="1.6" step="0.02" bind:value={previewSpeed} title="Speed" />
          <input class="input mono" type="number" min="8" max="64" step="2" bind:value={previewNfeStep} aria-label="NFE steps" title="NFE steps" />
          <input class="input mono" type="number" min="0.5" max="4" step="0.1" bind:value={previewCfgStrength} aria-label="CFG strength" title="CFG strength" />
        </div>
      </div>

      <div class="field full-span">
        <label for="f5-prev-text">Text to Synthesize</label>
        <textarea id="f5-prev-text" class="textarea" rows={3} bind:value={previewText}></textarea>
        <label class="checkbox-row mt-2">
          <input type="checkbox" bind:checked={previewRemoveSilence} />
          <span>Trim long internal silences</span>
        </label>
      </div>

      <div class="field full-span">
        {#if previewError}
          <div class="banner banner-err" role="alert">{previewError}</div>
        {/if}
        {#if previewMeta}
          <div class="banner banner-ok mono" role="status">{previewMeta}</div>
        {/if}
        {#if previewAudioSrc}
          <audio controls src={previewAudioSrc} class="audio-player mt-2"></audio>
        {/if}
        <div class="actions-row mt-2">
          <button
            type="submit"
            class="btn btn-primary gap-2"
            disabled={previewLoading || !previewVoiceSlug || !previewText.trim()}
          >
            <Play size={16} />
            <span>{previewLoading ? 'Synthesizing on GPU...' : 'Synthesize Preview'}</span>
          </button>
        </div>
      </div>
    </form>
  </section>
</div>

<style>
  .studio-stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .gpu-stats-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }

  @media (min-width: 768px) {
    .gpu-stats-grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }

  .stat-tile {
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-subtle);
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .stat-label {
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .stat-value {
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .conn-form {
    padding-top: 12px;
    border-top: 1px solid var(--border-subtle);
  }

  .field-label {
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--text-primary);
    margin-bottom: 4px;
    display: block;
  }

  .upload-row {
    margin-top: 0;
  }

  .file-btn {
    cursor: pointer;
  }

  .audio-player {
    width: 100%;
    height: 40px;
  }

  .voice-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 12px;
  }

  @media (min-width: 1024px) {
    .voice-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  .voice-card {
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 14px;
    background: var(--bg-subtle);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .voice-card-active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 5%, var(--bg-subtle));
  }

  .voice-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .voice-title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .voice-desc {
    margin: 4px 0 0;
    font-size: 0.8125rem;
    color: var(--text-secondary);
  }

  .voice-ref-text {
    margin: 0;
    font-size: 0.8125rem;
    line-height: 1.45;
    color: var(--text-primary);
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 8px 10px;
  }

  .voice-params {
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .voice-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .dual-num {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }

  .triple-num {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }
</style>
