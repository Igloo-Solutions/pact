import { Client } from "pg";
import { deliverWebhooks } from "../../jobs/webhooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { database, id } from "../db";
import type { Team } from "../teams";
import type { Actor } from "../identity";
import { operations } from "../operations";
import { toolInputShape } from "../../mcp/input-schemas";
import { runSchedules } from "../../jobs/recurrence";
import { processOutbox } from "../../jobs/outbox";
import { composeEmail } from "../../jobs/email";
import { notificationSummary, type Notification } from "../notifications/contracts";
import { configureBoard, createBoard, type Board, type Task } from "./service";
import type { Definition } from "./contracts";
import type { ReviewState } from "./review";

type Detail = Task & { review: ReviewState; comments: { id: string; body: string; actor: string }[]; activity: { operation: string; actor: string; data: Record<string, unknown> }[] };
type Decided = Task & { review: { statement: string; returnedTo?: string } };

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("review decisions", () => {
    let admin: Actor, builder: Actor, reviewer: Actor, bystander: Actor, reader: Actor, builderAgent: Actor, reviewerAgent: Actor;
    let board: Board;
    const run = <T = Task>(actor: Actor, operation: string, input: Record<string, unknown>) => operations[operation](actor, input) as Promise<T>;
    const get = (taskId: string, actor = admin) => run<Detail>(actor, "tasks.get", { boardId: board.id, taskId });
    const make = (actor: Actor, patch: Record<string, unknown> = {}, on = board) => run(actor, "tasks.create", { boardId: on.id, schemaVersion: on.schema_version, idempotencyKey: id(), patch: { title: `Synthetic review ${id()}`, ...patch } });
    const save = async (actor: Actor, taskId: string, patch: Record<string, unknown>) => {
        const task = await get(taskId);
        return run(actor, "tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId, expectedVersion: task.version, idempotencyKey: id(), patch });
    };
    const approve = (actor: Actor, task: Task, extra: Record<string, unknown> = {}) => run<Decided>(actor, "tasks.approve", { boardId: task.board_id, taskId: task.id, expectedVersion: task.version, idempotencyKey: id(), ...extra });
    const sendBack = (actor: Actor, task: Task, extra: Record<string, unknown> = {}) => run<Decided>(actor, "tasks.request_changes", { boardId: task.board_id, taskId: task.id, expectedVersion: task.version, reason: "The total is wrong", idempotencyKey: id(), ...extra });
    /** Built by the builder, handed to the reviewer and moved to review in one save. */
    const handedOver = async (by = builder, holder: string = builder.userId!) => { const task = await make(by, { assigneeId: holder, statusId: "in-progress" }); return save(by, task.id, { assigneeId: reviewer.userId, statusId: "in-review" }); };
    const agentFor = async (sponsor: Actor, handle: string): Promise<Actor> => {
        const agentId = id(), keyId = id();
        await database().query("INSERT INTO pact.agents(id,handle,name,description,sponsor_user_id,created_by) VALUES($1,$2,$2,'',$3,'synthetic')", [agentId, handle, sponsor.userId]);
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids,agent_id) VALUES('Review test',$1,'synthetic',$2,$3,$4) RETURNING id", [keyId, Number(sponsor.userId), JSON.stringify([board.id]), agentId])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'tasks:write')", [key.id]);
        return { ...sponsor, keyId, agentId, scopes: ["tasks:read", "tasks:write"] };
    };
    const notices = async (actor: Actor, taskId: string) => (await run<{ data: Notification[] }>(actor, "notifications.feed", { filter: "history", limit: 100 })).data.filter(n => n.task_id === taskId);

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Isolated local *_test database required");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id(); process.env.PACT_JOBS_ENABLED = "true";
        const people: Actor[] = [];
        for (const [name, role] of [["Ada", "admin"], ["Bea", "editor"], ["Cy", "editor"], ["Dee", "editor"], ["Eve", "reader"]] as const) {
            const row = (await database().query("INSERT INTO users(email,role,disabled,display_name) VALUES($1,$2,false,$3) RETURNING id", [`${id()}@synthetic.invalid`, role, name])).rows[0];
            await database().query("UPDATE users SET handle=$1 WHERE id=$2", [name.toLowerCase() + "-" + id().slice(0, 8), row.id]);
            people.push({ userId: String(row.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, builder, reviewer, bystander, reader] = people;
        board = await createBoard(admin, { key: `R${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Reviews", timezone: "UTC", idempotencyKey: id() });
        const suffix = id().slice(0, 8);
        builderAgent = await agentFor(builder, `bea-${suffix}`); reviewerAgent = await agentFor(reviewer, `cy-${suffix}`);
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    describe("teams and available work", () => {
        const team = (members = [reviewer.userId!, bystander.userId!], extra = {}, actor = admin) =>
            run<Team>(actor, "teams.save", { name: "Quality", handle: "qa-" + id().slice(0, 8), members, idempotencyKey: id(), ...extra });
        const take = (actor: Actor, task: Task) => run(actor, "tasks.take", { boardId: board.id, taskId: task.task_key, idempotencyKey: id() });
        const release = (actor: Actor, task: Task) => run(actor, "tasks.release", { boardId: board.id, taskId: task.id, expectedVersion: task.version, idempotencyKey: id() });
        const offeredReview = async () => {
            const qa = await team(), task = await make(builder, { assigneeId: builder.userId, statusId: "in-progress" });
            return save(builder, task.id, { statusId: "in-review", availableTo: ["@" + qa.handle, "team:" + qa.id] });
        };
        const listed = async (actor: Actor, view: string, task: Task) => (await run<{ data: Task[] }>(actor, "tasks.list", {
            boardId: board.id, query: { view, filters: [{ field: "key", op: "eq", value: task.task_key }] },
        })).data;

        const archive = (qa: Team, actor = admin) => team([], { teamId: qa.id, expectedVersion: qa.version, archived: true }, actor);

        it("previews assignments and sponsored offers without changing who can take them", async () => {
            const qa = await team([reviewer.userId!, reader.userId!]);
            const offer = await make(admin, { availableTo: ["team:" + qa.id] });
            const assigned = await make(admin, { assigneeId: reviewer.userId });
            await make(admin, { assigneeId: reviewer.userId });
            const list = (forMember: string, view = "available", cursor?: string, actor = builder) =>
                run<{ data: Task[]; nextCursor: string }>(actor, "tasks.list", {
                    boardId: board.id, forMember, query: { view, ...(view === "available" ? {
                        filters: [{ field: "key", op: "eq", value: offer.task_key }],
                    } : { limit: 1, cursor }) },
                });
            const totals = (forMember: string) => run(builder, "tasks.totals", { boardId: board.id, forMember });
            const first = await list(reviewer.userId!, "my-open");
            expect(first.nextCursor).toBeTruthy();
            expect(first.data[0].data.assigneeId).toBe(assigned.data.assigneeId);
            await expect(list(builder.userId!, "my-open", first.nextCursor)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
            for (const target of [reviewer.userId!, reviewerAgent.agentId!]) {
                expect((await list(target)).data).toMatchObject([{ id: offer.id, availability: { canTake: false } }]);
                expect((await list(target, "available", undefined, reader)).data).toMatchObject([{ id: offer.id, availability: { canTake: false } }]);
                expect(await totals(target)).toMatchObject({ available: 1, open: target === reviewer.userId ? 2 : 0 });
            }
            const readerAgent = await agentFor(reader, "observer-" + id().slice(0, 8));
            for (const target of [reader.userId!, readerAgent.agentId!]) {
                expect((await list(target)).data).toEqual([]);
                expect(await totals(target)).toMatchObject({ available: 0 });
            }
            expect((await list(reviewerAgent.agentId!, "available", undefined, reviewer)).data)
                .toMatchObject([{ id: offer.id, availability: { canTake: true } }]);
            const disabled = await agentFor(builder, "retired-" + id().slice(0, 8));
            await database().query("UPDATE pact.agents SET disabled=true WHERE id=$1", [disabled.agentId]);
            for (const target of [id(), disabled.agentId!]) {
                const invalid = { code: "VALIDATION_ERROR", message: expect.stringContaining("forMember") };
                await expect(list(target)).rejects.toMatchObject(invalid);
                await expect(totals(target)).rejects.toMatchObject(invalid);
            }
        });

        it("blocks the last live team and hides inaccessible blocker keys", async () => {
            const a = await team(), b = await team(), key = await agentFor(admin, "scope-" + id().slice(0, 8));
            const task = await make(admin, { availableTo: ["team:" + a.id, "team:" + b.id] });
            await archive(a);
            await expect(archive(b)).rejects.toMatchObject({ details: { keys: [task.task_key] } });
            await database().query("UPDATE api_keys SET board_ids='[]' WHERE key_id=$1", [key.keyId]);
            await expect(archive(b, key)).rejects.toMatchObject({ details: { keys: [], hidden: 1 }, message: expect.not.stringContaining(task.task_key) });
        });

        it("does not name a single hidden archive blocker", async () => {
            const qa = await team(), key = await agentFor(admin, "scope-" + id().slice(0, 8));
            const task = await make(admin, { availableTo: ["team:" + qa.id] });
            await database().query("UPDATE api_keys SET board_ids='[]' WHERE key_id=$1", [key.keyId]);
            await expect(archive(qa, key)).rejects.toMatchObject({ details: { keys: [], hidden: 1 }, message: expect.not.stringContaining(task.task_key) });
        });

        it("rejects a dead pool and finds stale offers in Unassigned", async () => {
            const qa = await team(), held = await take(reviewer, await make(admin, { availableTo: ["team:" + qa.id] }));
            await archive(qa);
            await expect(release(reviewer, held)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/change the offer/i) });
            await save(admin, held.id, { assigneeId: null });
            expect(await listed(admin, "unassigned", held)).toMatchObject([{ availability: { live: false } }]);
        });

        it("keeps empty teams out of the live pool", async () => {
            const qa = await team([]);
            const task = await make(admin, { availableTo: ["team:" + qa.id] });
            expect(await listed(admin, "unassigned", task)).toMatchObject([{ availability: { live: false } }]);
        });

        it("recovers offers to disabled members and agents in Unassigned", async () => {
            const bot = await agentFor(builder, "disabled-" + id().slice(0, 8));
            const member = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id", [id() + "@synthetic.invalid"])).rows[0];
            const task = await make(admin, { availableTo: [String(member.id),bot.agentId] });
            await database().query("UPDATE users SET disabled=true WHERE id=$1", [member.id]);
            expect(await listed(admin, "unassigned", task)).toEqual([]);
            await database().query("UPDATE pact.agents SET disabled=true WHERE id=$1", [bot.agentId]);
            expect(await listed(admin, "unassigned", task)).toMatchObject([{ availability: { live: false } }]);
        });

        it("does not advertise offers to readers or read-only keys", async () => {
            const key = await agentFor(admin, "read-" + id().slice(0, 8));
            await database().query("DELETE FROM api_keys_scopes WHERE value='tasks:write' AND parent_id=(SELECT id FROM api_keys WHERE key_id=$1)", [key.keyId]);
            const task = await make(builder, { availableTo: [reader.userId, admin.userId] });
            for (const actor of [reader, key]) {
                expect.soft((await get(task.id, actor)).availability?.canTake).toBe(false);
                expect.soft(await listed(actor, "available", task)).toEqual([]);
                expect.soft(await run(actor, "tasks.totals", { boardId: board.id })).toMatchObject({ available: 0 });
            }
            await processOutbox(1000);
            expect(await notices(reader, task.id)).toEqual([]);
        });

        it("locks the board before the task even for a reader giving back their own work", async () => {
            const task = await make(admin, { assigneeId: reader.userId, availableTo: [reviewer.userId] });
            const query = vi.spyOn(Client.prototype, "query");
            try {
                expect((await release(reader, task)).data.assigneeId).toBeNull();
                const locks = query.mock.calls.map(args => String(args[0])).filter(sql => /FROM pact\.(boards|tasks) .*FOR UPDATE/.test(sql));
                expect(locks.slice(0,2)).toEqual([expect.stringContaining("pact.boards"), expect.stringContaining("pact.tasks")]);
            } finally { query.mockRestore(); }
        });

        it("refuses release after completion", async () => {
            const task = await make(admin, { assigneeId: builder.userId, availableTo: [reviewer.userId], statusId: "done" });
            await expect(release(builder, task)).rejects.toMatchObject({ message: "Reopen this task before giving it back" });
        });

        it("names a holder without a handle", async () => {
            const task = await make(admin, { assigneeId: builder.userId });
            const old = (await database().query("SELECT handle FROM users WHERE id=$1", [builder.userId])).rows[0].handle;
            await database().query("UPDATE users SET handle=NULL WHERE id=$1", [builder.userId]);
            try { await expect(take(reviewer, task)).rejects.toMatchObject({ message: task.task_key + " was taken by Bea" }); }
            finally { await database().query("UPDATE users SET handle=$1 WHERE id=$2", [old,builder.userId]); }
        });

        it("allows admin keys to save and list schedules only on granted boards", async () => {
            const key = await agentFor(admin, "schedule-" + id().slice(0, 8));
            const args = { boardId: board.id, template: { title: "Key schedule" }, paused: true, idempotencyKey: id(),
                definition: { frequency: "daily", interval: 1, weekdays: [1], startDate: "2026-01-01", time: "00:00",
                    timezone: "UTC", endDate: null, count: 1, dueOffset: 0, owner: admin.userId } };
            const row = await run(key, "schedules.save", args);
            expect(await run(key, "schedules.list", { boardId: board.id })).toContainEqual(expect.objectContaining({ id: row.id }));
            await database().query("UPDATE api_keys SET board_ids='[]' WHERE key_id=$1", [key.keyId]);
            await expect(run(key, "schedules.save", args)).rejects.toMatchObject({ code: "NOT_FOUND" });
            await expect(run(key, "schedules.list", {boardId:board.id})).rejects.toMatchObject({ code: "NOT_FOUND" });
        });

        it("pauses and resumes a schedule with a retired offer", async () => {
            const qa = await team();
            const args = { boardId: board.id, template: { title: "Retired", availableTo: ["team:" + qa.id] }, paused: true, idempotencyKey: id(),
                definition: { frequency: "daily", interval: 1, weekdays: [1], startDate: "2099-01-01", time: "00:00",
                    timezone: "UTC", endDate: null, count: 1, dueOffset: 0, owner: admin.userId } };
            let row = await run(admin, "schedules.save", args);
            await archive(qa);
            for (const paused of [false,true]) row = await run(admin, "schedules.save", { ...args, scheduleId: row.id, expectedVersion: row.version, paused, idempotencyKey: id() });
            expect(row).toMatchObject({ paused: true });
        });

        it("deduplicates overlapping teams and alerts the pool when unassigned", async () => {
            const a = await team([reviewer.userId!]), b = await team();
            const task = await make(admin, { availableTo: ["team:" + a.id] });
            await processOutbox(1000);
            await save(admin, task.id, { availableTo: ["team:" + a.id, "team:" + b.id] });
            await processOutbox(1000);
            expect.soft(await notices(reviewer, task.id)).toHaveLength(1);
            await save(admin, task.id, { assigneeId: builder.userId });
            await save(admin, task.id, { assigneeId: null });
            await processOutbox(1000);
            expect(await notices(bystander, task.id)).toHaveLength(2);
        });

        it("checks board access at webhook enqueue and delivery", async () => {
            const bot = await agentFor(builder, "hook-" + id().slice(0, 8)), db = database();
            await db.query("UPDATE pact.agents SET webhook_url='https://example.invalid/hook', webhook_secret='synthetic' WHERE id=$1", [bot.agentId]);
            const offer = async () => { await make(admin, { availableTo: [bot.agentId] }); await processOutbox(1000); };
            const states = async () => (await db.query("SELECT state FROM pact.webhook_deliveries WHERE agent_id=$1", [bot.agentId])).rows;
            await offer();
            expect(await states()).toEqual([{state:"pending"}]);
            await db.query("UPDATE api_keys SET board_ids='[]' WHERE key_id=$1", [bot.keyId]);
            await offer();
            expect.soft(await states()).toHaveLength(1);
            const effects = process.env.PACT_EXTERNAL_EFFECTS_ENABLED;
            try {
                process.env.PACT_EXTERNAL_EFFECTS_ENABLED = "true";
                await deliverWebhooks(50, async () => new Response(null,{status:204}));
                expect(await states()).toEqual([{state:"skipped"}]);
            } finally { process.env.PACT_EXTERNAL_EFFECTS_ENABLED = effects; }
        });

        it("allows one concurrent take and names the winner in the conflict", async () => {
            const task = await offeredReview();
            const contenders = [reviewer, bystander];
            const results = await Promise.allSettled(contenders.map(actor => take(actor, task)));
            expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
            const winner = contenders[results.findIndex(r => r.status === "fulfilled")];
            const current = await get(task.id);
            expect(current.data.assigneeId).toBe(winner.userId);
            expect(current.version).toBe(task.version + 1);
            const handle = (await database().query("SELECT handle FROM users WHERE id=$1", [winner.userId])).rows[0].handle;
            expect(results.find(r => r.status === "rejected")?.reason).toMatchObject({ code: "VERSION_CONFLICT", message: task.task_key + " was taken by @" + handle, details: { current: { version: current.version } } });
            expect((await take(winner, task)).version).toBe(current.version);
        });

        it("returns to the builder after take, release and retake during review", async () => {
            const task = await offeredReview();
            expect(task.data.availableTo).toHaveLength(1);
            expect(task.data.assigneeId).toBeNull();
            const first = await take(reviewer, task), again = await release(reviewer, first);
            expect(again.data).toMatchObject({ assigneeId: null, availableTo: task.data.availableTo });
            const next = await take(bystander, again);
            expect((await get(task.id, bystander)).review.returnsTo).toBe(builder.userId);
            expect((await sendBack(bystander, next)).data).toMatchObject({ assigneeId: builder.userId, availableTo: [] });
            const events = (await database().query("SELECT data FROM pact.events WHERE task_id=$1 AND (data ? 'take' OR data ? 'release') ORDER BY seq", [task.id])).rows;
            expect(events.map(e => [e.data.before.assigneeId, e.data.after.assigneeId])).toEqual([[null, reviewer.userId], [reviewer.userId, null], [null, bystander.userId]]);
        });

        it("lets a pool member approve or return to the builder directly", async () => {
            const task = await offeredReview();
            expect((await get(task.id, reviewer)).review).toMatchObject({ yours: true, availableTo: [{ name: "Quality", kind: "team" }] });
            expect((await approve(reviewer, task)).data).toMatchObject({ assigneeId: reviewer.userId, availableTo: [], statusId: "done" });
            expect((await sendBack(reviewer, await offeredReview())).data).toMatchObject({ assigneeId: builder.userId, availableTo: [] });
        });

        it("records whose pooled review was overridden", async () => {
            const task = await offeredReview();
            await expect(approve(admin, task)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("available to Quality") });
            const result = await approve(admin, task, { inPlaceOfReviewer: true });
            expect(result.review).toMatchObject({ inPlaceOfOffer: task.data.availableTo, statement: "Approved by Ada, in place of the Quality team" });
        });

        it("removes eligibility immediately and keeps work already taken", async () => {
            const qa = await team(), patch = { availableTo: ["team:" + qa.handle] };
            const held = await take(reviewer, await make(admin, patch)), open = await make(admin, patch);
            await team([bystander.userId!], { teamId: qa.id, expectedVersion: qa.version });
            await expect(take(reviewer, open)).rejects.toMatchObject({ code: "FORBIDDEN" });
            expect((await get(held.id)).data.assigneeId).toBe(reviewer.userId);
        });

        it("matches sponsor teams in views, totals and agent pickup", async () => {
            const task = await offeredReview();
            expect(await listed(reviewerAgent, "available", task)).toMatchObject([{ availability: { canTake: true } }]);
            expect((await run<{ available: number }>(reviewerAgent, "tasks.totals", { boardId: board.id })).available).toBeGreaterThan(0);
            expect(await listed(admin, "available", task)).toEqual([]);
            for (const view of ["my-open", "unassigned"]) expect(await listed(reviewer, view, task)).toEqual([]);
            const held = await take(reviewerAgent, task);
            expect(held.data.assigneeId).toBe(reviewerAgent.agentId);
            expect(await listed(reviewer, "available", task)).toEqual([]);
            expect(await listed(reviewerAgent, "my-open", task)).toHaveLength(1);
            expect((await release(reviewer, held)).data.assigneeId).toBeNull();
        });

        it("snapshots team mentions, adds only new mentions on edit and subscribes only direct mentions", async () => {
            const qa = await team([reviewer.userId!, reviewerAgent.agentId!, admin.userId!]), other = await team([bystander.userId!, reviewer.userId!]);
            const task = await make(admin), body = "Hello @" + qa.handle;
            const post = (actor: Actor, body: string, extra = {}) => run<{ id: string; unresolvedMentions: string[] }>(actor, "tasks.comment",
                { boardId: board.id, taskId: task.id, body, idempotencyKey: id(), ...extra });
            const comment = await post(admin, body);
            expect(comment.unresolvedMentions).toEqual([]);
            await team([builder.userId!], { handle: qa.handle, teamId: qa.id, expectedVersion: qa.version });
            await processOutbox(1000);
            for (const member of [reviewer, reviewerAgent]) expect(await notices(member, task.id)).toMatchObject([{ data: { reason: "mentioned" } }]);
            for (const member of [admin, builder]) expect(await notices(member, task.id)).toHaveLength(0);
            await post(admin, body + " @" + other.handle, { commentId: comment.id, expectedVersion: 1 });
            await processOutbox(1000);
            expect(await notices(builder, task.id)).toHaveLength(0);
            expect(await notices(bystander, task.id)).toMatchObject([{ data: { reason: "mentioned" } }]);
            const handle = (await database().query("SELECT handle FROM users WHERE id=$1", [bystander.userId])).rows[0].handle;
            const direct = await team([bystander.userId!]);
            await post(admin, "@" + direct.handle + " @" + handle);
            await processOutbox(1000);
            await post(builder, "Following up");
            await processOutbox(1000);
            expect(await notices(reviewer, task.id)).toHaveLength(1);
            expect((await notices(bystander, task.id)).map(n => n.data.reason)).toEqual(["subscribed", "mentioned", "mentioned"]);
        });

        it("expands a team in a review reason without adding followers", async () => {
            const qa = await team([bystander.userId!, reviewer.userId!]), task = await handedOver();
            await sendBack(reviewer, task, { reason: "Please check @" + qa.handle });
            await processOutbox(1000);
            expect(await notices(bystander, task.id)).toMatchObject([{ category: "mentioned" }]);
            expect(await notices(reviewer, task.id)).not.toContainEqual(expect.objectContaining({ category: "mentioned" }));
            expect((await database().query("SELECT 1 FROM pact.subscriptions WHERE task_id=$1 AND user_id=$2", [task.id, bystander.userId])).rowCount).toBe(0);
        });

        it("offers assigned rows together and keeps the offer on bulk assignment", async () => {
            const rows = [await make(admin, { assigneeId: builder.userId }), await make(admin, { assigneeId: builder.userId })];
            const bulk = async (patch: Record<string, unknown>) => {
                const items = await Promise.all(rows.map(async task => ({ boardId: board.id, taskId: task.id,
                    expectedVersion: (await get(task.id)).version, schemaVersion: board.schema_version, idempotencyKey: id(), patch })));
                expect(await run(admin, "tasks.bulk", { items })).toMatchObject([{ ok: true }, { ok: true }]);
            };
            const availableTo = [reviewer.userId];
            await bulk({ availableTo });
            for (const row of rows) expect((await get(row.id)).data).toMatchObject({ assigneeId: null, availableTo });
            await bulk({ assigneeId: bystander.userId });
            for (const row of rows) expect((await get(row.id)).data).toMatchObject({ assigneeId: bystander.userId, availableTo });
        });

        it("resolves recurring offers on save and skips archived recipients on generation", async () => {
            const active = await team(), retired = await team();
            const schedule = (qa: Team) => run<{ id: string }>(admin, "schedules.save", {
                boardId: board.id, template: { title: qa.handle, availableTo: ["@" + qa.handle] }, paused: false, idempotencyKey: id(),
                definition: { frequency: "daily", interval: 1, weekdays: [1], startDate: "2026-01-01", time: "00:00",
                    timezone: "UTC", endDate: null, count: 1, dueOffset: 0, owner: admin.userId },
            });
            const first = await schedule(active), second = await schedule(retired);
            await team([], { teamId: retired.id, expectedVersion: retired.version, archived: true });
            await runSchedules();
            await processOutbox(1000);
            const generated = async (scheduleId: string) => (await database().query(`SELECT t.id,t.data,s.error FROM pact.schedules s
                JOIN pact.occurrences o ON o.schedule_id=s.id JOIN pact.tasks t ON t.id=o.task_id WHERE s.id=$1`, [scheduleId])).rows[0];
            const task = await generated(first.id);
            expect(task.data.availableTo).toEqual(["team:" + active.id]);
            expect(await notices(reviewer, task.id)).toMatchObject([{ category: "offered" }]);
            expect(await generated(second.id)).toMatchObject({ data: { availableTo: [], assigneeId: null }, error: expect.stringContaining("archived") });
        });

        it("sends only new offers, never subscribes the pool and drops stale offers", async () => {
            const qa = await team([reviewer.userId!]), pool = ["team:" + qa.id];
            const task = await make(admin, { availableTo: pool });
            await processOutbox(1000);
            const first = await notices(reviewer, task.id);
            expect(first).toMatchObject([{ category: "offered", data: { reason: "offered" } }]);
            expect(notificationSummary(first[0])).toContain("offered you a task (available to Quality");
            const expanded = await save(admin, task.id, { availableTo: [...pool, bystander.userId] });
            await run(admin, "tasks.comment", { boardId: board.id, taskId: task.id, body: "A note", idempotencyKey: id() });
            const stale = await make(admin, { availableTo: pool });
            await take(reviewer, stale);
            await processOutbox(1000);
            expect(await notices(reviewer, task.id)).toHaveLength(1);
            expect(await notices(bystander, task.id)).toMatchObject([{ data: { reason: "offered" } }]);
            expect((await notices(reviewer, stale.id)).some(n => n.data.reason === "offered")).toBe(false);
            await release(reviewer, await take(reviewer, expanded));
            await processOutbox(1000);
            expect((await notices(bystander, task.id)).map(n => n.data.reason)).toEqual(["offered", "offered"]);
        });

        it("keeps direct assignments and clears old offers at review boundaries", async () => {
            const task = await make(admin, { assigneeId: builder.userId });
            const offered = await save(admin, task.id, { availableTo: [reviewer.userId] });
            expect(offered.data.assigneeId).toBeNull();
            expect((await save(admin, task.id, { assigneeId: builder.userId })).data.availableTo).toEqual([reviewer.userId]);
            expect((await save(admin, task.id, { statusId: "in-review" })).data.availableTo).toEqual([]);
            await expect(release(builder, await get(task.id))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        });

        it("lets any tasks:write key sponsored by an administrator manage teams, and lists teams for readers", async () => {
            const outsider = await agentFor(builder, "builder-" + id().slice(0, 8));
            await expect(team([], {}, outsider)).rejects.toMatchObject({ code: "FORBIDDEN" });
            const readOnly = await agentFor(admin, "read-" + id().slice(0, 8));
            await database().query(`DELETE FROM api_keys_scopes WHERE value='tasks:write' AND parent_id=(SELECT id FROM api_keys WHERE key_id=$1)`, [readOnly.keyId]);
            await expect(team([], {}, readOnly)).rejects.toMatchObject({ code: "FORBIDDEN" });
            const key = await agentFor(admin, "admin-" + id().slice(0, 8));
            const qa = await team([reviewerAgent.agentId!], {}, key);
            const teams = await run<Team[]>(reader, "teams.list", {});
            expect(teams.find(t => t.id === qa.id)).toEqual(qa);
            const task = await make(admin, { availableTo: ["team:" + qa.id] });
            expect((await take(reviewer, task)).data.assigneeId).toBe(reviewer.userId);
        });

        it("reserves handles and refuses to strand open work on archive", async () => {
            await expect(team([], {}, builder)).rejects.toMatchObject({ code: "FORBIDDEN" });
            const handle = (await database().query("SELECT handle FROM users WHERE id=$1", [builder.userId])).rows[0].handle;
            await expect(team([], { handle })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
            const qa = await team(["@" + handle, reviewerAgent.agentId!]);
            expect(qa.members.map(m => m.kind).sort()).toEqual(["agent", "person"]);
            const task = await make(admin, { availableTo: ["@" + qa.handle] });
            const archive = { teamId: qa.id, expectedVersion: qa.version, archived: true };
            await expect(team([], archive)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining(task.task_key) });
            await take(builder, task);
            expect((await team([], archive)).archived).toBe(true);
            expect((await save(admin, task.id, { description: "Still valid" })).data.availableTo).toEqual(["team:" + qa.id]);
        });
    });

    it("approves to done, records who decided and frees the work that waited on it", async () => {
        const task = await handedOver();
        const waiting = await run(builder, "tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: `Waits ${id()}`, statusId: "blocked" }, blockedBy: [task.id] });
        expect((await get(task.id, reviewer)).review).toMatchObject({ open: true, withId: reviewer.userId, yours: true, returnsTo: builder.userId, last: null });
        const key = id(), saved = await approve(reviewer, task, { note: "Looks right", idempotencyKey: key });
        expect(saved.data).toMatchObject({ statusId: "done", assigneeId: reviewer.userId });
        expect(saved.data.completedAt).toBeTruthy(); expect(saved.version).toBe(task.version + 1);
        expect(saved.review.statement).toBe("Approved by Cy");
        // The same key replays the first answer; the version already moved, so nothing is decided twice.
        expect(await approve(reviewer, task, { note: "Looks right", idempotencyKey: key })).toEqual(JSON.parse(JSON.stringify(saved)));
        const after = await get(task.id);
        expect(after.review).toMatchObject({ open: false, withId: null, yours: false, returnsTo: null, last: { outcome: "approved", byUserId: reviewer.userId, relayedBy: null, statement: "Approved by Cy" } });
        expect(after.comments.map(c => c.body)).toEqual(["**Approved by Cy**\n\nLooks right"]);
        expect((await get(waiting.id)).data.statusId).toBe("todo");
    });

    it("sends work back to whoever held it, with the reason as a comment and one notice to the builder", async () => {
        const task = await handedOver();
        const saved = await sendBack(reviewer, task);
        expect(saved.data).toMatchObject({ statusId: "todo", assigneeId: builder.userId, completedAt: null });
        expect(saved.review).toMatchObject({ statement: "Changes requested by Cy", returnedTo: builder.userId });
        const after = await get(task.id);
        expect(after.comments.map(c => c.body)).toEqual(["**Changes requested by Cy**\n\nThe total is wrong"]);
        await processOutbox(1000);
        const told = (await notices(builder, task.id)).filter(n => n.data.review);
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ category: "assigned", data: { preview: "The total is wrong" } });
        expect(notificationSummary(told[0])).toBe("Changes requested by Cy");
        expect((await notices(builder, task.id)).some(n => n.data.operation === "tasks.comment")).toBe(false);
        expect((await notices(reviewer, task.id)).some(n => n.data.review)).toBe(false);
        const row = (await database().query("SELECT * FROM pact.notifications WHERE id=$1", [told[0].id])).rows[0];
        const mail = await composeEmail(database(), row, "assigned");
        expect(mail?.subject).toBe(`Changes requested on ${task.task_key}: ${task.data.title}`); expect(mail?.text).toContain("The total is wrong");
    });

    it("finds the builder however the hand-over was made", async () => {
        // Assigned first, then moved to review.
        const first = await make(builder, { assigneeId: builder.userId, statusId: "in-progress" });
        await save(builder, first.id, { assigneeId: reviewer.userId });
        expect((await sendBack(reviewer, await save(builder, first.id, { statusId: "in-review" }))).data.assigneeId).toBe(builder.userId);
        // Moved to review, then passed between reviewers.
        const second = await make(builder, { assigneeId: builder.userId, statusId: "in-progress" });
        await save(builder, second.id, { statusId: "in-review" }); await save(builder, second.id, { assigneeId: bystander.userId });
        expect((await sendBack(reviewer, await save(bystander, second.id, { assigneeId: reviewer.userId }))).data.assigneeId).toBe(builder.userId);
        // Kept by the builder, who moved it to review themselves: it goes back to them, not to an earlier holder.
        const third = await make(admin, { assigneeId: bystander.userId, statusId: "in-progress" });
        await save(admin, third.id, { assigneeId: builder.userId });
        expect((await sendBack(reviewer, await save(builder, third.id, { statusId: "in-review" }), { inPlaceOfReviewer: true })).data.assigneeId).toBe(builder.userId);
        // Built by an agent whose sponsor reviews it.
        const fourth = await make(admin, { assigneeId: reviewerAgent.agentId, statusId: "in-progress" });
        expect((await sendBack(reviewer, await save(reviewerAgent, fourth.id, { assigneeId: reviewer.userId, statusId: "in-review" }))).data.assigneeId).toBe(reviewerAgent.agentId);
        // A builder who passes on the reviewer's answer gets the work back, not whoever held it before them.
        const relayed = await make(admin, { assigneeId: bystander.userId, statusId: "in-progress" });
        await save(admin, relayed.id, { assigneeId: builder.userId });
        const waiting = await save(builder, relayed.id, { assigneeId: reviewer.userId, statusId: "in-review" });
        expect((await get(relayed.id, builder)).review.returnsTo).toBe(builder.userId);
        expect((await sendBack(builder, waiting, { inPlaceOfReviewer: true })).data.assigneeId).toBe(builder.userId);
        // A second round with another reviewer still returns to the builder, never to the first round's reviewer.
        const fifth = await handedOver(); await sendBack(reviewer, fifth);
        const again = await save(builder, fifth.id, { assigneeId: bystander.userId, statusId: "in-review" });
        expect((await sendBack(bystander, again)).data.assigneeId).toBe(builder.userId);
    });

    it("asks who gets the task when history cannot say, and accepts a handle", async () => {
        const unknown = await make(builder, { assigneeId: reviewer.userId, statusId: "in-review" });
        expect((await get(unknown.id, reviewer)).review.returnsTo).toBeNull();
        await expect(sendBack(reviewer, unknown)).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { needs: "assigneeId" }, message: expect.stringContaining("assigneeId") });
        expect((await get(unknown.id)).comments).toHaveLength(0);
        const handle = (await database().query("SELECT handle FROM pact.agents WHERE id=$1", [builderAgent.agentId])).rows[0].handle;
        expect((await sendBack(reviewer, unknown, { assigneeId: `@${handle}` })).data.assigneeId).toBe(builderAgent.agentId);
        // A holder who left is named rather than replaced by somebody who held it earlier.
        const leaver = String((await database().query("INSERT INTO users(email,role,disabled,display_name) VALUES($1,'editor',false,'Fin') RETURNING id", [`${id()}@synthetic.invalid`])).rows[0].id);
        const left = await handedOver(builder, leaver); await database().query("UPDATE users SET disabled=true WHERE id::text=$1", [leaver]);
        await expect(sendBack(reviewer, left)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/^Fin held .* no longer active/) });
    });

    it("lets an agent relay only its sponsor's decision, and says so in the record", async () => {
        const task = await handedOver();
        const saved = await approve(reviewerAgent, task);
        expect(saved.review.statement).toMatch(/^Approved by Cy, relayed by agent @cy-/);
        const entry = (await get(task.id)).activity.find(a => a.data.review)!;
        expect(entry.actor).toBe(`agent:${reviewerAgent.agentId}`);
        expect(entry.data).toMatchObject({ review: { byUserId: reviewer.userId, relayedBy: { keyId: reviewerAgent.keyId, agentId: reviewerAgent.agentId } }, delegated: { sponsorId: reviewer.userId } });
        // Another member's agent cannot speak for the reviewer.
        const other = await handedOver();
        await expect(approve(builderAgent, other)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("your key acts only for Bea") });
        expect((await get(other.id)).data.statusId).toBe("in-review");
        // Its sponsor may step in, as they can in the browser, and the record names the sponsor and not the reviewer.
        expect((await approve(builderAgent, other, { inPlaceOfReviewer: true })).review.statement).toMatch(/^Approved by Bea, in place of Cy, relayed by agent @bea-/);
        // Correcting the comment later does not announce the agent its opening line names.
        const remark = await handedOver(), sent = await sendBack(reviewerAgent, remark), posted = (await database().query("SELECT id,version,body FROM pact.comments WHERE task_id=$1", [remark.id])).rows[0];
        expect(sent.review.statement).toContain("relayed by agent @");
        await run(reviewerAgent, "tasks.comment", { boardId: board.id, taskId: remark.id, commentId: posted.id, expectedVersion: posted.version, body: `${posted.body}!`, idempotencyKey: id() });
        const edit = (await database().query("SELECT data FROM pact.events WHERE task_id=$1 AND operation='tasks.comment' ORDER BY seq DESC LIMIT 1", [remark.id])).rows[0];
        expect(edit.data.before).toBeTruthy(); expect(edit.data.mentions).toEqual([]);
        // A review held by an agent is also its sponsor's to decide.
        const held = await save(builder, (await handedOver()).id, { assigneeId: reviewerAgent.agentId });
        expect((await approve(reviewer, held)).review.statement).toBe("Approved by Cy");
    });

    it("holds a member to the same rule: stepping in for the reviewer is explicit", async () => {
        const task = await handedOver();
        await expect(approve(bystander, task)).rejects.toMatchObject({ code: "FORBIDDEN", details: { needs: "inPlaceOfReviewer", reviewerId: reviewer.userId } });
        expect((await sendBack(bystander, task, { inPlaceOfReviewer: true })).review.statement).toBe("Changes requested by Dee, in place of Cy");
        const open = await save(builder, (await handedOver()).id, { assigneeId: null });
        expect((await approve(bystander, open)).review.statement).toBe("Approved by Dee");
    });

    it("refuses readers, stale versions, archived work and tasks that are not in review", async () => {
        const task = await handedOver();
        await expect(approve(reader, task)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(approve(reviewer, { ...task, version: task.version - 1 })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        await expect(sendBack(reviewer, task, { reason: "   " })).rejects.toThrow();
        const done = await approve(reviewer, task);
        await expect(approve(reviewer, done)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("is not in review. Its status is Done") });
        const archived = await handedOver();
        await run(builder, "tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: archived.id, expectedVersion: archived.version, idempotencyKey: id(), patch: {}, archived: true });
        await expect(approve(reviewer, await get(archived.id))).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("archived") });
    });

    it("follows the board's own statuses, whatever they are called and in whatever order", async () => {
        const own = await createBoard(admin, { key: `R${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Own words", timezone: "UTC", idempotencyKey: id() });
        const definition: Definition = { ...own.definition, statuses: [
            ...own.definition.statuses.map((s: Definition["statuses"][number]) => ({ ...s, retired: true })), { id: "shipped", label: "Shipped", category: "done" }, { id: "checking", label: "Checking", category: "review" }, { id: "making", label: "Making", category: "active" }, { id: "later", label: "Later", category: "active" },
        ] };
        const configured = await configureBoard(admin, { boardId: own.id, expectedSchemaVersion: own.schema_version, definition, idempotencyKey: id() });
        const back = await make(builder, { statusId: "checking", assigneeId: reviewer.userId }, configured);
        expect((await sendBack(reviewer, back, { assigneeId: builder.userId })).data.statusId).toBe("making");
        expect((await approve(reviewer, await make(builder, { statusId: "checking", assigneeId: reviewer.userId }, configured))).data.statusId).toBe("shipped");
        // A board without an active done status says what is missing instead of guessing.
        const closed = await configureBoard(admin, { boardId: own.id, expectedSchemaVersion: configured.schema_version, definition: { ...definition, statuses: definition.statuses.map((s: Definition["statuses"][number]) => s.category === "done" ? { ...s, retired: true } : s) }, idempotencyKey: id() });
        await expect(approve(reviewer, await make(builder, { statusId: "checking", assigneeId: reviewer.userId }, closed))).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("no status in the done category") });
    });

    it("takes a task key and publishes its inputs to MCP clients", async () => {
        const task = await handedOver();
        expect((await run<Decided>(reviewerAgent, "tasks.request_changes", { boardId: board.id, taskId: task.task_key, expectedVersion: task.version, reason: "Cy asked for a shorter title. @nobody-here", idempotencyKey: id() })).data.assigneeId).toBe(builder.userId);
        for (const name of ["tasks.approve", "tasks.request_changes"]) expect(JSON.stringify(Object.keys((toolInputShape(name).input as unknown as { shape: Record<string, unknown> }).shape ?? {}))).toContain("inPlaceOfReviewer");
    });
});
