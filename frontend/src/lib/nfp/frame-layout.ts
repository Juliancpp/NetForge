import { macToText } from "./addressing";
import {
  ACK_PAYLOAD_SIZE,
  CRC_SIZE,
  ENVELOPE_HEADER_SIZE,
  ENVELOPE_MAGIC,
  FrameType,
  HEADER_SIZE,
  MAX_PAYLOAD_SIZE,
  MIN_FRAME_SIZE,
} from "./constants";
import { crc32, unpackCrc32 } from "./crc";
import type { AgentFrameView } from "@/types/network";

export type NfpFieldKey =
  | "MAGIC"
  | "VERSION"
  | "TYPE"
  | "DST"
  | "SRC"
  | "VLAN"
  | "SEQ"
  | "LENGTH"
  | "PAYLOAD"
  | "CRC32";

export interface NfpFieldSegment {
  readonly key: NfpFieldKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly startByte: number;
  readonly endByte: number;
  readonly byteLength: number;
  readonly hex: string;
  readonly interpreted: string;
  readonly meaning: string;
  readonly visualWidthPercent: number;
  readonly tone: "header" | "address" | "control" | "payload" | "crc";
}

export interface DecodedAckSummary {
  readonly acknowledgedSessionId: string;
  readonly acknowledgedSequence: number;
  readonly acknowledgedFrameType: string;
}

export interface ParsedNfpFrameLayout {
  readonly totalBytes: number;
  readonly headerBytes: number;
  readonly payloadBytes: number;
  readonly crcBytes: number;
  readonly envelopeBytes: number;
  readonly envelopePresent: boolean;
  readonly envelopeInWire: boolean;
  readonly envelopeOriginSessionId: string | null;
  readonly isTruncated: boolean;
  readonly diagnosticMessage: string | null;
  readonly segments: readonly NfpFieldSegment[];
  readonly ackSummary: DecodedAckSummary | null;
  readonly wireCrcHex: string | null;
  readonly computedCrcHex: string | null;
  readonly crcMatchesWire: boolean | null;
}

function bytesToUpperHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function formatHexPairsFromBytes(bytes: Uint8Array): string {
  if (bytes.length === 0) return "∅";
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join(" ")
    .toUpperCase();
}

function safeSubarray(
  bytes: Uint8Array,
  startByte: number,
  byteLength: number,
): Uint8Array {
  if (byteLength <= 0 || startByte >= bytes.length) {
    return new Uint8Array(0);
  }
  const end = Math.min(bytes.length, startByte + byteLength);
  return bytes.subarray(startByte, end);
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function formatCrcHex(value: number): string {
  return `0x${value.toString(16).padStart(8, "0").toUpperCase()}`;
}

function frameTypeName(code: number | undefined, fallback: string): string {
  switch (code) {
    case FrameType.DATA:
      return "DATA (0x01)";
    case FrameType.ACK:
      return "ACK (0x02)";
    case FrameType.FILE_START:
      return "FILE_START (0x03)";
    case FrameType.FILE_CHUNK:
      return "FILE_CHUNK (0x04)";
    case FrameType.FILE_END:
      return "FILE_END (0x05)";
    default:
      return fallback;
  }
}

function formatUuidFromBytes(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function decodeAckSummary(
  frameTypeCode: number | undefined,
  payloadBytes: Uint8Array,
): DecodedAckSummary | null {
  if (
    frameTypeCode !== FrameType.ACK ||
    payloadBytes.length !== ACK_PAYLOAD_SIZE
  ) {
    return null;
  }
  const view = new DataView(
    payloadBytes.buffer,
    payloadBytes.byteOffset,
    payloadBytes.byteLength,
  );
  const sessionId = formatUuidFromBytes(payloadBytes.subarray(0, 16));
  const acknowledgedSequence = view.getUint32(16, false);
  const typeCode = view.getUint8(20);
  return {
    acknowledgedSessionId: sessionId,
    acknowledgedSequence,
    acknowledgedFrameType: frameTypeName(typeCode, `0x${typeCode.toString(16)}`),
  };
}

function parseAsciiPreview(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const printable = /^[\x20-\x7E\u00A0-\u024F\n\r\t]+$/.test(text);
    return printable ? text : null;
  } catch {
    return null;
  }
}

/**
 * Inspecciona directamente bytes en memoria (respetando byteOffset y byteLength).
 * - Si comienza con forwarding envelope "NE" (19 B: 2 Magic + 1 versión + 16 UUID),
 *   lo separa explícitamente y lo excluye del cálculo CRC32.
 * - Calcula CRC32 exclusivamente sobre cabecera NFP (24 B) + payload declarado,
 *   excluyendo los 4 B finales de CRC32.
 * - No inventa campos ni verifica CRC cuando la trama está truncada.
 */
export function inspectNfpWireBytes(
  wireBytes: Uint8Array,
  options?: {
    direction?: "sent" | "received";
    originSessionId?: string | null;
    frameTypeHint?: string;
    reportedCrcHex?: string | null;
  },
): ParsedNfpFrameLayout {
  let nfpBytes = wireBytes;
  let envelopeInWire = false;
  let envelopeBytes = 0;
  let envelopeOriginSessionId = options?.originSessionId ?? null;
  let envelopeTruncated = false;

  if (
    wireBytes.length >= 2 &&
    wireBytes[0] === ENVELOPE_MAGIC[0] &&
    wireBytes[1] === ENVELOPE_MAGIC[1]
  ) {
    envelopeInWire = true;
    if (wireBytes.length < ENVELOPE_HEADER_SIZE) {
      envelopeTruncated = true;
      envelopeBytes = wireBytes.length;
      nfpBytes = new Uint8Array(0);
    } else {
      envelopeBytes = ENVELOPE_HEADER_SIZE;
      envelopeOriginSessionId = formatUuidFromBytes(
        wireBytes.subarray(3, ENVELOPE_HEADER_SIZE),
      );
      nfpBytes = wireBytes.subarray(ENVELOPE_HEADER_SIZE);
    }
  } else if (
    options?.direction === "received" &&
    options.originSessionId !== null &&
    options.originSessionId !== undefined
  ) {
    envelopeBytes = ENVELOPE_HEADER_SIZE;
  }

  const envelopePresent =
    envelopeInWire ||
    (options?.direction === "received" && envelopeOriginSessionId !== null);

  if (envelopeTruncated) {
    return {
      totalBytes: 0,
      headerBytes: 0,
      payloadBytes: 0,
      crcBytes: 0,
      envelopeBytes,
      envelopePresent: true,
      envelopeInWire: true,
      envelopeOriginSessionId: null,
      isTruncated: true,
      diagnosticMessage:
        "Forwarding envelope NE truncado (se requieren 19 bytes: 2 Magic + 1 versión + 16 UUID).",
      segments: [],
      ackSummary: null,
      wireCrcHex: null,
      computedCrcHex: null,
      crcMatchesWire: null,
    };
  }

  const nfpLength = nfpBytes.length;
  const view = new DataView(
    nfpBytes.buffer,
    nfpBytes.byteOffset,
    nfpBytes.byteLength,
  );
  const headerComplete = nfpLength >= HEADER_SIZE;
  const declaredPayloadLen = headerComplete ? view.getUint16(22, false) : 0;
  const expectedTotal = HEADER_SIZE + declaredPayloadLen + CRC_SIZE;
  const validDeclaredLen =
    headerComplete &&
    declaredPayloadLen <= MAX_PAYLOAD_SIZE &&
    nfpLength === expectedTotal &&
    nfpLength >= MIN_FRAME_SIZE;
  const isTruncated = !validDeclaredLen;

  let diagnosticMessage: string | null = null;
  if (!headerComplete) {
    diagnosticMessage = `Trama NFP truncada: se recibieron ${nfpLength} bytes y la cabecera fija requiere 24 bytes.`;
  } else if (declaredPayloadLen > MAX_PAYLOAD_SIZE) {
    diagnosticMessage = `Longitud de payload declarada inválida (${declaredPayloadLen} B > máximo 1500 B).`;
  } else if (nfpLength !== expectedTotal) {
    diagnosticMessage = `Trama NFP truncada o desalineada: se esperaban ${expectedTotal} B según cabecera (24 B + ${declaredPayloadLen} B + 4 B CRC) y llegaron ${nfpLength} B.`;
  }

  const actualPayloadBytes = validDeclaredLen
    ? declaredPayloadLen
    : Math.max(0, Math.min(declaredPayloadLen, nfpLength - HEADER_SIZE));

  const magicSlice = safeSubarray(nfpBytes, 0, 2);
  const versionSlice = safeSubarray(nfpBytes, 2, 1);
  const typeSlice = safeSubarray(nfpBytes, 3, 1);
  const dstSlice = safeSubarray(nfpBytes, 4, 6);
  const srcSlice = safeSubarray(nfpBytes, 10, 6);
  const vlanSlice = safeSubarray(nfpBytes, 16, 2);
  const seqSlice = safeSubarray(nfpBytes, 18, 4);
  const lenSlice = safeSubarray(nfpBytes, 22, 2);
  const payloadSlice = safeSubarray(nfpBytes, HEADER_SIZE, actualPayloadBytes);
  const crcStart = HEADER_SIZE + actualPayloadBytes;
  const crcSlice = validDeclaredLen
    ? safeSubarray(nfpBytes, crcStart, CRC_SIZE)
    : new Uint8Array(0);

  const magicHex = bytesToUpperHex(magicSlice);
  const versionValue = versionSlice.length === 1 ? versionSlice[0] : undefined;
  const typeCode = typeSlice.length === 1 ? typeSlice[0] : undefined;
  const dstText = dstSlice.length === 6 ? macToText(dstSlice) : "Incompleto";
  const srcText = srcSlice.length === 6 ? macToText(srcSlice) : "Incompleto";
  const vlanText =
    vlanSlice.length === 2 ? `VLAN ${view.getUint16(16, false)}` : "Incompleto";
  const seqText =
    seqSlice.length === 4 ? String(view.getUint32(18, false)) : "Incompleto";

  let wireCrcHex: string | null = null;
  let computedCrcHex: string | null = null;
  let crcMatchesWire: boolean | null = null;

  if (validDeclaredLen && crcSlice.length === CRC_SIZE) {
    const protectedSlice = nfpBytes.subarray(
      0,
      HEADER_SIZE + declaredPayloadLen,
    );
    const calculated = crc32(protectedSlice);
    const wire = unpackCrc32(crcSlice);
    computedCrcHex = formatCrcHex(calculated);
    wireCrcHex = formatCrcHex(wire);
    crcMatchesWire = wire === calculated;
  } else if (options?.reportedCrcHex && headerComplete && !isTruncated) {
    computedCrcHex = options.reportedCrcHex.toUpperCase();
  }

  const ackSummary = decodeAckSummary(typeCode, payloadSlice);
  const textPreview =
    typeCode === FrameType.DATA || options?.frameTypeHint === "DATA"
      ? parseAsciiPreview(payloadSlice)
      : null;

  const fixedMeta: Array<{
    key: NfpFieldKey;
    label: string;
    shortLabel: string;
    startByte: number;
    byteLength: number;
    hex: string;
    interpreted: string;
    meaning: string;
    tone: NfpFieldSegment["tone"];
  }> = [
    {
      key: "MAGIC",
      label: "Magic",
      shortLabel: "Magic",
      startByte: 0,
      byteLength: magicSlice.length,
      hex: formatHexPairsFromBytes(magicSlice),
      interpreted:
        magicHex === "4E46" ? '"NF" (0x4E46)' : `0x${magicHex || "—"}`,
      meaning:
        "Firma fija de 2 bytes que identifica el inicio de una trama del protocolo NFP.",
      tone: "header",
    },
    {
      key: "VERSION",
      label: "Versión",
      shortLabel: "Ver.",
      startByte: 2,
      byteLength: versionSlice.length,
      hex: formatHexPairsFromBytes(versionSlice),
      interpreted:
        versionValue !== undefined ? `v${versionValue}` : "Incompleto",
      meaning: "Versión del formato de cabecera NFP (actualmente versión 1).",
      tone: "header",
    },
    {
      key: "TYPE",
      label: "Tipo",
      shortLabel: "Tipo",
      startByte: 3,
      byteLength: typeSlice.length,
      hex: formatHexPairsFromBytes(typeSlice),
      interpreted: frameTypeName(
        typeCode,
        options?.frameTypeHint ?? "Desconocido",
      ),
      meaning:
        "Clasificación NFP: DATA (mensaje), ACK (confirmación, payload 24 B) o FILE_* (archivo).",
      tone: "control",
    },
    {
      key: "DST",
      label: "MAC destino",
      shortLabel: "MAC dest.",
      startByte: 4,
      byteLength: dstSlice.length,
      hex: formatHexPairsFromBytes(dstSlice),
      interpreted: dstText,
      meaning:
        "Dirección MAC virtual de 6 bytes del nodo receptor en la red lógica NFP.",
      tone: "address",
    },
    {
      key: "SRC",
      label: "MAC origen",
      shortLabel: "MAC orig.",
      startByte: 10,
      byteLength: srcSlice.length,
      hex: formatHexPairsFromBytes(srcSlice),
      interpreted: srcText,
      meaning:
        "Dirección MAC virtual de 6 bytes del emisor; el switch lógico aprende esta MAC.",
      tone: "address",
    },
    {
      key: "VLAN",
      label: "VLAN",
      shortLabel: "VLAN",
      startByte: 16,
      byteLength: vlanSlice.length,
      hex: formatHexPairsFromBytes(vlanSlice),
      interpreted: vlanText,
      meaning:
        "Identificador VLAN lógico de 16 bits (1–4094) para aislamiento entre dominios.",
      tone: "control",
    },
    {
      key: "SEQ",
      label: "Secuencia",
      shortLabel: "Seq",
      startByte: 18,
      byteLength: seqSlice.length,
      hex: formatHexPairsFromBytes(seqSlice),
      interpreted: seqText,
      meaning:
        "Número de secuencia de 32 bits big endian usado por Stop-and-Wait ARQ y deduplicación.",
      tone: "control",
    },
    {
      key: "LENGTH",
      label: "Longitud",
      shortLabel: "Long.",
      startByte: 22,
      byteLength: lenSlice.length,
      hex: formatHexPairsFromBytes(lenSlice),
      interpreted: headerComplete ? `${declaredPayloadLen} bytes` : "Incompleto",
      meaning:
        "Longitud declarada del payload en bytes (0 a 1500 B), codificada en big endian.",
      tone: "header",
    },
    {
      key: "PAYLOAD",
      label: "Payload",
      shortLabel: "Payload",
      startByte: HEADER_SIZE,
      byteLength: payloadSlice.length,
      hex: formatHexPairsFromBytes(payloadSlice),
      interpreted: ackSummary
        ? `ACK para sesión ${ackSummary.acknowledgedSessionId} · seq ${ackSummary.acknowledgedSequence} · ${ackSummary.acknowledgedFrameType}`
        : textPreview !== null
          ? `Texto UTF-8 (${payloadSlice.length} B): "${textPreview}"`
          : `${payloadSlice.length} bytes binarios`,
      meaning:
        "Carga útil de aplicación (hasta 1500 B) o confirmación ACK de 24 B (UUID sesión 16 B + secuencia 4 B + tipo 1 B + 3 B reservados).",
      tone: "payload",
    },
    {
      key: "CRC32",
      label: "CRC32",
      shortLabel: "CRC32",
      startByte: crcStart,
      byteLength: crcSlice.length,
      hex: crcSlice.length ? formatHexPairsFromBytes(crcSlice) : "No observado",
      interpreted: wireCrcHex
        ? `${wireCrcHex}${crcMatchesWire === true ? " (coincide con CRC calculado)" : crcMatchesWire === false ? ` (inválido · esperado ${computedCrcHex})` : ""}`
        : isTruncated
          ? "No verificable (trama truncada)"
          : "No disponible",
      meaning:
        "CRC32 de 4 bytes big endian calculado exclusivamente sobre los 24 B de cabecera NFP + payload (excluye estos 4 B y excluye los 19 B del envelope NE).",
      tone: "crc",
    },
  ];

  const effectivePayload = Math.max(2, Math.min(28, payloadSlice.length));
  const weights = fixedMeta.map((item) =>
    item.key === "PAYLOAD" ? effectivePayload : Math.max(1, item.byteLength),
  );
  const weightSum = weights.reduce((sum, item) => sum + item, 0) || 1;

  const segments: NfpFieldSegment[] = fixedMeta.map((item, index) => {
    const weight = weights[index] ?? 1;
    return {
      ...item,
      endByte:
        item.byteLength > 0
          ? item.startByte + item.byteLength - 1
          : item.startByte,
      visualWidthPercent: Number(((weight / weightSum) * 100).toFixed(2)),
    };
  });

  return {
    totalBytes: nfpLength,
    headerBytes: Math.min(HEADER_SIZE, nfpLength),
    payloadBytes: payloadSlice.length,
    crcBytes: crcSlice.length,
    envelopeBytes,
    envelopePresent,
    envelopeInWire,
    envelopeOriginSessionId,
    isTruncated,
    diagnosticMessage,
    segments,
    ackSummary,
    wireCrcHex,
    computedCrcHex,
    crcMatchesWire,
  };
}

/**
 * Desglosa la trama NFP real reportada en hexadecimal por el agente.
 */
export function parseNfpFrameLayout(frame: AgentFrameView): ParsedNfpFrameLayout {
  const cleanHex = frame.hexadecimal.trim();
  const rawBytes = hexToBytes(cleanHex);
  if (!rawBytes) {
    return {
      totalBytes: 0,
      headerBytes: 0,
      payloadBytes: 0,
      crcBytes: 0,
      envelopeBytes:
        frame.direction === "received" && frame.originSessionId !== null
          ? ENVELOPE_HEADER_SIZE
          : 0,
      envelopePresent:
        frame.direction === "received" && frame.originSessionId !== null,
      envelopeInWire: false,
      envelopeOriginSessionId: frame.originSessionId,
      isTruncated: true,
      diagnosticMessage: "Representación hexadecimal inválida o vacía.",
      segments: [],
      ackSummary: null,
      wireCrcHex: null,
      computedCrcHex: null,
      crcMatchesWire: null,
    };
  }
  return inspectNfpWireBytes(rawBytes, {
    direction: frame.direction,
    originSessionId: frame.originSessionId,
    frameTypeHint: frame.frameType,
    reportedCrcHex: frame.crc32,
  });
}
