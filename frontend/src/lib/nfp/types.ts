import type { FrameType } from "./constants";

export interface NfpFrame {
  destinationMac: Uint8Array;
  sourceMac: Uint8Array;
  vlanId: number;
  sequenceNumber: number;
  payload: Uint8Array;
  frameType: FrameType;
  version?: number;
}

export interface DecodedNfpFrame extends NfpFrame {
  version: number;
}

export interface AckPayload {
  sessionId: string;
  acknowledgedSequenceNumber: number;
  acknowledgedFrameType: FrameType;
}

export interface ForwardingEnvelope {
  originSessionId: string;
  frameBytes: Uint8Array;
  version?: number;
}

export interface FileStartPayload {
  transferId: string;
  filename: string;
  totalSize: bigint;
  chunkSize: number;
  totalChunks: number;
  sha256Digest: Uint8Array;
}

export interface FileChunkPayload {
  transferId: string;
  chunkIndex: number;
  data: Uint8Array;
}

export interface FileEndPayload {
  transferId: string;
  totalSize: bigint;
  totalChunks: number;
  sha256Digest: Uint8Array;
}
