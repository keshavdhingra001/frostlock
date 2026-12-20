from __future__ import annotations

import os
from typing import Any

from .graph import TwinSnapshot
from .twin import analyze_blast_radius

# Strict invariant: the AI investigator ONLY has read-only graph & CloudTrail inspection tools.
ALLOWED_AGENT_TOOLS = (
    "inspect_service_blast_radius",
    "compare_candidate_mitigations",
    "read_cloudtrail_anomalies",
    "read_vacation_handoffs",
    "propose_allowlisted_mitigation",
)


def _deterministic_investigate(
    snapshot: TwinSnapshot,
    incident_summary: str,
    target_service_id: str,
) -> dict[str, Any]:
    candidates = [
        analyze_blast_radius(snapshot, target_service_id, "ShedTraffic"),
        analyze_blast_radius(snapshot, target_service_id, "ToggleFeatureFlag"),
        analyze_blast_radius(snapshot, "cart-redis", "FlushCache"),
        analyze_blast_radius(snapshot, "checkout-ledger", "DeployRelease"),
    ]

    safe_proposals = [c for c in candidates if c["safeForFrozenSlas"] and c["allowlistedOnService"]]
    blocked_comparisons = [c for c in candidates if not c["safeForFrozenSlas"]]
    anomalies = [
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
        if ev.risk_tag != "normal"
    ]

    recommended = safe_proposals[0] if safe_proposals else None

    return {
        "engine": "strands-compatible-deterministic-local",
        "bedrockInvoked": False,
        "modelId": os.getenv("FROSTLOCK_BEDROCK_MODEL_ID", "us.amazon.nova-pro-v1:0"),
        "incidentSummary": incident_summary,
        "targetServiceId": target_service_id,
        "allowedTools": list(ALLOWED_AGENT_TOOLS),
        "canMutateInfrastructure": False,
        "requiresCedarAndDualCustody": True,
        "rootCauseHypothesis": (
            anomalies[0]["summary"]
            if anomalies
            else f"Latency/error spike centered on {target_service_id}; inspect downstream shared dependencies."
        ),
        "recommendedProposal": (
            {
                "action": recommended["action"],
                "serviceId": recommended["serviceId"],
                "tier": 1,
                "verdict": recommended["verdict"],
                "rationale": recommended["rationale"],
                "citedEdges": recommended["citedEdges"],
                "handoffApprovals": recommended["handoffApprovals"],
            }
            if recommended
            else None
        ),
        "rejectedAlternatives": [
            {
                "action": c["action"],
                "serviceId": c["serviceId"],
                "verdict": c["verdict"],
                "rationale": c["rationale"],
                "impactedFrozenServices": c["impactedFrozenServices"],
                "handoffWarnings": c["handoffWarnings"],
            }
            for c in blocked_comparisons
        ],
        "cloudTrailEvidence": anomalies,
    }


def investigate_incident(
    snapshot: TwinSnapshot,
    incident_summary: str,
    target_service_id: str = "promo-engine",
) -> dict[str, Any]:
    """Run incident investigation via Strands Agents SDK (when enabled + installed) or deterministic local twin.

    Never executes infrastructure mutations; returns cited graph evidence + typed proposal only.
    """
    use_bedrock = os.getenv("BEDROCK_ENABLED", "false").lower() == "true"
    deterministic_report = _deterministic_investigate(snapshot, incident_summary, target_service_id)

    if not use_bedrock:
        return deterministic_report

    try:
        from strands import Agent, tool  # type: ignore[import-not-found]
        from strands.models import BedrockModel  # type: ignore[import-not-found]

        @tool
        def inspect_service_blast_radius(service_id: str, action: str) -> dict[str, Any]:
            """Read-only graph query proving exact blast radius for a proposed mitigation."""
            return analyze_blast_radius(snapshot, service_id, action)

        @tool
        def read_cloudtrail_anomalies() -> list[dict[str, Any]]:
            """Read-only CloudTrail anomaly lookup."""
            return deterministic_report["cloudTrailEvidence"]

        @tool
        def read_vacation_handoffs() -> list[dict[str, Any]]:
            """Read-only owner vacation handoff & DND notes."""
            return [
                {
                    "ownerId": h.owner_id,
                    "serviceIds": list(h.service_ids),
                    "dndMode": h.dnd_mode,
                    "rawNote": h.raw_note,
                    "doNotTouch": list(h.do_not_touch),
                }
                for h in snapshot.handoffs
            ]

        model = BedrockModel(model_id=os.getenv("FROSTLOCK_BEDROCK_MODEL_ID", "us.amazon.nova-pro-v1:0"))
        agent = Agent(
            model=model,
            tools=[inspect_service_blast_radius, read_cloudtrail_anomalies, read_vacation_handoffs],
            system_prompt=(
                "You are FROSTLOCK's strictly read-only SRE investigator. "
                "Cite exact dependency graph edges, CloudTrail events, and owner vacation handoffs. "
                "Never claim authority to execute changes; Cedar and human witnesses decide."
            ),
        )
        narrative = str(
            agent(
                f"Investigate incident '{incident_summary}' focused on '{target_service_id}'. "
                "Use your read-only tools to prove which mitigation is safe and why flushing cart-redis is unsafe."
            )
        )
        return {
            **deterministic_report,
            "engine": "strands-agents-bedrock-nova",
            "bedrockInvoked": True,
            "agentNarrative": narrative,
        }
    except Exception as exc:
        return {
            **deterministic_report,
            "engine": "strands-compatible-deterministic-local",
            "bedrockInvoked": False,
            "fallbackReason": f"Bedrock/Strands unavailable: {exc}",
        }
