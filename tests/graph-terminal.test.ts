import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { loadExistingGraphifyJson, scanWorkspaceCodeGraph } from '../src/graph/scanner.js';
import { BridgeOrchestrator } from '../src/orchestrator/bridge.js';
import { buildServer } from '../src/server/app.js';
import type { CodeGraphSnapshot, TerminalStatusSnapshot } from '../src/shared/types.js';
import { initDatabase } from '../src/store/db.js';
import { ActivityLogStore } from '../src/store/logs.js';
import { SettingsStore } from '../src/store/settings.js';

describe('Code Graph scanner', () => {
  test('scans relative TS and Svelte imports, exports, degrees, and persists graphify-out/graph.json', () => {
    const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-graph-'));
    try {
      fs.mkdirSync(path.join(tmpWorkspace, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(tmpWorkspace, 'src', 'ui'), { recursive: true });
      fs.mkdirSync(path.join(tmpWorkspace, 'node_modules', 'ignored-pkg'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpWorkspace, 'src', 'core', 'math.ts'),
        'export function add(a: number, b: number) { return a + b; }\nexport const PI = 3.14;\n'
      );
      fs.writeFileSync(
        path.join(tmpWorkspace, 'src', 'core', 'index.ts'),
        "import { add } from './math.js';\nexport function doubleSum(a: number, b: number) { return add(a, b) * 2; }\n"
      );
      fs.writeFileSync(
        path.join(tmpWorkspace, 'src', 'ui', 'Panel.svelte'),
        "<script lang=\"ts\">\nimport { doubleSum } from '../core/index.js';\nconst total = doubleSum(1, 2);\n</script>\n<div>{total}</div>\n"
      );
      fs.writeFileSync(
        path.join(tmpWorkspace, 'node_modules', 'ignored-pkg', 'index.js'),
        'export const ignored = true;\n'
      );

      const scanned = scanWorkspaceCodeGraph(tmpWorkspace, { persist: true });
      expect(scanned.source).toBe('builtin_scanner');
      expect(scanned.nodes.length).toBe(3);
      expect(scanned.nodes.some((n) => n.path.includes('node_modules'))).toBe(false);

      const mathNode = scanned.nodes.find((n) => n.path === 'src/core/math.ts');
      const indexNode = scanned.nodes.find((n) => n.path === 'src/core/index.ts');
      const panelNode = scanned.nodes.find((n) => n.path === 'src/ui/Panel.svelte');

      expect(mathNode).toBeDefined();
      expect(mathNode?.exports).toContain('add');
      expect(mathNode?.exports).toContain('PI');
      expect(mathNode?.inDegree).toBe(1);
      expect(mathNode?.outDegree).toBe(0);

      expect(indexNode?.inDegree).toBe(1);
      expect(indexNode?.outDegree).toBe(1);

      expect(panelNode?.kind).toBe('svelte');
      expect(panelNode?.outDegree).toBe(1);
      expect(scanned.edges.length).toBe(2);

      // Verify graphify-out/graph.json was persisted and can be reloaded
      const persistedFile = path.join(tmpWorkspace, 'graphify-out', 'graph.json');
      expect(fs.existsSync(persistedFile)).toBe(true);

      const reloaded = loadExistingGraphifyJson(tmpWorkspace);
      expect(reloaded).not.toBeNull();
      expect(reloaded?.source).toBe('builtin_scanner');
      expect(reloaded?.nodes.length).toBe(3);
      expect(reloaded?.edges.length).toBe(2);

      // Also verify external Graphify CLI format (nodes + links) loads as graphify_json
      fs.writeFileSync(
        persistedFile,
        JSON.stringify({
          nodes: [
            { id: 'n1', label: 'alpha.ts', source_file: 'src/alpha.ts', community: 'core' },
            { id: 'n2', label: 'beta.ts', source_file: 'src/beta.ts', community: 'core' }
          ],
          links: [{ source: 'n1', target: 'n2' }]
        })
      );
      const externalLoaded = loadExistingGraphifyJson(tmpWorkspace);
      expect(externalLoaded?.source).toBe('graphify_json');
      expect(externalLoaded?.nodes.length).toBe(2);
      expect(externalLoaded?.edges.length).toBe(1);
    } finally {
      fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    }
  });
});

describe('Terminal and Code Graph API integration', () => {
  test('enforces auth and proxies interactive Gemini CLI terminal auth + code graph endpoints', async () => {
    let terminalState: TerminalStatusSnapshot = {
      bridgeReachable: true,
      bridgeError: null,
      running: false,
      mode: null,
      command: null,
      pid: null,
      startedAt: null,
      exitCode: null,
      authUrl: null,
      geminiBinAvailable: true,
      agyBinAvailable: false,
      output: '',
      updatedAt: Date.now()
    };

    const mockGraph: CodeGraphSnapshot = {
      source: 'graphify_json',
      workspaceDir: '/workspace/sandbox-demo',
      scannedAt: Date.now(),
      nodes: [
        {
          id: 'src/app.ts',
          label: 'app.ts',
          path: 'src/app.ts',
          group: 'src',
          kind: 'ts',
          lines: 42,
          sizeBytes: 1200,
          exports: ['startApp'],
          inDegree: 0,
          outDegree: 1
        },
        {
          id: 'src/util.ts',
          label: 'util.ts',
          path: 'src/util.ts',
          group: 'src',
          kind: 'ts',
          lines: 18,
          sizeBytes: 420,
          exports: ['formatName'],
          inDegree: 1,
          outDegree: 0
        }
      ],
      edges: [{ source: 'src/app.ts', target: 'src/util.ts', kind: 'import' }],
      groups: ['src']
    };

    const mockBridge = http.createServer((req, res) => {
      const auth = req.headers.authorization || '';
      if (auth !== 'Bearer terminal-bridge-secret-123456') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/v1/terminal/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(terminalState));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/terminal/start') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { mode?: TerminalStatusSnapshot['mode'] };
          const mode = parsed.mode ?? 'shell';
          const authUrl =
            mode === 'gemini_auth'
              ? 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test-client'
              : null;
          terminalState = {
            ...terminalState,
            running: true,
            mode,
            command: mode === 'gemini_auth' ? 'gemini' : 'sh',
            pid: 4242,
            startedAt: Date.now(),
            exitCode: null,
            authUrl,
            output: authUrl ? `Open this URL in your browser:\n${authUrl}\nEnter code: ` : '$ ',
            updatedAt: Date.now()
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(terminalState));
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/terminal/input') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { data?: string };
          terminalState = {
            ...terminalState,
            output: `${terminalState.output}${parsed.data ?? ''}Auth complete.\n`,
            updatedAt: Date.now()
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(terminalState));
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/terminal/stop') {
        terminalState = {
          ...terminalState,
          running: false,
          pid: null,
          exitCode: 0,
          updatedAt: Date.now()
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(terminalState));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/terminal/clear') {
        terminalState = {
          ...terminalState,
          output: '',
          authUrl: null,
          updatedAt: Date.now()
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(terminalState));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/graph') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(mockGraph));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/graph/scan') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...mockGraph, source: 'builtin_scanner', scannedAt: Date.now() }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    await new Promise<void>((resolve) => mockBridge.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockBridge.address();
    const bridgePort = typeof addr === 'object' && addr ? addr.port : 0;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-zello-term-api-'));
    const db = await initDatabase(tmpDir, 'test.sqlite');
    const appSecret = 'terminal-test-secret-0123456789abcdef';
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
      // Unauthenticated requests must be rejected
      expect((await app.inject({ method: 'GET', url: '/api/antigravity/terminal/status' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/api/graph' })).statusCode).toBe(401);

      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'operator-password-123' }
      });
      const cookie = String(login.headers['set-cookie']).split(';')[0];

      // Enable Antigravity pointing at mock sandbox bridge
      settings.saveAntigravity({
        enabled: true,
        endpoint: `http://127.0.0.1:${bridgePort}/v1/chat`,
        bridgeSecret: 'terminal-bridge-secret-123456'
      });

      // Start Gemini Auth interactive session
      const started = await app.inject({
        method: 'POST',
        url: '/api/antigravity/terminal/start',
        headers: { cookie },
        payload: { mode: 'gemini_auth' }
      });
      expect(started.statusCode).toBe(200);
      const startedJson = started.json() as TerminalStatusSnapshot;
      expect(startedJson.running).toBe(true);
      expect(startedJson.mode).toBe('gemini_auth');
      expect(startedJson.authUrl).toContain('accounts.google.com');

      // Send verification code
      const inputRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/terminal/input',
        headers: { cookie },
        payload: { data: '4/0AcvDMrTestAuthCode\n' }
      });
      expect(inputRes.statusCode).toBe(200);
      expect((inputRes.json() as TerminalStatusSnapshot).output).toContain('Auth complete.');

      // Stop and clear terminal
      const stopRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/terminal/stop',
        headers: { cookie },
        payload: {}
      });
      expect(stopRes.statusCode).toBe(200);
      expect((stopRes.json() as TerminalStatusSnapshot).running).toBe(false);

      const clearRes = await app.inject({
        method: 'POST',
        url: '/api/antigravity/terminal/clear',
        headers: { cookie },
        payload: {}
      });
      expect(clearRes.statusCode).toBe(200);
      expect((clearRes.json() as TerminalStatusSnapshot).output).toBe('');

      // Fetch and rescan workspace code graph via sandbox bridge
      const graphRes = await app.inject({
        method: 'GET',
        url: '/api/graph',
        headers: { cookie }
      });
      expect(graphRes.statusCode).toBe(200);
      const graphJson = graphRes.json() as CodeGraphSnapshot;
      expect(graphJson.source).toBe('graphify_json');
      expect(graphJson.nodes.length).toBe(2);
      expect(graphJson.edges.length).toBe(1);

      const scanRes = await app.inject({
        method: 'POST',
        url: '/api/graph/scan',
        headers: { cookie },
        payload: {}
      });
      expect(scanRes.statusCode).toBe(200);
      expect((scanRes.json() as CodeGraphSnapshot).source).toBe('builtin_scanner');

      // Verify zero-config auto-sync and POST /api/antigravity/auto-connect heal mismatched tokens
      const prevUrl = process.env.AGY_BRIDGE_URL;
      const prevSecret = process.env.AGY_BRIDGE_SECRET;
      try {
        process.env.AGY_BRIDGE_URL = `http://127.0.0.1:${bridgePort}/v1/chat`;
        process.env.AGY_BRIDGE_SECRET = 'terminal-bridge-secret-123456';

        // Simulate stale/wrong saved token
        settings.saveAntigravity({
          enabled: false,
          endpoint: `http://127.0.0.1:${bridgePort}/v1/chat`,
          bridgeSecret: 'wrong-stale-token'
        });

        expect(settings.autoSyncSandboxBridgeFromEnv()).toBe(true);
        const healed = settings.getAntigravity();
        expect(healed.enabled).toBe(true);
        expect(healed.bridgeSecret).toBe('terminal-bridge-secret-123456');

        // Also verify /api/antigravity/auto-connect works end-to-end
        settings.saveAntigravity({ enabled: false, bridgeSecret: 'wrong-again' });
        const autoRes = await app.inject({
          method: 'POST',
          url: '/api/antigravity/auto-connect',
          headers: { cookie },
          payload: {}
        });
        expect(autoRes.statusCode).toBe(200);
        const autoJson = autoRes.json() as {
          config: { antigravity: { enabled: boolean; endpoint: string } };
          terminalStatus: TerminalStatusSnapshot;
        };
        expect(autoJson.config.antigravity.enabled).toBe(true);
        expect(autoJson.terminalStatus.bridgeReachable).toBe(true);
      } finally {
        if (prevUrl === undefined) delete process.env.AGY_BRIDGE_URL;
        else process.env.AGY_BRIDGE_URL = prevUrl;
        if (prevSecret === undefined) delete process.env.AGY_BRIDGE_SECRET;
        else process.env.AGY_BRIDGE_SECRET = prevSecret;
      }
    } finally {
      await app.close();
      await new Promise<void>((resolve) => mockBridge.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
