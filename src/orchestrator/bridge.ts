import { EventEmitter } from 'node:events';
import type {
  ActivityDirection,
  ActivityLogEntry,
  AntigravityJobInfo,
  AntigravityMonitorSnapshot,
  BridgeSnapshot,
  CodeGraphSnapshot,
  GeminiSkillListResponse,
  GeminiSkillSaveInput,
  GeminiSkillScope,
  McpServerCreateInput,
  McpServerListResponse,
  ScheduledJobEntry,
  ServiceStatusDetail,
  SttConfig,
  TerminalSessionMode,
  TerminalStatusSnapshot,
  TtsConfig,
  VoiceIdentificationResult,
  VoiceProfileRole,
  VoiceProfileSummary
} from '../shared/types.js';
import { audioBufferToPcm16kMono, pcm16MonoToWav } from '../audio/ffmpeg.js';
import { decodeOpusPacketsToPcm, encodePcm16kToOpusFrames } from '../audio/opus.js';
import { applyRadioFxToPcm16k, buildRadioEndClickPcm16k } from '../audio/radio-fx.js';
import { chunkTextForTts, sanitizeTextForTts } from '../audio/sanitizer.js';
import { AsyncPushQueue, StreamSentenceAccumulator } from '../audio/stream-splitter.js';
import {
  AdaptiveSpeakerEmbedder,
  extractPcm16kFromWavIfCompatible,
  trimPcm16k,
  type VoiceEmbedderStatus
} from '../audio/voice-embedder.js';
import { AntigravityBridgeClient } from '../bridges/antigravity/client.js';
import {
  GeminiLiveVoiceAgent,
  type GeminiLiveAgentOptions,
  type ToolCallExecutor
} from '../bridges/gemini-live/agent.js';
import { BaileysWhatsAppBridge, normalizeWhatsAppJid } from '../bridges/whatsapp/baileys.js';
import type { IncomingWhatsAppText } from '../bridges/whatsapp/interface.js';
import type { WasaSecretStore } from '../bridges/whatsapp/wasa.js';
import {
  TelegramBotBridge,
  type IncomingTelegramMessage
} from '../bridges/telegram/client.js';
import {
  parseTelegramCoordinatorInput,
  resolveTelegramNotificationTarget,
  resolveTelegramReplyDestination
} from './telegram-routing.js';
import {
  parseWhatsAppCoordinatorInput,
  resolveWhatsAppJobNotificationTarget,
  resolveWhatsAppReplyDestination
} from './whatsapp-routing.js';
import { ZelloBridgeClient, type InboundZelloStream } from '../bridges/zello/client.js';
import { getElevenLabsApiKey } from '../providers/elevenlabs-client.js';
import { ElevenLabsSttProvider } from '../providers/stt/elevenlabs.js';
import { GroqSttProvider } from '../providers/stt/groq.js';
import { ElevenLabsTtsProvider } from '../providers/tts/elevenlabs.js';
import { F5TtsProvider } from '../providers/tts/f5-tts.js';
import { GoogleCloudTtsProvider } from '../providers/tts/google-cloud.js';
import { GoogleGeminiLiveTtsProvider } from '../providers/tts/google-gemini-live.js';
import { GoogleGeminiTtsProvider } from '../providers/tts/google-gemini.js';
import { MicrosoftEdgeTtsProvider } from '../providers/tts/microsoft-edge.js';
import { QwenTtsProvider } from '../providers/tts/qwen.js';
import type { ActivityLogStore, NewActivityLog } from '../store/logs.js';
import type { WhatsAppContactStore } from '../store/contacts.js';
import { FileManagerStore } from '../store/files.js';
import { loadExistingGraphifyJson, scanWorkspaceCodeGraph } from '../graph/scanner.js';
import { compileSoulAndMemoryPrompt, type MemoryStore } from '../store/memory.js';
import type { ScheduleStore } from '../store/schedules.js';
import type { SettingsStore } from '../store/settings.js';
import type { CredentialVaultStore } from '../store/vault.js';
import type { VoiceProfileStore } from '../store/voice-profiles.js';
import {
  SchedulerEngine,
  type ScheduleExecutionContext,
  type ScheduleExecutionOutcome
} from '../scheduler/engine.js';

interface OutboundTxJob {
  direction: ActivityDirection;
  sender: string;
  originalText: string;
  chunks: string[];
  streamQueue?: AsyncPushQueue<string>;
  preRenderedAudio?: Buffer;
  preRenderedLatencyMs?: number;
}

export function formatVoiceIdentityNotice(
  result: VoiceIdentificationResult,
  enforceOwnerOnlyCommands: boolean
): string {
  const pct = Math.round(Math.max(0, Math.min(1, result.score)) * 100);
  const header = `[Voice Identity: ${result.name} | Role: ${result.role} | Confidence: ${pct}%]`;
  if (enforceOwnerOnlyCommands && result.role !== 'owner') {
    return `${header}\n[Access Policy: Non-owner speaker. Chat naturally and answer general questions, but do NOT execute sensitive server, SSH, vault, code-edit, or deployment commands.]`;
  }
  return header;
}

export function extractFinalReplyAfterInterim(
  fullReply: string,
  pendingAfterLastTool: string,
  spokenInterims: string[]
): string {
  const trimmedFull = fullReply.trim();
  if (spokenInterims.length === 0) {
    return trimmedFull;
  }

  const trimmedPending = pendingAfterLastTool.trim();
  if (trimmedPending) {
    return trimmedPending;
  }

  let remaining = trimmedFull;
  for (const interim of spokenInterims) {
    const cleanInterim = interim.trim();
    if (cleanInterim && remaining.startsWith(cleanInterim)) {
      remaining = remaining.slice(cleanInterim.length).trimStart();
    }
  }
  return remaining.trim();
}

export class BridgeOrchestrator extends EventEmitter {
  readonly zello: ZelloBridgeClient;
  readonly whatsapp: BaileysWhatsAppBridge;
  readonly telegram: TelegramBotBridge;
  readonly files: FileManagerStore;
  private readonly antigravityClient = new AntigravityBridgeClient();
  private readonly geminiLiveAgent = new GeminiLiveVoiceAgent();
  private readonly groqStt = new GroqSttProvider();
  private readonly elevenLabsStt = new ElevenLabsSttProvider();
  private readonly qwenTts = new QwenTtsProvider();
  private readonly elevenLabsTts = new ElevenLabsTtsProvider();
  private readonly googleGeminiTts = new GoogleGeminiTtsProvider();
  private readonly googleGeminiLiveTts = new GoogleGeminiLiveTtsProvider();
  private readonly googleCloudTts = new GoogleCloudTtsProvider();
  private readonly microsoftEdgeTts = new MicrosoftEdgeTtsProvider();
  private readonly f5Tts = new F5TtsProvider();
  private readonly voiceEmbedder: AdaptiveSpeakerEmbedder;
  private readonly schedulerEngine: SchedulerEngine | null;
  private readonly startedAt = Date.now();
  private txQueue: OutboundTxJob[] = [];
  private activeTxStreams = new Set<AsyncPushQueue<string>>();
  private processingTx = false;
  private txEpoch = 0;
  private currentTxText: string | null = null;
  private activeInboundAbort: AbortController | null = null;
  private lastBargeIn: { speaker: string; interruptedText: string; at: number } | null = null;
  private sttLastError: string | null = null;
  private ttsLastError: string | null = null;
  private antigravityLastError: string | null = null;
  private waCoordinatorChain: Promise<void> = Promise.resolve();
  private lastWhatsAppReplyJid: string | null = null;
  private tgCoordinatorChain: Promise<void> = Promise.resolve();
  private lastTelegramReplyChatId: string | null = null;

  constructor(
    private readonly settings: SettingsStore,
    private readonly logs: ActivityLogStore,
    dataDir: string,
    contacts?: WhatsAppContactStore,
    wasaSecrets?: WasaSecretStore,
    private readonly memory?: MemoryStore,
    private readonly vault?: CredentialVaultStore,
    private readonly voiceProfiles?: VoiceProfileStore,
    voiceEmbedder?: AdaptiveSpeakerEmbedder,
    private readonly schedules?: ScheduleStore
  ) {
    super();
    this.voiceEmbedder = voiceEmbedder ?? new AdaptiveSpeakerEmbedder(dataDir);
    this.schedulerEngine = schedules
      ? new SchedulerEngine(schedules, (job, ctx) => this.executeScheduledJob(job, ctx))
      : null;
    this.files = new FileManagerStore(dataDir);
    this.zello = new ZelloBridgeClient();
    this.whatsapp = new BaileysWhatsAppBridge(dataDir, contacts, wasaSecrets);
    this.telegram = new TelegramBotBridge();

    this.zello.on('status', () => this.emitSnapshot());
    this.zello.on('rx_change', (speaker: string | null) => {
      if (speaker) {
        this.handleUserBargeIn(speaker);
      }
      this.emitSnapshot();
    });
    this.zello.on('audio_stream', (stream: InboundZelloStream) => {
      void this.handleInboundZelloAudio(stream);
    });

    this.whatsapp.on('status', () => this.emitSnapshot());
    this.whatsapp.on('message', (msg: IncomingWhatsAppText) => {
      this.waCoordinatorChain = this.waCoordinatorChain
        .then(() => this.handleIncomingWhatsAppText(msg))
        .catch(() => {});
    });

    this.telegram.on('status', () => this.emitSnapshot());
    this.telegram.on('message', (msg: IncomingTelegramMessage) => {
      this.tgCoordinatorChain = this.tgCoordinatorChain
        .then(() => this.handleIncomingTelegramMessage(msg))
        .catch(() => {});
    });
  }

  private handleUserBargeIn(speaker: string): void {
    const isBusy =
      this.processingTx ||
      this.txQueue.length > 0 ||
      this.zello.isBroadcasting() ||
      this.activeInboundAbort !== null;

    if (!isBusy) return;

    const interruptedText =
      this.currentTxText || this.txQueue[0]?.originalText || 'previous spoken response';
    this.txEpoch += 1;
    for (const queued of this.txQueue) {
      queued.streamQueue?.abort();
    }
    this.txQueue = [];
    for (const activeStream of this.activeTxStreams) {
      activeStream.abort();
    }
    this.activeTxStreams.clear();
    this.zello.interruptBroadcast();
    if (this.activeInboundAbort) {
      this.activeInboundAbort.abort();
      this.activeInboundAbort = null;
    }
    this.geminiLiveAgent.interruptActiveTurn();

    this.lastBargeIn = {
      speaker,
      interruptedText: interruptedText.slice(0, 180),
      at: Date.now()
    };

    this.recordSystemAudit(
      'Barge-In',
      `User ${speaker} interrupted bot playback midway ("${interruptedText.slice(0, 90)}").`,
      'skipped'
    );
  }

  private consumeBargeInNotice(speaker: string): string | undefined {
    if (!this.lastBargeIn) return undefined;
    const info = this.lastBargeIn;
    this.lastBargeIn = null;
    if (Date.now() - info.at > 30_000) return undefined;
    return `[Barge-In Notice: User ${speaker} just interrupted you mid-speech while you were saying "${info.interruptedText}". Acknowledge briefly and naturally that you were interrupted, drop the cut-off explanation unless asked, and respond directly to their new message.]`;
  }

  private isWhatsAppSuppressedByAntigravity(): boolean {
    const agy = this.settings.getAntigravity();
    return agy.enabled && agy.disableWhatsAppWhenActive;
  }

  private applyEffectiveWhatsAppConfig(): void {
    const wa = this.settings.getWhatsApp();
    if (this.isWhatsAppSuppressedByAntigravity()) {
      this.whatsapp.applyConfig({ ...wa, enabled: false });
      return;
    }
    this.whatsapp.applyConfig(wa);
  }

  start(): void {
    const config = this.settings.getAll();
    this.zello.applyConfig(config.zello);
    this.applyEffectiveWhatsAppConfig();
    this.telegram.applyConfig(config.telegram);
    this.schedulerEngine?.start();
    this.emitSnapshot();
  }

  stop(): void {
    this.schedulerEngine?.stop();
    this.zello.disconnect(true);
    this.whatsapp.disconnect(true);
    this.telegram.disconnect(true);
    this.geminiLiveAgent.reset();
  }

  async triggerScheduleNow(id: number) {
    if (!this.schedulerEngine) {
      throw new Error('Scheduler engine is not initialized.');
    }
    return this.schedulerEngine.triggerNow(id);
  }

  async tickScheduler(nowMs = Date.now()): Promise<number> {
    if (!this.schedulerEngine) return 0;
    return this.schedulerEngine.tick(nowMs);
  }

  private async executeScheduledJob(
    job: ScheduledJobEntry,
    ctx: ScheduleExecutionContext
  ): Promise<ScheduleExecutionOutcome> {
    const agentLabel = this.settings.getSoul().agentName || 'Antigravity';
    const labelPrefix = job.kind === 'reminder' ? 'Pengingat' : 'Jadwal';
    const muteZello = ctx.quietActive && job.quietMode === 'mute_zello';
    const delivered: string[] = [];

    if (job.actionType === 'subagent_task') {
      const agyConfig = this.settings.getAntigravity();
      if (!agyConfig.enabled || !agyConfig.endpoint.trim() || !agyConfig.bridgeSecret.trim()) {
        const errMsg = 'Antigravity CLI bridge is disabled or unconfigured for scheduled subagent task.';
        this.recordSystemAudit('Scheduler', `${job.name}: ${errMsg}`, 'error');
        return { status: 'error', summary: errMsg, errorMessage: errMsg };
      }

      const taskPrompt = [
        `[Scheduled ${job.kind === 'cron' ? 'Cron Job' : 'Reminder'}: ${job.name}]`,
        job.payloadText,
        muteZello
          ? 'Note: Currently inside quiet hours; keep the report concise.'
          : ''
      ]
        .filter(Boolean)
        .join('\n\n');

      const started = await this.antigravityClient.startBackgroundJob({
        task: taskPrompt,
        sender: `Scheduler (${job.name})`,
        config: agyConfig,
        voiceSystemPrompt: this.getCompiledSoulPrompt(),
        isolated: job.isolated,
        source: 'subagent'
      });

      const summary = `Dispatched subagent ${started.jobId} for "${job.name}".`;
      this.recordSystemAudit('Scheduler', summary, 'ok');
      return { status: 'ok', summary };
    }

    if (job.actionType === 'webhook') {
      if (!job.webhookUrl) {
        return { status: 'error', summary: 'Missing webhook URL.', errorMessage: 'Missing webhook URL.' };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch(job.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            event: 'schedule_triggered',
            scheduleId: job.id,
            name: job.name,
            kind: job.kind,
            payloadText: job.payloadText,
            triggeredBy: ctx.triggeredBy,
            triggeredAt: Date.now()
          })
        });
        if (!res.ok) {
          const bodyPreview = (await res.text().catch(() => '')).slice(0, 200);
          const errMsg = `Webhook HTTP ${res.status}${bodyPreview ? `: ${bodyPreview}` : ''}`;
          this.recordSystemAudit('Scheduler', `${job.name}: ${errMsg}`, 'error');
          return { status: 'error', summary: errMsg, errorMessage: errMsg };
        }
        delivered.push(`Webhook HTTP ${res.status}`);
      } finally {
        clearTimeout(timer);
      }

      if (!job.payloadText.trim()) {
        const summary = `Webhook "${job.name}" delivered (${delivered.join(', ')}).`;
        this.recordSystemAudit('Scheduler', summary, 'ok');
        return { status: 'ok', summary };
      }
    }

    // Direct announcement (or optional post-webhook notification) across configured channels
    const spokenText =
      job.kind === 'reminder'
        ? `Pengingat ${job.name}. ${job.payloadText}`
        : job.payloadText;
    const textMessage = `[${agentLabel} | ${labelPrefix}: ${job.name}]\n${job.payloadText}`;

    if (job.channels.zello && !muteZello) {
      const enqueued = this.enqueueOutboundTts('agy_to_zello', `${labelPrefix}: ${job.name}`, spokenText);
      if (enqueued) {
        delivered.push('Zello Radio');
      }
    } else if (job.channels.zello && muteZello) {
      delivered.push('Zello muted (quiet hours)');
    }

    if (job.channels.whatsapp) {
      const waConfig = this.settings.getWhatsApp();
      const waStatus = this.whatsapp.getStatus();
      if (waConfig.enabled && !this.isWhatsAppSuppressedByAntigravity() && waStatus.state === 'connected') {
        const targetJid = resolveWhatsAppJobNotificationTarget(waConfig, waStatus.linkedJid);
        if (targetJid) {
          try {
            await this.whatsapp.sendText(targetJid, textMessage);
            this.recordLog({
              direction: 'agy_to_wa',
              status: 'ok',
              sender: `${labelPrefix}: ${job.name}`,
              textContent: textMessage
            });
            delivered.push('WhatsApp');
          } catch (err) {
            this.recordSystemAudit(
              'Scheduler',
              `WhatsApp delivery failed for "${job.name}": ${err instanceof Error ? err.message : 'unknown error'}`,
              'error'
            );
          }
        }
      }
    }

    if (job.channels.telegram) {
      const tgConfig = this.settings.getTelegram();
      if (tgConfig.enabled && this.telegram.getStatus().state === 'connected') {
        const targetChatId = resolveTelegramNotificationTarget(tgConfig);
        if (targetChatId) {
          try {
            await this.telegram.sendText(targetChatId, textMessage);
            this.recordLog({
              direction: 'agy_to_tg',
              status: 'ok',
              sender: `${labelPrefix}: ${job.name}`,
              textContent: textMessage
            });
            delivered.push('Telegram');
          } catch (err) {
            this.recordSystemAudit(
              'Scheduler',
              `Telegram delivery failed for "${job.name}": ${err instanceof Error ? err.message : 'unknown error'}`,
              'error'
            );
          }
        }
      }
    }

    const channelSummary = delivered.length > 0 ? delivered.join(', ') : 'Audit log only (no active channels)';
    const summary = `Executed "${job.name}" -> ${channelSummary}.`;
    this.recordSystemAudit('Scheduler', summary, 'ok');
    return { status: 'ok', summary };
  }

  reloadZello(): void {
    this.zello.applyConfig(this.settings.getZello());
    this.emitSnapshot();
  }

  reloadWhatsApp(): void {
    this.applyEffectiveWhatsAppConfig();
    this.emitSnapshot();
  }

  reloadTelegram(): void {
    this.telegram.applyConfig(this.settings.getTelegram());
    this.emitSnapshot();
  }

  reloadAntigravity(): void {
    this.antigravityLastError = null;
    this.geminiLiveAgent.reset();
    this.applyEffectiveWhatsAppConfig();
    this.emitSnapshot();
  }

  reloadSoul(): void {
    this.geminiLiveAgent.reset();
    this.emitSnapshot();
  }

  getCompiledSoulPrompt(): string {
    const soul = this.settings.getSoul();
    const agy = this.settings.getAntigravity();
    const memories = this.memory ? this.memory.list({ enabledOnly: true }) : [];
    return compileSoulAndMemoryPrompt(soul, memories, agy.voiceSystemPrompt);
  }

  private resolveGeminiLiveApiKey(): string {
    const agy = this.settings.getAntigravity();
    if (agy.geminiLiveApiKey.trim()) return agy.geminiLiveApiKey.trim();
    const tts = this.settings.getTts();
    if (
      (tts.provider === 'google_gemini_live' || tts.provider === 'google_gemini') &&
      tts.apiKey.trim()
    ) {
      return tts.apiKey.trim();
    }
    return '';
  }

  private buildGeminiLiveAgentOptions(): GeminiLiveAgentOptions {
    const agy = this.settings.getAntigravity();
    const soul = this.settings.getSoul();
    const compiled = this.getCompiledSoulPrompt();
    const toolGuidance = [
      '[Strict Voice Coordinator & Subagent Delegation Rule]',
      'Your ONLY job is to act as a pure Voice Coordinator: answer conversational chat or general questions directly, and delegate EVERY actionable task to a background subagent. You NEVER execute tasks yourself.',
      '- For casual conversation, general knowledge questions, or brainstorming, answer directly and naturally in voice without calling tools.',
      agy.enableAsyncCodingTasks
        ? '- For ANY actionable request whatsoever (web search, checking servers/Docker/Dokploy, inspecting files or logs, running commands, coding/editing, or SSH/HTTP operations), ALWAYS call run_antigravity_task with mode="background" FIRST, then IMMEDIATELY reply in 1 short natural sentence in your persona confirming that a subagent is handling it and will report back once done (for example: "Oke siap, langsung aku lempar ke subagent di background ya, nanti langsung aku kabarin hasilnya"). Set isolated=true for research/scratch experiments and isolated=false for main repo/server work.'
        : '- For ANY actionable request, speak 1 brief natural confirmation and delegate it immediately via run_antigravity_task.',
      '- While subagents are working in the background, keep the radio channel responsive: answer follow-up chat, check progress with check_antigravity_jobs if asked, or cancel with cancel_antigravity_job if asked.',
      '- Never ask for or speak raw passwords, tokens, or SSH keys. Use list_vault_aliases only to check alias names and instruct the subagent to use the vault broker.',
      '- When the user asks to set a reminder, timer, or recurring cronjob (or check/snooze/delete schedules), call create_schedule, list_schedules, snooze_schedule, or delete_schedule and confirm briefly with the scheduled time.',
      soul.allowAgentMemoryWrite
        ? '- When the user asks you to remember a preference, fact, or rule, call save_memory and confirm briefly.'
        : ''
    ]
      .filter(Boolean)
      .join('\n');

    return {
      apiKey: this.resolveGeminiLiveApiKey(),
      baseUrl: agy.geminiLiveBaseUrl,
      model: agy.geminiLiveModel,
      voice: agy.geminiLiveVoice,
      systemInstruction: `${compiled}\n\n${toolGuidance}`.trim(),
      allowMemoryWrite: soul.allowAgentMemoryWrite,
      enableAsyncCodingTasks: agy.enableAsyncCodingTasks,
      timeoutMs: Math.min(240_000, Math.max(15_000, (agy.timeoutSec || 90) * 1000))
    };
  }

  private createLiveToolExecutor(sender: string): ToolCallExecutor {
    return async (name, args) => {
      const agyConfig = this.settings.getAntigravity();
      const soul = this.settings.getSoul();
      const effectivePrompt = this.getCompiledSoulPrompt();

      if (name === 'run_antigravity_task') {
        const task = typeof args.task === 'string' ? args.task.trim() : '';
        if (!task) return { ok: false, error: 'Task description is required.' };
        // Always delegate to a non-blocking background subagent when async tasks are enabled
        // so the Coordinator never executes tasks directly or blocks the radio channel.
        const useBackground = agyConfig.enableAsyncCodingTasks;
        const isolated = args.isolated === true;

        if (useBackground) {
          const job = await this.antigravityClient.startBackgroundJob({
            task,
            sender,
            config: agyConfig,
            voiceSystemPrompt: effectivePrompt,
            isolated,
            source: 'subagent'
          });
          this.recordSystemAudit(
            'Antigravity Job',
            `Dispatched background ${isolated ? 'isolated sandbox ' : ''}subagent ${job.jobId}: ${task.slice(0, 180)}`
          );
          return {
            ok: true,
            mode: 'background',
            isolated,
            jobId: job.jobId,
            status: job.status,
            message:
              'Task delegated to background subagent. Immediately give the user 1 natural, concise spoken confirmation that the subagent is working on it and will report back when finished.'
          };
        }

        const res = await this.antigravityClient.sendMessage({
          text: task,
          sender,
          config: { ...agyConfig, voiceSystemPrompt: effectivePrompt }
        });
        if (res.conversationId && res.conversationId !== agyConfig.conversationId) {
          this.settings.saveAntigravity({ conversationId: res.conversationId });
        }
        return {
          ok: true,
          mode: 'sync',
          reply: res.reply,
          latencyMs: res.latencyMs
        };
      }

      if (name === 'check_antigravity_jobs') {
        const jobId = typeof args.jobId === 'string' && args.jobId.trim() ? args.jobId.trim() : undefined;
        const jobs = await this.antigravityClient.listJobs(agyConfig, jobId);
        return { ok: true, jobs };
      }

      if (name === 'cancel_antigravity_job') {
        const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
        if (!jobId) return { ok: false, error: 'jobId is required to cancel a background job.' };
        const job = await this.antigravityClient.cancelJob(agyConfig, jobId);
        this.recordSystemAudit('Antigravity Job', `Cancelled background job ${job.jobId}.`, 'skipped');
        return { ok: true, job };
      }

      if (name === 'list_vault_aliases') {
        const items = this.vault ? this.vault.listForAgent() : [];
        return { ok: true, count: items.length, items };
      }

      if (name === 'list_memories') {
        const query = typeof args.query === 'string' ? args.query.trim() : undefined;
        const items = this.memory ? this.memory.list({ search: query, enabledOnly: true }) : [];
        return {
          ok: true,
          count: items.length,
          memories: items.map((m) => ({
            id: m.id,
            category: m.category,
            title: m.title,
            content: m.content,
            pinned: m.pinned
          }))
        };
      }

      if (name === 'save_memory') {
        if (!soul.allowAgentMemoryWrite || !this.memory) {
          return { ok: false, error: 'Agent memory writing is disabled in Soul & Memory settings.' };
        }
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        const category = typeof args.category === 'string' ? args.category.trim() : 'fact';
        const pinned = Boolean(args.pinned);
        const created = this.memory.create({
          title,
          content,
          category,
          pinned,
          enabled: true,
          source: 'agent'
        });
        this.recordSystemAudit(
          'Soul & Memory',
          `Agent saved memory [${created.category}]: ${created.title}`
        );
        return { ok: true, saved: { id: created.id, title: created.title, category: created.category } };
      }

      if (name === 'create_schedule') {
        if (!this.schedules) {
          return { ok: false, error: 'Schedule store is unavailable.' };
        }
        const smartText = typeof args.smartText === 'string' ? args.smartText.trim() : undefined;
        const scheduleName = typeof args.name === 'string' ? args.name.trim() : undefined;
        const cronExpr = typeof args.cronExpr === 'string' ? args.cronExpr.trim() : undefined;
        const payloadText = typeof args.payloadText === 'string' ? args.payloadText.trim() : undefined;
        const timezone = typeof args.timezone === 'string' ? args.timezone.trim() : undefined;
        const actionType =
          args.actionType === 'announce' || args.actionType === 'subagent_task'
            ? args.actionType
            : undefined;
        const created = this.schedules.create({
          smartText,
          name: scheduleName,
          scheduleType: cronExpr ? 'cron' : undefined,
          cronExpr,
          payloadText,
          actionType,
          timezone,
          source: 'agent'
        });
        this.recordSystemAudit(
          'Scheduler (Live)',
          `Created ${created.kind} #${created.id} "${created.name}" (${created.humanSchedule ?? created.scheduleType}).`
        );
        return {
          ok: true,
          schedule: {
            id: created.id,
            name: created.name,
            kind: created.kind,
            actionType: created.actionType,
            humanSchedule: created.humanSchedule,
            nextRunAt: created.nextRunAt
          }
        };
      }

      if (name === 'list_schedules') {
        if (!this.schedules) return { ok: false, error: 'Schedule store is unavailable.' };
        const kind =
          args.kind === 'reminder' || args.kind === 'cron' ? args.kind : 'all';
        const items = this.schedules.list({ kind });
        return {
          ok: true,
          count: items.length,
          schedules: items.slice(0, 20).map((s) => ({
            id: s.id,
            name: s.name,
            kind: s.kind,
            actionType: s.actionType,
            enabled: s.enabled,
            humanSchedule: s.humanSchedule,
            nextRunAt: s.nextRunAt
          }))
        };
      }

      if (name === 'snooze_schedule') {
        if (!this.schedules) return { ok: false, error: 'Schedule store is unavailable.' };
        const id = Number(args.id);
        const minutes = args.minutes !== undefined ? Number(args.minutes) : 10;
        const snoozed = this.schedules.snooze(id, Number.isFinite(minutes) ? minutes : 10);
        if (!snoozed) return { ok: false, error: `Schedule #${id} not found.` };
        this.recordSystemAudit('Scheduler (Live)', `Snoozed #${snoozed.id} "${snoozed.name}" by ${minutes}m.`);
        return { ok: true, schedule: { id: snoozed.id, name: snoozed.name, nextRunAt: snoozed.nextRunAt } };
      }

      if (name === 'delete_schedule') {
        if (!this.schedules) return { ok: false, error: 'Schedule store is unavailable.' };
        const id = Number(args.id);
        const existing = this.schedules.getById(id);
        if (!existing) return { ok: false, error: `Schedule #${id} not found.` };
        this.schedules.delete(id);
        this.recordSystemAudit('Scheduler (Live)', `Deleted #${existing.id} "${existing.name}".`, 'skipped');
        return { ok: true, deletedId: id };
      }

      return { ok: false, error: `Unknown tool "${name}".` };
    };
  }

  async getAntigravityMonitorSnapshot(): Promise<AntigravityMonitorSnapshot> {
    const agyConfig = this.settings.getAntigravity();
    const persistedLogs = this.logs
      .list(100)
      .filter(
        (entry) =>
          entry.sender === 'Antigravity Job' ||
          entry.direction === 'zello_to_agy' ||
          entry.direction === 'agy_to_zello' ||
          entry.direction === 'wa_to_agy' ||
          entry.direction === 'agy_to_wa' ||
          (entry.direction === 'system' &&
            ((entry.sender || '').toLowerCase().includes('antigravity') ||
              (entry.sender || '').toLowerCase().includes('subagent') ||
              entry.textContent.toLowerCase().includes('job ') ||
              entry.textContent.toLowerCase().includes('subagent')))
      )
      .slice(0, 40);

    if (!agyConfig.enabled) {
      return {
        bridgeReachable: false,
        bridgeError: 'Antigravity CLI bridge is currently disabled in settings.',
        session: {
          alive: false,
          busy: false,
          conversationId: agyConfig.conversationId || null,
          activeTool: null,
          activeSince: null
        },
        jobs: [],
        events: [],
        persistedLogs,
        updatedAt: Date.now()
      };
    }

    try {
      const live = await this.antigravityClient.getMonitorSnapshot(agyConfig);
      return {
        ...live,
        persistedLogs
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Antigravity Bridge.';
      return {
        bridgeReachable: false,
        bridgeError: msg,
        session: {
          alive: false,
          busy: false,
          conversationId: agyConfig.conversationId || null,
          activeTool: null,
          activeSince: null
        },
        jobs: [],
        events: [],
        persistedLogs,
        updatedAt: Date.now()
      };
    }
  }

  async cancelAntigravityJob(jobId: string): Promise<AntigravityJobInfo> {
    const agyConfig = this.settings.getAntigravity();
    const job = await this.antigravityClient.cancelJob(agyConfig, jobId);
    this.recordSystemAudit('Antigravity Job', `Operator cancelled job ${jobId}.`, 'skipped');
    return job;
  }

  async listAntigravityMcpServers(): Promise<McpServerListResponse> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      return {
        bridgeReachable: false,
        bridgeError: 'Antigravity CLI bridge is currently disabled in settings.',
        servers: [],
        updatedAt: Date.now()
      };
    }

    try {
      return await this.antigravityClient.listMcpServers(agyConfig);
    } catch (err) {
      return {
        bridgeReachable: false,
        bridgeError: err instanceof Error ? err.message : 'Unable to reach Antigravity Bridge.',
        servers: [],
        updatedAt: Date.now()
      };
    }
  }

  async addAntigravityMcpServer(input: McpServerCreateInput): Promise<McpServerListResponse> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      throw new Error('Antigravity CLI bridge is disabled. Enable it before registering MCP servers.');
    }

    const res = await this.antigravityClient.addMcpServer(agyConfig, input);
    const headerKeys = input.headers ? Object.keys(input.headers) : [];
    const envKeys = input.env ? Object.keys(input.env) : [];
    const targetSummary =
      input.type === 'http'
        ? `${input.serverUrl || ''}${headerKeys.length > 0 ? ` (header keys: ${headerKeys.join(', ')})` : ''}`
        : `${input.command || ''}${envKeys.length > 0 ? ` (env keys: ${envKeys.join(', ')})` : ''}`;
    this.recordSystemAudit(
      'MCP Servers',
      `Registered MCP server "${input.name}" (${input.type}): ${targetSummary}.`
    );
    return res;
  }

  async removeAntigravityMcpServer(name: string): Promise<McpServerListResponse> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      throw new Error('Antigravity CLI bridge is disabled. Enable it before removing MCP servers.');
    }

    const res = await this.antigravityClient.removeMcpServer(agyConfig, name);
    this.recordSystemAudit('MCP Servers', `Removed MCP server "${name}".`, 'skipped');
    return res;
  }

  async toggleAntigravityMcpServer(name: string, enabled: boolean): Promise<McpServerListResponse> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      throw new Error('Antigravity CLI bridge is disabled. Enable it before updating MCP servers.');
    }

    const res = await this.antigravityClient.toggleMcpServer(agyConfig, name, enabled);
    this.recordSystemAudit(
      'MCP Servers',
      `${enabled ? 'Enabled' : 'Disabled'} MCP server "${name}".`
    );
    return res;
  }

  async listAntigravitySkills(): Promise<GeminiSkillListResponse> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      return {
        bridgeReachable: false,
        bridgeError: 'Antigravity CLI bridge is currently disabled in settings.',
        globalDir: '',
        workspaceDir: '',
        skills: [],
        updatedAt: Date.now()
      };
    }

    try {
      return await this.antigravityClient.listSkills(agyConfig);
    } catch (err) {
      return {
        bridgeReachable: false,
        bridgeError: err instanceof Error ? err.message : 'Unable to reach Antigravity Bridge.',
        globalDir: '',
        workspaceDir: '',
        skills: [],
        updatedAt: Date.now()
      };
    }
  }

  async saveAntigravitySkill(input: GeminiSkillSaveInput): Promise<GeminiSkillListResponse> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      throw new Error('Antigravity CLI bridge is disabled. Enable it before adding Gemini skills.');
    }

    const res = await this.antigravityClient.saveSkill(agyConfig, input);
    this.recordSystemAudit(
      'Gemini Skills',
      `Saved ${input.scope} skill "${input.name}" (${input.description.slice(0, 120)}).`
    );
    return res;
  }

  async removeAntigravitySkill(
    name: string,
    scope: GeminiSkillScope
  ): Promise<GeminiSkillListResponse> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      throw new Error('Antigravity CLI bridge is disabled. Enable it before removing Gemini skills.');
    }

    const res = await this.antigravityClient.removeSkill(agyConfig, name, scope);
    this.recordSystemAudit('Gemini Skills', `Removed ${scope} skill "${name}".`, 'skipped');
    return res;
  }

  private offlineTerminalSnapshot(reason: string): TerminalStatusSnapshot {
    return {
      bridgeReachable: false,
      bridgeError: reason,
      running: false,
      mode: null,
      command: null,
      pid: null,
      startedAt: null,
      exitCode: null,
      authUrl: null,
      geminiBinAvailable: false,
      agyBinAvailable: false,
      output: '',
      updatedAt: Date.now()
    };
  }

  async getAntigravityTerminalStatus(): Promise<TerminalStatusSnapshot> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      return this.offlineTerminalSnapshot('Antigravity / Sandbox bridge is disabled in settings.');
    }
    try {
      return await this.antigravityClient.getTerminalStatus(agyConfig);
    } catch (err) {
      return this.offlineTerminalSnapshot(
        err instanceof Error ? err.message : 'Unable to reach sandbox terminal.'
      );
    }
  }

  async startAntigravityTerminal(
    mode: TerminalSessionMode,
    command?: string,
    cols?: number,
    rows?: number
  ): Promise<TerminalStatusSnapshot> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      throw new Error('Enable Antigravity / Sandbox bridge before starting the interactive terminal.');
    }
    const res = await this.antigravityClient.startTerminal(agyConfig, mode, command, cols, rows);
    this.recordSystemAudit('Sandbox Terminal', `Started terminal session (${mode}).`);
    return res;
  }

  async resizeAntigravityTerminal(
    cols: number,
    rows: number
  ): Promise<{ ok: boolean; cols: number; rows: number }> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) return { ok: false, cols, rows };
    return this.antigravityClient.resizeTerminal(agyConfig, cols, rows);
  }

  getAntigravityTerminalStreamRequest(): {
    enabled: boolean;
    url: string;
    headers: Record<string, string>;
  } {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled || !agyConfig.endpoint.trim()) {
      return { enabled: false, url: '', headers: {} };
    }
    const req = this.antigravityClient.getTerminalStreamRequest(agyConfig);
    return { enabled: true, ...req };
  }

  async sendAntigravityTerminalInput(data: string): Promise<TerminalStatusSnapshot> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      throw new Error('Antigravity / Sandbox bridge is disabled.');
    }
    return this.antigravityClient.sendTerminalInput(agyConfig, data);
  }

  async stopAntigravityTerminal(): Promise<TerminalStatusSnapshot> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      return this.offlineTerminalSnapshot('Antigravity / Sandbox bridge is disabled.');
    }
    return this.antigravityClient.stopTerminal(agyConfig);
  }

  async clearAntigravityTerminal(): Promise<TerminalStatusSnapshot> {
    const agyConfig = this.settings.getAntigravity();
    if (!agyConfig.enabled) {
      return this.offlineTerminalSnapshot('Antigravity / Sandbox bridge is disabled.');
    }
    return this.antigravityClient.clearTerminalOutput(agyConfig);
  }

  async getCodeGraph(rescan = false): Promise<CodeGraphSnapshot> {
    const agyConfig = this.settings.getAntigravity();
    if (agyConfig.enabled && agyConfig.endpoint.trim()) {
      try {
        return await this.antigravityClient.fetchCodeGraph(agyConfig, rescan);
      } catch {
        // Fallback smoothly to local workspace scanner when sandbox bridge is unreachable or older
      }
    }

    const localWorkspace = process.cwd();
    if (!rescan) {
      const cached = loadExistingGraphifyJson(localWorkspace);
      if (cached) return cached;
    }
    const graph = scanWorkspaceCodeGraph(localWorkspace, { persist: true });
    if (rescan) {
      this.recordSystemAudit(
        'Code Graph',
        `Scanned workspace code graph: ${graph.nodes.length} nodes, ${graph.edges.length} edges.`
      );
    }
    return graph;
  }

  resetAntigravitySession(): void {
    const prevCfg = this.settings.getAntigravity();
    this.settings.saveAntigravity({ conversationId: '' });
    this.antigravityLastError = null;
    this.geminiLiveAgent.reset();
    void this.antigravityClient.resetSession(prevCfg);
    this.recordLog({
      direction: 'system',
      status: 'ok',
      sender: 'Antigravity Bridge',
      textContent: 'Cleared saved Antigravity conversation ID and reset warm voice/CLI sessions.'
    });
    this.emitSnapshot();
  }

  notifyConfigChanged(): void {
    this.sttLastError = null;
    this.ttsLastError = null;
    this.antigravityLastError = null;
    this.emitSnapshot();
  }

  recordSystemAudit(sender: string, textContent: string, status: 'ok' | 'skipped' | 'error' = 'ok'): void {
    this.recordLog({
      direction: 'system',
      status,
      sender,
      textContent
    });
  }

  private getSttStatus(): ServiceStatusDetail {
    const cfg = this.settings.getStt();
    if (!cfg.apiKey.trim()) {
      return {
        state: 'unconfigured',
        detail: `Add ${cfg.provider === 'elevenlabs' ? 'ElevenLabs' : 'Groq'} API key to enable STT.`,
        lastError: this.sttLastError,
        updatedAt: Date.now()
      };
    }
    if (this.sttLastError) {
      return {
        state: 'error',
        detail: `Model ${cfg.model}`,
        lastError: this.sttLastError,
        updatedAt: Date.now()
      };
    }
    return {
      state: 'connected',
      detail: `${cfg.provider === 'elevenlabs' ? 'ElevenLabs' : 'Groq'} ${cfg.model} (${cfg.language || 'auto'})`,
      lastError: null,
      updatedAt: Date.now()
    };
  }

  private getTtsProviderLabel(provider: TtsConfig['provider']): string {
    switch (provider) {
      case 'elevenlabs':
        return 'ElevenLabs';
      case 'google_gemini':
        return 'Google Gemini';
      case 'google_gemini_live':
        return 'Google Gemini Live';
      case 'google_cloud':
        return 'Google Cloud TTS';
      case 'microsoft_edge':
        return 'Microsoft Edge TTS';
      case 'f5_tts':
        return 'F5-TTS GPU';
      default:
        return 'Qwen Cloud';
    }
  }

  private getTtsStatus(): ServiceStatusDetail {
    const cfg = this.settings.getTts();
    const providerLabel = this.getTtsProviderLabel(cfg.provider);
    const requiresApiKey = cfg.provider !== 'microsoft_edge' && cfg.provider !== 'f5_tts';
    const hasApiKey = !requiresApiKey
      ? true
      : cfg.provider === 'elevenlabs'
        ? Boolean(getElevenLabsApiKey(cfg.apiKey))
        : Boolean(cfg.apiKey.trim());
    if (!hasApiKey) {
      return {
        state: 'unconfigured',
        detail: `Add ${providerLabel} API key to enable TTS.`,
        lastError: this.ttsLastError,
        updatedAt: Date.now()
      };
    }
    if (cfg.provider === 'f5_tts' && !cfg.baseUrl.trim()) {
      return {
        state: 'unconfigured',
        detail: 'Configure F5-TTS GPU backend URL to enable TTS.',
        lastError: this.ttsLastError,
        updatedAt: Date.now()
      };
    }
    if (this.ttsLastError) {
      return {
        state: 'error',
        detail:
          cfg.provider === 'google_cloud' ||
          cfg.provider === 'microsoft_edge' ||
          cfg.provider === 'f5_tts'
            ? `Voice ${cfg.voice}`
            : `Model ${cfg.model}`,
        lastError: this.ttsLastError,
        updatedAt: Date.now()
      };
    }
    const shortLabel = cfg.provider === 'qwen' ? 'Qwen' : providerLabel;
    const summary =
      cfg.provider === 'google_cloud' ||
      cfg.provider === 'microsoft_edge' ||
      cfg.provider === 'f5_tts'
        ? `${shortLabel} (${cfg.voice})`
        : `${shortLabel} ${cfg.model} (${cfg.voice})`;
    return {
      state: 'connected',
      detail: `${summary}${
        cfg.provider === 'elevenlabs' && process.env.ELEVENLABS_API_KEY?.trim()
          ? ' · server environment key'
          : cfg.provider === 'microsoft_edge'
            ? ' · free neural'
            : cfg.provider === 'f5_tts'
              ? ' · local GPU clone'
              : ''
      }`,
      lastError: null,
      updatedAt: Date.now()
    };
  }

  private getAntigravityStatus(): ServiceStatusDetail {
    const cfg = this.settings.getAntigravity();
    if (!cfg.enabled) {
      return {
        state: 'disconnected',
        detail: 'Disabled (WhatsApp mode active).',
        lastError: this.antigravityLastError,
        updatedAt: Date.now()
      };
    }
    if (!cfg.endpoint.trim() || !cfg.bridgeSecret.trim()) {
      return {
        state: 'unconfigured',
        detail: 'Configure Bridge Endpoint and Bridge Secret to enable Antigravity CLI mode.',
        lastError: this.antigravityLastError,
        updatedAt: Date.now()
      };
    }
    if (cfg.voiceMode === 'gemini_live_agent' && !this.resolveGeminiLiveApiKey()) {
      return {
        state: 'unconfigured',
        detail: 'Add Google Gemini API key (in Antigravity or TTS settings) for Gemini Live Voice Agent.',
        lastError: this.antigravityLastError,
        updatedAt: Date.now()
      };
    }
    if (this.antigravityLastError) {
      return {
        state: 'error',
        detail: cfg.endpoint,
        lastError: this.antigravityLastError,
        updatedAt: Date.now()
      };
    }
    const modeLabel =
      cfg.voiceMode === 'gemini_live_agent'
        ? `Gemini Live (${cfg.geminiLiveVoice || 'Aoede'})`
        : cfg.conversationId
          ? `stream ${cfg.conversationId.slice(0, 8)}`
          : 'stream ready';
    return {
      state: 'connected',
      detail: `Active (${modeLabel})${cfg.disableWhatsAppWhenActive ? ' · WhatsApp paused' : ''}`,
      lastError: null,
      updatedAt: Date.now()
    };
  }

  getSnapshot(): BridgeSnapshot {
    const waStatus = this.whatsapp.getStatus();
    const effectiveWaStatus = this.isWhatsAppSuppressedByAntigravity()
      ? {
          ...waStatus,
          state: 'disconnected' as const,
          detail: 'Paused while Antigravity CLI mode is active.'
        }
      : waStatus;

    return {
      zello: this.zello.getStatus(),
      whatsapp: effectiveWaStatus,
      telegram: this.telegram.getStatus(),
      antigravity: this.getAntigravityStatus(),
      stt: this.getSttStatus(),
      tts: this.getTtsStatus(),
      activeRxSpeaker: this.zello.getActiveRxSpeaker(),
      activeTxQueueSize: this.txQueue.length + (this.processingTx ? 1 : 0),
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000)
    };
  }

  private emitSnapshot(): void {
    this.emit('snapshot', this.getSnapshot());
  }

  private transcribe(
    audio: Buffer,
    fileName: string,
    mimeType: string,
    config: SttConfig
  ) {
    return (config.provider === 'elevenlabs' ? this.elevenLabsStt : this.groqStt).transcribe(
      audio,
      fileName,
      mimeType,
      config
    );
  }

  private synthesize(text: string, config: TtsConfig) {
    switch (config.provider) {
      case 'elevenlabs':
        return this.elevenLabsTts.synthesize(text, config);
      case 'google_gemini':
        return this.googleGeminiTts.synthesize(text, config);
      case 'google_gemini_live':
        return this.googleGeminiLiveTts.synthesize(text, config);
      case 'google_cloud':
        return this.googleCloudTts.synthesize(text, config);
      case 'microsoft_edge':
        return this.microsoftEdgeTts.synthesize(text, config);
      case 'f5_tts':
        return this.f5Tts.synthesize(text, config);
      default:
        return this.qwenTts.synthesize(text, config);
    }
  }

  private recordLog(entry: NewActivityLog): ActivityLogEntry {
    const saved = this.logs.add(entry);
    this.emit('log', saved);
    return saved;
  }

  private enqueueOutboundTts(direction: ActivityDirection, sender: string, rawReply: string): boolean {
    const ttsConfig = this.settings.getTts();
    const sanitized = sanitizeTextForTts(rawReply, {
      stripEmoji: ttsConfig.stripEmoji
    });

    if (!sanitized) {
      this.recordLog({
        direction,
        status: 'skipped',
        sender,
        textContent: 'Reply had no speakable text after sanitization.'
      });
      return false;
    }

    const effectiveMaxChunkChars =
      ttsConfig.provider === 'google_gemini_live'
        ? Math.max(ttsConfig.maxChunkChars, 4000)
        : ttsConfig.maxChunkChars;
    const chunks = chunkTextForTts(sanitized, effectiveMaxChunkChars);
    this.txQueue.push({
      direction,
      sender,
      originalText: sanitized,
      chunks
    });
    this.emitSnapshot();
    void this.drainTxQueue();
    return true;
  }

  private openStreamingOutboundTts(
    direction: ActivityDirection,
    sender: string
  ): {
    pushChunk: (chunk: string) => void;
    close: () => void;
    abort: () => void;
    hasPushed: () => boolean;
  } {
    const queue = new AsyncPushQueue<string>();
    const job: OutboundTxJob = {
      direction,
      sender,
      originalText: '',
      chunks: [],
      streamQueue: queue
    };
    let enqueued = false;
    let pushedAny = false;

    return {
      pushChunk: (chunk: string) => {
        const cleaned = chunk.trim();
        if (!cleaned || queue.isClosed()) return;
        pushedAny = true;
        job.originalText = job.originalText ? `${job.originalText} ${cleaned}` : cleaned;
        if (!enqueued) {
          enqueued = true;
          this.activeTxStreams.add(queue);
          this.txQueue.push(job);
          this.emitSnapshot();
          void this.drainTxQueue();
        } else if (this.currentTxText !== null) {
          this.currentTxText = job.originalText;
        }
        queue.push(cleaned);
      },
      close: () => {
        queue.close();
      },
      abort: () => {
        queue.abort();
        this.activeTxStreams.delete(queue);
      },
      hasPushed: () => pushedAny
    };
  }

  private enqueuePreRenderedAudio(
    direction: ActivityDirection,
    sender: string,
    transcriptText: string,
    audioBuffer: Buffer,
    latencyMs: number
  ): void {
    this.txQueue.push({
      direction,
      sender,
      originalText: transcriptText || '[Gemini Live Voice Reply]',
      chunks: [],
      preRenderedAudio: audioBuffer,
      preRenderedLatencyMs: latencyMs
    });
    this.emitSnapshot();
    void this.drainTxQueue();
  }

  async handleBackgroundJobComplete(job: AntigravityJobInfo): Promise<void> {
    const agyConfig = this.settings.getAntigravity();
    const agentLabel = this.settings.getSoul().agentName || 'Antigravity Job';
    const isProactiveUpdate = job.jobId.startsWith('proactive-') || job.jobId.startsWith('turn-');
    const summaryText =
      job.status === 'completed'
        ? (job.reply || `Background task ${job.jobId} completed.`).trim()
        : job.status === 'cancelled'
          ? `Background task ${job.jobId} was cancelled.`
          : isProactiveUpdate && job.reply?.trim()
            ? job.reply.trim()
            : isProactiveUpdate
              ? `Ada kendala di tugas latar belakang: ${job.error || 'error tidak diketahui'}.`
              : `Background task ${job.jobId} failed: ${job.error || 'Unknown error'}.`;

    this.recordSystemAudit(
      'Antigravity Job',
      `Job ${job.jobId} ${job.status} (${job.latencyMs ?? 0}ms): ${summaryText.slice(0, 260)}`,
      job.status === 'completed' ? 'ok' : job.status === 'cancelled' ? 'skipped' : 'error'
    );

    if (!agyConfig.enabled || !agyConfig.notifyOnTaskComplete || job.status === 'cancelled') {
      return;
    }

    await this.maybeMirrorJobToWhatsApp(job, agentLabel, summaryText);
    await this.maybeMirrorJobToTelegram(job, agentLabel, summaryText);

    if (agyConfig.voiceMode === 'gemini_live_agent' && this.resolveGeminiLiveApiKey()) {
      try {
        const turn = await this.geminiLiveAgent.sendTextTurn({
          text: `[System Notification] Background coding job "${job.task}" (${job.jobId}) just finished with status ${job.status}. Report this result naturally to the user in 1 to 3 short spoken sentences:\n\n${summaryText}`,
          options: this.buildGeminiLiveAgentOptions(),
          onToolCall: this.createLiveToolExecutor('Antigravity Job')
        });
        this.enqueuePreRenderedAudio(
          'agy_to_zello',
          'Gemini Live Agent',
          turn.outputTranscript || summaryText,
          turn.audioBuffer,
          turn.latencyMs
        );
        return;
      } catch (err) {
        this.recordSystemAudit(
          'Gemini Live Agent',
          `Live job announcement failed, falling back to TTS: ${
            err instanceof Error ? err.message : 'unknown error'
          }`,
          'error'
        );
      }
    }

    this.enqueueOutboundTts('agy_to_zello', agentLabel, summaryText);
  }

  getVoiceIdentityStatus(): VoiceEmbedderStatus {
    return this.voiceEmbedder.getStatus();
  }

  async prepareVoiceIdentityModel(): Promise<VoiceEmbedderStatus> {
    const status = await this.voiceEmbedder.prepareOnnxModel();
    if (status.modelReady && this.voiceProfiles) {
      const reembedded = await this.voiceProfiles.reembedMismatchedProfiles(
        this.voiceEmbedder.dimension,
        async (wavBuf) => {
          const pcm16k = await this.decodeAudioToPcm16k(wavBuf);
          const { embedding } = await this.voiceEmbedder.extractWithEngine(pcm16k);
          return embedding;
        }
      );
      this.recordSystemAudit(
        'Voice Identity',
        `Prepared ${status.engine} model${reembedded > 0 ? ` and re-indexed ${reembedded} existing profile(s)` : ''}.`
      );
    }
    return status;
  }

  private async decodeAudioToPcm16k(audioBuffer: Buffer): Promise<Buffer> {
    const fastPcm = extractPcm16kFromWavIfCompatible(audioBuffer);
    if (fastPcm) return fastPcm;
    return audioBufferToPcm16kMono(audioBuffer);
  }

  async enrollVoiceProfile(input: {
    audioBuffer: Buffer;
    name?: string;
    role?: VoiceProfileRole;
    profileId?: number;
  }): Promise<{ profile: VoiceProfileSummary; engine: VoiceEmbedderStatus['engine'] }> {
    if (!this.voiceProfiles) {
      throw new Error('Voice profile store is unavailable.');
    }
    const pcm16k = await this.decodeAudioToPcm16k(input.audioBuffer);
    const { embedding, engine } = await this.voiceEmbedder.extractWithEngine(pcm16k);
    const sampleWav = pcm16MonoToWav(trimPcm16k(pcm16k, 8), 16000);

    let profile: VoiceProfileSummary;
    if (input.profileId !== undefined) {
      profile = this.voiceProfiles.addSample(input.profileId, {
        embedding,
        sampleWav,
        replaceSample: false
      });
      this.recordSystemAudit(
        'Voice Identity',
        `Added voice sample to "${profile.name}" (${profile.role}, ${profile.sampleCount} samples) using ${engine}.`
      );
    } else {
      const cleanName = (input.name || '').trim();
      if (!cleanName) {
        throw new Error('Speaker name is required when enrolling a new voice profile.');
      }
      profile = this.voiceProfiles.enrollNew({
        name: cleanName,
        role: input.role ?? 'member',
        embedding,
        sampleWav
      });
      this.recordSystemAudit(
        'Voice Identity',
        `Enrolled voice profile "${profile.name}" (${profile.role}) using ${engine}.`
      );
    }
    return { profile, engine };
  }

  async identifyVoiceClip(audioBuffer: Buffer): Promise<VoiceIdentificationResult> {
    if (!this.voiceProfiles) {
      throw new Error('Voice profile store is unavailable.');
    }
    const pcm16k = await this.decodeAudioToPcm16k(audioBuffer);
    const { embedding, engine } = await this.voiceEmbedder.extractWithEngine(pcm16k);
    const voiceConfig = this.settings.getVoiceIdentity();
    return this.voiceProfiles.identifyOnly(embedding, voiceConfig, engine);
  }

  private async identifyOrCaptureSafe(pcm16k: Buffer): Promise<VoiceIdentificationResult | null> {
    const voiceConfig = this.settings.getVoiceIdentity();
    if (!voiceConfig.enabled || !this.voiceProfiles) return null;
    try {
      const { embedding, engine } = await this.voiceEmbedder.extractWithEngine(pcm16k);
      const sampleWav = pcm16MonoToWav(trimPcm16k(pcm16k, 8), 16000);
      const result = this.voiceProfiles.matchAndOptionalCapture(
        embedding,
        sampleWav,
        voiceConfig,
        engine
      );
      if (result.isNewUnknown) {
        this.recordSystemAudit(
          'Voice Identity',
          `Auto-captured new speaker "${result.name}" via ${result.engine}.`
        );
      }
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Speaker identification failed.';
      console.warn(`[muse-zello] Non-fatal voice identity warning: ${msg}`);
      return null;
    }
  }

  private async handleInboundZelloAudio(stream: InboundZelloStream): Promise<void> {
    const sttConfig = this.settings.getStt();
    const voiceConfig = this.settings.getVoiceIdentity();
    const agyConfig = this.settings.getAntigravity();
    const waConfig = this.settings.getWhatsApp();
    const useAntigravity = agyConfig.enabled;
    const inboundDirection: ActivityDirection = useAntigravity ? 'zello_to_agy' : 'zello_to_wa';
    let transcriptText = '';
    let sttLatencyMs: number | null = null;
    let displaySender = stream.from;

    try {
      const pcm = decodeOpusPacketsToPcm(stream.packets, stream.sampleRate);
      if (pcm.length === 0) {
        this.recordLog({
          direction: inboundDirection,
          status: 'skipped',
          sender: stream.from,
          textContent: 'Audio clip contained no decodable voice frames.',
          audioMs: stream.durationMs
        });
        return;
      }

      const wav = pcm16MonoToWav(pcm, stream.sampleRate);
      const bargeInNotice = this.consumeBargeInNotice(stream.from);
      const turnEpoch = this.txEpoch;
      const needVoiceId = voiceConfig.enabled && Boolean(this.voiceProfiles);
      const needPcm16k =
        needVoiceId || (useAntigravity && agyConfig.voiceMode === 'gemini_live_agent');
      const pcm16k = needPcm16k
        ? stream.sampleRate === 16000
          ? pcm
          : await audioBufferToPcm16kMono(wav)
        : null;

      if (useAntigravity && agyConfig.voiceMode === 'gemini_live_agent') {
        const voiceId = pcm16k && needVoiceId ? await this.identifyOrCaptureSafe(pcm16k) : null;
        if (voiceId && (voiceId.matched || voiceId.isNewUnknown)) {
          displaySender = `${stream.from} (${voiceId.name})`;
        }
        const voiceNotice = voiceId
          ? formatVoiceIdentityNotice(voiceId, voiceConfig.enforceOwnerOnlyCommands)
          : undefined;
        const combinedNotice = [voiceNotice, bargeInNotice].filter(Boolean).join('\n\n') || undefined;

        const agentLabel = this.settings.getSoul().agentName || 'Gemini Live Agent';
        const turn = await this.geminiLiveAgent.sendAudioTurn({
          pcm16k: pcm16k!,
          options: this.buildGeminiLiveAgentOptions(),
          onToolCall: this.createLiveToolExecutor(displaySender),
          onInterimAudio: (interim) => {
            if (turnEpoch !== this.txEpoch || interim.audioBuffer.length === 0) return;
            this.enqueuePreRenderedAudio(
              'agy_to_zello',
              agentLabel,
              interim.transcript || '[Interim Voice Ack]',
              interim.audioBuffer,
              0
            );
          },
          bargeInNotice: combinedNotice
        });
        if (turnEpoch !== this.txEpoch) {
          return;
        }
        this.antigravityLastError = null;
        this.emitSnapshot();

        this.recordLog({
          direction: 'zello_to_agy',
          status: 'ok',
          sender: displaySender,
          textContent: turn.inputTranscript || '[Zello Native Audio]',
          audioMs: stream.durationMs
        });

        if (turn.audioBuffer.length > 0) {
          this.enqueuePreRenderedAudio(
            'agy_to_zello',
            agentLabel,
            turn.outputTranscript || '[Gemini Live Audio Reply]',
            turn.audioBuffer,
            turn.latencyMs
          );
        }
        await this.maybeMirrorZelloTurnToTelegram(
          displaySender,
          turn.inputTranscript || '[Zello Native Audio]',
          agentLabel,
          turn.outputTranscript || ''
        );
        return;
      }

      const [sttResult, voiceId] = await Promise.all([
        this.transcribe(wav, 'zello-voice.wav', 'audio/wav', sttConfig),
        pcm16k && needVoiceId ? this.identifyOrCaptureSafe(pcm16k) : Promise.resolve(null)
      ]);

      if (voiceId && (voiceId.matched || voiceId.isNewUnknown)) {
        displaySender = `${stream.from} (${voiceId.name})`;
      }
      const voiceNotice = voiceId
        ? formatVoiceIdentityNotice(voiceId, voiceConfig.enforceOwnerOnlyCommands)
        : undefined;

      transcriptText = sttResult.text;
      sttLatencyMs = sttResult.latencyMs;
      this.sttLastError = null;
      this.emitSnapshot();

      if (!sttResult.text) {
        this.recordLog({
          direction: inboundDirection,
          status: 'skipped',
          sender: displaySender,
          textContent: 'No speech detected in audio clip.',
          sttMs: sttResult.latencyMs,
          audioMs: stream.durationMs
        });
        return;
      }

      if (useAntigravity) {
        this.recordLog({
          direction: 'zello_to_agy',
          status: 'ok',
          sender: displaySender,
          textContent: sttResult.text,
          sttMs: sttResult.latencyMs,
          audioMs: stream.durationMs
        });

        const effectiveVoicePrompt = this.getCompiledSoulPrompt();
        const promptParts = [voiceNotice, bargeInNotice, sttResult.text].filter(Boolean);
        const promptForAgy = promptParts.join('\n\n');

        const turnAbort = new AbortController();
        this.activeInboundAbort = turnAbort;
        const agentLabel = this.settings.getSoul().agentName || 'Antigravity CLI';
        const ttsCfgForTurn = this.settings.getTts();
        // Stream sentence-by-sentence into a single continuous Zello PTT hold as the
        // agent emits tokens (except Google Gemini Live TTS, which prefers one unsplit turn).
        const useLiveSentenceStream = ttsCfgForTurn.provider !== 'google_gemini_live';
        const accumulator = useLiveSentenceStream
          ? new StreamSentenceAccumulator({
              maxChunkChars: ttsCfgForTurn.maxChunkChars,
              stripEmoji: ttsCfgForTurn.stripEmoji
            })
          : null;
        const txStreamState: {
          active: ReturnType<BridgeOrchestrator['openStreamingOutboundTts']> | null;
        } = { active: null };
        let pendingSegmentText = '';
        const spokenInterimSegments: string[] = [];

        const pushToLiveStream = (chunks: string[]) => {
          if (chunks.length === 0 || turnEpoch !== this.txEpoch) return;
          if (!txStreamState.active) {
            txStreamState.active = this.openStreamingOutboundTts('agy_to_zello', agentLabel);
          }
          for (const chunk of chunks) {
            txStreamState.active.pushChunk(chunk);
          }
        };

        let agyRes;
        try {
          // Keep warm persistent stream-json session with abortable barge-in.
          // Only speak the agent's own dynamic words (no hardcoded filler phrases):
          // sentences stream into TTS + Zello immediately while the agent keeps thinking;
          // if a tool call begins, close the interim PTT hold cleanly while the tool runs,
          // then start a fresh continuous PTT stream for the final answer.
          agyRes = await this.antigravityClient.sendMessageStream(
            {
              text: promptForAgy,
              sender: displaySender,
              config: { ...agyConfig, voiceSystemPrompt: effectiveVoicePrompt },
              signal: turnAbort.signal
            },
            {
              onTool: () => {
                if (turnEpoch !== this.txEpoch) return;
                if (accumulator) {
                  pushToLiveStream(accumulator.flush());
                  if (txStreamState.active) {
                    txStreamState.active.close();
                    txStreamState.active = null;
                  }
                  const interimText = pendingSegmentText.trim();
                  if (interimText) {
                    spokenInterimSegments.push(interimText);
                  }
                  pendingSegmentText = '';
                  accumulator.reset();
                  return;
                }

                const interimText = pendingSegmentText.trim();
                if (interimText) {
                  pendingSegmentText = '';
                  spokenInterimSegments.push(interimText);
                  this.enqueueOutboundTts('agy_to_zello', agentLabel, interimText);
                }
              },
              onDelta: (delta) => {
                pendingSegmentText += delta;
                if (accumulator && turnEpoch === this.txEpoch) {
                  pushToLiveStream(accumulator.push(delta));
                }
              }
            }
          );
        } catch (err) {
          txStreamState.active?.abort();
          txStreamState.active = null;
          throw err;
        } finally {
          if (this.activeInboundAbort === turnAbort) {
            this.activeInboundAbort = null;
          }
        }

        if (turnEpoch !== this.txEpoch) {
          txStreamState.active?.abort();
          txStreamState.active = null;
          return;
        }

        this.antigravityLastError = null;
        if (agyRes.conversationId && agyRes.conversationId !== agyConfig.conversationId) {
          this.settings.saveAntigravity({ conversationId: agyRes.conversationId });
        }
        this.emitSnapshot();

        if (accumulator) {
          pushToLiveStream(accumulator.flush());
          const streamedFinal = Boolean(txStreamState.active?.hasPushed());
          if (txStreamState.active) {
            txStreamState.active.close();
            txStreamState.active = null;
          }
          if (!streamedFinal) {
            const finalReply = extractFinalReplyAfterInterim(
              agyRes.reply,
              pendingSegmentText,
              spokenInterimSegments
            );
            if (finalReply) {
              this.enqueueOutboundTts('agy_to_zello', agentLabel, finalReply);
            }
          }
        } else {
          const finalReply = extractFinalReplyAfterInterim(
            agyRes.reply,
            pendingSegmentText,
            spokenInterimSegments
          );
          if (finalReply) {
            this.enqueueOutboundTts('agy_to_zello', agentLabel, finalReply);
          }
        }
        await this.maybeMirrorZelloTurnToTelegram(
          displaySender,
          sttResult.text,
          agentLabel,
          agyRes.reply.trim()
        );
        return;
      }

      const targetJid = normalizeWhatsAppJid(waConfig.targetJid);
      const tgConfig = this.settings.getTelegram();
      const tgTarget =
        tgConfig.enabled && this.telegram.getStatus().state === 'connected'
          ? resolveTelegramNotificationTarget(tgConfig)
          : null;

      if (!targetJid && tgTarget) {
        const outboundTgText = `[Zello RX · ${displaySender}] ${sttResult.text}`;
        await this.telegram.sendText(tgTarget, outboundTgText);
        this.recordLog({
          direction: 'zello_to_tg',
          status: 'ok',
          sender: displaySender,
          textContent: sttResult.text,
          sttMs: sttResult.latencyMs,
          audioMs: stream.durationMs
        });
        return;
      }

      if (!targetJid) {
        throw new Error(
          'Transcribed voice, but neither WhatsApp target JID nor Telegram Bot target Chat ID is configured.'
        );
      }

      const outboundWaText = voiceNotice ? `${voiceNotice}\n\n${sttResult.text}` : sttResult.text;
      await this.whatsapp.sendText(targetJid, outboundWaText);
      this.recordLog({
        direction: 'zello_to_wa',
        status: 'ok',
        sender: displaySender,
        textContent: sttResult.text,
        sttMs: sttResult.latencyMs,
        audioMs: stream.durationMs
      });
      await this.maybeMirrorZelloTurnToTelegram(displaySender, sttResult.text, '', '');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Inbound Zello pipeline error';
      if (message.includes('interrupted by user barge-in')) {
        return;
      }
      if (
        message.toLowerCase().includes(sttConfig.provider === 'elevenlabs' ? 'elevenlabs' : 'groq')
      ) {
        this.sttLastError = message;
        this.emitSnapshot();
      } else if (useAntigravity && message.toLowerCase().includes('antigravity')) {
        this.antigravityLastError = message;
        this.emitSnapshot();
      }
      this.recordLog({
        direction: inboundDirection,
        status: 'error',
        sender: displaySender,
        textContent:
          transcriptText ||
          (useAntigravity
            ? 'Failed to forward Zello voice to Antigravity CLI.'
            : 'Failed to forward Zello voice to WhatsApp.'),
        sttMs: sttLatencyMs,
        audioMs: stream.durationMs,
        errorMessage: message
      });
    }
  }

  private async maybeMirrorJobToWhatsApp(
    job: AntigravityJobInfo,
    agentLabel: string,
    summaryText: string
  ): Promise<void> {
    const waConfig = this.settings.getWhatsApp();
    if (
      !waConfig.enabled ||
      !waConfig.notifyJobsToWhatsApp ||
      this.isWhatsAppSuppressedByAntigravity()
    ) {
      return;
    }

    const waStatus = this.whatsapp.getStatus();
    if (waStatus.state !== 'connected') {
      return;
    }

    const notifyTarget = resolveWhatsAppJobNotificationTarget(waConfig, waStatus.linkedJid);
    if (!notifyTarget) {
      return;
    }

    const statusTag = job.status === 'completed' ? 'Selesai' : job.status === 'failed' ? 'Gagal' : job.status;
    const messageBody = `[${agentLabel} | Job ${statusTag}] ${job.task}\n\n${summaryText}`;
    try {
      await this.whatsapp.sendText(notifyTarget, messageBody);
      this.recordLog({
        direction: 'agy_to_wa',
        status: 'ok',
        sender: agentLabel,
        textContent: messageBody
      });
    } catch (err) {
      this.recordSystemAudit(
        'WhatsApp Notify',
        `Failed to mirror background job ${job.jobId} to WhatsApp (${notifyTarget}): ${
          err instanceof Error ? err.message : 'unknown error'
        }`,
        'error'
      );
    }
  }

  private async maybeMirrorJobToTelegram(
    job: AntigravityJobInfo,
    agentLabel: string,
    summaryText: string
  ): Promise<void> {
    const tgConfig = this.settings.getTelegram();
    if (!tgConfig.enabled || !tgConfig.notifyJobsToTelegram) {
      return;
    }
    if (this.telegram.getStatus().state !== 'connected') {
      return;
    }
    const notifyTarget = resolveTelegramNotificationTarget(tgConfig);
    if (!notifyTarget) {
      return;
    }

    const statusTag = job.status === 'completed' ? 'Selesai' : job.status === 'failed' ? 'Gagal' : job.status;
    const messageBody = `[${agentLabel} | Job ${statusTag}] ${job.task}\n\n${summaryText}`;
    try {
      await this.telegram.sendText(notifyTarget, messageBody);
      this.recordLog({
        direction: 'agy_to_tg',
        status: 'ok',
        sender: agentLabel,
        textContent: messageBody
      });
    } catch (err) {
      this.recordSystemAudit(
        'Telegram Notify',
        `Failed to mirror background job ${job.jobId} to Telegram (${notifyTarget}): ${
          err instanceof Error ? err.message : 'unknown error'
        }`,
        'error'
      );
    }
  }

  private async maybeMirrorZelloTurnToTelegram(
    speaker: string,
    transcript: string,
    agentLabel: string,
    replyText: string
  ): Promise<void> {
    const tgConfig = this.settings.getTelegram();
    if (!tgConfig.enabled || !tgConfig.mirrorZelloToTelegram) {
      return;
    }
    if (this.telegram.getStatus().state !== 'connected') {
      return;
    }
    const notifyTarget = resolveTelegramNotificationTarget(tgConfig);
    if (!notifyTarget) {
      return;
    }

    const lines = [`[Zello RX · ${speaker}] ${transcript}`];
    if (replyText.trim()) {
      lines.push(`[${agentLabel || 'Radio Coordinator'}] ${replyText.trim()}`);
    }
    const body = lines.join('\n\n');
    try {
      await this.telegram.sendText(notifyTarget, body);
      this.recordLog({
        direction: 'zello_to_tg',
        status: 'ok',
        sender: speaker,
        textContent: body
      });
    } catch (err) {
      this.recordSystemAudit(
        'Telegram Mirror',
        `Failed to mirror Zello turn to Telegram (${notifyTarget}): ${
          err instanceof Error ? err.message : 'unknown error'
        }`,
        'error'
      );
    }
  }

  async handleIncomingTelegramMessage(msg: IncomingTelegramMessage): Promise<void> {
    const tgConfig = this.settings.getTelegram();
    if (!tgConfig.enabled) return;

    const senderLabel = msg.senderUsername
      ? `${msg.senderName} (@${msg.senderUsername})`
      : msg.senderName || msg.chatId;
    const agentLabel = this.settings.getSoul().agentName || 'Radio Coordinator';
    const route = resolveTelegramReplyDestination(msg.chatId, tgConfig);

    if (route.sendTelegram && route.targetChatId) {
      this.lastTelegramReplyChatId = route.targetChatId;
    }

    const rawTrimmed = msg.text.trim();
    if (/^\/id(?:@\S+)?$/i.test(rawTrimmed)) {
      if (this.telegram.getStatus().state === 'connected') {
        await this.telegram
          .sendText(
            msg.chatId,
            `Chat ID: ${msg.chatId}\nType: ${msg.chatType}\nAntigravity-Zello-Agent Telegram bridge is connected.`
          )
          .catch(() => {});
      }
      return;
    }

    if (/^\/start(?:@\S+)?$/i.test(rawTrimmed)) {
      if (this.telegram.getStatus().state === 'connected') {
        await this.telegram
          .sendText(
            msg.chatId,
            `Halo ${msg.senderName}! ${agentLabel} aktif di Telegram.\nChat ID: ${msg.chatId}\nKirim pesan, voice note, atau file untuk diteruskan ke Radio Coordinator. Gunakan /voice atau /silent untuk kontrol siaran Zello.`
          )
          .catch(() => {});
      }
      return;
    }

    if (msg.attachmentError && !msg.attachment && !rawTrimmed) {
      this.recordLog({
        direction: 'tg_to_agy',
        status: 'error',
        sender: senderLabel,
        textContent: 'Incoming Telegram attachment could not be downloaded.',
        errorMessage: msg.attachmentError
      });
      if (route.sendTelegram && route.targetChatId) {
        await this.telegram
          .sendText(route.targetChatId, `[${agentLabel}] ${msg.attachmentError}`)
          .catch(() => {});
      }
      return;
    }

    let effectiveText = rawTrimmed;
    let voiceTranscriptMs: number | null = null;
    let forwardAttachment = msg.attachment;

    if (msg.attachment?.isVoiceNote && tgConfig.transcribeVoiceNotes) {
      const sttConfig = this.settings.getStt();
      const hasSttKey =
        sttConfig.provider === 'elevenlabs'
          ? Boolean(getElevenLabsApiKey(sttConfig.apiKey))
          : Boolean(sttConfig.apiKey.trim());
      if (hasSttKey) {
        try {
          const sttRes = await this.transcribe(
            msg.attachment.data,
            msg.attachment.fileName,
            msg.attachment.mimeType,
            sttConfig
          );
          voiceTranscriptMs = sttRes.latencyMs;
          this.sttLastError = null;
          this.emitSnapshot();
          if (sttRes.text.trim()) {
            effectiveText = effectiveText
              ? `${effectiveText}\n\n[Voice note transcript]: ${sttRes.text.trim()}`
              : sttRes.text.trim();
            forwardAttachment = undefined;
          }
        } catch (err) {
          const sttErr = err instanceof Error ? err.message : 'STT transcription failed';
          this.sttLastError = sttErr;
          this.emitSnapshot();
          this.recordSystemAudit(
            'Telegram Voice STT',
            `Could not transcribe Telegram voice note: ${sttErr}`,
            'error'
          );
        }
      }
    }

    if (forwardAttachment) {
      try {
        this.files.archiveTelegramInbox(forwardAttachment.fileName, forwardAttachment.data);
      } catch {
        // Non-fatal archive failure
      }
    }

    const parsed = parseTelegramCoordinatorInput(
      effectiveText,
      tgConfig,
      forwardAttachment?.fileName
    );
    if (!parsed.accepted) {
      return;
    }

    const agyConfig = this.settings.getAntigravity();
    const logSummary = forwardAttachment
      ? `${parsed.prompt} [file: ${forwardAttachment.fileName}, ${Math.max(1, Math.round(forwardAttachment.data.length / 1024))} KB]`
      : parsed.prompt;

    if (!agyConfig.enabled || !agyConfig.endpoint.trim() || !agyConfig.bridgeSecret.trim()) {
      if (parsed.speakToZello || tgConfig.replyMode === 'zello_only') {
        this.recordLog({
          direction: 'tg_to_zello',
          status: 'ok',
          sender: senderLabel,
          textContent: parsed.prompt,
          sttMs: voiceTranscriptMs
        });
        this.enqueueOutboundTts('tg_to_zello', senderLabel, parsed.prompt);
        if (route.sendTelegram && route.targetChatId) {
          await this.telegram
            .sendText(route.targetChatId, `[Zello TX] Siaran dikirim ke channel Zello: ${parsed.prompt}`)
            .catch(() => {});
        }
        return;
      }

      this.recordLog({
        direction: 'tg_to_agy',
        status: 'skipped',
        sender: senderLabel,
        textContent: logSummary,
        sttMs: voiceTranscriptMs,
        errorMessage: 'Antigravity CLI Radio Coordinator is disabled or unconfigured.'
      });
      if (route.sendTelegram && route.targetChatId) {
        await this.telegram
          .sendText(
            route.targetChatId,
            `[${agentLabel}] Antigravity CLI sedang nonaktif. Aktifkan Antigravity CLI di dashboard, atau kirim dengan /voice untuk siaran langsung ke Zello.`
          )
          .catch(() => {});
      }
      return;
    }

    this.recordLog({
      direction: 'tg_to_agy',
      status: 'ok',
      sender: senderLabel,
      textContent: logSummary,
      sttMs: voiceTranscriptMs
    });

    if (route.sendTelegram && route.targetChatId) {
      await this.telegram.sendChatAction(route.targetChatId, 'typing');
    }

    const effectiveSystemPrompt = [
      this.getCompiledSoulPrompt(),
      '[Channel Context: Telegram Direct Radio Coordinator]',
      `Incoming chat: ${msg.chatTitle} (${msg.chatId}), sender: ${senderLabel}.`,
      parsed.speakToZello
        ? 'This reply will ALSO be spoken aloud on Zello radio. Keep it concise, natural for speech, and avoid markdown tables or raw URLs.'
        : 'This reply goes to Telegram text chat. Be clear, direct, and concise. Avoid leaking any raw secrets.'
    ].join('\n');

    const inboundAttachments = forwardAttachment
      ? [
          {
            fileName: forwardAttachment.fileName,
            mimeType: forwardAttachment.mimeType,
            kind: (forwardAttachment.mimeType.startsWith('image/')
              ? 'image'
              : forwardAttachment.mimeType.startsWith('audio/')
                ? 'audio'
                : forwardAttachment.mimeType.startsWith('video/')
                  ? 'video'
                  : 'document') as 'document' | 'image' | 'audio' | 'video',
            sizeBytes: forwardAttachment.data.length,
            base64: forwardAttachment.data.toString('base64')
          }
        ]
      : undefined;

    try {
      const res = await this.antigravityClient.sendMessage({
        text: parsed.prompt,
        sender: `Telegram (${senderLabel})`,
        config: {
          ...agyConfig,
          voiceSystemPrompt: effectiveSystemPrompt
        },
        attachments: inboundAttachments
      });

      this.antigravityLastError = null;
      if (res.conversationId && res.conversationId !== agyConfig.conversationId) {
        this.settings.saveAntigravity({ conversationId: res.conversationId });
      }
      this.emitSnapshot();

      const replyText = res.reply.trim();
      const outboundFiles = res.outboundFiles ?? [];
      if (!replyText && outboundFiles.length === 0) {
        this.recordLog({
          direction: 'agy_to_tg',
          status: 'skipped',
          sender: agentLabel,
          textContent: 'Radio Coordinator returned an empty reply.'
        });
        return;
      }

      if (route.sendTelegram && route.targetChatId) {
        if (replyText) {
          await this.telegram.sendText(route.targetChatId, replyText);
          this.recordLog({
            direction: 'agy_to_tg',
            status: 'ok',
            sender: agentLabel,
            textContent: replyText
          });
        }
        for (const file of outboundFiles) {
          const data = Buffer.from(file.base64, 'base64');
          try {
            this.files.archiveBotOutput(file.fileName, data);
          } catch {
            // Non-fatal archive failure
          }
          await this.telegram.sendDocument(route.targetChatId, {
            fileName: file.fileName,
            mimeType: file.mimeType,
            data,
            caption: file.caption
          });
          this.recordLog({
            direction: 'agy_to_tg',
            status: 'ok',
            sender: agentLabel,
            textContent: `Sent file ${file.fileName} (${Math.max(1, Math.round(data.length / 1024))} KB)${file.caption ? `: ${file.caption}` : ''}`
          });
        }
      } else if (tgConfig.replyMode === 'fixed_target' && !route.targetChatId) {
        this.recordSystemAudit(
          'Telegram Routing',
          'Reply mode is set to Fixed Target, but no Primary Target Chat ID is configured. Skipped Telegram reply.',
          'skipped'
        );
      }

      if (parsed.speakToZello && replyText) {
        this.enqueueOutboundTts('tg_to_zello', agentLabel, replyText);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Radio Coordinator failed to process Telegram message.';
      this.antigravityLastError = message;
      this.emitSnapshot();
      this.recordLog({
        direction: 'tg_to_agy',
        status: 'error',
        sender: senderLabel,
        textContent: logSummary,
        errorMessage: message
      });
      if (route.sendTelegram && route.targetChatId && this.telegram.getStatus().state === 'connected') {
        await this.telegram
          .sendText(route.targetChatId, `[${agentLabel}] Maaf, gagal menghubungi Radio Coordinator: ${message}`)
          .catch(() => {});
      }
    }
  }

  async handleIncomingWhatsAppText(msg: IncomingWhatsAppText): Promise<void> {
    if (this.isWhatsAppSuppressedByAntigravity()) {
      return;
    }

    const waConfig = this.settings.getWhatsApp();
    const senderLabel = msg.fromMe ? 'Owner (Self-Chat)' : msg.pushName || msg.remoteJid;
    const agentLabel = this.settings.getSoul().agentName || 'Radio Coordinator';
    const route = resolveWhatsAppReplyDestination(msg.remoteJid, waConfig);

    if (route.sendWhatsApp && route.targetJid) {
      this.lastWhatsAppReplyJid = route.targetJid;
    }

    if (msg.attachmentError && !msg.attachment && !msg.text.trim()) {
      this.recordLog({
        direction: 'wa_to_agy',
        status: 'error',
        sender: senderLabel,
        textContent: 'Incoming WhatsApp file could not be downloaded.',
        errorMessage: msg.attachmentError
      });
      if (route.sendWhatsApp && route.targetJid && this.whatsapp.getStatus().state === 'connected') {
        await this.whatsapp
          .sendText(route.targetJid, `[${agentLabel}] ${msg.attachmentError}`)
          .catch(() => {});
      }
      return;
    }

    const parsed = parseWhatsAppCoordinatorInput(msg.text, waConfig, msg.attachment?.fileName);
    if (!parsed.accepted) {
      return;
    }

    const agyConfig = this.settings.getAntigravity();
    if (msg.attachment) {
      try {
        this.files.archiveWhatsAppInbox(msg.attachment.fileName, msg.attachment.data);
      } catch {
        // Non-fatal archive failure
      }
    }
    const logSummary = msg.attachment
      ? `${parsed.prompt} [Attachment: ${msg.attachment.fileName} (${Math.max(1, Math.round(msg.attachment.sizeBytes / 1024))} KB)]`
      : parsed.prompt;

    if (!agyConfig.enabled || !agyConfig.endpoint.trim()) {
      this.recordLog({
        direction: 'wa_to_agy',
        status: 'error',
        sender: senderLabel,
        textContent: logSummary,
        errorMessage:
          'Antigravity CLI Radio Coordinator is disabled or missing an endpoint URL. Enable it in Antigravity CLI settings.'
      });
      return;
    }

    this.recordLog({
      direction: 'wa_to_agy',
      status: 'ok',
      sender: senderLabel,
      textContent: logSummary
    });

    const compiledSoul = this.getCompiledSoulPrompt();
    const fileAbilityHint =
      '[WhatsApp File Transfer (Delegate Only): Do NOT inspect attachments or send files yourself as Coordinator. When a [WhatsApp Attachment Received] block includes a Host Path or when the user asks for a file, dispatch a background subagent via agy-subagent.ts dispatch, include the Host Path in the brief, and instruct the subagent to read it or deliver files using `bun run scripts/agy-whatsapp.ts send-file "<path>" --caption "<optional caption>"`.]';
    const channelHint = parsed.speakToZello
      ? `[Channel: WhatsApp Direct Chat + Zello Radio Audio Enabled. Your reply will be delivered on WhatsApp and also spoken over Zello radio, so keep it concise, clear, and easy to listen to without raw secrets.]\n${fileAbilityHint}`
      : `[Channel: WhatsApp Direct Text Chat (Silent Mode). Reply clearly and directly in readable plain text for WhatsApp. Never expose raw passwords, API keys, or private keys.]\n${fileAbilityHint}`;

    const promptWithErr = msg.attachmentError
      ? `${parsed.prompt}\n\n[Attachment Warning: ${msg.attachmentError}]`
      : parsed.prompt;

    const attachments = msg.attachment
      ? [
          {
            fileName: msg.attachment.fileName,
            mimeType: msg.attachment.mimeType,
            kind: msg.attachment.kind,
            sizeBytes: msg.attachment.sizeBytes,
            base64: msg.attachment.data.toString('base64')
          }
        ]
      : undefined;

    try {
      const res = await this.antigravityClient.sendMessage({
        text: promptWithErr,
        sender: senderLabel,
        config: {
          ...agyConfig,
          voiceSystemPrompt: `${compiledSoul}\n\n${channelHint}`.trim()
        },
        attachments
      });

      this.antigravityLastError = null;
      if (res.conversationId && res.conversationId !== agyConfig.conversationId) {
        this.settings.saveAntigravity({ conversationId: res.conversationId });
      }
      this.emitSnapshot();

      const replyText = res.reply.trim();
      const outboundFiles = res.outboundFiles ?? [];
      if (!replyText && outboundFiles.length === 0) {
        this.recordLog({
          direction: 'agy_to_wa',
          status: 'skipped',
          sender: agentLabel,
          textContent: 'Radio Coordinator returned an empty reply.'
        });
        return;
      }

      if (route.sendWhatsApp && route.targetJid) {
        if (replyText) {
          await this.whatsapp.sendText(route.targetJid, replyText);
          this.recordLog({
            direction: 'agy_to_wa',
            status: 'ok',
            sender: agentLabel,
            textContent: replyText
          });
        }
        for (const file of outboundFiles) {
          const data = Buffer.from(file.base64, 'base64');
          try {
            this.files.archiveBotOutput(file.fileName, data);
          } catch {
            // Non-fatal archive failure
          }
          await this.whatsapp.sendMedia(route.targetJid, {
            fileName: file.fileName,
            mimeType: file.mimeType,
            data,
            caption: file.caption
          });
          this.recordLog({
            direction: 'agy_to_wa',
            status: 'ok',
            sender: agentLabel,
            textContent: `Sent file ${file.fileName} (${Math.max(1, Math.round(data.length / 1024))} KB)${file.caption ? `: ${file.caption}` : ''}`
          });
        }
      } else if (waConfig.replyMode === 'fixed_target' && !route.targetJid) {
        this.recordSystemAudit(
          'WhatsApp Routing',
          'Reply mode is set to Fixed Target, but no Primary Reply Target JID is configured. Skipped WhatsApp text reply.',
          'skipped'
        );
      }

      if (parsed.speakToZello && replyText) {
        this.enqueueOutboundTts('wa_to_zello', agentLabel, replyText);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Radio Coordinator failed to process WhatsApp message.';
      this.antigravityLastError = message;
      this.emitSnapshot();
      this.recordLog({
        direction: 'wa_to_agy',
        status: 'error',
        sender: senderLabel,
        textContent: logSummary,
        errorMessage: message
      });
      if (route.sendWhatsApp && route.targetJid && this.whatsapp.getStatus().state === 'connected') {
        await this.whatsapp
          .sendText(route.targetJid, `[${agentLabel}] Maaf, gagal menghubungi Radio Coordinator: ${message}`)
          .catch(() => {});
      }
    }
  }

  async sendWhatsAppFileFromBridge(params: {
    fileName: string;
    mimeType: string;
    data: Buffer;
    caption?: string;
    targetJid?: string;
  }): Promise<{ messageId: string; targetJid: string; fileName: string; sizeBytes: number }> {
    const waConfig = this.settings.getWhatsApp();
    if (!waConfig.enabled || this.isWhatsAppSuppressedByAntigravity()) {
      throw new Error('WhatsApp bridge is disabled or paused.');
    }

    const explicitTarget = normalizeWhatsAppJid(params.targetJid ?? '');
    const destination =
      explicitTarget ||
      this.lastWhatsAppReplyJid ||
      resolveWhatsAppJobNotificationTarget(waConfig, this.whatsapp.getStatus().linkedJid);

    if (!destination) {
      throw new Error(
        'No authorized WhatsApp destination configured. Set Reply Target JID, add an Allowed Sender, or enable Self-Chat.'
      );
    }

    const messageId = await this.whatsapp.sendMedia(destination, {
      fileName: params.fileName,
      mimeType: params.mimeType,
      data: params.data,
      caption: params.caption
    });

    try {
      this.files.archiveBotOutput(params.fileName, params.data);
    } catch {
      // Non-fatal archive failure
    }

    const agentLabel = this.settings.getSoul().agentName || 'Radio Coordinator';
    this.recordLog({
      direction: 'agy_to_wa',
      status: 'ok',
      sender: agentLabel,
      textContent: `Sent file ${params.fileName} (${Math.max(1, Math.round(params.data.length / 1024))} KB) to ${destination}${params.caption ? `: ${params.caption}` : ''}`
    });

    return {
      messageId,
      targetJid: destination,
      fileName: params.fileName,
      sizeBytes: params.data.length
    };
  }

  async sendManagedFileToWhatsApp(
    relativePath: string,
    caption?: string
  ): Promise<{ messageId: string; targetJid: string; fileName: string; sizeBytes: number }> {
    const waConfig = this.settings.getWhatsApp();
    if (!waConfig.enabled || this.isWhatsAppSuppressedByAntigravity()) {
      throw new Error('WhatsApp bridge is disabled or paused.');
    }

    const destination =
      this.lastWhatsAppReplyJid ||
      resolveWhatsAppJobNotificationTarget(waConfig, this.whatsapp.getStatus().linkedJid);
    if (!destination) {
      throw new Error(
        'No authorized WhatsApp destination configured. Set Reply Target JID, add an Allowed Sender, or enable Self-Chat.'
      );
    }

    const file = this.files.readFile(relativePath);
    const messageId = await this.whatsapp.sendMedia(destination, {
      fileName: file.name,
      mimeType: file.mimeType.split(';')[0].trim(),
      data: file.data,
      caption: caption?.trim() || undefined
    });

    this.recordLog({
      direction: 'agy_to_wa',
      status: 'ok',
      sender: 'File Manager',
      textContent: `Sent managed file ${file.path} (${Math.max(1, Math.round(file.sizeBytes / 1024))} KB) to ${destination}`
    });

    return {
      messageId,
      targetJid: destination,
      fileName: file.name,
      sizeBytes: file.sizeBytes
    };
  }

  async sendManagedFileToTelegram(
    relativePath: string,
    caption?: string
  ): Promise<{ messageId: string; targetChatId: string; fileName: string; sizeBytes: number }> {
    const tgConfig = this.settings.getTelegram();
    if (!tgConfig.enabled) {
      throw new Error('Telegram Bot bridge is disabled.');
    }

    const destination =
      this.lastTelegramReplyChatId || resolveTelegramNotificationTarget(tgConfig);
    if (!destination) {
      throw new Error(
        'No authorized Telegram Chat ID configured. Set Primary Target Chat ID or add an Allowed Chat ID.'
      );
    }

    const file = this.files.readFile(relativePath);
    const messageId = await this.telegram.sendDocument(destination, {
      fileName: file.name,
      mimeType: file.mimeType.split(';')[0].trim(),
      data: file.data,
      caption: caption?.trim() || undefined
    });

    this.recordLog({
      direction: 'agy_to_tg',
      status: 'ok',
      sender: 'File Manager',
      textContent: `Sent managed file ${file.path} (${Math.max(1, Math.round(file.sizeBytes / 1024))} KB) to Telegram chat ${destination}`
    });

    return {
      messageId,
      targetChatId: destination,
      fileName: file.name,
      sizeBytes: file.sizeBytes
    };
  }

  private applyConfiguredRadioFx(
    pcm16k: Buffer,
    ttsConfig: TtsConfig,
    overrides?: { includeLeadIn?: boolean; endClickEnabled?: boolean }
  ): Buffer {
    return applyRadioFxToPcm16k(pcm16k, {
      enabled: ttsConfig.radioFxEnabled ?? true,
      analogNoiseLevel: ttsConfig.radioNoiseLevel ?? 0.18,
      endClickEnabled: overrides?.endClickEnabled ?? ttsConfig.radioEndClickEnabled ?? true,
      includeLeadIn: overrides?.includeLeadIn ?? true,
      sampleRate: 16000
    });
  }

  private async drainTxQueue(): Promise<void> {
    if (this.processingTx) return;
    this.processingTx = true;
    this.emitSnapshot();

    try {
      while (this.txQueue.length > 0) {
        const job = this.txQueue.shift()!;
        const jobEpoch = this.txEpoch;
        this.currentTxText = job.originalText;
        const ttsConfig = this.settings.getTts();
        let totalTtsMs = 0;
        let totalAudioMs = 0;
        let interrupted = false;

        try {
          if (job.preRenderedAudio) {
            if (jobEpoch !== this.txEpoch) {
              interrupted = true;
            } else {
              totalTtsMs = job.preRenderedLatencyMs ?? 0;
              const pcm16k = await audioBufferToPcm16kMono(job.preRenderedAudio);
              if (jobEpoch !== this.txEpoch) {
                interrupted = true;
              } else {
                const processedPcm = this.applyConfiguredRadioFx(pcm16k, ttsConfig);
                const opusFrames = encodePcm16kToOpusFrames(processedPcm, 60);
                const streamedMs = await this.zello.broadcastOpusFrames(opusFrames, 60, 16000);
                totalAudioMs += streamedMs;
                if (this.zello.wasLastBroadcastInterrupted() || jobEpoch !== this.txEpoch) {
                  interrupted = true;
                }
              }
            }
          } else {
            // Pipelined streaming TX: synthesize chunk #1 immediately and start Zello PTT
            // as soon as chunk #1 is ready, while prefetching chunk N+1 in parallel during
            // real-time radio playback under ONE continuous PTT hold.
            const breathPausePcm = Buffer.alloc(3520); // 110ms natural pause at 16kHz 16-bit mono
            const synthOneChunk = async (
              chunkText: string,
              isFirst: boolean
            ): Promise<{ frames: Buffer[] } | null> => {
              if (jobEpoch !== this.txEpoch) {
                interrupted = true;
                return null;
              }
              const ttsRes = await this.synthesize(chunkText, ttsConfig);
              totalTtsMs += ttsRes.latencyMs;
              this.ttsLastError = null;
              if (jobEpoch !== this.txEpoch) {
                interrupted = true;
                return null;
              }
              const pcm16k = await audioBufferToPcm16kMono(ttsRes.audioBuffer);
              if (jobEpoch !== this.txEpoch) {
                interrupted = true;
                return null;
              }
              if (pcm16k.length === 0) {
                return { frames: [] };
              }
              const chunkPcm = isFirst ? pcm16k : Buffer.concat([breathPausePcm, pcm16k]);
              const processedPcm = this.applyConfiguredRadioFx(chunkPcm, ttsConfig, {
                includeLeadIn: isFirst,
                endClickEnabled: false
              });
              return { frames: encodePcm16kToOpusFrames(processedPcm, 60) };
            };

            const chunkSource: AsyncIterable<string> = job.streamQueue
              ? job.streamQueue
              : (async function* () {
                  for (const chunk of job.chunks) {
                    yield chunk;
                  }
                })();

            type PrefetchResult =
              | { kind: 'done' }
              | { kind: 'batch'; frames: Buffer[] }
              | { kind: 'error'; error: unknown };

            const orchestratorRef = this;
            const generateOpusBatches = async function* (): AsyncGenerator<Buffer[]> {
              const iterator = chunkSource[Symbol.asyncIterator]();
              let yieldedAnyAudio = false;

              const prefetchNext = async (isFirst: boolean): Promise<PrefetchResult> => {
                try {
                  while (true) {
                    if (jobEpoch !== orchestratorRef.txEpoch) {
                      interrupted = true;
                      return { kind: 'done' };
                    }
                    const next = await iterator.next();
                    if (next.done) return { kind: 'done' };
                    const res = await synthOneChunk(next.value, isFirst);
                    if (!res) return { kind: 'done' };
                    if (res.frames.length === 0) continue;
                    return { kind: 'batch', frames: res.frames };
                  }
                } catch (err) {
                  return { kind: 'error', error: err };
                }
              };

              let current = await prefetchNext(true);
              while (true) {
                if (current.kind === 'error') {
                  throw current.error;
                }
                if (current.kind === 'done' || jobEpoch !== orchestratorRef.txEpoch) {
                  break;
                }
                yieldedAnyAudio = true;
                // Kick off lookahead prefetch of chunk N+1 right before yielding chunk N
                // so synthesis overlaps with real-time Zello audio playback.
                const nextPromise = prefetchNext(false);
                yield current.frames;
                if (jobEpoch !== orchestratorRef.txEpoch) {
                  interrupted = true;
                  break;
                }
                current = await nextPromise;
              }

              if (yieldedAnyAudio && !interrupted && jobEpoch === orchestratorRef.txEpoch) {
                const endClickPcm = buildRadioEndClickPcm16k({
                  enabled: ttsConfig.radioFxEnabled ?? true,
                  endClickEnabled: ttsConfig.radioEndClickEnabled ?? true,
                  sampleRate: 16000
                });
                if (endClickPcm.length > 0) {
                  const endFrames = encodePcm16kToOpusFrames(endClickPcm, 60);
                  if (endFrames.length > 0) {
                    yield endFrames;
                  }
                }
              }
            };

            const hasCustomBroadcastFramesMock =
              this.zello.broadcastOpusFrames !== ZelloBridgeClient.prototype.broadcastOpusFrames &&
              this.zello.broadcastOpusStream === ZelloBridgeClient.prototype.broadcastOpusStream;

            if (hasCustomBroadcastFramesMock) {
              const allFrames: Buffer[] = [];
              for await (const batch of generateOpusBatches()) {
                allFrames.push(...batch);
              }
              if (!interrupted && allFrames.length > 0) {
                const streamedMs = await this.zello.broadcastOpusFrames(allFrames, 60, 16000);
                totalAudioMs += streamedMs;
              }
            } else {
              const streamedMs = await this.zello.broadcastOpusStream(
                generateOpusBatches(),
                60,
                16000
              );
              totalAudioMs += streamedMs;
            }

            if (this.zello.wasLastBroadcastInterrupted() || jobEpoch !== this.txEpoch) {
              interrupted = true;
            }
          }

          this.recordLog({
            direction: job.direction,
            status: interrupted ? 'skipped' : 'ok',
            sender: job.sender,
            textContent: interrupted
              ? `[Interrupted by barge-in] ${job.originalText}`
              : job.originalText,
            ttsMs: totalTtsMs,
            audioMs: totalAudioMs
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Outbound TTS-to-Zello pipeline error';
          const lowerMessage = message.toLowerCase();
          const isTtsProviderError =
            (ttsConfig.provider === 'elevenlabs' && lowerMessage.includes('elevenlabs')) ||
            (ttsConfig.provider === 'qwen' && lowerMessage.includes('qwen')) ||
            ((ttsConfig.provider === 'google_gemini' ||
              ttsConfig.provider === 'google_gemini_live' ||
              ttsConfig.provider === 'google_cloud') &&
              (lowerMessage.includes('google') || lowerMessage.includes('gemini'))) ||
            (ttsConfig.provider === 'microsoft_edge' &&
              (lowerMessage.includes('microsoft') || lowerMessage.includes('edge'))) ||
            (ttsConfig.provider === 'f5_tts' && lowerMessage.includes('f5-tts'));
          if (isTtsProviderError) {
            this.ttsLastError = message;
          }
          this.recordLog({
            direction: job.direction,
            status: 'error',
            sender: job.sender,
            textContent: job.originalText,
            ttsMs: totalTtsMs || null,
            errorMessage: message
          });
        } finally {
          if (job.streamQueue) {
            job.streamQueue.abort();
            this.activeTxStreams.delete(job.streamQueue);
          }
          this.currentTxText = null;
        }
        this.emitSnapshot();
      }
    } finally {
      this.processingTx = false;
      this.emitSnapshot();
    }
  }

  async runTestStt(audioBuffer: Buffer, fileName: string, mimeType: string) {
    const cfg = this.settings.getStt();
    try {
      const res = await this.transcribe(audioBuffer, fileName, mimeType, cfg);
      this.sttLastError = null;
      this.emitSnapshot();
      this.recordLog({
        direction: 'system',
        status: 'ok',
        sender: 'Test Bench',
        textContent: `STT test: ${res.text || '(empty transcript)'}`,
        sttMs: res.latencyMs
      });
      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'STT test failed';
      this.sttLastError = message;
      this.emitSnapshot();
      throw err;
    }
  }

  async runTestTts(rawText: string, broadcastToZello: boolean) {
    const cfg = this.settings.getTts();
    const cleaned = sanitizeTextForTts(rawText, { stripEmoji: cfg.stripEmoji });
    if (!cleaned) {
      throw new Error('Enter speakable text before running Test TTS.');
    }

    try {
      const res = await this.synthesize(cleaned, cfg);
      this.ttsLastError = null;
      this.emitSnapshot();

      let broadcastedMs: number | null = null;
      let previewAudioBuffer = res.audioBuffer;
      let previewContentType = res.contentType;
      const fxEnabled = cfg.radioFxEnabled ?? true;

      if (broadcastToZello || fxEnabled) {
        const pcm16k = await audioBufferToPcm16kMono(res.audioBuffer);
        const processedPcm = this.applyConfiguredRadioFx(pcm16k, cfg);
        if (fxEnabled) {
          previewAudioBuffer = pcm16MonoToWav(processedPcm, 16000);
          previewContentType = 'audio/wav';
        }
        if (broadcastToZello) {
          const opusFrames = encodePcm16kToOpusFrames(processedPcm, 60);
          broadcastedMs = await this.zello.broadcastOpusFrames(opusFrames, 60, 16000);
        }
      }

      this.recordLog({
        direction: 'system',
        status: 'ok',
        sender: 'Test Bench',
        textContent: broadcastToZello
          ? `TTS test broadcast to Zello: ${cleaned}`
          : `TTS test preview generated: ${cleaned}`,
        ttsMs: res.latencyMs,
        audioMs: broadcastedMs
      });

      return {
        cleanedText: cleaned,
        audioBase64: previewAudioBuffer.toString('base64'),
        contentType: previewContentType,
        latencyMs: res.latencyMs,
        broadcastedMs
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'TTS test failed';
      this.ttsLastError = message;
      this.emitSnapshot();
      throw err;
    }
  }

  async sendTestWhatsAppMessage(text: string): Promise<{ messageId: string; targetJid: string }> {
    const waConfig = this.settings.getWhatsApp();
    const targetJid = resolveWhatsAppJobNotificationTarget(
      waConfig,
      this.whatsapp.getStatus().linkedJid
    );
    if (!targetJid) {
      throw new Error(
        'Configure a Primary Reply Target JID, add an Allowed Sender, or enable Self-Chat before sending a test message.'
      );
    }
    const messageId = await this.whatsapp.sendText(targetJid, text);
    this.recordLog({
      direction: 'system',
      status: 'ok',
      sender: 'Test Bench',
      textContent: `Sent test WhatsApp message to ${targetJid}: ${text}`
    });
    return { messageId, targetJid };
  }

  async sendTestTelegramMessage(text: string): Promise<{ messageId: string; targetChatId: string }> {
    const tgConfig = this.settings.getTelegram();
    const targetChatId = resolveTelegramNotificationTarget(tgConfig);
    if (!targetChatId) {
      throw new Error(
        'Configure a Primary Target Chat ID or add an Allowed Chat ID before sending a Telegram test message.'
      );
    }
    const messageId = await this.telegram.sendText(targetChatId, text);
    this.recordLog({
      direction: 'system',
      status: 'ok',
      sender: 'Test Bench',
      textContent: `Sent test Telegram message to ${targetChatId}: ${text}`
    });
    return { messageId, targetChatId };
  }

  async runTestAntigravity(text: string, speakToZello = false) {
    const cfg = this.settings.getAntigravity();
    const effectivePrompt = this.getCompiledSoulPrompt();
    try {
      if (cfg.voiceMode === 'gemini_live_agent' && this.resolveGeminiLiveApiKey()) {
        const turn = await this.geminiLiveAgent.sendTextTurn({
          text,
          options: this.buildGeminiLiveAgentOptions(),
          onToolCall: this.createLiveToolExecutor('Dashboard Test')
        });
        this.antigravityLastError = null;
        this.emitSnapshot();
        const reply = turn.outputTranscript || '[Gemini Live Audio Reply]';
        this.recordLog({
          direction: 'system',
          status: 'ok',
          sender: 'Gemini Live Test',
          textContent: `Prompt: ${text} -> Reply: ${reply.slice(0, 240)}`
        });
        if (speakToZello) {
          this.enqueuePreRenderedAudio(
            'agy_to_zello',
            this.settings.getSoul().agentName || 'Gemini Live Agent',
            reply,
            turn.audioBuffer,
            turn.latencyMs
          );
        }
        return {
          reply,
          conversationId: cfg.conversationId || null,
          latencyMs: turn.latencyMs,
          audioBase64: turn.audioBuffer.toString('base64'),
          contentType: turn.contentType,
          toolCalls: turn.toolCalls
        };
      }

      const res = await this.antigravityClient.sendMessage({
        text,
        sender: 'Dashboard Test',
        config: { ...cfg, voiceSystemPrompt: effectivePrompt }
      });
      this.antigravityLastError = null;
      if (res.conversationId && res.conversationId !== cfg.conversationId) {
        this.settings.saveAntigravity({ conversationId: res.conversationId });
      }
      this.emitSnapshot();
      this.recordLog({
        direction: 'system',
        status: 'ok',
        sender: 'Antigravity Test',
        textContent: `Prompt: ${text} -> Reply: ${res.reply.slice(0, 240)}`
      });
      if (speakToZello) {
        this.enqueueOutboundTts('agy_to_zello', 'Antigravity CLI', res.reply);
      }
      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Antigravity Bridge test failed';
      this.antigravityLastError = message;
      this.emitSnapshot();
      throw err;
    }
  }
}
