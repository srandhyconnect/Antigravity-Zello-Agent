<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Code2,
    Copy,
    Database,
    Eye,
    EyeOff,
    Globe,
    KeyRound,
    Lock,
    Pencil,
    Plus,
    RefreshCw,
    Save,
    Search,
    ShieldCheck,
    ShieldOff,
    Terminal,
    Trash2,
    X
  } from '@lucide/svelte';
  import type { VaultCategory, VaultEntryMasked } from '../../../shared/types.js';
  import { api } from '../lib/api.js';
  import RichTextEditor from './RichTextEditor.svelte';

  const CATEGORIES: ReadonlyArray<{ value: VaultCategory; label: string }> = [
    { value: 'ssh', label: 'SSH Server' },
    { value: 'web', label: 'Web Login' },
    { value: 'api', label: 'API / Token' },
    { value: 'database', label: 'Database' },
    { value: 'other', label: 'Other' }
  ];

  let items = $state<VaultEntryMasked[]>([]);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let searchQuery = $state('');
  let filterCategory = $state<VaultCategory | ''>('');

  let showForm = $state(false);
  let editingId = $state<number | null>(null);
  let alias = $state('');
  let aliasTouched = $state(false);
  let name = $state('');
  let category = $state<VaultCategory>('ssh');
  let host = $state('');
  let port = $state('');
  let username = $state('');
  let secret = $state('');
  let replaceSecret = $state(true);
  let revealSecret = $state(false);
  let privateKey = $state('');
  let replacePrivateKey = $state(true);
  let tags = $state('');
  let notes = $state('');
  let allowAgentUse = $state(true);

  let existingSecretMasked = $state('');
  let existingKeyMasked = $state('');

  let saving = $state(false);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);
  let deleteTarget = $state<VaultEntryMasked | null>(null);
  let deleting = $state(false);
  let copiedAlias = $state<string | null>(null);

  function slugifyAlias(input: string): string {
    return input
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
  }

  function handleNameInput() {
    if (editingId === null && !aliasTouched) {
      alias = slugifyAlias(name);
    }
  }

  function categoryLabel(cat: VaultCategory): string {
    return CATEGORIES.find((c) => c.value === cat)?.label ?? 'Other';
  }

  function formatTimestamp(ts: number | null): string {
    if (!ts) return 'Never used';
    return new Date(ts).toLocaleString();
  }

  async function loadVault() {
    loading = true;
    error = null;
    try {
      const res = await api.listVault(searchQuery, filterCategory);
      items = res.items;
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to load credential vault.';
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void loadVault();
  });

  function openCreateForm() {
    editingId = null;
    alias = '';
    aliasTouched = false;
    name = '';
    category = 'ssh';
    host = '';
    port = '22';
    username = '';
    secret = '';
    replaceSecret = true;
    revealSecret = false;
    privateKey = '';
    replacePrivateKey = true;
    existingSecretMasked = '';
    existingKeyMasked = '';
    tags = '';
    notes = '';
    allowAgentUse = true;
    feedback = null;
    showForm = true;
  }

  function openEditForm(item: VaultEntryMasked) {
    editingId = item.id;
    alias = item.alias;
    aliasTouched = true;
    name = item.name;
    category = item.category;
    host = item.host;
    port = item.port ? String(item.port) : '';
    username = item.username;
    secret = '';
    replaceSecret = !item.secret.configured;
    revealSecret = false;
    privateKey = '';
    replacePrivateKey = !item.privateKey.configured;
    existingSecretMasked = item.secret.masked;
    existingKeyMasked = item.privateKey.masked;
    tags = item.tags;
    notes = item.notes;
    allowAgentUse = item.allowAgentUse;
    feedback = null;
    showForm = true;
  }

  function closeForm() {
    showForm = false;
    editingId = null;
    secret = '';
    privateKey = '';
    revealSecret = false;
  }

  function handleCategoryChange(event: Event) {
    const next = (event.currentTarget as HTMLSelectElement).value as VaultCategory;
    category = next;
    if (editingId === null) {
      if (next === 'ssh' && !port) port = '22';
      else if (next !== 'ssh' && port === '22') port = '';
    }
  }

  async function copyAlias(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      copiedAlias = value;
      setTimeout(() => {
        if (copiedAlias === value) copiedAlias = null;
      }, 1800);
    } catch {
      // Ignore clipboard failures
    }
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault();
    feedback = null;

    const cleanAlias = slugifyAlias(alias);
    if (!cleanAlias || cleanAlias.length < 2) {
      feedback = { kind: 'err', text: 'Enter a valid alias (at least 2 lowercase letters/numbers).' };
      return;
    }
    if (!name.trim()) {
      feedback = { kind: 'err', text: 'Enter a display name for this credential.' };
      return;
    }

    const parsedPort = port.trim() ? Number(port.trim()) : null;
    if (parsedPort !== null && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
      feedback = { kind: 'err', text: 'Port must be a number between 1 and 65535.' };
      return;
    }

    const payload: Record<string, unknown> = {
      alias: cleanAlias,
      name: name.trim(),
      category,
      host: host.trim(),
      port: parsedPort,
      username: username.trim(),
      notes: notes.trim(),
      tags: tags.trim(),
      allowAgentUse
    };

    if (editingId === null || replaceSecret) {
      payload.secret = secret;
    }
    if (editingId === null || replacePrivateKey) {
      payload.privateKey = privateKey;
    }

    saving = true;
    try {
      if (editingId === null) {
        await api.createVaultEntry(payload);
        feedback = { kind: 'ok', text: `Credential "${cleanAlias}" encrypted and saved to vault.` };
      } else {
        await api.updateVaultEntry(editingId, payload);
        feedback = { kind: 'ok', text: `Credential "${cleanAlias}" updated.` };
      }
      closeForm();
      await loadVault();
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save credential.'
      };
    } finally {
      saving = false;
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    deleting = true;
    feedback = null;
    try {
      await api.deleteVaultEntry(deleteTarget.id);
      feedback = { kind: 'ok', text: `Deleted credential "${deleteTarget.alias}".` };
      deleteTarget = null;
      await loadVault();
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete credential.'
      };
    } finally {
      deleting = false;
    }
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && deleteTarget) {
      deleteTarget = null;
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div class="space-y-4">
  <section class="panel" aria-label="Credential Vault">
    <div class="panel-header">
      <div>
        <h2 class="panel-title flex items-center gap-2">
          <KeyRound size={18} class="text-primary shrink-0" />
          <span>Credential Vault</span>
        </h2>
        <p class="panel-desc">
          Encrypted storage for SSH, web logins, API tokens, and databases with zero-exposure agent broker access.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn btn-compact btn-outline gap-1.5" onclick={loadVault} disabled={loading}>
          <RefreshCw size={14} />
          <span>Refresh</span>
        </button>
        <button type="button" class="btn btn-compact btn-primary gap-1.5" onclick={openCreateForm}>
          <Plus size={15} />
          <span>Add Credential</span>
        </button>
      </div>
    </div>

    <div class="alert bg-base-200 border border-base-300 text-xs mb-4 py-2.5">
      <Lock size={16} class="text-primary shrink-0" />
      <span>
        Secrets are encrypted at rest with <strong class="mono">AES-256-GCM</strong> and never displayed after saving.
        Antigravity CLI sees only aliases via <span class="mono">agy-vault.ts list</span> and injects secrets inside the host broker (<span class="mono">ssh</span> / <span class="mono">http</span> / <span class="mono">exec</span>) with stdout redaction.
      </span>
    </div>

    {#if feedback && !showForm}
      <div class={`banner mb-4 ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
        {feedback.text}
      </div>
    {/if}

    {#if showForm}
      <form onsubmit={handleSave} class="p-4 rounded-xl bg-base-200/70 border border-base-300 mb-5 space-y-4" autocomplete="off">
        <div class="flex items-center justify-between gap-2 pb-2 border-b border-base-300">
          <h3 class="font-semibold text-base m-0">
            {editingId === null ? 'Add Vault Credential' : `Edit Credential (${alias})`}
          </h3>
          <button type="button" class="btn btn-ghost btn-xs btn-square" onclick={closeForm} aria-label="Close form">
            <X size={16} />
          </button>
        </div>

        <div class="form-grid two-col">
          <div class="field">
            <label for="vault-name">Display Name</label>
            <input
              id="vault-name"
              class="input input-bordered"
              type="text"
              placeholder="Production Dokploy Server"
              bind:value={name}
              oninput={handleNameInput}
            />
          </div>

          <div class="field">
            <label for="vault-alias">Broker Alias (Unique Slug)</label>
            <input
              id="vault-alias"
              class="input input-bordered mono"
              type="text"
              placeholder="prod-dokploy-ssh"
              bind:value={alias}
              oninput={() => (aliasTouched = true)}
            />
            <p class="field-hint">Referenced by agent commands, e.g. <span class="mono">agy-vault.ts ssh {alias || 'alias'}</span>.</p>
          </div>

          <div class="field">
            <label for="vault-category">Category</label>
            <select id="vault-category" class="select select-bordered" value={category} onchange={handleCategoryChange}>
              {#each CATEGORIES as cat (cat.value)}
                <option value={cat.value}>{cat.label}</option>
              {/each}
            </select>
          </div>

          <div class="field">
            <label for="vault-username">Username / Account Email</label>
            <input
              id="vault-username"
              class="input input-bordered mono"
              type="text"
              placeholder="root or admin@example.com"
              bind:value={username}
            />
          </div>

          <div class="field">
            <label for="vault-host">Host / Login URL</label>
            <input
              id="vault-host"
              class="input input-bordered mono"
              type="text"
              placeholder={category === 'ssh' ? '192.168.100.210' : 'https://panel.example.com'}
              bind:value={host}
            />
          </div>

          <div class="field">
            <label for="vault-port">Port (Optional)</label>
            <input
              id="vault-port"
              class="input input-bordered mono"
              type="number"
              min="1"
              max="65535"
              placeholder={category === 'ssh' ? '22' : '443'}
              bind:value={port}
            />
          </div>

          <div class="field full-span">
            <label for="vault-secret">Password / API Token</label>
            {#if editingId !== null && existingSecretMasked && !replaceSecret}
              <div class="secret-box">
                <span class="mono">Saved: {existingSecretMasked}</span>
                <button
                  type="button"
                  class="btn btn-compact btn-outline"
                  onclick={() => {
                    replaceSecret = true;
                    revealSecret = false;
                  }}
                >
                  Replace Secret
                </button>
              </div>
            {:else}
              <div class="secret-input-row">
                <input
                  id="vault-secret"
                  name="vault_entry_secret"
                  class="input input-bordered mono"
                  type={revealSecret ? 'text' : 'password'}
                  autocomplete="new-password"
                  data-1p-ignore
                  data-lpignore="true"
                  placeholder="Password or bearer token"
                  bind:value={secret}
                />
                <button
                  type="button"
                  class="btn btn-outline btn-compact gap-1.5"
                  onclick={() => (revealSecret = !revealSecret)}
                >
                  {#if revealSecret}
                    <EyeOff size={15} />
                    <span>Hide</span>
                  {:else}
                    <Eye size={15} />
                    <span>Show</span>
                  {/if}
                </button>
              </div>
              {#if editingId !== null && existingSecretMasked}
                <button
                  type="button"
                  class="btn btn-compact btn-ghost self-start"
                  onclick={() => {
                    replaceSecret = false;
                    secret = '';
                  }}
                >
                  Keep Saved Secret
                </button>
              {/if}
            {/if}
          </div>

          {#if category === 'ssh' || category === 'other'}
            <div class="field full-span">
              <label for="vault-private-key">SSH Private Key PEM (Optional)</label>
              {#if editingId !== null && existingKeyMasked && !replacePrivateKey}
                <div class="secret-box">
                  <span class="mono">Saved: {existingKeyMasked}</span>
                  <button
                    type="button"
                    class="btn btn-compact btn-outline"
                    onclick={() => (replacePrivateKey = true)}
                  >
                    Replace Private Key
                  </button>
                </div>
              {:else}
                <textarea
                  id="vault-private-key"
                  class="textarea textarea-bordered mono text-xs"
                  rows="4"
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  bind:value={privateKey}
                ></textarea>
                {#if editingId !== null && existingKeyMasked}
                  <button
                    type="button"
                    class="btn btn-compact btn-ghost self-start"
                    onclick={() => {
                      replacePrivateKey = false;
                      privateKey = '';
                    }}
                  >
                    Keep Saved Private Key
                  </button>
                {/if}
              {/if}
            </div>
          {/if}

          <div class="field full-span">
            <label for="vault-tags">Tags (Comma-separated)</label>
            <input
              id="vault-tags"
              class="input input-bordered"
              type="text"
              placeholder="production, dokploy, linux"
              bind:value={tags}
            />
          </div>

          <div class="field full-span">
            <label for="vault-notes">Notes (Visible to Agent Metadata)</label>
            <RichTextEditor
              id="vault-notes"
              rows={3}
              placeholder="Server context, runbook hints, or environment details (never store passwords in notes)"
              bind:value={notes}
            />
          </div>

          <div class="field full-span">
            <label class="checkbox-row">
              <input type="checkbox" class="toggle toggle-success toggle-sm" bind:checked={allowAgentUse} />
              <span>Allow Antigravity CLI zero-exposure broker to use this credential by alias</span>
            </label>
          </div>
        </div>

        {#if feedback}
          <div class={`banner ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
            {feedback.text}
          </div>
        {/if}

        <div class="actions-row">
          <button type="submit" class="btn btn-primary gap-2" disabled={saving}>
            <Save size={16} />
            <span>{saving ? 'Encrypting & Saving...' : editingId === null ? 'Save to Vault' : 'Update Credential'}</span>
          </button>
          <button type="button" class="btn btn-ghost" onclick={closeForm} disabled={saving}>
            Cancel
          </button>
        </div>
      </form>
    {/if}

    <div class="flex flex-col sm:flex-row gap-2.5 mb-4">
      <label class="input input-bordered flex items-center gap-2 flex-1">
        <Search size={16} class="opacity-60 shrink-0" />
        <input
          type="text"
          class="grow bg-transparent"
          placeholder="Search alias, name, host, username, or tag..."
          bind:value={searchQuery}
          oninput={() => void loadVault()}
        />
      </label>

      <select
        class="select select-bordered sm:w-44"
        aria-label="Filter by credential category"
        bind:value={filterCategory}
        onchange={() => void loadVault()}
      >
        <option value="">All Categories</option>
        {#each CATEGORIES as cat (cat.value)}
          <option value={cat.value}>{cat.label}</option>
        {/each}
      </select>
    </div>

    {#if loading && items.length === 0}
      <div class="flex items-center gap-2.5 p-5 rounded-lg border border-dashed border-base-300 text-sm text-base-content/70">
        <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
        <span>Loading encrypted credentials...</span>
      </div>
    {:else if error}
      <div class="banner banner-err" role="alert">{error}</div>
    {:else if items.length === 0}
      <div class="p-6 rounded-lg border border-dashed border-base-300 text-center space-y-2">
        <p class="m-0 text-sm text-base-content/70">
          No credentials stored yet. Add your SSH hosts, web accounts, or API tokens to let the broker inject them securely.
        </p>
        <button type="button" class="btn btn-sm btn-primary gap-1.5" onclick={openCreateForm}>
          <Plus size={14} />
          <span>Add First Credential</span>
        </button>
      </div>
    {:else}
      <div class="space-y-2.5">
        {#each items as item (item.id)}
          <article class="p-3.5 rounded-xl border border-base-300 bg-base-200/40 flex flex-col gap-2">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                <div class="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  {#if item.category === 'ssh'}
                    <Terminal size={17} />
                  {:else if item.category === 'web'}
                    <Globe size={17} />
                  {:else if item.category === 'api'}
                    <Code2 size={17} />
                  {:else if item.category === 'database'}
                    <Database size={17} />
                  {:else}
                    <KeyRound size={17} />
                  {/if}
                </div>
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2">
                    <h3 class="m-0 text-sm font-semibold">{item.name}</h3>
                    <button
                      type="button"
                      class="badge badge-sm badge-outline mono gap-1 cursor-pointer"
                      onclick={() => copyAlias(item.alias)}
                      title="Copy broker alias"
                    >
                      <span>{item.alias}</span>
                      <Copy size={11} />
                      {#if copiedAlias === item.alias}
                        <span class="text-success">Copied</span>
                      {/if}
                    </button>
                    <span class="badge badge-xs badge-ghost">{categoryLabel(item.category)}</span>
                  </div>
                  <div class="text-xs text-base-content/70 mono mt-0.5 break-all">
                    {#if item.username}{item.username}@{/if}{item.host || '(no host)'}{#if item.port}:{item.port}{/if}
                  </div>
                </div>
              </div>

              <div class="flex items-center gap-1.5 shrink-0">
                {#if item.allowAgentUse}
                  <span class="badge badge-sm badge-success gap-1">
                    <ShieldCheck size={12} />
                    <span>Agent Allowed</span>
                  </span>
                {:else}
                  <span class="badge badge-sm badge-ghost gap-1">
                    <ShieldOff size={12} />
                    <span>Manual Only</span>
                  </span>
                {/if}

                <button
                  type="button"
                  class="btn btn-ghost btn-sm btn-square min-h-10 min-w-10"
                  onclick={() => openEditForm(item)}
                  aria-label={`Edit ${item.name}`}
                >
                  <Pencil size={15} />
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm btn-square min-h-10 min-w-10 text-error"
                  onclick={() => (deleteTarget = item)}
                  aria-label={`Delete ${item.name}`}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-3 text-xs text-base-content/65">
              <span class="mono">Secret: {item.secret.configured ? item.secret.masked : 'Not set'}</span>
              {#if item.privateKey.configured}
                <span class="mono">Key: {item.privateKey.masked}</span>
              {/if}
              <span class="ml-auto">Last broker use: {formatTimestamp(item.lastUsedAt)}</span>
            </div>

            {#if item.notes || item.tags}
              <div class="text-xs text-base-content/70 flex flex-wrap items-center gap-2">
                {#if item.notes}<span>{item.notes}</span>{/if}
                {#if item.tags}
                  <span class="mono opacity-75">[{item.tags}]</span>
                {/if}
              </div>
            {/if}
          </article>
        {/each}
      </div>
    {/if}
  </section>
</div>

{#if deleteTarget}
  <div class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="delete-vault-title">
    <div class="modal-box border border-base-300">
      <h3 id="delete-vault-title" class="font-semibold text-base m-0">Delete Vault Credential</h3>
      <p class="py-3 text-sm text-base-content/80">
        Permanently delete <strong class="mono">{deleteTarget.alias}</strong> ({deleteTarget.name})? Any agent broker call using this alias will immediately fail.
      </p>
      <div class="modal-action">
        <button type="button" class="btn btn-ghost btn-sm" onclick={() => (deleteTarget = null)} disabled={deleting}>
          Cancel
        </button>
        <button type="button" class="btn btn-error btn-sm gap-1.5" onclick={confirmDelete} disabled={deleting}>
          <Trash2 size={14} />
          <span>{deleting ? 'Deleting...' : 'Delete Credential'}</span>
        </button>
      </div>
    </div>
    <button
      type="button"
      class="modal-backdrop"
      aria-label="Close confirmation dialog"
      onclick={() => (deleteTarget = null)}
    ></button>
  </div>
{/if}
