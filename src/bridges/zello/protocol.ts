export const ZELLO_AUDIO_PACKET_TYPE = 0x01;

export interface ZelloAudioPacket {
  type: number;
  streamId: number;
  packetId: number;
  payload: Buffer;
}

export function packZelloAudioPacket(streamId: number, packetId: number, opusPayload: Buffer): Buffer {
  const header = Buffer.alloc(9);
  header.writeUInt8(ZELLO_AUDIO_PACKET_TYPE, 0);
  header.writeUInt32BE(streamId >>> 0, 1);
  header.writeUInt32BE(packetId >>> 0, 5);
  return Buffer.concat([header, opusPayload]);
}

export function unpackZelloAudioPacket(data: Buffer): ZelloAudioPacket | null {
  if (data.length <= 9) return null;
  const type = data.readUInt8(0);
  if (type !== ZELLO_AUDIO_PACKET_TYPE) return null;
  const streamId = data.readUInt32BE(1);
  const packetId = data.readUInt32BE(5);
  const payload = data.subarray(9);
  return { type, streamId, packetId, payload };
}
