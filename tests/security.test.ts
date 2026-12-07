import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { BridgeOrchestrator } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import { LoginRateLimiter, MAX_FAILED_LOGINS_GLOBAL, MAX_FAILED_LOGINS_PER_IP } from '../src/server/auth.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { SettingsStore } from '../src/store/settings.js';

async function createTestApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-sec-'));
  const db = await initDatabase(tmpDir, 'test.sqlite');
  const appSecret = 'security-test-secret-0123456789abcdef';
  const settings = new SettingsStore(db, appSecret);
  const logs = new ActivityLogStore(db);
  const orchestrator = new BridgeOrchestrator(settings, logs, tmpDir);
  const app = await buildServer({
    env: {
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      adminPassword: 'strong-operator-password-123',
      appSecret,
      cookieSecure: false,
      isProd: false,
      trustProxy: true
    },
    settings,
    logs,
    orchestrator
  });

  const cleanup = async () => {
    orchestrator.stop();
    await app.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return { app, cleanup };
}

describe('Dashboard security hardening', () => {
  test('enforces per-IP and global login rate limits with Retry-After', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      for (let i = 1; i < MAX_FAILED_LOGINS_PER_IP; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-forwarded-for': '203.0.113.10' },
          payload: { password: 'wrong-password' }
        });
        expect(res.statusCode).toBe(401);
      }

      // 5th failed attempt triggers lockout immediately
      const locked = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.10' },
        payload: { password: 'wrong-password' }
      });
      expect(locked.statusCode).toBe(429);
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
      expect(locked.json().retryAfterSec).toBeGreaterThan(0);

      // Even with the right password, the locked IP remains blocked
      const blockedRightPassword = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.10' },
        payload: { password: 'strong-operator-password-123' }
      });
      expect(blockedRightPassword.statusCode).toBe(429);
    } finally {
      await cleanup();
    }
  });

  test('blocks distributed brute force via global login failure cap', () => {
    const limiter = new LoginRateLimiter(5, MAX_FAILED_LOGINS_GLOBAL, 60_000);
    for (let i = 0; i < MAX_FAILED_LOGINS_GLOBAL; i++) {
      limiter.recordFailure(`198.51.100.${i + 1}`);
    }
    const freshIpCheck = limiter.check('198.51.100.250');
    expect(freshIpCheck.allowed).toBe(false);
    expect(freshIpCheck.scope).toBe('global');
    expect(freshIpCheck.retryAfterSec).toBeGreaterThan(0);
  });

  test('sets Strict cookie flags, security headers, and blocks cross-origin CSRF', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000'
        },
        payload: { password: 'strong-operator-password-123' }
      });

      expect(login.statusCode).toBe(200);
      expect(login.headers['x-frame-options']).toBe('DENY');
      expect(login.headers['x-content-type-options']).toBe('nosniff');
      expect(login.headers['referrer-policy']).toBe('no-referrer');
      expect(login.headers['cache-control']).toBe('no-store');
      expect(String(login.headers['content-security-policy'])).toContain("frame-ancestors 'none'");

      const setCookie = String(login.headers['set-cookie']);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');

      const cookieHeader = setCookie.split(';')[0];

      // Cross-origin mutating request must be rejected with 403
      const csrfAttempt = await app.inject({
        method: 'DELETE',
        url: '/api/logs',
        headers: {
          host: 'localhost:3000',
          origin: 'https://evil.example',
          cookie: cookieHeader
        }
      });
      expect(csrfAttempt.statusCode).toBe(403);
      expect(csrfAttempt.json().error).toContain('Cross-origin');

      // Same-origin behind TLS reverse proxy forwarding default :443 port succeeds
      const proxiedLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host: '127.0.0.1:3000',
          'x-forwarded-host': 'console.example.com:443',
          origin: 'https://console.example.com'
        },
        payload: { password: 'strong-operator-password-123' }
      });
      expect(proxiedLogin.statusCode).toBe(200);

      // Same-origin mutating request succeeds
      const validDelete = await app.inject({
        method: 'DELETE',
        url: '/api/logs',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          cookie: cookieHeader
        }
      });
      expect(validDelete.statusCode).toBe(200);
    } finally {
      await cleanup();
    }
  });
});
