import { isUint8Array } from "./bytes";
import { RandomSourceError } from "./errors";

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function uuidToBytes(value: string): Uint8Array {
  if (!UUID_PATTERN.test(value))
    throw new TypeError("UUID must use canonical text form");
  const compact = value.replaceAll("-", "");
  return Uint8Array.from(
    compact.match(/.{2}/g)!.map((part) => Number.parseInt(part, 16)),
  );
}

export function uuidFromBytes(value: Uint8Array): string {
  if (!isUint8Array(value) || value.length !== 16)
    throw new TypeError("UUID must contain exactly 16 bytes");
  const hex = [...value]
    .map((part) => part.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function normalizeUuid(value: string): string {
  return uuidFromBytes(uuidToBytes(value));
}

export function generateUuid(): string {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues)
    throw new RandomSourceError("crypto.getRandomValues is unavailable");
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return uuidFromBytes(bytes);
}
