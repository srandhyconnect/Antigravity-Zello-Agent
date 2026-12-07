<script lang="ts">
  import { Eye, EyeOff, Mic, Save } from '@lucide/svelte';
  import type {
    MaskedAppConfig,
    MaskedSttConfig,
    ServiceStatusDetail,
    VoiceIdentityConfig
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';
  import VoiceIdentitySection from './VoiceIdentitySection.svelte';

  interface Props {
    config: MaskedSttConfig;
    voiceIdentityConfig: VoiceIdentityConfig;
    status: ServiceStatusDetail | null;
    onSaved: (next: MaskedAppConfig) => void;
  }

  let { config, voiceIdentityConfig, status, onSaved }: Props = $props();

  let provider = $state<MaskedSttConfig['provider']>('groq');
  let baseUrl = $state('https://api.groq.com/openai/v1');
  let model = $state('whisper-large-v3-turbo');
  let language = $state('id');
  let prompt = $state('');
  let replaceKey = $state(false);
  let apiKey = $state('');
  let revealApiKey = $state(false);

  let saving = $state(false);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  $effect(() => {
    provider = config.provider;
    baseUrl = config.baseUrl;
    model = config.model;
    language = config.language;
    prompt = config.prompt;
  });

  function changeProvider(event: Event) {
    provider = (event.currentTarget as HTMLSelectElement).value as MaskedSttConfig['provider'];
    replaceKey = provider !== config.provider;
    apiKey = '';
    revealApiKey = false;
    baseUrl = provider === 'elevenlabs'
      ? 'https://api.elevenlabs.io/v1'
      : 'https://api.groq.com/openai/v1';
    model = provider === 'elevenlabs' ? 'scribe_v1' : 'whisper-large-v3-turbo';
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault();
    saving = true;
    feedback = null;

    const payload: Record<string, unknown> = {
      provider,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      language: language.trim(),
      prompt
    };

    const enteredApiKey = apiKey.trim();
    if (/^(https?|wss?):\/\//i.test(enteredApiKey)) {
      feedback = {
        kind: 'err',
        text: 'API key looks like a URL (possibly filled by browser autofill). Clear the field and paste the real provider API key.'
      };
      saving = false;
      return;
    }

    if (replaceKey || !config.apiKey.configured) {
      if (enteredApiKey !== '' || replaceKey) payload.apiKey = enteredApiKey;
    }

    try {
      const updated = await api.saveStt(payload);
      replaceKey = false;
      apiKey = '';
      revealApiKey = false;
      onSaved(updated);
      feedback = { kind: 'ok', text: `${provider === 'elevenlabs' ? 'ElevenLabs' : 'Groq'} STT settings saved.` };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Failed to save STT settings.' };
    } finally {
      saving = false;
    }
  }
</script>

<div class="space-y-4">
<section class="panel" aria-label="Speech to Text configuration">
  <div class="panel-header">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <Mic size={18} class="text-primary shrink-0" />
        <span>Speech-to-Text ({provider === 'elevenlabs' ? 'ElevenLabs Scribe' : 'Groq Whisper'})</span>
      </h2>
      <p class="panel-desc">Transcribes incoming Zello voice clips for Antigravity CLI or WhatsApp.</p>
    </div>
  </div>

  {#if status?.lastError}
    <div class="banner banner-err" role="alert">
      Last STT error: {status.lastError}
    </div>
  {/if}

  <form onsubmit={handleSave} class="form-grid two-col" autocomplete="off">
    <div class="field full-span">
      <label for="stt-provider">STT Provider</label>
      <select id="stt-provider" class="select" bind:value={provider} onchange={changeProvider}>
        <option value="groq">Groq Whisper</option>
        <option value="elevenlabs">ElevenLabs Scribe</option>
      </select>
    </div>

    <div class="field full-span">
      <label for="stt-api-key">{provider === 'elevenlabs' ? 'ElevenLabs API Key' : 'Groq API Key'}</label>
      {#if config.apiKey.configured && !replaceKey}
        <div class="secret-box">
          <span class="mono">Saved: {config.apiKey.masked}</span>
          <button type="button" class="btn btn-compact" onclick={() => { replaceKey = true; revealApiKey = false; }}>
            Replace API Key
          </button>
        </div>
      {:else}
        <div class="secret-input-row">
          <input
            id="stt-api-key"
            name="stt_provider_api_key"
            class="input mono"
            type={revealApiKey ? 'text' : 'password'}
            autocomplete="new-password"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore="true"
            placeholder={provider === 'elevenlabs' ? 'ElevenLabs API key' : 'gsk_...'}
            bind:value={apiKey}
          />
          <button
            type="button"
            class="btn btn-outline btn-compact secret-reveal gap-1.5"
            aria-pressed={revealApiKey}
            onclick={() => (revealApiKey = !revealApiKey)}
          >
            {#if revealApiKey}
              <EyeOff size={15} />
              <span>Hide</span>
            {:else}
              <Eye size={15} />
              <span>Show</span>
            {/if}
          </button>
        </div>
        {#if config.apiKey.configured}
          <button type="button" class="btn btn-compact cancel-link" onclick={() => { replaceKey = false; apiKey = ''; revealApiKey = false; }}>
            Keep Saved Key
          </button>
        {/if}
      {/if}
      <p class="field-hint">
        Switching providers clears the previous key. Saved keys stay masked; use Show key only to reveal the key currently being entered.
      </p>
    </div>

    <div class="field">
      <label for="stt-model">{provider === 'elevenlabs' ? 'Scribe Model' : 'Whisper Model'}</label>
      {#if provider === 'elevenlabs'}
        <input id="stt-model" class="input mono" bind:value={model} placeholder="scribe_v1" />
      {:else}
        <select id="stt-model" class="select mono" bind:value={model}>
          <option value="whisper-large-v3-turbo">whisper-large-v3-turbo</option>
          <option value="whisper-large-v3">whisper-large-v3</option>
        </select>
      {/if}
    </div>

    <div class="field">
      <label for="stt-language">Primary Language</label>
      <select id="stt-language" class="select" bind:value={language}>
        <option value="id">Indonesian (id)</option>
        <option value="en">English (en)</option>
        <option value="auto">Auto-detect</option>
      </select>
    </div>

    <div class="field full-span">
      <label for="stt-base-url">API Base URL</label>
      <input
        id="stt-base-url"
        class="input mono"
        type="url"
        placeholder={provider === 'elevenlabs' ? 'https://api.elevenlabs.io/v1' : 'https://api.groq.com/openai/v1'}
        bind:value={baseUrl}
      />
    </div>

    {#if provider === 'groq'}
      <div class="field full-span">
        <label for="groq-prompt">Optional Vocabulary Prompt</label>
        <input
          id="groq-prompt"
          class="input"
          type="text"
          placeholder="Optional names, technical terms, or Indonesian spelling hints"
          bind:value={prompt}
        />
      </div>
    {/if}

    <div class="field full-span">
      {#if feedback}
        <div class={`banner ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
          {feedback.text}
        </div>
      {/if}

      <div class="actions-row">
        <button type="submit" class="btn btn-primary gap-2" disabled={saving}>
          <Save size={16} />
          <span>{saving ? 'Saving STT Config...' : 'Save STT Config'}</span>
        </button>
      </div>
    </div>
  </form>
</section>

<VoiceIdentitySection config={voiceIdentityConfig} {onSaved} />
</div>

<style>
  .cancel-link {
    align-self: flex-start;
  }

  .secret-reveal {
    min-height: 44px;
    flex-shrink: 0;
  }
</style>
