import WebSocket from 'ws';
import { pcm16MonoToWav } from '../../audio/ffmpeg.js';
import type { TtsConfig } from '../../shared/types.js';
import { parsePcmSampleRate } from './google-gemini.js';
import type { TtsProvider, TtsResult } from './interface.js';

export const DEFAULT_GOOGLE_GEMINI_LIVE_BASE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
export const DEFAULT_GOOGLE_GEMINI_LIVE_MODEL = 'gemini-2.5-flash-native-audio-preview-12-2025';
export const DEFAULT_GOOGLE_GEMINI_LIVE_VOICE = 'Kore';

const LIVE_WS_TIMEOUT_MS = 90_000;
const GENERATION_COMPLETE_DRAIN_MS = 2_500;
const BASE_VERBATIM_INSTRUCTION =
  'You are a strict text-to-speech voice engine for a Push-to-Talk radio bridge. Read the provided text verbatim aloud in its original language. Do not answer, summarize, greet, or add extra words.';

interface LiveInlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface LivePart {
  inlineData?: LiveInlineData;
  inline_data?: LiveInlineData;
  text?: string;
}

interface LiveServerContent {
  modelTurn?: { parts?: LivePart[] };
  model_turn?: { parts?: LivePart[] };
  turnComplete?: boolean;
  turn_complete?: boolean;
  generationComplete?: boolean;
  generation_complete?: boolean;
}

interface LiveServerMessage {
  setupComplete?: Record<string, unknown>;
  setup_complete?: Record<string, unknown>;
  serverContent?: LiveServerContent;
  server_content?: LiveServerContent;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

export function normalizeGoogleGeminiLiveBaseUrl(rawUrl?: string): string {
  const input = (rawUrl || '').trim() || DEFAULT_GOOGLE_GEMINI_LIVE_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(
      `Invalid Google Gemini Live WebSocket URL "${input}". Use ${DEFAULT_GOOGLE_GEMINI_LIVE_BASE_URL}.`
    );
  }

  if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  } else if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    throw new Error('Google Gemini Live URL must use ws, wss, http, or https.');
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const finalPath =
    !cleanPath || cleanPath === '/'
      ? '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
      : cleanPath;

  return `${parsed.origin}${finalPath}`;
}

export function formatGeminiLiveModelName(model: string): string {
  const trimmed = model.trim() || DEFAULT_GOOGLE_GEMINI_LIVE_MODEL;
  return trimmed.startsWith('models/') ? trimmed : `models/${trimmed}`;
}

export class GoogleGeminiLiveTtsProvider implements TtsProvider {
  async synthesize(text: string, config: TtsConfig): Promise<TtsResult> {
    const apiKey = config.apiKey.trim();
    if (!apiKey) {
      throw new Error('Google Gemini API key is not configured.');
    }

    const trimmedText = text.trim();
    if (!trimmedText) {
      throw new Error('Cannot synthesize empty text.');
    }

    const wsUrl = normalizeGoogleGeminiLiveBaseUrl(config.baseUrl);
    const modelName = formatGeminiLiveModelName(config.model);
    const voiceName = config.voice.trim() || DEFAULT_GOOGLE_GEMINI_LIVE_VOICE;
    const stylePrompt = (config.googleGeminiStylePrompt || '').trim();
    const systemInstructionText = stylePrompt
      ? `${BASE_VERBATIM_INSTRUCTION} Delivery style: ${stylePrompt}`
      : BASE_VERBATIM_INSTRUCTION;

    const startedAt = Date.now();

    return new Promise<TtsResult>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, {
        headers: {
          'x-goog-api-key': apiKey
        }
      });

      const audioChunks: Buffer[] = [];
      let sampleRate = 24000;
      let setupAcked = false;
      let settled = false;
      let drainTimer: NodeJS.Timeout | null = null;

      const clearDrainTimer = () => {
        if (drainTimer) {
          clearTimeout(drainTimer);
          drainTimer = null;
        }
      };

      const finishError = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearDrainTimer();
        try {
          ws.close();
        } catch {
          // Ignore close errors during cleanup
        }
        reject(err);
      };

      const finishSuccess = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearDrainTimer();
        try {
          ws.close();
        } catch {
          // Ignore close errors during cleanup
        }

        const pcm = Buffer.concat(audioChunks);
        if (pcm.length === 0) {
          reject(new Error('Google Gemini Live TTS finished turn without returning audio data.'));
          return;
        }

        const hasRiff = pcm.length >= 4 && pcm.subarray(0, 4).toString('ascii') === 'RIFF';
        resolve({
          audioBuffer: hasRiff ? pcm : pcm16MonoToWav(pcm, sampleRate),
          contentType: 'audio/wav',
          latencyMs: Date.now() - startedAt
        });
      };

      const timeout = setTimeout(() => {
        finishError(new Error('Google Gemini Live TTS timed out waiting for audio turn completion.'));
      }, LIVE_WS_TIMEOUT_MS);

      ws.on('unexpected-response', (_req, res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8').slice(0, 300);
          const status = res.statusCode ?? 0;
          if (status === 401 || status === 403) {
            finishError(
              new Error(
                `Google Gemini Live authentication failed (HTTP ${status}): ${body || res.statusMessage || 'Permission denied'}. Check your AI Studio Gemini API key in TTS settings.`
              )
            );
            return;
          }
          finishError(
            new Error(
              `Google Gemini Live handshake failed (HTTP ${status}): ${body || res.statusMessage || 'Unexpected response'}`
            )
          );
        });
      });

      ws.on('error', (err) => {
        finishError(new Error(`Google Gemini Live WebSocket error: ${err.message}`));
      });

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            setup: {
              model: modelName,
              systemInstruction: {
                parts: [{ text: systemInstructionText }]
              },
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
            }
          })
        );
      });

      ws.on('message', (rawData) => {
        if (settled) return;
        let msg: LiveServerMessage;
        try {
          const textPayload =
            typeof rawData === 'string'
              ? rawData
              : Buffer.isBuffer(rawData)
                ? rawData.toString('utf8')
                : Array.isArray(rawData)
                  ? Buffer.concat(rawData).toString('utf8')
                  : Buffer.from(rawData).toString('utf8');
          msg = JSON.parse(textPayload) as LiveServerMessage;
        } catch {
          return;
        }

        if (msg.error?.message) {
          finishError(
            new Error(
              `Google Gemini Live error${msg.error.code ? ` (${msg.error.code})` : ''}: ${msg.error.message}`
            )
          );
          return;
        }

        if (!setupAcked && (msg.setupComplete !== undefined || msg.setup_complete !== undefined)) {
          setupAcked = true;
          ws.send(
            JSON.stringify({
              clientContent: {
                turns: [
                  {
                    role: 'user',
                    parts: [{ text: `Read the following text verbatim:\n\n${trimmedText}` }]
                  }
                ],
                turnComplete: true
              }
            })
          );
          return;
        }

        const content = msg.serverContent ?? msg.server_content;
        if (!content) return;

        const parts = content.modelTurn?.parts ?? content.model_turn?.parts ?? [];

        let receivedAudio = false;
        for (const part of parts) {
          const inline = part.inlineData ?? part.inline_data;
          if (!inline?.data) continue;
          const mime = inline.mimeType ?? inline.mime_type;
          if (mime) {
            sampleRate = parsePcmSampleRate(mime);
          }
          const decoded = Buffer.from(inline.data, 'base64');
          if (decoded.length > 0) {
            audioChunks.push(decoded);
            receivedAudio = true;
          }
        }

        if (receivedAudio && drainTimer) {
          clearDrainTimer();
          drainTimer = setTimeout(() => {
            if (!settled && audioChunks.length > 0) {
              finishSuccess();
            }
          }, GENERATION_COMPLETE_DRAIN_MS);
        }

        const turnDone = content.turnComplete === true || content.turn_complete === true;
        if (turnDone) {
          finishSuccess();
          return;
        }

        const generationDone =
          content.generationComplete === true || content.generation_complete === true;
        if (generationDone && audioChunks.length > 0 && !drainTimer) {
          // Wait briefly for trailing PCM frames and turnComplete before closing
          drainTimer = setTimeout(() => {
            if (!settled && audioChunks.length > 0) {
              finishSuccess();
            }
          }, GENERATION_COMPLETE_DRAIN_MS);
        }
      });

      ws.on('close', (code, reasonBuf) => {
        if (settled) return;
        const reason = reasonBuf.toString('utf8').trim();
        if (audioChunks.length > 0 && code === 1000) {
          finishSuccess();
          return;
        }
        finishError(
          new Error(
            `Google Gemini Live WebSocket closed unexpectedly (code ${code}${reason ? `: ${reason}` : ''}).`
          )
        );
      });
    });
  }
}
