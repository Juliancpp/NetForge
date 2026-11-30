"""Generate deterministic Python NFP vectors for the TypeScript interoperability tests."""

from __future__ import annotations

import argparse
import json
import zlib
from pathlib import Path
from uuid import UUID

from netforge.protocol import (
    AckPayload,
    FileChunkPayload,
    FileEndPayload,
    FileStartPayload,
    ForwardingEnvelope,
    FrameType,
    NFPFrame,
    build_ack_frame,
    encode_ack_payload,
    encode_envelope,
    encode_frame,
)

SESSION_ID = UUID("12345678-1234-5678-1234-567812345678")
TRANSFER_ID = UUID("87654321-4321-8765-4321-876543218765")
SOURCE_MAC = bytes.fromhex("024e46000001")
DESTINATION_MAC = bytes.fromhex("024e46000002")
DIGEST = bytes(range(32))


def frame(
    name: str, frame_type: FrameType, sequence: int, payload: bytes
) -> dict[str, object]:
    model = NFPFrame(
        destination_mac=DESTINATION_MAC,
        source_mac=SOURCE_MAC,
        vlan_id=10,
        sequence_number=sequence,
        payload=payload,
        frame_type=frame_type,
    )
    return {
        "name": name,
        "frame_type": frame_type.name,
        "sequence_number": sequence,
        "payload_hex": payload.hex(),
        "wire_hex": encode_frame(model).hex(),
    }


def generate() -> dict[str, object]:
    data_payload = b"HELLO"
    data_model = NFPFrame(
        destination_mac=DESTINATION_MAC,
        source_mac=SOURCE_MAC,
        vlan_id=10,
        sequence_number=42,
        payload=data_payload,
        frame_type=FrameType.DATA,
    )
    ack_model = build_ack_frame(data_model, SESSION_ID)
    start_payload = FileStartPayload(
        TRANSFER_ID,
        "interop.bin",
        4,
        1480,
        1,
        DIGEST,
    ).encode()
    chunk_payload = FileChunkPayload(TRANSFER_ID, 0, b"\x00\xff\x10\x20").encode()
    end_payload = FileEndPayload(TRANSFER_ID, 4, 1, DIGEST).encode()
    frames = [
        frame("data", FrameType.DATA, 42, data_payload),
        {
            "name": "ack",
            "frame_type": "ACK",
            "sequence_number": ack_model.sequence_number,
            "payload_hex": ack_model.payload.hex(),
            "wire_hex": encode_frame(ack_model).hex(),
        },
        frame("file_start", FrameType.FILE_START, 43, start_payload),
        frame("file_chunk", FrameType.FILE_CHUNK, 44, chunk_payload),
        frame("file_end", FrameType.FILE_END, 45, end_payload),
    ]
    data_wire = bytes.fromhex(str(frames[0]["wire_hex"]))
    envelope_wire = encode_envelope(ForwardingEnvelope(SESSION_ID, data_wire))

    wrong_crc = bytearray(data_wire)
    wrong_crc[24] ^= 0x01
    unknown_type = bytearray(data_wire)
    unknown_type[3] = 0xFF
    unknown_type[-4:] = (zlib.crc32(unknown_type[:-4]) & 0xFFFFFFFF).to_bytes(4, "big")

    return {
        "schema_version": 1,
        "source": "python",
        "session_id": str(SESSION_ID),
        "transfer_id": str(TRANSFER_ID),
        "source_mac": "02:4E:46:00:00:01",
        "destination_mac": "02:4E:46:00:00:02",
        "vlan_id": 10,
        "digest_hex": DIGEST.hex(),
        "frames": frames,
        "ack_payload_hex": encode_ack_payload(
            AckPayload(SESSION_ID, 42, FrameType.DATA)
        ).hex(),
        "envelope": {
            "origin_session_id": str(SESSION_ID),
            "frame_wire_hex": data_wire.hex(),
            "wire_hex": envelope_wire.hex(),
        },
        "crc_vectors": [
            {"name": "empty", "input_hex": "", "crc32_hex": "00000000"},
            {
                "name": "standard",
                "input_hex": b"123456789".hex(),
                "crc32_hex": "cbf43926",
            },
            {
                "name": "binary",
                "input_hex": "00ff1020807f",
                "crc32_hex": f"{zlib.crc32(bytes.fromhex('00ff1020807f')) & 0xFFFFFFFF:08x}",
            },
            {
                "name": "official_nfp_protected_bytes",
                "input_hex": data_wire[:-4].hex(),
                "crc32_hex": f"{int.from_bytes(data_wire[-4:], 'big'):08x}",
            },
        ],
        "invalid_frames": [
            {"name": "wrong_crc", "wire_hex": bytes(wrong_crc).hex()},
            {"name": "truncated", "wire_hex": data_wire[:-1].hex()},
            {"name": "unknown_type", "wire_hex": bytes(unknown_type).hex()},
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="JSON output path")
    arguments = parser.parse_args()
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    arguments.output.write_text(
        json.dumps(generate(), indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote Python NFP vectors to {arguments.output}")


if __name__ == "__main__":
    main()
