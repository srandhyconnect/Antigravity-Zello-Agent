# Architecture Decision Records (ADR): Antigravity-Zello-Agent

This document records the major architectural decisions for **Antigravity-Zello-Agent**, the alternatives considered, and the trade-offs accepted.

---

## ADR-001: Single Control-Plane Monolith for Voice & Messaging Bridges

- **Status:** Accepted (Amended by ADR-009 for optional Agent Sandbox deployments)
- **Date:** 2026-12-03

### Context
The primary deployment target is a single-user, low-spec VPS (1-2 vCPU, 1-2 GB RAM) on Dokploy, and the operator needs local macOS/Linux execution without Docker.

### Decision
Build **Antigravity-Zello-Agent** as a single Bun/TypeScript control-plane process that bundles the compiled Svelte 5 dashboard (served by Fastify), Zello Channel API bridge, STT/TTS clients, Gemini Live Voice Agent, and WhatsApp Baileys client in one container.

### Consequences
- **Positive:** Runs locally via `bun run dev` without Docker; main container memory footprint stays under 250 MB; zero webhook plumbing required between voice, WhatsApp, and dashboard.
- **Negative:** Restarting the main container briefly reconnects Zello and WhatsApp (2-5 seconds automatic recovery using persisted credentials).

---

## ADR-002: Built-In Baileys Over Puppeteer/Chromium

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Self-hosted WhatsApp integrations either automate headless Chromium (`whatsapp-web.js`) or speak the multi-device WebSocket protocol directly (`@whiskeysockets/baileys`).

### Decision
Use `@whiskeysockets/baileys` directly inside the main process behind a clean `WhatsAppAdapter` interface, paired with strict default-deny inbound allowlist and hard outbound JID isolation (`src/orchestrator/whatsapp-routing.ts`).

### Consequences
- **Positive:** Eliminates 500 MB-1 GB headless browser overhead, streams QR codes directly over SSE, and supports bidirectional file transfer and Self-Chat safely.
- **Negative:** Requires keeping Baileys updated if WhatsApp changes its multi-device protocol handshake.

---

## ADR-003: Groq Whisper (`whisper-large-v3-turbo`) Default STT with ElevenLabs Option

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Self-hosted CPU Whisper inference adds 5-15+ seconds of latency and high RAM usage on 1-2 vCPU VPS instances.

### Decision
Use Groq API (`whisper-large-v3-turbo`) as default STT behind an `SttProvider` interface, with ElevenLabs Scribe (`scribe_v1`) selectable in the dashboard, plus local Voice Identity (ONNX / Acoustic MFCC) running in parallel.

### Consequences
- **Positive:** Sub-second transcription with strong Indonesian and mixed Indonesian-English accuracy and minimal VPS CPU load.
- **Negative:** Depends on internet connectivity and provider API limits.

---

## ADR-004: Multi-Provider Cloud TTS with Mandatory Text Sanitization & Radio FX

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
AI replies often include markdown formatting, code fences, and long URLs that sound unnatural when read aloud over Push-to-Talk radio.

### Decision
Support Qwen Cloud (DashScope) as default TTS alongside Microsoft Edge Free Neural TTS (zero-key WebSocket synthesis with automatic clock-skew handling), ElevenLabs, Google Gemini TTS, Google Gemini Live WebSocket, and Google Cloud TTS, always preceded by deterministic text sanitization and sentence chunking (`src/audio/sanitizer.ts`) and optional analog Radio FX (`src/audio/radio-fx.ts`).

### Consequences
- **Positive:** Natural spoken output over Zello with low VPS compute and flexible provider choice.
- **Negative:** Requires valid provider API credentials and network round-trip.

---

## ADR-005: Embedded SQLite with Application-Level AES-256-GCM Encryption

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Storing Zello keys, provider API keys, Credential Vault entries, Soul memories, voice profiles, and activity logs in external databases adds unnecessary containers and RAM usage for a single-user deployment.

### Decision
Use embedded SQLite (WAL mode) at `${DATA_DIR}/antigravity-zello-agent.db`, encrypting all secret fields at rest with `AES-256-GCM` keyed from `APP_SECRET`.

### Consequences
- **Positive:** Zero external database containers, instant local dev, single `/data` directory backup, and zero plaintext secrets on disk or in HTTP responses.
- **Negative:** Rotating or losing `APP_SECRET` requires re-entering encrypted credentials in the dashboard.

---

## ADR-006: Direct Zello Channel API WebSocket, Paced Opus Streaming & Barge-In

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Zello Channel API communicates using JSON control messages and binary Opus frames over WebSocket. Unpaced frames cause choppy playback, and long replies need instant interruption when the operator talks again.

### Decision
Implement a direct Zello WebSocket client (`src/bridges/zello/`) with `ffmpeg` + Opus encoding, drift-compensated frame pacing matching `packet_duration`, sequential FIFO playback queues, and immediate barge-in interruption (`interruptBroadcast`).

### Consequences
- **Positive:** Clean headless operation on Linux Docker and macOS with responsive walkie-talkie ergonomics.
- **Negative:** Requires `ffmpeg` installed on `PATH`.

---

## ADR-007: Single Persistent Volume Layout (`/data`)

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Dokploy containers have ephemeral root filesystems across redeployments.

### Decision
Keep all mutable control-plane state under `DATA_DIR` (`./data` locally, `/data` mounted volume in production): `antigravity-zello-agent.db`, `wa-auth/`, `files/`, and `voice-samples/`.

### Consequences
- **Positive:** One persistent volume preserves all settings, WhatsApp login, files, and voice profiles across upgrades.
- **Negative:** Single replica per volume (matches single-user SQLite and Baileys constraints).

---

## ADR-008: Svelte 5 + Vite + DaisyUI Operator Console

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
The operator console needs fine-grained reactivity for live SSE status, oscilloscope rendering, interactive terminal polling, and SVG Code Graph manipulation while keeping static asset size compact.

### Decision
Build the frontend with Svelte 5, Vite 6, Tailwind CSS 4, and DaisyUI 5 (`src/web/`), compiled into static files (`dist/web/`) served by Fastify.

### Consequences
- **Positive:** Fast HMR locally, compact production bundle, clean custom WCAG AA theme tokens layered safely with DaisyUI themes.
- **Negative:** Keeps UI components custom-built inside `src/web/src/components/`.

---

## ADR-009: Isolated Non-Root Gemini CLI Sidecar Sandbox Container (`agy-sandbox`)

- **Status:** Accepted (Amends ADR-001 for Agent Sandbox deployments)
- **Date:** 2026-12-07

### Context
Running the agent bridge (`scripts/agy-bridge.ts`) directly on the VPS host root OS requires SSH configuration, exposes the host filesystem to agent tool commands, and complicates firewall rules. Conversely, running Gemini CLI inside the main `antigravity-zello-agent` container would expose `/data/antigravity-zello-agent.db`, `wa-auth/`, and `APP_SECRET` to agent commands, violating the Zero-Exposure Credential Vault boundary.

### Decision
Provide a hardened non-root sidecar container (`Dockerfile.sandbox` + `agy-sandbox` service in `docker-compose.yml`) connected to `antigravity-zello-agent` exclusively over a private Docker Compose internal network (`agy_internal`: `http://agy-sandbox:8787` <-> `http://antigravity-zello-agent:3000`). The sandbox uses `node:22-slim` with the Bun binary copied from `oven/bun:1-slim`, pre-installs `@google/gemini-cli` and the built-in `graphify` skill, persists Gemini auth and skills in `agy_sandbox_config` (`/home/agent/.gemini`), isolates work in `agy_sandbox_workspace` (`/workspace`), and enforces `user: "1000:1000"`, `cap_drop: [ALL]`, `no-new-privileges:true`, `pids_limit: 128`, and `mem_limit: 512m` (`NODE_OPTIONS=--max-old-space-size=384`) for low-spec VPS compatibility.

### Consequences
- **Positive:** One-step Dokploy Docker Compose deployment with built-in interactive browser OAuth login (`Gemini Terminal -> Connect Gemini CLI Auth`), strict isolation from `/data` and host root, and zero changes to local macOS `bun run dev` workflows.
- **Negative:** Adds one lightweight sidecar container when deploying with the built-in Gemini CLI sandbox. Users who only need Zello + WhatsApp + Cloud Voice can still deploy root `Dockerfile` alone.
