from __future__ import annotations

import json
import sys
from typing import Any

from .agent import investigate_incident
from .graph import TwinSnapshot
from .handoff import parse_vacation_handoff
from .twin import analyze_blast_radius


def main() -> int:
    raw = sys.stdin.read()
    req: dict[str, Any] = json.loads(raw) if raw.strip() else {}
    command = req.get("command", "investigate")
    snapshot = TwinSnapshot.from_dict(req.get("snapshot", {}))

    if command == "blast_radius":
        out = analyze_blast_radius(
            snapshot=snapshot,
            target_service_id=req.get("serviceId", "promo-engine"),
            proposed_action=req.get("action", "ShedTraffic"),
        )
    elif command == "parse_handoff":
        out = parse_vacation_handoff(
            owner_id=req.get("ownerId", "unknown"),
            raw_note=req.get("rawNote", ""),
            known_services=list(snapshot.services.keys()),
            dnd_mode=req.get("dndMode", "STRICT_DND"),
        )
    else:
        out = investigate_incident(
            snapshot=snapshot,
            incident_summary=req.get("incidentSummary", "Holiday peak promo traffic spike"),
            target_service_id=req.get("serviceId", "promo-engine"),
        )

    sys.stdout.write(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
