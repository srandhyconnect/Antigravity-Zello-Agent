<script lang="ts">
  import {
    CheckCircle2,
    Eye,
    EyeOff,
    Plus,
    RefreshCw,
    Save,
    Send,
    ShieldAlert,
    ShieldCheck,
    Unplug,
    Volume2
  } from '@lucide/svelte';
  import type {
    BridgeSnapshot,
    MaskedAppConfig,
    MaskedTelegramConfig,
    TelegramRecentChat,
    TelegramReplyMode,
    TelegramRuntimeDetail
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface Props {
    config: MaskedTelegramConfig;
    status: TelegramRuntimeDetail | null;
    onSaved: (next: MaskedAppConfig) => void;
    onSnapshot: (snap: BridgeSnapshot) => void;
  }

  let { config, status, onSaved, onSnapshot }: Props = $props();

  let enabled = $state(false);
  let botToken = $state('');
  let replaceToken = $state(false);
  let revealToken = $state(false);
  let apiBaseUrl = $state('https://api.telegram.org');
  let targetChatId = $state('');
  let allowedChatIds = $state('');
  let commandPrefix = $state('');
  let replyMode = $state<TelegramReplyMode>('same_chat');
  let speakRepliesToZello = $state(false);
  let allowVoiceOverrides = $state(true);
  let transcribeVoiceNotes = $state(true);
  let mirrorZelloToTelegram = $state(false);
  let notifyJobsToTelegram = $state(true);

  let saving = $state(false);
  let busy = $state(false);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  let recentChats = $state<TelegramRecentChat[]>([]);
  let chatsLoading = $state(false);
  let chatsError = $state<string | null>(null);

  let testText = $state('Tes koneksi Telegram Bot dari Antigravity-Zello-Agent.');
  let testBusy = $state(false);
  let testFeedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const parsedAllowlist = $derived(
    allowedChatIds
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const hasNoAuthorizedChat = $derived(parsedAllowlist.length === 0 && !targetChatId.trim());

  function isInAllowlist(chatId: string): boolean {
    const clean = chatId.trim();
    return parsedAllowlist.some((item) => item === clean);
  }

  function syncFromConfig(source: MaskedTelegramConfig) {
    enabled = source.enabled;
    apiBaseUrl = source.apiBaseUrl || 'https://api.telegram.org';
    targetChatId = source.targetChatId ?? '';
    allowedChatIds = source.allowedChatIds ?? '';
    commandPrefix = source.commandPrefix ?? '';
    replyMode = source.replyMode ?? 'same_chat';
    speakRepliesToZello = source.speakRepliesToZello ?? false;
    allowVoiceOverrides = source.allowVoiceOverrides ?? true;
    transcribeVoiceNotes = source.transcribeVoiceNotes ?? true;
    mirrorZelloToTelegram = source.mirrorZelloToTelegram ?? false;
    notifyJobsToTelegram = source.notifyJobsToTelegram ?? true;
  }

  $effect(() => {
    syncFromConfig(config);
  });

  async function loadRecentChats() {
    chatsLoading = true;
    chatsError = null;
    try {
      const res = await api.listTelegramChats();
      recentChats = res.items;
    } catch (err) {
      chatsError = err instanceof Error ? err.message : 'Failed to load recent Telegram chats.';
    } finally {
      chatsLoading = false;
    }
  }

  $effect(() => {
    if (status?.state === 'connected') {
      void loadRecentChats();
    }
  });

  function addChatToAllowlist(chat: TelegramRecentChat) {
    if (isInAllowlist(chat.chatId)) {
      feedback = { kind: 'ok', text: `${chat.title} (${chat.chatId}) is already in Allowed Chat IDs.` };
      return;
    }
    const existing = allowedChatIds.trim();
    allowedChatIds = existing ? `${existing}\n${chat.chatId}` : chat.chatId;
    if (!targetChatId.trim()) {
      targetChatId = chat.chatId;
    }
    feedback = {
      kind: 'ok',
      text: `Added ${chat.title} (${chat.chatId}) to Allowed Chat IDs. Click Save Telegram Config to apply.`
    };
  }

  function setAsPrimaryTarget(chat: TelegramRecentChat) {
    targetChatId = chat.chatId;
    if (!isInAllowlist(chat.chatId)) {
      const existing = allowedChatIds.trim();
      allowedChatIds = existing ? `${existing}\n${chat.chatId}` : chat.chatId;
    }
    feedback = {
      kind: 'ok',
      text: `Set Primary Target Chat ID to ${chat.title} (${chat.chatId}). Click Save Telegram Config to apply.`
    };
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault();
    feedback = null;

    if (replyMode === 'fixed_target' && !targetChatId.trim()) {
      feedback = {
        kind: 'err',
        text: 'Enter a Primary Target Chat ID when using Fixed Target reply mode.'
      };
      return;
    }

    const enteredToken = botToken.trim();
    if (/^https?:\/\//i.test(enteredToken)) {
      feedback = {
        kind: 'err',
        text: 'Bot Token cannot be a URL. Paste the token from @BotFather (for example 123456:ABC-DEF...).'
      };
      return;
    }

    saving = true;
    try {
      const payload: Record<string, unknown> = {
        enabled,
        apiBaseUrl: apiBaseUrl.trim() || 'https://api.telegram.org',
        targetChatId: targetChatId.trim(),
        allowedChatIds: allowedChatIds.trim(),
        commandPrefix: commandPrefix.trim(),
        replyMode,
        speakRepliesToZello,
        allowVoiceOverrides,
        transcribeVoiceNotes,
        mirrorZelloToTelegram,
        notifyJobsToTelegram
      };
      if (enteredToken || replaceToken || !config.botToken.configured) {
        payload.botToken = enteredToken;
      }

      const updated = await api.saveTelegram(payload);
      onSaved(updated);
      botToken = '';
      replaceToken = false;
      revealToken = false;
      const latest = await api.getStatus();
      onSnapshot(latest);
      feedback = { kind: 'ok', text: 'Telegram Bot routing settings saved.' };
      if (latest.telegram.state === 'connected') {
        void loadRecentChats();
      }
    } catch (err) {
      feedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save Telegram settings.'
      };
    } finally {
      saving = false;
    }
  }

  async function handleReconnect() {
    busy = true;
    feedback = null;
    try {
      const snap = await api.reconnectTelegram();
      onSnapshot(snap);
      feedback = { kind: 'ok', text: 'Telegram Bot polling reconnected.' };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Reconnect failed.' };
    } finally {
      busy = false;
    }
  }

  async function handleDisconnect() {
    busy = true;
    feedback = null;
    try {
      const snap = await api.disconnectTelegram();
      onSnapshot(snap);
      feedback = { kind: 'ok', text: 'Telegram Bot disconnected.' };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Disconnect failed.' };
    } finally {
      busy = false;
    }
  }

  async function handleSendTest() {
    testBusy = true;
    testFeedback = null;
    try {
      const res = await api.testTelegram(testText);
      testFeedback = {
        kind: 'ok',
        text: `Test message delivered to chat ${res.targetChatId} (message_id: ${res.messageId}).`
      };
    } catch (err) {
      testFeedback = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to send Telegram test message.'
      };
    } finally {
      testBusy = false;
    }
  }
</script>

<section class="panel" aria-label="Telegram Bot routing configuration">
  <div class="panel-header">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <Send size={18} class="text-primary shrink-0" />
        <span>Telegram Bot Routing</span>
      </h2>
      <p class="panel-desc">
        Connect a Telegram Bot from @BotFather to talk to your Radio Coordinator, exchange files, transcribe voice notes, and bridge messages with Zello.
      </p>
    </div>

    <div class="header-actions">
      <button
        type="button"
        class="btn btn-outline btn-compact gap-1.5"
        onclick={handleReconnect}
        disabled={busy || !config.enabled}
      >
        <RefreshCw size={15} />
        <span>Reconnect</span>
      </button>
      <button
        type="button"
        class="btn btn-outline btn-compact gap-1.5"
        onclick={handleDisconnect}
        disabled={busy || status?.state === 'disconnected'}
      >
        <Unplug size={15} />
        <span>Disconnect</span>
      </button>
    </div>
  </div>

  {#if status?.state === 'connected'}
    <div class="banner banner-ok flex items-center gap-2" role="status">
      <CheckCircle2 size={16} class="shrink-0" />
      <span>
        Connected as <span class="mono">{status.botUsername || status.botName || 'Telegram Bot'}</span>
        {#if status.botId}
          (ID: <span class="mono">{status.botId}</span>)
        {/if}
        and listening for authorized chats.
      </span>
    </div>
  {:else if status?.lastError}
    <div class="banner banner-err" role="alert">
      Telegram error: {status.lastError}
    </div>
  {/if}

  {#if enabled && hasNoAuthorizedChat}
    <div class="banner banner-warn flex items-start gap-2" role="alert">
      <ShieldAlert size={16} class="shrink-0 mt-0.5" />
      <span>
        Strict default-deny is active: no Allowed Chat IDs or Primary Target Chat ID configured yet. Send <span class="mono">/start</span> to your bot, click <strong>Refresh Recent Chats</strong> below, and approve your chat ID.
      </span>
    </div>
  {/if}

  <form onsubmit={handleSave} class="form-grid two-col" autocomplete="off">
    <div class="section-divider">
      <span class="section-divider-title">Bot Connection &amp; Credentials</span>
    </div>

    <div class="field full-span">
      <label class="checkbox-row">
        <input type="checkbox" bind:checked={enabled} />
        <span>Enable Telegram Bot long-polling bridge</span>
      </label>
    </div>

    <div class="field full-span">
      <label for="tg-bot-token">Telegram Bot Token (@BotFather)</label>
      {#if config.botToken.configured && !replaceToken}
        <div class="secret-box">
          <span class="mono">Saved: {config.botToken.masked}</span>
          <button
            type="button"
            class="btn btn-compact secret-action"
            onclick={() => {
              replaceToken = true;
              revealToken = false;
            }}
          >
            Replace Token
          </button>
        </div>
      {:else}
        <div class="secret-input-row">
          <input
            id="tg-bot-token"
            name="telegram_bot_token"
            class="input mono"
            type={revealToken ? 'text' : 'password'}
            autocomplete="new-password"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            data-1p-ignore
            data-lpignore="true"
            placeholder="123456789:AAH..."
            bind:value={botToken}
          />
          <button
            type="button"
            class="btn btn-outline btn-compact secret-reveal gap-1.5"
            aria-pressed={revealToken}
            onclick={() => (revealToken = !revealToken)}
          >
            {#if revealToken}
              <EyeOff size={15} />
              <span>Hide</span>
            {:else}
              <Eye size={15} />
              <span>Show</span>
            {/if}
          </button>
        </div>
        {#if config.botToken.configured}
          <button
            type="button"
            class="btn btn-compact cancel-link"
            onclick={() => {
              replaceToken = false;
              botToken = '';
              revealToken = false;
            }}
          >
            Keep Saved Token
          </button>
        {/if}
      {/if}
      <p class="field-hint">
        Encrypted at rest with AES-256-GCM (<span class="mono">APP_SECRET</span>). Create a bot via <span class="mono">@BotFather</span> on Telegram.
      </p>
    </div>

    <div class="field full-span">
      <label for="tg-api-base">Telegram Bot API Base URL</label>
      <input
        id="tg-api-base"
        class="input mono"
        type="text"
        placeholder="https://api.telegram.org"
        bind:value={apiBaseUrl}
      />
      <p class="field-hint">
        Keep <span class="mono">https://api.telegram.org</span> unless you run a self-hosted Telegram Bot API proxy.
      </p>
    </div>

    <div class="section-divider">
      <span class="section-divider-title flex items-center gap-1.5">
        <ShieldCheck size={15} class="text-primary" />
        <span>Strict Chat Isolation &amp; Allowlist</span>
      </span>
    </div>

    <div class="field">
      <label for="tg-target-chat">Primary / Fixed Target Chat ID</label>
      <input
        id="tg-target-chat"
        class="input mono"
        type="text"
        placeholder="123456789 or -1001234567890"
        bind:value={targetChatId}
      />
      <p class="field-hint">
        Used for Fixed Target replies, Zello mirrors, background job alerts, File Manager transfers, and test messages.
      </p>
    </div>

    <div class="field">
      <label for="tg-prefix">Optional Command Prefix</label>
      <input
        id="tg-prefix"
        class="input mono"
        type="text"
        placeholder="Leave blank to accept all messages"
        bind:value={commandPrefix}
      />
      <p class="field-hint">
        Example: <span class="mono">/ask</span> or <span class="mono">!ai</span>. Useful in group chats so the bot only answers prefixed commands.
      </p>
    </div>

    <div class="field full-span">
      <label for="tg-allowlist">Allowed Chat IDs (one per line or comma-separated)</label>
      <textarea
        id="tg-allowlist"
        class="textarea mono"
        rows={3}
        placeholder="123456789&#10;-1001234567890"
        bind:value={allowedChatIds}
      ></textarea>
      <p class="field-hint">
        Default-deny guard: messages from chats outside Allowed Chat IDs and Primary Target Chat ID are ignored and never answered.
      </p>
    </div>

    <div class="section-divider">
      <span class="section-divider-title flex items-center gap-1.5">
        <Volume2 size={15} class="text-primary" />
        <span>Routing &amp; Zello Voice Bridge</span>
      </span>
    </div>

    <div class="field full-span">
      <label for="tg-reply-mode">Reply Destination Mode</label>
      <select id="tg-reply-mode" class="select" bind:value={replyMode}>
        <option value="same_chat">Reply in Same Telegram Chat (Default)</option>
        <option value="fixed_target">Always Reply to Primary Target Chat ID</option>
        <option value="zello_only">Zello Radio Only (Suppress Telegram Text Reply)</option>
      </select>
    </div>

    <div class="field full-span checkbox-stack">
      <label class="checkbox-row">
        <input type="checkbox" bind:checked={speakRepliesToZello} />
        <span>Automatically speak Telegram replies over Zello Push-to-Talk</span>
      </label>

      <label class="checkbox-row">
        <input type="checkbox" bind:checked={allowVoiceOverrides} />
        <span>Allow per-message <span class="mono">/voice</span> and <span class="mono">/silent</span> Zello broadcast overrides</span>
      </label>

      <label class="checkbox-row">
        <input type="checkbox" bind:checked={transcribeVoiceNotes} />
        <span>Transcribe incoming Telegram voice notes and audio clips using configured STT provider</span>
      </label>

      <label class="checkbox-row">
        <input type="checkbox" bind:checked={mirrorZelloToTelegram} />
        <span>Mirror Zello voice transcripts and Radio Coordinator replies to Primary Target Chat ID</span>
      </label>

      <label class="checkbox-row">
        <input type="checkbox" bind:checked={notifyJobsToTelegram} />
        <span>Send Antigravity background subagent job updates to Telegram</span>
      </label>
    </div>

    <div class="field full-span">
      {#if feedback}
        <div class={`banner ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
          {feedback.text}
        </div>
      {/if}

      <div class="actions-row">
        <button type="submit" class="btn btn-primary gap-2" disabled={saving}>
          <Save size={16} />
          <span>{saving ? 'Saving Telegram Config...' : 'Save Telegram Config'}</span>
        </button>
      </div>
    </div>
  </form>

  <div class="sub-panel">
    <div class="sub-panel-header">
      <div>
        <h3 class="sub-panel-title">Recent Detected Chats (Chat ID Discovery)</h3>
        <p class="field-hint">
          Send <span class="mono">/start</span> or any message to your bot on Telegram, then refresh here to add your numeric Chat ID with one click.
        </p>
      </div>
      <button
        type="button"
        class="btn btn-outline btn-compact gap-1.5"
        onclick={loadRecentChats}
        disabled={chatsLoading}
      >
        <RefreshCw size={14} class={chatsLoading ? 'animate-spin' : ''} />
        <span>{chatsLoading ? 'Refreshing...' : 'Refresh Recent Chats'}</span>
      </button>
    </div>

    {#if chatsError}
      <div class="banner banner-err" role="alert">{chatsError}</div>
    {:else if chatsLoading && recentChats.length === 0}
      <p class="field-hint">Checking recent Telegram chats...</p>
    {:else if recentChats.length === 0}
      <p class="field-hint">
        No Telegram chats detected since server startup. Enable the bot with a valid token and send <span class="mono">/start</span> to it in Telegram.
      </p>
    {:else}
      <div class="chat-list">
        {#each recentChats as chat (chat.chatId)}
          <div class="chat-row">
            <div class="chat-meta">
              <div class="chat-title-line">
                <span class="font-medium">{chat.title}</span>
                <span class="tag mono">{chat.chatId}</span>
                <span class="tag">{chat.chatType}</span>
                {#if chat.authorized}
                  <span class="tag tag-ok">Authorized</span>
                {:else}
                  <span class="tag">Blocked (Not Allowed)</span>
                {/if}
              </div>
              {#if chat.lastText}
                <p class="chat-preview">{chat.lastText}</p>
              {/if}
            </div>
            <div class="chat-actions">
              <button
                type="button"
                class="btn btn-outline btn-compact gap-1"
                onclick={() => addChatToAllowlist(chat)}
              >
                <Plus size={14} />
                <span>Allow</span>
              </button>
              <button
                type="button"
                class="btn btn-outline btn-compact"
                onclick={() => setAsPrimaryTarget(chat)}
              >
                Set Target
              </button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  <div class="sub-panel">
    <div class="sub-panel-header">
      <div>
        <h3 class="sub-panel-title">Quick Outbound Test</h3>
        <p class="field-hint">
          Send a test message to your configured Primary Target Chat ID (or first Allowed Chat ID).
        </p>
      </div>
    </div>

    <div class="test-row">
      <input
        id="tg-quick-test"
        class="input"
        type="text"
        placeholder="Type a Telegram test message..."
        bind:value={testText}
      />
      <button
        type="button"
        class="btn btn-primary gap-1.5 shrink-0"
        onclick={handleSendTest}
        disabled={testBusy || status?.state !== 'connected' || !testText.trim()}
      >
        <Send size={15} />
        <span>{testBusy ? 'Sending...' : 'Send Test'}</span>
      </button>
    </div>

    {#if testFeedback}
      <div class={`banner ${testFeedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
        {testFeedback.text}
      </div>
    {/if}
  </div>
</section>

<style>
  .header-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .cancel-link,
  .secret-action,
  .secret-reveal {
    min-height: 44px;
    flex-shrink: 0;
  }

  .checkbox-stack {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .sub-panel {
    margin-top: 20px;
    padding-top: 18px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .sub-panel-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
  }

  .sub-panel-title {
    margin: 0 0 2px;
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .chat-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .chat-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-subtle);
  }

  .chat-meta {
    min-width: 0;
    flex: 1 1 240px;
  }

  .chat-title-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 0.875rem;
  }

  .chat-preview {
    margin: 4px 0 0;
    font-size: 0.75rem;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chat-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .test-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .test-row .input {
    flex: 1 1 240px;
  }
</style>
