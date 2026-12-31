import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { boards, configureBoard, createBoard, createTask, updateTask, type Board, type Task } from "./service";
import { listEvents } from "./feed";

const enabled = !!process.env.PACT_TEST_DATABASE_URL;

describe.skipIf(!enabled)("board guides and the duplicate check on tasks.create", () => {
    let admin: Actor, editor: Actor, board: Board;
    const make = (title: string, extra: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) =>
        createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title, ...patch }, ...extra }) as Promise<Task & { similar?: { key: string }[] }>;
    const refusal = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { return error as { code: string; message: string; details: { matches: { key: string; id: string }[] } }; } throw new Error("expected a refusal"); };

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id();
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"]) { const row = (await database().query("INSERT INTO public.users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${role}-${id()}@synthetic.invalid`, role])).rows[0]; actors.push({ userId: String(row.id), role: role as Actor["role"], scopes: [], sectionScopes: [] }); }
        [admin, editor] = actors;
        board = await createBoard(admin, { key: `D${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Duplicate board", timezone: "UTC", idempotencyKey: id() });
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("holds a close title match until each match has a reason, and keeps the reasons", async () => {
        const first = await make("Export the board to CSV");
        const held = await refusal(make("Export board to CSV for finance"));
        expect(held.code).toBe("POSSIBLE_DUPLICATE");
        expect(held.message).toContain(first.task_key);
        expect(held.details.matches.map(m => m.key)).toEqual([first.task_key]);

        const reason = "Finance needs a different column set and a monthly schedule";
        const saved = await make("Export board to CSV for finance", { notDuplicate: { [first.task_key.toLowerCase()]: reason } });
        expect(saved.task_key).not.toBe(first.task_key);
        const feed = await listEvents(editor, { boardId: board.id, taskId: saved.id });
        expect(feed.data.find(e => e.operation === "tasks.create")?.data).toMatchObject({ notDuplicate: [{ key: first.task_key, id: first.id, reason }] });

        // Both are open now, so a third close title needs a reason for each.
        const both = await refusal(make("Export the board to CSV", { notDuplicate: { [first.task_key]: "x" } }));
        expect(both.details.matches.map(m => m.key)).toEqual([saved.task_key]);
    });

    it("skips closed, archived and parent tasks, and only warns about similar wording", async () => {
        const done = await make("Rotate the webhook signing secret", {}, { statusId: "done" });
        expect((await make("Rotate the webhook signing secret")).task_key).not.toBe(done.task_key);

        const parent = await make("Payments page redesign");
        await make("Payments page redesign", {}, { parentId: parent.id }).catch(error => { throw new Error(`subtask held against its parent: ${error.message}`); });

        const archived = await make("Quarterly vendor review");
        await updateTask(editor, { boardId: board.id, taskId: archived.id, schemaVersion: board.schema_version, expectedVersion: archived.version, idempotencyKey: id(), patch: {}, archived: true });
        await make("Quarterly vendor review");

        const warned = await make("Slow reports", {}, { description: "The nightly ledger reconciliation report times out on large ledgers." });
        const similar = await make("Make the nightly job faster", {}, { description: "Ledger reconciliation report times out for large ledgers every night." });
        expect(similar.similar?.map(m => m.key)).toContain(warned.task_key);
    });

    it("hands out a board's guide with boards.list without moving its schema version", async () => {
        const before = (await boards(admin)).find(b => b.id === board.id)!;
        expect(before.guide).toBe("");
        expect(before.guide_updated_at).toBeNull();
        const guide = "Who does what\n- @lead decides scope\n\nClock\n- Comment times read as UTC";
        await configureBoard(admin, { boardId: board.id, expectedSchemaVersion: before.schema_version, guide: `${guide}\r\n`, idempotencyKey: id() });
        const after = (await boards(editor)).find(b => b.id === board.id)!;
        expect(after.guide).toBe(guide);
        expect(after.guide_updated_at).not.toBeNull();
        expect(after.schema_version).toBe(before.schema_version);
        // A write made against the schema version read before the guide changed still saves.
        await make("Unrelated task after the guide changed");
        await expect(configureBoard(editor, { boardId: board.id, expectedSchemaVersion: after.schema_version, guide: "", idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const renamed = await configureBoard(admin, { boardId: board.id, expectedSchemaVersion: after.schema_version, name: "Duplicate board renamed", idempotencyKey: id() }) as Board;
        expect(renamed.schema_version).toBe(after.schema_version + 1);
        expect(renamed.guide).toBe(guide);
    });
});
