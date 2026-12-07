import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';

export function getElevenLabsApiKey(configuredKey = ''): string {
  return process.env.ELEVENLABS_API_KEY?.trim() || configuredKey.trim();
}

export function createElevenLabsClient(): ElevenLabsClient {
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) {
    throw new Error('ElevenLabs API key is not configured. Set ELEVENLABS_API_KEY in the server environment.');
  }

  return new ElevenLabsClient({ apiKey });
}
