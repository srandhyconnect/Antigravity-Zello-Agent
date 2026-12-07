import type { AgentMemoryEntry, MemoryCategory, SoulConfig } from '../shared/types.js';
import type { SqliteDb } from './db.js';

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'preference',
  'fact',
  'project',
  'person',
  'rule',
  'note'
]);

interface MemoryRow {
  id: number;
  category: string;
  title: string;
  content: string;
  pinned: number;
  enabled: number;
  source: string;
  created_at: number;
  updated_at: number;
}

export interface MemoryCreateInput {
  category?: string;
  title: string;
  content: string;
  pinned?: boolean;
  enabled?: boolean;
  source?: 'user' | 'agent';
}

export interface MemoryUpdateInput {
  category?: string;
  title?: string;
  content?: string;
  pinned?: boolean;
  enabled?: boolean;
}

export function normalizeMemoryCategory(raw?: string): MemoryCategory {
  const val = (raw || 'fact').trim().toLowerCase() as MemoryCategory;
  return VALID_CATEGORIES.has(val) ? val : 'fact';
}

export function compileSoulAndMemoryPrompt(
  soul: SoulConfig,
  memories: AgentMemoryEntry[],
  extraVoicePrompt?: string,
  maxMemoryChars = 3000
): string {
  const sections: string[] = [];

  const identityLine = [
    soul.agentName.trim() ? `Agent Name: ${soul.agentName.trim()}` : '',
    soul.userName.trim() ? `User Name: ${soul.userName.trim()}` : '',
    soul.languageStyle.trim() ? `Style: ${soul.languageStyle.trim()}` : ''
  ]
    .filter(Boolean)
    .join(' | ');

  if (identityLine) {
    sections.push(`[Identity]\n${identityLine}`);
  }
  if (soul.soulPrompt.trim()) {
    sections.push(`[Soul & Persona]\n${soul.soulPrompt.trim()}`);
  }
  if (soul.speakingRules.trim()) {
    sections.push(`[Voice Delivery Rules]\n${soul.speakingRules.trim()}`);
  }
  if (extraVoicePrompt?.trim() && extraVoicePrompt.trim() !== soul.soulPrompt.trim()) {
    sections.push(`[Additional Voice Instructions]\n${extraVoicePrompt.trim()}`);
  }

  if (soul.injectMemoryIntoPrompts && memories.length > 0) {
    const activeMemories = memories.filter((m) => m.enabled);
    if (activeMemories.length > 0) {
      const lines: string[] = [];
      let used = 0;
      for (const item of activeMemories) {
        const pinTag = item.pinned ? '[PINNED] ' : '';
        const line = `- ${pinTag}(${item.category}) ${item.title}: ${item.content}`;
        if (used + line.length + 1 > maxMemoryChars) break;
        lines.push(line);
        used += line.length + 1;
      }
      if (lines.length > 0) {
        sections.push(`[Long-Term Memory]\n${lines.join('\n')}`);
      }
    }
  }

  return sections.join('\n\n');
}

export class MemoryStore {
  constructor(private readonly db: SqliteDb) {}

  private mapRow(row: MemoryRow): AgentMemoryEntry {
    return {
      id: row.id,
      category: normalizeMemoryCategory(row.category),
      title: row.title,
      content: row.content,
      pinned: row.pinned === 1,
      enabled: row.enabled === 1,
      source: row.source === 'agent' ? 'agent' : 'user',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  list(opts?: { category?: string; search?: string; enabledOnly?: boolean }): AgentMemoryEntry[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (opts?.enabledOnly) {
      clauses.push('enabled = 1');
    }
    if (opts?.category && opts.category !== 'all') {
      clauses.push('category = ?');
      params.push(normalizeMemoryCategory(opts.category));
    }
    if (opts?.search?.trim()) {
      const pattern = `%${opts.search.trim()}%`;
      clauses.push('(title LIKE ? COLLATE NOCASE OR content LIKE ? COLLATE NOCASE)');
      params.push(pattern, pattern);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_memories ${where} ORDER BY pinned DESC, updated_at DESC, id DESC`
      )
      .all<MemoryRow>(...params);
    return rows.map((r) => this.mapRow(r));
  }

  getById(id: number): AgentMemoryEntry | null {
    const row = this.db
      .prepare('SELECT * FROM agent_memories WHERE id = ?')
      .get<MemoryRow>(id);
    return row ? this.mapRow(row) : null;
  }

  create(input: MemoryCreateInput): AgentMemoryEntry {
    const title = (input.title || '').trim();
    const content = (input.content || '').trim();
    if (!title) throw new Error('Memory title is required.');
    if (!content) throw new Error('Memory content is required.');
    if (title.length > 160) throw new Error('Memory title is too long (max 160 characters).');
    if (content.length > 2000) throw new Error('Memory content is too long (max 2000 characters).');

    const now = Date.now();
    const category = normalizeMemoryCategory(input.category);
    const pinned = input.pinned ? 1 : 0;
    const enabled = input.enabled === false ? 0 : 1;
    const source = input.source === 'agent' ? 'agent' : 'user';

    const res = this.db
      .prepare(
        `INSERT INTO agent_memories (category, title, content, pinned, enabled, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(category, title, content, pinned, enabled, source, now, now);

    return this.getById(Number(res.lastInsertRowid))!;
  }

  update(id: number, patch: MemoryUpdateInput): AgentMemoryEntry {
    const existing = this.getById(id);
    if (!existing) throw new Error('Memory entry not found.');

    const title = patch.title !== undefined ? patch.title.trim() : existing.title;
    const content = patch.content !== undefined ? patch.content.trim() : existing.content;
    if (!title) throw new Error('Memory title is required.');
    if (!content) throw new Error('Memory content is required.');
    if (title.length > 160) throw new Error('Memory title is too long (max 160 characters).');
    if (content.length > 2000) throw new Error('Memory content is too long (max 2000 characters).');

    const category =
      patch.category !== undefined ? normalizeMemoryCategory(patch.category) : existing.category;
    const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0;
    const enabled =
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0;

    this.db
      .prepare(
        `UPDATE agent_memories
         SET category = ?, title = ?, content = ?, pinned = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(category, title, content, pinned, enabled, Date.now(), id);

    return this.getById(id)!;
  }

  delete(id: number): boolean {
    const res = this.db.prepare('DELETE FROM agent_memories WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }
}
