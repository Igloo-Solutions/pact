# Security

## Report a vulnerability

Please do not open a public issue. Open the **Security** tab of this repository and choose **Report a vulnerability**, or write to [hello@pactcontext.com](mailto:hello@pactcontext.com) if you cannot use GitHub. Say which version you run, what an attacker could do and how to reproduce it. Leave out real credentials and private project content.

Fixes ship in a new version with a changelog entry. Only the latest version is supported, so upgrade before reporting if you can.

## How PACT protects a project

PACT uses a private instance per project. Pages, account and content APIs, globals and artifacts require an active user; scoped MCP keys require an active sponsor and current grants. Member roles and section grants are admin-only. Authentication is PACT's own: PBKDF2-SHA256 password hashes, HS256 session tokens that travel only in an HTTP-only cookie backed by a server-side session row with a 90-day limit, one-hour recovery tokens stored as a hash, limits on repeated wrong passwords that hold back the caller rather than the account, and administrator-only member administration at `/admin/members` and `POST /api/admin`. Agents cannot administer members or change key permissions. Task mutations use shared authorization, validation, expected versions, receipts and transactions. A separate, explicitly delegated `wiki:approve` grant lets a key record only its named sponsor's approval or objection through MCP. Only the sponsor can enable delegation; administrators may remove it. Current revisions and every required human reviewer still govern application. Votes retain the sponsor, credential and agent in immutable application evidence, and permission removal, revocation and disablement block later calls, including receipt replays.

Stored Markdown is sanitized. HTML artifacts run in a restricted sandbox with no same-origin privilege or network connections. URLs are restricted to HTTP(S); CSV exports guard formula interpretation. Runtime errors return safe codes and correlation IDs. Secrets, database exports and customer source corpora are excluded from Git and container context.

Inbound email is accepted only at a signed endpoint that is off by default. The forwarder's shared secret is server-only configuration, verified by constant-time HMAC over a timestamp and the exact body, and grants nothing but submission: it is not an API key and reads no data. PACT stores no mailbox credential. Message content is untrusted: it is kept as plain text, HTML is reduced to text, handles in it are never resolved or notified, attachments follow the task attachment rules, and automated mail, bounces, list mail and the instance's own notifications are screened out. PACT does not verify who sent an email; see the [inbound email guide](docs/INBOUND-EMAIL.md#security).

POC files are immutable private objects. Complete ZIP uploads reject unsafe paths, links and oversized expansion. Previews use one-hour bearer links scoped to a single version, with live account/key/board checks. Same-origin previews are sandboxed. With a dedicated preview origin, previews can use that origin's browser storage and share it with other prototypes on the same origin; their CSP still blocks network requests. Redact preview URL paths in access logs; a link remains usable after session logout until expiry unless its account or key is disabled. No upload executes server code or approves wiki content.

## Checks

CI scans the Git history for secrets, dependencies for known advisories and the runtime image for high and critical vulnerabilities on every pull request. Before putting a release into service, run the [verification workflow](docs/VERIFICATION.md) and verify hosted origin, session, reset email, key revocation and backup behavior. These checks are not a security certification.
