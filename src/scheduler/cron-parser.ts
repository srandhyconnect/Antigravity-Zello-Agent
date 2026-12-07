import type {
  ScheduleActionType,
  ScheduleDeliveryChannels,
  ScheduleKind,
  ScheduleMode,
  SmartScheduleParseResult
} from '../shared/types.js';

export interface ParsedCron {
  expression: string;
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

const CRON_ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@weekdays': '0 9 * * 1-5',
  '@weekends': '0 10 * * 0,6'
};

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12
};

const DOW_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6
};

const ID_EN_DAY_TO_DOW: Record<string, number> = {
  minggu: 0,
  ahad: 0,
  sunday: 0,
  sun: 0,
  senin: 1,
  monday: 1,
  mon: 1,
  selasa: 2,
  tuesday: 2,
  tue: 2,
  rabu: 3,
  wednesday: 3,
  wed: 3,
  kamis: 4,
  thursday: 4,
  thu: 4,
  jumat: 5,
  "jum'at": 5,
  friday: 5,
  fri: 5,
  sabtu: 6,
  saturday: 6,
  sat: 6
};

const DOW_LABELS_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

export function getDefaultTimezone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved) return resolved;
  } catch {
    // Fallback below
  }
  return 'Asia/Makassar';
}

export function normalizeTimezone(raw?: string | null): string {
  const candidate = (raw || '').trim();
  if (!candidate) return getDefaultTimezone();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(0);
    return candidate;
  } catch {
    throw new Error(`Invalid IANA timezone "${candidate}". Use e.g. Asia/Makassar, Asia/Jakarta, or UTC.`);
  }
}

export function normalizeQuietTime(raw?: string | null): string | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(clean);
  if (!m) {
    throw new Error(`Invalid quiet time "${clean}". Use HH:MM (24-hour format, e.g. 22:00).`);
  }
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) {
    throw new Error(`Invalid quiet time "${clean}". Hours must be 00-23 and minutes 00-59.`);
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function parseCronTokenValue(
  raw: string,
  min: number,
  max: number,
  nameMap?: Record<string, number>,
  allowSevenAsZero = false
): number {
  const lower = raw.trim().toLowerCase();
  if (nameMap && lower in nameMap) {
    return nameMap[lower];
  }
  if (!/^\d+$/.test(lower)) {
    throw new Error(`Invalid cron field token "${raw}".`);
  }
  let n = Number(lower);
  if (allowSevenAsZero && n === 7) n = 0;
  if (n < min || n > max) {
    throw new Error(`Cron value "${raw}" out of range (${min}-${max}).`);
  }
  return n;
}

function parseCronField(
  field: string,
  min: number,
  max: number,
  nameMap?: Record<string, number>,
  allowSevenAsZero = false
): Set<number> {
  const out = new Set<number>();
  const parts = field.split(',');
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) throw new Error(`Empty segment in cron field "${field}".`);

    const stepSplit = part.split('/');
    if (stepSplit.length > 2) {
      throw new Error(`Invalid step syntax "${part}" in cron field "${field}".`);
    }
    const base = stepSplit[0];
    const step = stepSplit.length === 2 ? Number(stepSplit[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step "${stepSplit[1]}" in "${part}".`);
    }

    if (base === '*') {
      for (let v = min; v <= max; v += step) out.add(v);
      continue;
    }

    const rangeSplit = base.split('-');
    if (rangeSplit.length === 1) {
      const val = parseCronTokenValue(base, min, max, nameMap, allowSevenAsZero);
      if (stepSplit.length === 2) {
        for (let v = val; v <= max; v += step) out.add(v);
      } else {
        out.add(val);
      }
      continue;
    }

    if (rangeSplit.length === 2) {
      const start = parseCronTokenValue(rangeSplit[0], min, max, nameMap, allowSevenAsZero);
      let end = parseCronTokenValue(rangeSplit[1], min, max, nameMap, allowSevenAsZero);
      // Support wrap-around ranges like FRI-MON (5-1) or 22-6
      if (end < start) {
        for (let v = start; v <= max; v += step) out.add(v);
        for (let v = min; v <= end; v += step) out.add(v);
      } else {
        for (let v = start; v <= end; v += step) out.add(v);
      }
      continue;
    }

    throw new Error(`Invalid range syntax "${part}" in cron field "${field}".`);
  }

  if (out.size === 0) {
    throw new Error(`Cron field "${field}" matched zero values.`);
  }
  return out;
}

export function normalizeCronExpression(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower in CRON_ALIASES) {
    return CRON_ALIASES[lower];
  }
  return trimmed.replace(/\s+/g, ' ');
}

export function parseCronExpression(rawExpr: string): ParsedCron {
  const expr = normalizeCronExpression(rawExpr);
  const fields = expr.split(' ');
  if (fields.length !== 5) {
    throw new Error(
      `Cron expression must have 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}: "${rawExpr}".`
    );
  }

  const [minF, hourF, domF, monF, dowF] = fields;
  return {
    expression: expr,
    minutes: parseCronField(minF, 0, 59),
    hours: parseCronField(hourF, 0, 23),
    daysOfMonth: parseCronField(domF, 1, 31),
    months: parseCronField(monF, 1, 12, MONTH_NAMES),
    daysOfWeek: parseCronField(dowF, 0, 6, DOW_NAMES, true),
    domWildcard: domF === '*' || domF.startsWith('*/'),
    dowWildcard: dowF === '*' || dowF.startsWith('*/')
  };
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dow: number;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(timezone: string): Intl.DateTimeFormat {
  let fmt = dtfCache.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23'
    });
    dtfCache.set(timezone, fmt);
  }
  return fmt;
}

const WEEKDAY_SHORT_TO_DOW: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

export function getZonedParts(epochMs: number, timezone: string): ZonedParts {
  const parts = getZonedFormatter(timezone).formatToParts(new Date(epochMs));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let dow = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') dow = WEEKDAY_SHORT_TO_DOW[p.value] ?? 0;
  }
  return { year, month, day, hour, minute, dow };
}

/**
 * Converts a wall-clock date/time in a target IANA timezone into UTC epoch milliseconds.
 */
export function zonedWallClockToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string
): number {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // Two Newton-style offset refinement steps converge cleanly even across DST transitions
  for (let i = 0; i < 3; i += 1) {
    const p = getZonedParts(guess, timezone);
    const actualAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function matchesCronDay(parsed: ParsedCron, day: number, dow: number): boolean {
  const domMatch = parsed.daysOfMonth.has(day);
  const dowMatch = parsed.daysOfWeek.has(dow);
  if (parsed.domWildcard && parsed.dowWildcard) return domMatch && dowMatch;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  // Standard Vixie cron: if both DOM and DOW are explicitly specified, match when EITHER hits
  return domMatch || dowMatch;
}

/**
 * Computes the next UTC epoch ms strictly after `afterMs` matching the 5-field cron expression
 * in the specified IANA timezone. Searches up to 4 years ahead cleanly.
 */
export function computeNextCronRun(
  rawExpr: string,
  timezone: string,
  afterMs = Date.now()
): number | null {
  const tz = normalizeTimezone(timezone);
  const parsed = parseCronExpression(rawExpr);

  // Start at the next whole minute strictly after afterMs
  let cursor = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const maxCursor = afterMs + 4 * 366 * 24 * 60 * 60_000;

  let iterations = 0;
  while (cursor <= maxCursor && iterations < 50_000) {
    iterations += 1;
    const p = getZonedParts(cursor, tz);

    if (!parsed.months.has(p.month)) {
      const nextMonth = p.month === 12 ? 1 : p.month + 1;
      const nextYear = p.month === 12 ? p.year + 1 : p.year;
      cursor = zonedWallClockToEpochMs(nextYear, nextMonth, 1, 0, 0, tz);
      continue;
    }

    if (!matchesCronDay(parsed, p.day, p.dow)) {
      const nextDayUtc = Date.UTC(p.year, p.month - 1, p.day + 1, 0, 0, 0, 0);
      const nextDayDate = new Date(nextDayUtc);
      cursor = zonedWallClockToEpochMs(
        nextDayDate.getUTCFullYear(),
        nextDayDate.getUTCMonth() + 1,
        nextDayDate.getUTCDate(),
        0,
        0,
        tz
      );
      continue;
    }

    if (!parsed.hours.has(p.hour)) {
      let nextHour: number | null = null;
      for (let h = p.hour + 1; h <= 23; h += 1) {
        if (parsed.hours.has(h)) {
          nextHour = h;
          break;
        }
      }
      if (nextHour !== null) {
        cursor = zonedWallClockToEpochMs(p.year, p.month, p.day, nextHour, 0, tz);
      } else {
        const nextDayDate = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
        cursor = zonedWallClockToEpochMs(
          nextDayDate.getUTCFullYear(),
          nextDayDate.getUTCMonth() + 1,
          nextDayDate.getUTCDate(),
          0,
          0,
          tz
        );
      }
      continue;
    }

    if (!parsed.minutes.has(p.minute)) {
      let nextMin: number | null = null;
      for (let m = p.minute + 1; m <= 59; m += 1) {
        if (parsed.minutes.has(m)) {
          nextMin = m;
          break;
        }
      }
      if (nextMin !== null) {
        cursor = zonedWallClockToEpochMs(p.year, p.month, p.day, p.hour, nextMin, tz);
      } else {
        cursor += (60 - p.minute) * 60_000;
      }
      continue;
    }

    return cursor;
  }

  return null;
}

export function computeNextRunAt(
  spec: {
    scheduleType: ScheduleMode;
    cronExpr?: string | null;
    intervalSec?: number | null;
    runAt?: number | null;
    timezone: string;
    enabled: boolean;
    maxRuns?: number | null;
    runCount?: number;
  },
  afterMs = Date.now()
): number | null {
  if (!spec.enabled) return null;
  if (spec.maxRuns !== null && spec.maxRuns !== undefined && (spec.runCount ?? 0) >= spec.maxRuns) {
    return null;
  }

  if (spec.scheduleType === 'once') {
    if (!spec.runAt || !Number.isFinite(spec.runAt)) return null;
    if ((spec.runCount ?? 0) > 0 && spec.runAt <= afterMs) return null;
    return spec.runAt;
  }

  if (spec.scheduleType === 'interval') {
    const sec = Number(spec.intervalSec || 0);
    if (!Number.isFinite(sec) || sec < 10) return null;
    return afterMs + sec * 1000;
  }

  if (spec.scheduleType === 'cron') {
    if (!spec.cronExpr?.trim()) return null;
    return computeNextCronRun(spec.cronExpr, spec.timezone, afterMs);
  }

  return null;
}

export function previewUpcomingRuns(
  spec: {
    scheduleType: ScheduleMode;
    cronExpr?: string | null;
    intervalSec?: number | null;
    runAt?: number | null;
    timezone: string;
    enabled?: boolean;
  },
  count = 3,
  afterMs = Date.now()
): number[] {
  const runs: number[] = [];
  if (spec.scheduleType === 'once') {
    if (spec.runAt && Number.isFinite(spec.runAt)) runs.push(spec.runAt);
    return runs;
  }
  let cursor = afterMs;
  for (let i = 0; i < count; i += 1) {
    const next = computeNextRunAt({ ...spec, enabled: true, runCount: 0 }, cursor);
    if (!next) break;
    runs.push(next);
    cursor = next + 1000;
  }
  return runs;
}

export function isWithinQuietHours(
  nowMs: number,
  timezone: string,
  quietStart?: string | null,
  quietEnd?: string | null
): boolean {
  if (!quietStart || !quietEnd) return false;
  const startNorm = normalizeQuietTime(quietStart);
  const endNorm = normalizeQuietTime(quietEnd);
  if (!startNorm || !endNorm || startNorm === endNorm) return false;

  const [sh, sm] = startNorm.split(':').map(Number);
  const [eh, em] = endNorm.split(':').map(Number);
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;

  const p = getZonedParts(nowMs, normalizeTimezone(timezone));
  const curMin = p.hour * 60 + p.minute;

  if (startMin < endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  // Overnight quiet window (e.g. 22:00 to 06:00)
  return curMin >= startMin || curMin < endMin;
}

export function describeScheduleHuman(spec: {
  scheduleType: ScheduleMode;
  cronExpr?: string | null;
  intervalSec?: number | null;
  runAt?: number | null;
  timezone: string;
}): string {
  const tz = normalizeTimezone(spec.timezone);

  if (spec.scheduleType === 'once') {
    if (!spec.runAt) return 'One-shot reminder (unscheduled)';
    const formatted = new Intl.DateTimeFormat('id-ID', {
      timeZone: tz,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(new Date(spec.runAt));
    return `Sekali pada ${formatted} (${tz})`;
  }

  if (spec.scheduleType === 'interval') {
    const sec = Math.max(10, Math.round(spec.intervalSec ?? 60));
    if (sec % 3600 === 0) return `Setiap ${sec / 3600} jam`;
    if (sec % 60 === 0) return `Setiap ${sec / 60} menit`;
    return `Setiap ${sec} detik`;
  }

  const expr = normalizeCronExpression(spec.cronExpr || '');
  const parts = expr.split(' ');
  if (parts.length !== 5) return expr || 'Cron schedule';
  const [m, h, dom, mon, dow] = parts;

  if (m.startsWith('*/') && h === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `Setiap ${m.slice(2)} menit`;
  }
  if (m === '0' && h.startsWith('*/') && dom === '*' && mon === '*' && dow === '*') {
    return `Setiap ${h.slice(2)} jam`;
  }
  if (/^\d+$/.test(m) && /^\d+$/.test(h)) {
    const hhmm = `${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
    if (dom === '*' && mon === '*' && dow === '*') {
      return `Setiap hari pukul ${hhmm} (${tz})`;
    }
    if (dom === '*' && mon === '*' && dow === '1-5') {
      return `Hari kerja (Sen-Jum) pukul ${hhmm} (${tz})`;
    }
    if (dom === '*' && mon === '*' && (dow === '0,6' || dow === '6,0')) {
      return `Akhir pekan pukul ${hhmm} (${tz})`;
    }
    if (dom === '*' && mon === '*' && /^\d$/.test(dow)) {
      const label = DOW_LABELS_ID[Number(dow) % 7] ?? dow;
      return `Setiap ${label} pukul ${hhmm} (${tz})`;
    }
    if (/^\d+$/.test(dom) && mon === '*' && dow === '*') {
      return `Setiap tanggal ${dom} pukul ${hhmm} (${tz})`;
    }
  }
  return `Cron "${expr}" (${tz})`;
}

const SUBAGENT_TASK_HINT_RE =
  /\b(cek|periksa|scan|backup|deploy|restart|pantau|monitor|ringkas|rangkum|cari|cekkan|kirim laporan|audit|check|inspect|summarize|search|run|test|docker|dokploy|server|disk|cpu|ram|container|git|ssh|website|api|log|subagent)\b/i;

function inferActionType(taskText: string): ScheduleActionType {
  return SUBAGENT_TASK_HINT_RE.test(taskText) ? 'subagent_task' : 'announce';
}

function inferChannels(rawText: string): ScheduleDeliveryChannels {
  const lower = rawText.toLowerCase();
  const explicitZello = /\b(zello|radio|suara|voice)\b/.test(lower);
  const explicitWa = /\b(whatsapp|wa)\b/.test(lower);
  const explicitTg = /\b(telegram|tg)\b/.test(lower);
  const silent = /\b(silent|diam|tanpa suara|teks saja|text only)\b/.test(lower);

  if (explicitZello || explicitWa || explicitTg) {
    return {
      zello: silent ? false : explicitZello,
      whatsapp: explicitWa,
      telegram: explicitTg
    };
  }
  if (silent) {
    return { zello: false, whatsapp: true, telegram: true };
  }
  return { zello: true, whatsapp: true, telegram: true };
}

function parseClockTime(
  hourStr: string,
  minStr?: string,
  meridiem?: string
): { hour: number; minute: number } | null {
  let hour = Number(hourStr);
  const minute = minStr ? Number(minStr) : 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return null;
  }
  const m = (meridiem || '').trim().toLowerCase();
  if (m === 'pm' || m === 'sore' || m === 'malam') {
    if (hour >= 1 && hour <= 11) hour += 12;
  } else if (m === 'siang') {
    if (hour >= 1 && hour <= 5) hour += 12;
  } else if (m === 'am' || m === 'pagi') {
    if (hour === 12) hour = 0;
  }
  if (hour < 0 || hour > 23) return null;
  return { hour, minute };
}

function cleanTaskBody(raw: string): string {
  return raw
    .replace(/^[\s,.:;-]+/, '')
    .replace(/^(?:untuk|buat|agar|supaya|to|that)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveTitle(payloadText: string, fallback: string): string {
  const clean = payloadText.replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  const shortened = clean.length > 56 ? `${clean.slice(0, 53).trimEnd()}...` : clean;
  return shortened.charAt(0).toUpperCase() + shortened.slice(1);
}

/**
 * Smart natural-language parser (Indonesian + English) that converts casual operator input
 * like "ingatkan 15 menit lagi matikan VPN", "besok jam 08:30 briefing", or
 * "setiap hari kerja jam 08:00 cek server Dokploy" into structured reminder/cron definitions.
 */
export function parseSmartScheduleInput(
  rawInput: string,
  timezone?: string,
  nowMs = Date.now()
): SmartScheduleParseResult {
  const tz = normalizeTimezone(timezone);
  const input = (rawInput || '').trim();
  const channels = inferChannels(input);

  const buildResult = (params: {
    matched: boolean;
    confidence: 'high' | 'medium' | 'low';
    kind: ScheduleKind;
    scheduleType: ScheduleMode;
    cronExpr?: string | null;
    intervalSec?: number | null;
    runAt?: number | null;
    payloadText: string;
    reason?: string;
  }): SmartScheduleParseResult => {
    const payloadText = cleanTaskBody(params.payloadText) || input;
    const actionType = inferActionType(payloadText);
    const humanSchedule = describeScheduleHuman({
      scheduleType: params.scheduleType,
      cronExpr: params.cronExpr ?? null,
      intervalSec: params.intervalSec ?? null,
      runAt: params.runAt ?? null,
      timezone: tz
    });
    const upcomingRuns = previewUpcomingRuns(
      {
        scheduleType: params.scheduleType,
        cronExpr: params.cronExpr ?? null,
        intervalSec: params.intervalSec ?? null,
        runAt: params.runAt ?? null,
        timezone: tz
      },
      3,
      nowMs
    );
    return {
      matched: params.matched,
      confidence: params.confidence,
      name: deriveTitle(payloadText, params.kind === 'cron' ? 'Scheduled Job' : 'Reminder'),
      kind: params.kind,
      scheduleType: params.scheduleType,
      cronExpr: params.cronExpr ?? null,
      intervalSec: params.intervalSec ?? null,
      runAt: params.runAt ?? null,
      timezone: tz,
      actionType,
      payloadText,
      channels,
      humanSchedule,
      upcomingRuns,
      reason: params.reason
    };
  };

  if (!input) {
    return buildResult({
      matched: false,
      confidence: 'low',
      kind: 'reminder',
      scheduleType: 'once',
      runAt: nowMs + 10 * 60_000,
      payloadText: '',
      reason: 'Enter a reminder or schedule phrase.'
    });
  }

  // Strip polite leading prefixes like "tolong ingatkan saya", "remind me", "jadwalkan"
  const stripped = input
    .replace(
      /^(?:tolong\s+)?(?:ingatkan(?:\s+saya|\s+aku)?|remind(?:\s+me)?|jadwalkan|buat(?:kan)?\s+(?:reminder|cronjob|cron|jadwal)|schedule)\s+/i,
      ''
    )
    .trim();

  // 1. Explicit leading 5-field cron expression: "*/15 * * * * cek docker"
  const rawCronMatch = /^((?:[@a-z]+|(?:[\d*/,-]+\s+){4}[\d*/a-z,-]+))\s+(.+)$/i.exec(stripped);
  if (rawCronMatch) {
    try {
      const normalized = normalizeCronExpression(rawCronMatch[1]);
      parseCronExpression(normalized);
      return buildResult({
        matched: true,
        confidence: 'high',
        kind: 'cron',
        scheduleType: 'cron',
        cronExpr: normalized,
        payloadText: rawCronMatch[2]
      });
    } catch {
      // Not a valid cron prefix; continue NL matching
    }
  }

  // 2. Recurring interval: "tiap/setiap/every 15 menit/jam/detik ..."
  const intervalRe =
    /(?:^|\s)(?:setiap|tiap|every)\s+(\d+)\s*(detik|dtk|sec(?:ond)?s?|menit|mnt|min(?:ute)?s?|jam|hours?|hrs?|h|m|s)\b/i;
  const intervalMatch = intervalRe.exec(stripped);
  if (intervalMatch) {
    const n = Math.max(1, Number(intervalMatch[1]));
    const unit = intervalMatch[2].toLowerCase();
    const rest = stripped.replace(intervalMatch[0], ' ').trim();
    if (unit.startsWith('d') || unit === 's' || unit.startsWith('sec')) {
      const sec = Math.max(10, n);
      return buildResult({
        matched: true,
        confidence: 'high',
        kind: 'cron',
        scheduleType: 'interval',
        intervalSec: sec,
        payloadText: rest || input
      });
    }
    if (unit.startsWith('m')) {
      if (n <= 59 && 60 % n === 0) {
        return buildResult({
          matched: true,
          confidence: 'high',
          kind: 'cron',
          scheduleType: 'cron',
          cronExpr: `*/${n} * * * *`,
          payloadText: rest || input
        });
      }
      return buildResult({
        matched: true,
        confidence: 'high',
        kind: 'cron',
        scheduleType: 'interval',
        intervalSec: n * 60,
        payloadText: rest || input
      });
    }
    if (n <= 23 && 24 % n === 0) {
      return buildResult({
        matched: true,
        confidence: 'high',
        kind: 'cron',
        scheduleType: 'cron',
        cronExpr: `0 */${n} * * *`,
        payloadText: rest || input
      });
    }
    return buildResult({
      matched: true,
      confidence: 'high',
      kind: 'cron',
      scheduleType: 'interval',
      intervalSec: n * 3600,
      payloadText: rest || input
    });
  }

  // 3. Relative one-shot reminder: "10 menit lagi ...", "dalam 2 jam ...", "in 15 minutes ..."
  const relRe =
    /(?:^|\s)(?:(?:dalam|in)\s+)?(\d+)\s*(detik|dtk|sec(?:ond)?s?|menit|mnt|min(?:ute)?s?|jam|hours?|hrs?|hari|days?|h|m|s)(?:\s+(?:lagi|ke\s+depan|from\s+now))?\b/i;
  const hasRelativeCue = /\b(lagi|dalam|in|from\s+now|ke\s+depan)\b/i.test(stripped) || /^\d+\s*[hms]\b/i.test(stripped);
  const relMatch = hasRelativeCue ? relRe.exec(stripped) : null;
  if (relMatch) {
    const n = Math.max(1, Number(relMatch[1]));
    const unit = relMatch[2].toLowerCase();
    let deltaMs = n * 60_000;
    if (unit.startsWith('d') && !unit.startsWith('day')) deltaMs = n * 1000;
    else if (unit === 's' || unit.startsWith('sec')) deltaMs = n * 1000;
    else if (unit.startsWith('j') || unit === 'h' || unit.startsWith('ho') || unit.startsWith('hr'))
      deltaMs = n * 3600_000;
    else if (unit.startsWith('ha') || unit.startsWith('day')) deltaMs = n * 86_400_000;

    const rest = stripped.replace(relMatch[0], ' ').trim();
    return buildResult({
      matched: true,
      confidence: 'high',
      kind: 'reminder',
      scheduleType: 'once',
      runAt: nowMs + Math.max(5000, deltaMs),
      payloadText: rest || input
    });
  }

  // Helper regex for optional time-of-day in Indonesian/English
  const timeExtractRe =
    /(?:(?:jam|pukul|at)\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|pagi|siang|sore|malam)?\b/i;

  // 4. Recurring daily / weekday / weekend / specific weekday / monthly day
  const recurRe =
    /(?:^|\s)(?:setiap|tiap|every)\s+(hari\s+kerja|weekdays?|akhir\s+pekan|weekends?|hari|day|pagi|siang|sore|malam|minggu|ahad|senin|selasa|rabu|kamis|jum'?at|sabtu|sunday|monday|tuesday|wednesday|thursday|friday|saturday|tanggal\s+\d{1,2})\b/i;
  const recurMatch = recurRe.exec(stripped);
  if (recurMatch) {
    const freqRaw = recurMatch[1].toLowerCase().replace(/\s+/g, ' ');
    let remainder = stripped.replace(recurMatch[0], ' ').trim();

    let hour = 8;
    let minute = 0;
    if (freqRaw === 'pagi') hour = 7;
    else if (freqRaw === 'siang') hour = 12;
    else if (freqRaw === 'sore') hour = 16;
    else if (freqRaw === 'malam') hour = 20;

    const explicitClockRe =
      /(?:^|\s)(?:jam|pukul|at)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|pagi|siang|sore|malam)?\b/i;
    const clockMatch = explicitClockRe.exec(remainder);
    if (clockMatch) {
      const parsedClock = parseClockTime(
        clockMatch[1],
        clockMatch[2],
        clockMatch[3] || (['pagi', 'siang', 'sore', 'malam'].includes(freqRaw) ? freqRaw : undefined)
      );
      if (parsedClock) {
        hour = parsedClock.hour;
        minute = parsedClock.minute;
        remainder = remainder.replace(clockMatch[0], ' ').trim();
      }
    }

    let cronExpr = `${minute} ${hour} * * *`;
    if (freqRaw.startsWith('hari kerja') || freqRaw.startsWith('weekday')) {
      cronExpr = `${minute} ${hour} * * 1-5`;
    } else if (freqRaw.startsWith('akhir pekan') || freqRaw.startsWith('weekend')) {
      cronExpr = `${minute} ${hour} * * 0,6`;
    } else if (freqRaw.startsWith('tanggal ')) {
      const dom = Math.min(31, Math.max(1, Number(freqRaw.replace('tanggal ', ''))));
      cronExpr = `${minute} ${hour} ${dom} * *`;
    } else if (freqRaw in ID_EN_DAY_TO_DOW) {
      cronExpr = `${minute} ${hour} * * ${ID_EN_DAY_TO_DOW[freqRaw]}`;
    }

    return buildResult({
      matched: true,
      confidence: 'high',
      kind: 'cron',
      scheduleType: 'cron',
      cronExpr,
      payloadText: remainder || input
    });
  }

  // 5. Explicit ISO date + time: "2026-12-25 09:30 ..."
  const isoRe = /(?:^|\s)(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(\d{1,2}):(\d{2}))?\b/;
  const isoMatch = isoRe.exec(stripped);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = isoMatch[4] ? Number(isoMatch[4]) : 9;
    const minute = isoMatch[5] ? Number(isoMatch[5]) : 0;
    const runAt = zonedWallClockToEpochMs(year, month, day, hour, minute, tz);
    const rest = stripped.replace(isoMatch[0], ' ').trim();
    return buildResult({
      matched: true,
      confidence: 'high',
      kind: 'reminder',
      scheduleType: 'once',
      runAt,
      payloadText: rest || input
    });
  }

  // 6. One-shot day cue ("besok", "lusa", "hari ini", "nanti", "tomorrow", "today") + optional clock time
  const dayCueRe = /(?:^|\s)(besok|lusa|hari\s+ini|nanti(?:\s+malam|\s+sore|\s+siang)?|tomorrow|today|tonight)\b/i;
  const dayCueMatch = dayCueRe.exec(stripped);
  const standaloneClockRe =
    /(?:^|\s)(?:jam|pukul|at)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|pagi|siang|sore|malam)?\b/i;
  const standaloneClockMatch = standaloneClockRe.exec(stripped);

  if (dayCueMatch || standaloneClockMatch) {
    const nowParts = getZonedParts(nowMs, tz);
    let dayOffset = 0;
    let defaultHour = 9;
    let defaultMeridiem: string | undefined;
    let remainder = stripped;

    if (dayCueMatch) {
      const cue = dayCueMatch[1].toLowerCase().replace(/\s+/g, ' ');
      if (cue === 'besok' || cue === 'tomorrow') dayOffset = 1;
      else if (cue === 'lusa') dayOffset = 2;
      else if (cue === 'nanti malam' || cue === 'tonight') {
        defaultHour = 20;
        defaultMeridiem = 'malam';
      } else if (cue === 'nanti sore') {
        defaultHour = 16;
        defaultMeridiem = 'sore';
      } else if (cue === 'nanti siang') {
        defaultHour = 13;
        defaultMeridiem = 'siang';
      }
      remainder = remainder.replace(dayCueMatch[0], ' ').trim();
    }

    let hour = defaultHour;
    let minute = 0;
    const clk = standaloneClockRe.exec(remainder) || (dayCueMatch ? timeExtractRe.exec(remainder) : null);
    if (clk) {
      const parsedClock = parseClockTime(clk[1], clk[2], clk[3] || defaultMeridiem);
      if (parsedClock) {
        hour = parsedClock.hour;
        minute = parsedClock.minute;
        remainder = remainder.replace(clk[0], ' ').trim();
      }
    }

    const baseDate = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + dayOffset));
    let runAt = zonedWallClockToEpochMs(
      baseDate.getUTCFullYear(),
      baseDate.getUTCMonth() + 1,
      baseDate.getUTCDate(),
      hour,
      minute,
      tz
    );

    // If user only said "jam 08:00" without "besok" and 08:00 already passed today, schedule for tomorrow
    if (!dayCueMatch && runAt <= nowMs) {
      const tomorrowDate = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + 1));
      runAt = zonedWallClockToEpochMs(
        tomorrowDate.getUTCFullYear(),
        tomorrowDate.getUTCMonth() + 1,
        tomorrowDate.getUTCDate(),
        hour,
        minute,
        tz
      );
    }

    return buildResult({
      matched: true,
      confidence: 'high',
      kind: 'reminder',
      scheduleType: 'once',
      runAt,
      payloadText: remainder || input
    });
  }

  // Fallback: unparsed free-form text defaults to a 10-minute reminder with low confidence so UI lets user adjust
  return buildResult({
    matched: false,
    confidence: 'low',
    kind: 'reminder',
    scheduleType: 'once',
    runAt: nowMs + 10 * 60_000,
    payloadText: stripped || input,
    reason: 'Waktu tidak terdeteksi otomatis. Contoh: "15 menit lagi cek server", "besok jam 08:00 meeting", atau "setiap hari jam 07:30 cek Docker".'
  });
}
