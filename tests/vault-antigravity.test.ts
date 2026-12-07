import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { AntigravityBridgeClient, SentenceStreamBuffer } from '../src/bridges/antigravity/client.js';
import { BridgeOrchestrator, extractFinalReplyAfterInterim } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { DEFAULT_CONFIG, SettingsStore } from '../src/store/settings.js';
import { CredentialVaultStore } from '../src/store/vault.js';

async function createVaultTestApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-vault-'));
  const db = await initDatabase(tmpDir, 'test.sqlite');
  const appSecret = 'vault-test-secret-0123456789abcdef';
  const settings = new SettingsStore(db, appSecret);
  const logs = new ActivityLogStore(db);
  const vault = new CredentialVaultStore(db, appSecret);
  const orchestrator = new BridgeOrchestrator(settings, logs, tmpDir);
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

  return { app, db, logs, cookieHeader, cleanup };
}

describe('Credential Vault & Antigravity CLI Bridge', () => {
  test('encrypts vault secrets at rest and never returns plaintext via dashboard API', async () => {
    const { app, db, cookieHeader, cleanup } = await createVaultTestApp();
    try {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/vault',
        headers: { cookie: cookieHeader },
        payload: {
          alias: 'prod-ssh-box',
          name: 'Production Dokploy SSH',
          category: 'ssh',
          host: '192.168.100.210',
          port: 22,
          username: 'root',
          secret: 'SuperSecretPassword!99',
          privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----',
          notes: 'Primary production server',
          tags: 'prod,dokploy',
          allowAgentUse: true
        }
      });

      expect(createRes.statusCode).toBe(200);
      const bodyStr = createRes.body;
      expect(bodyStr).not.toContain('SuperSecretPassword!99');
      expect(bodyStr).not.toContain('abc123');
      expect(createRes.json().item.alias).toBe('prod-ssh-box');
      expect(createRes.json().item.secret.configured).toBe(true);
      expect(createRes.json().item.privateKey.masked).toContain('PEM Private Key');

      // Confirm SQLite stores AES-256-GCM ciphertext, never plaintext
      const rawRow = db
        .prepare('SELECT secret_enc, private_key_enc FROM credential_vault WHERE alias = ?')
        .get<{ secret_enc: string; private_key_enc: string }>('prod-ssh-box');
      expect(rawRow?.secret_enc.startsWith('enc:v1:')).toBe(true);
      expect(rawRow?.secret_enc).not.toContain('SuperSecretPassword!99');
      expect(rawRow?.private_key_enc.startsWith('enc:v1:')).toBe(true);
      expect(rawRow?.private_key_enc).not.toContain('abc123');
    } finally {
      await cleanup();
    }
  });

  test('enforces bridge bearer secret, allowAgentUse, and audit logging on broker APIs', async () => {
    const { app, logs, cookieHeader, cleanup } = await createVaultTestApp();
    try {
      // Configure Antigravity Bridge Secret
      const cfgRes = await app.inject({
        method: 'PUT',
        url: '/api/config/antigravity',
        headers: { cookie: cookieHeader },
        payload: {
          enabled: true,
          endpoint: 'http://127.0.0.1:8787',
          bridgeSecret: 'agy_shared_broker_secret_123456',
          conversationId: '',
          model: '',
          voiceSystemPrompt: 'Keep replies brief.',
          timeoutSec: 60,
          disableWhatsAppWhenActive: true
        }
      });
      expect(cfgRes.statusCode).toBe(200);
      expect(cfgRes.json().antigravity.endpoint).toBe('http://127.0.0.1:8787/v1/chat');

      // WhatsApp status must show paused while Antigravity mode disables WhatsApp
      const statusRes = await app.inject({
        method: 'GET',
        url: '/api/status',
        headers: { cookie: cookieHeader }
      });
      expect(statusRes.json().antigravity.state).toBe('connected');
      expect(statusRes.json().whatsapp.detail).toContain('Paused while Antigravity CLI mode is active');

      // Create one agent-allowed and one manual-only credential
      await app.inject({
        method: 'POST',
        url: '/api/vault',
        headers: { cookie: cookieHeader },
        payload: {
          alias: 'dokploy-api',
          name: 'Dokploy API',
          category: 'api',
          host: 'https://dokploy.internal',
          port: null,
          username: 'admin',
          secret: 'tok_secret_value_777',
          notes: 'Deploy API',
          tags: 'api',
          allowAgentUse: true
        }
      });
      await app.inject({
        method: 'POST',
        url: '/api/vault',
        headers: { cookie: cookieHeader },
        payload: {
          alias: 'bank-web',
          name: 'Manual Only Account',
          category: 'web',
          host: 'https://manual.example',
          port: null,
          username: 'owner',
          secret: 'never-expose-me',
          notes: 'Do not allow agent',
          tags: 'private',
          allowAgentUse: false
        }
      });

      // Invalid bearer token rejected
      const unauth = await app.inject({
        method: 'GET',
        url: '/api/bridge/vault/list',
        headers: { authorization: 'Bearer wrong-token' }
      });
      expect(unauth.statusCode).toBe(401);

      // Metadata-only list omits manual-only entry and omits all secrets
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/bridge/vault/list',
        headers: { authorization: 'Bearer agy_shared_broker_secret_123456' }
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().items).toHaveLength(1);
      expect(listRes.json().items[0].alias).toBe('dokploy-api');
      expect(listRes.body).not.toContain('tok_secret_value_777');
      expect(listRes.body).not.toContain('bank-web');

      // Resolving a manual-only alias is blocked with 403
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/bridge/vault/resolve',
        headers: { authorization: 'Bearer agy_shared_broker_secret_123456' },
        payload: { alias: 'bank-web', purpose: 'http:GET /' }
      });
      expect(blocked.statusCode).toBe(403);

      // Resolving an allowed alias succeeds and writes an audit log
      const resolved = await app.inject({
        method: 'POST',
        url: '/api/bridge/vault/resolve',
        headers: { authorization: 'Bearer agy_shared_broker_secret_123456' },
        payload: { alias: 'dokploy-api', purpose: 'http:GET /api/projects' }
      });
      expect(resolved.statusCode).toBe(200);
      expect(resolved.json().credential.secret).toBe('tok_secret_value_777');

      const auditLogs = logs.list(20);
      expect(auditLogs.some((e) => e.textContent.includes('Broker injected credential "dokploy-api"'))).toBe(
        true
      );
    } finally {
      await cleanup();
    }
  });

  test('routes Antigravity test prompts with Bearer token and persists conversationId', async () => {
    const { app, cookieHeader, cleanup } = await createVaultTestApp();
    const originalFetch = globalThis.fetch;
    let seenAuth = '';
    let seenBody: Record<string, unknown> | undefined;

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (_input: string | URL | Request, init?: RequestInit) => {
        seenAuth = new Headers(init?.headers).get('authorization') ?? '';
        if (init?.body) {
          seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        }
        return new Response(
          JSON.stringify({
            reply: 'Semua service Dokploy dalam kondisi sehat.',
            conversationId: 'conv-abc-12345',
            latencyMs: 120
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });

    try {
      await app.inject({
        method: 'PUT',
        url: '/api/config/antigravity',
        headers: { cookie: cookieHeader },
        payload: {
          enabled: true,
          endpoint: 'http://127.0.0.1:8787/v1/chat',
          bridgeSecret: 'agy_live_token_9876543210',
          conversationId: '',
          model: 'flash',
          voiceSystemPrompt: 'Answer briefly in Indonesian.',
          timeoutSec: 60,
          disableWhatsAppWhenActive: true
        }
      });

      const testRes = await app.inject({
        method: 'POST',
        url: '/api/test/antigravity',
        headers: { cookie: cookieHeader },
        payload: { text: 'Cek status server dokploy', speakToZello: false }
      });

      expect(testRes.statusCode).toBe(200);
      expect(seenAuth).toBe('Bearer agy_live_token_9876543210');
      expect(seenBody?.text).toBe('Cek status server dokploy');
      expect(seenBody?.model).toBe('flash');
      expect(testRes.json().reply).toBe('Semua service Dokploy dalam kondisi sehat.');

      // Saved config now carries the returned conversationId
      const cfg = await app.inject({
        method: 'GET',
        url: '/api/config',
        headers: { cookie: cookieHeader }
      });
      expect(cfg.json().antigravity.conversationId).toBe('conv-abc-12345');

      // Reset clears conversationId
      const resetRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/reset-session',
        headers: { cookie: cookieHeader }
      });
      expect(resetRes.statusCode).toBe(200);
      expect(resetRes.json().antigravity.conversationId).toBe('');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
      await cleanup();
    }
  });

  test('streams NDJSON deltas incrementally and buffers speakable sentences', async () => {
    const buffer = new SentenceStreamBuffer({ minSentenceChars: 12, maxChunkChars: 120 });
    expect(buffer.push('Halo bos, ')).toEqual([]);
    expect(buffer.push('server Dokploy aman. Lagi ')).toEqual(['Halo bos, server Dokploy aman.']);
    expect(buffer.push('cek container satunya ya!')).toEqual([]);
    expect(buffer.push(' Semua healthy.')).toEqual(['Lagi cek container satunya ya!']);
    expect(buffer.flush()).toBe('Semua healthy.');

    const client = new AntigravityBridgeClient();
    const originalFetch = globalThis.fetch;
    const seenDeltas: string[] = [];
    const seenTools: string[] = [];
    let seenUrl = '';

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request) => {
        seenUrl = String(input);
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('{"type":"init","conversationId":"conv-stream-99"}\n')
            );
            controller.enqueue(
              encoder.encode('{"type":"tool","name":"run_command","state":"ACTIVE"}\n')
            );
            controller.enqueue(
              encoder.encode('{"type":"delta","text":"Basically semua service "}\n')
            );
            controller.enqueue(
              encoder.encode('{"type":"delta","text":"sudah aman banget."}\n')
            );
            controller.enqueue(
              encoder.encode(
                '{"type":"result","reply":"Basically semua service sudah aman banget.","conversationId":"conv-stream-99","latencyMs":420}\n'
              )
            );
            controller.close();
          }
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson' }
        });
      }
    });

    try {
      const res = await client.sendMessageStream(
        {
          text: 'Cek status',
          sender: 'operator',
          config: {
            ...DEFAULT_CONFIG.antigravity,
            enabled: true,
            endpoint: 'http://172.17.0.1:8787/v1/chat',
            bridgeSecret: 'agy_test_secret_123456',
            conversationId: '',
            model: '',
            voiceSystemPrompt: '',
            timeoutSec: 30,
            disableWhatsAppWhenActive: true
          }
        },
        {
          onDelta: (d) => seenDeltas.push(d),
          onTool: (name) => seenTools.push(name)
        }
      );

      expect(seenUrl).toBe('http://172.17.0.1:8787/v1/chat/stream');
      expect(seenDeltas).toEqual(['Basically semua service ', 'sudah aman banget.']);
      expect(seenTools).toEqual(['run_command']);
      expect(res.conversationId).toBe('conv-stream-99');
      expect(res.reply).toBe('Basically semua service sudah aman banget.');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });
});


describe('extractFinalReplyAfterInterim', () => {
  test('returns the full reply unchanged when no interim progress was spoken', () => {
    expect(
      extractFinalReplyAfterInterim('Halo Randhy, semua aman.', 'Halo Randhy, semua aman.', [])
    ).toBe('Halo Randhy, semua aman.');
  });

  test('returns only the post-tool reply when an interim sentence was flushed before a tool call', () => {
    const interim = 'On it Randhy, Nanas cekin tiket pesawat dulu ya.';
    const finalPart = 'Sudah ketemu, tiket paling murah Citilink jam delapan malam.';
    expect(
      extractFinalReplyAfterInterim(`${interim}\n\n${finalPart}`, finalPart, [interim])
    ).toBe(finalPart);
  });

  test('strips already-spoken interim prefixes if final text arrived only in result payload', () => {
    const interim = 'On it Randhy, lagi aku cek dulu ya.';
    const finalPart = 'Semua container jalan sehat.';
    expect(
      extractFinalReplyAfterInterim(`${interim} ${finalPart}`, '', [interim])
    ).toBe(finalPart);
  });

  test('returns empty string if the agent produced no additional text after the spoken interim', () => {
    const interim = 'On it Randhy, lagi aku cek dulu ya.';
    expect(extractFinalReplyAfterInterim(interim, '', [interim])).toBe('');
  });
});

describe('AntigravityBridgeClient stream heartbeat', () => {
  test('resets idle timeout on ping heartbeat events and delivers final result', async () => {
    const client = new AntigravityBridgeClient();
    const originalFetch = globalThis.fetch;
    let pingCount = 0;

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            [
              JSON.stringify({ type: 'init', conversationId: 'conv-hb-1' }),
              JSON.stringify({ type: 'ping', elapsedMs: 15000 }),
              JSON.stringify({ type: 'tool', name: 'search_web', state: 'ACTIVE' }),
              JSON.stringify({ type: 'ping', elapsedMs: 30000 }),
              JSON.stringify({ type: 'delta', text: 'Tugas panjang beres.' }),
              JSON.stringify({
                type: 'result',
                conversationId: 'conv-hb-1',
                reply: 'Tugas panjang beres.',
                latencyMs: 32000
              })
            ].join('\n') + '\n'
          )
        );
        controller.close();
      }
    });

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () =>
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson' }
        })
    });

    try {
      const res = await client.sendMessageStream(
        {
          text: 'Kerjain tugas panjang',
          sender: 'operator',
          config: {
            ...DEFAULT_CONFIG.antigravity,
            enabled: true,
            endpoint: 'http://172.17.0.1:8787/v1/chat',
            bridgeSecret: 'agy_test_secret_123456',
            timeoutSec: 90
          }
        },
        {
          onPing: () => {
            pingCount += 1;
          }
        }
      );

      expect(pingCount).toBe(2);
      expect(res.reply).toBe('Tugas panjang beres.');
      expect(res.conversationId).toBe('conv-hb-1');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
    }
  });
});

describe('Proactive subagent radio announcements', () => {
  test('delivers proactive subagent updates and failure alerts via job-complete callback with persona label', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-proactive-'));
    const db = await initDatabase(tmpDir, 'state.sqlite');
    const settings = new SettingsStore(db, 'test-secret-proactive-key-123456');
    const logs = new ActivityLogStore(db);
    const orchestrator = new BridgeOrchestrator(settings, logs, tmpDir);
    const spoken: Array<{ sender: string; text: string }> = [];

    const internal = orchestrator as unknown as {
      enqueueOutboundTts: (dir: string, sender: string, text: string) => void;
    };
    internal.enqueueOutboundTts = (_dir, sender, text) => {
      spoken.push({ sender, text });
    };

    try {
      settings.saveSoul({ agentName: 'Nanas' });
      settings.saveAntigravity({
        enabled: true,
        voiceMode: 'pipeline',
        notifyOnTaskComplete: true
      });

      await orchestrator.handleBackgroundJobComplete({
        jobId: 'proactive-sub1',
        task: 'Subagent / background task update',
        status: 'completed',
        reply: 'Tugas instalasi dari subagent sudah beres mulus Randhy.',
        startedAt: Date.now()
      });

      await orchestrator.handleBackgroundJobComplete({
        jobId: 'proactive-sub2',
        task: 'Subagent / background task update',
        status: 'failed',
        error: 'SSH connection refused',
        startedAt: Date.now()
      });

      expect(spoken).toEqual([
        { sender: 'Nanas', text: 'Tugas instalasi dari subagent sudah beres mulus Randhy.' },
        { sender: 'Nanas', text: 'Ada kendala di tugas latar belakang: SSH connection refused.' }
      ]);
    } finally {
      await orchestrator.stop();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Antigravity subagent monitor API', () => {
  test('returns live subagent jobs, events, and persisted logs for authenticated operator', async () => {
    const { app, cookieHeader, cleanup } = await createVaultTestApp();
    const originalFetch = globalThis.fetch;

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/v1/monitor')) {
          return new Response(
            JSON.stringify({
              session: {
                alive: true,
                busy: true,
                conversationId: 'conv-coord-1',
                activeTool: 'invoke_subagent',
                activeSince: Date.now() - 1200
              },
              jobs: [
                {
                  jobId: 'job-sub-1',
                  task: 'Install Playwright on MacBook',
                  status: 'running',
                  source: 'background_job',
                  lastTool: 'run_command',
                  logs: [{ ts: Date.now(), level: 'tool', message: 'Running tool: run_command' }],
                  startedAt: Date.now() - 3000
                }
              ],
              events: [
                {
                  id: 'evt-1',
                  ts: Date.now(),
                  source: 'subagent',
                  level: 'tool',
                  toolName: 'invoke_subagent',
                  message: 'Tool invoke_subagent (ACTIVE)'
                }
              ],
              updatedAt: Date.now()
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
      }
    });

    try {
      const saveRes = await app.inject({
        method: 'PUT',
        url: '/api/config/antigravity',
        headers: { cookie: cookieHeader },
        payload: {
          enabled: true,
          endpoint: 'http://172.17.0.1:8787/v1/chat',
          bridgeSecret: 'agy_monitor_secret_123456',
          conversationId: '',
          model: '',
          voiceSystemPrompt: 'Keep replies brief.',
          timeoutSec: 90,
          disableWhatsAppWhenActive: true
        }
      });
      expect(saveRes.statusCode).toBe(200);

      const unauth = await app.inject({ method: 'GET', url: '/api/antigravity/monitor' });
      expect(unauth.statusCode).toBe(401);

      const res = await app.inject({
        method: 'GET',
        url: '/api/antigravity/monitor',
        headers: { cookie: cookieHeader }
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        bridgeReachable: boolean;
        session: { alive: boolean; activeTool: string | null };
        jobs: Array<{ jobId: string; status: string }>;
        events: Array<{ id: string }>;
      };
      expect(body.bridgeReachable).toBe(true);
      expect(body.session.alive).toBe(true);
      expect(body.session.activeTool).toBe('invoke_subagent');
      expect(body.jobs).toHaveLength(1);
      expect(body.jobs[0].jobId).toBe('job-sub-1');
      expect(body.events).toHaveLength(1);
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
      await cleanup();
    }
  });
});

describe('Antigravity MCP Servers API', () => {
  test('enforces auth, validates payloads, lists, adds, toggles, and removes MCP servers without leaking secrets', async () => {
    const { app, logs, cookieHeader, cleanup } = await createVaultTestApp();
    const originalFetch = globalThis.fetch;

    let bridgeCalls = 0;
    let servers = [
      {
        name: 'kiwi-flights',
        type: 'http',
        enabled: true,
        serverUrl: 'https://mcp.kiwi.com',
        headerKeys: ['Authorization'],
        envKeys: [] as string[]
      }
    ];

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        bridgeCalls += 1;
        const url = String(input);
        const method = (init?.method || 'GET').toUpperCase();
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        if (auth !== 'Bearer agy_mcp_secret_123456') {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }

        if (method === 'GET' && url === 'http://172.17.0.1:8787/v1/mcp') {
          return new Response(JSON.stringify({ servers, updatedAt: Date.now() }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        if (method === 'POST' && url === 'http://172.17.0.1:8787/v1/mcp') {
          const body = JSON.parse(String(init?.body || '{}')) as {
            name: string;
            type: 'http' | 'stdio';
            serverUrl?: string;
            headers?: Record<string, string>;
          };
          servers = [
            ...servers.filter((s) => s.name !== body.name),
            {
              name: body.name,
              type: body.type,
              enabled: true,
              serverUrl: body.serverUrl || '',
              headerKeys: body.headers ? Object.keys(body.headers).sort() : [],
              envKeys: []
            }
          ];
          return new Response(JSON.stringify({ servers, updatedAt: Date.now() }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        if (method === 'POST' && url === 'http://172.17.0.1:8787/v1/mcp/docs-api/toggle') {
          const body = JSON.parse(String(init?.body || '{}')) as { enabled: boolean };
          servers = servers.map((s) => (s.name === 'docs-api' ? { ...s, enabled: body.enabled } : s));
          return new Response(JSON.stringify({ servers, updatedAt: Date.now() }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        if (method === 'DELETE' && url === 'http://172.17.0.1:8787/v1/mcp/docs-api') {
          servers = servers.filter((s) => s.name !== 'docs-api');
          return new Response(JSON.stringify({ servers, updatedAt: Date.now() }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        return new Response(JSON.stringify({ error: `Unexpected ${method} ${url}` }), { status: 404 });
      }
    });

    try {
      // Unauthenticated requests rejected with 401
      expect((await app.inject({ method: 'GET', url: '/api/antigravity/mcp' })).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/antigravity/mcp',
            payload: { name: 'docs-api', type: 'http', serverUrl: 'https://docs.example/mcp' }
          })
        ).statusCode
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/antigravity/mcp/docs-api/toggle',
            payload: { enabled: false }
          })
        ).statusCode
      ).toBe(401);
      expect(
        (await app.inject({ method: 'DELETE', url: '/api/antigravity/mcp/docs-api' })).statusCode
      ).toBe(401);

      // Configure Antigravity bridge
      const saveRes = await app.inject({
        method: 'PUT',
        url: '/api/config/antigravity',
        headers: { cookie: cookieHeader },
        payload: {
          enabled: true,
          endpoint: 'http://172.17.0.1:8787/v1/chat',
          bridgeSecret: 'agy_mcp_secret_123456',
          conversationId: '',
          model: '',
          voiceSystemPrompt: 'Keep replies brief.',
          timeoutSec: 90,
          disableWhatsAppWhenActive: true
        }
      });
      expect(saveRes.statusCode).toBe(200);

      // List MCP servers
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/antigravity/mcp',
        headers: { cookie: cookieHeader }
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().bridgeReachable).toBe(true);
      expect(listRes.json().servers).toHaveLength(1);
      expect(listRes.json().servers[0].name).toBe('kiwi-flights');
      expect(listRes.json().servers[0].headerKeys).toEqual(['Authorization']);

      // Validation errors reject bad input before calling host bridge
      const callsBeforeInvalid = bridgeCalls;
      const badNameRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/mcp',
        headers: { cookie: cookieHeader },
        payload: { name: 'bad name!', type: 'http', serverUrl: 'https://docs.example/mcp' }
      });
      expect(badNameRes.statusCode).toBe(400);

      const badUrlRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/mcp',
        headers: { cookie: cookieHeader },
        payload: { name: 'docs-api', type: 'http', serverUrl: 'ftp://docs.example/mcp' }
      });
      expect(badUrlRes.statusCode).toBe(400);

      const missingCmdRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/mcp',
        headers: { cookie: cookieHeader },
        payload: { name: 'local-tool', type: 'stdio' }
      });
      expect(missingCmdRes.statusCode).toBe(400);
      expect(bridgeCalls).toBe(callsBeforeInvalid);

      // Add HTTP MCP server with secret header; verify response and audit logs omit secret value
      const addRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/mcp',
        headers: { cookie: cookieHeader },
        payload: {
          name: 'docs-api',
          type: 'http',
          serverUrl: 'https://docs.example/mcp',
          headers: { Authorization: 'Bearer super_secret_mcp_token_999' }
        }
      });
      expect(addRes.statusCode).toBe(200);
      expect(addRes.body).not.toContain('super_secret_mcp_token_999');
      expect(addRes.json().servers).toHaveLength(2);
      const added = addRes.json().servers.find((s: { name: string }) => s.name === 'docs-api');
      expect(added.headerKeys).toEqual(['Authorization']);

      const auditLogs = logs.list(20);
      expect(auditLogs.some((e) => e.textContent.includes('Registered MCP server "docs-api"'))).toBe(true);
      expect(auditLogs.some((e) => e.textContent.includes('super_secret_mcp_token_999'))).toBe(false);

      // Toggle MCP server off
      const toggleRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/mcp/docs-api/toggle',
        headers: { cookie: cookieHeader },
        payload: { enabled: false }
      });
      expect(toggleRes.statusCode).toBe(200);
      const toggled = toggleRes.json().servers.find((s: { name: string }) => s.name === 'docs-api');
      expect(toggled.enabled).toBe(false);

      // Remove MCP server
      const removeRes = await app.inject({
        method: 'DELETE',
        url: '/api/antigravity/mcp/docs-api',
        headers: { cookie: cookieHeader }
      });
      expect(removeRes.statusCode).toBe(200);
      expect(removeRes.json().servers).toHaveLength(1);
      expect(removeRes.json().servers[0].name).toBe('kiwi-flights');
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: originalFetch
      });
      await cleanup();
    }
  });
});
