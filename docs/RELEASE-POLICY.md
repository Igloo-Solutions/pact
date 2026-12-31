# PACT release and changelog standard

This standard governs software versions, product release notes and release
notifications for every independent PACT deployment. It does not change the
approval policy for project knowledge or authorize a repository merge or deployment.

## What needs a release entry

Every shipped change to user-visible behavior, an API contract, permissions,
storage, migrations or supported deployment configuration needs a release entry.
Describe the resulting behavior in language a member can use. Include required
operator action and compatibility limits when they affect use or upgrades.
An internal refactor or documentation correction that changes no shipped
behavior does not require a new product version by itself.

The maintained product history lives in the release catalog in the platform
codebase and is displayed in the [changelog](/changelog). Each instance also retains the release
definitions its web application has observed. The policy in the wiki links to
that changelog; it does not copy its entries or claim a particular version is
currently deployed. The existing `agents.changes` history remains a separate
operation-contract feed for agents and scripts.

## Version numbers

Use a three-component `major.minor.patch` number without leading zeroes.
`package.json`, the root package and application entry in `package-lock.json`,
and the first entry in `src/modules/releases/catalog.ts` must agree. The catalog
is newest first, with unique versions. Numbers belong to the shared platform
code, not to individual customers or wiki document revisions.

For stable releases, increase the major number for an incompatible public
contract, the minor number for added compatible behavior, and the patch number
for compatible corrections. Reset the lower components when raising a higher
one. This follows [Semantic Versioning](https://semver.org/).

During the initial `0.x` phase, PACT uses a minor increment for added behavior
or an incompatible change, and a patch increment for compatible fixes. Describe
every incompatibility and migration even in that phase. Moving to a stable major
version requires the product and engineering owners to accept its compatibility
contract. Experimental branches do not get release announcements merely because
they exist; the implementation accepts normal three-component release numbers.

Never reuse a released number for different code behavior or release wording.
A substantive correction to published notes requires another version. Preserve
the original entry so historical notices and links keep their meaning. Retain
existing migration checksums and introduce ordered migrations for schema changes.

## Release note format

Each catalog entry contains a version, a short title and typed changes. Use only
the groups that apply: Added, Changed, Fixed, Security, Deprecated and Removed.
This grouping follows the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
convention. Write each item as a concrete behavior or required action. Explain a
breaking change in the same entry as the behavior it replaces.

The source-controlled entry describes product behavior. It has no invented
deployment date. The instance records `observed_at` when its authenticated web
application first sees that definition; the browser labels that date as an
observation on that workspace. This observation is not pilot acceptance,
deployment health, approval or a guarantee that every replica has upgraded.

Do not put customer names, instance endpoints, secrets, source documents or real
board IDs in the catalog. Do not use commit lists, PR status, CI results, test
counts, deployment health or task progress as release note prose. Keep delivery
evidence in the authoritative PR, CI, deployment or task records, and dated
observations in private operating records. An immutable release
entry may refer readers to durable procedures they need.

## Preparation, review and delivery

1. Implement the scoped behavior on a topic branch, update the catalog and
   matching package versions, and add any ordered migrations. Read the product
   and task contracts affected by the change.
2. Review the actual proposed revision and run application, permission,
   migration and browser checks appropriate to it. Verify the version agreement,
   catalog order, unique versions and complete user-facing notes. Resolve
   actionable findings before requesting release authorization.
3. Present the reviewed PR and concrete release result to the authorized human
   owner. Use the repository's squash merge procedure. Merge authorization and
   authorization for each private instance's production deployment remain separate.
4. Rehearse migrations and recovery on an isolated database with schedulers and
   outbound effects disabled. Deploy the web application and worker from the
   same immutable code revision through that instance's authorized procedure.
5. Check the instance's running version, authenticated changelog, private
   notification delivery and relevant workflow behavior. Record the revision,
   environment, evidence, limits and rollback action in the operating record.
   Link to those records when current status matters.

The product owner is responsible for clear notes and compatibility promises.
The engineering owner verifies version agreement, implementation and migration
behavior. The operating owner accepts each instance's rollout and recovery
evidence. An instance records its actual people and authorizations privately;
this reusable standard does not name or invent approvers.

## Release notifications

The running web application records its release definition only after a member
authenticates. The background worker then announces its matching version after
that web observation exists. Preparing a branch, writing release notes, creating
a PR or applying a migration alone does not announce a release. No public
mutation or agent tool can announce an arbitrary version.

Each enabled member receives at most one stored notification per release.
The worker creates a bounded batch per pass and catches up on later passes.
Concurrent passes and retries use the same release identity and the unique
event/recipient constraint. Disabled accounts receive no notice while disabled;
new or re-enabled members can receive the latest observed release. Agents retain
their operation-contract feed and can read the changelog through `releases.list`.

A notice includes the version and release title and opens that version's
changelog entry. Release notes remain accessible after an entry is read or
archived. PACT updates are a personal in-app category, enabled by default, with
the same master, pop-up and category controls as other in-app alerts. Muting
release alerts keeps their stored history. This category does not enable a new
email subscription or bypass the person's existing email choices.

The first browser load remains quiet. Later arrivals can appear as pop-ups while
the app is open. The worker interval, visible-tab refresh interval and network
time determine arrival delay. The bell reports refresh failures; it cannot
establish that an unobserved release was successfully deployed.

## History, rollback and recovery

Retain release definitions, their content hashes, instance observation timestamps,
notification history and personal settings in backups and restores. Restored
environments keep jobs and outbound effects disabled until the operator accepts
their configuration. Restore testing must not broadcast historical releases.

A rollback preserves release history and shows the version the web application
is actually running. An older worker does not announce a lower version when a
newer release has already been observed. It does not rewrite newer entries or
resend an existing release notice. Record the rollback and its limits in the
private operating record. A forward correction gets a new version and entry.

## Wiki authority

Keep this standard as durable policy. Store operational release history in the
changelog and dated delivery evidence in its authoritative systems, rather than
copying status snapshots into policy or runbooks. Changes to this wiki master use
full-source provenance, checked amendments and the instance's named-human review
policy. Agents may prepare drafts and evidence. An explicitly delegated `wiki:approve`
key may record its named sponsor's decision on their instruction; agents cannot
vote for another person or invent legacy approval receipts. The policy's document revision is independent
of the product version it governs.
