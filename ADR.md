# Architecture Decision Records (ADR): Muse-Zello

This document records the major architectural decisions for Muse-Zello, the alternatives considered, and the trade-offs accepted.

---

## ADR-001: Single-Container Node.js/TypeScript Monolith Over Dual Containers

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
The initial plan considered deploying two containers on Dokploy: one for the Muse-Zello dashboard/bridge and a second for a self-hosted OpenWhatsApp gateway. The deployment target is a single-user, low-spec VPS (1-2 vCPU, 1-2 GB RAM), and the owner wants to run and test the full system directly on a MacBook without starting Docker.

### Decision
Build Muse-Zello as a single Node.js and TypeScript application that bundles the Svelte dashboard (static build served by Fastify), the Zello Channel API bridge, the STT/TTS clients, and the WhatsApp client in one process and one Docker container.

### Alternatives Considered
1. **Two containers (Muse-Zello + OpenWA):** Cleaner process isolation and independent WhatsApp restarts, but requires inter-container webhook setup, higher baseline RAM, and Docker Compose during local MacBook testing.
2. **Python backend + Node.js WhatsApp container:** Good Python ecosystem for audio, but forces two runtimes and two containers because mature WhatsApp Web libraries (Baileys) live in Node.js.

### Consequences
- **Positive:** Runs locally on macOS with `npm run dev` (no Docker needed). Total memory footprint stays around 100-250 MB on a low-spec VPS. Zero webhook configuration between services.
- **Negative:** Restarting or redeploying the container disconnects WhatsApp briefly (2-5 seconds automatic reconnect using persisted credentials). Acceptable for a single-user setup.

---

## ADR-002: Built-In Baileys Over Puppeteer/Chromium (`whatsapp-web.js`)

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Self-hosted WhatsApp automation libraries fall into two main categories: browser automation (`whatsapp-web.js`, running headless Chromium) and direct WebSocket multi-device protocol clients (`@whiskeysockets/baileys`).

### Decision
Use `@whiskeysockets/baileys` directly inside the Node.js process, behind a clean `WhatsAppAdapter` interface so an external OpenWA HTTP/Webhook adapter can still be added later if desired.

### Alternatives Considered
1. **`whatsapp-web.js` (Puppeteer/Chromium):** Consumes 500 MB-1 GB RAM and heavy CPU spikes on low-spec VPS instances, plus bloats Docker images.
2. **Official WhatsApp Cloud API:** Requires a verified business account, webhook public domain, and cannot act as a personal user messaging an existing WhatsApp bot chat directly.

### Consequences
- **Positive:** Minimal RAM and image size, instant QR streaming to the dashboard over SSE, works identically on macOS Apple Silicon and Linux VPS.
- **Negative:** Baileys tracks unofficial WhatsApp Web protocol changes, so periodic dependency updates may be required if WhatsApp updates its handshake.

---

## ADR-003: Groq Whisper API (`whisper-large-v3-turbo`) as Default STT with ElevenLabs Option

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Self-hosted CPU STT engines (`whisper.cpp`, `faster-whisper`, `Vosk`) can run on a low-spec VPS, but running a model accurate enough for Indonesian speech (`small` or larger) consumes significant RAM/CPU and adds 5-15+ seconds of latency per utterance.

### Decision
Use Groq API's free tier (`whisper-large-v3-turbo`) as the default STT provider behind an `SttProvider` interface, with ElevenLabs Scribe as an optional API provider selectable in the dashboard.

### Alternatives Considered
1. **Local `whisper.cpp` (`small-q5_1`):** Fully offline and private, but slow on 1-2 vCPU and competes for RAM with the bridge and WhatsApp client.
2. **Deepgram / AssemblyAI:** Great streaming options, but free access relies on finite developer trial credits rather than an ongoing free rate-limited tier, and Zello PTT audio is already bursty (batch-friendly).

### Consequences
- **Positive:** Sub-second transcription, strong Indonesian and mixed Indonesian-English accuracy, zero CPU/RAM burden on the VPS, and free tier limits (20 RPM, 2,000 RPD, 7,200 audio sec/hour, 28,800 audio sec/day at time of writing) easily cover solo daily usage.
- **Negative:** Audio clips are sent to the selected provider over HTTPS and depend on internet availability and provider pricing/limits. Modular `SttProvider` interface preserves the option to plug in local `whisper.cpp` or another provider later.

---

## ADR-004: Qwen Cloud (DashScope) as Primary TTS with Mandatory Text Sanitization

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
WhatsApp AI Agents frequently reply with markdown formatting (`**bold**`, bullet lists, code blocks, long URLs) and multi-paragraph answers. Feeding raw markdown directly to TTS produces awkward spoken punctuation and overly long Zello broadcasts.

### Decision
Integrate Qwen Cloud (Alibaba Cloud Model Studio / DashScope) TTS as the default `TtsProvider` with configurable endpoint region, model, and voice, preceded by a dedicated text sanitization and sentence-chunking stage.

### Alternatives Considered
1. **Local Piper/Coqui TTS:** Offline, but adds model storage/RAM overhead and limited natural Indonesian voice quality compared to cloud TTS.
2. **Sending raw WhatsApp text straight to TTS:** Simpler, but causes poor listening experience in Zello when AI replies include links or markdown symbols.

### Consequences
- **Positive:** High voice quality with minimal VPS compute, clean spoken playback over Zello, and modular `TtsProvider` interface allows adding fallback providers (such as `edge-tts`) in future releases.
- **Negative:** Requires a valid Qwen Cloud (DashScope) API key and network round-trip; Indonesian pronunciation quality should be verified per selected Qwen/CosyVoice model using the dashboard's Test TTS control.

---

## ADR-005: SQLite with Application-Level Encryption Over External Database Services

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
The dashboard stores Zello credentials, API keys, target WhatsApp JIDs, and recent activity logs. Running PostgreSQL or Redis alongside the app would increase container count, setup friction on macOS, and memory consumption on the VPS.

### Decision
Use embedded SQLite (`better-sqlite3`, WAL mode) stored at `${DATA_DIR}/muse-zello.db`, encrypting secret fields with `AES-256-GCM` using `APP_SECRET` from environment variables.

### Alternatives Considered
1. **Plain `.env` file only:** Cannot update credentials smoothly from the web dashboard without rewriting env files and restarting.
2. **PostgreSQL + Redis:** Overkill for a single-user personal tool with low write volume.

### Consequences
- **Positive:** Zero external database containers, instant local setup on macOS, straightforward backup (single `/data` directory), secrets protected at rest.
- **Negative:** Losing `APP_SECRET` makes previously stored encrypted credentials unreadable (owner simply re-enters them in the dashboard).

---

## ADR-006: Direct Zello Channel API WebSocket and Paced Opus Streaming

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
Zello Channel API communicates via JSON commands and raw binary Opus packets over WebSocket (`wss://zello.io/ws` or `wss://zellowork.io/ws`), rather than REST file uploads. Sending Opus packets faster than real time causes choppy or dropped audio in Zello clients.

### Decision
Implement a dedicated Zello Channel API client inside the Node.js process that decodes inbound Opus frames for STT and encodes outbound TTS audio (via `ffmpeg` + Opus encoder) into paced frames matching the declared `packet_duration`, driven by a sequential FIFO playback queue.

### Alternatives Considered
1. **Virtual audio cable + Zello desktop client:** Fragile, requires GUI/audio hardware, cannot run cleanly in a headless Linux Docker container on Dokploy.

### Consequences
- **Positive:** Fully headless, reliable in Docker on Linux and natively on macOS, supports clean sequential playback without overlapping transmissions.
- **Negative:** Requires `ffmpeg` installed in the runtime environment and careful timing logic for outbound Opus packet pacing.

---

## ADR-007: Single Persistent Volume Layout for Dokploy and Local Parity

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
In Dokploy, container filesystems are ephemeral across rebuilds and redeployments. Losing WhatsApp authentication files forces repeated QR code scans, and losing SQLite wipes all API configs.

### Decision
Store all mutable runtime state under one configurable `DATA_DIR` path (`./data` locally on macOS, `/data` mounted as a Dokploy persistent volume in production), containing `muse-zello.db` and `wa-auth/`.

### Consequences
- **Positive:** One volume mount in Dokploy preserves the entire state across deployments; identical folder layout works locally without Docker.
- **Negative:** Only one container replica should mount the same `/data` volume at a time (SQLite and Baileys single-session constraint, which naturally matches single-user deployment).

---

## ADR-008: Svelte 5 + Vite Frontend Over React

- **Status:** Accepted
- **Date:** 2026-12-03

### Context
The operator dashboard needs reactive state for live Server-Sent Events (connection status, WhatsApp QR code updates, and real-time RX/TX activity logs) plus form management for API configuration, while staying lightweight to build and serve inside a single container.

### Decision
Build the dashboard frontend with Svelte 5, Vite, and TypeScript (`src/web/`), compiled to static assets (`dist/web/`) served by Fastify in production.

### Alternatives Considered
1. **React + Vite:** Mature ecosystem, but larger client runtime and more boilerplate for simple reactive forms and SSE stores.
2. **SvelteKit with Node adapter:** Adds SSR routing complexity when Fastify already owns the API, SSE stream, and long-lived Zello/WhatsApp background bridges.

### Consequences
- **Positive:** Smaller static bundle, clean scoped styling for Light/Dark design tokens, straightforward fine-grained reactivity for live SSE feeds, and fast local HMR via Vite proxy.
- **Negative:** Component ecosystem is smaller than React's, which is acceptable because Muse-Zello uses a focused custom UI following `DESIGN-SYSTEM.md`.

---

## ADR-009: Optional Isolated Gemini CLI Sidecar Sandbox Container for Dokploy

- **Status:** Accepted (Amends ADR-001 for Agent Sandbox deployments)
- **Date:** 2026-12-07

### Context
Running the Antigravity/Gemini CLI agent bridge (`scripts/agy-bridge.ts`) directly on the VPS host root OS requires SSH setup, exposes the host filesystem to agent tool executions, and adds firewall complexity (`172.17.0.1`). Bundling the agent CLI inside the same container as `muse-zello` would expose `/data/muse-zello.db`, `wa-auth/`, and `APP_SECRET` to agent commands, weakening the zero-exposure Credential Vault boundary.

### Decision
Provide an optional hardened non-root sidecar container (`Dockerfile.sandbox` + `agy-sandbox` service in `docker-compose.yml`) connected to `muse-zello` over a private Docker Compose internal network (`http://agy-sandbox:8787` <-> `http://muse-zello:3000`). The sandbox pre-installs `@google/gemini-cli`, `bun`, standard CLI utilities, and the built-in `graphify` skill, persists auth/skills under `/home/agent/.gemini`, and isolates work under `/workspace` with `cap_drop: [ALL]`, `no-new-privileges`, memory limits, and zero access to `/data` or the host OS.

### Consequences
- **Positive:** Single-step Dokploy Compose deployment with no host bridge required; strict security isolation between agent execution and encrypted credentials/WhatsApp auth; local macOS dev (`bun run dev` without Docker) remains unchanged.
- **Negative:** Adds one lightweight sidecar container when deploying with the built-in agent sandbox enabled. Pure Zello-to-WhatsApp single-container users can still deploy root `Dockerfile` alone.
