"""Composition root for mutable state owned by one FastAPI application instance."""

from __future__ import annotations

from .classroom import ClassroomAdmission
from .config import ServerConfig
from .connections import ConnectionManager
from .dispatcher import FrameDispatcher
from .events import EventBus
from .faults import FaultEngine
from .mac_table import MacTable
from .network_conditions import NetworkConditions
from .persistence import ServerPersistence
from .registry import NodeRegistry
from .scheduler import DeliveryScheduler
from .switching import SwitchingEngine
from .telemetry import TelemetryRegistry
from .vlan import VlanManager


class ServerState:
    def __init__(self, config: ServerConfig) -> None:
        self.config = config
        self.classroom = ClassroomAdmission(config)
        self.persistence = ServerPersistence(config)
        self.events = EventBus(config.event_history_limit, self.persistence.event)
        self.faults = FaultEngine()
        self.conditions = NetworkConditions()
        self.scheduler = DeliveryScheduler()
        self.registry = NodeRegistry(config.default_vlan_id)
        self.connections = ConnectionManager()
        self.mac_table = MacTable()
        self.vlans = VlanManager(config.vlan_ids)
        self.telemetry = TelemetryRegistry(
            stale_after_s=config.telemetry_stale_after_s,
            history_limit=config.telemetry_history_limit,
        )
        self.switching = SwitchingEngine(self.registry, self.mac_table)
        self.dispatcher = FrameDispatcher(
            self.registry,
            self.connections,
            self.switching,
            self.events,
            self.faults,
            self.conditions,
            self.scheduler,
        )
