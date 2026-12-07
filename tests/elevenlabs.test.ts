import { describe, expect, test } from 'bun:test';
import type { SttConfig, TtsConfig } from '../src/shared/types.js';
import { createElevenLabsClient } from '../src/providers/elevenlabs-client.js';
import { getElevenLabsApiBaseUrl } from '../src/providers/elevenlabs-url.js';
import { ElevenLabsSttProvider } from '../src/providers/stt/elevenlabs.js';
import { ElevenLabsTtsProvider } from '../src/providers/tts/elevenlabs.js';
import { DEFAULT_CONFIG } from '../src/store/settings.js';

function makeElevenLabsTtsConfig(overrides: Partial<TtsConfig> = {}): TtsConfig {
  return {
    ...DEFAULT_CONFIG.tts,
    provider: 'elevenlabs',
    apiKey: 'test-elevenlabs-key',
    baseUrl: 'https://api.elevenlabs.io/v1',
    model: 'eleven_multilingual_v2',
    voice: 'test-voice-id',
    languageType: 'Indonesian',
    ...overrides
  };
}

describe('ElevenLabs API providers', () => {
  test('creates an SDK client from the server environment key', () => {
    const originalApiKey = process.env.ELEVENLABS_API_KEY;
    process.env.ELEVENLABS_API_KEY = 'test-sdk-key';

    try {
      expect(createElevenLabsClient()).toBeDefined();
    } finally {
      if (originalApiKey === undefined) {
        delete process.env.ELEVENLABS_API_KEY;
      } else {
        process.env.ELEVENLABS_API_KEY = originalApiKey;
      }
    }
  });

  test('requires an environment key before creating the SDK client', () => {
    const originalApiKey = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;

    try {
      expect(() => createElevenLabsClient()).toThrow('Set ELEVENLABS_API_KEY in the server environment.');
    } finally {
      if (originalApiKey !== undefined) process.env.ELEVENLABS_API_KEY = originalApiKey;
    }
  });

  test('sends multipart Scribe transcription requests with the configured language', async () => {
    const originalFetch = globalThis.fetch;
    let requestUrl = '';
    let requestHeaders: Headers | undefined;
    let requestForm: FormData | undefined;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        requestUrl = String(input);
        requestHeaders = new Headers(init?.headers);
        requestForm = init?.body as FormData;
        return new Response(JSON.stringify({ text: '  transcribed audio  ' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    try {
      const config: SttConfig = {
        provider: 'elevenlabs',
        apiKey: 'test-elevenlabs-key',
        baseUrl: 'https://api.elevenlabs.io',
        model: 'scribe_v1',
        language: 'id',
        prompt: ''
      };
      const result = await new ElevenLabsSttProvider().transcribe(
        Buffer.from('audio'),
        'sample.wav',
        'audio/wav',
        config
      );

      expect(requestUrl).toBe('https://api.elevenlabs.io/v1/speech-to-text');
      expect(requestHeaders?.get('xi-api-key')).toBe('test-elevenlabs-key');
      expect(requestForm?.get('model_id')).toBe('scribe_v1');
      expect(requestForm?.get('language_code')).toBe('id');
      expect((requestForm?.get('file') as File).name).toBe('sample.wav');
      expect(result.text).toBe('transcribed audio');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });

  test('requests ElevenLabs speech audio using the selected voice and model', async () => {
    const originalFetch = globalThis.fetch;
    const originalApiKey = process.env.ELEVENLABS_API_KEY;
    let requestUrl = '';
    let requestHeaders: Headers | undefined;
    let requestBody: Record<string, string> | undefined;
    delete process.env.ELEVENLABS_API_KEY;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        requestUrl = String(input);
        requestHeaders = new Headers(init?.headers);
        requestBody = JSON.parse(String(init?.body)) as Record<string, string>;
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' }
        });
      }
    });

    try {
      const config = makeElevenLabsTtsConfig({
        baseUrl: 'https://api.elevenlabs.io',
        model: 'eleven_turbo_v2_5',
        voice: 'voice/id',
        languageType: 'Indonesian'
      });
      const result = await new ElevenLabsTtsProvider().synthesize('Halo dunia', config);

      expect(requestUrl).toBe(
        'https://api.elevenlabs.io/v1/text-to-speech/voice%2Fid?output_format=mp3_44100_128'
      );
      expect(requestHeaders?.get('xi-api-key')).toBe('test-elevenlabs-key');
      expect(requestBody).toEqual({
        text: 'Halo dunia',
        model_id: 'eleven_turbo_v2_5',
        language_code: 'id'
      });
      expect(result.contentType).toBe('audio/mpeg');
      expect(result.audioBuffer).toEqual(Buffer.from([1, 2, 3]));
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
      if (originalApiKey === undefined) {
        delete process.env.ELEVENLABS_API_KEY;
      } else {
        process.env.ELEVENLABS_API_KEY = originalApiKey;
      }
    }
  });

  test('uses the server environment key instead of a stale saved TTS key', async () => {
    const originalFetch = globalThis.fetch;
    const originalApiKey = process.env.ELEVENLABS_API_KEY;
    let requestHeaders: Headers | undefined;
    process.env.ELEVENLABS_API_KEY = 'test-environment-key';
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (_input: string | URL | Request, init?: RequestInit) => {
        requestHeaders = new Headers(init?.headers);
        return new Response(new Uint8Array([1]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' }
        });
      }
    });

    try {
      const config = makeElevenLabsTtsConfig({
        apiKey: 'stale-saved-key',
        baseUrl: 'https://api.elevenlabs.io'
      });

      await new ElevenLabsTtsProvider().synthesize('Halo dunia', config);
      expect(requestHeaders?.get('xi-api-key')).toBe('test-environment-key');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
      if (originalApiKey === undefined) {
        delete process.env.ELEVENLABS_API_KEY;
      } else {
        process.env.ELEVENLABS_API_KEY = originalApiKey;
      }
    }
  });

  test('rejects the ElevenLabs website domain instead of sending API requests to it', () => {
    expect(() => getElevenLabsApiBaseUrl('https://elevenlabs.io/v1')).toThrow(
      'ElevenLabs API Base URL points to the website'
    );
  });

  test('explains HTML 404 responses as an API base URL configuration error', async () => {
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () =>
        new Response('<html>not found</html>', {
          status: 404,
          headers: { 'Content-Type': 'text/html' }
        })
    });

    try {
      const config = makeElevenLabsTtsConfig();

      await expect(new ElevenLabsTtsProvider().synthesize('Halo dunia', config)).rejects.toThrow(
        'Use https://api.elevenlabs.io/v1'
      );
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });

  test('explains invalid ElevenLabs TTS keys and preserves the provider request ID', async () => {
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () =>
        new Response(
          JSON.stringify({
            detail: {
              type: 'authentication_error',
              code: 'unauthorized',
              status: 'invalid_api_key',
              request_id: 'test-request-id'
            }
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
    });

    try {
      const config = makeElevenLabsTtsConfig({
        apiKey: 'invalid-test-key'
      });

      await expect(new ElevenLabsTtsProvider().synthesize('Halo dunia', config)).rejects.toThrow(
        'Replace it with an active ElevenLabs API key in TTS settings'
      );
      await expect(new ElevenLabsTtsProvider().synthesize('Halo dunia', config)).rejects.toThrow(
        'Request ID: test-request-id'
      );
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });

  test('sends configured output_format and full voice_settings for standard models', async () => {
    const originalFetch = globalThis.fetch;
    const originalApiKey = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    let requestUrl = '';
    let requestBody: Record<string, unknown> | undefined;
    let acceptHeader = '';

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        requestUrl = String(input);
        acceptHeader = new Headers(init?.headers).get('accept') ?? '';
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(new Uint8Array([9, 8, 7]), {
          status: 200,
          headers: { 'Content-Type': 'audio/ogg' }
        });
      }
    });

    try {
      const config = makeElevenLabsTtsConfig({
        model: 'eleven_flash_v2_5',
        languageType: 'Auto',
        elevenLabsOutputFormat: 'opus_48000_64',
        elevenLabsUseVoiceSettings: true,
        elevenLabsStability: 0.4,
        elevenLabsSimilarityBoost: 0.85,
        elevenLabsStyle: 0.2,
        elevenLabsSpeed: 1.1,
        elevenLabsSpeakerBoost: false
      });

      const res = await new ElevenLabsTtsProvider().synthesize('Tes suara cepat', config);
      expect(requestUrl).toBe(
        'https://api.elevenlabs.io/v1/text-to-speech/test-voice-id?output_format=opus_48000_64'
      );
      expect(acceptHeader).toBe('audio/ogg');
      expect(requestBody).toEqual({
        text: 'Tes suara cepat',
        model_id: 'eleven_flash_v2_5',
        voice_settings: {
          stability: 0.4,
          similarity_boost: 0.85,
          style: 0.2,
          speed: 1.1,
          use_speaker_boost: false
        }
      });
      expect(res.contentType).toBe('audio/ogg');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
      if (originalApiKey !== undefined) process.env.ELEVENLABS_API_KEY = originalApiKey;
    }
  });

  test('quantizes eleven_v3 stability, omits unsupported v3 settings, and wraps pcm_16000 into WAV', async () => {
    const originalFetch = globalThis.fetch;
    const originalApiKey = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    let requestBody: Record<string, unknown> | undefined;

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (_input: string | URL | Request, init?: RequestInit) => {
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(new Uint8Array([0, 0, 1, 0]), {
          status: 200,
          headers: { 'Content-Type': 'audio/pcm' }
        });
      }
    });

    try {
      const config = makeElevenLabsTtsConfig({
        model: 'eleven_v3',
        languageType: 'id',
        elevenLabsOutputFormat: 'pcm_16000',
        elevenLabsUseVoiceSettings: true,
        elevenLabsStability: 0.62,
        elevenLabsSpeed: 1.15
      });

      const res = await new ElevenLabsTtsProvider().synthesize('[excited] Halo!', config);
      expect(requestBody).toEqual({
        text: '[excited] Halo!',
        model_id: 'eleven_v3',
        language_code: 'id',
        voice_settings: {
          stability: 0.5
        }
      });
      expect(res.contentType).toBe('audio/wav');
      expect(res.audioBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(res.audioBuffer.length).toBe(48);
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
      if (originalApiKey !== undefined) process.env.ELEVENLABS_API_KEY = originalApiKey;
    }
  });
});
