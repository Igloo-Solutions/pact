# Private R2 storage for POCs

Hosted PACT instances keep prototype files and task attachments in a private Cloudflare R2 bucket. Each instance needs its own bucket and credential. For work on your own computer, use [local storage](#local-testing) instead.

## Connect an instance

1. Choose the Cloudflare account and create a private R2 bucket for the specific PACT deployment. Use a separate bucket for testing/restores. Keep both public development URLs and public custom-domain access disabled.
2. Create an R2 S3 credential with **Object Read & Write** limited to that bucket. The running application does not need bucket administration. Store the credential only in the PACT server's secret environment.
3. Configure the variables below and deploy the reviewed application/migrations through the normal release process.
4. Run `npm run verify:poc-storage` against the intended isolated environment first. It writes and reads one synthetic content-addressed object and verifies its checksum. Then test a complete browser/client checkout and check-in with a scoped key.

```dotenv
POC_STORAGE_DRIVER=r2
R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
R2_BUCKET=<private-instance-bucket>
R2_ACCESS_KEY_ID=<server-secret>
R2_SECRET_ACCESS_KEY=<server-secret>
```

Replace each placeholder with your own value. R2's S3 API uses region `auto`; the adapter uses AWS SDK v3 with the configured HTTPS R2 endpoint. See Cloudflare's [SDK configuration](https://developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3/), [bucket creation](https://developers.cloudflare.com/r2/buckets/create-buckets/) and [scoped credentials](https://developers.cloudflare.com/r2/api/tokens/).

No presigned URLs, public bucket or R2 CORS policy is needed for this implementation. Browser and CLI transfers pass through PACT, which revalidates access on each request. Previews use one-hour, version-scoped PACT bearer links, not R2 URLs, and are served from `POC_PREVIEW_ORIGIN` when one is configured. Redact their paths from hosting access logs. Size limits are enforced there. Do not distribute the R2 credential to designers or MCP clients.

## Local testing

```dotenv
POC_STORAGE_DRIVER=local
POC_LOCAL_STORAGE_DIR=<absolute-directory-outside-the-PACT-repository>
```

The local driver requires a loopback PostgreSQL endpoint. For testing a production build locally, explicitly set `POC_ALLOW_LOCAL_PREVIEW=true`; this does not make local disk appropriate for hosted ephemeral containers. Keep synthetic test files separate from actual project data. No local content files should enter the repository or its container build context.

## Backup and operations

Back up both the PostgreSQL manifests and the object store. A database-only restore cannot recover POC files. Keep a retained snapshot/copy of objects covering the database snapshot, and verify every referenced SHA-256 after restore. Restore with an isolated bucket or a read-only storage credential until the operator deliberately enables writes; disabled schedulers alone do not prevent interactive uploads.

Objects use `poc-files/<first-two-hash-characters>/<sha256>`. They are immutable and may be shared by many versions. Failed or stale uploads can leave unreferenced objects. Do not delete objects merely because they are old, or enable automatic expiration over this prefix. Version retention and garbage collection require reference-aware tooling that is not included yet. Removing a task attachment hides it and keeps its object, since another attachment or POC version may share the same hash. The read-only storage inventory counts retained POC versions and attachments still on a task as references; a removed attachment's object becomes a cleanup candidate only when nothing else references it. Erasing such an object needs an operator-authorized cleanup with check-ins stopped and a backup retention decision.

Observe bucket storage growth, transfer errors, request duration and application upload concurrency. The code limits individual bundles, but does not yet enforce a total per-instance storage quota. Check current Cloudflare usage/pricing before selecting a production plan; this guide assumes no particular cost or allowance.

The local tests establish adapter behavior through the filesystem backend. Successful R2 authentication, conditional writes, exact content retrieval and hosted performance remain acceptance checks after account configuration.
