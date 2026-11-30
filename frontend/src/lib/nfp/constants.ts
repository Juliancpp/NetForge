export const MAGIC = Object.freeze([0x4e, 0x46] as const);
export const VERSION = 1;
export const HEADER_SIZE = 24;
export const CRC_SIZE = 4;
export const MAX_PAYLOAD_SIZE = 1500;
export const MIN_FRAME_SIZE = HEADER_SIZE + CRC_SIZE;
export const MAX_FRAME_SIZE = HEADER_SIZE + MAX_PAYLOAD_SIZE + CRC_SIZE;
export const MIN_VLAN_ID = 1;
export const MAX_VLAN_ID = 4094;
export const MAX_SEQUENCE_NUMBER = 0xffffffff;
export const MAC_LENGTH = 6;
export const ACK_PAYLOAD_SIZE = 24;

export const ENVELOPE_MAGIC = Object.freeze([0x4e, 0x45] as const);
export const ENVELOPE_HEADER_SIZE = 19;
export const MIN_ENVELOPE_SIZE = ENVELOPE_HEADER_SIZE + MIN_FRAME_SIZE;
export const MAX_ENVELOPE_SIZE = ENVELOPE_HEADER_SIZE + MAX_FRAME_SIZE;

export const MAX_CHUNK_DATA = 1480;
export const FILE_END_PAYLOAD_SIZE = 60;

export enum FrameType {
  DATA = 0x01,
  ACK = 0x02,
  FILE_START = 0x03,
  FILE_CHUNK = 0x04,
  FILE_END = 0x05,
}

export const RELIABLE_FRAME_TYPES = Object.freeze([
  FrameType.DATA,
  FrameType.FILE_START,
  FrameType.FILE_CHUNK,
  FrameType.FILE_END,
] as const);

export function isFrameType(value: number): value is FrameType {
  return (
    value === FrameType.DATA ||
    value === FrameType.ACK ||
    value === FrameType.FILE_START ||
    value === FrameType.FILE_CHUNK ||
    value === FrameType.FILE_END
  );
}
