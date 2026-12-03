import { FrameType, encodeFrame, macToBytes, type NfpFrame } from "../nfp";

const textEncoder = new TextEncoder();

export function encodeMessageText(
  text: string,
  maximumBytes: number,
): Uint8Array {
  if (typeof text !== "string" || text.length === 0)
    throw new TypeError("message content must be non-empty text");
  const payload = textEncoder.encode(text);
  if (payload.length > maximumBytes)
    throw new RangeError(`UTF-8 message exceeds ${maximumBytes} bytes`);
  return payload;
}

export function buildDataFrame(input: {
  sourceMac: string;
  destinationMac: string;
  vlanId: number;
  sequenceNumber: number;
  text: string;
  maximumBytes: number;
}): { frame: NfpFrame; wire: Uint8Array } {
  const frame: NfpFrame = {
    sourceMac: macToBytes(input.sourceMac),
    destinationMac: macToBytes(input.destinationMac),
    vlanId: input.vlanId,
    sequenceNumber: input.sequenceNumber,
    frameType: FrameType.DATA,
    payload: encodeMessageText(input.text, input.maximumBytes),
  };
  return { frame, wire: encodeFrame(frame) };
}
