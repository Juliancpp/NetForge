import {
  CRC_SIZE,
  HEADER_SIZE,
  MAGIC,
  MAX_FRAME_SIZE,
  MAX_PAYLOAD_SIZE,
  MAX_SEQUENCE_NUMBER,
  MAX_VLAN_ID,
  MIN_FRAME_SIZE,
  MIN_VLAN_ID,
  VERSION,
  isFrameType,
} from "./constants";
import { isUint8Array } from "./bytes";
import { crc32 } from "./crc";
import {
  CrcMismatchError,
  FrameFormatError,
  FrameValidationError,
} from "./errors";
import { validateDestinationMac, validateSourceMac } from "./addressing";
import type { DecodedNfpFrame, NfpFrame } from "./types";

function assertIntegerInRange(
  value: number,
  minimum: number,
  maximum: number,
  field: string,
): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new FrameValidationError(
      `${field} must be an integer between ${minimum} and ${maximum}`,
    );
}

function validateFrame(frame: NfpFrame): void {
  const version = frame.version ?? VERSION;
  if (version !== VERSION)
    throw new FrameValidationError(`unsupported NFP version: ${version}`);
  if (!isFrameType(frame.frameType))
    throw new FrameValidationError(
      `unknown NFP frame type: ${frame.frameType}`,
    );
  validateDestinationMac(frame.destinationMac);
  validateSourceMac(frame.sourceMac);
  assertIntegerInRange(frame.vlanId, MIN_VLAN_ID, MAX_VLAN_ID, "VLAN ID");
  assertIntegerInRange(
    frame.sequenceNumber,
    0,
    MAX_SEQUENCE_NUMBER,
    "sequence number",
  );
  if (!isUint8Array(frame.payload))
    throw new FrameValidationError("payload must be bytes");
  if (frame.payload.length > MAX_PAYLOAD_SIZE)
    throw new FrameValidationError(
      `payload exceeds the ${MAX_PAYLOAD_SIZE}-byte NFP limit`,
    );
}

export function encodeFrame(frame: NfpFrame): Uint8Array {
  validateFrame(frame);
  const protectedSize = HEADER_SIZE + frame.payload.length;
  const encoded = new Uint8Array(protectedSize + CRC_SIZE);
  const view = new DataView(encoded.buffer);

  encoded.set(MAGIC, 0);
  view.setUint8(2, frame.version ?? VERSION);
  view.setUint8(3, frame.frameType);
  encoded.set(frame.destinationMac, 4);
  encoded.set(frame.sourceMac, 10);
  view.setUint16(16, frame.vlanId, false);
  view.setUint32(18, frame.sequenceNumber, false);
  view.setUint16(22, frame.payload.length, false);
  encoded.set(frame.payload, HEADER_SIZE);
  view.setUint32(
    protectedSize,
    crc32(encoded.subarray(0, protectedSize)),
    false,
  );
  return encoded;
}

export function decodeFrame(raw: Uint8Array): DecodedNfpFrame {
  if (!isUint8Array(raw)) throw new FrameFormatError("NFP frame must be bytes");
  if (raw.length < MIN_FRAME_SIZE)
    throw new FrameFormatError("NFP frame is truncated");
  if (raw.length > MAX_FRAME_SIZE)
    throw new FrameFormatError(`NFP frame exceeds ${MAX_FRAME_SIZE} bytes`);
  if (raw[0] !== MAGIC[0] || raw[1] !== MAGIC[1])
    throw new FrameFormatError("invalid NFP magic");

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const version = view.getUint8(2);
  if (version !== VERSION)
    throw new FrameFormatError(`unsupported NFP version: ${version}`);

  const frameType = view.getUint8(3);
  if (!isFrameType(frameType))
    throw new FrameFormatError(`unknown NFP frame type: ${frameType}`);

  const payloadLength = view.getUint16(22, false);
  if (payloadLength > MAX_PAYLOAD_SIZE)
    throw new FrameFormatError(
      `payload length exceeds the ${MAX_PAYLOAD_SIZE}-byte NFP limit`,
    );
  const expectedSize = HEADER_SIZE + payloadLength + CRC_SIZE;
  if (raw.length !== expectedSize)
    throw new FrameFormatError(
      `NFP frame length mismatch: expected ${expectedSize}, received ${raw.length}`,
    );

  const protectedSize = expectedSize - CRC_SIZE;
  const actualCrc = view.getUint32(protectedSize, false);
  const expectedCrc = crc32(raw.subarray(0, protectedSize));
  if (actualCrc !== expectedCrc)
    throw new CrcMismatchError(
      `NFP CRC mismatch: expected 0x${expectedCrc.toString(16).padStart(8, "0")}, received 0x${actualCrc.toString(16).padStart(8, "0")}`,
    );

  const decoded: DecodedNfpFrame = {
    version,
    frameType,
    destinationMac: raw.slice(4, 10),
    sourceMac: raw.slice(10, 16),
    vlanId: view.getUint16(16, false),
    sequenceNumber: view.getUint32(18, false),
    payload: raw.slice(HEADER_SIZE, protectedSize),
  };
  validateFrame(decoded);
  return decoded;
}
