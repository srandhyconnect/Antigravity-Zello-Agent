<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Activity,
    AlertTriangle,
    ArrowDownLeft,
    ArrowRight,
    ArrowUpRight,
    Bot,
    CheckCircle2,
    CircleDashed,
    Clock,
    MessageSquare,
    Mic,
    Play,
    Radio,
    Send,
    Square,
    Terminal,
    Volume2,
    Waves,
    XCircle
  } from '@lucide/svelte';
  import type {
    ActivityLogEntry,
    BridgeSnapshot,
    MaskedAppConfig,
    ServiceState
  } from '../../../shared/types.js';

  type NavTarget =
    | 'activity'
    | 'zello'
    | 'whatsapp'
    | 'telegram'
    | 'antigravity'
    | 'stt'
    | 'tts'
    | 'test';

  interface Props {
    snapshot: BridgeSnapshot | null;
    config: MaskedAppConfig | null;
    logs: ActivityLogEntry[];
    ffmpegAvailable: boolean;
    onNavigate: (tab: NavTarget) => void;
  }

  let { snapshot, config, logs, ffmpegAvailable, onNavigate }: Props = $props();

  let canvasEl: HTMLCanvasElement | null = $state(null);
  let previewMode = $state<'off' | 'rx' | 'tx'>('off');
  let rxStartedAt = $state<number | null>(null);
  let rxElapsedSec = $state(0);
  let signalLevel = $state(0);
  let reducedMotion = $state(false);

  const liveMode = $derived<'rx' | 'tx' | 'standby'>(
    snapshot?.activeRxSpeaker
      ? 'rx'
      : (snapshot?.activeTxQueueSize ?? 0) > 0
        ? 'tx'
        : 'standby'
  );

  // Real live signal always takes precedence over local preview
  const scopeMode = $derived<'rx' | 'tx' | 'standby'>(
    liveMode !== 'standby' ? liveMode : previewMode === 'off' ? 'standby' : previewMode
  );
  const isLocalPreview = $derived(liveMode === 'standby' && previewMode !== 'off');

  const antigravityActive = $derived(Boolean(config?.antigravity.enabled));
  const isGeminiLiveAgent = $derived(
    antigravityActive && config?.antigravity.voiceMode === 'gemini_live_agent'
  );

  // Real metrics derived strictly from persisted SQLite logs
  const rxLogs = $derived(
    logs.filter(
      (l) =>
        l.direction === 'zello_to_wa' ||
        l.direction === 'zello_to_tg' ||
        l.direction === 'zello_to_agy' ||
        l.direction === 'wa_to_agy' ||
        l.direction === 'tg_to_agy'
    )
  );
  const txLogs = $derived(
    logs.filter(
      (l) =>
        l.direction === 'wa_to_zello' ||
        l.direction === 'tg_to_zello' ||
        l.direction === 'agy_to_zello' ||
        l.direction === 'agy_to_wa' ||
        l.direction === 'agy_to_tg'
    )
  );
  const errLogs = $derived(logs.filter((l) => l.status === 'error'));
  const avgSttMs = $derived.by(() => {
    const samples = logs.map((l) => l.sttMs).filter((v): v is number => v !== null && v > 0);
    if (samples.length === 0) return null;
    return Math.round(samples.reduce((sum, v) => sum + v, 0) / samples.length);
  });
  const avgTtsMs = $derived.by(() => {
    const samples = logs.map((l) => l.ttsMs).filter((v): v is number => v !== null && v > 0);
    if (samples.length === 0) return null;
    return Math.round(samples.reduce((sum, v) => sum + v, 0) / samples.length);
  });
  const recentLogs = $derived(logs.slice(0, 5));

  const S_METER_SEGMENTS = [
    { label: 'S1', threshold: 0.1 },
    { label: 'S3', threshold: 0.22 },
    { label: 'S5', threshold: 0.36 },
    { label: 'S7', threshold: 0.5 },
    { label: 'S9', threshold: 0.65 },
    { label: '+10', threshold: 0.78 },
    { label: '+20', threshold: 0.9 }
  ] as const;

  function stateLabel(state: ServiceState | undefined): string {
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

  function badgeClass(state: ServiceState | undefined): string {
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

  function formatUptime(sec: number | undefined): string {
    if (sec === undefined || sec < 0) return '0m';
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    if (hrs > 0) return `${hrs}h ${mins}m`;
    return `${mins}m`;
  }

  function formatTime(ts: number): string {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function directionInfo(direction: ActivityLogEntry['direction']): { label: string; cls: string } {
    if (direction === 'zello_to_wa') return { label: 'RX Zello -> WA', cls: 'tag-ok' };
    if (direction === 'wa_to_zello') return { label: 'TX WA -> Zello', cls: 'tag-tx' };
    if (direction === 'zello_to_tg') return { label: 'RX Zello -> TG', cls: 'tag-ok' };
    if (direction === 'tg_to_zello') return { label: 'TX TG -> Zello', cls: 'tag-tx' };
    if (direction === 'zello_to_agy') return { label: 'RX Zello -> AGY', cls: 'tag-ok' };
    if (direction === 'agy_to_zello') return { label: 'TX AGY -> Zello', cls: 'tag-tx' };
    if (direction === 'wa_to_agy') return { label: 'RX WA -> AGY', cls: 'tag-ok' };
    if (direction === 'agy_to_wa') return { label: 'TX AGY -> WA', cls: 'tag-tx' };
    if (direction === 'tg_to_agy') return { label: 'RX TG -> AGY', cls: 'tag-ok' };
    if (direction === 'agy_to_tg') return { label: 'TX AGY -> TG', cls: 'tag-tx' };
    return { label: 'System', cls: '' };
  }

  function toggleRxPreview() {
    previewMode = previewMode === 'rx' ? 'off' : 'rx';
  }

  // Track real or preview RX duration timer
  $effect(() => {
    if (scopeMode === 'rx') {
      if (rxStartedAt === null) {
        rxStartedAt = Date.now();
        rxElapsedSec = 0;
      }
      const timer = setInterval(() => {
        if (rxStartedAt !== null) {
          rxElapsedSec = (Date.now() - rxStartedAt) / 1000;
        }
      }, 100);
      return () => clearInterval(timer);
    } else {
      rxStartedAt = null;
      rxElapsedSec = 0;
    }
  });

  // Canvas radio transmission oscilloscope renderer
  $effect(() => {
    const canvas = canvasEl;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const currentMode = scopeMode;
    const isReduced = reducedMotion;

    let rafId = 0;
    let frameCount = 0;

    function getThemeColors() {
      const style = getComputedStyle(document.documentElement);
      const get = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
      return {
        bg: get('--bg-canvas', '#141517'),
        border: get('--border-subtle', '#2e3238'),
        muted: get('--text-secondary', '#888888'),
        rx: get('--status-ok', '#166534'),
        tx: get('--accent', '#b84700')
      };
    }

    function drawFrame(nowMs: number) {
      if (!canvas || !ctx) return;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(240, Math.floor(rect.width));
      const height = Math.max(128, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const colors = getThemeColors();
      const midY = height / 2;
      const t = nowMs / 1000;

      // Clear background
      ctx.fillStyle = colors.bg;
      ctx.fillRect(0, 0, width, height);

      // Calibrated oscilloscope reference lines (center 0dB + quarter markers)
      ctx.strokeStyle = colors.border;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.moveTo(0, height * 0.25);
      ctx.lineTo(width, height * 0.25);
      ctx.moveTo(0, height * 0.75);
      ctx.lineTo(width, height * 0.75);
      ctx.stroke();

      // Solid 0 dB center carrier axis
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();

      // Subtle vertical time ticks along bottom edge
      const tickStep = 40;
      ctx.beginPath();
      for (let x = tickStep; x < width; x += tickStep) {
        ctx.moveTo(x, height - 8);
        ctx.lineTo(x, height);
      }
      ctx.stroke();

      if (currentMode === 'standby') {
        signalLevel = 0;
        // Flat squelch-closed baseline
        ctx.strokeStyle = colors.muted;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(width, midY);
        ctx.stroke();
        ctx.globalAlpha = 1;
        return;
      }

      const activeColor = currentMode === 'rx' ? colors.rx : colors.tx;
      const phase = isReduced ? 1.4 : t;

      // Speech cadence envelope (simulates natural syllable modulation during active RX/TX)
      const speechPulse =
        0.58 +
        0.24 * Math.sin(phase * 4.3) +
        0.14 * Math.sin(phase * 9.1 + 1.2) +
        0.08 * Math.cos(phase * 15.7);
      const clampedLevel = Math.max(0.18, Math.min(0.96, speechPulse));

      if (frameCount % 4 === 0) {
        signalLevel = clampedLevel;
      }
      frameCount += 1;

      const maxAmp = (height * 0.37) * clampedLevel;

      // Spectrum envelope bars centered along carrier axis
      const barCount = Math.min(64, Math.max(24, Math.floor(width / 12)));
      const barStep = width / barCount;
      const barWidth = Math.max(2, Math.floor(barStep * 0.42));
      ctx.fillStyle = activeColor;
      ctx.globalAlpha = 0.22;

      for (let i = 0; i < barCount; i++) {
        const normX = i / (barCount - 1);
        const windowEnv = Math.sin(normX * Math.PI);
        const harm =
          0.45 +
          0.35 * Math.abs(Math.sin(normX * 14 - phase * 6.5)) +
          0.2 * Math.abs(Math.cos(normX * 29 + phase * 9.2));
        const barHalfH = Math.max(2, maxAmp * windowEnv * harm);
        const x = i * barStep + (barStep - barWidth) / 2;
        ctx.fillRect(x, midY - barHalfH, barWidth, barHalfH * 2);
      }

      // Secondary harmonic carrier trace
      ctx.globalAlpha = 0.42;
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let x = 0; x <= width; x += 2) {
        const normX = x / width;
        const windowEnv = Math.sin(normX * Math.PI);
        const y =
          midY +
          windowEnv *
            maxAmp *
            0.72 *
            (0.6 * Math.sin(normX * 26 - phase * 10.5) +
              0.4 * Math.sin(normX * 52 + phase * 14.0));
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Primary crisp radio modulation waveform
      ctx.globalAlpha = 1;
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = 2.25;
      ctx.beginPath();
      for (let x = 0; x <= width; x += 2) {
        const normX = x / width;
        const windowEnv = Math.pow(Math.sin(normX * Math.PI), 0.85);
        const wave =
          0.55 * Math.sin(normX * 18 - phase * 8.4) +
          0.3 * Math.sin(normX * 38 - phase * 13.2 + 0.8) +
          0.15 * Math.sin(normX * 72 + phase * 18.6);
        const y = midY + windowEnv * maxAmp * wave;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    drawFrame(performance.now());

    if (currentMode !== 'standby' && !isReduced) {
      const loop = (ts: number) => {
        drawFrame(ts);
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    }

    const resizeObserver = new ResizeObserver(() => {
      drawFrame(performance.now());
    });
    resizeObserver.observe(canvas);

    const themeObserver = new MutationObserver(() => {
      drawFrame(performance.now());
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      themeObserver.disconnect();
    };
  });

  onMount(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion = mq.matches;
    const onChange = () => (reducedMotion = mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  });
</script>

{#snippet stateIcon(state: ServiceState | undefined)}
  {#if state === 'connected'}
    <CheckCircle2 size={13} />
  {:else if state === 'error'}
    <XCircle size={13} />
  {:else if state === 'connecting' || state === 'reconnecting' || state === 'needs_qr'}
    <AlertTriangle size={13} />
  {:else}
    <CircleDashed size={13} />
  {/if}
{/snippet}

<div class="space-y-5">
  {#if !ffmpegAvailable}
    <div class="banner banner-err flex items-center gap-2.5 mt-0" role="alert">
      <AlertTriangle size={16} class="shrink-0" />
      <span>FFmpeg binary was not found on PATH. Outbound TTS-to-Opus conversion requires FFmpeg installed.</span>
    </div>
  {/if}

  <!-- Focal Point: Live Radio Transceiver Monitor & Incoming Waveform -->
  <section class="panel space-y-4" aria-label="Live radio transmission monitor">
    <div class="scope-header">
      <div class="space-y-1 min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="panel-title flex items-center gap-2">
            <Waves size={18} class="text-primary shrink-0" />
            <span>Radio Transmission Monitor</span>
          </h2>

          {#if scopeMode === 'rx'}
            <span class="tag tag-ok mono">
              <ArrowDownLeft size={12} />
              <span>{isLocalPreview ? 'RX PREVIEW' : 'RX LIVE'}</span>
            </span>
          {:else if scopeMode === 'tx'}
            <span class="tag tag-tx mono">
              <ArrowUpRight size={12} />
              <span>{isLocalPreview ? 'TX PREVIEW' : 'TX ACTIVE'}</span>
            </span>
          {:else}
            <span class="tag mono">STANDBY</span>
          {/if}
        </div>

        <p class="panel-desc">
          {#if liveMode === 'rx' && snapshot?.activeRxSpeaker}
            Receiving incoming Push-to-Talk stream from <strong class="mono">{snapshot.activeRxSpeaker}</strong>.
          {:else if liveMode === 'tx' && snapshot}
            Transmitting spoken reply to Zello channel ({snapshot.activeTxQueueSize} queued).
          {:else if isLocalPreview}
            Local waveform preview active. Real incoming Zello RX signals override preview automatically.
          {:else}
            Squelch closed. Listening on {config?.zello.channel ? `channel "${config.zello.channel}"` : 'Zello channel'} for incoming voice streams.
          {/if}
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <button
          type="button"
          class={`btn btn-sm min-h-11 gap-1.5 ${previewMode === 'rx' ? 'btn-primary' : 'btn-outline'}`}
          disabled={liveMode !== 'standby'}
          onclick={toggleRxPreview}
          title={liveMode !== 'standby'
            ? 'Live transmission currently active'
            : 'Preview incoming RX waveform animation locally'}
        >
          {#if previewMode === 'rx'}
            <Square size={13} />
            <span>Stop Preview</span>
          {:else}
            <Play size={13} />
            <span>Test RX Wave</span>
          {/if}
        </button>

        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => onNavigate('test')}
        >
          <Radio size={14} />
          <span>Test Bench</span>
        </button>
      </div>
    </div>

    <!-- Oscilloscope Canvas Box -->
    <div class="scope-frame" class:scope-frame-rx={scopeMode === 'rx'} class:scope-frame-tx={scopeMode === 'tx'}>
      <div class="scope-meta-bar mono">
        <span>
          CH: {config?.zello.channel || 'Unconfigured'}
        </span>
        <span>
          MODE: {scopeMode === 'rx'
            ? isLocalPreview
              ? 'RX SIGNAL (LOCAL PREVIEW)'
              : `RX FROM ${snapshot?.activeRxSpeaker ?? 'SPEAKER'}`
            : scopeMode === 'tx'
              ? `TX BROADCAST (${snapshot?.activeTxQueueSize ?? 1})`
              : 'SQUELCH CLOSED'}
        </span>
        <span>
          {#if scopeMode === 'rx'}
            DUR {rxElapsedSec.toFixed(1)}s
          {:else if snapshot}
            UP {formatUptime(snapshot.uptimeSec)}
          {:else}
            SYNCING
          {/if}
        </span>
      </div>

      <div class="scope-canvas-wrap">
        <canvas
          bind:this={canvasEl}
          class="scope-canvas"
          aria-label={scopeMode === 'rx'
            ? 'Incoming radio transmission waveform active'
            : scopeMode === 'tx'
              ? 'Outgoing radio transmission waveform active'
              : 'Radio receiver on standby, flat baseline'}
        ></canvas>
      </div>

      <!-- Segmented S-Meter Carrier Bar -->
      <div class="smeter-row" aria-label="Radio carrier signal meter">
        <span class="smeter-label mono">S-METER</span>
        <div class="smeter-bars">
          {#each S_METER_SEGMENTS as seg (seg.label)}
            {@const lit = scopeMode !== 'standby' && signalLevel >= seg.threshold}
            <div
              class="smeter-cell"
              class:smeter-lit-rx={lit && scopeMode === 'rx'}
              class:smeter-lit-tx={lit && scopeMode === 'tx'}
            >
              <span class="smeter-tick mono">{seg.label}</span>
            </div>
          {/each}
        </div>
        <span class="smeter-readout mono">
          {scopeMode === 'standby' ? '0 dB' : `${Math.round(signalLevel * 100)}%`}
        </span>
      </div>
    </div>
  </section>

  <!-- Real Pipeline Health & Signal Routing -->
  <section class="panel space-y-4" aria-label="Bridge pipeline health">
    <div class="panel-header mb-0">
      <div>
        <h3 class="panel-title">Signal Pipeline &amp; Service Health</h3>
        <p class="panel-desc">
          Active route: Zello PTT -> {isGeminiLiveAgent ? 'Gemini Live Native Audio' : 'STT -> AI Agent -> TTS'} -> Zello TX. Click any module to configure.
        </p>
      </div>
      {#if snapshot}
        <span class="tag mono">
          <Clock size={12} />
          <span>Uptime {formatUptime(snapshot.uptimeSec)}</span>
        </span>
      {/if}
    </div>

    {#if !snapshot}
      <div class="flex items-center gap-2.5 p-4 rounded-lg border border-dashed border-base-300 text-sm text-base-content/75">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Connecting to live bridge telemetry...</span>
      </div>
    {:else}
      <div class="pipeline-grid">
        <button type="button" class="node-card" onclick={() => onNavigate('zello')}>
          <div class="node-top">
            <span class="node-name">
              <Radio size={15} class="shrink-0" />
              <span>Zello Channel</span>
            </span>
            <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.zello.state)}`}>
              {@render stateIcon(snapshot.zello.state)}
              <span>{stateLabel(snapshot.zello.state)}</span>
            </span>
          </div>
          <p class="node-detail">{snapshot.zello.detail}</p>
          {#if snapshot.zello.lastError}
            <p class="node-error">{snapshot.zello.lastError}</p>
          {/if}
        </button>

        <button type="button" class="node-card" onclick={() => onNavigate('stt')}>
          <div class="node-top">
            <span class="node-name">
              <Mic size={15} class="shrink-0" />
              <span>Speech-to-Text</span>
            </span>
            <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.stt.state)}`}>
              {@render stateIcon(snapshot.stt.state)}
              <span>{snapshot.stt.state === 'connected' ? 'Ready' : stateLabel(snapshot.stt.state)}</span>
            </span>
          </div>
          <p class="node-detail">{snapshot.stt.detail}</p>
          {#if snapshot.stt.lastError}
            <p class="node-error">{snapshot.stt.lastError}</p>
          {/if}
        </button>

        {#if antigravityActive}
          <button type="button" class="node-card" onclick={() => onNavigate('antigravity')}>
            <div class="node-top">
              <span class="node-name">
                <Bot size={15} class="shrink-0" />
                <span>Antigravity CLI</span>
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
            <p class="node-detail">{snapshot.antigravity.detail}</p>
            {#if snapshot.antigravity.lastError}
              <p class="node-error">{snapshot.antigravity.lastError}</p>
            {/if}
          </button>
        {:else}
          <button type="button" class="node-card" onclick={() => onNavigate('whatsapp')}>
            <div class="node-top">
              <span class="node-name">
                <MessageSquare size={15} class="shrink-0" />
                <span>WhatsApp</span>
              </span>
              <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.whatsapp.state)}`}>
                {@render stateIcon(snapshot.whatsapp.state)}
                <span>{stateLabel(snapshot.whatsapp.state)}</span>
              </span>
            </div>
            <p class="node-detail">{snapshot.whatsapp.detail}</p>
            {#if snapshot.whatsapp.lastError}
              <p class="node-error">{snapshot.whatsapp.lastError}</p>
            {/if}
          </button>
        {/if}

        {#if config?.telegram.enabled || snapshot.telegram.state !== 'disconnected'}
          <button type="button" class="node-card" onclick={() => onNavigate('telegram')}>
            <div class="node-top">
              <span class="node-name">
                <Send size={15} class="shrink-0" />
                <span>Telegram Bot</span>
              </span>
              <span class={`badge badge-sm gap-1 ${badgeClass(snapshot.telegram.state)}`}>
                {@render stateIcon(snapshot.telegram.state)}
                <span>{stateLabel(snapshot.telegram.state)}</span>
              </span>
            </div>
            <p class="node-detail">{snapshot.telegram.detail}</p>
            {#if snapshot.telegram.lastError}
              <p class="node-error">{snapshot.telegram.lastError}</p>
            {/if}
          </button>
        {/if}

        <button type="button" class="node-card" onclick={() => onNavigate('tts')}>
          <div class="node-top">
            <span class="node-name">
              <Volume2 size={15} class="shrink-0" />
              <span>Text-to-Speech</span>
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
          <p class="node-detail">{snapshot.tts.detail}</p>
          {#if snapshot.tts.lastError}
            <p class="node-error">{snapshot.tts.lastError}</p>
          {/if}
        </button>
      </div>
    {/if}
  </section>

  <!-- Asymmetric Bottom Row: Real Log Metrics + Latest 5 Transmissions -->
  <div class="monitor-bottom-grid">
    <section class="panel space-y-3" aria-label="Recorded session telemetry">
      <div class="panel-header mb-0">
        <div>
          <h3 class="panel-title">Recorded Traffic</h3>
          <p class="panel-desc">Computed from persisted bridge logs in SQLite.</p>
        </div>
      </div>

      <dl class="metric-list">
        <div class="metric-row">
          <dt>RX Inbound Clips</dt>
          <dd class="mono">{rxLogs.length}</dd>
        </div>
        <div class="metric-row">
          <dt>TX Outbound Replies</dt>
          <dd class="mono">{txLogs.length}</dd>
        </div>
        <div class="metric-row">
          <dt>Recorded Errors</dt>
          <dd class={`mono ${errLogs.length > 0 ? 'text-error font-semibold' : ''}`}>{errLogs.length}</dd>
        </div>
        <div class="metric-row">
          <dt>Avg STT Latency</dt>
          <dd class="mono">{avgSttMs !== null ? `${avgSttMs} ms` : 'No samples'}</dd>
        </div>
        <div class="metric-row">
          <dt>Avg TTS Latency</dt>
          <dd class="mono">{avgTtsMs !== null ? `${avgTtsMs} ms` : 'No samples'}</dd>
        </div>
      </dl>
    </section>

    <section class="panel space-y-3" aria-label="Latest transmissions">
      <div class="panel-header mb-0">
        <div>
          <h3 class="panel-title flex items-center gap-2">
            <Activity size={17} class="shrink-0" />
            <span>Latest Transmissions</span>
          </h3>
          <p class="panel-desc">Most recent 5 bridge events. Open Activity Log for full search and filtering.</p>
        </div>

        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => onNavigate('activity')}
        >
          <span>Open Activity Log</span>
          <ArrowRight size={14} />
        </button>
      </div>

      {#if recentLogs.length === 0}
        <div class="p-5 rounded-lg border border-dashed border-base-300 text-sm text-base-content/75">
          No radio transmissions recorded yet. Press Push-to-Talk in Zello or run a diagnostic check in Test Bench.
        </div>
      {:else}
        <ul class="recent-list">
          {#each recentLogs as entry (entry.id)}
            {@const dir = directionInfo(entry.direction)}
            <li class="recent-row" class:recent-row-err={entry.status === 'error'}>
              <div class="recent-top">
                <span class={`tag mono ${entry.status === 'error' ? 'tag-err' : dir.cls}`}>
                  {#if entry.direction === 'zello_to_wa' || entry.direction === 'zello_to_tg' || entry.direction === 'zello_to_agy' || entry.direction === 'wa_to_agy' || entry.direction === 'tg_to_agy'}
                    <ArrowDownLeft size={12} />
                  {:else if entry.direction === 'wa_to_zello' || entry.direction === 'tg_to_zello' || entry.direction === 'agy_to_zello' || entry.direction === 'agy_to_wa' || entry.direction === 'agy_to_tg'}
                    <ArrowUpRight size={12} />
                  {:else}
                    <Terminal size={12} />
                  {/if}
                  <span>{dir.label}</span>
                </span>
                {#if entry.sender}
                  <span class="text-xs mono text-base-content/75 truncate">{entry.sender}</span>
                {/if}
                <time class="ml-auto text-xs mono text-base-content/70">{formatTime(entry.createdAt)}</time>
              </div>
              <p class="recent-text">{entry.textContent}</p>
              {#if entry.errorMessage}
                <p class="text-xs text-error m-0 break-words">{entry.errorMessage}</p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>
</div>

<style>
  .scope-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .scope-frame {
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-box, 0.5rem);
    background: var(--bg-canvas);
    overflow: hidden;
    transition: border-color 150ms ease-out;
  }

  .scope-frame-rx {
    border-color: var(--status-ok);
  }

  .scope-frame-tx {
    border-color: var(--accent);
  }

  .scope-meta-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .scope-canvas-wrap {
    width: 100%;
    height: 168px;
    position: relative;
  }

  @media (min-width: 640px) {
    .scope-canvas-wrap {
      height: 196px;
    }
  }

  .scope-canvas {
    display: block;
    width: 100%;
    height: 100%;
  }

  .smeter-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
  }

  .smeter-label {
    font-size: 0.6875rem;
    font-weight: 600;
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .smeter-bars {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
    flex: 1;
    min-width: 0;
  }

  .smeter-cell {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 22px;
    border-radius: 3px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-secondary);
    transition: background-color 100ms ease-out, border-color 100ms ease-out, color 100ms ease-out;
  }

  .smeter-lit-rx {
    background: var(--status-ok);
    border-color: var(--status-ok);
    color: var(--color-success-content, #ffffff);
  }

  .smeter-lit-tx {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-ink);
  }

  .smeter-tick {
    font-size: 0.6875rem;
    font-weight: 500;
  }

  .smeter-readout {
    font-size: 0.75rem;
    color: var(--text-primary);
    min-width: 38px;
    text-align: right;
    flex-shrink: 0;
  }

  .pipeline-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  @media (min-width: 640px) {
    .pipeline-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (min-width: 1024px) {
    .pipeline-grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }

  .node-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px;
    border-radius: var(--radius-box, 0.5rem);
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition: border-color 150ms ease-out, background-color 150ms ease-out;
  }

  .node-card:hover {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--bg-subtle) 55%, var(--bg-surface));
  }

  .node-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .node-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.875rem;
    font-weight: 600;
  }

  .node-detail {
    margin: 0;
    font-size: 0.8125rem;
    line-height: 1.4;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }

  .node-error {
    margin: 0;
    font-size: 0.75rem;
    color: var(--status-err);
    overflow-wrap: anywhere;
  }

  .monitor-bottom-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
    align-items: start;
  }

  @media (min-width: 960px) {
    .monitor-bottom-grid {
      grid-template-columns: minmax(260px, 320px) minmax(0, 1fr);
    }
  }

  .metric-list {
    margin: 0;
    display: flex;
    flex-direction: column;
  }

  .metric-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border-subtle);
    font-size: 0.875rem;
  }

  .metric-row:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }

  .metric-row dt {
    color: var(--text-secondary);
  }

  .metric-row dd {
    margin: 0;
    font-weight: 600;
    color: var(--text-primary);
  }

  .recent-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .recent-row {
    padding: 10px 12px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .recent-row-err {
    border-color: color-mix(in oklab, var(--status-err) 55%, transparent);
    background: var(--status-err-bg);
  }

  .recent-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .recent-text {
    margin: 0;
    font-size: 0.875rem;
    line-height: 1.45;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
</style>
