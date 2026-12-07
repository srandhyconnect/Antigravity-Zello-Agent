#!/usr/bin/env bun
/**
 * Zero-exposure Credential Vault Broker CLI for Antigravity CLI (`agy`).
 *
 * By design this CLI NEVER prints raw passwords or private keys.
 * It resolves credentials in memory from muse-zello, injects them into SSH / HTTP / child process,
 * scrubs any accidental secret occurrences from stdout/stderr, and wipes temp key files immediately.
 *
 * Environment variables:
 *   MUSE_ZELLO_URL             Base URL of muse-zello (default: http://127.0.0.1:3000)
 *   MUSE_ZELLO_BRIDGE_SECRET   Shared Bridge Secret (same as AGY_BRIDGE_SECRET)
 *
 * Usage:
 *   bun run scripts/agy-vault.ts list
 *   bun run scripts/agy-vault.ts ssh <alias> -- <remote command...>
 *   bun run scripts/agy-vault.ts http <alias> <METHOD> <path_or_url> [--auth bearer|basic|header:Name] [--data '<json>']
 *   bun run scripts/agy-vault.ts exec <alias> -- <command...>
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface VaultMetadataItem {
  alias: string;
  name: string;
  category: string;
  host: string;
  port: number | null;
  username: string;
  hasSecret: boolean;
  hasPrivateKey: boolean;
  notes: string;
  tags: string;
}

interface ResolvedCredential {
  alias: string;
  name: string;
  category: string;
  host: string;
  port: number | null;
  username: string;
  secret: string;
  privateKey: string;
  notes: string;
  tags: string;
}

const BASE_URL = (process.env.AGENT_BASE_URL || process.env.MUSE_ZELLO_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const BRIDGE_SECRET = (
  process.env.MUSE_ZELLO_BRIDGE_SECRET ||
  process.env.AGY_BRIDGE_SECRET ||
  ''
).trim();

function requireBridgeConfig(): void {
  if (!BRIDGE_SECRET) {
    console.error('Missing MUSE_ZELLO_BRIDGE_SECRET (or AGY_BRIDGE_SECRET) environment variable.');
    process.exit(2);
  }
}

function scrubSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 3) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}

async function fetchJson<T>(endpoint: string, init?: RequestInit): Promise<T> {
  requireBridgeConfig();
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${BRIDGE_SECRET}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    }
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(body.error || `Vault broker HTTP ${res.status}`);
  }
  return body;
}

async function resolveCredential(alias: string, purpose: string): Promise<ResolvedCredential> {
  const data = await fetchJson<{ credential: ResolvedCredential }>('/api/bridge/vault/resolve', {
    method: 'POST',
    body: JSON.stringify({ alias, purpose })
  });
  return data.credential;
}

async function runRedactedProcess(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  secretsToScrub: string[]
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env
    });

    child.stdout.on('data', (chunk: Buffer) => {
      process.stdout.write(scrubSecrets(chunk.toString('utf8'), secretsToScrub));
    });
    child.stderr.on('data', (chunk: Buffer) => {
      process.stderr.write(scrubSecrets(chunk.toString('utf8'), secretsToScrub));
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function cmdList(): Promise<void> {
  const data = await fetchJson<{ items: VaultMetadataItem[] }>('/api/bridge/vault/list');
  if (data.items.length === 0) {
    console.log('No agent-accessible credentials found in vault.');
    return;
  }
  for (const item of data.items) {
    const endpoint = item.port ? `${item.host}:${item.port}` : item.host;
    const authKinds = [
      item.hasSecret ? 'password/token' : null,
      item.hasPrivateKey ? 'private-key' : null
    ]
      .filter(Boolean)
      .join('+');
    console.log(
      `${item.alias} | ${item.category} | ${item.name} | user=${item.username || '-'} | host=${endpoint || '-'} | auth=${authKinds || 'none'}${item.notes ? ` | notes=${item.notes}` : ''}`
    );
  }
}

async function cmdSsh(alias: string, remoteArgs: string[]): Promise<void> {
  if (!alias || remoteArgs.length === 0) {
    console.error('Usage: agy-vault.ts ssh <alias> -- <remote command...>');
    process.exit(2);
  }
  const cred = await resolveCredential(alias, `ssh:${remoteArgs.join(' ').slice(0, 80)}`);
  if (!cred.host) {
    throw new Error(`Vault entry "${alias}" has no host configured.`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-vault-'));
  try {
    const sshArgs: string[] = ['-o', 'StrictHostKeyChecking=accept-new'];
    const env: NodeJS.ProcessEnv = { ...process.env };

    if (cred.port) {
      sshArgs.push('-p', String(cred.port));
    }

    if (cred.privateKey.trim()) {
      const keyPath = path.join(tmpDir, 'id_key');
      fs.writeFileSync(keyPath, `${cred.privateKey.trim()}\n`, { mode: 0o600 });
      sshArgs.push('-i', keyPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes');
    } else if (cred.secret) {
      const askpassPath = path.join(tmpDir, 'askpass.sh');
      fs.writeFileSync(askpassPath, '#!/bin/sh\nprintf "%s\\n" "$AGY_VAULT_ASKPASS_SECRET"\n', {
        mode: 0o700
      });
      env.SSH_ASKPASS = askpassPath;
      env.SSH_ASKPASS_REQUIRE = 'force';
      env.DISPLAY = env.DISPLAY || 'none';
      env.AGY_VAULT_ASKPASS_SECRET = cred.secret;
    }

    const target = cred.username ? `${cred.username}@${cred.host}` : cred.host;
    sshArgs.push(target, remoteArgs.join(' '));

    const code = await runRedactedProcess('ssh', sshArgs, env, [cred.secret, cred.privateKey]);
    process.exit(code);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function cmdHttp(args: string[]): Promise<void> {
  const [alias, methodRaw, targetPath, ...rest] = args;
  if (!alias || !methodRaw || !targetPath) {
    console.error(
      'Usage: agy-vault.ts http <alias> <METHOD> <path_or_url> [--auth bearer|basic|header:Name] [--data <json>]'
    );
    process.exit(2);
  }

  let authMode = 'bearer';
  let bodyData: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--auth' && rest[i + 1]) {
      authMode = rest[++i];
    } else if (rest[i] === '--data' && rest[i + 1]) {
      bodyData = rest[++i];
    }
  }

  const cred = await resolveCredential(alias, `http:${methodRaw.toUpperCase()} ${targetPath}`);
  const finalUrl = /^https?:\/\//i.test(targetPath)
    ? targetPath
    : `${cred.host.replace(/\/+$/, '')}/${targetPath.replace(/^\/+/, '')}`;

  const headers: Record<string, string> = {};
  if (bodyData !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (authMode === 'basic') {
    const basic = Buffer.from(`${cred.username}:${cred.secret}`, 'utf8').toString('base64');
    headers.Authorization = `Basic ${basic}`;
  } else if (authMode.startsWith('header:')) {
    const headerName = authMode.slice('header:'.length).trim();
    if (!headerName) throw new Error('Header name missing in --auth header:<Name>.');
    headers[headerName] = cred.secret;
  } else {
    headers.Authorization = `Bearer ${cred.secret}`;
  }

  const res = await fetch(finalUrl, {
    method: methodRaw.toUpperCase(),
    headers,
    body: bodyData
  });
  const text = await res.text();
  console.log(`HTTP ${res.status} ${res.statusText}`);
  console.log(scrubSecrets(text, [cred.secret, cred.privateKey]));
  process.exit(res.ok ? 0 : 1);
}

async function cmdExec(alias: string, cmdArgs: string[]): Promise<void> {
  if (!alias || cmdArgs.length === 0) {
    console.error('Usage: agy-vault.ts exec <alias> -- <command...>');
    process.exit(2);
  }
  const cred = await resolveCredential(alias, `exec:${cmdArgs[0]}`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-vault-exec-'));

  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      VAULT_ALIAS: cred.alias,
      VAULT_HOST: cred.host,
      VAULT_PORT: cred.port ? String(cred.port) : '',
      VAULT_USERNAME: cred.username,
      VAULT_SECRET: cred.secret
    };

    if (cred.privateKey.trim()) {
      const keyPath = path.join(tmpDir, 'id_key');
      fs.writeFileSync(keyPath, `${cred.privateKey.trim()}\n`, { mode: 0o600 });
      env.VAULT_PRIVATE_KEY_FILE = keyPath;
    }

    const code = await runRedactedProcess(cmdArgs[0], cmdArgs.slice(1), env, [
      cred.secret,
      cred.privateKey
    ]);
    process.exit(code);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const [subcmd, ...rest] = process.argv.slice(2);
  if (subcmd === 'list') {
    await cmdList();
    return;
  }
  if (subcmd === 'ssh') {
    const sepIdx = rest.indexOf('--');
    const alias = rest[0] || '';
    const cmdArgs = sepIdx >= 0 ? rest.slice(sepIdx + 1) : rest.slice(1);
    await cmdSsh(alias, cmdArgs);
    return;
  }
  if (subcmd === 'http') {
    await cmdHttp(rest);
    return;
  }
  if (subcmd === 'exec') {
    const sepIdx = rest.indexOf('--');
    const alias = rest[0] || '';
    const cmdArgs = sepIdx >= 0 ? rest.slice(sepIdx + 1) : rest.slice(1);
    await cmdExec(alias, cmdArgs);
    return;
  }

  console.error(
    'Zero-exposure Vault Broker CLI\n' +
      'Commands:\n' +
      '  list\n' +
      '  ssh <alias> -- <remote command...>\n' +
      '  http <alias> <METHOD> <path_or_url> [--auth bearer|basic|header:Name] [--data <json>]\n' +
      '  exec <alias> -- <command...>'
  );
  process.exit(2);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
