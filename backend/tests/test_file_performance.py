import asyncio
import hashlib
from uuid import UUID

import httpx
import pytest
from netforge.protocol import (
    MAX_CHUNK_DATA,
    FileChunkPayload,
    FileEndPayload,
    FileStartPayload,
    FrameType,
    NFPFrame,
    encode_frame,
    mac_to_bytes,
)

from test_switching_integration import MAC_A, MAC_B
from test_transfer_api import API, DATA, completed, upload

pytest_plugins = ["test_transfer_api"]

pytestmark = pytest.mark.parametrize(
    "lab",
    [{"ack_timeout_s": 0.5, "max_retransmissions": 2, "receive_idle_timeout_s": 2}],
    indirect=True,
)
LINK = {"source_node_id": "node-a", "destination_node_id": "node-b"}


async def admin(url, method, route, body):
    async with httpx.AsyncClient(base_url=url, headers={"X-NetForge-Admin-Token": "t"}) as client:
        response = await client.request(method, "/api/v1/" + route, json=body)
        response.raise_for_status()


async def delay(url, reverse=False):
    link = LINK if not reverse else dict(source_node_id="node-b", destination_node_id="node-a")
    await admin(
        url,
        "PUT",
        "network-conditions",
        {
            **link,
            "condition_id": "reverse" if reverse else "forward",
            "latency_ms": 50,
            "jitter_ms": 0,
            "packet_loss": 0,
            "bit_error_rate": 0,
        },
    )


def frame_lengths(rec):
    tid = UUID(rec["transfer_id"])
    digest = hashlib.sha256(DATA).digest()
    chunks = [DATA[i : i + MAX_CHUNK_DATA] for i in range(0, len(DATA), MAX_CHUNK_DATA)]
    frames = [
        (
            FrameType.FILE_START,
            FileStartPayload(tid, rec["filename"], len(DATA), MAX_CHUNK_DATA, len(chunks), digest),
        )
    ]
    frames.extend(
        (FrameType.FILE_CHUNK, FileChunkPayload(tid, i, data)) for i, data in enumerate(chunks)
    )
    frames.append((FrameType.FILE_END, FileEndPayload(tid, len(DATA), len(chunks), digest)))
    return [
        len(
            encode_frame(
                NFPFrame(
                    mac_to_bytes(MAC_B), mac_to_bytes(MAC_A), rec["vlan_id"], i, p.encode(), kind
                )
            )
        )
        for i, (kind, p) in enumerate(frames)
    ]


async def transfer(lab, name):
    a, b, *_ = lab
    response = await upload(a, name=name)
    assert response.status_code == 202, response.text
    tid = response.json()["transfer_id"]
    rec = await completed(a, tid)
    assert (await b.get(f"{API}/{tid}/download")).content == DATA
    assert rec["duration_ms"] > 0
    assert rec["goodput_bytes_per_second"] == pytest.approx(len(DATA) * 1000 / rec["duration_ms"])
    assert rec["nfp_bytes_per_second"] == pytest.approx(
        rec["nfp_bytes_sent"] * 1000 / rec["duration_ms"]
    )
    print(
        name,
        {
            k: rec[k]
            for k in (
                "duration_ms",
                "goodput_bytes_per_second",
                "transmission_attempts",
                "retransmissions",
                "nfp_bytes_sent",
                "nfp_bytes_per_second",
            )
        },
    )
    return rec


async def test_file_transfer_metrics_match_confirmed_bytes_and_nfp_overhead(lab):
    a, b, *_ = lab
    rec = await transfer(lab, "example.bin")
    assert rec["confirmed_bytes"] == rec["total_bytes"] == 10240
    assert rec["completed_chunks"] == rec["total_chunks"] == 7
    assert (
        rec["original_frames"]
        == rec["successful_transport_sends"]
        == rec["transmission_attempts"]
        == 9
    )
    assert rec["retransmissions"] == 0
    assert rec["nfp_bytes_sent"] == sum(frame_lengths(rec))
    assert (await a.get(API)).json()["transfers"] == [rec]
    snapshot = (await a.get("/api/v1/snapshot")).json()
    assert snapshot["transfers"] == [rec]
    event = next(e for e in snapshot["events"] if e["category"] == "TRANSFER_COMPLETED")
    assert event["details"] == rec
    incoming = (await b.get(API)).json()["transfers"][0]
    assert incoming["confirmed_bytes"] == len(DATA)
    assert incoming["nfp_bytes_sent"] is incoming["duration_ms"] is None


async def test_file_transfer_latency_reduces_goodput(lab):
    records = []
    for i in range(3):
        if i:
            await delay(lab[-1], reverse=i == 2)
        rec = await transfer(lab, f"run-{i}.bin")
        assert rec["retransmissions"] == 0
        records.append(rec)
    for faster, slower in zip(records, records[1:], strict=False):
        assert slower["duration_ms"] > faster["duration_ms"] + 180
        assert slower["goodput_bytes_per_second"] < faster["goodput_bytes_per_second"]


async def test_file_transfer_retransmissions_are_included_in_metrics(lab):
    await admin(
        lab[-1], "POST", "faults", {**LINK, "fault_type": "drop_frame", "frame_type": "FILE_CHUNK"}
    )
    rec = await transfer(lab, "retry.bin")
    sizes = frame_lengths(rec)
    assert rec["nfp_bytes_sent"] == sum(sizes) + sizes[1]
    assert rec["original_frames"] == 9 and rec["retransmissions"] == 1
    assert rec["successful_transport_sends"] == rec["transmission_attempts"] == 10
    assert rec["confirmed_bytes"] == len(DATA) and rec["completed_chunks"] == 7
    assert rec["duration_ms"] >= 500


async def test_failed_file_transfer_cleans_incomplete_resources(lab):
    a, b, sender, receiver, url = lab
    await delay(url)
    tid = (await upload(a)).json()["transfer_id"]
    async with asyncio.timeout(6):
        while not (await a.get(f"{API}/{tid}")).json()["completed_chunks"]:
            await asyncio.sleep(0.005)
        await admin(url, "POST", "paused-links", LINK)
        while (failed := (await a.get(f"{API}/{tid}")).json())["status"] != "FAILED":
            await asyncio.sleep(0.02)
        while (await b.get(f"{API}/{tid}")).json()["status"] != "FAILED":
            await asyncio.sleep(0.02)
    assert failed["failure_reason"] and failed["retransmissions"] == 2
    assert 0 < failed["confirmed_bytes"] < len(DATA)
    assert failed["goodput_bytes_per_second"] == pytest.approx(
        failed["confirmed_bytes"] * 1000 / failed["duration_ms"]
    )
    assert not sender.transfers.reserved and not list((sender.transfer_root / "uploads").iterdir())
    assert not list((receiver.transfer_root / "received").iterdir())
    await admin(url, "DELETE", "paused-links", LINK)
    await transfer(lab, "example.bin")


async def test_file_transfer_respects_vlan_isolation(lab):
    a, b, sender, receiver, url = lab
    await admin(url, "PUT", "nodes/node-b/vlan", {"vlan_id": 20})
    assert (await upload(a)).status_code == 422
    assert (await b.get(API)).json()["transfers"] == []
    assert not sender.transfers.reserved
    assert not list(receiver.transfer_root.glob("received/*"))
    assert not list(sender.transfer_root.glob("uploads/*"))
    await admin(url, "PUT", "nodes/node-b/vlan", {"vlan_id": 10})
    await transfer(lab, "example.bin")
