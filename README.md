# Antigravity-Zello-Agent

Personal voice agent bridge and operator console connecting Zello Push-to-Talk, WhatsApp direct coordinator chat, and a sandboxed Gemini / Antigravity CLI sidecar.

Speak into Zello on your phone or radio, have your voice transcribed to text and sent to your WhatsApp AI Agent, then hear the agent's reply spoken back to you in Zello.

## How It Works

1. You press Push-to-Talk in Zello and speak into a shared channel.
2. Antigravity-Zello-Agent receives the Opus audio stream over the Zello Channel API WebSocket.
3. The audio is converted and transcribed via Speech-to-Text (Groq `whisper-large-v3-turbo` by default, or ElevenLabs Scribe).
4. The transcribed text is sent through the built-in WhatsApp client (Baileys) to your configured AI Agent chat.
5. When the AI Agent replies, Antigravity-Zello-Agent cleans the reply text, generates speech using Qwen Cloud (DashScope) by default, Google Gemini/Cloud, or ElevenLabs TTS, encodes it to Opus, and broadcasts it back to your Zello channel.

## Features

- Single-container Node.js and TypeScript app designed for low-spec VPS hosting (1-2 vCPU, 1-2 GB RAM) and direct local testing on macOS without Docker.
- Built-in web dashboard to configure Zello Channel API, Groq or ElevenLabs STT, Qwen Cloud or ElevenLabs TTS, and WhatsApp target settings without editing server files manually.
- Built-in WhatsApp QR pairing via Baileys (no separate Chromium container required).
- Live connection status indicators, test bench for STT and TTS, and real-time transcript history.
- Encrypted credential storage in SQLite backed by a single persistent `/data` directory.

## Prerequisites

- Node.js 22+ (for local macOS development)
- `ffmpeg` installed on PATH (`brew install ffmpeg` on macOS)
- Zello Channel API credentials (Zello Friends & Family token or Zello Work account) and a dedicated Zello bot account
- Groq API key (free tier supports `whisper-large-v3-turbo`) or ElevenLabs API key for STT
- Qwen Cloud / Alibaba Cloud Model Studio (DashScope) API key or ElevenLabs API key for TTS
- A WhatsApp account linked via QR code that can message your WhatsApp AI Agent

## Local Development (macOS, No Docker Required)

```bash
# 1. Install dependencies
bun install

# 2. Create local environment file
cp .env.example .env
# Set ADMIN_PASSWORD and APP_SECRET (64-char hex key, e.g. openssl rand -hex 32)

# 3. Start backend bridge + Svelte 5 dashboard in dev mode
bun run dev
```

Open `http://localhost:5173` in dev mode (or build and run `bun run build && bun run start` on `http://localhost:3000`), sign in with `ADMIN_PASSWORD`, configure your API keys, and scan the WhatsApp QR code.

For ElevenLabs, `ELEVENLABS_API_KEY` in `.env` is optional and takes precedence over the key saved in the dashboard's TTS settings. Restart the server after changing it.

## Production Deployment (Dokploy, Single Container)

1. Connect this Git repository to a new Dokploy Application using the root `Dockerfile`.
2. Configure environment variables:
   - `PORT=3000`
   - `DATA_DIR=/data`
   - `ADMIN_PASSWORD=<strong-password>`
   - `APP_SECRET=<64-char-hex-string>`
   - `ELEVENLABS_API_KEY=<optional-server-side-key>`
3. Mount a persistent volume to `/data` so your SQLite database (`antigravity-zello-agent.db`) and WhatsApp session (`wa-auth/`) survive redeployments. For Docker Compose with the isolated Gemini CLI sandbox, deploy `docker-compose.yml` (`antigravity-zello-agent` + `agy-sandbox`).
4. Set health check path to `/api/health`.
5. Expose port `3000` behind Dokploy's HTTPS reverse proxy.

## Documentation Index

- [PRD.md](./PRD.md): Product scope, user flows, functional and non-functional requirements.
- [ARCHITECTURE.md](./ARCHITECTURE.md): System design, audio pipeline, Zello/WhatsApp protocols, database schema, and deployment layout.
- [DESIGN-SYSTEM.md](./DESIGN-SYSTEM.md): Visual direction, WCAG-verified color tokens, typography, layout rules, and component states.
- [ADR.md](./ADR.md): Record of major architectural decisions and trade-offs.
- [AGENTS.md](./AGENTS.md): Rules and verification checklist for coding agents.
