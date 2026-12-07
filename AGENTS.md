# AGENTS.md

Operating instructions for AI coding agents working on **Antigravity-Zello-Agent**.

## Project Summary

**Antigravity-Zello-Agent** is a single-user Bun + TypeScript voice coordinator, multi-channel AI agent bridge, and web operator console connecting:
- **Zello Push-to-Talk** (Opus over WebSocket, STT, TTS, Radio FX, Voice Identity, Gemini Live native audio).
- **WhatsApp Direct Radio Coordinator** (Baileys QR pairing, strict default-deny allowlist, Self-Chat anti-loop, hard outbound JID guard, bidirectional file transfer).
- **Isolated Gemini / Antigravity CLI Sidecar Sandbox** (`agy-sandbox` over private Docker internal network, interactive PTY terminal & Google OAuth helper, `SKILL.md` skills manager, MCP servers, built-in `graphify` skill, and interactive Code Graph).
- **Control Plane** (Svelte 5 + Fastify dashboard with live RX/TX oscilloscope, Activity Log, File Manager, Soul & Memory, and AES-256-GCM Zero-Exposure Credential Vault).

## Required Reading Before Editing

Read these repository documents before planning or modifying code:
1. `README.md` for quick start, deployment topology, and environment variables.
2. `docs/PRD.md` for scope, user flows, and acceptance criteria.
3. `docs/ARCHITECTURE.md` for module boundaries, data flows, sandbox bridge, and SQLite layout.
4. `docs/DESIGN-SYSTEM.md` for visual tokens, contrast rules, layout structure, and mandatory UI states.
5. `docs/ADR.md` for why key technical choices were made. Document a superseding ADR rather than reversing an existing ADR silently.

## Non-Negotiable Engineering Rules

### 1. Local-First & Dokploy Parity
- Must run locally on macOS/Linux with Bun (or Node.js 22+) and `ffmpeg` without requiring Docker (`bun run dev`).
- Production deployment supports either single-container `Dockerfile` (mount `/data`) or dual-container Dokploy `docker-compose.yml` (`antigravity-zello-agent` + hardened non-root `agy-sandbox` on private `agy_internal` network).
- Keep main container RAM low (target under 250 MB idle/active). Never introduce headless browsers (Puppeteer, Playwright, Chromium) into runtime dependencies.

### 2. Anti-Loop & Contact Isolation
- Zello bridge must ignore audio streams emitted by its own bot username.
- WhatsApp bridge must enforce strict default-deny inbound allowlist, Self-Chat outbound fingerprinting, and hard server-side outbound JID checks (`src/orchestrator/whatsapp-routing.ts`). Never reply to or message unauthorized WhatsApp contacts.

### 3. Secrets, Sandbox & Security
- Never commit `.env`, API keys, Zello private keys, SQLite database files, or WhatsApp `wa-auth` credentials.
- Encrypt sensitive credentials stored in SQLite using `APP_SECRET` (AES-256-GCM).
- Never return raw secrets in HTTP responses, SSE events, or console logs; return masked previews only.
- Protect all dashboard and control-plane endpoints (except `/api/health` and `/api/auth/login`) with session authentication and CSRF origin checks.
- Keep `agy-sandbox` non-root with zero bind mount to `/data` or the host filesystem.

### 4. Audio Pipeline Discipline
- Bound audio duration and file size before calling STT or streaming to Zello.
- Sanitize AI replies (strip markdown, clean long URLs, chunk long messages) before calling TTS.
- Stream outbound Opus packets at drift-compensated real-time frame pacing matching `packet_duration`.
- Clean up temporary audio buffers/files so disk usage stays flat.

### 5. UI, Theme & Copy Discipline
- Follow `docs/DESIGN-SYSTEM.md` for all frontend changes.
- Keep dashboard branding 100% **Antigravity-Zello-Agent** (no legacy project names in UI copy or titles).
- Every interactive control must have real working behavior; never ship dead buttons or fabricated telemetry.
- Every dynamic view must handle loading, empty, and error states explicitly.
- Do not use em dashes in UI copy or documentation prose.
- Verify Light (`field-paper`), Dark (`night-desk`), DaisyUI themes, mobile viewport (`>= 44px` tap targets), and keyboard navigation.

## Verification Checklist Before Completing Changes

Run these commands from the repository root:

1. Type check: `bun run typecheck`
2. Unit & integration tests: `bun test`
3. Production build (web + server): `bun run build`
4. Bridge bundle check (when touching `scripts/agy-bridge.ts` or `src/graph/`): `bun build scripts/agy-bridge.ts --target bun --outdir /tmp/agy-check && rm -rf /tmp/agy-check`
5. Verify `/api/health` and dashboard interactions when changing routes or UI.
