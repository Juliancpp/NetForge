#!/usr/bin/env python3
"""Run a NetForge Agent without the frontend for local protocol diagnostics."""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path

from netforge.agent import AgentConfig, AgentEngine


async def run(arguments: argparse.Namespace) -> None:
    config = AgentConfig(
        server_url=arguments.server_url,
        local_api_port=arguments.local_port,
        data_dir=Path(arguments.data_dir),
    )
    engine = AgentEngine.from_config(config, arguments.node_id, arguments.virtual_mac)
    try:
        status = await engine.connect()
        print(f"connected: session={status['session_id']} vlan={status['vlan_id']}")
        nodes = await engine.refresh_nodes()
        print(f"known nodes: {[node['node_id'] for node in nodes]}")
        if arguments.destination and arguments.message:
            result = await engine.send_text(arguments.destination, arguments.message)
            frame = result["frame"]
            print(
                f"sent to server: seq={frame['sequence_number']} hex={frame['hexadecimal']}"
            )
        for event in engine.events.recent():
            print(f"{event.category}: {event.message}")
        if arguments.hold_seconds:
            await asyncio.sleep(arguments.hold_seconds)
    finally:
        await engine.close()
        print("disconnected")


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--node-id", required=True)
    result.add_argument(
        "--server-url", required=True, help="for example ws://127.0.0.1:8000/ws"
    )
    result.add_argument("--virtual-mac")
    result.add_argument("--data-dir", required=True)
    result.add_argument("--local-port", type=int, default=8001)
    result.add_argument("--destination", help="destination virtual MAC for a DATA test")
    result.add_argument("--message", help="UTF-8 DATA text; requires --destination")
    result.add_argument("--hold-seconds", type=float, default=0)
    return result


if __name__ == "__main__":
    asyncio.run(run(parser().parse_args()))
