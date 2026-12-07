import { spawn } from 'node:child_process';

function runFfmpeg(args: string[], input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    proc.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    proc.on('error', (err) => {
      reject(new Error(`Failed to start ffmpeg: ${err.message}`));
    });
    proc.on('close', (code) => {
      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-400)}`));
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });

    proc.stdin.on('error', () => {
      // Ignore EPIPE when ffmpeg exits early; close handler reports the real error
    });
    proc.stdin.end(input);
  });
}

/**
 * Fast zero-spawn extraction when input is already 16 kHz, 16-bit signed LE, mono PCM WAV.
 * Saves ~80-150ms and avoids spawning an ffmpeg process per sentence during live streaming.
 */
export function extractFastPcm16kMonoFromWav(input: Buffer): Buffer | null {
  if (input.length < 44) return null;
  if (input.toString('ascii', 0, 4) !== 'RIFF' || input.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;

  while (offset + 8 <= input.length) {
    const chunkId = input.toString('ascii', offset, offset + 4);
    const chunkSize = input.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(input.length, dataStart + chunkSize);

    if (chunkId === 'fmt ' && chunkSize >= 16 && dataStart + 16 <= input.length) {
      audioFormat = input.readUInt16LE(dataStart);
      numChannels = input.readUInt16LE(dataStart + 2);
      sampleRate = input.readUInt32LE(dataStart + 4);
      bitsPerSample = input.readUInt16LE(dataStart + 14);
    } else if (chunkId === 'data') {
      if (audioFormat === 1 && numChannels === 1 && sampleRate === 16000 && bitsPerSample === 16) {
        const len = (dataEnd - dataStart) & ~1;
        return input.subarray(dataStart, dataStart + len);
      }
      return null;
    }

    offset = dataStart + chunkSize + (chunkSize & 1);
  }
  return null;
}

export async function audioBufferToPcm16kMono(input: Buffer): Promise<Buffer> {
  const fastPcm = extractFastPcm16kMonoFromWav(input);
  if (fastPcm) {
    return fastPcm;
  }
  return runFfmpeg(
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-f',
      's16le',
      '-acodec',
      'pcm_s16le',
      '-ac',
      '1',
      '-ar',
      '16000',
      'pipe:1'
    ],
    input
  );
}

export function pcm16MonoToWav(pcm: Buffer, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

export async function checkFfmpegAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => resolve(code === 0));
  });
}
