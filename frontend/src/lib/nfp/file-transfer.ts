import { MAX_CHUNK_DATA, FILE_END_PAYLOAD_SIZE } from "./constants";
import { isUint8Array } from "./bytes";
import { FilePayloadError } from "./errors";
import { uuidFromBytes, uuidToBytes } from "./identity";
import type {
  FileChunkPayload,
  FileEndPayload,
  FileStartPayload,
} from "./types";

const UINT32_MAX = 0xffffffff;
const UINT64_MAX = 0xffffffffffffffffn;
const FILE_START_FIXED_SIZE = 16 + 2 + 8 + 2 + 4 + 32;
const FILE_CHUNK_HEADER_SIZE = 20;
const MAX_FILENAME_BYTES = 255;
const encoder = new TextEncoder();

function decoder(): TextDecoder {
  return new TextDecoder("utf-8", { fatal: true });
}

function validateUint32(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > UINT32_MAX)
    throw new FilePayloadError(
      `${field} must fit in an unsigned 32-bit integer`,
    );
}

function validateUint64(value: bigint, field: string): void {
  if (typeof value !== "bigint" || value < 0n || value > UINT64_MAX)
    throw new FilePayloadError(
      `${field} must fit in an unsigned 64-bit integer`,
    );
}

function validateDigest(value: Uint8Array): void {
  if (!isUint8Array(value) || value.length !== 32)
    throw new FilePayloadError("SHA-256 digest must contain exactly 32 bytes");
}

function validateFilename(value: string): Uint8Array {
  if (typeof value !== "string" || value.length === 0)
    throw new FilePayloadError("filename must not be empty");
  if (value.includes("/") || value.includes("\\"))
    throw new FilePayloadError("filename must not contain path separators");
  const encoded = encoder.encode(value);
  if (encoded.length === 0 || encoded.length > MAX_FILENAME_BYTES)
    throw new FilePayloadError(
      `UTF-8 filename must contain between 1 and ${MAX_FILENAME_BYTES} bytes`,
    );
  return encoded;
}

export function encodeFileStartPayload(payload: FileStartPayload): Uint8Array {
  const filename = validateFilename(payload.filename);
  validateUint64(payload.totalSize, "total size");
  if (
    !Number.isInteger(payload.chunkSize) ||
    payload.chunkSize < 1 ||
    payload.chunkSize > MAX_CHUNK_DATA
  )
    throw new FilePayloadError(
      `chunk size must be between 1 and ${MAX_CHUNK_DATA} bytes`,
    );
  validateUint32(payload.totalChunks, "total chunks");
  validateDigest(payload.sha256Digest);

  const encoded = new Uint8Array(FILE_START_FIXED_SIZE + filename.length);
  const view = new DataView(encoded.buffer);
  encoded.set(uuidToBytes(payload.transferId), 0);
  view.setUint16(16, filename.length, false);
  encoded.set(filename, 18);
  let offset = 18 + filename.length;
  view.setBigUint64(offset, payload.totalSize, false);
  offset += 8;
  view.setUint16(offset, payload.chunkSize, false);
  offset += 2;
  view.setUint32(offset, payload.totalChunks, false);
  offset += 4;
  encoded.set(payload.sha256Digest, offset);
  return encoded;
}

export function decodeFileStartPayload(raw: Uint8Array): FileStartPayload {
  if (!isUint8Array(raw) || raw.length < FILE_START_FIXED_SIZE + 1)
    throw new FilePayloadError("FILE_START payload is truncated");
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const filenameLength = view.getUint16(16, false);
  if (filenameLength < 1 || filenameLength > MAX_FILENAME_BYTES)
    throw new FilePayloadError("FILE_START filename length is invalid");
  const expectedSize = FILE_START_FIXED_SIZE + filenameLength;
  if (raw.length !== expectedSize)
    throw new FilePayloadError(
      `FILE_START length mismatch: expected ${expectedSize}, received ${raw.length}`,
    );
  let filename: string;
  try {
    filename = decoder().decode(raw.subarray(18, 18 + filenameLength));
  } catch {
    throw new FilePayloadError("FILE_START filename is not valid UTF-8");
  }
  validateFilename(filename);
  let offset = 18 + filenameLength;
  const totalSize = view.getBigUint64(offset, false);
  offset += 8;
  const chunkSize = view.getUint16(offset, false);
  offset += 2;
  const totalChunks = view.getUint32(offset, false);
  offset += 4;
  if (chunkSize < 1 || chunkSize > MAX_CHUNK_DATA)
    throw new FilePayloadError("FILE_START chunk size is invalid");
  return {
    transferId: uuidFromBytes(raw.slice(0, 16)),
    filename,
    totalSize,
    chunkSize,
    totalChunks,
    sha256Digest: raw.slice(offset, offset + 32),
  };
}

export function encodeFileChunkPayload(payload: FileChunkPayload): Uint8Array {
  validateUint32(payload.chunkIndex, "chunk index");
  if (!isUint8Array(payload.data))
    throw new FilePayloadError("chunk data must be bytes");
  if (payload.data.length > MAX_CHUNK_DATA)
    throw new FilePayloadError(
      `chunk data exceeds the ${MAX_CHUNK_DATA}-byte limit`,
    );
  const encoded = new Uint8Array(FILE_CHUNK_HEADER_SIZE + payload.data.length);
  encoded.set(uuidToBytes(payload.transferId), 0);
  new DataView(encoded.buffer).setUint32(16, payload.chunkIndex, false);
  encoded.set(payload.data, FILE_CHUNK_HEADER_SIZE);
  return encoded;
}

export function decodeFileChunkPayload(raw: Uint8Array): FileChunkPayload {
  if (!isUint8Array(raw) || raw.length < FILE_CHUNK_HEADER_SIZE)
    throw new FilePayloadError("FILE_CHUNK payload is truncated");
  if (raw.length > FILE_CHUNK_HEADER_SIZE + MAX_CHUNK_DATA)
    throw new FilePayloadError("FILE_CHUNK data exceeds its limit");
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  return {
    transferId: uuidFromBytes(raw.slice(0, 16)),
    chunkIndex: view.getUint32(16, false),
    data: raw.slice(FILE_CHUNK_HEADER_SIZE),
  };
}

export function encodeFileEndPayload(payload: FileEndPayload): Uint8Array {
  validateUint64(payload.totalSize, "total size");
  validateUint32(payload.totalChunks, "total chunks");
  validateDigest(payload.sha256Digest);
  const encoded = new Uint8Array(FILE_END_PAYLOAD_SIZE);
  const view = new DataView(encoded.buffer);
  encoded.set(uuidToBytes(payload.transferId), 0);
  view.setBigUint64(16, payload.totalSize, false);
  view.setUint32(24, payload.totalChunks, false);
  encoded.set(payload.sha256Digest, 28);
  return encoded;
}

export function decodeFileEndPayload(raw: Uint8Array): FileEndPayload {
  if (!isUint8Array(raw) || raw.length !== FILE_END_PAYLOAD_SIZE)
    throw new FilePayloadError(
      `FILE_END payload must contain exactly ${FILE_END_PAYLOAD_SIZE} bytes`,
    );
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  return {
    transferId: uuidFromBytes(raw.slice(0, 16)),
    totalSize: view.getBigUint64(16, false),
    totalChunks: view.getUint32(24, false),
    sha256Digest: raw.slice(28, 60),
  };
}
