<script lang="ts">
  import { tick } from 'svelte';
  import {
    Bold,
    Code,
    Eye,
    Heading3,
    Italic,
    List,
    ListOrdered,
    Maximize2,
    Minimize2,
    Pencil,
    Quote,
    RemoveFormatting
  } from '@lucide/svelte';

  interface Props {
    id: string;
    value: string;
    placeholder?: string;
    rows?: number;
    maxLength?: number;
    disabled?: boolean;
    ariaLabel?: string;
  }

  let {
    id,
    value = $bindable(''),
    placeholder = '',
    rows = 4,
    maxLength,
    disabled = false,
    ariaLabel
  }: Props = $props();

  let textareaEl: HTMLTextAreaElement | null = $state(null);
  let mode = $state<'write' | 'preview'>('write');
  let expanded = $state(false);

  const charCount = $derived(value.length);
  const wordCount = $derived(value.trim() ? value.trim().split(/\s+/).length : 0);
  const effectiveRows = $derived(expanded ? Math.max(rows + 6, 10) : rows);

  function clampMaxLength(text: string): string {
    if (typeof maxLength === 'number' && maxLength > 0 && text.length > maxLength) {
      return text.slice(0, maxLength);
    }
    return text;
  }

  async function applyInlineFormat(prefix: string, suffix: string, sample: string) {
    if (disabled) return;
    if (mode !== 'write') {
      mode = 'write';
      await tick();
    }
    const el = textareaEl;
    if (!el) return;

    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const selected = value.slice(start, end);

    let nextValue: string;
    let nextStart: number;
    let nextEnd: number;

    if (
      selected.length >= prefix.length + suffix.length &&
      selected.startsWith(prefix) &&
      selected.endsWith(suffix)
    ) {
      const unwrapped = selected.slice(prefix.length, selected.length - suffix.length);
      nextValue = value.slice(0, start) + unwrapped + value.slice(end);
      nextStart = start;
      nextEnd = start + unwrapped.length;
    } else if (
      start >= prefix.length &&
      value.slice(start - prefix.length, start) === prefix &&
      value.slice(end, end + suffix.length) === suffix
    ) {
      nextValue = value.slice(0, start - prefix.length) + selected + value.slice(end + suffix.length);
      nextStart = start - prefix.length;
      nextEnd = end - prefix.length;
    } else {
      const content = selected || sample;
      const wrapped = `${prefix}${content}${suffix}`;
      nextValue = value.slice(0, start) + wrapped + value.slice(end);
      nextStart = start + prefix.length;
      nextEnd = nextStart + content.length;
    }

    value = clampMaxLength(nextValue);
    await tick();
    el.focus();
    el.setSelectionRange(
      Math.min(nextStart, value.length),
      Math.min(nextEnd, value.length)
    );
  }

  async function applyLinePrefix(kind: 'heading' | 'bullet' | 'ordered' | 'quote') {
    if (disabled) return;
    if (mode !== 'write') {
      mode = 'write';
      await tick();
    }
    const el = textareaEl;
    if (!el) return;

    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;

    const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const lineEndIdx = value.indexOf('\n', end);
    const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;

    const block = value.slice(lineStart, lineEnd);
    const lines = block.split('\n');

    const nextLines = lines.map((line, index) => {
      if (kind === 'heading') {
        return /^#{1,3}\s+/.test(line) ? line.replace(/^#{1,3}\s+/, '') : `### ${line}`;
      }
      if (kind === 'bullet') {
        return /^[-*+]\s+/.test(line) ? line.replace(/^[-*+]\s+/, '') : `- ${line}`;
      }
      if (kind === 'quote') {
        return /^>\s?/.test(line) ? line.replace(/^>\s?/, '') : `> ${line}`;
      }
      return /^\d+\.\s+/.test(line)
        ? line.replace(/^\d+\.\s+/, '')
        : `${index + 1}. ${line}`;
    });

    const replaced = nextLines.join('\n');
    value = clampMaxLength(value.slice(0, lineStart) + replaced + value.slice(lineEnd));

    await tick();
    el.focus();
    el.setSelectionRange(
      Math.min(lineStart, value.length),
      Math.min(lineStart + replaced.length, value.length)
    );
  }

  async function clearFormatting() {
    if (disabled || !value) return;
    const el = textareaEl;
    const start = el?.selectionStart ?? 0;
    const end = el?.selectionEnd ?? 0;
    const hasSelection = mode === 'write' && el && end > start;

    const strip = (text: string) =>
      text
        .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
        .replace(/^[ \t]*>[ \t]?/gm, '')
        .replace(/^[ \t]*([-*+]|\d+\.)[ \t]+/gm, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/_([^_]+)_/g, '$1')
        .replace(/`([^`]+)`/g, '$1');

    if (hasSelection && el) {
      const cleaned = strip(value.slice(start, end));
      value = value.slice(0, start) + cleaned + value.slice(end);
      await tick();
      el.focus();
      el.setSelectionRange(start, start + cleaned.length);
    } else {
      value = strip(value);
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (disabled) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      void applyInlineFormat('**', '**', 'bold text');
      return;
    }
    if (mod && event.key.toLowerCase() === 'i') {
      event.preventDefault();
      void applyInlineFormat('*', '*', 'italic text');
      return;
    }

    if (event.key === 'Enter' && !event.shiftKey && textareaEl) {
      const pos = textareaEl.selectionStart;
      if (pos !== textareaEl.selectionEnd) return;
      const lineStart = value.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
      const currentLine = value.slice(lineStart, pos);

      const bulletMatch = /^(\s*[-*+]\s+)(.*)$/.exec(currentLine);
      if (bulletMatch) {
        event.preventDefault();
        const [, prefix, rest] = bulletMatch;
        if (!rest.trim()) {
          value = value.slice(0, lineStart) + value.slice(pos);
          void tick().then(() => textareaEl?.setSelectionRange(lineStart, lineStart));
        } else {
          const insert = `\n${prefix}`;
          value = clampMaxLength(value.slice(0, pos) + insert + value.slice(pos));
          const nextPos = Math.min(pos + insert.length, value.length);
          void tick().then(() => textareaEl?.setSelectionRange(nextPos, nextPos));
        }
        return;
      }

      const orderedMatch = /^(\s*)(\d+)\.\s+(.*)$/.exec(currentLine);
      if (orderedMatch) {
        event.preventDefault();
        const [, indent, numStr, rest] = orderedMatch;
        if (!rest.trim()) {
          value = value.slice(0, lineStart) + value.slice(pos);
          void tick().then(() => textareaEl?.setSelectionRange(lineStart, lineStart));
        } else {
          const insert = `\n${indent}${Number(numStr) + 1}. `;
          value = clampMaxLength(value.slice(0, pos) + insert + value.slice(pos));
          const nextPos = Math.min(pos + insert.length, value.length);
          void tick().then(() => textareaEl?.setSelectionRange(nextPos, nextPos));
        }
      }
    }
  }

  function escapeHtml(raw: string): string {
    return raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderInline(raw: string): string {
    let out = escapeHtml(raw);
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    return out;
  }

  function renderMarkdownPreview(source: string): string {
    if (!source.trim()) return '';
    const lines = source.replace(/\r\n/g, '\n').split('\n');
    const html: string[] = [];
    let listMode: 'ul' | 'ol' | null = null;

    const closeList = () => {
      if (listMode) {
        html.push(listMode === 'ul' ? '</ul>' : '</ol>');
        listMode = null;
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        closeList();
        continue;
      }

      const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
      if (headingMatch) {
        closeList();
        const level = Math.min(4, headingMatch[1].length + 2);
        html.push(`<h${level}>${renderInline(headingMatch[2])}</h${level}>`);
        continue;
      }

      const quoteMatch = /^>\s?(.*)$/.exec(line);
      if (quoteMatch) {
        closeList();
        html.push(`<blockquote>${renderInline(quoteMatch[1])}</blockquote>`);
        continue;
      }

      const ulMatch = /^[-*+]\s+(.+)$/.exec(line);
      if (ulMatch) {
        if (listMode !== 'ul') {
          closeList();
          html.push('<ul>');
          listMode = 'ul';
        }
        html.push(`<li>${renderInline(ulMatch[1])}</li>`);
        continue;
      }

      const olMatch = /^\d+\.\s+(.+)$/.exec(line);
      if (olMatch) {
        if (listMode !== 'ol') {
          closeList();
          html.push('<ol>');
          listMode = 'ol';
        }
        html.push(`<li>${renderInline(olMatch[1])}</li>`);
        continue;
      }

      closeList();
      html.push(`<p>${renderInline(line)}</p>`);
    }

    closeList();
    return html.join('');
  }

  const previewHtml = $derived(mode === 'preview' ? renderMarkdownPreview(value) : '');
</script>

<div class="rte-shell" class:rte-disabled={disabled}>
  <div class="rte-toolbar" role="toolbar" aria-label="Text formatting toolbar">
    <div class="rte-group">
      <button
        type="button"
        class="rte-btn"
        title="Bold (Ctrl/Cmd+B)"
        aria-label="Bold"
        {disabled}
        onclick={() => applyInlineFormat('**', '**', 'bold text')}
      >
        <Bold size={15} />
      </button>
      <button
        type="button"
        class="rte-btn"
        title="Italic (Ctrl/Cmd+I)"
        aria-label="Italic"
        {disabled}
        onclick={() => applyInlineFormat('*', '*', 'italic text')}
      >
        <Italic size={15} />
      </button>
      <button
        type="button"
        class="rte-btn"
        title="Heading"
        aria-label="Heading"
        {disabled}
        onclick={() => applyLinePrefix('heading')}
      >
        <Heading3 size={15} />
      </button>

      <span class="rte-sep" aria-hidden="true"></span>

      <button
        type="button"
        class="rte-btn"
        title="Bullet list"
        aria-label="Bullet list"
        {disabled}
        onclick={() => applyLinePrefix('bullet')}
      >
        <List size={15} />
      </button>
      <button
        type="button"
        class="rte-btn"
        title="Numbered list"
        aria-label="Numbered list"
        {disabled}
        onclick={() => applyLinePrefix('ordered')}
      >
        <ListOrdered size={15} />
      </button>
      <button
        type="button"
        class="rte-btn"
        title="Quote block"
        aria-label="Quote block"
        {disabled}
        onclick={() => applyLinePrefix('quote')}
      >
        <Quote size={15} />
      </button>
      <button
        type="button"
        class="rte-btn"
        title="Inline code"
        aria-label="Inline code"
        {disabled}
        onclick={() => applyInlineFormat('`', '`', 'code')}
      >
        <Code size={15} />
      </button>
      <button
        type="button"
        class="rte-btn"
        title="Strip formatting to plain text"
        aria-label="Clear formatting"
        disabled={disabled || !value}
        onclick={clearFormatting}
      >
        <RemoveFormatting size={15} />
      </button>
    </div>

    <div class="rte-right">
      <div class="rte-mode-switch" role="group" aria-label="Editor view mode">
        <button
          type="button"
          class="rte-mode-btn"
          class:rte-mode-active={mode === 'write'}
          aria-pressed={mode === 'write'}
          onclick={() => (mode = 'write')}
        >
          <Pencil size={13} />
          <span>Write</span>
        </button>
        <button
          type="button"
          class="rte-mode-btn"
          class:rte-mode-active={mode === 'preview'}
          aria-pressed={mode === 'preview'}
          onclick={() => (mode = 'preview')}
        >
          <Eye size={13} />
          <span>Preview</span>
        </button>
      </div>

      <button
        type="button"
        class="rte-btn"
        title={expanded ? 'Compact editor height' : 'Expand editor height'}
        aria-label={expanded ? 'Compact editor height' : 'Expand editor height'}
        aria-pressed={expanded}
        onclick={() => (expanded = !expanded)}
      >
        {#if expanded}
          <Minimize2 size={14} />
        {:else}
          <Maximize2 size={14} />
        {/if}
      </button>
    </div>
  </div>

  {#if mode === 'write'}
    <textarea
      {id}
      bind:this={textareaEl}
      class="rte-textarea"
      rows={effectiveRows}
      maxlength={maxLength}
      {placeholder}
      {disabled}
      aria-label={ariaLabel}
      bind:value
      onkeydown={handleKeydown}
    ></textarea>
  {:else}
    <div
      class="rte-preview"
      style={`min-height: ${Math.max(effectiveRows * 24 + 16, 108)}px;`}
      aria-live="polite"
    >
      {#if previewHtml}
        {@html previewHtml}
      {:else}
        <p class="rte-empty">Nothing written yet. Switch to Write to enter content.</p>
      {/if}
    </div>
  {/if}

  <div class="rte-footer">
    <span class="rte-format-note">Markdown &amp; plain text</span>
    <span class="mono rte-counter" class:rte-counter-limit={typeof maxLength === 'number' && charCount >= maxLength}>
      {wordCount} {wordCount === 1 ? 'word' : 'words'} / {charCount}{typeof maxLength === 'number' ? ` of ${maxLength}` : ''} chars
    </span>
  </div>
</div>

<style>
  .rte-shell {
    border: 1px solid var(--border-control);
    border-radius: var(--radius-field, 0.375rem);
    background: var(--bg-surface);
    overflow: hidden;
    transition: border-color 150ms ease-out;
  }

  .rte-shell:focus-within {
    border-color: var(--accent);
  }

  .rte-shell:has(.rte-textarea:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .rte-disabled {
    opacity: 0.65;
  }

  .rte-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px;
    background: var(--bg-subtle);
    border-bottom: 1px solid var(--border-subtle);
  }

  .rte-group,
  .rte-right {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
  }

  .rte-sep {
    width: 1px;
    height: 18px;
    background: var(--border-subtle);
    margin: 0 4px;
  }

  .rte-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 34px;
    min-height: 34px;
    padding: 4px 6px;
    border: 1px solid transparent;
    border-radius: var(--radius-selector, 0.25rem);
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    transition: background-color 120ms ease-out, border-color 120ms ease-out;
  }

  @media (pointer: coarse) {
    .rte-btn,
    .rte-mode-btn {
      min-width: 44px;
      min-height: 44px;
    }
  }

  .rte-btn:hover:not(:disabled) {
    background: var(--bg-surface);
    border-color: var(--border-subtle);
  }

  .rte-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .rte-mode-switch {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: var(--radius-selector, 0.25rem);
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
    gap: 2px;
  }

  .rte-mode-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 30px;
    padding: 3px 9px;
    border: none;
    border-radius: calc(var(--radius-selector, 0.25rem) - 1px);
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 120ms ease-out, color 120ms ease-out;
  }

  .rte-mode-btn:hover {
    color: var(--text-primary);
  }

  .rte-mode-active {
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
  }

  .rte-textarea {
    display: block;
    width: 100%;
    border: none;
    outline: none;
    resize: vertical;
    padding: 12px 14px;
    font-size: 0.9375rem;
    line-height: 1.55;
    color: var(--text-primary);
    background: var(--bg-surface);
    font-family: inherit;
    box-sizing: border-box;
  }

  .rte-textarea:focus-visible {
    outline: none;
  }

  .rte-textarea::placeholder {
    color: var(--text-secondary);
    opacity: 0.78;
  }

  .rte-preview {
    padding: 12px 14px;
    font-size: 0.9375rem;
    line-height: 1.6;
    color: var(--text-primary);
    background: var(--bg-surface);
    overflow-wrap: anywhere;
  }

  .rte-preview :global(p) {
    margin: 0 0 8px;
  }

  .rte-preview :global(p:last-child) {
    margin-bottom: 0;
  }

  .rte-preview :global(h3),
  .rte-preview :global(h4) {
    margin: 0 0 8px;
    font-size: 1rem;
    font-weight: 600;
  }

  .rte-preview :global(ul),
  .rte-preview :global(ol) {
    margin: 0 0 8px;
    padding-left: 20px;
  }

  .rte-preview :global(ul) {
    list-style-type: disc;
  }

  .rte-preview :global(ol) {
    list-style-type: decimal;
  }

  .rte-preview :global(blockquote) {
    margin: 0 0 8px;
    padding: 4px 12px;
    border-left: 3px solid var(--accent);
    background: var(--bg-subtle);
    color: var(--text-primary);
    border-radius: 0 4px 4px 0;
  }

  .rte-preview :global(code) {
    font-family: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.85em;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
  }

  .rte-empty {
    margin: 0;
    font-size: 0.875rem;
    color: var(--text-secondary);
  }

  .rte-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 12px;
    background: var(--bg-subtle);
    border-top: 1px solid var(--border-subtle);
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .rte-format-note {
    font-weight: 500;
  }

  .rte-counter-limit {
    color: var(--status-err);
    font-weight: 600;
  }
</style>
