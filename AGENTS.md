# PACT agent instructions

Use [START-HERE.md](START-HERE.md) to find the relevant workflow. Check open issues, pull requests and CI for implementation status.

Load planning context for the behavior being changed:

- [Platform plan](docs/planning/PACT-Platform-Upgrade-Plan.md) for platform architecture and deployment design.
- [Product plan](docs/planning/PACT-Plan.html) for product behavior and acceptance criteria.
- [Task FSD](docs/planning/PACT-Tasks-FSD.md) for task execution, permissions and workflow contracts.

For a bounded documentation or implementation fix, inspect the affected files and dependencies. Read additional plans only when they affect the change.

## Platform direction

- Maintain one platform codebase, with separate private deployments, databases and file storage per project. Shared multi-organization SaaS is outside the first release.
- A clean installation is the default. Existing teams may migrate knowledge and task execution after verified mapping, history preservation and an authorized cutover. No customer, source workspace or external tracker is required to run PACT.
- Require login for private knowledge. Secure data, API and artifact paths as well as pages. Browser sessions and agent grants use the same application permissions.
- Prove reuse with an independent second deployment and a later release upgrade from the same code.
- POC work uses complete checkout, local editing and whole-project check-in, private storage and immutable version history. MCP carries metadata and transfer instructions, never per-file editing. Automated designer reconciliation remains deferred; wiki checks are advisory. See [POC workflow](docs/POC-WORKFLOW.md).

## Durable documentation

Keep PACT wikis, including any instance that tracks PACT itself, and general docs focused on durable
behavior, architecture, decisions, policies and procedures. Do not copy PR/review
status, CI results, deployment health, active release identifiers, test counts,
temporary server availability or task progress into those pages. Link to the
authoritative PR, CI run, deployment dashboard or task and check it when current
status matters. A timestamp alone does not make a status report suitable wiki content.

Dated execution evidence may record observations for a specific revision and
environment, with provenance and limitations. Keep it in the pull request or private
operating records. Label it historical, never a current guarantee. Do not copy
it across wiki pages and runbooks. Track outstanding work in tasks and document
acceptance procedures in runbooks. Preserve original historical evidence when
correcting general docs. Apply this rule during documentation and wiki review.

## Authority and data

Use START-HERE.md for navigation. Verify current progress in issues, tasks, PRs, CI and deployment records. Historical plans describe intent, not passed acceptance tests. [Planning provenance](docs/planning/SOURCE-MATERIAL.md) records where the planning documents came from.

Instance owners record their actual endpoint, people, project knowledge and integrations in private configuration or their instance database. This repository establishes no live knowledge endpoint. During migration, the source system remains authoritative until the operator accepts the verified cutover. Never substitute seed markdown or planning files for live knowledge.

For wiki capture, search first, ingest full source text with provenance, propose canonical changes as drafts, and publish only when explicitly asked. Never turn a planning snapshot or fictional example into an approved Record. Never invent approval receipts for legacy publications.

Routine task edits use task permissions. Approved-context changes use the specified review policy. An agent may record its sponsor's approval or objection through MCP only with an explicitly delegated `wiki:approve` grant and the sponsor's instruction. The sponsor must be a named human reviewer; agents cannot vote for another person or enable their own approval permission. Conflicts require every named required human approver, with at least two distinct people, to approve the same resolution revision. Stale revisions invalidate approvals. Retain the sponsor, credential and agent in approval evidence. Enforce policy through UI, MCP and administrative paths.

## Implementation and verification

- Inspect source and dependency versions before reuse. The platform uses Next.js and PostgreSQL; Payload has been removed. Consult the repository's hosting and storage runbooks for supported deployment configuration.
- Share authorization, validation, transactions and concurrency rules across browser and MCP operations.
- Keep instance facts, branding, board schemas and integrations in configuration/database rather than project code forks. See [instance setup](docs/INSTANCE-SETUP.md).
- Use isolated databases for development, migrations and restore rehearsals. Disable schedulers and outbound integration effects in restored environments.
- Never copy secrets, environment files, build output, dependencies, database exports or customer source material into this repository.
- Run node scripts/check-planning.mjs after planning changes. Run application checks appropriate to implementation changes; document checks are not application validation.
- Keep README.md a description of what the platform does and its current state. Never list pull requests, commit hashes, test counts or dated release notes there; that record belongs in pull requests and the release catalog.
- Write the handoff in the pull request description: what changed, the tests you ran and their result, known limits and the next action. Record current-head review evidence on the pull request before merge.

## Git and delivery

For shipped behavior, API, permission, storage or deployment-contract changes,
follow [the release and changelog standard](docs/RELEASE-POLICY.md). Keep the
package and release-catalog versions aligned, append user-facing changes and
preserve released wording. Release notes are product history; PR/CI/deployment
observations remain in authoritative records. A changelog entry
does not authorize merge, deployment or wiki publication.

Use scoped topic branches and PRs. Inspect the remote default branch before choosing a base; main is the current integration target. Do not assume development or release branches are existing environments.

Always squash and merge. The repository allows no other merge method and deletes the head branch after the merge, so each pull request becomes one commit on main titled with the pull request title. Delete any branch or worktree you created once its pull request is merged; after a squash, git reports the branch as unmerged, so check the pull request state rather than `git branch --merged`.

Do not push directly to shared branches, force-push shared history, bypass protections or merge without merge/ship authorization. Review changes and resolve actionable findings before merge. Inspect available CI and review integrations; do not claim CodeRabbit or branch protection is installed until verified.

When work extends into another repository, read that workspace's instructions and inspect its actual branch and deployment conventions first. A platform merge does not authorize changes to an instance or deployment to production.

External tracker access requires an authorized project-scoped connection and verified board selection. Keep connection details and real board IDs in private instance configuration. Never invent task IDs. Preserve source naming and history until the instance owner accepts a reviewed mapping to stable PACT keys.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
