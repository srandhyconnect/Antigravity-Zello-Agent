import fs from 'node:fs';
import path from 'node:path';

export interface SqliteStatement {
  run(...params: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get<T = Record<string, unknown>>(...params: unknown[]): T | undefined;
  all<T = Record<string, unknown>>(...params: unknown[]): T[];
}

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

async function openRawSqlite(dbPath: string): Promise<SqliteDb> {
  if (typeof (process.versions as Record<string, string | undefined>).bun === 'string') {
    const bunSqliteModule = 'bun:sqlite';
    const mod = (await import(bunSqliteModule)) as {
      Database: new (filename: string) => {
        exec(sql: string): void;
        query(sql: string): {
          run(...params: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
          get(...params: unknown[]): unknown;
          all(...params: unknown[]): unknown[];
        };
        close(): void;
      };
    };
    const db = new mod.Database(dbPath);
    return {
      exec: (sql: string) => db.exec(sql),
      prepare: (sql: string): SqliteStatement => {
        const stmt = db.query(sql);
        return {
          run: (...params: unknown[]) => stmt.run(...params),
          get: <T>(...params: unknown[]) => (stmt.get(...params) ?? undefined) as T | undefined,
          all: <T>(...params: unknown[]) => stmt.all(...params) as T[]
        };
      },
      close: () => db.close()
    };
  }

  const nodeSqliteModule = 'node:sqlite';
  const mod = (await import(nodeSqliteModule)) as {
    DatabaseSync: new (filename: string) => {
      exec(sql: string): void;
      prepare(sql: string): SqliteStatement;
      close(): void;
    };
  };
  const db = new mod.DatabaseSync(dbPath);
  return {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
    close: () => db.close()
  };
}

export async function initDatabase(dataDir: string, dbFileName = 'antigravity-zello-agent.db'): Promise<SqliteDb> {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = dbFileName === ':memory:' ? ':memory:' : path.join(dataDir, dbFileName);
  const db = await openRawSqlite(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at INTEGER NOT NULL,
      direction TEXT NOT NULL,
      status TEXT NOT NULL,
      sender TEXT,
      text_content TEXT NOT NULL,
      stt_ms INTEGER,
      tts_ms INTEGER,
      audio_ms INTEGER,
      error_message TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at
      ON activity_logs (created_at DESC);

    CREATE TABLE IF NOT EXISTS wa_contacts (
      jid TEXT PRIMARY KEY,
      alt_jid TEXT,
      name TEXT NOT NULL,
      is_group INTEGER NOT NULL DEFAULT 0,
      last_message TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_wa_contacts_name
      ON wa_contacts (name COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS wa_secrets (
      bot_jid TEXT NOT NULL,
      msg_id TEXT NOT NULL,
      secret_b64 TEXT NOT NULL,
      is_root INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 0,
      epoch INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (bot_jid, msg_id)
    );

    CREATE TABLE IF NOT EXISTS credential_vault (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alias TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'web',
      host TEXT NOT NULL DEFAULT '',
      port INTEGER,
      username TEXT NOT NULL DEFAULT '',
      secret_enc TEXT NOT NULL DEFAULT '',
      private_key_enc TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '',
      allow_agent_use INTEGER NOT NULL DEFAULT 1,
      last_used_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_credential_vault_category
      ON credential_vault (category, updated_at DESC);

    CREATE TABLE IF NOT EXISTS agent_memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL DEFAULT 'fact',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'user',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_memories_active
      ON agent_memories (enabled, pinned DESC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS voice_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'unknown',
      embeddings_json TEXT NOT NULL DEFAULT '[]',
      sample_count INTEGER NOT NULL DEFAULT 0,
      sample_path TEXT,
      last_heard_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_voice_profiles_role_heard
      ON voice_profiles (role, last_heard_at DESC);

    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'reminder',
      schedule_type TEXT NOT NULL DEFAULT 'once',
      cron_expr TEXT,
      interval_sec INTEGER,
      run_at INTEGER,
      timezone TEXT NOT NULL DEFAULT 'Asia/Makassar',
      action_type TEXT NOT NULL DEFAULT 'announce',
      payload_text TEXT NOT NULL,
      webhook_url TEXT,
      isolated INTEGER NOT NULL DEFAULT 0,
      channels_json TEXT NOT NULL DEFAULT '{"zello":true,"whatsapp":true,"telegram":true}',
      quiet_start TEXT,
      quiet_end TEXT,
      quiet_mode TEXT NOT NULL DEFAULT 'mute_zello',
      enabled INTEGER NOT NULL DEFAULT 1,
      max_runs INTEGER,
      run_count INTEGER NOT NULL DEFAULT 0,
      next_run_at INTEGER,
      last_run_at INTEGER,
      last_status TEXT,
      last_result TEXT,
      last_error TEXT,
      source TEXT NOT NULL DEFAULT 'user',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
      ON scheduled_jobs (enabled, next_run_at ASC);

    CREATE TABLE IF NOT EXISTS schedule_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule_id INTEGER NOT NULL,
      schedule_name TEXT NOT NULL,
      triggered_by TEXT NOT NULL DEFAULT 'scheduler',
      status TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      error_message TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_schedule_runs_started
      ON schedule_runs (started_at DESC);
  `);

  try {
    db.exec('ALTER TABLE wa_contacts ADD COLUMN last_message TEXT');
  } catch {
    // Column already exists
  }

  return db;
}
