import crypto from 'node:crypto';
import WebSocket from 'ws';
import { pcm16MonoToWav } from '../../audio/ffmpeg.js';
import type { QwenTtsFormat, TtsConfig } from '../../shared/types.js';
import type { TtsProvider, TtsResult } from './interface.js';

export const QWEN_HTTP_LANGUAGE_TYPES = new Set([
  'Auto',
  'Chinese',
  'English',
  'German',
  'Italian',
  'Portuguese',
  'Spanish',
  'Japanese',
  'Korean',
  'French',
  'Russian'
]);

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function getQwenContentType(format: QwenTtsFormat): string {
  switch (format) {
    case 'wav':
    case 'pcm':
      return 'audio/wav';
    case 'opus':
      return 'audio/ogg';
    case 'mp3':
    default:
      return 'audio/mpeg';
  }
}

interface DashScopeHttpResponse {
  code?: string;
  message?: string;
  output?: {
    audio?: {
      url?: string;
      data?: string;
    };
    audio_url?: string;
  };
}

interface DashScopeWsEvent {
  header?: {
    event?: string;
    task_id?: string;
    error_code?: string;
    error_message?: string;
  };
}

export function normalizeQwenApiKey(rawKey: string): string {
  let key = rawKey.trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  if (/^bearer\s+/i.test(key)) {
    key = key.replace(/^bearer\s+/i, '').trim();
  }
  return key.replace(/[\r\n]+/g, '').trim();
}

function formatQwenAuthError(
  transport: 'WebSocket' | 'HTTP',
  statusCode: number,
  body: string,
  endpointUrl: string,
  apiKey: string
): Error {
  let code = '';
  let requestId = '';
  try {
    const parsed = JSON.parse(body) as { code?: string; request_id?: string };
    code = parsed.code ?? '';
    requestId = parsed.request_id ? ` Request ID: ${parsed.request_id}.` : '';
  } catch {
    // Keep generic formatting when response body is not JSON.
  }

  let endpointHost = endpointUrl;
  try {
    endpointHost = new URL(endpointUrl).host;
  } catch {
    // Fallback to raw endpoint string.
  }

  if (statusCode === 401 && (code === 'InvalidApiKey' || body.includes('InvalidApiKey'))) {
    if (apiKey.startsWith('sk_')) {
      return new Error(
        `Qwen ${transport} TTS rejected the API key for ${endpointHost} (401 InvalidApiKey). The saved key starts with sk_ (ElevenLabs format) instead of a DashScope/Qwen sk- key. Replace it in TTS settings, save, and test again.${requestId}`
      );
    }
    return new Error(
      `Qwen ${transport} TTS rejected the API key for ${endpointHost} (401 InvalidApiKey). Verify that the saved key was created for this exact portal/region (e.g. dashscope-intl.aliyuncs.com, dashscope.aliyuncs.com, or ap-southeast-1.maas.qwencloudapi.com), is active, and has not been revoked.${requestId}`
    );
  }

  return new Error(
    `Qwen ${transport} TTS HTTP ${statusCode}: ${body.slice(0, 300) || 'Request failed'}`
  );
}

export class QwenTtsProvider implements TtsProvider {
  async synthesize(text: string, config: TtsConfig): Promise<TtsResult> {
    const apiKey = normalizeQwenApiKey(config.apiKey);
    if (!apiKey) {
      throw new Error('Qwen Cloud (DashScope) API key is not configured.');
    }
    const trimmedText = text.trim();
    if (!trimmedText) {
      throw new Error('Cannot synthesize empty text.');
    }

    const baseUrl = (config.baseUrl || 'https://dashscope-intl.aliyuncs.com').trim();
    if (baseUrl.startsWith('wss://') || baseUrl.startsWith('ws://')) {
      return this.synthesizeWebSocket(trimmedText, baseUrl, apiKey, config);
    }

    return this.synthesizeHttp(trimmedText, baseUrl, apiKey, config);
  }

  private synthesizeWebSocket(
    text: string,
    wsUrl: string,
    apiKey: string,
    config: TtsConfig
  ): Promise<TtsResult> {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const taskId = crypto.randomBytes(16).toString('hex');
      const chunks: Buffer[] = [];
      let settled = false;
      let taskSent = false;

      const ws = new WebSocket(wsUrl, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'X-DashScope-DataInspection': 'enable'
        }
      });

      const timeout = setTimeout(() => {
        finishError(new Error('Qwen WebSocket TTS timed out after 30 seconds.'));
      }, 30000);

      const cleanup = () => {
        clearTimeout(timeout);
        ws.removeAllListeners();
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          try {
            ws.close();
          } catch {
            // Ignore close errors
          }
        }
      };

      const format: QwenTtsFormat = config.qwenFormat || 'mp3';
      const sampleRate = config.qwenSampleRate || 22050;
      const volume = Math.round(clamp(config.qwenVolume ?? 50, 0, 100, 50));
      const rate = Number(clamp(config.qwenRate ?? 1, 0.5, 2, 1).toFixed(2));
      const pitch = Number(clamp(config.qwenPitch ?? 1, 0.5, 2, 1).toFixed(2));

      const finishOk = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const rawBuffer = Buffer.concat(chunks);
        if (rawBuffer.length === 0) {
          reject(new Error('Qwen WebSocket TTS finished but returned empty audio.'));
          return;
        }
        const audioBuffer = format === 'pcm' ? pcm16MonoToWav(rawBuffer, sampleRate) : rawBuffer;
        resolve({
          audioBuffer,
          contentType: getQwenContentType(format),
          latencyMs: Date.now() - startedAt
        });
      };

      const finishError = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      ws.on('open', () => {
        const parameters: Record<string, unknown> = {
          text_type: 'PlainText',
          voice: config.voice || 'longxiaochun_v2',
          format,
          sample_rate: sampleRate,
          volume,
          rate,
          pitch
        };

        ws.send(
          JSON.stringify({
            header: {
              action: 'run-task',
              task_id: taskId,
              streaming: 'duplex'
            },
            payload: {
              task_group: 'audio',
              task: 'tts',
              function: 'SpeechSynthesizer',
              model: config.model || 'cosyvoice-v2',
              parameters,
              input: {}
            }
          })
        );
      });

      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          if (buf.length > 0) chunks.push(buf);
          return;
        }

        try {
          const raw = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
          const msg = JSON.parse(raw) as DashScopeWsEvent;
          const ev = msg.header?.event;

          if (ev === 'task-started' && !taskSent) {
            taskSent = true;
            ws.send(
              JSON.stringify({
                header: {
                  action: 'continue-task',
                  task_id: taskId,
                  streaming: 'duplex'
                },
                payload: {
                  input: { text }
                }
              })
            );
            ws.send(
              JSON.stringify({
                header: {
                  action: 'finish-task',
                  task_id: taskId,
                  streaming: 'duplex'
                },
                payload: {
                  input: {}
                }
              })
            );
          } else if (ev === 'task-finished') {
            finishOk();
          } else if (ev === 'task-failed') {
            const code = msg.header?.error_code || 'TASK_FAILED';
            const detail = msg.header?.error_message || 'Qwen WebSocket TTS task failed.';
            finishError(new Error(`Qwen TTS (${code}): ${detail}`));
          }
        } catch {
          // Ignore non-JSON text frames
        }
      });

      ws.on('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk.toString();
        });
        res.on('end', () => {
          finishError(
            formatQwenAuthError(
              'WebSocket',
              res.statusCode ?? 0,
              body || res.statusMessage || 'Handshake rejected',
              wsUrl,
              apiKey
            )
          );
        });
      });

      ws.on('error', (err) => {
        finishError(new Error(`Qwen WebSocket TTS error: ${err.message}`));
      });

      ws.on('close', (code, reason) => {
        if (!settled) {
          if (chunks.length > 0 && code === 1000) {
            finishOk();
          } else {
            const reasonText = reason.toString('utf8');
            finishError(
              new Error(`Qwen WebSocket TTS closed unexpectedly (code ${code}${reasonText ? `: ${reasonText}` : ''}).`)
            );
          }
        }
      });
    });
  }

  private async synthesizeHttp(
    text: string,
    baseUrlInput: string,
    apiKey: string,
    config: TtsConfig
  ): Promise<TtsResult> {
    const startedAt = Date.now();
    const cleanedBase = baseUrlInput.replace(/\/+$/, '');
    const url = cleanedBase.includes('/api/v1/services/')
      ? cleanedBase
      : `${cleanedBase}/api/v1/services/aigc/multimodal-generation/generation`;

    const normalizedLanguage =
      config.languageType && QWEN_HTTP_LANGUAGE_TYPES.has(config.languageType)
        ? config.languageType
        : 'Auto';

    const input: Record<string, string> = {
      text,
      voice: config.voice || 'Cherry',
      language_type: normalizedLanguage
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: config.model || 'qwen3-tts-flash',
        input
      })
    });

    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw formatQwenAuthError('HTTP', res.status, errBody || res.statusText, url, apiKey);
    }

    if (contentType.startsWith('audio/')) {
      const arr = await res.arrayBuffer();
      return {
        audioBuffer: Buffer.from(arr),
        contentType,
        latencyMs: Date.now() - startedAt
      };
    }

    const payload = (await res.json()) as DashScopeHttpResponse;
    if (payload.code && !payload.output) {
      throw new Error(`Qwen TTS error (${payload.code}): ${payload.message ?? 'Unknown API error'}`);
    }

    const inlineData = payload.output?.audio?.data;
    if (inlineData) {
      return {
        audioBuffer: Buffer.from(inlineData, 'base64'),
        contentType: 'audio/wav',
        latencyMs: Date.now() - startedAt
      };
    }

    const audioUrl = payload.output?.audio?.url || payload.output?.audio_url;
    if (!audioUrl) {
      throw new Error('Qwen TTS response did not include an audio URL or inline audio data.');
    }

    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) {
      throw new Error(`Failed to download Qwen TTS audio (HTTP ${audioRes.status}).`);
    }
    const audioArr = await audioRes.arrayBuffer();
    const audioType = audioRes.headers.get('content-type') || 'audio/wav';

    return {
      audioBuffer: Buffer.from(audioArr),
      contentType: audioType,
      latencyMs: Date.now() - startedAt
    };
  }
}
