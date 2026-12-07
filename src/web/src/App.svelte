<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Activity,
    AudioLines,
    BookMarked,
    BookUser,
    Bot,
    CalendarClock,
    ChevronDown,
    ChevronRight,
    Clock,
    FlaskConical,
    FolderOpen,
    Gauge,
    GitFork,
    KeyRound,
    Layers,
    LogOut,
    MessageSquare,
    Mic,
    Moon,
    Palette,
    PanelLeftClose,
    PanelLeftOpen,
    Plug,
    Radio,
    RefreshCw,
    Send,
    ShieldCheck,
    Sun,
    Terminal,
    Volume2,
    Waves,
    X
  } from '@lucide/svelte';
  import type {
    ActivityLogEntry,
    BridgeSnapshot,
    MaskedAppConfig,
    ServiceState
  } from '../../shared/types.js';
  import ActivityLogTab from './components/ActivityLogTab.svelte';
  import AntigravityTab from './components/AntigravityTab.svelte';
  import CodeGraphTab from './components/CodeGraphTab.svelte';
  import DashboardTab from './components/DashboardTab.svelte';
  import F5TtsStudioTab from './components/F5TtsStudioTab.svelte';
  import FileManagerTab from './components/FileManagerTab.svelte';
  import LoginView from './components/LoginView.svelte';
  import McpTab from './components/McpTab.svelte';
  import SchedulesTab from './components/SchedulesTab.svelte';
  import SkillsTab from './components/SkillsTab.svelte';
  import SoulMemoryTab from './components/SoulMemoryTab.svelte';
  import StatusStrip from './components/StatusStrip.svelte';
  import SubagentsTab from './components/SubagentsTab.svelte';
  import SttTab from './components/SttTab.svelte';
  import TelegramTab from './components/TelegramTab.svelte';
  import TerminalTab from './components/TerminalTab.svelte';
  import TestBenchTab from './components/TestBenchTab.svelte';
  import TtsTab from './components/TtsTab.svelte';
  import VaultTab from './components/VaultTab.svelte';
  import WhatsAppTab from './components/WhatsAppTab.svelte';
  import ZelloTab from './components/ZelloTab.svelte';
  import { api, subscribeEvents } from './lib/api.js';
  import {
    DAISY_THEMES,
    DEFAULT_DARK_THEME,
    DEFAULT_LIGHT_THEME,
    isDarkDaisyTheme,
    isDaisyTheme,
    type DaisyTheme
  } from './lib/themes.js';

  type TabId =
    | 'dashboard'
    | 'activity'
    | 'zello'
    | 'antigravity'
    | 'terminal'
    | 'graph'
    | 'subagents'
    | 'schedules'
    | 'skills'
    | 'mcp'
    | 'soul'
    | 'whatsapp'
    | 'telegram'
    | 'stt'
    | 'tts'
    | 'f5studio'
    | 'files'
    | 'vault'
    | 'test';

  type NavGroupId = 'monitoring' | 'channels' | 'agent' | 'voice' | 'ops';

  interface NavItem {
    id: TabId;
    group: NavGroupId;
    label: string;
    subtitle: string;
  }

  interface NavGroup {
    id: NavGroupId;
    label: string;
    items: readonly NavItem[];
  }

  const NAV_GROUPS: readonly NavGroup[] = [
    {
      id: 'monitoring',
      label: 'Monitoring',
      items: [
        { id: 'dashboard', group: 'monitoring', label: 'Dashboard', subtitle: 'Live radio transmission scope and bridge status' },
        { id: 'activity', group: 'monitoring', label: 'Activity Log', subtitle: 'Full RX/TX transcript history and error events' }
      ]
    },
    {
      id: 'channels',
      label: 'Channels & Routing',
      items: [
        { id: 'zello', group: 'channels', label: 'Zello Channel', subtitle: 'Push-to-Talk WebSocket bridge' },
        { id: 'whatsapp', group: 'channels', label: 'WhatsApp', subtitle: 'Direct Radio Coordinator chat and contact allowlist' },
        { id: 'telegram', group: 'channels', label: 'Telegram Bot', subtitle: 'Bot API routing, chat allowlist, and Zello bridge' }
      ]
    },
    {
      id: 'agent',
      label: 'AI Agent & Persona',
      items: [
        { id: 'antigravity', group: 'agent', label: 'Antigravity CLI', subtitle: 'Gemini Live voice and host agent bridge' },
        { id: 'terminal', group: 'agent', label: 'Antigravity Terminal', subtitle: 'Interactive agy CLI sandbox and Google Auth login' },
        { id: 'graph', group: 'agent', label: 'Code Graph', subtitle: 'Scanned codebase nodes and module dependency graph' },
        { id: 'soul', group: 'agent', label: 'Soul & Memory', subtitle: 'AI persona, speaking rules, and long-term memory' },
        { id: 'skills', group: 'agent', label: 'Gemini Skills', subtitle: 'Add and manage SKILL.md runbooks for Gemini CLI' },
        { id: 'subagents', group: 'agent', label: 'Subagents & Jobs', subtitle: 'Live background workers and execution logs' },
        { id: 'schedules', group: 'agent', label: 'Cron & Reminders', subtitle: 'Smart reminders, cronjobs, and automated AI tasks' },
        { id: 'mcp', group: 'agent', label: 'MCP Servers', subtitle: 'Register and manage Antigravity tool servers' }
      ]
    },
    {
      id: 'voice',
      label: 'Voice Pipeline',
      items: [
        { id: 'stt', group: 'voice', label: 'Speech-to-Text', subtitle: 'Inbound transcription and voice identity' },
        { id: 'tts', group: 'voice', label: 'Text-to-Speech', subtitle: 'Outbound speech synthesis and radio FX' },
        { id: 'f5studio', group: 'voice', label: 'F5-TTS Studio', subtitle: 'Clone voices, upload audio profiles, and test GPU TTS' }
      ]
    },
    {
      id: 'ops',
      label: 'Tools & Vault',
      items: [
        { id: 'files', group: 'ops', label: 'File Manager', subtitle: 'Manage WhatsApp files, bot outputs, and uploads' },
        { id: 'vault', group: 'ops', label: 'Credential Vault', subtitle: 'Encrypted zero-exposure broker secrets' },
        { id: 'test', group: 'ops', label: 'Test Bench', subtitle: 'Live audio and bridge diagnostics' }
      ]
    }
  ];

  const ALL_NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

  let theme = $state<DaisyTheme>(DEFAULT_LIGHT_THEME);
  let desktopSidebarOpen = $state(true);
  let mobileDrawerOpen = $state(false);
  let isDesktop = $state(true);

  let collapsedGroups = $state<Record<NavGroupId, boolean>>({
    monitoring: false,
    channels: false,
    agent: false,
    voice: false,
    ops: false
  });

  let authChecked = $state(false);
  let authenticated = $state(false);

  let activeTab = $state<TabId>('dashboard');
  let config = $state<MaskedAppConfig | null>(null);
  let configLoading = $state(false);
  let configError = $state<string | null>(null);

  let snapshot = $state<BridgeSnapshot | null>(null);
  let ffmpegAvailable = $state(true);

  let logs = $state<ActivityLogEntry[]>([]);
  let logsLoading = $state(false);
  let logsError = $state<string | null>(null);

  let unsubscribeSse: (() => void) | null = null;

  const activeNav = $derived(ALL_NAV_ITEMS.find((item) => item.id === activeTab) ?? ALL_NAV_ITEMS[0]);
  const activeGroup = $derived(NAV_GROUPS.find((g) => g.id === activeNav.group) ?? NAV_GROUPS[0]);
  const darkActive = $derived(isDarkDaisyTheme(theme));
  const errorLogCount = $derived(logs.filter((entry) => entry.status === 'error').length);

  function applyTheme(next: DaisyTheme) {
    theme = next;
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('mz_theme', next);
  }

  function handleThemeChange(event: Event) {
    const value = (event.currentTarget as HTMLSelectElement).value;
    if (isDaisyTheme(value)) {
      applyTheme(value);
    }
  }

  function toggleLightDark() {
    applyTheme(darkActive ? DEFAULT_LIGHT_THEME : DEFAULT_DARK_THEME);
  }

  function toggleSidebar() {
    if (isDesktop) {
      desktopSidebarOpen = !desktopSidebarOpen;
      localStorage.setItem('mz_sidebar_open', desktopSidebarOpen ? '1' : '0');
    } else {
      mobileDrawerOpen = !mobileDrawerOpen;
    }
  }

  function toggleGroup(groupId: NavGroupId) {
    collapsedGroups = {
      ...collapsedGroups,
      [groupId]: !collapsedGroups[groupId]
    };
  }

  function selectTab(next: TabId) {
    activeTab = next;
    mobileDrawerOpen = false;
    const targetItem = ALL_NAV_ITEMS.find((i) => i.id === next);
    if (targetItem && collapsedGroups[targetItem.group]) {
      collapsedGroups = { ...collapsedGroups, [targetItem.group]: false };
    }
  }

  function serviceStateForTab(tab: TabId): ServiceState | null {
    if (!snapshot) return null;
    if (tab === 'zello') return snapshot.zello.state;
    if (tab === 'antigravity') return snapshot.antigravity.state;
    if (tab === 'whatsapp') return snapshot.whatsapp.state;
    if (tab === 'telegram') return snapshot.telegram.state;
    if (tab === 'stt') return snapshot.stt.state;
    if (tab === 'tts') return snapshot.tts.state;
    return null;
  }

  function statusDotClass(state: ServiceState | null): string {
    switch (state) {
      case 'connected':
        return 'bg-success';
      case 'connecting':
      case 'reconnecting':
      case 'needs_qr':
        return 'bg-warning';
      case 'error':
        return 'bg-error';
      default:
        return 'bg-base-content/30';
    }
  }

  function statusShortText(state: ServiceState | null): string {
    switch (state) {
      case 'connected':
        return 'Online';
      case 'connecting':
      case 'reconnecting':
        return 'Sync';
      case 'needs_qr':
        return 'QR';
      case 'error':
        return 'Err';
      default:
        return 'Off';
    }
  }

  function formatUptime(sec: number | undefined): string {
    if (sec === undefined || sec < 0) return '0m';
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    if (hrs > 0) return `${hrs}h ${mins}m`;
    return `${mins}m`;
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      if (mobileDrawerOpen) mobileDrawerOpen = false;
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key === '\\') {
      event.preventDefault();
      toggleSidebar();
    }
  }

  async function loadDashboardData() {
    configLoading = true;
    logsLoading = true;
    configError = null;
    logsError = null;

    try {
      const [cfg, statusRes, logRes] = await Promise.all([
        api.getConfig(),
        api.getStatus(),
        api.getLogs()
      ]);
      config = cfg;
      snapshot = statusRes;
      ffmpegAvailable = statusRes.ffmpeg;
      logs = logRes.items;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load dashboard data.';
      configError = msg;
      logsError = msg;
    } finally {
      configLoading = false;
      logsLoading = false;
    }

    if (unsubscribeSse) unsubscribeSse();
    unsubscribeSse = subscribeEvents({
      onSnapshot: (snap) => {
        snapshot = snap;
      },
      onLog: (entry) => {
        logs = [entry, ...logs.filter((l) => l.id !== entry.id)].slice(0, 150);
      }
    });
  }

  async function handleAuthenticated() {
    authenticated = true;
    await loadDashboardData();
  }

  async function handleLogout() {
    if (unsubscribeSse) {
      unsubscribeSse();
      unsubscribeSse = null;
    }
    await api.logout().catch(() => {});
    authenticated = false;
    mobileDrawerOpen = false;
    config = null;
    snapshot = null;
    logs = [];
  }

  async function handleClearLogs() {
    try {
      await api.clearLogs();
      logs = [];
    } catch (err) {
      logsError = err instanceof Error ? err.message : 'Failed to clear logs.';
    }
  }

  onMount(() => {
    const savedTheme = localStorage.getItem('mz_theme');
    if (isDaisyTheme(savedTheme)) {
      applyTheme(savedTheme);
    } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      applyTheme(DEFAULT_DARK_THEME);
    } else {
      applyTheme(DEFAULT_LIGHT_THEME);
    }

    const savedSidebar = localStorage.getItem('mz_sidebar_open');
    if (savedSidebar === '0') desktopSidebarOpen = false;

    const desktopMq = window.matchMedia('(min-width: 1024px)');
    const syncViewport = () => {
      isDesktop = desktopMq.matches;
      if (desktopMq.matches) mobileDrawerOpen = false;
    };
    syncViewport();
    desktopMq.addEventListener('change', syncViewport);

    void (async () => {
      try {
        const res = await api.checkAuth();
        authenticated = res.authenticated;
        if (authenticated) {
          await loadDashboardData();
        }
      } catch {
        authenticated = false;
      } finally {
        authChecked = true;
      }
    })();

    return () => {
      desktopMq.removeEventListener('change', syncViewport);
      if (unsubscribeSse) unsubscribeSse();
    };
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#snippet navIcon(id: TabId, size: number)}
  {#if id === 'dashboard'}
    <Gauge {size} />
  {:else if id === 'activity'}
    <Activity {size} />
  {:else if id === 'zello'}
    <Radio {size} />
  {:else if id === 'antigravity'}
    <Bot {size} />
  {:else if id === 'terminal'}
    <Terminal {size} />
  {:else if id === 'graph'}
    <GitFork {size} />
  {:else if id === 'subagents'}
    <Layers {size} />
  {:else if id === 'schedules'}
    <CalendarClock {size} />
  {:else if id === 'skills'}
    <BookMarked {size} />
  {:else if id === 'mcp'}
    <Plug {size} />
  {:else if id === 'soul'}
    <BookUser {size} />
  {:else if id === 'whatsapp'}
    <MessageSquare {size} />
  {:else if id === 'telegram'}
    <Send {size} />
  {:else if id === 'stt'}
    <Mic {size} />
  {:else if id === 'tts'}
    <Volume2 {size} />
  {:else if id === 'f5studio'}
    <AudioLines {size} />
  {:else if id === 'files'}
    <FolderOpen {size} />
  {:else if id === 'vault'}
    <KeyRound {size} />
  {:else}
    <FlaskConical {size} />
  {/if}
{/snippet}

{#snippet sidebarInner(isMobile: boolean)}
  <div class="sidebar-brand">
    <div class="flex items-center gap-2.5 min-w-0">
      <div class="brand-mark" aria-hidden="true">
        <Radio size={17} />
      </div>
      <div class="min-w-0">
        <div class="font-semibold text-sm leading-tight truncate">Antigravity-Zello-Agent</div>
        <div class="text-xs text-secondary truncate">Operator Console</div>
      </div>
    </div>

    <button
      type="button"
      class="btn btn-ghost btn-sm btn-square min-h-10 min-w-10"
      aria-label={isMobile ? 'Close navigation drawer' : 'Hide navigation sidebar'}
      title={isMobile ? 'Close menu (Esc)' : 'Hide sidebar (Ctrl/Cmd+\\)'}
      onclick={() => (isMobile ? (mobileDrawerOpen = false) : toggleSidebar())}
    >
      {#if isMobile}
        <X size={18} />
      {:else}
        <PanelLeftClose size={17} />
      {/if}
    </button>
  </div>

  <nav class="sidebar-nav" aria-label="Primary console navigation">
    {#each NAV_GROUPS as group (group.id)}
      {@const isCollapsed = collapsedGroups[group.id]}
      <div class="nav-group">
        <button
          type="button"
          class="nav-group-header"
          aria-expanded={!isCollapsed}
          onclick={() => toggleGroup(group.id)}
        >
          <span class="nav-group-title">{group.label}</span>
          <span class="nav-group-meta">
            {#if isCollapsed}
              <span class="mono">{group.items.length}</span>
              <ChevronRight size={14} />
            {:else}
              <ChevronDown size={14} />
            {/if}
          </span>
        </button>

        {#if !isCollapsed}
          <ul class="nav-list">
            {#each group.items as item (item.id)}
              {@const state = serviceStateForTab(item.id)}
              {@const isActive = activeTab === item.id}
              <li>
                <button
                  type="button"
                  class="nav-item"
                  class:nav-item-active={isActive}
                  aria-current={isActive ? 'page' : undefined}
                  onclick={() => selectTab(item.id)}
                >
                  <span class="nav-item-main">
                    <span class="nav-item-icon" aria-hidden="true">
                      {@render navIcon(item.id, 16)}
                    </span>
                    <span class="truncate">{item.label}</span>
                  </span>

                  {#if item.id === 'dashboard' && snapshot?.activeRxSpeaker}
                    <span class="tag tag-ok mono text-[10px] py-0 px-1.5">RX</span>
                  {:else if item.id === 'dashboard' && (snapshot?.activeTxQueueSize ?? 0) > 0}
                    <span class="tag tag-tx mono text-[10px] py-0 px-1.5">TX</span>
                  {:else if item.id === 'activity' && errorLogCount > 0}
                    <span class="badge badge-xs badge-error mono">{errorLogCount}</span>
                  {:else if item.id === 'activity' && logs.length > 0}
                    <span class="text-xs mono text-secondary">{logs.length}</span>
                  {:else if state}
                    <span class="nav-status" title={`Status: ${state}`}>
                      <span
                        class={`w-2 h-2 rounded-full shrink-0 ${statusDotClass(state)}`}
                        aria-hidden="true"
                      ></span>
                      <span class="sr-only">{statusShortText(state)}</span>
                    </span>
                  {/if}
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/each}
  </nav>

  <div class="sidebar-footer">
    <div class="space-y-1.5">
      <label for={isMobile ? 'mobile-theme-select' : 'desktop-theme-select'} class="theme-label">
        <Palette size={13} />
        <span>Console Theme</span>
      </label>
      <select
        id={isMobile ? 'mobile-theme-select' : 'desktop-theme-select'}
        class="select select-sm select-bordered w-full min-h-10"
        value={theme}
        onchange={handleThemeChange}
      >
        {#each DAISY_THEMES as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
    </div>

    <div class="sidebar-session-row">
      <span class="inline-flex items-center gap-1.5 text-xs text-secondary">
        <ShieldCheck size={14} class="text-success shrink-0" />
        <span>Protected Session</span>
      </span>

      <button
        type="button"
        class="btn btn-ghost btn-xs min-h-9 px-2 gap-1 text-error"
        onclick={handleLogout}
      >
        <LogOut size={13} />
        <span>Sign Out</span>
      </button>
    </div>
  </div>
{/snippet}

{#if !authChecked}
  <main class="min-h-dvh flex flex-col items-center justify-center gap-3 bg-base-200 text-base-content p-6">
    <span class="loading loading-spinner loading-md text-primary" aria-hidden="true"></span>
    <p class="text-sm text-secondary">Checking operator session...</p>
  </main>
{:else if !authenticated}
  <LoginView
    {theme}
    onSelectTheme={applyTheme}
    onToggleLightDark={toggleLightDark}
    onAuthenticated={handleAuthenticated}
  />
{:else}
  <div class="console-shell">
    <!-- Desktop collapsible sidebar drawer -->
    <aside
      class="desktop-sidebar"
      class:desktop-sidebar-hidden={!desktopSidebarOpen}
      aria-label="Navigation sidebar"
      aria-hidden={!desktopSidebarOpen}
      inert={!desktopSidebarOpen}
    >
      <div class="desktop-sidebar-inner">
        {@render sidebarInner(false)}
      </div>
    </aside>

    <!-- Mobile / Tablet slide-over navigation drawer -->
    {#if mobileDrawerOpen}
      <div class="overlay-backdrop lg:hidden" role="presentation" onclick={() => (mobileDrawerOpen = false)}></div>
      <div
        class="mobile-drawer lg:hidden"
        role="dialog"
        aria-modal="true"
        aria-label="Navigation menu"
      >
        {@render sidebarInner(true)}
      </div>
    {/if}

    <!-- Main column -->
    <div class="console-main">
      <header class="topbar">
        <div class="topbar-left">
          <button
            type="button"
            class="btn btn-ghost btn-sm min-h-11 gap-2 px-2.5"
            aria-label={isDesktop
              ? desktopSidebarOpen
                ? 'Hide navigation sidebar'
                : 'Show navigation sidebar'
              : 'Open navigation menu'}
            aria-expanded={isDesktop ? desktopSidebarOpen : mobileDrawerOpen}
            title={isDesktop ? 'Toggle sidebar (Ctrl/Cmd+\\)' : 'Open navigation menu'}
            onclick={toggleSidebar}
          >
            {#if isDesktop && desktopSidebarOpen}
              <PanelLeftClose size={18} />
            {:else}
              <PanelLeftOpen size={18} />
            {/if}
            <span class="text-xs font-medium lg:hidden">Menu</span>
            {#if isDesktop && !desktopSidebarOpen}
              <span class="hidden lg:inline text-xs font-medium">Sidebar</span>
            {/if}
          </button>

          <div class="topbar-divider" aria-hidden="true"></div>

          <div class="flex items-center gap-2.5 min-w-0">
            <div class="topbar-icon" aria-hidden="true">
              {@render navIcon(activeTab, 16)}
            </div>
            <div class="min-w-0">
              <div class="topbar-breadcrumb hidden sm:block">{activeGroup.label}</div>
              <h1 class="topbar-title truncate">{activeNav.label}</h1>
            </div>
          </div>
        </div>

        <div class="topbar-right">
          {#if snapshot?.activeRxSpeaker}
            <button
              type="button"
              class="btn btn-sm min-h-10 btn-success gap-1.5 mono text-xs"
              onclick={() => selectTab('dashboard')}
            >
              <Waves size={14} />
              <span>RX: {snapshot.activeRxSpeaker}</span>
            </button>
          {:else if (snapshot?.activeTxQueueSize ?? 0) > 0}
            <button
              type="button"
              class="btn btn-sm min-h-10 btn-primary gap-1.5 mono text-xs"
              onclick={() => selectTab('dashboard')}
            >
              <Waves size={14} />
              <span>TX ({snapshot?.activeTxQueueSize})</span>
            </button>
          {/if}

          {#if snapshot}
            <div class="uptime-chip hidden md:inline-flex mono" title="Bridge process uptime">
              <Clock size={13} />
              <span>Up {formatUptime(snapshot.uptimeSec)}</span>
            </div>
          {/if}

          <button
            type="button"
            class="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
            onclick={toggleLightDark}
            aria-label={darkActive ? 'Switch to light theme' : 'Switch to dark theme'}
            title={darkActive ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {#if darkActive}
              <Sun size={17} />
            {:else}
              <Moon size={17} />
            {/if}
          </button>
        </div>
      </header>

      <main class="workspace-scroll">
        <div class="workspace-container">
          {#if activeTab !== 'dashboard'}
            <StatusStrip
              {snapshot}
              {ffmpegAvailable}
              {activeTab}
              antigravityEnabled={Boolean(config?.antigravity.enabled)}
              telegramEnabled={Boolean(config?.telegram.enabled)}
              onSelectTab={(tab) => selectTab(tab)}
            />
          {/if}

          <div class="workspace-primary">
            {#if activeTab === 'dashboard'}
              <DashboardTab
                {snapshot}
                {config}
                {logs}
                {ffmpegAvailable}
                onNavigate={(tab) => selectTab(tab)}
              />
            {:else if activeTab === 'activity'}
              <ActivityLogTab
                {logs}
                loading={logsLoading}
                error={logsError}
                onClear={handleClearLogs}
                onRetry={loadDashboardData}
              />
            {:else if activeTab === 'files'}
              <FileManagerTab whatsappConnected={snapshot?.whatsapp.state === 'connected'} />
            {:else if activeTab === 'graph'}
              <CodeGraphTab />
            {:else if configLoading && !config}
              <div class="panel flex items-center gap-3 text-sm text-secondary">
                <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
                <span>Loading saved bridge configuration...</span>
              </div>
            {:else if configError && !config}
              <div class="panel space-y-3">
                <div class="banner banner-err" role="alert">{configError}</div>
                <div class="actions-row">
                  <button type="button" class="btn btn-primary gap-2" onclick={loadDashboardData}>
                    <RefreshCw size={16} />
                    <span>Retry Loading Config</span>
                  </button>
                </div>
              </div>
            {:else if config}
              {#if activeTab === 'zello'}
                <ZelloTab
                  config={config.zello}
                  status={snapshot?.zello ?? null}
                  onSaved={(next) => (config = next)}
                />
              {:else if activeTab === 'antigravity'}
                <AntigravityTab
                  config={config.antigravity}
                  status={snapshot?.antigravity ?? null}
                  onSaved={(next) => (config = next)}
                />
              {:else if activeTab === 'terminal'}
                <TerminalTab
                  antigravityEnabled={Boolean(config.antigravity.enabled)}
                  onConfigUpdated={(next) => (config = next)}
                />
              {:else if activeTab === 'subagents'}
                <SubagentsTab antigravityEnabled={Boolean(config.antigravity.enabled)} />
              {:else if activeTab === 'schedules'}
                <SchedulesTab antigravityEnabled={Boolean(config.antigravity.enabled)} />
              {:else if activeTab === 'skills'}
                <SkillsTab antigravityEnabled={Boolean(config.antigravity.enabled)} />
              {:else if activeTab === 'mcp'}
                <McpTab antigravityEnabled={Boolean(config.antigravity.enabled)} />
              {:else if activeTab === 'soul'}
                <SoulMemoryTab
                  config={config.soul}
                  onSaved={(next) => (config = next)}
                />
              {:else if activeTab === 'whatsapp'}
                <WhatsAppTab
                  config={config.whatsapp}
                  status={snapshot?.whatsapp ?? null}
                  pausedByAntigravity={config.antigravity.enabled && config.antigravity.disableWhatsAppWhenActive}
                  onSaved={(next) => (config = next)}
                  onSnapshot={(snap) => (snapshot = snap)}
                />
              {:else if activeTab === 'telegram'}
                <TelegramTab
                  config={config.telegram}
                  status={snapshot?.telegram ?? null}
                  onSaved={(next) => (config = next)}
                  onSnapshot={(snap) => (snapshot = snap)}
                />
              {:else if activeTab === 'stt'}
                <SttTab
                  config={config.stt}
                  voiceIdentityConfig={config.voiceIdentity}
                  status={snapshot?.stt ?? null}
                  onSaved={(next) => (config = next)}
                />
              {:else if activeTab === 'tts'}
                <TtsTab
                  config={config.tts}
                  status={snapshot?.tts ?? null}
                  onSaved={(next) => (config = next)}
                />
              {:else if activeTab === 'f5studio'}
                <F5TtsStudioTab
                  ttsConfig={config.tts}
                  onConfigSaved={(next) => (config = next)}
                />
              {:else if activeTab === 'vault'}
                <VaultTab />
              {:else if activeTab === 'test'}
                <TestBenchTab {snapshot} />
              {/if}
            {/if}
          </div>
        </div>
      </main>
    </div>
  </div>
{/if}

<style>
  .text-secondary {
    color: var(--text-secondary);
  }

  .console-shell {
    display: flex;
    min-height: 100dvh;
    width: 100%;
    background: var(--bg-canvas);
    color: var(--text-primary);
  }

  /* Desktop collapsible sidebar */
  .desktop-sidebar {
    display: none;
  }

  @media (min-width: 1024px) {
    .desktop-sidebar {
      display: block;
      width: 268px;
      flex-shrink: 0;
      border-right: 1px solid var(--border-subtle);
      background: var(--bg-surface);
      position: sticky;
      top: 0;
      height: 100dvh;
      overflow: hidden;
      transition: width 150ms ease-out, border-color 150ms ease-out;
    }

    .desktop-sidebar-hidden {
      width: 0;
      border-right-color: transparent;
      visibility: hidden;
    }

    .desktop-sidebar-inner {
      width: 268px;
      height: 100%;
      display: flex;
      flex-direction: column;
    }
  }

  /* Mobile slide-over drawer */
  .overlay-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.48);
    z-index: 40;
  }

  .mobile-drawer {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: min(300px, 86vw);
    background: var(--bg-surface);
    border-right: 1px solid var(--border-subtle);
    box-shadow: var(--shadow-modal);
    z-index: 50;
    display: flex;
    flex-direction: column;
  }

  .sidebar-brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 12px 0 16px;
    height: 60px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--border-subtle);
  }

  .brand-mark {
    width: 34px;
    height: 34px;
    border-radius: 6px;
    background: var(--accent);
    color: var(--accent-ink);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .sidebar-nav {
    flex: 1;
    overflow-y: auto;
    padding: 12px 10px 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .nav-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .nav-group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 4px 8px;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    text-align: left;
    min-height: 32px;
    transition: color 120ms ease-out, background-color 120ms ease-out;
  }

  .nav-group-header:hover {
    color: var(--text-primary);
    background: var(--bg-subtle);
  }

  .nav-group-title {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .nav-group-meta {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.75rem;
  }

  .nav-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .nav-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    min-height: 40px;
    padding: 7px 10px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--text-primary);
    font-size: 0.875rem;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background-color 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
  }

  @media (pointer: coarse) {
    .nav-item {
      min-height: 44px;
    }
  }

  .nav-item:hover {
    background: var(--bg-subtle);
  }

  .nav-item-active {
    background: color-mix(in oklab, var(--accent) 12%, var(--bg-surface));
    border-color: color-mix(in oklab, var(--accent) 38%, transparent);
    color: var(--text-primary);
    font-weight: 600;
  }

  .nav-item-active .nav-item-icon {
    color: var(--accent);
  }

  .nav-item-main {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }

  .nav-item-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .nav-status {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }

  .sidebar-footer {
    border-top: 1px solid var(--border-subtle);
    padding: 12px 14px;
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    gap: 10px;
    flex-shrink: 0;
  }

  .theme-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-secondary);
  }

  .sidebar-session-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 2px;
  }

  /* Main content column */
  .console-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    height: 60px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 12px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
  }

  @media (min-width: 640px) {
    .topbar {
      padding: 0 20px;
    }
  }

  .topbar-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1;
  }

  .topbar-divider {
    width: 1px;
    height: 24px;
    background: var(--border-subtle);
    flex-shrink: 0;
  }

  .topbar-icon {
    width: 32px;
    height: 32px;
    border-radius: 6px;
    background: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    color: var(--accent);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .topbar-breadcrumb {
    font-size: 0.75rem;
    line-height: 1.2;
    color: var(--text-secondary);
  }

  .topbar-title {
    margin: 0;
    font-size: 0.9375rem;
    font-weight: 600;
    line-height: 1.3;
    color: var(--text-primary);
  }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .uptime-chip {
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 4px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .workspace-scroll {
    flex: 1;
    width: 100%;
    padding: 16px 12px 36px;
  }

  @media (min-width: 640px) {
    .workspace-scroll {
      padding: 20px 24px 44px;
    }
  }

  .workspace-container {
    width: 100%;
    max-width: 1200px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .workspace-primary {
    min-width: 0;
  }
</style>
