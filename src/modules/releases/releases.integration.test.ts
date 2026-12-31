import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { database, id, transaction } from "../db";
import type { Actor } from "../identity";
import { announceRelease } from "../../jobs/releases";
import { notificationFeed, notifications } from "../notifications/service";
import { saveInAppPreferences } from "../notifications/in-app-preferences";
import { notificationHref } from "../notifications/contracts";
import { CURRENT_VERSION, RELEASES, type ReleaseDefinition } from "./catalog";
import { listReleases, recordWebRelease } from "./service";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("observed product releases", () => {
    const savedJobs = process.env.PACT_JOBS_ENABLED, people: string[] = [];
    const previous: ReleaseDefinition = { version: "999990.9.0", title: "Synthetic earlier update", changes: [{ type: "added", text: "Synthetic earlier behavior." }] };
    const next: ReleaseDefinition = { version: "999990.10.0", title: "Synthetic later update", changes: [{ type: "fixed", text: "Synthetic correction." }] };
    let member: Actor, muted: Actor, disabled: Actor;
    const person = async (off = false): Promise<Actor> => {
        const row = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'reader',$2) RETURNING id", [`release-${id()}@synthetic.invalid`, off])).rows[0];
        people.push(String(row.id));
        return { userId: String(row.id), role: "reader", scopes: [], sectionScopes: [] } as Actor;
    };
    const drain = async (version: string) => {
        for (let pass = 0; pass < 30; pass++) {
            const result = await announceRelease(version);
            if (!("notified" in result)) throw new Error("Synthetic release jobs unexpectedly disabled");
            if (result.notified === 0) return;
            expect(result.notified).toBeLessThanOrEqual(100);
        }
        throw new Error("Synthetic release did not finish its bounded batches");
    };
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Releases require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_JOBS_ENABLED = "true";
        member = await person(); muted = await person(); disabled = await person(true);
    });
    afterAll(async () => {
        await database().query("DELETE FROM pact.notifications WHERE event_id IN (SELECT id FROM pact.releases WHERE version=ANY($1::text[]))", [[previous.version, next.version]]);
        await database().query("DELETE FROM pact.releases WHERE version=ANY($1::text[])", [[previous.version, next.version]]);
        await database().query("DELETE FROM users WHERE id::text=ANY($1::text[])", [people]);
        if (savedJobs === undefined) delete process.env.PACT_JOBS_ENABLED; else process.env.PACT_JOBS_ENABLED = savedJobs;
        await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool;
    });
    it("does not announce an unobserved version or let a changelog read activate it", async () => {
        const before = (await database().query("SELECT count(*)::int AS count FROM pact.releases")).rows[0].count;
        const page = await listReleases(member, { version: CURRENT_VERSION });
        expect(page.data[0]).toMatchObject({ version: CURRENT_VERSION, current: true });
        const historical: ReleaseDefinition = { version: "0.0.9", title: "Synthetic catalog-only history", changes: [{ type: "added", text: "Synthetic historical behavior." }] };
        RELEASES.push(historical);
        try {
            expect((await listReleases(member, { version: historical.version })).data).toEqual([{ ...historical, observedAt: null, current: false }]);
        } finally { RELEASES.pop(); }
        expect((await database().query("SELECT count(*)::int AS count FROM pact.releases")).rows[0].count).toBe(before);
        expect(await announceRelease(previous.version)).toMatchObject({ notified: 0 });
        expect((await notifications(member, {}))).toEqual([]);
        process.env.PACT_JOBS_ENABLED = "false";
        expect(await announceRelease(previous.version)).toEqual({ disabled: true });
        process.env.PACT_JOBS_ENABLED = "true";
    });
    it("records one immutable definition under concurrent web observations", async () => {
        await Promise.all([transaction(tx => recordWebRelease(tx, previous)), transaction(tx => recordWebRelease(tx, previous))]);
        expect((await database().query("SELECT count(*)::int AS count FROM pact.releases WHERE version=$1", [previous.version])).rows[0].count).toBe(1);
        await expect(transaction(tx => recordWebRelease(tx, { ...previous, title: "Different wording" }))).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const page = await listReleases(member, { version: previous.version });
        expect(page.data[0]).toMatchObject({ title: previous.title, changes: previous.changes, current: false });
        expect(page.data[0].observedAt).toMatch(/^\d{4}-/);
    });
    it("delivers bounded, concurrent, retry-safe notices, keeps muted history and skips disabled people", async () => {
        await saveInAppPreferences(muted, { releases: false, expectedVersion: 0 });
        for (let n = 0; n < 205; n++) await person();
        const passes = await Promise.all([announceRelease(previous.version), announceRelease(previous.version)]);
        expect(passes.every(pass => "notified" in pass && pass.notified === 100)).toBe(true);
        await drain(previous.version);
        const rows = (await database().query("SELECT user_id,count(*)::int AS count FROM pact.notifications WHERE event_id=(SELECT id FROM pact.releases WHERE version=$1) GROUP BY user_id", [previous.version])).rows;
        expect(rows.filter(row => people.includes(row.user_id))).toHaveLength(people.length - 1);
        expect(rows.every(row => row.count === 1 && /^\d+$/.test(row.user_id))).toBe(true);
        expect(await announceRelease(previous.version)).toMatchObject({ notified: 0 });
        expect((await notificationFeed(muted, {})).data).toEqual([]);
        const history = await notificationFeed(muted, { filter: "history" });
        expect(history.data[0]).toMatchObject({ category: "releases", data: { version: previous.version } });
        expect(notificationHref(history.data[0])).toBe(`/changelog?version=${previous.version}`);
        expect((await database().query("SELECT count(*)::int AS count FROM pact.email_deliveries e JOIN pact.notifications n ON n.id=e.notification_id WHERE n.category='releases'")).rows[0].count).toBe(0);
    });
    it("preserves numeric history and prevents an older worker announcing after a newer observation", async () => {
        await transaction(tx => recordWebRelease(tx, next));
        expect(await announceRelease(previous.version)).toMatchObject({ superseded: true, notified: 0 });
        const newMember = await person();
        await database().query("UPDATE users SET disabled=false WHERE id::text=$1", [disabled.userId]);
        await drain(next.version);
        for (const actor of [newMember, disabled]) expect((await notificationFeed(actor, {})).data.map(notice => notice.data.version)).toEqual([next.version]);
        const first = await listReleases(member, { limit: 1 });
        expect(first.data[0].version).toBe(next.version); expect(first.nextOffset).toBe(1);
        const second = await listReleases(member, { limit: 1, offset: first.nextOffset! });
        expect(second.data[0].version).toBe(previous.version);
        expect(first.currentVersion).toBe(CURRENT_VERSION);
    });
    it("reports the running version and only a well-formed short commit from the host", async () => {
        try {
            vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "0123456789ABCDEF0123456789abcdef01234567");
            expect(await listReleases(member, { limit: 1 })).toMatchObject({ currentVersion: CURRENT_VERSION, currentCommit: "0123456" });
            vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "main; DROP TABLE");
            expect((await listReleases(member, { limit: 1 })).currentCommit).toBeNull();
            vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "");
            expect((await listReleases(member, { limit: 1 })).currentCommit).toBeNull();
        } finally { vi.unstubAllEnvs(); }
    });
    it("rechecks member status and live key read permissions for release history", async () => {
        const keyId = id().slice(0, 12);
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic releases key',$1,'not-a-live-key',$2,'[]') RETURNING id", [keyId, Number(member.userId)])).rows[0];
        const actor = { ...member, keyId };
        await expect(listReleases(actor, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:read')", [key.id]);
        expect((await listReleases(actor, {})).data[0].version).toBe(next.version);
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE id=$1", [key.id]);
        await expect(listReleases(actor, {})).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await database().query("DELETE FROM api_keys WHERE id=$1", [key.id]);
        await database().query("UPDATE users SET disabled=true WHERE id::text=$1", [member.userId]);
        await expect(listReleases(member, {})).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    });
});
