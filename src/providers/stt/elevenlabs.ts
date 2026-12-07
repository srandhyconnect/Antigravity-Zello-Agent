import type { SttConfig } from '../../shared/types.js';
import { getElevenLabsApiBaseUrl } from '../elevenlabs-url.js';
import type { SttProvider, SttResult } from './interface.js';

const MAX_ELEVENLABS_BYTES = 24 * 1024 * 1024;

export class ElevenLabsSttProvider implements SttProvider {
  async transcribe(
    audioBuffer: Buffer,
    fileName: string,
    mimeType: string,
    config: SttConfig
  ): Promise<SttResult> {
    if (!config.apiKey.trim()) {
      throw new Error('ElevenLabs API key is not configured.');
    }
    if (audioBuffer.length === 0) {
      throw new Error('Audio buffer is empty.');
    }
    if (audioBuffer.length > MAX_ELEVENLABS_BYTES) {
      throw new Error('Audio clip exceeds the 24 MB safety limit for ElevenLabs STT.');
    }

    const startedAt = Date.now();
    const baseUrl = getElevenLabsApiBaseUrl(config.baseUrl);
    const form = new FormData();
    const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType });
    form.append('file', blob, fileName);
    form.append('model_id', config.model || 'scribe_v1');
    if (config.language && config.language !== 'auto') {
      form.append('language_code', config.language);
    }

    const res = await fetch(`${baseUrl}/speech-to-text`, {
      method: 'POST',
      headers: { 'xi-api-key': config.apiKey.trim() },
      body: form
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw new Error(`ElevenLabs STT HTTP ${res.status}: ${bodyText.slice(0, 300) || res.statusText}`);
    }

    const json = (await res.json()) as { text?: string };
    return {
      text: (json.text ?? '').trim(),
      latencyMs: Date.now() - startedAt
    };
  }
}
