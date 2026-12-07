<script lang="ts">
  import { onMount } from 'svelte';
  import {
    BookMarked,
    Edit3,
    Eye,
    FolderGit2,
    Globe,
    Link2,
    Plus,
    RefreshCw,
    RotateCw,
    Save,
    Search,
    Trash2,
    Upload,
    X
  } from '@lucide/svelte';
  import type {
    GeminiSkillInfo,
    GeminiSkillListResponse,
    GeminiSkillScope
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';
  import RichTextEditor from './RichTextEditor.svelte';

  interface Props {
    antigravityEnabled: boolean;
  }

  let { antigravityEnabled }: Props = $props();

  const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

  const SKILL_TEMPLATES: ReadonlyArray<{
    id: string;
    label: string;
    name: string;
    description: string;
    instructions: string;
  }> = [
    {
      id: 'runbook',
      label: 'Server Runbook',
      name: 'server-health-check',
      description:
        'Use this skill when the user asks to inspect server uptime, Docker containers, disk space, or service logs.',
      instructions:
        '### Procedure\n\n1. Check available server aliases with `bun run scripts/agy-vault.ts list`.\n2. Run non-destructive status checks first (`uptime`, `df -h`, `docker ps`).\n3. Summarize status in 2 to 3 concise sentences and highlight any failing container or high disk usage.\n\n### Safety Rules\n\n- Never print raw secrets, passwords, or private keys.\n- Ask for confirmation before restarting production services.'
    },
    {
      id: 'whatsapp-report',
      label: 'WhatsApp File Report',
      name: 'whatsapp-summary-export',
      description:
        'Use this skill when the user asks to export logs, tables, or analysis as a downloadable file sent over WhatsApp.',
      instructions:
        '### Steps\n\n1. Gather the requested data and write a clean `.md`, `.csv`, or `.txt` file under `/tmp/`.\n2. Deliver the file using `bun run scripts/agy-whatsapp.ts send-file "<path>" --caption "<short summary>"` or include `[[SEND_WA_FILE: /path/to/file]]`.\n3. Confirm in 1 short sentence that the report has been sent.'
    }
  ];

  let data = $state<GeminiSkillListResponse | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let fetchError = $state<string | null>(null);
  let actionError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);
  let reloadingSession = $state(false);

  let searchQuery = $state('');
  let scopeFilter = $state<'all' | GeminiSkillScope>('all');
  let confirmRemoveKey = $state<string | null>(null);
  let removingKey = $state<string | null>(null);

  // Create / edit form state
  let editingExisting = $state(false);
  let skillScope = $state<GeminiSkillScope>('global');
  let skillName = $state('');
  let skillDescription = $state('');
  let skillInstructions = $state('');
  let showCompiledPreview = $state(false);
  let submitting = $state(false);
  let formError = $state<string | null>(null);
  let formNotice = $state<string | null>(null);

  let nameInputEl: HTMLInputElement | null = $state(null);
  let importInputEl: HTMLInputElement | null = $state(null);

  const skills = $derived(data?.skills ?? []);
  const globalCount = $derived(skills.filter((s) => s.scope === 'global').length);
  const workspaceCount = $derived(skills.filter((s) => s.scope === 'workspace').length);

  const visibleSkills = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return skills.filter((skill) => {
      if (scopeFilter !== 'all' && skill.scope !== scopeFilter) return false;
      if (!q) return true;
      return (
        skill.name.toLowerCase().includes(q) ||
        skill.description.toLowerCase().includes(q) ||
        skill.instructions.toLowerCase().includes(q)
      );
    });
  });

  const compiledSkillMd = $derived.by(() => {
    const slug = slugifySkillName(skillName) || 'my-skill';
    const desc = JSON.stringify(skillDescription.replace(/\r?\n+/g, ' ').trim());
    const body = skillInstructions.trim();
    return `---\nname: ${slug}\ndescription: ${desc}\n---\n\n${body}`;
  });

  function skillKey(skill: Pick<GeminiSkillInfo, 'name' | 'scope'>): string {
    return `${skill.scope}:${skill.name}`;
  }

  function slugifySkillName(raw: string): string {
    return raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, 64);
  }

  function formatTime(ts?: number): string {
    if (!ts) return '-';
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function focusForm() {
    nameInputEl?.focus();
    nameInputEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function resetForm() {
    editingExisting = false;
    skillScope = 'global';
    skillName = '';
    skillDescription = '';
    skillInstructions = '';
    formError = null;
    formNotice = null;
  }

  function openEditSkill(skill: GeminiSkillInfo) {
    editingExisting = true;
    skillScope = skill.scope;
    skillName = skill.name;
    skillDescription = skill.description;
    skillInstructions = skill.instructions;
    formError = null;
    formNotice = null;
    focusForm();
  }

  function applyTemplate(tplId: string) {
    const tpl = SKILL_TEMPLATES.find((t) => t.id === tplId);
    if (!tpl) return;
    editingExisting = false;
    skillName = tpl.name;
    skillDescription = tpl.description;
    skillInstructions = tpl.instructions;
    formError = null;
    formNotice = `Loaded "${tpl.label}" template. Adjust as needed and click Save Gemini Skill.`;
    focusForm();
  }

  function parseImportedSkillMd(raw: string, fallbackFileName: string) {
    const normalized = raw.replace(/\r\n/g, '\n');
    const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
    if (!match) {
      skillName = slugifySkillName(fallbackFileName.replace(/\.md$/i, '')) || skillName;
      skillInstructions = normalized.trim();
      return;
    }

    const frontmatter = match[1];
    const body = match[2].trim();
    const lines = frontmatter.split('\n');
    let parsedName = '';
    let parsedDesc = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const nameMatch = /^name:\s*(.+)$/.exec(line);
      if (nameMatch) {
        parsedName = nameMatch[1].trim().replace(/^["']|["']$/g, '');
        continue;
      }
      const descMatch = /^description:\s*(.*)$/.exec(line);
      if (descMatch) {
        const val = descMatch[1].trim();
        if (val === '>' || val === '>-' || val === '|' || val === '|-') {
          const blockLines: string[] = [];
          while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
            blockLines.push(lines[++i].trim());
          }
          parsedDesc = blockLines.join(' ').trim();
        } else {
          parsedDesc = val.replace(/^["']|["']$/g, '').trim();
        }
      }
    }

    skillName = slugifySkillName(parsedName || fallbackFileName.replace(/\.md$/i, ''));
    if (parsedDesc) skillDescription = parsedDesc;
    skillInstructions = body;
  }

  async function handleImportFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      editingExisting = false;
      parseImportedSkillMd(text, file.name);
      formError = null;
      formNotice = `Imported "${file.name}". Review the fields and click Save Gemini Skill.`;
    } catch {
      formError = 'Unable to read the selected markdown file.';
    } finally {
      input.value = '';
    }
  }

  async function loadSkills(initial = false) {
    if (initial) loading = true;
    else refreshing = true;
    fetchError = null;
    try {
      data = await api.listGeminiSkills();
    } catch (err) {
      fetchError = err instanceof Error ? err.message : 'Unable to load Gemini skills.';
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  async function handleReloadSession() {
    reloadingSession = true;
    actionError = null;
    actionNotice = null;
    try {
      await api.resetAntigravitySession();
      actionNotice = 'Warm Antigravity CLI session reloaded. Gemini now sees your latest skills.';
    } catch (err) {
      actionError =
        err instanceof Error ? err.message : 'Failed to reload Antigravity CLI session.';
    } finally {
      reloadingSession = false;
    }
  }

  async function handleSaveSkill(event: SubmitEvent) {
    event.preventDefault();
    formError = null;
    formNotice = null;
    actionError = null;

    const cleanName = slugifySkillName(skillName);
    if (!SKILL_NAME_RE.test(cleanName)) {
      formError =
        'Skill name must be 1 to 64 lowercase characters using letters, numbers, hyphens, or underscores.';
      return;
    }
    if (!skillDescription.trim()) {
      formError = 'Enter a description so Gemini knows when to activate this skill.';
      return;
    }
    if (!skillInstructions.trim()) {
      formError = 'Enter the step-by-step skill instructions before saving.';
      return;
    }

    submitting = true;
    try {
      data = await api.saveGeminiSkill({
        name: cleanName,
        description: skillDescription.trim(),
        instructions: skillInstructions.trim(),
        scope: skillScope
      });
      skillName = cleanName;
      editingExisting = true;
      formNotice = `Saved ${skillScope} skill "${cleanName}" (SKILL.md). Click Reload Session above so Gemini picks it up immediately.`;
    } catch (err) {
      formError = err instanceof Error ? err.message : 'Failed to save Gemini skill.';
    } finally {
      submitting = false;
    }
  }

  async function handleConfirmRemove(skill: GeminiSkillInfo) {
    const key = skillKey(skill);
    removingKey = key;
    actionError = null;
    actionNotice = null;
    try {
      data = await api.removeGeminiSkill(skill.name, skill.scope);
      confirmRemoveKey = null;
      if (editingExisting && skillName === skill.name && skillScope === skill.scope) {
        resetForm();
      }
      actionNotice = `Removed ${skill.scope} skill "${skill.name}". Click Reload Session to refresh Gemini.`;
    } catch (err) {
      actionError =
        err instanceof Error ? err.message : `Failed to remove skill "${skill.name}".`;
    } finally {
      removingKey = null;
    }
  }

  onMount(() => {
    void loadSkills(true);
  });
</script>

<section class="space-y-5" aria-label="Gemini and Antigravity Skills management">
  <div class="panel space-y-4">
    <div class="panel-header mb-0">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <BookMarked size={18} class="text-primary shrink-0" />
          <span>Gemini Skills</span>
        </h2>
        <p class="panel-desc">
          Manage modular <span class="mono">SKILL.md</span> runbooks discovered automatically by Antigravity / Gemini CLI.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          disabled={reloadingSession || !antigravityEnabled}
          onclick={handleReloadSession}
        >
          <RotateCw size={15} class={reloadingSession ? 'animate-spin' : ''} />
          <span>{reloadingSession ? 'Reloading...' : 'Reload Session'}</span>
        </button>

        <button
          type="button"
          class="btn btn-outline btn-sm min-h-11 gap-1.5"
          disabled={loading || refreshing}
          onclick={() => void loadSkills(false)}
        >
          <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>
    </div>

    {#if !antigravityEnabled}
      <div class="banner banner-warn mt-0" role="status">
        Antigravity CLI bridge is disabled. Enable it in the Antigravity CLI tab to read and write host Gemini skills.
      </div>
    {/if}

    {#if fetchError}
      <div class="banner banner-err flex flex-wrap items-center justify-between gap-3 mt-0" role="alert">
        <span>{fetchError}</span>
        <button type="button" class="btn btn-sm btn-outline min-h-11 gap-1.5" onclick={() => void loadSkills(false)}>
          <RefreshCw size={14} />
          <span>Retry</span>
        </button>
      </div>
    {/if}

    {#if data && !data.bridgeReachable && data.bridgeError && antigravityEnabled}
      <div class="banner banner-err flex flex-wrap items-center justify-between gap-3 mt-0" role="alert">
        <span>Host bridge unreachable: {data.bridgeError}</span>
        <button type="button" class="btn btn-sm btn-outline min-h-11 gap-1.5" onclick={() => void loadSkills(false)}>
          <RefreshCw size={14} />
          <span>Retry</span>
        </button>
      </div>
    {/if}

    {#if actionError}
      <div class="banner banner-err mt-0" role="alert">{actionError}</div>
    {/if}
    {#if actionNotice}
      <div class="banner banner-ok mt-0" role="status">{actionNotice}</div>
    {/if}

    {#if loading && !data}
      <div class="flex items-center gap-3 py-6 text-sm text-base-content/75">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Scanning global and workspace Gemini skills...</span>
      </div>
    {:else if data}
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/70">Discovered Skills</div>
          <div class="text-lg font-semibold mono">{skills.length}</div>
          <div class="text-xs text-base-content/65">
            {data.bridgeReachable ? 'Host bridge connected' : 'Host bridge offline'}
          </div>
        </div>

        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/70">Global Scope</div>
          <div class="text-lg font-semibold mono">{globalCount}</div>
          <div class="text-xs mono text-base-content/65 truncate" title={data.globalDir}>
            {data.globalDir || '~/.gemini/config/skills'}
          </div>
        </div>

        <div class="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1">
          <div class="text-xs font-medium text-base-content/70">Workspace Scope</div>
          <div class="text-lg font-semibold mono">{workspaceCount}</div>
          <div class="text-xs mono text-base-content/65 truncate" title={data.workspaceDir}>
            {data.workspaceDir || '.agents/skills'}
          </div>
        </div>
      </div>

      <!-- Filter & Search -->
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="join flex-wrap" role="group" aria-label="Filter skills by scope">
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${scopeFilter === 'all' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (scopeFilter = 'all')}
          >
            All ({skills.length})
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${scopeFilter === 'global' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (scopeFilter = 'global')}
          >
            Global ({globalCount})
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item ${scopeFilter === 'workspace' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (scopeFilter = 'workspace')}
          >
            Workspace ({workspaceCount})
          </button>
        </div>

        <label class="input input-bordered min-h-11 flex items-center gap-2 flex-1 min-w-48 sm:max-w-xs">
          <Search size={15} class="opacity-70 shrink-0" />
          <input
            type="text"
            class="grow bg-transparent"
            placeholder="Search skills..."
            aria-label="Search Gemini skills"
            bind:value={searchQuery}
          />
          {#if searchQuery}
            <button
              type="button"
              class="btn btn-ghost btn-xs btn-square"
              aria-label="Clear skill search"
              onclick={() => (searchQuery = '')}
            >
              <X size={14} />
            </button>
          {/if}
        </label>
      </div>

      {#if visibleSkills.length === 0}
        <div class="rounded-lg border border-dashed border-base-300 bg-base-200/30 p-5 text-sm text-base-content/75 space-y-3">
          <div class="space-y-1">
            <p class="font-medium text-base-content m-0">
              {skills.length === 0 ? 'No custom Gemini skills found yet.' : 'No skills match your current filter.'}
            </p>
            <p class="m-0">
              Add a new <span class="mono">SKILL.md</span> below so Gemini learns your custom workflows, commands, and runbooks.
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-sm min-h-11 gap-1.5" onclick={focusForm}>
            <Plus size={15} />
            <span>Create First Skill</span>
          </button>
        </div>
      {:else}
        <div class="space-y-2.5">
          {#each visibleSkills as skill (skillKey(skill))}
            {@const key = skillKey(skill)}
            {@const isConfirming = confirmRemoveKey === key}
            {@const isRemoving = removingKey === key}
            <article class="rounded-lg border border-base-300 bg-base-100 p-3.5 space-y-2">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <h3 class="m-0 text-sm font-semibold mono break-all">{skill.name}</h3>
                    <span class={`tag ${skill.scope === 'workspace' ? 'tag-tx' : ''}`}>
                      {#if skill.scope === 'workspace'}
                        <FolderGit2 size={11} />
                        <span>Workspace</span>
                      {:else}
                        <Globe size={11} />
                        <span>Global</span>
                      {/if}
                    </span>
                    {#if skill.isSymlink}
                      <span class="tag" title="Managed by external plugin symlink">
                        <Link2 size={11} />
                        <span>Plugin Symlink</span>
                      </span>
                    {/if}
                  </div>
                  <p class="m-0 text-xs text-base-content/80 break-words">
                    {skill.description || '(No description in frontmatter)'}
                  </p>
                  <div class="text-xs mono text-base-content/60 break-all">
                    {skill.filePath} · Updated {formatTime(skill.updatedAt)}
                  </div>
                </div>

                <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                  {#if !skill.isSymlink}
                    <button
                      type="button"
                      class="btn btn-sm btn-outline min-h-10 gap-1.5"
                      onclick={() => openEditSkill(skill)}
                    >
                      <Edit3 size={14} />
                      <span>Edit</span>
                    </button>

                    {#if isConfirming}
                      <button
                        type="button"
                        class="btn btn-sm btn-error min-h-10 gap-1"
                        disabled={isRemoving}
                        onclick={() => void handleConfirmRemove(skill)}
                      >
                        <Trash2 size={14} />
                        <span>{isRemoving ? 'Removing...' : 'Confirm'}</span>
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm btn-ghost min-h-10"
                        disabled={isRemoving}
                        onclick={() => (confirmRemoveKey = null)}
                      >
                        Cancel
                      </button>
                    {:else}
                      <button
                        type="button"
                        class="btn btn-sm btn-outline btn-danger min-h-10 gap-1"
                        disabled={isRemoving || !antigravityEnabled}
                        onclick={() => (confirmRemoveKey = key)}
                      >
                        <Trash2 size={14} />
                        <span>Remove</span>
                      </button>
                    {/if}
                  {/if}
                </div>
              </div>
            </article>
          {/each}
        </div>
      {/if}
    {/if}
  </div>

  <!-- Create / Edit Skill Panel -->
  <div class="panel space-y-4">
    <div class="panel-header mb-0">
      <div>
        <h3 class="panel-title flex items-center gap-2">
          <Plus size={18} class="text-primary shrink-0" />
          <span>{editingExisting ? `Edit Skill (${skillName})` : 'Add Gemini Skill'}</span>
        </h3>
        <p class="panel-desc">
          Creates <span class="mono">skills/&lt;name&gt;/SKILL.md</span> with YAML frontmatter so Gemini activates it on demand.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => importInputEl?.click()}
        >
          <Upload size={14} />
          <span>Import SKILL.md</span>
        </button>

        <button
          type="button"
          class="btn btn-sm btn-outline min-h-11 gap-1.5"
          onclick={() => (showCompiledPreview = !showCompiledPreview)}
        >
          <Eye size={14} />
          <span>{showCompiledPreview ? 'Hide SKILL.md' : 'Preview SKILL.md'}</span>
        </button>

        {#if editingExisting}
          <button type="button" class="btn btn-sm btn-ghost min-h-11" onclick={resetForm}>
            New Skill
          </button>
        {/if}

        <input
          bind:this={importInputEl}
          type="file"
          accept=".md,text/markdown,text/plain"
          hidden
          onchange={handleImportFile}
        />
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <span class="text-xs font-medium text-base-content/75">Starter Templates:</span>
      {#each SKILL_TEMPLATES as tpl (tpl.id)}
        <button
          type="button"
          class="btn btn-xs min-h-9 btn-outline"
          onclick={() => applyTemplate(tpl.id)}
        >
          {tpl.label}
        </button>
      {/each}
    </div>

    <form onsubmit={handleSaveSkill} class="form-grid two-col" autocomplete="off">
      <div class="field">
        <label for="skill-name">Skill Name (Slug)</label>
        <input
          id="skill-name"
          bind:this={nameInputEl}
          class="input input-bordered mono"
          type="text"
          placeholder="e.g. dokploy-runbook"
          bind:value={skillName}
        />
        <p class="field-hint">
          Lowercase letters, numbers, hyphens, or underscores (folder name under <span class="mono">skills/</span>).
        </p>
      </div>

      <div class="field">
        <label for="skill-scope">Install Scope</label>
        <select id="skill-scope" class="select select-bordered" bind:value={skillScope}>
          <option value="global">Global (~/.gemini/config/skills)</option>
          <option value="workspace">Workspace (.agents/skills)</option>
        </select>
        <p class="field-hint">
          Global applies across all projects; Workspace applies only inside the active host repo.
        </p>
      </div>

      <div class="field full-span">
        <label for="skill-desc">Activation Description (Frontmatter)</label>
        <input
          id="skill-desc"
          class="input input-bordered"
          type="text"
          maxlength="1000"
          placeholder="Describe what this skill does and when Gemini should activate it..."
          bind:value={skillDescription}
        />
        <p class="field-hint">
          Gemini reads this description first (progressive disclosure) to decide whether to load the full skill.
        </p>
      </div>

      <div class="field full-span">
        <label for="skill-instructions">Skill Instructions (SKILL.md Body)</label>
        <RichTextEditor
          id="skill-instructions"
          rows={7}
          placeholder="Write step-by-step procedures, commands, verification steps, and rules..."
          bind:value={skillInstructions}
        />
      </div>

      {#if showCompiledPreview}
        <div class="field full-span">
          <div class="p-3 rounded-lg bg-base-200 border border-base-300 space-y-1.5">
            <div class="text-xs font-semibold text-base-content/70">Generated SKILL.md Preview</div>
            <pre class="text-xs mono whitespace-pre-wrap break-words m-0 max-h-64 overflow-y-auto">{compiledSkillMd}</pre>
          </div>
        </div>
      {/if}

      <div class="field full-span">
        {#if formError}
          <div class="banner banner-err mt-0" role="alert">{formError}</div>
        {/if}
        {#if formNotice}
          <div class="banner banner-ok mt-0" role="status">{formNotice}</div>
        {/if}

        <div class="actions-row">
          <button
            type="submit"
            class="btn btn-primary min-h-11 gap-2"
            disabled={submitting || !antigravityEnabled}
          >
            <Save size={16} />
            <span>{submitting ? 'Saving Skill...' : editingExisting ? 'Update Gemini Skill' : 'Save Gemini Skill'}</span>
          </button>
        </div>
      </div>
    </form>
  </div>
</section>
