import { describe, expect, test } from 'bun:test';
import { WebSocketServer } from 'ws';
import type { AddressInfo } from 'node:net';
import { QwenTtsProvider, normalizeQwenApiKey } from '../src/providers/tts/qwen.js';
import type { TtsConfig } from '../src/shared/types.js';
import { DEFAULT_CONFIG } from '../src/store/settings.js';

function makeQwenConfig(overrides: Partial<TtsConfig> = {}): TtsConfig {
  return {
    ...DEFAULT_CONFIG.tts,
    provider: 'qwen',
    apiKey: 'sk-test-qwen-key',
    ...overrides
  };
}

describe('Qwen Cloud / DashScope TTS provider', () => {
  test('normalizes unsupported HTTP language_type (such as Indonesian) to Auto', async () => {
    const originalFetch = globalThis.fetch;
    let requestUrl = '';
    let requestBody: Record<string, unknown> | undefined;

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        requestUrl = String(input);
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/wav' }
        });
      }
    });

    try {
      const provider = new QwenTtsProvider();
      const res = await provider.synthesize(
        'Halo dari Muse-Zello',
        makeQwenConfig({
          baseUrl: 'https://dashscope-intl.aliyuncs.com',
          model: 'qwen3-tts-flash',
          voice: 'Cherry',
          languageType: 'Indonesian'
        })
      );

      expect(requestUrl).toBe(
        'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
      );
      expect(requestBody).toEqual({
        model: 'qwen3-tts-flash',
        input: {
          text: 'Halo dari Muse-Zello',
          voice: 'Cherry',
          language_type: 'Auto'
        }
      });
      expect(res.contentType).toBe('audio/wav');
      expect(res.audioBuffer).toEqual(Buffer.from([1, 2, 3, 4]));
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });

  test('preserves official DashScope HTTP language_type values', async () => {
    const originalFetch = globalThis.fetch;
    let requestBody: Record<string, unknown> | undefined;

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (_input: string | URL | Request, init?: RequestInit) => {
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(new Uint8Array([5, 6]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' }
        });
      }
    });

    try {
      await new QwenTtsProvider().synthesize(
        'Hello world',
        makeQwenConfig({
          baseUrl: 'https://dashscope-intl.aliyuncs.com',
          languageType: 'English'
        })
      );
      expect(requestBody).toEqual({
        model: 'qwen3-tts-flash',
        input: {
          text: 'Hello world',
          voice: 'Cherry',
          language_type: 'English'
        }
      });
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });

  test('sends configured WebSocket run-task audio parameters and wraps PCM into WAV', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    const receivedFrames: Array<Record<string, unknown>> = [];

    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          header?: { action?: string; task_id?: string };
          payload?: Record<string, unknown>;
        };
        receivedFrames.push(msg as Record<string, unknown>);
        const action = msg.header?.action;
        const taskId = msg.header?.task_id;
        if (action === 'run-task') {
          ws.send(JSON.stringify({ header: { event: 'task-started', task_id: taskId } }));
        } else if (action === 'finish-task') {
          ws.send(Buffer.from([0x10, 0x00, 0x20, 0x00]));
          ws.send(JSON.stringify({ header: { event: 'task-finished', task_id: taskId } }));
        }
      });
    });

    const address = wss.address() as AddressInfo;
    try {
      const res = await new QwenTtsProvider().synthesize(
        'Tes WebSocket Qwen',
        makeQwenConfig({
          baseUrl: `ws://127.0.0.1:${address.port}/api-ws/v1/inference`,
          model: 'cosyvoice-v2',
          voice: 'longxiaochun_v2',
          qwenFormat: 'pcm',
          qwenSampleRate: 16000,
          qwenVolume: 75,
          qwenRate: 1.15,
          qwenPitch: 0.95
        })
      );

      expect(receivedFrames.length).toBe(3);
      const runTask = receivedFrames[0] as {
        payload: { model: string; parameters: Record<string, unknown> };
      };
      expect(runTask.payload.model).toBe('cosyvoice-v2');
      expect(runTask.payload.parameters).toEqual({
        text_type: 'PlainText',
        voice: 'longxiaochun_v2',
        format: 'pcm',
        sample_rate: 16000,
        volume: 75,
        rate: 1.15,
        pitch: 0.95
      });

      expect(res.contentType).toBe('audio/wav');
      expect(res.audioBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(res.audioBuffer.length).toBe(48);
    } finally {
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });

  test('normalizes pasted Bearer prefix and quotes on Qwen API keys', () => {
    expect(normalizeQwenApiKey('  "Bearer sk-abc123"  ')).toBe('sk-abc123');
    expect(normalizeQwenApiKey("  'sk-xyz999'\n")).toBe('sk-xyz999');
  });

  test('explains Qwen 401 InvalidApiKey with request ID and sk_ hint', async () => {
    const originalFetch = globalThis.fetch;
    const body = JSON.stringify({
      request_id: '96fdf2ca-59fe-9d11-89fa-c086c0eb725e',
      code: 'InvalidApiKey',
      message: 'Invalid API-key provided.'
    });

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () =>
        new Response(body, {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
    });

    try {
      await expect(
        new QwenTtsProvider().synthesize(
          'Tes',
          makeQwenConfig({
            apiKey: 'sk_wrong_elevenlabs_key',
            baseUrl: 'https://dashscope-intl.aliyuncs.com'
          })
        )
      ).rejects.toThrow('starts with sk_ (ElevenLabs format)');

      await expect(
        new QwenTtsProvider().synthesize(
          'Tes',
          makeQwenConfig({
            apiKey: 'sk-wrong-region-key',
            baseUrl: 'https://dashscope-intl.aliyuncs.com'
          })
        )
      ).rejects.toThrow('Request ID: 96fdf2ca-59fe-9d11-89fa-c086c0eb725e');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });
});
