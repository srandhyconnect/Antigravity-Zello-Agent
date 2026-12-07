import crypto from 'node:crypto';
import WebSocket from 'ws';
import { pcm16MonoToWav } from '../../audio/ffmpeg.js';
import { parsePcmSampleRate } from '../../providers/tts/google-gemini.js';
import {
  DEFAULT_GOOGLE_GEMINI_LIVE_BASE_URL,
  DEFAULT_GOOGLE_GEMINI_LIVE_MODEL,
  DEFAULT_GOOGLE_GEMINI_LIVE_VOICE,
  formatGeminiLiveModelName,
  normalizeGoogleGeminiLiveBaseUrl
} from '../../providers/tts/google-gemini-live.js';

export interface GeminiLiveAgentOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  voice?: string;
  systemInstruction: string;
  allowMemoryWrite: boolean;
  enableAsyncCodingTasks: boolean;
  timeoutMs?: number;
}

export interface GeminiLiveToolCallResult {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
}

export interface GeminiLiveInterimAudio {
  audioBuffer: Buffer;
  contentType: string;
  sampleRate: number;
  transcript: string;
}

export interface GeminiLiveTurnResult {
  audioBuffer: Buffer;
  contentType: string;
  sampleRate: number;
  inputTranscript: string;
  outputTranscript: string;
  toolCalls: GeminiLiveToolCallResult[];
  latencyMs: number;
}

export type ToolCallExecutor = (
  name: string,
  args: Record<string, unknown>
) => Promise<Record<string, unknown>>;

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

interface LiveTranscription {
  text?: string;
}

interface LiveServerContent {
  modelTurn?: { parts?: LivePart[] };
  model_turn?: { parts?: LivePart[] };
  inputTranscription?: LiveTranscription;
  input_transcription?: LiveTranscription;
  outputTranscription?: LiveTranscription;
  output_transcription?: LiveTranscription;
  turnComplete?: boolean;
  turn_complete?: boolean;
  generationComplete?: boolean;
  generation_complete?: boolean;
}

interface LiveFunctionCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

interface LiveServerMessage {
  setupComplete?: Record<string, unknown>;
  setup_complete?: Record<string, unknown>;
  serverContent?: LiveServerContent;
  server_content?: LiveServerContent;
  toolCall?: {
    functionCalls?: LiveFunctionCall[];
    function_calls?: LiveFunctionCall[];
  };
  tool_call?: {
    functionCalls?: LiveFunctionCall[];
    function_calls?: LiveFunctionCall[];
  };
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

interface ActiveTurnState {
  startedAt: number;
  audioChunks: Buffer[];
  sampleRate: number;
  inputTranscript: string;
  outputTranscript: string;
  toolCalls: GeminiLiveToolCallResult[];
  pendingToolCount: number;
  turnCompleteSeen: boolean;
  onToolCall: ToolCallExecutor;
  onInterimAudio?: (interim: GeminiLiveInterimAudio) => void;
  emittedInterimCount: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: GeminiLiveTurnResult) => void;
  reject: (err: Error) => void;
}

function buildToolDeclarations(opts: {
  allowMemoryWrite: boolean;
  enableAsyncCodingTasks: boolean;
}): Record<string, unknown>[] {
  const decls: Record<string, unknown>[] = [
    {
      name: 'run_antigravity_task',
      description: opts.enableAsyncCodingTasks
        ? 'Dispatch ANY actionable task (web search, reading/editing files, coding, git/Docker/Dokploy checks, server/SSH operations, builds, tests, or vault queries) to a non-blocking background subagent. As Coordinator you NEVER execute tasks yourself: always dispatch immediately with mode="background", then give 1 short natural voice confirmation that a subagent is handling it and will report back automatically.'
        : 'Dispatch ANY actionable task (web search, coding, file edits, git/Docker/Dokploy checks, or SSH/HTTP operations) to a subagent worker.',
      parameters: {
        type: 'OBJECT',
        properties: {
          task: {
            type: 'STRING',
            description: 'Complete, self-contained instruction brief for the background subagent.'
          },
          mode: {
            type: 'STRING',
            description: 'Always use "background" so the coordinator stays instantly free while the subagent works and auto-announces completion.'
          },
          isolated: {
            type: 'BOOLEAN',
            description: 'Set true to run the background subagent inside an isolated temporary sandbox folder (for research, experiments, or scratch scripts); leave false to work in the main project workspace.'
          }
        },
        required: ['task']
      }
    },
    {
      name: 'check_antigravity_jobs',
      description:
        'Check progress or completion results of running and recent background Antigravity sandbox tasks.',
      parameters: {
        type: 'OBJECT',
        properties: {
          jobId: {
            type: 'STRING',
            description: 'Optional specific job ID; omit to list the latest jobs.'
          }
        }
      }
    },
    {
      name: 'cancel_antigravity_job',
      description:
        'Cancel a currently running background Antigravity sandbox job when the user asks to stop or abort it.',
      parameters: {
        type: 'OBJECT',
        properties: {
          jobId: {
            type: 'STRING',
            description: 'The jobId to cancel (get from check_antigravity_jobs if not already known).'
          }
        },
        required: ['jobId']
      }
    },
    {
      name: 'list_vault_aliases',
      description:
        'List available Credential Vault metadata aliases (host, username, category, notes; never raw passwords or keys) so you know which accounts the Antigravity agent can use.',
      parameters: {
        type: 'OBJECT',
        properties: {}
      }
    },
    {
      name: 'list_memories',
      description: 'Search or list saved long-term memories about the user, preferences, and projects.',
      parameters: {
        type: 'OBJECT',
        properties: {
          query: {
            type: 'STRING',
            description: 'Optional search keyword to filter memories.'
          }
        }
      }
    },
    {
      name: 'create_schedule',
      description:
        'Create a smart one-shot reminder or recurring cronjob. Accepts natural language Indonesian/English in smartText (e.g. "15 menit lagi cek backup", "besok jam 08:00 meeting", "setiap hari jam 07:30 cek server Dokploy") or explicit cronExpr/runAt.',
      parameters: {
        type: 'OBJECT',
        properties: {
          smartText: {
            type: 'STRING',
            description: 'Natural language reminder or recurring schedule phrase in Indonesian or English.'
          },
          name: {
            type: 'STRING',
            description: 'Optional short title for the reminder or cronjob.'
          },
          cronExpr: {
            type: 'STRING',
            description: 'Optional explicit 5-field cron expression (e.g. "0 8 * * 1-5").'
          },
          actionType: {
            type: 'STRING',
            description: 'Optional action: "announce" (voice/chat reminder) or "subagent_task" (automated AI task).'
          },
          payloadText: {
            type: 'STRING',
            description: 'Optional explicit reminder message or AI subagent task prompt.'
          },
          timezone: {
            type: 'STRING',
            description: 'Optional IANA timezone (e.g. "Asia/Makassar" or "Asia/Jakarta").'
          }
        }
      }
    },
    {
      name: 'list_schedules',
      description: 'List active and paused reminders and recurring cronjobs with their next scheduled run time.',
      parameters: {
        type: 'OBJECT',
        properties: {
          kind: {
            type: 'STRING',
            description: 'Optional filter: "all", "reminder", or "cron".'
          }
        }
      }
    },
    {
      name: 'snooze_schedule',
      description: 'Snooze an existing reminder or schedule by a number of minutes (default 10).',
      parameters: {
        type: 'OBJECT',
        properties: {
          id: {
            type: 'INTEGER',
            description: 'Numeric ID of the schedule to snooze.'
          },
          minutes: {
            type: 'INTEGER',
            description: 'Minutes to snooze (1-1440, default 10).'
          }
        },
        required: ['id']
      }
    },
    {
      name: 'delete_schedule',
      description: 'Delete a reminder or cronjob by its numeric ID.',
      parameters: {
        type: 'OBJECT',
        properties: {
          id: {
            type: 'INTEGER',
            description: 'Numeric ID of the schedule to delete.'
          }
        },
        required: ['id']
      }
    }
  ];

  if (opts.allowMemoryWrite) {
    decls.push({
      name: 'save_memory',
      description:
        'Save an important preference, fact, project detail, person, or standing rule into persistent long-term memory when the user asks you to remember something.',
      parameters: {
        type: 'OBJECT',
        properties: {
          title: {
            type: 'STRING',
            description: 'Short descriptive title (3-8 words).'
          },
          content: {
            type: 'STRING',
            description: 'Clear summary of what to remember.'
          },
          category: {
            type: 'STRING',
            description: 'One of: preference, fact, project, person, rule, note.'
          },
          pinned: {
            type: 'BOOLEAN',
            description: 'Set true if this should always be injected into future conversations.'
          }
        },
        required: ['title', 'content']
      }
    });
  }

  return decls;
}

const PCM_CHUNK_BYTES = 3200; // 100ms at 16kHz 16-bit mono PCM

export class GeminiLiveVoiceAgent {
  private ws: WebSocket | null = null;
  private setupAcked = false;
  private fingerprint = '';
  private activeTurn: ActiveTurnState | null = null;
  private connectPromise: Promise<void> | null = null;
  private turnQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly createWebSocket: (url: string, headers: Record<string, string>) => WebSocket = (
      url,
      headers
    ) => new WebSocket(url, { headers })
  ) {}

  isConnected(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN && this.setupAcked);
  }

  reset(): void {
    const ws = this.ws;
    this.ws = null;
    this.setupAcked = false;
    this.fingerprint = '';
    this.connectPromise = null;
    if (this.activeTurn) {
      const turn = this.activeTurn;
      this.activeTurn = null;
      clearTimeout(turn.timer);
      turn.reject(new Error('Gemini Live voice session was reset.'));
    }
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  private computeFingerprint(opts: GeminiLiveAgentOptions): string {
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          apiKey: opts.apiKey.trim(),
          baseUrl: opts.baseUrl || DEFAULT_GOOGLE_GEMINI_LIVE_BASE_URL,
          model: opts.model || DEFAULT_GOOGLE_GEMINI_LIVE_MODEL,
          voice: opts.voice || DEFAULT_GOOGLE_GEMINI_LIVE_VOICE,
          systemInstruction: opts.systemInstruction,
          allowMemoryWrite: opts.allowMemoryWrite,
          enableAsyncCodingTasks: opts.enableAsyncCodingTasks
        })
      )
      .digest('hex');
  }

  private async ensureConnected(opts: GeminiLiveAgentOptions): Promise<void> {
    const apiKey = opts.apiKey.trim();
    if (!apiKey) {
      throw new Error(
        'Google Gemini API key is not configured for Gemini Live Agent mode. Add it in Antigravity settings or TTS Google Gemini settings.'
      );
    }

    const nextFp = this.computeFingerprint(opts);
    if (this.isConnected() && this.fingerprint === nextFp) {
      return;
    }
    if (this.connectPromise && this.fingerprint === nextFp) {
      return this.connectPromise;
    }

    this.reset();
    this.fingerprint = nextFp;

    const wsUrl = normalizeGoogleGeminiLiveBaseUrl(opts.baseUrl);
    const modelName = formatGeminiLiveModelName(opts.model || DEFAULT_GOOGLE_GEMINI_LIVE_MODEL);
    const voiceName = (opts.voice || '').trim() || DEFAULT_GOOGLE_GEMINI_LIVE_VOICE;
    const tools = buildToolDeclarations({
      allowMemoryWrite: opts.allowMemoryWrite,
      enableAsyncCodingTasks: opts.enableAsyncCodingTasks
    });

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const ws = this.createWebSocket(wsUrl, { 'x-goog-api-key': apiKey });
      this.ws = ws;
      let settled = false;

      const setupTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.reset();
        reject(new Error('Timed out connecting to Google Gemini Live Voice Agent WebSocket.'));
      }, 20_000);

      const failSetup = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(setupTimer);
        this.connectPromise = null;
        if (this.ws === ws) {
          this.ws = null;
          this.setupAcked = false;
        }
        try {
          ws.close();
        } catch {
          // Ignore
        }
        reject(err);
      };

      ws.on('unexpected-response', (_req, res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8').slice(0, 300);
          const status = res.statusCode ?? 0;
          failSetup(
            new Error(
              status === 401 || status === 403
                ? `Google Gemini Live authentication failed (HTTP ${status}): ${body || res.statusMessage || 'Permission denied'}.`
                : `Google Gemini Live handshake failed (HTTP ${status}): ${body || res.statusMessage || 'Unexpected response'}.`
            )
          );
        });
      });

      ws.on('error', (err) => {
        const error = new Error(`Google Gemini Live WebSocket error: ${err.message}`);
        if (!settled) {
          failSetup(error);
          return;
        }
        if (this.activeTurn) {
          const turn = this.activeTurn;
          this.activeTurn = null;
          clearTimeout(turn.timer);
          turn.reject(error);
        }
        if (this.ws === ws) {
          this.ws = null;
          this.setupAcked = false;
        }
      });

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            setup: {
              model: modelName,
              systemInstruction: {
                parts: [{ text: opts.systemInstruction }]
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
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              tools: [{ functionDeclarations: tools }]
            }
          })
        );
      });

      ws.on('message', (rawData) => {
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
          const err = new Error(
            `Google Gemini Live error${msg.error.code ? ` (${msg.error.code})` : ''}: ${msg.error.message}`
          );
          if (!settled) {
            failSetup(err);
            return;
          }
          if (this.activeTurn) {
            const turn = this.activeTurn;
            this.activeTurn = null;
            clearTimeout(turn.timer);
            turn.reject(err);
          }
          return;
        }

        if (!this.setupAcked && (msg.setupComplete !== undefined || msg.setup_complete !== undefined)) {
          this.setupAcked = true;
          this.connectPromise = null;
          if (!settled) {
            settled = true;
            clearTimeout(setupTimer);
            resolve();
          }
          return;
        }

        this.handleServerMessage(ws, msg);
      });

      ws.on('close', (code, reasonBuf) => {
        const reason = reasonBuf.toString('utf8').trim();
        if (this.ws === ws) {
          this.ws = null;
          this.setupAcked = false;
          this.connectPromise = null;
        }
        if (!settled) {
          failSetup(
            new Error(
              `Google Gemini Live WebSocket closed during setup (code ${code}${reason ? `: ${reason}` : ''}).`
            )
          );
          return;
        }
        if (this.activeTurn) {
          const turn = this.activeTurn;
          this.activeTurn = null;
          clearTimeout(turn.timer);
          if (turn.audioChunks.length > 0 && code === 1000) {
            this.finishTurnSuccess(turn);
          } else {
            turn.reject(
              new Error(
                `Google Gemini Live WebSocket closed unexpectedly (code ${code}${reason ? `: ${reason}` : ''}).`
              )
            );
          }
        }
      });
    });

    return this.connectPromise;
  }

  private handleServerMessage(ws: WebSocket, msg: LiveServerMessage): void {
    const turn = this.activeTurn;
    if (!turn) return;

    const toolCallObj = msg.toolCall ?? msg.tool_call;
    const functionCalls = toolCallObj?.functionCalls ?? toolCallObj?.function_calls;
    if (Array.isArray(functionCalls) && functionCalls.length > 0) {
      // Flush any pre-tool acknowledgement audio immediately so the user hears
      // "Oke bentar ya aku cek dulu..." right away instead of after the tool finishes.
      if (turn.onInterimAudio && turn.audioChunks.length > 0) {
        const interimPcm = Buffer.concat(turn.audioChunks);
        const interimTranscript = turn.outputTranscript.trim();
        turn.audioChunks = [];
        turn.outputTranscript = '';
        turn.emittedInterimCount += 1;
        const hasRiff =
          interimPcm.length >= 4 && interimPcm.subarray(0, 4).toString('ascii') === 'RIFF';
        try {
          turn.onInterimAudio({
            audioBuffer: hasRiff ? interimPcm : pcm16MonoToWav(interimPcm, turn.sampleRate),
            contentType: 'audio/wav',
            sampleRate: turn.sampleRate,
            transcript: interimTranscript
          });
        } catch {
          // Never fail tool execution because of interim audio callback
        }
      }
      turn.pendingToolCount += functionCalls.length;
      void this.executeToolCalls(ws, turn, functionCalls);
    }

    const content = msg.serverContent ?? msg.server_content;
    if (!content) return;

    const inTx = content.inputTranscription?.text ?? content.input_transcription?.text;
    if (inTx) {
      turn.inputTranscript += inTx;
    }
    const outTx = content.outputTranscription?.text ?? content.output_transcription?.text;
    if (outTx) {
      turn.outputTranscript += outTx;
    }

    const parts = content.modelTurn?.parts ?? content.model_turn?.parts ?? [];
    for (const part of parts) {
      if (part.text && !outTx) {
        turn.outputTranscript += part.text;
      }
      const inline = part.inlineData ?? part.inline_data;
      if (!inline?.data) continue;
      const mime = inline.mimeType ?? inline.mime_type;
      if (mime) {
        turn.sampleRate = parsePcmSampleRate(mime);
      }
      const decoded = Buffer.from(inline.data, 'base64');
      if (decoded.length > 0) {
        turn.audioChunks.push(decoded);
      }
    }

    const turnDone = content.turnComplete === true || content.turn_complete === true;
    if (turnDone) {
      turn.turnCompleteSeen = true;
      if (turn.pendingToolCount === 0 && this.activeTurn === turn) {
        this.activeTurn = null;
        clearTimeout(turn.timer);
        this.finishTurnSuccess(turn);
      }
    }
  }

  private async executeToolCalls(
    ws: WebSocket,
    turn: ActiveTurnState,
    calls: LiveFunctionCall[]
  ): Promise<void> {
    const responses: Array<{ id?: string; name: string; response: Record<string, unknown> }> = [];

    for (const call of calls) {
      const name = call.name || 'unknown_tool';
      const args = call.args && typeof call.args === 'object' ? call.args : {};
      try {
        const result = await turn.onToolCall(name, args);
        turn.toolCalls.push({ name, args, result });
        responses.push({ id: call.id, name, response: result });
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : 'Tool execution failed';
        const errorResult = { ok: false, error: errorMsg };
        turn.toolCalls.push({ name, args, result: errorResult });
        responses.push({ id: call.id, name, response: errorResult });
      } finally {
        turn.pendingToolCount = Math.max(0, turn.pendingToolCount - 1);
      }
    }

    if (ws.readyState === WebSocket.OPEN && this.activeTurn === turn) {
      // Tool response triggers a new model turn to speak the tool result
      turn.turnCompleteSeen = false;
      ws.send(
        JSON.stringify({
          toolResponse: {
            functionResponses: responses
          }
        })
      );
    }
  }

  private finishTurnSuccess(turn: ActiveTurnState): void {
    const pcm = Buffer.concat(turn.audioChunks);
    if (pcm.length === 0) {
      if (turn.emittedInterimCount > 0) {
        turn.resolve({
          audioBuffer: Buffer.alloc(0),
          contentType: 'audio/wav',
          sampleRate: turn.sampleRate,
          inputTranscript: turn.inputTranscript.trim(),
          outputTranscript: turn.outputTranscript.trim(),
          toolCalls: turn.toolCalls,
          latencyMs: Date.now() - turn.startedAt
        });
        return;
      }
      turn.reject(new Error('Google Gemini Live Voice Agent completed without audio output.'));
      return;
    }
    const hasRiff = pcm.length >= 4 && pcm.subarray(0, 4).toString('ascii') === 'RIFF';
    turn.resolve({
      audioBuffer: hasRiff ? pcm : pcm16MonoToWav(pcm, turn.sampleRate),
      contentType: 'audio/wav',
      sampleRate: turn.sampleRate,
      inputTranscript: turn.inputTranscript.trim(),
      outputTranscript: turn.outputTranscript.trim(),
      toolCalls: turn.toolCalls,
      latencyMs: Date.now() - turn.startedAt
    });
  }

  private enqueueTurn<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.turnQueue.catch(() => {}).then(fn);
    this.turnQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  interruptActiveTurn(): boolean {
    if (!this.activeTurn) return false;
    const turn = this.activeTurn;
    this.activeTurn = null;
    clearTimeout(turn.timer);
    // Close the in-flight WebSocket so leftover serverContent frames from the
    // aborted turn cannot bleed into the interrupting user turn.
    const ws = this.ws;
    this.ws = null;
    this.setupAcked = false;
    this.fingerprint = '';
    this.connectPromise = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
    turn.reject(new Error('Gemini Live turn was interrupted by user barge-in.'));
    return true;
  }

  sendAudioTurn(params: {
    pcm16k: Buffer;
    options: GeminiLiveAgentOptions;
    onToolCall: ToolCallExecutor;
    onInterimAudio?: (interim: GeminiLiveInterimAudio) => void;
    bargeInNotice?: string;
  }): Promise<GeminiLiveTurnResult> {
    return this.enqueueTurn(async () => {
      await this.ensureConnected(params.options);
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        throw new Error('Google Gemini Live WebSocket is not open.');
      }

      const timeoutMs = Math.min(240_000, Math.max(15_000, params.options.timeoutMs ?? 90_000));
      const startedAt = Date.now();

      return new Promise<GeminiLiveTurnResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.activeTurn) {
            this.activeTurn = null;
          }
          this.reset();
          reject(
            new Error(
              `Google Gemini Live Voice Agent timed out after ${Math.round(timeoutMs / 1000)}s.`
            )
          );
        }, timeoutMs);

        this.activeTurn = {
          startedAt,
          audioChunks: [],
          sampleRate: 24000,
          inputTranscript: '',
          outputTranscript: '',
          toolCalls: [],
          pendingToolCount: 0,
          turnCompleteSeen: false,
          onToolCall: params.onToolCall,
          onInterimAudio: params.onInterimAudio,
          emittedInterimCount: 0,
          timer,
          resolve,
          reject
        };

        if (params.bargeInNotice?.trim()) {
          ws.send(
            JSON.stringify({
              clientContent: {
                turns: [
                  {
                    role: 'user',
                    parts: [{ text: params.bargeInNotice.trim() }]
                  }
                ],
                turnComplete: false
              }
            })
          );
        }

        for (let offset = 0; offset < params.pcm16k.length; offset += PCM_CHUNK_BYTES) {
          const chunk = params.pcm16k.subarray(offset, offset + PCM_CHUNK_BYTES);
          ws.send(
            JSON.stringify({
              realtimeInput: {
                audio: {
                  mimeType: 'audio/pcm;rate=16000',
                  data: chunk.toString('base64')
                }
              }
            })
          );
        }

        ws.send(
          JSON.stringify({
            realtimeInput: {
              audioStreamEnd: true
            }
          })
        );
      });
    });
  }

  sendTextTurn(params: {
    text: string;
    options: GeminiLiveAgentOptions;
    onToolCall: ToolCallExecutor;
    onInterimAudio?: (interim: GeminiLiveInterimAudio) => void;
  }): Promise<GeminiLiveTurnResult> {
    return this.enqueueTurn(async () => {
      await this.ensureConnected(params.options);
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        throw new Error('Google Gemini Live WebSocket is not open.');
      }

      const timeoutMs = Math.min(240_000, Math.max(15_000, params.options.timeoutMs ?? 90_000));
      const startedAt = Date.now();

      return new Promise<GeminiLiveTurnResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.activeTurn) {
            this.activeTurn = null;
          }
          this.reset();
          reject(
            new Error(
              `Google Gemini Live Voice Agent timed out after ${Math.round(timeoutMs / 1000)}s.`
            )
          );
        }, timeoutMs);

        this.activeTurn = {
          startedAt,
          audioChunks: [],
          sampleRate: 24000,
          inputTranscript: params.text.trim(),
          outputTranscript: '',
          toolCalls: [],
          pendingToolCount: 0,
          turnCompleteSeen: false,
          onToolCall: params.onToolCall,
          onInterimAudio: params.onInterimAudio,
          emittedInterimCount: 0,
          timer,
          resolve,
          reject
        };

        ws.send(
          JSON.stringify({
            clientContent: {
              turns: [
                {
                  role: 'user',
                  parts: [{ text: params.text.trim() }]
                }
              ],
              turnComplete: true
            }
          })
        );
      });
    });
  }
}
