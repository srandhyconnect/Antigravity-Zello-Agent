<script lang="ts">
  import { onMount } from 'svelte';
  import { FitAddon } from '@xterm/addon-fit';
  import { Terminal as XTerm } from '@xterm/xterm';
  import '@xterm/xterm/css/xterm.css';
  import {
    ArrowDown,
    ArrowUp,
    Check,
    ClipboardPaste,
    Copy,
    CornerDownLeft,
    ExternalLink,
    KeyRound,
    Play,
    Plug,
    RefreshCw,
    Send,
    Square,
    Terminal,
    Trash2
  } from '@lucide/svelte';
  import type {
    MaskedAppConfig,
    TerminalSessionMode,
    TerminalStatusSnapshot
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    antigravityEnabled: boolean;
    onConfigUpdated?: (next: MaskedAppConfig) => void;
  }

  let { antigravityEnabled, onConfigUpdated }: Props = $props();

  let status = $state<TerminalStatusSnapshot | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let busyAction = $state<string | null>(null);
  let fetchError = $state<string | null>(null);
  let actionError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);

  let authCodeInput = $state('');
  let copiedAuthUrl = $state(false);
  let streamConnected = $state(false);
  let termCols = $state(120);
  let termRows = $state(30);

  let terminalFrameEl: HTMLDivElement | null = $state(null);
  let terminalHostEl: HTMLDivElement | null = $state(null);

  let xterm: XTerm | null = null;
  let fitAddon: FitAddon | null = null;
  let terminalEs: EventSource | null = null;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;

  // Ordered input queue so fast typing and pastes never arrive out of order
  let pendingInput = '';
  let flushingInput = false;

  const isReachable = $derived(Boolean(status?.bridgeReachable));
  const isRunning = $derived(Boolean(status?.running));
  const activeModeLabel = $derived.by(() => {
    switch (status?.mode) {
      case 'gemini_auth':
        return 'Antigravity Auth (agy)';
      case 'gemini_cli':
        return 'Antigravity CLI (agy)';
      case 'shell':
        return 'Sandbox Shell';
      default:
        return 'Idle';
    }
  });

  function formatTime(ts?: number | null): string {
    if (!ts) return '-';
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function focusTerminal() {
    xterm?.focus();
  }

  function writeIdleHint() {
    if (!xterm) return;
    xterm.reset();
    xterm.writeln('\x1b[2mAntigravity Sandbox PTY ready.\x1b[0m');
    xterm.writeln(
      '\x1b[2mClick "Connect Antigravity CLI Auth" or "Open Sandbox Shell" above, then type directly here.\x1b[0m'
    );
  }

  function syncResizeToSandbox(immediate = false) {
    if (!xterm || !fitAddon) return;
    try {
      fitAddon.fit();
      termCols = xterm.cols;
      termRows = xterm.rows;
    } catch {
      return;
    }

    if (!isReachable) return;

    const send = () => {
      if (!xterm) return;
      void api.resizeTerminal(xterm.cols, xterm.rows).catch(() => {});
    };

    if (resizeTimer) {
      clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    if (immediate) {
      send();
    } else {
      resizeTimer = setTimeout(send, 150);
    }
  }

  async function flushInputQueue() {
    if (flushingInput || !pendingInput) return;
    flushingInput = true;
    try {
      while (pendingInput) {
        const chunk = pendingInput;
        pendingInput = '';
        try {
          await api.sendTerminalInput(chunk);
        } catch (err) {
          actionError = err instanceof Error ? err.message : 'Failed to send keystrokes to terminal.';
          pendingInput = '';
          break;
        }
      }
    } finally {
      flushingInput = false;
    }
  }

  function enqueueInput(data: string) {
    if (!isRunning) {
      actionError = 'Start a session above first before typing in the terminal.';
      return;
    }
    actionError = null;
    pendingInput += data;
    void flushInputQueue();
  }

  function disconnectStream() {
    if (terminalEs) {
      terminalEs.close();
      terminalEs = null;
    }
    streamConnected = false;
  }

  function connectStream() {
    disconnectStream();
    if (!antigravityEnabled) return;

    const es = new EventSource('/api/antigravity/terminal/stream', { withCredentials: true });
    terminalEs = es;

    es.onopen = () => {
      streamConnected = true;
    };

    es.addEventListener('replay', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as {
          rawOutput?: string;
          status?: TerminalStatusSnapshot;
        };
        if (payload.status) {
          status = { ...payload.status, output: status?.output ?? '' };
        }
        if (xterm) {
          xterm.reset();
          if (payload.rawOutput) {
            xterm.write(payload.rawOutput);
          } else {
            writeIdleHint();
          }
        }
        streamConnected = true;
        loading = false;
        syncResizeToSandbox(true);
      } catch {
        // Ignore malformed SSE event
      }
    });

    es.addEventListener('reset', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as {
          rawOutput?: string;
          status?: TerminalStatusSnapshot;
        };
        if (payload.status) {
          status = { ...payload.status, output: status?.output ?? '' };
        }
        if (xterm) {
          xterm.reset();
          if (payload.rawOutput) {
            xterm.write(payload.rawOutput);
          } else {
            writeIdleHint();
          }
        }
      } catch {
        // Ignore malformed SSE event
      }
    });

    es.addEventListener('chunk', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as { data?: string };
        if (payload.data && xterm) {
          xterm.write(payload.data);
        }
      } catch {
        // Ignore malformed SSE event
      }
    });

    es.addEventListener('meta', (ev) => {
      try {
        const nextMeta = JSON.parse((ev as MessageEvent).data) as TerminalStatusSnapshot;
        status = { ...nextMeta, output: status?.output ?? '' };
      } catch {
        // Ignore malformed SSE event
      }
    });

    es.addEventListener('bridge_error', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as { bridgeError?: string };
        streamConnected = false;
        if (status) {
          status = {
            ...status,
            bridgeReachable: false,
            bridgeError: payload.bridgeError || 'Terminal stream unavailable.'
          };
        }
      } catch {
        // Ignore parse error
      }
    });

    es.onerror = () => {
      streamConnected = false;
    };
  }

  async function loadStatus() {
    if (status) refreshing = true;
    else loading = true;
    fetchError = null;
    try {
      const next = await api.getTerminalStatus();
      status = next;
      if (next.bridgeReachable && !terminalEs) {
        connectStream();
      }
    } catch (err) {
      fetchError = err instanceof Error ? err.message : 'Failed to reach sandbox terminal API.';
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  async function handleAutoConnect() {
    busyAction = 'auto_connect';
    actionError = null;
    actionNotice = null;
    try {
      const res = await api.autoConnectSandbox();
      onConfigUpdated?.(res.config);
      status = res.terminalStatus;
      if (res.terminalStatus.bridgeReachable) {
        actionNotice = `Connected automatically to sandbox bridge (${res.config.antigravity.endpoint}).`;
        connectStream();
      } else {
        actionError =
          res.terminalStatus.bridgeError ||
          'Sandbox container did not respond yet. Ensure agy-sandbox is running in Docker Compose.';
      }
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Auto-connect failed.';
    } finally {
      busyAction = null;
    }
  }

  async function launchSession(mode: TerminalSessionMode) {
    busyAction = mode;
    actionError = null;
    actionNotice = null;
    try {
      if (fitAddon && xterm) {
        try {
          fitAddon.fit();
          termCols = xterm.cols;
          termRows = xterm.rows;
        } catch {
          // Ignore fit failure
        }
      }
      if (!terminalEs) {
        connectStream();
      }
      status = await api.startTerminal(mode, undefined, termCols, termRows);
      if (mode === 'gemini_auth') {
        actionNotice =
          'Antigravity CLI (agy) started in Remote SSH OAuth mode. Type or use Arrow keys + Enter directly inside the terminal below.';
      } else if (mode === 'gemini_cli') {
        actionNotice = 'Antigravity CLI (agy) started. Click inside the terminal to interact directly.';
      } else {
        actionNotice = 'Sandbox shell started. Type commands directly inside the terminal below.';
      }
      focusTerminal();
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Failed to start terminal session.';
    } finally {
      busyAction = null;
    }
  }

  async function handleStop() {
    busyAction = 'stop';
    actionError = null;
    actionNotice = null;
    try {
      status = await api.stopTerminal();
      actionNotice = 'Terminal session stopped.';
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Failed to stop terminal session.';
    } finally {
      busyAction = null;
    }
  }

  async function handleClear() {
    busyAction = 'clear';
    actionError = null;
    try {
      status = await api.clearTerminal();
      xterm?.reset();
      if (!isRunning) writeIdleHint();
      focusTerminal();
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Failed to clear terminal output.';
    } finally {
      busyAction = null;
    }
  }

  async function handleAuthCodeSubmit(event: SubmitEvent) {
    event.preventDefault();
    const code = authCodeInput.trim();
    if (!code) {
      actionError = 'Paste the verification code from Google first.';
      return;
    }
    authCodeInput = '';
    enqueueInput(`${code}\r`);
    actionNotice = 'Verification code sent to Antigravity CLI.';
    focusTerminal();
  }

  async function handlePasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        enqueueInput(text);
        focusTerminal();
      }
    } catch {
      actionError = 'Clipboard read blocked by browser. Click inside the terminal and press Ctrl+V / Cmd+V.';
    }
  }

  async function handleCopyAuthUrl() {
    if (!status?.authUrl) return;
    try {
      await navigator.clipboard.writeText(status.authUrl);
      copiedAuthUrl = true;
      setTimeout(() => {
        copiedAuthUrl = false;
      }, 2000);
    } catch {
      actionError = 'Clipboard copy failed. Select and copy the URL manually.';
    }
  }

  function sendQuickKey(seq: string) {
    enqueueInput(seq);
    focusTerminal();
  }

  onMount(() => {
    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: 'bar',
      customGlyphs: true,
      scrollOnUserInput: true,
      fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 13.5,
      lineHeight: 1.05,
      scrollback: 3000,
      convertEol: false,
      theme: {
        background: '#0d1117',
        foreground: '#e6edf3',
        cursor: '#f58231',
        cursorAccent: '#0d1117',
        selectionBackground: 'rgba(245, 130, 49, 0.32)',
        black: '#161b22',
        red: '#f87171',
        green: '#4ade80',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e6edf3',
        brightBlack: '#6e7681',
        brightRed: '#fca5a5',
        brightGreen: '#86efac',
        brightYellow: '#fde047',
        brightBlue: '#93c5fd',
        brightMagenta: '#d8b4fe',
        brightCyan: '#67e8f9',
        brightWhite: '#ffffff'
      }
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    xterm = term;
    fitAddon = fit;

    if (terminalHostEl) {
      term.open(terminalHostEl);
      try {
        fit.fit();
        termCols = term.cols;
        termRows = term.rows;
      } catch {
        // Ignore initial fit error
      }
      writeIdleHint();
    }

    const dataDisposable = term.onData((data) => {
      enqueueInput(data);
    });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && terminalHostEl
        ? new ResizeObserver(() => {
            syncResizeToSandbox(false);
          })
        : null;
    if (resizeObserver && terminalHostEl) {
      resizeObserver.observe(terminalHostEl);
    }

    const onFramePointerDown = () => {
      term.focus();
    };
    terminalFrameEl?.addEventListener('pointerdown', onFramePointerDown);

    void loadStatus();

    return () => {
      terminalFrameEl?.removeEventListener('pointerdown', onFramePointerDown);
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeObserver?.disconnect();
      dataDisposable.dispose();
      disconnectStream();
      term.dispose();
      xterm = null;
      fitAddon = null;
    };
  });
</script>

<section class="space-y-4">
  <div class="panel space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="space-y-1 min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="section-title">Antigravity CLI (agy) Sandbox Terminal</h2>
          {#if isRunning}
            <span class="tag tag-ok mono">Running: {activeModeLabel}</span>
          {:else if isReachable}
            <span class="tag mono">Sandbox Ready</span>
          {:else if !loading}
            <span class="tag tag-warn mono">Bridge Offline</span>
          {/if}
        </div>
        <p class="section-desc">
          Interactive PTY terminal inside the isolated container. Click directly on the terminal screen to type commands, navigate menus, and complete Google OAuth.
        </p>
      </div>

      <button
        type="button"
        class="btn btn-ghost btn-sm min-h-11 gap-1.5"
        onclick={() => {
          void loadStatus();
          if (antigravityEnabled) connectStream();
        }}
        disabled={refreshing || loading}
      >
        <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
        <span>Reconnect</span>
      </button>
    </div>

    {#if !antigravityEnabled || (status && !status.bridgeReachable)}
      <div class="banner banner-warn flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0 flex-1">
          {#if !antigravityEnabled}
            Antigravity Sandbox Bridge is currently standby. Click <strong>Auto-Connect Sandbox</strong> to pair automatically with the internal container.
          {:else}
            Sandbox bridge needs re-pairing ({status?.bridgeError || 'unreachable'}). Click <strong>Auto-Connect Sandbox</strong> to sync endpoint and token automatically.
          {/if}
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm min-h-11 gap-1.5 shrink-0"
          onclick={handleAutoConnect}
          disabled={busyAction !== null}
        >
          <Plug size={15} />
          <span>{busyAction === 'auto_connect' ? 'Connecting...' : 'Auto-Connect Sandbox'}</span>
        </button>
      </div>
    {/if}

    {#if fetchError}
      <div class="banner banner-err" role="alert">{fetchError}</div>
    {/if}

    {#if actionError}
      <div class="banner banner-err" role="alert">{actionError}</div>
    {/if}

    {#if actionNotice}
      <div class="banner banner-ok" role="status">{actionNotice}</div>
    {/if}

    <!-- Primary launch controls -->
    <div class="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        class="btn btn-primary min-h-11 gap-2"
        onclick={() => launchSession('gemini_auth')}
        disabled={!isReachable || busyAction !== null}
      >
        <KeyRound size={16} />
        <span>{busyAction === 'gemini_auth' ? 'Starting Auth...' : 'Connect Antigravity CLI Auth'}</span>
      </button>

      <button
        type="button"
        class="btn btn-outline min-h-11 gap-2"
        onclick={() => launchSession('gemini_cli')}
        disabled={!isReachable || busyAction !== null}
      >
        <Play size={15} />
        <span>{busyAction === 'gemini_cli' ? 'Launching...' : 'Launch Antigravity CLI (agy)'}</span>
      </button>

      <button
        type="button"
        class="btn btn-outline min-h-11 gap-2"
        onclick={() => launchSession('shell')}
        disabled={!isReachable || busyAction !== null}
      >
        <Terminal size={15} />
        <span>{busyAction === 'shell' ? 'Opening...' : 'Open Sandbox Shell'}</span>
      </button>

      {#if isRunning}
        <button
          type="button"
          class="btn btn-error btn-outline min-h-11 gap-1.5"
          onclick={handleStop}
          disabled={busyAction !== null}
        >
          <Square size={14} />
          <span>Stop</span>
        </button>
      {/if}

      <button
        type="button"
        class="btn btn-ghost min-h-11 gap-1.5"
        onclick={handleClear}
        disabled={!isReachable || busyAction !== null}
      >
        <Trash2 size={15} />
        <span>Clear</span>
      </button>
    </div>

    <!-- Runtime telemetry strip -->
    {#if loading && !status}
      <div class="flex items-center gap-2 text-sm text-secondary py-2">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Checking sandbox terminal status...</span>
      </div>
    {:else if status}
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
        <div class="stat-tile">
          <div class="stat-label">Antigravity CLI (agy)</div>
          <div class="stat-val mono">{status.agyBinAvailable ? 'Installed' : 'Missing'}</div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">PTY Stream</div>
          <div class="stat-val mono">{streamConnected ? `Live (${termCols}x${termRows})` : 'Standby'}</div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">Process PID</div>
          <div class="stat-val mono">{status.pid ?? '-'}</div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">Last Update</div>
          <div class="stat-val mono">{formatTime(status.updatedAt)}</div>
        </div>
      </div>
    {/if}
  </div>

  <!-- Detected Google OAuth Interactive Helper -->
  {#if status?.authUrl}
    <div class="panel auth-card space-y-3" role="region" aria-label="Google OAuth login helper">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="space-y-1">
          <div class="flex items-center gap-2">
            <KeyRound size={16} class="text-primary shrink-0" />
            <h3 class="font-semibold text-sm">Google OAuth Login Link Detected</h3>
          </div>
          <p class="text-xs text-secondary">
            Step 1: Open the Google authorization page in a new tab and sign in. Step 2: Copy the alphanumeric authorization code shown by Google and paste it below (or directly in the terminal).
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <a
            href={status.authUrl}
            target="_blank"
            rel="noopener noreferrer"
            class="btn btn-primary btn-sm min-h-11 gap-1.5"
          >
            <ExternalLink size={15} />
            <span>Open Google Auth Page</span>
          </a>
          <button
            type="button"
            class="btn btn-outline btn-sm min-h-11 gap-1.5"
            onclick={handleCopyAuthUrl}
          >
            {#if copiedAuthUrl}
              <Check size={15} />
              <span>Copied</span>
            {:else}
              <Copy size={15} />
              <span>Copy URL</span>
            {/if}
          </button>
        </div>
      </div>

      <div class="auth-url-box mono">{status.authUrl}</div>

      <form class="flex flex-col sm:flex-row gap-2" onsubmit={handleAuthCodeSubmit}>
        <label for="gemini-auth-code" class="sr-only">Google authorization code</label>
        <input
          id="gemini-auth-code"
          type="text"
          class="input input-bordered flex-1 min-h-11 mono text-sm"
          bind:value={authCodeInput}
          placeholder="Paste verification code from Google here..."
          autocomplete="off"
          spellcheck="false"
        />
        <button
          type="submit"
          class="btn btn-primary min-h-11 gap-1.5"
          disabled={!isRunning || busyAction !== null || !authCodeInput.trim()}
        >
          <Send size={15} />
          <span>Submit Code</span>
        </button>
      </form>
    </div>
  {/if}

  <!-- Direct Interactive xterm.js Terminal -->
  <div class="panel p-0 overflow-hidden">
    <div class="terminal-topbar">
      <div class="flex flex-wrap items-center gap-2 min-w-0">
        <Terminal size={15} class="text-primary shrink-0" />
        <span class="font-semibold text-xs">Interactive PTY</span>
        {#if status?.command}
          <span class="text-xs mono text-secondary truncate max-w-[220px] sm:max-w-[420px]" title={status.command}>
            $ {status.command}
          </span>
        {/if}
        {#if !isRunning && status?.exitCode !== null && status?.exitCode !== undefined}
          <span class={`tag mono ${status.exitCode === 0 ? 'tag-ok' : 'tag-err'}`}>
            Exit {status.exitCode}
          </span>
        {/if}
      </div>

      <span class="text-xs text-secondary hidden sm:inline">
        Click inside terminal to type directly (Ctrl+V / Cmd+V to paste)
      </span>
    </div>

    <div
      bind:this={terminalFrameEl}
      class="xterm-frame"
      aria-label="Interactive Antigravity sandbox terminal"
    >
      <div bind:this={terminalHostEl} class="xterm-host"></div>
    </div>

    <!-- Compact touch / TUI shortcut bar (no separate text input) -->
    <div class="terminal-footer">
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 min-w-9 mono"
          onclick={() => sendQuickKey('\x1b[A')}
          disabled={!isRunning}
          aria-label="Send Arrow Up"
          title="Arrow Up"
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 min-w-9 mono"
          onclick={() => sendQuickKey('\x1b[B')}
          disabled={!isRunning}
          aria-label="Send Arrow Down"
          title="Arrow Down"
        >
          <ArrowDown size={14} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 px-2.5 mono"
          onclick={() => sendQuickKey('\r')}
          disabled={!isRunning}
          title="Send Enter"
        >
          <CornerDownLeft size={13} />
          <span>Enter</span>
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 px-2.5 mono"
          onclick={() => sendQuickKey('\t')}
          disabled={!isRunning}
          title="Send Tab"
        >
          Tab
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 px-2.5 mono"
          onclick={() => sendQuickKey('\x1b')}
          disabled={!isRunning}
          title="Send Escape"
        >
          Esc
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 px-2.5 gap-1"
          onclick={handlePasteClipboard}
          disabled={!isRunning}
          title="Paste clipboard into terminal"
        >
          <ClipboardPaste size={13} />
          <span>Paste</span>
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 px-2.5 mono text-warning"
          onclick={() => sendQuickKey('\x03')}
          disabled={!isRunning}
          title="Send Ctrl+C interrupt"
        >
          Ctrl+C
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs min-h-9 px-2.5 mono"
          onclick={() => sendQuickKey('\x04')}
          disabled={!isRunning}
          title="Send Ctrl+D (EOF / exit)"
        >
          Ctrl+D
        </button>
      </div>

      <span class="text-xs text-secondary">
        Auth credentials persist in <span class="mono">/home/agent/.gemini</span>
      </span>
    </div>
  </div>
</section>

<style>
  .text-secondary {
    color: var(--text-secondary);
  }

  .stat-tile {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    min-width: 0;
  }

  .stat-label {
    font-size: 11px;
    color: var(--text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .stat-val {
    font-size: 13px;
    font-weight: 600;
    margin-top: 2px;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .auth-card {
    border-color: var(--accent);
  }

  .auth-url-box {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    font-size: 12px;
    word-break: break-all;
    user-select: all;
    color: var(--text-primary);
  }

  .terminal-topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
  }

  .xterm-frame {
    background: #0d1117;
    padding: 12px 14px;
    cursor: text;
    width: 100%;
    overflow: hidden;
  }

  .xterm-host {
    width: 100%;
    height: 520px;
  }

  @media (min-width: 1280px) {
    .xterm-host {
      height: 600px;
    }
  }

  .terminal-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
  }
</style>
