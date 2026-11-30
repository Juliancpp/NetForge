"""Heartbeat interval selection kept independent of the WebSocket engine."""


def effective_heartbeat_interval(server_interval_s: float, configured_interval_s: float) -> float:
    """Use the server assignment when valid; configuration is the safe fallback."""
    return server_interval_s if server_interval_s > 0 else configured_interval_s
