"""Local file submission, inspection and verified download."""

import asyncio
import hashlib
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import quote
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, HTTPException, Request
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.responses import StreamingResponse

from netforge.protocol.addressing import mac_to_bytes, mac_to_text, validate_destination_mac

from ..transfers import open_download, safe_name

router = APIRouter(prefix="/api/v1/transfers", tags=["transfers"])


class BodyTooLarge(MultiPartException):
    pass


async def limited_body(request, limit):
    consumed = 0
    async for block in request.stream():
        consumed += len(block)
        if consumed > limit:
            raise BodyTooLarge("upload exceeds configured limit")
        yield block


def stage(upload, path, limit):
    size = 0
    with path.open("xb") as target:
        while block := upload.read(65536):
            size += len(block)
            if size > limit:
                raise HTTPException(413, "file exceeds configured limit")
            target.write(block)
    return size


@router.post("", status_code=202)
async def submit(request: Request):
    engine = request.app.state.agent_engine
    manager = engine.transfers
    session = engine.state.session
    if session is None:
        raise HTTPException(409, "agent disconnected")
    if manager.reserved or engine._pending or engine._send_lock.locked():
        raise HTTPException(409, "agent busy")
    manager.reserved = True
    temp = None
    launched = False
    try:
        limit = engine.config.max_transfer_bytes
        parser = MultiPartParser(
            request.headers,
            limited_body(request, limit + 65536),
            max_files=1,
            max_fields=1,
            max_part_size=1024,
        )
        if request.headers.get("content-type", "").split(";")[0] != "multipart/form-data":
            raise HTTPException(415, "multipart/form-data required")
        form = await parser.parse()
        try:
            file = form.get("file")
            if not isinstance(file, UploadFile):
                raise HTTPException(422, "file required")
            safe_name(file.filename)
            mac = mac_to_text(validate_destination_mac(mac_to_bytes(form.get("destination_mac"))))
            if file.size > limit:
                raise HTTPException(413, "file exceeds configured limit")
            nodes = await engine.refresh_nodes()
            node = next(
                (
                    n
                    for n in nodes
                    if n["virtual_mac"] == mac
                    and n["vlan_id"] == session.vlan_id
                    and n["status"] != "offline"
                ),
                None,
            )
            if not node or mac == engine.identity.virtual_mac:
                raise HTTPException(422, "destination unavailable in local VLAN")
            engine.storage.acquire()
            root = engine.transfer_root / "uploads"
            root.mkdir(mode=0o700, parents=True, exist_ok=True)
            if root.is_symlink() or shutil.disk_usage(root).free < file.size:
                raise HTTPException(507, "staging storage unavailable")
            temp = TemporaryDirectory(dir=root, prefix="upload-")

            path = Path(temp.name) / file.filename
            size = await asyncio.to_thread(stage, file.file, path, limit)
            if engine.state.session is not session or engine._websocket is None:
                raise HTTPException(409, "session changed")
            try:
                rec = manager.create(
                    uuid4(),
                    "outgoing",
                    file.filename,
                    mac,
                    node["node_id"],
                    session.vlan_id,
                    session.session_id,
                    size,
                )
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            manager.launch(rec, path, temp)
            launched = True
            return {
                k: rec.public()[k] for k in ("transfer_id", "status", "filename", "total_bytes")
            }
        finally:
            await form.close()
    except BodyTooLarge as exc:
        raise HTTPException(413, exc.message) from exc
    except MultiPartException as exc:
        raise HTTPException(422, exc.message) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(503, "node registry unavailable") from exc
    except OSError as exc:
        raise HTTPException(507, "staging storage unavailable") from exc
    finally:
        if not launched:
            manager.reserved = False
            if temp:
                temp.cleanup()


@router.get("")
async def history(request: Request):
    return {"transfers": request.app.state.agent_engine.transfers.history()}


def lookup(engine, transfer_id):
    try:
        return engine.transfers.records[UUID(transfer_id)]
    except (ValueError, KeyError) as exc:
        raise HTTPException(404, "unknown transfer") from exc


@router.get("/{transfer_id}")
async def status(transfer_id: str, request: Request):
    return lookup(request.app.state.agent_engine, transfer_id).public()


@router.get("/{transfer_id}/download")
async def download(transfer_id: str, request: Request):
    engine = request.app.state.agent_engine
    rec = lookup(engine, transfer_id)
    if (
        rec.direction != "incoming"
        or rec.status != "COMPLETED"
        or not rec.download_eligible
        or rec.relative_path != f"received/{rec.filename}"
        or rec.sha256_digest is None
    ):
        raise HTTPException(409, "verified incoming file required")

    path = engine.transfer_root / rec.relative_path

    def validate_file():
        if path.is_symlink() or not path.is_file() or path.stat().st_size != rec.total_bytes:
            return False
        with path.open("rb") as source:
            return hashlib.file_digest(source, "sha256").hexdigest() == rec.sha256_digest

    try:
        if not await asyncio.to_thread(validate_file):
            raise ValueError("file integrity changed")
        stream = open_download(
            engine.transfer_root / "received",
            rec.filename,
            engine.transfers.published[rec.transfer_id],
        )
    except (OSError, ValueError) as exc:
        rec.download_eligible = False
        if engine.persistence.available:
            engine.persistence.transfer(rec, critical=True)
        raise HTTPException(404, "file unavailable") from exc

    async def chunks():
        try:
            while block := await asyncio.to_thread(stream.read, 65536):
                yield block
        finally:
            stream.close()

    return StreamingResponse(
        chunks(),
        media_type="application/octet-stream",
        headers={
            "Content-Length": str(os.fstat(stream.fileno()).st_size),
            "Content-Disposition": "attachment; filename*=UTF-8''" + quote(rec.filename, safe=""),
        },
    )
