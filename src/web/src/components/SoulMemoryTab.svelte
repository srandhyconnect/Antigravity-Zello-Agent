<script lang="ts">
  import { onMount } from 'svelte';
  import {
    BookUser,
    Brain,
    Edit3,
    Eye,
    Pin,
    PinOff,
    Plus,
    Save,
    Search,
    Trash2,
    X
  } from '@lucide/svelte';
  import type {
    AgentMemoryEntry,
    MaskedAppConfig,
    MemoryCategory,
    SoulConfig
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';
  import RichTextEditor from './RichTextEditor.svelte';

  interface Props {
    config: SoulConfig;
    onSaved: (next: MaskedAppConfig) => void;
  }

  let { config, onSaved }: Props = $props();

  const SOUL_PRESETS: ReadonlyArray<{
    id: string;
    label: string;
    languageStyle: string;
    soulPrompt: string;
    speakingRules: string;
  }> = [
    {
      id: 'jaksel',
      label: 'Anak Jaksel Santai',
      languageStyle: 'Santai Jaksel',
      soulPrompt:
        'Kamu adalah asisten pribadi lewat walkie-talkie Zello. Jawab pakai bahasa Indonesia santai ala anak Jaksel yang natural, luwes, tidak kaku, dan sesekali boleh selipin kata Inggris ringan seperti basically, aman, smooth, on it, atau sorted secukupnya tanpa lebay. Anggap seperti ngobrol santai bareng partner kerja yang akrab dan cerdas.',
      speakingRules:
        'Jawab singkat, jelas, dan langsung ke inti, maksimal 2 sampai 4 kalimat pendek kecuali diminta detail. Jangan pakai markdown, bullet point, nomor daftar, backtick, emoji, atau URL mentah. Jangan pernah membacakan password, token, atau kunci rahasia.'
    },
    {
      id: 'techlead',
      label: 'Tech Lead Singkat',
      languageStyle: 'Direct Tech Ops',
      soulPrompt:
        'Kamu adalah senior engineer dan DevOps partner lewat radio Zello. Bicaralah taktis, tenang, objektif, dan langsung fokus ke status sistem, akar masalah, dan langkah eksekusi berikutnya dalam bahasa Indonesia kasual profesional.',
      speakingRules:
        'Maksimal 3 kalimat padat per balasan. Sebut status dulu baru detail singkat. Hindari markdown, simbol kode, atau pembacaan kredensial mentah.'
    },
    {
      id: 'formal',
      label: 'Formal Indonesia',
      languageStyle: 'Formal Sopan',
      soulPrompt:
        'Anda adalah asisten AI pribadi yang ramah, sopan, terstruktur, dan jelas dalam bahasa Indonesia baku yang tetap enak didengar secara lisan.',
      speakingRules:
        'Gunakan kalimat pendek dan lugas yang mudah dipahami lewat audio radio. Jangan memakai format daftar, simbol markdown, atau membacakan informasi rahasia.'
    },
    {
      id: 'english',
      label: 'Casual English',
      languageStyle: 'Casual Conversational English',
      soulPrompt:
        'You are a sharp, relaxed voice AI teammate over Zello radio. Speak naturally, warmly, and concisely like a trusted collaborator in an engineering war room.',
      speakingRules:
        'Keep replies to 2 to 4 short spoken sentences. Never use markdown, bullet lists, raw URLs, or speak secrets aloud.'
    }
  ];

  const CATEGORY_OPTIONS: ReadonlyArray<{ value: MemoryCategory; label: string }> = [
    { value: 'preference', label: 'Preference' },
    { value: 'fact', label: 'Fact' },
    { value: 'project', label: 'Project' },
    { value: 'person', label: 'Person' },
    { value: 'rule', label: 'Rule' },
    { value: 'note', label: 'Note' }
  ];

  let agentName = $state('Antigravity');
  let userName = $state('Boss');
  let languageStyle = $state('Santai Jaksel');
  let soulPrompt = $state('');
  let speakingRules = $state('');
  let injectMemoryIntoPrompts = $state(true);
  let allowAgentMemoryWrite = $state(true);

  let savingSoul = $state(false);
  let soulFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);
  let showPreview = $state(false);
  let compiledPreview = $state('');
  let loadingPreview = $state(false);

  // Memory bank state
  let memories = $state<AgentMemoryEntry[]>([]);
  let loadingMemories = $state(false);
  let memoryError = $state<string | null>(null);
  let search = $state('');
  let categoryFilter = $state<MemoryCategory | ''>('');

  let formOpen = $state(false);
  let editingId = $state<number | null>(null);
  let memTitle = $state('');
  let memCategory = $state<MemoryCategory>('preference');
  let memContent = $state('');
  let memPinned = $state(true);
  let memEnabled = $state(true);
  let savingMemory = $state(false);
  let memoryFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);
  let pendingDelete = $state<AgentMemoryEntry | null>(null);
  let deleting = $state(false);

  $effect(() => {
    agentName = config.agentName;
    userName = config.userName;
    languageStyle = config.languageStyle;
    soulPrompt = config.soulPrompt;
    speakingRules = config.speakingRules;
    injectMemoryIntoPrompts = config.injectMemoryIntoPrompts;
    allowAgentMemoryWrite = config.allowAgentMemoryWrite;
  });

  function applyPreset(presetId: string) {
    const preset = SOUL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    languageStyle = preset.languageStyle;
    soulPrompt = preset.soulPrompt;
    speakingRules = preset.speakingRules;
    soulFeedback = {
      kind: 'ok',
      text: `Loaded "${preset.label}" preset. Click Save Soul Persona to apply.`
    };
  }

  async function refreshPreview() {
    loadingPreview = true;
    try {
      const res = await api.previewSoulPrompt();
      compiledPreview = res.compiledPrompt;
    } catch {
      compiledPreview = '';
    } finally {
      loadingPreview = false;
    }
  }

  async function togglePreview() {
    showPreview = !showPreview;
    if (showPreview) {
      await refreshPreview();
    }
  }

  async function handleSaveSoul(event: SubmitEvent) {
    event.preventDefault();
    savingSoul = true;
    soulFeedback = null;
    try {
      const updated = await api.saveSoul({
        agentName: agentName.trim() || 'Antigravity',
        userName: userName.trim(),
        languageStyle: languageStyle.trim(),
        soulPrompt: soulPrompt.trim(),
        speakingRules: speakingRules.trim(),
        injectMemoryIntoPrompts,
        allowAgentMemoryWrite
      });
      onSaved(updated);
      soulFeedback = {
        kind: 'ok',
        text: 'Soul & persona saved. Active Gemini Live and Antigravity sessions updated.'
      };
      if (showPreview) {
        await refreshPreview();
      }
    } catch (err) {
      soulFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save Soul settings.'
      };
    } finally {
      savingSoul = false;
    }
  }

  async function loadMemories() {
    loadingMemories = true;
    memoryError = null;
    try {
      const res = await api.listMemories(search, categoryFilter);
      memories = res.items;
    } catch (err) {
      memoryError = err instanceof Error ? err.message : 'Failed to load memories.';
    } finally {
      loadingMemories = false;
    }
  }

  function openCreateMemory() {
    editingId = null;
    memTitle = '';
    memCategory = 'preference';
    memContent = '';
    memPinned = true;
    memEnabled = true;
    memoryFeedback = null;
    formOpen = true;
  }

  function openEditMemory(entry: AgentMemoryEntry) {
    editingId = entry.id;
    memTitle = entry.title;
    memCategory = entry.category;
    memContent = entry.content;
    memPinned = entry.pinned;
    memEnabled = entry.enabled;
    memoryFeedback = null;
    formOpen = true;
  }

  async function handleSaveMemory(event: SubmitEvent) {
    event.preventDefault();
    if (!memTitle.trim() || !memContent.trim()) {
      memoryFeedback = { kind: 'err', text: 'Title and memory content are required.' };
      return;
    }
    savingMemory = true;
    memoryFeedback = null;
    try {
      const payload = {
        title: memTitle.trim(),
        category: memCategory,
        content: memContent.trim(),
        pinned: memPinned,
        enabled: memEnabled
      };
      if (editingId === null) {
        await api.createMemory(payload);
        memoryFeedback = { kind: 'ok', text: `Saved memory "${memTitle.trim()}".` };
      } else {
        await api.updateMemory(editingId, payload);
        memoryFeedback = { kind: 'ok', text: `Updated memory "${memTitle.trim()}".` };
      }
      formOpen = false;
      await loadMemories();
      if (showPreview) await refreshPreview();
    } catch (err) {
      memoryFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save memory.'
      };
    } finally {
      savingMemory = false;
    }
  }

  async function togglePin(entry: AgentMemoryEntry) {
    try {
      await api.updateMemory(entry.id, { pinned: !entry.pinned });
      await loadMemories();
      if (showPreview) await refreshPreview();
    } catch (err) {
      memoryError = err instanceof Error ? err.message : 'Failed to update memory pin.';
    }
  }

  async function toggleEnabled(entry: AgentMemoryEntry) {
    try {
      await api.updateMemory(entry.id, { enabled: !entry.enabled });
      await loadMemories();
      if (showPreview) await refreshPreview();
    } catch (err) {
      memoryError = err instanceof Error ? err.message : 'Failed to toggle memory state.';
    }
  }

  async function confirmDeleteMemory() {
    if (!pendingDelete) return;
    deleting = true;
    try {
      await api.deleteMemory(pendingDelete.id);
      pendingDelete = null;
      await loadMemories();
      if (showPreview) await refreshPreview();
    } catch (err) {
      memoryError = err instanceof Error ? err.message : 'Failed to delete memory.';
    } finally {
      deleting = false;
    }
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && pendingDelete) {
      pendingDelete = null;
    }
  }

  onMount(() => {
    void loadMemories();
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div class="space-y-4">
  <section class="panel" aria-label="AI Soul and Persona settings">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <BookUser size={18} class="text-primary shrink-0" />
          <span>Soul & Persona</span>
        </h2>
        <p class="panel-desc">
          Customize your voice AI personality, tone, identity, and speaking habits across Gemini Live and Antigravity CLI.
        </p>
      </div>
      <button type="button" class="btn btn-outline btn-sm min-h-11 gap-1.5" onclick={togglePreview}>
        <Eye size={14} />
        <span>{showPreview ? 'Hide Preview' : 'Preview Prompt'}</span>
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-2 mb-4">
      <span class="text-xs font-medium text-base-content/75">Quick Presets:</span>
      {#each SOUL_PRESETS as preset (preset.id)}
        <button
          type="button"
          class="btn btn-xs min-h-9 btn-outline"
          onclick={() => applyPreset(preset.id)}
        >
          {preset.label}
        </button>
      {/each}
    </div>

    <form onsubmit={handleSaveSoul} class="form-grid two-col" autocomplete="off">
      <div class="field">
        <label for="soul-agent-name">AI Agent Name</label>
        <input
          id="soul-agent-name"
          class="input input-bordered"
          type="text"
          placeholder="Antigravity"
          bind:value={agentName}
        />
      </div>

      <div class="field">
        <label for="soul-user-name">How AI Calls You</label>
        <input
          id="soul-user-name"
          class="input input-bordered"
          type="text"
          placeholder="Boss / Randhy"
          bind:value={userName}
        />
      </div>

      <div class="field full-span">
        <label for="soul-style">Language & Tone Label</label>
        <input
          id="soul-style"
          class="input input-bordered"
          type="text"
          placeholder="Santai Jaksel"
          bind:value={languageStyle}
        />
      </div>

      <div class="field full-span">
        <label for="soul-prompt">Soul / Core Personality Prompt</label>
        <RichTextEditor
          id="soul-prompt"
          rows={5}
          placeholder="Describe the AI persona, tone, and conversation style..."
          bind:value={soulPrompt}
        />
        <p class="field-hint">
          Defines who the AI is, how it talks to you, humor level, and conversational style.
        </p>
      </div>

      <div class="field full-span">
        <label for="soul-rules">Voice Delivery Rules (Zello PTT)</label>
        <RichTextEditor
          id="soul-rules"
          rows={4}
          placeholder="Specify sentence length, pacing, and things to avoid reading aloud..."
          bind:value={speakingRules}
        />
      </div>

      <div class="field full-span space-y-2">
        <label class="checkbox-row">
          <input
            type="checkbox"
            class="toggle toggle-primary toggle-sm"
            bind:checked={injectMemoryIntoPrompts}
          />
          <span>Inject active Long-Term Memories into Gemini Live and Antigravity prompts</span>
        </label>

        <label class="checkbox-row">
          <input
            type="checkbox"
            class="toggle toggle-secondary toggle-sm"
            bind:checked={allowAgentMemoryWrite}
          />
          <span>Allow AI to save new memories automatically when you say "ingat ya..." via voice</span>
        </label>
      </div>

      <div class="field full-span">
        {#if soulFeedback}
          <div
            class={`banner ${soulFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`}
            role="status"
          >
            {soulFeedback.text}
          </div>
        {/if}

        <div class="actions-row">
          <button type="submit" class="btn btn-primary gap-2" disabled={savingSoul}>
            <Save size={16} />
            <span>{savingSoul ? 'Saving Soul...' : 'Save Soul Persona'}</span>
          </button>
        </div>
      </div>
    </form>

    {#if showPreview}
      <div class="mt-2 p-3 rounded-lg bg-base-200 border border-base-300 space-y-1.5">
        <div class="text-xs font-semibold uppercase tracking-wide text-base-content/60">
          Live Compiled System Instruction Preview
        </div>
        {#if loadingPreview}
          <p class="text-xs text-base-content/60">Loading preview...</p>
        {:else}
          <pre class="text-xs mono whitespace-pre-wrap m-0 max-h-60 overflow-y-auto">{compiledPreview}</pre>
        {/if}
      </div>
    {/if}
  </section>

  <section class="panel" aria-label="Long-Term Memory Bank">
    <div class="panel-header">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Brain size={18} class="text-primary shrink-0" />
          <span>Long-Term Memory Bank</span>
        </h3>
        <p class="panel-desc">
          Persistent facts, projects, preferences, and rules remembered across sessions. Pinned memories always load first.
        </p>
      </div>
      <button type="button" class="btn btn-primary btn-sm min-h-11 gap-1.5" onclick={openCreateMemory}>
        <Plus size={15} />
        <span>Add Memory</span>
      </button>
    </div>

    <div class="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center mb-4">
      <label class="input input-bordered min-h-11 flex items-center gap-2 flex-1 min-w-0">
        <Search size={15} class="opacity-70 shrink-0" />
        <input
          type="text"
          class="grow bg-transparent"
          placeholder="Search memories..."
          bind:value={search}
          oninput={() => void loadMemories()}
        />
      </label>

      <select
        class="select select-bordered min-h-11 sm:w-44"
        aria-label="Filter memories by category"
        bind:value={categoryFilter}
        onchange={() => void loadMemories()}
      >
        <option value="">All Categories</option>
        {#each CATEGORY_OPTIONS as opt (opt.value)}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </select>
    </div>

    {#if formOpen}
      <form
        onsubmit={handleSaveMemory}
        class="p-4 rounded-xl bg-base-200/70 border border-base-300 space-y-3"
      >
        <div class="flex items-center justify-between gap-2">
          <h4 class="font-semibold text-sm">
            {editingId === null ? 'Add New Memory' : 'Edit Memory'}
          </h4>
          <button
            type="button"
            class="btn btn-ghost btn-xs btn-square"
            onclick={() => (formOpen = false)}
            aria-label="Close memory form"
          >
            <X size={15} />
          </button>
        </div>

        <div class="form-grid two-col">
          <div class="field">
            <label for="mem-title">Title</label>
            <input
              id="mem-title"
              class="input input-bordered input-sm"
              type="text"
              placeholder="e.g. Primary Production Server"
              bind:value={memTitle}
            />
          </div>

          <div class="field">
            <label for="mem-cat">Category</label>
            <select id="mem-cat" class="select select-bordered select-sm" bind:value={memCategory}>
              {#each CATEGORY_OPTIONS as opt (opt.value)}
                <option value={opt.value}>{opt.label}</option>
              {/each}
            </select>
          </div>

          <div class="field full-span">
            <label for="mem-content">Memory Content</label>
            <RichTextEditor
              id="mem-content"
              rows={4}
              placeholder="Details the AI should remember (avoid storing raw passwords; use Credential Vault for secrets)"
              bind:value={memContent}
            />
          </div>

          <div class="field full-span flex flex-wrap gap-4">
            <label class="checkbox-row text-xs">
              <input type="checkbox" class="checkbox checkbox-xs checkbox-primary" bind:checked={memPinned} />
              <span>Pin (always injected at top of prompt)</span>
            </label>
            <label class="checkbox-row text-xs">
              <input type="checkbox" class="checkbox checkbox-xs checkbox-success" bind:checked={memEnabled} />
              <span>Enabled</span>
            </label>
          </div>
        </div>

        {#if memoryFeedback}
          <div
            class={`banner ${memoryFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`}
            role="status"
          >
            {memoryFeedback.text}
          </div>
        {/if}

        <div class="flex items-center gap-2">
          <button type="submit" class="btn btn-primary btn-sm gap-1.5" disabled={savingMemory}>
            <Save size={14} />
            <span>{savingMemory ? 'Saving...' : editingId === null ? 'Save Memory' : 'Update Memory'}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" onclick={() => (formOpen = false)}>
            Cancel
          </button>
        </div>
      </form>
    {/if}

    {#if memoryError}
      <div class="banner banner-err" role="alert">{memoryError}</div>
    {/if}

    {#if loadingMemories}
      <div class="flex items-center gap-2 text-sm text-base-content/65 py-4">
        <span class="loading loading-spinner loading-sm text-primary"></span>
        <span>Loading memories...</span>
      </div>
    {:else if memories.length === 0}
      <div class="p-6 text-center rounded-xl border border-dashed border-base-300 text-sm text-base-content/65">
        No memories saved yet. Add preferences, server topology, project context, or let your AI save memories by voice.
      </div>
    {:else}
      <div class="space-y-2.5">
        {#each memories as item (item.id)}
          <article
            class={`p-3.5 rounded-xl border transition-colors ${
              item.enabled
                ? 'bg-base-100 border-base-300'
                : 'bg-base-200/50 border-base-300/60 opacity-65'
            }`}
          >
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-semibold text-sm">{item.title}</span>
                  <span class="badge badge-xs badge-outline capitalize">{item.category}</span>
                  {#if item.pinned}
                    <span class="badge badge-xs badge-primary">Pinned</span>
                  {/if}
                  {#if item.source === 'agent'}
                    <span class="badge badge-xs badge-secondary">AI Learned</span>
                  {/if}
                  {#if !item.enabled}
                    <span class="badge badge-xs badge-ghost">Disabled</span>
                  {/if}
                </div>
                <p class="text-xs text-base-content/80 whitespace-pre-wrap m-0">{item.content}</p>
              </div>

              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  class="btn btn-ghost btn-sm btn-square min-h-10 min-w-10"
                  title={item.pinned ? 'Unpin memory' : 'Pin memory'}
                  aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`}
                  onclick={() => void togglePin(item)}
                >
                  {#if item.pinned}
                    <PinOff size={15} />
                  {:else}
                    <Pin size={15} />
                  {/if}
                </button>
                <input
                  type="checkbox"
                  class="toggle toggle-sm toggle-success"
                  checked={item.enabled}
                  title={item.enabled ? 'Disable memory' : 'Enable memory'}
                  aria-label={item.enabled ? `Disable ${item.title}` : `Enable ${item.title}`}
                  onchange={() => void toggleEnabled(item)}
                />
                <button
                  type="button"
                  class="btn btn-ghost btn-sm btn-square min-h-10 min-w-10"
                  title="Edit memory"
                  aria-label={`Edit ${item.title}`}
                  onclick={() => openEditMemory(item)}
                >
                  <Edit3 size={15} />
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm btn-square min-h-10 min-w-10 text-error"
                  title="Delete memory"
                  aria-label={`Delete ${item.title}`}
                  onclick={() => (pendingDelete = item)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          </article>
        {/each}
      </div>
    {/if}
  </section>
</div>

{#if pendingDelete}
  <dialog class="modal modal-open">
    <div class="modal-box">
      <h3 class="font-bold text-base">Delete Memory?</h3>
      <p class="py-3 text-sm">
        Remove <span class="font-semibold">"{pendingDelete.title}"</span> from long-term memory?
      </p>
      <div class="modal-action">
        <button type="button" class="btn btn-ghost btn-sm" onclick={() => (pendingDelete = null)}>
          Cancel
        </button>
        <button
          type="button"
          class="btn btn-error btn-sm"
          disabled={deleting}
          onclick={() => void confirmDeleteMemory()}
        >
          {deleting ? 'Deleting...' : 'Delete'}
        </button>
      </div>
    </div>
    <form method="dialog" class="modal-backdrop">
      <button type="button" onclick={() => (pendingDelete = null)}>close</button>
    </form>
  </dialog>
{/if}
