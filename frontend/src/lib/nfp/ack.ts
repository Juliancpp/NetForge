import {
  ACK_PAYLOAD_SIZE,
  FrameType,
  MAX_SEQUENCE_NUMBER,
  isFrameType,
} from "./constants";
import { isUint8Array } from "./bytes";
import { AckValidationError } from "./errors";
import { normalizeUuid, uuidFromBytes, uuidToBytes } from "./identity";
import type { AckPayload, DecodedNfpFrame, NfpFrame } from "./types";

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

export function encodeAckPayload(payload: AckPayload): Uint8Array {
  if (
    !Number.isInteger(payload.acknowledgedSequenceNumber) ||
    payload.acknowledgedSequenceNumber < 0 ||
    payload.acknowledgedSequenceNumber > MAX_SEQUENCE_NUMBER
  )
    throw new AckValidationError("ACK sequence number is outside uint32 range");
  if (
    !isFrameType(payload.acknowledgedFrameType) ||
    payload.acknowledgedFrameType === FrameType.ACK
  )
    throw new AckValidationError(
      "ACK cannot acknowledge an invalid or ACK frame type",
    );

  const encoded = new Uint8Array(ACK_PAYLOAD_SIZE);
  encoded.set(uuidToBytes(payload.sessionId), 0);
  const view = new DataView(encoded.buffer);
  view.setUint32(16, payload.acknowledgedSequenceNumber, false);
  view.setUint8(20, payload.acknowledgedFrameType);
  return encoded;
}

export function decodeAckPayload(raw: Uint8Array): AckPayload {
  if (!isUint8Array(raw) || raw.length !== ACK_PAYLOAD_SIZE)
    throw new AckValidationError(
      `ACK payload must contain exactly ${ACK_PAYLOAD_SIZE} bytes`,
    );
  if (raw[21] !== 0 || raw[22] !== 0 || raw[23] !== 0)
    throw new AckValidationError("ACK reserved bytes must be zero");
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const acknowledgedFrameType = view.getUint8(20);
  if (
    !isFrameType(acknowledgedFrameType) ||
    acknowledgedFrameType === FrameType.ACK
  )
    throw new AckValidationError("ACK references an invalid frame type");
  return {
    sessionId: uuidFromBytes(raw.slice(0, 16)),
    acknowledgedSequenceNumber: view.getUint32(16, false),
    acknowledgedFrameType,
  };
}

export function buildAckFrame(
  receivedFrame: DecodedNfpFrame | NfpFrame,
  receiverSessionId: string,
): NfpFrame {
  if (receivedFrame.frameType === FrameType.ACK)
    throw new AckValidationError("an ACK frame cannot itself be acknowledged");
  return {
    frameType: FrameType.ACK,
    destinationMac: receivedFrame.sourceMac.slice(),
    sourceMac: receivedFrame.destinationMac.slice(),
    vlanId: receivedFrame.vlanId,
    sequenceNumber: receivedFrame.sequenceNumber,
    payload: encodeAckPayload({
      sessionId: receiverSessionId,
      acknowledgedSequenceNumber: receivedFrame.sequenceNumber,
      acknowledgedFrameType: receivedFrame.frameType,
    }),
  };
}

export interface AckExpectation {
  acknowledgingSessionId: string;
  sentFrame: DecodedNfpFrame | NfpFrame;
}

export function validateAckFrame(
  ackFrame: DecodedNfpFrame | NfpFrame,
  expectation: AckExpectation,
): AckPayload {
  const sent = expectation.sentFrame;
  if (ackFrame.frameType !== FrameType.ACK)
    throw new AckValidationError("received frame is not an ACK");
  if (!equalBytes(ackFrame.destinationMac, sent.sourceMac))
    throw new AckValidationError("ACK destination MAC does not match sender");
  if (!equalBytes(ackFrame.sourceMac, sent.destinationMac))
    throw new AckValidationError("ACK source MAC does not match destination");
  if (ackFrame.vlanId !== sent.vlanId)
    throw new AckValidationError("ACK VLAN does not match transmission");
  if (ackFrame.sequenceNumber !== sent.sequenceNumber)
    throw new AckValidationError(
      "ACK header sequence does not match transmission",
    );

  const payload = decodeAckPayload(ackFrame.payload);
  if (payload.sessionId !== normalizeUuid(expectation.acknowledgingSessionId))
    throw new AckValidationError(
      "ACK session does not match destination session",
    );
  if (payload.acknowledgedSequenceNumber !== sent.sequenceNumber)
    throw new AckValidationError(
      "ACK payload sequence does not match transmission",
    );
  if (payload.acknowledgedFrameType !== sent.frameType)
    throw new AckValidationError(
      "ACK payload frame type does not match transmission",
    );
  return payload;
}
