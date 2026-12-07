export interface SanitizeOptions {
  maxChunkChars?: number;
  stripEmoji?: boolean;
}

const URL_REGEX = /https?:\/\/[^\s)]+/gi;
const MARKDOWN_LINK_REGEX = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi;
const CODE_BLOCK_REGEX = /```[\s\S]*?```/g;
const INLINE_CODE_REGEX = /`([^`]+)`/g;
const EMOJI_REGEX = /[\p{Extended_Pictographic}\uFE0F]/gu;

export function sanitizeTextForTts(raw: string, options: SanitizeOptions = {}): string {
  let text = raw.trim();
  if (!text) return '';

  text = text.replace(CODE_BLOCK_REGEX, ' blok kode ');
  text = text.replace(MARKDOWN_LINK_REGEX, '$1');
  text = text.replace(URL_REGEX, ' tautan ');
  text = text.replace(INLINE_CODE_REGEX, '$1');

  // Remove markdown headings, blockquotes, list markers, and emphasis wrappers
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
  text = text.replace(/^[ \t]*>[ \t]?/gm, '');
  text = text.replace(/^[ \t]*[-*+][ \t]+/gm, '');
  text = text.replace(/(\*\*|__|\*|_|~~)/g, '');

  if (options.stripEmoji !== false) {
    text = text.replace(EMOJI_REGEX, '');
  }

  // Collapse newlines and multiple spaces into spoken punctuation pauses
  text = text.replace(/\r?\n+/g, '. ');
  text = text.replace(/\.{2,}/g, '.');
  text = text.replace(/\s+/g, ' ').trim();
  text = text.replace(/^\.\s*/, '').trim();

  return text;
}

export function chunkTextForTts(text: string, maxChars = 450): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const limit = Math.max(80, Math.min(maxChars, 4000));
  if (cleaned.length <= limit) return [cleaned];

  const sentences = cleaned.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (!sentence) continue;
    if (sentence.length > limit) {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      const words = sentence.split(/\s+/);
      let part = '';
      for (const word of words) {
        if ((part ? `${part} ${word}` : word).length > limit) {
          if (part) chunks.push(part.trim());
          part = word;
        } else {
          part = part ? `${part} ${word}` : word;
        }
      }
      if (part) chunks.push(part.trim());
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > limit) {
      if (current) chunks.push(current.trim());
      current = sentence;
    } else {
      current = candidate;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}
