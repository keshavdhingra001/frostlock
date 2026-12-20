// FROSTLOCK Formal Freeze-Window Core Policies
// Invariant: Default-deny. Cedar forbids ALWAYS override permits.

// 1. Privilege escalation is unconditionally forbidden for every actor, even outside a freeze.
@id("forbid-privilege-escalation")
forbid (
  principal,
  action == Frostlock::Action::"EscalatePrivilege",
  resource
);

// 2. Unreviewed deploys, schema migrations, and cache flushes are hard-blocked
//    whenever the target service is frozen OR an active freeze window is engaged.
@id("forbid-destructive-mutations-in-freeze")
forbid (
  principal,
  action in [
    Frostlock::Action::"DeployRelease",
    Frostlock::Action::"SchemaMigration",
    Frostlock::Action::"FlushCache"
  ],
  resource
)
when {
  resource.frozen == true || context.freezeActive == true
};

// 3. Even outside a destructive action verb, a non-frozen service sharing state
//    with a frozen service cannot undergo write mitigation unless explicitly allowlisted.
@id("forbid-non-allowlisted-shed-on-shared-frozen")
forbid (
  principal,
  action == Frostlock::Action::"ShedTraffic",
  resource
)
when {
  resource.sharedWithFrozen == true &&
  !(resource.allowlistedMitigations.contains("ShedTraffic"))
};

@id("forbid-non-allowlisted-flag-toggle")
forbid (
  principal,
  action == Frostlock::Action::"ToggleFeatureFlag",
  resource
)
when {
  !(resource.allowlistedMitigations.contains("ToggleFeatureFlag"))
};

// 4. Vacationing or off-duty humans cannot execute mutating break-glass actions or approve witnesses.
@id("forbid-off-duty-human-write")
forbid (
  principal is Frostlock::Human,
  action in [
    Frostlock::Action::"ShedTraffic",
    Frostlock::Action::"ToggleFeatureFlag",
    Frostlock::Action::"BreakHolidayDnd"
  ],
  resource
)
when {
  principal.onDuty == false || principal.onVacation == true
};
