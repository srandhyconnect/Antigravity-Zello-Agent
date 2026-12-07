<script lang="ts">
  import { PlugZap, Radio, RefreshCw, Save } from '@lucide/svelte';
  import type { MaskedAppConfig, MaskedZelloConfig, ServiceStatusDetail } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    config: MaskedZelloConfig;
    status: ServiceStatusDetail | null;
    onSaved: (next: MaskedAppConfig) => void;
  }

  let { config, status, onSaved }: Props = $props();

  let enabled = $state(false);
  let mode = $state<'consumer' | 'work'>('consumer');
  let endpoint = $state('wss://zello.io/ws');
  let username = $state('');
  let channel = $state('');
  let issuer = $state('');
  let allowedSpeakers = $state('');
  let minInboundMs = $state(500);
  let maxInboundSeconds = $state(120);

  let replacePassword = $state(false);
  let password = $state('');
  let replacePrivateKey = $state(false);
  let privateKey = $state('');
  let replaceAuthToken = $state(false);
  let authToken = $state('');

  let saving = $state(false);
  let busyAction = $state(false);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  $effect(() => {
    enabled = config.enabled;
    mode = config.mode;
    endpoint = config.endpoint;
    username = config.username;
    channel = config.channel;
    issuer = config.issuer;
    allowedSpeakers = config.allowedSpeakers;
    minInboundMs = config.minInboundMs;
    maxInboundSeconds = config.maxInboundSeconds;
  });

  function handleModeChange(nextMode: 'consumer' | 'work') {
    mode = nextMode;
    if (nextMode === 'consumer' && endpoint.includes('zellowork.io')) {
      endpoint = 'wss://zello.io/ws';
    } else if (nextMode === 'work' && endpoint === 'wss://zello.io/ws') {
      endpoint = 'wss://zellowork.io/ws/yournetwork';
    }
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault();
    saving = true;
    feedback = null;

    const payload: Record<string, unknown> = {
      enabled,
      mode,
      endpoint: endpoint.trim(),
      username: username.trim(),
      channel: channel.trim(),
      issuer: issuer.trim(),
      allowedSpeakers: allowedSpeakers.trim(),
      minInboundMs: Number(minInboundMs) || 500,
      maxInboundSeconds: Number(maxInboundSeconds) || 120
    };

    if (replacePassword || !config.password.configured) {
      if (password !== '' || replacePassword) payload.password = password;
    }
    if (replacePrivateKey || !config.privateKey.configured) {
      if (privateKey !== '' || replacePrivateKey) payload.privateKey = privateKey;
    }
    if (replaceAuthToken || !config.authToken.configured) {
      if (authToken !== '' || replaceAuthToken) payload.authToken = authToken;
    }

    try {
      const updated = await api.saveZello(payload);
      replacePassword = false;
      password = '';
      replacePrivateKey = false;
      privateKey = '';
      replaceAuthToken = false;
      authToken = '';
      onSaved(updated);
      feedback = { kind: 'ok', text: 'Zello configuration saved and applied.' };
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save Zello settings.'
      };
    } finally {
      saving = false;
    }
  }

  async function handleReconnect() {
    busyAction = true;
    feedback = null;
    try {
      await api.reconnectZello();
      feedback = { kind: 'ok', text: 'Reconnect requested for Zello WebSocket.' };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Reconnect failed.' };
    } finally {
      busyAction = false;
    }
  }

  async function handleDisconnect() {
    busyAction = true;
    feedback = null;
    try {
      await api.disconnectZello();
      feedback = { kind: 'ok', text: 'Zello WebSocket disconnected.' };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Disconnect failed.' };
    } finally {
      busyAction = false;
    }
  }
</script>

<section class="panel" aria-label="Zello Channel API configuration">
  <div class="panel-header">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <Radio size={18} class="text-primary shrink-0" />
        <span>Zello Channel API</span>
      </h2>
      <p class="panel-desc">Configure the dedicated Zello bot account and channel WebSocket.</p>
    </div>
    <div class="header-actions">
      <button type="button" class="btn btn-compact btn-outline gap-1.5" onclick={handleReconnect} disabled={busyAction || !enabled}>
        <RefreshCw size={14} />
        <span>Reconnect</span>
      </button>
      <button type="button" class="btn btn-compact btn-outline gap-1.5" onclick={handleDisconnect} disabled={busyAction}>
        <PlugZap size={14} />
        <span>Disconnect</span>
      </button>
    </div>
  </div>

  {#if status?.lastError}
    <div class="banner banner-err" role="alert">
      Last Zello error: {status.lastError}
    </div>
  {/if}

  <form onsubmit={handleSave} class="form-grid two-col" autocomplete="off">
    <div class="field full-span">
      <label class="checkbox-row">
        <input type="checkbox" bind:checked={enabled} />
        <span>Enable Zello bridge connection</span>
      </label>
    </div>

    <div class="section-divider">
      <span class="section-divider-title">Connection &amp; Bot Credentials</span>
    </div>

    <div class="field">
      <label for="zello-mode">Platform Mode</label>
      <select
        id="zello-mode"
        class="select"
        value={mode}
        onchange={(e) => handleModeChange((e.currentTarget.value as 'consumer' | 'work'))}
      >
        <option value="consumer">Consumer / Friends & Family (wss://zello.io/ws)</option>
        <option value="work">Zello Work Network</option>
      </select>
    </div>

    <div class="field">
      <label for="zello-endpoint">WebSocket Endpoint</label>
      <input
        id="zello-endpoint"
        class="input mono"
        type="url"
        placeholder="wss://zello.io/ws"
        bind:value={endpoint}
      />
    </div>

    <div class="field">
      <label for="zello-username">Bot Username</label>
      <input
        id="zello-username"
        class="input"
        type="text"
        placeholder="Dedicated Zello bot username"
        bind:value={username}
      />
      <p class="field-hint">Use a separate Zello account for the bridge to prevent audio loops.</p>
    </div>

    <div class="field">
      <label for="zello-channel">Channel Name</label>
      <input
        id="zello-channel"
        class="input"
        type="text"
        placeholder="Target Zello channel name"
        bind:value={channel}
      />
    </div>

    <div class="field full-span">
      <label for="zello-password">Bot Account Password</label>
      {#if config.password.configured && !replacePassword}
        <div class="secret-box">
          <span class="mono">Saved: {config.password.masked}</span>
          <div class="secret-actions">
            <button type="button" class="btn btn-compact" onclick={() => (replacePassword = true)}>
              Replace Password
            </button>
          </div>
        </div>
      {:else}
        <input
          id="zello-password"
          name="zello_bot_password"
          class="input"
          type="password"
          autocomplete="new-password"
          data-1p-ignore
          data-lpignore="true"
          data-bwignore="true"
          placeholder="Enter Zello bot password"
          bind:value={password}
        />
        {#if config.password.configured}
          <button type="button" class="btn btn-compact cancel-link" onclick={() => { replacePassword = false; password = ''; }}>
            Keep Saved Password
          </button>
        {/if}
      {/if}
    </div>

    {#if mode === 'consumer'}
      <div class="field">
        <label for="zello-issuer">Developer Issuer ID (Optional if using Auth Token)</label>
        <input
          id="zello-issuer"
          class="input mono"
          type="text"
          placeholder="Zello issuer ID"
          bind:value={issuer}
        />
      </div>

      <div class="field">
        <label for="zello-token">Pre-signed Auth Token (Optional)</label>
        {#if config.authToken.configured && !replaceAuthToken}
          <div class="secret-box">
            <span class="mono">Saved: {config.authToken.masked}</span>
            <button type="button" class="btn btn-compact" onclick={() => (replaceAuthToken = true)}>
              Replace Token
            </button>
          </div>
        {:else}
          <input
            id="zello-token"
            name="zello_auth_token"
            class="input mono"
            type="password"
            autocomplete="new-password"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore="true"
            placeholder="Paste JWT auth_token"
            bind:value={authToken}
          />
          {#if config.authToken.configured}
            <button type="button" class="btn btn-compact cancel-link" onclick={() => { replaceAuthToken = false; authToken = ''; }}>
              Keep Saved Token
            </button>
          {/if}
        {/if}
      </div>

      <div class="field full-span">
        <label for="zello-private-key">RSA Private Key PEM (For Auto JWT Signing)</label>
        {#if config.privateKey.configured && !replacePrivateKey}
          <div class="secret-box">
            <span class="mono">{config.privateKey.masked}</span>
            <button type="button" class="btn btn-compact" onclick={() => (replacePrivateKey = true)}>
              Replace Private Key
            </button>
          </div>
        {:else}
          <textarea
            id="zello-private-key"
            class="textarea mono"
            placeholder="-----BEGIN PRIVATE KEY-----"
            bind:value={privateKey}
          ></textarea>
          {#if config.privateKey.configured}
            <button type="button" class="btn btn-compact cancel-link" onclick={() => { replacePrivateKey = false; privateKey = ''; }}>
              Keep Saved Private Key
            </button>
          {/if}
        {/if}
      </div>
    {/if}

    <div class="section-divider">
      <span class="section-divider-title">Speaker Filtering &amp; Audio Guards</span>
    </div>

    <div class="field full-span">
      <label for="zello-speakers">Allowed Zello Speakers (Optional, comma-separated)</label>
      <input
        id="zello-speakers"
        class="input"
        type="text"
        placeholder="Leave blank to accept all non-bot speakers in channel"
        bind:value={allowedSpeakers}
      />
    </div>

    <div class="field">
      <label for="zello-min-ms">Minimum Clip Duration (ms)</label>
      <input
        id="zello-min-ms"
        class="input mono"
        type="number"
        min="100"
        max="5000"
        step="100"
        bind:value={minInboundMs}
      />
      <p class="field-hint">Clips shorter than this are ignored to filter accidental PTT taps.</p>
    </div>

    <div class="field">
      <label for="zello-max-sec">Maximum Clip Duration (seconds)</label>
      <input
        id="zello-max-sec"
        class="input mono"
        type="number"
        min="5"
        max="300"
        step="5"
        bind:value={maxInboundSeconds}
      />
      <p class="field-hint">Hard ceiling per voice transmission sent to STT.</p>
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
          <span>{saving ? 'Saving Zello Config...' : 'Save Zello Config'}</span>
        </button>
      </div>
    </div>
  </form>
</section>

<style>
  .header-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .cancel-link {
    align-self: flex-start;
  }
</style>
