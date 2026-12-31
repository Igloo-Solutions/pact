import { Temporal } from "@js-temporal/polyfill";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database, id } from "../modules/db";
import type { Actor } from "../modules/identity";
import { createBoard, createTask, updateTask } from "../modules/tasks/service";
import { dailyDigest } from "./digest";
import { composeEmail } from "./email";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("morning daily summaries", () => {
    let admin: Actor, assignee: Actor, board: Awaited<ReturnType<typeof createBoard>>;
    const saved = { ...process.env };
    const makeBoard = (timezone = "America/New_York") => createBoard(admin, {
        key: `D${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`,
        name: "Morning summary fixture", timezone, idempotencyKey: id(),
    });
    const task = (patch: Record<string, unknown>, target = board) => createTask(admin, {
        boardId: target.id, schemaVersion: target.schema_version, idempotencyKey: id(),
        patch: { title: "Summary fixture", assigneeId: assignee.userId, ...patch },
    });
    const summaries = (target = board) => database().query(
        "SELECT * FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='daily-digest' AND data->>'boardId'=$2 ORDER BY created_at,id",
        [assignee.userId, target.id],
    ).then(result => result.rows);

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        Object.assign(process.env, { DATABASE_URL: uri.toString(), PACT_JOBS_ENABLED: "true", PACT_EMAIL_ENABLED: "false", PACT_EXTERNAL_EFFECTS_ENABLED: "false", WIKI_PUBLIC_ORIGIN: "https://pact.synthetic.invalid" });
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"] as const) {
            const user = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`digest-${role}-${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(user.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, assignee] = actors;
    });
    beforeEach(async () => { board = await makeBoard(); });
    afterAll(async () => {
        for (const key of ["DATABASE_URL", "PACT_JOBS_ENABLED", "PACT_EMAIL_ENABLED", "PACT_EXTERNAL_EFFECTS_ENABLED", "WIKI_PUBLIC_ORIGIN"]) {
            if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
        }
        await database().end();
        delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool;
    });

    it("waits until 8 AM and generates once when workers overlap or run again later", async () => {
        await task({ dueDate: "2026-10-09" });
        await dailyDigest(Temporal.Instant.from("2026-10-09T04:00:00Z"));
        await dailyDigest(Temporal.Instant.from("2026-10-09T11:59:59.999999999Z"));
        expect(await summaries()).toEqual([]);
        const morning = Temporal.Instant.from("2026-10-09T12:00:00Z");
        await Promise.all([dailyDigest(morning), dailyDigest(morning)]);
        await dailyDigest(Temporal.Instant.from("2026-10-10T03:59:59Z"));
        expect(await summaries()).toMatchObject([{ data: { localDate: "2026-10-09", title: "1 task due or scheduled for review" } }]);
    });

    it.each([
        ["2026-03-07", "2026-03-07T13:00:00Z"],
        ["2026-03-08", "2026-03-08T12:00:00Z"],
        ["2026-10-31", "2026-10-31T12:00:00Z"],
        ["2026-11-01", "2026-11-01T13:00:00Z"],
    ])("keeps 8 AM local on %s across daylight-saving changes", async (day, instant) => {
        await task({ dueDate: day });
        const morning = Temporal.Instant.from(instant);
        await dailyDigest(morning.subtract({ nanoseconds: 1 }));
        expect(await summaries()).toEqual([]);
        await dailyDigest(morning);
        expect(await summaries()).toMatchObject([{ data: { localDate: day } }]);
    });

    it("uses each board's timezone independently", async () => {
        const chicago = await makeBoard("America/Chicago");
        await task({ dueDate: "2026-10-09" });
        await task({ dueDate: "2026-10-09" }, chicago);
        await dailyDigest(Temporal.Instant.from("2026-10-09T12:00:00Z"));
        expect(await summaries()).toHaveLength(1);
        expect(await summaries(chicago)).toEqual([]);
        await dailyDigest(Temporal.Instant.from("2026-10-09T13:00:00Z"));
        expect(await summaries()).toHaveLength(1);
        expect(await summaries(chicago)).toHaveLength(1);
    });

    it("catches up later that day without generating summaries for missed dates", async () => {
        await task({ dueDate: "2026-10-08" });
        await dailyDigest(Temporal.Instant.from("2026-10-10T19:35:00Z"));
        expect(await summaries()).toMatchObject([{ data: { localDate: "2026-10-10" } }]);
    });

    it("includes only eligible dates and explains the selection in the composed email", async () => {
        const included = [];
        for (const patch of [
            { title: "Due today", dueDate: "2026-10-09" },
            { title: "Overdue", dueDate: "2026-10-08" },
            { title: "Review today", reviewOn: "2026-10-09" },
            { title: "Review overdue", reviewOn: "2026-10-08", statusId: "in-review" },
        ]) included.push(await task(patch));
        for (const patch of [
            { title: "Undated work" },
            { title: "Undated review", statusId: "in-review" },
            { title: "Future deadline", dueDate: "2026-10-10" },
            { title: "Future review", reviewOn: "2026-10-10", statusId: "in-review" },
            { title: "Completed", dueDate: "2026-10-09", statusId: "done" },
            { title: "Canceled", dueDate: "2026-10-09", statusId: "canceled" },
            { title: "Unassigned", dueDate: "2026-10-09", assigneeId: null },
            { title: "Another person's task", dueDate: "2026-10-09", assigneeId: admin.userId },
        ]) await task(patch);
        const archived = await task({ title: "Archived", dueDate: "2026-10-09" });
        await updateTask(admin, { boardId: board.id, taskId: archived.id, schemaVersion: board.schema_version, expectedVersion: archived.version, archived: true, patch: {}, idempotencyKey: id() });
        await dailyDigest(Temporal.Instant.from("2026-10-09T12:00:00Z"));
        const rows = await summaries();
        expect(rows).toMatchObject([{ data: { title: "4 tasks due or scheduled for review" } }]);
        const email = await composeEmail(database(), rows[0], "digest");
        expect(email?.subject).toBe("4 tasks are due or scheduled for review on Morning summary fixture");
        expect(email?.text).toContain("These tasks have a due date or review date of today or earlier.");
        for (const item of included) expect(email?.text).toContain(item.data.title);
        for (const title of ["Undated work", "Undated review", "Future deadline", "Future review", "Completed", "Canceled", "Unassigned", "Another person's task", "Archived"]) expect(email?.text).not.toContain(title);
    });

    it("does not generate an empty summary for undated In review tasks", async () => {
        await task({ statusId: "in-review" });
        await dailyDigest(Temporal.Instant.from("2026-10-09T12:00:00Z"));
        expect(await summaries()).toEqual([]);
    });

    it("respects the disabled jobs switch", async () => {
        await task({ dueDate: "2026-10-09" });
        process.env.PACT_JOBS_ENABLED = "false";
        try {
            expect(await dailyDigest(Temporal.Instant.from("2026-10-09T12:00:00Z"))).toEqual({ disabled: true });
            expect(await summaries()).toEqual([]);
        } finally { process.env.PACT_JOBS_ENABLED = "true"; }
    });
});
