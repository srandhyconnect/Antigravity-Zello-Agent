import type {
  AntigravityConfig,
  AppConfig,
  MaskedAppConfig,
  SoulConfig,
  SttConfig,
  TelegramConfig,
  TtsConfig,
  VoiceIdentityConfig,
  WhatsAppConfig,
  ZelloConfig
} from '../shared/types.js';
import type { SqliteDb } from './db.js';
import { decryptSecret, encryptSecret, maskSecret } from './crypto.js';

export const DEFAULT_CONFIG: AppConfig = {
  zello: {
    enabled: false,
    mode: 'consumer',
    endpoint: 'wss://zello.io/ws',
    username: '',
    password: '',
    channel: '',
    issuer: '',
    privateKey: '',
    authToken: '',
    allowedSpeakers: '',
    minInboundMs: 500,
    maxInboundSeconds: 120
  },
  whatsapp: {
    enabled: false,
    targetJid: '',
    allowedSenders: '',
    allowSelfChat: true,
    commandPrefix: '',
    replyMode: 'same_chat',
    speakRepliesToZello: false,
    allowVoiceOverrides: true,
    notifyJobsToWhatsApp: true
  },
  telegram: {
    enabled: false,
    botToken: '',
    apiBaseUrl: 'https://api.telegram.org',
    targetChatId: '',
    allowedChatIds: '',
    commandPrefix: '',
    replyMode: 'same_chat',
    speakRepliesToZello: false,
    allowVoiceOverrides: true,
    transcribeVoiceNotes: true,
    mirrorZelloToTelegram: false,
    notifyJobsToTelegram: true
  },
  antigravity: {
    enabled: false,
    voiceMode: 'pipeline',
    endpoint: 'http://host.docker.internal:8787/v1/chat',
    bridgeSecret: '',
    conversationId: '',
    model: '',
    voiceSystemPrompt:
      'You are a strict Radio Coordinator responding over a Zello Push-to-Talk radio bridge. Your ONLY job is to answer conversational questions directly and immediately delegate EVERY actionable task to a background subagent without ever executing tasks yourself. Keep answers concise, clear, natural for speech, and avoid markdown tables or raw code blocks.',
    timeoutSec: 90,
    disableWhatsAppWhenActive: false,
    geminiLiveApiKey: '',
    geminiLiveBaseUrl:
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    geminiLiveModel: 'gemini-2.5-flash-native-audio-preview-12-2025',
    geminiLiveVoice: 'Aoede',
    enableAsyncCodingTasks: true,
    notifyOnTaskComplete: true
  },
  soul: {
    agentName: 'Antigravity',
    userName: 'Boss',
    languageStyle: 'Santai Jaksel',
    soulPrompt:
      'Kamu adalah Antigravity, asisten pribadi lewat walkie-talkie Zello. Jawab pakai bahasa Indonesia santai ala anak Jaksel yang natural, luwes, tidak kaku, dan sesekali boleh selipin kata Inggris ringan seperti basically, aman, smooth, on it, atau sorted secukupnya tanpa lebay. Anggap seperti ngobrol santai bareng partner kerja yang akrab dan cerdas.',
    speakingRules:
      'Jawab singkat, jelas, dan langsung ke inti, maksimal 2 sampai 4 kalimat pendek kecuali diminta detail. Jangan pakai markdown, bullet point, nomor daftar, backtick, emoji, atau URL mentah. Jangan pernah membacakan password, token, atau kunci rahasia.',
    injectMemoryIntoPrompts: true,
    allowAgentMemoryWrite: true
  },
  stt: {
    provider: 'groq',
    apiKey: '',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
    language: 'id',
    prompt: ''
  },
  voiceIdentity: {
    enabled: false,
    autoCaptureUnknown: true,
    matchThreshold: 0.72,
    clusterThreshold: 0.65,
    maxUnknownProfiles: 15,
    enforceOwnerOnlyCommands: false
  },
  tts: {
    provider: 'qwen',
    apiKey: '',
    baseUrl: 'https://dashscope-intl.aliyuncs.com',
    model: 'qwen3-tts-flash',
    voice: 'Cherry',
    languageType: 'Auto',
    qwenFormat: 'mp3',
    qwenSampleRate: 22050,
    qwenVolume: 50,
    qwenRate: 1,
    qwenPitch: 1,
    elevenLabsOutputFormat: 'mp3_44100_128',
    elevenLabsUseVoiceSettings: false,
    elevenLabsStability: 0.5,
    elevenLabsSimilarityBoost: 0.75,
    elevenLabsStyle: 0,
    elevenLabsSpeed: 1,
    elevenLabsSpeakerBoost: true,
    googleGeminiStylePrompt: '',
    googleCloudEncoding: 'MP3',
    googleCloudSpeakingRate: 1,
    googleCloudPitch: 0,
    microsoftEdgeRate: 0,
    microsoftEdgePitch: 0,
    microsoftEdgeVolume: 0,
    f5TtsSpeed: 0.95,
    f5TtsNfeStep: 32,
    f5TtsCfgStrength: 2.2,
    f5TtsRemoveSilence: false,
    maxChunkChars: 450,
    stripEmoji: true,
    radioFxEnabled: true,
    radioNoiseLevel: 0.18,
    radioEndClickEnabled: true
  }
};

export class SettingsStore {
  constructor(
    private readonly db: SqliteDb,
    private readonly appSecret: string
  ) {}

  private hasSection(key: string): boolean {
    const row = this.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key);
    return Boolean(row);
  }

  private readSection<T extends object>(key: string, fallback: T): T {
    const row = this.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get<{ value_json: string }>(key);
    if (!row) return { ...fallback };
    try {
      const parsed = JSON.parse(row.value_json) as Partial<T>;
      return { ...fallback, ...parsed };
    } catch {
      return { ...fallback };
    }
  }

  private writeSection(key: string, value: object): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), now);
  }

  private safeDecrypt(value: string): string {
    if (!value) return '';
    try {
      return decryptSecret(value, this.appSecret);
    } catch {
      return '';
    }
  }

  getZello(): ZelloConfig {
    const raw = this.readSection('zello', DEFAULT_CONFIG.zello);
    return {
      ...raw,
      password: this.safeDecrypt(raw.password),
      privateKey: this.safeDecrypt(raw.privateKey),
      authToken: this.safeDecrypt(raw.authToken)
    };
  }

  saveZello(patch: Partial<ZelloConfig>): ZelloConfig {
    const current = this.getZello();
    const next: ZelloConfig = {
      ...current,
      ...patch,
      password: patch.password !== undefined ? patch.password : current.password,
      privateKey: patch.privateKey !== undefined ? patch.privateKey : current.privateKey,
      authToken: patch.authToken !== undefined ? patch.authToken : current.authToken
    };

    this.writeSection('zello', {
      ...next,
      password: encryptSecret(next.password, this.appSecret),
      privateKey: encryptSecret(next.privateKey, this.appSecret),
      authToken: encryptSecret(next.authToken, this.appSecret)
    });
    return next;
  }

  getWhatsApp(): WhatsAppConfig {
    return this.readSection('whatsapp', DEFAULT_CONFIG.whatsapp);
  }

  saveWhatsApp(patch: Partial<WhatsAppConfig>): WhatsAppConfig {
    const next: WhatsAppConfig = { ...this.getWhatsApp(), ...patch };
    this.writeSection('whatsapp', next);
    return next;
  }

  getTelegram(): TelegramConfig {
    const raw = this.readSection('telegram', DEFAULT_CONFIG.telegram);
    return {
      ...raw,
      botToken: this.safeDecrypt(raw.botToken)
    };
  }

  saveTelegram(patch: Partial<TelegramConfig>): TelegramConfig {
    const current = this.getTelegram();
    const next: TelegramConfig = {
      ...current,
      ...patch,
      botToken: patch.botToken !== undefined ? patch.botToken : current.botToken
    };
    this.writeSection('telegram', {
      ...next,
      botToken: encryptSecret(next.botToken, this.appSecret)
    });
    return next;
  }

  getEnvAntigravityDefaults(): { endpoint: string; bridgeSecret: string } {
    return {
      endpoint: (process.env.AGY_BRIDGE_URL || '').trim(),
      bridgeSecret: (process.env.AGY_BRIDGE_SECRET || '').trim()
    };
  }

  getAntigravity(): AntigravityConfig {
    const envDefaults = this.getEnvAntigravityDefaults();
    const persisted = this.hasSection('antigravity');
    const raw = this.readSection('antigravity', DEFAULT_CONFIG.antigravity);
    const decryptedSecret = this.safeDecrypt(raw.bridgeSecret);
    const decryptedGeminiKey = this.safeDecrypt(raw.geminiLiveApiKey);

    if (!persisted && envDefaults.endpoint) {
      return {
        ...raw,
        enabled: true,
        endpoint: envDefaults.endpoint,
        bridgeSecret: envDefaults.bridgeSecret || decryptedSecret,
        geminiLiveApiKey: decryptedGeminiKey
      };
    }

    const endpointIsDefaultOrEmpty =
      !raw.endpoint.trim() || raw.endpoint.trim() === DEFAULT_CONFIG.antigravity.endpoint;
    const effectiveEndpoint =
      endpointIsDefaultOrEmpty && envDefaults.endpoint ? envDefaults.endpoint : raw.endpoint;
    const effectiveSecret = decryptedSecret || envDefaults.bridgeSecret;

    return {
      ...raw,
      endpoint: effectiveEndpoint,
      bridgeSecret: effectiveSecret,
      geminiLiveApiKey: decryptedGeminiKey
    };
  }

  /**
   * Auto-pairs with the Docker Compose internal sandbox when AGY_BRIDGE_URL + AGY_BRIDGE_SECRET
   * are provided in environment variables, without overwriting custom external host bridge URLs.
   */
  autoSyncSandboxBridgeFromEnv(): boolean {
    const envDefaults = this.getEnvAntigravityDefaults();
    if (!envDefaults.endpoint || !envDefaults.bridgeSecret) return false;

    const persisted = this.hasSection('antigravity');
    const current = this.getAntigravity();
    const curEndpoint = current.endpoint.trim().replace(/\/+$/, '');
    const envEndpoint = envDefaults.endpoint.replace(/\/+$/, '');
    const isManagedSandboxEndpoint =
      !curEndpoint ||
      curEndpoint === DEFAULT_CONFIG.antigravity.endpoint ||
      curEndpoint === envEndpoint;

    if (!isManagedSandboxEndpoint) return false;

    const needsSync =
      !persisted ||
      curEndpoint !== envEndpoint ||
      current.bridgeSecret.trim() !== envDefaults.bridgeSecret;

    if (!needsSync) return false;

    this.saveAntigravity({
      enabled: persisted ? current.enabled || current.bridgeSecret.trim() !== envDefaults.bridgeSecret : true,
      endpoint: envDefaults.endpoint,
      bridgeSecret: envDefaults.bridgeSecret
    });
    return true;
  }

  saveAntigravity(patch: Partial<AntigravityConfig>): AntigravityConfig {
    const current = this.getAntigravity();
    const next: AntigravityConfig = {
      ...current,
      ...patch,
      bridgeSecret: patch.bridgeSecret !== undefined ? patch.bridgeSecret : current.bridgeSecret,
      geminiLiveApiKey:
        patch.geminiLiveApiKey !== undefined ? patch.geminiLiveApiKey : current.geminiLiveApiKey
    };
    this.writeSection('antigravity', {
      ...next,
      bridgeSecret: encryptSecret(next.bridgeSecret, this.appSecret),
      geminiLiveApiKey: encryptSecret(next.geminiLiveApiKey, this.appSecret)
    });
    return next;
  }

  getSoul(): SoulConfig {
    return this.readSection('soul', DEFAULT_CONFIG.soul);
  }

  saveSoul(patch: Partial<SoulConfig>): SoulConfig {
    const next: SoulConfig = { ...this.getSoul(), ...patch };
    this.writeSection('soul', next);
    return next;
  }

  getStt(): SttConfig {
    const raw = this.readSection('stt', DEFAULT_CONFIG.stt);
    return {
      ...raw,
      apiKey: this.safeDecrypt(raw.apiKey)
    };
  }

  saveStt(patch: Partial<SttConfig>): SttConfig {
    const current = this.getStt();
    const next: SttConfig = {
      ...current,
      ...patch,
      apiKey: patch.apiKey !== undefined ? patch.apiKey : current.apiKey
    };
    this.writeSection('stt', {
      ...next,
      apiKey: encryptSecret(next.apiKey, this.appSecret)
    });
    return next;
  }

  getVoiceIdentity(): VoiceIdentityConfig {
    return this.readSection('voiceIdentity', DEFAULT_CONFIG.voiceIdentity);
  }

  saveVoiceIdentity(patch: Partial<VoiceIdentityConfig>): VoiceIdentityConfig {
    const next: VoiceIdentityConfig = { ...this.getVoiceIdentity(), ...patch };
    this.writeSection('voiceIdentity', next);
    return next;
  }

  getTts(): TtsConfig {
    const raw = this.readSection('tts', DEFAULT_CONFIG.tts);
    return {
      ...raw,
      apiKey: this.safeDecrypt(raw.apiKey)
    };
  }

  saveTts(patch: Partial<TtsConfig>): TtsConfig {
    const current = this.getTts();
    const next: TtsConfig = {
      ...current,
      ...patch,
      apiKey: patch.apiKey !== undefined ? patch.apiKey : current.apiKey
    };
    this.writeSection('tts', {
      ...next,
      apiKey: encryptSecret(next.apiKey, this.appSecret)
    });
    return next;
  }

  getAll(): AppConfig {
    return {
      zello: this.getZello(),
      whatsapp: this.getWhatsApp(),
      telegram: this.getTelegram(),
      antigravity: this.getAntigravity(),
      soul: this.getSoul(),
      stt: this.getStt(),
      voiceIdentity: this.getVoiceIdentity(),
      tts: this.getTts()
    };
  }

  getAllMasked(): MaskedAppConfig {
    const all = this.getAll();
    return {
      zello: {
        ...all.zello,
        password: maskSecret(all.zello.password),
        privateKey: maskSecret(all.zello.privateKey),
        authToken: maskSecret(all.zello.authToken)
      },
      whatsapp: all.whatsapp,
      telegram: {
        ...all.telegram,
        botToken: maskSecret(all.telegram.botToken)
      },
      antigravity: {
        ...all.antigravity,
        bridgeSecret: maskSecret(all.antigravity.bridgeSecret),
        geminiLiveApiKey: maskSecret(all.antigravity.geminiLiveApiKey)
      },
      soul: all.soul,
      stt: {
        ...all.stt,
        apiKey: maskSecret(all.stt.apiKey)
      },
      voiceIdentity: all.voiceIdentity,
      tts: {
        ...all.tts,
        apiKey: maskSecret(all.tts.apiKey)
      }
    };
  }
}
