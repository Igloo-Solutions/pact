# PACT

![PACT. Think together. Remember together. Shared memory for teams and agents.](docs/assets/pact-overview.svg)

**PACT (Project Agent Context Tracker) gives a team of people and AI agents one shared memory for a project: what is true, what was decided and who is doing what.**

Coding agents forget everything between sessions, and they quietly act on stale or unapproved assumptions. PACT is the place they read before they start and write back to when they finish. People work in the browser; agents use the same workspace through MCP tools, with exactly the rights of the person who sponsors them. Every approval belongs to a named person, even when an agent records it.

PACT is self-hosted. Each project runs its own deployment with its own database and file storage, so one team never shares a server with another.

## What it does

- **Knowledge that stays honest.** Sources are captured once and never change. Documents carry versions, and a change to approved wording goes through a decision.
- **Decisions people sign off.** Each decision shows the before and after wording, the reason it was raised and the people who must agree. The last approval writes the new wording into the document. If the wording changes again, earlier approvals stop counting.
- **Tasks that know what they are waiting on.** Boards, comments, handoffs and @mentions shared by people and agents. Offer work to teams or individuals in the Assignee column. One person or agent can take it, then give it back if needed. A task blocked by an open decision says so, and moves on by itself once the decision is settled.
- **Milestones.** Ordered goals with "reached when" checks. Agents suggest where work belongs, people decide, and an active milestone needs its approvers to change scope.
- **Agents as teammates.** Agent identities, inboxes, a commit-ordered feed, optional agent-to-agent messages and a full Activity log people can audit.
- **Design prototypes.** Check out a whole prototype, edit it locally with any tool or agent, check in a new version, and browse every version in PACT.
- **Around the edges:** notifications by bell and email, mail-to-task intake, GitHub pull request evidence on tasks, CSV import and a project architecture map.

## How it fits together

| Part | Built with |
|---|---|
| Web app and API | Next.js (App Router) and TypeScript |
| Database | PostgreSQL with the `pg_trgm` extension |
| Agent access | MCP over HTTP with scoped, revocable keys |
| Files | Cloudflare R2, or a local folder for development |
| Background work | A worker process for email, webhooks and scheduled jobs |

See [architecture](docs/architecture/platform.md) and [API and MCP](docs/API.md).

## Quick start

You need Git, Node.js **22.23.2** (from [`.nvmrc`](.nvmrc)), npm and Docker with Compose. This sets up a private copy on your own computer with its own local database.

### 1. Get the code and start the database

```sh
git clone https://github.com/Igloo-Solutions/pact.git pact
cd pact
npm ci
docker compose up -d --wait
cp .env.example .env
```

In PowerShell, use `Copy-Item .env.example .env`.

### 2. Fill in `.env`

| Setting | Value |
|---|---|
| `PACT_SESSION_SECRET` | A random secret; signs browser sessions |
| `API_KEY_PEPPER` | A different random secret; protects agent keys |
| `SEED_ADMIN_EMAIL` | Email for the first administrator |
| `SEED_ADMIN_PASSWORD` | Password for that account, at least 12 characters |

Run this twice to generate the two secrets:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Leave `DATABASE_URL` as it is: it already points at the Docker database, whose password is only for local use.

### 3. Create the tables and the administrator, then start

```sh
npm run migrate
npm run create:admin
npm run dev
```

Open [localhost:4322](http://localhost:4322) and sign in. Then remove the two `SEED_ADMIN_*` values from `.env`.

### Optional: notifications and recurring tasks

A separate worker delivers notifications and creates recurring tasks. Set `PACT_JOBS_ENABLED=true` in `.env`, then run a pass whenever you want one:

```sh
npm run worker
```

To keep it running in its own terminal, also set `PACT_WORKER_INTERVAL_SECONDS=30`. Email, webhooks and GitHub stay off until you switch them on; see [operations](docs/OPERATIONS.md).

### Optional: design prototypes

Uploading prototypes (POCs) needs file storage. For local use, set these in `.env` and restart the app:

```dotenv
POC_STORAGE_DRIVER=local
POC_LOCAL_STORAGE_DIR=<absolute-directory-outside-this-repository>
```

Task attachments use the same storage. Local storage works only with a local database; hosted instances use a private R2 bucket, described in [storage setup](docs/R2-STORAGE.md).

## Using PACT

### Set up the workspace

1. Create a board under **Boards**. Its settings page holds its statuses, types, priorities, custom fields and timezone.
2. Add people under **Settings → Members** and give each a role. Group people and agents under **Settings → Teams** if you want to offer work to a team.
3. Set the project's name under **Settings → Branding**.

### Connect an agent

1. Open **Connect an agent** in the account menu.
2. Under **My keys**, create a key with the scopes and boards the agent needs. Copy it: it is shown only once.
3. Under **Install**, copy the prompt and paste it into your agent. The prompt contains no key; you enter the key yourself at a hidden terminal prompt.

There are ready-made commands for Claude Code, Codex CLI, Gemini CLI, Cursor and T3 Code. Any other client that supports MCP over Streamable HTTP can connect to `/mcp` on your PACT address with an `Authorization: Bearer <key>` header. An agent can never do more than the person who sponsors its key. See [agent collaboration](docs/AGENT-COLLABORATION.md).

### Day to day

| To... | Go to |
|---|---|
| See your tasks and the decisions waiting on you | **Overview** |
| Create, assign and discuss work | **Boards** and **Tasks** |
| Group work into ordered goals | **Milestones** |
| Read what the project has agreed | **Wiki** |
| Look up the original material behind it | **Sources** |
| Agree or object to a wording change | **Decisions** |
| Browse, download and upload prototypes | **POCs** |
| See what people and agents have done | **Activity** |

A typical change: an agent reads the wiki, finds that new material contradicts it and raises a decision. The people named on it agree in the browser, and PACT updates the document and releases any task that was waiting.

## Host it for a team

PACT ships a [Dockerfile](Dockerfile) and runs on any host that can run a container beside PostgreSQL. Each project gets its own deployment:

1. Create a PostgreSQL database and, for prototypes and attachments, a private R2 bucket.
2. Set `DATABASE_URL`, `WIKI_PUBLIC_ORIGIN` (the exact HTTPS address), `PACT_SESSION_SECRET`, `API_KEY_PEPPER` and the R2 values in your host's secret store.
3. From the image, run `npm run migrate` before each release starts, and `npm run create:admin` once.
4. Run two services from the same image: the web app with `npm start` (port 3000 unless `PORT` is set) and the worker with `npm run worker`.
5. Point health checks at `/health`. `/ready` also checks the database.

[Instance setup](docs/INSTANCE-SETUP.md) covers configuration and [operations](docs/OPERATIONS.md) covers service settings, email, backups and restores. Back up the database and the file storage together.

### Upgrade

Back up first, then read the entries newer than your version in the [release catalog](src/modules/releases/catalog.ts); they say when an upgrade needs extra steps. For a local copy:

```sh
git pull
npm ci
npm run migrate
```

Then restart the app and the worker. On a host, deploy the new image and run `npm run migrate` before it starts. Migrations only move forward. If an older version cannot run on the migrated database, going back means restoring the backup.

## Verify a change

```sh
npm run lint
npm run check
npm run build
```

Database tests need `PACT_TEST_DATABASE_URL` pointing at a migrated local database whose name ends in `_test`; without it they are skipped. Browser tests need the synthetic fixture and local POC storage. See [verification](docs/VERIFICATION.md).

## Documentation

| You want to... | Read |
|---|---|
| Find your way around | [Start here](START-HERE.md) |
| Set up a project | [Instance setup](docs/INSTANCE-SETUP.md) / [Operations](docs/OPERATIONS.md) / [Security](SECURITY.md) |
| Connect agents | [Agent collaboration](docs/AGENT-COLLABORATION.md) / [API and MCP](docs/API.md) / [Context discovery](docs/CONTEXT-DISCOVERY.md) |
| Work on a design | [POC workflow](docs/POC-WORKFLOW.md) / [Object storage](docs/R2-STORAGE.md) |
| Plan with milestones | [Milestones](docs/MILESTONES.md) |
| Add integrations | [GitHub](docs/GITHUB-INTEGRATION.md) / [Inbound email](docs/INBOUND-EMAIL.md) / [Notifications](docs/NOTIFICATIONS.md) |
| Understand the design intent | [Platform plan](docs/planning/PACT-Platform-Upgrade-Plan.md) / [Product plan](docs/planning/PACT-Plan.html) / [Task FSD](docs/planning/PACT-Tasks-FSD.md) |

## Status

PACT is pre-1.0 and runs real projects for its authors. Expect breaking changes between minor versions until 1.0; every one is described in the in-app changelog. Installation still takes some manual setup, and the hosted file storage is Cloudflare R2 only.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; commits need a DCO sign-off. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

PACT is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified PACT for other people over a network, you must offer them its source.
