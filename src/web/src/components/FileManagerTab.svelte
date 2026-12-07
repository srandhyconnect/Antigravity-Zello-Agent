<script lang="ts">
  import { onMount } from 'svelte';
  import {
    ArrowUp,
    Bot,
    ChevronRight,
    Download,
    Eye,
    File as FileIcon,
    FileAudio,
    FileCode2,
    FileImage,
    FileText,
    FileVideo,
    Folder,
    FolderInput,
    FolderOpen,
    FolderPlus,
    HardDrive,
    MessageSquare,
    RefreshCw,
    Search,
    Send,
    Trash2,
    Upload,
    X
  } from '@lucide/svelte';
  import type { FileManagerListResponse, ManagedFileEntry } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    whatsappConnected?: boolean;
  }

  let { whatsappConnected = false }: Props = $props();

  let currentPath = $state('');
  let searchQuery = $state('');
  let data = $state<FileManagerListResponse | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let fetchError = $state<string | null>(null);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  let uploading = $state(false);
  let dragOver = $state(false);
  let fileInputEl: HTMLInputElement | null = $state(null);

  // Create folder state
  let showNewFolder = $state(false);
  let newFolderName = $state('');
  let creatingFolder = $state(false);

  // Move / rename modal state
  let moveTarget = $state<ManagedFileEntry | null>(null);
  let moveDestFolder = $state('');
  let moveNewName = $state('');
  let moving = $state(false);

  // Delete confirmation modal state
  let deleteTarget = $state<ManagedFileEntry | null>(null);
  let deleting = $state(false);

  // Preview modal state
  let previewTarget = $state<ManagedFileEntry | null>(null);
  let previewText = $state<string | null>(null);
  let previewLoading = $state(false);
  let previewError = $state<string | null>(null);

  // Send to WhatsApp modal state
  let sendTarget = $state<ManagedFileEntry | null>(null);
  let sendCaption = $state('');
  let sendingWa = $state(false);

  const breadcrumbs = $derived(currentPath ? currentPath.split('/') : []);
  const entries = $derived(data?.entries ?? []);
  const folders = $derived(data?.folders ?? ['']);
  const uploadDestFolder = $derived(currentPath || 'uploads');

  const QUICK_FOLDERS = [
    { path: '', label: 'All Folders', hint: 'Root' },
    { path: 'whatsapp-inbox', label: 'WhatsApp Inbox', hint: 'Received from WA' },
    { path: 'bot-outputs', label: 'Bot Outputs', hint: 'Created by Bot' },
    { path: 'uploads', label: 'Uploads', hint: 'Manual Uploads' }
  ] as const;

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(ts: number): string {
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function isTextPreviewable(entry: ManagedFileEntry): boolean {
    if (entry.kind !== 'file' || entry.sizeBytes > 256 * 1024) return false;
    const m = entry.mimeType.toLowerCase();
    return (
      m.startsWith('text/') ||
      m.includes('json') ||
      m.includes('xml') ||
      m.includes('yaml') ||
      m.includes('javascript') ||
      m.includes('typescript')
    );
  }

  function isImagePreviewable(entry: ManagedFileEntry): boolean {
    return (
      entry.kind === 'file' &&
      entry.mimeType.toLowerCase().startsWith('image/') &&
      !entry.mimeType.toLowerCase().includes('svg')
    );
  }

  function isAudioPreviewable(entry: ManagedFileEntry): boolean {
    return entry.kind === 'file' && entry.mimeType.toLowerCase().startsWith('audio/');
  }

  function canPreview(entry: ManagedFileEntry): boolean {
    return isTextPreviewable(entry) || isImagePreviewable(entry) || isAudioPreviewable(entry);
  }

  function fileIconKind(entry: ManagedFileEntry): 'folder' | 'image' | 'audio' | 'video' | 'code' | 'text' | 'file' {
    if (entry.kind === 'folder') return 'folder';
    const m = entry.mimeType.toLowerCase();
    if (m.startsWith('image/')) return 'image';
    if (m.startsWith('audio/')) return 'audio';
    if (m.startsWith('video/')) return 'video';
    if (m.includes('json') || m.includes('javascript') || m.includes('typescript') || m.includes('python') || m.includes('shell')) {
      return 'code';
    }
    if (m.startsWith('text/') || m.includes('pdf')) return 'text';
    return 'file';
  }

  async function loadFiles(targetPath = currentPath, initial = false) {
    if (initial) loading = true;
    else refreshing = true;
    fetchError = null;
    try {
      const res = await api.listFiles(targetPath, searchQuery);
      data = res;
      currentPath = res.currentPath;
    } catch (err) {
      fetchError = err instanceof Error ? err.message : 'Failed to load files.';
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  function navigateTo(nextPath: string) {
    feedback = null;
    void loadFiles(nextPath, false);
  }

  function navigateUp() {
    if (!currentPath) return;
    const parts = currentPath.split('/');
    parts.pop();
    navigateTo(parts.join('/'));
  }

  async function handleUploadList(fileList: FileList | File[]) {
    const files = Array.from(fileList).filter((f) => f.size > 0);
    if (files.length === 0) return;

    uploading = true;
    feedback = null;
    try {
      const dest = uploadDestFolder;
      const res = await api.uploadFiles(dest, files);
      data = res.list;
      currentPath = res.list.currentPath;
      const names = res.uploaded.map((u) => u.name).join(', ');
      feedback = {
        kind: 'ok',
        text: `Uploaded ${res.uploaded.length} ${res.uploaded.length === 1 ? 'file' : 'files'} to /${dest}: ${names}`
      };
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Upload failed.'
      };
    } finally {
      uploading = false;
      dragOver = false;
      if (fileInputEl) fileInputEl.value = '';
    }
  }

  function handleFileInputChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      void handleUploadList(input.files);
    }
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    dragOver = false;
    if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
      void handleUploadList(event.dataTransfer.files);
    }
  }

  async function handleCreateFolder(event: SubmitEvent) {
    event.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) {
      feedback = { kind: 'err', text: 'Enter a folder name first.' };
      return;
    }
    creatingFolder = true;
    feedback = null;
    try {
      const res = await api.createFolder(currentPath, clean);
      newFolderName = '';
      showNewFolder = false;
      feedback = { kind: 'ok', text: `Created folder "${res.folder.path}".` };
      await loadFiles(currentPath, false);
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to create folder.'
      };
    } finally {
      creatingFolder = false;
    }
  }

  function openMoveModal(entry: ManagedFileEntry) {
    moveTarget = entry;
    const parts = entry.path.split('/');
    moveNewName = parts.pop() || entry.name;
    moveDestFolder = parts.join('/');
    feedback = null;
  }

  async function confirmMove(event: SubmitEvent) {
    event.preventDefault();
    if (!moveTarget) return;
    const cleanName = moveNewName.trim();
    if (!cleanName) {
      feedback = { kind: 'err', text: 'Enter a valid destination name.' };
      return;
    }
    const destinationPath = moveDestFolder ? `${moveDestFolder}/${cleanName}` : cleanName;
    moving = true;
    feedback = null;
    try {
      const res = await api.moveFile(moveTarget.path, destinationPath);
      const fromPath = moveTarget.path;
      moveTarget = null;
      feedback = { kind: 'ok', text: `Moved "${fromPath}" to "${res.entry.path}".` };
      await loadFiles(currentPath, false);
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to move or rename item.'
      };
    } finally {
      moving = false;
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    deleting = true;
    feedback = null;
    try {
      const target = deleteTarget;
      await api.deleteFile(target.path);
      deleteTarget = null;
      feedback = { kind: 'ok', text: `Deleted "${target.path}".` };
      await loadFiles(currentPath, false);
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete item.'
      };
    } finally {
      deleting = false;
    }
  }

  async function openPreview(entry: ManagedFileEntry) {
    previewTarget = entry;
    previewText = null;
    previewError = null;
    if (isTextPreviewable(entry)) {
      previewLoading = true;
      try {
        const res = await fetch(api.fileDownloadUrl(entry.path, true), { credentials: 'include' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        previewText = await res.text();
      } catch (err) {
        previewError = err instanceof Error ? err.message : 'Unable to load file preview.';
      } finally {
        previewLoading = false;
      }
    }
  }

  function openSendToWa(entry: ManagedFileEntry) {
    sendTarget = entry;
    sendCaption = '';
    feedback = null;
  }

  async function confirmSendToWa(event: SubmitEvent) {
    event.preventDefault();
    if (!sendTarget) return;
    sendingWa = true;
    feedback = null;
    try {
      const res = await api.sendFileToWhatsApp(sendTarget.path, sendCaption.trim() || undefined);
      sendTarget = null;
      feedback = {
        kind: 'ok',
        text: `Sent "${res.fileName}" to WhatsApp (${res.targetJid}).`
      };
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to send file to WhatsApp.'
      };
    } finally {
      sendingWa = false;
    }
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    if (moveTarget) moveTarget = null;
    else if (deleteTarget) deleteTarget = null;
    else if (previewTarget) previewTarget = null;
    else if (sendTarget) sendTarget = null;
  }

  onMount(() => {
    void loadFiles('', true);
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<section class="panel space-y-4" aria-label="Managed file explorer">
  <div class="panel-header mb-0">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <FolderOpen size={18} class="text-primary shrink-0" />
        <span>File Manager</span>
      </h2>
      <p class="panel-desc">
        Browse, upload, move, rename, preview, and delete files received via WhatsApp or created by the bot.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      {#if data}
        <span class="tag mono">
          <HardDrive size={12} />
          <span>{data.totalFiles} {data.totalFiles === 1 ? 'file' : 'files'} / {formatBytes(data.totalBytes)}</span>
        </span>
      {/if}

      <button
        type="button"
        class="btn btn-sm btn-outline min-h-11 gap-1.5"
        onclick={() => (showNewFolder = !showNewFolder)}
      >
        <FolderPlus size={15} />
        <span>New Folder</span>
      </button>

      <button
        type="button"
        class="btn btn-sm btn-primary min-h-11 gap-1.5"
        disabled={uploading}
        onclick={() => fileInputEl?.click()}
      >
        <Upload size={15} />
        <span>{uploading ? 'Uploading...' : 'Upload Files'}</span>
      </button>

      <button
        type="button"
        class="btn btn-sm btn-outline min-h-11 btn-square"
        aria-label="Refresh files"
        title="Refresh file list"
        disabled={loading || refreshing}
        onclick={() => void loadFiles(currentPath, false)}
      >
        <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
      </button>

      <input
        bind:this={fileInputEl}
        type="file"
        multiple
        hidden
        onchange={handleFileInputChange}
      />
    </div>
  </div>

  <!-- Quick Folder Shortcuts -->
  <div class="quick-folders" role="navigation" aria-label="Quick folders">
    {#each QUICK_FOLDERS as qf (qf.path)}
      {@const isCurrent = currentPath === qf.path || (qf.path !== '' && currentPath.startsWith(`${qf.path}/`))}
      <button
        type="button"
        class="quick-folder-btn"
        class:quick-folder-active={isCurrent}
        onclick={() => navigateTo(qf.path)}
      >
        {#if qf.path === 'whatsapp-inbox'}
          <MessageSquare size={14} class="shrink-0" />
        {:else if qf.path === 'bot-outputs'}
          <Bot size={14} class="shrink-0" />
        {:else if qf.path === 'uploads'}
          <Upload size={14} class="shrink-0" />
        {:else}
          <FolderOpen size={14} class="shrink-0" />
        {/if}
        <span>{qf.label}</span>
      </button>
    {/each}
  </div>

  <!-- Breadcrumb & Search Row -->
  <div class="nav-search-row">
    <div class="breadcrumb-bar" aria-label="Current folder path">
      <button
        type="button"
        class="btn btn-ghost btn-xs min-h-9 px-2 gap-1"
        disabled={!currentPath}
        onclick={navigateUp}
        aria-label="Go to parent folder"
      >
        <ArrowUp size={14} />
        <span>Up</span>
      </button>

      <span class="crumb-sep" aria-hidden="true">|</span>

      <button
        type="button"
        class="crumb-link mono"
        onclick={() => navigateTo('')}
      >
        /
      </button>

      {#each breadcrumbs as part, idx (`${idx}-${part}`)}
        {@const target = breadcrumbs.slice(0, idx + 1).join('/')}
        <ChevronRight size={13} class="opacity-55 shrink-0" />
        <button
          type="button"
          class="crumb-link mono"
          onclick={() => navigateTo(target)}
        >
          {part}
        </button>
      {/each}
    </div>

    <label class="input input-bordered min-h-11 flex items-center gap-2 flex-1 sm:max-w-xs">
      <Search size={15} class="opacity-70 shrink-0" />
      <input
        type="text"
        class="grow bg-transparent"
        placeholder="Search files in folder..."
        aria-label="Search files"
        bind:value={searchQuery}
        oninput={() => void loadFiles(currentPath, false)}
      />
      {#if searchQuery}
        <button
          type="button"
          class="btn btn-ghost btn-xs btn-square"
          aria-label="Clear search"
          onclick={() => {
            searchQuery = '';
            void loadFiles(currentPath, false);
          }}
        >
          <X size={14} />
        </button>
      {/if}
    </label>
  </div>

  <!-- Inline New Folder Form -->
  {#if showNewFolder}
    <form onsubmit={handleCreateFolder} class="inline-folder-form">
      <label for="new-folder-name" class="text-xs font-medium shrink-0">
        Create in <span class="mono">/{currentPath || ''}</span>:
      </label>
      <input
        id="new-folder-name"
        class="input input-bordered input-sm min-h-11 flex-1 min-w-44 mono"
        type="text"
        placeholder="e.g. invoices-2026"
        bind:value={newFolderName}
      />
      <button type="submit" class="btn btn-primary btn-sm min-h-11 gap-1.5" disabled={creatingFolder}>
        <FolderPlus size={14} />
        <span>{creatingFolder ? 'Creating...' : 'Create Folder'}</span>
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-sm min-h-11"
        onclick={() => {
          showNewFolder = false;
          newFolderName = '';
        }}
      >
        Cancel
      </button>
    </form>
  {/if}

  <!-- Drag-and-drop upload strip -->
  <div
    class="dropzone"
    class:dropzone-active={dragOver}
    role="region"
    aria-label="File upload dropzone"
    ondragover={(e) => {
      e.preventDefault();
      dragOver = true;
    }}
    ondragleave={() => (dragOver = false)}
    ondrop={handleDrop}
  >
    <Upload size={16} class="shrink-0 opacity-75" />
    <span class="text-xs sm:text-sm">
      Drop files here to upload into <strong class="mono">/{uploadDestFolder}</strong> (max 25 MB per file), or click <strong>Upload Files</strong>.
    </span>
  </div>

  {#if feedback}
    <div class={`banner mt-0 ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
      {feedback.text}
    </div>
  {/if}

  {#if fetchError}
    <div class="banner banner-err flex flex-wrap items-center justify-between gap-3 mt-0" role="alert">
      <span>{fetchError}</span>
      <button type="button" class="btn btn-sm btn-outline min-h-11 gap-1.5" onclick={() => void loadFiles(currentPath, false)}>
        <RefreshCw size={14} />
        <span>Retry</span>
      </button>
    </div>
  {:else if loading && !data}
    <div class="fm-state">
      <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
      <span>Loading files from persistent storage...</span>
    </div>
  {:else if entries.length === 0}
    <div class="fm-empty">
      {#if searchQuery.trim()}
        <p class="m-0 font-medium text-base-content">No files or folders match "{searchQuery.trim()}".</p>
        <p class="m-0">Clear the search filter or check another folder.</p>
      {:else}
        <p class="m-0 font-medium text-base-content">Folder <span class="mono">/{currentPath || ''}</span> is empty.</p>
        <p class="m-0">
          {#if currentPath === 'whatsapp-inbox'}
            Files sent by authorized contacts via WhatsApp will appear here automatically.
          {:else if currentPath === 'bot-outputs'}
            Files generated or sent by the Radio Coordinator will be archived here automatically.
          {:else}
            Drag files above or click Upload Files to add documents, images, or audio clips.
          {/if}
        </p>
      {/if}
    </div>
  {:else}
    <ul class="file-list">
      {#each entries as entry (entry.path)}
        {@const iconKind = fileIconKind(entry)}
        <li class="file-row">
          <div class="file-main">
            <div class="file-icon" class:file-icon-folder={entry.kind === 'folder'} aria-hidden="true">
              {#if iconKind === 'folder'}
                <Folder size={17} />
              {:else if iconKind === 'image'}
                <FileImage size={17} />
              {:else if iconKind === 'audio'}
                <FileAudio size={17} />
              {:else if iconKind === 'video'}
                <FileVideo size={17} />
              {:else if iconKind === 'code'}
                <FileCode2 size={17} />
              {:else if iconKind === 'text'}
                <FileText size={17} />
              {:else}
                <FileIcon size={17} />
              {/if}
            </div>

            <div class="file-meta">
              {#if entry.kind === 'folder'}
                <button
                  type="button"
                  class="file-name-btn"
                  onclick={() => navigateTo(entry.path)}
                >
                  {entry.name}
                </button>
              {:else}
                <div class="file-name">{entry.name}</div>
              {/if}

              <div class="file-sub mono">
                {#if searchQuery.trim()}
                  <span class="truncate">/{entry.path}</span>
                {/if}
                <span>{entry.kind === 'folder' ? 'Folder' : formatBytes(entry.sizeBytes)}</span>
                <span>{formatTime(entry.modifiedAt)}</span>
              </div>
            </div>
          </div>

          <div class="file-actions">
            {#if entry.kind === 'folder'}
              <button
                type="button"
                class="btn btn-sm btn-outline min-h-10 gap-1"
                onclick={() => navigateTo(entry.path)}
              >
                <FolderOpen size={14} />
                <span>Open</span>
              </button>
            {:else}
              {#if canPreview(entry)}
                <button
                  type="button"
                  class="btn btn-sm btn-ghost min-h-10 gap-1"
                  title="Preview file"
                  onclick={() => void openPreview(entry)}
                >
                  <Eye size={14} />
                  <span class="hidden sm:inline">Preview</span>
                </button>
              {/if}

              <a
                href={api.fileDownloadUrl(entry.path)}
                class="btn btn-sm btn-ghost min-h-10 gap-1"
                download={entry.name}
                title="Download file"
              >
                <Download size={14} />
                <span class="hidden sm:inline">Download</span>
              </a>

              <button
                type="button"
                class="btn btn-sm btn-outline min-h-10 gap-1"
                disabled={!whatsappConnected}
                title={whatsappConnected
                  ? 'Send this file to authorized WhatsApp chat'
                  : 'Connect WhatsApp to send files'}
                onclick={() => openSendToWa(entry)}
              >
                <Send size={13} />
                <span class="hidden md:inline">Send WA</span>
              </button>
            {/if}

            <button
              type="button"
              class="btn btn-sm btn-ghost min-h-10 gap-1"
              title="Move or rename"
              onclick={() => openMoveModal(entry)}
            >
              <FolderInput size={14} />
              <span class="hidden md:inline">Move</span>
            </button>

            <button
              type="button"
              class="btn btn-sm btn-ghost btn-square min-h-10 min-w-10 text-error"
              aria-label={`Delete ${entry.name}`}
              title={`Delete ${entry.name}`}
              onclick={() => (deleteTarget = entry)}
            >
              <Trash2 size={15} />
            </button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<!-- Move / Rename Modal -->
{#if moveTarget}
  <div class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="move-file-title">
    <div class="modal-box border border-base-300 space-y-4">
      <div class="flex items-center justify-between gap-2">
        <h3 id="move-file-title" class="font-semibold text-base m-0">Move or Rename</h3>
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square"
          aria-label="Close move dialog"
          onclick={() => (moveTarget = null)}
        >
          <X size={16} />
        </button>
      </div>

      <p class="text-xs mono text-base-content/75 m-0 break-all">
        Source: /{moveTarget.path}
      </p>

      <form onsubmit={confirmMove} class="space-y-3">
        <div class="field">
          <label for="move-dest-folder">Destination Folder</label>
          <select id="move-dest-folder" class="select select-bordered mono" bind:value={moveDestFolder}>
            {#each folders as f (f)}
              <option value={f}>{f ? `/${f}` : '/ (Root)'}</option>
            {/each}
          </select>
        </div>

        <div class="field">
          <label for="move-new-name">Name</label>
          <input
            id="move-new-name"
            class="input input-bordered mono"
            type="text"
            bind:value={moveNewName}
          />
        </div>

        <div class="modal-action mt-4">
          <button type="button" class="btn btn-ghost min-h-11" onclick={() => (moveTarget = null)} disabled={moving}>
            Cancel
          </button>
          <button type="submit" class="btn btn-primary min-h-11 gap-1.5" disabled={moving}>
            <FolderInput size={15} />
            <span>{moving ? 'Moving...' : 'Move / Rename'}</span>
          </button>
        </div>
      </form>
    </div>
    <button
      type="button"
      class="modal-backdrop"
      aria-label="Close dialog"
      onclick={() => (moveTarget = null)}
    ></button>
  </div>
{/if}

<!-- Delete Confirmation Modal -->
{#if deleteTarget}
  <div class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="delete-file-title">
    <div class="modal-box border border-base-300 space-y-3">
      <h3 id="delete-file-title" class="font-semibold text-base m-0">
        Delete {deleteTarget.kind === 'folder' ? 'Folder' : 'File'}?
      </h3>
      <p class="text-sm text-base-content/80 m-0 break-all">
        Permanently delete <strong class="mono">/{deleteTarget.path}</strong>?
        {#if deleteTarget.kind === 'folder'}
          All files inside this folder will also be removed.
        {/if}
      </p>
      <div class="modal-action">
        <button type="button" class="btn btn-ghost min-h-11" onclick={() => (deleteTarget = null)} disabled={deleting}>
          Cancel
        </button>
        <button type="button" class="btn btn-error min-h-11 gap-1.5" onclick={confirmDelete} disabled={deleting}>
          <Trash2 size={14} />
          <span>{deleting ? 'Deleting...' : 'Delete'}</span>
        </button>
      </div>
    </div>
    <button
      type="button"
      class="modal-backdrop"
      aria-label="Close dialog"
      onclick={() => (deleteTarget = null)}
    ></button>
  </div>
{/if}

<!-- Send to WhatsApp Modal -->
{#if sendTarget}
  <div class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="send-wa-file-title">
    <div class="modal-box border border-base-300 space-y-4">
      <div class="flex items-center justify-between gap-2">
        <h3 id="send-wa-file-title" class="font-semibold text-base m-0">Send File to WhatsApp</h3>
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square"
          aria-label="Close send dialog"
          onclick={() => (sendTarget = null)}
        >
          <X size={16} />
        </button>
      </div>

      <p class="text-xs mono text-base-content/75 m-0 break-all">
        File: /{sendTarget.path} ({formatBytes(sendTarget.sizeBytes)})
      </p>

      <form onsubmit={confirmSendToWa} class="space-y-3">
        <div class="field">
          <label for="send-wa-caption">Optional Caption</label>
          <input
            id="send-wa-caption"
            class="input input-bordered"
            type="text"
            placeholder="Optional message sent with this file"
            bind:value={sendCaption}
          />
          <p class="field-hint">
            Delivered strictly to your authorized WhatsApp Reply Target or active Self-Chat.
          </p>
        </div>

        <div class="modal-action mt-4">
          <button type="button" class="btn btn-ghost min-h-11" onclick={() => (sendTarget = null)} disabled={sendingWa}>
            Cancel
          </button>
          <button type="submit" class="btn btn-primary min-h-11 gap-1.5" disabled={sendingWa}>
            <Send size={14} />
            <span>{sendingWa ? 'Sending...' : 'Send via WhatsApp'}</span>
          </button>
        </div>
      </form>
    </div>
    <button
      type="button"
      class="modal-backdrop"
      aria-label="Close dialog"
      onclick={() => (sendTarget = null)}
    ></button>
  </div>
{/if}

<!-- Preview Modal -->
{#if previewTarget}
  <div class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="preview-file-title">
    <div class="modal-box max-w-2xl border border-base-300 space-y-3">
      <div class="flex items-center justify-between gap-2 pb-2 border-b border-base-300">
        <div class="min-w-0">
          <h3 id="preview-file-title" class="font-semibold text-base m-0 truncate">{previewTarget.name}</h3>
          <p class="text-xs mono text-base-content/70 m-0">
            /{previewTarget.path} ({formatBytes(previewTarget.sizeBytes)})
          </p>
        </div>
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square shrink-0"
          aria-label="Close preview"
          onclick={() => (previewTarget = null)}
        >
          <X size={16} />
        </button>
      </div>

      {#if isImagePreviewable(previewTarget)}
        <div class="flex justify-center bg-base-200 rounded-lg p-3">
          <img
            src={api.fileDownloadUrl(previewTarget.path, true)}
            alt={previewTarget.name}
            class="max-h-[60vh] max-w-full rounded object-contain"
          />
        </div>
      {:else if isAudioPreviewable(previewTarget)}
        <audio controls src={api.fileDownloadUrl(previewTarget.path, true)} class="w-full"></audio>
      {:else if previewLoading}
        <div class="flex items-center gap-2 text-sm text-base-content/75 py-4">
          <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
          <span>Loading file contents...</span>
        </div>
      {:else if previewError}
        <div class="banner banner-err mt-0" role="alert">{previewError}</div>
      {:else if previewText !== null}
        <pre class="p-3 rounded-lg bg-base-200 border border-base-300 text-xs mono overflow-auto max-h-[60vh] whitespace-pre-wrap break-words m-0">{previewText}</pre>
      {/if}

      <div class="modal-action">
        <a
          href={api.fileDownloadUrl(previewTarget.path)}
          download={previewTarget.name}
          class="btn btn-outline min-h-11 gap-1.5"
        >
          <Download size={14} />
          <span>Download</span>
        </a>
        <button type="button" class="btn btn-primary min-h-11" onclick={() => (previewTarget = null)}>
          Close
        </button>
      </div>
    </div>
    <button
      type="button"
      class="modal-backdrop"
      aria-label="Close preview"
      onclick={() => (previewTarget = null)}
    ></button>
  </div>
{/if}

<style>
  .quick-folders {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .quick-folder-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 40px;
    padding: 6px 12px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-size: 0.8125rem;
    font-weight: 500;
    cursor: pointer;
    transition: border-color 140ms ease-out, background-color 140ms ease-out;
  }

  .quick-folder-btn:hover {
    border-color: var(--border-control);
    background: var(--bg-subtle);
  }

  .quick-folder-active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 12%, var(--bg-surface));
    color: var(--text-primary);
    font-weight: 600;
  }

  .nav-search-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .breadcrumb-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    min-height: 44px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
    flex: 1 1 260px;
    min-width: 0;
  }

  .crumb-sep {
    color: var(--border-subtle);
    margin: 0 2px;
  }

  .crumb-link {
    border: none;
    background: transparent;
    color: var(--text-primary);
    font-size: 0.8125rem;
    padding: 4px 6px;
    border-radius: 4px;
    cursor: pointer;
  }

  .crumb-link:hover {
    background: var(--bg-subtle);
  }

  .inline-folder-form {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 12px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
  }

  .dropzone {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 6px;
    border: 1px dashed var(--border-control);
    background: var(--bg-canvas);
    color: var(--text-secondary);
    transition: border-color 140ms ease-out, background-color 140ms ease-out;
  }

  .dropzone-active {
    border-color: var(--accent);
    background: color-mix(in oklab, var(--accent) 10%, var(--bg-surface));
    color: var(--text-primary);
  }

  .fm-state,
  .fm-empty {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 20px;
    border-radius: 6px;
    border: 1px dashed var(--border-control);
    font-size: 0.875rem;
    color: var(--text-secondary);
  }

  .fm-state {
    flex-direction: row;
    align-items: center;
    gap: 10px;
  }

  .file-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .file-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
  }

  .file-main {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1 1 220px;
  }

  .file-icon {
    width: 34px;
    height: 34px;
    border-radius: 6px;
    background: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .file-icon-folder {
    color: var(--accent);
  }

  .file-meta {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .file-name,
  .file-name-btn {
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--text-primary);
    overflow-wrap: anywhere;
    text-align: left;
  }

  .file-name-btn {
    border: none;
    background: transparent;
    padding: 0;
    cursor: pointer;
  }

  .file-name-btn:hover {
    color: var(--accent);
    text-decoration: underline;
  }

  .file-sub {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .file-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
</style>
