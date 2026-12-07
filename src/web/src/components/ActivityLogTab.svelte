<script lang="ts">
  import {
    Activity,
    AlertCircle,
    ArrowDownLeft,
    ArrowUpRight,
    RefreshCw,
    Search,
    Terminal,
    Trash2,
    X
  } from '@lucide/svelte';
  import type { ActivityLogEntry } from '../../../shared/types.js';

  type LogFilter = 'all' | 'rx' | 'tx' | 'system' | 'error';

  interface Props {
    logs: ActivityLogEntry[];
    loading: boolean;
    error: string | null;
    onClear: () => void;
    onRetry: () => void;
  }

  let { logs, loading, error, onClear, onRetry }: Props = $props();

  let filter = $state<LogFilter>('all');
  let query = $state('');

  const rxCount = $derived(
    logs.filter(
      (e) =>
        e.direction === 'zello_to_wa' ||
        e.direction === 'zello_to_tg' ||
        e.direction === 'zello_to_agy' ||
        e.direction === 'wa_to_agy' ||
        e.direction === 'tg_to_agy'
    ).length
  );
  const txCount = $derived(
    logs.filter(
      (e) =>
        e.direction === 'wa_to_zello' ||
        e.direction === 'tg_to_zello' ||
        e.direction === 'agy_to_zello' ||
        e.direction === 'agy_to_wa' ||
        e.direction === 'agy_to_tg'
    ).length
  );
  const systemCount = $derived(logs.filter((e) => e.direction === 'system').length);
  const errorCount = $derived(logs.filter((e) => e.status === 'error').length);

  const visibleLogs = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (filter === 'error' && entry.status !== 'error') return false;
      if (
        filter === 'rx' &&
        entry.direction !== 'zello_to_wa' &&
        entry.direction !== 'zello_to_tg' &&
        entry.direction !== 'zello_to_agy' &&
        entry.direction !== 'wa_to_agy' &&
        entry.direction !== 'tg_to_agy'
      ) {
        return false;
      }
      if (
        filter === 'tx' &&
        entry.direction !== 'wa_to_zello' &&
        entry.direction !== 'tg_to_zello' &&
        entry.direction !== 'agy_to_zello' &&
        entry.direction !== 'agy_to_wa' &&
        entry.direction !== 'agy_to_tg'
      ) {
        return false;
      }
      if (filter === 'system' && entry.direction !== 'system') return false;

      if (!q) return true;
      return (
        entry.textContent.toLowerCase().includes(q) ||
        (entry.sender && entry.sender.toLowerCase().includes(q)) ||
        (entry.errorMessage && entry.errorMessage.toLowerCase().includes(q))
      );
    });
  });

  function formatTimestamp(ts: number): string {
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function directionBadge(direction: ActivityLogEntry['direction']): { label: string; cls: string } {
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
</script>

<section class="panel space-y-4" aria-label="Live bridge activity log">
  <div class="panel-header mb-0">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <Activity size={18} class="text-primary shrink-0" />
        <span>Activity Log</span>
      </h2>
      <p class="panel-desc">
        Full real-time stream of RX voice transcripts, TX spoken replies, system events, and pipeline errors.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        class="btn btn-sm btn-outline min-h-11 gap-1.5"
        onclick={onRetry}
        disabled={loading}
      >
        <RefreshCw size={14} class={loading ? 'animate-spin' : ''} />
        <span>Refresh</span>
      </button>

      <button
        type="button"
        class="btn btn-sm btn-outline btn-danger min-h-11 gap-1.5"
        onclick={onClear}
        disabled={logs.length === 0}
      >
        <Trash2 size={14} />
        <span>Clear Log</span>
      </button>
    </div>
  </div>

  <!-- Search & Direction Filter Controls -->
  <div class="toolbar-row">
    <div class="join flex-wrap" role="group" aria-label="Filter activity log by direction or status">
      <button
        type="button"
        class={`btn btn-sm min-h-11 join-item ${filter === 'all' ? 'btn-primary' : 'btn-outline'}`}
        onclick={() => (filter = 'all')}
      >
        All ({logs.length})
      </button>
      <button
        type="button"
        class={`btn btn-sm min-h-11 join-item ${filter === 'rx' ? 'btn-primary' : 'btn-outline'}`}
        onclick={() => (filter = 'rx')}
      >
        RX ({rxCount})
      </button>
      <button
        type="button"
        class={`btn btn-sm min-h-11 join-item ${filter === 'tx' ? 'btn-primary' : 'btn-outline'}`}
        onclick={() => (filter = 'tx')}
      >
        TX ({txCount})
      </button>
      <button
        type="button"
        class={`btn btn-sm min-h-11 join-item ${filter === 'system' ? 'btn-primary' : 'btn-outline'}`}
        onclick={() => (filter = 'system')}
      >
        System ({systemCount})
      </button>
      <button
        type="button"
        class={`btn btn-sm min-h-11 join-item ${filter === 'error' ? 'btn-primary' : 'btn-outline'}`}
        onclick={() => (filter = 'error')}
      >
        Errors ({errorCount})
      </button>
    </div>

    <label class="input input-bordered min-h-11 flex items-center gap-2 flex-1 min-w-52">
      <Search size={15} class="opacity-70 shrink-0" />
      <input
        type="text"
        class="grow bg-transparent"
        placeholder="Search transcript, sender, or error..."
        aria-label="Search activity log"
        bind:value={query}
      />
      {#if query}
        <button
          type="button"
          class="btn btn-ghost btn-xs btn-square"
          aria-label="Clear search query"
          onclick={() => (query = '')}
        >
          <X size={14} />
        </button>
      {/if}
    </label>
  </div>

  {#if loading && logs.length === 0}
    <div class="log-state">
      <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
      <span>Loading recorded bridge activity...</span>
    </div>
  {:else if error}
    <div class="banner banner-err flex flex-wrap items-center justify-between gap-3 mt-0" role="alert">
      <div class="flex items-center gap-2">
        <AlertCircle size={16} class="shrink-0" />
        <span>{error}</span>
      </div>
      <button type="button" class="btn btn-sm btn-outline min-h-11 gap-1.5" onclick={onRetry}>
        <RefreshCw size={14} />
        <span>Retry Load</span>
      </button>
    </div>
  {:else if visibleLogs.length === 0}
    <div class="log-empty">
      {#if query.trim()}
        <p class="m-0 font-medium text-base-content">No activity entries match "{query.trim()}".</p>
        <p class="m-0">Clear the search term or switch the direction filter to All.</p>
      {:else if filter !== 'all'}
        <p class="m-0 font-medium text-base-content">No entries under this filter.</p>
        <p class="m-0">Switch filter back to All to inspect normal radio and bridge traffic.</p>
      {:else}
        <p class="m-0 font-medium text-base-content">No bridge activity recorded yet.</p>
        <p class="m-0">Press Push-to-Talk in Zello or run a diagnostic check in Test Bench to generate events.</p>
      {/if}
    </div>
  {:else}
    <ul class="log-feed">
      {#each visibleLogs as entry (entry.id)}
        {@const badge = directionBadge(entry.direction)}
        <li class="log-entry" class:log-entry-error={entry.status === 'error'}>
          <div class="log-entry-head">
            <span class={`tag mono ${entry.status === 'error' ? 'tag-err' : badge.cls}`}>
              {#if entry.direction === 'zello_to_wa' || entry.direction === 'zello_to_tg' || entry.direction === 'zello_to_agy' || entry.direction === 'wa_to_agy' || entry.direction === 'tg_to_agy'}
                <ArrowDownLeft size={12} />
              {:else if entry.direction === 'wa_to_zello' || entry.direction === 'tg_to_zello' || entry.direction === 'agy_to_zello' || entry.direction === 'agy_to_wa' || entry.direction === 'agy_to_tg'}
                <ArrowUpRight size={12} />
              {:else}
                <Terminal size={12} />
              {/if}
              <span>{badge.label}</span>
            </span>

            {#if entry.sender}
              <span class="log-sender mono">{entry.sender}</span>
            {/if}

            {#if entry.status === 'skipped'}
              <span class="tag mono">Skipped</span>
            {/if}

            <time class="log-time mono">{formatTimestamp(entry.createdAt)}</time>
          </div>

          <p class="log-body">{entry.textContent}</p>

          {#if entry.errorMessage}
            <p class="log-error mono">{entry.errorMessage}</p>
          {/if}

          {#if entry.sttMs !== null || entry.ttsMs !== null || entry.audioMs !== null}
            <div class="log-metrics mono">
              {#if entry.sttMs !== null}<span>STT {entry.sttMs}ms</span>{/if}
              {#if entry.ttsMs !== null}<span>TTS {entry.ttsMs}ms</span>{/if}
              {#if entry.audioMs !== null}<span>Audio {(entry.audioMs / 1000).toFixed(1)}s</span>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .toolbar-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .log-state,
  .log-empty {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 20px;
    border-radius: 6px;
    border: 1px dashed var(--border-control);
    font-size: 0.875rem;
    color: var(--text-secondary);
  }

  .log-state {
    flex-direction: row;
    align-items: center;
    gap: 10px;
  }

  .log-feed {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .log-entry {
    padding: 12px 14px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .log-entry-error {
    border-color: color-mix(in oklab, var(--status-err) 55%, transparent);
    background: var(--status-err-bg);
  }

  .log-entry-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .log-sender {
    font-size: 0.8125rem;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }

  .log-time {
    margin-left: auto;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .log-body {
    margin: 0;
    font-size: 0.9375rem;
    line-height: 1.5;
    color: var(--text-primary);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  .log-error {
    margin: 0;
    font-size: 0.8125rem;
    color: var(--status-err);
    overflow-wrap: anywhere;
  }

  .log-metrics {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }
</style>
