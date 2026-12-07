import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { BridgeOrchestrator } from '../src/orchestrator/bridge.js';
import {
  isAuthorizedInboundWhatsAppMessage,
  isAuthorizedOutboundWhatsAppJid,
  parseAllowedWhatsAppJids,
  parseWhatsAppCoordinatorInput,
  resolveWhatsAppJobNotificationTarget,
  resolveWhatsAppReplyDestination
} from '../src/orchestrator/whatsapp-routing.js';
import { buildServer } from '../src/server/app.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { SettingsStore } from '../src/store/settings.js';

describe('WhatsApp -> Radio Coordinator routing & contact isolation', () => {
  test('enforces strict default-deny inbound isolation for both bot accounts and personal self-chat', () => {
    const allowed = new Set(parseAllowedWhatsAppJids('081234567890\n120363999@g.us'));
    const own = new Set(['628111111111@s.whatsapp.net', '999888777@lid']);

    // Dedicated bot account: external message from allowed sender succeeds
    expect(
      isAuthorizedInboundWhatsAppMessage({
        fromMe: false,
        remoteJid: '6281234567890@s.whatsapp.net',
        allowedInboundJids: allowed,
        ownJids: own,
        allowSelfChat: false
      })
    ).toBe(true);

    // Unlisted stranger is blocked
    expect(
      isAuthorizedInboundWhatsAppMessage({
        fromMe: false,
        remoteJid: '628999999999@s.whatsapp.net',
        allowedInboundJids: allowed,
        ownJids: own,
        allowSelfChat: true
      })
    ).toBe(false);

    // Personal account Self-Chat (Message Yourself) works when allowSelfChat is true
    expect(
      isAuthorizedInboundWhatsAppMessage({
        fromMe: true,
        remoteJid: '628111111111@s.whatsapp.net',
        allowedInboundJids: new Set(),
        ownJids: own,
        allowSelfChat: true
      })
    ).toBe(true);

    // Personal account own message inside an explicitly allowed command group works
    expect(
      isAuthorizedInboundWhatsAppMessage({
        fromMe: true,
        remoteJid: '120363999@g.us',
        allowedInboundJids: allowed,
        ownJids: own,
        allowSelfChat: true
      })
    ).toBe(true);

    // Personal account own message sent to a random friend is NEVER treated as an agent prompt
    expect(
      isAuthorizedInboundWhatsAppMessage({
        fromMe: true,
        remoteJid: '628777777777@s.whatsapp.net',
        allowedInboundJids: allowed,
        ownJids: own,
        allowSelfChat: true
      })
    ).toBe(false);

    // Hard outbound isolation blocks unauthorized JIDs
    expect(
      isAuthorizedOutboundWhatsAppJid({
        destinationJid: '628999999999@s.whatsapp.net',
        allowedInboundJids: allowed,
        targetJids: new Set(['6281234567890@s.whatsapp.net']),
        ownJids: own,
        allowSelfChat: true
      })
    ).toBe(false);

    expect(
      isAuthorizedOutboundWhatsAppJid({
        destinationJid: '120363999@g.us',
        allowedInboundJids: allowed,
        targetJids: new Set(),
        ownJids: own,
        allowSelfChat: false
      })
    ).toBe(true);
  });

  test('parses optional command prefix and /voice or /silent audio overrides', () => {
    // Prefix required: message without prefix is ignored
    const missing = parseWhatsAppCoordinatorInput('halo apa kabar', {
      commandPrefix: '/ai',
      speakRepliesToZello: false,
      allowVoiceOverrides: true
    });
    expect(missing.accepted).toBe(false);
    expect(missing.reason).toBe('missing_prefix');

    // Prefix + /voice override enables Zello audio even when global toggle is OFF
    const voiceOverride = parseWhatsAppCoordinatorInput('/ai /voice cek status dokploy', {
      commandPrefix: '/ai',
      speakRepliesToZello: false,
      allowVoiceOverrides: true
    });
    expect(voiceOverride.accepted).toBe(true);
    expect(voiceOverride.prompt).toBe('cek status dokploy');
    expect(voiceOverride.speakToZello).toBe(true);
    expect(voiceOverride.overrideUsed).toBe('voice');

    // /silent override disables Zello audio even when global toggle is ON
    const silentOverride = parseWhatsAppCoordinatorInput('/silent ringkas log error', {
      commandPrefix: '',
      speakRepliesToZello: true,
      allowVoiceOverrides: true
    });
    expect(silentOverride.accepted).toBe(true);
    expect(silentOverride.prompt).toBe('ringkas log error');
    expect(silentOverride.speakToZello).toBe(false);
    expect(silentOverride.overrideUsed).toBe('silent');
  });

  test('resolves reply destinations for same_chat, fixed_target, and zello_only', () => {
    expect(
      resolveWhatsAppReplyDestination('6281234567890@s.whatsapp.net', {
        replyMode: 'same_chat',
        targetJid: '120363999@g.us'
      })
    ).toEqual({ sendWhatsApp: true, targetJid: '6281234567890@s.whatsapp.net' });

    expect(
      resolveWhatsAppReplyDestination('6281234567890@s.whatsapp.net', {
        replyMode: 'fixed_target',
        targetJid: '120363999@g.us'
      })
    ).toEqual({ sendWhatsApp: true, targetJid: '120363999@g.us' });

    expect(
      resolveWhatsAppReplyDestination('6281234567890@s.whatsapp.net', {
        replyMode: 'zello_only',
        targetJid: '120363999@g.us'
      })
    ).toEqual({ sendWhatsApp: false, targetJid: null });

    expect(
      resolveWhatsAppJobNotificationTarget(
        { targetJid: '', allowedSenders: '081234567890', allowSelfChat: false },
        null
      )
    ).toBe('6281234567890@s.whatsapp.net');
  });

  test('routes WhatsApp chat directly to Radio Coordinator with reply target, Zello audio toggle, and job notifications', async () => {
    const receivedPrompts: Array<{ text: string; sender?: string }> = [];
    const mockBridge = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as { text?: string; sender?: string };
        receivedPrompts.push({ text: parsed.text ?? '', sender: parsed.sender });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            reply: `Koordinator siap: ${parsed.text}`,
            conversationId: 'conv-wa-coord-1'
          })
        );
      });
    });

    await new Promise<void>((resolve) => mockBridge.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockBridge.address();
    const bridgePort = typeof addr === 'object' && addr ? addr.port : 0;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-wa-coord-'));
    const db = await initDatabase(tmpDir, 'test.sqlite');
    const appSecret = 'wa-coord-secret-0123456789abcdef';
    const settings = new SettingsStore(db, appSecret);
    const logs = new ActivityLogStore(db);
    const orchestrator = new BridgeOrchestrator(settings, logs, tmpDir);

    const sentWhatsApp: Array<{ jid: string; text: string }> = [];
    const queuedTts: Array<{ direction: string; text: string }> = [];

    // Stub WhatsApp outbound and Zello TTS enqueue so test stays isolated and deterministic
    orchestrator.whatsapp.getStatus = () => ({
      state: 'connected',
      detail: 'Connected',
      lastError: null,
      updatedAt: Date.now(),
      qrDataUrl: null,
      linkedJid: '628111111111@s.whatsapp.net',
      linkedName: 'Owner'
    });
    orchestrator.whatsapp.sendText = async (jid: string, text: string) => {
      sentWhatsApp.push({ jid, text });
      return `msg-${sentWhatsApp.length}`;
    };
    (orchestrator as unknown as { enqueueOutboundTts: (d: string, s: string, t: string) => boolean }).enqueueOutboundTts =
      (direction, _sender, text) => {
        queuedTts.push({ direction, text });
        return true;
      };

    try {
      settings.saveAntigravity({
        enabled: true,
        voiceMode: 'pipeline',
        endpoint: `http://127.0.0.1:${bridgePort}/v1/chat`,
        bridgeSecret: 'secret-token',
        disableWhatsAppWhenActive: false,
        notifyOnTaskComplete: true
      });
      settings.saveWhatsApp({
        enabled: true,
        allowedSenders: '6281234567890@s.whatsapp.net',
        targetJid: '120363999@g.us',
        allowSelfChat: true,
        commandPrefix: '',
        replyMode: 'fixed_target',
        speakRepliesToZello: false,
        allowVoiceOverrides: true,
        notifyJobsToWhatsApp: true
      });

      // 1. Silent WhatsApp reply goes ONLY to fixed_target and NOT to Zello TTS
      await orchestrator.handleIncomingWhatsAppText({
        messageId: 'm-1',
        remoteJid: '6281234567890@s.whatsapp.net',
        pushName: 'Randhy',
        text: 'cek status server'
      });

      expect(receivedPrompts).toHaveLength(1);
      expect(receivedPrompts[0].text).toBe('cek status server');
      expect(sentWhatsApp).toEqual([
        { jid: '120363999@g.us', text: 'Koordinator siap: cek status server' }
      ]);
      expect(queuedTts).toHaveLength(0);
      expect(settings.getAntigravity().conversationId).toBe('conv-wa-coord-1');

      // 2. Per-message /voice override triggers Zello audio even though global toggle is OFF
      await orchestrator.handleIncomingWhatsAppText({
        messageId: 'm-2',
        remoteJid: '6281234567890@s.whatsapp.net',
        pushName: 'Randhy',
        text: '/voice umumkan deploy selesai'
      });

      expect(sentWhatsApp).toHaveLength(2);
      expect(queuedTts).toEqual([
        { direction: 'wa_to_zello', text: 'Koordinator siap: umumkan deploy selesai' }
      ]);

      // 3. zello_only mode suppresses WhatsApp text reply and only speaks to Zello
      settings.saveWhatsApp({ replyMode: 'zello_only', speakRepliesToZello: true });
      await orchestrator.handleIncomingWhatsAppText({
        messageId: 'm-3',
        remoteJid: '6281234567890@s.whatsapp.net',
        pushName: 'Randhy',
        text: 'radio only ping'
      });
      expect(sentWhatsApp).toHaveLength(2); // unchanged
      expect(queuedTts).toHaveLength(2);

      // 4. Completed background job mirrors summary to WhatsApp target JID
      await orchestrator.handleBackgroundJobComplete({
        jobId: 'job-wa-1',
        task: 'Cek kontainer Dokploy',
        status: 'completed',
        reply: 'Semua kontainer sehat.',
        startedAt: Date.now() - 1000,
        finishedAt: Date.now(),
        latencyMs: 1000
      });
      expect(sentWhatsApp).toHaveLength(3);
      expect(sentWhatsApp[2].jid).toBe('120363999@g.us');
      expect(sentWhatsApp[2].text).toContain('Semua kontainer sehat.');
    } finally {
      orchestrator.stop();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => mockBridge.close(() => resolve()));
    }
  });

  test('persists extended WhatsApp coordinator settings over PUT /api/config/whatsapp', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-wa-api-'));
    const db = await initDatabase(tmpDir, 'test.sqlite');
    const appSecret = 'wa-api-secret-0123456789abcdef';
    const settings = new SettingsStore(db, appSecret);
    const logs = new ActivityLogStore(db);
    const orchestrator = new BridgeOrchestrator(settings, logs, tmpDir);
    const app = await buildServer({
      env: {
        port: 0,
        host: '127.0.0.1',
        dataDir: tmpDir,
        adminPassword: 'operator-password-123',
        appSecret,
        cookieSecure: false,
        isProd: false,
        trustProxy: true
      },
      settings,
      logs,
      orchestrator
    });

    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'operator-password-123' }
      });
      const cookie = String(login.headers['set-cookie']).split(';')[0];

      const res = await app.inject({
        method: 'PUT',
        url: '/api/config/whatsapp',
        headers: { cookie },
        payload: {
          enabled: false,
          targetJid: '120363999@g.us',
          allowedSenders: '6281234567890@s.whatsapp.net\n120363999@g.us',
          allowSelfChat: true,
          commandPrefix: '/ai',
          replyMode: 'fixed_target',
          speakRepliesToZello: true,
          allowVoiceOverrides: true,
          notifyJobsToWhatsApp: true
        }
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.whatsapp.allowedSenders).toBe('6281234567890@s.whatsapp.net\n120363999@g.us');
      expect(body.whatsapp.replyMode).toBe('fixed_target');
      expect(body.whatsapp.speakRepliesToZello).toBe(true);
      expect(body.whatsapp.commandPrefix).toBe('/ai');
      expect(body.whatsapp.notifyJobsToWhatsApp).toBe(true);
    } finally {
      orchestrator.stop();
      await app.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('transfers inbound WhatsApp files to Radio Coordinator and delivers outbound files back to WhatsApp', async () => {
    const receivedAttachments: Array<{ fileName: string; mimeType: string; content: string }> = [];
    const mockBridge = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as {
          text?: string;
          attachments?: Array<{ fileName: string; mimeType: string; base64: string }>;
        };
        for (const att of parsed.attachments ?? []) {
          receivedAttachments.push({
            fileName: att.fileName,
            mimeType: att.mimeType,
            content: Buffer.from(att.base64, 'base64').toString('utf8')
          });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            reply: 'File sudah dibaca, ini ringkasan CSV-nya.',
            conversationId: 'conv-wa-files-1',
            outboundFiles: [
              {
                fileName: 'summary.csv',
                mimeType: 'text/csv',
                base64: Buffer.from('col,val\nok,1\n', 'utf8').toString('base64'),
                caption: 'Ringkasan hasil olahan'
              }
            ]
          })
        );
      });
    });

    await new Promise<void>((resolve) => mockBridge.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockBridge.address();
    const bridgePort = typeof addr === 'object' && addr ? addr.port : 0;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-wa-files-'));
    const db = await initDatabase(tmpDir, 'test.sqlite');
    const appSecret = 'wa-files-secret-0123456789abcdef';
    const settings = new SettingsStore(db, appSecret);
    const logs = new ActivityLogStore(db);
    const orchestrator = new BridgeOrchestrator(settings, logs, tmpDir);
    const app = await buildServer({
      env: {
        port: 0,
        host: '127.0.0.1',
        dataDir: tmpDir,
        adminPassword: 'operator-password-123',
        appSecret,
        cookieSecure: false,
        isProd: false,
        trustProxy: true
      },
      settings,
      logs,
      orchestrator
    });

    const sentText: Array<{ jid: string; text: string }> = [];
    const sentMedia: Array<{ jid: string; fileName: string; mimeType: string; content: string; caption?: string }> = [];

    orchestrator.whatsapp.getStatus = () => ({
      state: 'connected',
      detail: 'Connected',
      lastError: null,
      updatedAt: Date.now(),
      qrDataUrl: null,
      linkedJid: '628111111111@s.whatsapp.net',
      linkedName: 'Owner'
    });
    orchestrator.whatsapp.sendText = async (jid, text) => {
      sentText.push({ jid, text });
      return `txt-${sentText.length}`;
    };
    orchestrator.whatsapp.sendMedia = async (jid, media) => {
      if (jid === '628999999999@s.whatsapp.net') {
        throw new Error(`Blocked outbound WhatsApp file to unauthorized contact (${jid}).`);
      }
      sentMedia.push({
        jid,
        fileName: media.fileName,
        mimeType: media.mimeType,
        content: media.data.toString('utf8'),
        caption: media.caption
      });
      return `med-${sentMedia.length}`;
    };

    try {
      settings.saveAntigravity({
        enabled: true,
        voiceMode: 'pipeline',
        endpoint: `http://127.0.0.1:${bridgePort}/v1/chat`,
        bridgeSecret: 'bridge-file-secret-123456',
        disableWhatsAppWhenActive: false
      });
      settings.saveWhatsApp({
        enabled: true,
        allowedSenders: '6281234567890@s.whatsapp.net',
        targetJid: '6281234567890@s.whatsapp.net',
        allowSelfChat: true,
        commandPrefix: '',
        replyMode: 'same_chat',
        speakRepliesToZello: false,
        allowVoiceOverrides: true,
        notifyJobsToWhatsApp: true
      });

      // 1. User sends a file with NO caption -> coordinator receives attachment and sends reply + summary.csv back
      await orchestrator.handleIncomingWhatsAppText({
        messageId: 'file-in-1',
        remoteJid: '6281234567890@s.whatsapp.net',
        pushName: 'Randhy',
        text: '',
        attachment: {
          fileName: 'notes.txt',
          mimeType: 'text/plain',
          kind: 'document',
          sizeBytes: 17,
          data: Buffer.from('hello coordinator', 'utf8')
        }
      });

      expect(receivedAttachments).toEqual([
        { fileName: 'notes.txt', mimeType: 'text/plain', content: 'hello coordinator' }
      ]);
      expect(sentText).toEqual([
        { jid: '6281234567890@s.whatsapp.net', text: 'File sudah dibaca, ini ringkasan CSV-nya.' }
      ]);
      expect(sentMedia).toEqual([
        {
          jid: '6281234567890@s.whatsapp.net',
          fileName: 'summary.csv',
          mimeType: 'text/csv',
          content: 'col,val\nok,1\n',
          caption: 'Ringkasan hasil olahan'
        }
      ]);

      // 2. Coordinator CLI broker endpoint sends a file to authorized chat
      const brokerOk = await app.inject({
        method: 'POST',
        url: '/api/bridge/whatsapp/send-file',
        headers: { Authorization: 'Bearer bridge-file-secret-123456' },
        payload: {
          fileName: 'report.txt',
          mimeType: 'text/plain',
          base64: Buffer.from('laporan siap', 'utf8').toString('base64'),
          caption: 'Laporan dari CLI'
        }
      });
      expect(brokerOk.statusCode).toBe(200);
      expect(brokerOk.json().targetJid).toBe('6281234567890@s.whatsapp.net');
      expect(sentMedia).toHaveLength(2);
      expect(sentMedia[1].fileName).toBe('report.txt');

      // 3. Broker endpoint rejects unauthorized target JID with 403
      const brokerBlocked = await app.inject({
        method: 'POST',
        url: '/api/bridge/whatsapp/send-file',
        headers: { Authorization: 'Bearer bridge-file-secret-123456' },
        payload: {
          fileName: 'secret.txt',
          mimeType: 'text/plain',
          base64: Buffer.from('nope', 'utf8').toString('base64'),
          targetJid: '628999999999@s.whatsapp.net'
        }
      });
      expect(brokerBlocked.statusCode).toBe(403);

      // 4. Broker endpoint rejects missing/wrong bearer token with 401
      const brokerNoAuth = await app.inject({
        method: 'POST',
        url: '/api/bridge/whatsapp/send-file',
        payload: {
          fileName: 'x.txt',
          base64: Buffer.from('x', 'utf8').toString('base64')
        }
      });
      expect(brokerNoAuth.statusCode).toBe(401);
    } finally {
      orchestrator.stop();
      await app.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => mockBridge.close(() => resolve()));
    }
  });
});
