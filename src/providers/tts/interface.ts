import type { TtsConfig } from '../../shared/types.js';

export interface TtsResult {
  audioBuffer: Buffer;
  contentType: string;
  latencyMs: number;
}

export interface TtsProvider {
  synthesize(text: string, config: TtsConfig): Promise<TtsResult>;
}
