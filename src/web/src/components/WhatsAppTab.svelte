<script lang="ts">
  import {
    CheckCircle2,
    MessageSquare,
    Plus,
    QrCode,
    RefreshCw,
    RotateCcw,
    Save,
    ShieldAlert,
    ShieldCheck,
    Volume2
  } from '@lucide/svelte';
  import type {
    BridgeSnapshot,
    MaskedAppConfig,
    WhatsAppConfig,
    WhatsAppContact,
    WhatsAppReplyMode,
    WhatsAppRuntimeDetail
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    config: WhatsAppConfig;
    status: WhatsAppRuntimeDetail | null;
    pausedByAntigravity?: boolean;
    onSaved: (next: MaskedAppConfig) => void;
    onSnapshot: (snap: BridgeSnapshot) => void;
  }

  let { config, status, pausedByAntigravity = false, onSaved, onSnapshot }: Props = $props();

  let enabled = $state(false);
  let targetJid = $state('');
  let allowedSenders = $state('');
  let allowSelfChat = $state(true);
  let commandPrefix = $state('');
  let replyMode = $state<WhatsAppReplyMode>('same_chat');
  let speakRepliesToZello = $state(false);
  let allowVoiceOverrides = $state(true);
  let notifyJobsToWhatsApp = $state(true);

  let saving = $state(false);
  let busy = $state(false);
  let showResetDialog = $state(false);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  let contactQuery = $state('');
  let contacts = $state<WhatsAppContact[]>([]);
  let contactsLoading = $state(false);
  let contactsError = $state<string | null>(null);

  const parsedAllowlist = $derived(
    allowedSenders
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const hasNoInboundSource = $derived(parsedAllowlist.length === 0 && !allowSelfChat);

  function isInAllowlist(jid: string): boolean {
    const lower = jid.trim().toLowerCase();
    return parsedAllowlist.some((item) => item.toLowerCase() === lower);
  }

  async function loadContacts(q = contactQuery) {
    contactsLoading = true;
    contactsError = null;
    try {
      const res = await api.searchWhatsAppContacts(q);
      contacts = res.items;
    } catch (err) {
      contactsError = err instanceof Error ? err.message : 'Failed to load synced contacts.';
    } finally {
      contactsLoading = false;
    }
  }

  $effect(() => {
    if (status?.state === 'connected') {
      void loadContacts('');
    }
  });

  function addContactToAllowlist(contact: WhatsAppContact) {
    if (isInAllowlist(contact.jid)) {
      feedback = { kind: 'ok', text: `${contact.name} (${contact.jid}) is already in Allowed Senders.` };
      return;
    }
    const existing = allowedSenders.trim();
    allowedSenders = existing ? `${existing}\n${contact.jid}` : contact.jid;
    feedback = {
      kind: 'ok',
      text: `Added ${contact.name} (${contact.jid}) to Allowed Senders. Click Save WhatsApp Config to apply.`
    };
  }

  function selectReplyTarget(contact: WhatsAppContact) {
    targetJid = contact.jid;
    feedback = {
      kind: 'ok',
      text: `Set Reply Target to ${contact.name} (${contact.jid}). Click Save WhatsApp Config to apply.`
    };
  }

  $effect(() => {
    enabled = config.enabled;
    targetJid = config.targetJid;
    allowedSenders = config.allowedSenders ?? '';
    allowSelfChat = config.allowSelfChat ?? true;
    commandPrefix = config.commandPrefix ?? '';
    replyMode = config.replyMode ?? 'same_chat';
    speakRepliesToZello = config.speakRepliesToZello ?? false;
    allowVoiceOverrides = config.allowVoiceOverrides ?? true;
    notifyJobsToWhatsApp = config.notifyJobsToWhatsApp ?? true;
  });

  // Fallback status poll while generating or waiting for QR scan in case a proxy buffers SSE
  $effect(() => {
    if (!config.enabled) return;
    if (status?.state === 'connected') return;

    const timer = setInterval(async () => {
      try {
        const latest = await api.getStatus();
        onSnapshot(latest);
      } catch {
        // Ignore transient poll errors
      }
    }, 2500);

    return () => clearInterval(timer);
  });

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && showResetDialog) {
      showResetDialog = false;
    }
  }

  async function saveWhatsAppState(nextEnabled: boolean, successMessage: string) {
    if (replyMode === 'fixed_target' && !targetJid.trim()) {
      feedback = {
        kind: 'err',
        text: 'Enter a Primary / Fixed Reply Target JID when using Fixed Target reply mode.'
      };
      return;
    }

    saving = true;
    feedback = null;
    try {
      const updated = await api.saveWhatsApp({
        enabled: nextEnabled,
        targetJid: targetJid.trim(),
        allowedSenders: allowedSenders.trim(),
        allowSelfChat,
        commandPrefix: commandPrefix.trim(),
        replyMode,
        speakRepliesToZello,
        allowVoiceOverrides,
        notifyJobsToWhatsApp
      });
      onSaved(updated);
      const latest = await api.getStatus();
      onSnapshot(latest);
      feedback = { kind: 'ok', text: successMessage };
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save WhatsApp settings.'
      };
    } finally {
      saving = false;
    }
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault();
    await saveWhatsAppState(enabled, 'WhatsApp Radio Coordinator settings saved and applied.');
  }

  async function handleStartPairing() {
    enabled = true;
    await saveWhatsAppState(true, 'WhatsApp bridge enabled. Generating QR code...');
  }

  async function handleReconnect() {
    busy = true;
    feedback = null;
    try {
      const snap = await api.reconnectWhatsApp();
      onSnapshot(snap);
      feedback = { kind: 'ok', text: 'Reconnect requested for WhatsApp session.' };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Reconnect failed.' };
    } finally {
      busy = false;
    }
  }

  async function confirmResetSession() {
    busy = true;
    showResetDialog = false;
    feedback = null;
    try {
      const snap = await api.resetWhatsApp();
      onSnapshot(snap);
      feedback = { kind: 'ok', text: 'WhatsApp session cleared. Scan the new QR code when it appears.' };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Session reset failed.' };
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<section class="panel" aria-label="WhatsApp Radio Coordinator configuration">
  <div class="panel-header">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <MessageSquare size={18} class="text-primary shrink-0" />
        <span>WhatsApp to Radio Coordinator</span>
      </h2>
      <p class="panel-desc">
        Chat directly with your Antigravity Radio Coordinator over WhatsApp with strict contact isolation and optional Zello audio broadcast.
      </p>
    </div>
    <div class="header-actions">
      <button
        type="button"
        class="btn btn-compact btn-outline gap-1.5"
        onclick={handleReconnect}
        disabled={busy || !config.enabled}
      >
        <RefreshCw size={14} />
        <span>Reconnect</span>
      </button>
      <button
        type="button"
        class="btn btn-compact btn-danger gap-1.5"
        onclick={() => (showResetDialog = true)}
        disabled={busy}
      >
        <RotateCcw size={14} />
        <span>Reset Session</span>
      </button>
    </div>
  </div>

  {#if pausedByAntigravity}
    <div class="banner banner-warn" role="status">
      WhatsApp is currently paused because <strong>Disable WhatsApp while Antigravity is active</strong> is checked in the Antigravity CLI tab. Uncheck that option in Antigravity CLI to use WhatsApp and Zello together.
    </div>
  {/if}

  {#if status?.lastError}
    <div class="banner banner-err" role="alert">
      Last WhatsApp error: {status.lastError}
    </div>
  {/if}

  <div class="pairing-box">
    {#if !config.enabled}
      <div class="pairing-cta">
        <p class="pairing-note">
          WhatsApp bridge is currently disabled. Start pairing to link a dedicated bot number or your personal WhatsApp account.
        </p>
        <button type="button" class="btn btn-primary min-h-11 gap-2" onclick={handleStartPairing} disabled={saving}>
          <QrCode size={16} />
          <span>{saving ? 'Starting WhatsApp...' : 'Start Pairing & Generate QR Code'}</span>
        </button>
      </div>
    {:else if status?.state === 'connected'}
      <div class="linked-info">
        <span class="badge badge-success gap-1"><CheckCircle2 size={13} /> Linked</span>
        <span class="mono">{status.linkedJid || 'Active WhatsApp session'}</span>
        {#if status.linkedName}
          <span class="linked-name">({status.linkedName})</span>
        {/if}
      </div>
    {:else if status?.qrDataUrl}
      <div class="qr-layout">
        <div class="qr-frame">
          <img src={status.qrDataUrl} alt="WhatsApp Linked Devices QR Code" width="240" height="240" />
        </div>
        <div class="qr-instructions">
          <h3 class="qr-title">Scan with WhatsApp</h3>
          <ol class="qr-steps">
            <li>Open WhatsApp on your phone.</li>
            <li>Go to Settings then Linked Devices.</li>
            <li>Tap Link a Device and point your camera at this code.</li>
          </ol>
        </div>
      </div>
    {:else}
      <p class="pairing-note">
        {status?.detail || 'Connecting to WhatsApp and generating QR code...'}
      </p>
    {/if}
  </div>

  <form onsubmit={handleSave} class="form-grid two-col" autocomplete="off">
    <div class="field full-span">
      <label class="checkbox-row">
        <input type="checkbox" class="toggle toggle-primary toggle-sm" bind:checked={enabled} />
        <span class="font-medium">Enable WhatsApp to Radio Coordinator bridge</span>
      </label>
    </div>

    <div class="section-divider">
      <span class="section-divider-title flex items-center gap-1.5">
        <ShieldCheck size={14} />
        <span>Contact Isolation &amp; Access Control (Default-Deny)</span>
      </span>
    </div>

    {#if hasNoInboundSource}
      <div class="field full-span">
        <div class="banner banner-warn flex items-start gap-2 mt-0" role="status">
          <ShieldAlert size={16} class="shrink-0 mt-0.5" />
          <span>
            No contacts or Self-Chat are authorized yet. All incoming WhatsApp chats will be ignored until you add an Allowed Sender or enable Self-Chat.
          </span>
        </div>
      </div>
    {/if}

    <div class="field full-span">
      <label class="checkbox-row">
        <input type="checkbox" class="toggle toggle-primary toggle-sm" bind:checked={allowSelfChat} />
        <span>Allow Self-Chat &amp; own messages in allowed groups (for personal WhatsApp account)</span>
      </label>
      <p class="field-hint">
        Lets you chat with the Radio Coordinator from your paired personal account via <strong>Message Yourself</strong> or a dedicated group added below. Messages sent to unlisted friends or clients are never processed.
      </p>
    </div>

    <div class="field full-span">
      <label for="wa-allowed-senders">
        Allowed Senders &amp; Groups (Strict Inbound Allowlist)
      </label>
      <textarea
        id="wa-allowed-senders"
        class="textarea textarea-bordered mono text-xs"
        rows="3"
        placeholder="6281234567890@s.whatsapp.net&#10;120363000000000000@g.us"
        bind:value={allowedSenders}
      ></textarea>
      <p class="field-hint">
        One phone number or JID per line (or comma-separated). Any contact or group outside this list is completely ignored and blocked from outbound replies.
      </p>
    </div>

    <div class="field full-span">
      <label for="wa-command-prefix">Optional Command Prefix</label>
      <input
        id="wa-command-prefix"
        class="input input-bordered mono"
        type="text"
        maxlength="32"
        placeholder="Leave blank to accept all messages, or set e.g. /ai or !agent"
        bind:value={commandPrefix}
      />
      <p class="field-hint">
        Useful in Message Yourself or shared groups so only messages starting with this prefix trigger the Radio Coordinator.
      </p>
    </div>

    <div class="section-divider">
      <span class="section-divider-title flex items-center gap-1.5">
        <Volume2 size={14} />
        <span>Reply Destination &amp; Zello Audio Transmission</span>
      </span>
    </div>

    <div class="field">
      <label for="wa-reply-mode">Where Agent Replies Are Sent</label>
      <select id="wa-reply-mode" class="select select-bordered" bind:value={replyMode}>
        <option value="same_chat">Reply to the same authorized chat</option>
        <option value="fixed_target">Always reply to Fixed Target JID below</option>
        <option value="zello_only">Zello radio audio only (no WhatsApp text reply)</option>
      </select>
      <p class="field-hint">
        {#if replyMode === 'same_chat'}
          Replies go back only to the authorized sender or group that sent the message.
        {:else if replyMode === 'fixed_target'}
          All text replies are locked to the single Primary Reply Target JID below.
        {:else}
          Suppresses WhatsApp text replies and only transmits over Zello when audio is enabled.
        {/if}
      </p>
    </div>

    <div class="field">
      <label for="wa-target-jid">Primary / Fixed Reply Target JID</label>
      <input
        id="wa-target-jid"
        class="input input-bordered mono"
        type="text"
        placeholder="6281234567890@s.whatsapp.net or 120363...@g.us"
        bind:value={targetJid}
      />
      <p class="field-hint">
        Used for Fixed Target mode, Background Job completion reports, and Test Bench sends.
      </p>
    </div>

    <div class="field full-span space-y-1">
      <label class="checkbox-row">
        <input type="checkbox" class="toggle toggle-primary toggle-sm" bind:checked={speakRepliesToZello} />
        <span>Transmit audio to Zello radio for every WhatsApp coordinator reply</span>
      </label>
      <p class="field-hint">
        When disabled, WhatsApp acts as a silent text chat with the Radio Coordinator. When enabled, replies are sanitized and broadcast to Zello via TTS.
      </p>

      <label class="checkbox-row">
        <input type="checkbox" bind:checked={allowVoiceOverrides} />
        <span>Allow per-message <span class="mono">/voice</span> and <span class="mono">/silent</span> overrides at the start of a chat message</span>
      </label>

      <label class="checkbox-row">
        <input type="checkbox" bind:checked={notifyJobsToWhatsApp} />
        <span>Mirror completed Antigravity background coding job summaries to WhatsApp</span>
      </label>
    </div>

    <div class="field full-span">
      {#if feedback}
        <div class={`banner ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
          {feedback.text}
        </div>
      {/if}

      <div class="actions-row">
        <button type="submit" class="btn btn-primary min-h-11 gap-2" disabled={saving}>
          <Save size={16} />
          <span>{saving ? 'Saving WhatsApp Config...' : 'Save WhatsApp Config'}</span>
        </button>
      </div>
    </div>
  </form>

  <div class="contact-finder">
    <div class="finder-head">
      <div>
        <h3 class="finder-title">Find Contact or Group JID</h3>
        <p class="field-hint">
          Search synced WhatsApp contacts or groups to add them to Allowed Senders or set as Reply Target.
        </p>
      </div>
      <button
        type="button"
        class="btn btn-compact btn-outline"
        onclick={() => loadContacts(contactQuery)}
        disabled={contactsLoading}
      >
        {contactsLoading ? 'Loading...' : 'Refresh List'}
      </button>
    </div>

    <div class="finder-search">
      <input
        class="input input-bordered w-full min-h-11"
        type="search"
        aria-label="Search WhatsApp contacts or groups"
        placeholder="Search name, phone, or recent message text"
        bind:value={contactQuery}
        oninput={() => loadContacts(contactQuery)}
      />
    </div>

    {#if contactsError}
      <div class="banner banner-err" role="alert">{contactsError}</div>
    {:else if contactsLoading && contacts.length === 0}
      <p class="finder-state">Loading synced WhatsApp contacts...</p>
    {:else if contacts.length === 0}
      <p class="finder-state">
        No matching contacts synced yet. Send or receive one message in WhatsApp, then click Refresh List.
      </p>
    {:else}
      <ul class="contact-list">
        {#each contacts as c (c.jid)}
          {@const alreadyAllowed = isInAllowlist(c.jid)}
          <li class="contact-row">
            <div class="contact-meta">
              <div class="contact-top">
                <span class="contact-name">{c.name}</span>
                {#if c.isGroup}
                  <span class="tag">Group</span>
                {/if}
                {#if alreadyAllowed}
                  <span class="tag tag-ok">Allowed</span>
                {/if}
              </div>
              <span class="contact-jid mono">{c.jid}</span>
              {#if c.lastMessage}
                <span class="contact-preview">{c.lastMessage}</span>
              {/if}
            </div>
            <div class="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                class="btn btn-compact btn-outline gap-1"
                disabled={alreadyAllowed}
                onclick={() => addContactToAllowlist(c)}
              >
                <Plus size={13} />
                <span>{alreadyAllowed ? 'Allowed' : 'Allow Sender'}</span>
              </button>
              <button
                type="button"
                class="btn btn-compact btn-ghost"
                onclick={() => selectReplyTarget(c)}
              >
                Set Reply Target
              </button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>

{#if showResetDialog}
  <div class="modal-backdrop" role="presentation" onclick={() => (showResetDialog = false)}>
    <div
      class="modal-card panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reset-wa-title"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.key === 'Escape' && (showResetDialog = false)}
    >
      <h3 id="reset-wa-title" class="panel-title">Reset WhatsApp Session?</h3>
      <p class="panel-desc">
        This deletes saved Baileys authentication credentials in <span class="mono">wa-auth/</span> and forces a fresh QR code scan.
      </p>
      <div class="actions-row">
        <button type="button" class="btn btn-danger min-h-11" onclick={confirmResetSession}>
          Clear Credentials &amp; Reset
        </button>
        <button type="button" class="btn btn-ghost min-h-11" onclick={() => (showResetDialog = false)}>
          Cancel
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .header-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .pairing-box {
    margin-bottom: 18px;
    padding: 14px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
  }

  .pairing-cta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .pairing-note {
    margin: 0;
    font-size: 0.875rem;
    color: var(--text-secondary);
  }

  .linked-info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    font-size: 0.875rem;
  }

  .linked-name {
    color: var(--text-secondary);
  }

  .qr-layout {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 20px;
  }

  .qr-frame {
    background: #ffffff;
    padding: 12px;
    border-radius: 6px;
    border: 1px solid #d6d2c7;
    display: inline-flex;
  }

  .qr-frame img {
    display: block;
    max-width: 100%;
    height: auto;
  }

  .qr-instructions {
    flex: 1 1 200px;
    min-width: 0;
  }

  .qr-title {
    margin: 0 0 8px;
    font-size: 1rem;
    font-weight: 600;
  }

  .qr-steps {
    margin: 0;
    padding-left: 18px;
    font-size: 0.875rem;
    color: var(--text-secondary);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    z-index: 100;
  }

  .modal-card {
    width: 100%;
    max-width: 440px;
    box-shadow: var(--shadow-modal);
  }

  .contact-finder {
    margin-top: 22px;
    padding-top: 18px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .finder-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
  }

  .finder-title {
    margin: 0 0 4px;
    font-size: 1rem;
    font-weight: 600;
  }

  .finder-search {
    display: flex;
    gap: 8px;
  }

  .finder-state {
    margin: 0;
    padding: 12px;
    border: 1px dashed var(--border-control);
    border-radius: 6px;
    font-size: 0.875rem;
    color: var(--text-secondary);
  }

  .contact-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 320px;
    overflow-y: auto;
  }

  .contact-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    background: var(--bg-canvas);
  }

  .contact-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1 1 200px;
  }

  .contact-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .contact-name {
    font-size: 0.9375rem;
    font-weight: 500;
  }

  .contact-jid {
    font-size: 0.8125rem;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }

  .contact-preview {
    font-size: 0.8125rem;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
</style>
