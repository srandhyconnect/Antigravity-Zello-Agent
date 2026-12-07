import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { BridgeOrchestrator } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import { initDatabase } from '../src/store/db.js';
import { FileManagerStore } from '../src/store/files.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { SettingsStore } from '../src/store/settings.js';

describe('File Manager store & HTTP API', () => {
  test('blocks path traversal, absolute paths, and root deletion', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-fm-sec-'));
    try {
      const store = new FileManagerStore(tmpDir);
      expect(() => store.resolveSafe('../muse-zello.db')).toThrow();
      expect(() => store.resolveSafe('/etc/passwd')).toThrow();
      expect(() => store.resolveSafe('uploads/../../secret')).toThrow();
      expect(() => store.remove('')).toThrow();
      expect(() => store.move('', 'uploads/nope')).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('supports auth-protected list, mkdir, upload, move/rename, download, delete, bot save, and send-whatsapp', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-fm-api-'));
    const db = await initDatabase(tmpDir, 'test.sqlite');
    const appSecret = 'fm-test-secret-0123456789abcdef';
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

    const sentMedia: Array<{ jid: string; fileName: string; content: string; caption?: string }> = [];
    orchestrator.whatsapp.getStatus = () => ({
      state: 'connected',
      detail: 'Connected',
      lastError: null,
      updatedAt: Date.now(),
      qrDataUrl: null,
      linkedJid: '628111111111@s.whatsapp.net',
      linkedName: 'Owner'
    });
    orchestrator.whatsapp.sendMedia = async (jid, media) => {
      sentMedia.push({
        jid,
        fileName: media.fileName,
        content: media.data.toString('utf8'),
        caption: media.caption
      });
      return 'wa-file-1';
    };

    try {
      // Unauthenticated request is rejected
      const unauth = await app.inject({ method: 'GET', url: '/api/files' });
      expect(unauth.statusCode).toBe(401);

      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'operator-password-123' }
      });
      const cookie = String(login.headers['set-cookie']).split(';')[0];

      // 1. Default folders exist at root
      const rootList = await app.inject({
        method: 'GET',
        url: '/api/files',
        headers: { cookie }
      });
      expect(rootList.statusCode).toBe(200);
      const rootNames = rootList.json().entries.map((e: { name: string }) => e.name);
      expect(rootNames).toContain('whatsapp-inbox');
      expect(rootNames).toContain('bot-outputs');
      expect(rootNames).toContain('uploads');

      // 2. Create custom subfolder inside uploads
      const mkdir = await app.inject({
        method: 'POST',
        url: '/api/files/folder',
        headers: { cookie },
        payload: { parentPath: 'uploads', name: 'archive-2026' }
      });
      expect(mkdir.statusCode).toBe(200);
      expect(mkdir.json().folder.path).toBe('uploads/archive-2026');

      // 3. Upload file via multipart/form-data
      const boundary = '----MuseZelloTestBoundary';
      const multipartBody = [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="hello.txt"',
        'Content-Type: text/plain',
        '',
        'Hello File Manager!',
        `--${boundary}--`,
        ''
      ].join('\r\n');

      const upload = await app.inject({
        method: 'POST',
        url: '/api/files/upload?path=uploads',
        headers: {
          cookie,
          'content-type': `multipart/form-data; boundary=${boundary}`
        },
        payload: multipartBody
      });
      expect(upload.statusCode).toBe(200);
      expect(upload.json().uploaded[0].path).toBe('uploads/hello.txt');

      // 4. Move and rename into archive-2026
      const moved = await app.inject({
        method: 'POST',
        url: '/api/files/move',
        headers: { cookie },
        payload: {
          sourcePath: 'uploads/hello.txt',
          destinationPath: 'uploads/archive-2026/renamed.txt'
        }
      });
      expect(moved.statusCode).toBe(200);
      expect(moved.json().entry.path).toBe('uploads/archive-2026/renamed.txt');

      // 5. Download moved file
      const dl = await app.inject({
        method: 'GET',
        url: '/api/files/download?path=uploads/archive-2026/renamed.txt',
        headers: { cookie }
      });
      expect(dl.statusCode).toBe(200);
      expect(dl.body).toBe('Hello File Manager!');

      // 6. Bot broker saves file into bot-outputs
      settings.saveAntigravity({ bridgeSecret: 'fm-bridge-secret-123456' });
      const botSave = await app.inject({
        method: 'POST',
        url: '/api/bridge/files/save',
        headers: { Authorization: 'Bearer fm-bridge-secret-123456' },
        payload: {
          fileName: 'generated.csv',
          base64: Buffer.from('a,b\n1,2\n', 'utf8').toString('base64')
        }
      });
      expect(botSave.statusCode).toBe(200);
      expect(botSave.json().file.path).toBe('bot-outputs/generated.csv');

      // 7. Send managed file to authorized WhatsApp chat
      settings.saveWhatsApp({
        enabled: true,
        targetJid: '6281234567890@s.whatsapp.net',
        allowedSenders: '6281234567890@s.whatsapp.net'
      });
      const sendWa = await app.inject({
        method: 'POST',
        url: '/api/files/send-whatsapp',
        headers: { cookie },
        payload: {
          path: 'bot-outputs/generated.csv',
          caption: 'Hasil CSV'
        }
      });
      expect(sendWa.statusCode).toBe(200);
      expect(sentMedia).toEqual([
        {
          jid: '6281234567890@s.whatsapp.net',
          fileName: 'generated.csv',
          content: 'a,b\n1,2\n',
          caption: 'Hasil CSV'
        }
      ]);

      // 8. Delete file and folder cleanly
      const del = await app.inject({
        method: 'DELETE',
        url: '/api/files?path=uploads/archive-2026/renamed.txt',
        headers: { cookie }
      });
      expect(del.statusCode).toBe(200);
      expect(del.json().deletedPath).toBe('uploads/archive-2026/renamed.txt');
    } finally {
      orchestrator.stop();
      await app.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
