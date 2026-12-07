import { chunkTextForTts, sanitizeTextForTts } from './sanitizer.js';

const ABBREVIATION_TAIL_RE =
  /(?:^|\s)(?:rp|no|dr|mr|mrs|ms|prof|jl|kec|kab|kel|rt|rw|dll|dsb|dst|dkk|tsb|yth|a\.n|u\.b|e\.g|i\.e|vs|st)\.$/i;

export interface StreamSentenceOptions {
  /** Minimum sanitized chars before flushing the very first sentence (keeps Time-to-First-Audio snappy). */
  minFirstChunkChars?: number;
  /** Minimum sanitized chars for subsequent chunks (keeps prosody smooth and avoids tiny fragments). */
  minNextChunkChars?: number;
  /** Upper character cap per emitted TTS chunk. */
  maxChunkChars?: number;
  /** Whether to strip emojis before synthesis. */
  stripEmoji?: boolean;
}

/**
 * Incrementally extracts speakable, complete sentences from streaming LLM deltas
 * so TTS synthesis and Zello radio transmission start immediately on sentence #1
 * while the agent is still generating the rest of its reply.
 */
export class StreamSentenceAccumulator {
  private buffer = '';
  private emittedCount = 0;
  private readonly minFirstChunkChars: number;
  private readonly minNextChunkChars: number;
  private readonly maxChunkChars: number;
  private readonly stripEmoji: boolean;

  constructor(options: StreamSentenceOptions = {}) {
    this.minFirstChunkChars = Math.max(10, options.minFirstChunkChars ?? 22);
    this.minNextChunkChars = Math.max(16, options.minNextChunkChars ?? 48);
    this.maxChunkChars = Math.max(80, options.maxChunkChars ?? 360);
    this.stripEmoji = options.stripEmoji ?? true;
  }

  private hasUnclosedCodeFence(text: string): boolean {
    const matches = text.match(/```/g);
    return Boolean(matches && matches.length % 2 === 1);
  }

  private findSafeSplitIndex(text: string, minChars: number): number {
    // 1. Prefer natural sentence boundary (. ! ? followed by whitespace, or paragraph break \n\n)
    //    while skipping anything inside fenced ```code``` blocks so sanitizer can strip them intact.
    let inCodeFence = false;
    for (let i = 0; i < text.length; i += 1) {
      if (text.startsWith('```', i)) {
        inCodeFence = !inCodeFence;
        i += 2;
        continue;
      }
      if (inCodeFence) continue;

      const ch = text[i];
      const next = text[i + 1] ?? '';

      if (ch === '\n' && next === '\n' && i >= minChars) {
        return i + 2;
      }

      if ((ch === '.' || ch === '!' || ch === '?') && (next === ' ' || next === '\n' || next === '\t')) {
        if (i + 1 < minChars) continue;
        // Skip decimal numbers and IP addresses (e.g. 3.14 or 100.71.188.56)
        const prev = i > 0 ? text[i - 1] : '';
        const afterNext = text[i + 2] ?? '';
        if (ch === '.' && /\d/.test(prev) && /\d/.test(afterNext)) continue;

        const prefix = text.slice(0, i + 1);
        // Skip inside URL (https://...)
        const lastToken = prefix.split(/\s+/).pop() ?? '';
        if (/^https?:\/\//i.test(lastToken)) continue;
        // Skip common abbreviations (Rp., No., Dr., dll., etc.)
        if (ch === '.' && ABBREVIATION_TAIL_RE.test(prefix)) continue;

        return i + 2;
      }
    }

    // 2. If buffer grew beyond maxChunkChars without a sentence boundary, split cleanly on clause or space
    if (text.length >= this.maxChunkChars) {
      const window = text.slice(0, this.maxChunkChars);
      const clauseIdx = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '));
      if (clauseIdx >= Math.floor(this.maxChunkChars * 0.45)) {
        return clauseIdx + 2;
      }
      const spaceIdx = window.lastIndexOf(' ');
      if (spaceIdx >= Math.floor(this.maxChunkChars * 0.45)) {
        return spaceIdx + 1;
      }
      return this.maxChunkChars;
    }

    return -1;
  }

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    if (this.hasUnclosedCodeFence(this.buffer)) {
      return [];
    }

    const ready: string[] = [];
    while (true) {
      const minChars = this.emittedCount === 0 ? this.minFirstChunkChars : this.minNextChunkChars;
      const splitIdx = this.findSafeSplitIndex(this.buffer, minChars);
      if (splitIdx <= 0) break;

      const rawSegment = this.buffer.slice(0, splitIdx);
      this.buffer = this.buffer.slice(splitIdx).replace(/^\s+/, '');

      const sanitized = sanitizeTextForTts(rawSegment, { stripEmoji: this.stripEmoji });
      if (!sanitized) continue;

      for (const chunk of chunkTextForTts(sanitized, this.maxChunkChars)) {
        ready.push(chunk);
        this.emittedCount += 1;
      }
    }
    return ready;
  }

  flush(): string[] {
    const remaining = this.buffer;
    this.buffer = '';
    if (!remaining.trim()) return [];
    const sanitized = sanitizeTextForTts(remaining, { stripEmoji: this.stripEmoji });
    if (!sanitized) return [];
    const chunks = chunkTextForTts(sanitized, this.maxChunkChars);
    this.emittedCount += chunks.length;
    return chunks;
  }

  getEmittedCount(): number {
    return this.emittedCount;
  }

  reset(): void {
    this.buffer = '';
    this.emittedCount = 0;
  }
}

/**
 * Simple zero-polling async push/pull queue bridging streaming LLM tokens to
 * pipelined TTS prefetch and continuous Zello Opus transmission.
 */
export class AsyncPushQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      waiter({ value: undefined as unknown as T, done: true });
    }
  }

  abort(): void {
    this.items.length = 0;
    this.close();
  }

  isClosed(): boolean {
    return this.closed;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.items.length > 0) {
          return Promise.resolve({ value: this.items.shift()!, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
      return: (): Promise<IteratorResult<T>> => {
        this.abort();
        return Promise.resolve({ value: undefined as unknown as T, done: true });
      }
    };
  }
}
