import type {
  F5TtsHealthSnapshot,
  F5TtsVoiceProfile,
  TtsConfig
} from '../../shared/types.js';
import type { TtsProvider, TtsResult } from './interface.js';

export const DEFAULT_F5_TTS_BASE_URL = 'http://100.71.188.56:50056';
export const DEFAULT_F5_TTS_VOICE = 'nanas';
const F5_TTS_TIMEOUT_MS = 45_000;

export function normalizeF5TtsBaseUrl(rawUrl?: string): string {
  const input = (rawUrl || '').trim() || DEFAULT_F5_TTS_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(
      `Invalid F5-TTS Backend URL "${input}". Use http://<server-ip>:50056 (for example ${DEFAULT_F5_TTS_BASE_URL}).`
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('F5-TTS Backend URL must use http:// or https://.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/v1(?:\/synthesize)?$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function buildAuthHeaders(apiKey?: string): Record<string, string> {
  const clean = (apiKey || '').trim();
  if (!clean) return {};
  return {
    'X-API-Key': clean,
    Authorization: `Bearer ${clean}`
  };
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

async function extractErrorDetail(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { detail?: string; error?: string };
      if (parsed.detail) return parsed.detail;
      if (parsed.error) return parsed.error;
    } catch {
      // Fallback to raw text
    }
    return raw.slice(0, 300);
  }
  return res.statusText || `HTTP ${res.status}`;
}

export async function fetchF5TtsHealth(
  baseUrl: string,
  apiKey?: string
): Promise<F5TtsHealthSnapshot> {
  const normalized = normalizeF5TtsBaseUrl(baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${normalized}/health`, {
      method: 'GET',
      headers: buildAuthHeaders(apiKey),
      signal: controller.signal
    });
    if (!res.ok) {
      const detail = await extractErrorDetail(res);
      throw new Error(`F5-TTS health check failed (HTTP ${res.status}): ${detail}`);
    }
    return (await res.json()) as F5TtsHealthSnapshot;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`F5-TTS backend at ${normalized} timed out.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function listF5TtsVoices(
  baseUrl: string,
  apiKey?: string
): Promise<F5TtsVoiceProfile[]> {
  const normalized = normalizeF5TtsBaseUrl(baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`${normalized}/v1/voices`, {
      method: 'GET',
      headers: buildAuthHeaders(apiKey),
      signal: controller.signal
    });
    if (!res.ok) {
      const detail = await extractErrorDetail(res);
      throw new Error(`F5-TTS list voices failed (HTTP ${res.status}): ${detail}`);
    }
    const data = (await res.json()) as { items?: F5TtsVoiceProfile[] };
    return Array.isArray(data.items) ? data.items : [];
  } finally {
    clearTimeout(timer);
  }
}

export async function createF5TtsVoice(
  baseUrl: string,
  apiKey: string | undefined,
  input: {
    name: string;
    refText: string;
    language: 'id' | 'en';
    description?: string;
    slug?: string;
    defaultSpeed?: number;
    defaultNfeStep?: number;
    defaultCfgStrength?: number;
    autoTranscribe?: boolean;
    fileName: string;
    mimeType: string;
    audioBuffer: Buffer;
  }
): Promise<F5TtsVoiceProfile> {
  const normalized = normalizeF5TtsBaseUrl(baseUrl);
  const form = new FormData();
  form.append('name', input.name);
  form.append('refText', input.refText);
  form.append('language', input.language);
  if (input.description !== undefined) form.append('description', input.description);
  if (input.slug !== undefined) form.append('slug', input.slug);
  if (input.defaultSpeed !== undefined) form.append('defaultSpeed', String(input.defaultSpeed));
  if (input.defaultNfeStep !== undefined) form.append('defaultNfeStep', String(input.defaultNfeStep));
  if (input.defaultCfgStrength !== undefined) {
    form.append('defaultCfgStrength', String(input.defaultCfgStrength));
  }
  if (input.autoTranscribe) form.append('autoTranscribe', 'true');
  form.append(
    'file',
    new Blob([new Uint8Array(input.audioBuffer)], { type: input.mimeType || 'audio/wav' }),
    input.fileName || 'reference.wav'
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const res = await fetch(`${normalized}/v1/voices`, {
      method: 'POST',
      headers: buildAuthHeaders(apiKey),
      body: form,
      signal: controller.signal
    });
    if (!res.ok) {
      const detail = await extractErrorDetail(res);
      throw new Error(`F5-TTS create voice failed (HTTP ${res.status}): ${detail}`);
    }
    const data = (await res.json()) as { voice: F5TtsVoiceProfile };
    return data.voice;
  } finally {
    clearTimeout(timer);
  }
}

export async function updateF5TtsVoice(
  baseUrl: string,
  apiKey: string | undefined,
  voiceId: string,
  patch: Partial<{
    name: string;
    language: 'id' | 'en';
    refText: string;
    description: string;
    defaultSpeed: number;
    defaultNfeStep: number;
    defaultCfgStrength: number;
  }>
): Promise<F5TtsVoiceProfile> {
  const normalized = normalizeF5TtsBaseUrl(baseUrl);
  const res = await fetch(`${normalized}/v1/voices/${encodeURIComponent(voiceId)}`, {
    method: 'PATCH',
    headers: {
      ...buildAuthHeaders(apiKey),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(patch)
  });
  if (!res.ok) {
    const detail = await extractErrorDetail(res);
    throw new Error(`F5-TTS update voice failed (HTTP ${res.status}): ${detail}`);
  }
  const data = (await res.json()) as { voice: F5TtsVoiceProfile };
  return data.voice;
}

export async function deleteF5TtsVoice(
  baseUrl: string,
  apiKey: string | undefined,
  voiceId: string
): Promise<void> {
  const normalized = normalizeF5TtsBaseUrl(baseUrl);
  const res = await fetch(`${normalized}/v1/voices/${encodeURIComponent(voiceId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(apiKey)
  });
  if (!res.ok) {
    const detail = await extractErrorDetail(res);
    throw new Error(`F5-TTS delete voice failed (HTTP ${res.status}): ${detail}`);
  }
}

export async function fetchF5TtsVoiceSample(
  baseUrl: string,
  apiKey: string | undefined,
  voiceId: string
): Promise<{ audioBuffer: Buffer; contentType: string }> {
  const normalized = normalizeF5TtsBaseUrl(baseUrl);
  const res = await fetch(`${normalized}/v1/voices/${encodeURIComponent(voiceId)}/sample`, {
    method: 'GET',
    headers: buildAuthHeaders(apiKey)
  });
  if (!res.ok) {
    const detail = await extractErrorDetail(res);
    throw new Error(`F5-TTS sample fetch failed (HTTP ${res.status}): ${detail}`);
  }
  const audioBuffer = Buffer.from(await res.arrayBuffer());
  return {
    audioBuffer,
    contentType: res.headers.get('content-type') || 'audio/wav'
  };
}

export class F5TtsProvider implements TtsProvider {
  async synthesize(
    text: string,
    config: TtsConfig
  ): Promise<TtsResult & { rtf?: number; modelUsed?: string; voiceSlug?: string }> {
    const trimmedText = text.trim();
    if (!trimmedText) {
      throw new Error('Cannot synthesize empty text.');
    }

    const baseUrl = normalizeF5TtsBaseUrl(config.baseUrl);
    const voice = config.voice.trim() || DEFAULT_F5_TTS_VOICE;
    const speed = Number(clamp(config.f5TtsSpeed ?? 1.0, 0.5, 1.6, 1.0).toFixed(2));
    const nfeStep = Math.round(clamp(config.f5TtsNfeStep ?? 28, 8, 64, 28));
    const cfgStrength = Number(clamp(config.f5TtsCfgStrength ?? 2.0, 0.5, 4.0, 2.0).toFixed(2));
    const removeSilence = Boolean(config.f5TtsRemoveSilence ?? false);
    const langRaw = (config.languageType || 'Auto').trim().toLowerCase();
    const language = langRaw === 'en' || langRaw === 'english' ? 'en' : langRaw === 'id' || langRaw === 'indonesian' ? 'id' : 'auto';

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), F5_TTS_TIMEOUT_MS);

    try {
      const res = await fetch(`${baseUrl}/v1/synthesize`, {
        method: 'POST',
        headers: {
          ...buildAuthHeaders(config.apiKey),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          text: trimmedText,
          voice,
          language,
          speed,
          nfe_step: nfeStep,
          cfg_strength: cfgStrength,
          remove_silence: removeSilence,
          format: 'wav16k'
        }),
        signal: controller.signal
      });

      if (!res.ok) {
        const detail = await extractErrorDetail(res);
        if (res.status === 401 || res.status === 403) {
          throw new Error(`F5-TTS authentication failed (HTTP ${res.status}): ${detail}`);
        }
        throw new Error(`F5-TTS HTTP ${res.status}: ${detail}`);
      }

      const audioBuffer = Buffer.from(await res.arrayBuffer());
      if (audioBuffer.length === 0) {
        throw new Error('F5-TTS backend returned an empty audio buffer.');
      }

      const rtfHeader = Number(res.headers.get('x-rtf'));
      return {
        audioBuffer,
        contentType: res.headers.get('content-type') || 'audio/wav',
        latencyMs: Date.now() - startedAt,
        rtf: Number.isFinite(rtfHeader) ? rtfHeader : undefined,
        modelUsed: res.headers.get('x-model-used') || undefined,
        voiceSlug: res.headers.get('x-voice-slug') || voice
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`F5-TTS synthesis timed out after ${Math.round(F5_TTS_TIMEOUT_MS / 1000)}s.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
