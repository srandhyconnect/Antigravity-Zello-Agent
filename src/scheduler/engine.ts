import type { ScheduleRunStatus, ScheduledJobEntry } from '../shared/types.js';
import type { ScheduleStore } from '../store/schedules.js';
import { isWithinQuietHours } from './cron-parser.js';

export interface ScheduleExecutionContext {
  triggeredBy: 'scheduler' | 'manual' | 'snooze';
  quietActive: boolean;
}

export interface ScheduleExecutionOutcome {
  status: ScheduleRunStatus;
  summary: string;
  errorMessage?: string | null;
}

export type ScheduleExecutor = (
  job: ScheduledJobEntry,
  ctx: ScheduleExecutionContext
) => Promise<ScheduleExecutionOutcome>;

export class SchedulerEngine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly inFlight = new Set<number>();

  constructor(
    private readonly store: ScheduleStore,
    private readonly executor: ScheduleExecutor,
    private readonly tickIntervalMs = 5000
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
    // Run an initial check shortly after startup so overdue reminders fire promptly
    setTimeout(() => {
      void this.tick();
    }, 1500);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isRunningJob(id: number): boolean {
    return this.inFlight.has(id);
  }

  async tick(nowMs = Date.now()): Promise<number> {
    const dueJobs = this.store.listDue(nowMs);
    let launched = 0;
    for (const job of dueJobs) {
      if (this.inFlight.has(job.id)) continue;
      launched += 1;
      void this.executeJob(job, 'scheduler', nowMs);
    }
    return launched;
  }

  async triggerNow(
    id: number,
    nowMs = Date.now()
  ): Promise<{
    schedule: ScheduledJobEntry;
    status: ScheduleRunStatus;
    summary: string;
    errorMessage?: string | null;
  }> {
    const job = this.store.getById(id);
    if (!job) {
      throw new Error(`Schedule #${id} not found.`);
    }
    if (this.inFlight.has(id)) {
      throw new Error(`Schedule "${job.name}" is already running.`);
    }
    return this.executeJob(job, 'manual', nowMs);
  }

  private async executeJob(
    job: ScheduledJobEntry,
    triggeredBy: 'scheduler' | 'manual' | 'snooze',
    startedAt: number
  ): Promise<{
    schedule: ScheduledJobEntry;
    status: ScheduleRunStatus;
    summary: string;
    errorMessage?: string | null;
  }> {
    this.inFlight.add(job.id);
    try {
      const quietActive = isWithinQuietHours(
        startedAt,
        job.timezone,
        job.quietStart,
        job.quietEnd
      );

      if (quietActive && job.quietMode === 'skip' && triggeredBy === 'scheduler') {
        const finishedAt = Date.now();
        const summary = `Skipped during quiet hours (${job.quietStart}-${job.quietEnd} ${job.timezone}).`;
        const updated =
          this.store.recordExecution({
            schedule: job,
            triggeredBy,
            status: 'skipped',
            summary,
            startedAt,
            finishedAt
          }) ?? job;
        return { schedule: updated, status: 'skipped', summary };
      }

      let outcome: ScheduleExecutionOutcome;
      try {
        outcome = await this.executor(job, { triggeredBy, quietActive });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Scheduled execution failed.';
        outcome = {
          status: 'error',
          summary: `Failed: ${msg}`,
          errorMessage: msg
        };
      }

      const finishedAt = Date.now();
      const updated =
        this.store.recordExecution({
          schedule: job,
          triggeredBy,
          status: outcome.status,
          summary: outcome.summary,
          errorMessage: outcome.errorMessage ?? null,
          startedAt,
          finishedAt
        }) ?? job;

      return {
        schedule: updated,
        status: outcome.status,
        summary: outcome.summary,
        errorMessage: outcome.errorMessage ?? null
      };
    } finally {
      this.inFlight.delete(job.id);
    }
  }
}
