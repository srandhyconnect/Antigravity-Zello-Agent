# System Architecture: Muse-Zello

## 1. High-Level Topology

Muse-Zello runs as a **single Node.js (TypeScript) process** serving both the compiled Svelte operator dashboard and the real-time audio/messaging bridge. This keeps memory usage low on small VPS instances and allows running the complete system locally on macOS without Docker.

```text
                        ┌──────────────────────────────────────────────────────┐
                        │          Muse-Zello (Single Container / Process)     │
                        │                                                      │
 [Browser / Dashboard] ─┼─▶ HTTP + SSE (Fastify) ◀──▶ SQLite (/data/app.db)    │
                        │          │                       (AES-256-GCM keys)  │
                        │          ▼                                           │
                        │   Bridge Orchestrator (State Machine + Queues)       │
                        │     ├── Zello Client (WS + Opus decode/encode)       │
                        │     ├── Audio Pipeline (ffmpeg + text sanitizer)     │
                        │     ├── STT Provider (Groq / ElevenLabs Scribe)      │
                        │     ├── TTS Provider (Qwen / ElevenLabs API)         │
                        │     └── WhatsApp Client (Baileys -> /data/wa-auth)   │
                        └───────────────┬──────────────────────┬───────────────┘
                                        │                      │
                                        ▼                      ▼
                         Zello Channel API (WSS)        WhatsApp Servers
                         Groq / ElevenLabs APIs (HTTPS)    (AI Agent Chat)
                         Qwen Cloud DashScope (HTTPS)
```

## 2. Technology Stack

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Runtime | Node.js 22 LTS + TypeScript | Native ESM, built-in `fetch`, stable Baileys ecosystem, low memory overhead. |
| HTTP & Realtime | Fastify + Server-Sent Events (SSE) | Fast, minimal footprint, serves static Vite bundle + REST API + live QR/status/log stream on one port. |
| Frontend | Svelte 5 + Vite + TypeScript | Lightweight SPA compiled to static files in production; minimal runtime overhead and fast HMR via Vite proxy in `npm run dev`. |
| WhatsApp Engine | `@whiskeysockets/baileys` | Pure WebSocket protocol implementation; avoids Chromium/Puppeteer RAM overhead. |
| Zello Engine | `ws` + Opus (`@discordjs/opus` or `opusscript` + `ffmpeg`) | Handles Zello Channel API JSON commands and binary Opus frames directly. |
| Audio Transcoding | `ffmpeg` (child process) | Reliable cross-platform audio resampling and format conversion (WAV/MP3/PCM/Opus) on macOS and Debian/Alpine Docker. |
| Database | SQLite (`better-sqlite3`) | Zero external DB service, synchronous fast reads/writes, single file backup inside `/data`. |
| Deployment | Single `Dockerfile` (`node:22-slim` + `ffmpeg`) | Native build and volume mounting on Dokploy. |

## 3. Directory & Module Boundaries

```text
muse-zello/
├── src/
│   ├── server/
│   │   ├── index.ts             # Entry point: boot DB, orchestrator, HTTP server
│   │   ├── auth.ts              # Password login, HMAC-signed HttpOnly session cookie
│   │   ├── routes/
│   │   │   ├── health.ts        # GET /api/health
│   │   │   ├── config.ts        # GET/PUT masked settings & hot-reload trigger
│   │   │   ├── whatsapp.ts      # QR state, reconnect, logout/reset, test message
│   │   │   ├── zello.ts         # Connect/disconnect, test broadcast
│   │   │   ├── testbench.ts     # Test STT / Test TTS endpoints
│   │   │   └── events.ts        # GET /api/events (SSE for status, QR, live logs)
│   ├── orchestrator/
│   │   └── bridge.ts            # Coordinates Zello <-> STT <-> WA <-> TTS queues
│   ├── bridges/
│   │   ├── zello/
│   │   │   ├── client.ts        # WebSocket lifecycle, logon, heartbeat, reconnect
│   │   │   ├── protocol.ts      # Binary header pack/unpack (packet type 0x01)
│   │   │   └── token.ts         # Consumer JWT generator (issuer + RSA private key)
│   │   └── whatsapp/
│   │       ├── interface.ts     # WhatsAppAdapter interface (for future OpenWA option)
│   │       └── baileys.ts       # Built-in Baileys client, JID filter, anti-loop cache
│   ├── providers/
│   │   ├── stt/
│   │   │   ├── interface.ts     # SttProvider interface
│   │   │   ├── groq.ts          # Groq OpenAI-compatible /audio/transcriptions client
│   │   │   └── elevenlabs.ts    # ElevenLabs Scribe /speech-to-text client
│   │   └── tts/
│   │       ├── interface.ts     # TtsProvider interface
│   │       ├── qwen.ts          # Alibaba Cloud DashScope / Qwen-TTS HTTP client
│   │       └── elevenlabs.ts    # ElevenLabs /text-to-speech/{voice_id} client
│   ├── audio/
│   │   ├── opus.ts              # Opus frame decode/encode helpers & Zello codec header
│   │   ├── ffmpeg.ts            # PCM <-> WAV/MP3 resampling helpers
│   │   └── sanitizer.ts         # Markdown stripper, URL cleaner, TTS chunker
│   ├── store/
│   │   ├── db.ts                # SQLite init & migrations
│   │   ├── crypto.ts            # AES-256-GCM encrypt/decrypt with APP_SECRET
│   │   ├── settings.ts          # Typed config load/save/mask
│   │   └── logs.ts              # Message & pipeline event log repository
│   └── web/                     # Svelte 5 + Vite dashboard source
├── Dockerfile
├── .env.example
└── package.json
```

## 4. Detailed Data Flows

### 4.1 Inbound Flow: Zello Voice -> WhatsApp Text

1. **Stream Start:** Zello sends JSON `on_stream_start` containing `stream_id`, `from` (Zello username), `codec: "opus"`, and `codec_header` (base64 encoded sample rate, frames per packet, frame size).
2. **Guard Checks:**
   - Reject if `from` equals the configured Zello bot username (anti-loop).
   - If `allowedSpeakers` is configured, reject if `from` is not in the allowlist.
3. **Packet Buffering:** Binary WebSocket frames with byte `0x01` (audio), matching `stream_id` (4 bytes big-endian), and `packet_id` (4 bytes big-endian) are collected in memory, bounded by `maxInboundSeconds` (default 120s).
4. **Stream Stop:** On `on_stream_stop` (or silence/safety timeout):
   - Ignore clips shorter than `minInboundMs` (default 500ms) to filter accidental PTT taps.
   - Decode collected Opus packets to 16 kHz mono PCM, then wrap as WAV (or OGG) buffer.
5. **STT (Groq or ElevenLabs):**
   - `POST https://api.groq.com/openai/v1/audio/transcriptions` with `multipart/form-data`: `file`, `model: "whisper-large-v3-turbo"`, optional `language` (for example, `id`), and `response_format: "json"`.
   - When ElevenLabs is selected, `POST https://api.elevenlabs.io/v1/speech-to-text` with `xi-api-key` and `multipart/form-data`: `file`, `model_id: "scribe_v1"`, and optional `language_code`.
   - Record STT latency and transcribed text. If empty/whitespace, log as skipped and stop.
6. **WhatsApp Delivery (Baileys):**
   - Send text via `sock.sendMessage(targetJid, { text })`.
   - Store the returned WhatsApp message ID in a short-lived in-memory LRU set (`sentMessageIds`) to guarantee anti-loop protection.
   - Persist log entry in SQLite and emit SSE event to dashboard.

### 4.2 Outbound Flow: WhatsApp AI Reply -> Zello Voice

1. **Message Event:** Baileys emits `messages.upsert` (`type: "notify"`).
2. **Strict Filter:**
   - Ignore if `msg.key.fromMe === true` or `sentMessageIds.has(msg.key.id)`.
   - Ignore if `msg.key.remoteJid !== normalizedTargetJid`.
   - Extract text from `conversation` or `extendedTextMessage.text`. Ignore non-text messages in v1 (log as ignored media).
3. **Text Sanitization & Chunking:**
   - Strip markdown syntax (`**`, `*`, `` ` ``, `#`, `>`), collapse repeated whitespace/newlines, replace raw long URLs with a spoken placeholder (for example, `"tautan"`), and remove decorative emojis if configured.
   - Split text on sentence boundaries into chunks (default max ~400-500 characters per chunk) so TTS requests remain fast and Zello streams stay concise.
4. **Sequential Playback Queue:**
   - Enqueue chunks into a FIFO audio queue so multiple WhatsApp messages or chunks never overlap on the Zello channel.
5. **TTS (Qwen Cloud / DashScope or ElevenLabs):**
   - Send sanitized text to configured Qwen Cloud DashScope TTS endpoint (supporting configurable region URL: International `dashscope-intl.aliyuncs.com` or China `dashscope.aliyuncs.com`, model such as `qwen3-tts-flash` or `cosyvoice-v2`, and voice ID).
   - When ElevenLabs is selected, `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128` with `xi-api-key`, `text`, and `model_id` (default `eleven_multilingual_v2`).
   - Download or receive audio bytes (WAV/MP3/PCM).
6. **Opus Encoding & Paced Zello Stream:**
   - Convert TTS audio via `ffmpeg` to 16 kHz mono signed 16-bit PCM.
   - Encode PCM into Opus frames (for example, 60 ms frame size, 1 frame per packet) and compute Zello's 4-byte `codec_header` (sample rate LE uint16, frames per packet uint8, frame size ms uint8).
   - Send JSON `start_stream` command and wait for Zello's `stream_id` response.
   - Stream binary audio packets (`0x01` + `stream_id` + `packet_id` + Opus payload) paced using a drift-compensated timer matching frame duration (60 ms per packet) so Zello plays cleanly without buffer overrun.
   - Send JSON `stop_stream` command with `stream_id`.
   - Persist log entry and emit SSE update to dashboard.

## 5. Zello Channel API Protocol Notes

- **Consumer / Friends & Family:** Connects to `wss://zello.io/ws`. Requires an RS256-signed JWT `auth_token` generated from the Zello Developer `issuer` and PEM private key (or a pre-generated token), plus `username`, `password`, and `channel`.
- **Zello Work:** Connects to `wss://zellowork.io/ws/<network_name>`. Uses `username`, `password`, and `channel` (`auth_token` optional/omitted).
- **Reconnection:** WebSocket client monitors ping/pong keepalives and reconnects with capped exponential backoff (2s up to 60s) when disconnected.

## 6. SQLite Schema & Secret Management

Database file: `${DATA_DIR}/muse-zello.db` (WAL mode enabled).

### Table: `settings`
- `key TEXT PRIMARY KEY` (for example, `zello`, `whatsapp`, `stt`, `tts`, `bridge`)
- `value_json TEXT NOT NULL` (JSON payload; sensitive fields encrypted before serialization)
- `updated_at INTEGER NOT NULL`

### Table: `activity_logs`
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `created_at INTEGER NOT NULL`
- `direction TEXT NOT NULL` (`zello_to_wa` | `wa_to_zello` | `system`)
- `status TEXT NOT NULL` (`ok` | `skipped` | `error`)
- `sender TEXT`
- `text_content TEXT`
- `stt_ms INTEGER`
- `tts_ms INTEGER`
- `audio_ms INTEGER`
- `error_message TEXT`

Retention: automatically prune `activity_logs` beyond the most recent 1,000 rows to keep disk usage flat on small VPS instances.

### Encryption at Rest
- Sensitive fields (`zello.password`, `zello.privateKey`, `zello.authToken`, `stt.apiKey`, `tts.apiKey`) are encrypted with `AES-256-GCM` using a 32-byte key derived from `APP_SECRET`.
- API responses replace encrypted values with `{ configured: true, masked: "gsk_...4f2a" }` so the browser can show status without exposing raw keys.

## 7. Security Boundaries

- **Single Admin Session:** `ADMIN_PASSWORD` is verified with timing-safe comparison. Successful login issues an HMAC-SHA256 signed session cookie (`HttpOnly`, `SameSite=Lax`, `Secure` when behind HTTPS).
- **Rate Limiting:** Basic login rate limiting protects against brute-force attempts on the public Dokploy domain.
- **No Raw Secrets in Logs:** Structured logger redacts authorization headers, tokens, passwords, and private keys.

## 8. Local Dev vs Dokploy Production

| Aspect | Local macOS Dev | Dokploy Production |
|--------|-----------------|--------------------|
| Command | `npm run dev` (API + Vite dev server) | `node dist/server/index.js` (serves API + built `dist/web`) |
| Docker | Not required | Single container built from root `Dockerfile` |
| Data Directory | `./data/` (gitignored) | `/data` (Dokploy persistent volume mount) |
| Dependencies | Local Node 22 + Homebrew `ffmpeg` | `node:22-slim` + `apt-get install -y ffmpeg` |
| TLS / HTTPS | Plain `http://localhost:3000` | Terminated by Dokploy Traefik reverse proxy |

### Health Check Contract (`GET /api/health`)
Returns HTTP `200` when the HTTP server and SQLite database are responsive:

```json
{
  "status": "ok",
  "uptimeSec": 1420,
  "zello": "connected",
  "whatsapp": "connected"
}
```
