import type { VaultAgentMetadata, VaultCategory, VaultEntryMasked } from '../shared/types.js';
import { decryptSecret, encryptSecret, maskSecret } from './crypto.js';
import type { SqliteDb } from './db.js';

export const VAULT_ALIAS_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

interface VaultRow {
  id: number;
  alias: string;
  name: string;
  category: string;
  host: string;
  port: number | null;
  username: string;
  secret_enc: string;
  private_key_enc: string;
  notes: string;
  tags: string;
  allow_agent_use: number;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface NewVaultEntryInput {
  alias: string;
  name: string;
  category: VaultCategory;
  host: string;
  port: number | null;
  username: string;
  secret?: string;
  privateKey?: string;
  notes: string;
  tags: string;
  allowAgentUse: boolean;
}

export interface UpdateVaultEntryInput {
  alias?: string;
  name?: string;
  category?: VaultCategory;
  host?: string;
  port?: number | null;
  username?: string;
  secret?: string;
  privateKey?: string;
  notes?: string;
  tags?: string;
  allowAgentUse?: boolean;
}

export interface VaultEntryResolved {
  id: number;
  alias: string;
  name: string;
  category: VaultCategory;
  host: string;
  port: number | null;
  username: string;
  secret: string;
  privateKey: string;
  notes: string;
  tags: string;
}

function normalizeCategory(raw: string): VaultCategory {
  if (raw === 'web' || raw === 'ssh' || raw === 'api' || raw === 'database' || raw === 'other') {
    return raw;
  }
  return 'other';
}

export function normalizeVaultAlias(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '');
}

export class CredentialVaultStore {
  constructor(
    private readonly db: SqliteDb,
    private readonly appSecret: string
  ) {}

  private safeDecrypt(enc: string): string {
    if (!enc) return '';
    try {
      return decryptSecret(enc, this.appSecret);
    } catch {
      return '';
    }
  }

  private toMasked(row: VaultRow): VaultEntryMasked {
    const secretPlain = this.safeDecrypt(row.secret_enc);
    const keyPlain = this.safeDecrypt(row.private_key_enc);
    return {
      id: row.id,
      alias: row.alias,
      name: row.name,
      category: normalizeCategory(row.category),
      host: row.host,
      port: row.port,
      username: row.username,
      secret: maskSecret(secretPlain),
      privateKey: maskSecret(keyPlain),
      notes: row.notes,
      tags: row.tags,
      allowAgentUse: row.allow_agent_use === 1,
      lastUsedAt: row.last_used_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  listMasked(query = '', category?: VaultCategory): VaultEntryMasked[] {
    const q = query.trim().toLowerCase();
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (category) {
      conditions.push('category = ?');
      params.push(category);
    }
    if (q) {
      conditions.push(
        '(LOWER(alias) LIKE ? OR LOWER(name) LIKE ? OR LOWER(host) LIKE ? OR LOWER(username) LIKE ? OR LOWER(tags) LIKE ? OR LOWER(notes) LIKE ?)'
      );
      const pattern = `%${q}%`;
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT id, alias, name, category, host, port, username, secret_enc, private_key_enc,
                notes, tags, allow_agent_use, last_used_at, created_at, updated_at
         FROM credential_vault
         ${where}
         ORDER BY updated_at DESC, id DESC`
      )
      .all<VaultRow>(...params);

    return rows.map((row) => this.toMasked(row));
  }

  listForAgent(): VaultAgentMetadata[] {
    const rows = this.db
      .prepare(
        `SELECT id, alias, name, category, host, port, username, secret_enc, private_key_enc,
                notes, tags, allow_agent_use, last_used_at, created_at, updated_at
         FROM credential_vault
         WHERE allow_agent_use = 1
         ORDER BY alias ASC`
      )
      .all<VaultRow>();

    return rows.map((row) => ({
      alias: row.alias,
      name: row.name,
      category: normalizeCategory(row.category),
      host: row.host,
      port: row.port,
      username: row.username,
      hasSecret: Boolean(row.secret_enc),
      hasPrivateKey: Boolean(row.private_key_enc),
      notes: row.notes,
      tags: row.tags
    }));
  }

  getByIdMasked(id: number): VaultEntryMasked | null {
    const row = this.db
      .prepare(
        `SELECT id, alias, name, category, host, port, username, secret_enc, private_key_enc,
                notes, tags, allow_agent_use, last_used_at, created_at, updated_at
         FROM credential_vault
         WHERE id = ?`
      )
      .get<VaultRow>(id);
    return row ? this.toMasked(row) : null;
  }

  create(input: NewVaultEntryInput): VaultEntryMasked {
    const alias = normalizeVaultAlias(input.alias);
    if (!VAULT_ALIAS_RE.test(alias)) {
      throw new Error(
        'Alias must be 2 to 64 lowercase characters using letters, numbers, dots, hyphens, or underscores.'
      );
    }

    const existing = this.db
      .prepare('SELECT id FROM credential_vault WHERE alias = ?')
      .get<{ id: number }>(alias);
    if (existing) {
      throw new Error(`Credential alias "${alias}" already exists.`);
    }

    const now = Date.now();
    const secretEnc = input.secret ? encryptSecret(input.secret, this.appSecret) : '';
    const keyEnc = input.privateKey ? encryptSecret(input.privateKey, this.appSecret) : '';

    const result = this.db
      .prepare(
        `INSERT INTO credential_vault
          (alias, name, category, host, port, username, secret_enc, private_key_enc,
           notes, tags, allow_agent_use, last_used_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      )
      .run(
        alias,
        input.name.trim(),
        input.category,
        input.host.trim(),
        input.port,
        input.username.trim(),
        secretEnc,
        keyEnc,
        input.notes.trim(),
        input.tags.trim(),
        input.allowAgentUse ? 1 : 0,
        now,
        now
      );

    const insertedId = Number(result.lastInsertRowid ?? 0);
    const created = this.getByIdMasked(insertedId);
    if (!created) {
      throw new Error('Failed to read newly created vault credential.');
    }
    return created;
  }

  update(id: number, patch: UpdateVaultEntryInput): VaultEntryMasked {
    const current = this.db
      .prepare(
        `SELECT id, alias, name, category, host, port, username, secret_enc, private_key_enc,
                notes, tags, allow_agent_use, last_used_at, created_at, updated_at
         FROM credential_vault
         WHERE id = ?`
      )
      .get<VaultRow>(id);
    if (!current) {
      throw new Error('Credential not found.');
    }

    const nextAlias = patch.alias !== undefined ? normalizeVaultAlias(patch.alias) : current.alias;
    if (!VAULT_ALIAS_RE.test(nextAlias)) {
      throw new Error(
        'Alias must be 2 to 64 lowercase characters using letters, numbers, dots, hyphens, or underscores.'
      );
    }

    if (nextAlias !== current.alias) {
      const clash = this.db
        .prepare('SELECT id FROM credential_vault WHERE alias = ? AND id != ?')
        .get<{ id: number }>(nextAlias, id);
      if (clash) {
        throw new Error(`Credential alias "${nextAlias}" already exists.`);
      }
    }

    const nextSecretEnc =
      patch.secret !== undefined
        ? patch.secret
          ? encryptSecret(patch.secret, this.appSecret)
          : ''
        : current.secret_enc;

    const nextKeyEnc =
      patch.privateKey !== undefined
        ? patch.privateKey
          ? encryptSecret(patch.privateKey, this.appSecret)
          : ''
        : current.private_key_enc;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE credential_vault
         SET alias = ?, name = ?, category = ?, host = ?, port = ?, username = ?,
             secret_enc = ?, private_key_enc = ?, notes = ?, tags = ?,
             allow_agent_use = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextAlias,
        patch.name !== undefined ? patch.name.trim() : current.name,
        patch.category !== undefined ? patch.category : current.category,
        patch.host !== undefined ? patch.host.trim() : current.host,
        patch.port !== undefined ? patch.port : current.port,
        patch.username !== undefined ? patch.username.trim() : current.username,
        nextSecretEnc,
        nextKeyEnc,
        patch.notes !== undefined ? patch.notes.trim() : current.notes,
        patch.tags !== undefined ? patch.tags.trim() : current.tags,
        patch.allowAgentUse !== undefined ? (patch.allowAgentUse ? 1 : 0) : current.allow_agent_use,
        now,
        id
      );

    const updated = this.getByIdMasked(id);
    if (!updated) {
      throw new Error('Failed to load updated vault credential.');
    }
    return updated;
  }

  delete(id: number): boolean {
    const res = this.db.prepare('DELETE FROM credential_vault WHERE id = ?').run(id);
    return (res.changes ?? 0) > 0;
  }

  /**
   * Resolves a decrypted credential strictly for the host-side zero-exposure broker.
   * Returns `{ status: 'ok', entry }`, `{ status: 'forbidden' }`, or `{ status: 'not_found' }`.
   */
  resolveForBroker(
    rawAlias: string
  ):
    | { status: 'ok'; entry: VaultEntryResolved }
    | { status: 'forbidden' }
    | { status: 'not_found' } {
    const alias = normalizeVaultAlias(rawAlias);
    if (!alias) return { status: 'not_found' };

    const row = this.db
      .prepare(
        `SELECT id, alias, name, category, host, port, username, secret_enc, private_key_enc,
                notes, tags, allow_agent_use, last_used_at, created_at, updated_at
         FROM credential_vault
         WHERE alias = ?`
      )
      .get<VaultRow>(alias);

    if (!row) return { status: 'not_found' };
    if (row.allow_agent_use !== 1) return { status: 'forbidden' };

    const now = Date.now();
    this.db
      .prepare('UPDATE credential_vault SET last_used_at = ? WHERE id = ?')
      .run(now, row.id);

    return {
      status: 'ok',
      entry: {
        id: row.id,
        alias: row.alias,
        name: row.name,
        category: normalizeCategory(row.category),
        host: row.host,
        port: row.port,
        username: row.username,
        secret: this.safeDecrypt(row.secret_enc),
        privateKey: this.safeDecrypt(row.private_key_enc),
        notes: row.notes,
        tags: row.tags
      }
    };
  }
}
