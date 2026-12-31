import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../modules/db";
import { OUTBOX_ATTEMPTS, outboxBackoffSeconds, processOutbox } from "./outbox";

describe("outbox backoff", () => {
    it("waits 30 seconds, doubles, and never waits more than an hour", () => {
        expect([1, 2, 3, 8, 20].map(outboxBackoffSeconds)).toEqual([30, 60, 120, 3600, 3600]);
    });
});

/** One entry that cannot be delivered must not undo or hold up the rest of its batch. */
describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("outbox entries fail alone", () => {
    let userId: string;
    const queue = async (payload: Record<string, unknown>, data: Record<string, unknown> = {}) => {
        const eventId = id();
        await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,NULL,NULL,$2,$3,$4)", [eventId, `user:${userId}`, String(payload.operation), JSON.stringify(data)]);
        await database().query("INSERT INTO pact.outbox(id,payload) VALUES($1,$2)", [eventId, JSON.stringify(payload)]);
        return eventId;
    };
    const row = async (eventId: string) => (await database().query("SELECT state,attempts,last_error,available_at>now() AS later FROM pact.outbox WHERE id=$1", [eventId])).rows[0];

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Isolated local *_test database required");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_JOBS_ENABLED = "true";
        userId = String((await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id", [`${id()}@synthetic.invalid`])).rows[0].id);
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("retries a failing entry later and still finishes the others", async () => {
        // An entry for a task that does not exist, with someone to tell, cannot be delivered.
        const broken = await queue({ boardId: null, taskId: id(), operation: "tasks.comment" }, { mentions: [userId] });
        const fine = await queue({ boardId: null, operation: "boards.configure" });
        const result = await processOutbox(1000) as { failed: number };
        expect(result.failed).toBeGreaterThanOrEqual(1);
        expect(await row(fine)).toMatchObject({ state: "done", attempts: 1, last_error: null });
        expect(await row(broken)).toMatchObject({ state: "pending", attempts: 1, later: true });
        expect((await row(broken)).last_error).toBeTruthy();
        // Waiting out its backoff, it is skipped rather than retried at once.
        await processOutbox(1000);
        expect(await row(broken)).toMatchObject({ attempts: 1 });
        // On its last attempt it is set aside as failed for an operator.
        await database().query("UPDATE pact.outbox SET attempts=$2,available_at=now() WHERE id=$1", [broken, OUTBOX_ATTEMPTS - 1]);
        await processOutbox(1000);
        expect(await row(broken)).toMatchObject({ state: "failed", attempts: OUTBOX_ATTEMPTS });
    });

    it("keeps marking an entry done inside its savepoint, so a failure there undoes that entry alone", async () => {
        const healthy = await queue({ boardId: null, operation: "boards.configure" });
        const failing = await queue({ boardId: null, operation: "boards.configure" });
        // A database error at the moment the entry is marked done.
        await database().query(`CREATE OR REPLACE FUNCTION pact.test_refuse_done() RETURNS trigger AS $$ BEGIN
            IF NEW.state='done' AND NEW.id='${failing}' THEN RAISE EXCEPTION 'synthetic failure marking done'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
        await database().query("CREATE TRIGGER test_refuse_done BEFORE UPDATE ON pact.outbox FOR EACH ROW EXECUTE FUNCTION pact.test_refuse_done()");
        try { await processOutbox(1000); }
        finally { await database().query("DROP TRIGGER test_refuse_done ON pact.outbox"); await database().query("DROP FUNCTION pact.test_refuse_done()"); }
        expect(await row(healthy)).toMatchObject({ state: "done", attempts: 1 });
        expect(await row(failing)).toMatchObject({ state: "pending", attempts: 1, later: true });
        expect((await row(failing)).last_error).toContain("synthetic failure");
    });

    it("still commits the rest of the batch when recording a failed entry's retry fails too", async () => {
        const healthy = await queue({ boardId: null, operation: "boards.configure" });
        const failing = await queue({ boardId: null, operation: "boards.configure" });
        await database().query(`CREATE OR REPLACE FUNCTION pact.test_refuse_all() RETURNS trigger AS $$ BEGIN
            IF NEW.id='${failing}' THEN RAISE EXCEPTION 'synthetic failure on every update'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
        await database().query("CREATE TRIGGER test_refuse_all BEFORE UPDATE ON pact.outbox FOR EACH ROW EXECUTE FUNCTION pact.test_refuse_all()");
        try { await processOutbox(1000); }
        finally { await database().query("DROP TRIGGER test_refuse_all ON pact.outbox"); await database().query("DROP FUNCTION pact.test_refuse_all()"); }
        expect(await row(healthy)).toMatchObject({ state: "done", attempts: 1 });
        expect(await row(failing)).toMatchObject({ state: "pending", attempts: 0 });
    });

    it("logs a malformed operation safely and keeps the batch", async () => {
        const healthy = await queue({ boardId: null, operation: "boards.configure" });
        const eventId = id();
        await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,NULL,NULL,$2,'malformed','{}')", [eventId, `user:${userId}`]);
        await database().query("INSERT INTO pact.outbox(id,payload) VALUES($1,$2)", [eventId, JSON.stringify({ boardId: null, taskId: id(), operation: { nested: true } })]);
        await processOutbox(1000);
        expect(await row(healthy)).toMatchObject({ state: "done" });
    });

    it("sets aside a row whose retry cannot be recorded, so the rows behind it are delivered", async () => {
        const stuck = await queue({ boardId: null, operation: "boards.configure" });
        await database().query("UPDATE pact.outbox SET available_at=now()-interval '1 day' WHERE id=$1", [stuck]);
        const behind = await queue({ boardId: null, operation: "boards.configure" });
        await database().query("UPDATE pact.outbox SET available_at=now()-interval '1 hour' WHERE id=$1", [behind]);
        await database().query(`CREATE OR REPLACE FUNCTION pact.test_refuse_stuck() RETURNS trigger AS $$ BEGIN
            IF NEW.id='${stuck}' THEN RAISE EXCEPTION 'synthetic failure on every update'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
        await database().query("CREATE TRIGGER test_refuse_stuck BEFORE UPDATE ON pact.outbox FOR EACH ROW EXECUTE FUNCTION pact.test_refuse_stuck()");
        // Each pass happens after the previous deferral has run out, as with a worker on a one-minute schedule.
        try { for (let pass = 0; pass < 3; pass++) { await database().query("UPDATE pact.outbox_deferred SET until=now()-interval '1 second' WHERE id=$1", [stuck]); await processOutbox(1); } }
        finally { await database().query("DROP TRIGGER test_refuse_stuck ON pact.outbox"); await database().query("DROP FUNCTION pact.test_refuse_stuck()"); }
        expect(await row(behind)).toMatchObject({ state: "done" });
        expect((await database().query("SELECT 1 FROM pact.outbox_deferred WHERE id=$1", [stuck])).rowCount).toBe(1);
        // Once its fault is fixed, the set-aside row is delivered and its deferral cleared.
        await database().query("UPDATE pact.outbox_deferred SET until=now()-interval '1 second' WHERE id=$1", [stuck]);
        await processOutbox(1000);
        expect(await row(stuck)).toMatchObject({ state: "done" });
        expect((await database().query("SELECT 1 FROM pact.outbox_deferred WHERE id=$1", [stuck])).rowCount).toBe(0);
    });
});
