# Design System: Muse-Zello

> **Direction Status: Initial Draft Direction (Awaiting Owner Review).**
> This document defines a proposed visual system for the Muse-Zello operator console. Because no brand guide was provided yet, treat these visual tokens as an initial direction to confirm or adjust before UI implementation starts.

## 1. Design Read & Liveliness Dials

Reading this as: personal Push-to-Talk radio bridge operator console for a single technical user, in a tactile transceiver-desk style, dial `ENERGY 1 / RHYTHM 2 / MOTION 1`.

| Dial | Value | Reason |
|------|-------|--------|
| ENERGY | 1 (Calm) | This is a daily utility console where connection status and API forms must stay legible without visual noise. |
| RHYTHM | 2 (Balanced) | Top connection strip stays tight and horizontal, configuration uses structured two-column forms, and live bridge activity uses a chronological log rail. |
| MOTION | 1 (Minimal) | Crisp hover, focus, and state transitions only (150ms ease-out). No floating animations, no bounce, and no endless pulsing dots. |

### Identity Motif
Tactile radio transceiver cues: a single Signal Orange Push-to-Talk accent used sparingly for primary actions and active TX indicators, hairline mechanical dividers, crisp tabular timestamps, and explicit `RX` / `TX` direction labels in the activity log.

## 2. Theme & Color System

Muse-Zello ships both **Light** ("Field Paper") and **Dark** ("Night Desk") themes with a working header toggle and `prefers-color-scheme` default. Both modes are first-class because the operator uses the console on a MacBook during the day and checks bridge status on mobile at night.

Core palette discipline: neutral surfaces + **1 deliberate accent** (Signal Orange). Semantic status colors (Connected, Warning, Error) appear strictly on real runtime states and are always paired with text labels and distinct shapes, never color alone.

### Light Mode Tokens

| Token | Hex | Role | Verified Contrast (WCAG AA) |
|-------|-----|------|-----------------------------|
| `--bg-canvas` | `#F6F5F1` | Page background (warm stone paper) | Base |
| `--bg-surface` | `#FFFFFF` | Panel and form container background | Surface |
| `--bg-subtle` | `#ECEAE2` | Inset code/key preview and table header tint | Subtle |
| `--text-primary` | `#1A1917` | Headings, form values, primary labels | 16.10:1 on canvas, 17.57:1 on surface (Pass) |
| `--text-secondary` | `#524E46` | Helper text, timestamps, metadata | 7.59:1 on canvas, 8.28:1 on surface (Pass) |
| `--border-subtle` | `#D6D2C7` | Structural panel dividers | Decorative divider |
| `--border-control` | `#767166` | Input borders, checkboxes, inactive toggles | 4.86:1 on surface (Pass >= 3:1 UI) |
| `--accent` | `#B84700` | Signal Orange (primary CTA fill, active tab underline, TX label) | 5.33:1 on surface, 4.89:1 on canvas (Pass) |
| `--accent-ink` | `#FFFFFF` | Text inside primary CTA button | 5.33:1 on `#B84700` (Pass) |
| `--status-ok` | `#166534` | Connected / RX Ready text and indicator | 7.13:1 on surface (Pass) |
| `--status-warn` | `#92400E` | Reconnecting / Needs QR text and indicator | 7.09:1 on surface (Pass) |
| `--status-err` | `#B91C1C` | Disconnected / API Error text and indicator | 6.47:1 on surface (Pass) |

### Dark Mode Tokens

| Token | Hex | Role | Verified Contrast (WCAG AA) |
|-------|-----|------|-----------------------------|
| `--bg-canvas` | `#141517` | Page background (anodized dark slate) | Base |
| `--bg-surface` | `#1C1E21` | Panel and form container background | Surface |
| `--bg-subtle` | `#25282D` | Inset key preview and log row hover | Subtle |
| `--text-primary` | `#F2F0EA` | Headings, form values, primary labels | 16.03:1 on canvas, 14.66:1 on surface (Pass) |
| `--text-secondary` | `#B0ACA3` | Helper text, timestamps, metadata | 8.07:1 on canvas, 7.38:1 on surface (Pass) |
| `--border-subtle` | `#2E3238` | Structural panel dividers | Decorative divider |
| `--border-control` | `#6E7480` | Input borders, checkboxes, inactive toggles | 3.56:1 on surface (Pass >= 3:1 UI) |
| `--accent` | `#F58231` | Signal Orange (primary CTA fill, active tab underline, TX label) | 6.46:1 on surface, 7.06:1 on canvas (Pass) |
| `--accent-ink` | `#141517` | Text inside primary CTA button | 7.06:1 on `#F58231` (Pass) |
| `--status-ok` | `#4ADE80` | Connected / RX Ready text and indicator | 9.59:1 on surface (Pass) |
| `--status-warn` | `#FBBF24` | Reconnecting / Needs QR text and indicator | 10.01:1 on surface (Pass) |
| `--status-err` | `#F87171` | Disconnected / API Error text and indicator | 6.04:1 on surface (Pass) |

### Color Usage Rules
- **No decorative gradients, no glow backgrounds, no glassmorphism blur stacks.** Surfaces are solid matte panels separated by structural borders.
- Reserve `--accent` for at most one primary button per panel, the active section indicator, and live TX state. Never paint every icon, badge, and link orange.

## 3. Typography

- **Primary UI Font:** `IBM Plex Sans` (fallback: `system-ui, -apple-system, sans-serif`). Chosen for industrial manual clarity and crisp distinction between similar characters in technical config forms.
- **Technical Telemetry Font:** `IBM Plex Mono` (fallback: `ui-monospace, SFMono-Regular, monospace`). Used strictly for JIDs (`628...@s.whatsapp.net`), Zello endpoints (`wss://...`), masked API keys, latency numbers (`420 ms`), and tabular timestamps (`tabular-nums`). Never used for page headings.

### Type Scale (Fluid / Zoom-Safe)
All font sizes use `rem` so 200% browser zoom reflows cleanly without clipping.

- Page title (`h1`): `1.5rem` (24px), weight 600, line-height 1.25
- Section title (`h2`): `1.125rem` (18px), weight 600, line-height 1.35
- Panel label / Field label: `0.875rem` (14px), weight 500, line-height 1.4
- Body / Transcript text: `0.9375rem` (15px), weight 400, line-height 1.5
- Telemetry metadata (`mono`): `0.8125rem` (13px), weight 400, line-height 1.4, `font-variant-numeric: tabular-nums`

## 4. Layout & Information Architecture

The layout is built around the operator's actual two decisions: **(1) Is the bridge healthy right now?** and **(2) Configure or test a specific provider when something changes.** It intentionally avoids the generic "left sidebar + 4 stat cards + decorative chart + generic table" admin template.

### Screen Structure (Desktop >= 1024px)
1. **Top Operator Bar (height 56px):**
   - Left: Text wordmark `Muse-Zello` (no unapproved placeholder logo icon).
   - Center/Right: Four compact live status pills showing real state only: `Zello`, `WhatsApp`, `STT`, `TTS`. Each shows an icon/shape + state text (for example, `Zello: Connected`).
   - Far Right: Theme toggle (`Light` / `Dark`) and `Sign out` button.
2. **Primary Workspace (Asymmetric 2-Column Split on Desktop, Stacked on Mobile):**
   - **Left Primary Column (~60% width): Configuration & Test Bench Tabs**
     - Real tabs matching actual backend modules: `Zello`, `WhatsApp`, `STT`, `TTS`, `Test Bench`. Provider selection appears in each STT/TTS configuration panel.
     - Each config tab has clear field groups, masked secret inputs with explicit "Replace key" toggle, validation messages, and specific action buttons (`Save Zello Config`, `Reconnect Zello`, `Reset WhatsApp Session`).
     - `WhatsApp` tab displays the live Baileys QR code directly inside a high-contrast white quiet-zone frame (even in Dark Mode, the QR canvas always keeps a pure white border so phone cameras scan reliably).
   - **Right Rail (~40% width): Live Bridge Activity**
     - Chronological feed of real `RX (Zello -> WA)` and `TX (WA -> Zello)` events.
     - Each row shows: timestamp, direction tag (`RX` or `TX`), transcript/reply text, latency (`STT 410ms` / `TTS 680ms`), and delivery status or real error message.
     - Filter chips: `All`, `Errors`, `Clear Log`.

### Mobile & Responsive Rules (`< 1024px`)
- Single-column flow with zero horizontal overflow at `360px` width.
- Status strip wraps into a compact 2x2 grid above the tabs.
- Tabs scroll cleanly or wrap without clipping; minimum interactive tap target is **44px x 44px** for all buttons, tabs, toggles, and inputs.
- Focused form fields maintain bottom scroll padding so mobile keyboards never cover the active input or save button.

## 5. Radius, Spacing, Elevation & Icons

- **Spacing Scale:** `4px`, `8px`, `12px`, `16px`, `24px`, `32px`. Use `16px-24px` inside panels and `24px-32px` between distinct regions.
- **Border Radius (Deliberate Hierarchy):**
  - Panels and containers: `8px`
  - Inputs and buttons: `6px`
  - Status chips (`RX`, `TX`, `Connected`): `4px` (sharp instrument tags, never bloated glowing pills)
- **Elevation:** Flat by default using `--border-subtle`. Only modal confirmation dialogs (such as "Reset WhatsApp Session") use a single crisp elevation shadow (`0 12px 32px rgba(0, 0, 0, 0.24)`) to separate from the workspace.
- **Icons:** Use minimal, functional SVG glyphs strictly where they aid fast scanning (microphone/radio wave for Zello, QR/phone for WhatsApp, speaker for TTS, sun/moon for theme). Avoid decorative sparkle/robot/lightning icons and never use emoji in UI headings or buttons.

## 6. Mandatory Component States & Accessibility

### Three Required Data States
Every dynamic panel must implement all three states explicitly:
1. **Loading State:** Names what is loading (for example, `Connecting to Zello WebSocket...` or `Generating WhatsApp QR code...`), never a silent bare spinner.
2. **Empty State:** Explains why it is empty and names the next action (for example, `No bridge activity yet. Press Push-to-Talk in Zello or run a check in Test Bench.`).
3. **Error State:** Shows the real error reason and a recovery button (for example, `STT returned 401 Unauthorized. Check the selected provider API key and retry.`).

### Keyboard & Focus Requirements
- Every tab, input, button, toggle, and modal control is reachable via `Tab` and `Shift+Tab` in visual order.
- Custom `:focus-visible` ring: `2px solid var(--accent)` with `2px` offset (verified >= 4.8:1 contrast on both themes). Never remove focus outlines with `outline: none` without this replacement.
- Confirmation dialogs trap focus and close on `Escape`.

### UI Copy Standards
- Use direct, operational labels (`Save Zello Config`, `Test TTS Playback`, `Reconnect WhatsApp`, `Copy Webhook URL`).
- Avoid marketing buzzwords, fake stats, fake log entries, and em dashes.
- Form placeholders describe format only (for example, `6281234567890@s.whatsapp.net` or `wss://zello.io/ws`), never fabricated names or messages.
