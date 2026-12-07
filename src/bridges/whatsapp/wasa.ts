import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  USyncQuery,
  USyncUser,
  aesDecrypt,
  encodeSignedDeviceIdentity,
  encodeWAMessage,
  extractDeviceJids,
  extractSyncdPatches,
  parseAndInjectE2ESessions,
  proto,
  S_WHATSAPP_NET,
  type AuthenticationState,
  type BinaryNode,
  type WASocket
} from '@whiskeysockets/baileys';
import type { SqliteDb } from '../../store/db.js';

export const MUSE_BOT_JID = '1807055946647697@bot';
export const MUSE_PERSONA_ID = '1807055946647697$1';
export const DEFAULT_META_AI_PERSONA_ID = '867051314767696$760019659443059';

export interface WasaRootSecretEntry {
  id: string;
  rootSecret: Buffer;
  epoch: number;
  active: boolean;
}

export interface DecodedMsMsg {
  version: number;
  encIv: Buffer;
  encPayload: Buffer;
}

// --- Minimal Protobuf Wire Helpers ---

interface WireField {
  fieldNumber: number;
  wireType: number;
  varint?: bigint;
  bytes?: Buffer;
  fixed32?: number;
}

function readVarint(buf: Buffer, offset: number): { value: bigint; nextOffset: number } {
  let value = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value, nextOffset: pos };
    }
    shift += 7n;
    if (shift > 70n) throw new Error('Protobuf varint overflow');
  }
  throw new Error('Truncated protobuf varint');
}

export function decodeWireFields(buf: Buffer): WireField[] {
  const fields: WireField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tagRes = readVarint(buf, pos);
    pos = tagRes.nextOffset;
    const tag = Number(tagRes.value);
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;

    if (wireType === 0) {
      const v = readVarint(buf, pos);
      pos = v.nextOffset;
      fields.push({ fieldNumber, wireType, varint: v.value });
    } else if (wireType === 1) {
      pos += 8;
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, pos);
      pos = lenRes.nextOffset;
      const len = Number(lenRes.value);
      const bytes = buf.subarray(pos, pos + len);
      pos += len;
      fields.push({ fieldNumber, wireType, bytes });
    } else if (wireType === 5) {
      const fixed32 = buf.readInt32LE(pos);
      pos += 4;
      fields.push({ fieldNumber, wireType, fixed32 });
    } else {
      break;
    }
  }
  return fields;
}

export function encodeVarint(val: number): Buffer {
  const out: number[] = [];
  let v = val >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}

export function encodeLengthDelimitedField(fieldNumber: number, payload: Buffer): Buffer {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

export function decodeMessageSecretMessage(buf: Buffer): DecodedMsMsg {
  const fields = decodeWireFields(buf);
  let version = 2;
  let encIv = Buffer.alloc(0);
  let encPayload = Buffer.alloc(0);

  for (const f of fields) {
    if (f.fieldNumber === 1 && f.fixed32 !== undefined) version = f.fixed32;
    if (f.fieldNumber === 1 && f.varint !== undefined) version = Number(f.varint);
    if (f.fieldNumber === 2 && f.bytes) encIv = Buffer.from(f.bytes);
    if (f.fieldNumber === 3 && f.bytes) encPayload = Buffer.from(f.bytes);
  }
  return { version, encIv, encPayload };
}

export function decodeWasaRootSecretFromSyncActionData(rawSyncActionData: Buffer): {
  index: string[];
  entries: WasaRootSecretEntry[];
} | null {
  const topFields = decodeWireFields(rawSyncActionData);
  const indexBuf = topFields.find((f) => f.fieldNumber === 1 && f.bytes)?.bytes;
  const valueBuf = topFields.find((f) => f.fieldNumber === 2 && f.bytes)?.bytes;
  if (!indexBuf || !valueBuf) return null;

  let index: string[];
  try {
    index = JSON.parse(indexBuf.toString('utf8')) as string[];
  } catch {
    return null;
  }

  if (!Array.isArray(index) || index[0] !== 'wasa_root_secret') {
    return null;
  }

  const valueFields = decodeWireFields(valueBuf);
  const wasaActionBuf = valueFields.find((f) => f.fieldNumber === 89 && f.bytes)?.bytes;
  if (!wasaActionBuf) return { index, entries: [] };

  const entries: WasaRootSecretEntry[] = [];
  for (const entryField of decodeWireFields(wasaActionBuf)) {
    if (entryField.fieldNumber !== 1 || !entryField.bytes) continue;
    let id = '';
    let rootSecret = Buffer.alloc(0);
    let epoch = 0;
    let status = 0;
    for (const sub of decodeWireFields(entryField.bytes)) {
      if (sub.fieldNumber === 1 && sub.bytes) id = sub.bytes.toString('utf8');
      if (sub.fieldNumber === 2 && sub.bytes) rootSecret = Buffer.from(sub.bytes);
      if (sub.fieldNumber === 3 && sub.varint !== undefined) epoch = Number(sub.varint);
      if (sub.fieldNumber === 4 && sub.varint !== undefined) status = Number(sub.varint);
    }
    if (id && rootSecret.length === 32) {
      entries.push({ id, rootSecret, epoch, active: status === 1 });
    }
  }

  return { index, entries };
}

// --- WASA / Bot Message Crypto (matching whatsmeow/msgsecret.go) ---

export function hkdfSha256(ikm: Buffer, info: Buffer, length = 32): Buffer {
  const derived = crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), info, length);
  return Buffer.from(derived);
}

export function applyBotMessageHKDF(messageSecret: Buffer): Buffer {
  return hkdfSha256(messageSecret, Buffer.from('Bot Message', 'utf8'), 32);
}

function aes256GcmEncrypt(key: Buffer, iv: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad.length > 0) cipher.setAAD(aad);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([enc, tag]);
}

function aes256GcmDecrypt(key: Buffer, iv: Buffer, ciphertextWithTag: Buffer, aad: Buffer): Buffer {
  if (ciphertextWithTag.length < 16) {
    throw new Error('Ciphertext too short for AES-GCM auth tag');
  }
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad.length > 0) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function stripDeviceFromJid(jid: string): string {
  const trimmed = jid.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx < 0) return trimmed;
  const user = trimmed.slice(0, atIdx).split(':')[0];
  const server = trimmed.slice(atIdx + 1);
  return `${user}@${server}`;
}

/**
 * Encodes an inner Message with BotMetadata (including capabilityMetadata field 13)
 * and encrypts it as a WASA SecretEncryptedMessage for 1807055946647697@bot.
 */
export function buildWasaEncryptedMessage(params: {
  botJid: string;
  ownLid: string;
  msgId: string;
  rootId: string;
  rootSecret: Buffer;
  innerMessage: proto.IMessage;
}): proto.IMessage {
  const cleanOwnLid = stripDeviceFromJid(params.ownLid);
  const cleanBotJid = stripDeviceFromJid(params.botJid);

  // Clone inner message and ensure BotMetadata with PersonaID
  const cloned = proto.Message.fromObject(params.innerMessage);
  if (!cloned.messageContextInfo) {
    cloned.messageContextInfo = proto.MessageContextInfo.create({});
  }
  if (!cloned.messageContextInfo.botMetadata) {
    cloned.messageContextInfo.botMetadata = proto.BotMetadata.create({
      personaId: cleanBotJid === MUSE_BOT_JID ? MUSE_PERSONA_ID : DEFAULT_META_AI_PERSONA_ID
    });
  } else if (!cloned.messageContextInfo.botMetadata.personaId) {
    cloned.messageContextInfo.botMetadata.personaId =
      cleanBotJid === MUSE_BOT_JID ? MUSE_PERSONA_ID : DEFAULT_META_AI_PERSONA_ID;
  }

  // Re-encode MessageContextInfo with BotMetadata carrying empty capabilityMetadata (field 13)
  const botMetaRaw = Buffer.from(proto.BotMetadata.encode(cloned.messageContextInfo.botMetadata).finish());
  const botMetaWithCap = Buffer.concat([botMetaRaw, encodeLengthDelimitedField(13, Buffer.alloc(0))]);

  // Encode cloned message without botMetadata, then append patched MessageContextInfo with raw botMetadata
  const savedCtx = cloned.messageContextInfo;
  const ctxCopy = proto.MessageContextInfo.fromObject(savedCtx);
  ctxCopy.botMetadata = null;
  const ctxBaseBytes = Buffer.from(proto.MessageContextInfo.encode(ctxCopy).finish());
  const ctxWithBotMeta = Buffer.concat([ctxBaseBytes, encodeLengthDelimitedField(7, botMetaWithCap)]);

  cloned.messageContextInfo = null;
  const msgBaseBytes = Buffer.from(proto.Message.encode(cloned).finish());
  const plaintext = Buffer.concat([msgBaseBytes, encodeLengthDelimitedField(35, ctxWithBotMeta)]);

  const key = hkdfSha256(
    applyBotMessageHKDF(params.rootSecret),
    Buffer.from(`${params.msgId}${cleanOwnLid}${cleanBotJid}`, 'utf8'),
    32
  );
  const iv = crypto.randomBytes(12);
  const aad = Buffer.concat([
    Buffer.from(params.msgId, 'utf8'),
    Buffer.from([0]),
    Buffer.from(cleanOwnLid, 'utf8')
  ]);
  const encPayload = aes256GcmEncrypt(key, iv, plaintext, aad);

  return proto.Message.create({
    secretEncryptedMessage: {
      targetMessageKey: {
        remoteJid: cleanBotJid,
        fromMe: true,
        id: params.rootId
      },
      encPayload,
      encIv: iv
    }
  });
}

export function decryptBotSecretPayload(params: {
  encIv: Buffer;
  encPayload: Buffer;
  messageSecret: Buffer;
  decryptMessageId: string;
  targetSenderJid: string;
  botJid: string;
}): Buffer {
  if (params.encIv.length !== 12 || params.encPayload.length < 16) {
    throw new Error('Invalid encrypted bot payload');
  }

  const origSender = stripDeviceFromJid(params.targetSenderJid);
  const botSender = stripDeviceFromJid(params.botJid);
  const derivedSecret = applyBotMessageHKDF(params.messageSecret);

  const info = Buffer.from(`${params.decryptMessageId}${origSender}${botSender}`, 'utf8');
  const key = hkdfSha256(derivedSecret, info, 32);
  const aad = Buffer.concat([
    Buffer.from(params.decryptMessageId, 'utf8'),
    Buffer.from([0]),
    Buffer.from(botSender, 'utf8')
  ]);

  return aes256GcmDecrypt(key, params.encIv, params.encPayload, aad);
}

/**
 * Decrypts an incoming <enc type="msmsg"> payload from a @bot JID.
 */
export function decryptBotMsMsg(params: {
  encBytes: Buffer;
  messageSecret: Buffer;
  decryptMessageId: string;
  targetSenderJid: string;
  botJid: string;
}): Buffer {
  const msMsg = decodeMessageSecretMessage(params.encBytes);
  return decryptBotSecretPayload({
    encIv: msMsg.encIv,
    encPayload: msMsg.encPayload,
    messageSecret: params.messageSecret,
    decryptMessageId: params.decryptMessageId,
    targetSenderJid: params.targetSenderJid,
    botJid: params.botJid
  });
}

/**
 * Extracts text from decrypted bot protobuf bytes by walking the raw wire format
 * (preserving newer fields like field 97 AIRichResponseMessage that older WAProto drops).
 */
export function extractTextFromBotProtobuf(rawBytes: Buffer): string {
  const wireText = extractMessageTextFromWire(rawBytes, 0);
  if (wireText) return wireText;

  try {
    const decoded = proto.Message.decode(rawBytes);
    return extractFromProtoMessage(decoded);
  } catch {
    return '';
  }
}

function extractMessageTextFromWire(msgBytes: Buffer, depth: number): string {
  if (depth > 6 || msgBytes.length === 0) return '';
  let fields: WireField[];
  try {
    fields = decodeWireFields(msgBytes);
  } catch {
    return '';
  }

  for (const field of fields) {
    if (field.wireType !== 2 || !field.bytes || field.bytes.length === 0) continue;

    // 1: conversation (string)
    if (field.fieldNumber === 1) {
      const text = field.bytes.toString('utf8').trim();
      if (text) return text;
    }

    // 6: extendedTextMessage -> field 1: text (string)
    if (field.fieldNumber === 6) {
      try {
        for (const sub of decodeWireFields(field.bytes)) {
          if (sub.fieldNumber === 1 && sub.wireType === 2 && sub.bytes) {
            const text = sub.bytes.toString('utf8').trim();
            if (text) return text;
          }
        }
      } catch {
        // Ignore malformed extendedTextMessage
      }
    }

    // 97: richResponseMessage (AIRichResponseMessage) -> repeated field 2 (AIRichResponseSubMessage) -> field 3 (messageText)
    if (field.fieldNumber === 97) {
      const rich = extractAirRichResponseText(field.bytes);
      if (rich) return rich;
    }

    // 12: protocolMessage -> field 14: editedMessage (Message)
    if (field.fieldNumber === 12) {
      try {
        for (const sub of decodeWireFields(field.bytes)) {
          if (sub.fieldNumber === 14 && sub.wireType === 2 && sub.bytes) {
            const nested = extractMessageTextFromWire(sub.bytes, depth + 1);
            if (nested) return nested;
          }
        }
      } catch {
        // Ignore malformed protocolMessage
      }
    }

    // FutureProofMessage wrappers (field 1 = inner Message):
    // 37: viewOnceMessage, 40: ephemeralMessage, 58: editedMessage, 67: botInvokeMessage,
    // 100: botTaskMessage, 104: botForwardedMessage
    if (
      field.fieldNumber === 37 ||
      field.fieldNumber === 40 ||
      field.fieldNumber === 58 ||
      field.fieldNumber === 67 ||
      field.fieldNumber === 100 ||
      field.fieldNumber === 104
    ) {
      try {
        for (const sub of decodeWireFields(field.bytes)) {
          if (sub.fieldNumber === 1 && sub.wireType === 2 && sub.bytes) {
            const nested = extractMessageTextFromWire(sub.bytes, depth + 1);
            if (nested) return nested;
          }
        }
      } catch {
        // Ignore malformed wrapper
      }
    }
  }

  return '';
}

function extractAirRichResponseText(richBytes: Buffer): string {
  const parts: string[] = [];
  try {
    for (const field of decodeWireFields(richBytes)) {
      // repeated AIRichResponseSubMessage submessages = 2;
      if (field.fieldNumber === 2 && field.wireType === 2 && field.bytes) {
        for (const sub of decodeWireFields(field.bytes)) {
          // optional string messageText = 3;
          if (sub.fieldNumber === 3 && sub.wireType === 2 && sub.bytes) {
            const text = sub.bytes.toString('utf8').trim();
            if (text) parts.push(text);
          }
        }
      }

      // optional AIRichResponseUnifiedResponse unifiedResponse = 3; -> optional bytes data = 1;
      if (field.fieldNumber === 3 && field.wireType === 2 && field.bytes) {
        for (const sub of decodeWireFields(field.bytes)) {
          if (sub.fieldNumber === 1 && sub.wireType === 2 && sub.bytes) {
            const unified = extractTextFromUnifiedData(sub.bytes);
            if (unified) parts.push(unified);
          }
        }
      }
    }
  } catch {
    // Ignore malformed richResponseMessage
  }
  return parts.join('\n').trim();
}

function extractTextFromUnifiedData(raw: Buffer): string {
  let buf = raw;
  // Support gzip-compressed payloads if present
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      buf = zlib.gunzipSync(buf);
    } catch {
      return '';
    }
  }

  const trimmedStr = buf.toString('utf8').trim();
  if (trimmedStr.startsWith('{') || trimmedStr.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmedStr) as unknown;
      const texts: string[] = [];
      collectJsonResponseTexts(parsed, texts, 0);
      if (texts.length > 0) return texts.join('\n').trim();
    } catch {
      // Not valid JSON; fall through to protobuf wire scan
    }
  }

  // Fallback: extract printable UTF-8 text blocks from nested protobuf wire fields
  const wireTexts: string[] = [];
  collectProtobufStrings(buf, wireTexts, 0);
  return wireTexts.join('\n').trim();
}

const JSON_TEXT_KEYS = new Set([
  'text',
  'message_text',
  'messageText',
  'markdown',
  'markdown_text',
  'markdownText',
  'plain_text',
  'plainText',
  'content',
  'body',
  'answer',
  'response_text',
  'responseText',
  'paragraph',
  'heading'
]);

function collectJsonResponseTexts(node: unknown, out: string[], depth: number): void {
  if (depth > 10 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectJsonResponseTexts(item, out, depth + 1);
    }
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (typeof v === 'string' && JSON_TEXT_KEYS.has(k)) {
        const cleaned = v.trim();
        if (cleaned) out.push(cleaned);
      } else if (typeof v === 'object' && v !== null) {
        collectJsonResponseTexts(v, out, depth + 1);
      }
    }
  }
}

function collectProtobufStrings(buf: Buffer, out: string[], depth: number): void {
  if (depth > 6 || buf.length === 0) return;
  let fields: WireField[];
  try {
    fields = decodeWireFields(buf);
  } catch {
    return;
  }
  for (const f of fields) {
    if (f.wireType !== 2 || !f.bytes || f.bytes.length === 0) continue;
    // Try recursing first if it looks like a valid submessage with multiple fields
    const subTexts: string[] = [];
    collectProtobufStrings(f.bytes, subTexts, depth + 1);
    if (subTexts.length > 0) {
      out.push(...subTexts);
      continue;
    }
    const s = f.bytes.toString('utf8').trim();
    if (
      s.length >= 2 &&
      !/[\x00-\x08\x0e-\x1f\uFFFD]/.test(s) &&
      !s.endsWith('@bot') &&
      !s.endsWith('@lid') &&
      !s.endsWith('@s.whatsapp.net') &&
      !/^[A-Z0-9_-]{12,}$/.test(s) &&
      /\s|[.,!?]/.test(s)
    ) {
      out.push(s);
    }
  }
}

export function describeDecryptedBotWire(rawBytes: Buffer): Record<string, unknown> {
  const summary: Record<string, unknown> = { topFields: listTopWireFieldNumbers(rawBytes) };
  try {
    for (const f of decodeWireFields(rawBytes)) {
      if (f.fieldNumber === 12 && f.wireType === 2 && f.bytes) {
        const sub12 = decodeWireFields(f.bytes);
        summary.proto12Fields = sub12.map((x) => x.fieldNumber);
        const f14 = sub12.find((x) => x.fieldNumber === 14 && x.wireType === 2 && x.bytes);
        if (f14?.bytes) {
          summary.editedFields = listTopWireFieldNumbers(f14.bytes);
          const f97 = decodeWireFields(f14.bytes).find((x) => x.fieldNumber === 97 && x.wireType === 2 && x.bytes);
          if (f97?.bytes) summary.rich97Fields = listTopWireFieldNumbers(f97.bytes);
        }
      }
      if (f.fieldNumber === 97 && f.wireType === 2 && f.bytes) {
        const sub97 = decodeWireFields(f.bytes);
        summary.rich97Fields = sub97.map((x) => x.fieldNumber);
        const f3 = sub97.find((x) => x.fieldNumber === 3 && x.wireType === 2 && x.bytes);
        if (f3?.bytes) {
          const d1 = decodeWireFields(f3.bytes).find((x) => x.fieldNumber === 1 && x.wireType === 2 && x.bytes);
          if (d1?.bytes) {
            summary.unifiedLen = d1.bytes.length;
            summary.unifiedHeadHex = d1.bytes.subarray(0, 12).toString('hex');
          }
        }
      }
    }
  } catch {
    // Best-effort diagnostics
  }
  return summary;
}

export function listTopWireFieldNumbers(rawBytes: Buffer): number[] {
  try {
    return decodeWireFields(rawBytes).map((f) => f.fieldNumber);
  } catch {
    return [];
  }
}

function extractFromProtoMessage(msg: proto.IMessage | null | undefined): string {
  if (!msg) return '';
  if (msg.conversation) return msg.conversation.trim();
  if (msg.extendedTextMessage?.text) return msg.extendedTextMessage.text.trim();
  if (msg.protocolMessage?.editedMessage) {
    return extractFromProtoMessage(msg.protocolMessage.editedMessage);
  }
  if (msg.editedMessage?.message) {
    return extractFromProtoMessage(msg.editedMessage.message);
  }
  if (msg.botInvokeMessage?.message) {
    return extractFromProtoMessage(msg.botInvokeMessage.message);
  }
  if (msg.ephemeralMessage?.message) {
    return extractFromProtoMessage(msg.ephemeralMessage.message);
  }
  if (msg.viewOnceMessage?.message) {
    return extractFromProtoMessage(msg.viewOnceMessage.message);
  }
  return '';
}

// --- SQLite Secret Store for WASA & Bot Message Secrets ---

export class WasaSecretStore {
  constructor(private readonly db: SqliteDb) {}

  saveRootSecrets(botJid: string, entries: WasaRootSecretEntry[]): void {
    const cleanBot = stripDeviceFromJid(botJid);
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO wa_secrets (bot_jid, msg_id, secret_b64, is_root, is_active, epoch, updated_at)
      VALUES (?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(bot_jid, msg_id) DO UPDATE SET
        secret_b64 = excluded.secret_b64,
        is_root = 1,
        is_active = excluded.is_active,
        epoch = excluded.epoch,
        updated_at = excluded.updated_at
    `);

    for (const e of entries) {
      stmt.run(cleanBot, e.id, e.rootSecret.toString('base64'), e.active ? 1 : 0, e.epoch, now);
    }
  }

  saveMessageSecret(botJid: string, msgId: string, secret: Buffer): void {
    const cleanBot = stripDeviceFromJid(botJid);
    this.db
      .prepare(`
        INSERT INTO wa_secrets (bot_jid, msg_id, secret_b64, is_root, is_active, epoch, updated_at)
        VALUES (?, ?, ?, 0, 0, 0, ?)
        ON CONFLICT(bot_jid, msg_id) DO UPDATE SET
          secret_b64 = excluded.secret_b64,
          updated_at = excluded.updated_at
      `)
      .run(cleanBot, msgId, secret.toString('base64'), Date.now());
  }

  getActiveRootSecret(botJid: string): { id: string; secret: Buffer } | null {
    const cleanBot = stripDeviceFromJid(botJid);
    const row = this.db
      .prepare(
        `SELECT msg_id, secret_b64 FROM wa_secrets
         WHERE bot_jid = ? AND is_root = 1
         ORDER BY is_active DESC, epoch DESC, updated_at DESC
         LIMIT 1`
      )
      .get<{ msg_id: string; secret_b64: string }>(cleanBot);
    if (!row) return null;
    return { id: row.msg_id, secret: Buffer.from(row.secret_b64, 'base64') };
  }

  getSecretByMsgId(botJid: string, msgId: string): Buffer | null {
    const cleanBot = stripDeviceFromJid(botJid);
    const row = this.db
      .prepare(`SELECT secret_b64 FROM wa_secrets WHERE bot_jid = ? AND msg_id = ? LIMIT 1`)
      .get<{ secret_b64: string }>(cleanBot, msgId);
    return row ? Buffer.from(row.secret_b64, 'base64') : null;
  }

  getAllCandidateSecrets(botJid: string, targetMsgId?: string): Buffer[] {
    const cleanBot = stripDeviceFromJid(botJid);
    const out: Buffer[] = [];
    const seen = new Set<string>();

    if (targetMsgId) {
      const exact = this.getSecretByMsgId(cleanBot, targetMsgId);
      if (exact) {
        out.push(exact);
        seen.add(exact.toString('base64'));
      }
    }

    const rows = this.db
      .prepare(
        `SELECT secret_b64 FROM wa_secrets
         WHERE bot_jid = ?
         ORDER BY is_root DESC, is_active DESC, epoch DESC, updated_at DESC
         LIMIT 20`
      )
      .all<{ secret_b64: string }>(cleanBot);

    for (const r of rows) {
      if (!seen.has(r.secret_b64)) {
        seen.add(r.secret_b64);
        out.push(Buffer.from(r.secret_b64, 'base64'));
      }
    }
    return out;
  }

  clear(): void {
    this.db.exec('DELETE FROM wa_secrets');
  }
}

// --- Read-Only App State Snapshot Scanner for wasa_root_secret ---

function expandMutationEncryptionKey(keyData: Uint8Array): Buffer {
  const expanded = hkdfSha256(Buffer.from(keyData), Buffer.from('WhatsApp Mutation Keys', 'utf8'), 160);
  // Bytes 0..32: indexKey, 32..64: valueEncryptionKey, 64..96: valueMacKey, 96..128: snapshotMacKey, 128..160: patchMacKey
  return expanded.subarray(32, 64);
}

export async function fetchWasaRootSecretsFromAppState(
  sock: WASocket,
  keys: AuthenticationState['keys'],
  secretStore: WasaSecretStore
): Promise<{ foundBots: string[]; count: number }> {
  const iq: BinaryNode = {
    tag: 'iq',
    attrs: {
      to: S_WHATSAPP_NET,
      xmlns: 'w:sync:app:state',
      type: 'set'
    },
    content: [
      {
        tag: 'sync',
        attrs: {},
        content: [
          {
            tag: 'collection',
            attrs: {
              name: 'regular_high',
              return_snapshot: 'true'
            }
          }
        ]
      }
    ]
  };

  const result = await sock.query(iq);
  const extracted = await extractSyncdPatches(result, {});
  const col = extracted.regular_high;
  if (!col) return { foundBots: [], count: 0 };

  const records: Array<{ keyId?: Uint8Array | null; valueBlob?: Uint8Array | null }> = [];
  if (col.snapshot?.records) {
    for (const rec of col.snapshot.records) {
      records.push({ keyId: rec.keyId?.id, valueBlob: rec.value?.blob });
    }
  }
  for (const patch of col.patches ?? []) {
    for (const mut of patch.mutations ?? []) {
      records.push({ keyId: mut.record?.keyId?.id, valueBlob: mut.record?.value?.blob });
    }
  }

  const keyCache = new Map<string, Buffer | null>();
  const foundBots = new Set<string>();
  let count = 0;

  for (const rec of records) {
    if (!rec.keyId || !rec.valueBlob || rec.valueBlob.length <= 48) continue;
    const keyIdB64 = Buffer.from(rec.keyId).toString('base64');

    let encKey = keyCache.get(keyIdB64);
    if (encKey === undefined) {
      const stored = await keys.get('app-state-sync-key', [keyIdB64]);
      const rawKey = stored[keyIdB64]?.keyData;
      encKey = rawKey ? expandMutationEncryptionKey(rawKey) : null;
      keyCache.set(keyIdB64, encKey);
    }
    if (!encKey) continue;

    try {
      const valueBuf = Buffer.from(rec.valueBlob);
      const encContent = valueBuf.subarray(0, valueBuf.length - 32);
      const decrypted = aesDecrypt(encContent, encKey);
      const decoded = decodeWasaRootSecretFromSyncActionData(Buffer.from(decrypted));
      if (decoded && decoded.entries.length > 0 && decoded.index[1]) {
        const botJid = stripDeviceFromJid(decoded.index[1]);
        secretStore.saveRootSecrets(botJid, decoded.entries);
        foundBots.add(botJid);
        count += decoded.entries.length;
      }
    } catch {
      // Skip non-matching or undecryptable records
    }
  }

  return { foundBots: [...foundBots], count };
}

/**
 * Baileys v7 assertSessions() filters wireJids to @lid and @s.whatsapp.net only,
 * skipping @bot JIDs. This fetches and injects the Signal E2E session for @bot directly.
 */
export async function ensureBotSignalSession(sock: WASocket, botJid: string): Promise<boolean> {
  const cleanBot = stripDeviceFromJid(botJid);
  const existing = await sock.signalRepository.validateSession(cleanBot);
  if (existing.exists) {
    return false;
  }

  const iq: BinaryNode = {
    tag: 'iq',
    attrs: {
      xmlns: 'encrypt',
      type: 'get',
      to: S_WHATSAPP_NET
    },
    content: [
      {
        tag: 'key',
        attrs: {},
        content: [
          {
            tag: 'user',
            attrs: { jid: cleanBot }
          }
        ]
      }
    ]
  };

  const result = await sock.query(iq);
  await parseAndInjectE2ESessions(result, sock.signalRepository);
  return true;
}

/**
 * Sends a single whatsmeow-compatible WASA stanza to 1807055946647697@bot:
 * - Bot recipient receives SecretEncryptedMessage (AES-256-GCM + HKDF "Bot Message" + rootSecret)
 * - Own companion LID devices receive DeviceSentMessage so the phone shows the sent prompt
 * - Attaches reporting_token v2 derived from messageSecret + ownLID + botJid
 */
export async function sendWasaDirectMessage(params: {
  sock: WASocket;
  botJid: string;
  ownLid: string;
  ownFullLid: string;
  ownFullPn: string;
  msgId: string;
  text: string;
  messageSecret: Buffer;
  rootId: string;
  rootSecret: Buffer;
  account: AuthenticationState['creds']['account'];
}): Promise<{ participants: string[]; encTypes: Record<string, string> }> {
  const cleanBot = stripDeviceFromJid(params.botJid);
  const cleanOwnLid = stripDeviceFromJid(params.ownLid);

  const innerMessage = proto.Message.create({
    conversation: params.text,
    messageContextInfo: {
      messageSecret: params.messageSecret,
      botMetadata: {
        personaId: cleanBot === MUSE_BOT_JID ? MUSE_PERSONA_ID : DEFAULT_META_AI_PERSONA_ID
      }
    }
  });

  const wasaEncryptedMessage = buildWasaEncryptedMessage({
    botJid: cleanBot,
    ownLid: cleanOwnLid,
    msgId: params.msgId,
    rootId: params.rootId,
    rootSecret: params.rootSecret,
    innerMessage
  });

  const dsmMessage = proto.Message.create({
    deviceSentMessage: {
      destinationJid: cleanBot,
      message: innerMessage
    },
    messageContextInfo: innerMessage.messageContextInfo
  });

  // 1. Enumerate own companion LID devices (matching whatsmeow send.go:339 ownID = getOwnLID())
  const ownDeviceJids: string[] = [];
  try {
    const query = new USyncQuery().withContext('message').withDeviceProtocol().withLIDProtocol();
    query.withUser(new USyncUser().withId(cleanOwnLid));
    const usyncRes = await params.sock.executeUSyncQuery(query);
    if (usyncRes?.list?.length) {
      const extracted = extractDeviceJids(usyncRes.list, params.ownFullPn, params.ownFullLid, false);
      for (const dev of extracted) {
        const jid = `${dev.user}${dev.device ? `:${dev.device}` : ''}@${dev.server}`;
        if (jid !== params.ownFullLid && jid !== params.ownFullPn) {
          ownDeviceJids.push(jid);
        }
      }
    }
  } catch {
    // Fallback to primary LID device 0 (user's phone)
  }
  if (ownDeviceJids.length === 0 && cleanOwnLid !== params.ownFullLid) {
    ownDeviceJids.push(cleanOwnLid);
  }

  // 2. Ensure Signal E2E sessions exist for both @bot and own companion LID devices
  await ensureBotSignalSession(params.sock, cleanBot);
  const missingOwn: string[] = [];
  for (const jid of ownDeviceJids) {
    const v = await params.sock.signalRepository.validateSession(jid);
    if (!v.exists) missingOwn.push(jid);
  }
  if (missingOwn.length > 0) {
    const res = await params.sock.query({
      tag: 'iq',
      attrs: { xmlns: 'encrypt', type: 'get', to: S_WHATSAPP_NET },
      content: [
        {
          tag: 'key',
          attrs: {},
          content: missingOwn.map((jid) => ({ tag: 'user', attrs: { jid } }))
        }
      ]
    });
    await parseAndInjectE2ESessions(res, params.sock.signalRepository);
  }

  // 3. Encrypt participant nodes (bot gets WASA SecretEncryptedMessage, own devices get DSM)
  const participantNodes: BinaryNode[] = [];
  const encTypes: Record<string, string> = {};
  let includeDeviceIdentity = false;

  const botBytes = encodeWAMessage(wasaEncryptedMessage);
  const botEnc = await params.sock.signalRepository.encryptMessage({
    jid: cleanBot,
    data: botBytes
  });
  if (botEnc.type === 'pkmsg') includeDeviceIdentity = true;
  encTypes[cleanBot] = botEnc.type;
  participantNodes.push({
    tag: 'to',
    attrs: { jid: cleanBot },
    content: [{ tag: 'enc', attrs: { v: '2', type: botEnc.type }, content: botEnc.ciphertext }]
  });

  const dsmBytes = encodeWAMessage(dsmMessage);
  for (const ownDevJid of ownDeviceJids) {
    try {
      const ownEnc = await params.sock.signalRepository.encryptMessage({
        jid: ownDevJid,
        data: dsmBytes
      });
      if (ownEnc.type === 'pkmsg') includeDeviceIdentity = true;
      encTypes[ownDevJid] = ownEnc.type;
      participantNodes.push({
        tag: 'to',
        attrs: { jid: ownDevJid },
        content: [{ tag: 'enc', attrs: { v: '2', type: ownEnc.type }, content: ownEnc.ciphertext }]
      });
    } catch {
      // Skip unreachable companion device
    }
  }

  const content: BinaryNode[] = [
    {
      tag: 'participants',
      attrs: {},
      content: participantNodes
    }
  ];

  if (includeDeviceIdentity && params.account) {
    content.push({
      tag: 'device-identity',
      attrs: {},
      content: encodeSignedDeviceIdentity(params.account, true)
    });
  }

  // 4. Attach reporting_token v2 (matching whatsmeow send.go:898)
  const reportInfo = Buffer.from(`${params.msgId}${cleanOwnLid}${cleanBot}Report Token`, 'utf8');
  const reportKey = hkdfSha256(params.messageSecret, reportInfo, 32);
  const reportPayload = encodeLengthDelimitedField(1, Buffer.from(params.text, 'utf8'));
  const reportToken = crypto.createHmac('sha256', reportKey).update(reportPayload).digest().subarray(0, 16);
  content.push({
    tag: 'reporting',
    attrs: {},
    content: [{ tag: 'reporting_token', attrs: { v: '2' }, content: reportToken }]
  });

  await params.sock.sendNode({
    tag: 'message',
    attrs: {
      id: params.msgId,
      to: cleanBot,
      type: 'text'
    },
    content
  });

  return {
    participants: Object.keys(encTypes),
    encTypes
  };
}
