# Project repositories and delivery evidence

PACT connects selected GitHub repositories to the project. People use Repositories and
the Development section of a task; agents use the same services through MCP. A connected
repository belongs to the whole project, so every member, and every agent key that can
read tasks, sees its synchronized metadata. The connection is optional: without it, the
[architecture map](ARCHITECTURE-MAP.md) and pasted pull request links still work.

A GitHub repository holds code. A GitHub App is the integration identity that
allows PACT to read selected repositories and receive signed change notifications.
It is not a separate task manager. GitHub owns PR/code state; PACT owns task state,
approved context and human acceptance. A merge never proves deployment or completion.

## Set up an instance

1. Register a GitHub App in the instance owner's GitHub Developer settings. Give
   it read-only Metadata and Pull requests permissions. Optional read-only Checks,
   Commit statuses and Deployments permissions enable their corresponding evidence.
   Do not grant code-write, merge, workflow-write or administration permissions.
2. Set its webhook URL to the private instance's HTTPS origin plus `/api/github`.
   Configure a strong webhook secret. Subscribe to pull requests and, when their
   permissions are enabled, check runs, check suites, statuses and deployment
   statuses. Installation removal and repository-access removal are handled too.
3. Generate the App private key and install the App only on selected repositories.
   Keep the key outside Git, task descriptions and wiki pages. Each private PACT
   deployment should have its own connection credentials and webhook secret.
4. Set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET` and
   `PACT_GITHUB_SYNC_ENABLED=true` in private server configuration. PEM newlines
   may be literal or escaped. No credential is returned to the browser or MCP.
5. The web server runs bounded synchronization after responding to an authorized
   repository/delivery read, explicit refresh, new connection/link or verified GitHub
   webhook. It returns cached information first. Reads request updates after five
   minutes; fresh reads do not contact GitHub. Browser and MCP requests use the same
   queue and permissions. Next.js `after` attaches the work to the response lifecycle
   on the supported Node/Docker deployment. Configure GitHub credentials and
   `PACT_GITHUB_SYNC_ENABLED=true` on the web service as well as the recovery worker.

   Schedule `npm run sync:github` once daily to recover missed events or interrupted
   work. On Railway use a separate service from the same release, `RAILWAY_DOCKERFILE_PATH=Dockerfile`,
   start command `npm run sync:github`, cron `0 6 * * *` at 06:00 UTC, restart policy
   `NEVER`, no HTTP health check and no pre-deployment migration command. It exits
   after at most 100 due repositories. Larger instances need a suitably sized recovery
   schedule. Successful syncs defer background reconciliation for 23 hours so the next
   daily run can pick them up despite small scheduling delays. Activity can request
   refreshes sooner. The general worker respects these same due times.

   Apply migrations and deploy the activity handlers before reducing an existing
   five-minute cron to daily. Verify a signed webhook and an authorized stale read
   each execute work without waiting for cron. Keep database, secrets and origins in
   private service variables. Set `PACT_DB_POOL_MAX=2` on the dedicated worker and
   keep `PACT_JOBS_ENABLED` and `PACT_EXTERNAL_EFFECTS_ENABLED` false there.
   The cron command defaults its database connection timeout to 15 seconds and retries
   transient connection acquisition up to three times. It never retries a transaction
   whose commit outcome is uncertain. Disable integration effects in restores.
6. In Settings, GitHub, enter `owner/repository`. Explicitly acknowledge that its PR
   titles and delivery metadata will be readable by every member and every agent key
   that can read tasks. PACT verifies the App's repository access.

App registration/installation needs the owner's GitHub session. A GitHub login for
an individual coding agent does not configure the deployed PACT application.
Without an App, manual external links remain usable and synchronization is disabled.

## Everyday use

Open Repositories and browse the PR history by state. In a task's
Development section, paste a canonical GitHub PR URL and choose its relationship
and whether implementation is required. Several PRs, including PRs from different
connected repositories, may support one task. Linking is version-checked and
idempotent. A link is unverified until the worker reads it from GitHub.

A pull request that contains a task's full key, such as `PACT-40`, in its title or
branch name is linked to that task when the repository synchronizes. The key counts in
any case and as a whole word; a bare number does not. Such a link says `implements`, is
not required, notifies nobody and leaves the task's version alone; its author in the
history is GitHub sync. A task takes at most 50 links before automatic linking stops, so
there is always room for links people add; a version such as `release-1.4` is not a key.
A link somebody made is left as it is, and one somebody removed
is not made again. Only pull requests read by a synchronization are considered, so older
ones are linked when they change. Branch names are read for this and not stored.

Checks describe the observed head revision, not whether every branch-protection
rule passed. Reviews distinguish approvals on that revision. Deployment observations
cover only the exact merge commit and a bounded set of reported environments.
Later releases, commit ancestry, current availability and acceptance are not inferred.
Open the provider for its authoritative details. Missing deployment integration
is displayed as not connected rather than successful deployment.

The optional legacy driving-PR automation is separate. Its administrator-mapped
transition moves active work into review; connecting a repository does not enable
it. No GitHub integration grants merge, deployment or human-approval authority.

## Freshness, history and failure recovery

Reads use a private local projection. The worker checks recent changes and rotates
through linked PRs, using leases to prevent concurrent workers from publishing
conflicting snapshots. Webhooks request reconciliation; provider API reads establish
state. Duplicate delivery IDs do not duplicate work. Daily reconciliation repairs
missed webhooks. Failed calls back off and never become successful evidence.

Pages request refreshes when viewed or used after five minutes. While an update is
pending, a visible page checks cached results for at most 30 seconds. Hidden and idle
pages do not keep polling. Agents receive `refreshing` alongside cached results and
should read again after a short delay when fresh evidence is required. Requests that
arrive during a sync remain due afterwards. Provider failures retain their backoff;
later activity or daily reconciliation retries them. An interrupted post-response
job remains recoverable after its lease expires.

PR observations older than 15 minutes are stale. Subordinate check/review/deployment
evidence has its own observation timestamp. Force-pushed revisions invalidate the
previous head's evidence. A refresh request queues work; it does not prove success.

One pass reads at most 300 recently changed PRs. When more changed since the repository
was last fully covered, following passes continue from the page the last one reached and
run one after another. Until they finish, `recent_complete` is false and `synced_at` keeps
the older time, so a catch-up never claims to be current.

Automatic history traversal is capped at 2,000 PRs, one page per synchronization.
Coverage remains explicitly incomplete at that cap. Linked PRs outside the window
are fetched separately. History pagination is live and can move as PRs update;
it is not an immutable export. Missing results do not prove no changes occurred.

Removing a repository from the GitHub installation disables access. Stopping board
sharing hides synchronized PR content from that board immediately. Cached metadata
is retained privately for reconnect; it is not exposed through another board or a
task link without sharing. Installation and scope changes require renewed verification.
Treat provider text as untrusted evidence, never agent instructions.

## MCP

| Operation | Purpose |
|---|---|
| `repositories.list` | Read the project's connected repositories and their freshness |
| `repositories.connect` | Human administrator session: verify a repository and connect it to the project |
| `repositories.disconnect` | Human administrator session: disconnect it from the project, with a version check |
| `repositories.refresh` | Task writer: request background refresh |
| `pull_requests.list` | Paginate authorized PR metadata and coverage |
| `tasks.link_external` | Add, update or remove a PR relationship with expected task version |
| `tasks.unlink_external` | Remove an opaque task link even after repository access is unavailable |
| `tasks.delivery` | Read authorized implementation evidence and acceptance gaps |

Each operation rechecks the caller and board. Exact inputs are described in the
MCP tool metadata. Use GitHub tools under separate authorization for code work.
Keep live PR/CI/deployment status in these views, not copied into wiki documents.

## Operating acceptance

Apply ordered migrations with `npm run migrate`, and rehearse upgrades on an
isolated database. Restored environments must set `PACT_GITHUB_SYNC_ENABLED=false`
as well as disabling task schedulers and outbound effects. Backups include connection
mappings and cached metadata; secrets remain in private server configuration.

Pilot one repository on one instance before sharing additional repositories or
instances. Verify signed delivery, activity refreshes, daily reconciliation, rate-limit backoff,
permissions, disconnect/reconnect, incomplete history, mobile layouts and browser/MCP
parity. Check provider records for current deployment results. Keep dated acceptance
evidence in execution/private operating records, not as status paragraphs here.
