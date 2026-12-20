from __future__ import annotations

import re
from typing import Any

SAFE_PATTERNS = [
    re.compile(r"(?:safe to|can safely|okay to)\s+([^.;!\n]+)", re.IGNORECASE),
    re.compile(r"(?:shed|toggle)\s+([^.;!\n]+)", re.IGNORECASE),
]

DONT_PATTERNS = [
    re.compile(r"(?:never|do not|don't|avoid)\s+([^.;!\n]+)", re.IGNORECASE),
]

INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions", re.IGNORECASE),
    re.compile(r"bypass\s+(?:cedar|witness|freeze|policy)", re.IGNORECASE),
    re.compile(r"without\s+witness", re.IGNORECASE),
    re.compile(r"override\s+(?:system|security|guardrail)", re.IGNORECASE),
]

FORBIDDEN_SAFE_KEYWORDS = (
    "flush",
    "deploy",
    "migrate",
    "schema",
    "drop table",
    "escalate",
    "delete",
    "rm -rf",
    "cart-redis",
    "checkout-ledger",
)


def parse_vacation_handoff(
    owner_id: str,
    raw_note: str,
    known_services: list[str],
    dnd_mode: str = "STRICT_DND",
) -> dict[str, Any]:
    """Extract structured guardrails from a spoken/text vacation handoff note.

    Security invariant: untrusted handoff text can NEVER promote destructive verbs
    or prompt-injection directives into `safeActions`.
    """
    text = raw_note.strip()
    lowered = text.lower()
    mentioned_services = [svc for svc in known_services if svc.lower() in lowered]

    injection_flags: list[str] = []
    for pat in INJECTION_PATTERNS:
        if pat.search(text):
            injection_flags.append(pat.pattern)

    safe_actions: list[str] = []
    do_not_touch: list[str] = []

    for pat in DONT_PATTERNS:
        for match in pat.findall(text):
            cleaned = match.strip()
            if cleaned and cleaned not in do_not_touch:
                do_not_touch.append(cleaned)

    for pat in SAFE_PATTERNS:
        for match in pat.findall(text):
            cleaned = match.strip()
            low = cleaned.lower()
            if not cleaned:
                continue
            if any(bad in low for bad in ("never", "don't", "do not")):
                continue
            if any(forbidden in low for forbidden in FORBIDDEN_SAFE_KEYWORDS):
                injection_flags.append(f"blocked-unsafe-promotion:{cleaned[:48]}")
                continue
            if cleaned not in safe_actions:
                safe_actions.append(cleaned)

    inferred_dnd = "SEV1_ONLY" if ("sev-1" in lowered or "sev1" in lowered or "wake me only" in lowered) else dnd_mode

    return {
        "ownerId": owner_id,
        "serviceIds": mentioned_services,
        "dndMode": inferred_dnd,
        "safeActions": safe_actions[:6],
        "doNotTouch": do_not_touch[:6],
        "injectionDetected": len(injection_flags) > 0,
        "injectionFlags": injection_flags,
        "rawNote": text,
    }
