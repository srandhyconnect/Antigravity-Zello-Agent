<script lang="ts">
  import { onMount, tick } from 'svelte';
  import {
    ArrowDown,
    ArrowUp,
    Check,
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

  let commandInput = $state('');
  let authCodeInput = $state('');
  let copiedAuthUrl = $state(false);
  let autoScroll = $state(true);

  let terminalOutputEl: HTMLPreElement | null = $state(null);
  let commandInputEl: HTMLInputElement | null = $state(null);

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

  async function scrollOutputToBottom() {
    if (!autoScroll) return;
    await tick();
    if (terminalOutputEl) {
      terminalOutputEl.scrollTop = terminalOutputEl.scrollHeight;
    }
  }

  async function loadStatus(silent = false) {
    if (!silent) {
      if (status) refreshing = true;
      else loading = true;
    }
    fetchError = null;
    try {
      const prevLen = status?.output.length ?? 0;
      const next = await api.getTerminalStatus();
      status = next;
      if (next.output.length !== prevLen) {
        await scrollOutputToBottom();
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
      status = await api.startTerminal(mode);
      if (mode === 'gemini_auth') {
        actionNotice =
          'Antigravity CLI (agy) interactive auth started in Remote SSH OAuth mode. Select Google OAuth if prompted, open the detected URL, and paste the verification code below.';
      } else if (mode === 'gemini_cli') {
        actionNotice = 'Antigravity CLI (agy) interactive session started inside the sandbox.';
      } else {
        actionNotice = 'Sandbox shell started inside the container workspace.';
      }
      await scrollOutputToBottom();
      commandInputEl?.focus();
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
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Failed to clear terminal output.';
    } finally {
      busyAction = null;
    }
  }

  async function sendRawInput(raw: string, notice?: string) {
    if (!isRunning) {
      actionError = 'Start a terminal session first before sending input.';
      return;
    }
    busyAction = 'input';
    actionError = null;
    try {
      status = await api.sendTerminalInput(raw);
      if (notice) actionNotice = notice;
      await scrollOutputToBottom();
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Failed to send input to terminal.';
    } finally {
      busyAction = null;
    }
  }

  async function handleCommandSubmit(event: SubmitEvent) {
    event.preventDefault();
    const payload = commandInput;
    commandInput = '';
    await sendRawInput(`${payload}\r`);
    commandInputEl?.focus();
  }

  async function handleAuthCodeSubmit(event: SubmitEvent) {
    event.preventDefault();
    const code = authCodeInput.trim();
    if (!code) {
      actionError = 'Paste the verification code from Google first.';
      return;
    }
    authCodeInput = '';
    await sendRawInput(`${code}\r`, 'Verification code sent to Antigravity CLI.');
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

  onMount(() => {
    void loadStatus();
    const timer = setInterval(() => {
      if (status?.running || status?.authUrl === null) {
        if (status?.running) {
          void loadStatus(true);
        }
      }
    }, 700);
    return () => {
      clearInterval(timer);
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
          Run interactive Antigravity CLI (agy) authentication or sandbox shell commands directly inside the isolated container without exposing host root.
        </p>
      </div>

      <button
        type="button"
        class="btn btn-ghost btn-sm min-h-11 gap-1.5"
        onclick={() => loadStatus(false)}
        disabled={refreshing || loading}
      >
        <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
        <span>Refresh</span>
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
        disabled={!isReachable || busyAction !== null || !status?.output}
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
          <div class="stat-label">Fallback Gemini CLI</div>
          <div class="stat-val mono">{status.geminiBinAvailable ? 'Installed' : 'Not installed'}</div>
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
            Step 1: Open the Google authorization page in a new tab and sign in. Step 2: Copy the alphanumeric authorization code shown by Google and paste it below to send directly to Antigravity CLI (agy).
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

  <!-- Live Terminal Output & Interactive Stdin -->
  <div class="panel space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="font-semibold text-sm">Live Terminal Output</h3>
        {#if status?.command}
          <span class="text-xs mono text-secondary truncate max-w-[260px] sm:max-w-[460px]" title={status.command}>
            $ {status.command}
          </span>
        {/if}
        {#if !isRunning && status?.exitCode !== null && status?.exitCode !== undefined}
          <span class={`tag mono ${status.exitCode === 0 ? 'tag-ok' : 'tag-err'}`}>
            Exit {status.exitCode}
          </span>
        {/if}
      </div>

      <label class="inline-flex items-center gap-2 text-xs text-secondary cursor-pointer min-h-9">
        <input type="checkbox" class="checkbox checkbox-xs" bind:checked={autoScroll} />
        <span>Auto-scroll</span>
      </label>
    </div>

    <pre
      bind:this={terminalOutputEl}
      class="terminal-screen mono"
      aria-live="polite"
      aria-label="Sandbox terminal output"
    >{status?.output?.trim()
      ? status.output
      : 'No terminal output yet.\nClick "Connect Antigravity CLI Auth" to log in with Google inside the sandbox, or open a Sandbox Shell.'}</pre>

    <form class="flex flex-col sm:flex-row gap-2" onsubmit={handleCommandSubmit}>
      <label for="sandbox-stdin-input" class="sr-only">Terminal command or interactive input</label>
      <input
        id="sandbox-stdin-input"
        bind:this={commandInputEl}
        type="text"
        class="input input-bordered flex-1 min-h-11 mono text-sm"
        bind:value={commandInput}
        placeholder={isRunning
          ? 'Type a command or prompt response and press Enter...'
          : 'Start a session above to send interactive input'}
        disabled={!isRunning}
        autocomplete="off"
        spellcheck="false"
      />

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          class="btn btn-primary min-h-11 gap-1.5 flex-1 sm:flex-none"
          disabled={!isRunning || busyAction !== null}
        >
          <Send size={15} />
          <span>Send</span>
        </button>

        <button
          type="button"
          class="btn btn-outline min-h-11 gap-1.5"
          onclick={() => sendRawInput('\r')}
          disabled={!isRunning || busyAction !== null}
          title="Send Enter key"
        >
          <CornerDownLeft size={15} />
          <span>Enter</span>
        </button>

        <button
          type="button"
          class="btn btn-outline min-h-11 min-w-11 px-2.5"
          onclick={() => sendRawInput('\x1b[A')}
          disabled={!isRunning || busyAction !== null}
          aria-label="Send Arrow Up key"
          title="Arrow Up (menu navigation)"
        >
          <ArrowUp size={15} />
        </button>

        <button
          type="button"
          class="btn btn-outline min-h-11 min-w-11 px-2.5"
          onclick={() => sendRawInput('\x1b[B')}
          disabled={!isRunning || busyAction !== null}
          aria-label="Send Arrow Down key"
          title="Arrow Down (menu navigation)"
        >
          <ArrowDown size={15} />
        </button>

        <button
          type="button"
          class="btn btn-outline min-h-11 mono text-xs"
          onclick={() => sendRawInput('\x1b')}
          disabled={!isRunning || busyAction !== null}
          title="Send Escape key"
        >
          Esc
        </button>

        <button
          type="button"
          class="btn btn-outline btn-warning min-h-11 mono text-xs"
          onclick={() => sendRawInput('\x03', 'Sent Ctrl+C interrupt.')}
          disabled={!isRunning || busyAction !== null}
          title="Send Ctrl+C interrupt signal"
        >
          Ctrl+C
        </button>
      </div>
    </form>

    <p class="text-xs text-secondary">
      Credentials created by Antigravity CLI (agy) login are stored inside the persistent sandbox volume (<span class="mono">/home/agent/.gemini</span>) and survive container restarts on Dokploy.
    </p>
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

  .terminal-screen {
    margin: 0;
    min-height: 280px;
    max-height: 460px;
    overflow: auto;
    padding: 14px 16px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: #101418;
    color: #e8eef4;
    font-size: 12.5px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
