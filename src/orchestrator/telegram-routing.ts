import type { TelegramConfig } from '../shared/types.js';

export interface ParsedTelegramPrompt {
  accepted: boolean;
  reason?: 'empty' | 'missing_prefix' | 'empty_prompt';
  prompt: string;
  speakToZello: boolean;
  overrideUsed: 'voice' | 'silent' | null;
}

export interface TelegramReplyRoute {
  sendTelegram: boolean;
  targetChatId: string | null;
}

const VOICE_OVERRIDE_RE = /^\/(?:voice|tts|radio)(?:\s+|$)/i;
const SILENT_OVERRIDE_RE = /^\/(?:silent|mute|text)(?:\s+|$)/i;

/**
 * Normalizes a Telegram chat ID string (positive user ID or negative group/channel ID).
 */
export function normalizeTelegramChatId(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw).trim();
  if (!cleaned) return '';
  if (/^-?\d{3,20}$/.test(cleaned)) {
    return cleaned;
  }
  return '';
}

/**
 * Splits a comma, semicolon, or newline-separated allowlist into unique normalized Telegram chat IDs.
 */
export function parseAllowedTelegramChatIds(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const seen = new Set<string>();
  const parts = raw.split(/[\n,;]+/);
  for (const part of parts) {
    const normalized = normalizeTelegramChatId(part);
    if (normalized) {
      seen.add(normalized);
    }
  }
  return Array.from(seen);
}

/**
 * Strict default-deny inbound guard for Telegram updates.
 * Allows an incoming update ONLY when chatId (or sender userId in private chat) matches
 * allowedChatIds or targetChatId.
 */
export function isAuthorizedInboundTelegramChat(params: {
  chatId: string | number;
  fromUserId?: string | number | null;
  allowedChatIds: ReadonlySet<string>;
  targetChatId: string;
}): boolean {
  const chat = normalizeTelegramChatId(params.chatId);
  if (!chat) return false;
  if (params.allowedChatIds.has(chat)) return true;
  const target = normalizeTelegramChatId(params.targetChatId);
  if (target && chat === target) return true;
  if (params.fromUserId !== undefined && params.fromUserId !== null) {
    const sender = normalizeTelegramChatId(params.fromUserId);
    if (sender && sender === chat && params.allowedChatIds.has(sender)) return true;
  }
  return false;
}

/**
 * Hard outbound isolation guard: verifies that any Telegram chat_id we are about to send to
 * is explicitly authorized (in allowedChatIds or targetChatId).
 */
export function isAuthorizedOutboundTelegramChat(params: {
  destinationChatId: string | number;
  allowedChatIds: ReadonlySet<string>;
  targetChatId: string;
}): boolean {
  const dest = normalizeTelegramChatId(params.destinationChatId);
  if (!dest) return false;
  const target = normalizeTelegramChatId(params.targetChatId);
  if (target && dest === target) return true;
  if (params.allowedChatIds.has(dest)) return true;
  return false;
}

/**
 * Parses an authorized incoming Telegram message for required command prefix and per-message
 * /voice or /silent audio broadcast overrides.
 */
export function parseTelegramCoordinatorInput(
  rawText: string,
  config: Pick<TelegramConfig, 'commandPrefix' | 'speakRepliesToZello' | 'allowVoiceOverrides'>,
  attachmentFileName?: string
): ParsedTelegramPrompt {
  let text = rawText.trim();
  const hasAttachment = Boolean(attachmentFileName && attachmentFileName.trim());
  if (!text && !hasAttachment) {
    return {
      accepted: false,
      reason: 'empty',
      prompt: '',
      speakToZello: config.speakRepliesToZello,
      overrideUsed: null
    };
  }

  let speakToZello = Boolean(config.speakRepliesToZello);
  let overrideUsed: 'voice' | 'silent' | null = null;

  const consumeOverride = () => {
    if (!config.allowVoiceOverrides || overrideUsed !== null) return;
    if (VOICE_OVERRIDE_RE.test(text)) {
      text = text.replace(VOICE_OVERRIDE_RE, '').trim();
      speakToZello = true;
      overrideUsed = 'voice';
    } else if (SILENT_OVERRIDE_RE.test(text)) {
      text = text.replace(SILENT_OVERRIDE_RE, '').trim();
      speakToZello = false;
      overrideUsed = 'silent';
    }
  };

  consumeOverride();

  const prefix = (config.commandPrefix || '').trim();
  if (prefix) {
    const lowerText = text.toLowerCase();
    const lowerPrefix = prefix.toLowerCase();
    const matchesBoundary =
      lowerText === lowerPrefix ||
      (lowerText.startsWith(lowerPrefix) && /\s/.test(text.charAt(prefix.length)));

    if (!matchesBoundary) {
      return {
        accepted: false,
        reason: 'missing_prefix',
        prompt: '',
        speakToZello,
        overrideUsed
      };
    }
    text = text.slice(prefix.length).trim();
    consumeOverride();
  }

  if (!text && hasAttachment) {
    text = `User sent a Telegram file (${attachmentFileName!.trim()}). Read and inspect it, then respond concisely.`;
  }

  if (!text) {
    return {
      accepted: false,
      reason: 'empty_prompt',
      prompt: '',
      speakToZello,
      overrideUsed
    };
  }

  return {
    accepted: true,
    prompt: text,
    speakToZello,
    overrideUsed
  };
}

/**
 * Resolves where the Radio Coordinator should send its Telegram text reply.
 */
export function resolveTelegramReplyDestination(
  incomingChatId: string,
  config: Pick<TelegramConfig, 'replyMode' | 'targetChatId'>
): TelegramReplyRoute {
  if (config.replyMode === 'zello_only') {
    return { sendTelegram: false, targetChatId: null };
  }

  if (config.replyMode === 'fixed_target') {
    const fixed = normalizeTelegramChatId(config.targetChatId);
    return {
      sendTelegram: Boolean(fixed),
      targetChatId: fixed || null
    };
  }

  const chat = normalizeTelegramChatId(incomingChatId);
  return {
    sendTelegram: Boolean(chat),
    targetChatId: chat || null
  };
}

/**
 * Resolves the authorized Telegram chat ID for proactive job notifications, Zello mirrors, or tests.
 */
export function resolveTelegramNotificationTarget(
  config: Pick<TelegramConfig, 'targetChatId' | 'allowedChatIds'>
): string | null {
  const fixed = normalizeTelegramChatId(config.targetChatId);
  if (fixed) return fixed;

  const allowed = parseAllowedTelegramChatIds(config.allowedChatIds);
  if (allowed.length > 0) return allowed[0];

  return null;
}

/**
 * Splits a long Telegram reply into chunks under Telegram's 4096-char limit.
 */
export function splitTelegramMessage(text: string, maxLen = 4000): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf('\n', maxLen);
    if (splitAt < Math.floor(maxLen * 0.5)) {
      splitAt = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = maxLen;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}
