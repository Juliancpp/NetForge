import {
  FrameType,
  decodeFileChunkPayload,
  decodeFileEndPayload,
  decodeFileStartPayload,
  decodeAckPayload,
  decodeForwardingEnvelope,
  decodeFrame,
  macToBytes,
  macToText,
  type DecodedNfpFrame,
  type FileChunkPayload,
  type FileEndPayload,
  type FileStartPayload,
} from "../nfp";
import type { ReceivedBrowserMessage } from "./types";

export class BrowserFrameFilteredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserFrameFilteredError";
  }
}

export type ReceiverResult =
  | {
      kind: "ack";
      frame: DecodedNfpFrame;
      originSessionId: string;
    }
  | {
      kind: "data";
      frame: DecodedNfpFrame;
      originSessionId: string;
      message: ReceivedBrowserMessage | null;
      duplicate: boolean;
    }
  | {
      kind: "file";
      frame: DecodedNfpFrame;
      originSessionId: string;
      duplicate: boolean;
      payload: FileStartPayload | FileChunkPayload | FileEndPayload;
    };

class BoundedDeduplicationCache {
  readonly #entries = new Map<string, true>();

  constructor(private readonly limit: number) {}

  remember(key: string): boolean {
    if (this.#entries.has(key)) return false;
    this.#entries.set(key, true);
    if (this.#entries.size > this.limit) {
      const oldest = this.#entries.keys().next().value as string | undefined;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    return true;
  }

  clear(): void {
    this.#entries.clear();
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

function decodeText(payload: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(payload);
  } catch {
    return null;
  }
}

export class BrowserFrameReceiver {
  readonly #deduplication: BoundedDeduplicationCache;

  constructor(limit: number) {
    this.#deduplication = new BoundedDeduplicationCache(limit);
  }

  receive(
    rawEnvelope: Uint8Array,
    localMac: string,
    localVlan: number,
    receivedAt: number,
  ): ReceiverResult {
    const envelope = decodeForwardingEnvelope(rawEnvelope);
    const frame = decodeFrame(envelope.frameBytes);
    if (!sameBytes(frame.destinationMac, macToBytes(localMac)))
      throw new BrowserFrameFilteredError(
        "frame destination MAC does not match this Agent",
      );
    if (frame.vlanId !== localVlan)
      throw new BrowserFrameFilteredError(
        "frame VLAN does not match this Agent",
      );

    if (frame.frameType === FrameType.ACK) {
      decodeAckPayload(frame.payload);
      return {
        kind: "ack",
        frame,
        originSessionId: envelope.originSessionId,
      };
    }
    const sourceMac = macToText(frame.sourceMac);
    const destinationMac = macToText(frame.destinationMac);
    const key = [
      envelope.originSessionId,
      sourceMac,
      frame.vlanId,
      frame.sequenceNumber,
      frame.frameType,
    ].join("|");
    if (
      frame.frameType === FrameType.FILE_START ||
      frame.frameType === FrameType.FILE_CHUNK ||
      frame.frameType === FrameType.FILE_END
    ) {
      const payload =
        frame.frameType === FrameType.FILE_START
          ? decodeFileStartPayload(frame.payload)
          : frame.frameType === FrameType.FILE_CHUNK
            ? decodeFileChunkPayload(frame.payload)
            : decodeFileEndPayload(frame.payload);
      const firstDelivery = this.#deduplication.remember(key);
      return {
        kind: "file",
        frame,
        originSessionId: envelope.originSessionId,
        duplicate: !firstDelivery,
        payload,
      };
    }
    const firstDelivery = this.#deduplication.remember(key);
    return {
      kind: "data",
      frame,
      originSessionId: envelope.originSessionId,
      duplicate: !firstDelivery,
      message: firstDelivery
        ? Object.freeze({
            messageId: key,
            sourceSessionId: envelope.originSessionId,
            sourceMac,
            destinationMac,
            vlanId: frame.vlanId,
            sequenceNumber: frame.sequenceNumber,
            receivedAt,
            receivedWallClockAt: Date.now(),
            payload: frame.payload.slice(),
            text: decodeText(frame.payload),
          })
        : null,
    };
  }

  clearSession(): void {
    this.#deduplication.clear();
  }
}
