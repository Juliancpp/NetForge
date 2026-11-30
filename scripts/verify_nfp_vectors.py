"""Verify vectors encoded by the browser TypeScript implementation with Python."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from netforge.protocol import (
    FileChunkPayload,
    FileEndPayload,
    FileStartPayload,
    FrameType,
    crc32,
    decode_ack_payload,
    decode_envelope,
    decode_frame,
    encode_envelope,
    encode_frame,
)


def verify(path: Path) -> None:
    document = json.loads(path.read_text(encoding="utf-8"))
    if document.get("schema_version") != 1 or document.get("source") != "typescript":
        raise AssertionError(
            "expected a TypeScript interoperability document at schema version 1"
        )

    expected_types = {
        "data": FrameType.DATA,
        "ack": FrameType.ACK,
        "file_start": FrameType.FILE_START,
        "file_chunk": FrameType.FILE_CHUNK,
        "file_end": FrameType.FILE_END,
    }
    seen: set[str] = set()
    for item in document["frames"]:
        name = item["name"]
        raw = bytes.fromhex(item["wire_hex"])
        decoded = decode_frame(raw)
        assert decoded.frame_type is expected_types[name]
        assert decoded.payload.hex() == item["payload_hex"]
        assert encode_frame(decoded) == raw
        if decoded.frame_type is FrameType.ACK:
            decode_ack_payload(decoded.payload)
        elif decoded.frame_type is FrameType.FILE_START:
            FileStartPayload.decode(decoded.payload)
        elif decoded.frame_type is FrameType.FILE_CHUNK:
            FileChunkPayload.decode(decoded.payload)
        elif decoded.frame_type is FrameType.FILE_END:
            FileEndPayload.decode(decoded.payload)
        seen.add(name)
    assert seen == set(expected_types)

    envelope_raw = bytes.fromhex(document["envelope"]["wire_hex"])
    envelope = decode_envelope(envelope_raw)
    assert str(envelope.origin_session_id) == document["envelope"]["origin_session_id"]
    assert envelope.frame_bytes.hex() == document["envelope"]["frame_wire_hex"]
    assert encode_envelope(envelope) == envelope_raw

    for vector in document["crc_vectors"]:
        actual = crc32(bytes.fromhex(vector["input_hex"]))
        assert f"{actual:08x}" == vector["crc32_hex"].lower()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "vectors", type=Path, help="TypeScript-generated JSON vector file"
    )
    arguments = parser.parse_args()
    verify(arguments.vectors)
    print(f"Verified TypeScript NFP vectors with Python: {arguments.vectors}")


if __name__ == "__main__":
    main()
