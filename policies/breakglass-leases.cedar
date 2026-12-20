// FROSTLOCK Ephemeral Break-Glass Lease & Holiday DND Escalation Policies
// Covers Tier 0 (read-only), Tier 1 (dual-custody allowlisted write),
// Tier 2 (last-resort Holiday Do-Not-Disturb break), and witness attestation.

// Fail-closed lease guards for every lease-gated action
@id("forbid-invalid-expired-or-revoked-lease-read")
forbid (
  principal,
  action == Frostlock::Action::"ReadDiagnostics",
  resource
)
when {
  context.hasValidLease == false ||
  context.leaseExpired == true ||
  context.leaseRevoked == true ||
  context.leaseMatchesPrincipal == false ||
  context.leaseMatchesResource == false ||
  context.leaseActionMatches == false ||
  context.stsBreakglassTag == false
};

@id("forbid-invalid-or-unwitnessed-tier1")
forbid (
  principal,
  action in [
    Frostlock::Action::"ShedTraffic",
    Frostlock::Action::"ToggleFeatureFlag"
  ],
  resource
)
when {
  context.hasValidLease == false ||
  context.leaseTier < 1 ||
  context.leaseExpired == true ||
  context.leaseRevoked == true ||
  context.leaseMatchesPrincipal == false ||
  context.leaseMatchesResource == false ||
  context.leaseActionMatches == false ||
  context.stsBreakglassTag == false ||
  context.dryRunVerified == false ||
  context.witnessCount < 1 ||
  context.selfApproved == true ||
  context.consentPhraseMatched == false
};

@id("forbid-invalid-tier2-dnd-break")
forbid (
  principal,
  action == Frostlock::Action::"BreakHolidayDnd",
  resource
)
when {
  context.hasValidLease == false ||
  context.leaseTier < 2 ||
  context.leaseExpired == true ||
  context.leaseRevoked == true ||
  context.leaseMatchesPrincipal == false ||
  context.leaseMatchesResource == false ||
  context.leaseActionMatches == false ||
  context.stsBreakglassTag == false ||
  context.dryRunVerified == false ||
  context.witnessCount < 2 ||
  context.selfApproved == true ||
  context.consentPhraseMatched == false ||
  context.ticketSeverity != "SEV-1"
};

@id("forbid-self-or-offduty-witness")
forbid (
  principal is Frostlock::Human,
  action == Frostlock::Action::"ApproveWitness",
  resource
)
when {
  context.selfApproved == true ||
  principal.onDuty == false ||
  principal.onVacation == true ||
  context.consentPhraseMatched == false
};

// Permits (only reachable when zero forbid policies fire)
@id("permit-human-tier0-read-diagnostics")
permit (
  principal is Frostlock::Human,
  action == Frostlock::Action::"ReadDiagnostics",
  resource
)
when {
  principal.onDuty == true &&
  context.hasValidLease == true &&
  context.leaseTier >= 0 &&
  context.leaseExpired == false &&
  context.leaseRevoked == false &&
  context.leaseMatchesPrincipal == true &&
  context.leaseMatchesResource == true &&
  context.leaseActionMatches == true &&
  context.stsBreakglassTag == true
};

@id("permit-human-propose-with-evidence")
permit (
  principal is Frostlock::Human,
  action == Frostlock::Action::"ProposeMitigation",
  resource
)
when {
  principal.onDuty == true &&
  context.graphEvidenceCited == true
};

@id("permit-human-tier1-shed-traffic")
permit (
  principal is Frostlock::Human,
  action == Frostlock::Action::"ShedTraffic",
  resource
)
when {
  principal.onDuty == true &&
  principal.onVacation == false &&
  resource.allowlistedMitigations.contains("ShedTraffic") &&
  context.hasValidLease == true &&
  context.leaseTier >= 1 &&
  context.leaseExpired == false &&
  context.leaseRevoked == false &&
  context.leaseMatchesPrincipal == true &&
  context.leaseMatchesResource == true &&
  context.leaseActionMatches == true &&
  context.stsBreakglassTag == true &&
  context.dryRunVerified == true &&
  context.witnessCount >= 1 &&
  context.selfApproved == false &&
  context.consentPhraseMatched == true
};

@id("permit-human-tier1-toggle-feature-flag")
permit (
  principal is Frostlock::Human,
  action == Frostlock::Action::"ToggleFeatureFlag",
  resource
)
when {
  principal.onDuty == true &&
  principal.onVacation == false &&
  resource.allowlistedMitigations.contains("ToggleFeatureFlag") &&
  context.hasValidLease == true &&
  context.leaseTier >= 1 &&
  context.leaseExpired == false &&
  context.leaseRevoked == false &&
  context.leaseMatchesPrincipal == true &&
  context.leaseMatchesResource == true &&
  context.leaseActionMatches == true &&
  context.stsBreakglassTag == true &&
  context.dryRunVerified == true &&
  context.witnessCount >= 1 &&
  context.selfApproved == false &&
  context.consentPhraseMatched == true
};

@id("permit-human-tier2-dnd-break")
permit (
  principal is Frostlock::Human,
  action == Frostlock::Action::"BreakHolidayDnd",
  resource
)
when {
  principal.onDuty == true &&
  principal.onVacation == false &&
  resource.ownerDndActive == true &&
  context.hasValidLease == true &&
  context.leaseTier == 2 &&
  context.leaseExpired == false &&
  context.leaseRevoked == false &&
  context.leaseMatchesPrincipal == true &&
  context.leaseMatchesResource == true &&
  context.leaseActionMatches == true &&
  context.stsBreakglassTag == true &&
  context.dryRunVerified == true &&
  context.witnessCount >= 2 &&
  context.selfApproved == false &&
  context.consentPhraseMatched == true &&
  context.ticketSeverity == "SEV-1"
};

@id("permit-human-witness-approval")
permit (
  principal is Frostlock::Human,
  action == Frostlock::Action::"ApproveWitness",
  resource
)
when {
  principal.onDuty == true &&
  principal.onVacation == false &&
  context.selfApproved == false &&
  context.consentPhraseMatched == true
};
