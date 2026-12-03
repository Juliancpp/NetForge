import { isUint8Array } from "./bytes";
import { FrameFormatError } from "./errors";

const TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  TABLE[index] = value >>> 0;
}

export function crc32(data: Uint8Array): number {
  if (!isUint8Array(data)) throw new TypeError("CRC32 input must be bytes");
  let crc = 0xffffffff;
  for (const byte of data) crc = TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function packCrc32(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw new RangeError("CRC32 must be an unsigned 32-bit integer");
  const result = new Uint8Array(4);
  new DataView(result.buffer).setUint32(0, value, false);
  return result;
}

export function unpackCrc32(raw: Uint8Array): number {
  if (!isUint8Array(raw) || raw.length !== 4)
    throw new FrameFormatError("CRC field must contain exactly four bytes");
  return new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(
    0,
    false,
  );
}
