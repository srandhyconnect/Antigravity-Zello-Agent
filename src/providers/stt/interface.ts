import type { SttConfig } from '../../shared/types.js';

export interface SttResult {
  text: string;
  latencyMs: number;
}

export interface SttProvider {
  transcribe(audioBuffer: Buffer, fileName: string, mimeType: string, config: SttConfig): Promise<SttResult>;
}
