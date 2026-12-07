import { pcm16MonoToWav } from '../../audio/ffmpeg.js';
import type { TtsConfig } from '../../shared/types.js';
import type { TtsProvider, TtsResult } from './interface.js';

export const DEFAULT_GOOGLE_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_GOOGLE_GEMINI_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
export const DEFAULT_GOOGLE_GEMINI_TTS_VOICE = 'Kore';

interface GeminiInlineDataPart {
  inlineData?: {
    mimeType?: string;
    data?: string;
  };
  inline_data?: {
    mime_type?: string;
    data?: string;
  };
  text?: string;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: GeminiInlineDataPart[];
    };
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{ reason?: string; domain?: string; metadata?: Record<string, string> }>;
  };
}

export function normalizeGoogleGeminiBaseUrl(rawUrl?: string): string {
  const input = (rawUrl || '').trim() || DEFAULT_GOOGLE_GEMINI_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(
      `Invalid Google Gemini API Base URL "${input}". Use ${DEFAULT_GOOGLE_GEMINI_BASE_URL}.`
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Google Gemini API Base URL must use http or https.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const finalPath = !cleanPath || cleanPath === '/' ? '/v1beta' : cleanPath;
  return `${parsed.origin}${finalPath}`;
}

export function parsePcmSampleRate(mimeType?: string): number {
  if (!mimeType) return 24000;
  const match = mimeType.match(/rate=(\d+)/i);
  if (!match) return 24000;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000 ? parsed : 24000;
}

function isRawPcmMimeType(mimeType: string | undefined, buffer: Buffer): boolean {
  const normalized = (mimeType || '').toLowerCase();
  if (
    normalized.startsWith('audio/l16') ||
    normalized.startsWith('audio/pcm') ||
    normalized.includes('codec=pcm')
  ) {
    return true;
  }
  if (
    normalized.includes('audio/wav') ||
    normalized.includes('audio/x-wav') ||
    normalized.includes('audio/mpeg') ||
    normalized.includes('audio/mp3') ||
    normalized.includes('audio/ogg') ||
    normalized.includes('audio/opus')
  ) {
    return false;
  }
  // If no known container header is present, Gemini TTS defaults to raw 24 kHz 16-bit PCM.
  const isRiff = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'RIFF';
  const isOgg = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS';
  const isId3 = buffer.length >= 3 && buffer.subarray(0, 3).toString('ascii') === 'ID3';
  const isMp3Sync = buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
  return !isRiff && !isOgg && !isId3 && !isMp3Sync;
}

function extractErrorMessage(bodyText: string, fallback: string): string {
  try {
    const parsed = JSON.parse(bodyText) as GeminiGenerateContentResponse;
    if (parsed.error?.message) {
      const reasons = (parsed.error.details ?? [])
        .map((d) => d.reason)
        .filter((r): r is string => Boolean(r));
      return reasons.length > 0
        ? `${parsed.error.message} [${reasons.join(', ')}]`
        : parsed.error.message;
    }
  } catch {
    // Keep raw text fallback when response body is not JSON.
  }
  return bodyText.slice(0, 300) || fallback;
}

export class GoogleGeminiTtsProvider implements TtsProvider {
  async synthesize(text: string, config: TtsConfig): Promise<TtsResult> {
    const apiKey = config.apiKey.trim();
    if (!apiKey) {
      throw new Error('Google Gemini API key is not configured.');
    }

    const trimmedText = text.trim();
    if (!trimmedText) {
      throw new Error('Cannot synthesize empty text.');
    }

    const voiceName = config.voice.trim() || DEFAULT_GOOGLE_GEMINI_TTS_VOICE;
    const model = config.model.trim() || DEFAULT_GOOGLE_GEMINI_TTS_MODEL;
    const baseUrl = normalizeGoogleGeminiBaseUrl(config.baseUrl);
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

    const stylePrompt = (config.googleGeminiStylePrompt || '').trim();
    const promptText = stylePrompt ? `${stylePrompt}\n\n${trimmedText}` : trimmedText;

    const startedAt = Date.now();
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: promptText }]
          }
        ],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName
              }
            }
          }
        }
      })
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const detail = extractErrorMessage(bodyText, res.statusText);
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `Google Gemini TTS authentication failed (HTTP ${res.status}): ${detail}. Check your AI Studio Gemini API key in TTS settings.`
        );
      }
      throw new Error(`Google Gemini TTS HTTP ${res.status}: ${detail}`);
    }

    const data = (await res.json()) as GeminiGenerateContentResponse;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    let audioBase64 = '';
    let mimeType: string | undefined;

    for (const part of parts) {
      const inline = part.inlineData ?? (part.inline_data
        ? { mimeType: part.inline_data.mime_type, data: part.inline_data.data }
        : undefined);
      if (inline?.data) {
        audioBase64 = inline.data;
        mimeType = inline.mimeType;
        break;
      }
    }

    if (!audioBase64) {
      const finishReason = data.candidates?.[0]?.finishReason;
      throw new Error(
        `Google Gemini TTS returned no audio data${finishReason ? ` (finishReason: ${finishReason})` : ''}.`
      );
    }

    const rawBuffer = Buffer.from(audioBase64, 'base64');
    if (rawBuffer.length === 0) {
      throw new Error('Google Gemini TTS returned an empty audio buffer.');
    }

    if (isRawPcmMimeType(mimeType, rawBuffer)) {
      const sampleRate = parsePcmSampleRate(mimeType);
      return {
        audioBuffer: pcm16MonoToWav(rawBuffer, sampleRate),
        contentType: 'audio/wav',
        latencyMs: Date.now() - startedAt
      };
    }

    return {
      audioBuffer: rawBuffer,
      contentType: (mimeType || 'audio/wav').split(';')[0].trim(),
      latencyMs: Date.now() - startedAt
    };
  }
}
