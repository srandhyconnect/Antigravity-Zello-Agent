<script lang="ts">
  import { onMount } from 'svelte';
  import {
    AlarmClock,
    Bell,
    Bot,
    CalendarClock,
    Check,
    Clock,
    Globe,
    Pause,
    Pencil,
    Play,
    Plus,
    Radio,
    RefreshCw,
    Sparkles,
    Trash2,
    Webhook,
    X
  } from '@lucide/svelte';
  import type {
    ScheduleActionType,
    ScheduleCreateInput,
    ScheduleKind,
    ScheduleMode,
    ScheduleQuietMode,
    ScheduleRunEntry,
    ScheduledJobEntry,
    SmartScheduleParseResult
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    antigravityEnabled: boolean;
  }

  let { antigravityEnabled }: Props = $props();

  const CRON_PRESETS = [
    { label: 'Every 15m', expr: '*/15 * * * *' },
    { label: 'Hourly', expr: '0 * * * *' },
    { label: 'Daily 08:00', expr: '0 8 * * *' },
    { label: 'Weekdays 08:30', expr: '30 8 * * 1-5' },
    { label: 'Mon 09:00', expr: '0 9 * * 1' }
  ] as const;

  const TIMEZONE_OPTIONS = [
    'Asia/Makassar',
    'Asia/Jakarta',
    'Asia/Jayapura',
    'Asia/Singapore',
    'UTC'
  ];

  let schedules = $state<ScheduledJobEntry[]>([]);
  let recentRuns = $state<ScheduleRunEntry[]>([]);
  let defaultTimezone = $state('Asia/Makassar');
  let loading = $state(true);
  let refreshing = $state(false);
  let loadError = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let actionError = $state<string | null>(null);

  let filter = $state<'all' | 'reminder' | 'cron' | 'active' | 'paused'>('all');
  let busyId = $state<number | null>(null);

  // Smart quick-create state
  let smartInput = $state('');
  let smartParsing = $state(false);
  let smartPreview = $state<SmartScheduleParseResult | null>(null);
  let smartSaving = $state(false);

  // Structured builder modal / collapsible form
  let showEditor = $state(false);
  let editingId = $state<number | null>(null);
  let savingForm = $state(false);

  let formName = $state('');
  let formKind = $state<ScheduleKind>('reminder');
  let formScheduleType = $state<ScheduleMode>('once');
  let formCronExpr = $state('0 8 * * *');
  let formIntervalMin = $state(30);
  let formRunAtLocal = $state('');
  let formTimezone = $state('Asia/Makassar');
  let formActionType = $state<ScheduleActionType>('announce');
  let formPayloadText = $state('');
  let formWebhookUrl = $state('');
  let formIsolated = $state(false);
  let formZello = $state(true);
  let formWhatsApp = $state(true);
  let formTelegram = $state(true);
  let formQuietStart = $state('');
  let formQuietEnd = $state('');
  let formQuietMode = $state<ScheduleQuietMode>('mute_zello');
  let formMaxRuns = $state('');
  let formEnabled = $state(true);

  const activeCount = $derived(schedules.filter((s) => s.enabled).length);
  const reminderCount = $derived(schedules.filter((s) => s.kind === 'reminder').length);
  const cronCount = $derived(schedules.filter((s) => s.kind === 'cron').length);

  const visibleSchedules = $derived(
    schedules.filter((item) => {
      if (filter === 'all') return true;
      if (filter === 'reminder') return item.kind === 'reminder';
      if (filter === 'cron') return item.kind === 'cron';
      if (filter === 'active') return item.enabled;
      return !item.enabled;
    })
  );

  function toLocalDatetimeInput(ms: number): string {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatTimestamp(ms?: number | null, tz?: string): string {
    if (!ms) return '-';
    try {
      return new Intl.DateTimeFormat('id-ID', {
        timeZone: tz || defaultTimezone,
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).format(new Date(ms));
    } catch {
      return new Date(ms).toLocaleString();
    }
  }

  function formatCountdown(ms?: number | null): string {
    if (!ms) return 'Not scheduled';
    const diffSec = Math.round((ms - Date.now()) / 1000);
    if (diffSec <= 0) return 'Due now';
    if (diffSec < 60) return `in ${diffSec}s`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `in ${mins}m`;
    const hours = Math.floor(mins / 60);
    const remMin = mins % 60;
    if (hours < 24) return remMin > 0 ? `in ${hours}h ${remMin}m` : `in ${hours}h`;
    const days = Math.floor(hours / 24);
    const remHr = hours % 24;
    return remHr > 0 ? `in ${days}d ${remHr}h` : `in ${days}d`;
  }

  async function loadSchedules(silent = false): Promise<void> {
    if (!silent) {
      loading = true;
    } else {
      refreshing = true;
    }
    loadError = null;
    try {
      const res = await api.listSchedules('all');
      schedules = res.schedules;
      recentRuns = res.recentRuns;
      if (res.defaultTimezone) {
        defaultTimezone = res.defaultTimezone;
        if (!showEditor && !editingId) {
          formTimezone = res.defaultTimezone;
        }
      }
    } catch (err) {
      loadError = err instanceof Error ? err.message : 'Unable to load cron jobs and reminders.';
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  function openNewForm(kind: ScheduleKind = 'reminder'): void {
    editingId = null;
    formName = '';
    formKind = kind;
    formScheduleType = kind === 'cron' ? 'cron' : 'once';
    formCronExpr = '0 8 * * *';
    formIntervalMin = 30;
    formRunAtLocal = toLocalDatetimeInput(Date.now() + 15 * 60_000);
    formTimezone = defaultTimezone;
    formActionType = kind === 'cron' ? 'subagent_task' : 'announce';
    formPayloadText = '';
    formWebhookUrl = '';
    formIsolated = false;
    formZello = true;
    formWhatsApp = true;
    formTelegram = true;
    formQuietStart = '';
    formQuietEnd = '';
    formQuietMode = 'mute_zello';
    formMaxRuns = '';
    formEnabled = true;
    actionError = null;
    showEditor = true;
  }

  function openEditForm(item: ScheduledJobEntry): void {
    editingId = item.id;
    formName = item.name;
    formKind = item.kind;
    formScheduleType = item.scheduleType;
    formCronExpr = item.cronExpr || '0 8 * * *';
    formIntervalMin = item.intervalSec ? Math.max(1, Math.round(item.intervalSec / 60)) : 30;
    formRunAtLocal = toLocalDatetimeInput(item.runAt || Date.now() + 15 * 60_000);
    formTimezone = item.timezone || defaultTimezone;
    formActionType = item.actionType;
    formPayloadText = item.payloadText;
    formWebhookUrl = item.webhookUrl || '';
    formIsolated = item.isolated;
    formZello = item.channels.zello;
    formWhatsApp = item.channels.whatsapp;
    formTelegram = item.channels.telegram;
    formQuietStart = item.quietStart || '';
    formQuietEnd = item.quietEnd || '';
    formQuietMode = item.quietMode;
    formMaxRuns = item.maxRuns !== null ? String(item.maxRuns) : '';
    formEnabled = item.enabled;
    actionError = null;
    showEditor = true;
  }

  function loadSmartIntoEditor(): void {
    if (!smartPreview) return;
    editingId = null;
    formName = smartPreview.name;
    formKind = smartPreview.kind;
    formScheduleType = smartPreview.scheduleType;
    formCronExpr = smartPreview.cronExpr || '0 8 * * *';
    formIntervalMin = smartPreview.intervalSec
      ? Math.max(1, Math.round(smartPreview.intervalSec / 60))
      : 30;
    formRunAtLocal = toLocalDatetimeInput(smartPreview.runAt || Date.now() + 15 * 60_000);
    formTimezone = smartPreview.timezone || defaultTimezone;
    formActionType = smartPreview.actionType;
    formPayloadText = smartPreview.payloadText;
    formWebhookUrl = '';
    formIsolated = false;
    formZello = smartPreview.channels.zello;
    formWhatsApp = smartPreview.channels.whatsapp;
    formTelegram = smartPreview.channels.telegram;
    formQuietStart = '';
    formQuietEnd = '';
    formQuietMode = 'mute_zello';
    formMaxRuns = '';
    formEnabled = true;
    showEditor = true;
  }

  async function analyzeSmartText(): Promise<void> {
    const phrase = smartInput.trim();
    if (!phrase) {
      smartPreview = null;
      return;
    }
    smartParsing = true;
    actionError = null;
    try {
      const res = await api.parseSmartSchedule(phrase, defaultTimezone);
      smartPreview = res.parsed;
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Unable to analyze schedule phrase.';
    } finally {
      smartParsing = false;
    }
  }

  async function createFromSmart(): Promise<void> {
    const phrase = smartInput.trim();
    if (!phrase) return;
    smartSaving = true;
    actionError = null;
    notice = null;
    try {
      const res = await api.createSchedule({
        smartText: phrase,
        timezone: defaultTimezone
      });
      smartInput = '';
      smartPreview = null;
      notice = `Scheduled "${res.schedule.name}" (${res.schedule.humanSchedule || res.schedule.scheduleType}).`;
      await loadSchedules(true);
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Unable to create smart schedule.';
    } finally {
      smartSaving = false;
    }
  }

  async function handleSaveForm(ev: SubmitEvent): Promise<void> {
    ev.preventDefault();
    savingForm = true;
    actionError = null;
    notice = null;

    try {
      const runAtMs =
        formScheduleType === 'once' ? Date.parse(formRunAtLocal) : null;
      if (formScheduleType === 'once' && (!runAtMs || !Number.isFinite(runAtMs))) {
        throw new Error('Choose a valid date and time for a one-shot reminder.');
      }

      const maxRunsNum = formMaxRuns.trim() ? Number(formMaxRuns.trim()) : null;
      const payload: ScheduleCreateInput = {
        name: formName.trim() || undefined,
        kind: formKind,
        scheduleType: formScheduleType,
        cronExpr: formScheduleType === 'cron' ? formCronExpr.trim() : null,
        intervalSec: formScheduleType === 'interval' ? Math.max(10, Math.round(formIntervalMin * 60)) : null,
        runAt: formScheduleType === 'once' ? runAtMs : null,
        timezone: formTimezone.trim() || defaultTimezone,
        actionType: formActionType,
        payloadText: formPayloadText.trim(),
        webhookUrl: formActionType === 'webhook' ? formWebhookUrl.trim() : null,
        isolated: formActionType === 'subagent_task' ? formIsolated : false,
        channels: {
          zello: formZello,
          whatsapp: formWhatsApp,
          telegram: formTelegram
        },
        quietStart: formQuietStart.trim() || null,
        quietEnd: formQuietEnd.trim() || null,
        quietMode: formQuietMode,
        enabled: formEnabled,
        maxRuns: maxRunsNum && Number.isFinite(maxRunsNum) ? maxRunsNum : null
      };

      if (editingId !== null) {
        const res = await api.updateSchedule(editingId, payload);
        notice = `Updated "${res.schedule.name}".`;
      } else {
        const res = await api.createSchedule(payload);
        notice = `Created "${res.schedule.name}".`;
      }
      showEditor = false;
      editingId = null;
      await loadSchedules(true);
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Unable to save schedule.';
    } finally {
      savingForm = false;
    }
  }

  async function toggleEnabled(item: ScheduledJobEntry): Promise<void> {
    busyId = item.id;
    actionError = null;
    notice = null;
    try {
      const res = await api.updateSchedule(item.id, { enabled: !item.enabled });
      notice = res.schedule.enabled
        ? `Resumed "${res.schedule.name}".`
        : `Paused "${res.schedule.name}".`;
      await loadSchedules(true);
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Unable to toggle schedule.';
    } finally {
      busyId = null;
    }
  }

  async function handleRunNow(item: ScheduledJobEntry): Promise<void> {
    busyId = item.id;
    actionError = null;
    notice = null;
    try {
      const res = await api.runScheduleNow(item.id);
      if (res.status === 'error') {
        actionError = res.errorMessage || res.summary;
      } else {
        notice = res.summary;
      }
      await loadSchedules(true);
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Unable to execute schedule.';
    } finally {
      busyId = null;
    }
  }

  async function handleSnooze(item: ScheduledJobEntry, minutes: number): Promise<void> {
    busyId = item.id;
    actionError = null;
    notice = null;
    try {
      const res = await api.snoozeSchedule(item.id, minutes);
      notice = `Snoozed "${res.schedule.name}" by ${minutes} minutes (next: ${formatTimestamp(res.schedule.nextRunAt, res.schedule.timezone)}).`;
      await loadSchedules(true);
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Unable to snooze reminder.';
    } finally {
      busyId = null;
    }
  }

  async function handleDelete(item: ScheduledJobEntry): Promise<void> {
    busyId = item.id;
    actionError = null;
    notice = null;
    try {
      await api.deleteSchedule(item.id);
      notice = `Deleted "${item.name}".`;
      await loadSchedules(true);
    } catch (err) {
      actionError = err instanceof Error ? err.message : 'Unable to delete schedule.';
    } finally {
      busyId = null;
    }
  }

  onMount(() => {
    void loadSchedules(false);
    const timer = setInterval(() => {
      void loadSchedules(true);
    }, 15_000);
    return () => clearInterval(timer);
  });
</script>

<div class="space-y-4">
  <!-- Smart Quick-Create Panel -->
  <section class="panel space-y-3" aria-label="Smart schedule quick create">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-base font-semibold flex items-center gap-2">
          <Sparkles size={17} />
          <span>Smart Quick Schedule</span>
        </h2>
        <p class="text-xs text-secondary mt-0.5">
          Type naturally in Indonesian or English (for example: "15 menit lagi cek backup", "besok jam 08:30 meeting", or "setiap hari kerja jam 08:00 cek container Dokploy").
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          onclick={() => openNewForm('reminder')}
        >
          <Plus size={15} />
          <span>New Reminder</span>
        </button>
        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          onclick={() => openNewForm('cron')}
        >
          <CalendarClock size={15} />
          <span>New Cron Job</span>
        </button>
      </div>
    </div>

    <div class="flex flex-col sm:flex-row gap-2">
      <input
        type="text"
        class="input input-bordered flex-1 min-h-11"
        placeholder='e.g. "setiap hari jam 07:30 cek status server Dokploy" or "10 menit lagi matikan VPN"'
        bind:value={smartInput}
        onkeydown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void analyzeSmartText();
          }
        }}
      />
      <div class="flex gap-2">
        <button
          type="button"
          class="btn btn-outline min-h-11 gap-1.5"
          disabled={!smartInput.trim() || smartParsing}
          onclick={() => void analyzeSmartText()}
        >
          <Clock size={15} />
          <span>{smartParsing ? 'Analyzing...' : 'Preview'}</span>
        </button>
        <button
          type="button"
          class="btn btn-primary min-h-11 gap-1.5"
          disabled={!smartInput.trim() || smartSaving}
          onclick={() => void createFromSmart()}
        >
          <Check size={15} />
          <span>{smartSaving ? 'Creating...' : 'Create Now'}</span>
        </button>
      </div>
    </div>

    {#if smartPreview}
      <div class="rounded-lg border border-base-300 bg-base-200/50 p-3 space-y-2 text-sm">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge badge-sm {smartPreview.kind === 'cron' ? 'badge-primary' : 'badge-secondary'}">
              {smartPreview.kind === 'cron' ? 'Cron Job' : 'Reminder'}
            </span>
            <span class="badge badge-sm badge-outline">
              {smartPreview.actionType === 'subagent_task' ? 'AI Subagent Task' : 'Direct Announcement'}
            </span>
            <span class="font-medium">{smartPreview.name}</span>
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-xs min-h-9 gap-1"
            onclick={loadSmartIntoEditor}
          >
            <Pencil size={13} />
            <span>Customize in Form</span>
          </button>
        </div>

        <div class="text-xs text-secondary flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums">
          <span>Schedule: {smartPreview.humanSchedule}</span>
          {#if smartPreview.cronExpr}
            <span>Cron: {smartPreview.cronExpr}</span>
          {/if}
          {#if smartPreview.upcomingRuns.length > 0}
            <span>
              Next: {smartPreview.upcomingRuns.map((ts) => formatTimestamp(ts, smartPreview?.timezone)).join(' / ')}
            </span>
          {/if}
        </div>

        {#if !smartPreview.matched && smartPreview.reason}
          <p class="text-xs text-warning">{smartPreview.reason}</p>
        {/if}
      </div>
    {/if}

    {#if notice}
      <div class="banner banner-ok" role="status">{notice}</div>
    {/if}
    {#if actionError}
      <div class="banner banner-err" role="alert">{actionError}</div>
    {/if}
  </section>

  <!-- Create / Edit Structured Form -->
  {#if showEditor}
    <section class="panel space-y-4" aria-label={editingId !== null ? 'Edit schedule' : 'Create schedule'}>
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-base font-semibold">
          {editingId !== null ? `Edit Schedule #${editingId}` : 'Configure Reminder or Cron Job'}
        </h3>
        <button
          type="button"
          class="btn btn-ghost btn-sm min-h-11 min-w-11"
          aria-label="Close schedule editor"
          onclick={() => {
            showEditor = false;
            editingId = null;
          }}
        >
          <X size={16} />
        </button>
      </div>

      <form class="space-y-4" onsubmit={handleSaveForm}>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label class="form-control">
            <span class="label-text text-xs font-medium mb-1">Title</span>
            <input
              type="text"
              class="input input-bordered min-h-11"
              placeholder="Morning server health check"
              bind:value={formName}
              required
            />
          </label>

          <label class="form-control">
            <span class="label-text text-xs font-medium mb-1">Category</span>
            <select class="select select-bordered min-h-11" bind:value={formKind}>
              <option value="reminder">Reminder</option>
              <option value="cron">Cron Job (Recurring)</option>
            </select>
          </label>

          <label class="form-control">
            <span class="label-text text-xs font-medium mb-1">Trigger Mode</span>
            <select class="select select-bordered min-h-11" bind:value={formScheduleType}>
              <option value="once">One-Shot Date & Time</option>
              <option value="cron">5-Field Cron Expression</option>
              <option value="interval">Fixed Interval (Minutes)</option>
            </select>
          </label>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          {#if formScheduleType === 'once'}
            <label class="form-control">
              <span class="label-text text-xs font-medium mb-1">Target Date & Time</span>
              <input
                type="datetime-local"
                class="input input-bordered min-h-11 font-mono"
                bind:value={formRunAtLocal}
                required
              />
            </label>
          {:else if formScheduleType === 'cron'}
            <div class="form-control space-y-1.5">
              <label for="cron-expr-input" class="label-text text-xs font-medium">
                Cron Expression (min hour dom month dow)
              </label>
              <input
                id="cron-expr-input"
                type="text"
                class="input input-bordered min-h-11 font-mono"
                placeholder="0 8 * * 1-5"
                bind:value={formCronExpr}
                required
              />
              <div class="flex flex-wrap gap-1.5 pt-0.5">
                {#each CRON_PRESETS as preset}
                  <button
                    type="button"
                    class="btn btn-xs btn-outline min-h-8 font-mono"
                    onclick={() => (formCronExpr = preset.expr)}
                  >
                    {preset.label}
                  </button>
                {/each}
              </div>
            </div>
          {:else}
            <label class="form-control">
              <span class="label-text text-xs font-medium mb-1">Repeat Every (Minutes)</span>
              <input
                type="number"
                min="1"
                max="43200"
                class="input input-bordered min-h-11 font-mono"
                bind:value={formIntervalMin}
                required
              />
            </label>
          {/if}

          <label class="form-control">
            <span class="label-text text-xs font-medium mb-1">Timezone (IANA)</span>
            <select class="select select-bordered min-h-11 font-mono" bind:value={formTimezone}>
              {#if !TIMEZONE_OPTIONS.includes(formTimezone)}
                <option value={formTimezone}>{formTimezone}</option>
              {/if}
              {#each TIMEZONE_OPTIONS as tz}
                <option value={tz}>{tz}</option>
              {/each}
            </select>
          </label>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label class="form-control">
            <span class="label-text text-xs font-medium mb-1">Action Type</span>
            <select class="select select-bordered min-h-11" bind:value={formActionType}>
              <option value="announce">Direct Voice / Chat Announcement</option>
              <option value="subagent_task">Dispatch Background AI Subagent Task</option>
              <option value="webhook">Call HTTP Webhook URL</option>
            </select>
          </label>

          {#if formActionType === 'webhook'}
            <label class="form-control">
              <span class="label-text text-xs font-medium mb-1">Webhook Endpoint URL</span>
              <input
                type="url"
                class="input input-bordered min-h-11 font-mono"
                placeholder="https://hooks.example.com/trigger"
                bind:value={formWebhookUrl}
                required
              />
            </label>
          {:else}
            <label class="form-control">
              <span class="label-text text-xs font-medium mb-1">Max Runs (Optional, blank = unlimited)</span>
              <input
                type="number"
                min="1"
                max="100000"
                class="input input-bordered min-h-11 font-mono"
                placeholder={formScheduleType === 'once' ? '1' : 'Unlimited'}
                bind:value={formMaxRuns}
              />
            </label>
          {/if}
        </div>

        <label class="form-control">
          <span class="label-text text-xs font-medium mb-1">
            {formActionType === 'subagent_task'
              ? 'Subagent Task Instructions'
              : formActionType === 'webhook'
                ? 'Optional Announcement / Payload Note'
                : 'Reminder / Announcement Message'}
          </span>
          <textarea
            class="textarea textarea-bordered min-h-24"
            placeholder={formActionType === 'subagent_task'
              ? 'Check all Docker containers and disk usage, then report any warning concisely.'
              : 'Waktunya cek status backup harian dan matikan VPN.'}
            bind:value={formPayloadText}
            required={formActionType !== 'webhook'}
          ></textarea>
        </label>

        {#if formActionType === 'subagent_task' && !antigravityEnabled}
          <div class="banner banner-warn text-xs">
            Antigravity CLI bridge is currently disabled. Enable it in the Antigravity CLI tab so scheduled subagent tasks can execute.
          </div>
        {/if}

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <fieldset class="space-y-2">
            <legend class="text-xs font-medium">Delivery Channels</legend>
            <div class="flex flex-wrap gap-3">
              <label class="label cursor-pointer gap-2 min-h-11">
                <input type="checkbox" class="checkbox checkbox-sm" bind:checked={formZello} />
                <span class="label-text text-sm">Zello Radio</span>
              </label>
              <label class="label cursor-pointer gap-2 min-h-11">
                <input type="checkbox" class="checkbox checkbox-sm" bind:checked={formWhatsApp} />
                <span class="label-text text-sm">WhatsApp</span>
              </label>
              <label class="label cursor-pointer gap-2 min-h-11">
                <input type="checkbox" class="checkbox checkbox-sm" bind:checked={formTelegram} />
                <span class="label-text text-sm">Telegram</span>
              </label>
            </div>
            {#if formActionType === 'subagent_task'}
              <label class="label cursor-pointer justify-start gap-2 min-h-11">
                <input type="checkbox" class="checkbox checkbox-sm" bind:checked={formIsolated} />
                <span class="label-text text-xs text-secondary">Run subagent inside isolated temporary sandbox folder</span>
              </label>
            {/if}
          </fieldset>

          <fieldset class="space-y-2">
            <legend class="text-xs font-medium">Quiet Hours (Optional)</legend>
            <div class="grid grid-cols-3 gap-2">
              <input
                type="time"
                aria-label="Quiet hours start"
                class="input input-bordered input-sm min-h-11 font-mono"
                bind:value={formQuietStart}
              />
              <input
                type="time"
                aria-label="Quiet hours end"
                class="input input-bordered input-sm min-h-11 font-mono"
                bind:value={formQuietEnd}
              />
              <select
                aria-label="Quiet hours behavior"
                class="select select-bordered select-sm min-h-11 text-xs"
                bind:value={formQuietMode}
              >
                <option value="mute_zello">Mute Zello</option>
                <option value="skip">Skip Run</option>
                <option value="allow">Allow All</option>
              </select>
            </div>
          </fieldset>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-base-300">
          <label class="label cursor-pointer gap-2 min-h-11">
            <input type="checkbox" class="toggle toggle-sm toggle-primary" bind:checked={formEnabled} />
            <span class="label-text text-sm font-medium">Schedule Active</span>
          </label>
          <div class="flex gap-2">
            <button
              type="button"
              class="btn btn-ghost min-h-11"
              onclick={() => {
                showEditor = false;
                editingId = null;
              }}
            >
              Cancel
            </button>
            <button type="submit" class="btn btn-primary min-h-11 gap-2" disabled={savingForm}>
              <Check size={16} />
              <span>{savingForm ? 'Saving...' : editingId !== null ? 'Save Changes' : 'Create Schedule'}</span>
            </button>
          </div>
        </div>
      </form>
    </section>
  {/if}

  <!-- Summary & Schedules List -->
  <section class="panel space-y-4" aria-label="Configured cron jobs and reminders">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
        <span class="badge badge-outline py-3 px-3">Active: {activeCount}</span>
        <span class="badge badge-outline py-3 px-3">Reminders: {reminderCount}</span>
        <span class="badge badge-outline py-3 px-3">Cron Jobs: {cronCount}</span>
        <span class="text-secondary flex items-center gap-1">
          <Globe size={13} />
          <span>{defaultTimezone}</span>
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div class="join" role="group" aria-label="Filter schedules">
          {#each [
            ['all', 'All'],
            ['reminder', 'Reminders'],
            ['cron', 'Cron'],
            ['active', 'Active'],
            ['paused', 'Paused']
          ] as [id, label]}
            <button
              type="button"
              class="btn btn-sm join-item min-h-11 {filter === id ? 'btn-primary' : 'btn-outline'}"
              onclick={() => (filter = id as typeof filter)}
            >
              {label}
            </button>
          {/each}
        </div>
        <button
          type="button"
          class="btn btn-ghost btn-sm min-h-11 gap-1.5"
          disabled={refreshing}
          onclick={() => void loadSchedules(true)}
        >
          <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>
    </div>

    {#if loading}
      <div class="flex items-center gap-3 py-8 text-sm text-secondary">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Loading cron jobs and reminders...</span>
      </div>
    {:else if loadError}
      <div class="space-y-3">
        <div class="banner banner-err" role="alert">{loadError}</div>
        <button type="button" class="btn btn-primary btn-sm min-h-11" onclick={() => void loadSchedules(false)}>
          Retry Loading Schedules
        </button>
      </div>
    {:else if visibleSchedules.length === 0}
      <div class="rounded-lg border border-dashed border-base-300 p-6 text-center space-y-2">
        <p class="font-medium text-sm">No cron jobs or reminders match this filter.</p>
        <p class="text-xs text-secondary">
          Type a quick reminder above (like "15 menit lagi cek server") or click New Reminder / New Cron Job. You can also ask your AI coordinator by voice or chat to create schedules automatically.
        </p>
      </div>
    {:else}
      <div class="space-y-3">
        {#each visibleSchedules as item (item.id)}
          <article class="rounded-lg border border-base-300 bg-base-100 p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="space-y-1 min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="badge badge-sm {item.enabled ? 'badge-success' : 'badge-ghost'}">
                    {item.enabled ? 'Active' : 'Paused'}
                  </span>
                  <span class="badge badge-sm badge-outline gap-1">
                    {#if item.kind === 'cron'}
                      <CalendarClock size={12} />
                      <span>Cron</span>
                    {:else}
                      <Bell size={12} />
                      <span>Reminder</span>
                    {/if}
                  </span>
                  <span class="badge badge-sm badge-outline gap-1">
                    {#if item.actionType === 'subagent_task'}
                      <Bot size={12} />
                      <span>Subagent Task</span>
                    {:else if item.actionType === 'webhook'}
                      <Webhook size={12} />
                      <span>Webhook</span>
                    {:else}
                      <Radio size={12} />
                      <span>Announce</span>
                    {/if}
                  </span>
                  {#if item.source === 'agent'}
                    <span class="badge badge-xs badge-info">Created by Agent</span>
                  {/if}
                  <h3 class="font-semibold text-sm truncate">{item.name}</h3>
                </div>

                <p class="text-xs text-secondary break-words">{item.payloadText || item.webhookUrl}</p>

                <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-secondary">
                  <span>{item.humanSchedule}</span>
                  {#if item.cronExpr}
                    <span>expr: {item.cronExpr}</span>
                  {/if}
                  <span>
                    Next: {item.enabled && item.nextRunAt ? `${formatTimestamp(item.nextRunAt, item.timezone)} (${formatCountdown(item.nextRunAt)})` : 'Paused / Done'}
                  </span>
                  <span>Runs: {item.runCount}{item.maxRuns ? `/${item.maxRuns}` : ''}</span>
                  {#if item.quietStart && item.quietEnd}
                    <span>Quiet: {item.quietStart}-{item.quietEnd} ({item.quietMode})</span>
                  {/if}
                </div>

                <div class="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                  {#if item.channels.zello}<span class="badge badge-xs badge-outline">Zello</span>{/if}
                  {#if item.channels.whatsapp}<span class="badge badge-xs badge-outline">WhatsApp</span>{/if}
                  {#if item.channels.telegram}<span class="badge badge-xs badge-outline">Telegram</span>{/if}
                  {#if item.lastRunAt}
                    <span class="text-secondary font-mono ml-1">
                      Last ({item.lastStatus ?? 'ok'} @ {formatTimestamp(item.lastRunAt, item.timezone)}): {item.lastError || item.lastResult || '-'}
                    </span>
                  {/if}
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  class="btn btn-outline btn-xs min-h-11 px-3 gap-1"
                  disabled={busyId === item.id}
                  title="Execute now"
                  onclick={() => void handleRunNow(item)}
                >
                  <Play size={13} />
                  <span>Run</span>
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-xs min-h-11 px-2.5 gap-1"
                  disabled={busyId === item.id}
                  title="Snooze 15 minutes"
                  onclick={() => void handleSnooze(item, 15)}
                >
                  <AlarmClock size={13} />
                  <span>+15m</span>
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-xs min-h-11 px-2.5 gap-1"
                  disabled={busyId === item.id}
                  title={item.enabled ? 'Pause schedule' : 'Resume schedule'}
                  onclick={() => void toggleEnabled(item)}
                >
                  {#if item.enabled}
                    <Pause size={13} />
                    <span>Pause</span>
                  {:else}
                    <Play size={13} />
                    <span>Resume</span>
                  {/if}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs min-h-11 min-w-11"
                  aria-label={`Edit ${item.name}`}
                  onclick={() => openEditForm(item)}
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs min-h-11 min-w-11 text-error"
                  disabled={busyId === item.id}
                  aria-label={`Delete ${item.name}`}
                  onclick={() => void handleDelete(item)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          </article>
        {/each}
      </div>
    {/if}
  </section>

  <!-- Recent Execution History -->
  <section class="panel space-y-3" aria-label="Recent schedule execution history">
    <h3 class="text-sm font-semibold">Recent Execution History</h3>
    {#if recentRuns.length === 0}
      <p class="text-xs text-secondary">
        No scheduled executions recorded yet. Trigger a schedule with Run or wait for the next due time.
      </p>
    {:else}
      <div class="overflow-x-auto">
        <table class="table table-sm text-xs">
          <thead>
            <tr>
              <th>Time</th>
              <th>Schedule</th>
              <th>Trigger</th>
              <th>Status</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {#each recentRuns.slice(0, 20) as run (run.id)}
              <tr>
                <td class="font-mono tabular-nums whitespace-nowrap">{formatTimestamp(run.startedAt)}</td>
                <td class="font-medium">{run.scheduleName}</td>
                <td class="font-mono">{run.triggeredBy}</td>
                <td>
                  <span
                    class="badge badge-xs {run.status === 'ok'
                      ? 'badge-success'
                      : run.status === 'skipped'
                        ? 'badge-warning'
                        : 'badge-error'}"
                  >
                    {run.status}
                  </span>
                </td>
                <td class="max-w-md truncate" title={run.errorMessage || run.summary}>
                  {run.errorMessage || run.summary}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
</div>
