import type { WhatsAppContact } from '../shared/types.js';
import type { SqliteDb } from './db.js';

interface ContactRow {
  jid: string;
  alt_jid: string | null;
  name: string;
  is_group: number;
  last_message: string | null;
  updated_at: number;
}

export interface UpsertContactInput {
  jid: string;
  altJid?: string | null;
  name: string;
  isGroup?: boolean;
  lastMessage?: string | null;
}

export class WhatsAppContactStore {
  constructor(private readonly db: SqliteDb) {}

  upsertMany(items: UpsertContactInput[]): void {
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO wa_contacts (jid, alt_jid, name, is_group, last_message, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        alt_jid = COALESCE(excluded.alt_jid, wa_contacts.alt_jid),
        name = CASE
          WHEN excluded.name != '' AND excluded.name != excluded.jid THEN excluded.name
          ELSE wa_contacts.name
        END,
        is_group = excluded.is_group,
        last_message = COALESCE(excluded.last_message, wa_contacts.last_message),
        updated_at = excluded.updated_at
    `);

    for (const item of items) {
      const jid = item.jid.trim();
      if (!jid || jid === 'status@broadcast' || jid.endsWith('@broadcast')) continue;
      const name = (item.name || '').trim() || jid;
      const isGroup = item.isGroup || jid.endsWith('@g.us') ? 1 : 0;
      const preview = item.lastMessage ? item.lastMessage.trim().slice(0, 140) : null;
      stmt.run(jid, item.altJid ?? null, name, isGroup, preview, now);
    }
  }

  search(query = '', limit = 50): WhatsAppContact[] {
    const bounded = Math.max(1, Math.min(limit, 200));
    const q = query.trim();

    const rows = q
      ? this.db
          .prepare(
            `SELECT * FROM wa_contacts
             WHERE name LIKE ? OR jid LIKE ? OR COALESCE(alt_jid, '') LIKE ? OR COALESCE(last_message, '') LIKE ?
             ORDER BY updated_at DESC
             LIMIT ?`
          )
          .all<ContactRow>(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, bounded)
      : this.db
          .prepare(`SELECT * FROM wa_contacts ORDER BY updated_at DESC LIMIT ?`)
          .all<ContactRow>(bounded);

    return rows.map((r) => ({
      jid: r.jid,
      altJid: r.alt_jid,
      name: r.name,
      isGroup: r.is_group === 1,
      lastMessage: r.last_message ?? null,
      updatedAt: r.updated_at
    }));
  }

  findMatchingJids(targetJid: string): Set<string> {
    const result = new Set<string>();
    const clean = targetJid.trim();
    if (!clean) return result;
    result.add(clean);

    const rows = this.db
      .prepare(`SELECT jid, alt_jid FROM wa_contacts WHERE jid = ? OR alt_jid = ?`)
      .all<{ jid: string; alt_jid: string | null }>(clean, clean);

    for (const r of rows) {
      if (r.jid) result.add(r.jid);
      if (r.alt_jid) result.add(r.alt_jid);
    }
    return result;
  }

  clear(): void {
    this.db.exec('DELETE FROM wa_contacts');
  }
}
