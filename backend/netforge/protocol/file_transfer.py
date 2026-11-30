"""Strict payload codecs for the F08 file-transfer frame types."""

from __future__ import annotations

import struct
from dataclasses import dataclass
from hashlib import sha256
from uuid import UUID

from .constants import MAX_PAYLOAD_SIZE

MAX_CHUNK_DATA = 1480
_START_FIXED = 16 + 2 + 8 + 2 + 4 + 32
_END_SIZE = 16 + 8 + 4 + 32


class FilePayloadError(ValueError):
    """Malformed or inconsistent file-transfer payload."""


@dataclass(frozen=True, slots=True)
class FileStartPayload:
    transfer_id: UUID
    filename: str
    total_size: int
    chunk_size: int
    total_chunks: int
    sha256_digest: bytes

    def encode(self) -> bytes:
        name = self.filename.encode("utf-8")
        if not name or len(name) > 255 or "/" in self.filename or "\\" in self.filename:
            raise FilePayloadError("filename must be a single safe path component")
        if self.total_size < 0 or not 1 <= self.chunk_size <= MAX_CHUNK_DATA:
            raise FilePayloadError("invalid file or chunk size")
        if self.total_chunks < 0 or len(self.sha256_digest) != 32:
            raise FilePayloadError("invalid file metadata")
        raw = b"".join(
            (
                self.transfer_id.bytes,
                struct.pack("!H", len(name)),
                name,
                struct.pack("!QHI", self.total_size, self.chunk_size, self.total_chunks),
                self.sha256_digest,
            )
        )
        if len(raw) > MAX_PAYLOAD_SIZE:
            raise FilePayloadError("FILE_START payload exceeds NFP limit")
        return raw

    @classmethod
    def decode(cls, raw: bytes) -> FileStartPayload:
        if len(raw) < _START_FIXED:
            raise FilePayloadError("truncated FILE_START payload")
        transfer_id = UUID(bytes=raw[:16])
        name_len = struct.unpack("!H", raw[16:18])[0]
        end_name = 18 + name_len
        if end_name + 8 + 2 + 4 + 32 != len(raw):
            raise FilePayloadError("invalid FILE_START length")
        try:
            filename = raw[18:end_name].decode("utf-8")
        except UnicodeDecodeError as exc:
            raise FilePayloadError("filename is not UTF-8") from exc
        total_size, chunk_size, total_chunks = struct.unpack("!QHI", raw[end_name : end_name + 14])
        result = cls(transfer_id, filename, total_size, chunk_size, total_chunks, raw[-32:])
        result.encode()
        return result


@dataclass(frozen=True, slots=True)
class FileChunkPayload:
    transfer_id: UUID
    chunk_index: int
    data: bytes

    def encode(self) -> bytes:
        if self.chunk_index < 0 or len(self.data) > MAX_CHUNK_DATA:
            raise FilePayloadError("invalid chunk")
        raw = self.transfer_id.bytes + struct.pack("!I", self.chunk_index) + self.data
        if len(raw) > MAX_PAYLOAD_SIZE:
            raise FilePayloadError("FILE_CHUNK payload exceeds NFP limit")
        return raw

    @classmethod
    def decode(cls, raw: bytes) -> FileChunkPayload:
        if len(raw) < 20:
            raise FilePayloadError("truncated FILE_CHUNK payload")
        return cls(UUID(bytes=raw[:16]), struct.unpack("!I", raw[16:20])[0], raw[20:])._validated()

    def _validated(self) -> FileChunkPayload:
        self.encode()
        return self


@dataclass(frozen=True, slots=True)
class FileEndPayload:
    transfer_id: UUID
    total_size: int
    total_chunks: int
    sha256_digest: bytes

    def encode(self) -> bytes:
        if self.total_size < 0 or self.total_chunks < 0 or len(self.sha256_digest) != 32:
            raise FilePayloadError("invalid FILE_END metadata")
        return (
            self.transfer_id.bytes
            + struct.pack("!QI", self.total_size, self.total_chunks)
            + self.sha256_digest
        )

    @classmethod
    def decode(cls, raw: bytes) -> FileEndPayload:
        if len(raw) != _END_SIZE:
            raise FilePayloadError("invalid FILE_END length")
        return cls(UUID(bytes=raw[:16]), *struct.unpack("!QI", raw[16:28]), raw[28:])


def sha256_file(data: bytes) -> bytes:
    return sha256(data).digest()
