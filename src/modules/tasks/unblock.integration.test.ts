import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id, transaction } from "../db";
import type { Actor } from "../identity";
import { configureBoard, createBoard, createTask, event, getTask, updateTask } from "./service";
import { fixtureCapture as capture, fixturePropose as propose, fixtureRevise as revise } from "../context/test-fixtures";
import { readContext, setState, vote } from "../context/service";
import { contextTotals } from "../overview";
import { reconcileBlockedTasks } from "./unblock";
import { processOutbox } from "../../jobs/outbox";
import { notificationSummary } from "../notifications/contracts";
import { composeEmail } from "../../jobs/email";
import type { Definition } from "./contracts";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("decision queues and dependency release", () => {
    let admin: Actor, editor: Actor, third: Actor, board: Awaited<ReturnType<typeof createBoard>>, source: { id: string };
    const make = (title: string, patch: Record<string, unknown> = {}, blockedBy?: string[], decisions?: { decision: string; blocking: boolean }[]) =>
        createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title, ...patch }, blockedBy, decisions });
    const current = (taskId: string) => getTask(editor, { boardId: board.id, taskId });
    const save = async (taskId: string, patch: Record<string, unknown> = {}, other: Record<string, unknown> = {}) => {
        const task = await current(taskId);
        return updateTask(editor, { boardId: board.id, schemaVersion: board.schema_version, taskId, expectedVersion: task.version, idempotencyKey: id(), patch, ...other });
    };
    const decision = (approvers = [admin.userId!]) => propose(admin, { title: `Dependency ruling ${id()}`, slug: `dependency-${id()}`, baseRevision: 0, kind: "ordinary", body: `Independent synthetic ruling ${id()}.`, sources: [{ sourceId: source.id, revision: 1 }], owner: admin.userId, approvers, rationale: "Synthetic dependency regression", nextAction: "Review", reviewOn: null, idempotencyKey: id() });
    const cast = (actor: Actor, p: { id: string; revision: number; policy_revision: number; base_revision: number }, decision: "approve" | "object") => vote(actor, { proposalId: p.id, revision: p.revision, policyRevision: p.policy_revision, baseRevision: p.base_revision, decision, reason: "Synthetic", idempotencyKey: id() });
    const awaiting = (actor: Actor, proposalId: string) => readContext(actor, { area: "review", id: proposalId, awaiting: actor.userId, summary: true });

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Isolated local *_test database required");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id(); process.env.PACT_JOBS_ENABLED = "true";
        const actors: Actor[] = [];
        for (const role of ["admin", "editor", "editor"] as const) {
            const row = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(row.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, editor, third] = actors;
        board = await createBoard(admin, { key: `U${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Dependency automation", timezone: "UTC", idempotencyKey: id() });
        source = await capture(editor, { title: `Dependency evidence ${id()}`, body: "Synthetic source only", provenance: { originPath: `test/${id()}`, type: "test", conversionMethod: "fixture" }, idempotencyKey: id() });
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("pauses everyone's approval queue on an effective objection, preserves carried objections and restores requests after rewording", async () => {
        const p = await decision([admin.userId!, editor.userId!, third.userId!]);
        const before = await contextTotals(third, {});
        await cast(editor, p, "approve"); await cast(editor, p, "object");
        for (const actor of [admin, editor, third]) expect(await awaiting(actor, p.id)).toHaveLength(0);
        const after = await contextTotals(third, {});
        expect(after.awaiting).toBe(before.awaiting - 1); expect(after.decisions).toBe(before.decisions - 1);
        expect(await readContext(third, { area: "review", id: p.id })).toHaveLength(1);
        const carried = await revise(admin, { proposalId: p.id, expectedRevision: p.revision, baseRevision: 0, body: p.body, sources: p.sources, owner: admin.userId, nextAction: "Prepare the revision", reviewOn: null, reason: "Owner follow-up only", idempotencyKey: id() });
        expect(await awaiting(third, p.id)).toHaveLength(0);
        const changed = await revise(admin, { proposalId: p.id, expectedRevision: carried.revision, baseRevision: 0, body: p.body + "\nRevised wording.", sources: p.sources, owner: admin.userId, nextAction: "Review new wording", reviewOn: null, reason: "Resolve objection", idempotencyKey: id() });
        for (const actor of [admin, editor, third]) expect(await awaiting(actor, p.id)).toHaveLength(1);
        await cast(editor, changed, "object"); await cast(editor, changed, "approve");
        expect(await awaiting(third, p.id)).toHaveLength(1); expect(await awaiting(editor, p.id)).toHaveLength(0);
    });

    it("follows a completed task's dependents, retains other blockers and leaves manual blocks and unrelated tasks alone", async () => {
        const a = await make("First blocker"), b = await make("Second blocker");
        const dependent = await make("Waits on both", { statusId: "blocked", assigneeId: editor.userId }, [a.id, b.id]);
        const manual = await make("Manual hold", { statusId: "blocked" });
        const unrelated = await make("Unrelated stale dependency", { statusId: "blocked" }, [b.id]);
        // Simulate an old client missing a completed blocker without running the release path.
        await database().query("UPDATE pact.tasks SET data=jsonb_set(data,'{statusId}','\"done\"') WHERE id=$1", [b.id]);
        await save(a.id, { statusId: "done" });
        const freed = await current(dependent.id);
        expect(freed.data.statusId).toBe("todo"); expect(freed.version).toBe(dependent.version + 1);
        expect(freed.data.completedAt).toBeNull(); expect(freed.data.priorityId).toBe(dependent.data.priorityId);
        expect((await current(manual.id)).data.statusId).toBe("blocked");
        expect((await current(unrelated.id)).data.statusId).toBe("blocked");
        await expect(updateTask(editor, { boardId: board.id, schemaVersion: board.schema_version, taskId: dependent.id, expectedVersion: dependent.version, idempotencyKey: id(), patch: { title: "Stale save" } })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    });

    it("checks task blockers before releasing a settled decision, then releases on the final task completion", async () => {
        const p = await decision(), blocker = await make("Implementation prerequisite");
        const waiting = await make("Mixed dependencies", { statusId: "waiting-on-decision" }, [blocker.id], [{ decision: p.id, blocking: true }]);
        await cast(admin, p, "approve");
        expect((await current(waiting.id)).data.statusId).toBe("waiting-on-decision");
        await save(blocker.id, { statusId: "canceled" });
        expect((await current(waiting.id)).data.statusId).toBe("todo");
    });

    it("waits for every task blocker and recovers decision completion when a task writer owns the board lock", async () => {
        const a = await make("First open prerequisite"), b = await make("Another dependency still open");
        const dependent = await make("Both task prerequisites", { statusId: "blocked" }, [a.id, b.id]);
        await save(a.id, { statusId: "done" });
        expect((await current(dependent.id)).data.statusId).toBe("blocked");
        await save(b.id, { statusId: "done" });
        expect((await current(dependent.id)).data.statusId).toBe("todo");
        const p = await decision(), waiting = await make("Busy-board decision dependent", { statusId: "waiting-on-decision" }, undefined, [{ decision: p.id, blocking: true }]);
        const writer = await database().connect();
        try {
            await writer.query("BEGIN"); await writer.query("SELECT id FROM pact.boards WHERE id=$1 FOR UPDATE", [board.id]);
            await cast(admin, p, "approve");
            expect((await current(waiting.id)).data.statusId).toBe("waiting-on-decision");
        } finally { await writer.query("ROLLBACK"); writer.release(); }
        await reconcileBlockedTasks();
        expect((await current(waiting.id)).data.statusId).toBe("todo");
    });

    it("keeps an open decision blocking when task blockers clear, and releases when the decision closes", async () => {
        const p = await decision(), blocker = await make("Task prerequisite");
        const waiting = await make("Decision is last", { statusId: "blocked" }, [blocker.id], [{ decision: p.id, blocking: true }]);
        await save(blocker.id, {}, { archived: true });
        expect((await current(waiting.id)).data.statusId).toBe("blocked");
        await setState(admin, { proposalId: p.id, expectedRevision: p.revision, state: "dismissed", reason: "No change needed", reviewOn: null, nextAction: "None", idempotencyKey: id() });
        expect((await current(waiting.id)).data.statusId).toBe("todo");
    });

    it("releases on removing the last link in one version, replays safely and notifies even the member who cleared it", async () => {
        const blocker = await make("External prerequisite"), waiting = await make("Unlink to proceed", { statusId: "blocked", assigneeId: editor.userId }, [blocker.id]);
        const request = { boardId: board.id, schemaVersion: board.schema_version, taskId: waiting.id, expectedVersion: waiting.version, idempotencyKey: id(), patch: {}, blockedBy: [] };
        const result = await updateTask(editor, request);
        expect(result.data.statusId).toBe("todo"); expect(result.version).toBe(waiting.version + 1);
        expect(await updateTask(editor, request)).toEqual(JSON.parse(JSON.stringify(result)));
        await processOutbox(1000); await processOutbox(1000);
        const notices = (await database().query("SELECT * FROM pact.notifications WHERE task_id=$1 AND data->>'blockersRemoved'='true' AND user_id=$2", [waiting.id, editor.userId])).rows;
        expect(notices).toHaveLength(1); expect(notificationSummary(notices[0])).toContain("All blockers cleared");
        const email = await composeEmail(database(), notices[0], "updates");
        expect(email?.subject).toContain("All blockers cleared"); expect(email?.text).toContain("ready status");
        const manual = await save(waiting.id, { statusId: "blocked" });
        await reconcileBlockedTasks();
        expect((await current(waiting.id)).version).toBe(manual.version);
        expect((await current(waiting.id)).data.statusId).toBe("blocked");
    });

    it("recovers legacy missed closures and removed links once across concurrent workers without touching manual blocks", async () => {
        const blocker = await make("Legacy completed blocker"), first = await make("Legacy linked follower", { statusId: "blocked" }, [blocker.id]);
        const removed = await make("Legacy removed link", { statusId: "blocked" }, [blocker.id]);
        await save(removed.id, {}, { blockedBy: [] });
        // Recreate the old application's missed status change and remove its new internal marker.
        await database().query("UPDATE pact.tasks SET data=(jsonb_set(data,'{statusId}','\"blocked\"')-'dependencyBlocked') WHERE id=ANY($1::uuid[])", [[first.id, removed.id]]);
        await database().query("UPDATE pact.tasks SET data=jsonb_set(data,'{statusId}','\"done\"') WHERE id=$1", [blocker.id]);
        const manual = await make("Unlinked manual reason", { statusId: "blocked" });
        await database().query("UPDATE pact.tasks SET data=data-'dependencyBlocked' WHERE id=$1", [manual.id]);
        const start = await current(first.id);
        await Promise.all([reconcileBlockedTasks(100), reconcileBlockedTasks(100)]);
        expect((await current(first.id)).data.statusId).toBe("todo"); expect((await current(first.id)).version).toBe(start.version + 1);
        expect((await current(removed.id)).data.statusId).toBe("todo"); expect((await current(manual.id)).data.statusId).toBe("blocked");
        const version = (await current(first.id)).version;
        await reconcileBlockedTasks(); expect((await current(first.id)).version).toBe(version);
        process.env.PACT_JOBS_ENABLED = "false";
        try { expect(await reconcileBlockedTasks()).toEqual({ disabled: true }); } finally { process.env.PACT_JOBS_ENABLED = "true"; }
    });

    it("uses a live custom ready status, returns consistent create fields and preserves boards without a ready status", async () => {
        const fresh = await createBoard(admin, { key: `C${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Custom dependency statuses", timezone: "UTC", idempotencyKey: id() });
        // Statuses retire rather than disappear, so the defaults stay on the board, retired.
        const definition: Definition = { ...fresh.definition, statuses: [...(fresh.definition as Definition).statuses.map(s => ({ ...s, retired: true })),
            { id: "hold", label: "On hold", category: "blocked" as const }, { id: "finished", label: "Finished", category: "done" as const },
            { id: "old-ready", label: "Old ready", category: "active" as const, retired: true }, { id: "queue", label: "Queue", category: "backlog" as const },
        ] };
        await configureBoard(admin, { boardId: fresh.id, expectedSchemaVersion: fresh.schema_version, definition, idempotencyKey: id() });
        const create = (statusId: string, blockedBy?: string[]) => createTask(editor, { boardId: fresh.id, schemaVersion: fresh.schema_version + 1, idempotencyKey: id(), patch: { title: `Custom task ${id()}`, statusId }, blockedBy });
        const closed = await create("finished"), follower = await create("hold", [closed.id]);
        expect(follower.data.statusId).toBe("queue"); expect((follower as unknown as { status_id: string }).status_id).toBe("queue");
        await updateTask(editor, { boardId: fresh.id, schemaVersion: fresh.schema_version + 1, taskId: follower.id, expectedVersion: follower.version, idempotencyKey: id(), patch: { statusId: "finished" } });
        await configureBoard(admin, { boardId: fresh.id, expectedSchemaVersion: fresh.schema_version + 1, definition: { ...definition, statuses: definition.statuses.map(s => s.id === "queue" ? { ...s, retired: true } : s) }, idempotencyKey: id() });
        const held = await createTask(editor, { boardId: fresh.id, schemaVersion: fresh.schema_version + 2, idempotencyKey: id(), patch: { title: "No ready status", statusId: "hold" }, blockedBy: [closed.id] });
        await reconcileBlockedTasks(1);
        expect((await getTask(editor, { boardId: fresh.id, taskId: held.id })).data.statusId).toBe("hold");
    });

    it("recognizes blocker links saved by an older writer that retained a previous episode's cleared marker", async () => {
        const a = await make("Completed earlier prerequisite"), follower = await make("Upgrade follower", { statusId: "blocked" }, [a.id]);
        await save(a.id, { statusId: "done" });
        expect((await current(follower.id)).data.dependencyBlocked).toBe(false);
        const b = await make("New prerequisite during rollout");
        // The older application copies stored task.data when saving and does not maintain dependencyBlocked.
        // Reproduce that writer adding a blocker and parking the task after an earlier automatic release.
        await database().query("UPDATE pact.tasks SET data=jsonb_set(data,'{statusId}','\"blocked\"'),version=version+1 WHERE id=$1", [follower.id]);
        await database().query("INSERT INTO pact.task_blockers(task_id,blocker_id,actor) VALUES($1,$2,$3)", [follower.id, b.id, `user:${editor.userId}`]);
        await save(b.id, { statusId: "done" });
        expect((await current(follower.id)).data.statusId).toBe("todo");
        // The recurring check must recover the same retained-marker state if the immediate check was missed.
        await database().query("UPDATE pact.tasks SET data=jsonb_set(data,'{statusId}','\"blocked\"'),version=version+1 WHERE id=$1", [follower.id]);
        await reconcileBlockedTasks();
        expect((await current(follower.id)).data.statusId).toBe("todo");
        await transaction(async tx => {
            // Older writes also recorded the real task blockers they removed, even while copying the marker.
            const before = { ...(await current(follower.id)).data, statusId: "blocked" };
            await tx.query("DELETE FROM pact.task_blockers WHERE task_id=$1", [follower.id]);
            const changed = (await tx.query("UPDATE pact.tasks SET data=$2,version=version+1 WHERE id=$1 RETURNING version", [follower.id, JSON.stringify(before)])).rows[0];
            await event(tx, editor, board.id, follower.id, "tasks.update", { before, after: before, version: changed.version, blockedBy: { before: [{ id: a.id, key: a.task_key }, { id: b.id, key: b.task_key }], after: [] } });
        });
        await reconcileBlockedTasks();
        expect((await current(follower.id)).data.statusId).toBe("todo");
        const p = await decision();
        await database().query("UPDATE pact.tasks SET data=jsonb_set(data,'{statusId}','\"blocked\"'),version=version+1 WHERE id=$1", [follower.id]);
        await database().query("INSERT INTO pact.task_decisions(task_id,proposal_id,blocking,created_by) VALUES($1,$2,true,$3)", [follower.id, p.id, `user:${editor.userId}`]);
        await reconcileBlockedTasks();
        expect((await current(follower.id)).data.statusId).toBe("blocked");
        await setState(admin, { proposalId: p.id, expectedRevision: p.revision, state: "dismissed", reason: "Earlier writer fixture settled", reviewOn: null, nextAction: "None", idempotencyKey: id() });
        expect((await current(follower.id)).data.statusId).toBe("todo");
        const informational = await make("Manual hold with reading link", { statusId: "blocked" }, undefined, [{ decision: p.id, blocking: false }]);
        await reconcileBlockedTasks();
        expect((await current(informational.id)).data.statusId).toBe("blocked");
    });
});
