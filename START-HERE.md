# Start here

PACT is a reusable private project workspace. One maintained codebase supports independent deployments with their own database, file storage, branding, members and integrations. Start with an empty instance or deliberately migrate existing knowledge and tasks.

## Choose your path

- Look around with a made-up project: [try it in one command](README.md#try-it-in-one-command).
- Run the application: [README quick start](README.md#quick-start).
- See every guide in one list: [documentation](docs/README.md).
- Find applicable requirements, explore impact or use discovery through MCP: [context discovery](docs/CONTEXT-DISCOVERY.md). The wiki guide is at `/context-guide`.
- Let agents and people hand off, mention each other and stay auditable on tasks: [agent collaboration](docs/AGENT-COLLABORATION.md). The audit view is at `/activity`.
- Follow personal updates through the bell and inbox: [notifications](docs/NOTIFICATIONS.md). Settings are at `/account/notifications`.
- Prepare product versions and release notices: [release and changelog standard](docs/RELEASE-POLICY.md). Members read the changelog at `/changelog`.
- Record what the project is built from, where it runs and how it connects: [the architecture map](docs/ARCHITECTURE-MAP.md). The page is at `/architecture`.
- Connect project repositories: [GitHub integration](docs/GITHUB-INTEGRATION.md).
- Turn mail to a shared address into tasks: [inbound email](docs/INBOUND-EMAIL.md). Settings are at `/admin/inbound-email`.
- Configure a project: [instance setup](docs/INSTANCE-SETUP.md).
- Contribute: [CONTRIBUTING.md](CONTRIBUTING.md), then open issues and pull requests for current work.
- Edit a design: [POC workflow](docs/POC-WORKFLOW.md) and [private storage setup](docs/R2-STORAGE.md).
- Run an instance for a team: [operations](docs/OPERATIONS.md) and [verification](docs/VERIFICATION.md).

Follow [AGENTS.md](AGENTS.md) for repository constraints and task-specific planning references. Load the plans relevant to the behavior being changed.

## What exists today

The platform supports private knowledge, reviewed decisions, tasks, milestones, agent identities,
inboxes, mentions, a commit-ordered board feed, Activity history and whole-project POC editing.
The [audit checklist](docs/AUDIT-REMEDIATION.md) describes controls and operating acceptance
requirements. Check issues, pull requests and CI directly for live status; do not copy it into
wiki pages or runbooks.

This repository establishes no live knowledge endpoint. Instance endpoints and approval policies
belong in private configuration and the instance database.

## Setting up an instance

1. Choose a clean installation or an explicitly scoped migration using [instance setup](docs/INSTANCE-SETUP.md).
2. Name the technical and operating owners for that instance.
3. Provision isolated hosting and private storage, then verify login, email, keys, previews and recovery of both database and files.
4. If importing existing work, inventory the authorized sources, review mappings and preserve full history and provenance. Rehearse with outbound effects disabled.

New platform work uses topic branches and reviewed PRs. A repository merge is not a production deployment. Planning documents and synthetic fixtures do not establish approved project knowledge.
