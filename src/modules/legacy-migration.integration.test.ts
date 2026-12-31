import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { baseline } from "../../scripts/baseline-legacy-wiki";
import { importLegacyContext, legacyId, publishedSnapshots } from "../../scripts/import-legacy-context";

it("rejects a source database as its own migration target, including pooled host aliases", async () => {
    await expect(baseline("postgres://u:p@example/db", "postgres://u:p@example/db", true, "example/db")).rejects.toThrow("separate databases");
    await expect(baseline("postgres://u:p@ep-test.neon.tech/db", "postgres://u:p@ep-test-pooler.neon.tech/db", true)).rejects.toThrow("separate databases");
});

it("keeps drafts out of imported publications and uses stable collection-specific identities", () => {
    expect(publishedSnapshots({ _status: "draft", body_markdown: "private draft" }, [
        { id: 1, version__status: "published", version_body_markdown: "Earlier publication" },
        { id: 2, version__status: "draft", version_body_markdown: "Private revision" },
    ])).toEqual([{ _status: "published", body_markdown: "Earlier publication", legacyVersionId: 1, legacyVersionCapturedAt: undefined }]);
    expect(legacyId("sources", 1)).toBe(legacyId("sources", "1"));
    expect(legacyId("sources", 1)).not.toBe(legacyId("records", 1));
});

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("legacy migration rehearsal", () => {
    let admin: pg.Client, source: pg.Client, target: pg.Client;
    const names = ["pact_legacy_source_", "pact_legacy_target_"].map(prefix => prefix + randomUUID().replaceAll("-", ""));
    const urls: string[] = [];
    beforeAll(async () => {
        const connection = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["127.0.0.1", "localhost"].includes(connection.hostname) || !connection.pathname.endsWith("_test")) throw new Error("Migration tests require local *_test configuration");
        connection.pathname = "/postgres";
        admin = new pg.Client({ connectionString: connection.toString() }); await admin.connect();
        const sql = await readFile(new URL("./migrations/legacy/20260907_141722_initial.sql", import.meta.url), "utf8");
        for (const name of names) {
            await admin.query(`CREATE DATABASE "${name}"`);
            connection.pathname = "/" + name; urls.push(connection.toString());
            const client = new pg.Client({ connectionString: connection.toString() }); await client.connect();
            await client.query(sql);
            await client.query("INSERT INTO payload_migrations(name,batch) VALUES('dev',-1)");
            await client.query("INSERT INTO sources(title,slug,body_markdown,_status) VALUES('Published source','published','Original text','published'),('Private source','private','Draft text','draft')");
            await client.query("INSERT INTO _sources_v(parent_id,version_title,version_slug,version_body_markdown,version__status,created_at,updated_at) VALUES(1,'Published source','published','Historical text','published','2025-12-31','2025-12-31')");
            await client.query("INSERT INTO records(title,slug,body_markdown,_status) VALUES('Legacy record','record','Existing published requirement','published')");
            if (!source) source = client; else target = client;
        }
        // Volatile defaults must be identical just as they are in a real snapshot.
        for (const client of [source, target]) await client.query("UPDATE public.sources SET created_at='2026-01-01',updated_at='2026-01-01'; UPDATE records SET created_at='2026-01-01',updated_at='2026-01-01'");
    }, 30000);
    afterAll(async () => {
        await source?.end(); await target?.end();
        if (admin) { for (const name of names) await admin.query(`DROP DATABASE IF EXISTS "${name}"`); await admin.end(); }
    });
    it("checks the copy before baselining and retains the old migration marker", async () => {
        const url = new URL(urls[1]), confirmation = url.hostname + url.pathname;
        await target.query("UPDATE public.sources SET body_markdown='Changed' WHERE slug='published'");
        await expect(baseline(urls[0], urls[1], true, confirmation)).rejects.toThrow("Source/copy mismatch");
        expect((await target.query("SELECT name,batch::int AS batch FROM public.payload_migrations")).rows).toEqual([{ name: "dev", batch: -1 }]);
        await target.query("UPDATE public.sources SET body_markdown='Original text' WHERE slug='published'");
        expect((await baseline(urls[0], urls[1], false)).applied).toBe(false);
        await baseline(urls[0], urls[1], true, confirmation);
        expect((await target.query("SELECT name,batch::int AS batch FROM public.payload_migrations ORDER BY id")).rows).toEqual([
            { name: "dev", batch: 0 }, { name: "20260907_141722_initial", batch: 1 },
        ]);
        await baseline(urls[0], urls[1], true, confirmation);
        expect((await target.query("SELECT count(*)::int n FROM payload_migrations")).rows[0].n).toBe(2);
    }, 30000);
    it("imports legacy publications atomically without approvals, hides drafts, and rejects changed-input replay", async () => {
        await target.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
        const url = new URL(urls[1]), confirmation = url.hostname + url.pathname;
        expect((await importLegacyContext(urls[1], false)).records).toBe(1);
        expect((await target.query("SELECT count(*)::int n FROM pact.records")).rows[0].n).toBe(0);
        await importLegacyContext(urls[1], true, confirmation);
        expect((await target.query("SELECT classification,receipt_id FROM pact.record_revisions")).rows).toEqual([{ classification: "legacy", receipt_id: null }]);
        expect((await target.query("SELECT count(*)::int n FROM pact.sources WHERE body='Draft text'")).rows[0].n).toBe(0);
        expect((await target.query("SELECT count(*)::int n FROM pact.applications")).rows[0].n).toBe(0);
        expect(await importLegacyContext(urls[1], true, confirmation)).toMatchObject({ replay: true });
        await target.query("UPDATE public.sources SET body_markdown='Later edit' WHERE slug='published'");
        await expect(importLegacyContext(urls[1], true, confirmation)).rejects.toThrow("explicit delta migration");
        const history = (await target.query("SELECT body,created_at FROM pact.sources WHERE id=$1 ORDER BY revision", [legacyId("sources", 1)])).rows;
        expect(history.map(row => row.body)).toEqual(["Historical text", "Original text"]);
        expect(history[0].created_at.toISOString()).toBe("2025-12-31T00:00:00.000Z");
    });
});
