import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pcm16MonoToWav } from '../src/audio/ffmpeg.js';
import {
  decodeOpusPacketsToPcm,
  decodeZelloCodecHeader,
  encodePcm16kToOpusFrames,
  encodeZelloCodecHeader
} from '../src/audio/opus.js';
import { chunkTextForTts, sanitizeTextForTts } from '../src/audio/sanitizer.js';
import { normalizeWhatsAppJid } from '../src/bridges/whatsapp/baileys.js';
import {
  MUSE_BOT_JID,
  applyBotMessageHKDF,
  buildWasaEncryptedMessage,
  decryptBotMsMsg,
  decodeWasaRootSecretFromSyncActionData,
  encodeLengthDelimitedField,
  encodeVarint,
  extractTextFromBotProtobuf,
  hkdfSha256
} from '../src/bridges/whatsapp/wasa.js';
import crypto from 'node:crypto';
import { proto } from '@whiskeysockets/baileys';
import { packZelloAudioPacket, unpackZelloAudioPacket } from '../src/bridges/zello/protocol.js';
import { BridgeOrchestrator } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import type { ServerEnv } from '../src/server/env.js';
import { decryptSecret, encryptSecret, maskSecret } from '../src/store/crypto.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { SettingsStore } from '../src/store/settings.js';

describe('Crypto & Secret Masking', () => {
  const secret = 'test-app-secret-with-plenty-of-entropy-123456';

  test('encrypts and decrypts secrets round-trip', () => {
    const plain = 'gsk_1234567890abcdef9a2f';
    const enc = encryptSecret(plain, secret);
    expect(enc).not.toBe(plain);
    expect(enc.startsWith('enc:v1:')).toBe(true);
    expect(decryptSecret(enc, secret)).toBe(plain);
  });

  test('masks API keys and PEM private keys safely', () => {
    expect(maskSecret('')).toEqual({ configured: false, masked: '' });
    expect(maskSecret('gsk_1234567890abcdef9a2f')).toEqual({
      configured: true,
      masked: 'gsk_...9a2f'
    });
    expect(maskSecret('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----')).toEqual({
      configured: true,
      masked: 'PEM Private Key (configured)'
    });
  });
});

describe('Text Sanitizer & Chunker', () => {
  test('strips markdown, links, code blocks, and emojis', () => {
    const raw = '## Halo **Budi**\nCek [dokumen](https://example.com/a) dan https://test.io/x\n```js\nconsole.log(1)\n```\nSiap! 🚀';
    const cleaned = sanitizeTextForTts(raw, { stripEmoji: true });
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('https://');
    expect(cleaned).not.toContain('🚀');
    expect(cleaned).toContain('Halo Budi');
    expect(cleaned).toContain('dokumen');
    expect(cleaned).toContain('blok kode');
  });

  test('splits long text into bounded sentence chunks', () => {
    const text = 'Kalimat pertama cukup panjang untuk menguji pemotongan. Kalimat kedua juga cukup panjang untuk menguji batas karakter. Kalimat ketiga melengkapi pengujian ini.';
    const chunks = chunkTextForTts(text, 90);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(90);
    }
  });
});

describe('Zello Protocol & Opus Pipeline', () => {
  test('encodes and decodes Zello codec header', () => {
    const b64 = encodeZelloCodecHeader({ sampleRate: 16000, framesPerPacket: 1, frameSizeMs: 60 });
    expect(decodeZelloCodecHeader(b64)).toEqual({
      sampleRate: 16000,
      framesPerPacket: 1,
      frameSizeMs: 60
    });
  });

  test('packs and unpacks binary Zello audio packets', () => {
    const payload = Buffer.from([1, 2, 3, 4, 5]);
    const packed = packZelloAudioPacket(42, 7, payload);
    const unpacked = unpackZelloAudioPacket(packed);
    expect(unpacked).not.toBeNull();
    expect(unpacked!.streamId).toBe(42);
    expect(unpacked!.packetId).toBe(7);
    expect(Buffer.compare(unpacked!.payload, payload)).toBe(0);
  });

  test('encodes PCM 16kHz to Opus frames and decodes back to WAV', () => {
    // 120ms of silence/tone at 16kHz mono 16-bit = 1920 samples = 3840 bytes
    const pcm = Buffer.alloc(3840);
    const frames = encodePcm16kToOpusFrames(pcm, 60);
    expect(frames.length).toBe(2);
    const decoded = decodeOpusPacketsToPcm(frames, 16000);
    expect(decoded.length).toBe(3840);
    const wav = pcm16MonoToWav(decoded, 16000);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.length).toBe(44 + decoded.length);
  });
});

describe('WhatsApp JID Normalization', () => {
  test('normalizes Indonesian phone numbers and Baileys device JIDs', () => {
    expect(normalizeWhatsAppJid('081234567890')).toBe('6281234567890@s.whatsapp.net');
    expect(normalizeWhatsAppJid('+62 812-3456-7890')).toBe('6281234567890@s.whatsapp.net');
    expect(normalizeWhatsAppJid('6281234567890:14@s.whatsapp.net')).toBe('6281234567890@s.whatsapp.net');
  });
});

describe('WASA / Meta Muse (@bot) Crypto & Protobuf', () => {
  test('decodes wasaRootSecretAction field 89 from raw SyncActionData', () => {
    const secret = crypto.randomBytes(32);
    const entry = Buffer.concat([
      encodeLengthDelimitedField(1, Buffer.from('ROOT_MSG_ID_1')),
      encodeLengthDelimitedField(2, secret),
      Buffer.concat([encodeVarint((3 << 3) | 0), encodeVarint(42)]),
      Buffer.concat([encodeVarint((4 << 3) | 0), encodeVarint(1)])
    ]);
    const wasaAction = encodeLengthDelimitedField(1, entry);
    const syncActionValue = encodeLengthDelimitedField(89, wasaAction);
    const index = Buffer.from(JSON.stringify(['wasa_root_secret', MUSE_BOT_JID]));
    const syncActionData = Buffer.concat([
      encodeLengthDelimitedField(1, index),
      encodeLengthDelimitedField(2, syncActionValue)
    ]);

    const parsed = decodeWasaRootSecretFromSyncActionData(syncActionData);
    expect(parsed).not.toBeNull();
    expect(parsed!.index[1]).toBe(MUSE_BOT_JID);
    expect(parsed!.entries.length).toBe(1);
    expect(parsed!.entries[0].id).toBe('ROOT_MSG_ID_1');
    expect(parsed!.entries[0].active).toBe(true);
    expect(parsed!.entries[0].epoch).toBe(42);
    expect(Buffer.compare(parsed!.entries[0].rootSecret, secret)).toBe(0);
  });

  test('encrypts WASA outbound message and decrypts incoming msmsg reply', () => {
    const rootSecret = crypto.randomBytes(32);
    const ownLid = '123456789@lid';
    const msgId = '3EB0TESTMSGID';

    const wrapped = buildWasaEncryptedMessage({
      botJid: MUSE_BOT_JID,
      ownLid,
      msgId,
      rootId: 'ROOT_1',
      rootSecret,
      innerMessage: { conversation: 'Halo Nadia' }
    });

    expect(wrapped.secretEncryptedMessage?.targetMessageKey?.id).toBe('ROOT_1');
    expect(wrapped.secretEncryptedMessage?.targetMessageKey?.remoteJid).toBe(MUSE_BOT_JID);
    expect(wrapped.secretEncryptedMessage?.encIv?.length).toBe(12);

    // Simulate incoming msmsg reply from Nadia encrypted with messageSecret
    const msgSecret = crypto.randomBytes(32);
    const replyId = 'BOT_REPLY_001';
    const replyPlain = Buffer.from(proto.Message.encode({ conversation: 'Halo juga!' }).finish());
    const decKey = hkdfSha256(
      applyBotMessageHKDF(msgSecret),
      Buffer.from(`${replyId}${ownLid}${MUSE_BOT_JID}`, 'utf8'),
      32
    );
    const iv = crypto.randomBytes(12);
    const aad = Buffer.concat([Buffer.from(replyId), Buffer.from([0]), Buffer.from(MUSE_BOT_JID)]);
    const cipher = crypto.createCipheriv('aes-256-gcm', decKey, iv);
    cipher.setAAD(aad);
    const ct = Buffer.concat([cipher.update(replyPlain), cipher.final(), cipher.getAuthTag()]);
    const msMsgBuf = Buffer.concat([
      encodeLengthDelimitedField(2, iv),
      encodeLengthDelimitedField(3, ct)
    ]);

    const decrypted = decryptBotMsMsg({
      encBytes: msMsgBuf,
      messageSecret: msgSecret,
      decryptMessageId: replyId,
      targetSenderJid: ownLid,
      botJid: MUSE_BOT_JID
    });
    const decoded = proto.Message.decode(decrypted);
    expect(decoded.conversation).toBe('Halo juga!');
  });

  test('extracts AIRichResponseMessage (field 97 -> 2 -> 3) inside protocolMessage editedMessage', () => {
    const subMsg = encodeLengthDelimitedField(3, Buffer.from('Halo Sayang, suara sudah masuk!'));
    const richResp = encodeLengthDelimitedField(2, subMsg);
    const innerEditedMsg = encodeLengthDelimitedField(97, richResp);
    const protocolMsg = encodeLengthDelimitedField(14, innerEditedMsg);
    const outerMsg = encodeLengthDelimitedField(12, protocolMsg);

    expect(extractTextFromBotProtobuf(outerMsg)).toBe('Halo Sayang, suara sudah masuk!');
  });
});

describe('Server Auth & Encrypted Settings Integration', () => {
  test('enforces authentication and masks stored secrets over HTTP', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-test-'));
    const db = await initDatabase(tmpDir);
    const env: ServerEnv = {
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      adminPassword: 'super-secret-admin-pass',
      appSecret: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      cookieSecure: false,
      isProd: false
    };

    const settings = new SettingsStore(db, env.appSecret);
    const logs = new ActivityLogStore(db);
    const orchestrator = new BridgeOrchestrator(settings, logs, tmpDir);
    const app = await buildServer({ env, settings, logs, orchestrator });

    try {
      // Public health endpoint works without login
      const health = await app.inject({ method: 'GET', url: '/api/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json().status).toBe('ok');

      // Protected config returns 401 when unauthenticated
      const unauth = await app.inject({ method: 'GET', url: '/api/config' });
      expect(unauth.statusCode).toBe(401);

      // Login with wrong password fails
      const badLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'wrong' }
      });
      expect(badLogin.statusCode).toBe(401);

      // Login with valid password returns HttpOnly cookie
      const goodLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: env.adminPassword }
      });
      expect(goodLogin.statusCode).toBe(200);
      const setCookie = goodLogin.headers['set-cookie'];
      expect(setCookie).toBeDefined();
      const cookieHeader = Array.isArray(setCookie) ? setCookie[0].split(';')[0] : String(setCookie).split(';')[0];

      // Save STT key and verify response returns masked preview, never raw key
      const saveRes = await app.inject({
        method: 'PUT',
        url: '/api/config/stt',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'groq',
          apiKey: 'gsk_test_secret_key_9988',
          baseUrl: 'https://api.groq.com/openai/v1',
          model: 'whisper-large-v3-turbo',
          language: 'id',
          prompt: ''
        }
      });
      expect(saveRes.statusCode).toBe(200);
      const savedJson = saveRes.json();
      expect(savedJson.stt.apiKey).toEqual({
        configured: true,
        masked: 'gsk_...9988'
      });
      expect(JSON.stringify(savedJson)).not.toContain('gsk_test_secret_key_9988');

      // Confirm raw DB row does not contain plaintext API key
      const rawRow = db.prepare('SELECT value_json FROM settings WHERE key = ?').get<{ value_json: string }>('stt');
      expect(rawRow?.value_json).not.toContain('gsk_test_secret_key_9988');
      expect(settings.getStt().apiKey).toBe('gsk_test_secret_key_9988');

      const elevenLabsStt = await app.inject({
        method: 'PUT',
        url: '/api/config/stt',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'elevenlabs',
          apiKey: 'elevenlabs_stt_secret_9988',
          baseUrl: 'https://api.elevenlabs.io/v1',
          model: 'scribe_v1',
          language: 'id',
          prompt: ''
        }
      });
      expect(elevenLabsStt.statusCode).toBe(200);
      expect(elevenLabsStt.json().stt.provider).toBe('elevenlabs');
      expect(JSON.stringify(elevenLabsStt.json())).not.toContain('elevenlabs_stt_secret_9988');

      const elevenLabsSttProfile = await app.inject({
        method: 'PUT',
        url: '/api/config/stt',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'elevenlabs',
          apiKey: '',
          baseUrl: 'https://api.elevenlabs.io/v1',
          model: 'scribe_v1',
          language: 'id',
          prompt: ''
        }
      });
      expect(elevenLabsSttProfile.statusCode).toBe(200);
      expect(elevenLabsSttProfile.json().stt.provider).toBe('elevenlabs');
      expect(elevenLabsSttProfile.json().stt.apiKey.configured).toBe(false);

      const elevenLabsTts = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'elevenlabs',
          apiKey: 'elevenlabs_tts_secret_9988',
          baseUrl: 'https://api.elevenlabs.io/v1',
          model: 'eleven_multilingual_v2',
          voice: 'test-voice-id',
          languageType: 'Indonesian',
          maxChunkChars: 450,
          stripEmoji: true
        }
      });
      expect(elevenLabsTts.statusCode).toBe(200);
      expect(elevenLabsTts.json().tts.provider).toBe('elevenlabs');
      expect(elevenLabsTts.json().tts.apiKey).toEqual({
        configured: true,
        masked: 'elev...9988'
      });
      expect(JSON.stringify(elevenLabsTts.json())).not.toContain('elevenlabs_tts_secret_9988');

      const elevenLabsTtsProfile = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'elevenlabs',
          apiKey: '',
          baseUrl: 'https://api.elevenlabs.io/v1',
          model: 'eleven_v3',
          voice: 'test-voice-id',
          languageType: 'id',
          elevenLabsOutputFormat: 'opus_48000_64',
          elevenLabsUseVoiceSettings: true,
          elevenLabsStability: 0.5,
          elevenLabsSimilarityBoost: 0.8,
          elevenLabsStyle: 0.1,
          elevenLabsSpeed: 1.05,
          elevenLabsSpeakerBoost: false,
          maxChunkChars: 450,
          stripEmoji: true
        }
      });
      expect(elevenLabsTtsProfile.statusCode).toBe(200);
      expect(elevenLabsTtsProfile.json().tts.provider).toBe('elevenlabs');
      expect(elevenLabsTtsProfile.json().tts.apiKey.configured).toBe(false);
      expect(elevenLabsTtsProfile.json().tts.elevenLabsOutputFormat).toBe('opus_48000_64');
      expect(elevenLabsTtsProfile.json().tts.elevenLabsUseVoiceSettings).toBe(true);
      expect(elevenLabsTtsProfile.json().tts.elevenLabsStability).toBe(0.5);

      const badElevenLabsUrl = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'elevenlabs',
          baseUrl: 'https://elevenlabs.io/v1',
          model: 'eleven_multilingual_v2',
          voice: 'test-voice-id',
          languageType: 'Auto',
          maxChunkChars: 450,
          stripEmoji: true
        }
      });
      expect(badElevenLabsUrl.statusCode).toBe(400);

      const qwenTtsParams = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'qwen',
          apiKey: 'sk-qwen-secret-1234',
          baseUrl: 'wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/inference',
          model: 'cosyvoice-v2',
          voice: 'longxiaochun_v2',
          languageType: 'Auto',
          qwenFormat: 'wav',
          qwenSampleRate: 16000,
          qwenVolume: 70,
          qwenRate: 1.1,
          qwenPitch: 0.95,
          maxChunkChars: 400,
          stripEmoji: false
        }
      });
      expect(qwenTtsParams.statusCode).toBe(200);
      expect(qwenTtsParams.json().tts.qwenFormat).toBe('wav');
      expect(qwenTtsParams.json().tts.qwenSampleRate).toBe(16000);
      expect(qwenTtsParams.json().tts.qwenVolume).toBe(70);
      expect(qwenTtsParams.json().tts.qwenRate).toBe(1.1);
      expect(qwenTtsParams.json().tts.qwenPitch).toBe(0.95);

      const urlAsTtsKey = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'qwen',
          apiKey: 'https://muse-zello.example.cloud',
          baseUrl: 'https://dashscope-intl.aliyuncs.com',
          model: 'qwen3-tts-flash',
          voice: 'Cherry',
          languageType: 'Auto',
          maxChunkChars: 450,
          stripEmoji: true
        }
      });
      expect(urlAsTtsKey.statusCode).toBe(400);
      expect(urlAsTtsKey.json().error).toContain('cannot be a URL');

      const urlAsSttKey = await app.inject({
        method: 'PUT',
        url: '/api/config/stt',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'groq',
          apiKey: 'https://muse-zello.example.cloud',
          baseUrl: 'https://api.groq.com/openai/v1',
          model: 'whisper-large-v3-turbo',
          language: 'id',
          prompt: ''
        }
      });
      expect(urlAsSttKey.statusCode).toBe(400);
      expect(urlAsSttKey.json().error).toContain('cannot be a URL');

      const geminiTtsProfile = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'google_gemini',
          apiKey: 'AIzaSyGeminiTestKey9999',
          baseUrl: 'https://generativelanguage.googleapis.com',
          model: 'gemini-2.5-flash-preview-tts',
          voice: 'Kore',
          languageType: 'Auto',
          googleGeminiStylePrompt: 'Speak naturally in Indonesian:',
          maxChunkChars: 450,
          stripEmoji: true
        }
      });
      expect(geminiTtsProfile.statusCode).toBe(200);
      expect(geminiTtsProfile.json().tts.provider).toBe('google_gemini');
      expect(geminiTtsProfile.json().tts.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta');
      expect(geminiTtsProfile.json().tts.apiKey.configured).toBe(true);
      expect(geminiTtsProfile.json().tts.apiKey.masked).toBe('AIza...9999');
      expect(geminiTtsProfile.json().tts.googleGeminiStylePrompt).toBe('Speak naturally in Indonesian:');

      const cloudTtsProfile = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'google_cloud',
          apiKey: 'AIzaSyCloudTestKey8888',
          baseUrl: 'https://texttospeech.googleapis.com',
          model: '',
          voice: 'id-ID-Chirp3-HD-Aoede',
          languageType: 'Auto',
          googleCloudEncoding: 'OGG_OPUS',
          googleCloudSpeakingRate: 1.05,
          googleCloudPitch: 0,
          maxChunkChars: 450,
          stripEmoji: true
        }
      });
      expect(cloudTtsProfile.statusCode).toBe(200);
      expect(cloudTtsProfile.json().tts.provider).toBe('google_cloud');
      expect(cloudTtsProfile.json().tts.baseUrl).toBe('https://texttospeech.googleapis.com/v1');
      expect(cloudTtsProfile.json().tts.model).toBe('google-cloud-tts');
      expect(cloudTtsProfile.json().tts.voice).toBe('id-ID-Chirp3-HD-Aoede');
      expect(cloudTtsProfile.json().tts.googleCloudEncoding).toBe('OGG_OPUS');
      expect(cloudTtsProfile.json().tts.apiKey.masked).toBe('AIza...8888');

      const geminiLiveTtsProfile = await app.inject({
        method: 'PUT',
        url: '/api/config/tts',
        headers: { cookie: cookieHeader },
        payload: {
          provider: 'google_gemini_live',
          apiKey: 'AIzaSyLiveTestKey7777',
          baseUrl: 'https://generativelanguage.googleapis.com',
          model: 'gemini-4-live',
          voice: 'Kore',
          languageType: 'Auto',
          googleGeminiStylePrompt: 'Speak crisply:',
          maxChunkChars: 450,
          stripEmoji: true
        }
      });
      expect(geminiLiveTtsProfile.statusCode).toBe(200);
      expect(geminiLiveTtsProfile.json().tts.provider).toBe('google_gemini_live');
      expect(geminiLiveTtsProfile.json().tts.baseUrl).toBe(
        'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
      );
      expect(geminiLiveTtsProfile.json().tts.model).toBe('gemini-4-live');
      expect(geminiLiveTtsProfile.json().tts.apiKey.masked).toBe('AIza...7777');
    } finally {
      orchestrator.stop();
      await app.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
