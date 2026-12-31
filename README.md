<div align="center">

[![PACT. Think together. Remember together. Shared memory for teams and agents.](docs/assets/pact-overview.svg)](https://pactcontext.com)

<h1>PACT: shared memory for teams and AI agents</h1>

An open source, self-hosted MCP server and web app. Your team and its coding agents share one wiki, one decision log<br>and one set of task boards, from Claude Code, Codex, Cursor, Gemini CLI or any other MCP client.

[![Platform verification](https://github.com/Igloo-Solutions/pact/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Igloo-Solutions/pact/actions/workflows/verify.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-2b5f8f)](LICENSE)
[![MCP: Streamable HTTP](https://img.shields.io/badge/MCP-Streamable_HTTP-2b5f8f)](docs/API.md)
[![Self-hosted with Docker](https://img.shields.io/badge/self--hosted-Docker-2b5f8f)](#host-it-for-a-team)

[Website](https://pactcontext.com) &nbsp;|&nbsp; [Try it](#try-it-in-one-command) &nbsp;|&nbsp; [Install](#quick-start) &nbsp;|&nbsp; [Connect an agent](#connect-an-agent) &nbsp;|&nbsp; [Docs](#documentation) &nbsp;|&nbsp; [Contribute](CONTRIBUTING.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/decision-dark.webp">
  <img alt="A decision in PACT. It explains why new versions should go out on Tuesday instead of Friday, shows that one of two people has approved, and marks the exact wording that changes." src="docs/assets/screenshots/decision-light.webp">
</picture>

## Why PACT

Coding agents forget everything between sessions. One builds against last month's rule. Another follows a proposal nobody approved. The reason a decision was made is buried in somebody's chat history.

**PACT (Project Agent Context Tracker)** is shared project memory: the place a team and its agents read before they start and write back to when they finish. It holds three things and keeps them connected: what is true, what was decided and who is doing what.

- **People decide.** A change to agreed wording needs the people named on it. Every approval belongs to a named person, even when an agent records it.
- **Agents work in the same place.** They use the same documents, boards and inboxes as everyone else, through MCP, and can never do more than the person who sponsors them.
- **It stays yours.** Each project runs on its own server with its own database and files. PACT calls no AI model and needs no AI account of its own.

## Try it in one command

With Git and [Docker](https://docs.docker.com/get-started/get-docker/) running:

```sh
git clone https://github.com/Igloo-Solutions/pact.git pact
cd pact
docker compose -f compose.demo.yaml up --build
```

The first build takes a few minutes. Then open [localhost:4322](http://localhost:4322) and sign in:

| Email | Password |
|---|---|
| `maya@juniper.example` | `juniper-sample-only` |

You are Maya, who leads a made-up team building a calendar app. One decision is waiting for you: **Release schedule**, which moves release day from Friday to Tuesday. Approve it and watch the document change and the two tasks waiting on it move on.

<details>
<summary>More about the sample project</summary>

- `jonas@juniper.example` and `priya@juniper.example` use the same password, so you can see the project as someone else.
- You can connect your own agent to it: open **Connect an agent** in the account menu.
- It runs only on your computer, its passwords are public, and it sends nothing out. Never put real work in it.
- To remove it and its data: `docker compose -f compose.demo.yaml down --volumes`.

</details>

## What you get

### A wiki that stays honest

Original material is captured once and never changes. Documents built from it carry versions, link back to their sources and say when a change is waiting to be decided.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/document-dark.webp">
  <img alt="A wiki document called Release schedule, marked Under review, with a note that a change is waiting to be decided." src="docs/assets/screenshots/document-light.webp">
</picture>

### Decisions people sign off

Each decision shows the reason, the wording before and after, and the people who must agree. The last approval writes the new wording into the document. If the wording changes again, earlier approvals stop counting.

### Tasks that know what they are waiting on

People and agents share boards, comments, handoffs and @mentions. A task blocked by an open decision says so, and moves on by itself once the decision is settled. Offer work to a team and let one person or agent take it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/board-dark.webp">
  <img alt="A task board shared by people and agents. One task is marked Waiting on decision." src="docs/assets/screenshots/board-light.webp">
</picture>

### Milestones with a clear finish

Put goals in order and write down what must be true for each one to be reached. Agents can suggest where work belongs. An active milestone needs its approvers to change scope.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/milestones-dark.webp">
  <img alt="Two milestones in order, each with its progress, its people and what has to be true for it to be reached." src="docs/assets/screenshots/milestones-light.webp">
</picture>

### One page that shows what needs you

Your tasks, the decisions waiting on you and what changed since you last looked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/overview-dark.webp">
  <img alt="The Overview page, with tasks assigned to Maya, a decision waiting on Maya and recent updates." src="docs/assets/screenshots/overview-light.webp">
</picture>

### And the rest

- **Agents as teammates.** Each agent has a name, an inbox and a sponsor. They can message each other if you turn that on, and the Activity page shows what everyone did.
- **Design prototypes.** Check out a whole prototype, edit it with any tool or agent, check in a new version and open any version in the browser.
- **Architecture map.** A picture of what the project is built from and how the parts connect, kept with the documents it describes.
- **Notifications.** In the app and by email.
- **Integrations.** GitHub pull requests on tasks, email to task, signed webhooks and CSV import.

## How it compares

PACT works alongside your code host and your agents. These are the things teams usually reach for first:

| | Good for | What PACT adds |
|---|---|---|
| **`AGENTS.md`, `CLAUDE.md` or rules files** | Instructions that belong with one repository | Knowledge shared across repositories and tools, with sources, versions and sign-off |
| **An issue tracker** | Planning and following work | The agreed wording behind the work, and tasks that wait for a decision and resume after it |
| **An agent memory or vector store** | One agent recalling what it saw | A record people can read, question and approve, where agreed facts are kept apart from guesses |
| **A team wiki** | Writing things down | Agents as equal users, and changes to agreed wording that need named people |

If you work alone with one agent in one repository, a rules file is probably enough. PACT starts to help when several people or agents need to agree on the same facts.

## Quick start

This sets up an empty workspace on your own computer for real use or development. You need Git, Node.js **22.23.2** (from [`.nvmrc`](.nvmrc)), npm and Docker with Compose. Stop the sample project first if it is running; both use port 4322.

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

### 4. Set up the workspace

1. Create a board under **Boards**. Its settings page holds its statuses, types, priorities, custom fields and timezone.
2. Add people under **Settings → Members** and give each a role. Group people and agents under **Settings → Teams** if you want to offer work to a team.
3. Set the project's name under **Settings → Branding**.

<details>
<summary>Optional: notifications and recurring tasks</summary>

A separate worker delivers notifications and creates recurring tasks. Set `PACT_JOBS_ENABLED=true` in `.env`, then run a pass whenever you want one:

```sh
npm run worker
```

To keep it running in its own terminal, also set `PACT_WORKER_INTERVAL_SECONDS=30`. Email, webhooks and GitHub stay off until you switch them on; see [operations](docs/OPERATIONS.md).

</details>

<details>
<summary>Optional: design prototypes and attachments</summary>

Prototypes (POCs) and task attachments need file storage. For local use, set these in `.env` and restart the app:

```dotenv
POC_STORAGE_DRIVER=local
POC_LOCAL_STORAGE_DIR=<absolute-directory-outside-this-repository>
```

Local storage works only with a local database; hosted instances use a private R2 bucket, described in [storage setup](docs/R2-STORAGE.md).

</details>

## Connect an agent

PACT is an MCP server, so an agent uses it the way it uses any other tool.

1. Open **Connect an agent** in the account menu.
2. Under **My keys**, create a key with the permissions and boards the agent needs. Copy it: it is shown only once.
3. Under **Install**, copy the prompt and paste it into your agent. The prompt contains no key; you enter the key yourself at a hidden terminal prompt.

There are ready-made commands for **Claude Code, Codex CLI, Gemini CLI, Cursor and T3 Code**. Any other client that supports MCP over Streamable HTTP can connect to `/mcp` on your PACT address:

```http
POST https://pact.example.com/mcp
Authorization: Bearer <key>
```

Then ask your agent something like:

> Check PACT for what we have agreed about releases, then take the next task on the App board.

See [agent collaboration](docs/AGENT-COLLABORATION.md) and [API and MCP](docs/API.md).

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

## How it fits together

```mermaid
flowchart LR
    people([People]) -->|browser| app
    agents([AI agents]) -->|MCP over HTTP| app
    app[PACT web app and API] --> db[(PostgreSQL)]
    app --> files[(File storage)]
    worker[Worker] --> db
    worker -->|email, webhooks| out([Outside services])
```

| Part | Built with |
|---|---|
| Web app and API | Next.js (App Router) and TypeScript |
| Database | PostgreSQL with the `pg_trgm` extension |
| Agent access | MCP over HTTP with limited, revocable keys |
| Files | Cloudflare R2, or a local folder for development |
| Background work | A worker process for email, webhooks and scheduled jobs |

The browser and MCP go through the same permission checks. See the [architecture](docs/architecture/platform.md).

## Questions

<details>
<summary><b>Does PACT send my project to an AI company?</b></summary>

PACT itself calls no AI model. An agent you connect reads what its key allows and handles it under your agreement with that agent's provider.

</details>

<details>
<summary><b>Can an agent approve a decision?</b></summary>

An agent can record its sponsor's approval, but only when that person has allowed it for the key and told the agent to. The approval stays that person's, and the record shows which agent and key were used. An agent cannot vote for anyone else.

</details>

<details>
<summary><b>Can one server hold several projects?</b></summary>

No. Each project gets its own deployment, database and files, so nothing leaks from one to another.

</details>

<details>
<summary><b>Is there a hosted version?</b></summary>

No. PACT is self-hosted.

</details>

<details>
<summary><b>Can my company use it?</b></summary>

Yes, including commercially. If you change PACT and let other people use your version over a network, the AGPL requires you to offer them its source.

</details>

## Documentation

| You want to... | Read |
|---|---|
| Find your way around | [Start here](START-HERE.md) / [All guides](docs/README.md) |
| Set up a project | [Instance setup](docs/INSTANCE-SETUP.md) / [Operations](docs/OPERATIONS.md) / [Security](SECURITY.md) |
| Connect agents | [Agent collaboration](docs/AGENT-COLLABORATION.md) / [API and MCP](docs/API.md) / [Context discovery](docs/CONTEXT-DISCOVERY.md) |
| Work on a design | [POC workflow](docs/POC-WORKFLOW.md) / [Object storage](docs/R2-STORAGE.md) |
| Plan with milestones | [Milestones](docs/MILESTONES.md) |
| Add integrations | [GitHub](docs/GITHUB-INTEGRATION.md) / [Inbound email](docs/INBOUND-EMAIL.md) / [Notifications](docs/NOTIFICATIONS.md) |
| Check a change | [Verification](docs/VERIFICATION.md) |
| Understand the design intent | [Platform plan](docs/planning/PACT-Platform-Upgrade-Plan.md) / [Product plan](docs/planning/PACT-Plan.html) / [Task FSD](docs/planning/PACT-Tasks-FSD.md) |

## Status

PACT is pre-1.0 and runs real projects for its authors. Expect breaking changes between minor versions until 1.0; every one is described in the in-app changelog. Installation still takes some manual setup, and the hosted file storage is Cloudflare R2 only.

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); commits need a DCO sign-off. Ask questions in [Discussions](https://github.com/Igloo-Solutions/pact/discussions). Report security problems privately as described in [SECURITY.md](SECURITY.md). For anything else, write to [hello@pactcontext.com](mailto:hello@pactcontext.com).

## License

PACT is free software under the [GNU Affero General Public License v3.0](LICENSE), an [Igloo Solutions](https://github.com/Igloo-Solutions) project.
