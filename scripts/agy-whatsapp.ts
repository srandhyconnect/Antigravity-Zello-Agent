#!/usr/bin/env bun
/**
 * WhatsApp File Sender Broker CLI for Antigravity CLI (`agy`).
 *
 * Lets the Radio Coordinator or background subagents send a local host file
 * (PDF, image, CSV, ZIP, log, code, audio, video, up to 15 MB) directly to an
 * authorized WhatsApp chat via muse-zello's authenticated broker endpoint.
 *
 * Outbound contact isolation is enforced server-side in muse-zello; sending to
 * any contact outside Allowed Senders / Reply Target / Self-Chat is rejected.
 *
 * Environment variables:
 *   MUSE_ZELLO_URL             Base URL of muse-zello (default: http://127.0.0.1:3000)
 *   MUSE_ZELLO_BRIDGE_SECRET   Shared Bridge Secret (same as AGY_BRIDGE_SECRET)
 *
 * Usage:
 *   bun run scripts/agy-whatsapp.ts send-file <file-path> [--caption "Optional text"] [--to <authorized-jid>]
 */

import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = (process.env.AGENT_BASE_URL || process.env.MUSE_ZELLO_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const BRIDGE_SECRET = (
  process.env.MUSE_ZELLO_BRIDGE_SECRET ||
  process.env.AGY_BRIDGE_SECRET ||
  ''
).trim();
const MAX_FILE_BYTES = 15 * 1024 * 1024;

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.csv': 'text/csv',
    '.json': 'application/json',
    '.zip': 'application/zip',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm'
  };
  return map[ext] || 'application/octet-stream';
}

function usage(): never {
  console.error(
    'Usage: bun run scripts/agy-whatsapp.ts send-file <file-path> [--caption "text"] [--to <jid>]'
  );
  process.exit(2);
}

async function main() {
  if (!BRIDGE_SECRET) {
    console.error('Missing MUSE_ZELLO_BRIDGE_SECRET (or AGY_BRIDGE_SECRET) environment variable.');
    process.exit(2);
  }

  const args = process.argv.slice(2);
  const subcommand = args[0];
  if (subcommand !== 'send-file' || !args[1]) {
    usage();
  }

  const filePath = path.resolve(args[1]);
  let caption = '';
  let targetJid = '';

  for (let i = 2; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--caption' && args[i + 1] !== undefined) {
      caption = args[++i];
    } else if (flag === '--to' && args[i + 1] !== undefined) {
      targetJid = args[++i];
    } else {
      console.error(`Unknown argument: ${flag}`);
      usage();
    }
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  const data = fs.readFileSync(filePath);
  if (data.length === 0) {
    console.error('Cannot send an empty file.');
    process.exit(1);
  }
  if (data.length > MAX_FILE_BYTES) {
    console.error(
      `File exceeds 15 MB limit (${(data.length / (1024 * 1024)).toFixed(1)} MB): ${filePath}`
    );
    process.exit(1);
  }

  const fileName = path.basename(filePath);
  const mimeType = guessMimeType(filePath);

  const res = await fetch(`${BASE_URL}/api/bridge/whatsapp/send-file`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${BRIDGE_SECRET}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      fileName,
      mimeType,
      base64: data.toString('base64'),
      ...(caption ? { caption } : {}),
      ...(targetJid ? { targetJid } : {})
    })
  });

  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    targetJid?: string;
    messageId?: string;
    sizeBytes?: number;
  };

  if (!res.ok) {
    console.error(body.error || `WhatsApp file broker HTTP ${res.status}`);
    process.exit(1);
  }

  console.log(
    JSON.stringify({
      ok: true,
      fileName,
      targetJid: body.targetJid,
      messageId: body.messageId,
      sizeBytes: body.sizeBytes
    })
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
