#!/usr/bin/env bun
/**
 * Strict PreToolUse Hook Guard for Antigravity Radio Coordinator (`AGY_ROLE=coordinator`).
 *
 * Enforces that the warm Radio Coordinator session can ONLY:
 *   1. Reply directly to the user in conversation (no tool call), OR
 *   2. Dispatch / monitor / cancel background subagents via `bun run .../agy-subagent.ts`.
 *
 * Every other tool (`read_file`, `edit_file`, `write_file`, `search_web`, `invoke_subagent`,
 * `run_workflow`, `swarm`, arbitrary `run_command`, MCP tools, etc.) is hard-denied so the
 * coordinator NEVER executes tasks itself and always stays instantly free on Zello/WhatsApp/Telegram.
 *
 * When `AGY_ROLE !== 'coordinator'` (normal interactive CLI or background subagents with
 * `AGY_ROLE=subagent`), all tools are immediately allowed.
 */

export interface PreToolUsePayload {
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
  hookEventName?: string;
}

export interface CoordinatorGuardDecision {
  decision: 'allow' | 'deny';
  reason?: string;
}

const ALLOWED_SUBAGENT_ACTIONS = new Set(['dispatch', 'list', 'status', 'cancel']);
const UNQUOTED_SHELL_META_RE = /(?:&&|\|\||[;|`<>]|\$\()/;

/**
 * Strip single- and double-quoted string contents from a single shell command line
 * so characters inside `--task "..."` or `--sender '...'` are not mistaken for
 * unquoted shell chaining operators.
 */
function stripQuotedSegments(line: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function splitFirstToken(input: string): { token: string; rest: string } | null {
  const trimmed = input.trimStart();
  if (!trimmed) return null;
  const first = trimmed[0];
  if (first === '"' || first === "'") {
    let i = 1;
    let val = '';
    while (i < trimmed.length) {
      const ch = trimmed[i];
      if (ch === '\\' && first === '"' && i + 1 < trimmed.length) {
        val += trimmed[i + 1];
        i += 2;
        continue;
      }
      if (ch === first) {
        return { token: val, rest: trimmed.slice(i + 1) };
      }
      val += ch;
      i += 1;
    }
    return null; // Unterminated quote
  }

  const m = /^(\S+)([\s\S]*)$/.exec(trimmed);
  if (!m) return null;
  return { token: m[1], rest: m[2] };
}

/**
 * Validates that a `run_command` CommandLine ONLY invokes `agy-subagent.ts`
 * (`dispatch`, `list`, `status`, or `cancel`) with zero chained shell commands.
 */
export function isAllowedCoordinatorCommand(rawCommandLine: string): boolean {
  const trimmed = (rawCommandLine || '').trim();
  if (!trimmed) return false;

  const lines = trimmed.split(/\r?\n/);
  const firstLine = lines[0].trim();

  // Check if the command uses a heredoc (e.g. `bun run .../agy-subagent.ts dispatch --stdin <<'EOF'`)
  const heredocMatch = /^(.*?)\s*<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2\s*$/.exec(firstLine);
  let headerCmd = firstLine;

  if (heredocMatch) {
    headerCmd = heredocMatch[1].trim();
    const delimiter = heredocMatch[3];
    // Find closing delimiter line; reject any extra executable lines after the closing delimiter
    let closeIdx = -1;
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i].trim() === delimiter) {
        closeIdx = i;
        break;
      }
    }
    if (closeIdx === -1) return false;
    for (let i = closeIdx + 1; i < lines.length; i += 1) {
      if (lines[i].trim() !== '') {
        return false; // Disallow trailing commands after heredoc EOF
      }
    }
  } else if (lines.length > 1) {
    // Multi-line shell script without heredoc is forbidden for coordinator
    return false;
  }

  // Verify no unquoted shell chaining, piping, redirection, or command substitution on command line
  const unquoted = stripQuotedSegments(headerCmd);
  if (UNQUOTED_SHELL_META_RE.test(unquoted)) {
    return false;
  }

  // Parse: bun [run] <scriptPath ending with agy-subagent.ts> <action> ...
  const tok1 = splitFirstToken(headerCmd);
  if (!tok1) return false;
  const binBase = tok1.token.split(/[\\/]/).pop();
  if (binBase !== 'bun') return false;

  const tok2 = splitFirstToken(tok1.rest);
  if (!tok2) return false;

  let scriptToken = tok2.token;
  let afterScript = tok2.rest;
  if (tok2.token === 'run') {
    const tok3 = splitFirstToken(tok2.rest);
    if (!tok3) return false;
    scriptToken = tok3.token;
    afterScript = tok3.rest;
  }

  const scriptBase = scriptToken.split(/[\\/]/).pop();
  if (scriptBase !== 'agy-subagent.ts') {
    return false;
  }

  const actionTok = splitFirstToken(afterScript);
  if (!actionTok || !ALLOWED_SUBAGENT_ACTIONS.has(actionTok.token)) {
    return false;
  }

  // Heredoc is only valid for `dispatch`
  if (heredocMatch && actionTok.token !== 'dispatch') {
    return false;
  }

  return true;
}

export function evaluateCoordinatorToolCall(
  payload: PreToolUsePayload,
  env: Record<string, string | undefined> = process.env
): CoordinatorGuardDecision {
  const role = (env.AGY_ROLE || '').trim().toLowerCase();
  if (role !== 'coordinator') {
    return { decision: 'allow' };
  }

  if (env.AGY_COORDINATOR_STRICT === 'false') {
    return { decision: 'allow' };
  }

  const subagentPath = (env.AGY_SUBAGENT_SCRIPT || 'scripts/agy-subagent.ts').trim();
  const toolName = (payload.toolCall?.name || '').trim().toLowerCase();
  const args = payload.toolCall?.args ?? {};

  if (toolName === 'run_command') {
    const cmd =
      typeof args.CommandLine === 'string'
        ? args.CommandLine
        : typeof args.command === 'string'
          ? args.command
          : typeof args.cmd === 'string'
            ? args.cmd
            : '';

    if (isAllowedCoordinatorCommand(cmd)) {
      return { decision: 'allow' };
    }

    return {
      decision: 'deny',
      reason:
        `Coordinator Guard: Direct shell commands are disabled for the Radio Coordinator. ` +
        `NEVER execute tasks yourself. Delegate this task immediately to a background subagent using ` +
        `\`bun run ${subagentPath} dispatch --stdin <<'EOF' ... EOF\`, then confirm briefly to the user and end your turn.`
    };
  }

  return {
    decision: 'deny',
    reason:
      `Coordinator Guard: Tool "${toolName || 'unknown'}" is disabled for the Radio Coordinator. ` +
      `Your ONLY job is to answer conversational questions directly or delegate ALL work (reading files, searching, coding, SSH, builds, inspections, etc.) ` +
      `to a background subagent via \`run_command\` with \`bun run ${subagentPath} dispatch --stdin <<'EOF' ... EOF\`. ` +
      `NEVER call "${toolName || 'this tool'}" yourself.`
  };
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  let parsed: PreToolUsePayload = {};
  if (raw) {
    try {
      parsed = JSON.parse(raw) as PreToolUsePayload;
    } catch {
      parsed = {};
    }
  }
  const result = evaluateCoordinatorToolCall(parsed, process.env);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (import.meta.main) {
  void main();
}
