import { describe, expect, it } from "vitest";

import {
  CrcMismatchError,
  FrameType,
  MAX_PAYLOAD_SIZE,
  buildAckFrame,
  crc32,
  decodeAckPayload,
  decodeControl,
  decodeFileChunkPayload,
  decodeFileEndPayload,
  decodeFileStartPayload,
  decodeForwardingEnvelope,
  decodeFrame,
  encodeAckPayload,
  encodeControl,
  encodeFileChunkPayload,
  encodeFileEndPayload,
  encodeFileStartPayload,
  encodeForwardingEnvelope,
  encodeFrame,
  generateUuid,
  generateVirtualMac,
  isUint8Array,
  macToBytes,
  validateAckFrame,
} from "../lib/nfp";

const SESSION_ID = "12345678-1234-5678-1234-567812345678";
const TRANSFER_ID = "87654321-4321-8765-4321-876543218765";
const SOURCE = macToBytes("02:4E:46:00:00:01");
const DESTINATION = macToBytes("02:4E:46:00:00:02");
const DIGEST = Uint8Array.from({ length: 32 }, (_, index) => index);
const encoder = new TextEncoder();
const EMPTY_METRICS = {
  original_transmissions: 0,
  total_attempts: 0,
  successful_transport_sends: 0,
  retransmissions: 0,
  timeouts: 0,
  acks_sent: 0,
  acks_received: 0,
  valid_acks: 0,
  rejected_acks: 0,
  duplicate_frames: 0,
  crc_errors: 0,
  delivered_transmissions: 0,
  failed_transmissions: 0,
  received_application_messages: 0,
  payload_bytes_transmitted: 0,
  payload_bytes_received: 0,
  nfp_bytes_transmitted: 0,
  nfp_bytes_received: 0,
  rtt_sample_count: 0,
  last_rtt_ms: null,
  average_rtt_ms: null,
  minimum_rtt_ms: null,
  maximum_rtt_ms: null,
  last_delivery_duration_ms: null,
  average_delivery_duration_ms: null,
};

function hex(value: string): Uint8Array {
  return Uint8Array.from(
    value.match(/.{2}/g)?.map((part) => Number.parseInt(part, 16)) ?? [],
  );
}

function toHex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function replaceCrc(wire: Uint8Array): Uint8Array {
  const result = wire.slice();
  const crcOffset = result.length - 4;
  new DataView(result.buffer).setUint32(
    crcOffset,
    crc32(result.subarray(0, crcOffset)),
    false,
  );
  return result;
}

function flipLowestBit(bytes: Uint8Array, index: number): void {
  const current = bytes[index];
  if (current === undefined)
    throw new RangeError(`cannot flip missing byte at index ${index}`);
  bytes[index] = current ^ 1;
}

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(isUint8Array(actual)).toBe(true);
  expect(Array.from(actual)).toEqual(Array.from(expected));
}

describe("NFP v1 binary codec", () => {
  it("decodes and recreates the official DATA vector byte for byte", () => {
    const wire = hex(
      "4e460101024e46000002024e46000001000a0000002a000548454c4c4f300d7627",
    );
    const frame = decodeFrame(wire);
    expect(frame.frameType).toBe(FrameType.DATA);
    expect(frame.vlanId).toBe(10);
    expect(frame.sequenceNumber).toBe(42);
    expect(new TextDecoder().decode(frame.payload)).toBe("HELLO");
    expect(encodeFrame(frame)).toEqual(wire);
  });

  it("supports the exact maximum payload", () => {
    const wire = encodeFrame({
      destinationMac: DESTINATION,
      sourceMac: SOURCE,
      vlanId: 4094,
      sequenceNumber: 0xffffffff,
      frameType: FrameType.DATA,
      payload: new Uint8Array(MAX_PAYLOAD_SIZE),
    });
    expect(decodeFrame(wire).payload).toHaveLength(MAX_PAYLOAD_SIZE);
  });

  it.each([
    ["magic", 0, 0],
    ["version", 2, 2],
    ["type", 3, 0xff],
  ])(
    "rejects an invalid %s field before accepting the frame",
    (_name, offset, value) => {
      const wire = hex(
        "4e460101024e46000002024e46000001000a0000002a000548454c4c4f300d7627",
      );
      wire[offset] = value;
      expect(() => decodeFrame(wire)).toThrow();
    },
  );

  it("rejects announced-length mismatch, truncation, invalid MAC/VLAN, and CRC errors", () => {
    const valid = hex(
      "4e460101024e46000002024e46000001000a0000002a000548454c4c4f300d7627",
    );
    expect(() => decodeFrame(valid.slice(0, -1))).toThrow();
    const wrongLength = valid.slice();
    wrongLength[23] = 6;
    expect(() => decodeFrame(wrongLength)).toThrow();
    const wrongCrc = valid.slice();
    flipLowestBit(wrongCrc, 24);
    expect(() => decodeFrame(wrongCrc)).toThrow(CrcMismatchError);

    const invalidSource = valid.slice();
    invalidSource[10] = 0;
    expect(() => decodeFrame(replaceCrc(invalidSource))).toThrow();
    const invalidDestination = valid.slice();
    invalidDestination[4] = 1;
    expect(() => decodeFrame(replaceCrc(invalidDestination))).toThrow();
    const invalidVlan = valid.slice();
    invalidVlan[16] = 0;
    invalidVlan[17] = 0;
    expect(() => decodeFrame(replaceCrc(invalidVlan))).toThrow();

    expect(() =>
      encodeFrame({
        destinationMac: DESTINATION,
        sourceMac: macToBytes("00:4E:46:00:00:01"),
        vlanId: 10,
        sequenceNumber: 1,
        frameType: FrameType.DATA,
        payload: new Uint8Array(),
      }),
    ).toThrow();
    expect(() =>
      encodeFrame({
        destinationMac: DESTINATION,
        sourceMac: SOURCE,
        vlanId: 10,
        sequenceNumber: 1,
        frameType: FrameType.DATA,
        payload: new Uint8Array(MAX_PAYLOAD_SIZE + 1),
      }),
    ).toThrow();
    expect(() =>
      encodeFrame({
        destinationMac: DESTINATION,
        sourceMac: SOURCE,
        vlanId: 0,
        sequenceNumber: 1,
        frameType: FrameType.DATA,
        payload: new Uint8Array(),
      }),
    ).toThrow();
  });
});

describe("CRC32", () => {
  it("matches zlib vectors", () => {
    expect(crc32(encoder.encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(hex("024e00ff10807f"))).toBeTypeOf("number");
    const protectedNfp = hex(
      "4e460101024e46000002024e46000001000a0000002a000548454c4c4f",
    );
    expect(crc32(protectedNfp)).toBe(0x300d7627);
    const altered = protectedNfp.slice();
    flipLowestBit(altered, 24);
    expect(crc32(altered)).not.toBe(0x300d7627);
  });
});

describe("byte validation across JavaScript realms", () => {
  it("accepts foreign Uint8Array subarrays without losing their view bounds", () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const foreignGlobal = iframe.contentWindow as
      (Window & typeof globalThis) | null;
    if (!foreignGlobal) throw new Error("iframe realm is unavailable");

    const foreignCopy = (source: Uint8Array): Uint8Array => {
      const backing = new foreignGlobal.Uint8Array(source.length + 4);
      backing.set(source, 2);
      return backing.subarray(2, source.length + 2);
    };

    try {
      const standard = foreignCopy(encoder.encode("123456789"));
      expect(standard).not.toBeInstanceOf(Uint8Array);
      expect(standard.byteOffset).toBe(2);
      expect(standard.byteLength).toBe(9);
      expect(isUint8Array(standard)).toBe(true);
      expect(crc32(standard)).toBe(0xcbf43926);

      const frame = {
        destinationMac: foreignCopy(DESTINATION),
        sourceMac: foreignCopy(SOURCE),
        vlanId: 10,
        sequenceNumber: 42,
        frameType: FrameType.DATA,
        payload: foreignCopy(encoder.encode("HELLO")),
      };
      const frameWire = encodeFrame(frame);
      expectBytesEqual(
        decodeFrame(foreignCopy(frameWire)).payload,
        encoder.encode("HELLO"),
      );

      const ack = encodeAckPayload({
        sessionId: SESSION_ID,
        acknowledgedSequenceNumber: 42,
        acknowledgedFrameType: FrameType.DATA,
      });
      expect(decodeAckPayload(foreignCopy(ack)).sessionId).toBe(SESSION_ID);

      const envelope = encodeForwardingEnvelope({
        originSessionId: SESSION_ID,
        frameBytes: foreignCopy(frameWire),
      });
      expectBytesEqual(
        decodeForwardingEnvelope(foreignCopy(envelope)).frameBytes,
        frameWire,
      );

      const start = encodeFileStartPayload({
        transferId: TRANSFER_ID,
        filename: "realm.bin",
        totalSize: 5n,
        chunkSize: 1480,
        totalChunks: 1,
        sha256Digest: foreignCopy(DIGEST),
      });
      expect(decodeFileStartPayload(foreignCopy(start)).filename).toBe(
        "realm.bin",
      );
      const chunk = encodeFileChunkPayload({
        transferId: TRANSFER_ID,
        chunkIndex: 0,
        data: foreignCopy(encoder.encode("HELLO")),
      });
      expectBytesEqual(
        decodeFileChunkPayload(foreignCopy(chunk)).data,
        encoder.encode("HELLO"),
      );
      const end = encodeFileEndPayload({
        transferId: TRANSFER_ID,
        totalSize: 5n,
        totalChunks: 1,
        sha256Digest: foreignCopy(DIGEST),
      });
      expect(decodeFileEndPayload(foreignCopy(end)).totalSize).toBe(5n);
    } finally {
      iframe.remove();
    }
  });

  it("rejects non-Uint8Array views and lookalike values", () => {
    const spoofedUint16 = new Uint16Array(4);
    Object.defineProperty(spoofedUint16, Symbol.toStringTag, {
      value: "Uint8Array",
    });
    const invalidValues: unknown[] = [
      "bytes",
      [1, 2, 3],
      new DataView(new ArrayBuffer(4)),
      new Uint8ClampedArray(4),
      new Uint16Array(4),
      spoofedUint16,
      { 0: 1, length: 1 },
      { [Symbol.toStringTag]: "Uint8Array" },
    ];
    for (const value of invalidValues) {
      expect(isUint8Array(value)).toBe(false);
      expect(() => crc32(value as Uint8Array)).toThrow(TypeError);
    }
  });
});

describe("ACK and forwarding envelope codecs", () => {
  it("matches the Python ACK payload and validates the complete ACK", () => {
    const payload = encodeAckPayload({
      sessionId: SESSION_ID,
      acknowledgedSequenceNumber: 42,
      acknowledgedFrameType: FrameType.DATA,
    });
    expect(toHex(payload)).toBe(
      "123456781234567812345678123456780000002a01000000",
    );
    expect(decodeAckPayload(payload).sessionId).toBe(SESSION_ID);

    const sent = {
      destinationMac: DESTINATION,
      sourceMac: SOURCE,
      vlanId: 10,
      sequenceNumber: 42,
      frameType: FrameType.DATA,
      payload: encoder.encode("HELLO"),
    };
    const ack = buildAckFrame(sent, SESSION_ID);
    expect(
      validateAckFrame(ack, {
        acknowledgingSessionId: SESSION_ID,
        sentFrame: sent,
      }),
    ).toEqual(decodeAckPayload(payload));
    const reserved = payload.slice();
    reserved[23] = 1;
    expect(() => decodeAckPayload(reserved)).toThrow();
  });

  it("preserves the origin session and exact inner NFP bytes", () => {
    const frameBytes = encodeFrame({
      destinationMac: DESTINATION,
      sourceMac: SOURCE,
      vlanId: 10,
      sequenceNumber: 42,
      frameType: FrameType.DATA,
      payload: encoder.encode("HELLO"),
    });
    const wire = encodeForwardingEnvelope({
      originSessionId: SESSION_ID,
      frameBytes,
    });
    const envelope = decodeForwardingEnvelope(wire);
    expect(envelope.originSessionId).toBe(SESSION_ID);
    expect(envelope.frameBytes).toEqual(frameBytes);
    expect(() => decodeForwardingEnvelope(wire.slice(0, 20))).toThrow();
  });
});

describe("file-transfer payload codecs", () => {
  it("round-trips FILE_START metadata with network byte order", () => {
    const encoded = encodeFileStartPayload({
      transferId: TRANSFER_ID,
      filename: "archivo-ñ.bin",
      totalSize: 10240n,
      chunkSize: 1480,
      totalChunks: 7,
      sha256Digest: DIGEST,
    });
    expect(decodeFileStartPayload(encoded)).toEqual({
      transferId: TRANSFER_ID,
      filename: "archivo-ñ.bin",
      totalSize: 10240n,
      chunkSize: 1480,
      totalChunks: 7,
      sha256Digest: DIGEST,
    });
    expect(() =>
      encodeFileStartPayload({
        transferId: TRANSFER_ID,
        filename: "../escape.bin",
        totalSize: 1n,
        chunkSize: 1,
        totalChunks: 1,
        sha256Digest: DIGEST,
      }),
    ).toThrow();
  });

  it("round-trips FILE_CHUNK and FILE_END", () => {
    const chunk = {
      transferId: TRANSFER_ID,
      chunkIndex: 3,
      data: hex("00ff1020"),
    };
    expect(decodeFileChunkPayload(encodeFileChunkPayload(chunk))).toEqual(
      chunk,
    );
    const end = {
      transferId: TRANSFER_ID,
      totalSize: 10240n,
      totalChunks: 7,
      sha256Digest: DIGEST,
    };
    expect(decodeFileEndPayload(encodeFileEndPayload(end))).toEqual(end);
  });
});

describe("control JSON and browser identities", () => {
  it("validates and normalizes HELLO without retaining ignored fields", () => {
    const message = decodeControl(
      JSON.stringify({
        type: "HELLO",
        request_id: SESSION_ID,
        protocol_version: 1,
        node_id: "BROWSER-A",
        virtual_mac: "02:4e:46:00:00:01",
        ignored_by_python: true,
      }),
    );
    expect(message.type).toBe("HELLO");
    expect("ignored_by_python" in message).toBe(false);
    expect(encodeControl(message)).toContain(
      '"virtual_mac":"02:4E:46:00:00:01"',
    );
  });

  it("rejects malformed, unknown, and extra strict telemetry fields", () => {
    expect(() => decodeControl("not JSON")).toThrow();
    expect(() => decodeControl('{"type":"UNKNOWN"}')).toThrow();
    const telemetry = {
      type: "TELEMETRY",
      request_id: SESSION_ID,
      protocol_version: 1,
      schema_version: 1,
      session_id: SESSION_ID,
      process_instance_id: TRANSFER_ID,
      report_sequence: 0,
      measurement_timestamp: "2026-11-29T12:00:00Z",
      metrics: EMPTY_METRICS,
      transmissions: [],
      transfers: [],
    };
    expect(decodeControl(JSON.stringify(telemetry)).type).toBe("TELEMETRY");
    expect(() =>
      decodeControl(
        JSON.stringify({
          ...telemetry,
          forbidden_extra: true,
        }),
      ),
    ).toThrow();
  });

  it("generates RFC 4122 UUIDv4 and locally administered unicast MAC identities", () => {
    expect(generateUuid()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const mac = generateVirtualMac();
    expect(mac).toHaveLength(6);
    expect(mac[0]! & 0x03).toBe(0x02);
  });
});
