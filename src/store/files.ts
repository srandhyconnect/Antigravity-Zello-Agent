import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FileManagerListResponse, ManagedFileEntry } from '../shared/types.js';

export const DEFAULT_FILE_FOLDERS = ['whatsapp-inbox', 'bot-outputs', 'uploads'] as const;
export const MAX_MANAGED_FILE_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

export function guessManagedMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .replace(/[\0/\\]/g, '_')
    .replace(/\.\.+/g, '.')
    .trim();
  const safe = cleaned.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 140).trim();
  if (!safe || safe === '.' || safe === '..') {
    throw new Error('Invalid file or folder name.');
  }
  return safe;
}

export function normalizeRelativePath(raw: string | undefined): string {
  if (!raw) return '';
  if (raw.includes('\0')) {
    throw new Error('Invalid path containing null bytes.');
  }
  const replaced = raw.replace(/\\/g, '/').trim();
  if (!replaced || replaced === '/' || replaced === '.') return '';
  if (replaced.startsWith('/')) {
    throw new Error('Absolute paths are not allowed.');
  }
  const parts = replaced.split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new Error('Path traversal segments are not allowed.');
    }
  }
  return parts.join('/');
}

export class FileManagerStore {
  readonly rootDir: string;

  constructor(dataDir: string) {
    this.rootDir = path.resolve(dataDir, 'files');
    this.ensureBaseFolders();
  }

  private ensureBaseFolders(): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    for (const folder of DEFAULT_FILE_FOLDERS) {
      fs.mkdirSync(path.join(this.rootDir, folder), { recursive: true });
    }
  }

  resolveSafe(relativePath: string | undefined): { rel: string; abs: string } {
    const rel = normalizeRelativePath(relativePath);
    const abs = rel ? path.resolve(this.rootDir, rel) : this.rootDir;
    const check = path.relative(this.rootDir, abs);
    if (check.startsWith('..') || path.isAbsolute(check)) {
      throw new Error('Requested path escapes the file manager root.');
    }
    if (fs.existsSync(abs)) {
      const realRoot = fs.realpathSync(this.rootDir);
      const realTarget = fs.realpathSync(abs);
      const realRel = path.relative(realRoot, realTarget);
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new Error('Symlink path escapes the file manager root.');
      }
    }
    return { rel, abs };
  }

  private collectStatsAndFolders(): { folders: string[]; totalFiles: number; totalBytes: number } {
    const folders: string[] = [''];
    let totalFiles = 0;
    let totalBytes = 0;

    const walk = (absDir: string, relDir: string, depth: number) => {
      if (depth > 8) return;
      let dirents: fs.Dirent[];
      try {
        dirents = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of dirents) {
        if (entry.isSymbolicLink()) continue;
        const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        const childAbs = path.join(absDir, entry.name);
        if (entry.isDirectory()) {
          folders.push(childRel);
          walk(childAbs, childRel, depth + 1);
        } else if (entry.isFile()) {
          try {
            const st = fs.statSync(childAbs);
            totalFiles += 1;
            totalBytes += st.size;
          } catch {
            // Skip unreadable entry
          }
        }
      }
    };

    walk(this.rootDir, '', 0);
    folders.sort((a, b) => a.localeCompare(b));
    return { folders, totalFiles, totalBytes };
  }

  list(relativePath = '', search = ''): FileManagerListResponse {
    this.ensureBaseFolders();
    const { rel, abs } = this.resolveSafe(relativePath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      throw new Error(`Folder "${rel || '/'}" does not exist.`);
    }

    const q = search.trim().toLowerCase();
    const entries: ManagedFileEntry[] = [];

    if (q) {
      // Recursive search under current folder when query is entered
      const walkSearch = (dirAbs: string, dirRel: string, depth: number) => {
        if (depth > 8) return;
        for (const item of fs.readdirSync(dirAbs, { withFileTypes: true })) {
          if (item.isSymbolicLink()) continue;
          const itemRel = dirRel ? `${dirRel}/${item.name}` : item.name;
          const itemAbs = path.join(dirAbs, item.name);
          const stat = fs.statSync(itemAbs);
          if (item.name.toLowerCase().includes(q) || itemRel.toLowerCase().includes(q)) {
            entries.push({
              name: item.name,
              path: itemRel,
              kind: item.isDirectory() ? 'folder' : 'file',
              sizeBytes: item.isDirectory() ? 0 : stat.size,
              mimeType: item.isDirectory() ? 'inode/directory' : guessManagedMimeType(item.name),
              modifiedAt: Math.round(stat.mtimeMs)
            });
          }
          if (item.isDirectory()) {
            walkSearch(itemAbs, itemRel, depth + 1);
          }
        }
      };
      walkSearch(abs, rel, 0);
    } else {
      for (const item of fs.readdirSync(abs, { withFileTypes: true })) {
        if (item.isSymbolicLink()) continue;
        const itemRel = rel ? `${rel}/${item.name}` : item.name;
        const itemAbs = path.join(abs, item.name);
        const stat = fs.statSync(itemAbs);
        entries.push({
          name: item.name,
          path: itemRel,
          kind: item.isDirectory() ? 'folder' : 'file',
          sizeBytes: item.isDirectory() ? 0 : stat.size,
          mimeType: item.isDirectory() ? 'inode/directory' : guessManagedMimeType(item.name),
          modifiedAt: Math.round(stat.mtimeMs)
        });
      }
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      if (a.kind === 'folder') return a.name.localeCompare(b.name);
      return b.modifiedAt - a.modifiedAt;
    });

    const summary = this.collectStatsAndFolders();
    return {
      currentPath: rel,
      entries,
      folders: summary.folders,
      totalFiles: summary.totalFiles,
      totalBytes: summary.totalBytes
    };
  }

  createFolder(parentPath: string, folderName: string): ManagedFileEntry {
    this.ensureBaseFolders();
    const safeName = sanitizeSegment(folderName);
    const parent = this.resolveSafe(parentPath);
    if (!fs.existsSync(parent.abs) || !fs.statSync(parent.abs).isDirectory()) {
      throw new Error('Parent folder does not exist.');
    }
    const nextRel = parent.rel ? `${parent.rel}/${safeName}` : safeName;
    const target = this.resolveSafe(nextRel);
    if (fs.existsSync(target.abs)) {
      throw new Error(`Folder "${safeName}" already exists.`);
    }
    fs.mkdirSync(target.abs, { recursive: false });
    const stat = fs.statSync(target.abs);
    return {
      name: safeName,
      path: target.rel,
      kind: 'folder',
      sizeBytes: 0,
      mimeType: 'inode/directory',
      modifiedAt: Math.round(stat.mtimeMs)
    };
  }

  saveFile(params: {
    folderPath?: string;
    fileName: string;
    data: Buffer;
    avoidOverwrite?: boolean;
  }): ManagedFileEntry {
    this.ensureBaseFolders();
    if (params.data.length === 0) {
      throw new Error('Cannot save an empty file.');
    }
    if (params.data.length > MAX_MANAGED_FILE_BYTES) {
      throw new Error(
        `File exceeds maximum allowed size of ${Math.round(MAX_MANAGED_FILE_BYTES / (1024 * 1024))} MB.`
      );
    }

    const folder = this.resolveSafe(params.folderPath || 'uploads');
    fs.mkdirSync(folder.abs, { recursive: true });
    if (!fs.statSync(folder.abs).isDirectory()) {
      throw new Error('Destination is not a folder.');
    }

    let safeName = sanitizeSegment(path.basename(params.fileName));
    let relPath = folder.rel ? `${folder.rel}/${safeName}` : safeName;
    let target = this.resolveSafe(relPath);

    if (params.avoidOverwrite !== false && fs.existsSync(target.abs)) {
      const ext = path.extname(safeName);
      const base = ext ? safeName.slice(0, -ext.length) : safeName;
      const suffix = `${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
      safeName = `${base}-${suffix}${ext}`;
      relPath = folder.rel ? `${folder.rel}/${safeName}` : safeName;
      target = this.resolveSafe(relPath);
    }

    fs.writeFileSync(target.abs, params.data);
    const stat = fs.statSync(target.abs);
    return {
      name: safeName,
      path: target.rel,
      kind: 'file',
      sizeBytes: stat.size,
      mimeType: guessManagedMimeType(safeName),
      modifiedAt: Math.round(stat.mtimeMs)
    };
  }

  archiveWhatsAppInbox(fileName: string, data: Buffer): ManagedFileEntry {
    return this.saveFile({
      folderPath: 'whatsapp-inbox',
      fileName,
      data,
      avoidOverwrite: true
    });
  }

  archiveTelegramInbox(fileName: string, data: Buffer): ManagedFileEntry {
    return this.saveFile({
      folderPath: 'telegram-inbox',
      fileName,
      data,
      avoidOverwrite: true
    });
  }

  archiveBotOutput(fileName: string, data: Buffer): ManagedFileEntry {
    return this.saveFile({
      folderPath: 'bot-outputs',
      fileName,
      data,
      avoidOverwrite: true
    });
  }

  move(sourcePath: string, destinationPath: string): ManagedFileEntry {
    const src = this.resolveSafe(sourcePath);
    if (!src.rel) {
      throw new Error('Cannot move the root folder.');
    }
    if (!fs.existsSync(src.abs)) {
      throw new Error(`Source "${src.rel}" was not found.`);
    }

    const dest = this.resolveSafe(destinationPath);
    if (!dest.rel) {
      throw new Error('Destination path is required.');
    }
    if (dest.rel === src.rel) {
      const st = fs.statSync(src.abs);
      return {
        name: path.basename(src.rel),
        path: src.rel,
        kind: st.isDirectory() ? 'folder' : 'file',
        sizeBytes: st.isDirectory() ? 0 : st.size,
        mimeType: st.isDirectory() ? 'inode/directory' : guessManagedMimeType(src.rel),
        modifiedAt: Math.round(st.mtimeMs)
      };
    }

    const srcStat = fs.statSync(src.abs);
    if (srcStat.isDirectory() && dest.rel.startsWith(`${src.rel}/`)) {
      throw new Error('Cannot move a folder inside itself.');
    }

    // If destination exists and is a directory, move source INTO that directory
    let finalDest = dest;
    if (fs.existsSync(dest.abs) && fs.statSync(dest.abs).isDirectory()) {
      const baseName = path.basename(src.rel);
      finalDest = this.resolveSafe(`${dest.rel}/${baseName}`);
    }

    if (fs.existsSync(finalDest.abs)) {
      throw new Error(`Destination "${finalDest.rel}" already exists.`);
    }

    const parentDir = path.dirname(finalDest.abs);
    if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory()) {
      throw new Error('Destination parent folder does not exist.');
    }

    fs.renameSync(src.abs, finalDest.abs);
    const stat = fs.statSync(finalDest.abs);
    return {
      name: path.basename(finalDest.rel),
      path: finalDest.rel,
      kind: stat.isDirectory() ? 'folder' : 'file',
      sizeBytes: stat.isDirectory() ? 0 : stat.size,
      mimeType: stat.isDirectory() ? 'inode/directory' : guessManagedMimeType(finalDest.rel),
      modifiedAt: Math.round(stat.mtimeMs)
    };
  }

  remove(targetPath: string): { deletedPath: string } {
    const target = this.resolveSafe(targetPath);
    if (!target.rel) {
      throw new Error('Cannot delete the root directory.');
    }
    if (!fs.existsSync(target.abs)) {
      throw new Error(`Path "${target.rel}" was not found.`);
    }
    fs.rmSync(target.abs, { recursive: true, force: false });
    return { deletedPath: target.rel };
  }

  readFile(targetPath: string): {
    name: string;
    path: string;
    mimeType: string;
    sizeBytes: number;
    data: Buffer;
  } {
    const target = this.resolveSafe(targetPath);
    if (!target.rel || !fs.existsSync(target.abs)) {
      throw new Error(`File "${target.rel || '/'}" was not found.`);
    }
    const stat = fs.statSync(target.abs);
    if (!stat.isFile()) {
      throw new Error(`"${target.rel}" is a folder, not a file.`);
    }
    const name = path.basename(target.rel);
    return {
      name,
      path: target.rel,
      mimeType: guessManagedMimeType(name),
      sizeBytes: stat.size,
      data: fs.readFileSync(target.abs)
    };
  }
}
