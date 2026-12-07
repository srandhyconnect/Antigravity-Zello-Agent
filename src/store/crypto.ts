import crypto from 'node:crypto';
import type { MaskedSecret } from '../shared/types.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const PREFIX = 'enc:v1:';

function deriveKey(appSecret: string): Buffer {
  return crypto.createHash('sha256').update(appSecret, 'utf8').digest();
}

export function encryptSecret(plaintext: string, appSecret: string): string {
  if (!plaintext) return '';
  const key = deriveKey(appSecret);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(stored: string, appSecret: string): string {
  if (!stored) return '';
  if (!stored.startsWith(PREFIX)) {
    return stored;
  }
  const payload = stored.slice(PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = deriveKey(appSecret);
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function maskSecret(plaintext: string): MaskedSecret {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    return { configured: false, masked: '' };
  }
  if (trimmed.includes('BEGIN') && trimmed.includes('PRIVATE KEY')) {
    return { configured: true, masked: 'PEM Private Key (configured)' };
  }
  if (trimmed.length <= 8) {
    return { configured: true, masked: `${'*'.repeat(trimmed.length)}` };
  }
  return {
    configured: true,
    masked: `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`
  };
}
