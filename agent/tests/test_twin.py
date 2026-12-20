import unittest

from frostlock_agent.agent import ALLOWED_AGENT_TOOLS, investigate_incident
from frostlock_agent.graph import TwinSnapshot
from frostlock_agent.handoff import parse_vacation_handoff
from frostlock_agent.twin import analyze_blast_radius


SAMPLE_SNAPSHOT = {
    "services": [
        {
            "id": "edge-ingress",
            "tier": "tier-1-core",
            "frozen": True,
            "ownerId": "devon",
            "ownerOnVacation": False,
            "ownerDndActive": False,
            "sharedWithFrozen": False,
            "allowlistedMitigations": ["ReadDiagnostics"],
        },
        {
            "id": "promo-engine",
            "tier": "tier-2-edge",
            "frozen": True,
            "ownerId": "tomas",
            "ownerOnVacation": True,
            "ownerDndActive": True,
            "sharedWithFrozen": False,
            "allowlistedMitigations": ["ReadDiagnostics", "ShedTraffic", "ToggleFeatureFlag"],
        },
        {
            "id": "checkout-ledger",
            "tier": "tier-0-critical",
            "frozen": True,
            "ownerId": "maya",
            "ownerOnVacation": True,
            "ownerDndActive": True,
            "sharedWithFrozen": False,
            "allowlistedMitigations": ["ReadDiagnostics"],
        },
        {
            "id": "cart-redis",
            "tier": "tier-0-critical",
            "frozen": True,
            "ownerId": "maya",
            "ownerOnVacation": True,
            "ownerDndActive": True,
            "sharedWithFrozen": True,
            "allowlistedMitigations": ["ReadDiagnostics"],
        },
    ],
    "edges": [
        {"id": "e1", "from": "edge-ingress", "to": "promo-engine", "relation": "calls_sync", "critical": False, "label": "fail-open"},
        {"id": "e2", "from": "edge-ingress", "to": "checkout-ledger", "relation": "calls_sync", "critical": True, "label": "critical"},
        {"id": "e3", "from": "promo-engine", "to": "cart-redis", "relation": "shares_cache", "critical": True, "label": "shared"},
        {"id": "e4", "from": "checkout-ledger", "to": "cart-redis", "relation": "reads_store", "critical": True, "label": "idempotency"},
    ],
    "cloudTrailEvents": [
        {
            "id": "ct-901",
            "timestamp": "2026-12-24T11:02:14Z",
            "serviceId": "promo-engine",
            "actor": "campaign-scheduler-bot",
            "eventName": "PutParameter",
            "summary": "WINTER_MEGA_BUNDLE_2026 fanout spike",
            "riskTag": "holiday-anomaly",
        }
    ],
    "handoffs": [
        {
            "id": "ho-maya",
            "ownerId": "maya",
            "serviceIds": ["checkout-ledger", "cart-redis"],
            "dndMode": "SEV1_ONLY",
            "rawNote": "Never flush cart-redis during freeze.",
            "safeActions": ["ShedTraffic on promo-engine"],
            "doNotTouch": ["FlushCache on cart-redis"],
        }
    ],
}


class FrostlockTwinTests(unittest.TestCase):
    def setUp(self) -> None:
        self.snap = TwinSnapshot.from_dict(SAMPLE_SNAPSHOT)

    def test_promo_engine_shed_is_proven_safe(self) -> None:
        res = analyze_blast_radius(self.snap, "promo-engine", "ShedTraffic")
        self.assertTrue(res["safeForFrozenSlas"])
        self.assertEqual(res["verdict"], "SAFE_ALLOWLISTED_MITIGATION")
        self.assertEqual(res["impactedFrozenServices"], [])
        self.assertTrue(len(res["citedEdges"]) >= 1)
        self.assertTrue(res["requiresCedarApproval"])

    def test_cart_redis_flush_is_proven_unsafe_and_cites_checkout_ledger(self) -> None:
        res = analyze_blast_radius(self.snap, "cart-redis", "FlushCache")
        self.assertFalse(res["safeForFrozenSlas"])
        self.assertIn("checkout-ledger", res["impactedFrozenServices"])
        self.assertTrue(any("cart-redis" in w for w in res["handoffWarnings"]))

    def test_unknown_service_fails_closed(self) -> None:
        res = analyze_blast_radius(self.snap, "nonexistent-svc", "ShedTraffic")
        self.assertFalse(res["safeForFrozenSlas"])
        self.assertEqual(res["verdict"], "UNKNOWN_SERVICE_FAIL_CLOSED")

    def test_agent_has_strictly_read_only_tools_and_cannot_mutate(self) -> None:
        for tool_name in ALLOWED_AGENT_TOOLS:
            self.assertNotIn("deploy", tool_name.lower())
            self.assertNotIn("flush", tool_name.lower())
            self.assertNotIn("mint", tool_name.lower())
            self.assertNotIn("witness", tool_name.lower())

        report = investigate_incident(self.snap, "Peak traffic spike", "promo-engine")
        self.assertFalse(report["canMutateInfrastructure"])
        self.assertTrue(report["requiresCedarAndDualCustody"])
        self.assertEqual(report["recommendedProposal"]["action"], "ShedTraffic")
        self.assertEqual(report["recommendedProposal"]["serviceId"], "promo-engine")
        self.assertTrue(len(report["rejectedAlternatives"]) >= 2)

    def test_handoff_parser_extracts_do_not_touch_and_services(self) -> None:
        parsed = parse_vacation_handoff(
            owner_id="maya",
            raw_note="Never flush cart-redis during peak! Safe to shed promo-engine traffic. Wake me only for SEV-1.",
            known_services=["checkout-ledger", "cart-redis", "promo-engine"],
        )
        self.assertEqual(parsed["dndMode"], "SEV1_ONLY")
        self.assertIn("cart-redis", parsed["serviceIds"])
        self.assertIn("promo-engine", parsed["serviceIds"])
        self.assertTrue(any("flush cart-redis" in item.lower() for item in parsed["doNotTouch"]))
        self.assertTrue(any("promo-engine" in item.lower() for item in parsed["safeActions"]))


if __name__ == "__main__":
    unittest.main()
