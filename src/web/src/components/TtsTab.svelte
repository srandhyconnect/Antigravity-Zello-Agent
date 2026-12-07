<script lang="ts">
  import { Eye, EyeOff, Save, Volume2 } from '@lucide/svelte';
  import type {
    ElevenLabsOutputFormat,
    GoogleCloudTtsEncoding,
    MaskedAppConfig,
    MaskedTtsConfig,
    QwenTtsFormat,
    QwenTtsSampleRate,
    ServiceStatusDetail,
    TtsProviderId
  } from '../../../shared/types.js';
  import { api } from '../lib/api.js';
  import RichTextEditor from './RichTextEditor.svelte';

  interface Props {
    config: MaskedTtsConfig;
    status: ServiceStatusDetail | null;
    onSaved: (next: MaskedAppConfig) => void;
  }

  const QWEN_LANGUAGES = [
    'Auto',
    'Chinese',
    'English',
    'German',
    'Italian',
    'Portuguese',
    'Spanish',
    'Japanese',
    'Korean',
    'French',
    'Russian'
  ] as const;

  const ELEVENLABS_LANGUAGES = [
    { value: 'Auto', label: 'Auto (omit language_code)' },
    { value: 'id', label: 'Indonesian (id)' },
    { value: 'en', label: 'English (en)' },
    { value: 'zh', label: 'Chinese (zh)' },
    { value: 'ms', label: 'Malay (ms)' },
    { value: 'ja', label: 'Japanese (ja)' },
    { value: 'ko', label: 'Korean (ko)' }
  ] as const;

  const GOOGLE_CLOUD_LANGUAGES = [
    { value: 'Auto', label: 'Auto (derive from voice name)' },
    { value: 'id-ID', label: 'Indonesian (id-ID)' },
    { value: 'en-US', label: 'English US (en-US)' },
    { value: 'en-GB', label: 'English UK (en-GB)' },
    { value: 'ms-MY', label: 'Malay (ms-MY)' },
    { value: 'ja-JP', label: 'Japanese (ja-JP)' },
    { value: 'ko-KR', label: 'Korean (ko-KR)' },
    { value: 'cmn-CN', label: 'Chinese Mandarin (cmn-CN)' }
  ] as const;

  const GOOGLE_GEMINI_VOICES = [
    'Kore',
    'Puck',
    'Aoede',
    'Charon',
    'Fenrir',
    'Leda',
    'Zephyr',
    'Orus',
    'Achernar',
    'Sulafat'
  ] as const;

  const GOOGLE_CLOUD_VOICES = [
    'id-ID-Chirp3-HD-Kore',
    'id-ID-Chirp3-HD-Aoede',
    'id-ID-Chirp3-HD-Puck',
    'id-ID-Chirp3-HD-Charon',
    'id-ID-Chirp3-HD-Leda',
    'id-ID-Chirp3-HD-Fenrir',
    'id-ID-Chirp3-HD-Zephyr',
    'id-ID-Chirp3-HD-Achernar',
    'id-ID-Wavenet-A',
    'id-ID-Wavenet-B',
    'id-ID-Wavenet-C',
    'id-ID-Wavenet-D',
    'id-ID-Standard-A',
    'id-ID-Standard-B',
    'en-US-Chirp3-HD-Kore',
    'en-US-Chirp3-HD-Aoede'
  ] as const;

  const MICROSOFT_EDGE_VOICES = [
    'id-ID-ArdiNeural',
    'id-ID-GadisNeural',
    'en-US-EmmaMultilingualNeural',
    'en-US-AndrewMultilingualNeural',
    'en-US-BrianMultilingualNeural',
    'en-US-AvaMultilingualNeural',
    'en-US-AriaNeural',
    'en-US-GuyNeural',
    'en-US-JennyNeural',
    'en-GB-SoniaNeural',
    'en-GB-RyanNeural',
    'ms-MY-OsmanNeural',
    'ms-MY-YasminNeural',
    'ja-JP-NanamiNeural',
    'ko-KR-SunHiNeural',
    'zh-CN-XiaoxiaoNeural'
  ] as const;

  const GOOGLE_CLOUD_ENCODINGS: Array<{ value: GoogleCloudTtsEncoding; label: string }> = [
    { value: 'MP3', label: 'MP3 (audio/mpeg)' },
    { value: 'OGG_OPUS', label: 'OGG_OPUS (audio/ogg)' },
    { value: 'LINEAR16', label: 'LINEAR16 (audio/wav)' }
  ];

  const ELEVENLABS_MODELS_WITHOUT_LANGUAGE = new Set([
    'eleven_multilingual_v2',
    'eleven_multilingual_v1',
    'eleven_monolingual_v1'
  ]);

  const ELEVENLABS_OUTPUT_FORMATS: Array<{ value: ElevenLabsOutputFormat; label: string }> = [
    { value: 'mp3_44100_128', label: 'mp3_44100_128 (MP3 44.1 kHz, 128 kbps)' },
    { value: 'mp3_44100_64', label: 'mp3_44100_64 (MP3 44.1 kHz, 64 kbps)' },
    { value: 'mp3_44100_192', label: 'mp3_44100_192 (MP3 44.1 kHz, 192 kbps)' },
    { value: 'mp3_24000_48', label: 'mp3_24000_48 (MP3 24 kHz, 48 kbps)' },
    { value: 'mp3_22050_32', label: 'mp3_22050_32 (MP3 22.05 kHz, 32 kbps)' },
    { value: 'opus_48000_64', label: 'opus_48000_64 (Opus 48 kHz, 64 kbps)' },
    { value: 'opus_48000_128', label: 'opus_48000_128 (Opus 48 kHz, 128 kbps)' },
    { value: 'wav_16000', label: 'wav_16000 (WAV 16 kHz)' },
    { value: 'wav_24000', label: 'wav_24000 (WAV 24 kHz)' },
    { value: 'pcm_16000', label: 'pcm_16000 (PCM 16 kHz, wrapped to WAV)' },
    { value: 'pcm_22050', label: 'pcm_22050 (PCM 22.05 kHz, wrapped to WAV)' },
    { value: 'pcm_24000', label: 'pcm_24000 (PCM 24 kHz, wrapped to WAV)' }
  ];

  const QWEN_SAMPLE_RATES: QwenTtsSampleRate[] = [8000, 16000, 22050, 24000, 44100, 48000];

  const PROVIDER_DEFAULTS: Record<
    TtsProviderId,
    {
      title: string;
      shortName: string;
      baseUrl: string;
      model: string;
      voice: string;
      languageType: string;
    }
  > = {
    qwen: {
      title: 'Qwen Cloud / DashScope',
      shortName: 'Qwen Cloud',
      baseUrl: 'https://dashscope-intl.aliyuncs.com',
      model: 'qwen3-tts-flash',
      voice: 'Cherry',
      languageType: 'Auto'
    },
    elevenlabs: {
      title: 'ElevenLabs',
      shortName: 'ElevenLabs',
      baseUrl: 'https://api.elevenlabs.io/v1',
      model: 'eleven_multilingual_v2',
      voice: '',
      languageType: 'Auto'
    },
    google_gemini: {
      title: 'Google Gemini TTS',
      shortName: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-3.8-flash-tts',
      voice: 'Kore',
      languageType: 'Auto'
    },
    google_gemini_live: {
      title: 'Google Gemini Live (WebSocket)',
      shortName: 'Google Gemini Live',
      baseUrl:
        'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
      model: 'gemini-2.5-flash-native-audio-preview-12-2025',
      voice: 'Kore',
      languageType: 'Auto'
    },
    google_cloud: {
      title: 'Google Cloud TTS',
      shortName: 'Google Cloud TTS',
      baseUrl: 'https://texttospeech.googleapis.com/v1',
      model: 'google-cloud-tts',
      voice: 'id-ID-Chirp3-HD-Kore',
      languageType: 'Auto'
    },
    microsoft_edge: {
      title: 'Microsoft Edge TTS (Free Neural)',
      shortName: 'Microsoft Edge TTS',
      baseUrl: 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1',
      model: 'edge-neural-tts',
      voice: 'id-ID-ArdiNeural',
      languageType: 'Auto'
    },
    f5_tts: {
      title: 'F5-TTS (Local GPU Voice Cloning)',
      shortName: 'F5-TTS GPU',
      baseUrl: 'http://100.71.188.56:50056',
      model: 'f5-tts-gpu',
      voice: 'nanas',
      languageType: 'Auto'
    }
  };

  let { config, status, onSaved }: Props = $props();

  let provider = $state<TtsProviderId>('qwen');
  let baseUrl = $state('https://dashscope-intl.aliyuncs.com');
  let model = $state('qwen3-tts-flash');
  let voice = $state('Cherry');
  let languageType = $state('Auto');
  let qwenFormat = $state<QwenTtsFormat>('mp3');
  let qwenSampleRate = $state<QwenTtsSampleRate>(22050);
  let qwenVolume = $state(50);
  let qwenRate = $state(1);
  let qwenPitch = $state(1);
  let elevenLabsOutputFormat = $state<ElevenLabsOutputFormat>('mp3_44100_128');
  let elevenLabsUseVoiceSettings = $state(false);
  let elevenLabsStability = $state(0.5);
  let elevenLabsSimilarityBoost = $state(0.75);
  let elevenLabsStyle = $state(0);
  let elevenLabsSpeed = $state(1);
  let elevenLabsSpeakerBoost = $state(true);
  let googleGeminiStylePrompt = $state('');
  let googleCloudEncoding = $state<GoogleCloudTtsEncoding>('MP3');
  let googleCloudSpeakingRate = $state(1);
  let googleCloudPitch = $state(0);
  let microsoftEdgeRate = $state(0);
  let microsoftEdgePitch = $state(0);
  let microsoftEdgeVolume = $state(0);
  let f5TtsSpeed = $state(0.95);
  let f5TtsNfeStep = $state(32);
  let f5TtsCfgStrength = $state(2.2);
  let f5TtsRemoveSilence = $state(false);
  let maxChunkChars = $state(450);
  let stripEmoji = $state(true);
  let radioFxEnabled = $state(true);
  let radioNoiseLevel = $state(0.18);
  let radioEndClickEnabled = $state(true);
  let replaceKey = $state(false);
  let apiKey = $state('');
  let revealApiKey = $state(false);

  let saving = $state(false);
  let feedback = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  let isQwenWs = $derived(provider === 'qwen' && /^wss?:\/\//i.test(baseUrl.trim()));
  let trimmedModel = $derived(model.trim());
  let isElevenLabsV3 = $derived(provider === 'elevenlabs' && trimmedModel === 'eleven_v3');
  let elevenLabsLanguageUnsupported = $derived(
    provider === 'elevenlabs' && ELEVENLABS_MODELS_WITHOUT_LANGUAGE.has(trimmedModel)
  );
  let isGoogleCloudChirp3 = $derived(provider === 'google_cloud' && /chirp3-hd/i.test(voice.trim()));

  function normalizeQwenLanguage(value: string): string {
    return (QWEN_LANGUAGES as readonly string[]).includes(value) ? value : 'Auto';
  }

  function normalizeElevenLabsLanguage(value: string): string {
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === 'auto') return 'Auto';
    const legacy: Record<string, string> = {
      indonesian: 'id',
      english: 'en',
      chinese: 'zh',
      malay: 'ms',
      japanese: 'ja',
      korean: 'ko'
    };
    const mapped = legacy[trimmed.toLowerCase()] ?? trimmed.toLowerCase();
    return ELEVENLABS_LANGUAGES.some((opt) => opt.value === mapped) ? mapped : 'Auto';
  }

  function normalizeGoogleCloudLanguage(value: string): string {
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === 'auto') return 'Auto';
    return GOOGLE_CLOUD_LANGUAGES.some((opt) => opt.value === trimmed) ? trimmed : 'Auto';
  }

  function normalizeLanguageForProvider(targetProvider: TtsProviderId, value: string): string {
    if (targetProvider === 'elevenlabs') return normalizeElevenLabsLanguage(value);
    if (targetProvider === 'google_cloud') return normalizeGoogleCloudLanguage(value);
    if (
      targetProvider === 'google_gemini' ||
      targetProvider === 'google_gemini_live' ||
      targetProvider === 'microsoft_edge'
    ) {
      return 'Auto';
    }
    if (targetProvider === 'f5_tts') {
      const clean = value.trim().toLowerCase();
      return clean === 'id' || clean === 'en' ? clean : 'Auto';
    }
    return normalizeQwenLanguage(value);
  }

  function snapV3Stability(value: number): number {
    if (value < 0.25) return 0;
    if (value < 0.75) return 0.5;
    return 1;
  }

  function getMaskedKeyPreview(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length <= 8) return '*'.repeat(trimmed.length);
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
  }

  function getApiKeyLabel(targetProvider: TtsProviderId): string {
    switch (targetProvider) {
      case 'elevenlabs':
        return 'ElevenLabs API Key';
      case 'google_gemini':
      case 'google_gemini_live':
        return 'Google AI Studio (Gemini) API Key';
      case 'google_cloud':
        return 'Google Cloud API Key';
      case 'f5_tts':
        return 'F5-TTS API Key (Optional X-API-Key)';
      default:
        return 'DashScope API Key';
    }
  }

  function getApiKeyPlaceholder(targetProvider: TtsProviderId): string {
    switch (targetProvider) {
      case 'elevenlabs':
        return 'ElevenLabs API key';
      case 'google_gemini':
      case 'google_gemini_live':
      case 'google_cloud':
        return 'AIza...';
      case 'f5_tts':
        return 'f5_... (leave blank if backend auth is disabled)';
      default:
        return 'sk-...';
    }
  }

  function getBaseUrlLabel(targetProvider: TtsProviderId): string {
    switch (targetProvider) {
      case 'elevenlabs':
        return 'ElevenLabs API Base URL';
      case 'google_gemini':
        return 'Gemini API Base URL';
      case 'google_gemini_live':
        return 'Gemini Live WebSocket Endpoint (BidiGenerateContent)';
      case 'google_cloud':
        return 'Google Cloud TTS API Base URL';
      case 'microsoft_edge':
        return 'Microsoft Edge TTS WebSocket Endpoint';
      case 'f5_tts':
        return 'F5-TTS GPU Backend URL';
      default:
        return 'DashScope Endpoint (HTTP REST or WebSocket Inference)';
    }
  }

  function getVoiceLabel(targetProvider: TtsProviderId): string {
    switch (targetProvider) {
      case 'elevenlabs':
        return 'Voice ID (voice_id)';
      case 'google_gemini':
      case 'google_gemini_live':
        return 'Prebuilt Voice Name (voiceName)';
      case 'google_cloud':
        return 'Voice Name (voice.name)';
      case 'microsoft_edge':
        return 'Microsoft Neural Voice (ShortName)';
      case 'f5_tts':
        return 'F5-TTS Voice Profile Slug';
      default:
        return 'Voice (voice)';
    }
  }

  function getVoicePlaceholder(targetProvider: TtsProviderId): string {
    switch (targetProvider) {
      case 'elevenlabs':
        return 'Voice ID from your ElevenLabs account';
      case 'google_gemini':
      case 'google_gemini_live':
        return 'Kore';
      case 'google_cloud':
        return 'id-ID-Chirp3-HD-Kore';
      case 'microsoft_edge':
        return 'id-ID-ArdiNeural';
      case 'f5_tts':
        return 'nanas';
      default:
        return 'Cherry';
    }
  }

  function syncFromConfig(source: MaskedTtsConfig) {
    provider = source.provider;
    baseUrl = source.baseUrl;
    model = source.model;
    voice = source.voice;
    languageType = normalizeLanguageForProvider(source.provider, source.languageType);
    qwenFormat = source.qwenFormat;
    qwenSampleRate = source.qwenSampleRate;
    qwenVolume = source.qwenVolume;
    qwenRate = source.qwenRate;
    qwenPitch = source.qwenPitch;
    elevenLabsOutputFormat = source.elevenLabsOutputFormat;
    elevenLabsUseVoiceSettings = source.elevenLabsUseVoiceSettings;
    elevenLabsStability =
      source.provider === 'elevenlabs' && source.model.trim() === 'eleven_v3'
        ? snapV3Stability(source.elevenLabsStability)
        : source.elevenLabsStability;
    elevenLabsSimilarityBoost = source.elevenLabsSimilarityBoost;
    elevenLabsStyle = source.elevenLabsStyle;
    elevenLabsSpeed = source.elevenLabsSpeed;
    elevenLabsSpeakerBoost = source.elevenLabsSpeakerBoost;
    googleGeminiStylePrompt = source.googleGeminiStylePrompt ?? '';
    googleCloudEncoding = source.googleCloudEncoding ?? 'MP3';
    googleCloudSpeakingRate = source.googleCloudSpeakingRate ?? 1;
    googleCloudPitch = source.googleCloudPitch ?? 0;
    microsoftEdgeRate = source.microsoftEdgeRate ?? 0;
    microsoftEdgePitch = source.microsoftEdgePitch ?? 0;
    microsoftEdgeVolume = source.microsoftEdgeVolume ?? 0;
    f5TtsSpeed = source.f5TtsSpeed ?? 0.95;
    f5TtsNfeStep = source.f5TtsNfeStep ?? 32;
    f5TtsCfgStrength = source.f5TtsCfgStrength ?? 2.2;
    f5TtsRemoveSilence = source.f5TtsRemoveSilence ?? false;
    maxChunkChars = source.maxChunkChars;
    stripEmoji = source.stripEmoji;
    radioFxEnabled = source.radioFxEnabled ?? true;
    radioNoiseLevel = source.radioNoiseLevel ?? 0.18;
    radioEndClickEnabled = source.radioEndClickEnabled ?? true;
  }

  $effect(() => {
    syncFromConfig(config);
  });

  function changeProvider(event: Event) {
    const nextProvider = (event.currentTarget as HTMLSelectElement).value as TtsProviderId;
    feedback = null;
    apiKey = '';
    revealApiKey = false;

    if (nextProvider === config.provider) {
      syncFromConfig(config);
      replaceKey = false;
      return;
    }

    const defaults = PROVIDER_DEFAULTS[nextProvider];
    provider = nextProvider;
    replaceKey = nextProvider !== 'microsoft_edge';
    baseUrl = defaults.baseUrl;
    model = defaults.model;
    voice = defaults.voice;
    languageType = defaults.languageType;
  }

  function handleModelInput() {
    if (provider === 'elevenlabs' && model.trim() === 'eleven_v3') {
      elevenLabsStability = snapV3Stability(Number(elevenLabsStability) || 0.5);
    }
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault();
    feedback = null;

    if (!baseUrl.trim()) {
      feedback = { kind: 'err', text: 'Enter the TTS API endpoint URL before saving.' };
      return;
    }
    if (provider !== 'google_cloud' && provider !== 'microsoft_edge' && provider !== 'f5_tts' && !model.trim()) {
      feedback = { kind: 'err', text: 'Enter a TTS model ID before saving.' };
      return;
    }
    if (!voice.trim()) {
      const voiceErrMap: Record<TtsProviderId, string> = {
        qwen: 'Enter a DashScope voice ID before saving.',
        elevenlabs: 'Enter an ElevenLabs voice_id before saving.',
        google_gemini: 'Enter a Gemini prebuilt voice name (for example Kore) before saving.',
        google_gemini_live: 'Enter a Gemini Live prebuilt voice name (for example Kore) before saving.',
        google_cloud: 'Enter a Google Cloud voice name (for example id-ID-Chirp3-HD-Kore) before saving.',
        microsoft_edge: 'Enter a Microsoft Neural voice name (for example id-ID-ArdiNeural) before saving.',
        f5_tts: 'Enter an F5-TTS voice profile slug (for example nanas) before saving.'
      };
      feedback = { kind: 'err', text: voiceErrMap[provider] };
      return;
    }

    const enteredApiKey = apiKey
      .trim()
      .replace(/^["']|["']$/g, '')
      .replace(/^bearer\s+/i, '')
      .trim();

    if (/^(https?|wss?):\/\//i.test(enteredApiKey)) {
      feedback = {
        kind: 'err',
        text: 'API key looks like a URL (possibly filled by browser autofill). Clear the field and paste the real provider API key.'
      };
      return;
    }

    if (provider === 'qwen' && enteredApiKey.startsWith('sk_')) {
      feedback = {
        kind: 'err',
        text: 'That key starts with sk_ (ElevenLabs format). DashScope / Qwen keys use sk- with a hyphen.'
      };
      return;
    }

    saving = true;

    const normalizedStability = isElevenLabsV3
      ? snapV3Stability(Number(elevenLabsStability))
      : Math.min(1, Math.max(0, Number(elevenLabsStability)));

    const payload: Record<string, unknown> = {
      provider,
      baseUrl: baseUrl.trim(),
      model:
        provider === 'google_cloud'
          ? 'google-cloud-tts'
          : provider === 'microsoft_edge'
            ? 'edge-neural-tts'
            : provider === 'f5_tts'
              ? 'f5-tts-gpu'
              : model.trim(),
      voice: voice.trim(),
      languageType: normalizeLanguageForProvider(provider, languageType),
      qwenFormat,
      qwenSampleRate: Number(qwenSampleRate) as QwenTtsSampleRate,
      qwenVolume: Math.round(Math.min(100, Math.max(0, Number(qwenVolume)))),
      qwenRate: Number(Math.min(2, Math.max(0.5, Number(qwenRate))).toFixed(2)),
      qwenPitch: Number(Math.min(2, Math.max(0.5, Number(qwenPitch))).toFixed(2)),
      elevenLabsOutputFormat,
      elevenLabsUseVoiceSettings,
      elevenLabsStability: Number(normalizedStability.toFixed(2)),
      elevenLabsSimilarityBoost: Number(Math.min(1, Math.max(0, Number(elevenLabsSimilarityBoost))).toFixed(2)),
      elevenLabsStyle: Number(Math.min(1, Math.max(0, Number(elevenLabsStyle))).toFixed(2)),
      elevenLabsSpeed: Number(Math.min(1.2, Math.max(0.7, Number(elevenLabsSpeed))).toFixed(2)),
      elevenLabsSpeakerBoost,
      googleGeminiStylePrompt: googleGeminiStylePrompt.trim(),
      googleCloudEncoding,
      googleCloudSpeakingRate: Number(Math.min(2, Math.max(0.25, Number(googleCloudSpeakingRate) || 1)).toFixed(2)),
      googleCloudPitch: Number(Math.min(20, Math.max(-20, Number(googleCloudPitch) || 0)).toFixed(2)),
      microsoftEdgeRate: Math.round(Math.min(100, Math.max(-50, Number(microsoftEdgeRate) || 0))),
      microsoftEdgePitch: Math.round(Math.min(50, Math.max(-50, Number(microsoftEdgePitch) || 0))),
      microsoftEdgeVolume: Math.round(Math.min(50, Math.max(-50, Number(microsoftEdgeVolume) || 0))),
      f5TtsSpeed: Number(Math.min(1.6, Math.max(0.5, Number(f5TtsSpeed) || 1)).toFixed(2)),
      f5TtsNfeStep: Math.round(Math.min(64, Math.max(8, Number(f5TtsNfeStep) || 28))),
      f5TtsCfgStrength: Number(Math.min(4, Math.max(0.5, Number(f5TtsCfgStrength) || 2)).toFixed(2)),
      f5TtsRemoveSilence,
      maxChunkChars: Number(maxChunkChars) || 450,
      stripEmoji,
      radioFxEnabled,
      radioNoiseLevel: Number(Math.min(1, Math.max(0, Number(radioNoiseLevel))).toFixed(2)),
      radioEndClickEnabled
    };

    if (provider !== 'microsoft_edge' && (enteredApiKey || replaceKey || !config.apiKey.configured)) {
      payload.apiKey = enteredApiKey;
    }

    try {
      const updated = await api.saveTts(payload);
      if (
        enteredApiKey &&
        updated.tts.apiKey.masked !== getMaskedKeyPreview(enteredApiKey)
      ) {
        onSaved(updated);
        replaceKey = false;
        apiKey = '';
        revealApiKey = false;
        feedback = {
          kind: 'err',
          text: 'TTS profile saved, but the server returned a different API key preview. Check that the dashboard is connected to the expected production instance.'
        };
        return;
      }
      replaceKey = false;
      apiKey = '';
      revealApiKey = false;
      onSaved(updated);
      feedback = { kind: 'ok', text: `${PROVIDER_DEFAULTS[provider].shortName} TTS settings saved.` };
    } catch (err) {
      feedback = { kind: 'err', text: err instanceof Error ? err.message : 'Failed to save TTS settings.' };
    } finally {
      saving = false;
    }
  }
</script>

<section class="panel" aria-label="Text to Speech configuration">
  <div class="panel-header">
    <div>
      <h2 class="panel-title flex items-center gap-2">
        <Volume2 size={18} class="text-primary shrink-0" />
        <span>Text-to-Speech ({PROVIDER_DEFAULTS[provider].title})</span>
      </h2>
      <p class="panel-desc">Converts sanitized WhatsApp AI Agent replies into voice audio for Zello playback.</p>
    </div>
    {#if provider === 'qwen'}
      <span class="tag mono">{isQwenWs ? 'Transport: WebSocket' : 'Transport: HTTP REST'}</span>
    {:else if provider === 'elevenlabs'}
      <span class="tag mono">POST /v1/text-to-speech</span>
    {:else if provider === 'google_gemini'}
      <span class="tag mono">POST :generateContent</span>
    {:else if provider === 'google_gemini_live'}
      <span class="tag mono">Transport: WebSocket (Live)</span>
    {:else if provider === 'microsoft_edge'}
      <span class="tag mono">WebSocket · Free Neural</span>
    {:else if provider === 'f5_tts'}
      <span class="tag mono">POST /v1/synthesize (GPU)</span>
    {:else}
      <span class="tag mono">POST /v1/text:synthesize</span>
    {/if}
  </div>

  {#if status?.lastError}
    <div class="banner banner-err" role="alert">
      Last TTS error: {status.lastError}
    </div>
  {/if}

  <form onsubmit={handleSave} class="form-grid two-col" autocomplete="off">
    <div class="section-divider">
      <span class="section-divider-title">Provider Credentials &amp; Voice</span>
    </div>

    <div class="field full-span">
      <label for="tts-provider">TTS Provider</label>
      <select id="tts-provider" class="select" value={provider} onchange={changeProvider}>
        <option value="qwen">Qwen Cloud / DashScope</option>
        <option value="elevenlabs">ElevenLabs</option>
        <option value="google_gemini">Google Gemini TTS (HTTP REST)</option>
        <option value="google_gemini_live">Google Gemini Live (WebSocket Audio)</option>
        <option value="google_cloud">Google Cloud TTS (Chirp 3 HD / WaveNet / Standard)</option>
        <option value="microsoft_edge">Microsoft Edge TTS (Free Neural, No API Key)</option>
        <option value="f5_tts">F5-TTS (Local GPU Voice Cloning Server)</option>
      </select>
    </div>

    {#if provider === 'microsoft_edge'}
      <div class="field full-span">
        <div class="banner banner-ok" role="status">
          Microsoft Edge Neural TTS is free and requires no API key. Pick a Microsoft Neural voice below and save to activate immediately.
        </div>
      </div>
    {:else}
      <div class="field full-span">
        <label for="tts-api-key">{getApiKeyLabel(provider)}</label>
      {#if config.apiKey.configured && !replaceKey && provider === config.provider}
        <div class="secret-box">
          <span class="mono">Saved: {config.apiKey.masked}</span>
          <button
            type="button"
            class="btn btn-compact secret-action"
            onclick={() => {
              replaceKey = true;
              revealApiKey = false;
            }}
          >
            Replace API Key
          </button>
        </div>
        {#if /^(http|wss?:)/i.test(config.apiKey.masked)}
          <div class="banner banner-err" role="alert">
            Saved API key preview (<span class="mono">{config.apiKey.masked}</span>) looks like a URL, likely from browser autofill. Click Replace API Key and save your real provider API key.
          </div>
        {/if}
      {:else}
        <div class="secret-input-row">
          <input
            id="tts-api-key"
            name="tts_provider_api_key"
            class="input mono"
            type={revealApiKey ? 'text' : 'password'}
            autocomplete="new-password"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore="true"
            placeholder={getApiKeyPlaceholder(provider)}
            bind:value={apiKey}
          />
          <button
            type="button"
            class="btn btn-outline btn-compact secret-reveal gap-1.5"
            aria-pressed={revealApiKey}
            onclick={() => (revealApiKey = !revealApiKey)}
          >
            {#if revealApiKey}
              <EyeOff size={15} />
              <span>Hide</span>
            {:else}
              <Eye size={15} />
              <span>Show</span>
            {/if}
          </button>
        </div>
        {#if config.apiKey.configured && provider === config.provider}
          <button
            type="button"
            class="btn btn-compact cancel-link"
            onclick={() => {
              replaceKey = false;
              apiKey = '';
              revealApiKey = false;
            }}
          >
            Keep Saved Key
          </button>
        {/if}
      {/if}
      <p class="field-hint">
        Switching providers requires entering the matching provider key. Saved keys stay masked; Show key reveals only the key being typed.
      </p>
      </div>
    {/if}

    <div class="field full-span">
      <label for="tts-base-url">{getBaseUrlLabel(provider)}</label>
      <input
        id="tts-base-url"
        class="input mono"
        type="text"
        list={provider === 'qwen' ? 'qwen-tts-endpoints' : undefined}
        placeholder={PROVIDER_DEFAULTS[provider].baseUrl}
        bind:value={baseUrl}
      />
      {#if provider === 'qwen'}
        <datalist id="qwen-tts-endpoints">
          <option value="https://dashscope-intl.aliyuncs.com"></option>
          <option value="https://dashscope.aliyuncs.com"></option>
          <option value="wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference/"></option>
          <option value="wss://dashscope.aliyuncs.com/api-ws/v1/inference/"></option>
          <option value="wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/inference"></option>
        </datalist>
        <p class="field-hint">
          API key and endpoint region/portal must match. HTTP REST uses <span class="mono">language_type</span>; WebSocket (<span class="mono">wss://</span>) uses format, sample rate, volume, rate, and pitch.
        </p>
      {:else if provider === 'elevenlabs'}
        <p class="field-hint">
          Use the API host, not the website domain. Default: <span class="mono">https://api.elevenlabs.io/v1</span>.
        </p>
      {:else if provider === 'google_gemini'}
        <p class="field-hint">
          Default: <span class="mono">https://generativelanguage.googleapis.com/v1beta</span>. Audio is requested with <span class="mono">responseModalities: ["AUDIO"]</span> and wrapped to WAV automatically.
        </p>
      {:else if provider === 'google_gemini_live'}
        <p class="field-hint">
          Streams native 24 kHz PCM over <span class="mono">BidiGenerateContent</span> WebSocket and wraps to WAV automatically. Uses a strict read-aloud system instruction.
        </p>
      {:else if provider === 'microsoft_edge'}
        <p class="field-hint">
          Default: <span class="mono">wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1</span>. Streams 24 kHz 48 kbps mono MP3 over WebSocket with automatic clock-skew correction.
        </p>
      {:else if provider === 'f5_tts'}
        <p class="field-hint">
          Point to your standalone F5-TTS GPU backend (for example <span class="mono">http://100.71.188.56:50056</span>). Upload and manage cloned voices in the <strong>F5-TTS Studio</strong> tab.
        </p>
      {:else}
        <p class="field-hint">
          Default: <span class="mono">https://texttospeech.googleapis.com/v1</span>. Ensure Cloud Text-to-Speech API is enabled on your Google Cloud project.
        </p>
      {/if}
    </div>

    {#if provider !== 'google_cloud' && provider !== 'microsoft_edge' && provider !== 'f5_tts'}
      <div class="field">
        <label for="tts-model">{provider === 'elevenlabs' ? 'Model ID (model_id)' : 'Model (model)'}</label>
        <input
          id="tts-model"
          class="input mono"
          type="text"
          list={provider === 'elevenlabs'
            ? 'elevenlabs-tts-models'
            : provider === 'google_gemini'
              ? 'google-gemini-tts-models'
              : provider === 'google_gemini_live'
                ? 'google-gemini-live-models'
                : 'qwen-tts-models'}
          placeholder={PROVIDER_DEFAULTS[provider].model}
          bind:value={model}
          oninput={handleModelInput}
        />
        <datalist id="qwen-tts-models">
          <option value="qwen3-tts-flash"></option>
          <option value="cosyvoice-v2"></option>
          <option value="cosyvoice-v3-flash"></option>
          <option value="qwen-audio-3.0-tts-flash"></option>
        </datalist>
        <datalist id="elevenlabs-tts-models">
          <option value="eleven_multilingual_v2"></option>
          <option value="eleven_v3"></option>
          <option value="eleven_flash_v2_5"></option>
          <option value="eleven_turbo_v2_5"></option>
        </datalist>
        <datalist id="google-gemini-tts-models">
          <option value="gemini-3.8-flash-tts"></option>
          <option value="gemini-3.8-flash-lite-tts"></option>
          <option value="gemini-3.1-flash-tts-preview"></option>
          <option value="gemini-2.5-flash-preview-tts"></option>
          <option value="gemini-2.5-pro-preview-tts"></option>
        </datalist>
        <datalist id="google-gemini-live-models">
          <option value="gemini-4-live"></option>
          <option value="gemini-3.8-live"></option>
          <option value="gemini-2.5-flash-native-audio-preview-12-2025"></option>
        </datalist>
      </div>
    {/if}

    <div class={provider === 'google_cloud' || provider === 'microsoft_edge' || provider === 'f5_tts' ? 'field full-span' : 'field'}>
      <label for="tts-voice">{getVoiceLabel(provider)}</label>
      <input
        id="tts-voice"
        class="input mono"
        type="text"
        list={provider === 'google_gemini' || provider === 'google_gemini_live'
          ? 'google-gemini-tts-voices'
          : provider === 'google_cloud'
            ? 'google-cloud-tts-voices'
            : provider === 'microsoft_edge'
              ? 'microsoft-edge-tts-voices'
              : undefined}
        placeholder={getVoicePlaceholder(provider)}
        bind:value={voice}
      />
      <datalist id="google-gemini-tts-voices">
        {#each GOOGLE_GEMINI_VOICES as v}
          <option value={v}></option>
        {/each}
      </datalist>
      <datalist id="google-cloud-tts-voices">
        {#each GOOGLE_CLOUD_VOICES as v}
          <option value={v}></option>
        {/each}
      </datalist>
      <datalist id="microsoft-edge-tts-voices">
        {#each MICROSOFT_EDGE_VOICES as v}
          <option value={v}></option>
        {/each}
      </datalist>
      <p class="field-hint">
        {#if provider === 'elevenlabs'}
          Sent in the path /v1/text-to-speech/{'{voice_id}'}.
        {:else if provider === 'google_gemini' || provider === 'google_gemini_live'}
          Prebuilt Gemini speaker name (for example Kore, Puck, Aoede, Charon, Leda, Zephyr). Supports Indonesian and mixed English automatically.
        {:else if provider === 'google_cloud'}
          Examples: <span class="mono">id-ID-Chirp3-HD-Kore</span>, <span class="mono">id-ID-Chirp3-HD-Aoede</span>, <span class="mono">id-ID-Wavenet-A</span>, <span class="mono">id-ID-Standard-A</span>.
        {:else if provider === 'microsoft_edge'}
          Indonesian Neural voices: <span class="mono">id-ID-ArdiNeural</span> (male), <span class="mono">id-ID-GadisNeural</span> (female). Multilingual: <span class="mono">en-US-EmmaMultilingualNeural</span>, <span class="mono">en-US-AndrewMultilingualNeural</span>.
        {:else if provider === 'f5_tts'}
          Enter any voice profile slug from your <strong>F5-TTS Studio</strong> tab (for example <span class="mono">nanas</span>, <span class="mono">enzy</span>, <span class="mono">acil_munah</span>, <span class="mono">tirta</span>, <span class="mono">hayley</span>, or your uploaded voice).
        {:else}
          Examples: Cherry, Ethan, Serena, longxiaochun_v2, or your cloned voice ID.
        {/if}
      </p>
    </div>

    {#if provider === 'qwen'}
      <fieldset class="param-group full-span">
        <legend class="param-legend">
          {isQwenWs ? 'Qwen WebSocket Request Parameters (run-task)' : 'Qwen HTTP Request Parameters (input)'}
        </legend>

        {#if !isQwenWs}
          <div class="form-grid two-col">
            <div class="field full-span">
              <label for="tts-lang">Language Type (input.language_type)</label>
              <select id="tts-lang" class="select" bind:value={languageType}>
                {#each QWEN_LANGUAGES as lang}
                  <option value={lang}>{lang}</option>
                {/each}
              </select>
              <p class="field-hint">
                Use <span class="mono">Auto</span> for Indonesian or mixed-language replies. DashScope HTTP only accepts these official <span class="mono">language_type</span> values.
              </p>
            </div>
          </div>
        {:else}
          <div class="form-grid two-col">
            <div class="field">
              <label for="qwen-format">Audio Format (format)</label>
              <select id="qwen-format" class="select mono" bind:value={qwenFormat}>
                <option value="mp3">mp3</option>
                <option value="wav">wav</option>
                <option value="pcm">pcm (wrapped to WAV)</option>
                <option value="opus">opus</option>
              </select>
            </div>

            <div class="field">
              <label for="qwen-sample-rate">Sample Rate (sample_rate)</label>
              <select id="qwen-sample-rate" class="select mono" bind:value={qwenSampleRate}>
                {#each QWEN_SAMPLE_RATES as sr}
                  <option value={sr}>{sr} Hz</option>
                {/each}
              </select>
            </div>

            <div class="field">
              <label for="qwen-volume">Volume (0 to 100)</label>
              <input
                id="qwen-volume"
                class="input mono"
                type="number"
                min="0"
                max="100"
                step="1"
                bind:value={qwenVolume}
              />
            </div>

            <div class="field">
              <label for="qwen-rate">Speech Rate (0.5 to 2.0)</label>
              <input
                id="qwen-rate"
                class="input mono"
                type="number"
                min="0.5"
                max="2"
                step="0.05"
                bind:value={qwenRate}
              />
            </div>

            <div class="field">
              <label for="qwen-pitch">Pitch (0.5 to 2.0)</label>
              <input
                id="qwen-pitch"
                class="input mono"
                type="number"
                min="0.5"
                max="2"
                step="0.05"
                bind:value={qwenPitch}
              />
            </div>
          </div>
          <p class="field-hint group-hint">
            Sent inside <span class="mono">payload.parameters</span> on <span class="mono">run-task</span> with <span class="mono">text_type: PlainText</span>.
          </p>
        {/if}
      </fieldset>
    {:else if provider === 'elevenlabs'}
      <fieldset class="param-group full-span">
        <legend class="param-legend">ElevenLabs Request Parameters</legend>

        <div class="form-grid two-col">
          <div class="field">
            <label for="el-output-format">Output Format (output_format)</label>
            <select id="el-output-format" class="select mono" bind:value={elevenLabsOutputFormat}>
              {#each ELEVENLABS_OUTPUT_FORMATS as fmt}
                <option value={fmt.value}>{fmt.label}</option>
              {/each}
            </select>
            <p class="field-hint">Sent as query parameter <span class="mono">?output_format=...</span>.</p>
          </div>

          <div class="field">
            <label for="tts-lang">Language Code (language_code)</label>
            <select
              id="tts-lang"
              class="select"
              bind:value={languageType}
              disabled={elevenLabsLanguageUnsupported}
            >
              {#each ELEVENLABS_LANGUAGES as lang}
                <option value={lang.value}>{lang.label}</option>
              {/each}
            </select>
            <p class="field-hint">
              {#if elevenLabsLanguageUnsupported}
                <span class="mono">{trimmedModel}</span> does not accept <span class="mono">language_code</span>; it is omitted automatically.
              {:else}
                ISO 639-1 code sent in JSON body. Select Auto to let ElevenLabs detect language automatically.
              {/if}
            </p>
          </div>

          <div class="field full-span">
            <label class="checkbox-row">
              <input type="checkbox" bind:checked={elevenLabsUseVoiceSettings} />
              <span>Send custom <span class="mono">voice_settings</span> override in request body</span>
            </label>
          </div>

          {#if elevenLabsUseVoiceSettings}
            {#if isElevenLabsV3}
              <div class="field full-span">
                <label for="el-stability-v3">Stability (voice_settings.stability)</label>
                <select id="el-stability-v3" class="select mono" bind:value={elevenLabsStability}>
                  <option value={0}>0.0 (Creative)</option>
                  <option value={0.5}>0.5 (Natural)</option>
                  <option value={1}>1.0 (Robust)</option>
                </select>
                <p class="field-hint">
                  <span class="mono">eleven_v3</span> accepts discrete stability values (0.0, 0.5, 1.0) only. Similarity boost, style, speed, and speaker boost are omitted automatically.
                </p>
              </div>
            {:else}
              <div class="field">
                <label for="el-stability">Stability (0.0 to 1.0)</label>
                <input
                  id="el-stability"
                  class="input mono"
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  bind:value={elevenLabsStability}
                />
              </div>

              <div class="field">
                <label for="el-similarity">Similarity Boost (0.0 to 1.0)</label>
                <input
                  id="el-similarity"
                  class="input mono"
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  bind:value={elevenLabsSimilarityBoost}
                />
              </div>

              <div class="field">
                <label for="el-style">Style Exaggeration (0.0 to 1.0)</label>
                <input
                  id="el-style"
                  class="input mono"
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  bind:value={elevenLabsStyle}
                />
              </div>

              <div class="field">
                <label for="el-speed">Speech Speed (0.7 to 1.2)</label>
                <input
                  id="el-speed"
                  class="input mono"
                  type="number"
                  min="0.7"
                  max="1.2"
                  step="0.05"
                  bind:value={elevenLabsSpeed}
                />
              </div>

              <div class="field full-span">
                <label class="checkbox-row">
                  <input type="checkbox" bind:checked={elevenLabsSpeakerBoost} />
                  <span>Enable speaker boost (<span class="mono">use_speaker_boost</span>)</span>
                </label>
              </div>
            {/if}
          {/if}
        </div>
      </fieldset>
    {:else if provider === 'google_gemini' || provider === 'google_gemini_live'}
      <fieldset class="param-group full-span">
        <legend class="param-legend">
          {provider === 'google_gemini_live'
            ? 'Google Gemini Live Request Parameters (WebSocket)'
            : 'Google Gemini TTS Request Parameters'}
        </legend>
        <div class="form-grid two-col">
          <div class="field full-span">
            <label for="gemini-style-prompt">Optional Style Prompt</label>
            <RichTextEditor
              id="gemini-style-prompt"
              rows={3}
              maxLength={500}
              placeholder="Optional delivery cue, e.g. Speak clearly in a calm, friendly radio tone:"
              bind:value={googleGeminiStylePrompt}
            />
            <p class="field-hint">
              {#if provider === 'google_gemini_live'}
                Appended to the strict verbatim read-aloud <span class="mono">systemInstruction</span> during WebSocket setup.
              {:else}
                Prepended before the sanitized message to steer tone, pacing, or accent. Leave blank for default natural delivery.
              {/if}
            </p>
          </div>
        </div>
      </fieldset>
    {:else if provider === 'google_cloud'}
      <fieldset class="param-group full-span">
        <legend class="param-legend">Google Cloud TTS Request Parameters</legend>
        <div class="form-grid two-col">
          <div class="field">
            <label for="tts-lang">Language Code (voice.languageCode)</label>
            <select id="tts-lang" class="select" bind:value={languageType}>
              {#each GOOGLE_CLOUD_LANGUAGES as lang}
                <option value={lang.value}>{lang.label}</option>
              {/each}
            </select>
            <p class="field-hint">
              Auto extracts the BCP-47 prefix from the voice name (for example <span class="mono">id-ID</span> from <span class="mono">id-ID-Chirp3-HD-Kore</span>).
            </p>
          </div>

          <div class="field">
            <label for="gcloud-encoding">Audio Encoding (audioConfig.audioEncoding)</label>
            <select id="gcloud-encoding" class="select mono" bind:value={googleCloudEncoding}>
              {#each GOOGLE_CLOUD_ENCODINGS as enc}
                <option value={enc.value}>{enc.label}</option>
              {/each}
            </select>
          </div>

          <div class="field">
            <label for="gcloud-rate">Speaking Rate (0.25 to 2.0)</label>
            <input
              id="gcloud-rate"
              class="input mono"
              type="number"
              min="0.25"
              max="2"
              step="0.05"
              disabled={isGoogleCloudChirp3}
              bind:value={googleCloudSpeakingRate}
            />
          </div>

          <div class="field">
            <label for="gcloud-pitch">Pitch (-20.0 to 20.0 semitones)</label>
            <input
              id="gcloud-pitch"
              class="input mono"
              type="number"
              min="-20"
              max="20"
              step="0.5"
              disabled={isGoogleCloudChirp3}
              bind:value={googleCloudPitch}
            />
          </div>
        </div>
        {#if isGoogleCloudChirp3}
          <p class="field-hint group-hint">
            <span class="mono">Chirp3-HD</span> voices omit <span class="mono">speakingRate</span> and <span class="mono">pitch</span> automatically for API compatibility.
          </p>
        {/if}
      </fieldset>
    {:else if provider === 'microsoft_edge'}
      <fieldset class="param-group full-span">
        <legend class="param-legend">Microsoft Edge Neural TTS Prosody Parameters</legend>
        <div class="form-grid two-col">
          <div class="field">
            <label for="msedge-rate">Speaking Rate (-50% to +100%)</label>
            <input
              id="msedge-rate"
              class="input mono"
              type="number"
              min="-50"
              max="100"
              step="5"
              bind:value={microsoftEdgeRate}
            />
            <p class="field-hint">0 is normal speed. Use +10 to +20 for brisk radio delivery.</p>
          </div>

          <div class="field">
            <label for="msedge-pitch">Pitch (-50 Hz to +50 Hz)</label>
            <input
              id="msedge-pitch"
              class="input mono"
              type="number"
              min="-50"
              max="50"
              step="2"
              bind:value={microsoftEdgePitch}
            />
            <p class="field-hint">0 Hz keeps the default voice pitch.</p>
          </div>

          <div class="field">
            <label for="msedge-volume">Volume (-50% to +50%)</label>
            <input
              id="msedge-volume"
              class="input mono"
              type="number"
              min="-50"
              max="50"
              step="5"
              bind:value={microsoftEdgeVolume}
            />
            <p class="field-hint">0% keeps default output gain.</p>
          </div>
        </div>
      </fieldset>
    {:else if provider === 'f5_tts'}
      <fieldset class="param-group full-span">
        <legend class="param-legend">F5-TTS GPU Synthesis Parameters</legend>
        <div class="form-grid two-col">
          <div class="field">
            <label for="f5-lang">Model Language Override</label>
            <select id="f5-lang" class="select" bind:value={languageType}>
              <option value="Auto">Auto (Use Voice Profile Language)</option>
              <option value="id">Indonesian (F5-TTS Indo v2)</option>
              <option value="en">English (F5-TTS Base EN)</option>
            </select>
          </div>

          <div class="field">
            <label for="f5-speed">Speed (0.5 to 1.6)</label>
            <input
              id="f5-speed"
              class="input mono"
              type="number"
              min="0.5"
              max="1.6"
              step="0.02"
              bind:value={f5TtsSpeed}
            />
          </div>

          <div class="field">
            <label for="f5-nfe">NFE Diffusion Steps (8 to 64)</label>
            <input
              id="f5-nfe"
              class="input mono"
              type="number"
              min="8"
              max="64"
              step="2"
              bind:value={f5TtsNfeStep}
            />
            <p class="field-hint">24 to 32 balances fast GPU speed and natural prosody.</p>
          </div>

          <div class="field">
            <label for="f5-cfg">CFG Strength (0.5 to 4.0)</label>
            <input
              id="f5-cfg"
              class="input mono"
              type="number"
              min="0.5"
              max="4"
              step="0.1"
              bind:value={f5TtsCfgStrength}
            />
          </div>

          <div class="field full-span">
            <label class="checkbox-row">
              <input type="checkbox" bind:checked={f5TtsRemoveSilence} />
              <span>Trim excessively long internal silences in synthesized audio</span>
            </label>
          </div>
        </div>
      </fieldset>
    {/if}

    <div class="section-divider">
      <span class="section-divider-title">Chunking &amp; Radio Audio Processing</span>
    </div>

    <div class="field">
      <label for="tts-chunk">Max Characters per Chunk</label>
      <input
        id="tts-chunk"
        class="input mono"
        type="number"
        min="80"
        max="4000"
        step="10"
        bind:value={maxChunkChars}
      />
      <p class="field-hint">Long replies are stitched into one continuous Zello PTT transmission so the bot speaks until finished before releasing PTT. Google Gemini Live renders up to 4000 chars in a single turn.</p>
    </div>

    <div class="field checkbox-align">
      <label class="checkbox-row">
        <input type="checkbox" bind:checked={stripEmoji} />
        <span>Strip decorative emojis before speech synthesis</span>
      </label>
    </div>

    <fieldset class="field full-span provider-group">
      <legend>Radio Analog FX (Walkie-Talkie Realism)</legend>
      <div class="group-grid">
        <div class="field checkbox-align">
          <label class="checkbox-row">
            <input type="checkbox" bind:checked={radioFxEnabled} />
            <span>Enable Analog Radio FX on Zello TX & Test Preview</span>
          </label>
        </div>

        <div class="field checkbox-align">
          <label class="checkbox-row">
            <input type="checkbox" bind:checked={radioEndClickEnabled} disabled={!radioFxEnabled} />
            <span>Add squelch tail + PTT release click at end of every transmission</span>
          </label>
        </div>

        <div class="field full-span">
          <label for="radio-noise-level">
            Analog Carrier Noise Level
            <span class="mono">({Math.round(Number(radioNoiseLevel) * 100)}%)</span>
          </label>
          <input
            id="radio-noise-level"
            class="range range-xs range-primary"
            type="range"
            min="0"
            max="0.6"
            step="0.02"
            disabled={!radioFxEnabled}
            bind:value={radioNoiseLevel}
          />
          <p class="field-hint">
            Subtle band-limited VHF/FM carrier hiss mixed under the voice for authentic radio feel (recommended: 14% to 24%).
          </p>
        </div>
      </div>
    </fieldset>

    <div class="field full-span">
      {#if feedback}
        <div class={`banner ${feedback.kind === 'ok' ? 'banner-ok' : 'banner-err'}`} role="status">
          {feedback.text}
        </div>
      {/if}

      <div class="actions-row">
        <button type="submit" class="btn btn-primary gap-2" disabled={saving}>
          <Save size={16} />
          <span>{saving ? 'Saving TTS Config...' : 'Save TTS Config'}</span>
        </button>
      </div>
    </div>
  </form>
</section>

<style>
  .cancel-link {
    align-self: flex-start;
    min-height: 44px;
  }

  .secret-action,
  .secret-reveal {
    min-height: 44px;
    flex-shrink: 0;
  }

  .param-group {
    margin: 0;
    padding: 14px;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-subtle);
    min-width: 0;
  }

  .param-legend {
    padding: 0 6px;
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .select:disabled,
  .input:disabled {
    background: var(--bg-subtle);
    color: var(--text-secondary);
    cursor: not-allowed;
  }

  .group-hint {
    margin-top: 10px;
  }

  .checkbox-align {
    justify-content: flex-end;
  }
</style>
