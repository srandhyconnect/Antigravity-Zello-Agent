# System Architecture: Antigravity-Zello-Agent

## 1. High-Level Topology

**Antigravity-Zello-Agent** runs as a fast **Bun + TypeScript** control-plane and real-time voice/messaging bridge (`antigravity-zello-agent`), paired with an optional hardened non-root sidecar sandbox container (`agy-sandbox`) for executing Gemini / Antigravity CLI, skills, MCP tools, interactive PTY auth, and codebase graph scanning.

```text
                       +----------------------------------------------------------------+
                       |        antigravity-zello-agent (Main Process / Container)      |
                       |                                                                |
[Browser Console] -----+--> Fastify HTTP + SSE + Auth <--> SQLite (/data)               |
 (Svelte 5 + Vite)     |           |                       (AES-256-GCM encrypted)      |
                       |           v                                                    |
                       |   Bridge Orchestrator (Radio Coordinator + Playback Queues)    |
                       |     |-- Zello Client (WSS + Opus + Radio FX + Barge-In)        |
                       |     |-- Voice Identity (ONNX / Acoustic MFCC Embedder)         |
                       |     |-- STT (Groq Whisper / ElevenLabs Scribe)                 |
                       |     |-- TTS (Microsoft Edge Free / Qwen / ElevenLabs / Google)   |
                       |     |-- Gemini Live Native Audio Voice Agent (WebSocket)       |
                       |     |-- WhatsApp Coordinator (Baileys + Allowlist + Files)     |
                       |     |-- File Manager Store (/data/files, path-jailed)          |
                       |     |-- Soul, Memory & Zero-Exposure Credential Vault          |
                       +--------------------+-----------------------+-------------------+
                                            |                       |
                    Private Docker Network  |                       | External APIs
                   (http://agy-sandbox:8787)|                       v
                                            v             Zello WSS, WhatsApp, Groq,
                       +--------------------------------+ Qwen, ElevenLabs, Google APIs
                       |   agy-sandbox (Hardened Non-Root Sidecar, UID 1000)            |
                       |   - scripts/agy-bridge.ts (NDJSON stream, subagents, skills,   |
                       |     MCP, PTY terminal + OAuth capture, Code Graph API)         |
                       |   - @google/gemini-cli + built-in graphify skill               |
                       |   - Volumes: /home/agent/.gemini & /workspace                  |
                       |   - cap_drop: ALL, no-new-privileges, zero /data access        |
                       +----------------------------------------------------------------+
```

## 2. Technology Stack

| Layer | Technology | Rationale |
|-------|------------|-----------|
| Runtime | Bun 1.2+ & TypeScript (Node 22 compatible) | Fast startup, built-in `bun:sqlite`, native ESM/TS execution, low RAM footprint. |
| HTTP & Realtime | Fastify 5 + Server-Sent Events (SSE) | Single port serves static Vite bundle, authenticated REST APIs, and live SSE snapshots/logs/QR. |
| Frontend | Svelte 5 + Vite 6 + Tailwind CSS 4 + DaisyUI 5 | Small static bundle, fine-grained runes reactivity, custom WCAG AA tokens + DaisyUI theme switcher. |
| Zello Engine | `ws` + `opusscript` + `ffmpeg` | Direct Zello Channel API JSON commands and drift-compensated paced binary Opus framing. |
| WhatsApp Engine | `@whiskeysockets/baileys` | Pure WebSocket multi-device protocol; zero Chromium/Puppeteer RAM overhead. |
| Voice Identity | `sherpa-onnx-node` + Acoustic MFCC fallback | Local speaker verification without external cloud voiceprint dependencies. |
| Agent Sandbox | `Dockerfile.sandbox` (`oven/bun:1-slim` + `@google/gemini-cli`) | Isolates CLI execution, PTY terminal, skills, and workspace from `/data` and host root. |
| Database | SQLite (`antigravity-zello-agent.db`, WAL mode) | Embedded persistence in `/data` with AES-256-GCM application-layer secret encryption. |

## 3. Repository & Module Layout

```text
Antigravity-Zello-Agent/
├── .agents/skills/graphify/SKILL.md   # Built-in Graphify codebase mapping skill
├── docs/                              # Project documentation (PRD, Architecture, Design System, ADR, logo assets)
├── scripts/
│   ├── agy-bridge.ts                  # Sandbox/host bridge (chat NDJSON, subagents, skills, MCP, PTY terminal, graph)
│   ├── agy-subagent.ts                # Background subagent worker launcher
│   ├── agy-vault.ts                   # Zero-exposure secret broker helper for agent commands
│   └── agy-whatsapp.ts                # Authorized outbound WhatsApp file/message helper
├── src/
│   ├── server/
│   │   ├── index.ts                   # Boot SQLite stores, orchestrator, and Fastify server
│   │   ├── dev.ts                     # Local dev launcher (backend + Vite dev server)
│   │   ├── env.ts                     # Environment loader & production password guards
│   │   ├── auth.ts                    # Timing-safe login, rate limiter, HMAC Strict cookies
│   │   └── app.ts                     # Fastify REST routes, CSRF guard, SSE stream, static web serving
│   ├── orchestrator/
│   │   ├── bridge.ts                  # Central Radio Coordinator state machine, RX/TX queues, barge-in
│   │   ├── telegram-routing.ts        # Strict default-deny Telegram Chat ID guard, reply routing & chunking
│   │   └── whatsapp-routing.ts        # Strict default-deny allowlist, Self-Chat, reply target & outbound JID guard
│   ├── bridges/
│   │   ├── zello/                     # Zello WS client, binary Opus packet framing, RS256 Consumer JWT
│   │   ├── whatsapp/                  # Baileys adapter, WhatsAppAdapter interface, WASA crypto helpers
│   │   ├── telegram/                  # Zero-dependency Telegram Bot API long-polling, sendMessage & sendDocument
│   │   ├── antigravity/               # HTTP/NDJSON bridge client (chat, monitor, skills, MCP, terminal, graph)
│   │   └── gemini-live/               # Bidirectional Gemini Live native audio WebSocket agent
│   ├── providers/
│   │   ├── stt/                       # Groq Whisper & ElevenLabs Scribe providers
│   │   └── tts/                       # F5-TTS GPU Cloning, Microsoft Edge Free Neural, Qwen, ElevenLabs, Google Gemini, Gemini Live, Google Cloud TTS
│   ├── audio/
│   │   ├── opus.ts                    # Opus encode/decode + Zello codec header helpers
│   │   ├── ffmpeg.ts                  # PCM / WAV / MP3 / Opus resampling helpers
│   │   ├── radio-fx.ts                # Optional analog carrier noise and end-of-TX click synthesis
│   │   ├── sanitizer.ts               # Markdown stripper, URL cleaner, and sentence chunker
│   │   └── voice-embedder.ts          # ONNX speaker embedding + Acoustic MFCC fallback
│   ├── graph/
│   │   └── scanner.ts                 # Zero-dependency AST/regex module scanner + graphify-out/graph.json loader
│   ├── store/
│   │   ├── db.ts                      # SQLite initialization & schema migrations
│   │   ├── crypto.ts                  # AES-256-GCM encrypt/decrypt + secret masking
│   │   ├── settings.ts                # Encrypted config repository with runtime hot-reload
│   │   ├── logs.ts                    # Activity log repository (auto-pruned)
│   │   ├── contacts.ts                # Cached WhatsApp contacts directory
│   │   ├── memory.ts                  # Long-term agent memory CRUD & search
│   │   ├── vault.ts                   # Zero-exposure encrypted Credential Vault store
│   │   ├── voice-profiles.ts          # Enrolled/unknown speaker voiceprints & WAV samples
│   │   └── files.ts                   # Path-jailed File Manager store (/data/files)
│   ├── shared/types.ts                # Shared TypeScript contracts (API, config, bridge, terminal, graph)
│   └── web/                           # Svelte 5 + Vite operator console (16 tabs)
├── tests/                             # 12 Bun test suites (75 tests)
├── Dockerfile                         # Main application container
├── Dockerfile.sandbox                 # Hardened non-root Gemini CLI sidecar container
└── docker-compose.yml                 # Dual-service Dokploy Compose stack (private agy_internal net)
```

## 4. Core Data Flows

### 4.1 Inbound Zello Voice -> Radio Coordinator -> Zello TX
1. Zello emits `on_stream_start` -> Opus frames -> `on_stream_stop`.
2. Guards reject bot self-audio, unauthorized speakers, clips shorter than `minInboundMs`, or clips exceeding `maxInboundSeconds`. If the operator starts speaking while the agent is transmitting, barge-in immediately interrupts active TX playback and clears queued chunks.
3. Optional **Voice Identity** runs in parallel with STT, matching the speaker against enrolled profiles or auto-capturing unknown speakers, and enforcing owner-only command policies when enabled.
4. **Pipeline mode:** Audio is transcribed via Groq or ElevenLabs STT, sent with Soul + Memory context to the Antigravity/Gemini CLI bridge over streaming NDJSON (`POST /v1/chat/stream`), sanitized, synthesized via the configured TTS provider, optionally processed with Radio FX, and streamed back to Zello in paced 60 ms Opus frames.
5. **Gemini Live mode:** Audio streams natively over WebSocket to `GeminiLiveVoiceAgent`, flushing pre-tool interim audio acknowledgements while tool calls execute.

### 4.2 WhatsApp Direct Coordinator Chat & File Transfer
1. Incoming `messages.upsert` passes through `src/orchestrator/whatsapp-routing.ts`:
   - Default-deny inbound isolation allows only explicitly configured contact JIDs (and optional Self-Chat protected by outbound text/message-ID fingerprinting).
   - Optional command prefix and per-message `/voice` or `/silent` overrides are parsed.
2. Incoming document/image/audio attachments are saved into the sandboxed File Manager (`/data/files/whatsapp-inbox/...`) and supplied to the Radio Coordinator as attachment context.
3. Agent replies pass through a hard server-side outbound JID guard before sending to `same_chat` or `fixed_target` (or suppressed in `zello_only` mode). If `speakRepliesToZello` (or `/voice`) is active, the reply is also broadcast to Zello.
4. Outbound files (`[[SEND_WA_FILE: <path>]]` or `POST /api/bridge/whatsapp/send-file` via `scripts/agy-whatsapp.ts`) are validated against the outbound JID guard before delivery.

### 4.3 Interactive Sandbox Terminal & Gemini CLI Auth
1. Dashboard calls `POST /api/antigravity/terminal/start` with `mode: "gemini_auth" | "gemini_cli" | "shell"`.
2. Fastify proxies with `Authorization: Bearer <bridgeSecret>` to `agy-sandbox` (`POST /v1/terminal/start`).
3. `SandboxTerminalManager` spawns a PTY-wrapped process (`script`) inside `/workspace`, strips ANSI control sequences into a bounded 64 KB rolling buffer, and scans output for Google OAuth URLs (`authUrl`).
4. Dashboard surfaces the detected `authUrl` in an OAuth helper panel and forwards submitted verification codes or shell commands via `POST /api/antigravity/terminal/input`.
5. Gemini CLI credentials persist inside `/home/agent/.gemini` (`agy_sandbox_config` volume).

### 4.4 Code Graph (`graphify` Skill & Zero-Dependency Scanner)
1. `GET /api/graph` requests `GET /v1/graph` from `agy-sandbox` (falling back cleanly to scanning local `process.cwd()` when the sandbox bridge is disabled/offline).
2. `src/graph/scanner.ts` checks for an existing `graphify-out/graph.json` (supporting both external `graphify` CLI `nodes`/`links` output and built-in scanner snapshots).
3. `POST /api/graph/scan` walks up to 400 workspace source files (`.ts/.tsx/.js/.jsx/.svelte/.py/.go`, skipping `node_modules`, `.git`, `dist`, `data`), extracts exported symbols and resolved relative imports, computes `inDegree`/`outDegree`, groups by folder cluster, and persists `graphify-out/graph.json`.

## 5. SQLite Schema & Persistence

All persistent app data lives in `${DATA_DIR}` (`./data` locally, `/data` in Docker):
- `${DATA_DIR}/antigravity-zello-agent.db`: SQLite database (WAL mode) storing `settings`, `activity_logs`, `whatsapp_contacts`, `wasa_secrets`, `agent_memories`, `credential_vault`, and `voice_profiles`.
- `${DATA_DIR}/wa-auth/`: Baileys multi-device session files.
- `${DATA_DIR}/files/`: Sandboxed File Manager root (inbox, bot outputs, uploads).
- `${DATA_DIR}/voice-samples/`: Enrolled and auto-captured WAV samples (bounded pruning).

## 6. Security Boundaries

- **Encrypted at Rest:** All provider keys, Zello secrets, bridge tokens, and Credential Vault values use AES-256-GCM keyed from `APP_SECRET`.
- **Zero Plaintext Exposure:** Dashboard APIs return masked previews only; `scripts/agy-vault.ts` injects resolved credentials directly into child processes/HTTP requests without printing them.
- **Session & CSRF Hardening:** Per-IP and global login rate limiting (`429` + `Retry-After`), timing-safe password check, `HttpOnly` + `SameSite=Strict` cookies, security headers, and strict same-origin checks on mutating routes.
- **Container Hardening (`agy-sandbox`):** Non-root UID `1000`, `cap_drop: [ALL]`, `no-new-privileges:true`, `pids_limit: 128`, `mem_limit: 512m` (`NODE_OPTIONS=--max-old-space-size=384`), private internal network only, no mount to `/data` or host filesystem.

## 7. Health Check Contract (`GET /api/health`)

Unauthenticated endpoint returning HTTP `200` when Fastify and SQLite are healthy without leaking secrets:

```json
{
  "status": "ok",
  "uptimeSec": 1420,
  "zello": "connected",
  "whatsapp": "connected",
  "antigravity": "connected"
}
```
