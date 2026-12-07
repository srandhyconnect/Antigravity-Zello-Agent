import fs from 'node:fs';
import path from 'node:path';
import type { CodeGraphEdge, CodeGraphNode, CodeGraphSnapshot } from '../shared/types.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'data',
  '.svelte-kit',
  '.next',
  '.turbo',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'graphify-out'
]);

const SCANNABLE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.py', '.go']);
const MAX_SCANNED_FILES = 400;
const MAX_FILE_READ_BYTES = 512 * 1024;

function detectKind(filePath: string): CodeGraphNode['kind'] {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.ts' || ext === '.tsx') return 'ts';
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') return 'js';
  if (ext === '.svelte') return 'svelte';
  if (ext === '.py') return 'py';
  if (ext === '.go') return 'go';
  return 'other';
}

function detectGroup(relPath: string): string {
  const parts = relPath.split('/');
  if (parts.length <= 1) return 'root';
  if (parts[0] === 'src' && parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

function extractExports(content: string, kind: CodeGraphNode['kind']): string[] {
  const names = new Set<string>();
  if (kind === 'ts' || kind === 'js' || kind === 'svelte') {
    const re =
      /export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      names.add(m[1]);
      if (names.size >= 16) break;
    }
  } else if (kind === 'py') {
    const re = /^(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (!m[1].startsWith('_')) names.add(m[1]);
      if (names.size >= 16) break;
    }
  } else if (kind === 'go') {
    const re = /^func\s+([A-Z][A-Za-z0-9_]*)|^type\s+([A-Z][A-Za-z0-9_]*)/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      names.add(m[1] || m[2]);
      if (names.size >= 16) break;
    }
  }
  return Array.from(names);
}

function extractRawImports(content: string, kind: CodeGraphNode['kind']): string[] {
  const specs: string[] = [];
  if (kind === 'ts' || kind === 'js' || kind === 'svelte') {
    const esmRe = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = esmRe.exec(content)) !== null) {
      specs.push(m[1]);
    }
    const reqRe = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((m = reqRe.exec(content)) !== null) {
      specs.push(m[1]);
    }
  } else if (kind === 'py') {
    const pyRe = /^(?:from\s+(\.[A-Za-z0-9_.]*)\s+import|import\s+([A-Za-z0-9_.]+))/gm;
    let m: RegExpExecArray | null;
    while ((m = pyRe.exec(content)) !== null) {
      if (m[1]) specs.push(m[1]);
      else if (m[2]) specs.push(m[2]);
    }
  }
  return specs;
}

function resolveRelativeImport(
  fromRelPath: string,
  spec: string,
  fileSet: ReadonlySet<string>
): string | null {
  if (!spec.startsWith('.')) return null;
  const fromDir = path.posix.dirname(fromRelPath);
  const rawJoined = path.posix.normalize(path.posix.join(fromDir, spec));

  const candidates = new Set<string>([rawJoined]);
  // Handle TS ESM ".js" -> ".ts" / ".tsx" mapping
  if (rawJoined.endsWith('.js')) {
    const stem = rawJoined.slice(0, -3);
    candidates.add(`${stem}.ts`);
    candidates.add(`${stem}.tsx`);
    candidates.add(`${stem}.svelte`);
  }
  if (!path.posix.extname(rawJoined)) {
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.svelte', '.py']) {
      candidates.add(`${rawJoined}${ext}`);
      candidates.add(`${rawJoined}/index${ext}`);
    }
  }

  for (const cand of candidates) {
    if (fileSet.has(cand)) return cand;
  }
  return null;
}

/**
 * Loads an existing graphify-out/graph.json produced by external `graphify` CLI if present and valid.
 */
export function loadExistingGraphifyJson(workspaceDir: string): CodeGraphSnapshot | null {
  const filePath = path.join(workspaceDir, 'graphify-out', 'graph.json');
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      source?: string;
      scannedAt?: number;
      nodes?: Array<Record<string, unknown>>;
      links?: Array<Record<string, unknown>>;
      edges?: Array<Record<string, unknown>>;
    };
    const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
    const rawEdges = Array.isArray(raw.edges)
      ? raw.edges
      : Array.isArray(raw.links)
        ? raw.links
        : [];
    if (rawNodes.length === 0) return null;

    const nodesMap = new Map<string, CodeGraphNode>();
    for (const n of rawNodes) {
      const id = String(n.id ?? n.path ?? '').trim();
      if (!id) continue;
      const nodePath = String(n.path ?? n.source_file ?? id);
      const label = String(n.label ?? n.name ?? path.basename(nodePath));
      const group = String(n.group ?? n.community ?? detectGroup(nodePath));
      nodesMap.set(id, {
        id,
        label,
        path: nodePath,
        group,
        kind: detectKind(nodePath),
        lines: typeof n.lines === 'number' ? n.lines : 0,
        sizeBytes: typeof n.sizeBytes === 'number' ? n.sizeBytes : 0,
        exports: Array.isArray(n.exports) ? n.exports.map(String) : [],
        inDegree: 0,
        outDegree: 0
      });
    }

    const edges: CodeGraphEdge[] = [];
    const edgeKeys = new Set<string>();
    for (const e of rawEdges) {
      const source = String(e.source ?? '').trim();
      const target = String(e.target ?? '').trim();
      if (!source || !target || source === target) continue;
      if (!nodesMap.has(source) || !nodesMap.has(target)) continue;
      const key = `${source}->${target}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ source, target, kind: 'import' });
      nodesMap.get(source)!.outDegree += 1;
      nodesMap.get(target)!.inDegree += 1;
    }

    const nodes = Array.from(nodesMap.values());
    const groups = Array.from(new Set(nodes.map((n) => n.group))).sort();
    const stat = fs.statSync(filePath);
    return {
      source: raw.source === 'builtin_scanner' ? 'builtin_scanner' : 'graphify_json',
      workspaceDir,
      scannedAt: typeof raw.scannedAt === 'number' ? raw.scannedAt : Math.round(stat.mtimeMs),
      nodes,
      edges,
      groups
    };
  } catch {
    return null;
  }
}

/**
 * Scans workspace source files and builds a real module dependency graph.
 * Optionally writes `graphify-out/graph.json` for persistence and Graphify interop.
 */
export function scanWorkspaceCodeGraph(
  workspaceDir: string,
  opts?: { persist?: boolean }
): CodeGraphSnapshot {
  const root = path.resolve(workspaceDir);
  const relFiles: string[] = [];

  const walk = (absDir: string, relDir: string, depth: number) => {
    if (depth > 8 || relFiles.length >= MAX_SCANNED_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (relFiles.length >= MAX_SCANNED_FILES) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') && entry.name !== '.agents') continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        walk(path.join(absDir, entry.name), nextRel, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SCANNABLE_EXTS.has(ext)) continue;
        relFiles.push(relDir ? `${relDir}/${entry.name}` : entry.name);
      }
    }
  };

  walk(root, '', 0);
  relFiles.sort();

  const fileSet = new Set(relFiles);
  const nodesMap = new Map<string, CodeGraphNode>();
  const rawImportMap = new Map<string, string[]>();

  for (const rel of relFiles) {
    const abs = path.join(root, rel);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    const kind = detectKind(rel);
    let content = '';
    if (stat.size <= MAX_FILE_READ_BYTES) {
      try {
        content = fs.readFileSync(abs, 'utf8');
      } catch {
        content = '';
      }
    }
    const lines = content ? content.split(/\r?\n/).length : 0;
    nodesMap.set(rel, {
      id: rel,
      label: path.posix.basename(rel),
      path: rel,
      group: detectGroup(rel),
      kind,
      lines,
      sizeBytes: stat.size,
      exports: extractExports(content, kind),
      inDegree: 0,
      outDegree: 0
    });
    rawImportMap.set(rel, extractRawImports(content, kind));
  }

  const edges: CodeGraphEdge[] = [];
  const edgeKeys = new Set<string>();

  for (const [source, specs] of rawImportMap) {
    for (const spec of specs) {
      const target = resolveRelativeImport(source, spec, fileSet);
      if (!target || target === source) continue;
      const key = `${source}->${target}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ source, target, kind: 'import' });
      nodesMap.get(source)!.outDegree += 1;
      nodesMap.get(target)!.inDegree += 1;
    }
  }

  const nodes = Array.from(nodesMap.values());
  const groups = Array.from(new Set(nodes.map((n) => n.group))).sort();
  const snapshot: CodeGraphSnapshot = {
    source: 'builtin_scanner',
    workspaceDir: root,
    scannedAt: Date.now(),
    nodes,
    edges,
    groups
  };

  if (opts?.persist) {
    try {
      const outDir = path.join(root, 'graphify-out');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify(snapshot, null, 2), 'utf8');
    } catch {
      // Non-fatal persistence failure (e.g., read-only workspace)
    }
  }

  return snapshot;
}
