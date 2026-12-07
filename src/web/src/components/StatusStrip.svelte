<script lang="ts">
  import {
    AlertTriangle,
    Bot,
    CheckCircle2,
    CircleDashed,
    MessageSquare,
    Mic,
    Radio,
    Send,
    Volume2,
    XCircle
  } from '@lucide/svelte';
  import type { BridgeSnapshot, ServiceState } from '../../../shared/types.js';

  interface Props {
    snapshot: BridgeSnapshot | null;
    ffmpegAvailable: boolean;
    activeTab?: string;
    antigravityEnabled?: boolean;
    telegramEnabled?: boolean;
    onSelectTab: (tab: 'zello' | 'antigravity' | 'whatsapp' | 'telegram' | 'stt' | 'tts') => void;
  }

  let {
    snapshot,
    ffmpegAvailable,
    activeTab = '',
    antigravityEnabled = false,
    telegramEnabled = false,
    onSelectTab
  }: Props = $props();

  function stateLabel(state: ServiceState): string {
    switch (state) {
      case 'connected':
        return 'Connected';
      case 'connecting':
        return 'Connecting';
      case 'reconnecting':
        return 'Reconnecting';
      case 'needs_qr':
        return 'Scan QR';
      case 'error':
        return 'Error';
      case 'unconfigured':
        return 'Unconfigured';
      default:
        return 'Offline';
    }
  }

  function badgeClass(state: ServiceState): string {
    switch (state) {
      case 'connected':
        return 'badge-success';
      case 'connecting':
      case 'reconnecting':
      case 'needs_qr':
        return 'badge-warning';
      case 'error':
        return 'badge-error';
      default:
        return 'badge-ghost';
    }
  }
</script>

{#snippet stateIcon(state: ServiceState)}
  {#if state === 'connected'}
    <CheckCircle2 size={12} />
  {:else if state === 'error'}
    <XCircle size={12} />
  {:else if state === 'connecting' || state === 'reconnecting' || state === 'needs_qr'}
    <AlertTriangle size={12} />
  {:else}
    <CircleDashed size={12} />
  {/if}
{/snippet}

<section aria-label="Bridge service status" class="space-y-3">
  {#if !snapshot}
    <div class="panel flex items-center gap-2.5 text-sm text-base-content/75 py-3">
      <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
      <span>Loading live connection status...</span>
    </div>
  {:else}
    <div class="telemetry-grid">
      <button
        type="button"
        class="telemetry-tile"
        class:telemetry-tile-active={activeTab === 'zello'}
        onclick={() => onSelectTab('zello')}
      >
        <div class="telemetry-head">
          <span class="telemetry-name">
            <Radio size={14} class="shrink-0" />
            <span>Zello</span>
          </span>
          <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.zello.state)}`}>
            {@render stateIcon(snapshot.zello.state)}
            <span>{stateLabel(snapshot.zello.state)}</span>
          </span>
        </div>
        <p class="telemetry-detail">
          {snapshot.activeRxSpeaker
            ? `RX active from ${snapshot.activeRxSpeaker}`
            : snapshot.zello.detail}
        </p>
      </button>

      {#if antigravityEnabled}
        <button
          type="button"
          class="telemetry-tile"
          class:telemetry-tile-active={activeTab === 'antigravity'}
          onclick={() => onSelectTab('antigravity')}
        >
          <div class="telemetry-head">
            <span class="telemetry-name">
              <Bot size={14} class="shrink-0" />
              <span>Antigravity</span>
            </span>
            <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.antigravity.state)}`}>
              {@render stateIcon(snapshot.antigravity.state)}
              <span>
                {snapshot.antigravity.state === 'connected'
                  ? 'Active'
                  : stateLabel(snapshot.antigravity.state)}
              </span>
            </span>
          </div>
          <p class="telemetry-detail">{snapshot.antigravity.detail}</p>
        </button>
      {:else}
        <button
          type="button"
          class="telemetry-tile"
          class:telemetry-tile-active={activeTab === 'whatsapp'}
          onclick={() => onSelectTab('whatsapp')}
        >
          <div class="telemetry-head">
            <span class="telemetry-name">
              <MessageSquare size={14} class="shrink-0" />
              <span>WhatsApp</span>
            </span>
            <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.whatsapp.state)}`}>
              {@render stateIcon(snapshot.whatsapp.state)}
              <span>{stateLabel(snapshot.whatsapp.state)}</span>
            </span>
          </div>
          <p class="telemetry-detail">{snapshot.whatsapp.detail}</p>
        </button>
      {/if}

      {#if telegramEnabled || (snapshot.telegram && snapshot.telegram.state !== 'disconnected')}
        <button
          type="button"
          class="telemetry-tile"
          class:telemetry-tile-active={activeTab === 'telegram'}
          onclick={() => onSelectTab('telegram')}
        >
          <div class="telemetry-head">
            <span class="telemetry-name">
              <Send size={14} class="shrink-0" />
              <span>Telegram</span>
            </span>
            <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.telegram.state)}`}>
              {@render stateIcon(snapshot.telegram.state)}
              <span>{stateLabel(snapshot.telegram.state)}</span>
            </span>
          </div>
          <p class="telemetry-detail">{snapshot.telegram.detail}</p>
        </button>
      {/if}

      <button
        type="button"
        class="telemetry-tile"
        class:telemetry-tile-active={activeTab === 'stt'}
        onclick={() => onSelectTab('stt')}
      >
        <div class="telemetry-head">
          <span class="telemetry-name">
            <Mic size={14} class="shrink-0" />
            <span>STT</span>
          </span>
          <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.stt.state)}`}>
            {@render stateIcon(snapshot.stt.state)}
            <span>{snapshot.stt.state === 'connected' ? 'Ready' : stateLabel(snapshot.stt.state)}</span>
          </span>
        </div>
        <p class="telemetry-detail">{snapshot.stt.detail}</p>
      </button>

      <button
        type="button"
        class="telemetry-tile"
        class:telemetry-tile-active={activeTab === 'tts'}
        onclick={() => onSelectTab('tts')}
      >
        <div class="telemetry-head">
          <span class="telemetry-name">
            <Volume2 size={14} class="shrink-0" />
            <span>TTS</span>
          </span>
          <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.tts.state)}`}>
            {@render stateIcon(snapshot.tts.state)}
            <span>
              {snapshot.activeTxQueueSize > 0
                ? `TX (${snapshot.activeTxQueueSize})`
                : snapshot.tts.state === 'connected'
                  ? 'Ready'
                  : stateLabel(snapshot.tts.state)}
            </span>
          </span>
        </div>
        <p class="telemetry-detail">{snapshot.tts.detail}</p>
      </button>
    </div>

    {#if !ffmpegAvailable}
      <div class="banner banner-err flex items-center gap-2.5 mt-0" role="alert">
        <AlertTriangle size={16} class="shrink-0" />
        <span>FFmpeg binary was not found on PATH. Outbound TTS-to-Opus conversion requires FFmpeg installed.</span>
      </div>
    {/if}
  {/if}
</section>

<style>
  .telemetry-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  @media (min-width: 768px) {
    .telemetry-grid {
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 12px;
    }
  }

  .telemetry-tile {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 68px;
    padding: 10px 12px;
    border-radius: var(--radius-box, 0.5rem);
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition: border-color 150ms ease-out, background-color 150ms ease-out;
  }

  .telemetry-tile:hover {
    border-color: var(--border-control);
    background: color-mix(in oklab, var(--bg-subtle) 50%, var(--bg-surface));
  }

  .telemetry-tile-active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 6%, var(--bg-surface));
  }

  .telemetry-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .telemetry-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8125rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .telemetry-detail {
    margin: 0;
    font-size: 0.75rem;
    line-height: 1.35;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
