<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Eye,
    EyeOff,
    Globe,
    KeyRound,
    Plug,
    Plus,
    Power,
    RefreshCw,
    RotateCw,
    Terminal,
    Trash2,
    X
  } from '@lucide/svelte';
  import type {
    McpServerCreateInput,
    McpServerInfo,
    McpServerListResponse,
    McpServerType
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    antigravityEnabled: boolean;
  }

  interface KeyValueRow {
    id: number;
    key: string;
    value: string;
    reveal: boolean;
  }

  const MCP_SERVER_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
  const MCP_HEADER_KEY_RE = /^[a-zA-Z0-9-]+$/;
  const MCP_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

  let { antigravityEnabled }: Props = $props();

  let data = $state<McpServerListResponse | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let fetchError = $state<string | null>(null);
  let actionError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);
  let reloadingSession = $state(false);
  let togglingName = $state<string | null>(null);
  let confirmRemoveName = $state<string | null>(null);
  let removingName = $state<string | null>(null);

  // Registration form state
  let serverType = $state<McpServerType>('http');
  let serverName = $state('');
  let serverUrl = $state('');
  let command = $state('');
  let argsText = $state('');
  let nextRowId = 1;
  let headerRows = $state<KeyValueRow[]>([]);
  let envRows = $state<KeyValueRow[]>([]);
  let submitting = $state(false);
  let formError = $state<string | null>(null);
  let formNotice = $state<string | null>(null);

  let nameInputEl: HTMLInputElement | null = $state(null);

  const servers = $derived(data?.servers ?? []);
  const enabledCount = $derived(servers.filter((s) => s.enabled).length);
  const disabledCount = $derived(servers.filter((s) => !s.enabled).length);

  function formatTime(ts?: number): string {
    if (!ts) return '-';
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function formatStdioTarget(server: McpServerInfo): string {
    const parts = [server.command || '', ...(server.args ?? [])].filter(Boolean);
    return parts.join(' ');
  }

  function parseArgsString(raw: string): string[] {
    const result: string[] = [];
    let current = '';
    let quote: '"' | "'" | null = null;
    let escaping = false;

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (escaping) {
        current += ch;
        escaping = false;
        continue;
      }
      if (ch === '\\' && quote !== "'") {
        escaping = true;
        continue;
      }
      if (quote) {
        if (ch === quote) {
          quote = null;
        } else {
          current += ch;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (/\s/.test(ch)) {
        if (current) {
          result.push(current);
          current = '';
        }
        continue;
      }
      current += ch;
    }

    if (current) {
      result.push(current);
    }
    return result;
  }

  function addHeaderRow() {
    headerRows = [...headerRows, { id: nextRowId++, key: '', value: '', reveal: false }];
  }

  function removeHeaderRow(id: number) {
    headerRows = headerRows.filter((row) => row.id !== id);
  }

  function addEnvRow() {
    envRows = [...envRows, { id: nextRowId++, key: '', value: '', reveal: false }];
  }

  function removeEnvRow(id: number) {
    envRows = envRows.filter((row) => row.id !== id);
  }

  function focusRegistrationForm() {
    nameInputEl?.focus();
    nameInputEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function loadServers(initial = false) {
    if (initial) {
      loading = true;
    } else {
      refreshing = true;
    }
    fetchError = null;
    try {
      data = await api.listMcpServers();
    } catch (err) {
      fetchError = err instanceof Error ? err.message : 'Unable to load MCP servers.';
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  async function handleReloadSession() {
    reloadingSession = true;
    actionError = null;
    actionNotice = null;
    try {
      await api.resetAntigravitySession();
      actionNotice = 'Warm Antigravity CLI session reloaded. Active MCP tools are now refreshed.';
    } catch (err) {
      actionError =
        err instanceof Error ? err.message : 'Failed to reload Antigravity CLI session.';
    } finally {
      reloadingSession = false;
    }
  }

  async function handleToggle(server: McpServerInfo) {
    togglingName = server.name;
    actionError = null;
    actionNotice = null;
    confirmRemoveName = null;
    const nextEnabled = !server.enabled;
    try {
      data = await api.toggleMcpServer(server.name, nextEnabled);
      actionNotice = `${nextEnabled ? 'Enabled' : 'Disabled'} MCP server "${server.name}". Click Reload Session to apply immediately.`;
    } catch (err) {
      actionError =
        err instanceof Error ? err.message : `Failed to update MCP server "${server.name}".`;
    } finally {
      togglingName = null;
    }
  }

  async function handleConfirmRemove(name: string) {
    removingName = name;
    actionError = null;
    actionNotice = null;
    try {
      data = await api.removeMcpServer(name);
      confirmRemoveName = null;
      actionNotice = `Removed MCP server "${name}". Click Reload Session to apply immediately.`;
    } catch (err) {
      actionError =
        err instanceof Error ? err.message : `Failed to remove MCP server "${name}".`;
    } finally {
      removingName = null;
    }
  }

  async function handleRegister(event: SubmitEvent) {
    event.preventDefault();
    formError = null;
    formNotice = null;
    actionError = null;

    const cleanName = serverName.trim();
    if (!MCP_SERVER_NAME_RE.test(cleanName)) {
      formError =
        'Server name must be 1 to 64 characters using letters, numbers, dots, underscores, or hyphens.';
      return;
    }

    let payload: McpServerCreateInput;

    if (serverType === 'http') {
      const cleanUrl = serverUrl.trim();
      if (!cleanUrl) {
        formError = 'Enter the Streamable HTTP server URL (http:// or https://).';
        return;
      }
      try {
        const parsed = new URL(cleanUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          formError = 'Server URL must start with http:// or https://.';
          return;
        }
      } catch {
        formError = 'Enter a valid http:// or https:// URL.';
        return;
      }

      const headers: Record<string, string> = {};
      for (const row of headerRows) {
        const k = row.key.trim();
        const v = row.value;
        if (!k && !v) continue;
        if (!k) {
          formError = 'Every HTTP header row with a value must include a header name.';
          return;
        }
        if (!MCP_HEADER_KEY_RE.test(k)) {
          formError = `Invalid HTTP header name "${k}". Use letters, numbers, and hyphens only.`;
          return;
        }
        if (/[\r\n\0]/.test(v)) {
          formError = `Header "${k}" contains unsupported control characters.`;
          return;
        }
        headers[k] = v;
      }

      payload = {
        name: cleanName,
        type: 'http',
        serverUrl: cleanUrl,
        ...(Object.keys(headers).length > 0 ? { headers } : {})
      };
    } else {
      const cleanCommand = command.trim();
      if (!cleanCommand) {
        formError = 'Enter the executable command for the Local Stdio server.';
        return;
      }
      if (/[\r\n\0]/.test(cleanCommand)) {
        formError = 'Command contains unsupported control characters.';
        return;
      }

      const parsedArgs = parseArgsString(argsText);
      const env: Record<string, string> = {};
      for (const row of envRows) {
        const k = row.key.trim();
        const v = row.value;
        if (!k && !v) continue;
        if (!k) {
          formError = 'Every environment variable row with a value must include a key name.';
          return;
        }
        if (!MCP_ENV_KEY_RE.test(k)) {
          formError = `Invalid environment variable name "${k}". Use letters, digits, and underscores only.`;
          return;
        }
        if (/[\r\n\0]/.test(v)) {
          formError = `Environment variable "${k}" contains unsupported control characters.`;
          return;
        }
        env[k] = v;
      }

      payload = {
        name: cleanName,
        type: 'stdio',
        command: cleanCommand,
        ...(parsedArgs.length > 0 ? { args: parsedArgs } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {})
      };
    }

    submitting = true;
    try {
      data = await api.addMcpServer(payload);
      formNotice = `Registered MCP server "${cleanName}". Click Reload Session above to activate its tools immediately.`;
      serverName = '';
      serverUrl = '';
      command = '';
      argsText = '';
      headerRows = [];
      envRows = [];
    } catch (err) {
      formError = err instanceof Error ? err.message : 'Failed to register MCP server.';
    } finally {
      submitting = false;
    }
  }

  onMount(() => {
    void loadServers(true);
  });
</script>

<section class="space-y-5" aria-label="Antigravity MCP Servers management">
  <div class="panel space-y-4">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <Plug size={18} class="text-primary shrink-0" />
          <span>MCP Servers</span>
        </h2>
        <p class="panel-desc">
          View, enable, disable, and remove Model Context Protocol tool servers configured on the Antigravity host.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          disabled={reloadingSession || !antigravityEnabled}
          onclick={handleReloadSession}
        >
          <RotateCw size={15} class={reloadingSession ? 'animate-spin' : ''} />
          <span>{reloadingSession ? 'Reloading...' : 'Reload Session'}</span>
        </button>

        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          disabled={loading || refreshing}
          onclick={() => loadServers(false)}
        >
          <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>
    </div>

    {#if !antigravityEnabled}
      <div class="banner banner-warn" role="status">
        Antigravity CLI bridge is disabled. Enable it in the Antigravity CLI tab to list and manage host MCP servers.
      </div>
    {/if}

    {#if fetchError}
      <div class="banner banner-err flex flex-wrap items-center justify-between gap-3" role="alert">
        <span>{fetchError}</span>
        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => loadServers(false)}
        >
          <RefreshCw size={14} />
          <span>Retry</span>
        </button>
      </div>
    {/if}

    {#if data && !data.bridgeReachable && data.bridgeError && antigravityEnabled}
      <div class="banner banner-err flex flex-wrap items-center justify-between gap-3" role="alert">
        <span>Host bridge unreachable: {data.bridgeError}</span>
        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => loadServers(false)}
        >
          <RefreshCw size={14} />
          <span>Retry</span>
        </button>
      </div>
    {/if}

    {#if actionError}
      <div class="banner banner-err" role="alert">{actionError}</div>
    {/if}

    {#if actionNotice}
      <div class="banner banner-ok" role="status">{actionNotice}</div>
    {/if}

    {#if loading && !data}
      <div class="flex items-center gap-3 py-6 text-sm text-base-content/70">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Loading configured Antigravity MCP servers...</span>
      </div>
    {:else if data}
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/65">Configured Servers</div>
          <div class="text-lg font-semibold mono">{servers.length}</div>
          <div class="text-xs text-base-content/60">
            {data.bridgeReachable ? 'Host bridge connected' : 'Host bridge offline'}
          </div>
        </div>

        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/65">Active State</div>
          <div class="text-lg font-semibold mono">{enabledCount} enabled</div>
          <div class="text-xs text-base-content/60">{disabledCount} disabled</div>
        </div>

        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/65">Last Synced</div>
          <div class="text-sm font-semibold mono">{formatTime(data.updatedAt)}</div>
          <div class="text-xs text-base-content/60">Secrets stay masked on host</div>
        </div>
      </div>

      {#if servers.length === 0}
        <div class="rounded-lg border border-dashed border-base-300 bg-base-200/30 p-5 text-sm text-base-content/70 space-y-3">
          <div class="space-y-1">
            <p class="font-medium text-base-content m-0">No MCP servers configured yet.</p>
            <p class="m-0">
              Register a Streamable HTTP endpoint or Local Stdio command below to expose external tools to Antigravity.
            </p>
          </div>
          <button
            type="button"
            class="btn btn-primary btn-sm min-h-11 gap-1.5"
            onclick={focusRegistrationForm}
          >
            <Plus size={15} />
            <span>Register First MCP Server</span>
          </button>
        </div>
      {:else}
        <div class="space-y-3">
          {#each servers as server (server.name)}
            {@const isToggling = togglingName === server.name}
            {@const isConfirmingRemove = confirmRemoveName === server.name}
            {@const isRemoving = removingName === server.name}
            <article class="rounded-lg border border-base-300 bg-base-100 p-3.5 space-y-2.5">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="flex items-start gap-2.5 min-w-0 flex-1">
                  <div class="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
                    {#if server.type === 'http'}
                      <Globe size={17} />
                    {:else}
                      <Terminal size={17} />
                    {/if}
                  </div>
                  <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <h3 class="m-0 text-sm font-semibold mono break-all">{server.name}</h3>
                      <span
                        class={`badge badge-sm ${
                          server.type === 'http' ? 'badge-info badge-outline' : 'badge-ghost'
                        }`}
                      >
                        {server.type === 'http' ? 'HTTP' : 'Stdio'}
                      </span>
                      <span
                        class={`badge badge-sm ${
                          server.enabled ? 'badge-success' : 'badge-ghost'
                        }`}
                      >
                        {server.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>

                    <div class="text-xs mono text-base-content/75 break-all">
                      {#if server.type === 'http'}
                        {server.serverUrl || '(no URL configured)'}
                      {:else}
                        {formatStdioTarget(server) || '(no command configured)'}
                      {/if}
                    </div>
                  </div>
                </div>

                <div class="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    class={`btn btn-sm min-h-11 gap-1.5 ${
                      server.enabled ? 'btn-outline' : 'btn-primary'
                    }`}
                    disabled={isToggling || isRemoving || !antigravityEnabled}
                    onclick={() => handleToggle(server)}
                  >
                    <Power size={14} />
                    <span>
                      {#if isToggling}
                        Updating...
                      {:else if server.enabled}
                        Disable
                      {:else}
                        Enable
                      {/if}
                    </span>
                  </button>

                  {#if isConfirmingRemove}
                    <div class="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        class="btn btn-error btn-sm min-h-11 gap-1.5"
                        disabled={isRemoving}
                        onclick={() => handleConfirmRemove(server.name)}
                      >
                        <Trash2 size={14} />
                        <span>{isRemoving ? 'Removing...' : 'Confirm Remove'}</span>
                      </button>
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm min-h-11"
                        disabled={isRemoving}
                        onclick={() => (confirmRemoveName = null)}
                      >
                        Cancel
                      </button>
                    </div>
                  {:else}
                    <button
                      type="button"
                      class="btn btn-outline btn-error btn-sm min-h-11 gap-1.5"
                      disabled={isToggling || isRemoving || !antigravityEnabled}
                      onclick={() => (confirmRemoveName = server.name)}
                    >
                      <Trash2 size={14} />
                      <span>Remove</span>
                    </button>
                  {/if}
                </div>
              </div>

              {#if server.headerKeys.length > 0 || server.envKeys.length > 0}
                <div class="pt-2 border-t border-base-300 flex flex-wrap items-center gap-2 text-xs">
                  {#if server.headerKeys.length > 0}
                    <span class="inline-flex items-center gap-1 text-base-content/65">
                      <KeyRound size={12} />
                      <span>Headers:</span>
                    </span>
                    {#each server.headerKeys as key (key)}
                      <span class="badge badge-xs badge-outline mono">{key}</span>
                    {/each}
                  {/if}

                  {#if server.envKeys.length > 0}
                    <span class="inline-flex items-center gap-1 text-base-content/65">
                      <KeyRound size={12} />
                      <span>Env:</span>
                    </span>
                    {#each server.envKeys as key (key)}
                      <span class="badge badge-xs badge-outline mono">{key}</span>
                    {/each}
                  {/if}
                </div>
              {/if}
            </article>
          {/each}
        </div>
      {/if}
    {/if}
  </div>

  <div class="panel space-y-4">
    <div class="panel-header">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Plus size={18} class="text-primary shrink-0" />
          <span>Register MCP Server</span>
        </h3>
        <p class="panel-desc">
          Add or update a Streamable HTTP or Local Stdio MCP server on the host via Antigravity CLI.
        </p>
      </div>
    </div>

    <form onsubmit={handleRegister} class="space-y-4" autocomplete="off">
      <div class="space-y-2">
        <div class="text-xs font-medium text-base-content/75">Transport Type</div>
        <div class="join flex-wrap" role="group" aria-label="MCP transport type">
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item gap-1.5 ${
              serverType === 'http' ? 'btn-primary' : 'btn-outline'
            }`}
            onclick={() => {
              serverType = 'http';
              formError = null;
            }}
          >
            <Globe size={15} />
            <span>Streamable HTTP</span>
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item gap-1.5 ${
              serverType === 'stdio' ? 'btn-primary' : 'btn-outline'
            }`}
            onclick={() => {
              serverType = 'stdio';
              formError = null;
            }}
          >
            <Terminal size={15} />
            <span>Local Stdio</span>
          </button>
        </div>
      </div>

      <div class="form-grid two-col">
        <div class="field">
          <label for="mcp-server-name">Server Name</label>
          <input
            id="mcp-server-name"
            bind:this={nameInputEl}
            class="input input-bordered mono min-h-11"
            type="text"
            placeholder="kiwi-flights"
            bind:value={serverName}
          />
          <p class="field-hint">
            1 to 64 characters: letters, numbers, dots, underscores, or hyphens.
          </p>
        </div>

        {#if serverType === 'http'}
          <div class="field">
            <label for="mcp-server-url">Server URL</label>
            <input
              id="mcp-server-url"
              class="input input-bordered mono min-h-11"
              type="url"
              placeholder="https://mcp.example.com/mcp"
              bind:value={serverUrl}
            />
            <p class="field-hint">Must start with http:// or https://.</p>
          </div>
        {:else}
          <div class="field">
            <label for="mcp-command">Executable Command</label>
            <input
              id="mcp-command"
              class="input input-bordered mono min-h-11"
              type="text"
              placeholder="npx"
              bind:value={command}
            />
            <p class="field-hint">Binary name or absolute path on the host machine.</p>
          </div>
        {/if}

        {#if serverType === 'stdio'}
          <div class="field full-span">
            <label for="mcp-args">Arguments (Optional)</label>
            <textarea
              id="mcp-args"
              class="textarea textarea-bordered mono text-xs"
              rows="2"
              placeholder="-y @modelcontextprotocol/server-filesystem /work"
              bind:value={argsText}
            ></textarea>
            <p class="field-hint">
              Separate arguments with spaces or new lines. Use quotes around arguments with spaces.
            </p>
          </div>
        {/if}
      </div>

      {#if serverType === 'http'}
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-sm font-medium">HTTP Headers (Optional)</div>
              <p class="text-xs text-base-content/65 m-0">
                Header values are stored on the host and never returned to the browser.
              </p>
            </div>
            <button
              type="button"
              class="btn btn-outline btn-sm min-h-11 gap-1.5"
              onclick={addHeaderRow}
            >
              <Plus size={14} />
              <span>Add Header</span>
            </button>
          </div>

          {#if headerRows.length > 0}
            <div class="space-y-2">
              {#each headerRows as row (row.id)}
                <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    class="input input-bordered mono min-h-11 sm:col-span-4"
                    placeholder="Authorization"
                    aria-label="HTTP header name"
                    bind:value={row.key}
                  />
                  <div class="flex items-center gap-2 sm:col-span-8">
                    <input
                      type={row.reveal ? 'text' : 'password'}
                      class="input input-bordered mono min-h-11 flex-1 min-w-0"
                      placeholder="Bearer token"
                      aria-label="HTTP header value"
                      autocomplete="new-password"
                      data-1p-ignore
                      data-lpignore="true"
                      bind:value={row.value}
                    />
                    <button
                      type="button"
                      class="btn btn-outline btn-sm min-h-11 min-w-11 px-2.5"
                      aria-label={row.reveal ? 'Hide header value' : 'Show header value'}
                      onclick={() => (row.reveal = !row.reveal)}
                    >
                      {#if row.reveal}
                        <EyeOff size={15} />
                      {:else}
                        <Eye size={15} />
                      {/if}
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm min-h-11 min-w-11 px-2.5 text-error"
                      aria-label="Remove header row"
                      onclick={() => removeHeaderRow(row.id)}
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-sm font-medium">Environment Variables (Optional)</div>
              <p class="text-xs text-base-content/65 m-0">
                Secret environment values are written directly on the host and never shown back in the UI.
              </p>
            </div>
            <button
              type="button"
              class="btn btn-outline btn-sm min-h-11 gap-1.5"
              onclick={addEnvRow}
            >
              <Plus size={14} />
              <span>Add Env Var</span>
            </button>
          </div>

          {#if envRows.length > 0}
            <div class="space-y-2">
              {#each envRows as row (row.id)}
                <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    class="input input-bordered mono min-h-11 sm:col-span-4"
                    placeholder="API_TOKEN"
                    aria-label="Environment variable key"
                    bind:value={row.key}
                  />
                  <div class="flex items-center gap-2 sm:col-span-8">
                    <input
                      type={row.reveal ? 'text' : 'password'}
                      class="input input-bordered mono min-h-11 flex-1 min-w-0"
                      placeholder="Secret value"
                      aria-label="Environment variable value"
                      autocomplete="new-password"
                      data-1p-ignore
                      data-lpignore="true"
                      bind:value={row.value}
                    />
                    <button
                      type="button"
                      class="btn btn-outline btn-sm min-h-11 min-w-11 px-2.5"
                      aria-label={row.reveal ? 'Hide environment value' : 'Show environment value'}
                      onclick={() => (row.reveal = !row.reveal)}
                    >
                      {#if row.reveal}
                        <EyeOff size={15} />
                      {:else}
                        <Eye size={15} />
                      {/if}
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm min-h-11 min-w-11 px-2.5 text-error"
                      aria-label="Remove environment variable row"
                      onclick={() => removeEnvRow(row.id)}
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      {#if formError}
        <div class="banner banner-err" role="alert">{formError}</div>
      {/if}

      {#if formNotice}
        <div class="banner banner-ok" role="status">{formNotice}</div>
      {/if}

      <div class="actions-row">
        <button
          type="submit"
          class="btn btn-primary min-h-11 gap-2"
          disabled={submitting || !antigravityEnabled}
        >
          <Plug size={16} />
          <span>{submitting ? 'Registering...' : 'Register MCP Server'}</span>
        </button>
      </div>
    </form>
  </div>
</section>
