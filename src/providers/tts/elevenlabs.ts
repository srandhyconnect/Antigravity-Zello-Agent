import { pcm16MonoToWav } from '../../audio/ffmpeg.js';
import type { ElevenLabsOutputFormat, TtsConfig } from '../../shared/types.js';
import { getElevenLabsApiKey } from '../elevenlabs-client.js';
import { getElevenLabsApiBaseUrl } from '../elevenlabs-url.js';
import type { TtsProvider, TtsResult } from './interface.js';

const MODELS_WITHOUT_LANGUAGE_CODE = new Set([
  'eleven_multilingual_v2',
  'eleven_multilingual_v1',
  'eleven_monolingual_v1'
]);

const LEGACY_LANGUAGE_CODES: Record<string, string> = {
  indonesian: 'id',
  english: 'en',
  chinese: 'zh',
  malay: 'ms',
  japanese: 'ja',
  korean: 'ko'
};

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function normalizeElevenLabsV3Stability(value: number): 0 | 0.5 | 1 {
  const clamped = clamp(value, 0, 1, 0.5);
  if (clamped < 0.25) return 0;
  if (clamped < 0.75) return 0.5;
  return 1;
}

export function resolveElevenLabsLanguageCode(languageInput: string): string | undefined {
  const trimmed = languageInput.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return undefined;
  const legacy = LEGACY_LANGUAGE_CODES[trimmed.toLowerCase()];
  if (legacy) return legacy;
  if (/^[a-z]{2}$/i.test(trimmed)) return trimmed.toLowerCase();
  return undefined;
}

function getAcceptHeader(outputFormat: ElevenLabsOutputFormat): string {
  if (outputFormat.startsWith('mp3_')) return 'audio/mpeg';
  if (outputFormat.startsWith('opus_')) return 'audio/ogg';
  if (outputFormat.startsWith('wav_')) return 'audio/wav';
  return '*/*';
}

export class ElevenLabsTtsProvider implements TtsProvider {
  async synthesize(text: string, config: TtsConfig): Promise<TtsResult> {
    const apiKey = getElevenLabsApiKey(config.apiKey);
    if (!apiKey) {
      throw new Error('ElevenLabs API key is not configured.');
    }
    const trimmedText = text.trim();
    if (!trimmedText) {
      throw new Error('Cannot synthesize empty text.');
    }
    if (!config.voice.trim()) {
      throw new Error('ElevenLabs voice ID is not configured.');
    }

    const startedAt = Date.now();
    const baseUrl = getElevenLabsApiBaseUrl(config.baseUrl);
    const outputFormat: ElevenLabsOutputFormat = config.elevenLabsOutputFormat || 'mp3_44100_128';
    const url = new URL(`${baseUrl}/text-to-speech/${encodeURIComponent(config.voice.trim())}`);
    url.searchParams.set('output_format', outputFormat);

    const modelId = config.model.trim() || 'eleven_multilingual_v2';
    const body: Record<string, unknown> = {
      text: trimmedText,
      model_id: modelId
    };

    const languageCode = resolveElevenLabsLanguageCode(config.languageType || '');
    if (languageCode && !MODELS_WITHOUT_LANGUAGE_CODE.has(modelId)) {
      body.language_code = languageCode;
    }

    if (config.elevenLabsUseVoiceSettings) {
      if (modelId === 'eleven_v3') {
        body.voice_settings = {
          stability: normalizeElevenLabsV3Stability(config.elevenLabsStability ?? 0.5)
        };
      } else {
        body.voice_settings = {
          stability: Number(clamp(config.elevenLabsStability ?? 0.5, 0, 1, 0.5).toFixed(2)),
          similarity_boost: Number(clamp(config.elevenLabsSimilarityBoost ?? 0.75, 0, 1, 0.75).toFixed(2)),
          style: Number(clamp(config.elevenLabsStyle ?? 0, 0, 1, 0).toFixed(2)),
          speed: Number(clamp(config.elevenLabsSpeed ?? 1, 0.7, 1.2, 1).toFixed(2)),
          use_speaker_boost: config.elevenLabsSpeakerBoost ?? true
        };
      }
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: getAcceptHeader(outputFormat)
      },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      if (res.headers.get('content-type')?.includes('text/html')) {
        throw new Error(
          `ElevenLabs TTS HTTP ${res.status}: received an HTML page from ${url.origin}. Use https://api.elevenlabs.io/v1 or another ElevenLabs API host, not the ElevenLabs website URL.`
        );
      }
      const bodyText = await res.text().catch(() => '');
      if (res.status === 401 && bodyText.includes('"invalid_api_key"')) {
        let requestId = '';
        try {
          const errorBody = JSON.parse(bodyText) as { detail?: { request_id?: string } };
          requestId = errorBody.detail?.request_id ? ` Request ID: ${errorBody.detail.request_id}.` : '';
        } catch {
          // Keep the actionable authentication error even if the response body is malformed.
        }
        throw new Error(
          `ElevenLabs rejected the TTS API key (401 invalid_api_key). Replace it with an active ElevenLabs API key in TTS settings, save, and test again. Do not use a voice ID or your STT provider key.${requestId}`
        );
      }
      throw new Error(`ElevenLabs TTS HTTP ${res.status}: ${bodyText.slice(0, 300) || res.statusText}`);
    }

    const rawBuffer = Buffer.from(await res.arrayBuffer());
    if (outputFormat.startsWith('pcm_')) {
      const sampleRate = Number(outputFormat.slice(4)) || 16000;
      return {
        audioBuffer: pcm16MonoToWav(rawBuffer, sampleRate),
        contentType: 'audio/wav',
        latencyMs: Date.now() - startedAt
      };
    }

    return {
      audioBuffer: rawBuffer,
      contentType: res.headers.get('content-type') || getAcceptHeader(outputFormat),
      latencyMs: Date.now() - startedAt
    };
  }
}
