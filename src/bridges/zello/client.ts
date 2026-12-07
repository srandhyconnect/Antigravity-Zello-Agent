import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { ServiceStatusDetail, ZelloConfig } from '../../shared/types.js';
import { decodeZelloCodecHeader, encodeZelloCodecHeader } from '../../audio/opus.js';
import { packZelloAudioPacket, unpackZelloAudioPacket } from './protocol.js';
import { generateZelloJwt } from './token.js';

export interface InboundZelloStream {
  streamId: number;
  from: string;
  sampleRate: number;
  frameSizeMs: number;
  durationMs: number;
  packets: Buffer[];
}

interface ActiveInboundStream {
  streamId: number;
  from: string;
  sampleRate: number;
  frameSizeMs: number;
  startedAt: number;
  packets: Buffer[];
  maxPackets: number;
}

interface PendingCommand {
  resolve: (msg: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ZelloBridgeClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private config: ZelloConfig | null = null;
  private seq = 1;
  private pending = new Map<number, PendingCommand>();
  private activeInbound = new Map<number, ActiveInboundStream>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private isAlive = false;
  private reconnectDelayMs = 2000;
  private manualStop = false;
  private activeTxStreamId: number | null = null;
  private txAbortController: AbortController | null = null;
  private lastTxInterrupted = false;
  private status: ServiceStatusDetail = {
    state: 'unconfigured',
    detail: 'Zello bridge is disabled.',
    lastError: null,
    updatedAt: Date.now()
  };

  getStatus(): ServiceStatusDetail {
    return { ...this.status };
  }

  getActiveRxSpeaker(): string | null {
    const first = this.activeInbound.values().next().value as ActiveInboundStream | undefined;
    return first ? first.from : null;
  }

  isBroadcasting(): boolean {
    return this.txAbortController !== null;
  }

  wasLastBroadcastInterrupted(): boolean {
    return this.lastTxInterrupted;
  }

  interruptBroadcast(): boolean {
    if (!this.txAbortController) return false;
    this.lastTxInterrupted = true;
    this.txAbortController.abort();
    return true;
  }

  private setStatus(state: ServiceStatusDetail['state'], detail: string, lastError: string | null = null): void {
    this.status = { state, detail, lastError, updatedAt: Date.now() };
    this.emit('status', this.getStatus());
  }

  applyConfig(config: ZelloConfig): void {
    this.config = { ...config };
    this.disconnect(false);

    if (!config.enabled) {
      this.setStatus('disconnected', 'Zello bridge is disabled.');
      return;
    }

    if (!config.endpoint || !config.username || !config.channel) {
      this.setStatus('unconfigured', 'Set endpoint, bot username, and channel to connect.');
      return;
    }

    this.manualStop = false;
    this.reconnectDelayMs = 2000;
    this.connect();
  }

  reconnect(): void {
    if (!this.config) return;
    this.applyConfig(this.config);
  }

  disconnect(markManual = true): void {
    if (markManual) this.manualStop = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Zello WebSocket disconnected'));
    }
    this.pending.clear();
    this.activeInbound.clear();

    if (this.ws) {
      this.ws.removeAllListeners();
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    if (markManual) {
      this.setStatus('disconnected', 'Disconnected by operator.');
    }
  }

  private resolveAuthToken(config: ZelloConfig): string | undefined {
    if (config.authToken.trim()) return config.authToken.trim();
    if (config.issuer.trim() && config.privateKey.trim()) {
      return generateZelloJwt(config.issuer, config.privateKey);
    }
    return undefined;
  }

  private connect(): void {
    const config = this.config;
    if (!config || !config.enabled) return;

    this.setStatus('connecting', `Connecting to ${config.endpoint}...`);

    let ws: WebSocket;
    try {
      ws = new WebSocket(config.endpoint.trim());
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid Zello WebSocket URL';
      this.setStatus('error', 'Failed to open Zello WebSocket.', msg);
      this.scheduleReconnect();
      return;
    }

    this.ws = ws;

    ws.on('open', async () => {
      try {
        const logonPayload: Record<string, unknown> = {
          command: 'logon',
          username: config.username.trim(),
          password: config.password,
          channel: config.channel.trim()
        };

        if (config.mode === 'consumer') {
          const token = this.resolveAuthToken(config);
          if (token) {
            logonPayload.auth_token = token;
          }
        }

        const resp = await this.sendCommand(logonPayload, 15000);
        if (resp.success === false || resp.error) {
          throw new Error(String(resp.error ?? 'Zello logon failed'));
        }

        this.reconnectDelayMs = 2000;
        this.isAlive = true;
        this.setStatus('connected', `Connected to #${config.channel} as ${config.username}`);

        this.pingTimer = setInterval(() => {
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
          if (!this.isAlive) {
            console.warn('[muse-zello] Zello ping watchdog detected dead socket; terminating to reconnect.');
            this.ws.terminate();
            return;
          }
          this.isAlive = false;
          try {
            this.ws.ping();
          } catch {
            this.ws.terminate();
          }
        }, 25000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Zello logon rejected';
        this.setStatus('error', 'Zello authentication failed.', msg);
        ws.close();
      }
    });

    ws.on('pong', () => {
      this.isAlive = true;
    });

    ws.on('message', (data, isBinary) => {
      this.isAlive = true;
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        this.handleBinaryFrame(buf);
        return;
      }
      try {
        const text = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
        const msg = JSON.parse(text) as Record<string, unknown>;
        this.handleJsonMessage(msg);
      } catch {
        // Ignore malformed non-JSON messages
      }
    });

    ws.on('error', (err) => {
      this.setStatus('error', 'Zello socket error.', err.message);
    });

    ws.on('close', (code, reasonBuf) => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.activeInbound.clear();
      if (!this.manualStop && this.config?.enabled) {
        const reason = reasonBuf.toString('utf8') || `code ${code}`;
        this.setStatus('reconnecting', `Connection closed (${reason}). Reconnecting...`, this.status.lastError);
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.manualStop || !this.config?.enabled) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const waitMs = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, 60000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, waitMs);
  }

  private sendCommand(payload: Record<string, unknown>, timeoutMs = 10000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Zello WebSocket is not connected.'));
        return;
      }
      const seq = this.seq++;
      const body = { ...payload, seq };
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(`Zello command "${String(payload.command)}" timed out.`));
      }, timeoutMs);

      this.pending.set(seq, { resolve, reject, timer });
      this.ws.send(JSON.stringify(body), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(seq);
          reject(err);
        }
      });
    });
  }

  private isSpeakerAllowed(speaker: string): boolean {
    const config = this.config;
    if (!config) return false;
    const normalized = speaker.trim().toLowerCase();
    // Anti-loop: never process audio emitted by our own Zello bot account
    if (normalized === config.username.trim().toLowerCase()) {
      return false;
    }
    const allowlist = config.allowedSpeakers
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (allowlist.length > 0 && !allowlist.includes(normalized)) {
      return false;
    }
    return true;
  }

  private handleJsonMessage(msg: Record<string, unknown>): void {
    if (typeof msg.seq === 'number' && this.pending.has(msg.seq)) {
      const pending = this.pending.get(msg.seq)!;
      this.pending.delete(msg.seq);
      clearTimeout(pending.timer);
      pending.resolve(msg);
      return;
    }

    const command = msg.command;
    if (command === 'on_channel_status') {
      const statusText = String(msg.status ?? '');
      if (statusText === 'online' && this.config) {
        this.setStatus('connected', `Online in #${this.config.channel} as ${this.config.username}`);
      } else if (statusText === 'offline') {
        this.setStatus('reconnecting', 'Zello channel is offline.');
      }
      return;
    }

    if (command === 'on_stream_start') {
      const streamId = Number(msg.stream_id);
      const from = String(msg.from ?? 'unknown');
      if (!streamId || !this.isSpeakerAllowed(from)) return;

      const codecHeader = decodeZelloCodecHeader(String(msg.codec_header ?? ''));
      const maxSeconds = Math.max(5, this.config?.maxInboundSeconds ?? 120);
      const frameMs = codecHeader.frameSizeMs || 60;
      const maxPackets = Math.ceil((maxSeconds * 1000) / frameMs);

      this.activeInbound.set(streamId, {
        streamId,
        from,
        sampleRate: codecHeader.sampleRate,
        frameSizeMs: frameMs,
        startedAt: Date.now(),
        packets: [],
        maxPackets
      });
      this.emit('rx_change', from);
      return;
    }

    if (command === 'on_stream_stop') {
      const streamId = Number(msg.stream_id);
      if (streamId && this.activeTxStreamId === streamId) {
        this.interruptBroadcast();
        return;
      }
      const stream = this.activeInbound.get(streamId);
      if (!stream) return;
      this.activeInbound.delete(streamId);
      this.emit('rx_change', this.getActiveRxSpeaker());

      const durationMs = stream.packets.length * stream.frameSizeMs;
      const minMs = this.config?.minInboundMs ?? 500;
      if (durationMs < minMs || stream.packets.length === 0) {
        return;
      }

      const completed: InboundZelloStream = {
        streamId: stream.streamId,
        from: stream.from,
        sampleRate: stream.sampleRate,
        frameSizeMs: stream.frameSizeMs,
        durationMs,
        packets: stream.packets
      };
      this.emit('audio_stream', completed);
      return;
    }

    if (command === 'on_error') {
      const errText = String(msg.error ?? 'Unknown Zello error');
      this.setStatus('error', 'Zello reported a channel error.', errText);
    }
  }

  private handleBinaryFrame(buf: Buffer): void {
    const packet = unpackZelloAudioPacket(buf);
    if (!packet) return;
    const stream = this.activeInbound.get(packet.streamId);
    if (!stream) return;
    if (stream.packets.length < stream.maxPackets) {
      stream.packets.push(Buffer.from(packet.payload));
    }
  }

  async broadcastOpusFrames(frames: Buffer[], frameSizeMs = 60, sampleRate = 16000): Promise<number> {
    if (frames.length === 0) return 0;
    async function* singleBatch(): AsyncGenerator<Buffer[]> {
      yield frames;
    }
    return this.broadcastOpusStream(singleBatch(), frameSizeMs, sampleRate);
  }

  /**
   * Streams multiple batches of Opus frames over ONE continuous Zello PTT hold (`start_stream` once,
   * real-time drift-compensated pacing across batches, `stop_stream` once at completion or barge-in).
   * Defers `start_stream` until the first non-empty batch arrives so PTT never hangs open in silence.
   */
  async broadcastOpusStream(
    frameBatches: AsyncIterable<Buffer[]>,
    frameSizeMs = 60,
    sampleRate = 16000
  ): Promise<number> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Cannot broadcast to Zello: WebSocket is not connected.');
    }

    const codecHeader = encodeZelloCodecHeader({
      sampleRate,
      framesPerPacket: 1,
      frameSizeMs
    });

    const abortController = new AbortController();
    this.txAbortController = abortController;
    this.lastTxInterrupted = false;

    let streamId: number | null = null;
    let sentFrames = 0;
    let streamStartedAt = 0;

    const sleepAbortable = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        if (abortController.signal.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          abortController.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        abortController.signal.addEventListener('abort', onAbort, { once: true });
      });

    const ensureStreamStarted = async (): Promise<number> => {
      if (streamId !== null) return streamId;
      let startResp: Record<string, unknown>;
      try {
        startResp = await this.sendCommand({
          command: 'start_stream',
          type: 'audio',
          codec: 'opus',
          codec_header: codecHeader,
          packet_duration: frameSizeMs
        });
      } catch (err) {
        if (err instanceof Error && err.message.includes('timed out') && this.ws) {
          this.ws.terminate();
        }
        throw err;
      }

      if (startResp.success === false || !startResp.stream_id) {
        throw new Error(String(startResp.error ?? 'Zello rejected start_stream command.'));
      }

      streamId = Number(startResp.stream_id);
      this.activeTxStreamId = streamId;
      streamStartedAt = Date.now();
      return streamId;
    };

    try {
      const iterator = frameBatches[Symbol.asyncIterator]();
      while (true) {
        if (abortController.signal.aborted) {
          this.lastTxInterrupted = true;
          break;
        }

        // Race next batch arrival against barge-in abort so we never hang waiting for upstream TTS
        const nextPromise = iterator.next();
        const step = await new Promise<IteratorResult<Buffer[]> | { aborted: true }>((resolve, reject) => {
          if (abortController.signal.aborted) {
            resolve({ aborted: true });
            return;
          }
          const onAbort = () => resolve({ aborted: true });
          abortController.signal.addEventListener('abort', onAbort, { once: true });
          nextPromise.then(
            (res) => {
              abortController.signal.removeEventListener('abort', onAbort);
              resolve(res);
            },
            (err) => {
              abortController.signal.removeEventListener('abort', onAbort);
              reject(err);
            }
          );
        });

        if ('aborted' in step) {
          this.lastTxInterrupted = true;
          void iterator.return?.().catch(() => {});
          break;
        }
        if (step.done) break;

        const frames = step.value;
        if (!frames || frames.length === 0) continue;

        const activeId = await ensureStreamStarted();
        if (abortController.signal.aborted) {
          this.lastTxInterrupted = true;
          break;
        }

        // If upstream TTS paused briefly (underrun > 120ms), re-anchor pacing baseline so we don't burst frames
        const expectedElapsed = sentFrames * frameSizeMs;
        const nowElapsed = Date.now() - streamStartedAt;
        if (nowElapsed - expectedElapsed > frameSizeMs * 2) {
          streamStartedAt = Date.now() - expectedElapsed;
        }

        for (let i = 0; i < frames.length; i++) {
          if (abortController.signal.aborted) {
            this.lastTxInterrupted = true;
            break;
          }
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            throw new Error('Zello WebSocket closed mid-transmission.');
          }
          const packet = packZelloAudioPacket(activeId, sentFrames + 1, frames[i]);
          this.ws.send(packet);
          sentFrames += 1;

          const targetElapsed = sentFrames * frameSizeMs;
          const actualElapsed = Date.now() - streamStartedAt;
          const delay = targetElapsed - actualElapsed;
          if (delay > 2) {
            await sleepAbortable(delay);
          }
        }
      }
    } finally {
      if (streamId !== null && this.activeTxStreamId === streamId) {
        this.activeTxStreamId = null;
      }
      if (this.txAbortController === abortController) {
        this.txAbortController = null;
      }
      if (streamId !== null && this.ws && this.ws.readyState === WebSocket.OPEN) {
        await this.sendCommand({ command: 'stop_stream', stream_id: streamId }).catch(() => {});
      }
    }

    return sentFrames * frameSizeMs;
  }
}
