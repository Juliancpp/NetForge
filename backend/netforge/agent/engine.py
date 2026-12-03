"""Independent asyncio Agent Engine; FastAPI is only an optional local adapter."""

from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
from collections import deque
from contextlib import suppress
from pathlib import Path
from time import monotonic
from uuid import UUID, uuid4

import httpx
from websockets.asyncio.client import ClientConnection
from websockets.exceptions import ConnectionClosed

from netforge.protocol import (
    Control,
    CRCMismatchError,
    EnvelopeError,
    Error,
    FileChunkPayload,
    FileEndPayload,
    FileStartPayload,
    ForwardingEnvelope,
    FrameType,
    Heartbeat,
    Hello,
    HelloAck,
    NFPError,
    NFPFrame,
    NodeList,
    build_ack_frame,
    decode_ack_payload,
    decode_control,
    decode_envelope,
    decode_frame,
    encode_control,
    encode_frame,
    mac_to_bytes,
    validate_ack_frame,
)

from .config import AgentConfig
from .connection import open_connection
from .events import AgentEventBus
from .heartbeat import effective_heartbeat_interval
from .identity import AgentIdentity, load_or_create_identity
from .messaging import build_data_frame, inspect_frame
from .metrics import AgentMetrics
from .models import (
    AgentSession,
    ConnectionState,
    FrameDirection,
    ReceivedMessage,
    TransmissionStatus,
)
from .persistence import AgentPersistence
from .receiver import ReceivedFrameRejectedError
from .reliability import ArqState, PendingFrame, new_pending
from .state import AgentState
from .telemetry import build_telemetry
from .transfer_storage import TransferStorage
from .transfers import Transfers, safe_name


class AgentError(Exception):
    """Base Agent Engine error exposed by local API methods."""


class AgentDisconnectedError(AgentError):
    """An operation requires an active online session."""


class AgentRegistrationError(AgentError):
    """The server rejected HELLO or did not return a valid HELLO_ACK."""


class AgentEngine:
    def __init__(self, config: AgentConfig, identity: AgentIdentity) -> None:
        self.config = config
        self.identity = identity
        self.state = AgentState(config, identity)
        self.events = AgentEventBus(config.event_buffer_size)
        self.metrics = AgentMetrics()
        self._websocket: ClientConnection | None = None
        self._desired_connection = False
        self._admission_ticket: str | None = config.admission_ticket
        self._connection_lock = asyncio.Lock()
        self._send_lock = asyncio.Lock()
        self._transport_send_lock = asyncio.Lock()
        self._receiver_task: asyncio.Task[None] | None = None
        self._heartbeat_task: asyncio.Task[None] | None = None
        self._telemetry_task: asyncio.Task[None] | None = None
        self._reconnect_task: asyncio.Task[None] | None = None
        self._pending: PendingFrame | None = None
        self._pending_task: asyncio.Task[None] | None = None
        self.transmissions: deque[PendingFrame] = deque(maxlen=config.frame_history_size)
        self._seen_frames: set[tuple[UUID, bytes, bytes, int, int, object]] = set()
        self.transfers = Transfers(self)
        self.transfer_root = Path(config.data_dir).absolute()
        if config.data_dir == Path(".netforge-agent"):
            self.transfer_root = Path.home() / ".local/share/netforge" / identity.virtual_mac
        self.storage = TransferStorage(self.transfer_root)
        if any((self.transfer_root / name).exists() for name in ("received", "uploads")):
            self.storage.acquire()
        self._verify_tasks = {}
        self._node_lookup = None
        self._file_receives: dict[UUID, dict[str, object]] = {}
        self.process_instance_id = uuid4()
        self._telemetry_sequence = 0
        persistence_path = None
        if config.persistence_enabled:
            persistence_path = config.persistence_path or self.transfer_root / "history.sqlite3"
        self.persistence = AgentPersistence(self, persistence_path)

    @classmethod
    def from_config(
        cls, config: AgentConfig, node_id: str, virtual_mac: str | None = None
    ) -> AgentEngine:
        return cls(config, load_or_create_identity(config.data_dir, node_id, virtual_mac))

    async def connect(self, server_url: str | None = None) -> dict[str, object]:
        """Establish one socket, register, and start exactly one receiver/heartbeat pair."""
        async with self._connection_lock:
            snapshot = await self.state.snapshot()
            if snapshot["connection_state"] == ConnectionState.ONLINE:
                return snapshot
            self._desired_connection = True
            target = server_url or self.config.server_url
            try:
                await self._connect_once(target)
            except AgentRegistrationError as exc:
                await self.state.set_connection(ConnectionState.ERROR, str(exc))
                self.events.emit("CONNECTION_REJECTED", str(exc))
                raise
            except Exception as exc:
                await self.state.set_connection(ConnectionState.ERROR, str(exc))
                self.events.emit("CONNECTION_LOST", "initial connection failed", error=str(exc))
                self._start_reconnector(target)
                raise AgentError(f"unable to connect: {exc}") from exc
            return await self.state.snapshot()

    async def _connect_once(self, server_url: str) -> None:
        await self.state.set_connection(ConnectionState.CONNECTING)
        self.events.emit("CONNECTION_STARTED", "opening WebSocket", server_url=server_url)
        websocket = await open_connection(server_url, self.config.connection_timeout_s)
        try:
            await self.state.set_connection(ConnectionState.REGISTERING)
            hello = Hello(
                request_id=uuid4(),
                protocol_version=1,
                node_id=self.identity.node_id,
                virtual_mac=self.identity.virtual_mac,
                client_type="native",
                admission_ticket=self._admission_ticket,
            )
            await websocket.send(encode_control(hello))
            self._admission_ticket = None
            response = await asyncio.wait_for(
                websocket.recv(), timeout=self.config.registration_timeout_s
            )
            if not isinstance(response, str):
                raise AgentRegistrationError("server registration response must be text")
            control = decode_control(response)
            if isinstance(control, Error):
                raise AgentRegistrationError(f"{control.code}: {control.message}")
            if not isinstance(control, HelloAck) or control.request_id != hello.request_id:
                raise AgentRegistrationError("server did not return the expected HELLO_ACK")
            if (
                control.node_id != self.identity.node_id
                or control.virtual_mac != self.identity.virtual_mac
            ):
                raise AgentRegistrationError("HELLO_ACK identity does not match local identity")
            session = AgentSession(
                session_id=control.session_id,
                vlan_id=control.vlan_id,
                heartbeat_interval_s=effective_heartbeat_interval(
                    control.heartbeat_interval_s, self.config.heartbeat_interval_s
                ),
            )
            self._websocket = websocket
            await self.state.establish(session, server_url)
            self.events.emit(
                "CONNECTION_ESTABLISHED", "WebSocket registered", session_id=str(session.session_id)
            )
            self.events.emit(
                "REGISTRATION_COMPLETED",
                "server assigned session and VLAN",
                vlan_id=session.vlan_id,
            )
            self._start_background_tasks(websocket, session.heartbeat_interval_s)
        except Exception:
            await websocket.close()
            raise

    def _start_background_tasks(
        self, websocket: ClientConnection, heartbeat_interval_s: float
    ) -> None:
        if self._receiver_task is None or self._receiver_task.done():
            self._receiver_task = asyncio.create_task(
                self._receive_loop(websocket),
                name=f"netforge-agent-receiver-{self.identity.node_id}",
            )
        if self._heartbeat_task is None or self._heartbeat_task.done():
            self._heartbeat_task = asyncio.create_task(
                self._heartbeat_loop(websocket, heartbeat_interval_s),
                name=f"netforge-agent-heartbeat-{self.identity.node_id}",
            )
        self._telemetry_sequence = 0
        if self._telemetry_task is None or self._telemetry_task.done():
            self._telemetry_task = asyncio.create_task(
                self._telemetry_loop(websocket),
                name=f"netforge-agent-telemetry-{self.identity.node_id}",
            )

    async def _send_wire(self, websocket: ClientConnection, payload: str | bytes) -> None:
        async with self._transport_send_lock:
            await websocket.send(payload)

    async def _heartbeat_loop(self, websocket: ClientConnection, interval_s: float) -> None:
        try:
            while self._websocket is websocket and self._desired_connection:
                await asyncio.sleep(interval_s)
                snapshot = await self.state.snapshot()
                session_id = snapshot["session_id"]
                if session_id is None:
                    return
                heartbeat = Heartbeat(
                    request_id=uuid4(),
                    protocol_version=1,
                    session_id=UUID(str(session_id)),
                    node_id=self.identity.node_id,
                    sent_monotonic_ms=int(monotonic() * 1000),
                )
                await self._send_wire(websocket, encode_control(heartbeat))
                self.events.emit("HEARTBEAT_SENT", "heartbeat sent")
        except (ConnectionClosed, OSError) as exc:
            await self._connection_lost(websocket, str(exc))
        except asyncio.CancelledError:
            raise

    async def _telemetry_loop(self, websocket: ClientConnection) -> None:
        try:
            while self._websocket is websocket and self._desired_connection:
                await asyncio.sleep(self.config.telemetry_interval_s)
                if (
                    self._websocket is not websocket
                    or self._pending is not None
                    or self._transport_send_lock.locked()
                ):
                    continue
                snapshot = await self.state.snapshot()
                if snapshot["session_id"] is None:
                    return
                report = build_telemetry(
                    self,
                    UUID(str(snapshot["session_id"])),
                    self._telemetry_sequence,
                )
                self._telemetry_sequence += 1
                await self._send_wire(websocket, encode_control(report))
                self.events.emit(
                    "TELEMETRY_SENT",
                    "telemetry report sent",
                    report_sequence=report.report_sequence,
                )
        except (ConnectionClosed, OSError) as exc:
            await self._connection_lost(websocket, str(exc))
        except asyncio.CancelledError:
            raise

    async def _receive_loop(self, websocket: ClientConnection) -> None:
        try:
            async for message in websocket:
                if isinstance(message, str):
                    await self._receive_control(message)
                else:
                    await self._receive_frame(message)
        except ConnectionClosed as exc:
            await self._connection_lost(websocket, str(exc))
        except asyncio.CancelledError:
            raise
        finally:
            if self._websocket is websocket and self._desired_connection:
                await self._connection_lost(websocket, "WebSocket receive loop ended")

    async def _receive_control(self, raw: str) -> None:
        try:
            message = decode_control(raw)
        except NFPError as exc:
            self.events.emit("FRAME_REJECTED", "invalid control message", error=str(exc))
            return
        if isinstance(message, NodeList):
            nodes = [node.model_dump(mode="json") for node in message.nodes]
            await self.state.set_known_nodes(nodes)
            self.events.emit("NODE_LIST_UPDATED", "node list received", count=len(nodes))
        elif isinstance(message, Control):
            snapshot = await self.state.snapshot()
            vlan_id = message.parameters.get("vlan_id")
            if (
                message.action != "VLAN_ASSIGN"
                or message.target != self.identity.node_id
                or str(message.session_id) != snapshot["session_id"]
                or not isinstance(vlan_id, int)
                or not 1 <= vlan_id <= 4094
            ):
                self.events.emit("FRAME_REJECTED", "invalid server VLAN instruction")
                return
            if snapshot["vlan_id"] != vlan_id:
                for tid in list(self._file_receives):
                    self._abort_receive(tid, "VLAN changed")
                self._fail_pending("VLAN changed during transmission")
            await self.state.update_vlan(vlan_id)
            self.events.emit("VLAN_CHANGED", "server assigned a new VLAN", vlan_id=vlan_id)
        elif isinstance(message, Error):
            self.events.emit("CONNECTION_LOST", "server reported error", code=message.code)
        else:
            self.events.emit(
                "FRAME_REJECTED", "unexpected server control message", type=message.type
            )

    async def _receive_frame(self, raw: bytes) -> None:
        try:
            envelope: ForwardingEnvelope | None = None
            if raw.startswith(b"NE"):
                envelope = decode_envelope(raw)
                frame = decode_frame(envelope.frame_bytes)
                inspected_raw = envelope.frame_bytes
            else:
                frame = decode_frame(raw)
                inspected_raw = raw
            snapshot = await self.state.snapshot()
            if (
                frame.destination_mac != mac_to_bytes(self.identity.virtual_mac)
                or frame.vlan_id != snapshot["vlan_id"]
            ):
                raise ReceivedFrameRejectedError(
                    "frame destination MAC or VLAN does not match this Agent"
                )
            if frame.frame_type.name == "ACK":
                acknowledged = decode_ack_payload(frame.payload)
                await self.state.add_frame(
                    inspect_frame(
                        inspected_raw,
                        frame,
                        FrameDirection.RECEIVED,
                        TransmissionStatus.RECEIVED,
                        origin_session_id=(envelope.origin_session_id if envelope else None),
                        acknowledged_frame_type=acknowledged.acknowledged_frame_type,
                    )
                )
                await self._accept_ack(frame)
                return
            key = (
                envelope.origin_session_id if envelope else UUID(int=0),
                frame.source_mac,
                frame.destination_mac,
                frame.vlan_id,
                frame.sequence_number,
                frame.frame_type,
            )
            duplicate = key in self._seen_frames
            if duplicate:
                self.metrics.inc("duplicate_frames")
                self.events.emit("DUPLICATE_DETECTED", "duplicate DATA suppressed")
                await self._send_ack(frame, envelope.origin_session_id)
                return
            if envelope is not None and frame.frame_type in {
                FrameType.FILE_START,
                FrameType.FILE_CHUNK,
                FrameType.FILE_END,
            }:
                if frame.frame_type is FrameType.FILE_END:
                    tid = FileEndPayload.decode(frame.payload).transfer_id
                    if tid not in self._file_receives:
                        raise ValueError("unknown file transfer")
                    if tid not in self._verify_tasks:
                        self._verify_tasks[tid] = asyncio.create_task(
                            self._finish_receive(tid, frame, envelope.origin_session_id, key)
                        )
                    return
                await self._receive_file_frame(frame, envelope.origin_session_id)
                self._seen_frames.add(key)
                await self._send_ack(frame, envelope.origin_session_id)
                return
            self._seen_frames.add(key)
            record = inspect_frame(
                inspected_raw,
                frame,
                FrameDirection.RECEIVED,
                TransmissionStatus.RECEIVED,
                origin_session_id=envelope.origin_session_id if envelope else None,
            )
            await self.state.add_frame(record)
            self.metrics.inc("nfp_bytes_received", len(inspected_raw))
            self.metrics.inc("payload_bytes_received", len(frame.payload))
            payload_text = None
            if frame.frame_type.name == "DATA":
                try:
                    payload_text = frame.payload.decode("utf-8")
                except UnicodeDecodeError:
                    payload_text = None
            await self.state.add_received_message(
                ReceivedMessage(
                    source_mac=record.source_mac,
                    destination_mac=record.destination_mac,
                    source_session_id=envelope.origin_session_id if envelope else None,
                    sequence_number=frame.sequence_number,
                    vlan_id=frame.vlan_id,
                    monotonic_time=record.monotonic_time,
                    payload=frame.payload,
                    payload_text=payload_text,
                    frame_type=frame.frame_type,
                )
            )
            self.metrics.inc("received_application_messages")
            self.events.emit(
                "FRAME_RECEIVED",
                "binary frame delivered to Agent application",
                sequence_number=frame.sequence_number,
                origin_session_id=str(envelope.origin_session_id) if envelope else None,
            )
            if envelope is not None:
                await self._send_ack(frame, envelope.origin_session_id)
        except CRCMismatchError as exc:
            await self.state.add_crc_error()
            self.metrics.inc("crc_errors")
            self.events.emit("CRC_ERROR", "received frame failed CRC", error=str(exc))
        except (NFPError, EnvelopeError, ReceivedFrameRejectedError, ValueError, OSError) as exc:
            if isinstance(exc, ReceivedFrameRejectedError):
                self.metrics.inc("filtered_frames")
            self.events.emit("FRAME_REJECTED", "received frame rejected", error=str(exc))

    async def _finish_receive(self, tid, frame, origin, key):
        try:
            await self._receive_file_frame(frame, origin)
            self._seen_frames.add(key)
            await self._send_ack(frame, origin)
        except (ValueError, OSError, ConnectionClosed) as exc:
            self.events.emit("FRAME_REJECTED", "file end rejected", error=str(exc))
        finally:
            self._verify_tasks.pop(tid, None)

    async def _resolve_sources(self):
        try:
            nodes = await self.refresh_nodes()
        except (httpx.HTTPError, AgentError):
            return
        by_session = {n["session_id"]: n["node_id"] for n in nodes}
        for rec in self.transfers.records.values():
            if rec.direction == "incoming" and rec.source_node is None:
                rec.source_node = by_session.get(str(rec.session_id))

    def _abort_receive(self, tid, reason):
        partial = self._file_receives.pop(tid, None)
        if partial:
            self.storage.received_bytes -= max(1, partial["start"].total_size)
            partial["timeout"].cancel()
            partial["handle"].close()
            partial["path"].unlink(missing_ok=True)
            self.transfers.update(self.transfers.records[tid], "FAILED", reason)

    async def _receive_file_frame(self, frame: NFPFrame, origin: UUID) -> None:
        root = self.transfer_root / "received"
        peer = frame.source_mac.hex(":").upper()
        if frame.frame_type is FrameType.FILE_START:
            start = FileStartPayload.decode(frame.payload)
            safe_name(start.filename)
            if (
                start.total_size > self.config.max_transfer_bytes
                or start.total_chunks
                != (start.total_size + start.chunk_size - 1) // start.chunk_size
            ):
                raise ValueError("invalid transfer size")
            self.storage.acquire()
            if (
                len(self._file_receives) >= self.config.max_incoming_transfers
                or self.storage.received_bytes + max(1, start.total_size)
                > self.config.max_received_bytes
            ):
                raise ValueError("receiver storage or concurrency limit reached")
            root.mkdir(parents=True, exist_ok=True, mode=0o700)
            if root.is_symlink() or shutil.disk_usage(root).free < start.total_size:
                raise ValueError("receive storage unavailable")
            nodes = self.state.known_nodes
            source = next((n["node_id"] for n in nodes if n["session_id"] == str(origin)), None)
            rec = self.transfers.create(
                start.transfer_id,
                "incoming",
                start.filename,
                peer,
                source,
                frame.vlan_id,
                origin,
                start.total_size,
                start.total_chunks,
            )
            rec.sha256_digest = start.sha256_digest.hex()
            if source is None and (self._node_lookup is None or self._node_lookup.done()):
                self._node_lookup = asyncio.create_task(self._resolve_sources())
            temp = root / f".{start.transfer_id}.part"
            try:
                if (root / start.filename).exists():
                    raise ValueError("destination file already exists")
                handle = temp.open("x+b")
            except (OSError, ValueError) as exc:
                self.transfers.update(rec, "FAILED", getattr(exc, "strerror", None) or str(exc))
                raise
            self.storage.received_bytes += max(1, start.total_size)
            self._file_receives[start.transfer_id] = {
                "start": start,
                "path": temp,
                "handle": handle,
                "received": set(),
                "timeout": self._receive_timeout(start.transfer_id),
            }
            self.transfers.update(rec, "STARTING")
            return
        payload = (
            FileChunkPayload.decode(frame.payload)
            if frame.frame_type is FrameType.FILE_CHUNK
            else FileEndPayload.decode(frame.payload)
        )
        tid = payload.transfer_id
        transfer = self._file_receives.get(tid)
        if transfer is None:
            raise ValueError("unknown file transfer")
        rec = self.transfers.records[tid]
        if (rec.session_id, rec.source_mac, rec.vlan_id) != (origin, peer, frame.vlan_id):
            raise ValueError("transfer origin mismatch")
        start = transfer["start"]
        handle = transfer["handle"]
        transfer["timeout"].cancel()
        transfer["timeout"] = self._receive_timeout(tid)
        try:
            if isinstance(payload, FileChunkPayload):
                index = payload.chunk_index
                size = min(start.chunk_size, start.total_size - index * start.chunk_size)
                if index >= start.total_chunks or len(payload.data) != size:
                    raise ValueError("invalid chunk size or index")
                if index not in transfer["received"]:
                    handle.seek(index * start.chunk_size)
                    handle.write(payload.data)
                    transfer["received"].add(index)
                    self.transfers.progress(rec, size)
                return
            if (rec.completed_chunks, payload.total_chunks, payload.total_size) != (
                start.total_chunks,
                start.total_chunks,
                start.total_size,
            ):
                raise ValueError("file transfer is incomplete")
            self.transfers.update(rec, "VERIFYING")
            handle.close()

            def checksum():
                with transfer["path"].open("rb") as stream:
                    return hashlib.file_digest(stream, "sha256").digest()

            digest = await asyncio.to_thread(checksum)
            if self._file_receives.get(tid) is not transfer:
                raise ValueError("transfer aborted during verification")
            if digest != payload.sha256_digest or digest != start.sha256_digest:
                raise ValueError("file checksum mismatch")
            os.link(transfer["path"], root / start.filename)
            transfer["path"].unlink()
            transfer["timeout"].cancel()
            del self._file_receives[tid]
            self.transfers.published[tid] = (root / start.filename).stat()
            rec.relative_path = f"received/{start.filename}"
            rec.sha256_digest = digest.hex()
            rec.download_eligible = True
            self.transfers.update(rec, "COMPLETED")
        except (OSError, ValueError) as exc:
            self._abort_receive(tid, getattr(exc, "strerror", None) or str(exc))
            raise

    def _receive_timeout(self, tid):
        timeout = self.config.receive_idle_timeout_s or max(
            30, self.config.ack_timeout_s * (self.config.max_retransmissions + 2)
        )
        return asyncio.get_running_loop().call_later(
            timeout, self._abort_receive, tid, "incoming transfer timed out"
        )

    async def _send_ack(self, frame, origin_session_id: UUID) -> None:
        if self._websocket is None:
            return
        ack = build_ack_frame(frame, origin_session_id)
        raw = encode_frame(ack)
        await self._send_wire(self._websocket, raw)
        await self.state.add_frame(
            inspect_frame(
                raw,
                ack,
                FrameDirection.SENT,
                TransmissionStatus.SENT_TO_SERVER,
                origin_session_id=origin_session_id,
                acknowledged_frame_type=frame.frame_type,
            )
        )
        self.metrics.inc("acks_sent")
        self.events.emit("ACK_SENT", "ACK sent", sequence_number=frame.sequence_number)

    async def _accept_ack(self, ack_frame) -> None:
        pending = self._pending
        if pending is None:
            self.metrics.inc("rejected_acks")
            self.events.emit("ACK_REJECTED", "no pending transmission")
            return
        try:
            validate_ack_frame(ack_frame, pending.frame, pending.origin_session_id)
        except NFPError as exc:
            self.metrics.inc("rejected_acks")
            self.events.emit("ACK_REJECTED", str(exc))
            return
        pending.state = ArqState.DELIVERED
        pending.delivered_monotonic = monotonic()
        if pending.transfer is not None:
            if pending.frame.frame_type is FrameType.FILE_END:
                pending.transfer.finished = pending.delivered_monotonic
            elif pending.frame.frame_type is FrameType.FILE_CHUNK:
                chunk = FileChunkPayload.decode(pending.frame.payload)
                self.transfers.progress(pending.transfer, len(chunk.data))
        pending.completion_reason = "validated ACK"
        self.metrics.inc("acks_received")
        self.metrics.inc("valid_acks")
        self.metrics.inc("delivered_transmissions")
        duration = (pending.delivered_monotonic - pending.first_sent_monotonic) * 1000
        self.metrics.delivery_samples.append(duration)
        if pending.retry_count == 0:
            self.metrics.rtt_samples.append(duration)
        self.events.emit(
            "ACK_RECEIVED", "ACK validated", sequence_number=pending.frame.sequence_number
        )
        self.events.emit("MESSAGE_DELIVERED", "Stop-and-Wait completed")
        if pending.transfer is None and self.persistence.available:
            self.persistence.transmission(pending)
        self._pending = None

    async def send_text(self, destination_mac: str, content: str) -> dict[str, object]:
        """Serialize local submissions so Stop-and-Wait has one admission point."""
        async with self._send_lock:
            if self.transfers.reserved:
                raise AgentError("outgoing transfer active")
            return await self._send_text_unlocked(destination_mac, content)

    async def send_frame(
        self, destination_mac: str, frame_type, payload: bytes, *, record=None
    ) -> dict[str, object]:
        """Reliably send any NFP frame type through the existing Stop-and-Wait ARQ."""
        async with self._send_lock:
            snapshot = await self.state.snapshot()
            if (
                snapshot["connection_state"] is not ConnectionState.ONLINE
                or self._websocket is None
            ):
                raise AgentDisconnectedError("agent is not connected")
            if self._pending is not None:
                raise AgentError("Stop-and-Wait already has one pending transmission")
            if record and (
                snapshot["vlan_id"] != record.vlan_id
                or snapshot["session_id"] != str(record.session_id)
            ):
                raise AgentError("transfer session or VLAN changed")
            sequence = await self.state.allocate_sequence()
            frame = NFPFrame(
                destination_mac=mac_to_bytes(destination_mac),
                source_mac=mac_to_bytes(self.identity.virtual_mac),
                vlan_id=int(snapshot["vlan_id"]),
                sequence_number=sequence,
                payload=payload,
                frame_type=frame_type,
            )
            raw = encode_frame(frame)
            pending = new_pending(UUID(str(snapshot["session_id"])), frame, raw)
            self._pending = pending
            self.metrics.inc("original_transmissions")
            self.metrics.inc("total_attempts")
            self.metrics.inc("payload_bytes_transmitted", len(payload))
            self.metrics.inc("nfp_bytes_transmitted", len(raw))
            pending.transfer = record
            try:
                await self._write_pending(pending)
            except (OSError, ConnectionClosed):
                self._fail_pending("transport write failed")
                raise
            self.metrics.inc("successful_transport_sends")
            self.events.emit(
                "FRAME_SENT", "frame sent to server; waiting for ACK", sequence_number=sequence
            )
            self._pending_task = asyncio.create_task(self._wait_for_ack(pending))
            return pending.public()

    async def _send_text_unlocked(self, destination_mac: str, content: str) -> dict[str, object]:
        snapshot = await self.state.snapshot()
        if snapshot["connection_state"] is not ConnectionState.ONLINE or self._websocket is None:
            raise AgentDisconnectedError("agent is not connected")
        if not isinstance(content, str) or not content:
            raise ValueError("message content must be non-empty text")
        sequence = await self.state.allocate_sequence()
        frame, raw = build_data_frame(
            source_mac=self.identity.virtual_mac,
            destination_mac=destination_mac,
            vlan_id=int(snapshot["vlan_id"]),
            sequence_number=sequence,
            text=content,
            maximum_payload=self.config.maximum_message_payload,
        )
        if self._pending is not None:
            raise AgentError("Stop-and-Wait already has one pending transmission")
        session_id = UUID(str(snapshot["session_id"]))
        pending = new_pending(session_id, frame, raw)
        self._pending = pending
        self.transmissions.append(pending)
        self.metrics.inc("original_transmissions")
        self.metrics.inc("total_attempts")
        self.metrics.inc("payload_bytes_transmitted", len(frame.payload))
        self.metrics.inc("nfp_bytes_transmitted", len(raw))
        created = inspect_frame(raw, frame, FrameDirection.SENT, TransmissionStatus.CREATED)
        self.events.emit("FRAME_CREATED", "DATA frame built", sequence_number=sequence)
        try:
            await self._send_wire(self._websocket, raw)
        except (ConnectionClosed, OSError) as exc:
            failed = inspect_frame(raw, frame, FrameDirection.SENT, TransmissionStatus.FAILED)
            await self.state.add_frame(failed)
            self.events.emit("CONNECTION_LOST", "frame send failed", error=str(exc))
            await self._connection_lost(self._websocket, str(exc))
            raise AgentDisconnectedError("frame was not sent to server") from exc
        sent = inspect_frame(raw, frame, FrameDirection.SENT, TransmissionStatus.SENT_TO_SERVER)
        self.metrics.inc("successful_transport_sends")
        await self.state.add_frame(sent)
        self.events.emit(
            "FRAME_SENT",
            "frame sent to server; destination delivery is not confirmed",
            sequence_number=sequence,
        )
        self.events.emit("WAITING_ACK", "waiting for ACK", sequence_number=sequence)
        self._pending_task = asyncio.create_task(self._wait_for_ack(pending))
        return {
            "frame": sent.public(),
            "created": created.public(),
            "transmission": pending.public(),
        }

    async def _write_pending(self, pending):
        record = pending.transfer
        if record is not None:
            if pending.retry_count:
                record.retransmissions += 1
            else:
                record.original_frames += 1
                if record.first_attempt is None:
                    record.first_attempt = monotonic()
        await self._send_wire(self._websocket, pending.raw)
        if record is not None:
            record.successful_transport_sends += 1
            record.nfp_bytes_sent += len(pending.raw)

    async def _wait_for_ack(self, pending: PendingFrame) -> None:
        while self._pending is pending:
            await asyncio.sleep(self.config.ack_timeout_s)
            if self._pending is not pending:
                return
            if pending.retry_count >= self.config.max_retransmissions:
                pending.state = ArqState.FAILED
                pending.completion_reason = "ACK retry limit reached"
                self._pending = None
                self.metrics.inc("failed_transmissions")
                self.events.emit("TRANSMISSION_FAILED", pending.completion_reason)
                if pending.transfer is None and self.persistence.available:
                    self.persistence.transmission(pending)
                return
            pending.state = ArqState.RETRANSMITTING
            pending.retry_count += 1
            pending.attempt_count += 1
            pending.last_attempt_monotonic = monotonic()
            self.metrics.inc("timeouts")
            self.metrics.inc("retransmissions")
            self.metrics.inc("total_attempts")
            self.events.emit(
                "TIMEOUT", "ACK timeout", sequence_number=pending.frame.sequence_number
            )
            self.events.emit("RETRANSMISSION", "retransmitting original bytes")
            try:
                if self._websocket is None:
                    pending.state = ArqState.FAILED
                    pending.completion_reason = "session lost"
                    self._pending = None
                    self.metrics.inc("failed_transmissions")
                    if pending.transfer is None and self.persistence.available:
                        self.persistence.transmission(pending)
                    return
                await self._write_pending(pending)
                self.metrics.inc("successful_transport_sends")
                pending.state = ArqState.WAITING_ACK
            except (ConnectionClosed, OSError):
                pending.state = ArqState.FAILED
                pending.completion_reason = "session lost"
                self._pending = None
                self.metrics.inc("failed_transmissions")
                if pending.transfer is None and self.persistence.available:
                    self.persistence.transmission(pending)
                return

    async def refresh_nodes(self) -> list[dict[str, object]]:
        """Use F04's explicit REST fallback because server does not emit NODE_LIST."""
        snapshot = await self.state.snapshot()
        server_url = str(snapshot["server_url"])
        if not server_url.startswith(("ws://", "wss://")):
            raise AgentError("server URL is invalid")
        http_url = server_url.replace("ws://", "http://", 1).replace("wss://", "https://", 1)
        if http_url.endswith("/ws"):
            http_url = http_url[:-3]
        async with httpx.AsyncClient(
            base_url=http_url, timeout=self.config.connection_timeout_s
        ) as client:
            response = await client.get("/nodes")
            response.raise_for_status()
            nodes = response.json()["nodes"]
        await self.state.set_known_nodes(nodes)
        self.events.emit(
            "NODE_LIST_UPDATED", "nodes refreshed through REST fallback", count=len(nodes)
        )
        return nodes

    async def disconnect(self) -> None:
        self._desired_connection = False
        if self.transfers.task:
            self.transfers.task.cancel()
        self._fail_pending("session closed")
        await self._stop_tasks()
        await self._stop_transfers()
        websocket, self._websocket = self._websocket, None
        if websocket is not None:
            with suppress(ConnectionClosed, OSError):
                await websocket.close()
        await self.state.clear_session()
        self.events.emit("DISCONNECTED", "agent disconnected by user")

    async def _stop_transfers(self):
        task = self.transfers.task
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
        auxiliary = list(self._verify_tasks.values())
        if self._node_lookup:
            auxiliary.append(self._node_lookup)
        for worker in auxiliary:
            worker.cancel()
        await asyncio.gather(*auxiliary, return_exceptions=True)
        self._verify_tasks.clear()
        for tid in list(self._file_receives):
            self._abort_receive(tid, "session closed")

    async def close(self) -> None:
        await self.disconnect()
        self.storage.close()

    async def _stop_tasks(self) -> None:
        current = asyncio.current_task()
        tasks = [
            self._receiver_task,
            self._heartbeat_task,
            self._telemetry_task,
            self._reconnect_task,
            self._pending_task,
        ]
        for task in tasks:
            if task is not None and task is not current and not task.done():
                task.cancel()
        for task in tasks:
            if task is not None and task is not current:
                with suppress(asyncio.CancelledError):
                    await task
        if self._receiver_task is not current:
            self._receiver_task = None
        if self._heartbeat_task is not current:
            self._heartbeat_task = None
        if self._telemetry_task is not current:
            self._telemetry_task = None
        if self._reconnect_task is not current:
            self._reconnect_task = None
        if self._pending_task is not current:
            self._pending_task = None

    async def _connection_lost(self, websocket: ClientConnection | None, reason: str) -> None:
        if websocket is not None and self._websocket is not websocket:
            return
        self._websocket = None
        current = asyncio.current_task()
        for attribute in ("_receiver_task", "_heartbeat_task", "_telemetry_task"):
            task = getattr(self, attribute)
            if task is not None and task is not current and not task.done():
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
                setattr(self, attribute, None)
        self._fail_pending("session lost")
        await self._stop_transfers()
        state = (
            ConnectionState.RECONNECTING
            if self._desired_connection
            else ConnectionState.DISCONNECTED
        )
        await self.state.clear_session(state)
        self.events.emit("CONNECTION_LOST", "connection lost", reason=reason)
        if self._desired_connection:
            self._start_reconnector(str((await self.state.snapshot())["server_url"]))

    def _fail_pending(self, reason: str) -> None:
        if self._pending is not None:
            pending = self._pending
            pending.state = ArqState.FAILED
            pending.completion_reason = reason
            self.metrics.inc("failed_transmissions")
            self.events.emit("TRANSMISSION_FAILED", reason)
            if pending.transfer is None and self.persistence.available:
                self.persistence.transmission(pending)
            self._pending = None

    def _start_reconnector(self, server_url: str) -> None:
        if self._reconnect_task is None or self._reconnect_task.done():
            self._reconnect_task = asyncio.create_task(
                self._reconnect_loop(server_url),
                name=f"netforge-agent-reconnect-{self.identity.node_id}",
            )

    async def _reconnect_loop(self, server_url: str) -> None:
        delay = self.config.reconnect_initial_delay_s
        while self._desired_connection and self._websocket is None:
            await self.state.set_connection(ConnectionState.RECONNECTING)
            self.events.emit("RECONNECTING", "reconnect scheduled", delay_s=delay)
            await asyncio.sleep(delay)
            try:
                await self._connect_once(server_url)
                return
            except AgentRegistrationError as exc:
                await self.state.set_connection(ConnectionState.ERROR, str(exc))
                self.events.emit("CONNECTION_REJECTED", str(exc))
                return
            except Exception as exc:
                self.events.emit("CONNECTION_LOST", "reconnect attempt failed", error=str(exc))
                delay = min(delay * 2, self.config.reconnect_max_delay_s)
