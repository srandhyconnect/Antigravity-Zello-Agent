# Product Requirements Document (PRD): Antigravity-Zello-Agent

## 1. Overview

**Antigravity-Zello-Agent** is a self-hosted personal voice coordinator, multi-channel AI agent bridge, and operator console connecting **Zello Push-to-Talk (PTT)**, **WhatsApp**, and an isolated **Gemini / Antigravity CLI sandbox**.

It lets a single operator communicate with their AI agent hands-free over Zello radio or directly over WhatsApp (including bidirectional file transfers), run coding and infrastructure tasks inside a hardened Docker sandbox without exposing host root, authenticate Gemini CLI interactively in the browser, manage `SKILL.md` skills and MCP tool servers, and inspect workspace dependencies in an interactive **Code Graph**.

## 2. Problem Statement

Operating an AI coding and automation agent while mobile or multitasking requires switching between terminals, chat apps, SSH sessions, and browser tabs. Bridging Push-to-Talk voice, WhatsApp messaging, file exchange, secret handling, and interactive CLI auth safely requires:
- Real-time bidirectional voice streaming (Zello Opus WebSocket, STT, TTS, or Gemini Live native audio).
- Strict WhatsApp contact isolation so the AI agent never messages unauthorized chats.
- Safe agent execution isolated from encrypted secrets, WhatsApp credentials, and the VPS host OS.
- A unified web operator console requiring zero SSH file editing during day-to-day use.

## 3. Target User and Scope

### Target User
- Single owner/operator (personal or solo engineering use).
- Operates Zello on mobile or PTT handset, chats from personal WhatsApp, and manages the system from a desktop or mobile web browser.

### In Scope (v2)
- Password-protected web operator console with live SSE telemetry, RX/TX radio transmission oscilloscope, and dedicated Activity Log tab.
- Zello Channel API bridge (Consumer and Zello Work) with paced Opus streaming, barge-in interruption, and optional analog Radio FX.
- Speech-to-Text (Groq Whisper `whisper-large-v3-turbo`, ElevenLabs Scribe) and speaker Voice Identity (ONNX / Acoustic MFCC matching, auto-capture unknown speakers, owner-only command guard).
- Text-to-Speech (Microsoft Edge Free Neural TTS, Qwen Cloud DashScope, ElevenLabs, Google Gemini TTS, Google Gemini Live WebSocket, Google Cloud TTS) with text sanitization and chunking.
- Antigravity / Gemini CLI bridge + Gemini Live native audio mode + background subagents with proactive radio completion announcements.
- WhatsApp Direct Radio Coordinator (Baileys QR pairing, strict default-deny inbound allowlist, Self-Chat support with anti-loop fingerprinting, hard outbound JID guard, reply routing `same_chat` / `fixed_target` / `zello_only`, toggleable Zello audio playback with `/voice` and `/silent` overrides, and bidirectional file transfer).
- Telegram Bot Bridge & Routing (`@BotFather` long-polling, AES-256-GCM encrypted bot token, strict default-deny inbound/outbound Chat ID allowlist with 1-click Recent Chats discovery, incoming voice note STT transcription, Zello transcript mirroring, background job notifications, and file transfers).
- Sandboxed File Manager for organizing, uploading, moving, deleting, downloading, and forwarding WhatsApp or bot-generated files.
- Soul Persona & Long-Term Memory management with live compiled prompt preview.
- Gemini Skills Manager (`SKILL.md` global and workspace scopes, including built-in `graphify` skill) and MCP Servers Manager.
- Hardened non-root Docker sidecar sandbox (`agy-sandbox`) with pre-installed `@google/gemini-cli`, interactive **Gemini Terminal** tab with one-click **Connect Gemini CLI Auth** OAuth helper, and interactive **Code Graph** visualizer (`graphify-out/graph.json` + built-in scanner).
- Zero-Exposure Credential Vault encrypted with AES-256-GCM.

### Out of Scope (Non-Goals)
- Multi-tenant SaaS user accounts or team RBAC.
- Commercial Zello dispatch fleet features (GPS map tracking, emergency dispatch).
- Headless browser automation (Puppeteer/Playwright/Chromium) inside runtime dependencies.

## 4. Core User Flows

### Flow 1: Initial Setup & Sandbox Auth via Dashboard
1. Operator signs in to the dashboard using `ADMIN_PASSWORD`.
2. Operator configures Zello credentials, STT/TTS providers (or Gemini Live), and saves with instant hot-reload.
3. Operator pairs WhatsApp via the live QR code in the **WhatsApp** tab and adds authorized contact JIDs (or enables Self-Chat).
4. Operator connects the sandbox bridge (`http://agy-sandbox:8787/v1/chat` in Dokploy Compose, or `http://127.0.0.1:8787/v1/chat` locally) in **Antigravity CLI**.
5. Operator opens **Gemini Terminal**, clicks **Connect Gemini CLI Auth**, opens the detected Google OAuth link, signs in, and pastes the verification code to persist CLI auth in the sandbox volume.

### Flow 2: Hands-Free Voice Interaction (Zello <-> Radio Coordinator)
1. Operator presses PTT in Zello and speaks.
2. Antigravity-Zello-Agent buffers Opus frames, verifies speaker allowlist and optional Voice Identity, and transcribes via STT (or streams native audio in Gemini Live mode).
3. The Radio Coordinator processes the request using Soul persona, Long-Term Memory, installed Skills, MCP servers, or background subagents.
4. Replies are sanitized, synthesized via TTS (or native Gemini Live audio), encoded to Opus with optional Radio FX, and streamed back to Zello in a paced FIFO queue (interruptible on user barge-in).

### Flow 3: WhatsApp Direct Coordinator Chat & File Transfer
1. An authorized WhatsApp contact (or owner Self-Chat) sends a message or file attachment.
2. Inbound guard verifies the sender against the strict allowlist (and anti-loop fingerprint for Self-Chat).
3. Attached files are stored in the managed workspace and passed as context to the Radio Coordinator.
4. Reply text is delivered only to the configured authorized target (`same_chat`, `fixed_target`, or `zello_only`), with optional Zello audio broadcast controlled by config or `/voice` and `/silent` prefixes.
5. Files generated by the agent (`[[SEND_WA_FILE: ...]]` or `scripts/agy-whatsapp.ts`) are delivered back to the authorized WhatsApp chat and visible in **File Manager**.

### Flow 4: Codebase Mapping with `graphify` & Code Graph Tab
1. Operator opens **Code Graph** and clicks **Scan Workspace** (or asks Gemini CLI to run the built-in `graphify` skill).
2. The sandbox scans source modules, extracts exports and relative imports, and writes `graphify-out/graph.json`.
3. Operator explores folder clusters, pans/zooms the SVG graph, switches to accessible List view on mobile, and clicks nodes to inspect exported symbols, incoming dependents, and outgoing imports.

## 5. Functional Requirements

| ID | Requirement | Acceptance Criteria |
|----|-------------|---------------------|
| FR-01 | Authenticated Control Plane | All routes except `/api/health` and `/api/auth/login` require a valid HMAC-signed `HttpOnly`, `SameSite=Strict` session cookie. Login enforces per-IP and global rate limiting plus same-origin CSRF checks. |
| FR-02 | Zello PTT Bridge | Connects to Consumer or Zello Work over WSS, auto-reconnects, ignores bot self-audio, enforces speaker allowlist, supports barge-in interrupt, and streams paced Opus frames. |
| FR-03 | WhatsApp Coordinator & Isolation | Live QR pairing over SSE, strict default-deny inbound allowlist, Self-Chat anti-loop, hard outbound JID guard, configurable reply destination and Zello audio toggle, and bidirectional file transfer. |
| FR-04 | Multi-Provider STT & Voice Identity | Supports Groq Whisper and ElevenLabs Scribe, plus local speaker identification (ONNX or MFCC), auto-capture unknown speakers, profile enrollment/merge, and owner-only command policy. |
| FR-05 | Multi-Provider TTS & Radio FX | Supports Microsoft Edge Free Neural TTS (no API key), Qwen Cloud, ElevenLabs, Google Gemini TTS, Google Gemini Live WebSocket, and Google Cloud TTS with mandatory text sanitization, chunking, sequential queue, and optional analog Radio FX. |
| FR-06 | Antigravity / Gemini CLI & Subagents | Streams NDJSON agent responses, persists `conversationId`, tracks background subagents, supports job cancellation, and announces job completion proactively over Zello and WhatsApp. |
| FR-07 | Interactive Sandbox Terminal & Auth | Proxies sandbox PTY lifecycle (`status`, `start`, `input`, `stop`, `clear`), detects Google OAuth URLs automatically, and supports interactive Gemini CLI login and shell commands. |
| FR-08 | Skills, MCP & Code Graph | Full CRUD for `SKILL.md` skills (global/workspace) and MCP servers; built-in `graphify` skill; interactive Code Graph visualizer reading `graphify-out/graph.json` or running the zero-dependency workspace scanner. |
| FR-09 | File Manager & Credential Vault | Sandboxed file manager preventing path traversal (`..`), supporting upload/move/delete/download/send-to-WhatsApp; AES-256-GCM Credential Vault broker with zero plaintext exposure in dashboard APIs. |
| FR-10 | Monitoring & Test Bench | Real-time Dashboard oscilloscope + S-Meter, dedicated Activity Log with status filters, and live Test Bench for STT, TTS, WhatsApp, and Antigravity prompts. |

## 6. Non-Functional Requirements

- **Low-Spec VPS Efficiency:** Main container (`antigravity-zello-agent`) targets under 250 MB RAM idle/active on a 1-2 vCPU, 1-2 GB RAM VPS.
- **Local-First Parity:** Must run locally on macOS/Linux via `bun run dev` with `ffmpeg` and zero Docker requirement.
- **Persistent State:** All app state resides under `DATA_DIR` (`./data` locally, `/data` in Docker); sandbox state resides in `agy_sandbox_config` and `agy_sandbox_workspace`.
- **Security:** AES-256-GCM encryption at rest using `APP_SECRET`, masked secret previews only, zero headless browser dependencies, and hardened non-root container isolation for `agy-sandbox`.
- **Accessibility & Multi-Theme UI:** WCAG AA verified Light (`field-paper`) and Dark (`night-desk`) themes plus DaisyUI themes, `>= 44px` mobile tap targets, full keyboard focus, and explicit loading/empty/error states.
