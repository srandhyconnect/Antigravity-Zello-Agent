import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  generateMessageIDV2,
  getBinaryNodeChild,
  getBinaryNodeChildren,
  proto,
  unpadRandomMax16,
  useMultiFileAuthState,
  type AuthenticationState,
  type BinaryNode,
  type WASocket
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import type { WhatsAppConfig, WhatsAppRuntimeDetail } from '../../shared/types.js';
import type { UpsertContactInput, WhatsAppContactStore } from '../../store/contacts.js';
import {
  isAuthorizedInboundWhatsAppMessage,
  isAuthorizedOutboundWhatsAppJid,
  parseAllowedWhatsAppJids
} from '../../orchestrator/whatsapp-routing.js';
import type {
  IncomingWhatsAppAttachment,
  IncomingWhatsAppText,
  OutboundWhatsAppMedia,
  WhatsAppAdapter,
  WhatsAppAttachmentKind
} from './interface.js';
import {
  MUSE_BOT_JID,
  WasaSecretStore,
  decryptBotMsMsg,
  decryptBotSecretPayload,
  describeDecryptedBotWire,
  extractTextFromBotProtobuf,
  fetchWasaRootSecretsFromAppState,
  sendWasaDirectMessage,
  stripDeviceFromJid
} from './wasa.js';

export function normalizeWhatsAppJid(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    const [userPart, domainPart] = trimmed.split('@');
    const cleanUser = userPart.split(':')[0].replace(/^\+/, '');
    return `${cleanUser}@${domainPart.toLowerCase()}`;
  }
  let digits = trimmed.replace(/[^\d]/g, '');
  if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  }
  return digits ? `${digits}@s.whatsapp.net` : '';
}

const MAX_WA_MEDIA_BYTES = 15 * 1024 * 1024;
const SILENT_PINO = pino({ level: 'silent' });

function unwrapMessageContent(
  message: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!message) return null;
  const protocol = message.protocolMessage as { editedMessage?: Record<string, unknown> } | undefined;
  if (protocol?.editedMessage) return unwrapMessageContent(protocol.editedMessage);
  const edited = message.editedMessage as { message?: Record<string, unknown> } | undefined;
  if (edited?.message) return unwrapMessageContent(edited.message);
  const botInvoke = message.botInvokeMessage as { message?: Record<string, unknown> } | undefined;
  if (botInvoke?.message) return unwrapMessageContent(botInvoke.message);
  const ephemeral = message.ephemeralMessage as { message?: Record<string, unknown> } | undefined;
  if (ephemeral?.message) return unwrapMessageContent(ephemeral.message);
  const viewOnce = message.viewOnceMessage as { message?: Record<string, unknown> } | undefined;
  if (viewOnce?.message) return unwrapMessageContent(viewOnce.message);
  const viewOnceV2 = message.viewOnceMessageV2 as { message?: Record<string, unknown> } | undefined;
  if (viewOnceV2?.message) return unwrapMessageContent(viewOnceV2.message);
  const docWithCaption = message.documentWithCaptionMessage as { message?: Record<string, unknown> } | undefined;
  if (docWithCaption?.message) return unwrapMessageContent(docWithCaption.message);
  return message;
}

function guessExtensionFromMime(mimeType: string, fallback: string): string {
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'text/markdown': '.md',
    'text/csv': '.csv',
    'application/json': '.json',
    'application/zip': '.zip',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'audio/ogg': '.ogg',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'audio/wav': '.wav',
    'video/mp4': '.mp4',
    'video/webm': '.webm'
  };
  return map[clean] || fallback;
}

function toNumericFileLength(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'bigint') return Number(raw);
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  if (raw && typeof raw === 'object' && 'toNumber' in raw && typeof (raw as { toNumber: () => number }).toNumber === 'function') {
    try {
      return (raw as { toNumber: () => number }).toNumber();
    } catch {
      return 0;
    }
  }
  return 0;
}

interface DetectedMediaMeta {
  kind: WhatsAppAttachmentKind;
  fileName: string;
  mimeType: string;
  caption: string;
  fileLength: number;
}

function detectMediaMeta(message: Record<string, unknown> | null | undefined): DetectedMediaMeta | null {
  const unwrapped = unwrapMessageContent(message);
  if (!unwrapped) return null;

  const doc = unwrapped.documentMessage as
    | { fileName?: string; mimetype?: string; caption?: string; fileLength?: unknown }
    | undefined;
  if (doc) {
    const mimeType = (doc.mimetype || 'application/octet-stream').trim();
    const ext = guessExtensionFromMime(mimeType, '.bin');
    return {
      kind: 'document',
      fileName: (doc.fileName || '').trim() || `document${ext}`,
      mimeType,
      caption: (doc.caption || '').trim(),
      fileLength: toNumericFileLength(doc.fileLength)
    };
  }

  const img = unwrapped.imageMessage as
    | { mimetype?: string; caption?: string; fileLength?: unknown }
    | undefined;
  if (img) {
    const mimeType = (img.mimetype || 'image/jpeg').trim();
    const ext = guessExtensionFromMime(mimeType, '.jpg');
    return {
      kind: 'image',
      fileName: `image${ext}`,
      mimeType,
      caption: (img.caption || '').trim(),
      fileLength: toNumericFileLength(img.fileLength)
    };
  }

  const aud = unwrapped.audioMessage as
    | { mimetype?: string; ptt?: boolean; fileLength?: unknown }
    | undefined;
  if (aud) {
    const mimeType = (aud.mimetype || 'audio/ogg').trim();
    const ext = guessExtensionFromMime(mimeType, '.ogg');
    return {
      kind: 'audio',
      fileName: aud.ptt ? `voice-note${ext}` : `audio${ext}`,
      mimeType,
      caption: '',
      fileLength: toNumericFileLength(aud.fileLength)
    };
  }

  const vid = unwrapped.videoMessage as
    | { mimetype?: string; caption?: string; fileLength?: unknown }
    | undefined;
  if (vid) {
    const mimeType = (vid.mimetype || 'video/mp4').trim();
    const ext = guessExtensionFromMime(mimeType, '.mp4');
    return {
      kind: 'video',
      fileName: `video${ext}`,
      mimeType,
      caption: (vid.caption || '').trim(),
      fileLength: toNumericFileLength(vid.fileLength)
    };
  }

  return null;
}

function extractMessageText(message: Record<string, unknown> | null | undefined): string {
  const unwrapped = unwrapMessageContent(message);
  if (!unwrapped) return '';
  if (typeof unwrapped.conversation === 'string') return unwrapped.conversation.trim();
  const extended = unwrapped.extendedTextMessage as { text?: string } | undefined;
  if (extended?.text) return extended.text.trim();
  const media = detectMediaMeta(unwrapped);
  if (media?.caption) return media.caption;
  return '';
}

interface StreamingBotReply {
  botJid: string;
  replyId: string;
  text: string;
  timer: ReturnType<typeof setTimeout>;
}

export class BaileysWhatsAppBridge extends EventEmitter implements WhatsAppAdapter {
  private readonly authDir: string;
  private readonly debugLogPath: string;
  private sock: WASocket | null = null;
  private authKeys: AuthenticationState['keys'] | null = null;
  private authAccount: AuthenticationState['creds']['account'] | undefined = undefined;
  private config: WhatsAppConfig = {
    enabled: false,
    targetJid: '',
    allowedSenders: '',
    allowSelfChat: true,
    commandPrefix: '',
    replyMode: 'same_chat',
    speakRepliesToZello: false,
    allowVoiceOverrides: true,
    notifyJobsToWhatsApp: true
  };
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private delayedWasaSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private lastWasaSyncAt = 0;
  private manualStop = false;
  private sentMessageIds = new Set<string>();
  private recentSentFingerprints = new Map<string, number>();
  private emittedBotReplies = new Set<string>();
  private streamingBotReplies = new Map<string, StreamingBotReply>();
  private status: WhatsAppRuntimeDetail = {
    state: 'disconnected',
    detail: 'WhatsApp bridge is disabled.',
    lastError: null,
    updatedAt: Date.now(),
    qrDataUrl: null,
    linkedJid: null,
    linkedName: null
  };

  constructor(
    dataDir: string,
    private readonly contacts?: WhatsAppContactStore,
    private readonly wasaSecrets?: WasaSecretStore
  ) {
    super();
    this.authDir = path.join(dataDir, 'wa-auth');
    this.debugLogPath = path.join(dataDir, 'wasa-debug.log');
  }

  private logWasaDebug(event: string, data: Record<string, unknown>): void {
    if (process.env.WASA_DEBUG !== 'true') return;
    try {
      const line = `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`;
      fs.appendFileSync(this.debugLogPath, line, 'utf8');
    } catch {
      // Ignore debug file write failures
    }
  }

  private recordContacts(items: UpsertContactInput[]): void {
    if (!this.contacts || items.length === 0) return;
    try {
      this.contacts.upsertMany(items);
    } catch {
      // Non-fatal contact cache error
    }
  }

  getStatus(): WhatsAppRuntimeDetail {
    return { ...this.status };
  }

  private setStatus(patch: Partial<WhatsAppRuntimeDetail>): void {
    this.status = {
      ...this.status,
      ...patch,
      updatedAt: Date.now()
    };
    this.emit('status', this.getStatus());
  }

  applyConfig(config: WhatsAppConfig): void {
    const wasEnabled = this.config.enabled;
    this.config = { ...config };

    if (!config.enabled) {
      this.disconnect();
      this.setStatus({
        state: 'disconnected',
        detail: 'WhatsApp bridge is disabled.',
        qrDataUrl: null,
        lastError: null
      });
      return;
    }

    if (!wasEnabled || !this.sock) {
      this.manualStop = false;
      void this.connect();
    }
  }

  reconnect(): void {
    if (!this.config.enabled) return;
    this.disconnect(false);
    this.manualStop = false;
    void this.connect();
  }

  async resetSession(): Promise<void> {
    this.disconnect(false);
    fs.rmSync(this.authDir, { recursive: true, force: true });
    this.wasaSecrets?.clear();
    this.setStatus({
      state: 'disconnected',
      detail: 'WhatsApp session cleared.',
      qrDataUrl: null,
      linkedJid: null,
      linkedName: null,
      lastError: null
    });
    if (this.config.enabled) {
      this.manualStop = false;
      await this.connect();
    }
  }

  disconnect(markManual = true): void {
    if (markManual) this.manualStop = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.delayedWasaSyncTimer) {
      clearTimeout(this.delayedWasaSyncTimer);
      this.delayedWasaSyncTimer = null;
    }
    for (const [, pending] of this.streamingBotReplies) {
      clearTimeout(pending.timer);
    }
    this.streamingBotReplies.clear();
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // Ignore socket cleanup errors
      }
      this.sock = null;
    }
    this.authKeys = null;
  }

  private rememberSentId(id: string | undefined): void {
    if (!id) return;
    this.sentMessageIds.add(id);
    if (this.sentMessageIds.size > 200) {
      const oldest = this.sentMessageIds.values().next().value;
      if (oldest) this.sentMessageIds.delete(oldest);
    }
  }

  private rememberSentFingerprint(jid: string, text: string): void {
    const cleanText = text.trim();
    if (!cleanText) return;
    const now = Date.now();
    for (const [k, exp] of this.recentSentFingerprints) {
      if (exp <= now) this.recentSentFingerprints.delete(k);
    }
    const variants = this.expandJidAliases(jid);
    const expiresAt = now + 20_000;
    for (const v of variants) {
      this.recentSentFingerprints.set(`${v}::${cleanText}`, expiresAt);
    }
  }

  private consumeSentFingerprint(remoteJid: string, remoteJidAlt: string, text: string): boolean {
    const cleanText = text.trim();
    if (!cleanText) return false;
    const now = Date.now();
    const candidates = [remoteJid, remoteJidAlt].filter(Boolean);
    for (const jid of candidates) {
      const key = `${jid}::${cleanText}`;
      const exp = this.recentSentFingerprints.get(key);
      if (exp && exp > now) {
        this.recentSentFingerprints.delete(key);
        return true;
      }
    }
    return false;
  }

  private expandJidAliases(jid: string): Set<string> {
    const normalized = normalizeWhatsAppJid(jid);
    if (!normalized) return new Set();
    if (this.contacts) {
      return this.contacts.findMatchingJids(normalized);
    }
    return new Set([normalized]);
  }

  private getAllowedInboundSet(): Set<string> {
    const set = new Set<string>();
    for (const jid of parseAllowedWhatsAppJids(this.config.allowedSenders)) {
      for (const alias of this.expandJidAliases(jid)) {
        set.add(alias);
      }
    }
    return set;
  }

  private getTargetJidSet(): Set<string> {
    const target = normalizeWhatsAppJid(this.config.targetJid);
    return target ? this.expandJidAliases(target) : new Set();
  }

  private getOwnJidSet(): Set<string> {
    const set = new Set<string>();
    const ownPn = normalizeWhatsAppJid(this.getOwnPn());
    const ownLid = normalizeWhatsAppJid(this.getOwnLid());
    if (ownPn) {
      for (const alias of this.expandJidAliases(ownPn)) set.add(alias);
    }
    if (ownLid) {
      for (const alias of this.expandJidAliases(ownLid)) set.add(alias);
    }
    return set;
  }

  private getOwnLid(): string {
    const raw = (this.sock?.user as { lid?: string } | undefined)?.lid || '';
    return raw ? stripDeviceFromJid(raw) : '';
  }

  private getOwnPn(): string {
    const raw = this.sock?.user?.id || '';
    return raw ? stripDeviceFromJid(raw) : '';
  }

  private async ensureWasaRootSecret(
    botJid: string,
    forceRefresh = false
  ): Promise<{ id: string; secret: Buffer } | null> {
    if (!this.wasaSecrets) return null;
    if (!forceRefresh) {
      const existing = this.wasaSecrets.getActiveRootSecret(botJid);
      if (existing) return existing;
    }

    // Throttle forced app-state resyncs to at most once every 10 seconds
    if (this.sock && this.authKeys && Date.now() - this.lastWasaSyncAt > 10000) {
      this.lastWasaSyncAt = Date.now();
      try {
        const synced = await fetchWasaRootSecretsFromAppState(this.sock, this.authKeys, this.wasaSecrets);
        console.log(`[muse-zello] WASA app-state sync found ${synced.count} root secret(s) for`, synced.foundBots);
      } catch (err) {
        console.warn('[muse-zello] WASA app-state sync failed:', err instanceof Error ? err.message : err);
      }
    }
    return this.wasaSecrets.getActiveRootSecret(botJid);
  }

  async sendText(jid: string, text: string): Promise<string> {
    if (!this.sock || this.status.state !== 'connected') {
      throw new Error('WhatsApp is not connected.');
    }
    const normalized = normalizeWhatsAppJid(jid);
    if (!normalized) {
      throw new Error('Target WhatsApp JID is invalid or empty.');
    }

    const authorizedOutbound = isAuthorizedOutboundWhatsAppJid({
      destinationJid: normalized,
      allowedInboundJids: this.getAllowedInboundSet(),
      targetJids: this.getTargetJidSet(),
      ownJids: this.getOwnJidSet(),
      allowSelfChat: Boolean(this.config.allowSelfChat)
    });
    if (!authorizedOutbound) {
      throw new Error(
        `Blocked outbound WhatsApp message to unauthorized contact (${normalized}). Add it to Allowed Senders or Reply Target first.`
      );
    }

    // Record pre-send fingerprint to prevent race-condition echo loops on Self-Chat
    this.rememberSentFingerprint(normalized, text);

    if (normalized.endsWith('@bot')) {
      const messageId = generateMessageIDV2(this.sock.user?.id);
      const messageSecret = crypto.randomBytes(32);
      this.wasaSecrets?.saveMessageSecret(normalized, messageId, messageSecret);

      const root = await this.ensureWasaRootSecret(normalized);
      const ownLid = this.getOwnLid();
      const ownFullLid = (this.sock.user as { lid?: string } | undefined)?.lid || '';
      const ownFullPn = this.sock.user?.id || '';

      if (!root || !ownLid) {
        throw new Error(
          !ownLid
            ? 'Own WhatsApp LID is not available yet for Meta Muse (@bot).'
            : `WASA root secret for ${normalized} was not found in WhatsApp App State.`
        );
      }

      const sendRes = await sendWasaDirectMessage({
        sock: this.sock,
        botJid: normalized,
        ownLid,
        ownFullLid,
        ownFullPn,
        msgId: messageId,
        text,
        messageSecret,
        rootId: root.id,
        rootSecret: root.secret,
        account: this.authAccount
      });

      this.logWasaDebug('SEND_WASA', {
        msgId: messageId,
        botJid: normalized,
        rootId: root.id,
        ownLid,
        participants: sendRes.participants,
        encTypes: sendRes.encTypes
      });
      this.rememberSentId(messageId);
      return messageId;
    }

    const res = await this.sock.sendMessage(normalized, { text });
    const id = res?.key?.id ?? '';
    this.rememberSentId(id);
    return id;
  }

  async sendMedia(jid: string, media: OutboundWhatsAppMedia): Promise<string> {
    if (!this.sock || this.status.state !== 'connected') {
      throw new Error('WhatsApp is not connected.');
    }
    const normalized = normalizeWhatsAppJid(jid);
    if (!normalized) {
      throw new Error('Target WhatsApp JID is invalid or empty.');
    }

    const authorizedOutbound = isAuthorizedOutboundWhatsAppJid({
      destinationJid: normalized,
      allowedInboundJids: this.getAllowedInboundSet(),
      targetJids: this.getTargetJidSet(),
      ownJids: this.getOwnJidSet(),
      allowSelfChat: Boolean(this.config.allowSelfChat)
    });
    if (!authorizedOutbound) {
      throw new Error(
        `Blocked outbound WhatsApp file to unauthorized contact (${normalized}). Add it to Allowed Senders or Reply Target first.`
      );
    }

    if (media.data.length === 0) {
      throw new Error('Cannot send an empty file over WhatsApp.');
    }
    if (media.data.length > MAX_WA_MEDIA_BYTES) {
      throw new Error(
        `File "${media.fileName}" is ${(media.data.length / (1024 * 1024)).toFixed(1)} MB, exceeding the 15 MB WhatsApp bridge limit.`
      );
    }

    const mime = (media.mimeType || 'application/octet-stream').trim().toLowerCase();
    const caption = (media.caption || '').trim();
    const fingerprintKey = caption || `[file:${media.fileName}]`;
    this.rememberSentFingerprint(normalized, fingerprintKey);

    let payload: Parameters<WASocket['sendMessage']>[1];
    if (mime.startsWith('image/') && !mime.includes('svg')) {
      payload = {
        image: media.data,
        mimetype: media.mimeType,
        ...(caption ? { caption } : {})
      };
    } else if (mime.startsWith('video/')) {
      payload = {
        video: media.data,
        mimetype: media.mimeType,
        ...(caption ? { caption } : {})
      };
    } else if (mime.startsWith('audio/')) {
      payload = {
        audio: media.data,
        mimetype: media.mimeType,
        ptt: false
      };
    } else {
      payload = {
        document: media.data,
        mimetype: media.mimeType || 'application/octet-stream',
        fileName: media.fileName || 'file.bin',
        ...(caption ? { caption } : {})
      };
    }

    const res = await this.sock.sendMessage(normalized, payload);
    const id = res?.key?.id ?? '';
    this.rememberSentId(id);
    return id;
  }

  private flushBotReply(replyKey: string): void {
    const pending = this.streamingBotReplies.get(replyKey);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.streamingBotReplies.delete(replyKey);

    const text = pending.text.trim();
    if (!text) return;

    const dedupKey = `${pending.botJid}:${pending.replyId}:${text}`;
    if (this.emittedBotReplies.has(dedupKey)) return;
    this.emittedBotReplies.add(dedupKey);
    if (this.emittedBotReplies.size > 200) {
      const oldest = this.emittedBotReplies.values().next().value;
      if (oldest) this.emittedBotReplies.delete(oldest);
    }

    this.recordContacts([
      {
        jid: pending.botJid,
        name: pending.botJid === MUSE_BOT_JID ? 'Nadia (Meta Muse)' : pending.botJid,
        isGroup: false,
        lastMessage: `[in] ${text}`
      }
    ]);

    const targetJid = normalizeWhatsAppJid(this.config.targetJid);
    if (targetJid && targetJid === pending.botJid) {
      const incoming: IncomingWhatsAppText = {
        messageId: pending.replyId,
        remoteJid: pending.botJid,
        pushName: pending.botJid === MUSE_BOT_JID ? 'Nadia' : pending.botJid,
        text
      };
      this.emit('message', incoming);
    }
  }

  private tryDecryptMsMsgPayload(params: {
    encBytes: Buffer;
    botJid: string;
    targetId: string;
    msgIdCandidates: string[];
    senderCandidates: string[];
  }): Buffer | null {
    const candidateSecrets = this.wasaSecrets
      ? this.wasaSecrets.getAllCandidateSecrets(params.botJid, params.targetId || undefined)
      : [];

    for (const secret of candidateSecrets) {
      for (const candidateMsgId of params.msgIdCandidates) {
        for (const candidateSender of params.senderCandidates) {
          try {
            return decryptBotMsMsg({
              encBytes: params.encBytes,
              messageSecret: secret,
              decryptMessageId: candidateMsgId,
              targetSenderJid: candidateSender,
              botJid: params.botJid
            });
          } catch {
            // Try next candidate secret/sender/messageId combination
          }
        }
      }
    }
    return null;
  }

  private async handleIncomingBotStanza(node: BinaryNode): Promise<void> {
    const fromRaw = node.attrs?.from || '';
    if (!fromRaw.endsWith('@bot')) return;

    const encNodes = getBinaryNodeChildren(node, 'enc');
    if (encNodes.length === 0) return;

    const botJid = normalizeWhatsAppJid(fromRaw);
    const msgId = node.attrs?.id || '';
    const metaNode = getBinaryNodeChild(node, 'meta');
    const botNode = getBinaryNodeChild(node, 'bot');

    const targetId = metaNode?.attrs?.target_id || '';
    const targetSenderAttr = metaNode?.attrs?.target_sender_jid || '';
    const editType = botNode?.attrs?.edit || '';
    const editTargetId = botNode?.attrs?.edit_target_id || '';

    const senderCandidates = [
      targetSenderAttr ? stripDeviceFromJid(targetSenderAttr) : '',
      this.getOwnLid(),
      this.getOwnPn()
    ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

    const msgIdCandidates = [
      (editType === 'inner' || editType === 'last' || editType === 'full') && editTargetId ? editTargetId : '',
      msgId
    ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

    let decrypted: Buffer | null = null;
    let decryptedEncType = '';

    for (const encNode of encNodes) {
      if (!(encNode.content instanceof Uint8Array)) continue;
      const encType = encNode.attrs?.type || '';
      const encBuf = Buffer.from(encNode.content);

      if (encType === 'msmsg') {
        decrypted = this.tryDecryptMsMsgPayload({
          encBytes: encBuf,
          botJid,
          targetId,
          msgIdCandidates,
          senderCandidates
        });

        // On fresh containers (or after key rotation), app-state sync keys may arrive after initial connect.
        // Force-refresh WASA root secrets on demand and retry once.
        if (!decrypted) {
          await this.ensureWasaRootSecret(botJid, true);
          decrypted = this.tryDecryptMsMsgPayload({
            encBytes: encBuf,
            botJid,
            targetId,
            msgIdCandidates,
            senderCandidates
          });
        }
        if (decrypted) {
          decryptedEncType = 'msmsg';
          break;
        }
      } else if ((encType === 'pkmsg' || encType === 'msg') && this.sock) {
        // Proactive bot-initiated messages can arrive as standard Signal pkmsg/msg which Baileys v7 drops for @bot
        try {
          const rawSignal = await this.sock.signalRepository.decryptMessage({
            jid: botJid,
            type: encType,
            ciphertext: encBuf
          });
          let unpadded: Buffer = Buffer.from(unpadRandomMax16(rawSignal));

          // If the Signal payload wraps a SecretEncryptedMessage (field 82), decrypt the inner WASA payload too
          try {
            const outerProto = proto.Message.decode(unpadded);
            const secEnc = outerProto.secretEncryptedMessage;
            if (secEnc?.encIv && secEnc?.encPayload) {
              const innerTargetId = secEnc.targetMessageKey?.id || targetId;
              const innerSecret =
                (innerTargetId ? this.wasaSecrets?.getSecretByMsgId(botJid, innerTargetId) : null) ||
                (await this.ensureWasaRootSecret(botJid, false))?.secret ||
                (await this.ensureWasaRootSecret(botJid, true))?.secret;
              if (innerSecret) {
                let unwrapped = false;
                for (const candidateMsgId of msgIdCandidates) {
                  for (const candidateSender of senderCandidates) {
                    try {
                      unpadded = decryptBotSecretPayload({
                        encIv: Buffer.from(secEnc.encIv),
                        encPayload: Buffer.from(secEnc.encPayload),
                        messageSecret: innerSecret,
                        decryptMessageId: candidateMsgId,
                        targetSenderJid: candidateSender,
                        botJid
                      });
                      unwrapped = true;
                      break;
                    } catch {
                      // Try next candidate
                    }
                  }
                  if (unwrapped) break;
                }
              }
            }
          } catch {
            // Normal unpadded proto.Message (not SecretEncryptedMessage)
          }

          decrypted = unpadded;
          decryptedEncType = encType;
          break;
        } catch (err) {
          console.warn(
            `[muse-zello] Signal decrypt failed for @bot ${encType} id=${msgId}:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    if (!decrypted) {
      console.warn(
        `[muse-zello] Could not decrypt incoming @bot stanza id=${msgId} from=${botJid} encTypes=${encNodes.map((n) => n.attrs?.type).join(',')} targetId=${targetId}`
      );
      this.logWasaDebug('BOT_DECRYPT_FAIL', {
        msgId,
        targetId,
        editType,
        editTargetId,
        encTypes: encNodes.map((n) => n.attrs?.type),
        senderCandidates
      });
      return;
    }

    // Send ACK for the decrypted @bot stanza so WhatsApp does not retransmit
    if (this.sock) {
      void this.sock
        .sendNode({
          tag: 'ack',
          attrs: {
            id: msgId,
            to: fromRaw,
            class: 'message',
            ...(node.attrs?.participant ? { participant: node.attrs.participant } : {})
          }
        })
        .catch(() => {});
    }

    const text = extractTextFromBotProtobuf(decrypted);
    this.logWasaDebug('MSMSG_DECRYPT_OK', {
      msgId,
      encType: decryptedEncType,
      editType,
      editTargetId,
      textLen: text.length,
      ...(text.length === 0 ? { wire: describeDecryptedBotWire(decrypted) } : {})
    });
    if (!text) return;

    const replyId = editTargetId || msgId;
    const replyKey = `${botJid}:${replyId}`;
    const existing = this.streamingBotReplies.get(replyKey);
    if (existing) clearTimeout(existing.timer);

    // Standalone proactive messages (no edit attr) and final streaming edits flush quickly
    const isFinalChunk = !editType || editType === 'last' || editType === 'full';
    const debounceMs = isFinalChunk ? 120 : 2000;
    const timer = setTimeout(() => {
      this.flushBotReply(replyKey);
    }, debounceMs);

    this.streamingBotReplies.set(replyKey, {
      botJid,
      replyId,
      text,
      timer
    });
  }

  private async connect(): Promise<void> {
    if (!this.config.enabled) return;
    fs.mkdirSync(this.authDir, { recursive: true });
    this.setStatus({
      state: 'connecting',
      detail: 'Starting WhatsApp session...',
      lastError: null
    });

    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      this.authKeys = state.keys;
      this.authAccount = state.creds.account;
      let version: [number, number, number] | undefined;
      try {
        const fetched = await fetchLatestBaileysVersion();
        version = fetched.version;
      } catch {
        version = undefined;
      }

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['Antigravity-Zello-Agent', 'Chrome', '1.0.0'],
        markOnlineOnConnect: false
      });

      this.sock = sock;

      // Intercept raw @bot stanzas (msmsg, pkmsg, msg) before Baileys skips or throws on them
      sock.ws.on('CB:message', (node: BinaryNode) => {
        if (node.attrs?.from?.endsWith('@bot')) {
          const encNodes = getBinaryNodeChildren(node, 'enc');
          const metaNode = getBinaryNodeChild(node, 'meta');
          const botNode = getBinaryNodeChild(node, 'bot');
          this.logWasaDebug('INCOMING_BOT_MSG', {
            id: node.attrs?.id,
            from: node.attrs?.from,
            type: node.attrs?.type,
            encTypes: encNodes.map((n) => n.attrs?.type),
            meta: metaNode?.attrs,
            bot: botNode?.attrs
          });
          void this.handleIncomingBotStanza(node).catch((err) => {
            console.warn('[muse-zello] Error handling @bot stanza:', err instanceof Error ? err.message : err);
          });
        }
      });

      sock.ws.on('CB:ack', (node: BinaryNode) => {
        if (node.attrs?.from?.endsWith('@bot') || (node.attrs?.id && this.sentMessageIds.has(node.attrs.id))) {
          this.logWasaDebug('WA_ACK', node.attrs ?? {});
        }
      });

      sock.ws.on('CB:receipt', (node: BinaryNode) => {
        if (node.attrs?.from?.endsWith('@bot')) {
          this.logWasaDebug('WA_RECEIPT', node.attrs ?? {});
        }
      });

      sock.ev.on('creds.update', () => {
        void saveCreds();
      });

      sock.ev.on('messaging-history.set', ({ contacts, chats, messages }) => {
        const batch: UpsertContactInput[] = [];
        for (const c of contacts ?? []) {
          const jid = normalizeWhatsAppJid(c.id ?? '');
          const name = c.name || c.notify || c.verifiedName || '';
          const altJid = c.lid ? normalizeWhatsAppJid(c.lid) : null;
          if (jid) batch.push({ jid, altJid, name });
        }
        for (const ch of chats ?? []) {
          const jid = normalizeWhatsAppJid(ch.id ?? '');
          const name = ch.name || '';
          if (jid) batch.push({ jid, name, isGroup: jid.endsWith('@g.us') });
        }
        for (const m of messages ?? []) {
          const jid = normalizeWhatsAppJid(m.key?.remoteJid ?? '');
          const altJid = normalizeWhatsAppJid(
            (m.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt ?? ''
          );
          if (jid && m.pushName && !m.key?.fromMe) {
            batch.push({ jid, altJid: altJid || null, name: m.pushName });
          }
        }
        this.recordContacts(batch);
      });

      sock.ev.on('contacts.upsert', (contacts) => {
        const batch: UpsertContactInput[] = [];
        for (const c of contacts) {
          const jid = normalizeWhatsAppJid(c.id ?? '');
          const name = c.name || c.notify || c.verifiedName || '';
          const altJid = c.lid ? normalizeWhatsAppJid(c.lid) : null;
          if (jid) batch.push({ jid, altJid, name });
        }
        this.recordContacts(batch);
      });

      sock.ev.on('contacts.update', (updates) => {
        const batch: UpsertContactInput[] = [];
        for (const c of updates) {
          const jid = normalizeWhatsAppJid(c.id ?? '');
          const name = c.name || c.notify || c.verifiedName || '';
          const altJid = c.lid ? normalizeWhatsAppJid(c.lid) : null;
          if (jid && (name || altJid)) batch.push({ jid, altJid, name });
        }
        this.recordContacts(batch);
      });

      sock.ev.on('chats.upsert', (chats) => {
        const batch: UpsertContactInput[] = [];
        for (const ch of chats) {
          const jid = normalizeWhatsAppJid(ch.id ?? '');
          if (jid && ch.name) {
            batch.push({ jid, name: ch.name, isGroup: jid.endsWith('@g.us') });
          }
        }
        this.recordContacts(batch);
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, {
              margin: 2,
              width: 260,
              color: { dark: '#1A1917', light: '#FFFFFF' }
            });
            this.setStatus({
              state: 'needs_qr',
              detail: 'Scan the QR code with WhatsApp Linked Devices.',
              qrDataUrl,
              lastError: null
            });
          } catch (err) {
            this.setStatus({
              state: 'error',
              detail: 'Failed to render QR code.',
              lastError: err instanceof Error ? err.message : 'QR error'
            });
          }
        }

        if (connection === 'open') {
          const user = sock.user;
          this.setStatus({
            state: 'connected',
            detail: user?.name ? `Linked as ${user.name}` : 'WhatsApp linked and ready.',
            qrDataUrl: null,
            linkedJid: user?.id ? normalizeWhatsAppJid(user.id) : null,
            linkedName: user?.name ?? null,
            lastError: null
          });

          // Populate participating group names in background
          void sock
            .groupFetchAllParticipating()
            .then((groups) => {
              const batch: UpsertContactInput[] = Object.values(groups).map((g) => ({
                jid: normalizeWhatsAppJid(g.id),
                name: g.subject || g.id,
                isGroup: true
              }));
              this.recordContacts(batch);
            })
            .catch(() => {});

          // Sync WASA root secrets for Meta Muse (@bot) in background, plus a delayed retry after fresh QR pairing
          if (this.wasaSecrets) {
            const runWasaSync = async (isRetry: boolean) => {
              if (!this.wasaSecrets || !this.sock) return;
              try {
                this.lastWasaSyncAt = Date.now();
                const synced = await fetchWasaRootSecretsFromAppState(sock, state.keys, this.wasaSecrets);
                if (synced.count > 0) {
                  console.log(
                    `[muse-zello] Synced ${synced.count} WASA root secret(s) for ${synced.foundBots.join(', ')}`
                  );
                } else if (!isRetry) {
                  this.delayedWasaSyncTimer = setTimeout(() => {
                    this.delayedWasaSyncTimer = null;
                    void runWasaSync(true);
                  }, 15000);
                }
              } catch (err) {
                console.warn(
                  '[muse-zello] Background WASA root secret sync warning:',
                  err instanceof Error ? err.message : err
                );
              }
            };
            void runWasaSync(false);
          }
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output
            ?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut;

          if (loggedOut) {
            fs.rmSync(this.authDir, { recursive: true, force: true });
            this.wasaSecrets?.clear();
            this.setStatus({
              state: 'disconnected',
              detail: 'WhatsApp logged out. Reconnect to generate a new QR code.',
              qrDataUrl: null,
              linkedJid: null,
              linkedName: null,
              lastError: 'Session logged out from phone.'
            });
            return;
          }

          if (!this.manualStop && this.config.enabled) {
            this.setStatus({
              state: 'reconnecting',
              detail: 'WhatsApp disconnected. Reconnecting in 4 seconds...',
              qrDataUrl: null,
              lastError: statusCode ? `Disconnect code ${statusCode}` : null
            });
            this.reconnectTimer = setTimeout(() => {
              this.reconnectTimer = null;
              void this.connect();
            }, 4000);
          }
        }
      });

      sock.ev.on('messages.upsert', ({ messages, type }) => {
        const discovered: UpsertContactInput[] = [];
        for (const m of messages) {
          const rJid = normalizeWhatsAppJid(m.key?.remoteJid ?? '');
          const rAlt = normalizeWhatsAppJid((m.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt ?? '');
          if (!rJid) continue;

          // Cache any messageSecret from outgoing phone messages to @bot so msmsg replies can be decrypted
          const msgSecret = m.message?.messageContextInfo?.messageSecret;
          if (rJid.endsWith('@bot') && msgSecret && m.key?.id) {
            this.wasaSecrets?.saveMessageSecret(rJid, m.key.id, Buffer.from(msgSecret));
          }

          const previewText = extractMessageText(m.message as Record<string, unknown> | undefined);
          const tag = m.key?.fromMe ? '[out] ' : '[in] ';
          const name = !m.key?.fromMe && m.pushName ? m.pushName : '';
          discovered.push({
            jid: rJid,
            altJid: rAlt || null,
            name,
            isGroup: rJid.endsWith('@g.us'),
            lastMessage: previewText ? `${tag}${previewText}` : null
          });
        }
        this.recordContacts(discovered);

        if (type !== 'notify') return;
        const allowedInboundJids = this.getAllowedInboundSet();
        const ownJids = this.getOwnJidSet();
        const allowSelfChat = Boolean(this.config.allowSelfChat);
        if (allowedInboundJids.size === 0 && !allowSelfChat) return;

        for (const msg of messages) {
          if (!msg.key) continue;
          const msgId = msg.key.id ?? '';
          if (msgId && this.sentMessageIds.has(msgId)) {
            continue;
          }

          const remoteJid = normalizeWhatsAppJid(msg.key.remoteJid ?? '');
          const remoteJidAlt = normalizeWhatsAppJid(
            (msg.key as { remoteJidAlt?: string }).remoteJidAlt ?? ''
          );
          const fromMe = Boolean(msg.key.fromMe);

          if (
            !isAuthorizedInboundWhatsAppMessage({
              fromMe,
              remoteJid,
              remoteJidAlt,
              allowedInboundJids,
              ownJids,
              allowSelfChat
            })
          ) {
            continue;
          }

          const rawMessage = msg.message as Record<string, unknown> | undefined;
          const text = extractMessageText(rawMessage);
          const mediaMeta = detectMediaMeta(rawMessage);
          if (!text && !mediaMeta) continue;

          const fingerprintProbe = text || (mediaMeta ? `[file:${mediaMeta.fileName}]` : '');
          if (fromMe && fingerprintProbe && this.consumeSentFingerprint(remoteJid, remoteJidAlt, fingerprintProbe)) {
            continue;
          }

          // Prefer canonical phone JID or group JID for clean reply routing
          const replyJid =
            remoteJid.endsWith('@g.us') || remoteJid.endsWith('@s.whatsapp.net')
              ? remoteJid
              : remoteJidAlt.endsWith('@s.whatsapp.net')
                ? remoteJidAlt
                : ownJids.has(remoteJid) && this.getOwnPn()
                  ? normalizeWhatsAppJid(this.getOwnPn())
                  : remoteJid;

          if (!mediaMeta) {
            const incoming: IncomingWhatsAppText = {
              messageId: msgId,
              remoteJid: replyJid,
              pushName: msg.pushName ?? null,
              text,
              fromMe
            };
            this.emit('message', incoming);
            continue;
          }

          void (async () => {
            let attachment: IncomingWhatsAppAttachment | undefined;
            let attachmentError: string | undefined;

            if (mediaMeta.fileLength > MAX_WA_MEDIA_BYTES) {
              attachmentError = `File "${mediaMeta.fileName}" (${(mediaMeta.fileLength / (1024 * 1024)).toFixed(1)} MB) exceeds the 15 MB download limit.`;
            } else {
              try {
                const downloaded = await downloadMediaMessage(
                  msg,
                  'buffer',
                  {},
                  {
                    logger: SILENT_PINO,
                    reuploadRequest: sock.updateMediaMessage
                  }
                );
                const buf = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded);
                if (buf.length > MAX_WA_MEDIA_BYTES) {
                  attachmentError = `File "${mediaMeta.fileName}" exceeds the 15 MB download limit.`;
                } else if (buf.length > 0) {
                  attachment = {
                    fileName: mediaMeta.fileName,
                    mimeType: mediaMeta.mimeType,
                    kind: mediaMeta.kind,
                    sizeBytes: buf.length,
                    data: buf
                  };
                }
              } catch (err) {
                attachmentError = `Failed to download WhatsApp attachment "${mediaMeta.fileName}": ${
                  err instanceof Error ? err.message : 'unknown error'
                }`;
              }
            }

            const incoming: IncomingWhatsAppText = {
              messageId: msgId,
              remoteJid: replyJid,
              pushName: msg.pushName ?? null,
              text,
              fromMe,
              ...(attachment ? { attachment } : {}),
              ...(attachmentError ? { attachmentError } : {})
            };
            this.emit('message', incoming);
          })();
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize Baileys';
      this.setStatus({
        state: 'error',
        detail: 'WhatsApp initialization failed.',
        lastError: msg
      });
    }
  }
}
