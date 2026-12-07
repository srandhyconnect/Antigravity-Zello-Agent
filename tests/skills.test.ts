import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { BridgeOrchestrator } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import type { GeminiSkillInfo } from '../src/shared/types.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { SettingsStore } from '../src/store/settings.js';

describe('Gemini Skills API integration', () => {
  test('enforces auth, validates skill slugs, and supports list, save, and remove via host bridge', async () => {
    const storedSkills = new Map<string, GeminiSkillInfo>();

    const mockBridge = http.createServer((req, res) => {
      const auth = req.headers.authorization || '';
      if (auth !== 'Bearer skill-bridge-secret-123456') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const snapshot = () => ({
        bridgeReachable: true,
        bridgeError: null,
        globalDir: '/host/.gemini/config/skills',
        workspaceDir: '/host/work/.agents/skills',
        skills: Array.from(storedSkills.values()),
        updatedAt: Date.now()
      });

      if (req.method === 'GET' && url.pathname === '/v1/skills') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(snapshot()));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/skills') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as {
            name: string;
            description: string;
            instructions: string;
            scope: 'global' | 'workspace';
          };
          const key = `${parsed.scope}:${parsed.name}`;
          storedSkills.set(key, {
            name: parsed.name,
            description: parsed.description,
            instructions: parsed.instructions,
            scope: parsed.scope,
            isSymlink: false,
            filePath:
              parsed.scope === 'workspace'
                ? `/host/work/.agents/skills/${parsed.name}/SKILL.md`
                : `/host/.gemini/config/skills/${parsed.name}/SKILL.md`,
            updatedAt: Date.now()
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(snapshot()));
        });
        return;
      }

      if (req.method === 'DELETE' && url.pathname.startsWith('/v1/skills/')) {
        const name = decodeURIComponent(url.pathname.slice('/v1/skills/'.length));
        const scope = url.searchParams.get('scope') === 'workspace' ? 'workspace' : 'global';
        storedSkills.delete(`${scope}:${name}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(snapshot()));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    await new Promise<void>((resolve) => mockBridge.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockBridge.address();
    const bridgePort = typeof addr === 'object' && addr ? addr.port : 0;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-skills-'));
    const db = await initDatabase(tmpDir, 'test.sqlite');
    const appSecret = 'skills-test-secret-0123456789abcdef';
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
      // Unauthenticated request blocked
      const unauth = await app.inject({ method: 'GET', url: '/api/antigravity/skills' });
      expect(unauth.statusCode).toBe(401);

      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'operator-password-123' }
      });
      const cookie = String(login.headers['set-cookie']).split(';')[0];

      settings.saveAntigravity({
        enabled: true,
        endpoint: `http://127.0.0.1:${bridgePort}/v1/chat`,
        bridgeSecret: 'skill-bridge-secret-123456'
      });

      // Invalid slug rejected with 400
      const invalidSlug = await app.inject({
        method: 'POST',
        url: '/api/antigravity/skills',
        headers: { cookie },
        payload: {
          name: '../evil-path',
          description: 'desc',
          instructions: 'steps',
          scope: 'global'
        }
      });
      expect(invalidSlug.statusCode).toBe(400);

      // Save new global Gemini skill
      const created = await app.inject({
        method: 'POST',
        url: '/api/antigravity/skills',
        headers: { cookie },
        payload: {
          name: 'dokploy-ops',
          description: 'Use when checking Dokploy deployments and server logs.',
          instructions: '### Steps\n1. Check container status.\n2. Report summary.',
          scope: 'global'
        }
      });
      expect(created.statusCode).toBe(200);
      expect(created.json().skills).toHaveLength(1);
      expect(created.json().skills[0].name).toBe('dokploy-ops');
      expect(created.json().skills[0].scope).toBe('global');

      // List returns saved skill
      const listed = await app.inject({
        method: 'GET',
        url: '/api/antigravity/skills',
        headers: { cookie }
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().skills[0].name).toBe('dokploy-ops');

      // Delete removes skill cleanly
      const removed = await app.inject({
        method: 'DELETE',
        url: '/api/antigravity/skills/dokploy-ops?scope=global',
        headers: { cookie }
      });
      expect(removed.statusCode).toBe(200);
      expect(removed.json().skills).toHaveLength(0);
    } finally {
      orchestrator.stop();
      await app.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => mockBridge.close(() => resolve()));
    }
  });
});
