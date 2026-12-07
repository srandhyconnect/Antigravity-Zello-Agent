import type { WhatsAppConfig } from '../shared/types.js';
import { normalizeWhatsAppJid } from '../bridges/whatsapp/baileys.js';

export interface ParsedWhatsAppPrompt {
  accepted: boolean;
  reason?: 'empty' | 'missing_prefix' | 'empty_prompt';
  prompt: string;
  speakToZello: boolean;
  overrideUsed: 'voice' | 'silent' | null;
}

export interface WhatsAppReplyRoute {
  sendWhatsApp: boolean;
  targetJid: string | null;
}

const VOICE_OVERRIDE_RE = /^\/(?:voice|tts|radio)(?:\s+|$)/i;
const SILENT_OVERRIDE_RE = /^\/(?:silent|mute|text)(?:\s+|$)/i;

/**
 * Splits a comma, semicolon, or newline-separated allowlist into unique normalized WhatsApp JIDs.
 */
export function parseAllowedWhatsAppJids(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const seen = new Set<string>();
  const parts = raw.split(/[\n,;]+/);
  for (const part of parts) {
    const normalized = normalizeWhatsAppJid(part);
    if (normalized) {
      seen.add(normalized);
    }
  }
  return Array.from(seen);
}

/**
 * Checks whether an incoming WhatsApp message is authorized under strict default-deny rules.
 *
 * - External messages (fromMe === false): allowed ONLY when remoteJid or remoteJidAlt matches allowedSenders.
 * - Self messages (fromMe === true): allowed ONLY when allowSelfChat is true AND the chat is either
 *   the paired account's own "Message Yourself" chat (ownJids) OR explicitly listed in allowedSenders
 *   (e.g., a dedicated 1-person command group). Never matches arbitrary chats with other contacts.
 */
export function isAuthorizedInboundWhatsAppMessage(params: {
  fromMe: boolean;
  remoteJid: string;
  remoteJidAlt?: string;
  allowedInboundJids: ReadonlySet<string>;
  ownJids: ReadonlySet<string>;
  allowSelfChat: boolean;
}): boolean {
  const remote = normalizeWhatsAppJid(params.remoteJid);
  const alt = normalizeWhatsAppJid(params.remoteJidAlt ?? '');
  if (!remote) return false;

  const matchesAllowed =
    params.allowedInboundJids.has(remote) || Boolean(alt && params.allowedInboundJids.has(alt));

  if (!params.fromMe) {
    return matchesAllowed;
  }

  if (!params.allowSelfChat) {
    return false;
  }

  const isOwnSelfChat = params.ownJids.has(remote) || Boolean(alt && params.ownJids.has(alt));
  return isOwnSelfChat || matchesAllowed;
}

/**
 * Hard outbound isolation guard: verifies that any JID Muse-Zello is about to send a WhatsApp
 * message to is explicitly authorized (in allowedSenders, targetJid, or own self-chat when enabled).
 */
export function isAuthorizedOutboundWhatsAppJid(params: {
  destinationJid: string;
  allowedInboundJids: ReadonlySet<string>;
  targetJids: ReadonlySet<string>;
  ownJids: ReadonlySet<string>;
  allowSelfChat: boolean;
}): boolean {
  const dest = normalizeWhatsAppJid(params.destinationJid);
  if (!dest) return false;
  if (params.targetJids.has(dest)) return true;
  if (params.allowedInboundJids.has(dest)) return true;
  if (params.allowSelfChat && params.ownJids.has(dest)) return true;
  return false;
}

/**
 * Parses an authorized incoming WhatsApp message for required command prefix and per-message
 * /voice or /silent audio broadcast overrides.
 */
export function parseWhatsAppCoordinatorInput(
  rawText: string,
  config: Pick<WhatsAppConfig, 'commandPrefix' | 'speakRepliesToZello' | 'allowVoiceOverrides'>,
  attachmentFileName?: string
): ParsedWhatsAppPrompt {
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

  // Allow /voice or /silent either before or after the optional commandPrefix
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
    text = `User sent a WhatsApp file (${attachmentFileName!.trim()}). Read and inspect it, then respond concisely.`;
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
 * Resolves where the Radio Coordinator should send its WhatsApp text reply.
 */
export function resolveWhatsAppReplyDestination(
  incomingJid: string,
  config: Pick<WhatsAppConfig, 'replyMode' | 'targetJid'>
): WhatsAppReplyRoute {
  if (config.replyMode === 'zello_only') {
    return { sendWhatsApp: false, targetJid: null };
  }

  if (config.replyMode === 'fixed_target') {
    const fixed = normalizeWhatsAppJid(config.targetJid);
    return {
      sendWhatsApp: Boolean(fixed),
      targetJid: fixed || null
    };
  }

  const senderJid = normalizeWhatsAppJid(incomingJid);
  return {
    sendWhatsApp: Boolean(senderJid),
    targetJid: senderJid || null
  };
}

/**
 * Resolves the authorized WhatsApp JID to receive proactive Antigravity background job reports.
 */
export function resolveWhatsAppJobNotificationTarget(
  config: Pick<WhatsAppConfig, 'targetJid' | 'allowedSenders' | 'allowSelfChat'>,
  ownLinkedJid: string | null
): string | null {
  const fixed = normalizeWhatsAppJid(config.targetJid);
  if (fixed) return fixed;

  const allowed = parseAllowedWhatsAppJids(config.allowedSenders);
  if (allowed.length > 0) return allowed[0];

  if (config.allowSelfChat && ownLinkedJid) {
    const own = normalizeWhatsAppJid(ownLinkedJid);
    if (own) return own;
  }

  return null;
}
