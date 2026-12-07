# Design System: Antigravity-Zello-Agent

> **Status: Active Visual System (v2 Operator Console).**
> This document defines the visual tokens, layout rules, component states, and accessibility standards for the **Antigravity-Zello-Agent** web console.

## 1. Design Read & Liveliness Dials

Tactile radio transceiver and operator desk aesthetic for a solo technical operator, dialed at `ENERGY 1 / RHYTHM 2 / MOTION 1`.

| Dial | Value | Reason |
|------|-------|--------|
| ENERGY | 1 (Calm) | Daily operational console where live radio states, credentials, terminal output, and dependency graphs must stay legible without visual noise. |
| RHYTHM | 2 (Balanced) | Collapsible grouped navigation sidebar, compact live status strip, structured forms, and dedicated full-width views for Dashboard, Activity Log, Terminal, File Manager, and Code Graph. |
| MOTION | 1 (Minimal) | Crisp hover, focus, and state transitions (120ms-150ms ease-out). Real-time motion is reserved strictly for live data displays (Dashboard RX/TX radio oscilloscope). |

### Identity Motif
Tactile radio transceiver cues: a deliberate Signal Orange Push-to-Talk accent used sparingly for primary actions and active TX indicators, hairline mechanical borders, tabular monospace telemetry (`IBM Plex Mono`), and explicit `RX` / `TX` badges.

## 2. Theme & Color System

**Antigravity-Zello-Agent** ships two WCAG AA verified signature themes (**Field Paper** Light and **Night Desk** Dark) inside `@layer base` in `src/web/src/styles/tokens.css`, alongside curated **DaisyUI 5** themes selectable in the sidebar drawer and a quick Light/Dark toggle in the top bar.

All components consume semantic CSS variables (`--bg-canvas`, `--bg-surface`, `--bg-subtle`, `--text-primary`, `--text-secondary`, `--border-subtle`, `--border-control`, `--accent`, `--accent-ink`, `--status-ok`, `--status-warn`, `--status-err`) so every panel, terminal, and SVG Code Graph adapts automatically across Light, Dark, and DaisyUI themes.

### Signature Light Mode Tokens (`field-paper`)

| Token | Hex | Role | Verified Contrast (WCAG AA) |
|-------|-----|------|-----------------------------|
| `--bg-canvas` | `#F6F5F1` | Page background (warm stone paper) | Base |
| `--bg-surface` | `#FFFFFF` | Panel and form container background | Surface |
| `--bg-subtle` | `#ECEAE2` | Inset telemetry tiles, code previews, table headers | Subtle |
| `--text-primary` | `#1A1917` | Headings, form values, primary labels | 16.10:1 on canvas, 17.57:1 on surface (Pass) |
| `--text-secondary` | `#524E46` | Helper text, timestamps, metadata | 7.59:1 on canvas, 8.28:1 on surface (Pass) |
| `--border-subtle` | `#D6D2C7` | Structural panel dividers | Decorative divider |
| `--border-control` | `#767166` | Input borders, checkboxes, inactive toggles | 4.86:1 on surface (Pass >= 3:1 UI) |
| `--accent` | `#B84700` | Signal Orange (primary CTA fill, active indicator, TX accent) | 5.33:1 on surface, 4.89:1 on canvas (Pass) |
| `--accent-ink` | `#FFFFFF` | Text inside primary CTA button | 5.33:1 on `#B84700` (Pass) |
| `--status-ok` | `#166534` | Connected / RX Ready indicator | 7.13:1 on surface (Pass) |
| `--status-warn` | `#92400E` | Reconnecting / Needs QR indicator | 7.09:1 on surface (Pass) |
| `--status-err` | `#B91C1C` | Disconnected / Error indicator | 6.47:1 on surface (Pass) |

### Signature Dark Mode Tokens (`night-desk`)

| Token | Hex | Role | Verified Contrast (WCAG AA) |
|-------|-----|------|-----------------------------|
| `--bg-canvas` | `#141517` | Page background (anodized dark slate) | Base |
| `--bg-surface` | `#1C1E21` | Panel and form container background | Surface |
| `--bg-subtle` | `#25282D` | Inset telemetry tiles and row hover | Subtle |
| `--text-primary` | `#F2F0EA` | Headings, form values, primary labels | 16.03:1 on canvas, 14.66:1 on surface (Pass) |
| `--text-secondary` | `#B0ACA3` | Helper text, timestamps, metadata | 8.07:1 on canvas, 7.38:1 on surface (Pass) |
| `--border-subtle` | `#2E3238` | Structural panel dividers | Decorative divider |
| `--border-control` | `#6E7480` | Input borders, checkboxes, inactive toggles | 3.56:1 on surface (Pass >= 3:1 UI) |
| `--accent` | `#F58231` | Signal Orange (primary CTA fill, active indicator, TX accent) | 6.46:1 on surface, 7.06:1 on canvas (Pass) |
| `--accent-ink` | `#141517` | Text inside primary CTA button | 7.06:1 on `#F58231` (Pass) |
| `--status-ok` | `#4ADE80` | Connected / RX Ready indicator | 9.59:1 on surface (Pass) |
| `--status-warn` | `#FBBF24` | Reconnecting / Needs QR indicator | 10.01:1 on surface (Pass) |
| `--status-err` | `#F87171` | Disconnected / Error indicator | 6.04:1 on surface (Pass) |

### Specialized Surfaces
- **WhatsApp QR Canvas:** Always framed inside a pure white quiet-zone border even in Dark themes so phone cameras scan reliably.
- **Gemini Terminal Screen:** High-contrast dark console surface (`#101418` background, `#E8EEF4` monospace text, ~15.8:1 AAA contrast) separated by `--border-subtle`.

## 3. Typography

- **Primary UI Font:** `IBM Plex Sans` (fallback: `system-ui, -apple-system, sans-serif`).
- **Technical Telemetry Font:** `IBM Plex Mono` (fallback: `ui-monospace, SFMono-Regular, monospace`) for JIDs, endpoints, masked API keys, latency figures, terminal output, file paths, and tabular timestamps (`tabular-nums`).

## 4. Layout & Information Architecture

### Console Shell (Desktop `>= 1024px` & Mobile `< 1024px`)
1. **Collapsible Grouped Sidebar (`268px` on desktop, toggleable with `Ctrl/Cmd+\`; slide-over modal drawer on mobile):**
   - Brand header: `Antigravity-Zello-Agent` (`Operator Console`).
   - Five collapsible groups: **Monitoring**, **Channels & Routing**, **AI Agent & Persona**, **Voice Pipeline**, and **Tools & Vault**.
   - Footer: Theme selector dropdown + protected session indicator and Sign Out action (Sign Out is intentionally kept in the sidebar footer, not the top bar).
2. **Top Bar (`56px`):**
   - Left: Sidebar toggle button, active group breadcrumb, and active tab title.
   - Right: Live active `RX` / `TX` indicator pill (links to Dashboard), process uptime chip, and Light/Dark quick toggle.
3. **Workspace Area:**
   - Compact live **Status Strip** above configuration tabs showing real service health (`Zello`, `WhatsApp`, `Antigravity`, `STT`, `TTS`, `ffmpeg`).
   - Dedicated full-width views for **Dashboard** (live radio oscilloscope + S-Meter), **Activity Log**, **Gemini Terminal**, **Code Graph** (interactive SVG + Node Inspector + accessible List view), and **File Manager**.

### Mobile & Responsive Rules
- Single-column reflow with zero horizontal overflow at `360px` viewport width.
- Minimum interactive tap target height/width of **44px** (`min-h-11`) for primary buttons, inputs, and list items.
- Code Graph provides a dedicated **List** view toggle for comfortable mobile and keyboard-only inspection.

## 5. Mandatory Component States & Accessibility

1. **Loading State:** Always names what is loading (for example, `Checking sandbox terminal status...` or `Scanning workspace modules and dependencies...`).
2. **Empty State:** Explains why the view is empty and provides the next concrete action.
3. **Error State:** Displays the real error message in `role="alert"` and provides a recovery control.
4. **Keyboard & Focus:** Every control, sidebar link, dialog, and SVG Code Graph node is keyboard accessible (`Tab`, `Enter`, `Space`, `Escape`) with visible `:focus-visible` outlines.
5. **Copy Discipline:** Direct operational labels, zero fake telemetry, zero marketing buzzwords, and zero em dashes.
