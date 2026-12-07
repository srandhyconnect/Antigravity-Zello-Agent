import type {
  AntigravityConfig,
  AntigravityJobInfo,
  AntigravityMonitorEvent,
  AntigravityMonitorSnapshot,
  AntigravitySessionMonitor,
  CodeGraphSnapshot,
  GeminiSkillInfo,
  GeminiSkillListResponse,
  GeminiSkillSaveInput,
  GeminiSkillScope,
  McpServerCreateInput,
  McpServerInfo,
  McpServerListResponse,
  TerminalSessionMode,
  TerminalStatusSnapshot
} from '../../shared/types.js';

export interface AntigravityChatAttachment {
  fileName: string;
  mimeType: string;
  kind: 'document' | 'image' | 'audio' | 'video';
  sizeBytes: number;
  base64: string;
}

export interface AntigravityOutboundFile {
  fileName: string;
  mimeType: string;
  base64: string;
  caption?: string;
}

export interface AntigravityChatResult {
  reply: string;
  conversationId: string | null;
  latencyMs: number;
  outboundFiles?: AntigravityOutboundFile[];
}

export interface AntigravityStreamCallbacks {
  onInit?: (conversationId: string) => void;
  onDelta?: (delta: string) => void;
  onTool?: (toolName: string, state: string) => void;
  onPing?: () => void;
}

interface BridgeChatResponse {
  reply?: string;
  text?: string;
  conversationId?: string;
  outboundFiles?: AntigravityOutboundFile[];
  error?: string;
}

interface BridgeStreamEvent {
  type?: string;
  conversationId?: string;
  text?: string;
  name?: string;
  state?: string;
  reply?: string;
  latencyMs?: number;
  error?: string;
}

export function normalizeAntigravityEndpoint(rawUrl?: string): string {
  const input = (rawUrl || '').trim() || 'http://host.docker.internal:8787/v1/chat';
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Invalid Antigravity Bridge URL "${input}". Use http:// or https://.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Antigravity Bridge URL must use http or https.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const finalPath = !cleanPath || cleanPath === '/' ? '/v1/chat' : cleanPath;
  return `${parsed.origin}${finalPath}`;
}

export function deriveAntigravityStreamEndpoint(rawUrl?: string): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  if (chatUrl.endsWith('/v1/chat/stream')) return chatUrl;
  if (chatUrl.endsWith('/v1/chat')) return `${chatUrl}/stream`;
  return chatUrl;
}

export function deriveAntigravityResetEndpoint(rawUrl?: string): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  const parsed = new URL(chatUrl);
  return `${parsed.origin}/v1/reset`;
}

export function deriveAntigravityMonitorEndpoint(rawUrl?: string): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  const parsed = new URL(chatUrl);
  return `${parsed.origin}/v1/monitor`;
}

export function deriveAntigravityJobsEndpoint(rawUrl?: string, jobId?: string): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  const parsed = new URL(chatUrl);
  return jobId
    ? `${parsed.origin}/v1/jobs/${encodeURIComponent(jobId)}`
    : `${parsed.origin}/v1/jobs`;
}

export function deriveAntigravityMcpEndpoint(
  rawUrl?: string,
  name?: string,
  suffix?: string
): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  const parsed = new URL(chatUrl);
  if (!name) {
    return `${parsed.origin}/v1/mcp`;
  }
  const base = `${parsed.origin}/v1/mcp/${encodeURIComponent(name)}`;
  return suffix ? `${base}/${suffix}` : base;
}

export function deriveAntigravitySkillsEndpoint(
  rawUrl?: string,
  name?: string,
  scope?: GeminiSkillScope
): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  const parsed = new URL(chatUrl);
  if (!name) {
    return `${parsed.origin}/v1/skills`;
  }
  const qs = scope ? `?scope=${encodeURIComponent(scope)}` : '';
  return `${parsed.origin}/v1/skills/${encodeURIComponent(name)}${qs}`;
}

export function deriveAntigravityTerminalEndpoint(rawUrl?: string, action = 'status'): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  const parsed = new URL(chatUrl);
  return `${parsed.origin}/v1/terminal/${action}`;
}

export function deriveAntigravityGraphEndpoint(rawUrl?: string, scan = false): string {
  const chatUrl = normalizeAntigravityEndpoint(rawUrl);
  const parsed = new URL(chatUrl);
  return scan ? `${parsed.origin}/v1/graph/scan` : `${parsed.origin}/v1/graph`;
}

/**
 * Buffers incremental token deltas and emits complete sentences early so TTS can
 * begin speaking over Zello while the agent is still generating the rest of the reply.
 */
export class SentenceStreamBuffer {
  private buffer = '';
  private readonly minSentenceChars: number;
  private readonly maxChunkChars: number;

  constructor(opts?: { minSentenceChars?: number; maxChunkChars?: number }) {
    this.minSentenceChars = Math.max(8, opts?.minSentenceChars ?? 18);
    this.maxChunkChars = Math.max(60, opts?.maxChunkChars ?? 220);
  }

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    const ready: string[] = [];

    while (true) {
      const boundary = this.findSentenceBoundary(this.buffer);
      if (boundary >= 0) {
        const piece = this.buffer.slice(0, boundary).trim();
        this.buffer = this.buffer.slice(boundary).trimStart();
        if (piece) {
          ready.push(piece);
        }
        continue;
      }

      if (this.buffer.length >= this.maxChunkChars) {
        const cut = this.findSoftCut(this.buffer, this.maxChunkChars);
        const piece = this.buffer.slice(0, cut).trim();
        this.buffer = this.buffer.slice(cut).trimStart();
        if (piece) {
          ready.push(piece);
        }
        continue;
      }

      break;
    }

    return ready;
  }

  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = '';
    return rest || null;
  }

  private findSentenceBoundary(text: string): number {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\n' && i >= this.minSentenceChars) {
        return i + 1;
      }
      if ((ch === '.' || ch === '!' || ch === '?') && i + 1 < text.length) {
        const next = text[i + 1];
        if ((next === ' ' || next === '\n' || next === '\t') && i + 1 >= this.minSentenceChars) {
          return i + 1;
        }
      }
    }
    return -1;
  }

  private findSoftCut(text: string, limit: number): number {
    const slice = text.slice(0, limit);
    const lastSpace = slice.lastIndexOf(' ');
    if (lastSpace >= Math.floor(limit * 0.5)) {
      return lastSpace;
    }
    return limit;
  }
}

export class AntigravityBridgeClient {
  private buildHeaders(config: AntigravityConfig, accept?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (accept) {
      headers.Accept = accept;
    }
    if (config.bridgeSecret.trim()) {
      headers.Authorization = `Bearer ${config.bridgeSecret.trim()}`;
    }
    return headers;
  }

  async sendMessage(params: {
    text: string;
    sender: string;
    config: AntigravityConfig;
    attachments?: AntigravityChatAttachment[];
    signal?: AbortSignal;
  }): Promise<AntigravityChatResult> {
    const { text, sender, config, attachments, signal: externalSignal } = params;
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error('Cannot send empty prompt to Antigravity CLI bridge.');
    }

    const endpoint = normalizeAntigravityEndpoint(config.endpoint);
    const timeoutMs = Math.min(300_000, Math.max(10_000, (config.timeoutSec || 90) * 1000));
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const startedAt = Date.now();

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: this.buildHeaders(config),
        signal: controller.signal,
        body: JSON.stringify({
          text: trimmed,
          sender,
          conversationId: config.conversationId.trim() || undefined,
          model: config.model.trim() || undefined,
          voiceSystemPrompt: config.voiceSystemPrompt.trim() || undefined,
          ...(attachments && attachments.length > 0 ? { attachments } : {})
        })
      });

      const bodyText = await res.text().catch(() => '');
      let parsed: BridgeChatResponse = {};
      try {
        parsed = bodyText ? (JSON.parse(bodyText) as BridgeChatResponse) : {};
      } catch {
        // Keep raw body text fallback
      }

      if (!res.ok) {
        const detail = parsed.error || bodyText.slice(0, 300) || res.statusText;
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Antigravity Bridge authentication failed (HTTP ${res.status}): ${detail}. Check that the Bridge Secret matches AGY_BRIDGE_SECRET on the host.`
          );
        }
        throw new Error(`Antigravity Bridge HTTP ${res.status}: ${detail}`);
      }

      const reply = (parsed.reply ?? parsed.text ?? '').trim();
      const outboundFiles = Array.isArray(parsed.outboundFiles)
        ? parsed.outboundFiles.filter(
            (f): f is AntigravityOutboundFile =>
              Boolean(f && typeof f.fileName === 'string' && typeof f.base64 === 'string' && f.base64)
          )
        : [];
      if (!reply && outboundFiles.length === 0) {
        throw new Error('Antigravity Bridge returned an empty reply.');
      }

      return {
        reply,
        conversationId:
          typeof parsed.conversationId === 'string' && parsed.conversationId.trim()
            ? parsed.conversationId.trim()
            : null,
        latencyMs: Date.now() - startedAt,
        ...(outboundFiles.length > 0 ? { outboundFiles } : {})
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        if (!timedOut && externalSignal?.aborted) {
          throw new Error('Antigravity Bridge turn was interrupted by user barge-in.');
        }
        throw new Error(
          `Antigravity Bridge timed out after ${Math.round(timeoutMs / 1000)}s waiting for agent response.`
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async sendMessageStream(
    params: {
      text: string;
      sender: string;
      config: AntigravityConfig;
      attachments?: AntigravityChatAttachment[];
      signal?: AbortSignal;
    },
    callbacks: AntigravityStreamCallbacks = {}
  ): Promise<AntigravityChatResult> {
    const { text, sender, config, attachments, signal: externalSignal } = params;
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error('Cannot send empty prompt to Antigravity CLI bridge.');
    }

    const streamEndpoint = deriveAntigravityStreamEndpoint(config.endpoint);
    const chatEndpoint = normalizeAntigravityEndpoint(config.endpoint);

    // If user pointed endpoint to a custom non-standard path that does not support /stream, use JSON mode
    if (streamEndpoint === chatEndpoint && !streamEndpoint.endsWith('/stream')) {
      const result = await this.sendMessage(params);
      callbacks.onDelta?.(result.reply);
      return result;
    }

    const timeoutMs = Math.min(300_000, Math.max(10_000, (config.timeoutSec || 90) * 1000));
    const maxTotalMs = Math.max(timeoutMs * 4, 900_000);
    const controller = new AbortController();
    let timedOut = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    };
    resetIdleTimer();
    const maxTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, maxTotalMs);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const startedAt = Date.now();

    try {
      const res = await fetch(streamEndpoint, {
        method: 'POST',
        headers: this.buildHeaders(config, 'application/x-ndjson'),
        signal: controller.signal,
        body: JSON.stringify({
          text: trimmed,
          sender,
          conversationId: config.conversationId.trim() || undefined,
          model: config.model.trim() || undefined,
          voiceSystemPrompt: config.voiceSystemPrompt.trim() || undefined,
          ...(attachments && attachments.length > 0 ? { attachments } : {})
        })
      });

      // Backwards compatibility with older host bridges that only expose /v1/chat
      if (res.status === 404) {
        if (idleTimer) clearTimeout(idleTimer);
        clearTimeout(maxTimer);
        const fallback = await this.sendMessage(params);
        callbacks.onDelta?.(fallback.reply);
        return fallback;
      }

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        let detail = bodyText.slice(0, 300) || res.statusText;
        try {
          const parsed = JSON.parse(bodyText) as { error?: string };
          if (parsed.error) detail = parsed.error;
        } catch {
          // Keep raw detail
        }
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Antigravity Bridge authentication failed (HTTP ${res.status}): ${detail}. Check that the Bridge Secret matches AGY_BRIDGE_SECRET on the host.`
          );
        }
        throw new Error(`Antigravity Bridge HTTP ${res.status}: ${detail}`);
      }

      if (!res.body) {
        const fallback = await this.sendMessage(params);
        callbacks.onDelta?.(fallback.reply);
        return fallback;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let lineBuf = '';
      let accumulated = '';
      let conversationId: string | null = null;
      let finalReply = '';
      let streamError: string | null = null;

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        let evt: BridgeStreamEvent;
        try {
          evt = JSON.parse(line) as BridgeStreamEvent;
        } catch {
          return;
        }

        if (evt.type === 'ping') {
          resetIdleTimer();
          callbacks.onPing?.();
        } else if (evt.type === 'init' && typeof evt.conversationId === 'string' && evt.conversationId.trim()) {
          resetIdleTimer();
          conversationId = evt.conversationId.trim();
          callbacks.onInit?.(conversationId);
        } else if (evt.type === 'delta' && typeof evt.text === 'string' && evt.text) {
          resetIdleTimer();
          accumulated += evt.text;
          callbacks.onDelta?.(evt.text);
        } else if (evt.type === 'tool' && typeof evt.name === 'string') {
          resetIdleTimer();
          callbacks.onTool?.(evt.name, evt.state || 'ACTIVE');
        } else if (evt.type === 'result') {
          resetIdleTimer();
          if (typeof evt.conversationId === 'string' && evt.conversationId.trim()) {
            conversationId = evt.conversationId.trim();
          }
          if (typeof evt.reply === 'string' && evt.reply.trim()) {
            finalReply = evt.reply.trim();
          }
        } else if (evt.type === 'error') {
          streamError = evt.error || 'Antigravity Bridge stream returned an error.';
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        lineBuf += decoder.decode(value, { stream: true });
        let nl = lineBuf.indexOf('\n');
        while (nl >= 0) {
          processLine(lineBuf.slice(0, nl));
          lineBuf = lineBuf.slice(nl + 1);
          nl = lineBuf.indexOf('\n');
        }
      }

      lineBuf += decoder.decode();
      if (lineBuf.trim()) {
        processLine(lineBuf);
      }

      if (streamError) {
        throw new Error(streamError);
      }

      const reply = (finalReply || accumulated).trim();
      if (!reply) {
        throw new Error('Antigravity Bridge returned an empty reply.');
      }

      return {
        reply,
        conversationId,
        latencyMs: Date.now() - startedAt
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        if (!timedOut && externalSignal?.aborted) {
          throw new Error('Antigravity Bridge turn was interrupted by user barge-in.');
        }
        throw new Error(
          `Antigravity Bridge timed out after ${Math.round(timeoutMs / 1000)}s waiting for agent response.`
        );
      }
      throw err;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async resetSession(config: AntigravityConfig): Promise<void> {
    if (!config.endpoint.trim()) return;
    const resetUrl = deriveAntigravityResetEndpoint(config.endpoint);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await fetch(resetUrl, {
        method: 'POST',
        headers: this.buildHeaders(config),
        signal: controller.signal
      });
    } catch {
      // Best-effort remote reset
    } finally {
      clearTimeout(timer);
    }
  }

  async startBackgroundJob(params: {
    task: string;
    sender: string;
    config: AntigravityConfig;
    voiceSystemPrompt?: string;
    isolated?: boolean;
    source?: 'background_job' | 'subagent';
  }): Promise<AntigravityJobInfo> {
    const url = deriveAntigravityJobsEndpoint(params.config.endpoint);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: this.buildHeaders(params.config),
        signal: controller.signal,
        body: JSON.stringify({
          task: params.task.trim(),
          sender: params.sender,
          model: params.config.model.trim() || undefined,
          voiceSystemPrompt:
            (params.voiceSystemPrompt ?? params.config.voiceSystemPrompt).trim() || undefined,
          isolated: params.isolated === true ? true : undefined,
          source: params.source
        })
      });
      const body = (await res.json().catch(() => ({}))) as {
        job?: AntigravityJobInfo;
        error?: string;
      };
      if (!res.ok || !body.job) {
        throw new Error(body.error || `Antigravity Bridge job start failed (HTTP ${res.status}).`);
      }
      return body.job;
    } finally {
      clearTimeout(timer);
    }
  }

  async cancelJob(config: AntigravityConfig, jobId: string): Promise<AntigravityJobInfo> {
    const url = `${deriveAntigravityJobsEndpoint(config.endpoint, jobId)}/cancel`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: this.buildHeaders(config),
        signal: controller.signal
      });
      const body = (await res.json().catch(() => ({}))) as {
        job?: AntigravityJobInfo;
        error?: string;
      };
      if (!res.ok || !body.job) {
        throw new Error(body.error || `Antigravity Bridge job cancel failed (HTTP ${res.status}).`);
      }
      return body.job;
    } finally {
      clearTimeout(timer);
    }
  }

  async listJobs(config: AntigravityConfig, jobId?: string): Promise<AntigravityJobInfo[]> {
    const url = deriveAntigravityJobsEndpoint(config.endpoint, jobId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: this.buildHeaders(config),
        signal: controller.signal
      });
      const body = (await res.json().catch(() => ({}))) as {
        jobs?: AntigravityJobInfo[];
        job?: AntigravityJobInfo;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error || `Antigravity Bridge job lookup failed (HTTP ${res.status}).`);
      }
      if (body.job) return [body.job];
      return Array.isArray(body.jobs) ? body.jobs : [];
    } finally {
      clearTimeout(timer);
    }
  }

  async getMonitorSnapshot(config: AntigravityConfig): Promise<AntigravityMonitorSnapshot> {
    const monitorUrl = deriveAntigravityMonitorEndpoint(config.endpoint);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(monitorUrl, {
        method: 'GET',
        headers: this.buildHeaders(config),
        signal: controller.signal
      });
      if (res.status === 404) {
        const jobs = await this.listJobs(config);
        return {
          bridgeReachable: true,
          bridgeError: null,
          session: {
            alive: true,
            busy: false,
            conversationId: config.conversationId || null,
            activeTool: null,
            activeSince: null
          },
          jobs,
          events: [],
          updatedAt: Date.now()
        };
      }
      const body = (await res.json().catch(() => ({}))) as {
        session?: AntigravitySessionMonitor;
        jobs?: AntigravityJobInfo[];
        events?: AntigravityMonitorEvent[];
        updatedAt?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error || `Antigravity Bridge monitor failed (HTTP ${res.status}).`);
      }
      return {
        bridgeReachable: true,
        bridgeError: null,
        session: body.session ?? {
          alive: false,
          busy: false,
          conversationId: config.conversationId || null,
          activeTool: null,
          activeSince: null
        },
        jobs: Array.isArray(body.jobs) ? body.jobs : [],
        events: Array.isArray(body.events) ? body.events : [],
        updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now()
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestMcp(
    config: AntigravityConfig,
    url: string,
    init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; timeoutMs?: number }
  ): Promise<McpServerListResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 20_000);
    try {
      const res = await fetch(url, {
        method: init.method,
        headers: this.buildHeaders(config),
        signal: controller.signal,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
      });
      const body = (await res.json().catch(() => ({}))) as {
        servers?: McpServerInfo[];
        updatedAt?: number;
        error?: string;
      };
      if (res.status === 404 && !body.error) {
        throw new Error(
          'Antigravity host bridge does not expose /v1/mcp yet. Update and restart scripts/agy-bridge.ts on the host.'
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `Antigravity Bridge authentication failed (HTTP ${res.status}): ${body.error || 'Unauthorized'}. Check that the Bridge Secret matches AGY_BRIDGE_SECRET on the host.`
        );
      }
      if (!res.ok) {
        throw new Error(body.error || `Antigravity Bridge MCP request failed (HTTP ${res.status}).`);
      }
      return {
        bridgeReachable: true,
        bridgeError: null,
        servers: Array.isArray(body.servers) ? body.servers : [],
        updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now()
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Timed out waiting for Antigravity Bridge MCP response.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async listMcpServers(config: AntigravityConfig): Promise<McpServerListResponse> {
    const url = deriveAntigravityMcpEndpoint(config.endpoint);
    return this.requestMcp(config, url, { method: 'GET', timeoutMs: 15_000 });
  }

  async addMcpServer(
    config: AntigravityConfig,
    input: McpServerCreateInput
  ): Promise<McpServerListResponse> {
    const url = deriveAntigravityMcpEndpoint(config.endpoint);
    return this.requestMcp(config, url, { method: 'POST', body: input, timeoutMs: 20_000 });
  }

  async removeMcpServer(config: AntigravityConfig, name: string): Promise<McpServerListResponse> {
    const url = deriveAntigravityMcpEndpoint(config.endpoint, name);
    return this.requestMcp(config, url, { method: 'DELETE', timeoutMs: 20_000 });
  }

  async toggleMcpServer(
    config: AntigravityConfig,
    name: string,
    enabled: boolean
  ): Promise<McpServerListResponse> {
    const url = deriveAntigravityMcpEndpoint(config.endpoint, name, 'toggle');
    return this.requestMcp(config, url, {
      method: 'POST',
      body: { enabled },
      timeoutMs: 20_000
    });
  }

  private async requestSkills(
    config: AntigravityConfig,
    url: string,
    init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; timeoutMs?: number }
  ): Promise<GeminiSkillListResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 20_000);
    try {
      const res = await fetch(url, {
        method: init.method,
        headers: this.buildHeaders(config),
        signal: controller.signal,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
      });
      const body = (await res.json().catch(() => ({}))) as {
        skills?: GeminiSkillInfo[];
        globalDir?: string;
        workspaceDir?: string;
        updatedAt?: number;
        error?: string;
      };
      if (res.status === 404 && !body.error) {
        throw new Error(
          'Antigravity host bridge does not expose /v1/skills yet. Update and restart scripts/agy-bridge.ts on the host.'
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `Antigravity Bridge authentication failed (HTTP ${res.status}): ${body.error || 'Unauthorized'}. Check that the Bridge Secret matches AGY_BRIDGE_SECRET on the host.`
        );
      }
      if (!res.ok) {
        throw new Error(body.error || `Antigravity Bridge Skills request failed (HTTP ${res.status}).`);
      }
      return {
        bridgeReachable: true,
        bridgeError: null,
        globalDir: typeof body.globalDir === 'string' ? body.globalDir : '',
        workspaceDir: typeof body.workspaceDir === 'string' ? body.workspaceDir : '',
        skills: Array.isArray(body.skills) ? body.skills : [],
        updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now()
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Timed out waiting for Antigravity Bridge Skills response.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async listSkills(config: AntigravityConfig): Promise<GeminiSkillListResponse> {
    const url = deriveAntigravitySkillsEndpoint(config.endpoint);
    return this.requestSkills(config, url, { method: 'GET', timeoutMs: 15_000 });
  }

  async saveSkill(
    config: AntigravityConfig,
    input: GeminiSkillSaveInput
  ): Promise<GeminiSkillListResponse> {
    const url = deriveAntigravitySkillsEndpoint(config.endpoint);
    return this.requestSkills(config, url, { method: 'POST', body: input, timeoutMs: 20_000 });
  }

  async removeSkill(
    config: AntigravityConfig,
    name: string,
    scope: GeminiSkillScope
  ): Promise<GeminiSkillListResponse> {
    const url = deriveAntigravitySkillsEndpoint(config.endpoint, name, scope);
    return this.requestSkills(config, url, { method: 'DELETE', timeoutMs: 20_000 });
  }

  private async requestTerminal(
    config: AntigravityConfig,
    action: string,
    init: { method: 'GET' | 'POST'; body?: unknown; timeoutMs?: number }
  ): Promise<TerminalStatusSnapshot> {
    const url = deriveAntigravityTerminalEndpoint(config.endpoint, action);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
    try {
      const res = await fetch(url, {
        method: init.method,
        headers: this.buildHeaders(config),
        signal: controller.signal,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
      });
      const body = (await res.json().catch(() => ({}))) as Partial<TerminalStatusSnapshot> & {
        error?: string;
      };
      if (res.status === 404 && !body.error) {
        throw new Error(
          'Antigravity host bridge does not expose /v1/terminal yet. Update and restart scripts/agy-bridge.ts.'
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `Antigravity Bridge authentication failed (HTTP ${res.status}): ${body.error || 'Unauthorized'}.`
        );
      }
      if (!res.ok) {
        throw new Error(body.error || `Terminal request failed (HTTP ${res.status}).`);
      }
      return {
        bridgeReachable: true,
        bridgeError: null,
        running: Boolean(body.running),
        mode: body.mode ?? null,
        command: body.command ?? null,
        pid: body.pid ?? null,
        startedAt: body.startedAt ?? null,
        exitCode: body.exitCode ?? null,
        authUrl: body.authUrl ?? null,
        geminiBinAvailable: Boolean(body.geminiBinAvailable),
        agyBinAvailable: Boolean(body.agyBinAvailable),
        output: typeof body.output === 'string' ? body.output : '',
        updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now()
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Timed out waiting for sandbox terminal response.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async getTerminalStatus(config: AntigravityConfig): Promise<TerminalStatusSnapshot> {
    return this.requestTerminal(config, 'status', { method: 'GET', timeoutMs: 10_000 });
  }

  async startTerminal(
    config: AntigravityConfig,
    mode: TerminalSessionMode,
    command?: string,
    cols?: number,
    rows?: number
  ): Promise<TerminalStatusSnapshot> {
    return this.requestTerminal(config, 'start', {
      method: 'POST',
      body: {
        mode,
        ...(command ? { command } : {}),
        ...(typeof cols === 'number' ? { cols } : {}),
        ...(typeof rows === 'number' ? { rows } : {})
      },
      timeoutMs: 15_000
    });
  }

  async resizeTerminal(
    config: AntigravityConfig,
    cols: number,
    rows: number
  ): Promise<{ ok: boolean; cols: number; rows: number }> {
    const url = deriveAntigravityTerminalEndpoint(config.endpoint, 'resize');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: this.buildHeaders(config),
        signal: controller.signal,
        body: JSON.stringify({ cols, rows })
      });
      if (!res.ok) {
        return { ok: false, cols, rows };
      }
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        cols?: number;
        rows?: number;
      };
      return {
        ok: body.ok !== false,
        cols: typeof body.cols === 'number' ? body.cols : cols,
        rows: typeof body.rows === 'number' ? body.rows : rows
      };
    } catch {
      return { ok: false, cols, rows };
    } finally {
      clearTimeout(timer);
    }
  }

  getTerminalStreamRequest(config: AntigravityConfig): {
    url: string;
    headers: Record<string, string>;
  } {
    const headers: Record<string, string> = {
      Accept: 'text/event-stream'
    };
    if (config.bridgeSecret.trim()) {
      headers.Authorization = `Bearer ${config.bridgeSecret.trim()}`;
    }
    return {
      url: deriveAntigravityTerminalEndpoint(config.endpoint, 'stream'),
      headers
    };
  }

  async sendTerminalInput(config: AntigravityConfig, data: string): Promise<TerminalStatusSnapshot> {
    return this.requestTerminal(config, 'input', {
      method: 'POST',
      body: { data },
      timeoutMs: 10_000
    });
  }

  async stopTerminal(config: AntigravityConfig): Promise<TerminalStatusSnapshot> {
    return this.requestTerminal(config, 'stop', { method: 'POST', body: {}, timeoutMs: 10_000 });
  }

  async clearTerminalOutput(config: AntigravityConfig): Promise<TerminalStatusSnapshot> {
    return this.requestTerminal(config, 'clear', { method: 'POST', body: {}, timeoutMs: 10_000 });
  }

  async fetchCodeGraph(config: AntigravityConfig, rescan = false): Promise<CodeGraphSnapshot> {
    const url = deriveAntigravityGraphEndpoint(config.endpoint, rescan);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch(url, {
        method: rescan ? 'POST' : 'GET',
        headers: this.buildHeaders(config),
        signal: controller.signal,
        ...(rescan ? { body: '{}' } : {})
      });
      const body = (await res.json().catch(() => ({}))) as Partial<CodeGraphSnapshot> & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error || `Graph request failed (HTTP ${res.status}).`);
      }
      return {
        source: body.source === 'graphify_json' ? 'graphify_json' : 'builtin_scanner',
        workspaceDir: body.workspaceDir || '',
        scannedAt: typeof body.scannedAt === 'number' ? body.scannedAt : Date.now(),
        nodes: Array.isArray(body.nodes) ? body.nodes : [],
        edges: Array.isArray(body.edges) ? body.edges : [],
        groups: Array.isArray(body.groups) ? body.groups : []
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
