<script lang="ts">
  import {
    AlertCircle,
    Eye,
    EyeOff,
    Lock,
    LogIn,
    Moon,
    Palette,
    Radio,
    ShieldAlert,
    Sun
  } from '@lucide/svelte';
  import { ApiError, api } from '../lib/api.js';
  import {
    DAISY_THEMES,
    isDarkDaisyTheme,
    isDaisyTheme,
    type DaisyTheme
  } from '../lib/themes.js';

  interface Props {
    theme: DaisyTheme;
    onSelectTheme: (next: DaisyTheme) => void;
    onToggleLightDark: () => void;
    onAuthenticated: () => void;
  }

  let { theme, onSelectTheme, onToggleLightDark, onAuthenticated }: Props = $props();

  let password = $state('');
  let showPassword = $state(false);
  let submitting = $state(false);
  let errorMessage = $state<string | null>(null);
  let lockoutRemaining = $state(0);

  const darkActive = $derived(isDarkDaisyTheme(theme));

  $effect(() => {
    if (lockoutRemaining <= 0) return;
    const timer = setInterval(() => {
      lockoutRemaining = Math.max(0, lockoutRemaining - 1);
    }, 1000);
    return () => clearInterval(timer);
  });

  function handleThemeChange(event: Event) {
    const next = (event.currentTarget as HTMLSelectElement).value;
    if (isDaisyTheme(next)) {
      onSelectTheme(next);
    }
  }

  async function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (lockoutRemaining > 0) return;
    if (!password.trim()) {
      errorMessage = 'Enter the operator password to sign in.';
      return;
    }

    submitting = true;
    errorMessage = null;
    try {
      await api.login(password);
      password = '';
      showPassword = false;
      lockoutRemaining = 0;
      onAuthenticated();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSec) {
        lockoutRemaining = err.retryAfterSec;
      }
      errorMessage = err instanceof Error ? err.message : 'Sign-in failed.';
    } finally {
      submitting = false;
    }
  }
</script>

<main class="min-h-dvh flex items-center justify-center bg-base-200 text-base-content px-4 py-8">
  <div class="panel w-full max-w-md space-y-5">
    <div class="flex items-start justify-between gap-3 pb-4 border-b border-base-300">
      <div class="flex items-center gap-3 min-w-0">
        <div
          class="w-10 h-10 rounded-md bg-primary text-primary-content flex items-center justify-center shrink-0"
          aria-hidden="true"
        >
          <Radio size={20} />
        </div>
        <div class="min-w-0">
          <h1 class="text-lg font-semibold leading-tight m-0">Antigravity-Zello-Agent</h1>
          <p class="text-xs text-base-content/75 mt-0.5 m-0">
            Zello Push-to-Talk to AI voice bridge
          </p>
        </div>
      </div>

      <button
        type="button"
        class="btn btn-ghost btn-sm btn-square min-h-11 min-w-11 shrink-0"
        onclick={onToggleLightDark}
        aria-label={darkActive ? 'Switch to light theme' : 'Switch to dark theme'}
        title={darkActive ? 'Switch to light theme' : 'Switch to dark theme'}
      >
        {#if darkActive}
          <Sun size={18} />
        {:else}
          <Moon size={18} />
        {/if}
      </button>
    </div>

    <form onsubmit={handleSubmit} class="space-y-4">
      <div class="field">
        <label for="admin-password" class="flex items-center gap-1.5">
          <Lock size={14} />
          <span>Operator Password</span>
        </label>
        <div class="secret-input-row">
          <input
            id="admin-password"
            class="input input-bordered"
            type={showPassword ? 'text' : 'password'}
            autocomplete="current-password"
            placeholder="Enter ADMIN_PASSWORD"
            bind:value={password}
            disabled={submitting || lockoutRemaining > 0}
          />
          <button
            type="button"
            class="btn btn-outline btn-square min-h-11 min-w-11 shrink-0"
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
            onclick={() => (showPassword = !showPassword)}
            disabled={submitting || lockoutRemaining > 0}
          >
            {#if showPassword}
              <EyeOff size={17} />
            {:else}
              <Eye size={17} />
            {/if}
          </button>
        </div>
        <p class="field-hint">
          Protected by login rate limiting. Configured via <span class="mono">ADMIN_PASSWORD</span>.
        </p>
      </div>

      {#if lockoutRemaining > 0}
        <div class="banner banner-warn flex items-center gap-2 mt-0" role="alert">
          <ShieldAlert size={17} class="shrink-0" />
          <span>Sign-in temporarily locked. Retry in <strong class="mono">{lockoutRemaining}s</strong>.</span>
        </div>
      {:else if errorMessage}
        <div class="banner banner-err flex items-center gap-2 mt-0" role="alert">
          <AlertCircle size={17} class="shrink-0" />
          <span>{errorMessage}</span>
        </div>
      {/if}

      <button
        type="submit"
        class="btn btn-primary w-full min-h-11 gap-2"
        disabled={submitting || lockoutRemaining > 0}
      >
        <LogIn size={17} />
        <span>
          {#if lockoutRemaining > 0}
            Locked ({lockoutRemaining}s)
          {:else if submitting}
            Signing in...
          {:else}
            Sign In to Console
          {/if}
        </span>
      </button>
    </form>

    <div class="pt-3 border-t border-base-300 flex flex-wrap items-center justify-between gap-3">
      <label for="login-theme-select" class="flex items-center gap-1.5 text-xs text-base-content/75">
        <Palette size={14} />
        <span>Theme</span>
      </label>
      <select
        id="login-theme-select"
        class="select select-sm select-bordered min-h-10 w-48"
        value={theme}
        onchange={handleThemeChange}
      >
        {#each DAISY_THEMES as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
    </div>
  </div>
</main>
