import type {
  ScheduleActionType,
  ScheduleCreateInput,
  ScheduleDeliveryChannels,
  ScheduleKind,
  ScheduleMode,
  ScheduleQuietMode,
  ScheduleRunEntry,
  ScheduleRunStatus,
  ScheduleUpdateInput,
  ScheduledJobEntry
} from '../shared/types.js';
import {
  computeNextRunAt,
  describeScheduleHuman,
  normalizeCronExpression,
  normalizeQuietTime,
  normalizeTimezone,
  parseCronExpression,
  parseSmartScheduleInput,
  previewUpcomingRuns
} from '../scheduler/cron-parser.js';
import type { SqliteDb } from './db.js';

interface ScheduleRow {
  id: number;
  name: string;
  kind: string;
  schedule_type: string;
  cron_expr: string | null;
  interval_sec: number | null;
  run_at: number | null;
  timezone: string;
  action_type: string;
  payload_text: string;
  webhook_url: string | null;
  isolated: number;
  channels_json: string;
  quiet_start: string | null;
  quiet_end: string | null;
  quiet_mode: string;
  enabled: number;
  max_runs: number | null;
  run_count: number;
  next_run_at: number | null;
  last_run_at: number | null;
  last_status: string | null;
  last_result: string | null;
  last_error: string | null;
  source: string;
  created_at: number;
  updated_at: number;
}

interface ScheduleRunRow {
  id: number;
  schedule_id: number;
  schedule_name: string;
  triggered_by: string;
  status: string;
  summary: string;
  error_message: string | null;
  started_at: number;
  finished_at: number;
  duration_ms: number;
}

const VALID_KINDS = new Set<ScheduleKind>(['reminder', 'cron']);
const VALID_MODES = new Set<ScheduleMode>(['once', 'cron', 'interval']);
const VALID_ACTIONS = new Set<ScheduleActionType>(['announce', 'subagent_task', 'webhook']);
const VALID_QUIET_MODES = new Set<ScheduleQuietMode>(['mute_zello', 'skip', 'allow']);

function parseChannelsJson(raw: string): ScheduleDeliveryChannels {
  try {
    const parsed = JSON.parse(raw) as Partial<ScheduleDeliveryChannels>;
    return {
      zello: parsed.zello !== false,
      whatsapp: parsed.whatsapp !== false,
      telegram: parsed.telegram !== false
    };
  } catch {
    return { zello: true, whatsapp: true, telegram: true };
  }
}

function normalizeChannels(
  input?: Partial<ScheduleDeliveryChannels>,
  fallback: ScheduleDeliveryChannels = { zello: true, whatsapp: true, telegram: true }
): ScheduleDeliveryChannels {
  if (!input) return { ...fallback };
  return {
    zello: input.zello ?? fallback.zello,
    whatsapp: input.whatsapp ?? fallback.whatsapp,
    telegram: input.telegram ?? fallback.telegram
  };
}

function validateWebhookUrl(raw?: string | null): string | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('Webhook URL must be a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must use http:// or https:// protocol.');
  }
  return parsed.toString();
}

export class ScheduleStore {
  constructor(private readonly db: SqliteDb) {}

  private mapRow(row: ScheduleRow): ScheduledJobEntry {
    const scheduleType = (VALID_MODES.has(row.schedule_type as ScheduleMode)
      ? row.schedule_type
      : 'once') as ScheduleMode;
    const timezone = row.timezone || 'Asia/Makassar';
    const enabled = row.enabled === 1;
    const entry: ScheduledJobEntry = {
      id: row.id,
      name: row.name,
      kind: (VALID_KINDS.has(row.kind as ScheduleKind) ? row.kind : 'reminder') as ScheduleKind,
      scheduleType,
      cronExpr: row.cron_expr,
      intervalSec: row.interval_sec,
      runAt: row.run_at,
      timezone,
      actionType: (VALID_ACTIONS.has(row.action_type as ScheduleActionType)
        ? row.action_type
        : 'announce') as ScheduleActionType,
      payloadText: row.payload_text,
      webhookUrl: row.webhook_url,
      isolated: row.isolated === 1,
      channels: parseChannelsJson(row.channels_json),
      quietStart: row.quiet_start,
      quietEnd: row.quiet_end,
      quietMode: (VALID_QUIET_MODES.has(row.quiet_mode as ScheduleQuietMode)
        ? row.quiet_mode
        : 'mute_zello') as ScheduleQuietMode,
      enabled,
      maxRuns: row.max_runs,
      runCount: row.run_count,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastStatus:
        row.last_status === 'ok' || row.last_status === 'skipped' || row.last_status === 'error'
          ? row.last_status
          : null,
      lastResult: row.last_result,
      lastError: row.last_error,
      source: row.source === 'agent' ? 'agent' : 'user',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };

    try {
      entry.humanSchedule = describeScheduleHuman({
        scheduleType: entry.scheduleType,
        cronExpr: entry.cronExpr,
        intervalSec: entry.intervalSec,
        runAt: entry.runAt,
        timezone: entry.timezone
      });
      entry.upcomingRuns = entry.enabled
        ? previewUpcomingRuns(
            {
              scheduleType: entry.scheduleType,
              cronExpr: entry.cronExpr,
              intervalSec: entry.intervalSec,
              runAt: entry.runAt,
              timezone: entry.timezone,
              enabled: entry.enabled
            },
            3
          )
        : [];
    } catch {
      entry.humanSchedule = entry.cronExpr || 'Scheduled task';
      entry.upcomingRuns = [];
    }

    return entry;
  }

  private mapRunRow(row: ScheduleRunRow): ScheduleRunEntry {
    return {
      id: row.id,
      scheduleId: row.schedule_id,
      scheduleName: row.schedule_name,
      triggeredBy:
        row.triggered_by === 'manual' || row.triggered_by === 'snooze'
          ? row.triggered_by
          : 'scheduler',
      status:
        row.status === 'ok' || row.status === 'skipped' || row.status === 'error'
          ? row.status
          : 'error',
      summary: row.summary,
      errorMessage: row.error_message,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      durationMs: row.duration_ms
    };
  }

  list(opts?: { kind?: 'all' | ScheduleKind; enabledOnly?: boolean }): ScheduledJobEntry[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (opts?.kind && opts.kind !== 'all' && VALID_KINDS.has(opts.kind)) {
      clauses.push('kind = ?');
      params.push(opts.kind);
    }
    if (opts?.enabledOnly) {
      clauses.push('enabled = 1');
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM scheduled_jobs ${where}
         ORDER BY enabled DESC,
           CASE WHEN next_run_at IS NULL THEN 1 ELSE 0 END ASC,
           next_run_at ASC,
           updated_at DESC`
      )
      .all<ScheduleRow>(...params);
    return rows.map((r) => this.mapRow(r));
  }

  getById(id: number): ScheduledJobEntry | null {
    const row = this.db
      .prepare('SELECT * FROM scheduled_jobs WHERE id = ?')
      .get<ScheduleRow>(id);
    return row ? this.mapRow(row) : null;
  }

  listDue(nowMs = Date.now()): ScheduledJobEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM scheduled_jobs
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC`
      )
      .all<ScheduleRow>(nowMs);
    return rows.map((r) => this.mapRow(r));
  }

  create(input: ScheduleCreateInput, nowMs = Date.now()): ScheduledJobEntry {
    const smart = input.smartText?.trim()
      ? parseSmartScheduleInput(input.smartText, input.timezone, nowMs)
      : null;

    const timezone = normalizeTimezone(input.timezone ?? smart?.timezone);
    const scheduleType = (input.scheduleType ?? smart?.scheduleType ?? 'once') as ScheduleMode;
    if (!VALID_MODES.has(scheduleType)) {
      throw new Error(`Unsupported scheduleType "${scheduleType}".`);
    }

    const kind = (input.kind ??
      smart?.kind ??
      (scheduleType === 'once' ? 'reminder' : 'cron')) as ScheduleKind;
    if (!VALID_KINDS.has(kind)) {
      throw new Error(`Unsupported schedule kind "${kind}".`);
    }

    const actionType = (input.actionType ?? smart?.actionType ?? 'announce') as ScheduleActionType;
    if (!VALID_ACTIONS.has(actionType)) {
      throw new Error(`Unsupported actionType "${actionType}".`);
    }

    const payloadText = (input.payloadText ?? smart?.payloadText ?? '').trim();
    const webhookUrl = validateWebhookUrl(input.webhookUrl);
    if (actionType === 'webhook') {
      if (!webhookUrl) {
        throw new Error('Webhook URL is required when actionType is "webhook".');
      }
    } else if (!payloadText) {
      throw new Error('Message or task prompt (payloadText) is required.');
    }

    const name = (input.name ?? smart?.name ?? (payloadText.slice(0, 56) || 'Scheduled Task')).trim();
    if (!name) throw new Error('Schedule name is required.');
    if (name.length > 140) throw new Error('Schedule name is too long (max 140 characters).');
    if (payloadText.length > 4000) {
      throw new Error('Schedule message/prompt is too long (max 4000 characters).');
    }

    let cronExpr: string | null = null;
    let intervalSec: number | null = null;
    let runAt: number | null = null;

    if (scheduleType === 'cron') {
      const rawCron = (input.cronExpr ?? smart?.cronExpr ?? '').trim();
      if (!rawCron) throw new Error('Cron expression is required for cron schedules.');
      cronExpr = normalizeCronExpression(rawCron);
      parseCronExpression(cronExpr);
    } else if (scheduleType === 'interval') {
      const sec = Math.round(Number(input.intervalSec ?? smart?.intervalSec ?? 0));
      if (!Number.isFinite(sec) || sec < 10 || sec > 30 * 86400) {
        throw new Error('Interval must be between 10 seconds and 30 days.');
      }
      intervalSec = sec;
    } else {
      const targetTs = Number(input.runAt ?? smart?.runAt ?? 0);
      if (!Number.isFinite(targetTs) || targetTs <= 0) {
        throw new Error('Target date/time (runAt) is required for one-shot reminders.');
      }
      runAt = Math.round(targetTs);
    }

    const quietStart = normalizeQuietTime(input.quietStart);
    const quietEnd = normalizeQuietTime(input.quietEnd);
    const quietMode = (input.quietMode ?? 'mute_zello') as ScheduleQuietMode;
    if (!VALID_QUIET_MODES.has(quietMode)) {
      throw new Error(`Unsupported quietMode "${quietMode}".`);
    }

    const enabled = input.enabled !== false;
    const maxRuns =
      input.maxRuns !== undefined && input.maxRuns !== null
        ? Math.max(1, Math.min(100_000, Math.round(Number(input.maxRuns))))
        : scheduleType === 'once'
          ? 1
          : null;

    const channels = normalizeChannels(input.channels, smart?.channels);
    const nextRunAt = computeNextRunAt(
      {
        scheduleType,
        cronExpr,
        intervalSec,
        runAt,
        timezone,
        enabled,
        maxRuns,
        runCount: 0
      },
      nowMs
    );

    const res = this.db
      .prepare(
        `INSERT INTO scheduled_jobs (
          name, kind, schedule_type, cron_expr, interval_sec, run_at, timezone,
          action_type, payload_text, webhook_url, isolated, channels_json,
          quiet_start, quiet_end, quiet_mode, enabled, max_runs, run_count,
          next_run_at, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
      )
      .run(
        name,
        kind,
        scheduleType,
        cronExpr,
        intervalSec,
        runAt,
        timezone,
        actionType,
        payloadText,
        webhookUrl,
        input.isolated ? 1 : 0,
        JSON.stringify(channels),
        quietStart,
        quietEnd,
        quietMode,
        enabled ? 1 : 0,
        maxRuns,
        nextRunAt,
        input.source === 'agent' ? 'agent' : 'user',
        nowMs,
        nowMs
      );

    return this.getById(Number(res.lastInsertRowid))!;
  }

  update(id: number, patch: ScheduleUpdateInput, nowMs = Date.now()): ScheduledJobEntry | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const name = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!name) throw new Error('Schedule name is required.');
    if (name.length > 140) throw new Error('Schedule name is too long (max 140 characters).');

    const kind = (patch.kind ?? existing.kind) as ScheduleKind;
    if (!VALID_KINDS.has(kind)) throw new Error(`Unsupported schedule kind "${kind}".`);

    const scheduleType = (patch.scheduleType ?? existing.scheduleType) as ScheduleMode;
    if (!VALID_MODES.has(scheduleType)) throw new Error(`Unsupported scheduleType "${scheduleType}".`);

    const timezone =
      patch.timezone !== undefined ? normalizeTimezone(patch.timezone) : existing.timezone;
    const actionType = (patch.actionType ?? existing.actionType) as ScheduleActionType;
    if (!VALID_ACTIONS.has(actionType)) throw new Error(`Unsupported actionType "${actionType}".`);

    const payloadText =
      patch.payloadText !== undefined ? patch.payloadText.trim() : existing.payloadText;
    const webhookUrl =
      patch.webhookUrl !== undefined ? validateWebhookUrl(patch.webhookUrl) : existing.webhookUrl;

    if (actionType === 'webhook' && !webhookUrl) {
      throw new Error('Webhook URL is required when actionType is "webhook".');
    }
    if (actionType !== 'webhook' && !payloadText) {
      throw new Error('Message or task prompt (payloadText) is required.');
    }

    let cronExpr = patch.cronExpr !== undefined ? patch.cronExpr : existing.cronExpr;
    let intervalSec = patch.intervalSec !== undefined ? patch.intervalSec : existing.intervalSec;
    let runAt = patch.runAt !== undefined ? patch.runAt : existing.runAt;

    if (scheduleType === 'cron') {
      const rawCron = (cronExpr || '').trim();
      if (!rawCron) throw new Error('Cron expression is required for cron schedules.');
      cronExpr = normalizeCronExpression(rawCron);
      parseCronExpression(cronExpr);
      intervalSec = null;
      runAt = null;
    } else if (scheduleType === 'interval') {
      const sec = Math.round(Number(intervalSec || 0));
      if (!Number.isFinite(sec) || sec < 10 || sec > 30 * 86400) {
        throw new Error('Interval must be between 10 seconds and 30 days.');
      }
      intervalSec = sec;
      cronExpr = null;
      runAt = null;
    } else {
      const ts = Number(runAt || 0);
      if (!Number.isFinite(ts) || ts <= 0) {
        throw new Error('Target date/time (runAt) is required for one-shot reminders.');
      }
      runAt = Math.round(ts);
      cronExpr = null;
      intervalSec = null;
    }

    const quietStart =
      patch.quietStart !== undefined ? normalizeQuietTime(patch.quietStart) : existing.quietStart;
    const quietEnd =
      patch.quietEnd !== undefined ? normalizeQuietTime(patch.quietEnd) : existing.quietEnd;
    const quietMode = (patch.quietMode ?? existing.quietMode) as ScheduleQuietMode;
    if (!VALID_QUIET_MODES.has(quietMode)) {
      throw new Error(`Unsupported quietMode "${quietMode}".`);
    }

    const enabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    const isolated = patch.isolated !== undefined ? patch.isolated : existing.isolated;
    const channels = normalizeChannels(patch.channels, existing.channels);
    const maxRuns =
      patch.maxRuns !== undefined
        ? patch.maxRuns === null
          ? null
          : Math.max(1, Math.min(100_000, Math.round(Number(patch.maxRuns))))
        : existing.maxRuns;

    // Reset runCount if user re-enabled a completed one-shot reminder with a new future runAt
    const resetRunCount =
      scheduleType === 'once' && enabled && runAt !== null && runAt > nowMs && existing.runCount > 0;
    const effectiveRunCount = resetRunCount ? 0 : existing.runCount;

    const nextRunAt = computeNextRunAt(
      {
        scheduleType,
        cronExpr,
        intervalSec,
        runAt,
        timezone,
        enabled,
        maxRuns,
        runCount: effectiveRunCount
      },
      nowMs
    );

    this.db
      .prepare(
        `UPDATE scheduled_jobs
         SET name = ?, kind = ?, schedule_type = ?, cron_expr = ?, interval_sec = ?,
             run_at = ?, timezone = ?, action_type = ?, payload_text = ?, webhook_url = ?,
             isolated = ?, channels_json = ?, quiet_start = ?, quiet_end = ?, quiet_mode = ?,
             enabled = ?, max_runs = ?, run_count = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        name,
        kind,
        scheduleType,
        cronExpr,
        intervalSec,
        runAt,
        timezone,
        actionType,
        payloadText,
        webhookUrl,
        isolated ? 1 : 0,
        JSON.stringify(channels),
        quietStart,
        quietEnd,
        quietMode,
        enabled ? 1 : 0,
        maxRuns,
        effectiveRunCount,
        nextRunAt,
        nowMs,
        id
      );

    return this.getById(id);
  }

  snooze(id: number, minutes: number, nowMs = Date.now()): ScheduledJobEntry | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const clampedMin = Math.max(1, Math.min(1440, Math.round(minutes)));
    const nextRunAt = nowMs + clampedMin * 60_000;

    if (existing.scheduleType === 'once') {
      this.db
        .prepare(
          `UPDATE scheduled_jobs
           SET enabled = 1, run_at = ?, next_run_at = ?, run_count = 0, updated_at = ?
           WHERE id = ?`
        )
        .run(nextRunAt, nextRunAt, nowMs, id);
    } else {
      this.db
        .prepare(
          `UPDATE scheduled_jobs
           SET enabled = 1, next_run_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(nextRunAt, nowMs, id);
    }

    return this.getById(id);
  }

  recordExecution(params: {
    schedule: ScheduledJobEntry;
    triggeredBy: 'scheduler' | 'manual' | 'snooze';
    status: ScheduleRunStatus;
    summary: string;
    errorMessage?: string | null;
    startedAt: number;
    finishedAt: number;
  }): ScheduledJobEntry | null {
    const durationMs = Math.max(0, params.finishedAt - params.startedAt);
    this.db
      .prepare(
        `INSERT INTO schedule_runs (
          schedule_id, schedule_name, triggered_by, status, summary, error_message,
          started_at, finished_at, duration_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.schedule.id,
        params.schedule.name,
        params.triggeredBy,
        params.status,
        params.summary.slice(0, 2000),
        params.errorMessage ? params.errorMessage.slice(0, 1000) : null,
        params.startedAt,
        params.finishedAt,
        durationMs
      );

    // Keep schedule_runs table compact (retain last 200 runs)
    this.db
      .prepare(
        `DELETE FROM schedule_runs
         WHERE id NOT IN (SELECT id FROM schedule_runs ORDER BY started_at DESC LIMIT 200)`
      )
      .run();

    const fresh = this.getById(params.schedule.id);
    if (!fresh) return null;

    const countsAsRun = params.triggeredBy === 'scheduler' && params.status !== 'skipped';
    const nextRunCount = countsAsRun ? fresh.runCount + 1 : fresh.runCount;
    const hitLimit =
      (fresh.scheduleType === 'once' && params.triggeredBy === 'scheduler') ||
      (fresh.maxRuns !== null && nextRunCount >= fresh.maxRuns);
    const nextEnabled = hitLimit ? false : fresh.enabled;

    let nextRunAt = fresh.nextRunAt;
    if (params.triggeredBy === 'scheduler') {
      nextRunAt = nextEnabled
        ? computeNextRunAt(
            {
              scheduleType: fresh.scheduleType,
              cronExpr: fresh.cronExpr,
              intervalSec: fresh.intervalSec,
              runAt: fresh.runAt,
              timezone: fresh.timezone,
              enabled: nextEnabled,
              maxRuns: fresh.maxRuns,
              runCount: nextRunCount
            },
            params.finishedAt
          )
        : null;
    }

    this.db
      .prepare(
        `UPDATE scheduled_jobs
         SET enabled = ?, run_count = ?, next_run_at = ?, last_run_at = ?,
             last_status = ?, last_result = ?, last_error = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextEnabled ? 1 : 0,
        nextRunCount,
        nextRunAt,
        params.finishedAt,
        params.status,
        params.summary.slice(0, 1000),
        params.errorMessage ? params.errorMessage.slice(0, 600) : null,
        params.finishedAt,
        fresh.id
      );

    return this.getById(fresh.id);
  }

  listRuns(limit = 40, scheduleId?: number): ScheduleRunEntry[] {
    const clamped = Math.max(1, Math.min(200, Math.round(limit)));
    if (scheduleId !== undefined) {
      const rows = this.db
        .prepare(
          'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT ?'
        )
        .all<ScheduleRunRow>(scheduleId, clamped);
      return rows.map((r) => this.mapRunRow(r));
    }
    const rows = this.db
      .prepare('SELECT * FROM schedule_runs ORDER BY started_at DESC LIMIT ?')
      .all<ScheduleRunRow>(clamped);
    return rows.map((r) => this.mapRunRow(r));
  }

  delete(id: number): boolean {
    const res = this.db.prepare('DELETE FROM scheduled_jobs WHERE id = ?').run(id);
    return (res.changes ?? 0) > 0;
  }
}
