#!/usr/bin/env bun
/**
 * Host-side persistent streaming HTTP bridge between muse-zello (Dokploy container)
 * and Antigravity CLI (`agy --input-format stream-json --output-format stream-json`).
 *
 * Keeps a single warm `agy` process alive across turns (zero cold-start overhead + prompt caching)
 * and streams incremental `text_delta` tokens over NDJSON (`POST /v1/chat/stream`) so muse-zello
 * can begin TTS playback sentence-by-sentence while the agent is still generating.
 *
 * Environment variables:
 *   AGY_BRIDGE_SECRET         Required shared Bearer token (must match dashboard Antigravity tab)
 *   AGY_BRIDGE_HOST           Bind interface (default: 127.0.0.1; e.g. 172.17.0.1 for Docker bridge)
 *   AGY_BRIDGE_PORT           Bind port (default: 8787)
 *   AGY_BIN                   Path to agy binary (default: agy)
 *   AGY_WORKSPACE             Working directory for agy (default: current directory)
 *   AGY_MODE                  agy --mode flag (default: auto; e.g. accept-edits, auto, plan)
 *   AGY_SANDBOX               Set "true" to pass --sandbox to agy
 *   AGY_SKIP_PERMISSIONS      Pass --dangerously-skip-permissions to agy (default: true; set "false" to prompt)
 *   AGY_PREWARM               Set "false" to skip pre-warming a session on startup (default: true)
 *   MUSE_ZELLO_URL            Base URL of muse-zello (passed to agy-vault broker)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import http from 'node:http';
import { loadExistingGraphifyJson, scanWorkspaceCodeGraph } from '../src/graph/scanner.js';

const HOST = process.env.AGY_BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.AGY_BRIDGE_PORT || '8787') || 8787;
const BRIDGE_SECRET = (process.env.AGY_BRIDGE_SECRET || '').trim();
const AGY_BIN = process.env.AGY_BIN || 'agy';
const AGY_WORKSPACE = process.env.AGY_WORKSPACE || process.cwd();
const AGY_MODE = (process.env.AGY_MODE ?? 'auto').trim();
const AGY_SANDBOX = process.env.AGY_SANDBOX === 'true';
const AGY_SANDBOX_ROOT =
  (process.env.AGY_SANDBOX_ROOT || '').trim() || path.join(os.tmpdir(), 'agy-sandboxes');
const AGY_WA_INBOX_DIR =
  (process.env.AGY_WA_INBOX_DIR || '').trim() || path.join(os.tmpdir(), 'agy-whatsapp-inbox');
const MAX_BRIDGE_FILE_BYTES = 15 * 1024 * 1024;
const MAX_CHAT_BODY_BYTES = 24 * 1024 * 1024;
const AGY_MAX_BG_JOBS = Math.max(1, Math.min(8, Number(process.env.AGY_MAX_BG_JOBS || '3') || 3));
const AGY_JOB_TIMEOUT_MS =
  Math.max(30, Math.min(1800, Number(process.env.AGY_JOB_TIMEOUT_SEC || '900') || 900)) * 1000;
const AGY_BRIDGE_SELF_URL = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
const AGY_SKIP_PERMISSIONS = process.env.AGY_SKIP_PERMISSIONS !== 'false';
const AGY_PREWARM = process.env.AGY_PREWARM !== 'false';
const AGY_COORDINATOR_STRICT = process.env.AGY_COORDINATOR_STRICT !== 'false';

const AGENT_BASE_URL = (process.env.AGENT_BASE_URL || process.env.MUSE_ZELLO_URL || '').trim().replace(/\/+$/, '');
const BRIDGE_SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SUBAGENT_SCRIPT_PATH = path.join(BRIDGE_SCRIPTS_DIR, 'agy-subagent.ts');
const COORDINATOR_GUARD_SCRIPT_PATH = path.join(BRIDGE_SCRIPTS_DIR, 'agy-coordinator-guard.ts');
const VAULT_SCRIPT_PATH = path.join(BRIDGE_SCRIPTS_DIR, 'agy-vault.ts');
const WHATSAPP_SCRIPT_PATH = path.join(BRIDGE_SCRIPTS_DIR, 'agy-whatsapp.ts');
const SCHEDULE_SCRIPT_PATH = path.join(BRIDGE_SCRIPTS_DIR, 'agy-schedule.ts');
const AGY_HOOKS_CONFIG_PATH =
  (process.env.AGY_HOOKS_CONFIG_PATH || '').trim() ||
  path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
const COORDINATOR_GUARD_HOOK_KEY = 'antigravity-zello-coordinator-guard';
const AGY_MCP_CONFIG_PATH =
  (process.env.AGY_MCP_CONFIG_PATH || '').trim() ||
  path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
const AGY_GLOBAL_SKILLS_DIR =
  (process.env.AGY_SKILLS_DIR || '').trim() ||
  path.join(os.homedir(), '.gemini', 'config', 'skills');
const AGY_WORKSPACE_SKILLS_DIR = path.join(AGY_WORKSPACE, '.agents', 'skills');
const MCP_SERVER_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MCP_HEADER_KEY_RE = /^[a-zA-Z0-9-]+$/;
const MCP_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

if (!BRIDGE_SECRET || BRIDGE_SECRET.length < 16) {
  console.error(
    '[agy-bridge] Refusing to start without AGY_BRIDGE_SECRET (minimum 16 characters).'
  );
  process.exit(1);
}

function timingSafeMatch(candidate: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Ensures the Antigravity CLI PreToolUse hook is registered in ~/.gemini/config/hooks.json
 * so that ONLY sessions with AGY_ROLE=coordinator are hard-restricted to answering and
 * dispatching background subagents via agy-subagent.ts. Normal CLI sessions and background
 * subagents (AGY_ROLE=subagent) short-circuit to allow in ~2ms via shell check.
 */
function ensureCoordinatorGuardHook(): void {
  try {
    const dir = path.dirname(AGY_HOOKS_CONFIG_PATH);
    fs.mkdirSync(dir, { recursive: true });
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(AGY_HOOKS_CONFIG_PATH)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(AGY_HOOKS_CONFIG_PATH, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existing = parsed as Record<string, unknown>;
        }
      } catch {
        // Preserve backup if malformed rather than losing user config
        fs.copyFileSync(AGY_HOOKS_CONFIG_PATH, `${AGY_HOOKS_CONFIG_PATH}.bak`);
        existing = {};
      }
    }

    const escapedGuardPath = COORDINATOR_GUARD_SCRIPT_PATH.replace(/"/g, '\\"');
    const guardCmd = `[ "$AGY_ROLE" != "coordinator" ] && printf '{"decision":"allow"}\\n' && exit 0; exec bun run "${escapedGuardPath}"`;

    existing[COORDINATOR_GUARD_HOOK_KEY] = {
      enabled: AGY_COORDINATOR_STRICT,
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'command',
              command: guardCmd,
              timeout: 10
            }
          ]
        }
      ]
    };

    const nextJson = `${JSON.stringify(existing, null, 2)}\n`;
    const prevJson = fs.existsSync(AGY_HOOKS_CONFIG_PATH)
      ? fs.readFileSync(AGY_HOOKS_CONFIG_PATH, 'utf8')
      : '';
    if (nextJson !== prevJson) {
      fs.writeFileSync(AGY_HOOKS_CONFIG_PATH, nextJson, 'utf8');
    }
  } catch (err) {
    console.warn(
      `[agy-bridge] Non-fatal warning: unable to install coordinator PreToolUse guard hook at ${AGY_HOOKS_CONFIG_PATH}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

interface TurnCallbacks {
  onInit?: (conversationId: string) => void;
  onDelta?: (delta: string) => void;
  onTool?: (toolName: string, state: string) => void;
}

interface TurnResult {
  reply: string;
  conversationId: string | null;
  latencyMs: number;
}

interface ActiveTurn {
  startedAt: number;
  accumulated: string;
  callbacks: TurnCallbacks;
  resolve: (result: TurnResult) => void;
  reject: (err: Error) => void;
}

interface AgyStreamEvent {
  event?: string;
  conversation_id?: string;
  step_update?: {
    conversation_id?: string;
    step_type?: string;
    state?: string;
    tool_name?: string;
    text_delta?: string;
  };
  result?: {
    conversation_id?: string;
    status?: string;
    response?: string;
    error?: string;
  };
}

class PersistentAgySession {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private conversationId: string | null = null;
  private model: string = '';
  private injectedPromptKey: string | null = null;
  private stdoutBuffer = '';
  private stderrTail = '';
  private activeTurn: ActiveTurn | null = null;
  private proactiveAccumulated = '';
  private activeTool: string | null = null;
  private initPromise: Promise<string | null> | null = null;
  private initResolve: ((id: string | null) => void) | null = null;
  private initReject: ((err: Error) => void) | null = null;

  isAlive(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
  }

  getConversationId(): string | null {
    return this.conversationId;
  }

  getMonitorStatus(): {
    alive: boolean;
    busy: boolean;
    conversationId: string | null;
    activeTool: string | null;
    activeSince: number | null;
  } {
    return {
      alive: this.isAlive(),
      busy: Boolean(this.activeTurn),
      conversationId: this.conversationId,
      activeTool: this.activeTool,
      activeSince: this.activeTurn ? this.activeTurn.startedAt : null
    };
  }

  async ensureStarted(opts?: { conversationId?: string; model?: string }): Promise<string | null> {
    const requestedModel = (opts?.model || '').trim();
    const requestedConv = (opts?.conversationId || '').trim();

    const needsRestart =
      !this.isAlive() ||
      requestedModel !== this.model ||
      (requestedConv !== '' && this.conversationId !== null && requestedConv !== this.conversationId);

    if (!needsRestart) {
      if (this.initPromise) {
        return this.initPromise;
      }
      return this.conversationId;
    }

    await this.dispose();
    return this.spawnSession(requestedConv || undefined, requestedModel || undefined);
  }

  private spawnSession(resumeConversationId?: string, model?: string): Promise<string | null> {
    const args: string[] = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json'
    ];
    if (resumeConversationId) {
      args.push('--conversation', resumeConversationId);
    }
    if (model) {
      args.push('--model', model);
    }
    if (AGY_MODE) {
      args.push('--mode', AGY_MODE);
    }
    if (AGY_SANDBOX) {
      args.push('--sandbox');
    }
    if (AGY_SKIP_PERMISSIONS) {
      args.push('--dangerously-skip-permissions');
    }

    this.model = model || '';
    this.conversationId = resumeConversationId || null;
    this.injectedPromptKey = null;
    this.stdoutBuffer = '';
    this.stderrTail = '';

    ensureCoordinatorGuardHook();

    const child = spawn(AGY_BIN, args, {
      cwd: AGY_WORKSPACE,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        AGY_ROLE: 'coordinator',
        AGY_COORDINATOR_STRICT: AGY_COORDINATOR_STRICT ? 'true' : 'false',
        AGY_SUBAGENT_SCRIPT: SUBAGENT_SCRIPT_PATH,
        AGY_BRIDGE_URL: AGY_BRIDGE_SELF_URL,
        AGENT_BASE_URL: AGENT_BASE_URL || 'http://127.0.0.1:3000',
        MUSE_ZELLO_URL: AGENT_BASE_URL || 'http://127.0.0.1:3000',
        MUSE_ZELLO_BRIDGE_SECRET: BRIDGE_SECRET
      }
    });
    this.proc = child;

    this.initPromise = new Promise<string | null>((resolve, reject) => {
      this.initResolve = resolve;
      this.initReject = reject;
    });

    const initTimer = setTimeout(() => {
      if (this.initReject) {
        const reject = this.initReject;
        this.initResolve = null;
        this.initReject = null;
        reject(new Error('Timed out waiting for agy stream-json init event.'));
        void this.dispose();
      }
    }, 30_000);

    child.stdout.on('data', (chunk: Buffer) => {
      this.stdoutBuffer += chunk.toString('utf8');
      let nl = this.stdoutBuffer.indexOf('\n');
      while (nl >= 0) {
        const line = this.stdoutBuffer.slice(0, nl).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
        if (line) {
          this.handleStdoutLine(line, initTimer);
        }
        nl = this.stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      this.stderrTail = (this.stderrTail + text).slice(-1500);
      const trimmed = text.trim();
      if (trimmed) {
        console.error(`[agy-bridge:agy] ${trimmed}`);
      }
    });

    child.on('error', (err) => {
      clearTimeout(initTimer);
      this.failPending(new Error(`Failed to spawn ${AGY_BIN}: ${err.message}`));
      this.proc = null;
    });

    child.on('close', (code, signal) => {
      clearTimeout(initTimer);
      const detail = this.stderrTail.trim().slice(-300);
      const reason = `agy stream process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})${detail ? `: ${detail}` : ''}`;
      if (this.proc === child) {
        this.proc = null;
      }
      this.failPending(new Error(reason));
    });

    return this.initPromise;
  }

  private failPending(err: Error): void {
    if (this.initReject) {
      const reject = this.initReject;
      this.initResolve = null;
      this.initReject = null;
      reject(err);
    }
    if (this.activeTurn) {
      const turn = this.activeTurn;
      this.activeTurn = null;
      this.activeTool = null;
      turn.reject(err);
    }
  }

  private handleStdoutLine(line: string, initTimer: ReturnType<typeof setTimeout>): void {
    let parsed: AgyStreamEvent;
    try {
      parsed = JSON.parse(line) as AgyStreamEvent;
    } catch {
      return;
    }

    if (parsed.event === 'init') {
      clearTimeout(initTimer);
      const convId =
        typeof parsed.conversation_id === 'string' && parsed.conversation_id.trim()
          ? parsed.conversation_id.trim()
          : this.conversationId;
      this.conversationId = convId;
      console.log(`[agy-bridge] Warm session ready (conversation=${convId || 'unknown'})`);
      if (this.initResolve) {
        const resolve = this.initResolve;
        this.initResolve = null;
        this.initReject = null;
        resolve(convId);
      }
      return;
    }

    if (parsed.event === 'step_update' && parsed.step_update) {
      const step = parsed.step_update;
      if (typeof step.conversation_id === 'string' && step.conversation_id.trim()) {
        this.conversationId = step.conversation_id.trim();
      }
      if (!this.activeTurn) {
        if (step.step_type === 'agent_response' && typeof step.text_delta === 'string' && step.text_delta) {
          this.proactiveAccumulated += step.text_delta;
        }
        return;
      }

      if (step.step_type === 'agent_response' && typeof step.text_delta === 'string' && step.text_delta) {
        this.activeTurn.accumulated += step.text_delta;
        this.activeTurn.callbacks.onDelta?.(step.text_delta);
      } else if (step.step_type === 'tool' && step.tool_name) {
        const upperState = (step.state || '').toUpperCase();
        const isToolFinished =
          upperState === 'DONE' ||
          upperState === 'COMPLETED' ||
          upperState === 'ERROR' ||
          upperState === 'FAILED';
        this.activeTool = isToolFinished ? null : step.tool_name;
        const lowerTool = step.tool_name.toLowerCase();
        const isSubagentTool =
          lowerTool.includes('subagent') || lowerTool === 'send_message' || lowerTool === 'manage_task';
        recordMonitorEvent({
          source: isSubagentTool ? 'subagent' : 'coordinator',
          level: 'tool',
          toolName: step.tool_name,
          message: `Tool ${step.tool_name} (${step.state || 'ACTIVE'})`
        });
        this.activeTurn.callbacks.onTool?.(step.tool_name, step.state || 'ACTIVE');
      }
      return;
    }

    if (parsed.event === 'result' && parsed.result) {
      const res = parsed.result;
      if (typeof res.conversation_id === 'string' && res.conversation_id.trim()) {
        this.conversationId = res.conversation_id.trim();
      }
      const turn = this.activeTurn;
      this.activeTurn = null;
      this.activeTool = null;
      if (!turn) {
        const proactiveReply = (res.response || this.proactiveAccumulated || '').trim();
        this.proactiveAccumulated = '';
        const status = (res.status || '').toUpperCase();
        const isFailure = Boolean(status && status !== 'SUCCESS');
        if (proactiveReply || isFailure) {
          const now = Date.now();
          console.log(
            `[agy-bridge] Proactive background/subagent update received (${isFailure ? 'failed' : 'completed'}); forwarding to Zello callback.`
          );
          const proactiveJob: BackgroundJob = {
            jobId: `proactive-${now.toString(36)}`,
            task: 'Subagent / background task update',
            sender: 'subagent',
            source: 'proactive',
            isolated: false,
            sandboxDir: AGY_WORKSPACE,
            status: isFailure ? 'failed' : 'completed',
            reply: proactiveReply || undefined,
            error: isFailure ? res.error || `agy returned status ${status}` : undefined,
            logs: [
              {
                ts: now,
                level: isFailure ? 'error' : 'info',
                message: isFailure
                  ? res.error || `Proactive task failed (${status})`
                  : proactiveReply.slice(0, 320)
              }
            ],
            startedAt: now,
            finishedAt: now,
            latencyMs: 0
          };
          backgroundJobs.set(proactiveJob.jobId, proactiveJob);
          pruneJobs();
          recordMonitorEvent({
            source: 'subagent',
            level: isFailure ? 'error' : 'ok',
            jobId: proactiveJob.jobId,
            message: isFailure
              ? `Subagent reported error: ${(proactiveJob.error || 'unknown').slice(0, 220)}`
              : `Subagent reported update: ${proactiveReply.slice(0, 220)}`
          });
          void notifyJobComplete(proactiveJob);
        }
        return;
      }
      this.proactiveAccumulated = '';

      const status = (res.status || '').toUpperCase();
      if (status && status !== 'SUCCESS') {
        turn.reject(new Error(res.error || `agy returned status ${status}`));
        return;
      }

      const reply = (res.response || turn.accumulated || '').trim();
      if (!reply) {
        turn.reject(new Error('agy returned an empty response.'));
        return;
      }

      turn.resolve({
        reply,
        conversationId: this.conversationId,
        latencyMs: Date.now() - turn.startedAt
      });
    }
  }

  async sendTurn(
    params: {
      text: string;
      sender: string;
      conversationId?: string;
      model?: string;
      voiceSystemPrompt?: string;
    },
    callbacks: TurnCallbacks = {}
  ): Promise<TurnResult> {
    const startedAt = Date.now();
    const convId = await this.ensureStarted({
      conversationId: params.conversationId,
      model: params.model
    });
    if (convId) {
      callbacks.onInit?.(convId);
    }

    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('agy stream session stdin is not writable.');
    }

    const voicePrompt = (params.voiceSystemPrompt || '').trim();
    if (voicePrompt) {
      lastCoordinatorVoicePrompt = voicePrompt;
    }
    const effectiveModel = (params.model || this.model || '').trim();
    if (effectiveModel) {
      lastCoordinatorModel = effectiveModel;
    }
    const promptKey = voicePrompt || '__default__';
    const promptSections: string[] = [];

    // Inject system instructions + vault broker rule once per warm session (or if prompt changes)
    if (this.injectedPromptKey !== promptKey) {
      if (voicePrompt) {
        promptSections.push(`[Voice Bridge Instructions]\n${voicePrompt}`);
      }
      promptSections.push(
        [
          '[Strict Radio Coordinator Rule]',
          'Your ONLY role is a pure Coordinator who talks with the user and dispatches EVERY task to non-blocking background subagents. You MUST NEVER execute any task yourself, no matter how small or quick.',
          '- Answer directly (without any tool calls) ONLY for casual conversation, general knowledge questions, brainstorming, or explaining results already present in `[Completed Subagent Reports Since Last Turn]`.',
          '- For ANY actionable task whatsoever — including reading/editing/writing files, listing directories, git/docker/server checks, SSH, HTTP requests, web searches, inspecting attachments, sending files, running builds/tests, or vault lookups: NEVER do it yourself, NEVER call `read_file`/`edit_file`/`write_file`/`search_web`/`invoke_subagent`/`swarm`/`run_workflow`/MCP tools, and NEVER run arbitrary shell commands. The Coordinator Guard hard-blocks all non-subagent tools.',
          '- Instead, IMMEDIATELY dispatch a non-blocking background subagent using `run_command` with:',
          `  \`bun run ${SUBAGENT_SCRIPT_PATH} dispatch --stdin <<'EOF'\` followed by a complete, self-contained task brief and \`EOF\`.`,
          '- Include all necessary context, target paths, attachment Host Paths, rules, and vault instructions in that brief because the background subagent starts in a fresh session.',
          '- As soon as `agy-subagent.ts dispatch` returns a `jobId`, immediately give the user 1 to 2 short natural spoken sentences confirming the task has been handed to a subagent and end your turn right away so the channel stays instantly free.',
          `- To inspect or stop running subagents when the user asks, run \`bun run ${SUBAGENT_SCRIPT_PATH} list\`, \`bun run ${SUBAGENT_SCRIPT_PATH} status <jobId>\`, or \`bun run ${SUBAGENT_SCRIPT_PATH} cancel <jobId>\`.`,
          '- When a background subagent finishes or fails, the bridge announces the summary automatically and attaches the report to your next turn context.'
        ].join('\n')
      );
      promptSections.push(
        `[Vault & Scheduler Rules (Delegate Only)]\nNever ask for, print, or execute credential or schedule commands yourself. Whenever a task needs SSH/API credentials, tell the subagent to use \`bun run ${VAULT_SCRIPT_PATH} list\` and \`ssh|http|exec <alias>\`. Whenever the user asks to create, list, snooze, or delete a reminder or recurring cronjob, dispatch a subagent instructing it to use \`bun run ${SCHEDULE_SCRIPT_PATH} add --smart "<phrase>"\` (or \`list\` / \`snooze\` / \`delete\`).`
      );
      this.injectedPromptKey = promptKey;
    }

    if (pendingCoordinatorReports.length > 0) {
      const updates = pendingCoordinatorReports.splice(0, pendingCoordinatorReports.length);
      promptSections.push(
        `[Completed Subagent Reports Since Last Turn]\n${updates.join('\n')}`
      );
    }

    promptSections.push(`[Zello Speaker: ${params.sender || 'operator'}]\n${params.text.trim()}`);
    const payload = JSON.stringify({
      event: 'user',
      message: {
        content: promptSections.join('\n\n')
      }
    });

    return new Promise<TurnResult>((resolve, reject) => {
      this.activeTurn = {
        startedAt,
        accumulated: '',
        callbacks,
        resolve,
        reject
      };
      this.proc!.stdin.write(`${payload}\n`, (err) => {
        if (err && this.activeTurn) {
          const turn = this.activeTurn;
          this.activeTurn = null;
          turn.reject(new Error(`Failed to write prompt to agy stdin: ${err.message}`));
          void this.dispose();
        }
      });
    });
  }

  async dispose(): Promise<void> {
    const child = this.proc;
    this.proc = null;
    this.initPromise = null;
    this.initResolve = null;
    this.initReject = null;
    this.injectedPromptKey = null;

    if (!child) return;

    try {
      child.stdin.end();
    } catch {
      // Ignore already-closed stdin
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore
        }
        setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
          done();
        }, 1000);
      }, 1500);

      child.once('close', () => {
        clearTimeout(killTimer);
        done();
      });
    });
  }

  async reset(): Promise<string | null> {
    await this.dispose();
    this.conversationId = null;
    if (AGY_PREWARM) {
      return this.ensureStarted();
    }
    return null;
  }
}

const session = new PersistentAgySession();
interface AgentMonitorEvent {
  id: string;
  ts: number;
  source: 'coordinator' | 'subagent' | 'background_job';
  level: 'info' | 'tool' | 'ok' | 'error';
  jobId?: string;
  toolName?: string;
  message: string;
}

const MAX_MONITOR_EVENTS = 120;
const agentMonitorEvents: AgentMonitorEvent[] = [];
let monitorEventSeq = 0;

function recordMonitorEvent(input: Omit<AgentMonitorEvent, 'id' | 'ts'>): void {
  monitorEventSeq += 1;
  agentMonitorEvents.unshift({
    id: `evt-${Date.now().toString(36)}-${monitorEventSeq}`,
    ts: Date.now(),
    ...input
  });
  if (agentMonitorEvents.length > MAX_MONITOR_EVENTS) {
    agentMonitorEvents.length = MAX_MONITOR_EVENTS;
  }
}

let activeQueue: Promise<void> = Promise.resolve();
let latestChatRequestSeq = 0;
let lastCoordinatorVoicePrompt = '';
let lastCoordinatorModel = '';
const pendingCoordinatorReports: string[] = [];

function queueCoordinatorJobReport(job: BackgroundJob): void {
  const detail =
    job.status === 'completed'
      ? (job.reply || 'Completed.').slice(0, 320)
      : job.status === 'cancelled'
        ? 'Cancelled by operator.'
        : (job.error || 'Unknown error.').slice(0, 260);
  pendingCoordinatorReports.push(
    `- [${job.jobId}] (${job.status}, ${Math.round((job.latencyMs || 0) / 1000)}s) Task: ${job.task.slice(0, 140)} | Result: ${detail}`
  );
  if (pendingCoordinatorReports.length > 6) {
    pendingCoordinatorReports.splice(0, pendingCoordinatorReports.length - 6);
  }
}

function extractLateReplyAfterInterim(
  fullReply: string,
  pendingAfterLastTool: string,
  spokenInterims: string[]
): string {
  const trimmedFull = fullReply.trim();
  if (spokenInterims.length === 0) return trimmedFull;
  const trimmedPending = pendingAfterLastTool.trim();
  if (trimmedPending) return trimmedPending;
  let remaining = trimmedFull;
  for (const interim of spokenInterims) {
    const clean = interim.trim();
    if (clean && remaining.startsWith(clean)) {
      remaining = remaining.slice(clean.length).trimStart();
    }
  }
  return remaining.trim();
}

interface BackgroundJob {
  jobId: string;
  task: string;
  sender?: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  sandboxDir?: string;
  isolated?: boolean;
  source?: 'background_job' | 'subagent' | 'proactive';
  lastTool?: string;
  logs?: Array<{ ts: number; level: 'info' | 'tool' | 'error'; message: string }>;
  reply?: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  latencyMs?: number;
}

const backgroundJobs = new Map<string, BackgroundJob>();

function appendJobLog(
  job: BackgroundJob,
  level: 'info' | 'tool' | 'error',
  message: string
): void {
  const clean = message.trim();
  if (!clean) return;
  if (!job.logs) job.logs = [];
  job.logs.push({ ts: Date.now(), level, message: clean.slice(0, 400) });
  if (job.logs.length > 40) {
    job.logs.splice(0, job.logs.length - 40);
  }
}
const runningJobProcs = new Map<string, { child: ChildProcess; timer: NodeJS.Timeout }>();

function cleanupSandboxDir(dir?: string): void {
  if (!dir) return;
  try {
    if (dir.startsWith(AGY_SANDBOX_ROOT)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}

function pruneJobs(): void {
  if (backgroundJobs.size <= 20) return;
  const oldest = Array.from(backgroundJobs.values())
    .filter((j) => j.status !== 'running')
    .sort((a, b) => a.startedAt - b.startedAt)
    .slice(0, Math.max(0, backgroundJobs.size - 20));
  for (const job of oldest) {
    if (job.isolated) {
      cleanupSandboxDir(job.sandboxDir);
    }
    backgroundJobs.delete(job.jobId);
  }
}

function cancelBackgroundJob(jobId: string): BackgroundJob | null {
  const job = backgroundJobs.get(jobId);
  if (!job) return null;
  const active = runningJobProcs.get(jobId);
  if (active) {
    clearTimeout(active.timer);
    runningJobProcs.delete(jobId);
    try {
      active.child.kill('SIGTERM');
    } catch {
      // Ignore
    }
    setTimeout(() => {
      try {
        active.child.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }, 1500);
  }
  if (job.status === 'running') {
    job.status = 'cancelled';
    job.finishedAt = Date.now();
    job.latencyMs = job.finishedAt - job.startedAt;
    job.error = 'Cancelled by operator.';
    appendJobLog(job, 'error', 'Cancelled by operator.');
    recordMonitorEvent({
      source: job.source === 'subagent' ? 'subagent' : 'background_job',
      level: 'info',
      jobId,
      message: `Job ${jobId} cancelled by operator.`
    });
    queueCoordinatorJobReport(job);
  }
  if (job.isolated) {
    cleanupSandboxDir(job.sandboxDir);
  }
  return job;
}

async function notifyJobComplete(job: BackgroundJob): Promise<void> {
  if (!AGENT_BASE_URL) return;
  const payload = {
    jobId: String(job.jobId || 'unknown').slice(0, 80),
    task: (job.task || '').slice(0, 3500),
    status: job.status,
    ...(typeof job.reply === 'string' && job.reply.length > 0
      ? { reply: job.reply.slice(0, 15_000) }
      : {}),
    ...(typeof job.error === 'string' && job.error.length > 0
      ? { error: job.error.slice(0, 1800) }
      : {}),
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    latencyMs: job.latencyMs
  };

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(`${AGENT_BASE_URL}/api/bridge/antigravity/job-complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BRIDGE_SECRET}`
        },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        return;
      }
      const errBody = (await res.text().catch(() => '')).trim().slice(0, 240);
      const errSummary = `HTTP ${res.status}${errBody ? `: ${errBody}` : ''}`;
      if (res.status >= 500 && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }
      console.error(
        `[agy-bridge] Job-complete callback rejected for ${job.jobId} (${errSummary})`
      );
      recordMonitorEvent({
        source: job.source === 'subagent' ? 'subagent' : 'background_job',
        level: 'error',
        jobId: job.jobId,
        message: `Failed to announce ${job.jobId} to Zello (${errSummary})`
      });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }
      console.error(
        `[agy-bridge] Failed to deliver job-complete callback for ${job.jobId}: ${msg}`
      );
      recordMonitorEvent({
        source: job.source === 'subagent' ? 'subagent' : 'background_job',
        level: 'error',
        jobId: job.jobId,
        message: `Failed to deliver ${job.jobId} callback: ${msg.slice(0, 180)}`
      });
    }
  }
}

function startBackgroundJob(params: {
  task: string;
  sender?: string;
  model?: string;
  voiceSystemPrompt?: string;
  isolated?: boolean;
  source?: 'background_job' | 'subagent';
}): BackgroundJob {
  const runningCount = runningJobProcs.size;
  if (runningCount >= AGY_MAX_BG_JOBS) {
    throw Object.assign(
      new Error(
        `Background sandbox is busy (${runningCount}/${AGY_MAX_BG_JOBS} jobs running). Wait for one to finish or cancel an active job.`
      ),
      { statusCode: 429 }
    );
  }

  const startedAt = Date.now();
  const jobId = `job_${crypto.randomBytes(4).toString('hex')}`;
  const isolated = params.isolated === true;
  const jobSource: 'background_job' | 'subagent' =
    params.source === 'subagent' ? 'subagent' : 'background_job';
  let workdir = AGY_WORKSPACE;
  if (isolated) {
    fs.mkdirSync(AGY_SANDBOX_ROOT, { recursive: true });
    workdir = path.join(AGY_SANDBOX_ROOT, jobId);
    fs.mkdirSync(workdir, { recursive: true });
  }

  const job: BackgroundJob = {
    jobId,
    sender: params.sender || 'operator',
    source: jobSource,
    logs: [
      {
        ts: startedAt,
        level: 'info',
        message: `Started ${jobSource === 'subagent' ? 'subagent' : 'background job'} (${isolated ? 'isolated sandbox' : 'workspace'})`
      }
    ],
    task: params.task.trim(),
    status: 'running',
    isolated,
    sandboxDir: isolated ? workdir : undefined,
    startedAt
  };
  backgroundJobs.set(jobId, job);
  pruneJobs();
  recordMonitorEvent({
    source: jobSource,
    level: 'info',
    jobId,
    message: `Started ${jobSource === 'subagent' ? 'subagent' : 'job'} ${jobId}: ${job.task.slice(0, 160)}`
  });

  const effectiveModel = (params.model || lastCoordinatorModel || '').trim();
  const effectiveVoicePrompt = (params.voiceSystemPrompt || lastCoordinatorVoicePrompt || '').trim();

  const args: string[] = ['--output-format', 'stream-json'];
  if (effectiveModel) {
    args.push('--model', effectiveModel);
  }
  if (AGY_MODE) {
    args.push('--mode', AGY_MODE);
  }
  if (AGY_SANDBOX || isolated) {
    args.push('--sandbox');
  }
  if (AGY_SKIP_PERMISSIONS) {
    args.push('--dangerously-skip-permissions');
  }

  const promptSections: string[] = [];
  if (effectiveVoicePrompt) {
    promptSections.push(`[Voice Bridge Instructions]\n${effectiveVoicePrompt}`);
  }
  promptSections.push(
    `[Vault, Scheduler & File Delivery Rules]\nNever ask for or print raw passwords. For credentials, use \`bun run ${VAULT_SCRIPT_PATH} list\` and \`ssh|http|exec <alias> ...\`. For reminders or recurring cronjobs, use \`bun run ${SCHEDULE_SCRIPT_PATH} add --smart "<phrase>"\`, \`list\`, \`snooze <id> [min]\`, or \`delete <id>\`. To send a local file back to the user on WhatsApp, run \`bun run ${WHATSAPP_SCRIPT_PATH} send-file "<path>" --caption "<optional caption>"\`.`
  );
  promptSections.push(
    `[Background ${jobSource === 'subagent' ? 'Subagent' : 'Sandbox'} Task from ${params.sender || 'operator'}]\n${params.task.trim()}\n\nExecute this task thoroughly on your own. Finish with a clear, natural, spoken-friendly 2-3 sentence summary (plain TTS text, no markdown or bullet lists) so it sounds great when announced automatically over Zello radio.`
  );
  args.push('-p', promptSections.join('\n\n'));

  const child = spawn(AGY_BIN, args, {
    cwd: workdir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      AGY_ROLE: 'subagent',
      AGY_BRIDGE_URL: AGY_BRIDGE_SELF_URL,
      AGENT_BASE_URL: AGENT_BASE_URL || 'http://127.0.0.1:3000',
      MUSE_ZELLO_URL: AGENT_BASE_URL || 'http://127.0.0.1:3000',
      MUSE_ZELLO_BRIDGE_SECRET: BRIDGE_SECRET
    }
  });

  const timeoutTimer = setTimeout(() => {
    if (job.status !== 'running') return;
    runningJobProcs.delete(jobId);
    job.status = 'failed';
    job.finishedAt = Date.now();
    job.latencyMs = job.finishedAt - job.startedAt;
    job.error = `Background job timed out after ${Math.round(AGY_JOB_TIMEOUT_MS / 1000)}s.`;
    appendJobLog(job, 'error', job.error);
    recordMonitorEvent({
      source: jobSource,
      level: 'error',
      jobId,
      message: `Job ${jobId} timed out after ${Math.round(AGY_JOB_TIMEOUT_MS / 1000)}s.`
    });
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore
    }
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }, 3000);
    if (isolated) cleanupSandboxDir(workdir);
    queueCoordinatorJobReport(job);
    void notifyJobComplete(job);
  }, AGY_JOB_TIMEOUT_MS);

  runningJobProcs.set(jobId, { child, timer: timeoutTimer });

  let stdoutBuf = '';
  let accumulated = '';
  let finalReply = '';
  let stderrTail = '';

  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    let nl = stdoutBuf.indexOf('\n');
    while (nl >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (line) {
        try {
          const evt = JSON.parse(line) as AgyStreamEvent;
          if (evt.event === 'step_update' && evt.step_update) {
            if (evt.step_update.step_type === 'tool' && evt.step_update.tool_name) {
              const upperState = (evt.step_update.state || '').toUpperCase();
              const isToolDone =
                upperState === 'DONE' ||
                upperState === 'COMPLETED' ||
                upperState === 'ERROR' ||
                upperState === 'FAILED';
              job.lastTool = isToolDone ? undefined : evt.step_update.tool_name;
              appendJobLog(
                job,
                'tool',
                `Running tool: ${evt.step_update.tool_name} (${evt.step_update.state || 'ACTIVE'})`
              );
              recordMonitorEvent({
                source: jobSource,
                level: 'tool',
                jobId,
                toolName: evt.step_update.tool_name,
                message: `Job ${jobId} ${isToolDone ? 'finished' : 'running'} ${evt.step_update.tool_name}`
              });
            } else if (
              evt.step_update.step_type === 'agent_response' &&
              typeof evt.step_update.text_delta === 'string'
            ) {
              accumulated += evt.step_update.text_delta;
            }
          } else if (evt.event === 'result' && evt.result?.response) {
            finalReply = evt.result.response;
          }
        } catch {
          // Ignore non-JSON line
        }
      }
      nl = stdoutBuf.indexOf('\n');
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1000);
  });

  child.on('error', (err) => {
    const active = runningJobProcs.get(jobId);
    if (active) {
      clearTimeout(active.timer);
      runningJobProcs.delete(jobId);
    }
    if (job.status !== 'running') return;
    job.status = 'failed';
    job.error = err.message;
    job.finishedAt = Date.now();
    job.latencyMs = job.finishedAt - job.startedAt;
    appendJobLog(job, 'error', job.error);
    recordMonitorEvent({
      source: jobSource,
      level: 'error',
      jobId,
      message: `Job ${jobId} failed: ${job.error.slice(0, 180)}`
    });
    if (isolated) cleanupSandboxDir(workdir);
    queueCoordinatorJobReport(job);
    void notifyJobComplete(job);
  });

  child.on('close', (code) => {
    const active = runningJobProcs.get(jobId);
    if (active) {
      clearTimeout(active.timer);
      runningJobProcs.delete(jobId);
    }
    if (job.status !== 'running') return;
    job.finishedAt = Date.now();
    job.latencyMs = job.finishedAt - job.startedAt;
    job.lastTool = undefined;
    const reply = (finalReply || accumulated).trim();
    if (code === 0 && reply) {
      job.status = 'completed';
      job.reply = reply;
      appendJobLog(job, 'info', `Completed in ${job.latencyMs}ms.`);
      recordMonitorEvent({
        source: jobSource,
        level: 'ok',
        jobId,
        message: `Job ${jobId} completed: ${reply.slice(0, 180)}`
      });
    } else {
      job.status = 'failed';
      job.error = stderrTail.trim().slice(-300) || `agy exited with code ${code ?? 'unknown'}`;
      appendJobLog(job, 'error', job.error);
      recordMonitorEvent({
        source: jobSource,
        level: 'error',
        jobId,
        message: `Job ${jobId} failed: ${job.error.slice(0, 180)}`
      });
    }
    if (isolated) cleanupSandboxDir(workdir);
    queueCoordinatorJobReport(job);
    void notifyJobComplete(job);
  });

  return job;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(Object.assign(new Error('Request payload too large.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(raw) as T);
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body.'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

interface IncomingBridgeAttachment {
  fileName: string;
  mimeType: string;
  kind?: string;
  sizeBytes?: number;
  base64: string;
}

interface OutboundBridgeFile {
  fileName: string;
  mimeType: string;
  base64: string;
  caption?: string;
}

interface ChatRequestBody {
  text?: string;
  sender?: string;
  conversationId?: string;
  model?: string;
  voiceSystemPrompt?: string;
  attachments?: IncomingBridgeAttachment[];
}

function sanitizeInboxFileName(raw: string): string {
  const base = path.basename(raw || 'file.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'file.bin';
}

function guessMimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.csv': 'text/csv',
    '.json': 'application/json',
    '.zip': 'application/zip',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm'
  };
  return map[ext] || 'application/octet-stream';
}

function pruneInboxDir(): void {
  try {
    if (!fs.existsSync(AGY_WA_INBOX_DIR)) return;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const entries = fs
      .readdirSync(AGY_WA_INBOX_DIR)
      .map((name) => {
        const full = path.join(AGY_WA_INBOX_DIR, name);
        const stat = fs.statSync(full);
        return { full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    entries.forEach((entry, idx) => {
      if (idx >= 50 || entry.mtimeMs < cutoff) {
        fs.rmSync(entry.full, { force: true });
      }
    });
  } catch {
    // Non-fatal inbox pruning error
  }
}

function persistIncomingAttachments(attachments: IncomingBridgeAttachment[] | undefined): string {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  fs.mkdirSync(AGY_WA_INBOX_DIR, { recursive: true });
  pruneInboxDir();

  const lines: string[] = ['[WhatsApp Attachment Received]'];
  for (const att of attachments.slice(0, 4)) {
    if (!att || typeof att.base64 !== 'string' || !att.base64) continue;
    const buf = Buffer.from(att.base64, 'base64');
    if (buf.length === 0 || buf.length > MAX_BRIDGE_FILE_BYTES) continue;
    const safeName = sanitizeInboxFileName(att.fileName);
    const uniqueName = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-${safeName}`;
    const hostPath = path.join(AGY_WA_INBOX_DIR, uniqueName);
    fs.writeFileSync(hostPath, buf);
    const kb = Math.max(1, Math.round(buf.length / 1024));
    lines.push(`- File: ${safeName} (${att.mimeType || 'application/octet-stream'}, ${kb} KB)`);
    lines.push(`- Host Path: ${hostPath}`);
  }

  if (lines.length === 1) return '';
  lines.push(
    'Do NOT inspect this file yourself as Coordinator. Include the Host Path above inside your background subagent dispatch brief so the subagent reads and processes it (supports text, code, PDF, images, audio, and video).'
  );
  return lines.join('\n');
}

const SEND_WA_FILE_DIRECTIVE_RE = /\[\[SEND_WA_FILE:\s*([^\]|]+?)(?:\s*\|\s*([^\]]+))?\s*\]\]/gi;

function extractOutboundWhatsAppFiles(rawReply: string): {
  cleanReply: string;
  outboundFiles: OutboundBridgeFile[];
} {
  const outboundFiles: OutboundBridgeFile[] = [];
  const cleanReply = rawReply
    .replace(SEND_WA_FILE_DIRECTIVE_RE, (_match, rawPath: string, rawCaption?: string) => {
      const candidate = rawPath.trim().replace(/^["']|["']$/g, '');
      if (!candidate) return '';
      const resolved = path.isAbsolute(candidate)
        ? path.resolve(candidate)
        : path.resolve(AGY_WORKSPACE, candidate);
      try {
        const stat = fs.statSync(resolved);
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BRIDGE_FILE_BYTES) {
          return '';
        }
        const data = fs.readFileSync(resolved);
        outboundFiles.push({
          fileName: path.basename(resolved),
          mimeType: guessMimeTypeFromPath(resolved),
          base64: data.toString('base64'),
          ...(rawCaption?.trim() ? { caption: rawCaption.trim() } : {})
        });
      } catch {
        // Skip missing or unreadable file paths cleanly
      }
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { cleanReply, outboundFiles };
}

interface McpConfigFileEntry {
  disabled?: boolean;
  type?: string;
  serverUrl?: string;
  url?: string;
  headers?: Record<string, unknown>;
  command?: string;
  args?: unknown;
  env?: Record<string, unknown>;
}

interface McpServerSummary {
  name: string;
  type: 'http' | 'stdio';
  enabled: boolean;
  serverUrl?: string;
  command?: string;
  args?: string[];
  headerKeys: string[];
  envKeys: string[];
}

type SkillScope = 'global' | 'workspace';

interface SkillSummary {
  name: string;
  description: string;
  instructions: string;
  scope: SkillScope;
  isSymlink: boolean;
  filePath: string;
  updatedAt: number;
}

function getSkillsDirForScope(scope: SkillScope): string {
  return scope === 'workspace' ? AGY_WORKSPACE_SKILLS_DIR : AGY_GLOBAL_SKILLS_DIR;
}

function parseSkillMarkdown(raw: string, fallbackName: string): {
  name: string;
  description: string;
  instructions: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    return {
      name: fallbackName,
      description: '',
      instructions: normalized.trim()
    };
  }

  const frontmatter = match[1];
  const body = match[2].trim();
  let name = fallbackName;
  let description = '';

  const lines = frontmatter.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nameMatch = /^name:\s*(.+)$/.exec(line);
    if (nameMatch) {
      name = nameMatch[1].trim().replace(/^["']|["']$/g, '') || fallbackName;
      continue;
    }

    const descMatch = /^description:\s*(.*)$/.exec(line);
    if (descMatch) {
      const val = descMatch[1].trim();
      if (val === '>' || val === '>-' || val === '|' || val === '|-') {
        const blockLines: string[] = [];
        while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
          blockLines.push(lines[++i].trim());
        }
        description = blockLines.join(' ').trim();
      } else {
        description = val.replace(/^["']|["']$/g, '').trim();
      }
    }
  }

  return { name, description, instructions: body };
}

function serializeSkillMarkdown(name: string, description: string, instructions: string): string {
  const cleanDesc = description.replace(/\r?\n+/g, ' ').trim();
  const escapedDesc = JSON.stringify(cleanDesc);
  const cleanBody = instructions.replace(/\r\n/g, '\n').trim();
  return `---\nname: ${name}\ndescription: ${escapedDesc}\n---\n\n${cleanBody}\n`;
}

function scanSkillsInDir(dirPath: string, scope: SkillScope): SkillSummary[] {
  if (!fs.existsSync(dirPath)) return [];
  const results: SkillSummary[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const entryPath = path.join(dirPath, entry.name);
    const isSymlink = entry.isSymbolicLink();
    let isDir = entry.isDirectory();
    if (isSymlink) {
      try {
        isDir = fs.statSync(entryPath).isDirectory();
      } catch {
        continue;
      }
    }
    if (!isDir) continue;

    const skillFile = path.join(entryPath, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    try {
      const raw = fs.readFileSync(skillFile, 'utf8');
      const stat = fs.statSync(skillFile);
      const parsed = parseSkillMarkdown(raw, entry.name);
      results.push({
        name: entry.name,
        description: parsed.description,
        instructions: parsed.instructions,
        scope,
        isSymlink,
        filePath: skillFile,
        updatedAt: Math.round(stat.mtimeMs)
      });
    } catch {
      // Skip unreadable skill file
    }
  }

  return results;
}

function listAllSkills(): {
  bridgeReachable: boolean;
  bridgeError: null;
  globalDir: string;
  workspaceDir: string;
  skills: SkillSummary[];
  updatedAt: number;
} {
  const skills = [
    ...scanSkillsInDir(AGY_WORKSPACE_SKILLS_DIR, 'workspace'),
    ...scanSkillsInDir(AGY_GLOBAL_SKILLS_DIR, 'global')
  ].sort((a, b) => a.name.localeCompare(b.name));

  return {
    bridgeReachable: true,
    bridgeError: null,
    globalDir: AGY_GLOBAL_SKILLS_DIR,
    workspaceDir: AGY_WORKSPACE_SKILLS_DIR,
    skills,
    updatedAt: Date.now()
  };
}

function saveSkillFile(input: {
  name: string;
  description: string;
  instructions: string;
  scope: SkillScope;
}): void {
  const cleanName = input.name.trim().toLowerCase();
  if (!SKILL_NAME_RE.test(cleanName)) {
    throw new Error(
      'Skill name must be 1 to 64 lowercase characters using letters, numbers, hyphens, or underscores.'
    );
  }
  const cleanDesc = input.description.trim();
  if (!cleanDesc) {
    throw new Error('Skill description is required so Gemini knows when to activate this skill.');
  }
  const cleanInstructions = input.instructions.trim();
  if (!cleanInstructions) {
    throw new Error('Skill instructions body is required.');
  }

  const baseDir = getSkillsDirForScope(input.scope);
  fs.mkdirSync(baseDir, { recursive: true });
  const skillDir = path.join(baseDir, cleanName);
  const rel = path.relative(baseDir, skillDir);
  if (rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
    throw new Error('Invalid skill directory path.');
  }
  if (fs.existsSync(skillDir) && fs.lstatSync(skillDir).isSymbolicLink()) {
    throw new Error(`Skill "${cleanName}" is managed by an external plugin symlink and cannot be overwritten here.`);
  }

  fs.mkdirSync(skillDir, { recursive: true });
  const content = serializeSkillMarkdown(cleanName, cleanDesc, cleanInstructions);
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), content, 'utf8');
}

type TerminalSessionMode = 'shell' | 'gemini_auth' | 'gemini_cli';

const ANSI_STRIP_RE =
  // eslint-disable-next-line no-control-regex
  /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;
const GOOGLE_AUTH_URL_RE =
  /https:\/\/(?:accounts\.google\.com|oauth2\.googleapis\.com|antigravity\.google\/[^\s"'<>)\]]*auth|goo\.gl)\/[^\s"'<>)\]]+/i;
const MAX_TERMINAL_OUTPUT_CHARS = 64_000;

function commandExists(bin: string): boolean {
  try {
    const res = spawnSync('which', [bin], { stdio: 'ignore' });
    return res.status === 0;
  } catch {
    return false;
  }
}

const AUTH_URL_CAPTURE_FILE = path.join(os.tmpdir(), 'agy-captured-auth-url.txt');
const AUTH_URL_CAPTURE_SCRIPT = path.join(os.tmpdir(), 'agy-url-capture.sh');

function ensureUrlCaptureBrowserScript(): string {
  try {
    fs.writeFileSync(
      AUTH_URL_CAPTURE_SCRIPT,
      `#!/bin/sh\nprintf '%s\\n' "$1" > "${AUTH_URL_CAPTURE_FILE}"\nprintf '\\n[auth-url] %s\\n' "$1"\n`,
      { mode: 0o755 }
    );
    fs.chmodSync(AUTH_URL_CAPTURE_SCRIPT, 0o755);
  } catch {
    // Best-effort helper script
  }
  return AUTH_URL_CAPTURE_SCRIPT;
}

interface ActiveTerminalProc {
  pid: number | null;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  isRunning(): boolean;
}

type TerminalStreamEvent =
  | { type: 'chunk'; data: string }
  | { type: 'meta' }
  | { type: 'reset' };

const MAX_RAW_TERMINAL_OUTPUT_CHARS = 128_000;

class SandboxTerminalManager {
  private active: ActiveTerminalProc | null = null;
  private mode: TerminalSessionMode | null = null;
  private commandLabel: string | null = null;
  private startedAt: number | null = null;
  private exitCode: number | null = null;
  private authUrl: string | null = null;
  private output = '';
  private rawOutput = '';
  private cols = 120;
  private rows = 36;
  private readonly subscribers = new Set<(event: TerminalStreamEvent) => void>();

  isRunning(): boolean {
    return Boolean(this.active && this.active.isRunning());
  }

  subscribe(listener: (event: TerminalStreamEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private emit(event: TerminalStreamEvent): void {
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // Ignore dead listener errors
      }
    }
  }

  getRawOutput(): string {
    return this.rawOutput;
  }

  private refreshCapturedAuthUrl(): boolean {
    const prev = this.authUrl;
    try {
      if (fs.existsSync(AUTH_URL_CAPTURE_FILE)) {
        const raw = fs.readFileSync(AUTH_URL_CAPTURE_FILE, 'utf8').trim();
        const m = GOOGLE_AUTH_URL_RE.exec(raw);
        if (m) {
          this.authUrl = m[0];
          return this.authUrl !== prev;
        }
      }
    } catch {
      // Ignore read errors
    }

    const tail = this.output.slice(-8192);
    const matches = tail.match(
      /https:\/\/(?:accounts\.google\.com|oauth2\.googleapis\.com|antigravity\.google\/[^\s"'<>)\]]*auth|goo\.gl)\/[^\s"'<>)\]]+/gi
    );
    if (matches && matches.length > 0) {
      this.authUrl = matches[matches.length - 1];
    }
    return this.authUrl !== prev;
  }

  getMetaStatus() {
    this.refreshCapturedAuthUrl();
    return {
      bridgeReachable: true,
      bridgeError: null,
      running: this.isRunning(),
      mode: this.mode,
      command: this.commandLabel,
      pid: this.active?.pid ?? null,
      startedAt: this.startedAt,
      exitCode: this.exitCode,
      authUrl: this.authUrl,
      geminiBinAvailable: commandExists('gemini'),
      agyBinAvailable: commandExists(AGY_BIN),
      updatedAt: Date.now()
    };
  }

  getStatus() {
    return {
      ...this.getMetaStatus(),
      output: this.output
    };
  }

  private appendOutput(chunk: string): void {
    this.rawOutput += chunk;
    if (this.rawOutput.length > MAX_RAW_TERMINAL_OUTPUT_CHARS) {
      this.rawOutput = this.rawOutput.slice(-MAX_RAW_TERMINAL_OUTPUT_CHARS);
    }

    const cleaned = chunk.replace(ANSI_STRIP_RE, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    this.output += cleaned;
    if (this.output.length > MAX_TERMINAL_OUTPUT_CHARS) {
      this.output = this.output.slice(-MAX_TERMINAL_OUTPUT_CHARS);
    }
    const authChanged = this.refreshCapturedAuthUrl();
    this.emit({ type: 'chunk', data: chunk });
    if (authChanged) {
      this.emit({ type: 'meta' });
    }
  }

  resize(cols: number, rows: number) {
    const safeCols = Math.max(40, Math.min(300, Math.floor(cols || 120)));
    const safeRows = Math.max(10, Math.min(120, Math.floor(rows || 36)));
    this.cols = safeCols;
    this.rows = safeRows;
    if (this.active && this.active.isRunning()) {
      try {
        this.active.resize(safeCols, safeRows);
      } catch {
        // Ignore resize failure if process just exited
      }
    }
    return { ok: true, cols: safeCols, rows: safeRows };
  }

  start(mode: TerminalSessionMode, customCommand?: string, cols?: number, rows?: number) {
    this.stop();

    if (typeof cols === 'number' && Number.isFinite(cols)) {
      this.cols = Math.max(40, Math.min(300, Math.floor(cols)));
    }
    if (typeof rows === 'number' && Number.isFinite(rows)) {
      this.rows = Math.max(10, Math.min(120, Math.floor(rows)));
    }

    const hasGemini = commandExists('gemini');
    const hasAgy = commandExists(AGY_BIN);

    const buildAgyInteractiveCmd = () => {
      const parts = [AGY_BIN];
      if (AGY_MODE) parts.push('--mode', AGY_MODE);
      if (AGY_SKIP_PERMISSIONS) parts.push('--dangerously-skip-permissions');
      return parts.join(' ');
    };

    let targetCmd = '';
    if (mode === 'gemini_auth') {
      if (hasAgy) {
        targetCmd = buildAgyInteractiveCmd();
      } else if (hasGemini) {
        targetCmd = 'gemini';
      } else {
        throw new Error(
          `Neither "${AGY_BIN}" (Antigravity CLI) nor "gemini" binary was found on PATH in the sandbox.`
        );
      }
    } else if (mode === 'gemini_cli') {
      if (hasAgy) {
        targetCmd = buildAgyInteractiveCmd();
      } else if (hasGemini) {
        targetCmd = 'gemini';
      } else {
        throw new Error(`Antigravity CLI ("${AGY_BIN}") binary was not found on PATH in the sandbox.`);
      }
    } else {
      const cleanCustom = (customCommand || '').trim();
      targetCmd = cleanCustom || (commandExists('bash') ? 'bash' : 'sh');
    }

    try {
      if (fs.existsSync(AUTH_URL_CAPTURE_FILE)) fs.unlinkSync(AUTH_URL_CAPTURE_FILE);
    } catch {
      // Ignore cleanup failure
    }

    const browserCaptureScript = ensureUrlCaptureBrowserScript();

    this.mode = mode;
    this.commandLabel = targetCmd;
    this.startedAt = Date.now();
    this.exitCode = null;
    this.authUrl = null;
    const banner = `[sandbox] Starting "${targetCmd}" in ${AGY_WORKSPACE}\r\n`;
    this.output = banner.replace(/\r\n/g, '\n');
    this.rawOutput = `\x1b[2m${banner}\x1b[0m`;

    const termEnv: Record<string, string | undefined> = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      COLUMNS: String(this.cols),
      LINES: String(this.rows),
      NO_BROWSER: 'true',
      BROWSER: browserCaptureScript,
      // Trigger Antigravity CLI's official Remote SSH OAuth manual URL + auth-code flow in headless Docker
      ...(mode === 'gemini_auth'
        ? {
            SSH_CONNECTION: '127.0.0.1 12345 127.0.0.1 22',
            SSH_CLIENT: '127.0.0.1 12345 22',
            SSH_TTY: '/dev/pts/0'
          }
        : {}),
      AGY_BRIDGE_URL: AGY_BRIDGE_SELF_URL,
      AGENT_BASE_URL: AGENT_BASE_URL || 'http://127.0.0.1:3000',
      MUSE_ZELLO_URL: AGENT_BASE_URL || 'http://127.0.0.1:3000',
      MUSE_ZELLO_BRIDGE_SECRET: BRIDGE_SECRET
    };

    // Prefer Bun's native POSIX PTY (`Bun.spawn(..., { terminal })`) which avoids
    // util-linux `script` terminating immediately in headless Linux Docker containers.
    if (typeof Bun !== 'undefined' && typeof Bun.spawn === 'function') {
      const decoder = new TextDecoder();
      let alive = true;
      const bunProc = Bun.spawn(['sh', '-c', targetCmd], {
        cwd: AGY_WORKSPACE,
        env: termEnv,
        terminal: {
          cols: this.cols,
          rows: this.rows,
          data: (_term, data) => {
            this.appendOutput(decoder.decode(data, { stream: true }));
          }
        }
      });

      const handle: ActiveTerminalProc = {
        pid: bunProc.pid ?? null,
        write: (data: string) => {
          if (!bunProc.terminal) {
            throw new Error('Sandbox PTY terminal stream is unavailable.');
          }
          bunProc.terminal.write(data);
        },
        resize: (c: number, r: number) => {
          if (bunProc.terminal && typeof bunProc.terminal.resize === 'function') {
            bunProc.terminal.resize(c, r);
          }
        },
        kill: () => {
          alive = false;
          try {
            bunProc.kill('SIGTERM');
          } catch {
            // Ignore kill error
          }
        },
        isRunning: () => alive && bunProc.exitCode === null
      };

      this.active = handle;

      void bunProc.exited.then((code) => {
        alive = false;
        if (this.active === handle) {
          this.active = null;
          this.exitCode = code ?? 0;
        }
        this.appendOutput(`\r\n\x1b[2m[sandbox] Process exited (code=${code ?? 'null'})\x1b[0m\r\n`);
        this.emit({ type: 'meta' });
      });
    } else {
      const child = spawn('sh', ['-c', targetCmd], {
        cwd: AGY_WORKSPACE,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: termEnv
      });

      const handle: ActiveTerminalProc = {
        pid: child.pid ?? null,
        write: (data: string) => {
          child.stdin.write(data);
        },
        resize: () => {},
        kill: () => {
          try {
            child.kill('SIGTERM');
          } catch {
            // Ignore kill error
          }
        },
        isRunning: () => !child.killed && child.exitCode === null
      };

      this.active = handle;

      child.stdout.on('data', (buf: Buffer) => {
        this.appendOutput(buf.toString('utf8'));
      });

      child.stderr.on('data', (buf: Buffer) => {
        this.appendOutput(buf.toString('utf8'));
      });

      child.on('error', (err) => {
        if (this.active === handle) {
          this.active = null;
          this.exitCode = -1;
        }
        this.appendOutput(`\r\n[sandbox error] ${err.message}\r\n`);
        this.emit({ type: 'meta' });
      });

      child.on('close', (code, signal) => {
        if (this.active === handle) {
          this.active = null;
          this.exitCode = code ?? 0;
        }
        this.appendOutput(
          `\r\n[sandbox] Process exited (code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''})\r\n`
        );
        this.emit({ type: 'meta' });
      });
    }

    this.emit({ type: 'reset' });

    recordMonitorEvent({
      source: 'coordinator',
      level: 'info',
      message: `Started sandbox terminal (${mode}): ${targetCmd}`
    });

    return this.getStatus();
  }

  writeInput(data: string) {
    if (!this.isRunning() || !this.active) {
      throw new Error('No active sandbox terminal session is running.');
    }
    this.active.write(data);
    return this.getStatus();
  }

  stop() {
    if (this.active) {
      this.active.kill();
      this.active = null;
      this.emit({ type: 'meta' });
    }
    return this.getStatus();
  }

  clearOutput() {
    this.output = '';
    this.rawOutput = '';
    this.authUrl = null;
    this.emit({ type: 'reset' });
    return this.getStatus();
  }
}

const sandboxTerminal = new SandboxTerminalManager();

function removeSkillFolder(name: string, scope: SkillScope): void {
  const cleanName = name.trim().toLowerCase();
  if (!SKILL_NAME_RE.test(cleanName)) {
    throw new Error('Invalid skill name.');
  }
  const baseDir = getSkillsDirForScope(scope);
  const skillDir = path.join(baseDir, cleanName);
  const rel = path.relative(baseDir, skillDir);
  if (rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
    throw new Error('Invalid skill directory path.');
  }
  if (!fs.existsSync(skillDir)) {
    throw new Error(`Skill "${cleanName}" was not found in ${scope} skills.`);
  }
  if (fs.lstatSync(skillDir).isSymbolicLink()) {
    throw new Error(`Skill "${cleanName}" is managed by an external plugin symlink and cannot be deleted from here.`);
  }
  fs.rmSync(skillDir, { recursive: true, force: false });
}

interface McpCreateRequestBody {
  name?: unknown;
  type?: unknown;
  serverUrl?: unknown;
  headers?: unknown;
  command?: unknown;
  args?: unknown;
  env?: unknown;
}

function redactSecretValues(text: string, secretValues: string[]): string {
  let out = text;
  for (const val of secretValues) {
    if (val && val.length >= 3) {
      out = out.split(val).join('[REDACTED]');
    }
  }
  return out;
}

function runAgyMcpCommand(
  args: string[],
  secretValues: string[] = [],
  timeoutMs = 15_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(AGY_BIN, ['mcp', ...args], {
      cwd: AGY_WORKSPACE,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env }
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
      finish(new Error(`agy mcp command timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 64_000) {
        stdout = stdout.slice(-64_000);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 32_000) {
        stderr = stderr.slice(-32_000);
      }
    });

    child.on('error', (err) => {
      finish(new Error(`Failed to spawn ${AGY_BIN}: ${err.message}`));
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish();
        return;
      }
      const rawDetail = (stderr.trim() || stdout.trim() || `agy mcp exited with code ${code ?? 'unknown'}`).slice(
        0,
        320
      );
      const safeDetail = redactSecretValues(rawDetail, secretValues);
      finish(new Error(safeDetail));
    });
  });
}

function readMcpConfigFile(): Map<string, McpServerSummary> {
  const servers = new Map<string, McpServerSummary>();
  if (!fs.existsSync(AGY_MCP_CONFIG_PATH)) {
    return servers;
  }

  try {
    const raw = fs.readFileSync(AGY_MCP_CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { mcpServers?: Record<string, McpConfigFileEntry> };
    const map = parsed?.mcpServers;
    if (!map || typeof map !== 'object') {
      return servers;
    }

    for (const [name, entry] of Object.entries(map)) {
      if (!entry || typeof entry !== 'object') continue;
      const serverUrl =
        typeof entry.serverUrl === 'string' && entry.serverUrl.trim()
          ? entry.serverUrl.trim()
          : typeof entry.url === 'string' && entry.url.trim()
            ? entry.url.trim()
            : undefined;
      const command =
        typeof entry.command === 'string' && entry.command.trim() ? entry.command.trim() : undefined;
      const args = Array.isArray(entry.args)
        ? entry.args.filter((item): item is string => typeof item === 'string')
        : undefined;
      const headerKeys =
        entry.headers && typeof entry.headers === 'object' ? Object.keys(entry.headers).sort() : [];
      const envKeys =
        entry.env && typeof entry.env === 'object' ? Object.keys(entry.env).sort() : [];
      const type: 'http' | 'stdio' =
        serverUrl || entry.type === 'http' ? 'http' : 'stdio';

      servers.set(name, {
        name,
        type,
        enabled: entry.disabled !== true,
        ...(type === 'http' ? { serverUrl } : { command, args: args ?? [] }),
        headerKeys,
        envKeys
      });
    }
  } catch (err) {
    console.error(
      `[agy-bridge] Failed to parse MCP config file (${AGY_MCP_CONFIG_PATH}): ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  return servers;
}

function parseAgyMcpListOutput(stdout: string): Array<{
  name: string;
  type: 'http' | 'stdio';
  enabled: boolean;
  target: string;
}> {
  const rows: Array<{
    name: string;
    type: 'http' | 'stdio';
    enabled: boolean;
    target: string;
  }> = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('NAME ') || line.startsWith('No MCP servers')) {
      continue;
    }
    const match = line.match(/^(\S+)\s+(http|stdio)\s+(enabled|disabled)\s+(.+)$/i);
    if (!match) continue;
    const [, name, rawType, rawStatus, target] = match;
    rows.push({
      name,
      type: rawType.toLowerCase() === 'http' ? 'http' : 'stdio',
      enabled: rawStatus.toLowerCase() === 'enabled',
      target: target.trim()
    });
  }

  return rows;
}

async function listMcpServers(): Promise<{ servers: McpServerSummary[]; updatedAt: number }> {
  const serverMap = readMcpConfigFile();

  try {
    const { stdout } = await runAgyMcpCommand(['list'], [], 8_000);
    const cliRows = parseAgyMcpListOutput(stdout);
    for (const row of cliRows) {
      const existing = serverMap.get(row.name);
      if (existing) {
        existing.enabled = row.enabled;
        existing.type = row.type;
      } else if (row.type === 'http') {
        serverMap.set(row.name, {
          name: row.name,
          type: 'http',
          enabled: row.enabled,
          serverUrl: row.target,
          headerKeys: [],
          envKeys: []
        });
      } else {
        const parts = row.target.split(/\s+/).filter(Boolean);
        serverMap.set(row.name, {
          name: row.name,
          type: 'stdio',
          enabled: row.enabled,
          command: parts[0] || row.target,
          args: parts.slice(1),
          headerKeys: [],
          envKeys: []
        });
      }
    }
  } catch {
    // Fall back gracefully to mcp_config.json when agy mcp list is unavailable
  }

  const servers = Array.from(serverMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  return {
    servers,
    updatedAt: Date.now()
  };
}

function validateAndBuildMcpAddArgs(body: McpCreateRequestBody): {
  name: string;
  type: 'http' | 'stdio';
  cliArgs: string[];
  secretValues: string[];
} {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!MCP_SERVER_NAME_RE.test(name)) {
    throw Object.assign(
      new Error(
        'Server name must be 1 to 64 characters using letters, numbers, dots, underscores, or hyphens.'
      ),
      { statusCode: 400 }
    );
  }

  const type = body.type === 'http' || body.type === 'stdio' ? body.type : null;
  if (!type) {
    throw Object.assign(new Error('Field "type" must be "http" or "stdio".'), { statusCode: 400 });
  }

  const secretValues: string[] = [];

  if (type === 'http') {
    const serverUrl = typeof body.serverUrl === 'string' ? body.serverUrl.trim() : '';
    if (!serverUrl) {
      throw Object.assign(new Error('Field "serverUrl" is required for HTTP MCP servers.'), {
        statusCode: 400
      });
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(serverUrl);
    } catch {
      throw Object.assign(new Error('Invalid HTTP server URL.'), { statusCode: 400 });
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw Object.assign(new Error('Server URL must use http:// or https://.'), {
        statusCode: 400
      });
    }

    const cliArgs: string[] = ['add', '--type', 'http'];
    if (body.headers !== undefined) {
      if (!body.headers || typeof body.headers !== 'object' || Array.isArray(body.headers)) {
        throw Object.assign(new Error('Field "headers" must be an object of key/value strings.'), {
          statusCode: 400
        });
      }
      for (const [rawKey, rawVal] of Object.entries(body.headers as Record<string, unknown>)) {
        const key = rawKey.trim();
        const val = typeof rawVal === 'string' ? rawVal : '';
        if (!MCP_HEADER_KEY_RE.test(key)) {
          throw Object.assign(
            new Error(`Invalid HTTP header name "${key}". Use letters, numbers, and hyphens only.`),
            { statusCode: 400 }
          );
        }
        if (/[\r\n\0]/.test(val)) {
          throw Object.assign(
            new Error(`Header "${key}" contains unsupported control characters.`),
            { statusCode: 400 }
          );
        }
        cliArgs.push('--header', `${key}: ${val}`);
        if (val) secretValues.push(val);
      }
    }

    cliArgs.push(name, serverUrl);
    return { name, type, cliArgs, secretValues };
  }

  const command = typeof body.command === 'string' ? body.command.trim() : '';
  if (!command || /[\r\n\0]/.test(command)) {
    throw Object.assign(new Error('Valid executable "command" is required for Stdio MCP servers.'), {
      statusCode: 400
    });
  }

  const cleanArgs: string[] = [];
  if (body.args !== undefined) {
    if (!Array.isArray(body.args) || body.args.length > 64) {
      throw Object.assign(new Error('Field "args" must be an array of up to 64 strings.'), {
        statusCode: 400
      });
    }
    for (const item of body.args) {
      if (typeof item !== 'string' || /\0/.test(item)) {
        throw Object.assign(new Error('Every item in "args" must be a valid string.'), {
          statusCode: 400
        });
      }
      cleanArgs.push(item);
    }
  }

  const cliArgs: string[] = ['add', '--type', 'stdio'];
  if (body.env !== undefined) {
    if (!body.env || typeof body.env !== 'object' || Array.isArray(body.env)) {
      throw Object.assign(new Error('Field "env" must be an object of key/value strings.'), {
        statusCode: 400
      });
    }
    for (const [rawKey, rawVal] of Object.entries(body.env as Record<string, unknown>)) {
      const key = rawKey.trim();
      const val = typeof rawVal === 'string' ? rawVal : '';
      if (!MCP_ENV_KEY_RE.test(key)) {
        throw Object.assign(new Error(`Invalid environment variable name "${key}".`), {
          statusCode: 400
        });
      }
      if (/[\r\n\0]/.test(val)) {
        throw Object.assign(
          new Error(`Environment variable "${key}" contains unsupported control characters.`),
          { statusCode: 400 }
        );
      }
      cliArgs.push('--env', `${key}=${val}`);
      if (val) secretValues.push(val);
    }
  }

  cliArgs.push(name, '--', command, ...cleanArgs);
  return { name, type, cliArgs, secretValues };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      mode: 'stream-json',
      warm: session.isAlive(),
      conversationId: session.getConversationId(),
      agyBin: AGY_BIN,
      workspace: AGY_WORKSPACE,
      sandboxRoot: AGY_SANDBOX_ROOT,
      runningJobs: runningJobProcs.size,
      maxBackgroundJobs: AGY_MAX_BG_JOBS
    });
    return;
  }

  const authHeader = req.headers.authorization || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = bearerMatch?.[1]?.trim() || '';
  if (!token || !timingSafeMatch(token, BRIDGE_SECRET)) {
    sendJson(res, 401, { error: 'Unauthorized bridge token.' });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/reset') {
    activeQueue = activeQueue
      .catch(() => {})
      .then(async () => {
        try {
          const conversationId = await session.reset();
          sendJson(res, 200, { ok: true, conversationId });
        } catch (err) {
          sendJson(res, 500, {
            error: err instanceof Error ? err.message : 'Failed to reset session.'
          });
        }
      });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/monitor') {
    const jobs = Array.from(backgroundJobs.values()).sort((a, b) => b.startedAt - a.startedAt);
    sendJson(res, 200, {
      session: session.getMonitorStatus(),
      jobs,
      events: agentMonitorEvents.slice(0, 80),
      updatedAt: Date.now()
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/terminal/status') {
    sendJson(res, 200, sandboxTerminal.getStatus());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/terminal/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    const writeSse = (event: string, payload: unknown) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      }
    };

    writeSse('replay', {
      rawOutput: sandboxTerminal.getRawOutput(),
      status: sandboxTerminal.getMetaStatus()
    });

    const unsubscribe = sandboxTerminal.subscribe((ev) => {
      if (ev.type === 'chunk') {
        writeSse('chunk', { data: ev.data });
      } else if (ev.type === 'reset') {
        writeSse('reset', {
          rawOutput: sandboxTerminal.getRawOutput(),
          status: sandboxTerminal.getMetaStatus()
        });
      } else {
        writeSse('meta', sandboxTerminal.getMetaStatus());
      }
    });

    const ping = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': ping\n\n');
      }
    }, 15_000);

    const cleanup = () => {
      clearInterval(ping);
      unsubscribe();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/terminal/start') {
    void readJsonBody<{ mode?: string; command?: string; cols?: number; rows?: number }>(req)
      .then((body) => {
        const mode: TerminalSessionMode =
          body.mode === 'gemini_auth' || body.mode === 'gemini_cli' ? body.mode : 'shell';
        const status = sandboxTerminal.start(mode, body.command, body.cols, body.rows);
        sendJson(res, 200, status);
      })
      .catch((err: Error & { statusCode?: number }) => {
        sendJson(res, err.statusCode || 400, {
          error: err instanceof Error ? err.message : 'Failed to start terminal session.'
        });
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/terminal/resize') {
    void readJsonBody<{ cols?: number; rows?: number }>(req)
      .then((body) => {
        const cols = typeof body.cols === 'number' ? body.cols : 120;
        const rows = typeof body.rows === 'number' ? body.rows : 36;
        sendJson(res, 200, sandboxTerminal.resize(cols, rows));
      })
      .catch((err: Error & { statusCode?: number }) => {
        sendJson(res, err.statusCode || 400, {
          error: err instanceof Error ? err.message : 'Failed to resize terminal.'
        });
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/terminal/input') {
    void readJsonBody<{ data?: string }>(req)
      .then((body) => {
        if (typeof body.data !== 'string') {
          sendJson(res, 400, { error: 'Field "data" must be a string.' });
          return;
        }
        const status = sandboxTerminal.writeInput(body.data);
        sendJson(res, 200, status);
      })
      .catch((err: Error & { statusCode?: number }) => {
        sendJson(res, err.statusCode || 400, {
          error: err instanceof Error ? err.message : 'Failed to write terminal input.'
        });
      });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/terminal/stop') {
    sendJson(res, 200, sandboxTerminal.stop());
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/terminal/clear') {
    sendJson(res, 200, sandboxTerminal.clearOutput());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/graph') {
    try {
      const existing = loadExistingGraphifyJson(AGY_WORKSPACE);
      const graph = existing ?? scanWorkspaceCodeGraph(AGY_WORKSPACE, { persist: true });
      sendJson(res, 200, graph);
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Failed to load workspace code graph.'
      });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/graph/scan') {
    try {
      const graph = scanWorkspaceCodeGraph(AGY_WORKSPACE, { persist: true });
      recordMonitorEvent({
        source: 'coordinator',
        level: 'ok',
        message: `Scanned workspace code graph: ${graph.nodes.length} nodes, ${graph.edges.length} edges`
      });
      sendJson(res, 200, graph);
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Failed to scan workspace code graph.'
      });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/skills') {
    try {
      sendJson(res, 200, listAllSkills());
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Failed to list Gemini skills.'
      });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/skills') {
    void readJsonBody<{
      name?: string;
      description?: string;
      instructions?: string;
      scope?: string;
    }>(req)
      .then((body) => {
        const scope: SkillScope = body.scope === 'workspace' ? 'workspace' : 'global';
        saveSkillFile({
          name: body.name || '',
          description: body.description || '',
          instructions: body.instructions || '',
          scope
        });
        recordMonitorEvent({
          source: 'coordinator',
          level: 'ok',
          message: `Saved ${scope} Gemini skill "${(body.name || '').trim().toLowerCase()}"`
        });
        sendJson(res, 200, listAllSkills());
      })
      .catch((err: Error & { statusCode?: number }) => {
        sendJson(res, err.statusCode || 400, {
          error: err instanceof Error ? err.message : 'Failed to save Gemini skill.'
        });
      });
    return;
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/v1/skills/')) {
    const rawName = url.pathname.slice('/v1/skills/'.length);
    if (rawName.includes('/')) {
      sendJson(res, 404, { error: 'Route not found.' });
      return;
    }
    let name = '';
    try {
      name = decodeURIComponent(rawName).trim();
    } catch {
      sendJson(res, 400, { error: 'Invalid skill name encoding.' });
      return;
    }
    const scopeParam = url.searchParams.get('scope');
    const scope: SkillScope = scopeParam === 'workspace' ? 'workspace' : 'global';
    try {
      removeSkillFolder(name, scope);
      recordMonitorEvent({
        source: 'coordinator',
        level: 'info',
        message: `Removed ${scope} Gemini skill "${name}"`
      });
      sendJson(res, 200, listAllSkills());
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : 'Failed to remove Gemini skill.'
      });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/mcp') {
    void listMcpServers()
      .then((result) => sendJson(res, 200, result))
      .catch((err) =>
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Failed to list MCP servers.'
        })
      );
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/mcp') {
    void readJsonBody<McpCreateRequestBody>(req)
      .then(async (body) => {
        const { name, type, cliArgs, secretValues } = validateAndBuildMcpAddArgs(body);
        await runAgyMcpCommand(cliArgs, secretValues);
        recordMonitorEvent({
          source: 'coordinator',
          level: 'ok',
          message: `Registered MCP server "${name}" (${type})`
        });
        const updated = await listMcpServers();
        sendJson(res, 200, updated);
      })
      .catch((err: Error & { statusCode?: number }) => {
        sendJson(res, err.statusCode || 500, {
          error: err instanceof Error ? err.message : 'Failed to register MCP server.'
        });
      });
    return;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/v1/mcp/') && url.pathname.endsWith('/toggle')) {
    const rawName = url.pathname.slice('/v1/mcp/'.length, -'/toggle'.length);
    let name = '';
    try {
      name = decodeURIComponent(rawName).trim();
    } catch {
      sendJson(res, 400, { error: 'Invalid MCP server name encoding.' });
      return;
    }
    if (!MCP_SERVER_NAME_RE.test(name)) {
      sendJson(res, 400, { error: 'Invalid MCP server name.' });
      return;
    }

    void readJsonBody<{ enabled?: unknown }>(req)
      .then(async (body) => {
        if (typeof body.enabled !== 'boolean') {
          sendJson(res, 400, { error: 'Field "enabled" must be a boolean.' });
          return;
        }
        await runAgyMcpCommand([body.enabled ? 'enable' : 'disable', name]);
        recordMonitorEvent({
          source: 'coordinator',
          level: 'info',
          message: `${body.enabled ? 'Enabled' : 'Disabled'} MCP server "${name}"`
        });
        const updated = await listMcpServers();
        sendJson(res, 200, updated);
      })
      .catch((err: Error & { statusCode?: number }) => {
        sendJson(res, err.statusCode || 500, {
          error: err instanceof Error ? err.message : 'Failed to update MCP server state.'
        });
      });
    return;
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/v1/mcp/')) {
    const rawName = url.pathname.slice('/v1/mcp/'.length);
    if (rawName.includes('/')) {
      sendJson(res, 404, { error: 'Route not found.' });
      return;
    }
    let name = '';
    try {
      name = decodeURIComponent(rawName).trim();
    } catch {
      sendJson(res, 400, { error: 'Invalid MCP server name encoding.' });
      return;
    }
    if (!MCP_SERVER_NAME_RE.test(name)) {
      sendJson(res, 400, { error: 'Invalid MCP server name.' });
      return;
    }

    void (async () => {
      try {
        await runAgyMcpCommand(['remove', name]);
        recordMonitorEvent({
          source: 'coordinator',
          level: 'info',
          message: `Removed MCP server "${name}"`
        });
        const updated = await listMcpServers();
        sendJson(res, 200, updated);
      } catch (err) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Failed to remove MCP server.'
        });
      }
    })();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/v1/jobs') {
    const jobs = Array.from(backgroundJobs.values()).sort((a, b) => b.startedAt - a.startedAt);
    sendJson(res, 200, { jobs });
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/v1/jobs/')) {
    const id = url.pathname.slice('/v1/jobs/'.length).trim();
    const job = backgroundJobs.get(id);
    if (!job) {
      sendJson(res, 404, { error: `Job "${id}" not found.` });
      return;
    }
    sendJson(res, 200, { job });
    return;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/v1/jobs/') && url.pathname.endsWith('/cancel')) {
    const id = url.pathname.slice('/v1/jobs/'.length, -'/cancel'.length).trim();
    const job = cancelBackgroundJob(id);
    if (!job) {
      sendJson(res, 404, { error: `Job "${id}" not found.` });
      return;
    }
    sendJson(res, 200, { ok: true, job });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/jobs') {
    void readJsonBody<{
      task?: string;
      sender?: string;
      model?: string;
      voiceSystemPrompt?: string;
      isolated?: boolean;
      source?: 'background_job' | 'subagent';
    }>(req)
      .then((body) => {
        if (!body.task || !body.task.trim()) {
          sendJson(res, 400, { error: 'Field "task" is required.' });
          return;
        }
        const job = startBackgroundJob({
          task: body.task,
          sender: body.sender,
          model: body.model,
          voiceSystemPrompt: body.voiceSystemPrompt,
          isolated: body.isolated,
          source: body.source
        });
        sendJson(res, 202, { job });
      })
      .catch((err: Error & { statusCode?: number }) => {
        sendJson(res, err.statusCode || 400, { error: err.message });
      });
    return;
  }

  if (req.method === 'POST' && (url.pathname === '/v1/chat' || url.pathname === '/v1/chat/stream')) {
    const isStream = url.pathname === '/v1/chat/stream';
    const requestSeq = ++latestChatRequestSeq;
    let clientDisconnected = false;
    req.on('aborted', () => {
      clientDisconnected = true;
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
      }
    });

    void readJsonBody<ChatRequestBody>(req, MAX_CHAT_BODY_BYTES)
      .then((body) => {
        if (!body.text || !body.text.trim()) {
          sendJson(res, 400, { error: 'Field "text" is required.' });
          return;
        }
        const attachmentNote = persistIncomingAttachments(body.attachments);
        const turnText = attachmentNote ? `${body.text.trim()}\n\n${attachmentNote}` : body.text.trim();

        // Serialize turns so persistent stdin/stdout pipe never interleaves
        activeQueue = activeQueue
          .catch(() => {})
          .then(async () => {
            const turnStartedAt = Date.now();
            const isDisconnected = () => clientDisconnected || res.writableEnded || res.destroyed;

            if (isStream) {
              if (!isDisconnected()) {
                res.writeHead(200, {
                  'Content-Type': 'application/x-ndjson; charset=utf-8',
                  'Cache-Control': 'no-store',
                  'X-Accel-Buffering': 'no'
                });
              }

              const writeEvent = (obj: Record<string, unknown>) => {
                if (!isDisconnected()) {
                  res.write(`${JSON.stringify(obj)}\n`);
                }
              };

              let pendingSegmentText = '';
              const spokenInterims: string[] = [];
              const heartbeatTimer = setInterval(() => {
                writeEvent({ type: 'ping', elapsedMs: Date.now() - turnStartedAt });
              }, 15_000);

              try {
                const result = await session.sendTurn(
                  {
                    text: turnText,
                    sender: body.sender || 'zello',
                    conversationId: body.conversationId,
                    model: body.model,
                    voiceSystemPrompt: body.voiceSystemPrompt
                  },
                  {
                    onInit: (conversationId) => writeEvent({ type: 'init', conversationId }),
                    onDelta: (text) => {
                      pendingSegmentText += text;
                      writeEvent({ type: 'delta', text });
                    },
                    onTool: (name, state) => {
                      const interim = pendingSegmentText.trim();
                      if (interim && !isDisconnected()) {
                        spokenInterims.push(interim);
                        pendingSegmentText = '';
                      }
                      writeEvent({ type: 'tool', name, state });
                    }
                  }
                );
                if (!isDisconnected()) {
                  writeEvent({
                    type: 'result',
                    reply: result.reply,
                    conversationId: result.conversationId,
                    latencyMs: result.latencyMs
                  });
                } else if (requestSeq === latestChatRequestSeq) {
                  const lateReply = extractLateReplyAfterInterim(
                    result.reply,
                    pendingSegmentText,
                    spokenInterims
                  );
                  if (lateReply) {
                    console.log(
                      '[agy-bridge] Stream client disconnected before turn finished; delivering final reply via job-complete callback.'
                    );
                    await notifyJobComplete({
                      jobId: `turn-${turnStartedAt.toString(36)}`,
                      task: (body.text || '').slice(0, 300),
                      sender: body.sender || 'zello',
                      isolated: false,
                      sandboxDir: AGY_WORKSPACE,
                      status: 'completed',
                      reply: lateReply,
                      startedAt: turnStartedAt,
                      finishedAt: Date.now(),
                      latencyMs: result.latencyMs
                    });
                  }
                }
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : 'Failed to execute agy turn.';
                if (!isDisconnected()) {
                  writeEvent({
                    type: 'error',
                    error: errMsg
                  });
                } else if (requestSeq === latestChatRequestSeq) {
                  await notifyJobComplete({
                    jobId: `turn-${turnStartedAt.toString(36)}`,
                    task: (body.text || '').slice(0, 300),
                    sender: body.sender || 'zello',
                    isolated: false,
                    sandboxDir: AGY_WORKSPACE,
                    status: 'failed',
                    error: errMsg,
                    startedAt: turnStartedAt,
                    finishedAt: Date.now(),
                    latencyMs: Date.now() - turnStartedAt
                  });
                }
              } finally {
                clearInterval(heartbeatTimer);
                if (!res.writableEnded) {
                  res.end();
                }
              }
              return;
            }

            try {
              const result = await session.sendTurn({
                text: turnText,
                sender: body.sender || 'zello',
                conversationId: body.conversationId,
                model: body.model,
                voiceSystemPrompt: body.voiceSystemPrompt
              });
              const { cleanReply, outboundFiles } = extractOutboundWhatsAppFiles(result.reply);
              const payload = {
                ...result,
                reply: cleanReply,
                ...(outboundFiles.length > 0 ? { outboundFiles } : {})
              };
              if (!isDisconnected()) {
                sendJson(res, 200, payload);
              } else if (requestSeq === latestChatRequestSeq && cleanReply) {
                console.log(
                  '[agy-bridge] Sync client disconnected before turn finished; delivering final reply via job-complete callback.'
                );
                await notifyJobComplete({
                  jobId: `turn-${turnStartedAt.toString(36)}`,
                  task: (body.text || '').slice(0, 300),
                  sender: body.sender || 'zello',
                  isolated: false,
                  sandboxDir: AGY_WORKSPACE,
                  status: 'completed',
                  reply: cleanReply,
                  startedAt: turnStartedAt,
                  finishedAt: Date.now(),
                  latencyMs: result.latencyMs
                });
              }
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : 'Failed to execute agy prompt.';
              if (!isDisconnected()) {
                sendJson(res, 500, { error: errMsg });
              }
            }
          });
      })
      .catch((err: Error & { statusCode?: number }) => {
        if (!res.headersSent) {
          sendJson(res, err.statusCode || 400, { error: err.message });
        }
      });
    return;
  }

  sendJson(res, 404, { error: 'Route not found.' });
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    for (const jobId of Array.from(runningJobProcs.keys())) {
      cancelBackgroundJob(jobId);
    }
    void session.dispose().finally(() => process.exit(0));
  });
}

server.listen(PORT, HOST, () => {
  ensureCoordinatorGuardHook();
  console.log(`[agy-bridge] Persistent stream-json bridge listening on http://${HOST}:${PORT}`);
  console.log(
    `[agy-bridge] Binary: ${AGY_BIN} | Workspace: ${AGY_WORKSPACE} | Prewarm: ${AGY_PREWARM} | StrictCoordinator: ${AGY_COORDINATOR_STRICT}`
  );
  if (AGY_PREWARM) {
    activeQueue = activeQueue
      .catch(() => {})
      .then(async () => {
        try {
          await session.ensureStarted();
        } catch (err) {
          console.error(
            `[agy-bridge] Pre-warm failed (will retry on first request): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      });
  }
});
