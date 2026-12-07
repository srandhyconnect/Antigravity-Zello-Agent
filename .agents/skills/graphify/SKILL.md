---
name: graphify
description: "Use this skill when the user asks to map a codebase architecture, scan dependencies, inspect module relationships, or build/refresh the Code Graph (graphify-out/graph.json) for visualization in the Antigravity-Zello-Agent Code Graph tab."
---

# Graphify Codebase Knowledge Graph Skill

Build and query a structured module dependency graph of the workspace so both the agent and the operator (via the **Code Graph** dashboard tab) can inspect how files, services, and components connect.

## When to Use

- The user asks to scan or map the codebase architecture ("scan graph", "jalankan graphify", "petakan dependensi").
- Before making large cross-module refactors, to check which files import a target module.
- When the user asks to refresh nodes shown in the **Code Graph** tab.

## Procedure

1. **Check if external `graphify` CLI is installed in the sandbox:**
   - Run `which graphify || python3 -m graphify --help`.
   - If available, run `graphify . --out graphify-out/graph.json` (excluding `node_modules`, `.git`, `dist`, `data`).
2. **Built-in Fallback (Zero-Dependency Scanner):**
   - If external `graphify` is not installed, trigger the built-in Antigravity-Zello-Agent graph scanner directly via the dashboard **Code Graph -> Scan Workspace** button or by requesting `POST $AGY_BRIDGE_URL/v1/graph/scan`.
   - The scanner indexes `.ts`, `.tsx`, `.js`, `.jsx`, `.svelte`, `.py`, and `.go` files, extracts exported symbols and resolved import edges, groups nodes by directory community, and writes `graphify-out/graph.json`.
3. **Inspect & Summarize:**
   - Report total scanned nodes, edges, top hub files (highest in-degree / out-degree), and any isolated modules concisely.
   - Never include secret values, `.env` files, or private keys in graph output.
