import { MAC_LENGTH } from "./constants";
import { isUint8Array } from "./bytes";
import { AddressValidationError, RandomSourceError } from "./errors";

export function macToBytes(value: string): Uint8Array {
  if (typeof value !== "string")
    throw new AddressValidationError("MAC address must be text");
  const parts = value.split(":");
  if (
    parts.length !== MAC_LENGTH ||
    parts.some((part) => !/^[0-9a-fA-F]{2}$/.test(part))
  )
    throw new AddressValidationError(
      "MAC must contain six two-digit hexadecimal octets",
    );
  return Uint8Array.from(parts.map((part) => Number.parseInt(part, 16)));
}

export function macToText(value: Uint8Array): string {
  if (!isUint8Array(value) || value.length !== MAC_LENGTH)
    throw new AddressValidationError("MAC must be exactly six bytes");
  return [...value]
    .map((octet) => octet.toString(16).padStart(2, "0").toUpperCase())
    .join(":");
}

export function isBroadcast(value: unknown): value is Uint8Array {
  return (
    isUint8Array(value) &&
    value.length === MAC_LENGTH &&
    value.every((octet) => octet === 0xff)
  );
}

export function isMulticast(value: unknown): value is Uint8Array {
  return (
    isUint8Array(value) &&
    value.length === MAC_LENGTH &&
    Boolean(value[0]! & 0x01)
  );
}

export function isUnicast(value: unknown): value is Uint8Array {
  return (
    isUint8Array(value) && value.length === MAC_LENGTH && !isMulticast(value)
  );
}

export function isLocallyAdministered(value: unknown): value is Uint8Array {
  return (
    isUint8Array(value) &&
    value.length === MAC_LENGTH &&
    Boolean(value[0]! & 0x02)
  );
}

export function isVirtualUnicast(value: unknown): value is Uint8Array {
  return isUnicast(value) && isLocallyAdministered(value);
}

export function validateSourceMac(value: Uint8Array): Uint8Array {
  if (!isUint8Array(value) || !isVirtualUnicast(value))
    throw new AddressValidationError(
      "source MAC must be a locally administered unicast address",
    );
  return value;
}

export function validateDestinationMac(value: Uint8Array): Uint8Array {
  if (!isUint8Array(value) || !isVirtualUnicast(value))
    throw new AddressValidationError(
      "destination MAC must be a locally administered unicast address in NFP v1.0",
    );
  return value;
}

export function generateVirtualMac(): Uint8Array {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues)
    throw new RandomSourceError("crypto.getRandomValues is unavailable");
  const result = new Uint8Array(MAC_LENGTH);
  crypto.getRandomValues(result);
  result[0] = (result[0]! & 0xfc) | 0x02;
  return result;
}
