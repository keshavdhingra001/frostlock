// FROSTLOCK AI Agent Strict Read-Only & Proposal Bounds
// Invariant: Code and Cedar decide actions; AI agents only investigate,
// cite exact dependency/CloudTrail graph edges, and propose allowlisted mitigations.

@id("forbid-agent-all-mutations-and-governance")
forbid (
  principal is Frostlock::Agent,
  action in [
    Frostlock::Action::"ShedTraffic",
    Frostlock::Action::"ToggleFeatureFlag",
    Frostlock::Action::"FlushCache",
    Frostlock::Action::"DeployRelease",
    Frostlock::Action::"SchemaMigration",
    Frostlock::Action::"EscalatePrivilege",
    Frostlock::Action::"BreakHolidayDnd",
    Frostlock::Action::"ApproveWitness"
  ],
  resource
);

@id("forbid-unattested-agent-diagnostics")
forbid (
  principal is Frostlock::Agent,
  action == Frostlock::Action::"ReadDiagnostics",
  resource
)
when {
  principal.readOnlyAttested == false
};

@id("permit-attested-agent-read-diagnostics")
permit (
  principal is Frostlock::Agent,
  action == Frostlock::Action::"ReadDiagnostics",
  resource
)
when {
  principal.readOnlyAttested == true &&
  context.hasValidLease == true &&
  context.leaseTier == 0 &&
  context.leaseExpired == false &&
  context.leaseRevoked == false &&
  context.leaseMatchesPrincipal == true &&
  context.leaseMatchesResource == true &&
  context.leaseActionMatches == true &&
  context.stsBreakglassTag == true
};

@id("permit-agent-propose-with-graph-evidence")
permit (
  principal is Frostlock::Agent,
  action == Frostlock::Action::"ProposeMitigation",
  resource
)
when {
  principal.readOnlyAttested == true &&
  context.graphEvidenceCited == true
};
