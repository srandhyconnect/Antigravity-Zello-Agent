import type { SttConfig } from '../../shared/types.js';
import type { SttProvider, SttResult } from './interface.js';

const MAX_GROQ_BYTES = 24 * 1024 * 1024;

export class GroqSttProvider implements SttProvider {
  async transcribe(
    audioBuffer: Buffer,
    fileName: string,
    mimeType: string,
    config: SttConfig
  ): Promise<SttResult> {
    if (!config.apiKey.trim()) {
      throw new Error('Groq API key is not configured.');
    }
    if (audioBuffer.length === 0) {
      throw new Error('Audio buffer is empty.');
    }
    if (audioBuffer.length > MAX_GROQ_BYTES) {
      throw new Error('Audio clip exceeds the 24 MB safety limit for Groq STT.');
    }

    const startedAt = Date.now();
    const baseUrl = (config.baseUrl || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
    const url = `${baseUrl}/audio/transcriptions`;

    const form = new FormData();
    const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType });
    form.append('file', blob, fileName);
    form.append('model', config.model || 'whisper-large-v3-turbo');
    form.append('response_format', 'json');
    if (config.language && config.language !== 'auto') {
      form.append('language', config.language);
    }
    if (config.prompt.trim()) {
      form.append('prompt', config.prompt.trim());
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: form
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw new Error(`Groq STT HTTP ${res.status}: ${bodyText.slice(0, 300) || res.statusText}`);
    }

    const json = (await res.json()) as { text?: string };
    return {
      text: (json.text ?? '').trim(),
      latencyMs: Date.now() - startedAt
    };
  }
}
