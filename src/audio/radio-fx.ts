export interface RadioFxOptions {
  /** Master enable for analog radio FX processing (default: true). */
  enabled?: boolean;
  /** Subtle analog RF carrier noise floor intensity from 0 (off) to 1 (strong), default: 0.18. */
  analogNoiseLevel?: number;
  /** Append an authentic analog squelch tail + PTT release click at the end of every TX (default: true). */
  endClickEnabled?: boolean;
  /** Include brief carrier lead-in & mic-open tick at start of chunk (default: true; set false for continuation chunks). */
  includeLeadIn?: boolean;
  /** Sample rate in Hz (default: 16000). */
  sampleRate?: number;
  /** Optional PRNG seed for deterministic unit tests. */
  seed?: number;
}

export const DEFAULT_RADIO_FX_ENABLED = true;
export const DEFAULT_RADIO_ANALOG_NOISE_LEVEL = 0.18;
export const DEFAULT_RADIO_END_CLICK_ENABLED = true;

function createPrng(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  };
}

function clamp16(sample: number): number {
  // Soft saturation near full scale prevents harsh digital clipping
  const soft = Math.abs(sample) > 0.85 ? Math.tanh(sample) : sample;
  const scaled = Math.round(soft * 32767);
  if (scaled > 32767) return 32767;
  if (scaled < -32768) return -32768;
  return scaled;
}

/**
 * Generates a realistic band-limited FM/VHF analog squelch tail + PTT release click
 * ("kshh-klik") in normalized float samples [-1, 1].
 */
function buildEndTransmissionClickSamples(sampleRate: number, rand: () => number): Float32Array {
  const holdSamples = Math.round(sampleRate * 0.065); // 65ms brief air after last syllable
  const squelchSamples = Math.round(sampleRate * 0.048); // 48ms VHF squelch tail burst
  const clickSamples = Math.round(sampleRate * 0.032); // 32ms crisp mechanical PTT release click
  const tailSilenceSamples = Math.round(sampleRate * 0.025); // 25ms clean gate close

  const total = holdSamples + squelchSamples + clickSamples + tailSilenceSamples;
  const out = new Float32Array(total);

  // Band-pass filter state (~450Hz..3200Hz) for realistic FM receiver squelch burst
  const hpAlpha = Math.exp((-2 * Math.PI * 450) / sampleRate);
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * 3200) / sampleRate);
  let hpPrevIn = 0;
  let hpPrevOut = 0;
  let lp1 = 0;
  let lp2 = 0;

  // Phase 1: Analog squelch tail burst ("kshh")
  const squelchStart = holdSamples;
  for (let i = 0; i < squelchSamples; i++) {
    const t = i / sampleRate;
    const raw = rand();
    const hp = hpAlpha * (hpPrevOut + raw - hpPrevIn);
    hpPrevIn = raw;
    hpPrevOut = hp;
    lp1 += lpAlpha * (hp - lp1);
    lp2 += lpAlpha * (lp1 - lp2);

    // Fast 4ms rise, smooth natural decay
    const attack = Math.min(1, t / 0.004);
    const decay = Math.exp(-t / 0.022);
    out[squelchStart + i] += lp2 * attack * decay * 0.24;
  }

  // Phase 2: Crisp PTT release click ("klik/tuk") slightly overlapping end of squelch burst
  const clickStart = squelchStart + Math.round(squelchSamples * 0.72);
  for (let i = 0; i < clickSamples; i++) {
    const idx = clickStart + i;
    if (idx >= total) break;
    const t = i / sampleRate;

    // Two damped mechanical switch resonances + brief 2.5ms transient snap
    const snapEnv = Math.exp(-t / 0.0022);
    const bodyEnv = Math.exp(-t / 0.0065);
    const toneHigh = Math.sin(2 * Math.PI * 1920 * t) * 0.62;
    const toneMid = Math.sin(2 * Math.PI * 980 * t) * 0.45;
    const snap = rand() * snapEnv * 0.35;

    out[idx] += ((toneHigh + toneMid) * bodyEnv + snap) * 0.28;
  }

  // Smooth final 5ms fade-out to zero so there is never an abrupt buffer edge
  const fadeSamples = Math.min(Math.round(sampleRate * 0.005), total);
  for (let i = 0; i < fadeSamples; i++) {
    const gain = (fadeSamples - 1 - i) / Math.max(1, fadeSamples - 1);
    out[total - fadeSamples + i] *= gain;
  }

  return out;
}

/**
 * Applies subtle analog walkie-talkie carrier noise and an authentic end-of-transmission
 * squelch + PTT release click to 16-bit signed little-endian mono PCM audio.
 */
export function applyRadioFxToPcm16k(pcm16Mono: Buffer, options: RadioFxOptions = {}): Buffer {
  if (pcm16Mono.length < 2) return pcm16Mono;

  const enabled = options.enabled ?? DEFAULT_RADIO_FX_ENABLED;
  if (!enabled) return pcm16Mono;

  const sampleRate = options.sampleRate ?? 16000;
  const noiseLevel = Math.max(
    0,
    Math.min(1, options.analogNoiseLevel ?? DEFAULT_RADIO_ANALOG_NOISE_LEVEL)
  );
  const endClickEnabled = options.endClickEnabled ?? DEFAULT_RADIO_END_CLICK_ENABLED;
  const includeLeadIn = options.includeLeadIn ?? true;

  if (noiseLevel <= 0 && !endClickEnabled) {
    return pcm16Mono;
  }

  const rand = createPrng(options.seed ?? ((Date.now() ^ pcm16Mono.length) >>> 0));
  const inputSamples = Math.floor(pcm16Mono.length / 2);

  // Brief 45ms carrier lead-in when noise floor is active so PTT opens smoothly
  const leadInSamples = includeLeadIn && noiseLevel > 0 ? Math.round(sampleRate * 0.045) : 0;
  const endClick = endClickEnabled
    ? buildEndTransmissionClickSamples(sampleRate, rand)
    : new Float32Array(0);

  const totalSamples = leadInSamples + inputSamples + endClick.length;
  const out = Buffer.allocUnsafe(totalSamples * 2);

  // Band-limited analog hiss filter (~320Hz..2900Hz) for cozy, authentic FM radio carrier bed
  const noiseHpAlpha = Math.exp((-2 * Math.PI * 320) / sampleRate);
  const noiseLpAlpha = 1 - Math.exp((-2 * Math.PI * 2900) / sampleRate);
  let nHpPrevIn = 0;
  let nHpPrevOut = 0;
  let nLp1 = 0;
  let nLp2 = 0;

  // Gentle 130Hz voice high-pass to clean sub-bass rumble like a handheld radio mic
  const voiceHpAlpha = Math.exp((-2 * Math.PI * 130) / sampleRate);
  let vHpPrevIn = 0;
  let vHpPrevOut = 0;

  // Calibrated noise gain: default 0.18 -> subtle ~-38 dBFS analog carrier bed
  const noiseGain = noiseLevel * 0.075;
  const carrierEndSample = endClickEnabled
    ? leadInSamples + inputSamples + Math.round(sampleRate * 0.075)
    : totalSamples;

  for (let i = 0; i < totalSamples; i++) {
    let sample = 0;

    // 1. Original voice audio with gentle handheld-mic low-cut
    if (i >= leadInSamples && i < leadInSamples + inputSamples) {
      const rawVoice = pcm16Mono.readInt16LE((i - leadInSamples) * 2) / 32768;
      const vHp = voiceHpAlpha * (vHpPrevOut + rawVoice - vHpPrevIn);
      vHpPrevIn = rawVoice;
      vHpPrevOut = vHp;
      sample += vHp;
    }

    // 2. Subtle analog RF carrier noise floor (fades in at PTT open, fades out as squelch closes)
    if (noiseGain > 0 && i < carrierEndSample) {
      const white = rand();
      const hp = noiseHpAlpha * (nHpPrevOut + white - nHpPrevIn);
      nHpPrevIn = white;
      nHpPrevOut = hp;
      nLp1 += noiseLpAlpha * (hp - nLp1);
      nLp2 += noiseLpAlpha * (nLp1 - nLp2);

      // Gentle RF atmospheric shimmer (+/- 8%)
      const t = i / sampleRate;
      const shimmer = 1 + 0.05 * Math.sin(2 * Math.PI * 7.3 * t) + 0.03 * Math.sin(2 * Math.PI * 19.1 * t);

      // Smooth 15ms fade-in and 20ms fade-out into squelch gate
      let env = 1;
      const fadeInLen = Math.round(sampleRate * 0.015);
      const fadeOutLen = Math.round(sampleRate * 0.02);
      if (i < fadeInLen) {
        env = i / Math.max(1, fadeInLen);
      } else if (i > carrierEndSample - fadeOutLen) {
        env = Math.max(0, (carrierEndSample - i) / Math.max(1, fadeOutLen));
      }

      sample += nLp2 * noiseGain * shimmer * env;
    }

    // 3. Tiny subtle PTT mic-open tick at very start of carrier (only on initial PTT open)
    if (includeLeadIn && leadInSamples > 0 && i < Math.round(sampleRate * 0.012)) {
      const t = i / sampleRate;
      const openTick = Math.sin(2 * Math.PI * 1450 * t) * Math.exp(-t / 0.0025) * 0.08;
      sample += openTick;
    }

    // 4. End-of-transmission analog squelch tail + PTT release click
    if (endClickEnabled && i >= leadInSamples + inputSamples) {
      sample += endClick[i - (leadInSamples + inputSamples)];
    }

    out.writeInt16LE(clamp16(sample), i * 2);
  }

  return out;
}

/**
 * Generates standalone end-of-transmission analog squelch tail + PTT release click PCM
 * for streaming broadcasts where the final chunk boundary is only known when the stream closes.
 */
export function buildRadioEndClickPcm16k(
  options: Pick<RadioFxOptions, 'enabled' | 'endClickEnabled' | 'sampleRate' | 'seed'> = {}
): Buffer {
  const enabled = options.enabled ?? DEFAULT_RADIO_FX_ENABLED;
  const endClickEnabled = options.endClickEnabled ?? DEFAULT_RADIO_END_CLICK_ENABLED;
  if (!enabled || !endClickEnabled) {
    return Buffer.alloc(0);
  }
  const sampleRate = options.sampleRate ?? 16000;
  const rand = createPrng(options.seed ?? (Date.now() >>> 0));
  const samples = buildEndTransmissionClickSamples(sampleRate, rand);
  const out = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(clamp16(samples[i]), i * 2);
  }
  return out;
}
