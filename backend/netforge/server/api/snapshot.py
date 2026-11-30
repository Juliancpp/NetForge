from fastapi import APIRouter, Request

from .telemetry import telemetry_payload

router = APIRouter(tags=["snapshot"])


@router.get("/snapshot")
async def snapshot(request: Request) -> dict[str, object]:
    """Server-native observation snapshot; frontend DTO alignment remains a later phase."""
    state = request.app.state.netforge
    result = {
        "nodes": [node.public() for node in await state.registry.nodes()],
        "mac_table": [entry.public() for entry in await state.mac_table.snapshot()],
        "vlans": state.vlans.public(
            {
                vlan_id: [node.public() for node in await state.registry.nodes_in_vlan(vlan_id)]
                for vlan_id in state.vlans.vlan_ids
            }
        ),
        "metrics": state.dispatcher.metrics.public(),
        "events": [event.public() for event in state.events.recent()],
        "protocol_version": 1,
    }
    result["telemetry"] = await telemetry_payload(state)
    return result
