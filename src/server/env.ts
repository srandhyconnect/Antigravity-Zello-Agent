import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ServerEnv {
  port: number;
  host: string;
  dataDir: string;
  adminPassword: string;
  appSecret: string;
  cookieSecure: boolean;
  isProd: boolean;
  trustProxy?: boolean;
}

function loadDotEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function loadEnv(): ServerEnv {
  loadDotEnvIfPresent();

  const port = Number(process.env.PORT ?? '3000') || 3000;
  const host = process.env.HOST ?? '0.0.0.0';
  const dataDir = path.resolve(process.cwd(), process.env.DATA_DIR ?? './data');
  const adminPassword = process.env.ADMIN_PASSWORD ?? 'antigravity-zello-dev';
  const appSecret =
    process.env.APP_SECRET && process.env.APP_SECRET.length >= 16
      ? process.env.APP_SECRET
      : crypto.createHash('sha256').update(`antigravity-zello-fallback:${adminPassword}`).digest('hex');
  const cookieSecure = process.env.COOKIE_SECURE === 'true';
  const isProd = process.env.NODE_ENV === 'production';
  const trustProxy = process.env.TRUST_PROXY !== 'false';

  if (isProd) {
    if (adminPassword === 'antigravity-zello-dev' || adminPassword.trim().length < 8) {
      throw new Error(
        'Refusing to start in production with weak or default ADMIN_PASSWORD. Set a strong ADMIN_PASSWORD (at least 8 characters).'
      );
    }
    if (!process.env.APP_SECRET || process.env.APP_SECRET.length < 16) {
      console.warn(
        '[security] APP_SECRET is not set or shorter than 16 characters in production. Set a dedicated random APP_SECRET.'
      );
    }
  }

  return {
    port,
    host,
    dataDir,
    adminPassword,
    appSecret,
    cookieSecure,
    isProd,
    trustProxy
  };
}
