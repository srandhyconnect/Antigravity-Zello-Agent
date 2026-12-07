export type ServiceState =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'needs_qr'
  | 'disconnected'
  | 'unconfigured'
  | 'error';

export interface MaskedSecret {
  configured: boolean;
  masked: string;
}

export interface ZelloConfig {
  enabled: boolean;
  mode: 'consumer' | 'work';
  endpoint: string;
  username: string;
  password: string;
  channel: string;
  issuer: string;
  privateKey: string;
  authToken: string;
  allowedSpeakers: string;
  minInboundMs: number;
  maxInboundSeconds: number;
}

export interface MaskedZelloConfig {
  enabled: boolean;
  mode: 'consumer' | 'work';
  endpoint: string;
  username: string;
  password: MaskedSecret;
  channel: string;
  issuer: string;
  privateKey: MaskedSecret;
  authToken: MaskedSecret;
  allowedSpeakers: string;
  minInboundMs: number;
  maxInboundSeconds: number;
}

export type WhatsAppReplyMode = 'same_chat' | 'fixed_target' | 'zello_only';

export interface WhatsAppConfig {
  enabled: boolean;
  targetJid: string;
  allowedSenders: string;
  allowSelfChat: boolean;
  commandPrefix: string;
  replyMode: WhatsAppReplyMode;
  speakRepliesToZello: boolean;
  allowVoiceOverrides: boolean;
  notifyJobsToWhatsApp: boolean;
}

export type TelegramReplyMode = 'same_chat' | 'fixed_target' | 'zello_only';

export interface TelegramConfig {
  enabled: boolean;
  botToken: string;
  apiBaseUrl: string;
  targetChatId: string;
  allowedChatIds: string;
  commandPrefix: string;
  replyMode: TelegramReplyMode;
  speakRepliesToZello: boolean;
  allowVoiceOverrides: boolean;
  transcribeVoiceNotes: boolean;
  mirrorZelloToTelegram: boolean;
  notifyJobsToTelegram: boolean;
}

export interface MaskedTelegramConfig {
  enabled: boolean;
  botToken: MaskedSecret;
  apiBaseUrl: string;
  targetChatId: string;
  allowedChatIds: string;
  commandPrefix: string;
  replyMode: TelegramReplyMode;
  speakRepliesToZello: boolean;
  allowVoiceOverrides: boolean;
  transcribeVoiceNotes: boolean;
  mirrorZelloToTelegram: boolean;
  notifyJobsToTelegram: boolean;
}

export interface TelegramRecentChat {
  chatId: string;
  chatType: string;
  title: string;
  username: string | null;
  lastText: string | null;
  authorized: boolean;
  lastSeenAt: number;
}

export type AntigravityVoiceMode = 'pipeline' | 'gemini_live_agent';

export interface AntigravityConfig {
  enabled: boolean;
  voiceMode: AntigravityVoiceMode;
  endpoint: string;
  bridgeSecret: string;
  conversationId: string;
  model: string;
  voiceSystemPrompt: string;
  timeoutSec: number;
  disableWhatsAppWhenActive: boolean;
  geminiLiveApiKey: string;
  geminiLiveBaseUrl: string;
  geminiLiveModel: string;
  geminiLiveVoice: string;
  enableAsyncCodingTasks: boolean;
  notifyOnTaskComplete: boolean;
}

export interface MaskedAntigravityConfig {
  enabled: boolean;
  voiceMode: AntigravityVoiceMode;
  endpoint: string;
  bridgeSecret: MaskedSecret;
  conversationId: string;
  model: string;
  voiceSystemPrompt: string;
  timeoutSec: number;
  disableWhatsAppWhenActive: boolean;
  geminiLiveApiKey: MaskedSecret;
  geminiLiveBaseUrl: string;
  geminiLiveModel: string;
  geminiLiveVoice: string;
  enableAsyncCodingTasks: boolean;
  notifyOnTaskComplete: boolean;
}

export type MemoryCategory = 'preference' | 'fact' | 'project' | 'person' | 'rule' | 'note';

export interface SoulConfig {
  agentName: string;
  userName: string;
  languageStyle: string;
  soulPrompt: string;
  speakingRules: string;
  injectMemoryIntoPrompts: boolean;
  allowAgentMemoryWrite: boolean;
}

export interface AgentMemoryEntry {
  id: number;
  category: MemoryCategory;
  title: string;
  content: string;
  pinned: boolean;
  enabled: boolean;
  source: 'user' | 'agent';
  createdAt: number;
  updatedAt: number;
}

export interface AntigravityJobLogEntry {
  ts: number;
  level: 'info' | 'tool' | 'error';
  message: string;
}

export interface AntigravityJobInfo {
  jobId: string;
  task: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  source?: 'background_job' | 'subagent' | 'proactive';
  isolated?: boolean;
  sandboxDir?: string;
  lastTool?: string;
  reply?: string;
  error?: string;
  logs?: AntigravityJobLogEntry[];
  startedAt: number;
  finishedAt?: number;
  latencyMs?: number;
}

export interface AntigravityMonitorEvent {
  id: string;
  ts: number;
  source: 'coordinator' | 'subagent' | 'background_job';
  level: 'info' | 'tool' | 'ok' | 'error';
  jobId?: string;
  toolName?: string;
  message: string;
}

export interface AntigravitySessionMonitor {
  alive: boolean;
  busy: boolean;
  conversationId: string | null;
  activeTool: string | null;
  activeSince: number | null;
}

export interface AntigravityMonitorSnapshot {
  bridgeReachable: boolean;
  bridgeError: string | null;
  session: AntigravitySessionMonitor;
  jobs: AntigravityJobInfo[];
  events: AntigravityMonitorEvent[];
  persistedLogs?: ActivityLogEntry[];
  updatedAt: number;
}

export type McpServerType = 'http' | 'stdio';

export interface McpServerInfo {
  name: string;
  type: McpServerType;
  enabled: boolean;
  serverUrl?: string;
  command?: string;
  args?: string[];
  headerKeys: string[];
  envKeys: string[];
}

export interface McpServerCreateInput {
  name: string;
  type: McpServerType;
  serverUrl?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface McpServerListResponse {
  bridgeReachable: boolean;
  bridgeError: string | null;
  servers: McpServerInfo[];
  updatedAt: number;
}

export type GeminiSkillScope = 'global' | 'workspace';

export interface GeminiSkillInfo {
  name: string;
  description: string;
  instructions: string;
  scope: GeminiSkillScope;
  isSymlink: boolean;
  filePath: string;
  updatedAt: number;
}

export interface GeminiSkillSaveInput {
  name: string;
  description: string;
  instructions: string;
  scope: GeminiSkillScope;
}

export interface GeminiSkillListResponse {
  bridgeReachable: boolean;
  bridgeError: string | null;
  globalDir: string;
  workspaceDir: string;
  skills: GeminiSkillInfo[];
  updatedAt: number;
}

export type VaultCategory = 'web' | 'ssh' | 'api' | 'database' | 'other';

export interface VaultEntryMasked {
  id: number;
  alias: string;
  name: string;
  category: VaultCategory;
  host: string;
  port: number | null;
  username: string;
  secret: MaskedSecret;
  privateKey: MaskedSecret;
  notes: string;
  tags: string;
  allowAgentUse: boolean;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface VaultAgentMetadata {
  alias: string;
  name: string;
  category: VaultCategory;
  host: string;
  port: number | null;
  username: string;
  hasSecret: boolean;
  hasPrivateKey: boolean;
  notes: string;
  tags: string;
}

export interface SttConfig {
  provider: 'groq' | 'elevenlabs';
  apiKey: string;
  baseUrl: string;
  model: string;
  language: string;
  prompt: string;
}

export interface MaskedSttConfig {
  provider: 'groq' | 'elevenlabs';
  apiKey: MaskedSecret;
  baseUrl: string;
  model: string;
  language: string;
  prompt: string;
}

export type VoiceProfileRole = 'owner' | 'member' | 'guest' | 'unknown';

export type VoiceIdentityEngine = 'ONNX Neural Voiceprint' | 'Acoustic MFCC Voiceprint';

export interface VoiceIdentityConfig {
  enabled: boolean;
  autoCaptureUnknown: boolean;
  matchThreshold: number;
  clusterThreshold: number;
  maxUnknownProfiles: number;
  enforceOwnerOnlyCommands: boolean;
}

export interface VoiceProfileSummary {
  id: number;
  name: string;
  role: VoiceProfileRole;
  sampleCount: number;
  hasSampleAudio: boolean;
  lastHeardAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface VoiceIdentificationResult {
  matched: boolean;
  profileId: number | null;
  name: string;
  role: VoiceProfileRole;
  score: number;
  isNewUnknown: boolean;
  engine: VoiceIdentityEngine;
}

export interface VoiceProfilesListResponse {
  profiles: VoiceProfileSummary[];
  engine: VoiceIdentityEngine;
  modelReady: boolean;
  modelDownloading: boolean;
  modelError: string | null;
  onnxRuntimeAvailable: boolean;
  config: VoiceIdentityConfig;
}

export type QwenTtsFormat = 'mp3' | 'wav' | 'pcm' | 'opus';

export type QwenTtsSampleRate = 8000 | 16000 | 22050 | 24000 | 44100 | 48000;

export type ElevenLabsOutputFormat =
  | 'mp3_44100_128'
  | 'mp3_44100_64'
  | 'mp3_44100_192'
  | 'mp3_24000_48'
  | 'mp3_22050_32'
  | 'opus_48000_64'
  | 'opus_48000_128'
  | 'wav_16000'
  | 'wav_24000'
  | 'pcm_16000'
  | 'pcm_22050'
  | 'pcm_24000';

export type TtsProviderId =
  | 'qwen'
  | 'elevenlabs'
  | 'google_gemini'
  | 'google_gemini_live'
  | 'google_cloud'
  | 'microsoft_edge'
  | 'f5_tts';

export interface F5TtsVoiceProfile {
  id: string;
  slug: string;
  name: string;
  language: 'id' | 'en';
  refText: string;
  description: string;
  durationSec: number;
  fileSizeBytes: number;
  defaultSpeed: number;
  defaultNfeStep: number;
  defaultCfgStrength: number;
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface F5TtsHealthSnapshot {
  status: string;
  service: string;
  device: string;
  gpuName: string | null;
  vramUsedMb: number | null;
  vramTotalMb: number | null;
  authEnabled: boolean;
  models: {
    indoReady: boolean;
    enReady: boolean;
    indoError?: string | null;
    enError?: string | null;
  };
  voiceCount: number;
  uptimeSec: number;
}

export type GoogleCloudTtsEncoding = 'MP3' | 'OGG_OPUS' | 'LINEAR16';

export interface TtsConfig {
  provider: TtsProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  voice: string;
  languageType: string;
  qwenFormat: QwenTtsFormat;
  qwenSampleRate: QwenTtsSampleRate;
  qwenVolume: number;
  qwenRate: number;
  qwenPitch: number;
  elevenLabsOutputFormat: ElevenLabsOutputFormat;
  elevenLabsUseVoiceSettings: boolean;
  elevenLabsStability: number;
  elevenLabsSimilarityBoost: number;
  elevenLabsStyle: number;
  elevenLabsSpeed: number;
  elevenLabsSpeakerBoost: boolean;
  googleGeminiStylePrompt: string;
  googleCloudEncoding: GoogleCloudTtsEncoding;
  googleCloudSpeakingRate: number;
  googleCloudPitch: number;
  microsoftEdgeRate?: number;
  microsoftEdgePitch?: number;
  microsoftEdgeVolume?: number;
  f5TtsSpeed?: number;
  f5TtsNfeStep?: number;
  f5TtsCfgStrength?: number;
  f5TtsRemoveSilence?: boolean;
  maxChunkChars: number;
  stripEmoji: boolean;
  radioFxEnabled?: boolean;
  radioNoiseLevel?: number;
  radioEndClickEnabled?: boolean;
}

export interface MaskedTtsConfig {
  provider: TtsProviderId;
  apiKey: MaskedSecret;
  baseUrl: string;
  model: string;
  voice: string;
  languageType: string;
  qwenFormat: QwenTtsFormat;
  qwenSampleRate: QwenTtsSampleRate;
  qwenVolume: number;
  qwenRate: number;
  qwenPitch: number;
  elevenLabsOutputFormat: ElevenLabsOutputFormat;
  elevenLabsUseVoiceSettings: boolean;
  elevenLabsStability: number;
  elevenLabsSimilarityBoost: number;
  elevenLabsStyle: number;
  elevenLabsSpeed: number;
  elevenLabsSpeakerBoost: boolean;
  googleGeminiStylePrompt: string;
  googleCloudEncoding: GoogleCloudTtsEncoding;
  googleCloudSpeakingRate: number;
  googleCloudPitch: number;
  microsoftEdgeRate?: number;
  microsoftEdgePitch?: number;
  microsoftEdgeVolume?: number;
  f5TtsSpeed?: number;
  f5TtsNfeStep?: number;
  f5TtsCfgStrength?: number;
  f5TtsRemoveSilence?: boolean;
  maxChunkChars: number;
  stripEmoji: boolean;
  radioFxEnabled?: boolean;
  radioNoiseLevel?: number;
  radioEndClickEnabled?: boolean;
}

export interface AppConfig {
  zello: ZelloConfig;
  whatsapp: WhatsAppConfig;
  telegram: TelegramConfig;
  antigravity: AntigravityConfig;
  soul: SoulConfig;
  stt: SttConfig;
  voiceIdentity: VoiceIdentityConfig;
  tts: TtsConfig;
}

export interface MaskedAppConfig {
  zello: MaskedZelloConfig;
  whatsapp: WhatsAppConfig;
  telegram: MaskedTelegramConfig;
  antigravity: MaskedAntigravityConfig;
  soul: SoulConfig;
  stt: MaskedSttConfig;
  voiceIdentity: VoiceIdentityConfig;
  tts: MaskedTtsConfig;
}

export interface ServiceStatusDetail {
  state: ServiceState;
  detail: string;
  lastError: string | null;
  updatedAt: number;
}

export interface WhatsAppRuntimeDetail extends ServiceStatusDetail {
  qrDataUrl: string | null;
  linkedJid: string | null;
  linkedName: string | null;
}

export interface TelegramRuntimeDetail extends ServiceStatusDetail {
  botId: number | null;
  botUsername: string | null;
  botName: string | null;
}

export interface BridgeSnapshot {
  zello: ServiceStatusDetail;
  whatsapp: WhatsAppRuntimeDetail;
  telegram: TelegramRuntimeDetail;
  antigravity: ServiceStatusDetail;
  stt: ServiceStatusDetail;
  tts: ServiceStatusDetail;
  activeRxSpeaker: string | null;
  activeTxQueueSize: number;
  uptimeSec: number;
}

export type ActivityDirection =
  | 'zello_to_wa'
  | 'wa_to_zello'
  | 'zello_to_tg'
  | 'tg_to_zello'
  | 'zello_to_agy'
  | 'agy_to_zello'
  | 'wa_to_agy'
  | 'agy_to_wa'
  | 'tg_to_agy'
  | 'agy_to_tg'
  | 'system';
export type ActivityStatus = 'ok' | 'skipped' | 'error';

export interface ActivityLogEntry {
  id: number;
  createdAt: number;
  direction: ActivityDirection;
  status: ActivityStatus;
  sender: string | null;
  textContent: string;
  sttMs: number | null;
  ttsMs: number | null;
  audioMs: number | null;
  errorMessage: string | null;
}

export interface WhatsAppContact {
  jid: string;
  altJid: string | null;
  name: string;
  isGroup: boolean;
  lastMessage: string | null;
  updatedAt: number;
}

export type FileEntryKind = 'file' | 'folder';

export interface ManagedFileEntry {
  name: string;
  path: string;
  kind: FileEntryKind;
  sizeBytes: number;
  mimeType: string;
  modifiedAt: number;
}

export interface FileManagerListResponse {
  currentPath: string;
  entries: ManagedFileEntry[];
  folders: string[];
  totalFiles: number;
  totalBytes: number;
}

export type TerminalSessionMode = 'shell' | 'gemini_auth' | 'gemini_cli';

export interface TerminalStatusSnapshot {
  bridgeReachable: boolean;
  bridgeError: string | null;
  running: boolean;
  mode: TerminalSessionMode | null;
  command: string | null;
  pid: number | null;
  startedAt: number | null;
  exitCode: number | null;
  authUrl: string | null;
  geminiBinAvailable: boolean;
  agyBinAvailable: boolean;
  output: string;
  updatedAt: number;
}

export interface CodeGraphNode {
  id: string;
  label: string;
  path: string;
  group: string;
  kind: 'ts' | 'js' | 'svelte' | 'py' | 'go' | 'other';
  lines: number;
  sizeBytes: number;
  exports: string[];
  inDegree: number;
  outDegree: number;
}

export interface CodeGraphEdge {
  source: string;
  target: string;
  kind: 'import';
}

export interface CodeGraphSnapshot {
  source: 'graphify_json' | 'builtin_scanner';
  workspaceDir: string;
  scannedAt: number;
  nodes: CodeGraphNode[];
  edges: CodeGraphEdge[];
  groups: string[];
  error?: string | null;
}

export type ScheduleKind = 'reminder' | 'cron';
export type ScheduleMode = 'once' | 'cron' | 'interval';
export type ScheduleActionType = 'announce' | 'subagent_task' | 'webhook';
export type ScheduleQuietMode = 'mute_zello' | 'skip' | 'allow';
export type ScheduleRunStatus = 'ok' | 'skipped' | 'error';

export interface ScheduleDeliveryChannels {
  zello: boolean;
  whatsapp: boolean;
  telegram: boolean;
}

export interface ScheduledJobEntry {
  id: number;
  name: string;
  kind: ScheduleKind;
  scheduleType: ScheduleMode;
  cronExpr: string | null;
  intervalSec: number | null;
  runAt: number | null;
  timezone: string;
  actionType: ScheduleActionType;
  payloadText: string;
  webhookUrl: string | null;
  isolated: boolean;
  channels: ScheduleDeliveryChannels;
  quietStart: string | null;
  quietEnd: string | null;
  quietMode: ScheduleQuietMode;
  enabled: boolean;
  maxRuns: number | null;
  runCount: number;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: ScheduleRunStatus | null;
  lastResult: string | null;
  lastError: string | null;
  source: 'user' | 'agent';
  createdAt: number;
  updatedAt: number;
  humanSchedule?: string;
  upcomingRuns?: number[];
}

export interface ScheduleRunEntry {
  id: number;
  scheduleId: number;
  scheduleName: string;
  triggeredBy: 'scheduler' | 'manual' | 'snooze';
  status: ScheduleRunStatus;
  summary: string;
  errorMessage: string | null;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
}

export interface ScheduleCreateInput {
  name?: string;
  kind?: ScheduleKind;
  scheduleType?: ScheduleMode;
  cronExpr?: string | null;
  intervalSec?: number | null;
  runAt?: number | null;
  timezone?: string;
  actionType?: ScheduleActionType;
  payloadText?: string;
  webhookUrl?: string | null;
  isolated?: boolean;
  channels?: Partial<ScheduleDeliveryChannels>;
  quietStart?: string | null;
  quietEnd?: string | null;
  quietMode?: ScheduleQuietMode;
  enabled?: boolean;
  maxRuns?: number | null;
  source?: 'user' | 'agent';
  /** Optional natural-language expression (e.g. "besok jam 08:00 cek backup" or "tiap 30 menit cek docker"). */
  smartText?: string;
}

export interface ScheduleUpdateInput {
  name?: string;
  kind?: ScheduleKind;
  scheduleType?: ScheduleMode;
  cronExpr?: string | null;
  intervalSec?: number | null;
  runAt?: number | null;
  timezone?: string;
  actionType?: ScheduleActionType;
  payloadText?: string;
  webhookUrl?: string | null;
  isolated?: boolean;
  channels?: Partial<ScheduleDeliveryChannels>;
  quietStart?: string | null;
  quietEnd?: string | null;
  quietMode?: ScheduleQuietMode;
  enabled?: boolean;
  maxRuns?: number | null;
}

export interface SmartScheduleParseResult {
  matched: boolean;
  confidence: 'high' | 'medium' | 'low';
  name: string;
  kind: ScheduleKind;
  scheduleType: ScheduleMode;
  cronExpr: string | null;
  intervalSec: number | null;
  runAt: number | null;
  timezone: string;
  actionType: ScheduleActionType;
  payloadText: string;
  channels: ScheduleDeliveryChannels;
  humanSchedule: string;
  upcomingRuns: number[];
  reason?: string;
}

export interface ScheduleListResponse {
  schedules: ScheduledJobEntry[];
  recentRuns: ScheduleRunEntry[];
  serverTime: number;
  defaultTimezone: string;
}
