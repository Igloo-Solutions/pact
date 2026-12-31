import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { mkdtemp, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { database, id } from "../db";
import { type Actor } from "../identity";
import { createBoard } from "../tasks/service";
import { safePath, pack, unpack, CHECKOUT_FILE, MAX_ARCHIVE, MAX_EXPANDED } from "./archive";
import { createPoc, updatePoc, updatePocInput, checkin, checkinContract, checkout, defaultEntrypoint, download, getPoc, getVersion, listPocs } from "./service";
import { previewToken, readPreviewToken } from "./preview";

describe("POC archive safety", () => {
    it("rejects traversal, Windows aliases, credential paths and dependency trees", () => {
        for (const name of ["../index.html", "/index.html", "a\\b.js", "C:evil", "CON.txt", "a./b", ".env", "a/.env.production", ".git/config", "node_modules/a.js", "key.pem", ".pact-checkout.json/child", ".PACT-CHECKOUT.json"]) expect(() => safePath(name)).toThrow();
        expect(safePath("assets/my icon.svg")).toBe("assets/my icon.svg");
    });
    it("round trips static assets and rejects case collisions", async () => {
        const files = [{ path: "index.html", bytes: Buffer.from("<h1>Test</h1>") }, { path: "assets/a.css", bytes: Buffer.from("body{color:green}") }];
        expect((await unpack(await pack(files))).files.map(file => file.path)).toEqual(["assets/a.css", "index.html"]);
        await expect(unpack(await pack([{ path: "A.html", bytes: Buffer.from("a") }, { path: "a.html", bytes: Buffer.from("b") }]))).rejects.toThrow();
        await expect(unpack(await pack([{ path: "assets", bytes: Buffer.from("a") }, { path: "assets/a.js", bytes: Buffer.from("b") }]))).rejects.toThrow();
    });
    it("names the reason a Windows-built or truncated ZIP is refused", async () => {
        const bytes = await pack([{ path: "pages/a.html", bytes: Buffer.from("a") }]);
        const windows = Buffer.from(bytes.toString("latin1").replaceAll("pages/a.html", "pages\\a.html"), "latin1");
        await expect(unpack(windows)).rejects.toThrow(/invalid characters in fileName/);
        await expect(unpack(bytes.subarray(0, bytes.length - 10))).rejects.toThrow(/End of central directory/i);
    });
    it("states the whole upload contract from the limits it enforces", () => {
        const contract = checkinContract("4f9b5937-4464-40fd-a590-dfba336a9622");
        expect(contract).toMatchObject({ method: "POST", path: "/api/pocs/4f9b5937-4464-40fd-a590-dfba336a9622/checkin", limits: { zipBytes: MAX_ARCHIVE, fileBytes: MAX_ARCHIVE, expandedBytes: MAX_EXPANDED, files: 2000 } });
        expect(contract.headers["Content-Type"]).toBe("application/zip");
        expect(Object.keys(contract.query)).toEqual(["summary", "base", "entrypoint"]);
    });
    it("opens index.html first, otherwise the shallowest HTML page", () => {
        expect(defaultEntrypoint(["b.html", "index.html", "a/index.html"])).toBe("index.html");
        expect(defaultEntrypoint(["pages/a.html", "zeta.htm", "app-home.html", "style.css"])).toBe("app-home.html");
        expect(defaultEntrypoint(["style.css"])).toBeNull();
    });
    it("validates a title and description edit before touching the database", async () => {
        const pocId = "4f9b5937-4464-40fd-a590-dfba336a9622", base = { pocId, expectedMetadataVersion: 1, idempotencyKey: "k" };
        expect(updatePocInput.parse({ ...base, title: "  Intake  ", description: "" })).toMatchObject({ title: "Intake", description: "" });
        for (const bad of [{ ...base, title: " " }, { ...base, title: "x".repeat(201) }, { ...base, description: "x".repeat(5001) }, { ...base, expectedMetadataVersion: 0, title: "A" }, { ...base, pocId: "nope", title: "A" }, { ...base, title: "A", current_revision: 3 }, { pocId, expectedMetadataVersion: 1, title: "A" }]) expect(() => updatePocInput.parse(bad)).toThrow();
        const nobody = { userId: "0", role: "admin", scopes: [], sectionScopes: [] } as unknown as Actor;
        await expect(updatePoc(nobody, base)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });
    it("rejects oversized declared expansion before decompressing", async () => {
        const bytes = await pack([{ path: "index.html", bytes: Buffer.from("small") }]);
        const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        bytes.writeUInt32LE(MAX_EXPANDED + 1, central + 24);
        await expect(unpack(bytes)).rejects.toThrow();
    });
});

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("POC checkout and complete check-in contracts", () => {
    let editor: Actor, admin: Actor, reader: Actor, key: Actor, boardId: string, root: string;
    beforeAll(async () => {
        const url = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.pathname.endsWith("_test")) throw new Error("Isolated *_test database required");
        process.env.DATABASE_URL = url.toString(); process.env.POC_STORAGE_DRIVER = "local";
        root = await mkdtemp(path.join(os.tmpdir(), "pact-poc-contract-")); process.env.POC_LOCAL_STORAGE_DIR = root;
        const actors = [];
        for (const role of ["admin", "editor", "reader"]) { const row = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`poc-${id()}@synthetic.invalid`, role])).rows[0]; actors.push({ userId: String(row.id), role, scopes: [], sectionScopes: [] } as Actor); }
        [admin, editor, reader] = actors;
        boardId = (await createBoard(admin, { key: `P${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Synthetic POC board", timezone: "UTC", idempotencyKey: id() })).id;
        const keyId = id().slice(0, 12), record = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic POC key',$1,'synthetic-only',$2,$3) RETURNING id", [keyId, Number(editor.userId), JSON.stringify([boardId])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'pocs:read'),(2,$1,'pocs:write')", [record.id]); key = { ...editor, keyId };
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });
    const bundle = (text: string) => pack([{ path: "index.html", bytes: Buffer.from(text) }, { path: "assets/style.css", bytes: Buffer.from("body{color:green}") }]);
    const create = () => createPoc(editor, { boardId, title: "Synthetic local-edit POC", idempotencyKey: id() });
    it("authorizes an agent preview and rechecks disabled agents and revoked keys", async () => {
        const agentId = id(), keyId = id().slice(0, 12);
        await database().query("INSERT INTO pact.agents(id,handle,name,sponsor_user_id,created_by) VALUES($1,$2,'Synthetic preview agent',$3,$3)", [agentId, `preview-${agentId}`, editor.userId]);
        const record = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids,agent_id) VALUES('Synthetic preview key',$1,'synthetic-only',$2,$3,$4) RETURNING id", [keyId, Number(editor.userId), JSON.stringify([boardId]), agentId])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'pocs:read')", [record.id]);
        const poc = await create(); await checkin(editor, poc.id, await bundle("Private agent preview"), { baseRevision: 0, summary: "Agent preview", idempotencyKey: id() });
        const token = previewToken({ ...editor, keyId, agentId }, poc.id, 1), claim = readPreviewToken(token);
        await expect(getVersion(claim.actor, poc.id, 1)).resolves.toMatchObject({ version: { revision: 1 } });
        await database().query("UPDATE pact.agents SET disabled=true WHERE id=$1", [agentId]);
        await expect(getVersion(claim.actor, poc.id, 1)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await database().query("UPDATE pact.agents SET disabled=false WHERE id=$1", [agentId]);
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE key_id=$1", [keyId]);
        await expect(getVersion(claim.actor, poc.id, 1)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    });
    it("keeps old downloads, deduplicates unchanged files, and accepts exact replay", async () => {
        const poc = await create(), args = { baseRevision: 0, summary: "Initial POC", idempotencyKey: id() }, firstZip = await bundle("First");
        const before = Number((await database().query("SELECT count(*) n FROM pact.applications")).rows[0].n);
        const first = await checkin(key, poc.id, firstZip, args);
        expect(await checkin(key, poc.id, firstZip, args)).toEqual(first);
        await expect(checkin(key, poc.id, await bundle("Changed"), args)).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
        const original = await getVersion(key, poc.id, 1);
        await checkin(editor, poc.id, await bundle("Second"), { baseRevision: 1, summary: "Local edit", idempotencyKey: id() });
        const current = await getVersion(key, poc.id, 2);
        expect(original.version.manifest.find(file => file.path.endsWith("css"))?.sha256).toBe(current.version.manifest.find(file => file.path.endsWith("css"))?.sha256);
        const checked = await unpack(await download(key, poc.id, 1));
        expect(checked.checkout).toBeUndefined(); expect(checked.files.map(file => file.path)).toEqual(["assets/style.css", "index.html"]); expect(checked.files.find(file => file.path === "index.html")?.bytes.toString()).toBe("First");
        expect((await checkout(key, { pocId: poc.id, revision: 1 })).currentRevision).toBe(2);
        expect(Number((await database().query("SELECT count(*) n FROM pact.applications")).rows[0].n)).toBeGreaterThanOrEqual(before);
        expect((await database().query("SELECT 1 FROM pact.context_activity WHERE data::text LIKE $1", [`%${poc.id}%`])).rowCount).toBe(0);
        expect((await readdir(path.join(root, "poc-files"))).length).toBeGreaterThan(0);
    });
    it("conflicts concurrent writers and refuses altered checkout metadata", async () => {
        const poc = await create(); await checkin(editor, poc.id, await bundle("Base"), { baseRevision: 0, summary: "Base", idempotencyKey: id() });
        const results = await Promise.allSettled(["A", "B"].map(async text => checkin(editor, poc.id, await bundle(text), { baseRevision: 1, summary: text, idempotencyKey: id() })));
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
        expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
        const old = await download(editor, poc.id, 1);
        await expect(checkin(editor, poc.id, old, { baseRevision: 1, summary: "Stale base", idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const wrong = await pack([{ path: "index.html", bytes: Buffer.from("x") }, { path: CHECKOUT_FILE, bytes: Buffer.from(JSON.stringify({ pocId: id(), baseRevision: 2 })) }]);
        await expect(checkin(editor, poc.id, wrong, { summary: "Wrong POC", idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    });
    it("stores and serves uploaded files byte for byte, adding nothing", async () => {
        const poc = await create(), files = [{ path: "app-home.html", bytes: Buffer.from("<!doctype html><h1>Home</h1>") }, { path: "pages/b.html", bytes: Buffer.from("<p>B</p>") }, { path: "images/a.jpg", bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x10]) }];
        const result = await checkin(editor, poc.id, await pack(files), { baseRevision: 0, summary: "Exact files", idempotencyKey: id() });
        expect(result.entrypoint).toBe("app-home.html");
        const stored = (await unpack(await download(editor, poc.id, 1))).files;
        expect(stored.map(file => [file.path, file.bytes.toString("hex")])).toEqual([...files].sort((a, b) => a.path.localeCompare(b.path)).map(file => [file.path, file.bytes.toString("hex")]));
        const detail = await getPoc(editor, { pocId: poc.id });
        expect(detail.versions[0]).toMatchObject({ pages: ["app-home.html", "pages/b.html"], file_count: 3 });
        expect((await listPocs(editor, { search: "Synthetic local-edit" })).data.find(item => item.id === poc.id)).toMatchObject({ page_count: 2, entrypoint: "app-home.html" });
    });
    it("enforces reader, board allowlist, disabled sponsor and revoked-key boundaries", async () => {
        const poc = await create(); await checkin(editor, poc.id, await bundle("Private"), { baseRevision: 0, summary: "Initial", idempotencyKey: id() });
        await expect(checkin(reader, poc.id, await bundle("Denied"), { baseRevision: 1, summary: "Denied", idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("UPDATE api_keys SET board_ids='[]' WHERE key_id=$1", [key.keyId]);
        expect((await listPocs(key, {})).data).toEqual([]); await expect(download(key, poc.id, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
        await database().query("UPDATE api_keys SET board_ids=$2 WHERE key_id=$1", [key.keyId, JSON.stringify([boardId])]);
        await database().query("UPDATE users SET disabled=true WHERE id=$1", [editor.userId]);
        await expect(checkout(key, { pocId: poc.id })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await database().query("UPDATE users SET disabled=false WHERE id=$1", [editor.userId]);
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE key_id=$1", [key.keyId]);
        await expect(download(key, poc.id, 1)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    });
    it("edits title and description under board write access, optimistic concurrency and one board event", async () => {
        const poc = await create(); await checkin(editor, poc.id, await bundle("Files stay"), { baseRevision: 0, summary: "Initial", idempotencyKey: id() });
        expect(poc.metadata_version).toBe(1);
        const keyId = id().slice(0, 12), record = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic POC edit key',$1,'synthetic-only',$2,$3) RETURNING id", [keyId, Number(editor.userId), JSON.stringify([boardId])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'pocs:read'),(2,$1,'pocs:write')", [record.id]);
        const key = { ...editor, keyId };
        const args = { pocId: poc.id, expectedMetadataVersion: 1, description: ["Corrected description", "with a second line"].join("\n"), idempotencyKey: id() };
        const edited = await updatePoc(key, args);
        expect(edited).toMatchObject({ title: "Synthetic local-edit POC", description: args.description, metadata_version: 2, current_revision: 1, changed: ["description"] });
        expect(await updatePoc(key, args)).toEqual(JSON.parse(JSON.stringify(edited)));
        await expect(updatePoc(key, { ...args, description: "Different text" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
        await expect(updatePoc(editor, { pocId: poc.id, expectedMetadataVersion: 1, title: "Stale", idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT", details: { currentMetadataVersion: 2 } });
        const renamed = await updatePoc(editor, { pocId: poc.id, expectedMetadataVersion: 2, title: "Renamed POC", idempotencyKey: id() });
        expect(renamed).toMatchObject({ title: "Renamed POC", description: args.description, metadata_version: 3, changed: ["title"] });
        expect(await updatePoc(editor, { pocId: poc.id, expectedMetadataVersion: 3, title: "Renamed POC", idempotencyKey: id() })).toMatchObject({ metadata_version: 3, changed: [] });
        const detail = await getPoc(reader, { pocId: poc.id });
        expect(detail).toMatchObject({ title: "Renamed POC", description: args.description, metadata_version: 3, current_revision: 1 });
        expect(detail.versions.map(item => item.revision)).toEqual([1]);
        const events = (await database().query("SELECT operation,data FROM pact.events WHERE board_id=$1 AND operation='pocs.update' AND data->>'pocId'=$2 ORDER BY seq", [boardId, poc.id])).rows;
        expect(events.map(row => row.data)).toEqual([{ pocId: poc.id, metadataVersion: 2, changed: ["description"] }, { pocId: poc.id, metadataVersion: 3, changed: ["title"] }]);
        const concurrent = await Promise.allSettled(["A", "B"].map(title => updatePoc(editor, { pocId: poc.id, expectedMetadataVersion: 3, title, idempotencyKey: id() })));
        expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(1);
        expect(concurrent.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
    });
    it("refuses POC edits from readers, keys without the board or pocs:write, and archived boards", async () => {
        const poc = await create(), edit = (actor: Actor) => updatePoc(actor, { pocId: poc.id, expectedMetadataVersion: 1, title: "Denied", idempotencyKey: id() });
        await expect(edit(reader)).rejects.toMatchObject({ code: "FORBIDDEN" });
        const readOnlyKeyId = id().slice(0, 12), record = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic read-only POC key',$1,'synthetic-only',$2,$3) RETURNING id", [readOnlyKeyId, Number(editor.userId), JSON.stringify([boardId])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'pocs:read')", [record.id]);
        await expect(edit({ ...editor, keyId: readOnlyKeyId })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const otherKeyId = id().slice(0, 12), other = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic other-board POC key',$1,'synthetic-only',$2,'[]') RETURNING id", [otherKeyId, Number(editor.userId)])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'pocs:read'),(2,$1,'pocs:write')", [other.id]);
        await expect(edit({ ...editor, keyId: otherKeyId })).rejects.toMatchObject({ code: expect.stringMatching(/^(FORBIDDEN|NOT_FOUND)$/) });
        await expect(updatePoc(editor, { pocId: id(), expectedMetadataVersion: 1, title: "Missing", idempotencyKey: id() })).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect((await getPoc(editor, { pocId: poc.id })).title).toBe("Synthetic local-edit POC");
        const archivedBoard = (await createBoard(admin, { key: `A${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Synthetic archived POC board", timezone: "UTC", idempotencyKey: id() })).id;
        const parked = await createPoc(editor, { boardId: archivedBoard, title: "Parked POC", idempotencyKey: id() });
        await database().query("UPDATE pact.boards SET archived=true WHERE id=$1", [archivedBoard]);
        await expect(updatePoc(editor, { pocId: parked.id, expectedMetadataVersion: 1, title: "Edited while archived", idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });
    it("enforces retained-version quota across concurrent POCs and still allows exact retries", async () => {
        const pocs = await Promise.all([create(), create()]);
        const bytes = await pack([{ path: "index.html", bytes: Buffer.alloc(1024, "x") }]);
        const args = pocs.map(() => ({ baseRevision: 0, summary: "Quota boundary", idempotencyKey: id() }));
        const previous = process.env.POC_RETAINED_BYTES_LIMIT;
        const used = Number((await database().query("SELECT COALESCE(sum(total_bytes),0) bytes FROM pact.poc_versions")).rows[0].bytes);
        process.env.POC_RETAINED_BYTES_LIMIT = String(used + 1024);
        try {
            const results = await Promise.allSettled(pocs.map((poc, i) => checkin(editor, poc.id, bytes, args[i])));
            expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
            expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "VALIDATION_ERROR" } });
            const winner = results.findIndex(result => result.status === "fulfilled");
            await expect(checkin(editor, pocs[winner].id, bytes, args[winner])).resolves.toMatchObject({ revision: 1 });
            const retained = Number((await database().query("SELECT sum(total_bytes) bytes FROM pact.poc_versions")).rows[0].bytes);
            expect(retained).toBe(used + 1024);
        } finally {
            if (previous === undefined) delete process.env.POC_RETAINED_BYTES_LIMIT;
            else process.env.POC_RETAINED_BYTES_LIMIT = previous;
        }
    });
});
