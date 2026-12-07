<script lang="ts">
  import { onMount } from 'svelte';
  import {
    ChevronDown,
    ChevronUp,
    Clock,
    Layers,
    RefreshCw,
    Square,
    Terminal
  } from '@lucide/svelte';
  import type {
    AntigravityJobInfo,
    AntigravityMonitorSnapshot
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    antigravityEnabled: boolean;
  }

  let { antigravityEnabled }: Props = $props();

  let monitor = $state<AntigravityMonitorSnapshot | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let fetchError = $state<string | null>(null);
  let actionError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);
  let cancellingJobId = $state<string | null>(null);

  let autoRefresh = $state(true);
  let jobFilter = $state<'all' | 'running' | 'completed' | 'failed'>('all');
  let logView = $state<'live' | 'persisted'>('live');
  let logErrorsOnly = $state(false);
  let expandedJobs = $state<Record<string, boolean>>({});

  const allJobs = $derived(monitor?.jobs ?? []);
  const runningCount = $derived(allJobs.filter((j) => j.status === 'running').length);
  const completedCount = $derived(allJobs.filter((j) => j.status === 'completed').length);
  const failedCount = $derived(
    allJobs.filter((j) => j.status === 'failed' || j.status === 'cancelled').length
  );

  const visibleJobs = $derived(
    allJobs.filter((job) => {
      if (jobFilter === 'all') return true;
      if (jobFilter === 'running') return job.status === 'running';
      if (jobFilter === 'completed') return job.status === 'completed';
      return job.status === 'failed' || job.status === 'cancelled';
    })
  );

  const visibleLiveEvents = $derived(
    (monitor?.events ?? []).filter((ev) => (!logErrorsOnly ? true : ev.level === 'error'))
  );

  const visiblePersistedLogs = $derived(
    (monitor?.persistedLogs ?? []).filter((entry) =>
      !logErrorsOnly ? true : entry.status === 'error'
    )
  );

  function formatTime(ts?: number): string {
    if (!ts) return '-';
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function formatDuration(job: AntigravityJobInfo): string {
    const ms =
      typeof job.latencyMs === 'number' && job.latencyMs > 0
        ? job.latencyMs
        : job.status === 'running'
          ? Math.max(0, Date.now() - job.startedAt)
          : job.finishedAt
            ? Math.max(0, job.finishedAt - job.startedAt)
            : 0;
    if (ms < 1000) return `${ms} ms`;
    const sec = Math.round(ms / 100) / 10;
    if (sec < 60) return `${sec} s`;
    const mins = Math.floor(sec / 60);
    const remSec = Math.round(sec % 60);
    return `${mins}m ${remSec}s`;
  }

  function statusBadgeClass(status: AntigravityJobInfo['status']): string {
    if (status === 'running') return 'badge-warning';
    if (status === 'completed') return 'badge-success';
    if (status === 'failed') return 'badge-error';
    return 'badge-ghost';
  }

  function sourceLabel(source?: AntigravityJobInfo['source']): string {
    if (source === 'proactive') return 'Subagent Update';
    if (source === 'subagent') return 'Subagent';
    return 'Background Job';
  }

  function toggleExpanded(jobId: string) {
    expandedJobs = {
      ...expandedJobs,
      [jobId]: !expandedJobs[jobId]
    };
  }

  async function loadMonitor(initial = false) {
    if (initial) {
      loading = true;
    } else {
      refreshing = true;
    }
    fetchError = null;
    try {
      monitor = await api.getAntigravityMonitor();
    } catch (err) {
      fetchError =
        err instanceof Error ? err.message : 'Unable to load subagent monitor snapshot.';
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  async function handleCancelJob(jobId: string) {
    cancellingJobId = jobId;
    actionError = null;
    actionNotice = null;
    try {
      await api.cancelAntigravityJob(jobId);
      actionNotice = `Cancelled job ${jobId}.`;
      await loadMonitor(false);
    } catch (err) {
      actionError = err instanceof Error ? err.message : `Failed to cancel job ${jobId}.`;
    } finally {
      cancellingJobId = null;
    }
  }

  onMount(() => {
    void loadMonitor(true);
    const interval = setInterval(() => {
      if (autoRefresh && !loading && !refreshing) {
        void loadMonitor(false);
      }
    }, 4000);
    return () => clearInterval(interval);
  });
</script>

<section class="space-y-5" aria-label="Subagents and background jobs monitor">
  <div class="panel space-y-4">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <Layers size={18} class="text-primary shrink-0" />
          <span>Subagents &amp; Background Jobs</span>
        </h2>
        <p class="panel-desc">
          Monitor active background workers, coordinator status, and live execution logs.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <label class="label cursor-pointer gap-2 py-0 px-2 min-h-11 rounded-lg border border-base-300 bg-base-200/50">
          <input
            type="checkbox"
            class="toggle toggle-xs toggle-primary"
            bind:checked={autoRefresh}
          />
          <span class="text-xs font-medium">Auto-refresh 4s</span>
        </label>

        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          disabled={loading || refreshing}
          onclick={() => loadMonitor(false)}
        >
          <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>
    </div>

    {#if !antigravityEnabled}
      <div class="banner banner-warn" role="status">
        Antigravity CLI bridge is disabled. Enable it in the Antigravity CLI tab to monitor live subagents and host jobs.
      </div>
    {/if}

    {#if fetchError}
      <div class="banner banner-err flex flex-wrap items-center justify-between gap-3" role="alert">
        <span>{fetchError}</span>
        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => loadMonitor(false)}
        >
          <RefreshCw size={14} />
          <span>Retry</span>
        </button>
      </div>
    {/if}

    {#if monitor && !monitor.bridgeReachable && monitor.bridgeError && antigravityEnabled}
      <div class="banner banner-err flex flex-wrap items-center justify-between gap-3" role="alert">
        <span>Host bridge unreachable: {monitor.bridgeError}</span>
        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => loadMonitor(false)}
        >
          <RefreshCw size={14} />
          <span>Retry Connection</span>
        </button>
      </div>
    {/if}

    {#if actionError}
      <div class="banner banner-err" role="alert">{actionError}</div>
    {/if}

    {#if actionNotice}
      <div class="banner banner-ok" role="status">{actionNotice}</div>
    {/if}

    {#if loading && !monitor}
      <div class="flex items-center gap-3 py-6 text-sm text-base-content/70">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Loading subagent status and background logs...</span>
      </div>
    {:else if monitor}
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/65">Radio Coordinator</div>
          <div class="flex items-center gap-2">
            <span
              class={`badge badge-sm ${
                !monitor.bridgeReachable
                  ? 'badge-error'
                  : monitor.session.busy
                    ? 'badge-warning'
                    : monitor.session.alive
                      ? 'badge-success'
                      : 'badge-ghost'
              }`}
            >
              {#if !monitor.bridgeReachable}
                Offline
              {:else if monitor.session.busy}
                Busy
              {:else if monitor.session.alive}
                Warm Ready
              {:else}
                Idle
              {/if}
            </span>
            {#if monitor.session.activeTool}
              <span class="text-xs mono truncate text-base-content/80">
                {monitor.session.activeTool}
              </span>
            {/if}
          </div>
          <div class="text-xs mono text-base-content/60 truncate">
            {monitor.session.conversationId
              ? `Session ${monitor.session.conversationId.slice(0, 12)}`
              : 'No active session ID'}
          </div>
        </div>

        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/65">Active Workers</div>
          <div class="text-lg font-semibold mono">{runningCount}</div>
          <div class="text-xs text-base-content/60">
            {completedCount} completed, {failedCount} failed or cancelled
          </div>
        </div>

        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/65">Last Updated</div>
          <div class="text-sm font-semibold mono">{formatTime(monitor.updatedAt)}</div>
          <div class="text-xs text-base-content/60">
            {(monitor.events ?? []).length} live events buffered
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div class="join flex-wrap" role="group" aria-label="Filter subagents and jobs">
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${jobFilter === 'all' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (jobFilter = 'all')}
          >
            All ({allJobs.length})
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${jobFilter === 'running' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (jobFilter = 'running')}
          >
            Running ({runningCount})
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${jobFilter === 'completed' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (jobFilter = 'completed')}
          >
            Done ({completedCount})
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${jobFilter === 'failed' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (jobFilter = 'failed')}
          >
            Errors ({failedCount})
          </button>
        </div>
      </div>

      {#if visibleJobs.length === 0}
        <div class="rounded-lg border border-dashed border-base-300 bg-base-200/30 p-5 text-sm text-base-content/70 space-y-1">
          <p class="font-medium text-base-content">No subagents or background jobs match this filter.</p>
          <p>
            Delegate a multi-step task over Zello radio to see live subagent progress, errors, and per-task logs here.
          </p>
        </div>
      {:else}
        <div class="space-y-3">
          {#each visibleJobs as job (job.jobId)}
            {@const isOpen = Boolean(expandedJobs[job.jobId])}
            <article class="rounded-lg border border-base-300 bg-base-100 p-3.5 space-y-2.5">
              <div class="flex flex-wrap items-start justify-between gap-2">
                <div class="space-y-1 min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class={`badge badge-sm ${statusBadgeClass(job.status)}`}>
                      {#if job.status === 'running'}
                        Running
                      {:else if job.status === 'completed'}
                        Completed
                      {:else if job.status === 'failed'}
                        Failed
                      {:else}
                        Cancelled
                      {/if}
                    </span>
                    <span class="badge badge-sm badge-ghost">{sourceLabel(job.source)}</span>
                    <span class="text-xs mono text-base-content/65">{job.jobId}</span>
                  </div>
                  <p class="text-sm font-medium break-words">{job.task}</p>
                </div>

                <div class="flex items-center gap-2 shrink-0">
                  {#if job.status === 'running'}
                    <button
                      type="button"
                      class="btn btn-error btn-outline btn-xs min-h-11 px-3 gap-1"
                      disabled={cancellingJobId === job.jobId}
                      onclick={() => handleCancelJob(job.jobId)}
                    >
                      <Square size={12} />
                      <span>{cancellingJobId === job.jobId ? 'Stopping...' : 'Cancel'}</span>
                    </button>
                  {/if}

                  <button
                    type="button"
                    class="btn btn-ghost btn-xs min-h-11 px-2.5 gap-1"
                    aria-expanded={isOpen}
                    onclick={() => toggleExpanded(job.jobId)}
                  >
                    <span>{isOpen ? 'Hide Logs' : 'Details'}</span>
                    {#if isOpen}
                      <ChevronUp size={14} />
                    {:else}
                      <ChevronDown size={14} />
                    {/if}
                  </button>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs mono text-base-content/65">
                <span class="inline-flex items-center gap-1">
                  <Clock size={12} />
                  <span>Started {formatTime(job.startedAt)}</span>
                </span>
                <span>Duration {formatDuration(job)}</span>
                {#if job.lastTool}
                  <span class="inline-flex items-center gap-1 text-base-content/80">
                    <Terminal size={12} />
                    <span>Tool: {job.lastTool}</span>
                  </span>
                {/if}
              </div>

              {#if job.error && !isOpen}
                <div class="text-xs text-error break-words">{job.error}</div>
              {/if}

              {#if isOpen}
                <div class="pt-2 border-t border-base-300 space-y-2.5">
                  {#if job.reply}
                    <div class="space-y-1">
                      <div class="text-xs font-semibold text-base-content/70">Reported Result</div>
                      <p class="text-xs bg-base-200/60 rounded-md p-2.5 whitespace-pre-wrap break-words">
                        {job.reply}
                      </p>
                    </div>
                  {/if}

                  {#if job.error}
                    <div class="space-y-1">
                      <div class="text-xs font-semibold text-error">Error Detail</div>
                      <p class="text-xs bg-error/10 text-error rounded-md p-2.5 whitespace-pre-wrap break-words mono">
                        {job.error}
                      </p>
                    </div>
                  {/if}

                  <div class="space-y-1">
                    <div class="text-xs font-semibold text-base-content/70">
                      Execution Log ({job.logs?.length ?? 0})
                    </div>
                    {#if !job.logs || job.logs.length === 0}
                      <p class="text-xs text-base-content/60">No step log entries recorded for this task.</p>
                    {:else}
                      <div class="rounded-md border border-base-300 bg-base-200/40 divide-y divide-base-300 max-h-48 overflow-y-auto">
                        {#each job.logs as entry, idx (`${job.jobId}-log-${idx}`)}
                          <div class="px-2.5 py-1.5 text-xs flex items-start gap-2">
                            <span class="mono text-base-content/55 shrink-0">{formatTime(entry.ts)}</span>
                            <span
                              class={`uppercase text-[10px] font-semibold shrink-0 mt-0.5 ${
                                entry.level === 'error'
                                  ? 'text-error'
                                  : entry.level === 'tool'
                                    ? 'text-primary'
                                    : 'text-base-content/60'
                              }`}
                            >
                              {entry.level}
                            </span>
                            <span class="break-words min-w-0 flex-1">{entry.message}</span>
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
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
          <Terminal size={17} class="text-primary shrink-0" />
          <span>Subagent &amp; Background Logs</span>
        </h3>
        <p class="panel-desc">
          Live host tool steps, proactive subagent callbacks, and persisted SQLite job history.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div class="join" role="group" aria-label="Select log source">
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${logView === 'live' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (logView = 'live')}
          >
            Live Events ({visibleLiveEvents.length})
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${logView === 'persisted' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (logView = 'persisted')}
          >
            Saved History ({visiblePersistedLogs.length})
          </button>
        </div>

        <label class="label cursor-pointer gap-2 py-0 px-2 min-h-11 rounded-lg border border-base-300 bg-base-200/50">
          <input
            type="checkbox"
            class="checkbox checkbox-xs checkbox-error"
            bind:checked={logErrorsOnly}
          />
          <span class="text-xs font-medium">Errors only</span>
        </label>
      </div>
    </div>

    {#if logView === 'live'}
      {#if visibleLiveEvents.length === 0}
        <div class="rounded-lg border border-dashed border-base-300 bg-base-200/30 p-4 text-sm text-base-content/70">
          No live subagent or tool events buffered yet. Once the host bridge runs tools or subagents, step events appear here automatically.
        </div>
      {:else}
        <div class="rounded-lg border border-base-300 divide-y divide-base-300 max-h-80 overflow-y-auto">
          {#each visibleLiveEvents as ev (ev.id)}
            <div class="p-3 text-xs flex flex-wrap items-start gap-2 bg-base-100">
              <span class="mono text-base-content/60 shrink-0">{formatTime(ev.ts)}</span>
              <span
                class={`badge badge-xs shrink-0 ${
                  ev.level === 'error'
                    ? 'badge-error'
                    : ev.level === 'ok'
                      ? 'badge-success'
                      : ev.level === 'tool'
                        ? 'badge-primary'
                        : 'badge-ghost'
                }`}
              >
                {ev.source === 'background_job'
                  ? 'Job'
                  : ev.source === 'subagent'
                    ? 'Subagent'
                    : 'Coordinator'}
              </span>
              {#if ev.jobId}
                <span class="mono text-base-content/60 shrink-0">{ev.jobId}</span>
              {/if}
              <span class="break-words min-w-0 flex-1 text-base-content/90">{ev.message}</span>
            </div>
          {/each}
        </div>
      {/if}
    {:else}
      {#if visiblePersistedLogs.length === 0}
        <div class="rounded-lg border border-dashed border-base-300 bg-base-200/30 p-4 text-sm text-base-content/70">
          No persisted Antigravity or subagent audit logs recorded in SQLite yet.
        </div>
      {:else}
        <div class="rounded-lg border border-base-300 divide-y divide-base-300 max-h-80 overflow-y-auto">
          {#each visiblePersistedLogs as entry (entry.id)}
            <div class="p-3 text-xs space-y-1 bg-base-100">
              <div class="flex flex-wrap items-center gap-2">
                <span class="mono text-base-content/60">{formatTime(entry.createdAt)}</span>
                <span
                  class={`badge badge-xs ${
                    entry.status === 'error'
                      ? 'badge-error'
                      : entry.status === 'ok'
                        ? 'badge-success'
                        : 'badge-ghost'
                  }`}
                >
                  {entry.status === 'error' ? 'Error' : entry.status === 'ok' ? 'OK' : 'Skipped'}
                </span>
                <span class="font-medium text-base-content/80">{entry.sender}</span>
              </div>
              <p class="break-words text-base-content/90">{entry.textContent}</p>
              {#if entry.errorMessage}
                <p class="break-words text-error mono">{entry.errorMessage}</p>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</section>
