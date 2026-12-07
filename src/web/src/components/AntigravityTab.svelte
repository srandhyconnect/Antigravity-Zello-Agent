<script lang="ts">
  import {
    Bot,
    Copy,
    Eye,
    EyeOff,
    KeyRound,
    Plug,
    Radio,
    RotateCcw,
    Save,
    Send,
    Terminal
  } from '@lucide/svelte';
  import type {
    AntigravityVoiceMode,
    MaskedAntigravityConfig,
    MaskedAppConfig,
    ServiceStatusDetail
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';
  import RichTextEditor from './RichTextEditor.svelte';

  const GEMINI_LIVE_VOICES = [
    'Aoede',
    'Puck',
    'Charon',
    'Kore',
    'Fenrir',
    'Leda',
    'Orus',
    'Zephyr'
  ];

  interface Props {
    config: MaskedAntigravityConfig;
    status: ServiceStatusDetail | null;
    onSaved: (next: MaskedAppConfig) => void;
  }

  let { config, status, onSaved }: Props = $props();

  let enabled = $state(false);
  let voiceMode = $state<AntigravityVoiceMode>('pipeline');
  let endpoint = $state('http://host.docker.internal:8787/v1/chat');
  let conversationId = $state('');
  let model = $state('');
  let voiceSystemPrompt = $state('');
  let timeoutSec = $state(90);
  let disableWhatsAppWhenActive = $state(true);

  let replaceSecret = $state(false);
  let bridgeSecret = $state('');
  let revealSecret = $state(false);

  let replaceGeminiKey = $state(false);
  let geminiLiveApiKey = $state('');
  let revealGeminiKey = $state(false);
  let geminiLiveBaseUrl = $state(
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
  );
  let geminiLiveModel = $state('gemini-2.5-flash-native-audio-preview-12-2025');
  let geminiLiveVoice = $state('Aoede');
  let enableAsyncCodingTasks = $state(true);
  let notifyOnTaskComplete = $state(true);

  let saving = $state(false);
  let resetting = $state(false);
  let autoConnecting = $state(false);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  let testPrompt = $state('Halo, tes koneksi Antigravity CLI lewat Antigravity-Zello-Agent.');
  let testSpeak = $state(false);
  let testing = $state(false);
  let testResult = $state<{
    reply: string;
    latencyMs: number;
    conversationId: string | null;
    audioBase64?: string;
    contentType?: string;
    toolCalls?: Array<{ name: string; args: Record<string, unknown>; result: unknown }>;
  } | null>(null);
  let testError = $state<string | null>(null);
  let copiedCmd = $state(false);

  $effect(() => {
    enabled = config.enabled;
    voiceMode = config.voiceMode || 'pipeline';
    endpoint = config.endpoint;
    conversationId = config.conversationId;
    model = config.model;
    voiceSystemPrompt = config.voiceSystemPrompt;
    timeoutSec = config.timeoutSec;
    disableWhatsAppWhenActive = config.disableWhatsAppWhenActive;
    geminiLiveBaseUrl =
      config.geminiLiveBaseUrl ||
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
    geminiLiveModel = config.geminiLiveModel || 'gemini-2.5-flash-native-audio-preview-12-2025';
    geminiLiveVoice = config.geminiLiveVoice || 'Aoede';
    enableAsyncCodingTasks = config.enableAsyncCodingTasks ?? true;
    notifyOnTaskComplete = config.notifyOnTaskComplete ?? true;
  });

  function generateSecret() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    replaceSecret = true;
    bridgeSecret = `agy_${hex}`;
    revealSecret = true;
  }

  async function copyHostCommand() {
    const secretPlaceholder = bridgeSecret.trim() || '<YOUR_BRIDGE_SECRET>';
    const cmd = `AGY_BRIDGE_HOST=172.17.0.1 AGY_BRIDGE_PORT=8787 AGY_BRIDGE_SECRET="${secretPlaceholder}" AGENT_BASE_URL="http://127.0.0.1:3000" bun run scripts/agy-bridge.ts`;
    try {
      await navigator.clipboard.writeText(cmd);
      copiedCmd = true;
      setTimeout(() => (copiedCmd = false), 2000);
    } catch {
      // Ignore clipboard failures on non-HTTPS origins
    }
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault();
    feedback = null;

    if (!endpoint.trim()) {
      feedback = { kind: 'err', text: 'Enter the Antigravity Bridge endpoint URL before saving.' };
      return;
    }

    const enteredSecret = bridgeSecret.trim();
    if (/^(https?|wss?):\/\//i.test(enteredSecret)) {
      feedback = { kind: 'err', text: 'Bridge secret cannot be a URL.' };
      return;
    }

    const enteredGeminiKey = geminiLiveApiKey.trim();
    if (/^(https?|wss?):\/\//i.test(enteredGeminiKey)) {
      feedback = { kind: 'err', text: 'Gemini Live API key cannot be a URL.' };
      return;
    }

    saving = true;
    const payload: Record<string, unknown> = {
      enabled,
      voiceMode,
      endpoint: endpoint.trim(),
      conversationId: conversationId.trim(),
      model: model.trim(),
      voiceSystemPrompt: voiceSystemPrompt.trim(),
      timeoutSec: Math.min(300, Math.max(10, Number(timeoutSec) || 90)),
      disableWhatsAppWhenActive,
      geminiLiveBaseUrl: geminiLiveBaseUrl.trim(),
      geminiLiveModel: geminiLiveModel.trim(),
      geminiLiveVoice: geminiLiveVoice.trim(),
      enableAsyncCodingTasks,
      notifyOnTaskComplete
    };

    if (enteredSecret || replaceSecret || !config.bridgeSecret.configured) {
      payload.bridgeSecret = enteredSecret;
    }
    if (enteredGeminiKey || replaceGeminiKey) {
      payload.geminiLiveApiKey = enteredGeminiKey;
    }

    try {
      const updated = await api.saveAntigravity(payload);
      replaceSecret = false;
      bridgeSecret = '';
      revealSecret = false;
      replaceGeminiKey = false;
      geminiLiveApiKey = '';
      revealGeminiKey = false;
      onSaved(updated);
      feedback = {
        kind: 'ok',
        text: enabled
          ? 'Antigravity CLI bridge mode saved and activated.'
          : 'Antigravity CLI bridge settings saved (currently disabled).'
      };
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save Antigravity settings.'
      };
    } finally {
      saving = false;
    }
  }

  async function handleResetSession() {
    resetting = true;
    feedback = null;
    try {
      const updated = await api.resetAntigravitySession();
      onSaved(updated);
      feedback = {
        kind: 'ok',
        text: 'Antigravity conversation session cleared. Next Zello turn starts a fresh conversation.'
      };
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to reset conversation session.'
      };
    } finally {
      resetting = false;
    }
  }

  async function handleAutoConnect() {
    autoConnecting = true;
    feedback = null;
    try {
      const res = await api.autoConnectSandbox();
      onSaved(res.config);
      replaceSecret = false;
      bridgeSecret = '';
      feedback = res.terminalStatus.bridgeReachable
        ? {
            kind: 'ok',
            text: `Auto-connected to sandbox bridge (${res.config.antigravity.endpoint}).`
          }
        : {
            kind: 'err',
            text: `Synced sandbox config (${res.config.antigravity.endpoint}), but bridge is still offline: ${res.terminalStatus.bridgeError || 'connection refused'}`
          };
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Auto-connect failed.'
      };
    } finally {
      autoConnecting = false;
    }
  }

  async function handleTest(event: SubmitEvent) {
    event.preventDefault();
    testing = true;
    testError = null;
    testResult = null;
    try {
      const res = await api.testAntigravity(testPrompt, testSpeak);
      testResult = res;
      if (res.conversationId) {
        conversationId = res.conversationId;
      }
    } catch (err) {
      testError = err instanceof Error ? err.message : 'Antigravity Bridge test failed.';
    } finally {
      testing = false;
    }
  }
</script>

<div class="space-y-4">
  <section class="panel" aria-label="Antigravity CLI bridge configuration">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <Bot size={18} class="text-primary shrink-0" />
          <span>Antigravity CLI Bridge</span>
        </h2>
        <p class="panel-desc">
          Route Zello voice directly to your host Antigravity CLI agent and speak replies back over Zello.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          onclick={handleAutoConnect}
          disabled={autoConnecting || saving}
        >
          <Plug size={14} />
          <span>{autoConnecting ? 'Pairing...' : 'Auto-Connect Sandbox'}</span>
        </button>
        <span class={`badge badge-sm ${enabled ? 'badge-success' : 'badge-ghost'}`}>
          {enabled ? 'Active Agent Mode' : 'Standby'}
        </span>
      </div>
    </div>

    {#if status?.lastError}
      <div class="banner banner-err" role="alert">
        Last Antigravity error: {status.lastError}
      </div>
    {/if}

    <form onsubmit={handleSave} class="form-grid two-col" autocomplete="off">
      <div class="field full-span">
        <label class="checkbox-row">
          <input type="checkbox" class="toggle toggle-primary toggle-sm" bind:checked={enabled} />
          <span class="font-medium">Enable Antigravity Voice Agent Mode</span>
        </label>
      </div>

      <div class="field full-span">
        <label for="agy-voice-mode">Voice Engine Architecture</label>
        <select id="agy-voice-mode" class="select select-bordered" bind:value={voiceMode}>
          <option value="gemini_live_agent">
            Gemini Live Native Audio Agent (Fastest, Audio-to-Audio + Antigravity Coding Tools)
          </option>
          <option value="pipeline">
            Streaming Pipeline (Zello -> STT -> Antigravity stream-json -> Sentence TTS -> Zello)
          </option>
        </select>
        <p class="field-hint">
          {#if voiceMode === 'gemini_live_agent'}
            Zello audio goes straight into Google Gemini Live Native Audio for sub-2s replies, while coding, Dokploy, SSH Vault, and memory actions invoke Antigravity CLI tools automatically.
          {:else}
            Uses configured STT + warm persistent Antigravity stream-json + sentence-by-sentence TTS playback.
          {/if}
        </p>
      </div>

      {#if voiceMode === 'gemini_live_agent'}
        <div class="field full-span p-3.5 rounded-xl bg-base-200/70 border border-base-300 space-y-3">
          <div class="flex items-center gap-2 text-sm font-semibold">
            <Radio size={15} class="text-primary" />
            <span>Gemini Live Native Audio Front-End</span>
          </div>

          <div class="form-grid two-col">
            <div class="field full-span">
              <label for="agy-gemini-key">Gemini Live API Key (Optional if already saved in TTS tab)</label>
              {#if config.geminiLiveApiKey.configured && !replaceGeminiKey}
                <div class="secret-box">
                  <span class="mono">Saved: {config.geminiLiveApiKey.masked}</span>
                  <button
                    type="button"
                    class="btn btn-compact btn-outline"
                    onclick={() => {
                      replaceGeminiKey = true;
                      revealGeminiKey = false;
                    }}
                  >
                    Replace Key
                  </button>
                </div>
              {:else}
                <div class="secret-input-row">
                  <input
                    id="agy-gemini-key"
                    name="agy_gemini_live_key"
                    class="input input-bordered mono"
                    type={revealGeminiKey ? 'text' : 'password'}
                    autocomplete="new-password"
                    placeholder="AIza... (leave empty to reuse Google Gemini TTS key)"
                    bind:value={geminiLiveApiKey}
                  />
                  <button
                    type="button"
                    class="btn btn-outline btn-compact gap-1.5"
                    onclick={() => (revealGeminiKey = !revealGeminiKey)}
                  >
                    {#if revealGeminiKey}
                      <EyeOff size={15} />
                      <span>Hide</span>
                    {:else}
                      <Eye size={15} />
                      <span>Show</span>
                    {/if}
                  </button>
                </div>
              {/if}
            </div>

            <div class="field">
              <label for="agy-gemini-model">Gemini Live Model</label>
              <input
                id="agy-gemini-model"
                class="input input-bordered mono"
                type="text"
                bind:value={geminiLiveModel}
              />
            </div>

            <div class="field">
              <label for="agy-gemini-voice">Voice</label>
              <select id="agy-gemini-voice" class="select select-bordered" bind:value={geminiLiveVoice}>
                {#each GEMINI_LIVE_VOICES as v (v)}
                  <option value={v}>{v}</option>
                {/each}
              </select>
            </div>

            <div class="field full-span space-y-2">
              <label class="checkbox-row">
                <input type="checkbox" bind:checked={enableAsyncCodingTasks} />
                <span>Enable non-blocking background coding jobs (Gemini Live confirms immediately while Antigravity codes)</span>
              </label>
              <label class="checkbox-row">
                <input type="checkbox" bind:checked={notifyOnTaskComplete} />
                <span>Automatically announce completed background coding job results over Zello</span>
              </label>
            </div>
          </div>

          <p class="field-hint m-0">
            Persona, speaking style, and long-term memories are configured in the <strong>Soul & Memory</strong> tab.
          </p>
        </div>
      {/if}

      <div class="section-divider">
        <span class="section-divider-title">Host Bridge Connection</span>
      </div>

      <div class="field full-span">
        <label class="checkbox-row">
          <input type="checkbox" bind:checked={disableWhatsAppWhenActive} />
          <span>Pause WhatsApp Baileys bridge while Antigravity mode is active</span>
        </label>
        <p class="field-hint">
          Leave unchecked so you can chat directly with this Radio Coordinator from both WhatsApp and Zello simultaneously.
        </p>
      </div>

      <div class="field full-span">
        <label for="agy-endpoint">Host Bridge Endpoint URL</label>
        <input
          id="agy-endpoint"
          class="input input-bordered mono"
          type="url"
          placeholder="http://host.docker.internal:8787/v1/chat"
          bind:value={endpoint}
        />
        <p class="field-hint">
          From Dokploy Docker containers, point to the host gateway (for example <span class="mono">http://172.17.0.1:8787/v1/chat</span> or <span class="mono">http://host.docker.internal:8787/v1/chat</span>).
        </p>
      </div>

      <div class="field full-span">
        <label for="agy-secret">Shared Bridge Secret (Bearer Token)</label>
        {#if config.bridgeSecret.configured && !replaceSecret}
          <div class="secret-box">
            <span class="mono">Saved: {config.bridgeSecret.masked}</span>
            <div class="secret-actions">
              <button
                type="button"
                class="btn btn-compact btn-outline"
                onclick={() => {
                  replaceSecret = true;
                  revealSecret = false;
                }}
              >
                Replace Secret
              </button>
            </div>
          </div>
        {:else}
          <div class="secret-input-row">
            <input
              id="agy-secret"
              name="agy_bridge_secret"
              class="input input-bordered mono"
              type={revealSecret ? 'text' : 'password'}
              autocomplete="new-password"
              placeholder="agy_..."
              bind:value={bridgeSecret}
            />
            <button
              type="button"
              class="btn btn-outline btn-compact gap-1.5"
              aria-pressed={revealSecret}
              onclick={() => (revealSecret = !revealSecret)}
            >
              {#if revealSecret}
                <EyeOff size={15} />
                <span>Hide</span>
              {:else}
                <Eye size={15} />
                <span>Show</span>
              {/if}
            </button>
            <button
              type="button"
              class="btn btn-outline btn-compact gap-1.5"
              onclick={generateSecret}
              title="Generate a random 48-character secret"
            >
              <KeyRound size={15} />
              <span>Generate</span>
            </button>
          </div>
          {#if config.bridgeSecret.configured}
            <button
              type="button"
              class="btn btn-compact btn-ghost self-start"
              onclick={() => {
                replaceSecret = false;
                bridgeSecret = '';
                revealSecret = false;
              }}
            >
              Keep Saved Secret
            </button>
          {/if}
        {/if}
        <p class="field-hint">
          Used both to authenticate prompts to <span class="mono">agy-bridge.ts</span> and to authorize zero-exposure <span class="mono">agy-vault.ts</span> broker calls.
        </p>
      </div>

      <div class="section-divider">
        <span class="section-divider-title">Session &amp; Voice Instructions</span>
      </div>

      <div class="field">
        <label for="agy-conversation">Active Conversation ID (Auto-updated)</label>
        <div class="secret-input-row">
          <input
            id="agy-conversation"
            class="input input-bordered mono"
            type="text"
            placeholder="Blank starts a new session"
            bind:value={conversationId}
          />
          <button
            type="button"
            class="btn btn-outline btn-compact gap-1.5"
            onclick={handleResetSession}
            disabled={resetting}
          >
            <RotateCcw size={14} />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <div class="field">
        <label for="agy-model">Model Override (Optional)</label>
        <input
          id="agy-model"
          class="input input-bordered mono"
          type="text"
          placeholder="Leave blank for agy default"
          bind:value={model}
        />
      </div>

      <div class="field">
        <label for="agy-timeout">Response Timeout (Seconds)</label>
        <input
          id="agy-timeout"
          class="input input-bordered mono"
          type="number"
          min="10"
          max="300"
          step="5"
          bind:value={timeoutSec}
        />
      </div>

      <div class="field full-span">
        <label for="agy-voice-prompt">Voice Bridge System Instructions</label>
        <RichTextEditor
          id="agy-voice-prompt"
          rows={4}
          placeholder="Guide how Antigravity CLI structures spoken responses over Zello..."
          bind:value={voiceSystemPrompt}
        />
        <p class="field-hint">
          Guides Antigravity CLI to reply concisely for spoken Zello playback without raw tables or code blocks.
        </p>
      </div>

      <div class="field full-span">
        {#if feedback}
          <div class={`banner ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
            {feedback.text}
          </div>
        {/if}

        <div class="actions-row">
          <button type="submit" class="btn btn-primary gap-2" disabled={saving}>
            <Save size={16} />
            <span>{saving ? 'Saving Bridge Config...' : 'Save Antigravity Config'}</span>
          </button>
        </div>
      </div>
    </form>
  </section>

  <section class="panel" aria-label="Test Antigravity CLI bridge">
    <div class="panel-header">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Send size={17} class="text-primary shrink-0" />
          <span>Test Antigravity Bridge</span>
        </h3>
        <p class="panel-desc">Send a prompt to the configured host bridge and inspect the spoken reply.</p>
      </div>
    </div>

    <form onsubmit={handleTest} class="form-grid">
      <div class="field">
        <label for="agy-test-prompt">Test Prompt</label>
        <RichTextEditor
          id="agy-test-prompt"
          rows={3}
          placeholder="Enter a test message to send to Antigravity CLI..."
          bind:value={testPrompt}
        />
      </div>

      <label class="checkbox-row">
        <input type="checkbox" bind:checked={testSpeak} />
        <span>Also enqueue the reply through TTS and broadcast to Zello</span>
      </label>

      {#if testError}
        <div class="banner banner-err" role="alert">{testError}</div>
      {/if}
      {#if testResult}
        <div class="banner banner-ok space-y-2" role="status">
          <div class="text-xs mono opacity-75">
            Latency: {testResult.latencyMs}ms{testResult.conversationId ? ` | Session: ${testResult.conversationId}` : ''}
          </div>
          <p class="m-0 text-sm whitespace-pre-wrap">{testResult.reply}</p>
          {#if testResult.toolCalls && testResult.toolCalls.length > 0}
            <div class="flex flex-wrap gap-1.5 pt-1">
              {#each testResult.toolCalls as tc}
                <span class="badge badge-xs badge-primary mono">Tool: {tc.name}</span>
              {/each}
            </div>
          {/if}
          {#if testResult.audioBase64}
            <audio
              controls
              class="w-full h-9"
              src={`data:${testResult.contentType || 'audio/wav'};base64,${testResult.audioBase64}`}
            ></audio>
          {/if}
        </div>
      {/if}

      <div class="actions-row">
        <button type="submit" class="btn btn-outline gap-2" disabled={testing}>
          <Send size={15} />
          <span>{testing ? 'Waiting for Antigravity...' : 'Send Test Prompt'}</span>
        </button>
      </div>
    </form>
  </section>

  <section class="panel" aria-label="Host bridge daemon setup">
    <div class="panel-header">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Terminal size={17} class="text-primary shrink-0" />
          <span>Host Server Setup (agy-bridge)</span>
        </h3>
        <p class="panel-desc">Run this lightweight daemon on the host where Antigravity CLI is logged in.</p>
      </div>
      <button type="button" class="btn btn-compact btn-outline gap-1.5" onclick={copyHostCommand}>
        <Copy size={14} />
        <span>{copiedCmd ? 'Copied' : 'Copy Command'}</span>
      </button>
    </div>

    <pre class="p-3 rounded-lg bg-base-200 border border-base-300 text-xs mono overflow-x-auto m-0">AGY_BRIDGE_HOST=172.17.0.1 \
AGY_BRIDGE_PORT=8787 \
AGY_BRIDGE_SECRET="&lt;YOUR_BRIDGE_SECRET&gt;" \
AGENT_BASE_URL="http://127.0.0.1:3000" \
bun run scripts/agy-bridge.ts</pre>
  </section>
</div>
