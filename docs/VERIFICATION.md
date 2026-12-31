# Verification

How to check a PACT change and what the automated tests cover. CI runs the same checks on every pull request. Results for a particular revision live in that pull request and its CI run, not in this page.

## Reproduce the checks

Install dependencies and migrate an isolated local database first. For database tests, create a second database named `pact_test`, point `DATABASE_URL` at it for `npm run migrate`, then set `PACT_TEST_DATABASE_URL` to that migrated database for the test command. The test suite rejects remote hosts and database names without `_test`. It retains synthetic rows between runs and uses fresh identifiers.

```sh
npm run check:planning
npm run check
npm audit --audit-level=high
npm run build
```

For the browser fixture, use only local `pact_dev` or a database whose name ends in `_test`. Set `PACT_SYNTHETIC_FIXTURE=true` and a disposable `PACT_FIXTURE_PASSWORD` of at least 12 characters, then run:

```sh
npm run seed:synthetic
npm run test:browser
```

The fixture creates admin/editor/reader accounts at `synthetic.invalid`, a demonstration board and operational tasks. It does not create approved records or human agreement receipts. Reusing the fixture does not reset existing passwords. Browser tests skip explicitly without the password. Outside CI, Playwright starts the local development server if one is unavailable. With `CI=true`, build first: Playwright starts `next start` and requires explicit `POC_ALLOW_LOCAL_PREVIEW=true` for isolated local POC files. Configure `POC_STORAGE_DRIVER=local` and an absolute external `POC_LOCAL_STORAGE_DIR` for the browser suite.

Additional local-only checks:

```sh
npm run verify:platform
npm run benchmark
npm run rehearse:restore
npm run verify:reuse
docker build -t pact:local-review .
```

The [sample project](../README.md#try-it-in-one-command) is separate from this fixture. It fills an empty local database named `pact_demo` with fictional work and is for looking around, not for tests. `compose.demo.yaml` runs it from the runtime image; `npm run seed:demo` does the same against a migrated local database when `PACT_DEMO_PASSWORD` is set.

Inspect these scripts before running them in a new environment. Benchmarking requires the explicit synthetic fixture setting and a running application. Restore/reuse scripts are restricted to the named local Docker container; they retain the created rehearsal databases. Keep jobs and outbound effects off.

## Acceptance coverage

Test names refer to FSD scenarios to show coverage, not to claim every sentence in each scenario is proven.

| Scenarios | Implemented evidence | Remaining acceptance work |
|---|---|---|
| AT-01–05 | Task table, typed schema, custom queries, bulk stale outcomes, keyboard and failed-save browser checks | Representative PM/designer/developer pilot; full screen-reader/mobile workflow and retired-filter UX |
| AT-06–10 | Role/key/board denial, sponsor disable/revocation, receipt replay, concurrent versions, rollback trigger and >200-task pagination tests | Hosted expired-session/cursor matrix and current real-client compatibility |
| AT-11–14 | Comments/history, outbox deduplication, daily digest overlap, calendar views, recurrence overlap/catch-up/DST and archive pause tests | Full notification preference and template-edit browser paths; operating cadence acceptance |
| AT-15–16 | Signed mapping, invalid signature, same/different-delivery replay protection and guarded driving-PR transition | Hosted installation deletion, out-of-order/concurrent delivery matrix and provider retry observation |
| AT-17–19 | Approved pin validation, exact human policies/objection/stale revision tests, one application receipt, separate pending action and scoped-response redaction | Pilot usability acceptance; synthetic browser decision-to-task path and explicit pending-action rebase now tested |
| AT-20–22 | Archive services/history, dry-run import/replay, mapping report, safe URL/date/CSV and unreadable-pin tests | Real legacy parent/custom-field/history reconciliation; archive restore UI acceptance |
| AT-23 | Synthetic full-database restore and repeatable clean install | Production-like prior-release upgrade, customer hash/link reconciliation and hosted restore drill |
| AT-24 | Recorded local 10k/50-field/concurrent HTTP measurement | Repeat on selected hosted resources with representative pilot traffic |
| AT-25 | Browser implementation has no model or paid component dependency | Independent pilot users complete their workflows without admin assistance |
| AT-26–29 | Agent identity/inbox, mentions, commit-ordered feed and signed webhook contracts; Activity page smoke test | Two real agents completing a handoff on a hosted board; SSE through the hosting proxy; a real webhook receiver |
| Product gates A/B/C | Source provenance, exact proposal/base/policy revisions, all named humans, objections and single application transaction | Customer-owned review policy, real reviewer identities and end-to-end pilot acceptance |

## Review scope

Manual review traced session/key authority, private page/API/artifact access, task transactions and SQL queries, approval policy, background effects, import, migration and deployment configuration. Automated checks cover the described fixtures. Legacy rendering was sampled; every inherited component was not manually re-audited. Container operating-system CVEs, live infrastructure permissions, real migration fidelity and external review remain separate checks. No risk acceptance is implied.
