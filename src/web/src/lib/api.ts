import type {
  ActivityLogEntry,
  AntigravityJobInfo,
  AntigravityMonitorSnapshot,
  AgentMemoryEntry,
  BridgeSnapshot,
  CodeGraphSnapshot,
  F5TtsHealthSnapshot,
  F5TtsVoiceProfile,
  FileManagerListResponse,
  GeminiSkillListResponse,
  GeminiSkillSaveInput,
  GeminiSkillScope,
  ManagedFileEntry,
  MaskedAppConfig,
  McpServerCreateInput,
  McpServerListResponse,
  MemoryCategory,
  ScheduleCreateInput,
  ScheduleListResponse,
  ScheduleRunStatus,
  ScheduleUpdateInput,
  ScheduledJobEntry,
  SmartScheduleParseResult,
  TelegramRecentChat,
  TerminalSessionMode,
  TerminalStatusSnapshot,
  VaultCategory,
  VaultEntryMasked,
  VoiceIdentificationResult,
  VoiceIdentityConfig,
  VoiceIdentityEngine,
  VoiceProfileRole,
  VoiceProfilesListResponse,
  VoiceProfileSummary,
  WhatsAppContact
} from '../../../shared/types.js';

export interface StatusResponse extends BridgeSnapshot {
  ffmpeg: boolean;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {})
    }
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string; retryAfterSec?: number } & T;
  if (!res.ok) {
    const headerRetry = Number(res.headers.get('Retry-After'));
    const retryAfterSec =
      typeof data.retryAfterSec === 'number'
        ? data.retryAfterSec
        : Number.isFinite(headerRetry) && headerRetry > 0
          ? headerRetry
          : undefined;
    throw new ApiError(data.error || `Request failed with HTTP ${res.status}`, res.status, retryAfterSec);
  }
  return data;
}

export const api = {
  checkAuth: () => requestJson<{ authenticated: boolean }>('/api/auth/me'),
  login: (password: string) =>
    requestJson<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password })
    }),
  logout: () =>
    requestJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify({})
    }),
  getStatus: () => requestJson<StatusResponse>('/api/status'),
  getConfig: () => requestJson<MaskedAppConfig>('/api/config'),
  saveZello: (payload: Record<string, unknown>) =>
    requestJson<MaskedAppConfig>('/api/config/zello', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  saveWhatsApp: (payload: Record<string, unknown>) =>
    requestJson<MaskedAppConfig>('/api/config/whatsapp', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  saveTelegram: (payload: Record<string, unknown>) =>
    requestJson<MaskedAppConfig>('/api/config/telegram', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  saveAntigravity: (payload: Record<string, unknown>) =>
    requestJson<MaskedAppConfig>('/api/config/antigravity', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  getAntigravityMonitor: () =>
    requestJson<AntigravityMonitorSnapshot>('/api/antigravity/monitor'),
  cancelAntigravityJob: (jobId: string) =>
    requestJson<{ job: AntigravityJobInfo }>(
      `/api/antigravity/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' }
    ),
  resetAntigravitySession: () =>
    requestJson<MaskedAppConfig>('/api/antigravity/reset-session', {
      method: 'POST',
      body: '{}'
    }),
  autoConnectSandbox: () =>
    requestJson<{ config: MaskedAppConfig; terminalStatus: TerminalStatusSnapshot }>(
      '/api/antigravity/auto-connect',
      {
        method: 'POST',
        body: '{}'
      }
    ),
  listMcpServers: () => requestJson<McpServerListResponse>('/api/antigravity/mcp'),
  addMcpServer: (payload: McpServerCreateInput) =>
    requestJson<McpServerListResponse>('/api/antigravity/mcp', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  removeMcpServer: (name: string) =>
    requestJson<McpServerListResponse>(`/api/antigravity/mcp/${encodeURIComponent(name)}`, {
      method: 'DELETE'
    }),
  toggleMcpServer: (name: string, enabled: boolean) =>
    requestJson<McpServerListResponse>(`/api/antigravity/mcp/${encodeURIComponent(name)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled })
    }),
  listGeminiSkills: () => requestJson<GeminiSkillListResponse>('/api/antigravity/skills'),
  saveGeminiSkill: (payload: GeminiSkillSaveInput) =>
    requestJson<GeminiSkillListResponse>('/api/antigravity/skills', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  removeGeminiSkill: (name: string, scope: GeminiSkillScope) =>
    requestJson<GeminiSkillListResponse>(
      `/api/antigravity/skills/${encodeURIComponent(name)}?scope=${encodeURIComponent(scope)}`,
      { method: 'DELETE' }
    ),
  getTerminalStatus: () => requestJson<TerminalStatusSnapshot>('/api/antigravity/terminal/status'),
  startTerminal: (mode: TerminalSessionMode, command?: string, cols?: number, rows?: number) =>
    requestJson<TerminalStatusSnapshot>('/api/antigravity/terminal/start', {
      method: 'POST',
      body: JSON.stringify({
        mode,
        ...(command ? { command } : {}),
        ...(typeof cols === 'number' ? { cols } : {}),
        ...(typeof rows === 'number' ? { rows } : {})
      })
    }),
  resizeTerminal: (cols: number, rows: number) =>
    requestJson<{ ok: boolean; cols: number; rows: number }>('/api/antigravity/terminal/resize', {
      method: 'POST',
      body: JSON.stringify({ cols, rows })
    }),
  sendTerminalInput: (data: string) =>
    requestJson<TerminalStatusSnapshot>('/api/antigravity/terminal/input', {
      method: 'POST',
      body: JSON.stringify({ data })
    }),
  stopTerminal: () =>
    requestJson<TerminalStatusSnapshot>('/api/antigravity/terminal/stop', {
      method: 'POST',
      body: '{}'
    }),
  clearTerminal: () =>
    requestJson<TerminalStatusSnapshot>('/api/antigravity/terminal/clear', {
      method: 'POST',
      body: '{}'
    }),
  getCodeGraph: () => requestJson<CodeGraphSnapshot>('/api/graph'),
  scanCodeGraph: () =>
    requestJson<CodeGraphSnapshot>('/api/graph/scan', {
      method: 'POST',
      body: '{}'
    }),
  testAntigravity: (text: string, speakToZello: boolean) =>
    requestJson<{
      reply: string;
      conversationId: string | null;
      latencyMs: number;
      audioBase64?: string;
      contentType?: string;
      toolCalls?: Array<{ name: string; args: Record<string, unknown>; result: unknown }>;
    }>('/api/test/antigravity', {
      method: 'POST',
      body: JSON.stringify({ text, speakToZello })
    }),
  saveSoul: (payload: Record<string, unknown>) =>
    requestJson<MaskedAppConfig>('/api/config/soul', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  previewSoulPrompt: () => requestJson<{ compiledPrompt: string }>('/api/soul/preview'),
  listMemories: (q = '', category?: MemoryCategory | '') => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (category) params.set('category', category);
    const qs = params.toString();
    return requestJson<{ items: AgentMemoryEntry[] }>(`/api/memory${qs ? `?${qs}` : ''}`);
  },
  createMemory: (payload: Record<string, unknown>) =>
    requestJson<{ item: AgentMemoryEntry }>('/api/memory', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateMemory: (id: number, payload: Record<string, unknown>) =>
    requestJson<{ item: AgentMemoryEntry }>(`/api/memory/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  deleteMemory: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/memory/${id}`, {
      method: 'DELETE'
    }),
  listVault: (q = '', category?: VaultCategory | '') => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (category) params.set('category', category);
    const qs = params.toString();
    return requestJson<{ items: VaultEntryMasked[] }>(`/api/vault${qs ? `?${qs}` : ''}`);
  },
  createVaultEntry: (payload: Record<string, unknown>) =>
    requestJson<{ item: VaultEntryMasked }>('/api/vault', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateVaultEntry: (id: number, payload: Record<string, unknown>) =>
    requestJson<{ item: VaultEntryMasked }>(`/api/vault/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  deleteVaultEntry: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/vault/${id}`, {
      method: 'DELETE'
    }),
  saveStt: (payload: Record<string, unknown>) =>
    requestJson<MaskedAppConfig>('/api/config/stt', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  saveVoiceIdentity: (payload: VoiceIdentityConfig) =>
    requestJson<MaskedAppConfig>('/api/config/voice-identity', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  listVoiceProfiles: () => requestJson<VoiceProfilesListResponse>('/api/voice-profiles'),
  prepareVoiceModel: () =>
    requestJson<VoiceProfilesListResponse>('/api/voice-profiles/prepare-model', {
      method: 'POST',
      body: '{}'
    }),
  enrollVoiceProfile: (input: {
    file: File;
    name?: string;
    role?: VoiceProfileRole;
    profileId?: number;
  }) => {
    const form = new FormData();
    if (input.name !== undefined) form.append('name', input.name);
    if (input.role !== undefined) form.append('role', input.role);
    if (input.profileId !== undefined) form.append('profileId', String(input.profileId));
    form.append('file', input.file, input.file.name);
    return requestJson<{ profile: VoiceProfileSummary; engine: VoiceIdentityEngine }>(
      '/api/voice-profiles/enroll',
      {
        method: 'POST',
        body: form
      }
    );
  },
  identifyVoiceProfile: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return requestJson<VoiceIdentificationResult>('/api/voice-profiles/identify', {
      method: 'POST',
      body: form
    });
  },
  updateVoiceProfile: (id: number, patch: { name?: string; role?: VoiceProfileRole }) =>
    requestJson<{ profile: VoiceProfileSummary }>(`/api/voice-profiles/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    }),
  mergeVoiceProfile: (sourceId: number, targetProfileId: number) =>
    requestJson<{ profile: VoiceProfileSummary }>(`/api/voice-profiles/${sourceId}/merge`, {
      method: 'POST',
      body: JSON.stringify({ targetProfileId })
    }),
  deleteVoiceProfile: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/voice-profiles/${id}`, {
      method: 'DELETE'
    }),
  voiceProfileSampleUrl: (id: number, version = 0) =>
    `/api/voice-profiles/${id}/sample${version ? `?v=${version}` : ''}`,
  saveTts: (payload: Record<string, unknown>) =>
    requestJson<MaskedAppConfig>('/api/config/tts', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  getF5TtsHealth: () =>
    requestJson<{ reachable: boolean; baseUrl: string; health: F5TtsHealthSnapshot }>(
      '/api/tts/f5/health'
    ),
  listF5TtsVoices: () =>
    requestJson<{ baseUrl: string; items: F5TtsVoiceProfile[] }>('/api/tts/f5/voices'),
  createF5TtsVoice: (input: {
    file: File;
    name: string;
    refText: string;
    language: 'id' | 'en';
    description?: string;
    defaultSpeed?: number;
    defaultNfeStep?: number;
    defaultCfgStrength?: number;
    autoTranscribe?: boolean;
  }) => {
    const form = new FormData();
    form.append('name', input.name);
    form.append('refText', input.refText);
    form.append('language', input.language);
    if (input.description !== undefined) form.append('description', input.description);
    if (input.defaultSpeed !== undefined) form.append('defaultSpeed', String(input.defaultSpeed));
    if (input.defaultNfeStep !== undefined) form.append('defaultNfeStep', String(input.defaultNfeStep));
    if (input.defaultCfgStrength !== undefined) {
      form.append('defaultCfgStrength', String(input.defaultCfgStrength));
    }
    if (input.autoTranscribe) form.append('autoTranscribe', 'true');
    form.append('file', input.file, input.file.name);
    return requestJson<{ voice: F5TtsVoiceProfile }>('/api/tts/f5/voices', {
      method: 'POST',
      body: form
    });
  },
  updateF5TtsVoice: (
    id: string,
    patch: Partial<{
      name: string;
      language: 'id' | 'en';
      refText: string;
      description: string;
      defaultSpeed: number;
      defaultNfeStep: number;
      defaultCfgStrength: number;
    }>
  ) =>
    requestJson<{ voice: F5TtsVoiceProfile }>(`/api/tts/f5/voices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    }),
  deleteF5TtsVoice: (id: string) =>
    requestJson<{ ok: boolean; deletedId: string }>(
      `/api/tts/f5/voices/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  f5TtsVoiceSampleUrl: (id: string, version = 0) =>
    `/api/tts/f5/voices/${encodeURIComponent(id)}/sample${version ? `?v=${version}` : ''}`,
  previewF5TtsVoice: (payload: {
    voice: string;
    text: string;
    language?: 'auto' | 'id' | 'en';
    speed?: number;
    nfeStep?: number;
    cfgStrength?: number;
    removeSilence?: boolean;
  }) =>
    requestJson<{
      audioBase64: string;
      contentType: string;
      latencyMs: number;
      rtf: number | null;
      modelUsed: string | null;
      voiceSlug: string;
    }>('/api/tts/f5/preview', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  reconnectZello: () =>
    requestJson<BridgeSnapshot>('/api/zello/reconnect', { method: 'POST', body: '{}' }),
  disconnectZello: () =>
    requestJson<BridgeSnapshot>('/api/zello/disconnect', { method: 'POST', body: '{}' }),
  reconnectWhatsApp: () =>
    requestJson<BridgeSnapshot>('/api/whatsapp/reconnect', { method: 'POST', body: '{}' }),
  resetWhatsApp: () =>
    requestJson<BridgeSnapshot>('/api/whatsapp/reset', { method: 'POST', body: '{}' }),
  reconnectTelegram: () =>
    requestJson<BridgeSnapshot>('/api/telegram/reconnect', { method: 'POST', body: '{}' }),
  disconnectTelegram: () =>
    requestJson<BridgeSnapshot>('/api/telegram/disconnect', { method: 'POST', body: '{}' }),
  listTelegramChats: () =>
    requestJson<{ items: TelegramRecentChat[] }>('/api/telegram/chats'),
  searchWhatsAppContacts: (q = '') =>
    requestJson<{ items: WhatsAppContact[] }>(
      `/api/whatsapp/contacts?limit=50&q=${encodeURIComponent(q)}`
    ),
  getLogs: (status?: string) =>
    requestJson<{ items: ActivityLogEntry[] }>(
      status ? `/api/logs?limit=150&status=${encodeURIComponent(status)}` : '/api/logs?limit=150'
    ),
  clearLogs: () => requestJson<{ ok: boolean }>('/api/logs', { method: 'DELETE' }),
  testStt: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return requestJson<{ text: string; latencyMs: number }>('/api/test/stt', {
      method: 'POST',
      body: form
    });
  },
  testTts: (text: string, broadcastToZello: boolean) =>
    requestJson<{
      cleanedText: string;
      audioBase64: string;
      contentType: string;
      latencyMs: number;
      broadcastedMs: number | null;
    }>('/api/test/tts', {
      method: 'POST',
      body: JSON.stringify({ text, broadcastToZello })
    }),
  testWhatsApp: (text: string) =>
    requestJson<{ messageId: string; targetJid: string }>('/api/test/whatsapp', {
      method: 'POST',
      body: JSON.stringify({ text })
    }),
  testTelegram: (text: string) =>
    requestJson<{ messageId: string; targetChatId: string }>('/api/test/telegram', {
      method: 'POST',
      body: JSON.stringify({ text })
    }),
  listFiles: (folderPath = '', q = '') => {
    const params = new URLSearchParams();
    if (folderPath) params.set('path', folderPath);
    if (q.trim()) params.set('q', q.trim());
    const qs = params.toString();
    return requestJson<FileManagerListResponse>(`/api/files${qs ? `?${qs}` : ''}`);
  },
  createFolder: (parentPath: string, name: string) =>
    requestJson<{ ok: boolean; folder: ManagedFileEntry }>('/api/files/folder', {
      method: 'POST',
      body: JSON.stringify({ parentPath, name })
    }),
  uploadFiles: (folderPath: string, files: File[]) => {
    const form = new FormData();
    for (const file of files) {
      form.append('file', file, file.name);
    }
    const qs = folderPath ? `?path=${encodeURIComponent(folderPath)}` : '';
    return requestJson<{
      ok: boolean;
      uploaded: ManagedFileEntry[];
      list: FileManagerListResponse;
    }>(`/api/files/upload${qs}`, {
      method: 'POST',
      body: form
    });
  },
  moveFile: (sourcePath: string, destinationPath: string) =>
    requestJson<{ ok: boolean; entry: ManagedFileEntry }>('/api/files/move', {
      method: 'POST',
      body: JSON.stringify({ sourcePath, destinationPath })
    }),
  deleteFile: (targetPath: string) =>
    requestJson<{ ok: boolean; deletedPath: string }>(
      `/api/files?path=${encodeURIComponent(targetPath)}`,
      { method: 'DELETE' }
    ),
  fileDownloadUrl: (targetPath: string, inline = false) =>
    `/api/files/download?path=${encodeURIComponent(targetPath)}${inline ? '&inline=1' : ''}`,
  sendFileToWhatsApp: (targetPath: string, caption?: string) =>
    requestJson<{
      ok: boolean;
      messageId: string;
      targetJid: string;
      fileName: string;
      sizeBytes: number;
    }>('/api/files/send-whatsapp', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath, ...(caption ? { caption } : {}) })
    }),
  sendFileToTelegram: (targetPath: string, caption?: string) =>
    requestJson<{
      ok: boolean;
      messageId: string;
      targetChatId: string;
      fileName: string;
      sizeBytes: number;
    }>('/api/files/send-telegram', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath, ...(caption ? { caption } : {}) })
    }),
  listSchedules: (kind: 'all' | 'reminder' | 'cron' = 'all') =>
    requestJson<ScheduleListResponse>(
      `/api/schedules?kind=${encodeURIComponent(kind)}&limit=50`
    ),
  parseSmartSchedule: (text: string, timezone?: string) =>
    requestJson<{ parsed: SmartScheduleParseResult }>('/api/schedules/parse', {
      method: 'POST',
      body: JSON.stringify({ text, ...(timezone ? { timezone } : {}) })
    }),
  createSchedule: (payload: ScheduleCreateInput) =>
    requestJson<{ schedule: ScheduledJobEntry }>('/api/schedules', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateSchedule: (id: number, payload: ScheduleUpdateInput) =>
    requestJson<{ schedule: ScheduledJobEntry }>(`/api/schedules/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  runScheduleNow: (id: number) =>
    requestJson<{
      ok: boolean;
      schedule: ScheduledJobEntry;
      status: ScheduleRunStatus;
      summary: string;
      errorMessage?: string | null;
    }>(`/api/schedules/${id}/run`, { method: 'POST', body: '{}' }),
  snoozeSchedule: (id: number, minutes: number) =>
    requestJson<{ schedule: ScheduledJobEntry }>(`/api/schedules/${id}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ minutes })
    }),
  deleteSchedule: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/schedules/${id}`, { method: 'DELETE' })
};

export function subscribeEvents(handlers: {
  onSnapshot: (snap: BridgeSnapshot) => void;
  onLog: (entry: ActivityLogEntry) => void;
  onError?: () => void;
}): () => void {
  const es = new EventSource('/api/events', { withCredentials: true });

  es.addEventListener('snapshot', (ev) => {
    try {
      handlers.onSnapshot(JSON.parse((ev as MessageEvent).data) as BridgeSnapshot);
    } catch {
      // Ignore parse errors
    }
  });

  es.addEventListener('log', (ev) => {
    try {
      handlers.onLog(JSON.parse((ev as MessageEvent).data) as ActivityLogEntry);
    } catch {
      // Ignore parse errors
    }
  });

  es.onerror = () => {
    handlers.onError?.();
  };

  return () => {
    es.close();
  };
}
