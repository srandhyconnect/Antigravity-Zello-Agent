import { EventEmitter } from 'node:events';
import type {
  ServiceState,
  TelegramConfig,
  TelegramRecentChat,
  TelegramRuntimeDetail
} from '../../shared/types.js';
import {
  isAuthorizedInboundTelegramChat,
  isAuthorizedOutboundTelegramChat,
  normalizeTelegramChatId,
  parseAllowedTelegramChatIds,
  splitTelegramMessage
} from '../../orchestrator/telegram-routing.js';

export const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
const MAX_TELEGRAM_DOWNLOAD_BYTES = 15 * 1024 * 1024;
const MAX_RECENT_CHATS = 15;

export interface IncomingTelegramAttachment {
  fileName: string;
  mimeType: string;
  data: Buffer;
  isVoiceNote: boolean;
}

export interface IncomingTelegramMessage {
  chatId: string;
  chatType: string;
  chatTitle: string;
  fromUserId: string | null;
  senderName: string;
  senderUsername: string | null;
  messageId: number;
  text: string;
  attachment?: IncomingTelegramAttachment;
  attachmentError?: string;
}

export interface OutboundTelegramDocument {
  fileName: string;
  mimeType: string;
  data: Buffer;
  caption?: string;
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

interface TelegramFileRef {
  file_id: string;
  file_size?: number;
  file_name?: string;
  mime_type?: string;
}

interface TelegramMessageObj {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  caption?: string;
  voice?: TelegramFileRef & { duration?: number };
  audio?: TelegramFileRef;
  document?: TelegramFileRef;
  photo?: Array<TelegramFileRef & { width?: number; height?: number }>;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessageObj;
}

export function normalizeTelegramApiBaseUrl(rawUrl?: string): string {
  const input = (rawUrl || '').trim() || DEFAULT_TELEGRAM_API_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(
      `Invalid Telegram Bot API Base URL "${input}". Use ${DEFAULT_TELEGRAM_API_BASE_URL}.`
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Telegram Bot API Base URL must use http:// or https://.');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join('***');
}

function formatChatTitle(chat: TelegramChat): string {
  if (chat.title?.trim()) return chat.title.trim();
  const fullName = [chat.first_name, chat.last_name].filter(Boolean).join(' ').trim();
  if (fullName) return fullName;
  if (chat.username?.trim()) return `@${chat.username.trim()}`;
  return String(chat.id);
}

function formatSenderName(user: TelegramUser | undefined, chat: TelegramChat): string {
  if (user) {
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
    if (fullName) return fullName;
    if (user.username?.trim()) return `@${user.username.trim()}`;
    return `User ${user.id}`;
  }
  return formatChatTitle(chat);
}

export class TelegramBotBridge extends EventEmitter {
  private config: TelegramConfig | null = null;
  private status: TelegramRuntimeDetail = {
    state: 'disconnected',
    detail: 'Disabled.',
    lastError: null,
    updatedAt: Date.now(),
    botId: null,
    botUsername: null,
    botName: null
  };

  private pollAbort: AbortController | null = null;
  private pollLoopId = 0;
  private updateOffset = 0;
  private recentChats = new Map<string, TelegramRecentChat>();
  private allowedChatSet = new Set<string>();

  getStatus(): TelegramRuntimeDetail {
    return { ...this.status };
  }

  listRecentChats(): TelegramRecentChat[] {
    const target = normalizeTelegramChatId(this.config?.targetChatId);
    return Array.from(this.recentChats.values())
      .map((item) => ({
        ...item,
        authorized: isAuthorizedInboundTelegramChat({
          chatId: item.chatId,
          allowedChatIds: this.allowedChatSet,
          targetChatId: target
        })
      }))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  private setStatus(
    state: ServiceState,
    detail: string,
    extra: Partial<Pick<TelegramRuntimeDetail, 'lastError' | 'botId' | 'botUsername' | 'botName'>> = {}
  ): void {
    this.status = {
      ...this.status,
      state,
      detail,
      lastError: extra.lastError !== undefined ? extra.lastError : state === 'error' ? this.status.lastError : null,
      botId: extra.botId !== undefined ? extra.botId : this.status.botId,
      botUsername: extra.botUsername !== undefined ? extra.botUsername : this.status.botUsername,
      botName: extra.botName !== undefined ? extra.botName : this.status.botName,
      updatedAt: Date.now()
    };
    this.emit('status', this.getStatus());
  }

  applyConfig(next: TelegramConfig): void {
    const prev = this.config;
    this.config = { ...next };
    this.allowedChatSet = new Set(parseAllowedTelegramChatIds(next.allowedChatIds));

    if (!next.enabled) {
      this.stopPolling();
      this.setStatus('disconnected', 'Disabled.', {
        lastError: null,
        botId: null,
        botUsername: null,
        botName: null
      });
      return;
    }

    if (!next.botToken.trim()) {
      this.stopPolling();
      this.setStatus('unconfigured', 'Add a Telegram Bot Token from @BotFather to connect.', {
        lastError: null,
        botId: null,
        botUsername: null,
        botName: null
      });
      return;
    }

    const connectionChanged =
      !prev ||
      !prev.enabled ||
      prev.botToken !== next.botToken ||
      prev.apiBaseUrl !== next.apiBaseUrl;

    if (connectionChanged || this.status.state === 'disconnected' || this.status.state === 'error') {
      this.startPolling();
    } else {
      this.emit('status', this.getStatus());
    }
  }

  reconnect(): void {
    if (!this.config || !this.config.enabled) {
      this.setStatus('disconnected', 'Enable Telegram Bot first.');
      return;
    }
    if (!this.config.botToken.trim()) {
      this.setStatus('unconfigured', 'Add a Telegram Bot Token before connecting.');
      return;
    }
    this.startPolling();
  }

  disconnect(manual = false): void {
    this.stopPolling();
    this.setStatus('disconnected', manual ? 'Disconnected manually.' : 'Disconnected.', {
      lastError: null
    });
  }

  private stopPolling(): void {
    this.pollLoopId += 1;
    if (this.pollAbort) {
      this.pollAbort.abort();
      this.pollAbort = null;
    }
  }

  private startPolling(): void {
    this.stopPolling();
    const loopId = this.pollLoopId;
    this.setStatus('connecting', 'Verifying Telegram Bot token...');
    void this.runPollingLoop(loopId);
  }

  private async apiCall<T>(
    method: string,
    body?: Record<string, unknown> | FormData,
    signal?: AbortSignal
  ): Promise<T> {
    const cfg = this.config;
    if (!cfg || !cfg.botToken.trim()) {
      throw new Error('Telegram Bot token is not configured.');
    }
    const token = cfg.botToken.trim();
    const baseUrl = normalizeTelegramApiBaseUrl(cfg.apiBaseUrl);
    const url = `${baseUrl}/bot${token}/${method}`;

    try {
      const init: RequestInit = {
        method: body ? 'POST' : 'GET',
        signal
      };
      if (body instanceof FormData) {
        init.body = body;
      } else if (body) {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(body);
      }

      const res = await fetch(url, init);
      const parsed = (await res.json().catch(() => null)) as TelegramApiResponse<T> | null;
      if (!res.ok || !parsed?.ok || parsed.result === undefined) {
        const desc = parsed?.description || `HTTP ${res.status}`;
        throw new Error(redactToken(`Telegram API ${method} failed: ${desc}`, token));
      }
      return parsed.result;
    } catch (err) {
      if (err instanceof Error) {
        throw new Error(redactToken(err.message, token));
      }
      throw new Error(`Telegram API ${method} failed.`);
    }
  }

  private async downloadTelegramFile(
    fileRef: TelegramFileRef,
    defaultFileName: string,
    defaultMimeType: string,
    isVoiceNote: boolean
  ): Promise<IncomingTelegramAttachment> {
    if (fileRef.file_size && fileRef.file_size > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      throw new Error(
        `Telegram file exceeds maximum size limit (${Math.round(MAX_TELEGRAM_DOWNLOAD_BYTES / (1024 * 1024))} MB).`
      );
    }

    const cfg = this.config;
    if (!cfg || !cfg.botToken.trim()) {
      throw new Error('Telegram Bot token is not configured.');
    }

    const fileMeta = await this.apiCall<{ file_path?: string; file_size?: number }>('getFile', {
      file_id: fileRef.file_id
    });
    if (!fileMeta.file_path) {
      throw new Error('Telegram getFile returned no file_path.');
    }
    if (fileMeta.file_size && fileMeta.file_size > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      throw new Error(
        `Telegram file exceeds maximum size limit (${Math.round(MAX_TELEGRAM_DOWNLOAD_BYTES / (1024 * 1024))} MB).`
      );
    }

    const token = cfg.botToken.trim();
    const baseUrl = normalizeTelegramApiBaseUrl(cfg.apiBaseUrl);
    const fileUrl = `${baseUrl}/file/bot${token}/${fileMeta.file_path}`;
    const res = await fetch(fileUrl);
    if (!res.ok) {
      throw new Error(`Failed to download Telegram file (HTTP ${res.status}).`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      throw new Error(
        `Telegram file exceeds maximum size limit (${Math.round(MAX_TELEGRAM_DOWNLOAD_BYTES / (1024 * 1024))} MB).`
      );
    }

    const extFromPath = fileMeta.file_path.includes('.')
      ? fileMeta.file_path.slice(fileMeta.file_path.lastIndexOf('.'))
      : '';
    const fileName =
      fileRef.file_name?.trim() ||
      (extFromPath && !defaultFileName.includes('.') ? `${defaultFileName}${extFromPath}` : defaultFileName);

    return {
      fileName,
      mimeType: fileRef.mime_type?.trim() || defaultMimeType,
      data: buf,
      isVoiceNote
    };
  }

  private async runPollingLoop(loopId: number): Promise<void> {
    let backoffMs = 2000;

    while (loopId === this.pollLoopId) {
      const controller = new AbortController();
      this.pollAbort = controller;

      try {
        const me = await this.apiCall<TelegramUser>('getMe', undefined, controller.signal);
        if (loopId !== this.pollLoopId) return;

        const botUsername = me.username ? `@${me.username}` : `bot_${me.id}`;
        const botName = [me.first_name, me.last_name].filter(Boolean).join(' ').trim() || botUsername;
        this.setStatus('connected', `Polling as ${botUsername}`, {
          lastError: null,
          botId: me.id,
          botUsername,
          botName
        });
        backoffMs = 2000;

        while (loopId === this.pollLoopId) {
          const updates = await this.apiCall<TelegramUpdate[]>(
            'getUpdates',
            {
              offset: this.updateOffset,
              timeout: 25,
              allowed_updates: ['message']
            },
            controller.signal
          );
          if (loopId !== this.pollLoopId) return;

          for (const update of updates) {
            if (update.update_id >= this.updateOffset) {
              this.updateOffset = update.update_id + 1;
            }
            if (update.message) {
              await this.handleIncomingUpdateMessage(update.message);
            }
          }
        }
      } catch (err) {
        if (loopId !== this.pollLoopId) return;
        const message = err instanceof Error ? err.message : 'Telegram polling error';
        const isAuthError = /unauthorized|401|404|not found/i.test(message);
        if (isAuthError) {
          this.setStatus('error', 'Invalid Telegram Bot token.', { lastError: message });
          return;
        }
        this.setStatus('reconnecting', `Reconnecting in ${Math.round(backoffMs / 1000)}s...`, {
          lastError: message
        });
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, backoffMs);
          controller.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
        backoffMs = Math.min(30_000, backoffMs * 2);
      }
    }
  }

  private recordRecentChat(msg: TelegramMessageObj, authorized: boolean): void {
    const chatId = normalizeTelegramChatId(msg.chat.id);
    if (!chatId) return;
    const textPreview = (msg.text || msg.caption || '').trim().slice(0, 120) || null;
    this.recentChats.set(chatId, {
      chatId,
      chatType: msg.chat.type,
      title: formatChatTitle(msg.chat),
      username: msg.chat.username || msg.from?.username || null,
      lastText: textPreview,
      authorized,
      lastSeenAt: Date.now()
    });
    if (this.recentChats.size > MAX_RECENT_CHATS) {
      const oldestKey = Array.from(this.recentChats.entries()).sort(
        (a, b) => a[1].lastSeenAt - b[1].lastSeenAt
      )[0]?.[0];
      if (oldestKey) {
        this.recentChats.delete(oldestKey);
      }
    }
  }

  private async handleIncomingUpdateMessage(msg: TelegramMessageObj): Promise<void> {
    if (msg.from?.is_bot) return;
    const cfg = this.config;
    if (!cfg || !cfg.enabled) return;

    const chatId = normalizeTelegramChatId(msg.chat.id);
    if (!chatId) return;
    const fromUserId = msg.from ? normalizeTelegramChatId(msg.from.id) : null;

    const authorized = isAuthorizedInboundTelegramChat({
      chatId,
      fromUserId,
      allowedChatIds: this.allowedChatSet,
      targetChatId: cfg.targetChatId
    });

    this.recordRecentChat(msg, authorized);

    if (!authorized) {
      return;
    }

    const text = (msg.text || msg.caption || '').trim();
    let attachment: IncomingTelegramAttachment | undefined;
    let attachmentError: string | undefined;

    try {
      if (msg.voice) {
        attachment = await this.downloadTelegramFile(
          msg.voice,
          `telegram-voice-${msg.message_id}.ogg`,
          msg.voice.mime_type || 'audio/ogg',
          true
        );
      } else if (msg.audio) {
        attachment = await this.downloadTelegramFile(
          msg.audio,
          msg.audio.file_name || `telegram-audio-${msg.message_id}.mp3`,
          msg.audio.mime_type || 'audio/mpeg',
          true
        );
      } else if (msg.document) {
        attachment = await this.downloadTelegramFile(
          msg.document,
          msg.document.file_name || `telegram-file-${msg.message_id}`,
          msg.document.mime_type || 'application/octet-stream',
          false
        );
      } else if (msg.photo && msg.photo.length > 0) {
        const largest = msg.photo[msg.photo.length - 1];
        attachment = await this.downloadTelegramFile(
          largest,
          `telegram-photo-${msg.message_id}.jpg`,
          'image/jpeg',
          false
        );
      }
    } catch (err) {
      attachmentError = err instanceof Error ? err.message : 'Failed to download Telegram attachment.';
    }

    const payload: IncomingTelegramMessage = {
      chatId,
      chatType: msg.chat.type,
      chatTitle: formatChatTitle(msg.chat),
      fromUserId,
      senderName: formatSenderName(msg.from, msg.chat),
      senderUsername: msg.from?.username ?? null,
      messageId: msg.message_id,
      text,
      attachment,
      attachmentError
    };

    this.emit('message', payload);
  }

  private assertAuthorizedOutbound(destinationChatId: string): string {
    const cfg = this.config;
    if (!cfg || !cfg.enabled || !cfg.botToken.trim()) {
      throw new Error('Telegram Bot is disabled or not configured.');
    }
    const normalized = normalizeTelegramChatId(destinationChatId);
    const authorized = isAuthorizedOutboundTelegramChat({
      destinationChatId: normalized,
      allowedChatIds: this.allowedChatSet,
      targetChatId: cfg.targetChatId
    });
    if (!authorized) {
      throw new Error(
        `Blocked outbound Telegram message to unauthorized chat ID "${destinationChatId}". Add it to Allowed Chat IDs or Primary Target Chat ID first.`
      );
    }
    return normalized;
  }

  async sendChatAction(chatId: string, action: 'typing' | 'upload_document' = 'typing'): Promise<void> {
    try {
      const safeChatId = this.assertAuthorizedOutbound(chatId);
      await this.apiCall('sendChatAction', { chat_id: safeChatId, action });
    } catch {
      // Non-fatal typing indicator
    }
  }

  async sendText(chatId: string, text: string): Promise<string> {
    const safeChatId = this.assertAuthorizedOutbound(chatId);
    const chunks = splitTelegramMessage(text, 4000);
    if (chunks.length === 0) {
      throw new Error('Cannot send an empty Telegram message.');
    }
    let lastMessageId = '';
    for (const chunk of chunks) {
      const sent = await this.apiCall<{ message_id: number }>('sendMessage', {
        chat_id: safeChatId,
        text: chunk
      });
      lastMessageId = String(sent.message_id);
    }
    return lastMessageId;
  }

  async sendDocument(chatId: string, doc: OutboundTelegramDocument): Promise<string> {
    const safeChatId = this.assertAuthorizedOutbound(chatId);
    const form = new FormData();
    form.append('chat_id', safeChatId);
    const blob = new Blob([new Uint8Array(doc.data)], {
      type: doc.mimeType || 'application/octet-stream'
    });
    form.append('document', blob, doc.fileName || 'file.bin');
    if (doc.caption?.trim()) {
      form.append('caption', doc.caption.trim().slice(0, 1024));
    }
    const sent = await this.apiCall<{ message_id: number }>('sendDocument', form);
    return String(sent.message_id);
  }
}
