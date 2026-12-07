import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { pcm16MonoToWav } from '../src/audio/ffmpeg.js';
import { encodePcm16kToOpusFrames } from '../src/audio/opus.js';
import {
  AcousticMfccSpeakerEmbedder,
  AdaptiveSpeakerEmbedder,
  cosineSimilarity,
  extractPcm16kFromWavIfCompatible,
  normalizeVector,
  trimPcm16k
} from '../src/audio/voice-embedder.js';
import { BridgeOrchestrator, formatVoiceIdentityNotice } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { SettingsStore } from '../src/store/settings.js';
import { VoiceProfileStore } from '../src/store/voice-profiles.js';
import type { VoiceIdentityConfig } from '../src/shared/types.js';

/**
 * Generates deterministic speech-like voiced 16 kHz mono 16-bit PCM using a
 * glottal fundamental + 3 distinct vocal-tract formants with subtle prosody.
 */
function synthesizeVoicePcm(params: {
  f0: number;
  formants: [number, number, number];
  durationSec?: number;
  phaseOffset?: number;
  gain?: number;
}): Buffer {
  const sampleRate = 16000;
  const durationSec = params.durationSec ?? 1.2;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const pcm = Buffer.alloc(totalSamples * 2);
  const phaseOffset = params.phaseOffset ?? 0;
  const gain = params.gain ?? 0.65;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const envelope = 0.75 + 0.25 * Math.sin(2 * Math.PI * 3.2 * t + phaseOffset);
    const vibrato = 1 + 0.015 * Math.sin(2 * Math.PI * 5.0 * t + phaseOffset);
    const f0 = params.f0 * vibrato;
    const [f1, f2, f3] = params.formants;

    const signal =
      0.42 * Math.sin(2 * Math.PI * f0 * t + phaseOffset) +
      0.24 * Math.sin(2 * Math.PI * 2 * f0 * t + phaseOffset * 0.5) +
      0.34 * Math.sin(2 * Math.PI * f1 * t + phaseOffset) +
      0.22 * Math.sin(2 * Math.PI * f2 * t + phaseOffset * 1.3) +
      0.12 * Math.sin(2 * Math.PI * f3 * t + phaseOffset * 0.7);

    const sample = Math.max(-1, Math.min(1, signal * envelope * gain * 0.65));
    pcm.writeInt16LE(Math.round(sample * 32767), i * 2);
  }
  return pcm;
}

function buildMultipartPayload(fields: Array<{ name: string; value: string }>, file?: {
  fieldName: string;
  fileName: string;
  contentType: string;
  buffer: Buffer;
}) {
  const boundary = '----MuseZelloVoiceTestBoundary7MA4YWxkTrZu0gW';
  const chunks: Buffer[] = [];
  for (const field of fields) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${field.name}"\r\n\r\n${field.value}\r\n`,
        'utf8'
      )
    );
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.fileName}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
        'utf8'
      )
    );
    chunks.push(file.buffer);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks)
  };
}

async function createVoiceTestHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-voice-'));
  const db = await initDatabase(tmpDir, 'test.sqlite');
  const appSecret = 'voice-identity-test-secret-0123456789abcdef';
  const settings = new SettingsStore(db, appSecret);
  const logs = new ActivityLogStore(db);
  const voiceProfiles = new VoiceProfileStore(db, tmpDir);
  const embedder = new AdaptiveSpeakerEmbedder(tmpDir, { preferOnnx: false });
  const orchestrator = new BridgeOrchestrator(
    settings,
    logs,
    tmpDir,
    undefined,
    undefined,
    undefined,
    undefined,
    voiceProfiles,
    embedder
  );
  const app = await buildServer({
    env: {
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      adminPassword: 'voice-admin-password-123',
      appSecret,
      cookieSecure: false,
      isProd: false,
      trustProxy: true
    },
    settings,
    logs,
    voiceProfiles,
    orchestrator
  });

  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { password: 'voice-admin-password-123' }
  });
  const cookieHeader = String(loginRes.headers['set-cookie']).split(';')[0];

  const cleanup = async () => {
    orchestrator.stop();
    await app.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return { tmpDir, db, settings, logs, voiceProfiles, embedder, orchestrator, app, cookieHeader, cleanup };
}

describe('Voice Identity & Auto-Capture Unknown Speakers', () => {
  test('extracts normalized acoustic MFCC voiceprints and separates same vs distinct speakers', async () => {
    const embedder = new AcousticMfccSpeakerEmbedder();
    const speakerA1 = synthesizeVoicePcm({ f0: 112, formants: [460, 1250, 2350], phaseOffset: 0.1 });
    const speakerA2 = synthesizeVoicePcm({
      f0: 114,
      formants: [470, 1270, 2380],
      phaseOffset: 1.7,
      gain: 0.5
    });
    const speakerB = synthesizeVoicePcm({ f0: 275, formants: [860, 2450, 3600], phaseOffset: 0.4 });

    const vecA1 = await embedder.extractEmbedding(speakerA1);
    const vecA2 = await embedder.extractEmbedding(speakerA2);
    const vecB = await embedder.extractEmbedding(speakerB);

    expect(vecA1.length).toBe(embedder.dimension);
    const normA1 = Math.sqrt(vecA1.reduce((acc, v) => acc + v * v, 0));
    expect(normA1).toBeCloseTo(1, 4);

    const sameScore = cosineSimilarity(vecA1, vecA2);
    const diffScore = cosineSimilarity(vecA1, vecB);
    expect(sameScore).toBeGreaterThan(0.88);
    expect(diffScore).toBeLessThan(0.55);
    expect(sameScore - diffScore).toBeGreaterThan(0.35);

    // Check WAV round-trip fast-path and sample duration cap
    const longPcm = Buffer.alloc(16000 * 2 * 12);
    expect(trimPcm16k(longPcm, 8).length).toBe(16000 * 2 * 8);
    const wav = pcm16MonoToWav(speakerA1, 16000);
    const extractedPcm = extractPcm16kFromWavIfCompatible(wav);
    expect(extractedPcm).not.toBeNull();
    expect(extractedPcm!.length).toBe(speakerA1.length);
  });

  test('auto-captures unknown speakers, clusters recurring voices, and prunes oldest WAV samples', async () => {
    const { voiceProfiles, cleanup } = await createVoiceTestHarness();
    try {
      const cfg: VoiceIdentityConfig = {
        enabled: true,
        autoCaptureUnknown: true,
        matchThreshold: 0.78,
        clusterThreshold: 0.65,
        maxUnknownProfiles: 3,
        enforceOwnerOnlyCommands: false
      };
      const engine = 'Acoustic MFCC Voiceprint' as const;

      const makeVec = (axis: number, jitter = 0) => {
        const arr = new Array<number>(16).fill(0);
        arr[axis] = 1;
        arr[(axis + 1) % 16] = jitter;
        return normalizeVector(arr);
      };
      const sampleWav = pcm16MonoToWav(
        synthesizeVoicePcm({ f0: 150, formants: [500, 1500, 2600], durationSec: 0.5 }),
        16000
      );

      // 1st unknown voice creates Unknown Speaker #1
      const first = voiceProfiles.matchAndOptionalCapture(makeVec(0), sampleWav, cfg, engine);
      expect(first.matched).toBe(false);
      expect(first.isNewUnknown).toBe(true);
      expect(first.name).toBe('Unknown Speaker #1');
      expect(first.role).toBe('unknown');
      const firstSamplePath = voiceProfiles.getSamplePath(first.profileId!);
      expect(firstSamplePath).not.toBeNull();
      expect(fs.existsSync(firstSamplePath!)).toBe(true);

      // Recurring voice close to Unknown Speaker #1 (cos ~0.95 >= 0.65 clusterThreshold,
      // simulate below matchThreshold by checking clusterThreshold path with cos ~0.71)
      const clusterProbe = normalizeVector([0.71, 0.70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      const clustered = voiceProfiles.matchAndOptionalCapture(clusterProbe, sampleWav, cfg, engine);
      expect(clustered.matched).toBe(true);
      expect(clustered.isNewUnknown).toBe(false);
      expect(clustered.profileId).toBe(first.profileId);
      expect(voiceProfiles.getSummaryById(first.profileId!)?.sampleCount).toBe(2);

      // Force Unknown Speaker #1 to have the oldest timestamp so it is pruned first
      await new Promise((r) => setTimeout(r, 15));
      const second = voiceProfiles.matchAndOptionalCapture(makeVec(4), sampleWav, cfg, engine);
      expect(second.name).toBe('Unknown Speaker #2');

      await new Promise((r) => setTimeout(r, 15));
      const third = voiceProfiles.matchAndOptionalCapture(makeVec(8), sampleWav, cfg, engine);
      expect(third.name).toBe('Unknown Speaker #3');

      expect(voiceProfiles.list().length).toBe(3);

      // 4th distinct unknown voice exceeds maxUnknownProfiles=3 -> prunes Unknown Speaker #1 and deletes its WAV
      await new Promise((r) => setTimeout(r, 15));
      const fourth = voiceProfiles.matchAndOptionalCapture(makeVec(12), sampleWav, cfg, engine);
      expect(fourth.name).toBe('Unknown Speaker #4');

      const remaining = voiceProfiles.list();
      expect(remaining.length).toBe(3);
      expect(remaining.some((p) => p.id === first.profileId)).toBe(false);
      expect(fs.existsSync(firstSamplePath!)).toBe(false);
    } finally {
      await cleanup();
    }
  });

  test('supports labeling unknown profiles and merging into an existing owner profile with WAV cleanup', async () => {
    const { voiceProfiles, cleanup } = await createVoiceTestHarness();
    try {
      const sampleWav = pcm16MonoToWav(
        synthesizeVoicePcm({ f0: 130, formants: [480, 1400, 2400], durationSec: 0.4 }),
        16000
      );
      const owner = voiceProfiles.enrollNew({
        name: 'Randhy',
        role: 'owner',
        embedding: normalizeVector([1, 0, 0, 0]),
        sampleWav
      });
      const unk1 = voiceProfiles.enrollNew({
        name: 'Unknown Speaker #1',
        role: 'unknown',
        embedding: normalizeVector([0, 1, 0, 0]),
        sampleWav
      });
      const unk2 = voiceProfiles.enrollNew({
        name: 'Unknown Speaker #2',
        role: 'unknown',
        embedding: normalizeVector([0.9, 0.4, 0, 0]),
        sampleWav
      });

      const unk2SamplePath = voiceProfiles.getSamplePath(unk2.id);
      expect(unk2SamplePath).not.toBeNull();
      expect(fs.existsSync(unk2SamplePath!)).toBe(true);

      // Label Unknown Speaker #1 -> Atika (member)
      const labeled = voiceProfiles.update(unk1.id, { name: 'Atika', role: 'member' });
      expect(labeled.name).toBe('Atika');
      expect(labeled.role).toBe('member');

      // Merge Unknown Speaker #2 into Owner (Randhy)
      const merged = voiceProfiles.merge(unk2.id, owner.id);
      expect(merged.id).toBe(owner.id);
      expect(merged.sampleCount).toBe(2);
      expect(voiceProfiles.getById(unk2.id)).toBeNull();
      expect(fs.existsSync(unk2SamplePath!)).toBe(false);
      expect(voiceProfiles.getSamplePath(owner.id)).not.toBeNull();
    } finally {
      await cleanup();
    }
  });

  test('runs voice identification in parallel with STT, injects identity & owner-only policy notice, and survives embedder errors', async () => {
    const { settings, logs, voiceProfiles, orchestrator, cleanup } = await createVoiceTestHarness();
    try {
      // Check formatVoiceIdentityNotice directly
      const memberNotice = formatVoiceIdentityNotice(
        {
          matched: true,
          profileId: 2,
          name: 'Atika',
          role: 'member',
          score: 0.873,
          isNewUnknown: false,
          engine: 'Acoustic MFCC Voiceprint'
        },
        true
      );
      expect(memberNotice).toContain('[Voice Identity: Atika | Role: member | Confidence: 87%]');
      expect(memberNotice).toContain('[Access Policy: Non-owner speaker.');

      const ownerNotice = formatVoiceIdentityNotice(
        {
          matched: true,
          profileId: 1,
          name: 'Randhy',
          role: 'owner',
          score: 0.94,
          isNewUnknown: false,
          engine: 'Acoustic MFCC Voiceprint'
        },
        true
      );
      expect(ownerNotice).toContain('[Voice Identity: Randhy | Role: owner | Confidence: 94%]');
      expect(ownerNotice).not.toContain('[Access Policy:');

      // Enable Antigravity pipeline mode + Voice Identity + Owner-only policy
      settings.saveAntigravity({
        enabled: true,
        voiceMode: 'pipeline',
        endpoint: 'http://127.0.0.1:8787/v1/chat',
        bridgeSecret: 'test-bridge-secret'
      });
      settings.saveVoiceIdentity({
        enabled: true,
        autoCaptureUnknown: true,
        matchThreshold: 0.72,
        clusterThreshold: 0.65,
        maxUnknownProfiles: 15,
        enforceOwnerOnlyCommands: true
      });

      const ownerPcm = synthesizeVoicePcm({ f0: 112, formants: [460, 1250, 2350], durationSec: 1.0 });
      const memberPcm = synthesizeVoicePcm({ f0: 270, formants: [840, 2400, 3550], durationSec: 1.0 });
      await orchestrator.enrollVoiceProfile({
        audioBuffer: pcm16MonoToWav(ownerPcm, 16000),
        name: 'Randhy',
        role: 'owner'
      });
      await orchestrator.enrollVoiceProfile({
        audioBuffer: pcm16MonoToWav(memberPcm, 16000),
        name: 'Atika',
        role: 'member'
      });

      const forwardedPrompts: Array<{ text: string; sender: string }> = [];
      let sttStartedAt = 0;
      let embedStartedAt = 0;

      const orchAny = orchestrator as unknown as {
        transcribe: (...args: unknown[]) => Promise<{ text: string; latencyMs: number }>;
        voiceEmbedder: {
          extractWithEngine: (pcm: Buffer) => Promise<{ embedding: number[]; engine: string }>;
        };
        antigravityClient: {
          sendMessageStream: (req: { text: string; sender: string }) => Promise<{
            reply: string;
            conversationId: string | null;
            latencyMs: number;
          }>;
        };
        enqueueOutboundTts: (...args: unknown[]) => boolean;
      };

      const realExtract = orchAny.voiceEmbedder.extractWithEngine.bind(orchAny.voiceEmbedder);
      orchAny.voiceEmbedder.extractWithEngine = async (pcm: Buffer) => {
        embedStartedAt = Date.now();
        await new Promise((r) => setTimeout(r, 35));
        return realExtract(pcm);
      };
      orchAny.transcribe = async () => {
        sttStartedAt = Date.now();
        await new Promise((r) => setTimeout(r, 40));
        return { text: 'Cek status server dong', latencyMs: 40 };
      };
      orchAny.antigravityClient.sendMessageStream = async (req) => {
        forwardedPrompts.push({ text: req.text, sender: req.sender });
        return { reply: '', conversationId: 'conv-1', latencyMs: 12 };
      };
      orchAny.enqueueOutboundTts = () => false;

      // 1) Member speaks -> parallel execution + Access Policy injected + sender enriched
      const memberPackets = encodePcm16kToOpusFrames(memberPcm, 60);
      orchestrator.zello.emit('audio_stream', {
        streamId: 101,
        from: 'randhy_zello',
        sampleRate: 16000,
        durationMs: 1000,
        packets: memberPackets
      });
      await new Promise((r) => setTimeout(r, 200));

      expect(Math.abs(sttStartedAt - embedStartedAt)).toBeLessThan(25);
      expect(forwardedPrompts.length).toBe(1);
      expect(forwardedPrompts[0].sender).toBe('randhy_zello (Atika)');
      expect(forwardedPrompts[0].text).toContain('[Voice Identity: Atika | Role: member');
      expect(forwardedPrompts[0].text).toContain('[Access Policy: Non-owner speaker.');
      expect(forwardedPrompts[0].text).toContain('Cek status server dong');

      const latestInboundLog = logs.list(10).find((l) => l.direction === 'zello_to_agy');
      expect(latestInboundLog?.sender).toBe('randhy_zello (Atika)');

      // 2) Owner speaks -> no Access Policy restriction
      const ownerPackets = encodePcm16kToOpusFrames(ownerPcm, 60);
      orchestrator.zello.emit('audio_stream', {
        streamId: 102,
        from: 'randhy_zello',
        sampleRate: 16000,
        durationMs: 1000,
        packets: ownerPackets
      });
      await new Promise((r) => setTimeout(r, 200));

      expect(forwardedPrompts.length).toBe(2);
      expect(forwardedPrompts[1].sender).toBe('randhy_zello (Randhy)');
      expect(forwardedPrompts[1].text).toContain('[Voice Identity: Randhy | Role: owner');
      expect(forwardedPrompts[1].text).not.toContain('[Access Policy:');

      // 3) If voice embedder throws, STT must still succeed without breaking pipeline
      orchAny.voiceEmbedder.extractWithEngine = async () => {
        throw new Error('Simulated embedder failure');
      };
      orchestrator.zello.emit('audio_stream', {
        streamId: 103,
        from: 'randhy_zello',
        sampleRate: 16000,
        durationMs: 1000,
        packets: ownerPackets
      });
      await new Promise((r) => setTimeout(r, 200));

      expect(forwardedPrompts.length).toBe(3);
      expect(forwardedPrompts[2].sender).toBe('randhy_zello');
      expect(forwardedPrompts[2].text).toBe('Cek status server dong');
      expect(voiceProfiles.list().length).toBe(2);
    } finally {
      await cleanup();
    }
  });

  test('enforces auth and supports full HTTP CRUD, enroll, identify, merge, and sample playback', async () => {
    const { app, cookieHeader, cleanup } = await createVoiceTestHarness();
    try {
      // Unauthenticated requests must be rejected with 401
      const unauthGet = await app.inject({ method: 'GET', url: '/api/voice-profiles' });
      expect(unauthGet.statusCode).toBe(401);

      const unauthConfig = await app.inject({
        method: 'PUT',
        url: '/api/config/voice-identity',
        payload: {
          enabled: true,
          autoCaptureUnknown: true,
          matchThreshold: 0.72,
          clusterThreshold: 0.65,
          maxUnknownProfiles: 15,
          enforceOwnerOnlyCommands: false
        }
      });
      expect(unauthConfig.statusCode).toBe(401);

      const unauthDelete = await app.inject({ method: 'DELETE', url: '/api/voice-profiles/1' });
      expect(unauthDelete.statusCode).toBe(401);

      // Update Voice Identity config
      const cfgRes = await app.inject({
        method: 'PUT',
        url: '/api/config/voice-identity',
        headers: { cookie: cookieHeader },
        payload: {
          enabled: true,
          autoCaptureUnknown: true,
          matchThreshold: 0.74,
          clusterThreshold: 0.66,
          maxUnknownProfiles: 12,
          enforceOwnerOnlyCommands: true
        }
      });
      expect(cfgRes.statusCode).toBe(200);
      expect(cfgRes.json().voiceIdentity).toEqual({
        enabled: true,
        autoCaptureUnknown: true,
        matchThreshold: 0.74,
        clusterThreshold: 0.66,
        maxUnknownProfiles: 12,
        enforceOwnerOnlyCommands: true
      });

      // Enroll speaker #1 via multipart WAV
      const speaker1Wav = pcm16MonoToWav(
        synthesizeVoicePcm({ f0: 115, formants: [465, 1280, 2360], durationSec: 1.0 }),
        16000
      );
      const enrollForm1 = buildMultipartPayload(
        [
          { name: 'name', value: 'Randhy' },
          { name: 'role', value: 'owner' }
        ],
        {
          fieldName: 'file',
          fileName: 'randhy.wav',
          contentType: 'audio/wav',
          buffer: speaker1Wav
        }
      );
      const enrollRes1 = await app.inject({
        method: 'POST',
        url: '/api/voice-profiles/enroll',
        headers: { cookie: cookieHeader, 'content-type': enrollForm1.contentType },
        payload: enrollForm1.body
      });
      expect(enrollRes1.statusCode).toBe(200);
      const enrolled1 = enrollRes1.json();
      expect(enrolled1.profile.name).toBe('Randhy');
      expect(enrolled1.profile.role).toBe('owner');
      expect(enrolled1.profile.hasSampleAudio).toBe(true);
      expect(enrolled1.engine).toBe('Acoustic MFCC Voiceprint');

      // Enroll speaker #2 (unknown) to test PATCH and merge
      const speaker2Wav = pcm16MonoToWav(
        synthesizeVoicePcm({ f0: 265, formants: [820, 2380, 3500], durationSec: 1.0 }),
        16000
      );
      const enrollForm2 = buildMultipartPayload(
        [
          { name: 'name', value: 'Unknown Speaker #1' },
          { name: 'role', value: 'unknown' }
        ],
        {
          fieldName: 'file',
          fileName: 'unk1.wav',
          contentType: 'audio/wav',
          buffer: speaker2Wav
        }
      );
      const enrollRes2 = await app.inject({
        method: 'POST',
        url: '/api/voice-profiles/enroll',
        headers: { cookie: cookieHeader, 'content-type': enrollForm2.contentType },
        payload: enrollForm2.body
      });
      expect(enrollRes2.statusCode).toBe(200);
      const profile2Id = enrollRes2.json().profile.id as number;

      // GET /api/voice-profiles
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/voice-profiles',
        headers: { cookie: cookieHeader }
      });
      expect(listRes.statusCode).toBe(200);
      const listJson = listRes.json();
      expect(listJson.profiles.length).toBe(2);
      expect(listJson.engine).toBe('Acoustic MFCC Voiceprint');
      expect(listJson.config.enabled).toBe(true);

      // GET /api/voice-profiles/:id/sample returns audio/wav
      const sampleRes = await app.inject({
        method: 'GET',
        url: `/api/voice-profiles/${enrolled1.profile.id}/sample`,
        headers: { cookie: cookieHeader }
      });
      expect(sampleRes.statusCode).toBe(200);
      expect(sampleRes.headers['content-type']).toBe('audio/wav');
      expect(sampleRes.rawPayload.subarray(0, 4).toString('ascii')).toBe('RIFF');

      // POST /api/voice-profiles/identify matches Randhy without mutating sampleCount
      const probeWav = pcm16MonoToWav(
        synthesizeVoicePcm({ f0: 117, formants: [472, 1295, 2380], durationSec: 1.0, phaseOffset: 0.9 }),
        16000
      );
      const identifyForm = buildMultipartPayload([], {
        fieldName: 'file',
        fileName: 'probe.wav',
        contentType: 'audio/wav',
        buffer: probeWav
      });
      const idRes = await app.inject({
        method: 'POST',
        url: '/api/voice-profiles/identify',
        headers: { cookie: cookieHeader, 'content-type': identifyForm.contentType },
        payload: identifyForm.body
      });
      expect(idRes.statusCode).toBe(200);
      const idJson = idRes.json();
      expect(idJson.matched).toBe(true);
      expect(idJson.name).toBe('Randhy');
      expect(idJson.role).toBe('owner');
      expect(idJson.score).toBeGreaterThan(0.74);

      // PATCH /api/voice-profiles/:id renames & updates role
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/voice-profiles/${profile2Id}`,
        headers: { cookie: cookieHeader },
        payload: { name: 'Atika', role: 'member' }
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json().profile.name).toBe('Atika');
      expect(patchRes.json().profile.role).toBe('member');

      // POST /api/voice-profiles/:id/merge merges profile2 into profile1
      const mergeRes = await app.inject({
        method: 'POST',
        url: `/api/voice-profiles/${profile2Id}/merge`,
        headers: { cookie: cookieHeader },
        payload: { targetProfileId: enrolled1.profile.id }
      });
      expect(mergeRes.statusCode).toBe(200);
      expect(mergeRes.json().profile.sampleCount).toBe(2);

      // DELETE /api/voice-profiles/:id removes profile and its sample WAV
      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/voice-profiles/${enrolled1.profile.id}`,
        headers: { cookie: cookieHeader }
      });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.json().ok).toBe(true);

      const sampleAfterDel = await app.inject({
        method: 'GET',
        url: `/api/voice-profiles/${enrolled1.profile.id}/sample`,
        headers: { cookie: cookieHeader }
      });
      expect(sampleAfterDel.statusCode).toBe(404);
    } finally {
      await cleanup();
    }
  });
});
