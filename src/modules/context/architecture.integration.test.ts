import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { operations } from "../operations";
import { createKey } from "../credentials/store";
import { splitArchitecture } from "../../lib/architecture-block";
import { ARCHITECTURE_TEMPLATE, parseArchitecture, type ArchitectureMap } from "./architecture-map";

const today = () => new Date().toISOString().slice(0, 10);
const map = (over: Record<string, unknown> = {}) => ({
    schemaVersion: 1, verifiedOn: today(), maintainer: "Synthetic team",
    environments: [{ id: "production", name: "Production" }, { id: "staging", name: "Staging" }],
    components: [{ id: "web", name: "Web", purpose: "Pages", repositories: [{ repository: "synthetic/app", paths: ["web"] }] }, { id: "worker", name: "Worker", purpose: "Jobs", repositories: [{ repository: "Synthetic/App", paths: ["worker"] }] }, { id: "db", name: "Database", purpose: "Data" }],
    placements: [{ component: "web", environment: "production", provider: "Host A", hostnames: ["app.example.invalid"] }, { component: "db", environment: "production", provider: "Host B" }, { component: "web", environment: "staging", provider: "Host A" }],
    connections: [{ from: "web", to: "db", purpose: "Reads and writes" }, { from: "worker", to: "db", purpose: "Cleans up" }],
    unknowns: ["Backup schedule"], ...over,
});
const bodyOf = (value: unknown) => `# Architecture\n\nHow it fits together.\n\n\`\`\`pact-architecture\n${JSON.stringify(value, null, 2)}\n\`\`\`\n\nMore.`;

describe("the architecture map", () => {
    it("reads one valid block, the template included, and explains every other case", () => {
        expect(parseArchitecture(bodyOf(map())).map?.components).toHaveLength(3);
        expect(parseArchitecture(bodyOf(map()).replace(/\n/g, "\r\n")).map).toBeTruthy();
        expect(parseArchitecture(ARCHITECTURE_TEMPLATE).problems).toBeUndefined();
        const said = (body: string) => parseArchitecture(body).problems?.join(" ");
        expect(said("# No map")).toContain("no pact-architecture block");
        expect(said(bodyOf(map()) + bodyOf(map()))).toContain("Keep one");
        expect(said("```pact-architecture\n{\"password\": hunter2hunter2\n```")).toBe("The map is not valid JSON.");
        expect(said(bodyOf(map({ placements: [{ component: "ghost", environment: "moon", provider: "X" }] })))).toMatch(/ghost.*moon/);
        expect(said(bodyOf(map({ verifiedOn: "2026-02-31" })))).toContain("real date");
        expect(said(bodyOf(map({ surprise: true })))).toContain("surprise");
        for (const leak of ["postgres://app:hunter2@db.internal/prod", "ghp_0123456789abcdefghij", `api_key=${"ab12".repeat(3)}`, `API key: ${"ab12".repeat(3)}`, ...["DB_PASSWORD=", "SESSION_SECRET=", "client_secret: ", "accessToken="].map(name => name + "gh78".repeat(4)), ...["SECRET_KEY=", "AWS_SECRET_ACCESS_KEY=", "NEXTAUTH_SECRET=", "secret: "].map(name => `${name}${"Qw3rTy7u".repeat(4)}=`), `SESSION_SECRET="${"ab12cd".repeat(3)}/${"x9".repeat(4)}"`, `github_pat_${"a1b2".repeat(6)}`, `sk-proj-${"a1b2".repeat(6)}`, `xoxb-${"12".repeat(6)}-abc`, `The key sk_live_${"a1b2".repeat(6)} is in use`, `https://api.example.invalid/hook?access_token=${"a1b2".repeat(5)}`, ...["Webhook token: ", "secret: ", "API key: ", "tokenUrl: "].map(label => `${label}https://api.example.invalid/hook?access_token=${"a1b2".repeat(5)}`), `Database password: postgres://app:${"a1b2".repeat(4)}@db/prod`, `SESSION_SECRET=/${"a1b2c3d4e5".repeat(4)}=`, `AWS_SECRET_ACCESS_KEY=${"iJLUxYo"}/${"l0zgFEgB6nW"}/fJo/${"jaw4f5ks9QYZ"}=`, `Authorization: Bearer ${"a1b2c3d4e5f6g7-".repeat(2)}`, `token: "${"cd34".repeat(4)}"`, `The password: \`${"ef56".repeat(3)}\`.`, `wiki_${"a1b2c3".repeat(2)}_${"Zz09".repeat(8)}`]) {
            const answer = said(bodyOf(map({ unknowns: [leak] })));
            expect(answer).toContain("looks like a credential"); expect(answer).not.toContain(leak);
        }
        // Saying where a secret is kept is what the map asks for, so prose that names one passes.
        for (const phrase of ["Where the API key is kept", "https://status.example.invalid/a:b", "Database password: stored in the host's variables", "Session secret: the variable SESSION_SECRET_2026", "Token: rotated monthly by ops", "Session secret: SESSION_SECRET_2026", "Database password: DATABASE_URL_V2 in the host", "secret: arn:aws:secretsmanager:us-east-1:123456789012:secret:prod", "Database password: projects/acme-1/secrets/db-password", "password=stored in the host", "API key: 1Password vault Production", "Callers send a bearer token", "The bearer rotation-policy-2026 applies", "Database password: DATABASE_URL_V2.", "Database password: `DATABASE_URL_V2`", "Database password: db-password-v2 in Secret Manager", "secret: secrets.DEPLOY_KEY_2026", "password=${DB_PASSWORD_2}", "token=process.env.TOKEN_V2", "Password: 1Password-Production vault", "password: bcrypt-12-rounds-hashed", `Token: ${["JWT", "HS256", "signed", "30min"].join("-")}`, "Rotate the secret: 90-day-rotation-policy", "Authorization: Bearer ${OAUTH2_ACCESS_TOKEN}", "Authorization: Bearer $OAUTH2_ACCESS_TOKEN", "Authorization: Bearer <access-token-v2>", "Authorization: Bearer <token-from-1Password>", "Authorization: Bearer OAUTH2_ACCESS_TOKEN", "postgres://app:${DB_PASSWORD}@db.internal/prod", "postgres://app:<password>@db.internal/prod", "postgres://user:password@host/prod", "postgres://USER:DB_PASSWORD_2@host/prod", "Database password: dbPasswordV2 in config", "token: Auth0ManagementApi", "CI reads GITHUB_PAT_READ_PACKAGES from the workflow environment.", "Authorization: Bearer ${GITHUB_PAT_READ_PACKAGES}", "The secret github_pat_read_packages in the host", "Authorization: Bearer ${secrets.auth0TokenV2}", "SESSION_SECRET=SESSION_SECRET_2026", "postgres://user:db_password@host/prod", "postgres://user:changeme@host/prod", "The sk-configuration package", "Token: oauth2AccessTokenV2 in Secret Manager", "API key: auth0ClientSecretV2 in the host settings", "https://oauth2:token@gitlab.example.invalid/repo", "postgres://app:hidden@host/prod", "https://host:8443?email=a@b", `Database password: https://myvault.vault.azure.net/secrets/db-password/${"4f3b9c2d".repeat(4)}`, `Token: https://login.example.invalid/${"72f9-86f1".repeat(3)}/oauth2/v2.0/token`, `tokenUrl: https://login.example.invalid/${"a1b2c3".repeat(3)}/token`, `API key: https://dashboard.example.invalid/acct_${"1A2b3C".repeat(3)}/apikeys`, `secret: op://Production/${"ab1c2d3e".repeat(3)}/password`, `Database password: /secrets/db-password/${"4f3b9c2d".repeat(4)}`, "https://console.example.invalid/oauth?token_type=bearer&tenant=" + "4f3b9c2d".repeat(3), "https://console.example.invalid/secrets?secret_name=db&org_id=" + "4f3b9c2d".repeat(3), `secret: arn:aws:kms:us-east-1:123456789012:key/${"72f988bf".repeat(4)}`, `arn:aws:secretsmanager:us-east-1:123456789012:secret:rds!db-${"72f988bf".repeat(4)}-AbCdEf`, "Mounted at /run/secrets/api_token", `Database password: /secrets/db/${"4f3b9c2d".repeat(4)}`, `Database password: /secrets/db_password/${"4f3b9c2d".repeat(4)}`, `API token: /prod/api_token/${"4f3b9c2d".repeat(4)}`, `secret: /app1/secrets/db-password-v2/${"4f3b9c2d".repeat(4)}`, "secret/data/prod/app"]) expect(said(bodyOf(map({ unknowns: [phrase] }))), phrase).toBeUndefined();
        const header = `Authorization: Bearer ${"a1b2c3d4e5f6g7-".repeat(2)}`, named = said(bodyOf(map({ [header]: true })));
        expect(named).toContain("looks like a credential"); expect(named).not.toContain("a1b2c3");
        // A credential used as an id, a reference or a field name is not repeated in the explanation either.
        const leak = `sk-${"ab1c".repeat(4)}`;
        for (const bad of [{ placements: [{ component: leak, environment: "production", provider: "X" }] }, { connections: [{ from: "web", to: leak, purpose: "X" }] }, { environments: [{ id: leak, name: "A" }, { id: leak, name: "B" }] }, { [leak]: true }]) {
            const answer = said(bodyOf(map(bad))); expect(answer).toContain("looks like a credential"); expect(answer).not.toContain(leak);
        }
    });
    it("comes out of the text around it, whatever the line endings, for the page that draws it", () => {
        for (const body of [bodyOf(map()), bodyOf(map()).replace(/\n/g, "\r\n")]) {
            const parts = splitArchitecture(body);
            expect(parts.map(p => Object.keys(p)[0])).toEqual(["markdown", "architecture", "markdown"]);
            expect(JSON.parse((parts[1] as { architecture: string }).architecture).components).toHaveLength(3);
        }
        expect(splitArchitecture("# Plain")).toEqual([{ markdown: "# Plain" }]);
    });
});

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("context.architecture", () => {
    let admin: Actor, editor: Actor;
    const run = <T = Record<string, unknown>>(operation: string, input: unknown, actor = admin) => operations[operation](actor, input) as Promise<T>;
    type Read = { state: string; environments: { name: string }[]; notInEnvironment: string[]; settingsVersion: number; gaps: string[]; components: ArchitectureMap["components"]; connections: unknown[]; document: { revision: number }; repositories: { repository: string; connected: boolean }[] | null; unmappedRepositories: string[] | null; documents: { status: string }[]; problems: string[]; liveDeploymentVerified: boolean; reviewDue: boolean };
    const read = (input: unknown = {}, actor = admin) => run<Read>("context.architecture", input, actor);
    const refusal = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as { code: string; message: string }; } throw new Error("expected a refusal"); };
    const save = async (body: string, classification = "approved", recordId = id(), revision = 1) => {
        await database().query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET revision=$4", [recordId, `architecture-${recordId}`, `Architecture ${recordId}`, revision]);
        // An approved revision carries the receipt of the decision that applied it, as the platform check requires.
        let receipt: string | null = null;
        if (classification === "approved") {
            const proposal = id(); receipt = id();
            await database().query("INSERT INTO pact.proposals(id,record_id,base_revision,kind,state,body,sources,approvers,owner,next_action) VALUES($1,$2,$3,'ordinary','applied',$4,'[]','[]','user:architecture-test','Applied')", [proposal, recordId, revision - 1, body]);
            await database().query("INSERT INTO pact.applications(id,proposal_id,record_id,revision,evidence) VALUES($1,$2,$3,$4,'{}')", [receipt, proposal, recordId, revision]);
        }
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification,receipt_id) VALUES($1,$2,$3,'[]',$4,$5)", [recordId, revision, body, classification, receipt]);
        return recordId;
    };
    const choose = async (recordId: string | null, actor = admin) => run<{ version: number }>("instance.set_architecture", { recordId, expectedVersion: (await read()).settingsVersion, idempotencyKey: id() }, actor);
    const keyFor = async (sponsor: Actor, scopes: string[], sectionScopes = ["documentation"]) => {
        const stored = await createKey({ name: "Synthetic architecture key", keyId: id(), secretHash: "synthetic-not-a-live-token", createdBy: Number(sponsor.userId), scopes: scopes as never, sectionScopes: sectionScopes as never, agentId: null, boardIds: [], allBoards: false, expiresAt: null });
        return { ...sponsor, keyId: stored.keyId, scopes, sectionScopes } as Actor;
    };
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Use an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString();
        const make = async (role: string) => ({ userId: String((await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`architecture-${id()}@synthetic.invalid`, role])).rows[0].id), role, scopes: [], sectionScopes: [] }) as Actor;
        admin = await make("admin"); editor = await make("editor");
    });
    beforeEach(async () => { await database().query("UPDATE pact.instance_settings SET architecture_record_id=NULL"); });
    afterAll(async () => { await database().query("UPDATE pact.instance_settings SET architecture_record_id=NULL"); await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("invents nothing when no document is chosen", async () => {
        const answer = await read();
        expect(answer).toMatchObject({ state: "unconfigured", liveDeploymentVerified: false });
        expect(answer.components).toBeUndefined();
    });

    it("answers with the whole map, its citation and what it cannot vouch for, and narrows to one environment", async () => {
        await choose(await save(bodyOf(map())));
        const all = await read();
        expect(all).toMatchObject({ state: "ready", liveDeploymentVerified: false, reviewDue: false, document: { revision: 1 } });
        expect(all.components).toHaveLength(3);
        // One repository supplies two components, named once whatever its case.
        expect(all.repositories).toHaveLength(1);
        expect(all.gaps.join(" ")).toContain("does not say where these run: Worker");
        const staging = await read({ environment: "Staging" });
        // Narrowed, it keeps a part with no recorded home and names what only runs elsewhere.
        expect(staging.components.map(c => c.id)).toEqual(["web", "worker"]); expect(staging.connections).toEqual([]); expect(staging.notInEnvironment).toEqual(["Database"]);
        expect(staging.gaps.join(" ")).toContain("does not say where these run: Worker"); expect(all.notInEnvironment).toEqual([]);
        expect((await read({ environment: "production" })).connections).toHaveLength(2);
        expect((await refusal(read({ environment: "moon" }))).message).toContain("production, staging");
        // One environment's name can be another's id: the id wins. A name two of them share is not guessed at.
        await choose(await save(bodyOf(map({ environments: [{ id: "production", name: "Staging" }, { id: "staging", name: "Trial" }, { id: "a", name: "Same" }, { id: "b", name: "Same" }] }))));
        expect((await read({ environment: "staging" })).environments.map(e => e.name)).toEqual(["Trial"]);
        expect((await refusal(read({ environment: "same" }))).message).toContain("More than one");
    });

    it("keeps three kinds of staleness apart: the review date, cited documents and repositories", async () => {
        const cited = await save("# Hosting\n\nFirst."), repository = `synthetic/unmapped-${id().slice(0, 8)}`;
        await save("# Hosting\n\nSecond.", "approved", cited, 2);
        await choose(await save(bodyOf(map({ verifiedOn: "2020-01-01", documents: [{ recordId: cited.toUpperCase(), revision: 1 }, { recordId: id(), revision: 1 }] })), "legacy"));
        await database().query("INSERT INTO pact.repositories(id,repository_id,installation_id,full_name,owner_id,capabilities,enabled) VALUES($1,$2,'1',$3,$4,'{}',true)", [id(), String(Math.floor(Math.random() * 1e12)), repository, admin.userId]);
        const answer = await read();
        expect(answer.reviewDue).toBe(true); expect(answer.documents.map(d => d.status)).toEqual(["superseded", "missing"]);
        expect(answer.unmappedRepositories).toContain(repository);
        for (const gap of ["days ago", "has changed since the map cited revision 1", "is not in PACT", repository, "not connected to PACT: synthetic/app", "not been through review"]) expect(answer.gaps.join(" ")).toContain(gap);
        // A disconnected repository is neither connected nor named.
        await database().query("UPDATE pact.repositories SET enabled=false WHERE full_name=$1", [repository]);
        expect(JSON.stringify(await read())).not.toContain(repository);
    });

    it("asks for a check from the ninetieth day, and allows for a date written east of UTC", async () => {
        const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
        const recordId = await save(bodyOf(map())); await choose(recordId);
        let revision = 1;
        for (const [offset, due, future] of [[-89, false, false], [-90, true, false], [1, false, false], [2, false, true]] as const) {
            await save(bodyOf(map({ verifiedOn: day(offset) })), "approved", recordId, ++revision);
            const answer = await read(); expect(answer.reviewDue).toBe(due); expect(answer.gaps.some(g => g.includes("in the future"))).toBe(future);
        }
    });

    it("warns before a decision would leave the chosen map unreadable, without holding the decision up", async () => {
        const recordId = await save(bodyOf(map())); await choose(recordId);
        const lines = bodyOf(map()).split("\n"), at = lines.findIndex(l => l.includes('"schemaVersion"'));
        type Checked = { allowed: boolean; findings: { code: string; blocking: boolean; message: string }[] };
        const check = (added: string, line = at) => run<Checked>("context.preflight", { documentMode: "amend", recordId, baseRevision: 1, changes: [{ startLine: line + 1, removed: [lines[line]], added: [added] }] }, editor);
        const broken = await check('  "schemaVersion": 1,,'), finding = broken.findings.find(f => f.code === "architecture-map");
        expect(broken.allowed).toBe(true); expect(finding).toMatchObject({ blocking: false }); expect(finding?.message).toContain("not valid JSON"); expect(finding?.message).toContain("Architecture page");
        expect((await check("# The architecture", 0)).findings.some(f => f.code === "architecture-map")).toBe(false);
    });

    it("says what is wrong when a later revision breaks the map, and never answers from a draft", async () => {
        const recordId = await save(bodyOf(map()));
        await choose(recordId);
        await save(bodyOf(map({ components: [] })), "approved", recordId, 2);
        const broken = await read();
        expect(broken).toMatchObject({ state: "invalid", document: { revision: 2 } }); expect(broken.problems.join(" ")).toContain("components");
        expect((await refusal(choose(await save("# Nothing here")))).message).toContain("no pact-architecture block");
        expect((await refusal(choose(id()))).code).toBe("NOT_FOUND");
    });

    it("changes a task briefing's hash when a map is chosen or revised", async () => {
        const board = await run<{ id: string; schema_version: number }>("boards.create", { key: `AR${id().replaceAll("-", "").slice(0, 8).toUpperCase()}`, name: "Architecture briefing", timezone: "UTC", idempotencyKey: id() });
        const task = await run<{ id: string }>("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Read the map" } });
        const brief = () => run<{ contentHash: string; architecture: { revision: number } | null }>("context.briefing", { boardId: board.id, taskId: task.id });
        const none = await brief();
        expect(none.architecture).toBeNull();
        const recordId = await save(bodyOf(map()));
        await choose(recordId);
        const chosen = await brief();
        expect(chosen.architecture?.revision).toBe(1);
        expect(chosen.contentHash).not.toBe(none.contentHash);
        await save(bodyOf(map({ summary: "Revised." })), "approved", recordId, 2);
        const revised = await brief();
        expect(revised.architecture?.revision).toBe(2);
        expect(revised.contentHash).not.toBe(chosen.contentHash);
    });
    it("lets an administrator, or a key acting for one, choose the document, once per request", async () => {
        const recordId = await save(bodyOf(map())), version = (await read()).settingsVersion;
        expect((await refusal(choose(recordId, editor))).code).toBe("FORBIDDEN");
        expect((await refusal(choose(recordId, await keyFor(editor, ["wiki:read", "wiki:write"])))).code).toBe("FORBIDDEN");
        expect((await refusal(choose(recordId, await keyFor(admin, ["wiki:read"])))).code).toBe("FORBIDDEN");
        const key = await keyFor(admin, ["wiki:read", "wiki:write"]), call = { recordId, expectedVersion: version, idempotencyKey: id() };
        const first = await run<{ version: number }>("instance.set_architecture", call, key);
        expect(await run("instance.set_architecture", call, key)).toMatchObject({ version: first.version });
        expect((await read()).settingsVersion).toBe(first.version);
        expect((await refusal(run("instance.set_architecture", { ...call, idempotencyKey: id() }, key))).code).toBe("VERSION_CONFLICT");
    });

    it("reads documents only with the documentation grant, and repositories only with tasks:read", async () => {
        await choose(await save(bodyOf(map())));
        expect((await refusal(read({}, await keyFor(admin, ["wiki:read"], [])))).code).toBe("FORBIDDEN");
        const narrow = await read({}, await keyFor(admin, ["wiki:read"]));
        expect(narrow).toMatchObject({ state: "ready", repositories: null, unmappedRepositories: null }); expect(narrow.gaps.join(" ")).toContain("tasks:read");
        expect((await read({}, await keyFor(editor, ["wiki:read", "tasks:read"]))).repositories).toHaveLength(1);
    });
});
