import {
  ENVELOPE_HEADER_SIZE,
  ENVELOPE_MAGIC,
  MAX_ENVELOPE_SIZE,
  MAX_FRAME_SIZE,
  MIN_ENVELOPE_SIZE,
  MIN_FRAME_SIZE,
  VERSION,
} from "./constants";
import { isUint8Array } from "./bytes";
import { EnvelopeError } from "./errors";
import { uuidFromBytes, uuidToBytes } from "./identity";
import type { ForwardingEnvelope } from "./types";

export function encodeForwardingEnvelope(
  envelope: ForwardingEnvelope,
): Uint8Array {
  const version = envelope.version ?? VERSION;
  if (version !== VERSION)
    throw new EnvelopeError(
      `unsupported forwarding envelope version: ${version}`,
    );
  if (!isUint8Array(envelope.frameBytes))
    throw new EnvelopeError("forwarded NFP frame must be bytes");
  if (
    envelope.frameBytes.length < MIN_FRAME_SIZE ||
    envelope.frameBytes.length > MAX_FRAME_SIZE
  )
    throw new EnvelopeError("forwarded NFP frame has an invalid length");

  const encoded = new Uint8Array(
    ENVELOPE_HEADER_SIZE + envelope.frameBytes.length,
  );
  encoded.set(ENVELOPE_MAGIC, 0);
  encoded[2] = version;
  encoded.set(uuidToBytes(envelope.originSessionId), 3);
  encoded.set(envelope.frameBytes, ENVELOPE_HEADER_SIZE);
  return encoded;
}

export function decodeForwardingEnvelope(
  raw: Uint8Array,
): Required<ForwardingEnvelope> {
  if (!isUint8Array(raw))
    throw new EnvelopeError("forwarding envelope must be bytes");
  if (raw.length < MIN_ENVELOPE_SIZE)
    throw new EnvelopeError("forwarding envelope is truncated");
  if (raw.length > MAX_ENVELOPE_SIZE)
    throw new EnvelopeError("forwarding envelope exceeds its maximum size");
  if (raw[0] !== ENVELOPE_MAGIC[0] || raw[1] !== ENVELOPE_MAGIC[1])
    throw new EnvelopeError("invalid forwarding envelope magic");
  const version = raw[2]!;
  if (version !== VERSION)
    throw new EnvelopeError(
      `unsupported forwarding envelope version: ${version}`,
    );
  return {
    version,
    originSessionId: uuidFromBytes(raw.slice(3, ENVELOPE_HEADER_SIZE)),
    frameBytes: raw.slice(ENVELOPE_HEADER_SIZE),
  };
}
