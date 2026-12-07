#!/usr/bin/env bun
/**
 * Smart Cronjobs & Reminders CLI helper for Antigravity Subagents.
 *
 * Calls the authenticated Antigravity-Zello-Agent broker API (`/api/bridge/schedules`)
 * so subagents can create, inspect, snooze, pause/resume, run, or delete flexible
 * reminders and cron jobs on behalf of the operator.
 *
 * Usage:
 *   bun run scripts/agy-schedule.ts list [--kind reminder|cron]
 *   bun run scripts/agy-schedule.ts parse "<natural language phrase>" [--tz Asia/Makassar]
 *   bun run scripts/agy-schedule.ts add --smart "<phrase>" [--action announce|subagent_task] [--tz Asia/Makassar] [--no-zello] [--no-wa] [--no-tg] [--quiet 22:00-06:00]
 *   bun run scripts/agy-schedule.ts add --name "<title>" --cron "0 8 * * *" --task "<prompt>" [--action subagent_task|announce] [--tz Asia/Makassar]
 *   bun run scripts/agy-schedule.ts snooze <id> [minutes]
 *   bun run scripts/agy-schedule.ts enable <id>
 *   bun run scripts/agy-schedule.ts disable <id>
 *   bun run scripts/agy-schedule.ts run <id>
 *   bun run scripts/agy-schedule.ts delete <id>
 */

const BASE_URL = (process.env.AGENT_BASE_URL || process.env.MUSE_ZELLO_URL || 'http://127.0.0.1:3000')
  .trim()
  .replace(/\/+$/, '');
const BRIDGE_SECRET = (process.env.MUSE_ZELLO_BRIDGE_SECRET || process.env.AGY_BRIDGE_SECRET || '').trim();

function requireAuth(): void {
  if (!BRIDGE_SECRET) {
    console.error('Missing MUSE_ZELLO_BRIDGE_SECRET (or AGY_BRIDGE_SECRET).');
    process.exit(2);
  }
}

async function apiJson<T>(pathname: string, init?: RequestInit): Promise<T> {
  requireAuth();
  const res = await fetch(`${BASE_URL}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${BRIDGE_SECRET}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    }
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return body;
}

function usage(): void {
  console.error(
    [
      'Usage:',
      '  bun run scripts/agy-schedule.ts list [--kind reminder|cron]',
      '  bun run scripts/agy-schedule.ts parse "<phrase>" [--tz Asia/Makassar]',
      '  bun run scripts/agy-schedule.ts add --smart "<phrase>" [--action announce|subagent_task] [--tz Asia/Makassar] [--no-zello] [--no-wa] [--no-tg] [--quiet 22:00-06:00]',
      '  bun run scripts/agy-schedule.ts add --name "<title>" (--cron "<expr>" | --interval <sec> | --in-min <min>) --task "<message/prompt>" [--action announce|subagent_task|webhook] [--webhook "<url>"] [--tz Asia/Makassar]',
      '  bun run scripts/agy-schedule.ts snooze <id> [minutes]',
      '  bun run scripts/agy-schedule.ts enable <id>',
      '  bun run scripts/agy-schedule.ts disable <id>',
      '  bun run scripts/agy-schedule.ts run <id>',
      '  bun run scripts/agy-schedule.ts delete <id>'
    ].join('\n')
  );
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    process.exit(cmd ? 0 : 1);
  }

  if (cmd === 'list') {
    let kind = 'all';
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--kind' && rest[i + 1]) kind = rest[++i];
    }
    const res = await apiJson(`/api/bridge/schedules?kind=${encodeURIComponent(kind)}`);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'parse') {
    let text = '';
    let timezone: string | undefined;
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--tz' && rest[i + 1]) timezone = rest[++i];
      else if (!rest[i].startsWith('--') && !text) text = rest[i];
    }
    if (!text) {
      console.error('Provide a phrase to parse.');
      process.exit(1);
    }
    const res = await apiJson('/api/bridge/schedules/parse', {
      method: 'POST',
      body: JSON.stringify({ text, ...(timezone ? { timezone } : {}) })
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'add') {
    const payload: Record<string, unknown> = {};
    const channels: Record<string, boolean> = {};
    let hasChannelOverride = false;

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--smart' && rest[i + 1]) payload.smartText = rest[++i];
      else if (arg === '--name' && rest[i + 1]) payload.name = rest[++i];
      else if (arg === '--kind' && rest[i + 1]) payload.kind = rest[++i];
      else if (arg === '--cron' && rest[i + 1]) {
        payload.scheduleType = 'cron';
        payload.kind = payload.kind ?? 'cron';
        payload.cronExpr = rest[++i];
      } else if (arg === '--interval' && rest[i + 1]) {
        payload.scheduleType = 'interval';
        payload.kind = payload.kind ?? 'cron';
        payload.intervalSec = Number(rest[++i]);
      } else if (arg === '--in-min' && rest[i + 1]) {
        payload.scheduleType = 'once';
        payload.kind = payload.kind ?? 'reminder';
        payload.runAt = Date.now() + Math.max(1, Number(rest[++i])) * 60_000;
      } else if (arg === '--run-at' && rest[i + 1]) {
        payload.scheduleType = 'once';
        payload.kind = payload.kind ?? 'reminder';
        const rawTs = rest[++i];
        payload.runAt = /^\d+$/.test(rawTs) ? Number(rawTs) : Date.parse(rawTs);
      } else if ((arg === '--task' || arg === '--text') && rest[i + 1]) {
        payload.payloadText = rest[++i];
      } else if (arg === '--action' && rest[i + 1]) {
        payload.actionType = rest[++i];
      } else if (arg === '--webhook' && rest[i + 1]) {
        payload.webhookUrl = rest[++i];
      } else if (arg === '--tz' && rest[i + 1]) {
        payload.timezone = rest[++i];
      } else if (arg === '--max-runs' && rest[i + 1]) {
        payload.maxRuns = Number(rest[++i]);
      } else if (arg === '--isolated') {
        payload.isolated = true;
      } else if (arg === '--quiet' && rest[i + 1]) {
        const parts = rest[++i].split('-');
        if (parts.length === 2) {
          payload.quietStart = parts[0].trim();
          payload.quietEnd = parts[1].trim();
        }
      } else if (arg === '--no-zello') {
        channels.zello = false;
        hasChannelOverride = true;
      } else if (arg === '--no-wa') {
        channels.whatsapp = false;
        hasChannelOverride = true;
      } else if (arg === '--no-tg') {
        channels.telegram = false;
        hasChannelOverride = true;
      } else if (!arg.startsWith('--') && !payload.smartText) {
        payload.smartText = arg;
      }
    }

    if (hasChannelOverride) {
      payload.channels = channels;
    }

    const res = await apiJson('/api/bridge/schedules', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'snooze') {
    const id = Number(rest[0]);
    const minutes = rest[1] ? Number(rest[1]) : 10;
    if (!Number.isInteger(id) || id <= 0) {
      console.error('Valid numeric schedule ID is required.');
      process.exit(1);
    }
    const res = await apiJson(`/api/bridge/schedules/${id}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ minutes })
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'enable' || cmd === 'disable') {
    const id = Number(rest[0]);
    if (!Number.isInteger(id) || id <= 0) {
      console.error('Valid numeric schedule ID is required.');
      process.exit(1);
    }
    const res = await apiJson(`/api/bridge/schedules/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: cmd === 'enable' })
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'run') {
    const id = Number(rest[0]);
    if (!Number.isInteger(id) || id <= 0) {
      console.error('Valid numeric schedule ID is required.');
      process.exit(1);
    }
    const res = await apiJson(`/api/bridge/schedules/${id}/run`, { method: 'POST' });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'delete') {
    const id = Number(rest[0]);
    if (!Number.isInteger(id) || id <= 0) {
      console.error('Valid numeric schedule ID is required.');
      process.exit(1);
    }
    const res = await apiJson(`/api/bridge/schedules/${id}`, { method: 'DELETE' });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  usage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
