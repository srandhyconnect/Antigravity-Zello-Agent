# Antigravity-Zello-Agent

**Antigravity-Zello-Agent** is a self-hosted voice coordinator, multi-channel AI agent bridge, and operator console that connects **Zello Push-to-Talk**, **WhatsApp**, and an isolated **Gemini / Antigravity CLI sandbox** in one lightweight Bun + TypeScript deployment.

Talk hands-free through Zello or message your Radio Coordinator directly from WhatsApp, send and receive files, run coding or ops tasks in a hardened Docker sandbox, authenticate Gemini CLI directly from the web terminal, manage `SKILL.md` skills and MCP servers, and inspect your codebase architecture in an interactive **Code Graph**.

---

## System Architecture at a Glance

```text
                       +----------------------------------------------------------------+
                       |         antigravity-zello-agent (Control Plane & Bridge)       |
                       |                                                                |
[Browser Dashboard] ---+--> Fastify HTTP + SSE + Auth <--> SQLite (/data)               |
  (Svelte 5 + Vite)    |           |                       (AES-256-GCM encrypted)      |
                       |           v                                                    |
                       |    Bridge Orchestrator (Radio Coordinator + Queues)            |
                       |      |-- Zello Client (WSS + Opus + Radio FX + Barge-In)       |
                       |      |-- Voice Identity (ONNX / Acoustic MFCC Speaker ID)      |
                       |      |-- STT Providers (Groq Whisper / ElevenLabs Scribe)      |
                       |      |-- TTS Providers (Qwen / ElevenLabs / Google Gemini/Cloud|
                       |      |-- Gemini Live Native Audio Voice Agent (WebSocket)      |
                       |      |-- WhatsApp Coordinator (Baileys, Allowlist, Files)      |
                       |      |-- Sandboxed File Manager & Zero-Exposure Vault Broker   |
                       +--------------------+-----------------------+-------------------+
                                            |                       |
                     Docker internal net    |                       | External APIs (HTTPS/WSS)
                  http://agy-sandbox:8787   |                       v
                                            v             Zello / WhatsApp / Groq / Qwen /
                       +--------------------------------+ Google Gemini / ElevenLabs
                       |   agy-sandbox (Optional, Hardened Non-Root Container)          |
                       |   - @google/gemini-cli + Bun + git + python3                   |
                       |   - Interactive PTY Terminal & OAuth Auth Flow                 |
                       |   - Built-in graphify Skill + Code Graph Scanner               |
                       |   - Persistent /home/agent/.gemini & /workspace                |
                       |   - cap_drop: ALL, no-new-privileges, no host root access      |
                       +----------------------------------------------------------------+
```

---

## Key Capabilities

### Voice & Radio Bridge
- **Zello Push-to-Talk WebSocket Bridge:** Supports Consumer (`wss://zello.io/ws` with RS256 JWT) and Zello Work (`wss://zellowork.io/ws/<network>`), real-time paced Opus streaming, automatic reconnect, barge-in interruption, and optional analog walkie-talkie radio FX (subtle carrier noise and end-of-transmission click).
- **Multi-Provider STT & TTS:**
  - **STT:** Groq (`whisper-large-v3-turbo`, default) and ElevenLabs Scribe (`scribe_v1`).
  - **TTS:** Qwen Cloud / DashScope, ElevenLabs, Google Gemini TTS, Google Gemini Live WebSocket, and Google Cloud TTS (including Chirp3-HD and WaveNet voices).
- **Gemini Live Native Audio Mode:** Optional end-to-end low-latency voice interaction with pre-tool interim acknowledgements and tool-call execution.
- **Speaker Voice Identity:** Local speaker recognition (ONNX or zero-dependency Acoustic MFCC fallback), automatic unknown speaker capture, profile enrollment/merging, and optional owner-only command protection.

### WhatsApp Radio Coordinator
- **Direct Coordinator Chat:** Authorized WhatsApp contacts (or your own Self-Chat with anti-loop fingerprinting) talk directly to the Radio Coordinator AI.
- **Strict Default-Deny Isolation:** Inbound allowlist plus a hard server-side outbound JID guard ensure the agent never replies to or messages unauthorized contacts.
- **Flexible Reply & Audio Routing:** Choose where replies go (`same_chat`, `fixed_target`, or `zello_only`), toggle automatic Zello voice broadcast per WhatsApp reply, or override per message with `/voice` and `/silent`.
- **Bidirectional File Transfer:** Files sent via WhatsApp are saved into the managed workspace and passed to the agent; the agent can send generated reports or files back to WhatsApp via `scripts/agy-whatsapp.ts` or `[[SEND_WA_FILE: ...]]`.

### Sandboxed Gemini CLI, Skills, MCP & Code Graph
- **Hardened Sidecar Sandbox (`agy-sandbox`):** Pre-installs `@google/gemini-cli` in an isolated non-root container (`USER agent`, `cap_drop: ALL`, `no-new-privileges`) bridged only over a private Docker network (`agy_internal`) with zero access to the host root or `/data`.
- **Interactive Gemini Terminal & Auth:** Built-in web terminal tab with a one-click **Connect Gemini CLI Auth** button, automatic Google OAuth URL detection, copy/open link helpers, and verification code submission directly into the sandbox PTY. Credentials persist in the `agy_sandbox_config` volume across restarts.
- **Gemini Skills & MCP Manager:** Create, edit, import, and delete official `SKILL.md` skills (global and workspace scopes) and register/toggle MCP servers directly from the dashboard.
- **Built-in `graphify` Skill & Code Graph Tab:** Pre-provisioned `graphify` skill plus a zero-dependency workspace dependency scanner (`src/graph/scanner.ts`) that writes and reads `graphify-out/graph.json`. Visualize folder clusters, module nodes, exported symbols, and incoming/outgoing imports in an interactive pan/zoom SVG graph or accessible list view.

### Operator Console & Security
- **Real-Time Monitoring:** Dedicated **Dashboard** tab with a live HTML5 canvas RX/TX transmission oscilloscope and S-Meter, plus a full **Activity Log** tab with filtering and live SSE updates.
- **Sandboxed File Manager:** Browse, upload, move, delete, download, and forward WhatsApp or bot-created files directly in the browser.
- **Soul & Long-Term Memory:** Configure the agent's name, speaking style, voice rules, and persistent searchable memories.
- **Zero-Exposure Credential Vault:** Store server/API secrets encrypted at rest with AES-256-GCM (`APP_SECRET`); agents consume credentials in memory via `scripts/agy-vault.ts` without raw secrets ever leaking to prompts, logs, or HTTP responses.
- **Theme System:** Includes WCAG AA verified **Field Paper** (Light) and **Night Desk** (Dark) signature themes plus curated DaisyUI themes and a collapsible grouped sidebar drawer.

---

## Dashboard Navigation Map

| Section | Tab | Purpose |
|---------|-----|---------|
| **Monitoring** | **Dashboard** | Live RX/TX radio oscilloscope, S-Meter, bridge health, and quick actions |
| **Monitoring** | **Activity Log** | Full chronological RX/TX transcripts, latencies, and error filter |
| **Channels & Routing** | **Zello Channel** | Zello Consumer/Work credentials, speaker allowlist, reconnect/disconnect |
| **Channels & Routing** | **WhatsApp** | Baileys QR pairing, strict contact allowlist, Self-Chat, reply routing, Zello audio toggle |
| **AI Agent & Persona** | **Antigravity CLI** | Host/sandbox bridge URL, Bearer token, Gemini Live voice settings, live prompt test |
| **AI Agent & Persona** | **Gemini Terminal** | Interactive PTY terminal, **Connect Gemini CLI Auth** OAuth helper, sandbox shell |
| **AI Agent & Persona** | **Code Graph** | Interactive SVG module dependency graph, node inspector, exports, Graph/List toggle |
| **AI Agent & Persona** | **Soul & Memory** | Agent identity, speaking rules, prompt preview, and long-term memory CRUD |
| **AI Agent & Persona** | **Gemini Skills** | Create, edit, import, and remove `SKILL.md` runbooks (includes built-in `graphify`) |
| **AI Agent & Persona** | **Subagents & Jobs** | Live background task monitor, execution logs, and job cancellation |
| **AI Agent & Persona** | **MCP Servers** | Register, toggle, and remove MCP tool servers on the bridge |
| **Voice Pipeline** | **Speech-to-Text** | Groq Whisper / ElevenLabs Scribe config + Voice Identity speaker profiles |
| **Voice Pipeline** | **Text-to-Speech** | Qwen / ElevenLabs / Google TTS config, chunking, and analog Radio FX |
| **Tools & Vault** | **File Manager** | Upload, organize, move, delete, download, and send files to WhatsApp |
| **Tools & Vault** | **Credential Vault** | Encrypted zero-exposure secret store for agent broker scripts |
| **Tools & Vault** | **Test Bench** | End-to-end STT audio upload/recording, TTS browser preview/Zello broadcast, WhatsApp test |

---

## Quick Start: Local Development (macOS / Linux, No Docker Required)

### Prerequisites
- [Bun](https://bun.sh) 1.2+ (or Node.js 22+)
- `ffmpeg` installed on `PATH` (`brew install ffmpeg` on macOS)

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

Open `http://localhost:5173` (dev server with HMR) or run a production build on port `3000`:

```bash
bun run build
bun run start
```

### Optional: Run the Local Agent Bridge (Without Docker)
If you want to connect your local Gemini / Antigravity CLI to the local server:

```bash
AGY_BRIDGE_HOST=127.0.0.1 \
AGY_BRIDGE_PORT=8787 \
AGY_BRIDGE_SECRET="replace-with-min-16-char-secret" \
AGENT_BASE_URL="http://127.0.0.1:3000" \
bun run scripts/agy-bridge.ts
```

Then enable **Antigravity CLI** in the dashboard using `http://127.0.0.1:8787/v1/chat` and the same `AGY_BRIDGE_SECRET`.

---

## Production Deployment on Dokploy

### Option A: Docker Compose with Isolated Gemini CLI Sandbox (Recommended)
Deploy this repository in Dokploy using **Docker Compose** pointing to `docker-compose.yml`.

This starts two services on a private internal Docker network (`agy_internal`):
1. `antigravity-zello-agent` (port `3000`, mounted volume `antigravity_zello_data:/data`)
2. `agy-sandbox` (internal port `8787`, non-root hardened container with `@google/gemini-cli` and built-in `graphify` skill, persistent volumes `agy_sandbox_config` and `agy_sandbox_workspace`)

**Required Dokploy Environment Variables:**
```env
ADMIN_PASSWORD=<strong-operator-password-min-8-chars>
APP_SECRET=<64-char-hex-string-from-openssl-rand-hex-32>
AGY_BRIDGE_SECRET=<random-secret-min-16-chars>
COOKIE_SECURE=true
```

**First-Time Setup After Deploy:**
1. Expose service `antigravity-zello-agent` port `3000` behind your Dokploy HTTPS domain (do NOT expose `agy-sandbox` port `8787` publicly).
2. Set health check path to `/api/health`.
3. Sign in to the dashboard with `ADMIN_PASSWORD`.
4. Open **AI Agent & Persona -> Antigravity CLI**, enable the bridge, set Endpoint URL to `http://agy-sandbox:8787/v1/chat`, enter your `AGY_BRIDGE_SECRET`, and save.
5. Open **AI Agent & Persona -> Gemini Terminal** and click **Connect Gemini CLI Auth**.
6. Click **Open Google Auth Page** when the OAuth link appears, sign in with your Google account, and paste the verification code into the terminal auth helper. Your Gemini CLI login is now persisted in `agy_sandbox_config`.

### Option B: Single Container (Zello + WhatsApp + Cloud Voice Only)
If you do not need the sandboxed Gemini CLI sidecar, deploy using the root `Dockerfile` as a single Dokploy Application:
1. Mount a persistent volume at `/data` (holds `antigravity-zello-agent.db`, `wa-auth/`, `files/`, and voice samples).
2. Set `PORT=3000`, `DATA_DIR=/data`, `ADMIN_PASSWORD`, `APP_SECRET`, and `COOKIE_SECURE=true`.
3. Configure health check path `/api/health` and expose port `3000` over HTTPS.

---

## Environment Variables Reference

| Variable | Default | Required | Description |
|----------|---------|----------|-------------|
| `PORT` | `3000` | No | HTTP listen port for Fastify (API + static dashboard) |
| `HOST` | `0.0.0.0` | No | Bind host (`0.0.0.0` for Docker/Dokploy) |
| `DATA_DIR` | `./data` | No | Persistent storage directory (`/data` in Docker) |
| `ADMIN_PASSWORD` | `antigravity-zello-dev` | **Yes (prod)** | Dashboard operator login password (min 8 chars in production) |
| `APP_SECRET` | Derived fallback | **Yes (prod)** | 64-char hex secret for AES-256-GCM encryption & session cookie HMAC |
| `COOKIE_SECURE` | `false` | Prod HTTPS | Set `true` behind Dokploy / Traefik HTTPS |
| `TRUST_PROXY` | `true` | No | Trust reverse proxy headers (`X-Forwarded-*`) |
| `ELEVENLABS_API_KEY` | empty | No | Optional server-side override for ElevenLabs API key |
| `AGY_BRIDGE_SECRET` | empty | Sandbox | Shared Bearer token between main container and `agy-sandbox` |
| `AGY_BIN` | `gemini` | Sandbox | CLI executable inside `agy-sandbox` (`gemini` or `agy`) |
| `AGY_WORKSPACE` | `/workspace` | Sandbox | Working directory for agent commands and Code Graph scanning |
| `AGENT_BASE_URL` | `http://antigravity-zello-agent:3000` | Sandbox | Internal callback/broker URL used by sandbox helper scripts |
| `GEMINI_API_KEY` | empty | No | Optional API key fallback for headless Gemini CLI runs without OAuth |

---

## Security & Isolation Guarantees

- **Zero Raw Secrets in Browser or Logs:** All provider keys, Zello private keys, and Vault secrets are encrypted at rest using AES-256-GCM (`APP_SECRET`). API responses return masked previews only.
- **Session & CSRF Protection:** Timing-safe password check, per-IP and global login rate limiting with `Retry-After`, `HttpOnly` + `SameSite=Strict` HMAC-signed cookies, and strict same-origin CSRF checks on state-changing requests.
- **WhatsApp Contact Isolation:** Default-deny inbound filter plus a hard outbound allowlist check prevent unintended messages to arbitrary WhatsApp contacts.
- **Sandbox Separation:** `agy-sandbox` runs as non-root UID `1000`, drops all Linux capabilities (`cap_drop: ALL`), blocks privilege escalation (`no-new-privileges`), caps processes and RAM, and has no bind mount to the host filesystem or `/data`.

---

## Verification & Development Commands

```bash
# Type-check server TypeScript and Svelte 5 components
bun run typecheck

# Run full unit & integration test suite (75 tests across 12 files)
bun test

# Build production web dashboard and server bundle
bun run build
```

---

## Documentation Index

- [PRD.md](./PRD.md): Product requirements, user flows, and acceptance criteria.
- [ARCHITECTURE.md](./ARCHITECTURE.md): System topology, audio/voice pipeline, WhatsApp coordinator, sandbox bridge, Code Graph, and SQLite schema.
- [DESIGN-SYSTEM.md](./DESIGN-SYSTEM.md): Visual tokens, WCAG AA contrast verification, layout rules, and accessibility standards.
- [ADR.md](./ADR.md): Architecture Decision Records (`ADR-001` through `ADR-009`).
- [AGENTS.md](./AGENTS.md): Engineering rules and verification checklist for coding agents.
