import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import type WebSocket from 'ws';
import { pcm16MonoToWav } from '../src/audio/ffmpeg.js';
import { applyRadioFxToPcm16k } from '../src/audio/radio-fx.js';
import { GeminiLiveVoiceAgent } from '../src/bridges/gemini-live/agent.js';
import { ZelloBridgeClient } from '../src/bridges/zello/client.js';
import { BridgeOrchestrator } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { MemoryStore } from '../src/store/memory.js';
import { SettingsStore } from '../src/store/settings.js';
import { CredentialVaultStore } from '../src/store/vault.js';

class MockLiveWebSocket extends EventEmitter {
  readyState = 1; // OPEN
  sentMessages: Record<string, unknown>[] = [];

  send(data: string) {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    this.sentMessages.push(parsed);

    if (parsed.setup) {
      queueMicrotask(() => {
        this.emit('message', JSON.stringify({ setupComplete: {} }));
      });
      return;
    }

    if (
      parsed.realtimeInput &&
      (parsed.realtimeInput as Record<string, unknown>).audioStreamEnd === true
    ) {
      queueMicrotask(() => {
        this.emit(
          'message',
          JSON.stringify({
            serverContent: {
              inputTranscription: { text: 'Bro tolong cek server dan inget IP prod' }
            }
          })
        );
        this.emit(
          'message',
          JSON.stringify({
            toolCall: {
              functionCalls: [
                {
                  id: 'call_1',
                  name: 'save_memory',
                  args: {
                    title: 'Production IP',
                    content: 'Server utama di 192.168.100.96',
                    category: 'fact',
                    pinned: true
                  }
                }
              ]
            }
          })
        );
      });
      return;
    }

    if (parsed.toolResponse) {
      queueMicrotask(() => {
        const fakePcm = Buffer.alloc(480, 7).toString('base64');
        this.emit(
          'message',
          JSON.stringify({
            serverContent: {
              outputTranscription: { text: 'Siap bos, udah gue catet dan aman!' },
              modelTurn: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/pcm;rate=24000',
                      data: fakePcm
                    }
                  }
                ]
              },
              turnComplete: true
            }
          })
        );
      });
    }
  }

  close() {
    this.readyState = 3; // CLOSED
  }
}

async function createSoulTestApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-soul-'));
  const db = await initDatabase(tmpDir, 'test.sqlite');
  const appSecret = 'soul-test-secret-0123456789abcdef';
  const settings = new SettingsStore(db, appSecret);
  const logs = new ActivityLogStore(db);
  const vault = new CredentialVaultStore(db, appSecret);
  const memory = new MemoryStore(db);
  const orchestrator = new BridgeOrchestrator(
    settings,
    logs,
    tmpDir,
    undefined,
    undefined,
    memory,
    vault
  );
  const app = await buildServer({
    env: {
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      adminPassword: 'operator-password-12345',
      appSecret,
      cookieSecure: false,
      isProd: false,
      trustProxy: true
    },
    settings,
    logs,
    vault,
    memory,
    orchestrator
  });

  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'operator-password-12345' }
  });
  const cookieHeader = String(loginRes.headers['set-cookie']).split(';')[0];

  const cleanup = async () => {
    orchestrator.stop();
    await app.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return { app, settings, logs, memory, orchestrator, cookieHeader, cleanup };
}

describe('Soul, Long-Term Memory & Gemini Live Voice Agent', () => {
  test('persists Soul persona, manages memories CRUD, and compiles live prompt preview', async () => {
    const { app, cookieHeader, cleanup } = await createSoulTestApp();
    try {
      const soulRes = await app.inject({
        method: 'PUT',
        url: '/api/config/soul',
        headers: { cookie: cookieHeader },
        payload: {
          agentName: 'JakselBot',
          userName: 'Randhy',
          languageStyle: 'Santai Jaksel',
          soulPrompt: 'Ngobrol santai ala anak Jaksel.',
          speakingRules: 'Singkat dan tanpa markdown.',
          injectMemoryIntoPrompts: true,
          allowAgentMemoryWrite: true
        }
      });
      expect(soulRes.statusCode).toBe(200);
      expect(soulRes.json().soul.agentName).toBe('JakselBot');

      const m1 = await app.inject({
        method: 'POST',
        url: '/api/memory',
        headers: { cookie: cookieHeader },
        payload: {
          title: 'Dokploy Host',
          category: 'project',
          content: 'Dokploy jalan di server ARM64 192.168.100.96',
          pinned: true,
          enabled: true
        }
      });
      expect(m1.statusCode).toBe(200);
      const id1 = m1.json().item.id as number;

      const m2 = await app.inject({
        method: 'POST',
        url: '/api/memory',
        headers: { cookie: cookieHeader },
        payload: {
          title: 'Disabled Note',
          category: 'note',
          content: 'Do not inject this disabled note',
          pinned: false,
          enabled: false
        }
      });
      expect(m2.statusCode).toBe(200);

      const previewRes = await app.inject({
        method: 'GET',
        url: '/api/soul/preview',
        headers: { cookie: cookieHeader }
      });
      expect(previewRes.statusCode).toBe(200);
      const compiled = previewRes.json().compiledPrompt as string;
      expect(compiled).toContain('Agent Name: JakselBot');
      expect(compiled).toContain('User Name: Randhy');
      expect(compiled).toContain('[PINNED] (project) Dokploy Host');
      expect(compiled).not.toContain('Do not inject this disabled note');

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/memory/${id1}`,
        headers: { cookie: cookieHeader }
      });
      expect(delRes.statusCode).toBe(200);

      const listRes = await app.inject({
        method: 'GET',
        url: '/api/memory',
        headers: { cookie: cookieHeader }
      });
      expect(listRes.json().items).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  test('streams native audio through GeminiLiveVoiceAgent and executes live tool calls', async () => {
    let mockWs: MockLiveWebSocket | null = null;
    const agent = new GeminiLiveVoiceAgent(() => {
      mockWs = new MockLiveWebSocket();
      queueMicrotask(() => mockWs!.emit('open'));
      return mockWs as unknown as WebSocket;
    });

    const executedTools: Array<{ name: string; args: Record<string, unknown> }> = [];
    const result = await agent.sendAudioTurn({
      pcm16k: Buffer.alloc(6400, 1),
      options: {
        apiKey: 'AIzaTestKey123456',
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        voice: 'Aoede',
        systemInstruction: 'Speak casually in Jaksel style.',
        allowMemoryWrite: true,
        enableAsyncCodingTasks: true
      },
      onToolCall: async (name, args) => {
        executedTools.push({ name, args });
        return { ok: true, saved: { id: 1, title: args.title } };
      }
    });

    expect(mockWs).not.toBeNull();
    expect(executedTools).toHaveLength(1);
    expect(executedTools[0]?.name).toBe('save_memory');
    expect(result.inputTranscript).toBe('Bro tolong cek server dan inget IP prod');
    expect(result.outputTranscript).toBe('Siap bos, udah gue catet dan aman!');
    expect(result.audioBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(result.sampleRate).toBe(24000);
    agent.reset();
  });

  test('authenticates background coding job completion callback and writes audit log', async () => {
    const { app, logs, cookieHeader, cleanup } = await createSoulTestApp();
    try {
      await app.inject({
        method: 'PUT',
        url: '/api/config/antigravity',
        headers: { cookie: cookieHeader },
        payload: {
          enabled: false,
          voiceMode: 'gemini_live_agent',
          endpoint: 'http://172.17.0.1:8787/v1/chat',
          bridgeSecret: 'agy_job_callback_secret_98765',
          conversationId: '',
          model: '',
          voiceSystemPrompt: 'Keep it crisp.',
          timeoutSec: 90,
          disableWhatsAppWhenActive: true,
          geminiLiveVoice: 'Aoede',
          enableAsyncCodingTasks: true,
          notifyOnTaskComplete: true
        }
      });

      const unauth = await app.inject({
        method: 'POST',
        url: '/api/bridge/antigravity/job-complete',
        headers: { authorization: 'Bearer bad-token' },
        payload: { jobId: 'job_123', status: 'completed', reply: 'Done' }
      });
      expect(unauth.statusCode).toBe(401);

      const ok = await app.inject({
        method: 'POST',
        url: '/api/bridge/antigravity/job-complete',
        headers: { authorization: 'Bearer agy_job_callback_secret_98765' },
        payload: {
          jobId: 'job_abc123',
          task: 'Fix login bug and run tests',
          status: 'completed',
          reply: 'Bug login sudah fixed dan 45 test hijau semua.',
          latencyMs: 12500
        }
      });
      expect(ok.statusCode).toBe(200);
      expect(
        logs.list(10).some((entry) => entry.textContent.includes('Job job_abc123 completed'))
      ).toBe(true);

      const longTaskFailed = await app.inject({
        method: 'POST',
        url: '/api/bridge/antigravity/job-complete',
        headers: { authorization: 'Bearer agy_job_callback_secret_98765' },
        payload: {
          jobId: 'job_long_timeout',
          task: 'X'.repeat(9800),
          status: 'failed',
          error: 'Background job timed out after 900s.',
          latencyMs: 900000
        }
      });
      expect(longTaskFailed.statusCode).toBe(200);
      expect(
        logs.list(10).some((entry) => entry.textContent.includes('Job job_long_timeout failed'))
      ).toBe(true);
    } finally {
      await cleanup();
    }
  });

  test('ZelloBridgeClient.interruptBroadcast aborts active TX immediately and sends stop_stream', async () => {
    const zello = new ZelloBridgeClient();
    const sentJson: Record<string, unknown>[] = [];
    let binaryPacketsSent = 0;

    const fakeWs = new EventEmitter() as EventEmitter & {
      readyState: number;
      send: (data: string | Buffer, cb?: (err?: Error) => void) => void;
    };
    fakeWs.readyState = 1; // OPEN
    fakeWs.send = (data, cb) => {
      if (typeof data === 'string') {
        const parsed = JSON.parse(data) as Record<string, unknown>;
        sentJson.push(parsed);
        if (parsed.command === 'start_stream') {
          queueMicrotask(() => {
            (zello as unknown as { handleJsonMessage: (m: Record<string, unknown>) => void }).handleJsonMessage({
              seq: parsed.seq,
              success: true,
              stream_id: 77
            });
          });
        } else if (parsed.command === 'stop_stream') {
          queueMicrotask(() => {
            (zello as unknown as { handleJsonMessage: (m: Record<string, unknown>) => void }).handleJsonMessage({
              seq: parsed.seq,
              success: true
            });
          });
        }
      } else {
        binaryPacketsSent += 1;
        if (binaryPacketsSent === 1) {
          queueMicrotask(() => {
            expect(zello.isBroadcasting()).toBe(true);
            expect(zello.interruptBroadcast()).toBe(true);
          });
        }
      }
      cb?.();
    };

    (zello as unknown as { ws: unknown }).ws = fakeWs;
    const frames = Array.from({ length: 12 }, () => Buffer.from([1, 2, 3, 4]));
    const durationMs = await zello.broadcastOpusFrames(frames, 60, 16000);

    expect(zello.wasLastBroadcastInterrupted()).toBe(true);
    expect(zello.isBroadcasting()).toBe(false);
    expect(binaryPacketsSent).toBeLessThan(frames.length);
    expect(durationMs).toBe(binaryPacketsSent * 60);
    expect(sentJson.some((m) => m.command === 'stop_stream' && m.stream_id === 77)).toBe(true);
  });

  test('GeminiLiveVoiceAgent injects bargeInNotice before audio and aborts in-flight turn cleanly', async () => {
    let mockWs: MockLiveWebSocket | null = null;
    const agent = new GeminiLiveVoiceAgent(() => {
      mockWs = new MockLiveWebSocket();
      queueMicrotask(() => mockWs!.emit('open'));
      return mockWs as unknown as WebSocket;
    });

    const notice =
      '[Barge-In Notice: User randhy just interrupted you mid-speech while you were saying "panjang lebar".]';
    await agent.sendAudioTurn({
      pcm16k: Buffer.alloc(3200, 2),
      bargeInNotice: notice,
      options: {
        apiKey: 'AIzaTestKey123456',
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        voice: 'Aoede',
        systemInstruction: 'Speak casually.',
        allowMemoryWrite: true,
        enableAsyncCodingTasks: true
      },
      onToolCall: async () => ({ ok: true })
    });

    const messages = mockWs!.sentMessages;
    const noticeIdx = messages.findIndex(
      (m) =>
        Boolean(m.clientContent) &&
        (m.clientContent as { turnComplete?: boolean }).turnComplete === false
    );
    const firstAudioIdx = messages.findIndex(
      (m) => Boolean(m.realtimeInput) && Boolean((m.realtimeInput as { audio?: unknown }).audio)
    );
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(firstAudioIdx).toBeGreaterThan(noticeIdx);
    const noticeText = (
      messages[noticeIdx]!.clientContent as { turns: Array<{ parts: Array<{ text: string }> }> }
    ).turns[0]!.parts[0]!.text;
    expect(noticeText).toContain('Barge-In Notice');

    // Now test interrupting an in-flight turn before the server responds
    class HangingLiveWebSocket extends EventEmitter {
      readyState = 1;
      closed = false;
      send(data: string) {
        const parsed = JSON.parse(data) as Record<string, unknown>;
        if (parsed.setup) {
          queueMicrotask(() => this.emit('message', JSON.stringify({ setupComplete: {} })));
        }
      }
      close() {
        this.closed = true;
        this.readyState = 3;
      }
    }
    let hangingWs: HangingLiveWebSocket | null = null;
    const hangingAgent = new GeminiLiveVoiceAgent(() => {
      hangingWs = new HangingLiveWebSocket();
      queueMicrotask(() => hangingWs!.emit('open'));
      return hangingWs as unknown as WebSocket;
    });

    const pendingTurn = hangingAgent.sendAudioTurn({
      pcm16k: Buffer.alloc(3200, 1),
      options: {
        apiKey: 'AIzaTestKey123456',
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        voice: 'Aoede',
        systemInstruction: 'Speak casually.',
        allowMemoryWrite: false,
        enableAsyncCodingTasks: false
      },
      onToolCall: async () => ({ ok: true })
    });

    // Wait briefly for setupComplete & activeTurn registration
    await new Promise((r) => setTimeout(r, 20));
    expect(hangingAgent.interruptActiveTurn()).toBe(true);
    expect(hangingWs!.closed).toBe(true);
    await expect(pendingTurn).rejects.toThrow(/interrupted by user barge-in/i);
    agent.reset();
  });

  test('BridgeOrchestrator detects user barge-in, clears queued TX, and produces barge-in notice', async () => {
    const { orchestrator, logs, cleanup } = await createSoulTestApp();
    try {
      const internal = orchestrator as unknown as {
        zello: ZelloBridgeClient;
        txQueue: Array<{ originalText: string }>;
        processingTx: boolean;
        currentTxText: string | null;
        consumeBargeInNotice: (speaker: string) => string | undefined;
      };

      let interruptCalled = 0;
      internal.zello.interruptBroadcast = () => {
        interruptCalled += 1;
        return true;
      };
      internal.processingTx = true;
      internal.currentTxText = 'Jadi begini penjelasan panjang tentang konfigurasi server';
      internal.txQueue.push({ originalText: 'Kalimat lanjutan kedua yang harus batal.' });

      internal.zello.emit('rx_change', 'randhy');

      expect(interruptCalled).toBe(1);
      expect(internal.txQueue).toHaveLength(0);
      expect(
        logs
          .list(10)
          .some(
            (entry) =>
              entry.sender === 'Barge-In' &&
              entry.textContent.includes('randhy') &&
              entry.textContent.includes('penjelasan panjang')
          )
      ).toBe(true);

      const notice = internal.consumeBargeInNotice('randhy');
      expect(notice).toBeDefined();
      expect(notice).toContain('[Barge-In Notice:');
      expect(notice).toContain('penjelasan panjang');
      // Notice is consumed once
      expect(internal.consumeBargeInNotice('randhy')).toBeUndefined();
    } finally {
      await cleanup();
    }
  });

  test('stitches multi-chunk replies into ONE continuous Zello PTT broadcast and keeps Gemini Live unsplit', async () => {
    const { orchestrator, settings, cleanup } = await createSoulTestApp();
    try {
      const internal = orchestrator as unknown as {
        zello: ZelloBridgeClient;
        txQueue: Array<{ chunks: string[] }>;
        enqueueOutboundTts: (direction: string, sender: string, text: string) => boolean;
        drainTxQueue: () => Promise<void>;
        synthesize: (text: string) => Promise<{ audioBuffer: Buffer; contentType: string; latencyMs: number }>;
      };

      // 1) Google Gemini Live keeps a 900-char reply as 1 single unsplit TTS turn
      settings.saveTts({
        provider: 'google_gemini_live',
        maxChunkChars: 450
      });
      let broadcastCalls = 0;
      let broadcastedFrameCounts: number[] = [];
      let synthCalls: string[] = [];

      internal.synthesize = async (chunkText: string) => {
        synthCalls.push(chunkText);
        // 120ms of valid 16kHz 16-bit mono WAV audio
        return {
          audioBuffer: pcm16MonoToWav(Buffer.alloc(3840, 0), 16000),
          contentType: 'audio/wav',
          latencyMs: 50
        };
      };
      internal.zello.broadcastOpusFrames = async (frames: Buffer[], frameSizeMs = 60) => {
        broadcastCalls += 1;
        broadcastedFrameCounts.push(frames.length);
        return frames.length * frameSizeMs;
      };

      const longReply = `${'Ini kalimat penjelasan pertama tentang wisata alam di Barabai Kalimantan Selatan. '.repeat(10)}Selesai.`;
      expect(longReply.length).toBeGreaterThan(700);
      internal.enqueueOutboundTts('agy_to_zello', 'Antigravity CLI', longReply);
      await new Promise((r) => setTimeout(r, 150));

      expect(synthCalls).toHaveLength(1);
      expect(broadcastCalls).toBe(1);

      // 2) Standard provider (e.g. qwen with maxChunkChars=120) splits TTS into multiple chunks
      //    but stitches their PCM and broadcasts in ONE single continuous PTT hold!
      settings.saveTts({
        provider: 'qwen',
        maxChunkChars: 120
      });
      broadcastCalls = 0;
      broadcastedFrameCounts = [];
      synthCalls = [];

      const multiChunkReply =
        'Kalimat pertama cukup panjang untuk melewati batas seratus dua puluh karakter pada chunk pertama. Kalimat kedua juga panjang supaya terpecah menjadi chunk kedua yang berbeda. Kalimat ketiga penutup.';
      internal.enqueueOutboundTts('agy_to_zello', 'Antigravity CLI', multiChunkReply);
      await new Promise((r) => setTimeout(r, 250));

      expect(synthCalls.length).toBeGreaterThanOrEqual(2);
      expect(broadcastCalls).toBe(1);
      // Combined audio has > 2 chunks of 120ms + 120ms breath pause + radio FX lead-in/end click
      expect(broadcastedFrameCounts[0]).toBeGreaterThanOrEqual(6);
    } finally {
      await cleanup();
    }
  });

  test('applyRadioFxToPcm16k mixes subtle analog carrier noise and appends end-of-TX click', () => {
    // 250ms silent 16kHz 16-bit mono PCM (4000 samples = 8000 bytes)
    const silentInput = Buffer.alloc(8000, 0);

    // Disabled returns identical buffer untouched
    const bypassed = applyRadioFxToPcm16k(silentInput, { enabled: false });
    expect(bypassed.length).toBe(silentInput.length);
    expect(bypassed.equals(silentInput)).toBe(true);

    // Enabled adds carrier lead-in + end squelch/click tail
    const processed = applyRadioFxToPcm16k(silentInput, {
      enabled: true,
      analogNoiseLevel: 0.18,
      endClickEnabled: true,
      sampleRate: 16000,
      seed: 42
    });
    expect(processed.length).toBeGreaterThan(silentInput.length + 3000);

    // Measure subtle analog noise floor RMS in the middle of the speech region
    let sumSqMid = 0;
    const midStart = 2000;
    const midCount = 1600;
    for (let i = midStart; i < midStart + midCount; i++) {
      const s = processed.readInt16LE(i * 2) / 32768;
      sumSqMid += s * s;
    }
    const midRms = Math.sqrt(sumSqMid / midCount);
    expect(midRms).toBeGreaterThan(0.001);
    expect(midRms).toBeLessThan(0.04); // Subtle, never drowns speech

    // Measure peak in the end-of-TX squelch + PTT click tail
    let tailPeak = 0;
    const totalSamples = processed.length / 2;
    const tailStart = totalSamples - 2700;
    for (let i = tailStart; i < totalSamples; i++) {
      const a = Math.abs(processed.readInt16LE(i * 2) / 32768);
      if (a > tailPeak) tailPeak = a;
    }
    expect(tailPeak).toBeGreaterThan(0.06);
    expect(tailPeak).toBeLessThan(0.6);
  });

  test('GeminiLiveVoiceAgent flushes pre-tool interim acknowledgement audio before tool completes', async () => {
    class PreToolAudioWs extends EventEmitter {
      readyState = 1;
      send(data: string) {
        const parsed = JSON.parse(data) as Record<string, unknown>;
        if (parsed.setup) {
          queueMicrotask(() => this.emit('message', JSON.stringify({ setupComplete: {} })));
          return;
        }
        if (
          parsed.realtimeInput &&
          (parsed.realtimeInput as Record<string, unknown>).audioStreamEnd === true
        ) {
          queueMicrotask(() => {
            // Model speaks natural ack BEFORE calling tool
            this.emit(
              'message',
              JSON.stringify({
                serverContent: {
                  outputTranscription: { text: 'Bentar ya, aku cekin dulu.' },
                  modelTurn: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: 'audio/pcm;rate=24000',
                          data: Buffer.alloc(960, 3).toString('base64')
                        }
                      }
                    ]
                  }
                }
              })
            );
            this.emit(
              'message',
              JSON.stringify({
                toolCall: {
                  functionCalls: [
                    { id: 'c_bg', name: 'run_antigravity_task', args: { task: 'check docker' } }
                  ]
                }
              })
            );
          });
          return;
        }
        if (parsed.toolResponse) {
          queueMicrotask(() => {
            this.emit(
              'message',
              JSON.stringify({
                serverContent: {
                  outputTranscription: { text: 'Oke udah jalan di background ya.' },
                  modelTurn: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: 'audio/pcm;rate=24000',
                          data: Buffer.alloc(960, 5).toString('base64')
                        }
                      }
                    ]
                  },
                  turnComplete: true
                }
              })
            );
          });
        }
      }
      close() {
        this.readyState = 3;
      }
    }

    const agent = new GeminiLiveVoiceAgent(() => {
      const ws = new PreToolAudioWs();
      queueMicrotask(() => ws.emit('open'));
      return ws as unknown as WebSocket;
    });

    const timeline: string[] = [];
    const interimClips: string[] = [];
    const result = await agent.sendAudioTurn({
      pcm16k: Buffer.alloc(3200, 1),
      options: {
        apiKey: 'AIzaTestKey123456',
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        voice: 'Aoede',
        systemInstruction: 'Speak casually.',
        allowMemoryWrite: false,
        enableAsyncCodingTasks: true
      },
      onInterimAudio: (interim) => {
        timeline.push('interim_audio');
        interimClips.push(interim.transcript);
        expect(interim.audioBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      },
      onToolCall: async () => {
        timeline.push('tool_start');
        await new Promise((r) => setTimeout(r, 15));
        timeline.push('tool_end');
        return { ok: true, mode: 'background', jobId: 'job_1' };
      }
    });

    expect(interimClips).toEqual(['Bentar ya, aku cekin dulu.']);
    expect(timeline[0]).toBe('interim_audio');
    expect(timeline[1]).toBe('tool_start');
    expect(result.outputTranscript).toBe('Oke udah jalan di background ya.');
    agent.reset();
  });

});
