import fs from 'node:fs';
import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkFfmpegAvailable } from '../audio/ffmpeg.js';
import { normalizeAntigravityEndpoint } from '../bridges/antigravity/client.js';
import { normalizeTelegramApiBaseUrl } from '../bridges/telegram/client.js';
import type { BridgeOrchestrator } from '../orchestrator/bridge.js';
import { getElevenLabsApiBaseUrl } from '../providers/elevenlabs-url.js';
import {
  DEFAULT_F5_TTS_BASE_URL,
  F5TtsProvider,
  createF5TtsVoice,
  deleteF5TtsVoice,
  fetchF5TtsHealth,
  fetchF5TtsVoiceSample,
  listF5TtsVoices,
  normalizeF5TtsBaseUrl,
  updateF5TtsVoice
} from '../providers/tts/f5-tts.js';
import { normalizeGoogleCloudTtsBaseUrl } from '../providers/tts/google-cloud.js';
import { normalizeGoogleGeminiLiveBaseUrl } from '../providers/tts/google-gemini-live.js';
import { normalizeGoogleGeminiBaseUrl } from '../providers/tts/google-gemini.js';
import { normalizeMicrosoftEdgeBaseUrl } from '../providers/tts/microsoft-edge.js';
import type {
  ActivityLogEntry,
  ActivityStatus,
  BridgeSnapshot,
  VaultCategory,
  VoiceProfileRole
} from '../shared/types.js';
import type { ActivityLogStore } from '../store/logs.js';
import type { WhatsAppContactStore } from '../store/contacts.js';
import type { MemoryStore } from '../store/memory.js';
import type { ScheduleStore } from '../store/schedules.js';
import type { SettingsStore } from '../store/settings.js';
import type { CredentialVaultStore } from '../store/vault.js';
import type { VoiceProfileStore } from '../store/voice-profiles.js';
import { getDefaultTimezone, parseSmartScheduleInput } from '../scheduler/cron-parser.js';
import {
  LoginRateLimiter,
  SESSION_COOKIE_NAME,
  SlidingWindowRateLimiter,
  createSessionToken,
  makeRequireAuth,
  verifyAdminPassword,
  verifySessionToken
} from './auth.js';
import type { ServerEnv } from './env.js';

const URL_LIKE_SECRET_RE = /^(https?|wss?):\/\//i;
const ALLOWED_AUDIO_EXT_RE = /\.(wav|mp3|ogg|webm|m4a|mp4|flac|aac|opus)$/i;
const ALLOWED_AUDIO_MIME_RE = /^(audio\/|video\/(webm|mp4)|application\/ogg)/i;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);
const MCP_SERVER_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MCP_HEADER_KEY_RE = /^[a-zA-Z0-9-]+$/;
const MCP_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const CSP_HEADER_VALUE = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self'"
].join('; ');

function isUrlLikeApiKey(value: string | undefined): boolean {
  return Boolean(value && URL_LIKE_SECRET_RE.test(value.trim()));
}

const zelloPatchSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['consumer', 'work']),
  endpoint: z.string().trim().min(1),
  username: z.string().trim(),
  password: z.string().optional(),
  channel: z.string().trim(),
  issuer: z.string().trim(),
  privateKey: z.string().optional(),
  authToken: z.string().optional(),
  allowedSpeakers: z.string(),
  minInboundMs: z.number().int().min(100).max(5000),
  maxInboundSeconds: z.number().int().min(5).max(300)
});

const whatsappPatchSchema = z.object({
  enabled: z.boolean(),
  targetJid: z.string().trim().max(200),
  allowedSenders: z.string().max(4000).optional(),
  allowSelfChat: z.boolean().optional(),
  commandPrefix: z.string().trim().max(32).optional(),
  replyMode: z.enum(['same_chat', 'fixed_target', 'zello_only']).optional(),
  speakRepliesToZello: z.boolean().optional(),
  allowVoiceOverrides: z.boolean().optional(),
  notifyJobsToWhatsApp: z.boolean().optional()
});

const telegramPatchSchema = z.object({
  enabled: z.boolean(),
  botToken: z.string().optional(),
  apiBaseUrl: z.string().trim().max(300).optional(),
  targetChatId: z.string().trim().max(64),
  allowedChatIds: z.string().max(4000).optional(),
  commandPrefix: z.string().trim().max(32).optional(),
  replyMode: z.enum(['same_chat', 'fixed_target', 'zello_only']).optional(),
  speakRepliesToZello: z.boolean().optional(),
  allowVoiceOverrides: z.boolean().optional(),
  transcribeVoiceNotes: z.boolean().optional(),
  mirrorZelloToTelegram: z.boolean().optional(),
  notifyJobsToTelegram: z.boolean().optional()
});

const antigravityPatchSchema = z.object({
  enabled: z.boolean(),
  voiceMode: z.enum(['pipeline', 'gemini_live_agent']).optional(),
  endpoint: z.string().trim().min(1),
  bridgeSecret: z.string().optional(),
  conversationId: z.string().trim().max(200),
  model: z.string().trim().max(120),
  voiceSystemPrompt: z.string().max(2000),
  timeoutSec: z.number().int().min(10).max(300),
  disableWhatsAppWhenActive: z.boolean(),
  geminiLiveApiKey: z.string().optional(),
  geminiLiveBaseUrl: z.string().trim().max(500).optional(),
  geminiLiveModel: z.string().trim().max(120).optional(),
  geminiLiveVoice: z.string().trim().max(60).optional(),
  enableAsyncCodingTasks: z.boolean().optional(),
  notifyOnTaskComplete: z.boolean().optional()
});

const mcpServerCreateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .regex(
        MCP_SERVER_NAME_RE,
        'Server name must be 1 to 64 characters using letters, numbers, dots, underscores, or hyphens.'
      ),
    type: z.enum(['http', 'stdio']),
    serverUrl: z.string().trim().max(1000).optional(),
    headers: z.record(z.string(), z.string().max(4096)).optional(),
    command: z.string().trim().max(300).optional(),
    args: z.array(z.string().max(500)).max(64).optional(),
    env: z.record(z.string(), z.string().max(4096)).optional()
  })
  .superRefine((val, ctx) => {
    if (val.type === 'http') {
      if (!val.serverUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['serverUrl'],
          message: 'Server URL is required for Streamable HTTP MCP servers.'
        });
      } else {
        try {
          const parsed = new URL(val.serverUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['serverUrl'],
              message: 'Server URL must use http:// or https://.'
            });
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['serverUrl'],
            message: 'Enter a valid http:// or https:// URL.'
          });
        }
      }
      if (val.headers) {
        for (const [k, v] of Object.entries(val.headers)) {
          if (!MCP_HEADER_KEY_RE.test(k.trim())) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['headers'],
              message: `Invalid HTTP header name "${k}". Use letters, numbers, and hyphens only.`
            });
          }
          if (/[\r\n\0]/.test(v)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['headers'],
              message: `Header "${k}" contains unsupported control characters.`
            });
          }
        }
      }
    } else {
      if (!val.command) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['command'],
          message: 'Executable command is required for Stdio MCP servers.'
        });
      } else if (/[\r\n\0]/.test(val.command)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['command'],
          message: 'Command contains unsupported control characters.'
        });
      }
      if (val.args) {
        for (const arg of val.args) {
          if (/\0/.test(arg)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['args'],
              message: 'Command arguments cannot contain null bytes.'
            });
          }
        }
      }
      if (val.env) {
        for (const [k, v] of Object.entries(val.env)) {
          if (!MCP_ENV_KEY_RE.test(k.trim())) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['env'],
              message: `Invalid environment variable name "${k}".`
            });
          }
          if (/[\r\n\0]/.test(v)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['env'],
              message: `Environment variable "${k}" contains unsupported control characters.`
            });
          }
        }
      }
    }
  });

const mcpServerToggleSchema = z.object({
  enabled: z.boolean()
});

const geminiSkillSaveSchema = z.object({
  name: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      SKILL_NAME_RE,
      'Skill name must be 1 to 64 lowercase characters using letters, numbers, hyphens, or underscores.'
    ),
  description: z.string().trim().min(1, 'Enter a skill description.').max(1000),
  instructions: z.string().trim().min(1, 'Enter skill instructions.').max(64_000),
  scope: z.enum(['global', 'workspace']).default('global')
});

const soulPatchSchema = z.object({
  agentName: z.string().trim().min(1).max(60),
  userName: z.string().trim().max(60),
  languageStyle: z.string().trim().max(80),
  soulPrompt: z.string().max(4000),
  speakingRules: z.string().max(2000),
  injectMemoryIntoPrompts: z.boolean(),
  allowAgentMemoryWrite: z.boolean()
});

const memoryCategorySchema = z.enum(['preference', 'fact', 'project', 'person', 'rule', 'note']);

const memoryCreateSchema = z.object({
  category: memoryCategorySchema.default('fact'),
  title: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(2000),
  pinned: z.boolean().default(false),
  enabled: z.boolean().default(true)
});

const memoryUpdateSchema = z.object({
  category: memoryCategorySchema.optional(),
  title: z.string().trim().min(1).max(160).optional(),
  content: z.string().trim().min(1).max(2000).optional(),
  pinned: z.boolean().optional(),
  enabled: z.boolean().optional()
});

const vaultCategorySchema = z.enum(['web', 'ssh', 'api', 'database', 'other']);

const vaultCreateSchema = z.object({
  alias: z.string().trim().min(2).max(64),
  name: z.string().trim().min(1).max(120),
  category: vaultCategorySchema,
  host: z.string().trim().max(300).default(''),
  port: z.number().int().min(1).max(65535).nullable().default(null),
  username: z.string().trim().max(200).default(''),
  secret: z.string().max(8192).optional(),
  privateKey: z.string().max(32768).optional(),
  notes: z.string().max(2000).default(''),
  tags: z.string().max(300).default(''),
  allowAgentUse: z.boolean().default(true)
});

const vaultUpdateSchema = z.object({
  alias: z.string().trim().min(2).max(64).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  category: vaultCategorySchema.optional(),
  host: z.string().trim().max(300).optional(),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  username: z.string().trim().max(200).optional(),
  secret: z.string().max(8192).optional(),
  privateKey: z.string().max(32768).optional(),
  notes: z.string().max(2000).optional(),
  tags: z.string().max(300).optional(),
  allowAgentUse: z.boolean().optional()
});

const sttPatchSchema = z.object({
  provider: z.enum(['groq', 'elevenlabs']),
  apiKey: z.string().optional(),
  baseUrl: z.string().trim().min(1),
  model: z.string().trim().min(1),
  language: z.string().trim(),
  prompt: z.string()
});

const voiceProfileRoleSchema = z.enum(['owner', 'member', 'guest', 'unknown']);

const voiceIdentityPatchSchema = z.object({
  enabled: z.boolean(),
  autoCaptureUnknown: z.boolean(),
  matchThreshold: z.number().min(0.4).max(0.95),
  clusterThreshold: z.number().min(0.4).max(0.95),
  maxUnknownProfiles: z.number().int().min(3).max(50),
  enforceOwnerOnlyCommands: z.boolean()
});

const voiceProfilePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    role: voiceProfileRoleSchema.optional()
  })
  .refine((val) => val.name !== undefined || val.role !== undefined, {
    message: 'Provide at least a name or role to update.'
  });

const voiceProfileMergeSchema = z.object({
  targetProfileId: z.number().int().positive()
});

const MAX_VOICE_UPLOAD_BYTES = 12 * 1024 * 1024;

const ttsPatchSchema = z
  .object({
    provider: z.enum([
      'qwen',
      'elevenlabs',
      'google_gemini',
      'google_gemini_live',
      'google_cloud',
      'microsoft_edge',
      'f5_tts'
    ]),
    apiKey: z.string().optional(),
    baseUrl: z.string().trim().min(1),
    model: z.string().trim(),
    voice: z.string().trim().min(1),
    languageType: z.string().trim(),
    qwenFormat: z.enum(['mp3', 'wav', 'pcm', 'opus']).optional(),
    qwenSampleRate: z
      .union([
        z.literal(8000),
        z.literal(16000),
        z.literal(22050),
        z.literal(24000),
        z.literal(44100),
        z.literal(48000)
      ])
      .optional(),
    qwenVolume: z.number().int().min(0).max(100).optional(),
    qwenRate: z.number().min(0.5).max(2).optional(),
    qwenPitch: z.number().min(0.5).max(2).optional(),
    elevenLabsOutputFormat: z
      .enum([
        'mp3_44100_128',
        'mp3_44100_64',
        'mp3_44100_192',
        'mp3_24000_48',
        'mp3_22050_32',
        'opus_48000_64',
        'opus_48000_128',
        'wav_16000',
        'wav_24000',
        'pcm_16000',
        'pcm_22050',
        'pcm_24000'
      ])
      .optional(),
    elevenLabsUseVoiceSettings: z.boolean().optional(),
    elevenLabsStability: z.number().min(0).max(1).optional(),
    elevenLabsSimilarityBoost: z.number().min(0).max(1).optional(),
    elevenLabsStyle: z.number().min(0).max(1).optional(),
    elevenLabsSpeed: z.number().min(0.7).max(1.2).optional(),
    elevenLabsSpeakerBoost: z.boolean().optional(),
    googleGeminiStylePrompt: z.string().max(500).optional(),
    googleCloudEncoding: z.enum(['MP3', 'OGG_OPUS', 'LINEAR16']).optional(),
    googleCloudSpeakingRate: z.number().min(0.25).max(2).optional(),
    googleCloudPitch: z.number().min(-20).max(20).optional(),
    microsoftEdgeRate: z.number().min(-50).max(100).optional(),
    microsoftEdgePitch: z.number().min(-50).max(50).optional(),
    microsoftEdgeVolume: z.number().min(-50).max(50).optional(),
    f5TtsSpeed: z.number().min(0.5).max(1.6).optional(),
    f5TtsNfeStep: z.number().int().min(8).max(64).optional(),
    f5TtsCfgStrength: z.number().min(0.5).max(4).optional(),
    f5TtsRemoveSilence: z.boolean().optional(),
    maxChunkChars: z.number().int().min(80).max(4000),
    stripEmoji: z.boolean(),
    radioFxEnabled: z.boolean().optional(),
    radioNoiseLevel: z.number().min(0).max(1).optional(),
    radioEndClickEnabled: z.boolean().optional()
  })
  .superRefine((value, ctx) => {
    if (
      value.provider !== 'google_cloud' &&
      value.provider !== 'microsoft_edge' &&
      value.provider !== 'f5_tts' &&
      value.model.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['model'],
        message: 'TTS model ID is required.'
      });
    }
  });

export interface ServerDeps {
  env: ServerEnv;
  settings: SettingsStore;
  logs: ActivityLogStore;
  contacts?: WhatsAppContactStore;
  vault?: CredentialVaultStore;
  memory?: MemoryStore;
  voiceProfiles?: VoiceProfileStore;
  schedules?: ScheduleStore;
  orchestrator: BridgeOrchestrator;
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { env, settings, logs, contacts, vault, memory, voiceProfiles, schedules, orchestrator } = deps;
  const app = Fastify({
    logger: {
      level: env.isProd ? 'info' : 'warn',
      redact: ['req.headers.cookie', 'req.headers.authorization']
    },
    trustProxy: env.trustProxy ?? true
  });

  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, {
    limits: { fileSize: 25 * 1024 * 1024, files: 10 }
  });

  const requireAuth = makeRequireAuth(env);
  const loginLimiter = new LoginRateLimiter();
  const testEndpointLimiter = new SlidingWindowRateLimiter(20, 60_000);
  const bridgeBrokerLimiter = new SlidingWindowRateLimiter(60, 60_000);
  const ffmpegAvailable = await checkFfmpegAvailable();

  const requireBridgeSecret = async (
    request: { headers: { authorization?: string }; ip?: string },
    reply: {
      header: (k: string, v: string) => unknown;
      code: (n: number) => { send: (b: unknown) => unknown };
    }
  ) => {
    const rate = bridgeBrokerLimiter.consume(request.ip || 'unknown');
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSec));
      return reply.code(429).send({
        error: `Too many vault broker requests. Try again in ${rate.retryAfterSec} seconds.`
      });
    }

    const expected = settings.getAntigravity().bridgeSecret.trim();
    if (!expected) {
      return reply.code(503).send({ error: 'Antigravity Bridge Secret is not configured.' });
    }
    const authHeader = request.headers.authorization ?? '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const candidate = match?.[1]?.trim() ?? '';
    if (!candidate || !verifyAdminPassword(candidate, expected)) {
      return reply.code(401).send({ error: 'Invalid bridge authorization token.' });
    }
  };

  // Baseline security headers for dashboard HTML and API responses
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
    reply.header('Content-Security-Policy', CSP_HEADER_VALUE);
    if (env.cookieSecure) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (request.url.startsWith('/api/') && !reply.getHeader('cache-control')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  // Same-origin CSRF guard on mutating API calls when a browser sends Origin
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/') || !MUTATING_METHODS.has(request.method)) {
      return;
    }
    const originHeader = request.headers.origin;
    if (!originHeader) return;

    const rawHost =
      ((env.trustProxy ?? true) && typeof request.headers['x-forwarded-host'] === 'string'
        ? request.headers['x-forwarded-host'].split(',')[0].trim()
        : request.headers.host) || '';
    if (!rawHost) return;

    try {
      const originUrl = new URL(originHeader);
      const originHost = originUrl.host.toLowerCase();
      let normalizedRawHost = rawHost.toLowerCase();
      if (originUrl.protocol === 'https:' && normalizedRawHost.endsWith(':443')) {
        normalizedRawHost = normalizedRawHost.slice(0, -4);
      } else if (originUrl.protocol === 'http:' && normalizedRawHost.endsWith(':80')) {
        normalizedRawHost = normalizedRawHost.slice(0, -3);
      }
      if (originHost !== normalizedRawHost) {
        return reply.code(403).send({ error: 'Cross-origin request blocked.' });
      }
    } catch {
      return reply.code(403).send({ error: 'Invalid Origin header.' });
    }
  });

  // Public health endpoint for Dokploy
  app.get('/api/health', async () => {
    const snap = orchestrator.getSnapshot();
    return {
      status: 'ok',
      uptimeSec: snap.uptimeSec,
      ffmpeg: ffmpegAvailable,
      zello: snap.zello.state,
      whatsapp: snap.whatsapp.state,
      telegram: snap.telegram.state
    };
  });

  // Auth routes
  app.get('/api/auth/me', async (request) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    return {
      authenticated: verifySessionToken(token, env.appSecret)
    };
  });

  app.post('/api/auth/login', async (request, reply) => {
    const ip = request.ip || 'unknown';
    const rate = loginLimiter.check(ip);
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSec));
      return reply.code(429).send({
        error: `Too many failed sign-in attempts. Try again in ${rate.retryAfterSec} seconds.`,
        retryAfterSec: rate.retryAfterSec
      });
    }

    const parsed = z.object({ password: z.string().min(1).max(256) }).safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Password is required.' });
    }

    if (!verifyAdminPassword(parsed.data.password, env.adminPassword)) {
      loginLimiter.recordFailure(ip);
      const after = loginLimiter.check(ip);
      if (!after.allowed) {
        reply.header('Retry-After', String(after.retryAfterSec));
        return reply.code(429).send({
          error: `Too many failed sign-in attempts. Try again in ${after.retryAfterSec} seconds.`,
          retryAfterSec: after.retryAfterSec
        });
      }
      return reply.code(401).send({ error: 'Invalid password.' });
    }

    loginLimiter.clearIp(ip);
    const token = createSessionToken(env.appSecret);
    reply.setCookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: env.cookieSecure,
      path: '/',
      maxAge: 7 * 24 * 60 * 60
    });

    return { ok: true };
  });

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE_NAME, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: env.cookieSecure
    });
    return { ok: true };
  });

  // Protected API routes
  app.get('/api/status', { preHandler: requireAuth }, async () => {
    return {
      ...orchestrator.getSnapshot(),
      ffmpeg: ffmpegAvailable
    };
  });

  app.get('/api/config', { preHandler: requireAuth }, async () => {
    return settings.getAllMasked();
  });

  app.put('/api/config/zello', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = zelloPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid Zello configuration.' });
    }
    settings.saveZello(parsed.data);
    orchestrator.reloadZello();
    return settings.getAllMasked();
  });

  app.put('/api/config/whatsapp', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = whatsappPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp configuration.' });
    }
    settings.saveWhatsApp(parsed.data);
    orchestrator.reloadWhatsApp();
    return settings.getAllMasked();
  });

  app.put('/api/config/telegram', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = telegramPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid Telegram configuration.' });
    }
    if (isUrlLikeApiKey(parsed.data.botToken)) {
      return reply.code(400).send({
        error: 'Telegram Bot Token cannot be a URL. Paste the token from @BotFather (for example 123456:ABC-DEF...).'
      });
    }
    const data = { ...parsed.data };
    if (data.apiBaseUrl !== undefined) {
      try {
        data.apiBaseUrl = normalizeTelegramApiBaseUrl(data.apiBaseUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Telegram Bot API Base URL.'
        });
      }
    }
    settings.saveTelegram(data);
    orchestrator.reloadTelegram();
    return settings.getAllMasked();
  });

  app.put('/api/config/antigravity', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = antigravityPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid Antigravity Bridge configuration.'
      });
    }
    if (isUrlLikeApiKey(parsed.data.bridgeSecret)) {
      return reply.code(400).send({
        error: 'Bridge secret cannot be a URL (http/https/ws). Enter a random secret token.'
      });
    }
    if (isUrlLikeApiKey(parsed.data.geminiLiveApiKey)) {
      return reply.code(400).send({
        error: 'Gemini Live API key cannot be a URL. Paste your Google AI Studio API key.'
      });
    }
    const data = { ...parsed.data };
    try {
      data.endpoint = normalizeAntigravityEndpoint(data.endpoint);
      if (data.geminiLiveBaseUrl !== undefined && data.geminiLiveBaseUrl.trim()) {
        data.geminiLiveBaseUrl = normalizeGoogleGeminiLiveBaseUrl(data.geminiLiveBaseUrl);
      }
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Invalid Antigravity Bridge URL.'
      });
    }
    settings.saveAntigravity(data);
    orchestrator.reloadAntigravity();
    return settings.getAllMasked();
  });

  app.post('/api/antigravity/reset-session', { preHandler: requireAuth }, async () => {
    orchestrator.resetAntigravitySession();
    return settings.getAllMasked();
  });

  app.post('/api/antigravity/auto-connect', { preHandler: requireAuth }, async () => {
    const envDefaults = settings.getEnvAntigravityDefaults();
    const current = settings.getAntigravity();
    const candidates = Array.from(
      new Set(
        [
          envDefaults.endpoint,
          'http://agy-sandbox:8787/v1/chat',
          'http://127.0.0.1:8787/v1/chat'
        ].filter(Boolean)
      )
    );

    let chosenEndpoint = envDefaults.endpoint || 'http://agy-sandbox:8787/v1/chat';
    for (const candidate of candidates) {
      try {
        const healthUrl = new URL(candidate);
        healthUrl.pathname = '/health';
        healthUrl.search = '';
        const res = await fetch(healthUrl.toString(), { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          chosenEndpoint = candidate;
          break;
        }
      } catch {
        // Try next candidate
      }
    }

    const chosenSecret = envDefaults.bridgeSecret || current.bridgeSecret;
    settings.saveAntigravity({
      enabled: true,
      endpoint: chosenEndpoint,
      ...(chosenSecret ? { bridgeSecret: chosenSecret } : {})
    });
    orchestrator.reloadAntigravity();
    const terminalStatus = await orchestrator.getAntigravityTerminalStatus();
    return {
      config: settings.getAllMasked(),
      terminalStatus
    };
  });

  app.get('/api/antigravity/monitor', { preHandler: requireAuth }, async () => {
    return orchestrator.getAntigravityMonitorSnapshot();
  });

  app.post('/api/antigravity/jobs/:jobId/cancel', { preHandler: requireAuth }, async (request, reply) => {
    const { jobId } = request.params as { jobId: string };
    const cleanId = (jobId || '').trim();
    if (!cleanId) {
      return reply.code(400).send({ error: 'Job ID is required.' });
    }
    try {
      const job = await orchestrator.cancelAntigravityJob(cleanId);
      return { job };
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to cancel Antigravity job.'
      });
    }
  });

  app.get('/api/antigravity/mcp', { preHandler: requireAuth }, async () => {
    return orchestrator.listAntigravityMcpServers();
  });

  app.post('/api/antigravity/mcp', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = mcpServerCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid MCP server configuration.'
      });
    }

    const cleanHeaders = parsed.data.headers
      ? Object.fromEntries(
          Object.entries(parsed.data.headers).map(([k, v]) => [k.trim(), v])
        )
      : undefined;
    const cleanEnv = parsed.data.env
      ? Object.fromEntries(
          Object.entries(parsed.data.env).map(([k, v]) => [k.trim(), v])
        )
      : undefined;

    try {
      return await orchestrator.addAntigravityMcpServer({
        ...parsed.data,
        ...(cleanHeaders ? { headers: cleanHeaders } : {}),
        ...(cleanEnv ? { env: cleanEnv } : {})
      });
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to register MCP server.'
      });
    }
  });

  app.delete('/api/antigravity/mcp/:name', { preHandler: requireAuth }, async (request, reply) => {
    const { name } = request.params as { name: string };
    const cleanName = (name || '').trim();
    if (!MCP_SERVER_NAME_RE.test(cleanName)) {
      return reply.code(400).send({ error: 'Invalid MCP server name.' });
    }
    try {
      return await orchestrator.removeAntigravityMcpServer(cleanName);
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to remove MCP server.'
      });
    }
  });

  app.post(
    '/api/antigravity/mcp/:name/toggle',
    { preHandler: requireAuth },
    async (request, reply) => {
      const { name } = request.params as { name: string };
      const cleanName = (name || '').trim();
      if (!MCP_SERVER_NAME_RE.test(cleanName)) {
        return reply.code(400).send({ error: 'Invalid MCP server name.' });
      }
      const parsed = mcpServerToggleSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Field "enabled" must be a boolean.' });
      }
      try {
        return await orchestrator.toggleAntigravityMcpServer(cleanName, parsed.data.enabled);
      } catch (err) {
        return reply.code(502).send({
          error: err instanceof Error ? err.message : 'Failed to toggle MCP server.'
        });
      }
    }
  );

  // Gemini / Antigravity Skills CRUD
  app.get('/api/antigravity/skills', { preHandler: requireAuth }, async () => {
    return orchestrator.listAntigravitySkills();
  });

  app.post('/api/antigravity/skills', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = geminiSkillSaveSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid Gemini skill payload.'
      });
    }
    try {
      return await orchestrator.saveAntigravitySkill(parsed.data);
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to save Gemini skill.'
      });
    }
  });

  app.delete('/api/antigravity/skills/:name', { preHandler: requireAuth }, async (request, reply) => {
    const { name } = request.params as { name: string };
    const query = request.query as { scope?: string };
    const cleanName = (name || '').trim().toLowerCase();
    if (!SKILL_NAME_RE.test(cleanName)) {
      return reply.code(400).send({ error: 'Invalid Gemini skill name.' });
    }
    const scope = query.scope === 'workspace' ? 'workspace' : 'global';
    try {
      return await orchestrator.removeAntigravitySkill(cleanName, scope);
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to remove Gemini skill.'
      });
    }
  });

  // Sandbox Interactive Terminal & Gemini CLI Auth routes
  app.get('/api/antigravity/terminal/status', { preHandler: requireAuth }, async () => {
    return orchestrator.getAntigravityTerminalStatus();
  });

  app.get('/api/antigravity/terminal/stream', { preHandler: requireAuth }, async (request, reply) => {
    const streamReq = orchestrator.getAntigravityTerminalStreamRequest();
    if (!streamReq.enabled) {
      return reply.code(503).send({ error: 'Antigravity sandbox bridge is disabled.' });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    const abortController = new AbortController();
    const cleanup = () => {
      abortController.abort();
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    };
    request.raw.on('close', cleanup);

    try {
      const upstream = await fetch(streamReq.url, {
        method: 'GET',
        headers: streamReq.headers,
        signal: abortController.signal
      });

      if (!upstream.ok || !upstream.body) {
        const errPayload = {
          bridgeReachable: false,
          bridgeError: `Terminal stream unavailable (HTTP ${upstream.status}).`
        };
        reply.raw.write(`event: bridge_error\ndata: ${JSON.stringify(errPayload)}\n\n`);
        cleanup();
        return;
      }

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && !reply.raw.writableEnded && !reply.raw.destroyed) {
          reply.raw.write(Buffer.from(value));
        }
      }
    } catch (err) {
      if (!abortController.signal.aborted && !reply.raw.writableEnded && !reply.raw.destroyed) {
        const errPayload = {
          bridgeReachable: false,
          bridgeError: err instanceof Error ? err.message : 'Terminal stream disconnected.'
        };
        reply.raw.write(`event: bridge_error\ndata: ${JSON.stringify(errPayload)}\n\n`);
      }
    } finally {
      request.raw.off('close', cleanup);
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });

  app.post('/api/antigravity/terminal/start', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        mode: z.enum(['shell', 'gemini_auth', 'gemini_cli']).default('shell'),
        command: z.string().max(400).optional(),
        cols: z.number().int().min(40).max(300).optional(),
        rows: z.number().int().min(10).max(120).optional()
      })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid terminal start payload.' });
    }
    try {
      return await orchestrator.startAntigravityTerminal(
        parsed.data.mode,
        parsed.data.command,
        parsed.data.cols,
        parsed.data.rows
      );
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to start sandbox terminal.'
      });
    }
  });

  app.post('/api/antigravity/terminal/resize', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        cols: z.number().int().min(40).max(300),
        rows: z.number().int().min(10).max(120)
      })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid resize dimensions.' });
    }
    return orchestrator.resizeAntigravityTerminal(parsed.data.cols, parsed.data.rows);
  });

  app.post('/api/antigravity/terminal/input', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        data: z.string().max(4000)
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Field "data" is required.' });
    }
    try {
      return await orchestrator.sendAntigravityTerminalInput(parsed.data.data);
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to send input to terminal.'
      });
    }
  });

  app.post('/api/antigravity/terminal/stop', { preHandler: requireAuth }, async (request, reply) => {
    try {
      return await orchestrator.stopAntigravityTerminal();
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to stop terminal session.'
      });
    }
  });

  app.post('/api/antigravity/terminal/clear', { preHandler: requireAuth }, async () => {
    return orchestrator.clearAntigravityTerminal();
  });

  // Code Graph (Graphify / Workspace Scanner) routes
  app.get('/api/graph', { preHandler: requireAuth }, async () => {
    return orchestrator.getCodeGraph(false);
  });

  app.post('/api/graph/scan', { preHandler: requireAuth }, async () => {
    return orchestrator.getCodeGraph(true);
  });

  // Soul & Long-Term Memory configuration + CRUD
  app.put('/api/config/soul', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = soulPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid Soul configuration.'
      });
    }
    settings.saveSoul(parsed.data);
    orchestrator.reloadSoul();
    return settings.getAllMasked();
  });

  app.get('/api/soul/preview', { preHandler: requireAuth }, async () => {
    return { compiledPrompt: orchestrator.getCompiledSoulPrompt() };
  });

  app.get('/api/memory', { preHandler: requireAuth }, async (request) => {
    if (!memory) return { items: [] };
    const query = request.query as { q?: string; category?: string };
    return {
      items: memory.list({
        search: typeof query.q === 'string' ? query.q : undefined,
        category: typeof query.category === 'string' ? query.category : undefined
      })
    };
  });

  app.post('/api/memory', { preHandler: requireAuth }, async (request, reply) => {
    if (!memory) {
      return reply.code(503).send({ error: 'Memory store is unavailable.' });
    }
    const parsed = memoryCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid memory entry.'
      });
    }
    try {
      const item = memory.create({ ...parsed.data, source: 'user' });
      orchestrator.reloadSoul();
      orchestrator.recordSystemAudit('Soul & Memory', `Added memory [${item.category}]: ${item.title}`);
      return { item };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to create memory.'
      });
    }
  });

  app.put('/api/memory/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!memory) {
      return reply.code(503).send({ error: 'Memory store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid memory ID.' });
    }
    const parsed = memoryUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid memory update.'
      });
    }
    try {
      const item = memory.update(id, parsed.data);
      orchestrator.reloadSoul();
      return { item };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to update memory.'
      });
    }
  });

  app.delete('/api/memory/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!memory) {
      return reply.code(503).send({ error: 'Memory store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid memory ID.' });
    }
    const existing = memory.getById(id);
    if (!existing) {
      return reply.code(404).send({ error: 'Memory entry not found.' });
    }
    memory.delete(id);
    orchestrator.reloadSoul();
    orchestrator.recordSystemAudit('Soul & Memory', `Deleted memory "${existing.title}".`);
    return { ok: true };
  });

  // Credential Vault CRUD (dashboard operator only; NEVER returns plaintext secrets)
  app.get('/api/vault', { preHandler: requireAuth }, async (request) => {
    if (!vault) return { items: [] };
    const query = request.query as { q?: string; category?: string };
    const q = typeof query.q === 'string' ? query.q : '';
    const cat =
      query.category === 'web' ||
      query.category === 'ssh' ||
      query.category === 'api' ||
      query.category === 'database' ||
      query.category === 'other'
        ? (query.category as VaultCategory)
        : undefined;
    return { items: vault.listMasked(q, cat) };
  });

  app.post('/api/vault', { preHandler: requireAuth }, async (request, reply) => {
    if (!vault) {
      return reply.code(503).send({ error: 'Credential vault store is unavailable.' });
    }
    const parsed = vaultCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid vault entry.' });
    }
    try {
      const created = vault.create(parsed.data);
      orchestrator.recordSystemAudit('Credential Vault', `Created vault credential "${created.alias}" (${created.category}).`);
      return { item: created };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to create credential.'
      });
    }
  });

  app.put('/api/vault/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!vault) {
      return reply.code(503).send({ error: 'Credential vault store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid credential ID.' });
    }
    const parsed = vaultUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid vault update.' });
    }
    try {
      const updated = vault.update(id, parsed.data);
      orchestrator.recordSystemAudit('Credential Vault', `Updated vault credential "${updated.alias}".`);
      return { item: updated };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to update credential.'
      });
    }
  });

  app.delete('/api/vault/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!vault) {
      return reply.code(503).send({ error: 'Credential vault store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid credential ID.' });
    }
    const existing = vault.getByIdMasked(id);
    if (!existing) {
      return reply.code(404).send({ error: 'Credential not found.' });
    }
    vault.delete(id);
    orchestrator.recordSystemAudit('Credential Vault', `Deleted vault credential "${existing.alias}".`);
    return { ok: true };
  });

  // Zero-exposure host broker endpoints (authenticated via Antigravity Bridge Secret)
  app.get('/api/bridge/vault/list', { preHandler: requireBridgeSecret }, async () => {
    if (!vault) return { items: [] };
    return { items: vault.listForAgent() };
  });

  app.post('/api/bridge/vault/resolve', { preHandler: requireBridgeSecret }, async (request, reply) => {
    if (!vault) {
      return reply.code(503).send({ error: 'Credential vault store is unavailable.' });
    }
    const parsed = z
      .object({
        alias: z.string().trim().min(1).max(64),
        purpose: z.string().trim().max(120).optional()
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Credential alias is required.' });
    }

    const res = vault.resolveForBroker(parsed.data.alias);
    if (res.status === 'not_found') {
      return reply.code(404).send({ error: `Vault alias "${parsed.data.alias}" not found.` });
    }
    if (res.status === 'forbidden') {
      orchestrator.recordSystemAudit(
        'Vault Broker',
        `Blocked agent broker access to "${parsed.data.alias}" (allowAgentUse is disabled).`,
        'skipped'
      );
      return reply.code(403).send({
        error: `Vault alias "${parsed.data.alias}" is disabled for agent broker access.`
      });
    }

    orchestrator.recordSystemAudit(
      'Vault Broker',
      `Broker injected credential "${res.entry.alias}" (${parsed.data.purpose || 'exec'}).`
    );
    return { credential: res.entry };
  });

  // Callback from host agy-bridge.ts when an async background coding task finishes
  app.post(
    '/api/bridge/antigravity/job-complete',
    { preHandler: requireBridgeSecret },
    async (request, reply) => {
      const parsed = z
        .object({
          jobId: z.string().trim().min(1).max(80),
          task: z
            .string()
            .default('')
            .transform((val) => val.slice(0, 4000)),
          status: z.enum(['completed', 'failed', 'cancelled']),
          reply: z
            .string()
            .optional()
            .transform((val) => (val === undefined ? undefined : val.slice(0, 16000))),
          error: z
            .string()
            .optional()
            .transform((val) => (val === undefined ? undefined : val.slice(0, 2000))),
          startedAt: z.number().optional(),
          finishedAt: z.number().optional(),
          latencyMs: z.number().optional()
        })
        .safeParse(request.body);
      if (!parsed.success) {
        orchestrator.recordSystemAudit(
          'Antigravity Job',
          `Rejected job-complete callback payload: ${parsed.error.issues[0]?.message ?? 'invalid schema'}.`,
          'error'
        );
        return reply.code(400).send({ error: 'Invalid job completion payload.' });
      }
      await orchestrator.handleBackgroundJobComplete({
        jobId: parsed.data.jobId,
        task: parsed.data.task,
        status: parsed.data.status,
        reply: parsed.data.reply,
        error: parsed.data.error,
        startedAt: parsed.data.startedAt ?? Date.now(),
        finishedAt: parsed.data.finishedAt,
        latencyMs: parsed.data.latencyMs
      });
      return { ok: true };
    }
  );

  // Authenticated broker endpoint allowing Antigravity CLI (scripts/agy-whatsapp.ts) to send files to authorized WhatsApp chats
  app.post(
    '/api/bridge/whatsapp/send-file',
    { preHandler: requireBridgeSecret, bodyLimit: 24 * 1024 * 1024 },
    async (request, reply) => {
      const parsed = z
        .object({
          fileName: z.string().trim().min(1).max(200),
          mimeType: z.string().trim().max(150).default('application/octet-stream'),
          base64: z.string().min(1),
          caption: z.string().max(1500).optional(),
          targetJid: z.string().trim().max(200).optional()
        })
        .safeParse(request.body);

      if (!parsed.success) {
        return reply.code(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp file payload.'
        });
      }

      const data = Buffer.from(parsed.data.base64, 'base64');
      if (data.length === 0) {
        return reply.code(400).send({ error: 'Uploaded file payload is empty.' });
      }
      if (data.length > 15 * 1024 * 1024) {
        return reply.code(413).send({ error: 'File exceeds the 15 MB WhatsApp limit.' });
      }

      try {
        const result = await orchestrator.sendWhatsAppFileFromBridge({
          fileName: path.basename(parsed.data.fileName),
          mimeType: parsed.data.mimeType || 'application/octet-stream',
          data,
          caption: parsed.data.caption,
          targetJid: parsed.data.targetJid
        });
        return { ok: true, ...result };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to send file to WhatsApp.';
        const statusCode = message.includes('unauthorized contact') ? 403 : 400;
        return reply.code(statusCode).send({ error: message });
      }
    }
  );

  // Authenticated broker endpoint allowing Antigravity CLI / bot to save generated files into File Manager
  app.post(
    '/api/bridge/files/save',
    { preHandler: requireBridgeSecret, bodyLimit: 26 * 1024 * 1024 },
    async (request, reply) => {
      const parsed = z
        .object({
          fileName: z.string().trim().min(1).max(200),
          base64: z.string().min(1),
          folder: z.string().trim().max(200).default('bot-outputs')
        })
        .safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid file save payload.'
        });
      }
      const data = Buffer.from(parsed.data.base64, 'base64');
      try {
        const saved = orchestrator.files.saveFile({
          folderPath: parsed.data.folder || 'bot-outputs',
          fileName: parsed.data.fileName,
          data,
          avoidOverwrite: true
        });
        return { ok: true, file: saved };
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Failed to save bot file.'
        });
      }
    }
  );

  const scheduleChannelsSchema = z
    .object({
      zello: z.boolean().optional(),
      whatsapp: z.boolean().optional(),
      telegram: z.boolean().optional()
    })
    .optional();

  const scheduleCreateSchema = z.object({
    smartText: z.string().trim().max(1200).optional(),
    name: z.string().trim().max(140).optional(),
    kind: z.enum(['reminder', 'cron']).optional(),
    scheduleType: z.enum(['once', 'cron', 'interval']).optional(),
    cronExpr: z.string().trim().max(120).nullable().optional(),
    intervalSec: z.number().int().min(10).max(30 * 86400).nullable().optional(),
    runAt: z.number().int().positive().nullable().optional(),
    timezone: z.string().trim().max(80).optional(),
    actionType: z.enum(['announce', 'subagent_task', 'webhook']).optional(),
    payloadText: z.string().max(4000).optional(),
    webhookUrl: z.string().trim().max(1000).nullable().optional(),
    isolated: z.boolean().optional(),
    channels: scheduleChannelsSchema,
    quietStart: z.string().trim().max(10).nullable().optional(),
    quietEnd: z.string().trim().max(10).nullable().optional(),
    quietMode: z.enum(['mute_zello', 'skip', 'allow']).optional(),
    enabled: z.boolean().optional(),
    maxRuns: z.number().int().min(1).max(100_000).nullable().optional()
  });

  const scheduleUpdateSchema = scheduleCreateSchema.omit({ smartText: true });

  // Operator Smart Cronjobs & Reminders API
  app.get('/api/schedules', { preHandler: requireAuth }, async (request) => {
    const query = request.query as { kind?: string; limit?: string };
    const kind =
      query.kind === 'reminder' || query.kind === 'cron' ? query.kind : 'all';
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 50) || 50));
    return {
      schedules: schedules ? schedules.list({ kind }) : [],
      recentRuns: schedules ? schedules.listRuns(limit) : [],
      serverTime: Date.now(),
      defaultTimezone: getDefaultTimezone()
    };
  });

  app.post('/api/schedules/parse', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        text: z.string().trim().min(1, 'Enter a reminder or cron phrase.').max(1200),
        timezone: z.string().trim().max(80).optional()
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid schedule phrase.'
      });
    }
    try {
      return {
        parsed: parseSmartScheduleInput(parsed.data.text, parsed.data.timezone)
      };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Unable to parse schedule expression.'
      });
    }
  });

  app.post('/api/schedules', { preHandler: requireAuth }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const parsed = scheduleCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid schedule payload.'
      });
    }
    try {
      const created = schedules.create({ ...parsed.data, source: 'user' });
      orchestrator.recordSystemAudit(
        'Scheduler',
        `Created ${created.kind} "${created.name}" (${created.humanSchedule ?? created.scheduleType}).`
      );
      return reply.code(201).send({ schedule: created });
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to create schedule.'
      });
    }
  });

  app.put('/api/schedules/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    const parsed = scheduleUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid schedule update payload.'
      });
    }
    try {
      const updated = schedules.update(id, parsed.data);
      if (!updated) return reply.code(404).send({ error: 'Schedule not found.' });
      orchestrator.recordSystemAudit(
        'Scheduler',
        `Updated ${updated.kind} "${updated.name}" (${updated.enabled ? 'enabled' : 'paused'}).`
      );
      return { schedule: updated };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to update schedule.'
      });
    }
  });

  app.post('/api/schedules/:id/run', { preHandler: requireAuth }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    try {
      const outcome = await orchestrator.triggerScheduleNow(id);
      return { ok: outcome.status !== 'error', ...outcome };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to trigger schedule.';
      const code = message.includes('not found') ? 404 : 400;
      return reply.code(code).send({ error: message });
    }
  });

  app.post('/api/schedules/:id/snooze', { preHandler: requireAuth }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    const parsed = z
      .object({ minutes: z.number().int().min(1).max(1440).default(10) })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Minutes must be between 1 and 1440.' });
    }
    const snoozed = schedules.snooze(id, parsed.data.minutes);
    if (!snoozed) return reply.code(404).send({ error: 'Schedule not found.' });
    orchestrator.recordSystemAudit(
      'Scheduler',
      `Snoozed "${snoozed.name}" by ${parsed.data.minutes} minute(s).`
    );
    return { schedule: snoozed };
  });

  app.delete('/api/schedules/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    const existing = schedules.getById(id);
    if (!existing) return reply.code(404).send({ error: 'Schedule not found.' });
    schedules.delete(id);
    orchestrator.recordSystemAudit('Scheduler', `Deleted ${existing.kind} "${existing.name}".`, 'skipped');
    return { ok: true };
  });

  // Authenticated Bridge Broker API for Antigravity Subagents (scripts/agy-schedule.ts)
  app.get('/api/bridge/schedules', { preHandler: requireBridgeSecret }, async (request) => {
    const query = request.query as { kind?: string };
    const kind =
      query.kind === 'reminder' || query.kind === 'cron' ? query.kind : 'all';
    return {
      schedules: schedules ? schedules.list({ kind }) : [],
      defaultTimezone: getDefaultTimezone()
    };
  });

  app.post('/api/bridge/schedules/parse', { preHandler: requireBridgeSecret }, async (request, reply) => {
    const parsed = z
      .object({
        text: z.string().trim().min(1).max(1200),
        timezone: z.string().trim().max(80).optional()
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid phrase.' });
    }
    try {
      return { parsed: parseSmartScheduleInput(parsed.data.text, parsed.data.timezone) };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Parse failed.' });
    }
  });

  app.post('/api/bridge/schedules', { preHandler: requireBridgeSecret }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const parsed = scheduleCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid schedule payload.'
      });
    }
    try {
      const created = schedules.create({ ...parsed.data, source: 'agent' });
      orchestrator.recordSystemAudit(
        'Scheduler (Agent)',
        `Agent created ${created.kind} #${created.id} "${created.name}" (${created.humanSchedule ?? created.scheduleType}).`
      );
      return reply.code(201).send({ schedule: created });
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to create schedule.'
      });
    }
  });

  app.put('/api/bridge/schedules/:id', { preHandler: requireBridgeSecret }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    const parsed = scheduleUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid schedule update payload.'
      });
    }
    try {
      const updated = schedules.update(id, parsed.data);
      if (!updated) return reply.code(404).send({ error: 'Schedule not found.' });
      orchestrator.recordSystemAudit(
        'Scheduler (Agent)',
        `Agent updated ${updated.kind} #${updated.id} "${updated.name}".`
      );
      return { schedule: updated };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to update schedule.'
      });
    }
  });

  app.post('/api/bridge/schedules/:id/snooze', { preHandler: requireBridgeSecret }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    const parsed = z
      .object({ minutes: z.number().int().min(1).max(1440).default(10) })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Minutes must be between 1 and 1440.' });
    }
    const snoozed = schedules.snooze(id, parsed.data.minutes);
    if (!snoozed) return reply.code(404).send({ error: 'Schedule not found.' });
    orchestrator.recordSystemAudit(
      'Scheduler (Agent)',
      `Agent snoozed #${snoozed.id} "${snoozed.name}" by ${parsed.data.minutes} minute(s).`
    );
    return { schedule: snoozed };
  });

  app.post('/api/bridge/schedules/:id/run', { preHandler: requireBridgeSecret }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    try {
      const outcome = await orchestrator.triggerScheduleNow(id);
      return { ok: outcome.status !== 'error', ...outcome };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to run schedule.';
      return reply.code(message.includes('not found') ? 404 : 400).send({ error: message });
    }
  });

  app.delete('/api/bridge/schedules/:id', { preHandler: requireBridgeSecret }, async (request, reply) => {
    if (!schedules) {
      return reply.code(503).send({ error: 'Schedule store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid schedule ID.' });
    }
    const existing = schedules.getById(id);
    if (!existing) return reply.code(404).send({ error: 'Schedule not found.' });
    schedules.delete(id);
    orchestrator.recordSystemAudit(
      'Scheduler (Agent)',
      `Agent deleted ${existing.kind} #${existing.id} "${existing.name}".`,
      'skipped'
    );
    return { ok: true };
  });

  // Operator File Manager endpoints
  app.get('/api/files', { preHandler: requireAuth }, async (request, reply) => {
    const query = request.query as { path?: string; q?: string };
    try {
      return orchestrator.files.list(query.path ?? '', query.q ?? '');
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to list files.'
      });
    }
  });

  app.post('/api/files/folder', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        parentPath: z.string().max(400).default(''),
        name: z.string().trim().min(1, 'Enter a folder name.').max(140)
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid folder payload.'
      });
    }
    try {
      const folder = orchestrator.files.createFolder(parsed.data.parentPath, parsed.data.name);
      return { ok: true, folder };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to create folder.'
      });
    }
  });

  app.post('/api/files/upload', { preHandler: requireAuth }, async (request, reply) => {
    const query = request.query as { path?: string };
    const folderPath = (query.path ?? '').trim() || 'uploads';
    const uploaded = [];
    try {
      const parts = request.parts();
      for await (const part of parts) {
        if (part.type !== 'file') continue;
        const buf = await part.toBuffer();
        if (buf.length === 0) continue;
        const saved = orchestrator.files.saveFile({
          folderPath,
          fileName: part.filename || 'upload.bin',
          data: buf,
          avoidOverwrite: true
        });
        uploaded.push(saved);
      }
      if (uploaded.length === 0) {
        return reply.code(400).send({ error: 'Select at least one non-empty file to upload.' });
      }
      return {
        ok: true,
        uploaded,
        list: orchestrator.files.list(folderPath)
      };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to upload file.'
      });
    }
  });

  app.post('/api/files/move', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        sourcePath: z.string().trim().min(1).max(500),
        destinationPath: z.string().trim().min(1).max(500)
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid move payload.'
      });
    }
    try {
      const entry = orchestrator.files.move(parsed.data.sourcePath, parsed.data.destinationPath);
      return { ok: true, entry };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to move or rename item.'
      });
    }
  });

  app.delete('/api/files', { preHandler: requireAuth }, async (request, reply) => {
    const query = request.query as { path?: string };
    const targetPath = (query.path ?? '').trim();
    if (!targetPath) {
      return reply.code(400).send({ error: 'Query parameter "path" is required.' });
    }
    try {
      const res = orchestrator.files.remove(targetPath);
      return { ok: true, ...res };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to delete item.'
      });
    }
  });

  app.get('/api/files/download', { preHandler: requireAuth }, async (request, reply) => {
    const query = request.query as { path?: string; inline?: string };
    const targetPath = (query.path ?? '').trim();
    if (!targetPath) {
      return reply.code(400).send({ error: 'Query parameter "path" is required.' });
    }
    try {
      const file = orchestrator.files.readFile(targetPath);
      const inlineRequested = query.inline === '1' || query.inline === 'true';
      const safeInline =
        inlineRequested &&
        !file.mimeType.startsWith('text/html') &&
        !file.mimeType.startsWith('image/svg');
      const disp = safeInline ? 'inline' : 'attachment';
      const encodedName = encodeURIComponent(file.name);
      reply.header('Content-Type', file.mimeType);
      reply.header(
        'Content-Disposition',
        `${disp}; filename="${file.name.replace(/["\\]/g, '_')}"; filename*=UTF-8''${encodedName}`
      );
      reply.header('Cache-Control', 'no-store');
      return reply.send(file.data);
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'File not found.'
      });
    }
  });

  app.post('/api/files/send-whatsapp', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        path: z.string().trim().min(1).max(500),
        caption: z.string().max(1000).optional()
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp send request.'
      });
    }
    try {
      const res = await orchestrator.sendManagedFileToWhatsApp(parsed.data.path, parsed.data.caption);
      return { ok: true, ...res };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to send file via WhatsApp.'
      });
    }
  });

  app.post('/api/files/send-telegram', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({
        path: z.string().trim().min(1).max(500),
        caption: z.string().max(1000).optional()
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid Telegram file send request.'
      });
    }
    try {
      const res = await orchestrator.sendManagedFileToTelegram(parsed.data.path, parsed.data.caption);
      return { ok: true, ...res };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to send file via Telegram.'
      });
    }
  });

  app.put('/api/config/stt', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = sttPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid STT configuration.' });
    }
    if (isUrlLikeApiKey(parsed.data.apiKey)) {
      return reply.code(400).send({
        error: 'STT API key cannot be a URL (http/https/ws). Check if browser autofill filled the API key field.'
      });
    }
    settings.saveStt(parsed.data);
    orchestrator.notifyConfigChanged();
    return settings.getAllMasked();
  });

  // Voice Identity & Speaker Profiles
  app.put('/api/config/voice-identity', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = voiceIdentityPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid Voice Identity configuration.'
      });
    }
    settings.saveVoiceIdentity(parsed.data);
    orchestrator.notifyConfigChanged();
    return settings.getAllMasked();
  });

  app.get('/api/voice-profiles', { preHandler: requireAuth }, async () => {
    const status = orchestrator.getVoiceIdentityStatus();
    return {
      profiles: voiceProfiles ? voiceProfiles.list() : [],
      ...status,
      config: settings.getVoiceIdentity()
    };
  });

  app.post('/api/voice-profiles/prepare-model', { preHandler: requireAuth }, async (_request, reply) => {
    try {
      const status = await orchestrator.prepareVoiceIdentityModel();
      return {
        profiles: voiceProfiles ? voiceProfiles.list() : [],
        ...status,
        config: settings.getVoiceIdentity()
      };
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to prepare ONNX voiceprint model.'
      });
    }
  });

  app.post('/api/voice-profiles/enroll', { preHandler: requireAuth }, async (request, reply) => {
    if (!voiceProfiles) {
      return reply.code(503).send({ error: 'Voice profile store is unavailable.' });
    }
    try {
      let audioBuffer: Buffer | null = null;
      let fileName = 'voice-sample.webm';
      let mimeType = 'audio/webm';
      let name = '';
      let roleRaw = 'member';
      let profileIdRaw = '';

      for await (const part of request.parts()) {
        if (part.type === 'file') {
          fileName = part.filename || fileName;
          mimeType = part.mimetype || mimeType;
          if (!ALLOWED_AUDIO_MIME_RE.test(mimeType) && !ALLOWED_AUDIO_EXT_RE.test(fileName)) {
            return reply.code(400).send({
              error: 'Unsupported file type. Upload an audio file (wav, mp3, ogg, webm, m4a, flac, aac, or opus).'
            });
          }
          const buf = await part.toBuffer();
          if (buf.length > MAX_VOICE_UPLOAD_BYTES) {
            return reply.code(413).send({ error: 'Uploaded voice sample exceeds the 12 MB limit.' });
          }
          audioBuffer = buf;
        } else if (part.type === 'field') {
          const val = typeof part.value === 'string' ? part.value : String(part.value ?? '');
          if (part.fieldname === 'name') name = val.trim();
          else if (part.fieldname === 'role') roleRaw = val.trim();
          else if (part.fieldname === 'profileId') profileIdRaw = val.trim();
        }
      }

      if (!audioBuffer || audioBuffer.length === 0) {
        return reply.code(400).send({ error: 'Attach a non-empty audio file to enroll a voice profile.' });
      }

      let profileId: number | undefined;
      if (profileIdRaw) {
        const parsedId = Number(profileIdRaw);
        if (!Number.isInteger(parsedId) || parsedId <= 0) {
          return reply.code(400).send({ error: 'Invalid profileId.' });
        }
        profileId = parsedId;
      }

      const roleCheck = voiceProfileRoleSchema.safeParse(roleRaw || 'member');
      if (!roleCheck.success) {
        return reply.code(400).send({ error: 'Role must be owner, member, guest, or unknown.' });
      }

      if (profileId === undefined) {
        if (!name || name.length > 80) {
          return reply.code(400).send({ error: 'Enter a speaker name between 1 and 80 characters.' });
        }
      }

      const result = await orchestrator.enrollVoiceProfile({
        audioBuffer,
        name,
        role: roleCheck.data as VoiceProfileRole,
        profileId
      });
      return result;
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to enroll voice profile.'
      });
    }
  });

  app.post('/api/voice-profiles/identify', { preHandler: requireAuth }, async (request, reply) => {
    if (!voiceProfiles) {
      return reply.code(503).send({ error: 'Voice profile store is unavailable.' });
    }
    try {
      const part = await request.file();
      if (!part) {
        return reply.code(400).send({ error: 'Attach an audio file to test voice identification.' });
      }
      const filename = part.filename || 'voice-test.webm';
      const mimetype = part.mimetype || 'audio/webm';
      if (!ALLOWED_AUDIO_MIME_RE.test(mimetype) && !ALLOWED_AUDIO_EXT_RE.test(filename)) {
        return reply.code(400).send({
          error: 'Unsupported file type. Upload an audio file (wav, mp3, ogg, webm, m4a, flac, aac, or opus).'
        });
      }
      const buffer = await part.toBuffer();
      if (buffer.length === 0) {
        return reply.code(400).send({ error: 'Uploaded audio file is empty.' });
      }
      if (buffer.length > MAX_VOICE_UPLOAD_BYTES) {
        return reply.code(413).send({ error: 'Uploaded audio clip exceeds the 12 MB limit.' });
      }
      return await orchestrator.identifyVoiceClip(buffer);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Voice identification failed.'
      });
    }
  });

  app.patch('/api/voice-profiles/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!voiceProfiles) {
      return reply.code(503).send({ error: 'Voice profile store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid voice profile ID.' });
    }
    const parsed = voiceProfilePatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid voice profile update.'
      });
    }
    try {
      const profile = voiceProfiles.update(id, parsed.data);
      orchestrator.recordSystemAudit(
        'Voice Identity',
        `Updated voice profile #${profile.id} to "${profile.name}" (${profile.role}).`
      );
      return { profile };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update voice profile.';
      return reply.code(msg.includes('not found') ? 404 : 400).send({ error: msg });
    }
  });

  app.post('/api/voice-profiles/:id/merge', { preHandler: requireAuth }, async (request, reply) => {
    if (!voiceProfiles) {
      return reply.code(503).send({ error: 'Voice profile store is unavailable.' });
    }
    const sourceId = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return reply.code(400).send({ error: 'Invalid source voice profile ID.' });
    }
    const parsed = voiceProfileMergeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Valid targetProfileId is required.'
      });
    }
    try {
      const source = voiceProfiles.getSummaryById(sourceId);
      const merged = voiceProfiles.merge(sourceId, parsed.data.targetProfileId);
      orchestrator.recordSystemAudit(
        'Voice Identity',
        `Merged "${source?.name ?? `#${sourceId}`}" into "${merged.name}" (${merged.sampleCount} samples).`
      );
      return { profile: merged };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to merge voice profiles.';
      return reply.code(msg.includes('not found') ? 404 : 400).send({ error: msg });
    }
  });

  app.get('/api/voice-profiles/:id/sample', { preHandler: requireAuth }, async (request, reply) => {
    if (!voiceProfiles) {
      return reply.code(503).send({ error: 'Voice profile store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid voice profile ID.' });
    }
    const samplePath = voiceProfiles.getSamplePath(id);
    if (!samplePath) {
      return reply.code(404).send({ error: 'No audio sample is available for this voice profile.' });
    }
    const wavBuffer = fs.readFileSync(samplePath);
    reply.header('Content-Type', 'audio/wav');
    reply.header('Content-Length', String(wavBuffer.length));
    reply.header('Content-Disposition', `inline; filename="voice-profile-${id}.wav"`);
    return reply.send(wavBuffer);
  });

  app.delete('/api/voice-profiles/:id', { preHandler: requireAuth }, async (request, reply) => {
    if (!voiceProfiles) {
      return reply.code(503).send({ error: 'Voice profile store is unavailable.' });
    }
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: 'Invalid voice profile ID.' });
    }
    const existing = voiceProfiles.getSummaryById(id);
    if (!existing) {
      return reply.code(404).send({ error: 'Voice profile not found.' });
    }
    voiceProfiles.delete(id);
    orchestrator.recordSystemAudit('Voice Identity', `Deleted voice profile "${existing.name}".`);
    return { ok: true };
  });

  app.put('/api/config/tts', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = ttsPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid TTS configuration.' });
    }
    if (isUrlLikeApiKey(parsed.data.apiKey)) {
      return reply.code(400).send({
        error: 'TTS API key cannot be a URL (http/https/ws). Check if browser autofill filled the API key field.'
      });
    }
    const data = { ...parsed.data };
    if (data.provider === 'elevenlabs') {
      try {
        data.baseUrl = getElevenLabsApiBaseUrl(data.baseUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid ElevenLabs API Base URL.'
        });
      }
    } else if (data.provider === 'google_gemini') {
      try {
        data.baseUrl = normalizeGoogleGeminiBaseUrl(data.baseUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Google Gemini API Base URL.'
        });
      }
    } else if (data.provider === 'google_gemini_live') {
      try {
        data.baseUrl = normalizeGoogleGeminiLiveBaseUrl(data.baseUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Google Gemini Live WebSocket URL.'
        });
      }
    } else if (data.provider === 'google_cloud') {
      try {
        data.baseUrl = normalizeGoogleCloudTtsBaseUrl(data.baseUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Google Cloud TTS API Base URL.'
        });
      }
      if (!data.model) {
        data.model = 'google-cloud-tts';
      }
    } else if (data.provider === 'microsoft_edge') {
      try {
        data.baseUrl = normalizeMicrosoftEdgeBaseUrl(data.baseUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Microsoft Edge TTS WebSocket URL.'
        });
      }
      if (!data.model) {
        data.model = 'edge-neural-tts';
      }
    } else if (data.provider === 'f5_tts') {
      try {
        data.baseUrl = normalizeF5TtsBaseUrl(data.baseUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid F5-TTS Backend URL.'
        });
      }
      if (!data.model) {
        data.model = 'f5-tts-gpu';
      }
    }
    settings.saveTts(data);
    orchestrator.notifyConfigChanged();
    return settings.getAllMasked();
  });

  // Rate limiter hook for test & synthesis preview routes
  const enforceTestRateLimit = async (
    request: { ip?: string },
    reply: { header: (k: string, v: string) => unknown; code: (n: number) => { send: (b: unknown) => unknown } }
  ) => {
    const rate = testEndpointLimiter.consume(request.ip || 'unknown');
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSec));
      return reply.code(429).send({
        error: `Too many test requests. Try again in ${rate.retryAfterSec} seconds.`,
        retryAfterSec: rate.retryAfterSec
      });
    }
  };

  // F5-TTS GPU Backend & Voice Profile Studio proxy routes (keeps API key strictly server-side)
  const resolveF5Connection = () => {
    const ttsCfg = settings.getTts();
    if (ttsCfg.provider === 'f5_tts') {
      return {
        baseUrl: normalizeF5TtsBaseUrl(ttsCfg.baseUrl),
        apiKey: ttsCfg.apiKey.trim(),
        ttsCfg
      };
    }
    return {
      baseUrl: normalizeF5TtsBaseUrl(process.env.F5_TTS_URL || DEFAULT_F5_TTS_BASE_URL),
      apiKey: (process.env.F5_TTS_API_KEY || '').trim(),
      ttsCfg
    };
  };

  app.get('/api/tts/f5/health', { preHandler: requireAuth }, async (_request, reply) => {
    try {
      const conn = resolveF5Connection();
      const health = await fetchF5TtsHealth(conn.baseUrl, conn.apiKey);
      return { reachable: true, baseUrl: conn.baseUrl, health };
    } catch (err) {
      return reply.code(502).send({
        reachable: false,
        error: err instanceof Error ? err.message : 'Failed to reach F5-TTS GPU backend.'
      });
    }
  });

  app.get('/api/tts/f5/voices', { preHandler: requireAuth }, async (_request, reply) => {
    try {
      const conn = resolveF5Connection();
      const items = await listF5TtsVoices(conn.baseUrl, conn.apiKey);
      return { baseUrl: conn.baseUrl, items };
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Failed to list F5-TTS voice profiles.'
      });
    }
  });

  app.post('/api/tts/f5/voices', { preHandler: requireAuth }, async (request, reply) => {
    let audioBuffer: Buffer | null = null;
    let fileName = 'reference.wav';
    let mimeType = 'audio/wav';
    const fields: Record<string, string> = {};

    try {
      const parts = request.parts();
      for await (const part of parts) {
        if (part.type === 'file') {
          if (part.fieldname === 'file' || !audioBuffer) {
            const chunks: Buffer[] = [];
            let total = 0;
            for await (const chunk of part.file) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              total += buf.length;
              if (total > 20 * 1024 * 1024) {
                return reply.code(400).send({ error: 'Uploaded audio exceeds 20 MB limit.' });
              }
              chunks.push(buf);
            }
            audioBuffer = Buffer.concat(chunks);
            fileName = part.filename || 'reference.wav';
            mimeType = part.mimetype || 'audio/wav';
          } else {
            part.file.resume();
          }
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to parse multipart voice upload.'
      });
    }

    const name = (fields.name || '').trim();
    if (!name) {
      return reply.code(400).send({ error: 'Voice profile name is required.' });
    }
    if (!audioBuffer || audioBuffer.length === 0) {
      return reply.code(400).send({ error: 'Upload or record a reference audio clip first.' });
    }

    const autoTranscribe = fields.autoTranscribe === 'true' || fields.autoTranscribe === '1';
    const refText = (fields.refText || '').trim();
    if (!refText && !autoTranscribe) {
      return reply.code(400).send({
        error: 'Enter the Reference Transcript (exact words spoken in the audio) or enable Auto-Transcribe.'
      });
    }

    try {
      const conn = resolveF5Connection();
      const voice = await createF5TtsVoice(conn.baseUrl, conn.apiKey, {
        name,
        refText,
        language: fields.language === 'en' ? 'en' : 'id',
        description: fields.description?.trim() || '',
        slug: fields.slug?.trim() || undefined,
        defaultSpeed: fields.defaultSpeed ? Number(fields.defaultSpeed) : undefined,
        defaultNfeStep: fields.defaultNfeStep ? Number(fields.defaultNfeStep) : undefined,
        defaultCfgStrength: fields.defaultCfgStrength ? Number(fields.defaultCfgStrength) : undefined,
        autoTranscribe,
        fileName,
        mimeType,
        audioBuffer
      });
      return { voice };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to create F5-TTS voice profile.'
      });
    }
  });

  app.patch('/api/tts/f5/voices/:id', { preHandler: requireAuth }, async (request, reply) => {
    const id = String((request.params as { id?: string }).id || '').trim();
    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      return reply.code(400).send({ error: 'Invalid voice profile ID.' });
    }
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        language: z.enum(['id', 'en']).optional(),
        refText: z.string().trim().min(1).max(1200).optional(),
        description: z.string().max(400).optional(),
        defaultSpeed: z.number().min(0.5).max(1.6).optional(),
        defaultNfeStep: z.number().int().min(8).max(64).optional(),
        defaultCfgStrength: z.number().min(0.5).max(4).optional()
      })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid voice update payload.' });
    }
    try {
      const conn = resolveF5Connection();
      const voice = await updateF5TtsVoice(conn.baseUrl, conn.apiKey, id, parsed.data);
      return { voice };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to update F5-TTS voice profile.'
      });
    }
  });

  app.delete('/api/tts/f5/voices/:id', { preHandler: requireAuth }, async (request, reply) => {
    const id = String((request.params as { id?: string }).id || '').trim();
    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      return reply.code(400).send({ error: 'Invalid voice profile ID.' });
    }
    try {
      const conn = resolveF5Connection();
      await deleteF5TtsVoice(conn.baseUrl, conn.apiKey, id);
      return { ok: true, deletedId: id };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to delete F5-TTS voice profile.'
      });
    }
  });

  app.get('/api/tts/f5/voices/:id/sample', { preHandler: requireAuth }, async (request, reply) => {
    const id = String((request.params as { id?: string }).id || '').trim();
    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      return reply.code(400).send({ error: 'Invalid voice profile ID.' });
    }
    try {
      const conn = resolveF5Connection();
      const sample = await fetchF5TtsVoiceSample(conn.baseUrl, conn.apiKey, id);
      reply.header('Content-Type', sample.contentType);
      reply.header('Cache-Control', 'no-store');
      return reply.send(sample.audioBuffer);
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'Voice sample not found.'
      });
    }
  });

  app.post(
    '/api/tts/f5/preview',
    { preHandler: [requireAuth, enforceTestRateLimit] },
    async (request, reply) => {
      const parsed = z
        .object({
          voice: z.string().trim().min(1).max(100),
          text: z.string().trim().min(1).max(1500),
          language: z.enum(['auto', 'id', 'en']).optional(),
          speed: z.number().min(0.5).max(1.6).optional(),
          nfeStep: z.number().int().min(8).max(64).optional(),
          cfgStrength: z.number().min(0.5).max(4).optional(),
          removeSilence: z.boolean().optional()
        })
        .safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid preview payload.' });
      }
      try {
        const conn = resolveF5Connection();
        const provider = new F5TtsProvider();
        const result = await provider.synthesize(parsed.data.text, {
          ...conn.ttsCfg,
          provider: 'f5_tts',
          baseUrl: conn.baseUrl,
          apiKey: conn.apiKey,
          voice: parsed.data.voice,
          languageType: parsed.data.language ?? 'auto',
          f5TtsSpeed: parsed.data.speed ?? conn.ttsCfg.f5TtsSpeed ?? 1,
          f5TtsNfeStep: parsed.data.nfeStep ?? conn.ttsCfg.f5TtsNfeStep ?? 28,
          f5TtsCfgStrength: parsed.data.cfgStrength ?? conn.ttsCfg.f5TtsCfgStrength ?? 2,
          f5TtsRemoveSilence: parsed.data.removeSilence ?? conn.ttsCfg.f5TtsRemoveSilence ?? false
        });
        return {
          audioBase64: result.audioBuffer.toString('base64'),
          contentType: result.contentType,
          latencyMs: result.latencyMs,
          rtf: result.rtf ?? null,
          modelUsed: result.modelUsed ?? null,
          voiceSlug: result.voiceSlug ?? parsed.data.voice
        };
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'F5-TTS preview synthesis failed.'
        });
      }
    }
  );

  // Runtime control actions
  app.post('/api/zello/reconnect', { preHandler: requireAuth }, async () => {
    orchestrator.zello.reconnect();
    return orchestrator.getSnapshot();
  });

  app.post('/api/zello/disconnect', { preHandler: requireAuth }, async () => {
    orchestrator.zello.disconnect(true);
    return orchestrator.getSnapshot();
  });

  app.post('/api/whatsapp/reconnect', { preHandler: requireAuth }, async () => {
    orchestrator.whatsapp.reconnect();
    return orchestrator.getSnapshot();
  });

  app.post('/api/telegram/reconnect', { preHandler: requireAuth }, async () => {
    orchestrator.telegram.reconnect();
    return orchestrator.getSnapshot();
  });

  app.post('/api/telegram/disconnect', { preHandler: requireAuth }, async () => {
    orchestrator.telegram.disconnect(true);
    return orchestrator.getSnapshot();
  });

  app.get('/api/telegram/chats', { preHandler: requireAuth }, async () => {
    return {
      items: orchestrator.telegram.listRecentChats()
    };
  });

  app.post('/api/whatsapp/reset', { preHandler: requireAuth }, async () => {
    contacts?.clear();
    await orchestrator.whatsapp.resetSession();
    return orchestrator.getSnapshot();
  });

  app.get('/api/whatsapp/contacts', { preHandler: requireAuth }, async (request) => {
    const query = request.query as { q?: string; limit?: string };
    const q = typeof query.q === 'string' ? query.q : '';
    const limit = Number(query.limit ?? '50') || 50;
    return {
      items: contacts ? contacts.search(q, limit) : []
    };
  });

  // Activity logs
  app.get('/api/logs', { preHandler: requireAuth }, async (request) => {
    const query = request.query as { limit?: string; status?: string };
    const limit = Number(query.limit ?? '100') || 100;
    const status =
      query.status === 'ok' || query.status === 'skipped' || query.status === 'error'
        ? (query.status as ActivityStatus)
        : undefined;
    return { items: logs.list(limit, status) };
  });

  app.delete('/api/logs', { preHandler: requireAuth }, async () => {
    logs.clear();
    return { ok: true };
  });

  // Test Bench routes (rate-limited to protect paid STT/TTS/WhatsApp APIs)
  app.post('/api/test/stt', { preHandler: [requireAuth, enforceTestRateLimit] }, async (request, reply) => {
    try {
      const part = await request.file();
      if (!part) {
        return reply.code(400).send({ error: 'Attach an audio file to test STT.' });
      }
      const filename = part.filename || 'test-audio.webm';
      const mimetype = part.mimetype || 'audio/webm';
      if (!ALLOWED_AUDIO_MIME_RE.test(mimetype) && !ALLOWED_AUDIO_EXT_RE.test(filename)) {
        return reply.code(400).send({
          error: 'Unsupported file type. Upload an audio file (wav, mp3, ogg, webm, m4a, flac, aac, or opus).'
        });
      }
      const buffer = await part.toBuffer();
      if (buffer.length === 0) {
        return reply.code(400).send({ error: 'Uploaded audio file is empty.' });
      }
      const result = await orchestrator.runTestStt(buffer, filename, mimetype);
      return result;
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'STT test failed.'
      });
    }
  });

  app.post('/api/test/tts', { preHandler: [requireAuth, enforceTestRateLimit] }, async (request, reply) => {
    const parsed = z
      .object({
        text: z.string().trim().min(1, 'Enter test text first.').max(1000),
        broadcastToZello: z.boolean().default(false)
      })
      .safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid TTS test request.' });
    }

    try {
      return await orchestrator.runTestTts(parsed.data.text, parsed.data.broadcastToZello);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'TTS test failed.'
      });
    }
  });

  app.post('/api/test/whatsapp', { preHandler: [requireAuth, enforceTestRateLimit] }, async (request, reply) => {
    const parsed = z
      .object({
        text: z.string().trim().min(1, 'Enter a message to send.').max(1000)
      })
      .safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp test payload.' });
    }

    try {
      return await orchestrator.sendTestWhatsAppMessage(parsed.data.text);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to send WhatsApp test message.'
      });
    }
  });

  app.post('/api/test/telegram', { preHandler: [requireAuth, enforceTestRateLimit] }, async (request, reply) => {
    const parsed = z
      .object({
        text: z.string().trim().min(1, 'Enter a message to send.').max(1000)
      })
      .safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid Telegram test payload.' });
    }

    try {
      return await orchestrator.sendTestTelegramMessage(parsed.data.text);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Failed to send Telegram test message.'
      });
    }
  });

  app.post('/api/test/antigravity', { preHandler: [requireAuth, enforceTestRateLimit] }, async (request, reply) => {
    const parsed = z
      .object({
        text: z.string().trim().min(1, 'Enter a prompt to test Antigravity Bridge.').max(1000),
        speakToZello: z.boolean().default(false)
      })
      .safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid Antigravity test payload.'
      });
    }

    try {
      return await orchestrator.runTestAntigravity(parsed.data.text, parsed.data.speakToZello);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : 'Antigravity Bridge test failed.'
      });
    }
  });

  // Live SSE stream for status, QR code, and activity logs
  app.get('/api/events', { preHandler: requireAuth }, async (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    reply.raw.write(': connected\n\n');

    const sendEvent = (eventName: string, data: unknown) => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent('snapshot', orchestrator.getSnapshot());

    const onSnapshot = (snap: BridgeSnapshot) => sendEvent('snapshot', snap);
    const onLog = (entry: ActivityLogEntry) => sendEvent('log', entry);

    orchestrator.on('snapshot', onSnapshot);
    orchestrator.on('log', onLog);

    const heartbeat = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(': keepalive\n\n');
      }
    }, 20000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      orchestrator.off('snapshot', onSnapshot);
      orchestrator.off('log', onLog);
    });
  });

  // Serve built Svelte SPA in production (when dist/web exists)
  const webDistDir = path.resolve(process.cwd(), 'dist/web');
  if (fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/'
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'API route not found.' });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
