import OpusScript from 'opusscript';

export interface ZelloOpusCodecHeader {
  sampleRate: number;
  framesPerPacket: number;
  frameSizeMs: number;
}

export function encodeZelloCodecHeader(header: ZelloOpusCodecHeader): string {
  const buf = Buffer.alloc(4);
  buf.writeUInt16LE(header.sampleRate, 0);
  buf.writeUInt8(header.framesPerPacket, 2);
  buf.writeUInt8(header.frameSizeMs, 3);
  return buf.toString('base64');
}

export function decodeZelloCodecHeader(base64Header: string): ZelloOpusCodecHeader {
  const buf = Buffer.from(base64Header, 'base64');
  if (buf.length < 4) {
    return { sampleRate: 16000, framesPerPacket: 1, frameSizeMs: 60 };
  }
  const sampleRate = buf.readUInt16LE(0) || 16000;
  const framesPerPacket = buf.readUInt8(2) || 1;
  const frameSizeMs = buf.readUInt8(3) || 60;
  return { sampleRate, framesPerPacket, frameSizeMs };
}

export function decodeOpusPacketsToPcm(
  packets: Buffer[],
  sampleRate = 16000
): Buffer {
  const validRate = ([8000, 12000, 16000, 24000, 48000].includes(sampleRate)
    ? sampleRate
    : 16000) as 8000 | 12000 | 16000 | 24000 | 48000;

  const decoder = new OpusScript(validRate, 1, OpusScript.Application.VOIP);
  try {
    const pcmChunks: Buffer[] = [];
    for (const packet of packets) {
      if (!packet || packet.length === 0) continue;
      try {
        const decoded = decoder.decode(packet);
        if (decoded && decoded.length > 0) {
          pcmChunks.push(Buffer.from(decoded));
        }
      } catch {
        // Skip corrupted single Opus packet while preserving remaining utterance
      }
    }
    return Buffer.concat(pcmChunks);
  } finally {
    decoder.delete();
  }
}

export function encodePcm16kToOpusFrames(
  pcm16kMono: Buffer,
  frameSizeMs = 60
): Buffer[] {
  const sampleRate = 16000;
  const samplesPerFrame = Math.floor((sampleRate * frameSizeMs) / 1000);
  const bytesPerFrame = samplesPerFrame * 2; // 16-bit mono
  const encoder = new OpusScript(sampleRate, 1, OpusScript.Application.VOIP);

  try {
    const frames: Buffer[] = [];
    for (let offset = 0; offset < pcm16kMono.length; offset += bytesPerFrame) {
      let slice = pcm16kMono.subarray(offset, offset + bytesPerFrame);
      if (slice.length < bytesPerFrame) {
        const padded = Buffer.alloc(bytesPerFrame);
        slice.copy(padded);
        slice = padded;
      }
      const encoded = encoder.encode(slice, samplesPerFrame);
      frames.push(Buffer.from(encoded));
    }
    return frames;
  } finally {
    encoder.delete();
  }
}
