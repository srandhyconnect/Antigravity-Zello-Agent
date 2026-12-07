#!/usr/bin/env bun
/**
 * Non-blocking Subagent Dispatcher CLI for Antigravity Radio Coordinator (`agy`).
 *
 * Allows the warm `agy` coordinator session to offload heavy or multi-step work
 * to independent background `agy` worker processes via `agy-bridge` (`/v1/jobs`),
 * so the coordinator turn finishes immediately and the Zello radio channel stays
 * free for ongoing conversation.
 *
 * Environment variables (injected automatically by agy-bridge):
 *   AGY_BRIDGE_URL             Base URL of agy-bridge (default: http://<AGY_BRIDGE_HOST>:<AGY_BRIDGE_PORT>)
 *   MUSE_ZELLO_BRIDGE_SECRET   Shared Bearer secret (fallback: AGY_BRIDGE_SECRET)
 *
 * Usage:
 *   bun run scripts/agy-subagent.ts dispatch --task "<full task instructions>" [--isolated] [--model <model>] [--sender <name>]
 *   bun run scripts/agy-subagent.ts dispatch --stdin [--isolated] [--model <model>] [--sender <name>]
 *   bun run scripts/agy-subagent.ts list
 *   bun run scripts/agy-subagent.ts status <jobId>
 *   bun run scripts/agy-subagent.ts cancel <jobId>
 */

const DEFAULT_HOST = (process.env.AGY_BRIDGE_HOST || '127.0.0.1').trim() || '127.0.0.1';
const DEFAULT_PORT = (process.env.AGY_BRIDGE_PORT || '8787').trim() || '8787';
const BRIDGE_URL = (
  process.env.AGY_BRIDGE_URL || `http://${DEFAULT_HOST}:${DEFAULT_PORT}`
)
  .trim()
  .replace(/\/+$/, '');
const BRIDGE_SECRET = (
  process.env.MUSE_ZELLO_BRIDGE_SECRET ||
  process.env.AGY_BRIDGE_SECRET ||
  ''
).trim();

function requireBridgeAuth(): void {
  if (!BRIDGE_SECRET) {
    console.error(
      'Missing MUSE_ZELLO_BRIDGE_SECRET (or AGY_BRIDGE_SECRET) environment variable.'
    );
    process.exit(2);
  }
}

async function fetchBridgeJson<T>(pathname: string, init?: RequestInit): Promise<T> {
  requireBridgeAuth();
  const res = await fetch(`${BRIDGE_URL}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${BRIDGE_SECRET}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    }
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(body.error || `agy-bridge HTTP ${res.status}`);
  }
  return body;
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function printUsage(): void {
  console.error(
    [
      'Usage:',
      '  bun run scripts/agy-subagent.ts dispatch --task "<instructions>" [--isolated] [--model <model>] [--sender <name>]',
      '  bun run scripts/agy-subagent.ts dispatch --stdin [--isolated] [--model <model>] [--sender <name>]',
      '  bun run scripts/agy-subagent.ts list',
      '  bun run scripts/agy-subagent.ts status <jobId>',
      '  bun run scripts/agy-subagent.ts cancel <jobId>'
    ].join('\n')
  );
}

interface JobSummary {
  jobId: string;
  task: string;
  status: string;
  source?: string;
  isolated?: boolean;
  lastTool?: string;
  startedAt: number;
  finishedAt?: number;
  latencyMs?: number;
  reply?: string;
  error?: string;
  logs?: Array<{ ts: number; level: string; message: string }>;
}

async function handleDispatch(args: string[]): Promise<void> {
  let task = '';
  let useStdin = false;
  let isolated = false;
  let model: string | undefined;
  let sender = 'coordinator';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--task' && i + 1 < args.length) {
      task = args[++i];
    } else if (arg === '--stdin') {
      useStdin = true;
    } else if (arg === '--isolated') {
      isolated = true;
    } else if (arg === '--model' && i + 1 < args.length) {
      model = args[++i];
    } else if (arg === '--sender' && i + 1 < args.length) {
      sender = args[++i];
    } else if (!arg.startsWith('--') && !task) {
      task = arg;
    }
  }

  if (useStdin) {
    const stdinTask = await readStdinText();
    if (stdinTask) {
      task = stdinTask;
    }
  }

  if (!task.trim()) {
    console.error('Task description is required. Pass --task "..." or pipe text with --stdin.');
    process.exit(1);
  }

  const res = await fetchBridgeJson<{ job: JobSummary }>('/v1/jobs', {
    method: 'POST',
    body: JSON.stringify({
      task: task.trim(),
      sender,
      source: 'subagent',
      isolated,
      ...(model?.trim() ? { model: model.trim() } : {})
    })
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        jobId: res.job.jobId,
        status: res.job.status,
        source: res.job.source || 'subagent',
        isolated: Boolean(res.job.isolated),
        startedAt: res.job.startedAt
      },
      null,
      2
    )
  );
}

async function handleList(): Promise<void> {
  const res = await fetchBridgeJson<{ jobs: JobSummary[] }>('/v1/jobs', {
    method: 'GET'
  });
  const compact = (res.jobs || []).map((job) => ({
    jobId: job.jobId,
    status: job.status,
    source: job.source || 'background_job',
    isolated: Boolean(job.isolated),
    lastTool: job.lastTool || null,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt || null,
    latencyMs: job.latencyMs || null,
    task: job.task.slice(0, 220),
    ...(job.reply ? { reply: job.reply.slice(0, 400) } : {}),
    ...(job.error ? { error: job.error.slice(0, 300) } : {})
  }));
  console.log(JSON.stringify({ ok: true, count: compact.length, jobs: compact }, null, 2));
}

async function handleStatus(jobId?: string): Promise<void> {
  const cleanId = (jobId || '').trim();
  if (!cleanId) {
    console.error('jobId is required for status.');
    process.exit(1);
  }
  const res = await fetchBridgeJson<{ job: JobSummary }>(
    `/v1/jobs/${encodeURIComponent(cleanId)}`,
    { method: 'GET' }
  );
  console.log(JSON.stringify({ ok: true, job: res.job }, null, 2));
}

async function handleCancel(jobId?: string): Promise<void> {
  const cleanId = (jobId || '').trim();
  if (!cleanId) {
    console.error('jobId is required for cancel.');
    process.exit(1);
  }
  const res = await fetchBridgeJson<{ ok: boolean; job: JobSummary }>(
    `/v1/jobs/${encodeURIComponent(cleanId)}/cancel`,
    { method: 'POST' }
  );
  console.log(JSON.stringify({ ok: true, job: res.job }, null, 2));
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printUsage();
    process.exit(cmd ? 0 : 1);
  }

  try {
    if (cmd === 'dispatch' || cmd === 'start' || cmd === 'run') {
      await handleDispatch(rest);
    } else if (cmd === 'list' || cmd === 'ls') {
      await handleList();
    } else if (cmd === 'status' || cmd === 'get') {
      await handleStatus(rest[0]);
    } else if (cmd === 'cancel' || cmd === 'stop') {
      await handleCancel(rest[0]);
    } else {
      console.error(`Unknown subcommand "${cmd}".`);
      printUsage();
      process.exit(1);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

void main();
