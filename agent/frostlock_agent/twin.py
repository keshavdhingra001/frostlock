from __future__ import annotations

from collections import deque
from typing import Any

from .graph import TwinSnapshot

DESTRUCTIVE_ACTIONS = {"FlushCache", "DeployRelease", "SchemaMigration", "EscalatePrivilege"}


def analyze_blast_radius(
    snapshot: TwinSnapshot,
    target_service_id: str,
    proposed_action: str,
) -> dict[str, Any]:
    """Deterministically prove blast radius over live dependency, CloudTrail, and handoff graphs.

    Invariant: read-only analysis only. Never mints credentials, mutates services, or overrides Cedar.
    """
    if target_service_id not in snapshot.services:
        return {
            "serviceId": target_service_id,
            "action": proposed_action,
            "verdict": "UNKNOWN_SERVICE_FAIL_CLOSED",
            "safeForFrozenSlas": False,
            "impactedServices": [],
            "citedEdges": [],
            "cloudTrailCorrelations": [],
            "handoffWarnings": [],
            "rationale": f"Service '{target_service_id}' is absent from the twin graph; fail-closed.",
        }

    target = snapshot.services[target_service_id]
    impacted: set[str] = set()
    cited_edges: list[dict[str, Any]] = []

    # BFS backwards across incoming edges to find callers affected if target degrades/flushes
    queue: deque[str] = deque([target_service_id])
    visited: set[str] = {target_service_id}
    while queue:
        current = queue.popleft()
        for edge in snapshot.incoming(current):
            cited_edges.append(
                {
                    "id": edge.id,
                    "from": edge.from_service,
                    "to": edge.to_service,
                    "relation": edge.relation,
                    "critical": edge.critical,
                    "label": edge.label,
                }
            )
            if edge.critical and edge.from_service not in visited:
                impacted.add(edge.from_service)
                visited.add(edge.from_service)
                queue.append(edge.from_service)

    # Also capture critical outgoing shared-state edges for context
    for edge in snapshot.outgoing(target_service_id):
        if edge.relation in {"shares_cache", "reads_store"}:
            cited_edges.append(
                {
                    "id": edge.id,
                    "from": edge.from_service,
                    "to": edge.to_service,
                    "relation": edge.relation,
                    "critical": edge.critical,
                    "label": edge.label,
                }
            )

    # Deduplicate cited edges preserving order
    dedup_edges: list[dict[str, Any]] = []
    seen_edge_ids: set[str] = set()
    for e in cited_edges:
        if e["id"] not in seen_edge_ids:
            seen_edge_ids.add(e["id"])
            dedup_edges.append(e)

    # Find CloudTrail anomalies tied to target or immediate shared dependency
    related_ids = {target_service_id} | {e["to"] for e in dedup_edges} | {e["from"] for e in dedup_edges}
    ct_hits = [
        {
            "id": ev.id,
            "timestamp": ev.timestamp,
            "serviceId": ev.service_id,
            "actor": ev.actor,
            "eventName": ev.event_name,
            "summary": ev.summary,
            "riskTag": ev.risk_tag,
        }
        for ev in snapshot.cloudtrail
        if ev.service_id in related_ids and ev.risk_tag != "normal"
    ]

    # Collect handoff warnings & explicit safe notes
    handoff_warnings: list[str] = []
    handoff_approvals: list[str] = []
    for h in snapshot.handoffs:
        touches_target = target_service_id in h.service_ids or any(s in h.service_ids for s in impacted)
        if not touches_target:
            continue
        for rule in h.do_not_touch:
            if proposed_action.lower() in rule.lower() and target_service_id.lower() in rule.lower():
                handoff_warnings.append(f"[{h.owner_id} handoff] DO NOT TOUCH: {rule}")
        for safe in h.safe_actions:
            if proposed_action.lower() in safe.lower() and target_service_id.lower() in safe.lower():
                handoff_approvals.append(f"[{h.owner_id} handoff] SAFE ACTION: {safe}")

    allowlisted = proposed_action in target.allowlisted_mitigations
    frozen_impacted = sorted(
        sid for sid in impacted if sid in snapshot.services and snapshot.services[sid].frozen
    )
    shared_collision = target.shared_with_frozen and proposed_action != "ReadDiagnostics"

    if proposed_action == "ReadDiagnostics":
        verdict = "SAFE_READ_ONLY"
        safe = True
        rationale = f"Read-only diagnostics on {target_service_id} produce zero state mutation and preserve all frozen SLAs."
    elif proposed_action in DESTRUCTIVE_ACTIONS:
        verdict = "VIOLATES_FREEZE_POLICY"
        safe = False
        rationale = (
            f"{proposed_action} on {target_service_id} is destructive and hard-blocked during holiday freeze. "
            f"Impacted frozen services: {', '.join(frozen_impacted) or target_service_id}."
        )
    elif shared_collision or (frozen_impacted and not allowlisted):
        verdict = "VIOLATES_FROZEN_SLA"
        safe = False
        rationale = (
            f"{proposed_action} on {target_service_id} risks frozen blast-zone services "
            f"({', '.join(frozen_impacted) or 'shared-frozen dependency'}) via critical edges."
        )
    elif allowlisted and not frozen_impacted and not handoff_warnings:
        verdict = "SAFE_ALLOWLISTED_MITIGATION"
        safe = True
        rationale = (
            f"{proposed_action} on {target_service_id} is explicitly allowlisted, hits zero critical frozen callers "
            f"(non-critical callers fail open), and aligns with owner vacation handoffs."
        )
    else:
        verdict = "REQUIRES_ESCALATION_REVIEW"
        safe = False
        rationale = (
            f"{proposed_action} on {target_service_id} is not allowlisted for autonomous Tier 1 mitigation; "
            "escalate for manual Cedar + dual-custody review."
        )

    return {
        "serviceId": target_service_id,
        "action": proposed_action,
        "verdict": verdict,
        "safeForFrozenSlas": safe,
        "allowlistedOnService": allowlisted,
        "sharedWithFrozen": target.shared_with_frozen,
        "impactedFrozenServices": frozen_impacted,
        "citedEdges": dedup_edges,
        "cloudTrailCorrelations": ct_hits,
        "handoffWarnings": handoff_warnings,
        "handoffApprovals": handoff_approvals,
        "rationale": rationale,
        "requiresCedarApproval": True,
        "readOnlyGuarantee": True,
    }
