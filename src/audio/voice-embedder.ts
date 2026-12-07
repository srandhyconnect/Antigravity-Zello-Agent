import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { VoiceIdentityEngine } from '../shared/types.js';

export const VOICE_SAMPLE_RATE = 16000;
export const DEFAULT_ONNX_MODEL_NAME =
  '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx';
export const DEFAULT_ONNX_MODEL_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/' +
  DEFAULT_ONNX_MODEL_NAME;
const MIN_ONNX_MODEL_BYTES = 10 * 1024 * 1024; // 10 MB sanity floor

export interface SpeakerEmbedder {
  readonly engine: VoiceIdentityEngine;
  readonly dimension: number;
  isReady(): boolean;
  extractEmbedding(pcm16k: Buffer): Promise<number[]>;
}

export interface VoiceEmbedderStatus {
  engine: VoiceIdentityEngine;
  modelReady: boolean;
  modelDownloading: boolean;
  modelError: string | null;
  onnxRuntimeAvailable: boolean;
}

export function normalizeVector(vec: ArrayLike<number>): number[] {
  const out = new Array<number>(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number.isFinite(vec[i]) ? vec[i] : 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-12) {
    return out;
  }
  for (let i = 0; i < out.length; i++) {
    out[i] /= norm;
  }
  return out;
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom <= 1e-12) return 0;
  const raw = dot / denom;
  return Math.max(-1, Math.min(1, raw));
}

export function computeCentroid(vectors: number[][]): number[] {
  if (vectors.length === 0) return [];
  const dim = vectors[0].length;
  if (dim === 0) return [];
  const sum = new Array<number>(dim).fill(0);
  let count = 0;
  for (const vec of vectors) {
    if (vec.length !== dim) continue;
    for (let i = 0; i < dim; i++) {
      sum[i] += vec[i];
    }
    count++;
  }
  if (count === 0) return [];
  for (let i = 0; i < dim; i++) {
    sum[i] /= count;
  }
  return normalizeVector(sum);
}

/**
 * Truncates 16 kHz mono 16-bit PCM to at most maxSeconds so saved voice
 * sample WAV files remain small and bounded on disk.
 */
export function trimPcm16k(pcm16k: Buffer, maxSeconds = 8): Buffer {
  const maxBytes = Math.max(0, Math.floor(maxSeconds * VOICE_SAMPLE_RATE)) * 2;
  const evenLength = pcm16k.length - (pcm16k.length % 2);
  if (evenLength <= maxBytes) {
    return evenLength === pcm16k.length ? pcm16k : pcm16k.subarray(0, evenLength);
  }
  return pcm16k.subarray(0, maxBytes);
}

/**
 * Fast path for already-decoded 16 kHz mono 16-bit PCM WAV buffers.
 * Returns null for any other container/sample rate so caller falls back to ffmpeg.
 */
export function extractPcm16kFromWavIfCompatible(buf: Buffer): Buffer | null {
  if (buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }
  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = Math.min(buf.length, chunkStart + chunkSize);
    if (chunkId === 'fmt ' && chunkSize >= 16 && chunkStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(chunkStart);
      numChannels = buf.readUInt16LE(chunkStart + 2);
      sampleRate = buf.readUInt32LE(chunkStart + 4);
      bitsPerSample = buf.readUInt16LE(chunkStart + 14);
    } else if (chunkId === 'data') {
      if (audioFormat === 1 && numChannels === 1 && sampleRate === 16000 && bitsPerSample === 16) {
        const dataLen = chunkEnd - chunkStart;
        const evenLen = dataLen - (dataLen % 2);
        return buf.subarray(chunkStart, chunkStart + evenLen);
      }
      return null;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pure TypeScript Acoustic MFCC + Delta-MFCC + Pitch/Spectral Voiceprint
// Zero native dependencies, deterministic, <15 MB RAM on macOS & Linux ARM64.
// ---------------------------------------------------------------------------

const FFT_SIZE = 512;
const FRAME_LEN = 400; // 25ms @ 16kHz
const HOP_LEN = 160; // 10ms @ 16kHz
const NUM_MEL_FILTERS = 26;
const NUM_MFCC = 20;
const MIN_MEL_HZ = 80;
const MAX_MEL_HZ = 7600;

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function createHammingWindow(size: number): Float32Array {
  const win = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    win[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (size - 1));
  }
  return win;
}

function createMelFilterbank(): Float32Array[] {
  const numBins = FFT_SIZE / 2 + 1;
  const minMel = hzToMel(MIN_MEL_HZ);
  const maxMel = hzToMel(MAX_MEL_HZ);
  const melPoints = new Float32Array(NUM_MEL_FILTERS + 2);
  for (let i = 0; i < melPoints.length; i++) {
    melPoints[i] = minMel + ((maxMel - minMel) * i) / (NUM_MEL_FILTERS + 1);
  }
  const bins = Array.from(melPoints, (m) => {
    const hz = melToHz(m);
    return Math.min(numBins - 1, Math.max(0, Math.floor(((FFT_SIZE + 1) * hz) / VOICE_SAMPLE_RATE)));
  });

  const filters: Float32Array[] = [];
  for (let m = 1; m <= NUM_MEL_FILTERS; m++) {
    const filter = new Float32Array(numBins);
    const left = bins[m - 1];
    const center = bins[m];
    const right = bins[m + 1];
    for (let k = left; k < center; k++) {
      if (center > left) filter[k] = (k - left) / (center - left);
    }
    for (let k = center; k <= right; k++) {
      if (right > center) filter[k] = (right - k) / (right - center);
    }
    filters.push(filter);
  }
  return filters;
}

function createDctMatrix(): Float32Array[] {
  // DCT-II rows for c1..c20 (skipping c0 loudness for volume invariance)
  const rows: Float32Array[] = [];
  const scale = Math.sqrt(2 / NUM_MEL_FILTERS);
  for (let k = 1; k <= NUM_MFCC; k++) {
    const row = new Float32Array(NUM_MEL_FILTERS);
    for (let n = 0; n < NUM_MEL_FILTERS; n++) {
      row[n] = scale * Math.cos((Math.PI * k * (n + 0.5)) / NUM_MEL_FILTERS);
    }
    rows.push(row);
  }
  return rows;
}

function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }
}

function estimatePitchNormalized(frame: Float32Array): number {
  // Autocorrelation pitch estimate over 65 Hz .. 450 Hz (lags 35 .. 246 @ 16 kHz)
  const minLag = 35;
  const maxLag = Math.min(246, frame.length - 1);
  let energy0 = 0;
  for (let i = 0; i < frame.length; i++) {
    energy0 += frame[i] * frame[i];
  }
  if (energy0 <= 1e-8) return 0;

  let bestLag = 0;
  let bestCorr = 0.25; // minimum voicing confidence
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const limit = frame.length - lag;
    for (let i = 0; i < limit; i++) {
      sum += frame[i] * frame[i + lag];
    }
    const normCorr = sum / energy0;
    if (normCorr > bestCorr) {
      bestCorr = normCorr;
      bestLag = lag;
    }
  }
  if (bestLag === 0) return 0;
  const f0 = VOICE_SAMPLE_RATE / bestLag;
  return Math.max(0, Math.min(1, (f0 - 65) / (450 - 65)));
}

const HAMMING = createHammingWindow(FRAME_LEN);
const MEL_FILTERS = createMelFilterbank();
const DCT_MATRIX = createDctMatrix();

export class AcousticMfccSpeakerEmbedder implements SpeakerEmbedder {
  readonly engine: VoiceIdentityEngine = 'Acoustic MFCC Voiceprint';
  readonly dimension = NUM_MFCC * 2 + NUM_MFCC * 2 + 5 * 2; // 90

  isReady(): boolean {
    return true;
  }

  async extractEmbedding(pcm16k: Buffer): Promise<number[]> {
    const sampleCount = Math.floor(pcm16k.length / 2);
    if (sampleCount < FRAME_LEN * 3) {
      throw new Error('Audio clip is too short to extract a voiceprint (minimum 0.2 seconds).');
    }

    const samples = new Float32Array(sampleCount);
    let dc = 0;
    for (let i = 0; i < sampleCount; i++) {
      const s = pcm16k.readInt16LE(i * 2) / 32768;
      samples[i] = s;
      dc += s;
    }
    dc /= sampleCount;

    // Remove DC offset and pre-emphasize high-frequency formants
    const preEmph = new Float32Array(sampleCount);
    let prev = 0;
    for (let i = 0; i < sampleCount; i++) {
      const centered = samples[i] - dc;
      preEmph[i] = centered - 0.97 * prev;
      prev = centered;
    }

    const totalFrames = Math.floor((sampleCount - FRAME_LEN) / HOP_LEN) + 1;
    const frameRms = new Float32Array(totalFrames);
    let peakRms = 0;
    for (let f = 0; f < totalFrames; f++) {
      const start = f * HOP_LEN;
      let sumSq = 0;
      for (let i = 0; i < FRAME_LEN; i++) {
        const s = samples[start + i] - dc;
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / FRAME_LEN);
      frameRms[f] = rms;
      if (rms > peakRms) peakRms = rms;
    }

    if (peakRms < 0.001) {
      throw new Error('Audio clip is silent and cannot produce a voiceprint.');
    }

    const activeIndices: number[] = [];
    const energyFloor = Math.max(0.004, peakRms * 0.12);
    for (let f = 0; f < totalFrames; f++) {
      if (frameRms[f] >= energyFloor) activeIndices.push(f);
    }
    if (activeIndices.length < 5) {
      activeIndices.length = 0;
      for (let f = 0; f < totalFrames; f++) {
        if (frameRms[f] >= 0.001) activeIndices.push(f);
      }
    }
    if (activeIndices.length < 3) {
      throw new Error('Not enough voiced audio frames to extract a voiceprint.');
    }

    const numBins = FFT_SIZE / 2 + 1;
    const re = new Float32Array(FFT_SIZE);
    const im = new Float32Array(FFT_SIZE);
    const power = new Float32Array(numBins);
    const logMel = new Float32Array(NUM_MEL_FILTERS);
    const rawFrame = new Float32Array(FRAME_LEN);

    const mfccFrames: Float32Array[] = [];
    const spectralFrames: Float32Array[] = [];

    for (const f of activeIndices) {
      const start = f * HOP_LEN;
      re.fill(0);
      im.fill(0);

      let zcrCount = 0;
      let prevRaw = samples[start] - dc;
      for (let i = 0; i < FRAME_LEN; i++) {
        const raw = samples[start + i] - dc;
        rawFrame[i] = raw;
        if ((raw >= 0 && prevRaw < 0) || (raw < 0 && prevRaw >= 0)) {
          zcrCount++;
        }
        prevRaw = raw;
        re[i] = preEmph[start + i] * HAMMING[i];
      }

      fftInPlace(re, im);

      let totalPower = 0;
      let weightedBinSum = 0;
      let logPowerSum = 0;
      for (let k = 0; k < numBins; k++) {
        const p = (re[k] * re[k] + im[k] * im[k]) / FFT_SIZE;
        power[k] = p;
        totalPower += p;
        weightedBinSum += k * p;
        logPowerSum += Math.log(p + 1e-12);
      }

      const centroid = totalPower > 1e-12 ? weightedBinSum / totalPower / (numBins - 1) : 0;
      const rolloffTarget = totalPower * 0.85;
      let cumPower = 0;
      let rolloffBin = 0;
      for (let k = 0; k < numBins; k++) {
        cumPower += power[k];
        if (cumPower >= rolloffTarget) {
          rolloffBin = k;
          break;
        }
      }
      const rolloff = rolloffBin / (numBins - 1);
      const arithMean = totalPower / numBins;
      const flatness =
        arithMean > 1e-12 ? Math.min(1, Math.exp(logPowerSum / numBins) / arithMean) : 0;
      const zcr = zcrCount / FRAME_LEN;
      const pitch = estimatePitchNormalized(rawFrame);

      spectralFrames.push(new Float32Array([centroid, rolloff, flatness, zcr, pitch]));

      for (let m = 0; m < NUM_MEL_FILTERS; m++) {
        const filt = MEL_FILTERS[m];
        let melEnergy = 0;
        for (let k = 0; k < numBins; k++) {
          if (filt[k] > 0) melEnergy += filt[k] * power[k];
        }
        logMel[m] = Math.log(melEnergy + 1e-10);
      }

      const mfcc = new Float32Array(NUM_MFCC);
      for (let c = 0; c < NUM_MFCC; c++) {
        const row = DCT_MATRIX[c];
        let sum = 0;
        for (let m = 0; m < NUM_MEL_FILTERS; m++) {
          sum += row[m] * logMel[m];
        }
        mfcc[c] = sum;
      }
      mfccFrames.push(mfcc);
    }

    // Compute delta-MFCCs over window +/-2
    const deltaFrames: Float32Array[] = [];
    const nFrames = mfccFrames.length;
    for (let t = 0; t < nFrames; t++) {
      const delta = new Float32Array(NUM_MFCC);
      const tm1 = mfccFrames[Math.max(0, t - 1)];
      const tp1 = mfccFrames[Math.min(nFrames - 1, t + 1)];
      const tm2 = mfccFrames[Math.max(0, t - 2)];
      const tp2 = mfccFrames[Math.min(nFrames - 1, t + 2)];
      for (let c = 0; c < NUM_MFCC; c++) {
        delta[c] = (tp1[c] - tm1[c] + 2 * (tp2[c] - tm2[c])) / 10;
      }
      deltaFrames.push(delta);
    }

    // Pool mean + std into 90-dim vector with balanced perceptual scaling
    const features = new Array<number>(this.dimension);
    let idx = 0;

    const poolGroup = (
      frames: Float32Array[],
      dim: number,
      meanWeight: number,
      stdWeight: number,
      centers?: readonly number[]
    ) => {
      const means = new Float64Array(dim);
      for (const fr of frames) {
        for (let d = 0; d < dim; d++) means[d] += fr[d];
      }
      for (let d = 0; d < dim; d++) means[d] /= frames.length;

      const vars = new Float64Array(dim);
      for (const fr of frames) {
        for (let d = 0; d < dim; d++) {
          const diff = fr[d] - means[d];
          vars[d] += diff * diff;
        }
      }
      for (let d = 0; d < dim; d++) {
        const center = centers ? centers[d] : 0;
        features[idx++] = (means[d] - center) * meanWeight;
      }
      for (let d = 0; d < dim; d++) {
        features[idx++] = (Math.sqrt(vars[d] / frames.length) - (centers ? 0.08 : 0)) * stdWeight;
      }
    };

    poolGroup(mfccFrames, NUM_MFCC, 0.28, 0.22);
    poolGroup(deltaFrames, NUM_MFCC, 0.9, 0.65);
    poolGroup(spectralFrames, 5, 3.2, 2.2, [0.22, 0.42, 0.14, 0.12, 0.35]);

    return normalizeVector(features);
  }
}

// ---------------------------------------------------------------------------
// ONNX Neural Speaker Verification Embedder via sherpa-onnx-node
// Uses 3D-Speaker CAM++ (~27 MB lazily downloaded into ${DATA_DIR}/models/)
// ---------------------------------------------------------------------------

interface SherpaOnlineStream {
  acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void;
  inputFinished(): void;
}

interface SherpaSpeakerExtractorInstance {
  dim: number;
  createStream(): SherpaOnlineStream;
  compute(stream: SherpaOnlineStream, enableExternalBuffer?: boolean): Float32Array;
}

interface SherpaOnnxModule {
  SpeakerEmbeddingExtractor: new (config: {
    model: string;
    numThreads?: number;
    debug?: number;
    provider?: string;
  }) => SherpaSpeakerExtractorInstance;
}

export class OnnxSpeakerEmbedder implements SpeakerEmbedder {
  readonly engine: VoiceIdentityEngine = 'ONNX Neural Voiceprint';
  readonly dimension = 192;
  readonly modelPath: string;
  private sherpaMod: SherpaOnnxModule | null | undefined = undefined;
  private extractor: SherpaSpeakerExtractorInstance | null = null;
  private downloadPromise: Promise<void> | null = null;
  private downloading = false;
  private lastError: string | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly modelUrl = DEFAULT_ONNX_MODEL_URL,
    modelFileName = DEFAULT_ONNX_MODEL_NAME
  ) {
    this.modelPath = path.join(dataDir, 'models', modelFileName);
  }

  private loadRuntime(): SherpaOnnxModule | null {
    if (this.sherpaMod !== undefined) return this.sherpaMod;
    try {
      const req = createRequire(import.meta.url);
      const mod = req('sherpa-onnx-node') as Partial<SherpaOnnxModule>;
      if (typeof mod.SpeakerEmbeddingExtractor === 'function') {
        this.sherpaMod = mod as SherpaOnnxModule;
        return this.sherpaMod;
      }
      this.sherpaMod = null;
      return null;
    } catch {
      this.sherpaMod = null;
      return null;
    }
  }

  isRuntimeAvailable(): boolean {
    return this.loadRuntime() !== null;
  }

  isModelDownloaded(): boolean {
    try {
      const stat = fs.statSync(this.modelPath);
      return stat.isFile() && stat.size >= MIN_ONNX_MODEL_BYTES;
    } catch {
      return false;
    }
  }

  isReady(): boolean {
    return this.isRuntimeAvailable() && this.isModelDownloaded();
  }

  isDownloading(): boolean {
    return this.downloading;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  async prepareModel(): Promise<void> {
    if (!this.isRuntimeAvailable()) {
      const err = 'ONNX native runtime (sherpa-onnx-node) is not available on this platform.';
      this.lastError = err;
      throw new Error(err);
    }
    if (this.isModelDownloaded()) {
      this.lastError = null;
      return;
    }
    if (this.downloadPromise) {
      return this.downloadPromise;
    }

    this.downloading = true;
    this.lastError = null;
    const modelsDir = path.dirname(this.modelPath);
    const tmpPath = `${this.modelPath}.tmp-${process.pid}-${Date.now()}`;

    this.downloadPromise = (async () => {
      try {
        fs.mkdirSync(modelsDir, { recursive: true });
        const res = await fetch(this.modelUrl, {
          redirect: 'follow',
          signal: AbortSignal.timeout(180_000)
        });
        if (!res.ok) {
          throw new Error(`Model download failed with HTTP ${res.status}.`);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < MIN_ONNX_MODEL_BYTES) {
          throw new Error(`Downloaded model file is unexpectedly small (${buf.length} bytes).`);
        }
        fs.writeFileSync(tmpPath, buf);
        fs.renameSync(tmpPath, this.modelPath);
        this.extractor = null;
        this.lastError = null;
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore temp cleanup errors
        }
        const msg = err instanceof Error ? err.message : 'Failed to download ONNX speaker model.';
        this.lastError = msg;
        throw new Error(msg);
      } finally {
        this.downloading = false;
        this.downloadPromise = null;
      }
    })();

    return this.downloadPromise;
  }

  private getExtractor(): SherpaSpeakerExtractorInstance {
    if (this.extractor) return this.extractor;
    const mod = this.loadRuntime();
    if (!mod) {
      throw new Error('ONNX runtime (sherpa-onnx-node) is not available.');
    }
    if (!this.isModelDownloaded()) {
      throw new Error('ONNX speaker model is not downloaded yet.');
    }
    this.extractor = new mod.SpeakerEmbeddingExtractor({
      model: this.modelPath,
      numThreads: 2,
      debug: 0,
      provider: 'cpu'
    });
    return this.extractor;
  }

  async extractEmbedding(pcm16k: Buffer): Promise<number[]> {
    const sampleCount = Math.floor(pcm16k.length / 2);
    if (sampleCount < Math.floor(VOICE_SAMPLE_RATE * 0.2)) {
      throw new Error('Audio clip is too short to extract a voiceprint (minimum 0.2 seconds).');
    }
    const samples = new Float32Array(sampleCount);
    let peak = 0;
    for (let i = 0; i < sampleCount; i++) {
      const v = pcm16k.readInt16LE(i * 2) / 32768;
      samples[i] = v;
      const abs = Math.abs(v);
      if (abs > peak) peak = abs;
    }
    if (peak < 0.002) {
      throw new Error('Audio clip is silent and cannot produce a voiceprint.');
    }

    const extractor = this.getExtractor();
    const stream = extractor.createStream();
    stream.acceptWaveform({ sampleRate: VOICE_SAMPLE_RATE, samples });
    stream.inputFinished();
    const raw = extractor.compute(stream, false);
    if (!raw || raw.length === 0) {
      throw new Error('ONNX extractor returned an empty speaker embedding.');
    }
    return normalizeVector(raw);
  }
}

export class AdaptiveSpeakerEmbedder implements SpeakerEmbedder {
  readonly onnx: OnnxSpeakerEmbedder;
  readonly acoustic: AcousticMfccSpeakerEmbedder;
  private readonly preferOnnx: boolean;

  constructor(dataDir: string, options?: { preferOnnx?: boolean; modelUrl?: string }) {
    this.onnx = new OnnxSpeakerEmbedder(dataDir, options?.modelUrl);
    this.acoustic = new AcousticMfccSpeakerEmbedder();
    this.preferOnnx = options?.preferOnnx ?? true;
  }

  private useOnnx(): boolean {
    return this.preferOnnx && this.onnx.isReady();
  }

  get engine(): VoiceIdentityEngine {
    return this.useOnnx() ? this.onnx.engine : this.acoustic.engine;
  }

  get dimension(): number {
    return this.useOnnx() ? this.onnx.dimension : this.acoustic.dimension;
  }

  isReady(): boolean {
    return true;
  }

  getStatus(): VoiceEmbedderStatus {
    const onnxReady = this.useOnnx();
    return {
      engine: onnxReady ? this.onnx.engine : this.acoustic.engine,
      modelReady: onnxReady,
      modelDownloading: this.onnx.isDownloading(),
      modelError: this.onnx.getLastError(),
      onnxRuntimeAvailable: this.preferOnnx && this.onnx.isRuntimeAvailable()
    };
  }

  async prepareOnnxModel(): Promise<VoiceEmbedderStatus> {
    await this.onnx.prepareModel();
    return this.getStatus();
  }

  async extractEmbedding(pcm16k: Buffer): Promise<number[]> {
    const result = await this.extractWithEngine(pcm16k);
    return result.embedding;
  }

  async extractWithEngine(
    pcm16k: Buffer
  ): Promise<{ embedding: number[]; engine: VoiceIdentityEngine }> {
    if (this.useOnnx()) {
      try {
        const embedding = await this.onnx.extractEmbedding(pcm16k);
        return { embedding, engine: this.onnx.engine };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('too short') || msg.includes('silent')) {
          throw err;
        }
        console.warn(`[muse-zello] ONNX voiceprint failed, falling back to Acoustic MFCC: ${msg}`);
      }
    }
    const embedding = await this.acoustic.extractEmbedding(pcm16k);
    return { embedding, engine: this.acoustic.engine };
  }
}
