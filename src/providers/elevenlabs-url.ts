export function getElevenLabsApiBaseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim() || 'https://api.elevenlabs.io/v1');
  } catch {
    throw new Error('ElevenLabs API Base URL must be a valid URL.');
  }

  if (url.hostname === 'elevenlabs.io' || url.hostname === 'www.elevenlabs.io') {
    throw new Error(
      'ElevenLabs API Base URL points to the website. Use https://api.elevenlabs.io/v1 or another ElevenLabs API host.'
    );
  }

  const path = url.pathname.replace(/\/+$/, '');
  if (path && path !== '/v1') {
    throw new Error('Set ElevenLabs API Base URL to the API origin or a URL ending in /v1.');
  }

  return `${url.origin}/v1`;
}
