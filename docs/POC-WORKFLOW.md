# POC checkout and check-in

A POC is a design prototype: a whole folder of files that a person or agent checks out, edits locally and checks in as a new version. POCs are flexible working material and need no approval. Agreed wiki documents keep their own review rules.

## Everyday workflow

For a new POC, create an entry in PACT, work locally with your agent, and check in the complete project when ready. For an existing POC, check out the current complete ZIP, extract it into a new local folder, edit locally, and check in a complete new ZIP. No PACT development server is needed on the designer's computer. Plain HTML can be opened locally; a framework project may require its own local tooling.

Open **POCs** in PACT to browse prototypes by live thumbnail, click through every page of a version at desktop, tablet or phone width, upload full ZIPs and download any version. **Open in new window** opens the prototype itself, with no PACT chrome around it, at the preview address. The ZIP must contain project files at its root, not an extra enclosing folder. A new entry starts at version 0. Every successful check-in produces an immutable numbered version. No PR, exclusive lock, human approval or wiki-alignment gate is required for a routine check-in.

PACT never changes a POC's content. It stores every uploaded file byte for byte, shows it as is, and adds nothing: no index page, manifest or metadata file. Upload only the project's own files. A download contains exactly the checked-in files; its version is in the `X-PACT-Revision` response header and the file name. Check in with `base` set to the version you started from, and do not change the base to bypass a conflict. If another person checks in first, your check-in fails without replacing their version. Download the new version, reconcile the files locally, then check in from that base. Old versions remain downloadable. A historical checkout deliberately keeps its historical base; it cannot overwrite the latest version silently.

POCs do not become approved requirements when saved. An agent can consult readable wiki records and suggest misalignments on request, but those suggestions do not block editing or upload. To choose a design for implementation, reference its fixed POC ID and version in the applicable task or reviewed record. A check-in never changes the selected reference or casts human approval. There is no new automatic alignment checker or design-approval engine in this change.

## Agent and MCP instructions

Use `pocs.list` to find POCs and permitted boards, `pocs.get` for metadata/history, `pocs.create` for a new entry, `pocs.update` to change an entry's title or description, and `pocs.checkout` for the exact revision and authenticated download path. These are metadata operations. Do not edit individual files, transmit ZIP bytes, or send base64 archives through MCP.

A POC's title and description are editable metadata, separate from its files. People with board write access use **Edit details** on the POC page; agents call `pocs.update` with `pocId`, `expectedMetadataVersion` (the `metadata_version` read from `pocs.get` or `pocs.list`), a new `title`, `description` or both, and an `idempotencyKey`. It needs the same `pocs:write` grant and board as a check-in, and an archived board refuses it. An edit never changes files, versions or `current_revision`. A stale `expectedMetadataVersion` fails with `VERSION_CONFLICT`; read the POC again and reapply the edit. Each edit that changes something records a `pocs.update` event in the board's activity naming the changed fields, without their text.

Transfer whole bundles over ordinary authenticated HTTP using the same PACT key. The key requires `pocs:read` for metadata/downloads and `pocs:write` for creation/check-in, plus the applicable board allowlist. The server checks current grants, revocation and the active sponsor. Designers and agents never receive R2 credentials.

| HTTP operation | Contract |
|---|---|
| GET `/api/pocs/{id}/versions/{revision}/archive` | Private ZIP of exactly the checked-in files, with `X-PACT-POC` and `X-PACT-Revision` headers; rechecks access on every download |
| POST `/api/pocs/{id}/checkin` | Body is `application/zip`; `Idempotency-Key` header required; query `summary`, `base`, and optional `entrypoint` |
| POST `/api/pocs/{id}/versions/{revision}/preview` | Issue a one-hour, read-only preview link for one version; optional `page` |
| GET `/api/poc-preview/{token}/{path}` | Read an asset in that version after token and current access validation; served from `POC_PREVIEW_ORIGIN` when one is configured |
| GET `/api/pocs/{id}/versions/{revision}/files/{path}` | Authenticated individual asset read; never a file-edit API |

`pocs.create` and `pocs.checkout` return a `checkin` field that states this contract for the POC in hand, so a connecting agent reads it from PACT rather than guessing.

A check-in is one request. One POC holds a whole project, however many pages.

```sh
curl -X POST "$PACT_URL/api/pocs/<poc-uuid>/checkin?base=0&summary=Initial%20prototype" \
  -H "Authorization: Bearer $PACT_API_KEY" \
  -H "Content-Type: application/zip" \
  -H "Idempotency-Key: <unique string>" \
  --data-binary @poc.zip
```

The body is the raw ZIP. A multipart or form upload is refused with 415, and `curl -d` corrupts binary data. `summary`, `base` and `entrypoint` are query fields; `Idempotency-Key` is a header. Entry names must use forward slashes: ZIPs from PowerShell `Compress-Archive` or .NET Framework store backslashes and are refused, so build with 7-Zip, `tar -a`, `zip` or the helper below. A 413 is a size limit, and a 422 names the rule the ZIP broke.

Use `base=0` for a new project and the version you started from for an existing one. A ZIP from an older PACT download may still carry `.pact-checkout.json`; it is read for its base and never stored. `entrypoint` names the page a viewer opens first, such as `dist/app.html`. Without it PACT opens `index.html` if the project has one, otherwise its shallowest HTML file; every HTML file stays reachable from the page list. An empty `entrypoint` stores a source-only project without a runnable preview. Exact request retries reuse the same idempotency key; altered contents require a new key. Retried requests still require current authorization. Credentials belong in the user's secret environment, not commands checked into the POC.

## Storage capacity

`POC_RETAINED_BYTES_LIMIT` defaults to 10 GiB of expanded file bytes across every
retained version in the instance. Repeated files count in each version, even when
physical storage deduplicates them. Check-ins recheck this budget under a shared
database lock before committing, so concurrent uploads cannot exceed it. Exact
successful retries and historical reads still work when the budget is full.
Set an appropriate limit before upgrading an instance with a larger history.

`POC_TRANSFER_CONCURRENCY` defaults to four concurrent file transfers per bundle
and accepts 1-16. Hosted transfers reuse the R2 client and its connection pool.
Transfers preserve archive order and checksums; a failed batch drains active work
before returning its error.

Run `npm run inventory:poc-storage` from a private operating environment to compare
physical object bytes with retained-version accounting. It reads storage in pages
and checks references in batches, prints counts and at most 1,000 unreferenced
hashes older than 24 hours, and never deletes anything. It requires R2 object-list
permission. This advisory report is not an atomic snapshot or checksum verifier.
Failed commits or competing check-ins can leave unreferenced objects. Stop
check-ins and recheck every retained-version reference before any separately
authorized cleanup; never delete objects solely from this report. A physical
bucket quota/alert remains an operator control.

## Optional local helper

The repository provides `npm run poc`. It runs as a client only and does not start PACT, access its database or load its server `.env`. Set `PACT_URL` to the PACT origin and `PACT_API_KEY` through your local secret environment. The helper accepts HTTPS, or loopback HTTP for local testing, and refuses redirects carrying credentials.

```sh
npm run poc -- create --board <board-uuid> --title "Intake flow"
npm run poc -- checkin --directory ./intake --id <poc-uuid> --base 0 --summary "Initial prototype"
npm run poc -- checkout --id <poc-uuid> --directory ./intake-next
# Edit the checked-out project locally with your agent.
npm run poc -- checkin --directory ./intake-next --summary "Simplify the intake form"
```

Use `--revision` to download an older version and `--entrypoint none` for source-only check-in. Checkout refuses to overwrite a nonempty folder. The helper keeps its own `.pact-checkout.json` in the local folder and never uploads it. It excludes credentials, `.git`, `.next` and `node_modules`. It preserves lockfiles and permits built static assets such as `dist`. Review your bundle for embedded secrets and customer material that should not be in a prototype; filename checks are not a content secret scanner. The helper retains an idempotency key for retrying the same failed upload and updates checkout metadata after success.

## Showing a POC in a wiki document

Put a pinned POC link alone on its own line of a document's markdown:

```md
[Intake prototype](/pocs?poc=<poc-uuid>&version=3)
[Home page](/pocs?poc=<poc-uuid>&version=3&page=pages/home.html)
```

The document shows a card with the label, the version and a Show preview button. The preview is the same private sandbox the POCs page uses, issued for the reader when they ask for it, so a reader without access to the POC's board sees a notice and no content. `page` opens one HTML file of a multi-page POC instead of its entrypoint. The version is required: a document cites a fixed design, and a later check-in never changes what the document shows. Update the link deliberately to adopt a newer version. A link without a version, or inside a sentence, stays an ordinary link that opens the POC on the POCs page. Nothing is copied or deployed; the embed reads the stored version.

## Storage and previews

PostgreSQL stores POC metadata and immutable file manifests. R2 stores file bytes under SHA-256 object keys. Unchanged content is shared within that deployment's bucket. The database never contains ZIPs or file bodies. Downloads reconstruct the full ZIP from the selected manifest. Files upload before the database transaction exposes a new head; a failed check-in can leave unreferenced objects, but cannot expose a partial version.

Use a private bucket per deployment/environment. No public R2 URLs or bucket CORS are required because PACT authenticates and proxies transfers. R2 readiness and setup are documented in [R2 storage](R2-STORAGE.md). Local testing uses an explicit filesystem driver outside the repository and requires a loopback database.

Preview links are bearer credentials valid for one hour and one POC version. The fixed lifetime limits access if a link is copied or forwarded; navigating or refreshing does not extend it. Opening one in a new window strips the opener, so the prototype cannot reach the PACT tab. Do not share or log the temporary URL; redact `/api/poc-preview/*` paths in hosting access logs. Signing uses the server session secret with a separate purpose prefix. Each asset request rechecks the user, key, agent identity and board grants. A session logout does not revoke an already issued link before expiry; disabling the user or agent, or revoking its key does.

Use **Copy PACT link** in the viewer or wiki embed to share or bookmark a permanent link to the selected version and page. It carries no preview credential, does not itself grant access, and each recipient signs in with their own account. Even versions beyond the first page of history can be opened by their pinned links.

An expired top-level preview shows a phone-friendly recovery page with **Reopen in PACT**, preserving its verified version and requested page. PACT checks the viewer's current access before issuing another preview. An embedded preview directs the viewer to the existing **Reload** or **Reload preview** control above it; its sandbox still prevents opening other windows. Invalid or revoked links show a generic recovery page without revealing private content. Asset requests and API clients retain structured JSON errors and their original HTTP status. Recovery responses are not cached and do not forward preview credentials. Already-issued agent links from before the identity fix must be reopened to receive the corrected token.

Set `POC_PREVIEW_ORIGIN` to a second hostname pointing at the same deployment, such as the platform-issued `*.up.railway.app` address. Previews are then served only there, and that hostname serves nothing else: every other path answers 404, so no PACT page, login or cookie exists on it. A prototype gets an ordinary origin of its own, so `localStorage`, `sessionStorage` and cookies work and state survives between its pages. It still cannot reach PACT: the session cookie is host-only to `WIKI_PUBLIC_ORIGIN`, the content policy forbids network requests, and access is decided by the signed link.

Without `POC_PREVIEW_ORIGIN`, previews stay on PACT's own origin inside a sandbox, where scripts and styles run but browser storage is refused and a prototype that saves state shows its own fallback. Either way PACT serves the checked-in bytes unchanged, never patching prototype code, and the preview cannot call PACT APIs, submit forms or run server processes. External services and CDN assets are blocked. Browser ES modules requiring cross-origin credentials are unsupported in this initial sandbox; use a bundled classic-script static output or source-only storage. No npm scripts, package installation or arbitrary server code run on check-in.

Current limits are 25 MiB per uploaded/downloadable ZIP, 100 MiB expanded, 25 MiB per file and 2,000 files. ZIP validation rejects traversal, symlinks/special entries, encryption, case collisions, unsafe Windows paths and common secret/dependency paths. These are transfer and execution boundaries, not design review rules.

All checked-in versions are retained. Automatic deletion, storage quotas across an instance, archive/folder management, Git synchronization and hosted development workspaces are not included. Plan retention before a large rollout. Do not apply an age-based deletion rule to `poc-files/`: an old object can still belong to the latest or a selected version. Any future garbage collector must preserve every referenced object, use a grace period for in-flight check-ins, and reconcile failed-upload objects against database manifests.
