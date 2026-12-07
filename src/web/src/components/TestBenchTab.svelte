<script lang="ts">
  import { MessageSquare, Mic, Play, Radio, Send, Square, Upload, Volume2 } from '@lucide/svelte';
  import type { BridgeSnapshot } from '../../../shared/types.js';
  import { api } from '../lib/api.js';
  import RichTextEditor from './RichTextEditor.svelte';

  interface Props {
    snapshot: BridgeSnapshot | null;
  }

  let { snapshot }: Props = $props();

  // Test TTS state
  let ttsText = $state('Halo, ini tes suara dari Antigravity-Zello-Agent ke channel Zello.');
  let ttsLoading = $state(false);
  let ttsError = $state<string | null>(null);
  let ttsAudioSrc = $state<string | null>(null);
  let ttsSummary = $state<string | null>(null);

  // Test STT state
  let sttLoading = $state(false);
  let sttError = $state<string | null>(null);
  let sttResult = $state<{ text: string; latencyMs: number } | null>(null);
  let recording = $state(false);
  let mediaRecorder: MediaRecorder | null = null;
  let recordedChunks: Blob[] = [];

  // Test WhatsApp state
  let waText = $state('Tes koneksi dari Antigravity-Zello-Agent.');
  let waLoading = $state(false);
  let waError = $state<string | null>(null);
  let waResult = $state<string | null>(null);

  // Test Telegram state
  let tgText = $state('Tes koneksi Telegram Bot dari Antigravity-Zello-Agent.');
  let tgLoading = $state(false);
  let tgError = $state<string | null>(null);
  let tgResult = $state<string | null>(null);

  async function runTts(broadcastToZello: boolean) {
    ttsLoading = true;
    ttsError = null;
    ttsSummary = null;
    try {
      const res = await api.testTts(ttsText, broadcastToZello);
      ttsAudioSrc = `data:${res.contentType};base64,${res.audioBase64}`;
      ttsSummary = broadcastToZello
        ? `Generated in ${res.latencyMs}ms and broadcast to Zello (${((res.broadcastedMs ?? 0) / 1000).toFixed(1)}s audio).`
        : `Generated in ${res.latencyMs}ms. Preview ready below.`;
    } catch (err) {
      ttsError = err instanceof Error ? err.message : 'TTS test failed.';
    } finally {
      ttsLoading = false;
    }
  }

  async function handleFileSelect(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    await uploadForStt(file);
    input.value = '';
  }

  async function uploadForStt(file: File) {
    sttLoading = true;
    sttError = null;
    sttResult = null;
    try {
      sttResult = await api.testStt(file);
    } catch (err) {
      sttError = err instanceof Error ? err.message : 'STT transcription test failed.';
    } finally {
      sttLoading = false;
    }
  }

  async function toggleMicRecording() {
    if (recording && mediaRecorder) {
      mediaRecorder.stop();
      recording = false;
      return;
    }

    sttError = null;
    sttResult = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordedChunks = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorder = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunks.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const mime = recorder.mimeType || 'audio/webm';
        const blob = new Blob(recordedChunks, { type: mime });
        const ext = mime.includes('mp4') ? 'm4a' : 'webm';
        const file = new File([blob], `mic-test.${ext}`, { type: mime });
        await uploadForStt(file);
      };

      recorder.start();
      recording = true;
    } catch (err) {
      sttError = err instanceof Error ? err.message : 'Microphone permission denied or unavailable.';
    }
  }

  async function runWhatsAppTest(event: SubmitEvent) {
    event.preventDefault();
    waLoading = true;
    waError = null;
    waResult = null;
    try {
      const res = await api.testWhatsApp(waText);
      waResult = `Message sent to ${res.targetJid} (ID: ${res.messageId || 'ok'}).`;
    } catch (err) {
      waError = err instanceof Error ? err.message : 'Failed to send WhatsApp test message.';
    } finally {
      waLoading = false;
    }
  }

  async function runTelegramTest(event: SubmitEvent) {
    event.preventDefault();
    tgLoading = true;
    tgError = null;
    tgResult = null;
    try {
      const res = await api.testTelegram(tgText);
      tgResult = `Message sent to Telegram chat ${res.targetChatId} (ID: ${res.messageId || 'ok'}).`;
    } catch (err) {
      tgError = err instanceof Error ? err.message : 'Failed to send Telegram test message.';
    } finally {
      tgLoading = false;
    }
  }
</script>

<div class="bench-stack">
  <section class="panel" aria-label="Test TTS and Zello playback">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <Volume2 size={18} class="text-primary shrink-0" />
          <span>1. Test TTS &amp; Zello Broadcast</span>
        </h2>
        <p class="panel-desc">Verify configured TTS audio quality in your browser or transmit directly to Zello.</p>
      </div>
    </div>

    <div class="field">
      <label for="test-tts-text">Sample Text</label>
      <RichTextEditor
        id="test-tts-text"
        rows={4}
        placeholder="Type text to synthesize with the configured TTS provider..."
        bind:value={ttsText}
      />
    </div>

    <div class="actions-row">
      <button type="button" class="btn btn-primary gap-2" onclick={() => runTts(false)} disabled={ttsLoading}>
        <Play size={16} />
        <span>{ttsLoading ? 'Generating Audio...' : 'Preview TTS in Browser'}</span>
      </button>
      <button
        type="button"
        class="btn btn-outline gap-2"
        onclick={() => runTts(true)}
        disabled={ttsLoading || snapshot?.zello.state !== 'connected'}
      >
        <Radio size={16} />
        <span>Generate &amp; Broadcast to Zello</span>
      </button>
    </div>

    {#if ttsError}
      <div class="banner banner-err" role="alert">{ttsError}</div>
    {/if}
    {#if ttsSummary}
      <div class="banner banner-ok" role="status">{ttsSummary}</div>
    {/if}
    {#if ttsAudioSrc}
      <div class="audio-wrap">
        <audio controls src={ttsAudioSrc} class="audio-player"></audio>
      </div>
    {/if}
  </section>

  <section class="panel" aria-label="Test STT transcription">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <Mic size={18} class="text-primary shrink-0" />
          <span>2. Test STT Transcription</span>
        </h2>
        <p class="panel-desc">Record from your MacBook microphone or upload a short audio clip (WAV, MP3, OGG, M4A, WebM).</p>
      </div>
    </div>

    <div class="actions-row stt-actions">
      <button
        type="button"
        class="btn gap-2"
        class:btn-error={recording}
        class:btn-outline={!recording}
        onclick={toggleMicRecording}
        disabled={sttLoading}
      >
        {#if recording}
          <Square size={15} />
          <span>Stop Recording &amp; Transcribe</span>
        {:else}
          <Mic size={16} />
          <span>Record Mic Clip</span>
        {/if}
      </button>

      <label class="btn btn-outline file-btn gap-2">
        <Upload size={16} />
        <span>Upload Audio File</span>
        <input type="file" accept="audio/*" onchange={handleFileSelect} disabled={sttLoading} hidden />
      </label>
    </div>

    {#if sttLoading}
      <div class="banner banner-warn">Transcribing audio via the selected STT provider...</div>
    {/if}
    {#if sttError}
      <div class="banner banner-err" role="alert">{sttError}</div>
    {/if}
    {#if sttResult}
      <div class="banner banner-ok" role="status">
        <strong>Transcript ({sttResult.latencyMs}ms):</strong> {sttResult.text || '(no speech detected)'}
      </div>
    {/if}
  </section>

  <section class="panel" aria-label="Test WhatsApp outbound message">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <MessageSquare size={18} class="text-primary shrink-0" />
          <span>3. Send Test Message to WhatsApp AI Agent</span>
        </h2>
        <p class="panel-desc">Sends a direct text message to the configured target AI Agent JID to test end-to-end replies.</p>
      </div>
    </div>

    <form onsubmit={runWhatsAppTest} class="form-grid">
      <div class="field">
        <label for="test-wa-text">Message Text</label>
        <RichTextEditor
          id="test-wa-text"
          rows={3}
          placeholder="Type a message to send to your configured WhatsApp AI Agent..."
          bind:value={waText}
        />
      </div>

      {#if waError}
        <div class="banner banner-err" role="alert">{waError}</div>
      {/if}
      {#if waResult}
        <div class="banner banner-ok" role="status">{waResult}</div>
      {/if}

      <div class="actions-row">
        <button
          type="submit"
          class="btn btn-primary gap-2"
          disabled={waLoading || snapshot?.whatsapp.state !== 'connected'}
        >
          <Send size={15} />
          <span>{waLoading ? 'Sending...' : 'Send Test WhatsApp Message'}</span>
        </button>
      </div>
    </form>
  </section>

  <section class="panel" aria-label="Test Telegram Bot outbound message">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <Send size={18} class="text-primary shrink-0" />
          <span>4. Send Test Message to Telegram Bot</span>
        </h2>
        <p class="panel-desc">Sends a direct test message to your configured Telegram Primary Target Chat ID (or first Allowed Chat ID).</p>
      </div>
    </div>

    <form onsubmit={runTelegramTest} class="form-grid">
      <div class="field">
        <label for="test-tg-text">Message Text</label>
        <RichTextEditor
          id="test-tg-text"
          rows={3}
          placeholder="Type a message to send via your Telegram Bot..."
          bind:value={tgText}
        />
      </div>

      {#if tgError}
        <div class="banner banner-err" role="alert">{tgError}</div>
      {/if}
      {#if tgResult}
        <div class="banner banner-ok" role="status">{tgResult}</div>
      {/if}

      <div class="actions-row">
        <button
          type="submit"
          class="btn btn-primary gap-2"
          disabled={tgLoading || snapshot?.telegram.state !== 'connected'}
        >
          <Send size={15} />
          <span>{tgLoading ? 'Sending...' : 'Send Test Telegram Message'}</span>
        </button>
      </div>
    </form>
  </section>
</div>

<style>
  .bench-stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .audio-wrap {
    margin-top: 12px;
  }

  .audio-player {
    width: 100%;
  }

  .stt-actions {
    margin-top: 0;
  }

  .file-btn {
    cursor: pointer;
  }
</style>
