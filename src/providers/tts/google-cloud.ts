import { pcm16MonoToWav } from '../../audio/ffmpeg.js';
import type { GoogleCloudTtsEncoding, TtsConfig } from '../../shared/types.js';
import type { TtsProvider, TtsResult } from './interface.js';

export const DEFAULT_GOOGLE_CLOUD_TTS_BASE_URL = 'https://texttospeech.googleapis.com/v1';
export const DEFAULT_GOOGLE_CLOUD_TTS_VOICE = 'id-ID-Chirp3-HD-Kore';
export const DEFAULT_GOOGLE_CLOUD_TTS_LANGUAGE = 'id-ID';

interface GoogleCloudTtsResponse {
  audioContent?: string;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function normalizeGoogleCloudTtsBaseUrl(rawUrl?: string): string {
  const input = (rawUrl || '').trim() || DEFAULT_GOOGLE_CLOUD_TTS_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(
      `Invalid Google Cloud TTS API Base URL "${input}". Use ${DEFAULT_GOOGLE_CLOUD_TTS_BASE_URL}.`
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Google Cloud TTS API Base URL must use http or https.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const finalPath = !cleanPath || cleanPath === '/' ? '/v1' : cleanPath;
  return `${parsed.origin}${finalPath}`;
}

export function isChirp3HdVoice(voiceName: string): boolean {
  return /chirp3-hd/i.test(voiceName.trim());
}

export function resolveGoogleCloudLanguageCode(languageInput: string, voiceName: string): string {
  const trimmedLang = languageInput.trim();
  if (trimmedLang && trimmedLang.toLowerCase() !== 'auto') {
    if (/^[a-z]{2,3}-[A-Za-z0-9]{2,4}$/.test(trimmedLang)) {
      return trimmedLang;
    }
  }
  const voiceMatch = voiceName.trim().match(/^([a-z]{2,3}-[A-Za-z0-9]{2,4})-/);
  if (voiceMatch) {
    return voiceMatch[1];
  }
  return DEFAULT_GOOGLE_CLOUD_TTS_LANGUAGE;
}

function getEncodingContentType(encoding: GoogleCloudTtsEncoding): string {
  if (encoding === 'OGG_OPUS') return 'audio/ogg';
  if (encoding === 'LINEAR16') return 'audio/wav';
  return 'audio/mpeg';
}

function extractErrorMessage(bodyText: string, fallback: string): string {
  try {
    const parsed = JSON.parse(bodyText) as GoogleCloudTtsResponse;
    if (parsed.error?.message) {
      return parsed.error.message;
    }
  } catch {
    // Keep raw text fallback when response body is not JSON.
  }
  return bodyText.slice(0, 300) || fallback;
}

export class GoogleCloudTtsProvider implements TtsProvider {
  async synthesize(text: string, config: TtsConfig): Promise<TtsResult> {
    const apiKey = config.apiKey.trim();
    if (!apiKey) {
      throw new Error('Google Cloud TTS API key is not configured.');
    }

    const trimmedText = text.trim();
    if (!trimmedText) {
      throw new Error('Cannot synthesize empty text.');
    }

    const voiceName = config.voice.trim() || DEFAULT_GOOGLE_CLOUD_TTS_VOICE;
    const languageCode = resolveGoogleCloudLanguageCode(config.languageType || '', voiceName);
    const encoding: GoogleCloudTtsEncoding = config.googleCloudEncoding || 'MP3';
    const baseUrl = normalizeGoogleCloudTtsBaseUrl(config.baseUrl);
    const url = `${baseUrl}/text:synthesize`;

    const audioConfig: Record<string, unknown> = {
      audioEncoding: encoding
    };

    // Chirp 3: HD voices do not support legacy speakingRate/pitch tuning parameters.
    if (!isChirp3HdVoice(voiceName)) {
      audioConfig.speakingRate = Number(clamp(config.googleCloudSpeakingRate ?? 1, 0.25, 2, 1).toFixed(2));
      audioConfig.pitch = Number(clamp(config.googleCloudPitch ?? 0, -20, 20, 0).toFixed(2));
    }

    const startedAt = Date.now();
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify({
        input: { text: trimmedText },
        voice: {
          languageCode,
          name: voiceName
        },
        audioConfig
      })
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const detail = extractErrorMessage(bodyText, res.statusText);
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `Google Cloud TTS authentication failed (HTTP ${res.status}): ${detail}. Check your Google Cloud API key and ensure Cloud Text-to-Speech API is enabled.`
        );
      }
      throw new Error(`Google Cloud TTS HTTP ${res.status}: ${detail}`);
    }

    const data = (await res.json()) as GoogleCloudTtsResponse;
    if (!data.audioContent) {
      throw new Error('Google Cloud TTS returned no audioContent.');
    }

    const rawBuffer = Buffer.from(data.audioContent, 'base64');
    if (rawBuffer.length === 0) {
      throw new Error('Google Cloud TTS returned an empty audio buffer.');
    }

    if (encoding === 'LINEAR16') {
      const hasRiffHeader = rawBuffer.length >= 4 && rawBuffer.subarray(0, 4).toString('ascii') === 'RIFF';
      return {
        audioBuffer: hasRiffHeader ? rawBuffer : pcm16MonoToWav(rawBuffer, 24000),
        contentType: 'audio/wav',
        latencyMs: Date.now() - startedAt
      };
    }

    return {
      audioBuffer: rawBuffer,
      contentType: getEncodingContentType(encoding),
      latencyMs: Date.now() - startedAt
    };
  }
}
