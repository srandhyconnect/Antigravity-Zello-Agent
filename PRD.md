# Product Requirements Document (PRD): Muse-Zello

## 1. Overview

Muse-Zello is a personal voice bridge and web configuration dashboard that connects a Zello Push-to-Talk (PTT) channel to a WhatsApp-based AI Agent. It lets a single user talk to their WhatsApp AI Agent hands-free using Zello and hear the agent's replies spoken back through Zello.

The application runs as a single Node.js and TypeScript process so it can be tested directly on macOS without Docker and deployed as a single container on a low-spec VPS via Dokploy.

## 2. Problem Statement

Interacting with an AI Agent on WhatsApp requires unlocking a phone, typing messages, and reading text replies. When driving, walking, or working hands-free, Push-to-Talk radio apps like Zello are faster to operate. Connecting Zello directly to a WhatsApp AI Agent requires bridging incompatible protocols (Zello Opus WebSocket streams, Speech-to-Text, WhatsApp messaging, and Text-to-Speech) and managing credentials safely from a browser without editing config files over SSH.

## 3. Target User and Scope

### Target User
- Single owner/operator (personal use only).
- Operates Zello on mobile (or PTT handset) and accesses the web dashboard from a MacBook or mobile browser.

### In Scope (MVP v1)
- Web dashboard with password authentication for configuring Zello, WhatsApp, STT, and TTS.
- Real-time Zello Channel API connection (receive incoming voice streams, transmit outbound voice streams).
- Speech-to-Text via Groq Whisper API (`whisper-large-v3-turbo`, default) or ElevenLabs Scribe API, with configurable language such as Indonesian `id` or auto-detect.
- Built-in WhatsApp client via Baileys with QR pairing inside the dashboard and strict target JID filtering.
- Text-to-Speech via Qwen Cloud (DashScope) API with text sanitization before synthesis.
- Live status bar, live message/transcript activity log, and interactive Test STT / Test TTS controls.
- Single-container Dockerfile ready for Dokploy with persistent `/data` storage.

### Out of Scope (Non-Goals for v1)
- Multi-user accounts, role-based access control, or multi-tenant isolation.
- Public commercial Zello dispatch features (GPS tracking, SOS alerts, multi-channel routing).
- Local GPU/CPU Whisper inference bundled inside the main container (kept as a future optional STT provider interface only).
- Forwarding WhatsApp images, stickers, or videos to Zello (only text replies are converted to speech in v1).

## 4. Core User Flows

### Flow 1: Initial Setup via Dashboard
1. Owner opens the dashboard URL and signs in with `ADMIN_PASSWORD`.
2. Owner enters Zello credentials (mode: Consumer `wss://zello.io/ws` or Zello Work, endpoint, `auth_token` or issuer/private key, bot username, password, channel name) and saves.
3. Owner opens the WhatsApp section, scans the live QR code shown on screen, and sets the target AI Agent WhatsApp number/JID.
4. Owner selects Groq or ElevenLabs, enters the provider API key (and optional language hint), and runs a quick verification check.
5. Owner selects Qwen Cloud (DashScope) or ElevenLabs, enters its API key, model, and voice ID, then clicks "Test TTS" to verify audio generation and optional playback to Zello.
6. Connection strip displays live status for Zello, WhatsApp, STT, and TTS.

### Flow 2: Inbound Voice (Zello to WhatsApp AI Agent)
1. Owner presses PTT in Zello on their personal account and speaks in the shared channel.
2. Muse-Zello's Zello bot account receives the Opus audio stream (`on_stream_start` -> Opus packets -> `on_stream_stop`).
3. Muse-Zello verifies the speaker is not the bot itself (and matches optional allowed Zello speaker username).
4. Audio is transcoded to WAV/OGG (16 kHz mono) and sent to the configured Groq Whisper or ElevenLabs Scribe API.
5. If transcription succeeds and is non-empty, Muse-Zello sends the text to the configured AI Agent JID on WhatsApp.
6. The dashboard activity feed records the timestamp, speaker, transcript, STT latency, and delivery status.

### Flow 3: Outbound Reply (WhatsApp AI Agent to Zello)
1. The WhatsApp AI Agent replies with a text message in the target chat.
2. Muse-Zello receives the message via Baileys, checks that `fromMe` is false and the remote JID matches the configured AI Agent JID.
3. Muse-Zello runs the text sanitizer (removes markdown symbols like `**`, `` ` ``, headings, and trims or summarizes URLs; splits long replies if they exceed the max chunk length).
4. Each sanitized chunk is sent to the configured Qwen Cloud or ElevenLabs TTS API to obtain audio.
5. Muse-Zello transcodes the TTS audio into Opus packets and streams them over the Zello Channel API WebSocket (`start_stream` -> paced Opus frames -> `stop_stream`).
6. Owner hears the AI Agent's voice reply in Zello. The dashboard logs the reply text, TTS latency, and broadcast status.

### Flow 4: Diagnostics and Recovery
1. If Zello or WhatsApp disconnects, the bridge attempts automatic reconnection with exponential backoff.
2. The dashboard shows the current state (Connected, Reconnecting, Disconnected, Error) with the exact last error message.
3. Owner can trigger manual "Reconnect Zello", "Reconnect WhatsApp", "Reset WhatsApp Session", "Test TTS", or "Send Test Message" actions directly from the dashboard.

## 5. Functional Requirements

| ID | Requirement | Acceptance Criteria |
|----|-------------|---------------------|
| FR-01 | Dashboard Authentication | Unauthenticated requests to UI pages or `/api/*` (except `/api/health` and `/api/auth/login`) return 401 or redirect to login. Login sets an `HttpOnly`, `SameSite=Lax` session cookie. |
| FR-02 | Zello API Configuration & Bridge | Dashboard saves Zello credentials encrypted in SQLite, connects to Zello Channel API over WebSocket, auto-reconnects on drop, ignores its own bot username, and optionally restricts inbound audio to an allowed Zello username. |
| FR-03 | WhatsApp Pairing & Target Routing | Dashboard renders a live QR code (via SSE) for Baileys pairing, shows linked phone/status, lets owner configure target AI Agent phone/JID, sends transcribed text to that JID, and only triggers TTS on incoming replies from that JID. |
| FR-04 | Groq / ElevenLabs STT Pipeline | Inbound Zello Opus packets are decoded into valid audio and transcribed via the selected Groq `whisper-large-v3-turbo` or ElevenLabs `scribe_v1` API with configurable language (`id`, `en`, `auto`). Groq also supports a prompt hint. Empty or silence-only audio is skipped without messaging WhatsApp. |
| FR-05 | Qwen / ElevenLabs TTS Pipeline | Outbound text is sanitized (markdown stripped, URLs cleaned, chunked when long), sent to the selected Qwen Cloud (DashScope) or ElevenLabs TTS API with configurable base URL, model, and voice, then encoded to Opus and streamed to Zello sequentially via a playback queue. |
| FR-06 | Live Telemetry & Activity Log | Dashboard displays real-time connection states (Zello, WhatsApp, STT config ready, TTS config ready) and recent bridge events (direction, text, STT/TTS latency in ms, error details) persisted in SQLite. |
| FR-07 | Test Bench Controls | Dashboard provides working "Test STT" (upload/record short clip or verify key), "Test TTS" (type text -> hear in browser or broadcast to Zello), and "Send Test WA" controls with real pass/fail feedback. |
| FR-08 | Runtime Hot-Reload of Config | Saving updated Zello, STT, TTS, or target JID settings in the dashboard applies immediately without restarting the Docker container. |

## 6. Non-Functional Requirements

- **Low-Spec VPS Budget:** Total container memory usage should stay under 250 MB during normal single-user operation on a 1-2 vCPU, 1-2 GB RAM VPS.
- **Local macOS Parity:** Must start on macOS via `npm run dev` with only Node.js 22+ and `ffmpeg` installed, without Docker.
- **Persistence:** All configuration, logs, and WhatsApp credentials live under `DATA_DIR` (default `./data` locally, `/data` in Docker) so Dokploy redeployments preserve state.
- **Security:** API keys and Zello secrets are encrypted at rest with AES-256-GCM using `APP_SECRET` and always returned masked to the browser.
- **Resilience:** Sequential audio playback queue prevents overlapping TTS broadcasts on Zello. Minimum/maximum audio duration guards (for example, ignore < 0.5s noise bursts, cap inbound audio at 120s) protect against accidental hot-mic loops and API quota waste.
- **Observability:** Structured JSON logs to stdout (visible in Dokploy container logs) plus `/api/health` returning live service readiness without leaking secrets.

## 7. Milestones

- **v1.0 (MVP):** Full single-container app (Dashboard + Auth + Zello WS/Opus + Groq/ElevenLabs STT + Baileys WA + Qwen/ElevenLabs TTS + SQLite + Dockerfile for Dokploy).
- **v1.1 (Hardening):** Voice Activity / silence trimming before STT, configurable max reply length or auto-summary before TTS, log search and export.
- **v1.2 (Optional Adapters):** External OpenWA REST/Webhook adapter option alongside built-in Baileys, plus optional fallback STT/TTS provider selection (such as local `whisper.cpp` or `edge-tts`).
