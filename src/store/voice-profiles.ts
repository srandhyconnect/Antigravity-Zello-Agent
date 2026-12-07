import fs from 'node:fs';
import path from 'node:path';
import {
  computeCentroid,
  cosineSimilarity,
  normalizeVector
} from '../audio/voice-embedder.js';
import type {
  VoiceIdentificationResult,
  VoiceIdentityConfig,
  VoiceIdentityEngine,
  VoiceProfileRole,
  VoiceProfileSummary
} from '../shared/types.js';
import type { SqliteDb } from './db.js';

export const MAX_EMBEDDINGS_PER_PROFILE = 8;

const VALID_ROLES = new Set<VoiceProfileRole>(['owner', 'member', 'guest', 'unknown']);

interface VoiceProfileRow {
  id: number;
  name: string;
  role: string;
  embeddings_json: string;
  sample_count: number;
  sample_path: string | null;
  last_heard_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface VoiceProfileRecord {
  id: number;
  name: string;
  role: VoiceProfileRole;
  embeddings: number[][];
  sampleCount: number;
  samplePath: string | null;
  lastHeardAt: number | null;
  createdAt: number;
  updatedAt: number;
}

function normalizeRole(role: string | undefined): VoiceProfileRole {
  const clean = (role || '').trim().toLowerCase() as VoiceProfileRole;
  return VALID_ROLES.has(clean) ? clean : 'unknown';
}

function parseEmbeddings(raw: string): number[][] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: number[][] = [];
    for (const item of parsed) {
      if (Array.isArray(item) && item.length > 0 && item.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        out.push(item as number[]);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export class VoiceProfileStore {
  private readonly samplesDir: string;

  constructor(
    private readonly db: SqliteDb,
    dataDir: string
  ) {
    this.samplesDir = path.resolve(dataDir, 'voice-samples');
  }

  private isInsideSamplesDir(filePath: string): boolean {
    const resolved = path.resolve(filePath);
    return resolved === this.samplesDir || resolved.startsWith(this.samplesDir + path.sep);
  }

  private hasValidSampleFile(samplePath: string | null): boolean {
    if (!samplePath || !this.isInsideSamplesDir(samplePath)) return false;
    try {
      const stat = fs.statSync(samplePath);
      return stat.isFile() && stat.size > 44;
    } catch {
      return false;
    }
  }

  private writeSampleWav(profileId: number, wavBuffer: Buffer): string {
    fs.mkdirSync(this.samplesDir, { recursive: true });
    const fileName = `profile-${profileId}-${Date.now()}.wav`;
    const fullPath = path.join(this.samplesDir, fileName);
    fs.writeFileSync(fullPath, wavBuffer);
    return fullPath;
  }

  private safeDeleteSampleFile(samplePath: string | null): void {
    if (!samplePath || !this.isInsideSamplesDir(samplePath)) return;
    try {
      if (fs.existsSync(samplePath)) {
        fs.unlinkSync(samplePath);
      }
    } catch {
      // Ignore cleanup failures
    }
  }

  private mapRow(row: VoiceProfileRow): VoiceProfileRecord {
    return {
      id: row.id,
      name: row.name,
      role: normalizeRole(row.role),
      embeddings: parseEmbeddings(row.embeddings_json),
      sampleCount: row.sample_count,
      samplePath: row.sample_path,
      lastHeardAt: row.last_heard_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private toSummary(record: VoiceProfileRecord): VoiceProfileSummary {
    return {
      id: record.id,
      name: record.name,
      role: record.role,
      sampleCount: record.sampleCount,
      hasSampleAudio: this.hasValidSampleFile(record.samplePath),
      lastHeardAt: record.lastHeardAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    };
  }

  private listRecords(): VoiceProfileRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, role, embeddings_json, sample_count, sample_path,
                last_heard_at, created_at, updated_at
         FROM voice_profiles
         ORDER BY
           CASE role
             WHEN 'owner' THEN 0
             WHEN 'member' THEN 1
             WHEN 'guest' THEN 2
             ELSE 3
           END ASC,
           COALESCE(last_heard_at, updated_at) DESC,
           id DESC`
      )
      .all<VoiceProfileRow>();
    return rows.map((r) => this.mapRow(r));
  }

  list(): VoiceProfileSummary[] {
    return this.listRecords().map((r) => this.toSummary(r));
  }

  getById(id: number): VoiceProfileRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, name, role, embeddings_json, sample_count, sample_path,
                last_heard_at, created_at, updated_at
         FROM voice_profiles WHERE id = ?`
      )
      .get<VoiceProfileRow>(id);
    return row ? this.mapRow(row) : null;
  }

  getSummaryById(id: number): VoiceProfileSummary | null {
    const rec = this.getById(id);
    return rec ? this.toSummary(rec) : null;
  }

  getSamplePath(id: number): string | null {
    const rec = this.getById(id);
    if (!rec || !this.hasValidSampleFile(rec.samplePath)) return null;
    return rec.samplePath;
  }

  enrollNew(input: {
    name: string;
    role: VoiceProfileRole;
    embedding: number[];
    sampleWav?: Buffer;
    lastHeardAt?: number | null;
  }): VoiceProfileSummary {
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Speaker profile name is required.');
    const role = normalizeRole(input.role);
    const normalized = normalizeVector(input.embedding);
    if (normalized.length === 0) {
      throw new Error('Voiceprint embedding cannot be empty.');
    }

    const now = Date.now();
    const lastHeardAt = input.lastHeardAt === undefined ? null : input.lastHeardAt;
    const res = this.db
      .prepare(
        `INSERT INTO voice_profiles
           (name, role, embeddings_json, sample_count, sample_path, last_heard_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(cleanName, role, JSON.stringify([normalized]), 1, lastHeardAt, now, now);

    const id = Number(res.lastInsertRowid);
    if (input.sampleWav && input.sampleWav.length > 44) {
      const savedPath = this.writeSampleWav(id, input.sampleWav);
      this.db
        .prepare('UPDATE voice_profiles SET sample_path = ?, updated_at = ? WHERE id = ?')
        .run(savedPath, now, id);
    }

    const created = this.getSummaryById(id);
    if (!created) throw new Error('Failed to load newly created voice profile.');
    return created;
  }

  addSample(
    id: number,
    input: {
      embedding: number[];
      sampleWav?: Buffer;
      markHeardNow?: boolean;
      replaceSample?: boolean;
    }
  ): VoiceProfileSummary {
    const existing = this.getById(id);
    if (!existing) throw new Error('Voice profile not found.');

    const normalized = normalizeVector(input.embedding);
    if (normalized.length === 0) {
      throw new Error('Voiceprint embedding cannot be empty.');
    }

    const compatible = existing.embeddings.filter((v) => v.length === normalized.length);
    const nextEmbeddings = [...compatible, normalized].slice(-MAX_EMBEDDINGS_PER_PROFILE);
    const nextSampleCount = existing.sampleCount + 1;
    const now = Date.now();
    const nextLastHeardAt = input.markHeardNow ? now : existing.lastHeardAt;

    let nextSamplePath = existing.samplePath;
    if (input.sampleWav && input.sampleWav.length > 44) {
      const shouldWrite = input.replaceSample || !this.hasValidSampleFile(existing.samplePath);
      if (shouldWrite) {
        const prevPath = existing.samplePath;
        nextSamplePath = this.writeSampleWav(id, input.sampleWav);
        if (prevPath && prevPath !== nextSamplePath) {
          this.safeDeleteSampleFile(prevPath);
        }
      }
    }

    this.db
      .prepare(
        `UPDATE voice_profiles
         SET embeddings_json = ?, sample_count = ?, sample_path = ?, last_heard_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        JSON.stringify(nextEmbeddings),
        nextSampleCount,
        nextSamplePath,
        nextLastHeardAt,
        now,
        id
      );

    return this.getSummaryById(id)!;
  }

  update(
    id: number,
    patch: { name?: string; role?: VoiceProfileRole }
  ): VoiceProfileSummary {
    const existing = this.getById(id);
    if (!existing) throw new Error('Voice profile not found.');

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) throw new Error('Speaker profile name cannot be empty.');
    const nextRole = patch.role !== undefined ? normalizeRole(patch.role) : existing.role;
    const now = Date.now();

    this.db
      .prepare('UPDATE voice_profiles SET name = ?, role = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextRole, now, id);

    return this.getSummaryById(id)!;
  }

  replaceEmbeddings(id: number, embeddings: number[][]): void {
    const normalized = embeddings
      .map((v) => normalizeVector(v))
      .filter((v) => v.length > 0)
      .slice(-MAX_EMBEDDINGS_PER_PROFILE);
    if (normalized.length === 0) return;
    this.db
      .prepare('UPDATE voice_profiles SET embeddings_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(normalized), Date.now(), id);
  }

  delete(id: number): boolean {
    const existing = this.getById(id);
    if (!existing) return false;
    this.db.prepare('DELETE FROM voice_profiles WHERE id = ?').run(id);
    this.safeDeleteSampleFile(existing.samplePath);
    return true;
  }

  merge(sourceId: number, targetId: number): VoiceProfileSummary {
    if (sourceId === targetId) {
      throw new Error('Cannot merge a voice profile into itself.');
    }
    const source = this.getById(sourceId);
    const target = this.getById(targetId);
    if (!source) throw new Error('Source voice profile not found.');
    if (!target) throw new Error('Target voice profile not found.');

    const targetDim = target.embeddings[0]?.length ?? source.embeddings[0]?.length ?? 0;
    const compatibleSource = source.embeddings.filter((v) => v.length === targetDim);
    const compatibleTarget = target.embeddings.filter((v) => v.length === targetDim);
    const mergedEmbeddings = [...compatibleTarget, ...compatibleSource].slice(
      -MAX_EMBEDDINGS_PER_PROFILE
    );

    const nextSampleCount = target.sampleCount + source.sampleCount;
    const nextLastHeardAt =
      target.lastHeardAt === null
        ? source.lastHeardAt
        : source.lastHeardAt === null
          ? target.lastHeardAt
          : Math.max(target.lastHeardAt, source.lastHeardAt);

    const targetHasSample = this.hasValidSampleFile(target.samplePath);
    const sourceHasSample = this.hasValidSampleFile(source.samplePath);
    const adoptedSourceSample = !targetHasSample && sourceHasSample;
    const nextSamplePath = adoptedSourceSample ? source.samplePath : target.samplePath;
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE voice_profiles
         SET embeddings_json = ?, sample_count = ?, sample_path = ?, last_heard_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        JSON.stringify(mergedEmbeddings),
        nextSampleCount,
        nextSamplePath,
        nextLastHeardAt,
        now,
        targetId
      );

    this.db.prepare('DELETE FROM voice_profiles WHERE id = ?').run(sourceId);
    if (!adoptedSourceSample) {
      this.safeDeleteSampleFile(source.samplePath);
    }

    return this.getSummaryById(targetId)!;
  }

  /**
   * Re-embeds any stored profiles whose embedding dimension does not match
   * the currently active engine, using their persisted WAV sample clips.
   */
  async reembedMismatchedProfiles(
    targetDim: number,
    extractFromWavBuffer: (wavBuf: Buffer) => Promise<number[]>
  ): Promise<number> {
    const records = this.listRecords();
    let updated = 0;
    for (const rec of records) {
      const hasMatchingDim = rec.embeddings.some((v) => v.length === targetDim);
      if (hasMatchingDim) continue;
      if (!this.hasValidSampleFile(rec.samplePath) || !rec.samplePath) continue;
      try {
        const wavBuf = fs.readFileSync(rec.samplePath);
        const vec = await extractFromWavBuffer(wavBuf);
        if (vec.length === targetDim) {
          this.replaceEmbeddings(rec.id, [vec]);
          updated++;
        }
      } catch {
        // Skip unreadable or short sample clips
      }
    }
    return updated;
  }

  private scoreProfiles(
    embedding: number[],
    records: VoiceProfileRecord[]
  ): {
    bestOverall: { profile: VoiceProfileRecord; score: number } | null;
    bestUnknown: { profile: VoiceProfileRecord; score: number } | null;
  } {
    const probe = normalizeVector(embedding);
    let bestOverall: { profile: VoiceProfileRecord; score: number } | null = null;
    let bestUnknown: { profile: VoiceProfileRecord; score: number } | null = null;

    for (const profile of records) {
      const compatible = profile.embeddings.filter((v) => v.length === probe.length);
      if (compatible.length === 0) continue;
      const centroid = computeCentroid(compatible);
      const score = cosineSimilarity(probe, centroid);

      if (!bestOverall || score > bestOverall.score) {
        bestOverall = { profile, score };
      }
      if (profile.role === 'unknown' && (!bestUnknown || score > bestUnknown.score)) {
        bestUnknown = { profile, score };
      }
    }

    return { bestOverall, bestUnknown };
  }

  private nextUnknownSpeakerName(records: VoiceProfileRecord[]): string {
    let maxNum = 0;
    for (const rec of records) {
      const match = rec.name.match(/^Unknown Speaker #(\d+)$/i);
      if (match) {
        const num = Number(match[1]);
        if (Number.isInteger(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }
    return `Unknown Speaker #${maxNum + 1}`;
  }

  private pruneUnknownProfiles(maxUnknownProfiles: number, keepId: number): number {
    const cap = Math.max(1, Math.floor(maxUnknownProfiles));
    const unknownRows = this.db
      .prepare(
        `SELECT id, sample_path
         FROM voice_profiles
         WHERE role = 'unknown'
         ORDER BY COALESCE(last_heard_at, created_at) ASC, id ASC`
      )
      .all<{ id: number; sample_path: string | null }>();

    const excess = unknownRows.length - cap;
    if (excess <= 0) return 0;

    let pruned = 0;
    for (const row of unknownRows) {
      if (pruned >= excess) break;
      if (row.id === keepId) continue;
      this.db.prepare('DELETE FROM voice_profiles WHERE id = ?').run(row.id);
      this.safeDeleteSampleFile(row.sample_path);
      pruned++;
    }
    return pruned;
  }

  identifyOnly(
    embedding: number[],
    config: VoiceIdentityConfig,
    engine: VoiceIdentityEngine
  ): VoiceIdentificationResult {
    const records = this.listRecords();
    const { bestOverall } = this.scoreProfiles(embedding, records);
    if (bestOverall && bestOverall.score >= config.matchThreshold) {
      return {
        matched: true,
        profileId: bestOverall.profile.id,
        name: bestOverall.profile.name,
        role: bestOverall.profile.role,
        score: Number(bestOverall.score.toFixed(4)),
        isNewUnknown: false,
        engine
      };
    }

    return {
      matched: false,
      profileId: null,
      name: 'Unknown',
      role: 'unknown',
      score: bestOverall ? Number(Math.max(0, bestOverall.score).toFixed(4)) : 0,
      isNewUnknown: false,
      engine
    };
  }

  matchAndOptionalCapture(
    embedding: number[],
    sampleWav: Buffer | undefined,
    config: VoiceIdentityConfig,
    engine: VoiceIdentityEngine
  ): VoiceIdentificationResult {
    const records = this.listRecords();
    const { bestOverall, bestUnknown } = this.scoreProfiles(embedding, records);
    const now = Date.now();

    if (bestOverall && bestOverall.score >= config.matchThreshold) {
      const matched = bestOverall.profile;
      const shouldRefine =
        bestOverall.score >= Math.max(config.matchThreshold, 0.78) &&
        matched.embeddings.filter((v) => v.length === embedding.length).length <
          MAX_EMBEDDINGS_PER_PROFILE;

      if (shouldRefine) {
        this.addSample(matched.id, {
          embedding,
          sampleWav,
          markHeardNow: true,
          replaceSample: false
        });
      } else {
        this.db
          .prepare('UPDATE voice_profiles SET last_heard_at = ?, updated_at = ? WHERE id = ?')
          .run(now, now, matched.id);
      }

      return {
        matched: true,
        profileId: matched.id,
        name: matched.name,
        role: matched.role,
        score: Number(bestOverall.score.toFixed(4)),
        isNewUnknown: false,
        engine
      };
    }

    if (config.autoCaptureUnknown) {
      if (bestUnknown && bestUnknown.score >= config.clusterThreshold) {
        this.addSample(bestUnknown.profile.id, {
          embedding,
          sampleWav,
          markHeardNow: true,
          replaceSample: false
        });
        return {
          matched: true,
          profileId: bestUnknown.profile.id,
          name: bestUnknown.profile.name,
          role: 'unknown',
          score: Number(bestUnknown.score.toFixed(4)),
          isNewUnknown: false,
          engine
        };
      }

      const unknownName = this.nextUnknownSpeakerName(records);
      const created = this.enrollNew({
        name: unknownName,
        role: 'unknown',
        embedding,
        sampleWav,
        lastHeardAt: now
      });
      this.pruneUnknownProfiles(config.maxUnknownProfiles, created.id);

      return {
        matched: false,
        profileId: created.id,
        name: created.name,
        role: 'unknown',
        score: bestOverall ? Number(Math.max(0, bestOverall.score).toFixed(4)) : 0,
        isNewUnknown: true,
        engine
      };
    }

    return {
      matched: false,
      profileId: null,
      name: 'Unknown',
      role: 'unknown',
      score: bestOverall ? Number(Math.max(0, bestOverall.score).toFixed(4)) : 0,
      isNewUnknown: false,
      engine
    };
  }
}
