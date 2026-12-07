# AGENTS.md

Operating instructions for AI coding agents working on `muse-zello`.

## Project Summary

`muse-zello` is a single-user, single-container Node.js and TypeScript application that bridges voice communication on Zello Push-to-Talk with a text-based AI Agent on WhatsApp:

- Inbound: Zello Channel API (Opus audio over WebSocket) -> Speech-to-Text (Groq `whisper-large-v3-turbo` by default) -> WhatsApp message (Baileys) to the configured AI Agent JID.
- Outbound: WhatsApp reply from the configured AI Agent JID -> text sanitization -> Text-to-Speech (Qwen Cloud DashScope API) -> Opus encoding -> Zello Channel API audio stream.
- Control plane: built-in web dashboard for configuring credentials, pairing WhatsApp via QR code, testing STT/TTS pipelines, and viewing live bridge status and logs.

## Required Reading Before Editing

Read these repository documents before planning or modifying code:

1. `PRD.md` for scope, user flows, and acceptance criteria.
2. `ARCHITECTURE.md` for module boundaries, audio pipeline, database schema, and runtime topology.
3. `DESIGN-SYSTEM.md` for visual direction, verified contrast tokens, layout rules, and UI states.
4. `ADR.md` for why key technical choices were made. Do not reverse an ADR silently; document a superseding ADR if requirements change.

## Non-Negotiable Engineering Rules

### 1. Local-First and Single-Container Parity
- The application must run locally on macOS with Node.js and `ffmpeg` without requiring Docker (`npm run dev`).
- Production deployment targets a single Docker container on Dokploy with one persistent volume mounted at `/data` (holding SQLite and WhatsApp auth state).
- Keep runtime RAM usage low (target under 250 MB idle/active on a 1-2 vCPU, 1-2 GB RAM VPS). Never introduce headless browsers (Puppeteer, Playwright, Chromium) into runtime dependencies.

### 2. Anti-Loop and Target Isolation
- Zello bridge must ignore audio streams emitted by its own bot username.
- WhatsApp bridge must ignore messages sent by the bridge itself (`fromMe === true` and tracked outbound message IDs).
- Only incoming WhatsApp messages matching the configured target AI Agent JID (or allowlist) may trigger TTS and Zello playback. Never broadcast arbitrary WhatsApp chats to Zello.

### 3. Secrets and Security
- Never commit `.env`, API keys, Zello private keys, SQLite database files, or WhatsApp `auth_info` credentials.
- Encrypt sensitive credentials stored in SQLite using `APP_SECRET` (AES-256-GCM).
- Never return raw API keys or private keys in HTTP responses, SSE events, or console logs. Return masked previews only (for example, `gsk_...9a2f`).
- Protect all dashboard routes and API endpoints (except `/api/health` and login) with session authentication.

### 4. Audio Pipeline Discipline
- Always bound audio duration and file size before sending audio to STT or streaming audio to Zello.
- Always sanitize AI replies (strip markdown formatting, handle long URLs, chunk long messages) before calling TTS.
- Stream outbound Opus packets to Zello at real-time frame pacing (matching `packet_duration`) so playback does not clip or drop frames.
- Clean up temporary audio files or prefer in-memory buffers/streams so disk usage stays bounded.

### 5. UI and Copy Discipline
- Follow `DESIGN-SYSTEM.md` and the user's `antislop` skills (`antislop`, `antislop-ui`, `antislop-human`, `antislop-copywriting`, `antislop-layoutmobile`) during all UI work.
- Every interactive control must have working behavior. Do not ship dead buttons, dead navigation links, or fake telemetry numbers.
- Every data view must handle loading, empty, and error states with clear causes and recovery actions.
- Do not use em dashes in UI copy or documentation prose.
- Verify both Light and Dark themes, mobile viewport layout, and keyboard navigation before declaring UI work done.

## Expected Repository Layout (Target)

```text
muse-zello/
├── src/
│   ├── server/          # Fastify HTTP server, auth, REST API, SSE stream
│   ├── bridges/
│   │   ├── zello/       # Zello Channel API WebSocket client & Opus packet framing
│   │   └── whatsapp/    # Baileys adapter (plus optional external adapter interface)
│   ├── providers/
│   │   ├── stt/         # Groq Whisper implementation + provider interface
│   │   └── tts/         # Qwen Cloud DashScope implementation + provider interface
│   ├── audio/           # ffmpeg transcode, Opus encode/decode, text sanitizer
│   ├── store/           # SQLite schema, migrations, encrypted settings repo
│   └── web/             # Svelte 5 + Vite operator dashboard
├── data/                # Local dev persistent state (gitignored)
├── Dockerfile           # Single-container production image for Dokploy
└── package.json
```

## Verification Checklist Before Completing Changes

Run these checks once code is scaffolded:

1. Type check: `npm run typecheck`
2. Unit/integration tests: `npm test`
3. Production build (server + web): `npm run build`
4. Manual smoke test on local dev server (check console for errors, test interactive controls, check `/api/health`).
5. When modifying Dockerfile or deployment config, verify the container builds and starts with a mounted `/data` volume.
