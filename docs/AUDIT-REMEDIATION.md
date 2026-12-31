# Audit controls and acceptance

Use this checklist when reviewing changes or accepting an instance for operation.
It describes required controls, not live remediation, PR, CI or deployment status.
Track work in tasks and PRs. Consult CI and deployment records for current results.
Dated audit evidence belongs in the pull request or private operating
records, with the tested revision, environment, provenance and limitations.

## Application controls

- Enforce approvals, permissions and revocation across browser, API and MCP paths.
- Protect authentication and recovery against abuse, cross-site requests and
  concurrent session or API-key updates. Never acknowledge revocation before commit.
- Batch relationship reads, return lightweight lists and count only visible data.
- Reuse request-scoped reads without sharing private data across users.
- Paginate histories and bound exports, database work and request budgets.
- Bound transfer concurrency, stream leases and backpressure across replicas.
- Reuse storage clients; verify checksums, quotas, accounting and orphan inventory.
- Restrict outbound destinations and explicitly configure trusted proxy behavior.
- Apply response security headers and isolate preview origins.
- Provide sanitized correlated errors, readiness signals and housekeeping controls.
- Preserve drafts across retries and pagination. Handle stale reads and feed
  reconnection without losing changes or showing another view's results.
- Show loading skeletons, empty states and recoverable errors. Visually inspect
  table borders, sticky columns, horizontal scrolling and drawers on desktop and
  mobile in both themes.
- Keep runtime images free of development dependencies and build cache. Review
  dependency, container and secret scans for the actual release under review.
- Maintain lint, timezone and concurrency checks alongside application and browser
  tests. Exercise migrations and critical workflows against the packaged runtime.
- Keep shared authorization and request handling in reusable services. Remove
  obsolete labels and dead code without rewriting applied migration history.

## Instance acceptance

Use [operations](OPERATIONS.md), [verification](VERIFICATION.md) and
[instance setup](INSTANCE-SETUP.md) for the procedures. Record actual instance
identities and sensitive evidence privately. For each instance:

- Verify migration completion, readiness, private-route access and login behavior
  on the exact deployed revision. Investigate failed releases using their logs.
- Verify HTTPS headers, ingress/proxy trust, preview origins and outbound policy
  against the hosting configuration.
- Test actual email delivery, recovery, cookie behavior and the owner's identity
  requirements. A disabled-email test does not prove delivery.
- Confirm database, storage and secret isolation between private deployments.
- Establish backup schedules, retention and recovery targets. Rehearse restoration
  of the database and referenced files with schedulers and outbound effects disabled.
- Confirm physical storage quotas, lifecycle rules and monitoring with the provider.
- Measure representative query plans and load against agreed capacity targets.
  Local warm-cache measurements do not establish hosted capacity.
- Obtain pilot acceptance and independent deployment/upgrade evidence. Migration
  additionally requires verified mappings, cutover and rollback acceptance.

A repository merge is not authorization for a manual production deployment.
Historical smoke checks do not establish ongoing availability, backup guarantees
or current security posture. Recheck the authoritative system when acting.
