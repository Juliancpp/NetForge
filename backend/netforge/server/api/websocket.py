"""WebSocket endpoint that keeps textual control and binary NFP traffic separate."""

from __future__ import annotations

from uuid import UUID, uuid4

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from netforge.protocol import (
    Control,
    ControlValidationError,
    Error,
    Heartbeat,
    Hello,
    HelloAck,
    NFPError,
    Telemetry,
    decode_control,
    encode_control,
)

from ..models import RegisteredNode
from ..registry import DuplicateIdentityError, RegistryError
from ..telemetry import TelemetryError

router = APIRouter()


async def send_error(
    websocket: WebSocket, code: str, message: str, request_id: UUID | None = None
) -> None:
    await websocket.send_text(
        encode_control(
            Error(
                request_id=request_id or uuid4(),
                protocol_version=1,
                code=code,
                message=message,
            )
        )
    )


async def complete_registration(websocket: WebSocket, hello: Hello) -> RegisteredNode:
    state = websocket.app.state.netforge
    remote_ip = websocket.client.host if websocket.client else None
    node = await state.registry.register(hello, remote_ip)
    state.persistence.session_opened(node)
    await state.connections.bind(node.session_id, websocket)
    state.events.emit(
        "NODE_ONLINE",
        "node registered",
        session_id=node.session_id,
        node_id=node.node_id,
    )
    await websocket.send_text(
        encode_control(
            HelloAck(
                request_id=hello.request_id,
                protocol_version=1,
                session_id=node.session_id,
                node_id=node.node_id,
                virtual_mac=hello.virtual_mac,
                vlan_id=node.vlan_id,
                heartbeat_interval_s=state.config.heartbeat_interval_s,
                offline_timeout_s=state.config.offline_timeout_s,
            )
        )
    )
    return node


@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await websocket.accept()
    state = websocket.app.state.netforge
    session_id: UUID | None = None
    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            text = message.get("text")
            raw = message.get("bytes")
            if text is not None:
                if len(text.encode("utf-8")) > state.config.telemetry_max_message_bytes:
                    await send_error(
                        websocket, "CONTROL_TOO_LARGE", "control message exceeds limit"
                    )
                    continue
                try:
                    control = decode_control(text)
                except ControlValidationError as exc:
                    await send_error(websocket, "INVALID_CONTROL", str(exc))
                    continue
                if isinstance(control, Hello):
                    if session_id is not None:
                        await send_error(
                            websocket,
                            "ALREADY_REGISTERED",
                            "HELLO is allowed only once",
                            control.request_id,
                        )
                        continue
                    try:
                        node = await complete_registration(websocket, control)
                    except DuplicateIdentityError as exc:
                        await send_error(
                            websocket, "DUPLICATE_IDENTITY", str(exc), control.request_id
                        )
                        continue
                    session_id = node.session_id
                    continue
                if isinstance(control, Heartbeat):
                    if session_id != control.session_id:
                        await send_error(
                            websocket,
                            "INVALID_SESSION",
                            "heartbeat session does not match socket",
                            control.request_id,
                        )
                        continue
                    try:
                        node = await state.registry.heartbeat(control.session_id, control.node_id)
                    except RegistryError as exc:
                        await send_error(websocket, "INVALID_SESSION", str(exc), control.request_id)
                        continue
                    state.events.emit(
                        "HEARTBEAT",
                        "heartbeat received",
                        session_id=node.session_id,
                        node_id=node.node_id,
                    )
                    continue
                if isinstance(control, Telemetry):
                    if session_id is None:
                        await send_error(
                            websocket,
                            "NOT_REGISTERED",
                            "send HELLO before TELEMETRY",
                            control.request_id,
                        )
                        continue
                    try:
                        node = await state.registry.get(session_id)
                        record = await state.telemetry.accept(session_id, node, control)
                    except (RegistryError, TelemetryError) as exc:
                        state.events.emit(
                            "TELEMETRY_REJECTED",
                            str(exc),
                            session_id=session_id,
                        )
                        await send_error(
                            websocket,
                            "INVALID_TELEMETRY",
                            str(exc),
                            control.request_id,
                        )
                        continue
                    state.events.emit(
                        "TELEMETRY_ACCEPTED",
                        "Agent telemetry report accepted",
                        session_id=record.session_id,
                        node_id=record.node_id,
                        details={"report_sequence": control.report_sequence},
                    )
                    state.persistence.telemetry(record)
                    continue
                if isinstance(control, Control):
                    await send_error(
                        websocket,
                        "UNSUPPORTED_CONTROL",
                        "CONTROL actions are reserved for a later phase",
                        control.request_id,
                    )
                    continue
                await send_error(
                    websocket,
                    "UNEXPECTED_CONTROL",
                    "message is not valid from an agent",
                    control.request_id,
                )
                continue
            if raw is not None:
                if session_id is None:
                    await send_error(
                        websocket, "NOT_REGISTERED", "send HELLO before binary NFP frames"
                    )
                    continue
                try:
                    if raw.startswith(b"NE"):
                        raise NFPError("forwarding envelopes are server-to-Agent only")
                    await state.dispatcher.receive(session_id, raw)
                except (NFPError, RegistryError) as exc:
                    await send_error(websocket, "INVALID_FRAME", str(exc))
                continue
            await send_error(
                websocket, "INVALID_MESSAGE", "WebSocket message contains neither text nor bytes"
            )
    except WebSocketDisconnect:
        pass
    finally:
        if session_id is not None:
            await state.connections.unbind(session_id)
            node = await state.registry.disconnect(session_id)
            if node is not None:
                state.persistence.session_closed(session_id, "WebSocket disconnected")
                for entry in await state.mac_table.remove_by_session(session_id):
                    state.events.emit(
                        "MAC_REMOVED",
                        "session disconnected",
                        session_id=session_id,
                        node_id=entry.node_id,
                        details={"vlan_id": entry.vlan_id},
                    )
                state.events.emit(
                    "NODE_OFFLINE",
                    "WebSocket disconnected",
                    session_id=node.session_id,
                    node_id=node.node_id,
                )
