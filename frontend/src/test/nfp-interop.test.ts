import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { beforeAll, describe, expect, it } from "vitest";

import {
  FrameType,
  crc32,
  decodeAckPayload,
  decodeFileChunkPayload,
  decodeFileEndPayload,
  decodeFileStartPayload,
  decodeForwardingEnvelope,
  decodeFrame,
  encodeForwardingEnvelope,
  encodeFrame,
} from "../lib/nfp";

interface VectorFrame {
  name: string;
  frame_type: keyof typeof FrameType;
  sequence_number: number;
  payload_hex: string;
  wire_hex: string;
}

interface VectorDocument {
  schema_version: 1;
  source: string;
  frames: VectorFrame[];
  envelope: {
    origin_session_id: string;
    frame_wire_hex: string;
    wire_hex: string;
  };
  crc_vectors: Array<{ name: string; input_hex: string; crc32_hex: string }>;
  invalid_frames: Array<{ name: string; wire_hex: string }>;
}

function fromHex(value: string): Uint8Array {
  if (value.length % 2 !== 0) throw new Error("hex vector has an odd length");
  return Uint8Array.from(
    value.match(/.{2}/g)?.map((part) => Number.parseInt(part, 16)) ?? [],
  );
}

function toHex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const pythonVectorsPath = process.env["NETFORGE_NFP_PYTHON_VECTORS"];
const interop = pythonVectorsPath ? describe : describe.skip;

interop("Python/TypeScript NFP interoperability", () => {
  let document!: VectorDocument;

  beforeAll(() => {
    if (!pythonVectorsPath) return;
    document = JSON.parse(
      fs.readFileSync(pythonVectorsPath, "utf8"),
    ) as VectorDocument;
  });

  it("decodes every Python frame and re-encodes identical bytes", () => {
    expect(document.schema_version).toBe(1);
    expect(document.source).toBe("python");
    expect(document.frames.map((item) => item.name)).toEqual([
      "data",
      "ack",
      "file_start",
      "file_chunk",
      "file_end",
    ]);
    for (const item of document.frames) {
      const frame = decodeFrame(fromHex(item.wire_hex));
      expect(FrameType[frame.frameType]).toBe(item.frame_type);
      expect(frame.sequenceNumber).toBe(item.sequence_number);
      expect(toHex(frame.payload)).toBe(item.payload_hex);
      expect(toHex(encodeFrame(frame))).toBe(item.wire_hex);
      if (frame.frameType === FrameType.ACK) decodeAckPayload(frame.payload);
      if (frame.frameType === FrameType.FILE_START)
        decodeFileStartPayload(frame.payload);
      if (frame.frameType === FrameType.FILE_CHUNK)
        decodeFileChunkPayload(frame.payload);
      if (frame.frameType === FrameType.FILE_END)
        decodeFileEndPayload(frame.payload);
    }
  });

  it("decodes the Python forwarding envelope without altering the inner frame", () => {
    const envelope = decodeForwardingEnvelope(
      fromHex(document.envelope.wire_hex),
    );
    expect(envelope.originSessionId).toBe(document.envelope.origin_session_id);
    expect(toHex(envelope.frameBytes)).toBe(document.envelope.frame_wire_hex);
    expect(toHex(encodeForwardingEnvelope(envelope))).toBe(
      document.envelope.wire_hex,
    );
  });

  it("matches Python CRC vectors and rejects Python invalid-frame vectors", () => {
    for (const vector of document.crc_vectors)
      expect(
        crc32(fromHex(vector.input_hex)).toString(16).padStart(8, "0"),
      ).toBe(vector.crc32_hex);
    for (const vector of document.invalid_frames)
      expect(
        () => decodeFrame(fromHex(vector.wire_hex)),
        vector.name,
      ).toThrow();
  });

  it("exports TypeScript-encoded vectors for independent Python verification", () => {
    const outputPath = process.env["NETFORGE_NFP_TS_VECTORS"];
    if (!outputPath) return;
    const frames = document.frames.map((item) => {
      const frame = decodeFrame(fromHex(item.wire_hex));
      return {
        ...item,
        wire_hex: toHex(encodeFrame(frame)),
        payload_hex: toHex(frame.payload),
      };
    });
    const inner = frames.find((item) => item.name === "data");
    if (!inner) throw new Error("DATA interoperability vector is missing");
    const envelope = encodeForwardingEnvelope({
      originSessionId: document.envelope.origin_session_id,
      frameBytes: fromHex(inner.wire_hex),
    });
    const output = {
      ...document,
      source: "typescript",
      frames,
      envelope: {
        ...document.envelope,
        frame_wire_hex: inner.wire_hex,
        wire_hex: toHex(envelope),
      },
    };
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(
      outputPath,
      `${JSON.stringify(output, null, 2)}\n`,
      "utf8",
    );
  });
});
