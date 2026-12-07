import type { WhatsAppConfig, WhatsAppRuntimeDetail } from '../../shared/types.js';

export type WhatsAppAttachmentKind = 'document' | 'image' | 'audio' | 'video';

export interface IncomingWhatsAppAttachment {
  fileName: string;
  mimeType: string;
  kind: WhatsAppAttachmentKind;
  sizeBytes: number;
  data: Buffer;
}

export interface OutboundWhatsAppMedia {
  fileName: string;
  mimeType: string;
  data: Buffer;
  caption?: string;
}

export interface IncomingWhatsAppText {
  messageId: string;
  remoteJid: string;
  pushName: string | null;
  text: string;
  fromMe?: boolean;
  attachment?: IncomingWhatsAppAttachment;
  attachmentError?: string;
}

export interface WhatsAppAdapter {
  getStatus(): WhatsAppRuntimeDetail;
  applyConfig(config: WhatsAppConfig): void;
  reconnect(): void;
  resetSession(): Promise<void>;
  sendText(jid: string, text: string): Promise<string>;
  sendMedia(jid: string, media: OutboundWhatsAppMedia): Promise<string>;
  disconnect(): void;
}
