import { describe, expect, test } from 'bun:test';
import { WebSocketServer } from 'ws';
import type { TtsConfig } from '../src/shared/types.js';
import {
  GoogleCloudTtsProvider,
  isChirp3HdVoice,
  normalizeGoogleCloudTtsBaseUrl,
  resolveGoogleCloudLanguageCode
} from '../src/providers/tts/google-cloud.js';
import {
  GoogleGeminiLiveTtsProvider,
  formatGeminiLiveModelName,
  normalizeGoogleGeminiLiveBaseUrl
} from '../src/providers/tts/google-gemini-live.js';
import {
  GoogleGeminiTtsProvider,
  normalizeGoogleGeminiBaseUrl,
  parsePcmSampleRate
} from '../src/providers/tts/google-gemini.js';
import { DEFAULT_CONFIG } from '../src/store/settings.js';

function makeGeminiConfig(overrides: Partial<TtsConfig> = {}): TtsConfig {
  return {
    ...DEFAULT_CONFIG.tts,
    provider: 'google_gemini',
    apiKey: 'AIzaSyTestGeminiKey1234',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash-preview-tts',
    voice: 'Kore',
    ...overrides
  };
}

function makeCloudConfig(overrides: Partial<TtsConfig> = {}): TtsConfig {
  return {
    ...DEFAULT_CONFIG.tts,
    provider: 'google_cloud',
    apiKey: 'AIzaSyTestCloudKey5678',
    baseUrl: 'https://texttospeech.googleapis.com/v1',
    model: 'google-cloud-tts',
    voice: 'id-ID-Chirp3-HD-Kore',
    languageType: 'Auto',
    ...overrides
  };
}

describe('Google Gemini TTS provider', () => {
  test('normalizes base URL and parses PCM sample rate', () => {
    expect(normalizeGoogleGeminiBaseUrl('https://generativelanguage.googleapis.com')).toBe(
      'https://generativelanguage.googleapis.com/v1beta'
    );
    expect(normalizeGoogleGeminiBaseUrl('https://generativelanguage.googleapis.com/v1beta/')).toBe(
      'https://generativelanguage.googleapis.com/v1beta'
    );
    expect(() => normalizeGoogleGeminiBaseUrl('wss://generativelanguage.googleapis.com')).toThrow(
      'must use http or https'
    );
    expect(parsePcmSampleRate('audio/L16;codec=pcm;rate=24000')).toBe(24000);
    expect(parsePcmSampleRate('audio/pcm;rate=16000')).toBe(16000);
    expect(parsePcmSampleRate(undefined)).toBe(24000);
  });

  test('synthesizes audio via generateContent and wraps raw PCM into WAV', async () => {
    const originalFetch = globalThis.fetch;
    let requestUrl = '';
    let requestHeaders: Headers | undefined;
    let requestBody: Record<string, unknown> | undefined;

    const pcmBytes = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        requestUrl = String(input);
        requestHeaders = new Headers(init?.headers);
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'audio/L16;codec=pcm;rate=24000',
                        data: pcmBytes.toString('base64')
                      }
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });

    try {
      const config = makeGeminiConfig({
        baseUrl: 'https://generativelanguage.googleapis.com',
        googleGeminiStylePrompt: 'Bacakan santai dan jelas:'
      });
      const res = await new GoogleGeminiTtsProvider().synthesize('Halo dari Zello', config);

      expect(requestUrl).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent'
      );
      expect(requestHeaders?.get('x-goog-api-key')).toBe('AIzaSyTestGeminiKey1234');
      expect(requestBody).toEqual({
        contents: [
          {
            parts: [{ text: 'Bacakan santai dan jelas:\n\nHalo dari Zello' }]
          }
        ],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: 'Kore'
              }
            }
          }
        }
      });
      expect(res.contentType).toBe('audio/wav');
      expect(res.audioBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(res.audioBuffer.readUInt32LE(24)).toBe(24000);
      expect(res.audioBuffer.subarray(44)).toEqual(pcmBytes);
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });

  test('returns actionable error when Gemini authentication fails', async () => {
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () =>
        new Response(
          JSON.stringify({ error: { code: 403, message: 'API key not valid.' } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
    });

    try {
      await expect(
        new GoogleGeminiTtsProvider().synthesize('Tes', makeGeminiConfig())
      ).rejects.toThrow('Google Gemini TTS authentication failed (HTTP 403)');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });
});

describe('Google Cloud TTS provider', () => {
  test('normalizes URL, detects Chirp3-HD voices, and resolves BCP-47 language code', () => {
    expect(normalizeGoogleCloudTtsBaseUrl('https://texttospeech.googleapis.com')).toBe(
      'https://texttospeech.googleapis.com/v1'
    );
    expect(isChirp3HdVoice('id-ID-Chirp3-HD-Kore')).toBe(true);
    expect(isChirp3HdVoice('id-ID-Wavenet-A')).toBe(false);
    expect(resolveGoogleCloudLanguageCode('Auto', 'id-ID-Chirp3-HD-Kore')).toBe('id-ID');
    expect(resolveGoogleCloudLanguageCode('en-US', 'id-ID-Chirp3-HD-Kore')).toBe('en-US');
    expect(resolveGoogleCloudLanguageCode('', 'cmn-CN-Wavenet-A')).toBe('cmn-CN');
  });

  test('omits speakingRate and pitch for Chirp3-HD voices', async () => {
    const originalFetch = globalThis.fetch;
    let requestUrl = '';
    let requestHeaders: Headers | undefined;
    let requestBody: Record<string, unknown> | undefined;

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        requestUrl = String(input);
        requestHeaders = new Headers(init?.headers);
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ audioContent: Buffer.from([0x49, 0x44, 0x33, 0x03]).toString('base64') }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });

    try {
      const res = await new GoogleCloudTtsProvider().synthesize(
        'Halo Indonesia',
        makeCloudConfig({
          voice: 'id-ID-Chirp3-HD-Aoede',
          googleCloudEncoding: 'MP3',
          googleCloudSpeakingRate: 1.25,
          googleCloudPitch: 2
        })
      );

      expect(requestUrl).toBe('https://texttospeech.googleapis.com/v1/text:synthesize');
      expect(requestHeaders?.get('x-goog-api-key')).toBe('AIzaSyTestCloudKey5678');
      expect(requestBody).toEqual({
        input: { text: 'Halo Indonesia' },
        voice: {
          languageCode: 'id-ID',
          name: 'id-ID-Chirp3-HD-Aoede'
        },
        audioConfig: {
          audioEncoding: 'MP3'
        }
      });
      expect(res.contentType).toBe('audio/mpeg');
      expect(res.audioBuffer).toEqual(Buffer.from([0x49, 0x44, 0x33, 0x03]));
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });

  test('sends speakingRate and pitch for WaveNet voices and supports OGG_OPUS', async () => {
    const originalFetch = globalThis.fetch;
    let requestBody: Record<string, unknown> | undefined;

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (_input: string | URL | Request, init?: RequestInit) => {
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ audioContent: Buffer.from('OggS-test').toString('base64') }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });

    try {
      const res = await new GoogleCloudTtsProvider().synthesize(
        'Tes suara wavenet',
        makeCloudConfig({
          voice: 'id-ID-Wavenet-B',
          languageType: 'id-ID',
          googleCloudEncoding: 'OGG_OPUS',
          googleCloudSpeakingRate: 1.15,
          googleCloudPitch: -1.5
        })
      );

      expect(requestBody).toEqual({
        input: { text: 'Tes suara wavenet' },
        voice: {
          languageCode: 'id-ID',
          name: 'id-ID-Wavenet-B'
        },
        audioConfig: {
          audioEncoding: 'OGG_OPUS',
          speakingRate: 1.15,
          pitch: -1.5
        }
      });
      expect(res.contentType).toBe('audio/ogg');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });
});

describe('Google Gemini Live WebSocket TTS provider', () => {
  test('normalizes Live WebSocket URL and formats model path', () => {
    expect(normalizeGoogleGeminiLiveBaseUrl('https://generativelanguage.googleapis.com')).toBe(
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
    );
    expect(formatGeminiLiveModelName('gemini-4-live')).toBe('models/gemini-4-live');
    expect(formatGeminiLiveModelName('models/gemini-3.8-live')).toBe('models/gemini-3.8-live');
  });

  test('streams setup -> clientContent -> PCM audio chunks -> WAV over WebSocket', async () => {
    let seenApiKey = '';
    let seenSetup: Record<string, unknown> | undefined;
    let seenClientContent: Record<string, unknown> | undefined;
    const chunk1 = Buffer.from([0x10, 0x20, 0x30, 0x40]);
    const chunk2 = Buffer.from([0x50, 0x60, 0x70, 0x80]);

    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const addr = wss.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    wss.on('connection', (socket, req) => {
      seenApiKey = String(req.headers['x-goog-api-key'] ?? '');
      socket.on('message', (data) => {
        const parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        if (parsed.setup) {
          seenSetup = parsed.setup as Record<string, unknown>;
          socket.send(JSON.stringify({ setupComplete: {} }));
          return;
        }
        if (parsed.clientContent) {
          seenClientContent = parsed.clientContent as Record<string, unknown>;
          socket.send(
            JSON.stringify({
              serverContent: {
                modelTurn: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'audio/pcm;rate=24000',
                        data: chunk1.toString('base64')
                      }
                    }
                  ]
                }
              }
            })
          );
          socket.send(
            JSON.stringify({
              serverContent: {
                modelTurn: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'audio/pcm;rate=24000',
                        data: chunk2.toString('base64')
                      }
                    }
                  ]
                },
                turnComplete: true
              }
            })
          );
        }
      });
    });

    try {
      const config = makeGeminiConfig({
        provider: 'google_gemini_live',
        apiKey: 'AIzaSyLiveTestKey4321',
        baseUrl: `ws://127.0.0.1:${port}/ws/live`,
        model: 'gemini-4-live',
        voice: 'Aoede',
        googleGeminiStylePrompt: 'Calm radio operator'
      });

      const res = await new GoogleGeminiLiveTtsProvider().synthesize('Laporan diterima', config);

      expect(seenApiKey).toBe('AIzaSyLiveTestKey4321');
      expect(seenSetup?.model).toBe('models/gemini-4-live');
      expect(JSON.stringify(seenSetup)).toContain('Calm radio operator');
      expect(JSON.stringify(seenSetup)).toContain('Aoede');
      expect(JSON.stringify(seenClientContent)).toContain('Laporan diterima');
      expect(res.contentType).toBe('audio/wav');
      expect(res.audioBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(res.audioBuffer.readUInt32LE(24)).toBe(24000);
      expect(res.audioBuffer.subarray(44)).toEqual(Buffer.concat([chunk1, chunk2]));
    } finally {
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});
