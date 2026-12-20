from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ServiceNode:
    id: str
    tier: str
    frozen: bool
    owner_id: str
    owner_on_vacation: bool
    owner_dnd_active: bool
    shared_with_frozen: bool
    allowlisted_mitigations: tuple[str, ...]
    latency_p99_ms: float
    error_rate_pct: float


@dataclass(frozen=True)
class DependencyEdge:
    id: str
    from_service: str
    to_service: str
    relation: str
    critical: bool
    label: str


@dataclass(frozen=True)
class CloudTrailEvent:
    id: str
    timestamp: str
    service_id: str
    actor: str
    event_name: str
    summary: str
    risk_tag: str


@dataclass(frozen=True)
class VacationHandoff:
    id: str
    owner_id: str
    service_ids: tuple[str, ...]
    dnd_mode: str
    raw_note: str
    safe_actions: tuple[str, ...]
    do_not_touch: tuple[str, ...]


@dataclass
class TwinSnapshot:
    services: dict[str, ServiceNode] = field(default_factory=dict)
    edges: list[DependencyEdge] = field(default_factory=list)
    cloudtrail: list[CloudTrailEvent] = field(default_factory=list)
    handoffs: list[VacationHandoff] = field(default_factory=list)

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "TwinSnapshot":
        services: dict[str, ServiceNode] = {}
        for s in raw.get("services", []):
            services[s["id"]] = ServiceNode(
                id=s["id"],
                tier=s.get("tier", "tier-2-edge"),
                frozen=bool(s.get("frozen", True)),
                owner_id=s.get("ownerId", "unknown"),
                owner_on_vacation=bool(s.get("ownerOnVacation", False)),
                owner_dnd_active=bool(s.get("ownerDndActive", False)),
                shared_with_frozen=bool(s.get("sharedWithFrozen", False)),
                allowlisted_mitigations=tuple(s.get("allowlistedMitigations", [])),
                latency_p99_ms=float(s.get("latencyP99Ms", 0)),
                error_rate_pct=float(s.get("errorRatePct", 0)),
            )
        edges = [
            DependencyEdge(
                id=e["id"],
                from_service=e["from"],
                to_service=e["to"],
                relation=e.get("relation", "calls_sync"),
                critical=bool(e.get("critical", False)),
                label=e.get("label", ""),
            )
            for e in raw.get("edges", [])
        ]
        cloudtrail = [
            CloudTrailEvent(
                id=c["id"],
                timestamp=c["timestamp"],
                service_id=c["serviceId"],
                actor=c.get("actor", "unknown"),
                event_name=c.get("eventName", ""),
                summary=c.get("summary", ""),
                risk_tag=c.get("riskTag", "normal"),
            )
            for c in raw.get("cloudTrailEvents", [])
        ]
        handoffs = [
            VacationHandoff(
                id=h["id"],
                owner_id=h["ownerId"],
                service_ids=tuple(h.get("serviceIds", [])),
                dnd_mode=h.get("dndMode", "STRICT_DND"),
                raw_note=h.get("rawNote", ""),
                safe_actions=tuple(h.get("safeActions", [])),
                do_not_touch=tuple(h.get("doNotTouch", [])),
            )
            for h in raw.get("handoffs", [])
        ]
        return cls(services=services, edges=edges, cloudtrail=cloudtrail, handoffs=handoffs)

    def incoming(self, service_id: str) -> list[DependencyEdge]:
        return [e for e in self.edges if e.to_service == service_id]

    def outgoing(self, service_id: str) -> list[DependencyEdge]:
        return [e for e in self.edges if e.from_service == service_id]
