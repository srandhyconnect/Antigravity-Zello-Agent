<div align="center">

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/antigravity-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/antigravity-logo.svg" />
    <img alt="Google Antigravity" src="./docs/assets/antigravity-logo.svg" height="40" />
  </picture>
  &nbsp;&nbsp;&nbsp;&times;&nbsp;&nbsp;&nbsp;
  <img alt="Zello" src="./docs/assets/zello-logo.svg" height="32" />
</p>

<h1>Antigravity-Zello-Agent</h1>

<p>
  Self-hosted voice coordinator, multi-channel AI agent bridge, and operator console connecting
  <strong>Zello Push-to-Talk</strong>, <strong>WhatsApp</strong>, and an isolated
  <strong>Antigravity CLI (<code>agy</code>) sandbox</strong> in a single Bun + TypeScript deployment.
</p>

<p>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-B84700?style=flat-square" /></a>
  <a href="https://bun.sh"><img alt="Runtime: Bun 1.2+" src="https://img.shields.io/badge/Runtime-Bun_1.2+-1A1917?style=flat-square" /></a>
  <a href="https://svelte.dev"><img alt="Console: Svelte 5" src="https://img.shields.io/badge/Console-Svelte_5-FF3E00?style=flat-square" /></a>
  <a href="./docker-compose.yml"><img alt="Deploy: Docker & Dokploy" src="https://img.shields.io/badge/Deploy-Docker_%26_Dokploy-2496ED?style=flat-square" /></a>
</p>

<p>
  <a href="#system-architecture">Architecture</a> &middot;
  <a href="#key-capabilities">Capabilities</a> &middot;
  <a href="#dashboard-navigation-map">Dashboard</a> &middot;
  <a href="#quick-start-local-development">Local Setup</a> &middot;
  <a href="#production-deployment-on-dokploy">Dokploy Deploy</a> &middot;
  <a href="#environment-variables">Env Reference</a> &middot;
  <a href="#documentation">Docs</a> &middot;
  <a href="#license">License</a>
</p>

</div>

---

Talk hands-free over Zello Push-to-Talk or message your Radio Coordinator directly from WhatsApp. Send and receive files, run coding or server tasks inside a hardened non-root Docker sandbox, sign in to Antigravity CLI from a live browser terminal, manage `SKILL.md` runbooks and MCP tool servers, and inspect your codebase dependencies in an interactive Code Graph.

## System Architecture

```text
                       +----------------------------------------------------------------+
                       |         antigravity-zello-agent (Control Plane & Bridge)       |
                       |                                                                |
[Browser Console] -----+--> Fastify HTTP + SSE + Auth <--> SQLite (/data)               |
 (Svelte 5 + Vite)     |           |                       (AES-256-GCM encrypted)      |
                       |           v                                                    |
                       |    Bridge Orchestrator (Radio Coordinator + Playback Queues)   |
                       |      |-- Zello Client (WSS + Opus + Radio FX + Barge-In)       |
                       |      |-- Voice Identity (ONNX / Acoustic MFCC Speaker ID)      |
                       |      |-- STT Providers (Groq Whisper / ElevenLabs Scribe)      |
                       |      |-- TTS Providers (Qwen / ElevenLabs / Google Gemini/Cloud|
                       |      |-- Gemini Live Native Audio Voice Agent (WebSocket)      |
                       |      |-- WhatsApp Coordinator (Baileys, Allowlist, Files)      |
                       |      |-- Telegram Bot Bridge (Long-Polling, Allowlist, Voice) |
                       |      |-- Sandboxed File Manager & Zero-Exposure Vault Broker   |
                       +--------------------+-----------------------+-------------------+
                                            |                       |
                     Docker internal net    |                       | External APIs (HTTPS/WSS)
                  http://agy-sandbox:8787   |                       v
                                            v             Zello / WhatsApp / Groq / Qwen /
                       +--------------------------------+ Google Gemini / ElevenLabs
                       |   agy-sandbox (Optional, Hardened Non-Root Sidecar)            |
                       |   - Native Antigravity CLI (`agy`) + Bun + git + ssh           |
                       |   - Native Bun PTY + xterm.js ANSI SSE Terminal & OAuth Flow   |
                       |   - Built-in `graphify` Skill + Code Graph Scanner             |
                       |   - Persistent /home/agent/.gemini & /workspace                |
                       |   - cap_drop: ALL, no-new-privileges, zero /data mount         |
                       +----------------------------------------------------------------+
```

## Key Capabilities

### Voice and Zello Radio Bridge
- **Zello Push-to-Talk WebSocket Bridge:** Supports Consumer (`wss://zello.io/ws` with RS256 JWT) and Zello Work (`wss://zellowork.io/ws/<network>`), drift-compensated Opus frame pacing, automatic reconnect, barge-in interruption when the operator speaks again, and optional analog walkie-talkie Radio FX.
- **Multi-Provider STT and TTS:**
  - Speech-to-Text: Groq (`whisper-large-v3-turbo`, default) and ElevenLabs Scribe (`scribe_v1`).
  - Text-to-Speech: F5-TTS (Local GPU Voice Cloning Server + Voice Studio), Microsoft Edge TTS (Free Neural, no API key required), Qwen Cloud (DashScope), ElevenLabs, Google Gemini TTS, Google Gemini Live WebSocket, and Google Cloud TTS (Chirp3-HD and WaveNet voices), with deterministic markdown stripping and sentence chunking before synthesis.
- **Gemini Live Native Audio Mode:** End-to-end bidirectional WebSocket voice agent with pre-tool interim audio acknowledgements while tool calls execute.
- **Speaker Voice Identity:** Local speaker recognition (`sherpa-onnx-node` with a zero-dependency Acoustic MFCC fallback), automatic capture of unknown speakers, profile enrollment and merging, and an optional owner-only command guard.

### WhatsApp Direct Radio Coordinator
- **Direct Coordinator Chat:** Authorized WhatsApp contacts, or your own Self-Chat protected by outbound text and message-ID fingerprinting, talk directly to the Radio Coordinator.
- **Strict Default-Deny Isolation:** An inbound contact allowlist paired with a server-side outbound JID guard (`src/orchestrator/whatsapp-routing.ts`) ensures the agent never replies to or messages unauthorized chats.
- **Flexible Reply and Audio Routing:** Route replies to `same_chat`, `fixed_target`, or `zello_only`, toggle automatic Zello voice broadcast per reply, or override per message with `/voice` and `/silent`.
- **Bidirectional File Transfer:** Incoming WhatsApp attachments save into the managed workspace and pass into agent context. The agent sends reports or generated files back to WhatsApp via `scripts/agy-whatsapp.ts` or `[[SEND_WA_FILE: ...]]`.

### Telegram Bot Bridge and Routing
- **Zero-Dependency Bot API Polling:** Connect a `@BotFather` token encrypted at rest with AES-256-GCM (`APP_SECRET`) using native HTTP long-polling (`getUpdates`).
- **Strict Chat ID Isolation and Discovery:** Default-deny inbound and outbound Chat ID guard (`src/orchestrator/telegram-routing.ts`) with a built-in Recent Detected Chats discovery table so you can approve your numeric Chat ID in one click.
- **Voice Notes, Files, and Zello Bridging:** Transcribe incoming Telegram voice notes via configured STT, exchange documents and photos with the Radio Coordinator and File Manager, mirror Zello transcripts or background subagent updates to Telegram, and control Zello playback per message with `/voice` and `/silent`.

### Sandboxed Antigravity CLI, Terminal, Skills, MCP, and Code Graph
- **Hardened Sidecar Sandbox (`agy-sandbox`):** Built on `oven/bun:1-slim` with the official native Antigravity CLI (`agy`) binary (supporting `linux/amd64` and `linux/arm64` with zero Node.js/npm overhead). Runs as non-root `agent` (UID `1000`) with `cap_drop: ALL`, `no-new-privileges`, process/memory limits, and zero bind mount to `/data` or the host root.
- **Interactive xterm.js PTY Terminal and Remote OAuth:** The **Antigravity Terminal** tab connects to a native Bun PTY over a real-time ANSI SSE stream with live window resizing and TUI box-drawing support. Launch interactive `agy` sessions, run shell commands, or complete Remote SSH Google OAuth login directly in the browser with credentials persisted in `agy_sandbox_config`.
- **Skills and MCP Manager:** Create, edit, import, and delete `SKILL.md` runbooks (global and workspace scopes) and register or toggle MCP tool servers from the console.
- **Built-In `graphify` Skill and Code Graph Tab:** Pre-provisions the `graphify` skill alongside a zero-dependency workspace dependency scanner (`src/graph/scanner.ts`) that writes and reads `graphify-out/graph.json`. Explore folder clusters, module nodes, exported symbols, and incoming/outgoing imports in a pan/zoom SVG canvas or accessible list view.

### Operator Console and Security
- **Real-Time Telemetry:** Live HTML5 canvas RX/TX transmission oscilloscope and S-Meter on the **Dashboard** tab, backed by a dedicated **Activity Log** tab with status filtering and SSE updates.
- **Sandboxed File Manager:** Upload, browse, move, delete, download, and forward WhatsApp or agent-created files directly from the browser inside a path-jailed `/data/files` directory.
- **Soul Persona and Long-Term Memory:** Configure the agent's name, speaking style, voice rules, and searchable persistent memories with live prompt preview.
- **Zero-Exposure Credential Vault:** Encrypts server and API secrets at rest with AES-256-GCM (`APP_SECRET`). Agents resolve secrets in memory via `scripts/agy-vault.ts` without raw values appearing in prompts, HTTP responses, or logs.
- **Theme System:** Ships WCAG AA verified **Field Paper** (Light) and **Night Desk** (Dark) signature themes plus curated DaisyUI 5 themes and a collapsible grouped sidebar (`Ctrl/Cmd+\`).

## Dashboard Navigation Map

| Section | Tab | Purpose |
|---------|-----|---------|
| **Monitoring** | **Dashboard** | Live RX/TX radio oscilloscope, S-Meter, bridge health, and quick actions |
| **Monitoring** | **Activity Log** | Full chronological RX/TX transcripts, latencies, and error filter |
| **Channels & Routing** | **Zello Channel** | Zello Consumer/Work credentials, speaker allowlist, reconnect/disconnect |
| **Channels & Routing** | **WhatsApp** | Baileys QR pairing, strict contact allowlist, Self-Chat, reply routing, Zello audio toggle |
| **Channels & Routing** | **Telegram Bot** | `@BotFather` token polling, strict Chat ID allowlist, voice note STT, Zello mirror & routing |
| **AI Agent & Persona** | **Antigravity CLI** | Host/sandbox bridge URL, Bearer token, Gemini Live voice settings, live prompt test |
| **AI Agent & Persona** | **Antigravity Terminal** | Interactive `xterm.js` Bun PTY terminal, `agy` CLI TUI, and Google Auth login |
| **AI Agent & Persona** | **Code Graph** | Interactive SVG module dependency graph, node inspector, exports, Graph/List toggle |
| **AI Agent & Persona** | **Soul & Memory** | Agent identity, speaking rules, prompt preview, and long-term memory CRUD |
| **AI Agent & Persona** | **Gemini Skills** | Create, edit, import, and remove `SKILL.md` runbooks (includes built-in `graphify`) |
| **AI Agent & Persona** | **Subagents & Jobs** | Live background worker monitor, execution logs, and job cancellation |
| **AI Agent & Persona** | **MCP Servers** | Register, toggle, and remove MCP tool servers on the bridge |
| **Voice Pipeline** | **Speech-to-Text** | Groq Whisper / ElevenLabs Scribe config and Voice Identity speaker profiles |
| **Voice Pipeline** | **Text-to-Speech** | F5-TTS GPU, Microsoft Edge (Free Neural), Qwen, ElevenLabs, and Google TTS config, chunking, and Radio FX |
| **Voice Pipeline** | **F5-TTS Studio** | Upload or record voice profiles, manage cloned voices, monitor GPU VRAM, and preview synthesis |
| **Tools & Vault** | **File Manager** | Upload, organize, move, delete, download, and forward files to WhatsApp |
| **Tools & Vault** | **Credential Vault** | Encrypted zero-exposure secret store for agent broker scripts |
| **Tools & Vault** | **Test Bench** | End-to-end STT audio upload/recording, TTS browser preview/Zello broadcast, WhatsApp test |

## Quick Start: Local Development

Runs natively on macOS and Linux without Docker.

### Prerequisites
- [Bun](https://bun.sh) 1.2+ (or Node.js 22+)
- `ffmpeg` available on `PATH` (`brew install ffmpeg` on macOS, `apt install ffmpeg` on Debian/Ubuntu)

### Run Locally
```bash
# 1. Install dependencies
bun install

# 2. Configure local environment variables
cp .env.example .env
# Edit .env and set a strong ADMIN_PASSWORD and a 64-char hex APP_SECRET:
# openssl rand -hex 32

# 3. Start backend server + Svelte 5 Vite dev server
bun run dev
```

Open `http://localhost:5173` during development, or run a compiled production build on port `3000`:

```bash
bun run build
bun run start
```

### Optional: Run the Local Agent Bridge Without Docker
Connect your local Antigravity (`agy`) or Gemini (`gemini`) CLI to the local server:

```bash
AGY_BRIDGE_HOST=127.0.0.1 \
AGY_BRIDGE_PORT=8787 \
AGY_BRIDGE_SECRET="replace-with-min-16-char-secret" \
AGY_BIN=agy \
AGENT_BASE_URL="http://127.0.0.1:3000" \
bun run scripts/agy-bridge.ts
```

Then enable **Antigravity CLI** in the dashboard using `http://127.0.0.1:8787/v1/chat` and the same `AGY_BRIDGE_SECRET`.

## Production Deployment on Dokploy

### Option A: Docker Compose with Isolated `agy-sandbox` (Recommended)
Deploy this repository in Dokploy as a **Docker Compose** stack using [`docker-compose.yml`](./docker-compose.yml).

This starts two containers on a private internal bridge network (`agy_internal`):
1. `antigravity-zello-agent` (port `3000`, `mem_limit: 300m`, volume `antigravity_zello_data:/data`)
2. `agy-sandbox` (internal port `8787`, `mem_limit: 512m`, non-root native `agy` CLI container with persistent volumes `agy_sandbox_config` and `agy_sandbox_workspace`)

**Required Dokploy Environment Variables:**
```env
ADMIN_PASSWORD=<strong-operator-password-min-8-chars>
APP_SECRET=<64-char-hex-string-from-openssl-rand-hex-32>
AGY_BRIDGE_SECRET=<random-secret-min-16-chars>
COOKIE_SECURE=true
```

**First-Time Setup After Deploy:**
1. Expose service `antigravity-zello-agent` port `3000` behind your Dokploy HTTPS domain. Do not expose `agy-sandbox` port `8787` publicly.
2. Configure the health check path to `/api/health`.
3. Sign in to the dashboard with `ADMIN_PASSWORD`.
4. Confirm **AI Agent & Persona -> Antigravity CLI** points to `http://agy-sandbox:8787/v1/chat` with your `AGY_BRIDGE_SECRET` (pre-wired automatically via Compose environment variables).
5. Open **AI Agent & Persona -> Antigravity Terminal** to authenticate `agy` via the browser OAuth flow. Credentials persist in `agy_sandbox_config` across container redeploys.

### Option B: Single Container (Zello + WhatsApp + Cloud Voice Only)
If you do not need the sandboxed CLI sidecar, deploy the root [`Dockerfile`](./Dockerfile) as a single Dokploy Application:
1. Mount a persistent volume at `/data` (holds `antigravity-zello-agent.db`, `wa-auth/`, `files/`, and `voice-samples/`).
2. Set `PORT=3000`, `DATA_DIR=/data`, `ADMIN_PASSWORD`, `APP_SECRET`, and `COOKIE_SECURE=true`.
3. Set health check path `/api/health` and expose port `3000` over HTTPS.

## Environment Variables

| Variable | Default | Required | Description |
|----------|---------|----------|-------------|
| `PORT` | `3000` | No | HTTP listen port for Fastify (API + compiled Svelte 5 dashboard) |
| `HOST` | `0.0.0.0` | No | Bind host (`0.0.0.0` for Docker and Dokploy) |
| `DATA_DIR` | `./data` | No | Persistent storage directory (`/data` in Docker) |
| `ADMIN_PASSWORD` | `antigravity-zello-dev` | **Yes (prod)** | Dashboard operator login password (min 8 chars in production) |
| `APP_SECRET` | Derived fallback | **Yes (prod)** | 64-char hex secret for AES-256-GCM encryption and session cookie HMAC |
| `COOKIE_SECURE` | `false` | Prod HTTPS | Set `true` behind Dokploy / Traefik HTTPS |
| `TRUST_PROXY` | `true` | No | Trust reverse proxy headers (`X-Forwarded-*`) |
| `ELEVENLABS_API_KEY` | empty | No | Optional server-side override for the ElevenLabs JavaScript SDK |
| `AGY_BRIDGE_URL` | `http://agy-sandbox:8787/v1/chat` | Sandbox | Internal URL from main container to `agy-sandbox` |
| `AGY_BRIDGE_SECRET` | empty | Sandbox | Shared Bearer token between main container and `agy-sandbox` |
| `AGY_BIN` | `agy` | Sandbox | CLI executable inside `agy-sandbox` (`agy` or `gemini`) |
| `AGY_MODE` | `auto` | Sandbox | Default Antigravity CLI execution mode inside `agy-sandbox` |
| `AGY_SKIP_PERMISSIONS` | `true` | Sandbox | Enables `--dangerously-skip-permissions` inside the isolated sandbox container |
| `AGY_WORKSPACE` | `/workspace` | Sandbox | Working directory for agent commands and Code Graph scanning |
| `AGY_MAX_BG_JOBS` | `2` | Sandbox | Maximum concurrent background subagent jobs |
| `AGENT_BASE_URL` | `http://antigravity-zello-agent:3000` | Sandbox | Internal callback and vault broker URL for sandbox helper scripts |
| `GEMINI_API_KEY` | empty | No | Optional API key fallback for headless CLI runs without OAuth |

## Security and Isolation Guarantees

- **Zero Raw Secrets in Browser or Logs:** Provider keys, Zello private keys, bridge tokens, and Credential Vault values are encrypted at rest with AES-256-GCM (`APP_SECRET`). Dashboard APIs return masked previews only.
- **Session and CSRF Hardening:** Timing-safe password verification, per-IP and global login rate limiting (`429` with `Retry-After`), `HttpOnly` + `SameSite=Strict` HMAC-signed cookies, and strict same-origin CSRF checks on mutating routes.
- **WhatsApp Contact Isolation:** Default-deny inbound filtering plus a hard outbound JID guard prevent messages to unauthorized contacts.
- **Sandbox Separation:** `agy-sandbox` runs as non-root UID `1000`, drops all Linux capabilities (`cap_drop: ALL`), blocks privilege escalation (`no-new-privileges`), caps processes and RAM, and mounts neither `/data` nor the host filesystem.

## Verification and Development Commands

```bash
# Type-check server TypeScript and Svelte 5 components
bun run typecheck

# Run local unit and integration test suite
bun test

# Build production web dashboard and server bundle
bun run build
```

## Documentation

All design, architecture, and product specifications live inside [`docs/`](./docs/README.md):

- [docs/PRD.md](./docs/PRD.md): Product requirements, target operator, core user flows, and acceptance criteria.
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md): System topology, audio/voice pipeline, WhatsApp coordinator, sandbox bridge, Code Graph, and SQLite schema.
- [docs/DESIGN-SYSTEM.md](./docs/DESIGN-SYSTEM.md): Visual tokens, WCAG AA contrast verification, layout rules, and accessibility standards.
- [docs/ADR.md](./docs/ADR.md): Architecture Decision Records (`ADR-001` through `ADR-009`).
- [AGENTS.md](./AGENTS.md): Engineering rules and verification checklist for coding agents.

## License

This project is licensed under the **MIT License**. See [`LICENSE`](./LICENSE) for the full license text.

*Google Antigravity and Zello names and logos are trademarks of their respective owners and are displayed here solely to identify software integration support.*
