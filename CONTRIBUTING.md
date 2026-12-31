# Contributing to PACT

Thanks for helping. PACT (Project Agent Context Tracker) is a self-hosted workspace where a team's people and AI agents share project knowledge, decisions and tasks. This page covers how to propose a change and what a pull request needs before it can merge.

## Before you start

- **Bugs and small fixes:** open a pull request directly, or an issue first if you want to check the approach.
- **New behavior:** open an issue describing the problem and the change first. PACT's rules about who may approve what are deliberate, so changes to permissions, approvals or storage need agreement before code.
- **Security problems:** do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Set up

Follow the [quick start](README.md#quick-start). You need Node.js from [`.nvmrc`](.nvmrc), npm and Docker. Work against a local, isolated database: never point a development checkout at a live instance.

## Make the change

- Use a topic branch and keep each pull request to one change.
- Read [AGENTS.md](AGENTS.md). It is written for coding agents but applies to everyone: one codebase for every instance, project-specific settings live in configuration rather than code, and browser and MCP operations share the same authorization and validation.
- Never commit secrets, `.env` files, database exports, build output or anyone's private project content. Use the synthetic fixtures for tests.
- A change to shipped behavior, an API, permissions, storage or deployment configuration needs a release entry. See the [release and changelog standard](docs/RELEASE-POLICY.md).
- Add or change a database migration only as a new numbered file. Applied migrations are checksummed and must never be edited.

## Check it

```sh
npm run lint
npm run check
npm run build
```

Database tests need `PACT_TEST_DATABASE_URL` pointing at a migrated local database whose name ends in `_test`. Without it they are skipped, so set it before you call a change tested. Browser tests (`npm run test:browser`) need the synthetic fixture; see [verification](docs/VERIFICATION.md). CI runs everything on each pull request.

## Sign off your commits

PACT uses the [Developer Certificate of Origin](https://developercertificate.org/) rather than a contributor license agreement. Add a `Signed-off-by` line to every commit to certify you wrote the change or have the right to submit it under the project's license:

```sh
git commit -s -m "Explain what changed"
```

The sign-off must use your real name and an email address you control. GitHub's private `users.noreply.github.com` address for your account is fine.

## License

PACT is licensed under the [GNU Affero General Public License v3.0](LICENSE). By contributing, you agree your contribution is licensed under the same terms.

## Conduct

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
