import type { ActivityDirection, ActivityLogEntry, ActivityStatus } from '../shared/types.js';
import type { SqliteDb } from './db.js';

export interface NewActivityLog {
  direction: ActivityDirection;
  status: ActivityStatus;
  sender?: string | null;
  textContent: string;
  sttMs?: number | null;
  ttsMs?: number | null;
  audioMs?: number | null;
  errorMessage?: string | null;
}

interface ActivityRow {
  id: number;
  created_at: number;
  direction: ActivityDirection;
  status: ActivityStatus;
  sender: string | null;
  text_content: string;
  stt_ms: number | null;
  tts_ms: number | null;
  audio_ms: number | null;
  error_message: string | null;
}

const MAX_LOG_ROWS = 1000;

export class ActivityLogStore {
  constructor(private readonly db: SqliteDb) {}

  add(entry: NewActivityLog): ActivityLogEntry {
    const createdAt = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO activity_logs
          (created_at, direction, status, sender, text_content, stt_ms, tts_ms, audio_ms, error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        createdAt,
        entry.direction,
        entry.status,
        entry.sender ?? null,
        entry.textContent,
        entry.sttMs ?? null,
        entry.ttsMs ?? null,
        entry.audioMs ?? null,
        entry.errorMessage ?? null
      );

    this.prune();

    return {
      id: Number(res.lastInsertRowid ?? 0),
      createdAt,
      direction: entry.direction,
      status: entry.status,
      sender: entry.sender ?? null,
      textContent: entry.textContent,
      sttMs: entry.sttMs ?? null,
      ttsMs: entry.ttsMs ?? null,
      audioMs: entry.audioMs ?? null,
      errorMessage: entry.errorMessage ?? null
    };
  }

  list(limit = 100, statusFilter?: ActivityStatus): ActivityLogEntry[] {
    const bounded = Math.max(1, Math.min(limit, 500));
    const rows = statusFilter
      ? this.db
          .prepare(
            `SELECT * FROM activity_logs WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?`
          )
          .all<ActivityRow>(statusFilter, bounded)
      : this.db
          .prepare(`SELECT * FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT ?`)
          .all<ActivityRow>(bounded);

    return rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      direction: row.direction,
      status: row.status,
      sender: row.sender,
      textContent: row.text_content,
      sttMs: row.stt_ms,
      ttsMs: row.tts_ms,
      audioMs: row.audio_ms,
      errorMessage: row.error_message
    }));
  }

  clear(): void {
    this.db.exec('DELETE FROM activity_logs');
  }

  private prune(): void {
    this.db
      .prepare(
        `DELETE FROM activity_logs
         WHERE id NOT IN (
           SELECT id FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT ?
         )`
      )
      .run(MAX_LOG_ROWS);
  }
}
