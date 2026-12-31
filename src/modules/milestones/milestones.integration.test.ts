import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { operations } from "../operations";
import { createBoard, type Board, type Task } from "../tasks/service";
import { processOutbox } from "../../jobs/outbox";
import type { Milestone } from "./service";
import type { Progress } from "./progress";

type Saved = { milestone: Milestone; request?: { id: string }; hints?: string[] };
type Request = { id: string; state: string; kind: string };

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("milestones and the scope lock", () => {
    let admin: Actor, owner: Actor, approver: Actor, other: Actor, agent: Actor, board: Board;
    const run = <T = unknown>(name: string, input: unknown, actor: Actor = owner) => operations[name](actor, input) as Promise<T>;
    const refusal = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { return error as { code: string; message: string; details?: unknown }; } throw new Error("expected a refusal"); };
    const make = (title: string, patch: Record<string, unknown> = {}, actor: Actor = owner, extra: Record<string, unknown> = {}) =>
        run<Task>("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title, ...patch }, ...extra }, actor);
    const read = (task: Task) => run<Task>("tasks.get", { boardId: board.id, taskId: task.id });
    const save = async (task: Task, patch: Record<string, unknown>, actor: Actor = owner, extra: Record<string, unknown> = {}) => {
        const current = await read(task);
        return run<Task>("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: current.version, idempotencyKey: id(), patch, ...extra }, actor);
    };
    const milestone = async (title: string, extra: Record<string, unknown> = {}) => (await run<Saved>("milestones.save", { title, outcome: `${title} works end to end.`, belongs: "Needed for the outcome.", excludes: "Nice to have.", approvers: [owner.userId, approver.userId], checks: [{ text: "Checkout succeeds on a real device" }, { text: "A failed payment shows a retry" }], idempotencyKey: id(), ...extra })).milestone;
    const get = (m: { id: string }) => run<Milestone & { requests: Request[]; readiness: { ready: boolean; openTaskCount: number }; tasks: { id: string }[]; history: { operation: string }[] }>("milestones.get", { milestoneId: m.id });
    const vote = (requestId: string, actor: Actor, decision: "approve" | "decline" = "approve", reason = "") => run<{ state: string }>("milestones.vote", { requestId, vote: decision, reason, idempotencyKey: id() }, actor);
    const activate = async (m: Milestone) => {
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: (await get(m)).version, idempotencyKey: id() });
        await vote(request.id, owner); return vote(request.id, approver);
    };

    /** A synthetic agent key sponsored by a member, acting as that member's agent. */
    const keyFor = async (sponsor: Actor, name = "Synthetic sponsored agent"): Promise<Actor> => {
        const keyId = `ms_${id().replaceAll("-", "").slice(0, 16)}`;
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,all_boards) VALUES($1,$2,'synthetic-unusable',$3,true) RETURNING id", [name, keyId, Number(sponsor.userId)])).rows[0];
        for (const [index, value] of ["tasks:read", "tasks:write"].entries()) await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)", [index + 1, key.id, value]);
        return { ...sponsor, keyId, scopes: ["tasks:read", "tasks:write"], sectionScopes: [] };
    };

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Isolated local *_test database required");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id(); process.env.PACT_JOBS_ENABLED = "true";
        const actors: Actor[] = [];
        for (const role of ["admin", "editor", "editor", "editor"] as const) {
            const row = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(row.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, owner, approver, other] = actors;
        board = await createBoard(admin, { key: `M${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Milestone board", timezone: "UTC", idempotencyKey: id() });
        const keyId = `ms_${id().replaceAll("-", "").slice(0, 16)}`;
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,all_boards) VALUES('Synthetic milestone agent',$1,'synthetic-unusable',$2,true) RETURNING id", [keyId, Number(other.userId)])).rows[0];
        for (const [index, value] of ["tasks:read", "tasks:write"].entries()) await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)", [index + 1, key.id, value]);
        agent = { ...other, keyId, scopes: ["tasks:read", "tasks:write"], sectionScopes: [] };
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("places tasks freely on a planned milestone, and subtasks follow their parent", async () => {
        const m = await milestone("Planned launch");
        expect(m).toMatchObject({ status: "planned", approvers: expect.arrayContaining([owner.userId, approver.userId]) });
        expect(m.key).toMatch(/^M\d+$/);
        const parent = await make("Build the booking screen", { milestoneId: m.id });
        const child = await make("Booking screen empty state", { parentId: parent.id, milestoneId: m.id });
        expect(child.data.milestoneId).toBeUndefined();
        expect(child.hints?.join(" ")).toContain("follows its parent");
        expect((await read(child)).milestone).toMatchObject({ key: m.key, inherited: true });
        const listed = await run<{ data: Task[] }>("tasks.list", { boardId: board.id, query: { filters: [{ field: "milestone", op: "eq", value: m.key }] } });
        expect(listed.data.map(t => t.id).sort()).toEqual([parent.id, child.id].sort());
        // Detaching keeps the milestone it had.
        const detached = await save(child, { parentId: null });
        expect(detached.data.milestoneId).toBe(m.id);
        const counts = await run<{ data: (Milestone & { counts: { total: number } })[] }>("milestones.list", {});
        expect(counts.data.find(x => x.id === m.id)?.counts.total).toBe(2);
    });

    it("needs every approver to make a milestone active, and goes stale if its tasks change first", async () => {
        const m = await milestone("Activation launch");
        await make("Starting scope task", { milestoneId: m.id });
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        expect((await vote(request.id, owner)).state).toBe("open");
        await make("Loaded in just before the lock", { milestoneId: m.id }, other);
        expect((await vote(request.id, approver)).state).toBe("stale");
        expect((await get(m)).status).toBe("planned");
        expect((await activate(await get(m))).state).toBe("approved");
        expect((await get(m)).status).toBe("active");
        expect((await refusal(vote(id(), other))).code).toBe("NOT_FOUND");
    });

    it("holds a task added to an active milestone until every approver approves the check it serves", async () => {
        const m = await milestone("Locked launch");
        await activate(m);
        const task = await make("Add saved searches");
        const held = await save(task, { milestoneId: m.id }, other);
        expect(held.data.milestoneId).toBeUndefined();
        expect(held.hints?.join(" ")).toContain("approvers decide its scope");
        // Naming a check that does not exist files no request, but the rest of the edit still saves.
        const wrong = await save(task, { milestoneId: m.id, description: "Users asked for it" }, other, { scopeRequest: { check: "9", reason: "Users asked" } });
        expect(wrong.data.description).toBe("Users asked for it");
        expect(wrong.hints?.join(" ")).toContain("was not filed");
        const asked = await save(task, { milestoneId: m.id }, other, { scopeRequest: { check: "2", reason: "Retry needs the saved card" } });
        expect(asked.data.milestoneId).toBeUndefined();
        const open = (await get(m)).requests.find(r => r.state === "open" && r.kind === "add_task")!;
        expect((await refusal(vote(open.id, other))).code).toBe("FORBIDDEN");
        expect((await refusal(vote(open.id, approver, "decline"))).code).toBe("VALIDATION_ERROR");
        expect((await vote(open.id, owner)).state).toBe("open");
        expect((await vote(open.id, approver)).state).toBe("approved");
        expect((await read(task)).data.milestoneId).toBe(m.id);
        expect((await get(m)).history.map(h => h.operation)).toContain("milestone.task_added");
        // Approvers are told about requests, filed with decisions.
        await processOutbox(1000);
        const notices = (await database().query("SELECT category,data FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.request_opened'", [approver.userId])).rows;
        expect(notices.length).toBeGreaterThan(0);
        expect(notices[0].category).toBe("decisions");
    });

    it("turns down a request with a reason, and makes requests citing a reworded check stale", async () => {
        const m = await milestone("Second locked launch");
        await activate(m);
        const a = await make("Android polish"), b = await make("Retry copy tweak");
        const ra = (await run<{ request: { id: string } }>("milestones.request", { boardId: board.id, taskId: a.task_key, milestoneId: m.key, check: "1", reason: "Polish", idempotencyKey: id() }, agent)).request;
        expect((await vote(ra.id, approver, "decline", "Android is not in this milestone")).state).toBe("declined");
        await run("milestones.request", { boardId: board.id, taskId: b.id, milestoneId: m.key, check: "2", reason: "Copy", idempotencyKey: id() }, agent);
        // Rewording a check on an active milestone is itself a request; once approved, requests citing the old wording go stale.
        const current = await get(m);
        const change = await run<Saved>("milestones.save", { milestoneId: m.id, expectedVersion: current.version, checks: [{ id: current.checks[0].id, text: current.checks[0].text }, { id: current.checks[1].id, text: "A declined card shows a retry button" }], reason: "Sharper", idempotencyKey: id() });
        expect(change.request).toBeTruthy();
        expect((await get(m)).checks[1].text).toBe("A failed payment shows a retry");
        await vote(change.request!.id, owner); expect((await vote(change.request!.id, approver)).state).toBe("approved");
        const after = await get(m);
        expect(after.checks[1].text).toBe("A declined card shows a retry button");
        expect(after.requests.filter(r => r.kind === "add_task").map(r => r.state).sort()).toEqual(["declined", "stale"]);
    });

    it("refuses bringing an outside task into an active milestone by making it a subtask", async () => {
        const m = await milestone("Subtask lock");
        const parent = await make("Payment provider integration", { milestoneId: m.id });
        await activate(await get(m));
        const outside = await make("Ledger export job for accounting");
        expect((await refusal(save(outside, { parentId: parent.id }))).code).toBe("VALIDATION_ERROR");
        // Breaking down work already in the milestone is allowed.
        const breakdown = await make("Provider webhook handler", { parentId: parent.id });
        expect((await read(breakdown)).milestone?.key).toBe(m.key);
    });

    it("lets agents suggest, file requests and accept suggestions as their sponsor", async () => {
        const m = await milestone("Suggested launch");
        const task = await make("Search results map pins");
        const nofit = await make("Rename the analytics dashboard");
        const result = await run<{ results: { ok: boolean; outcome?: string }[] }>("milestones.suggest", { items: [
            { boardId: board.id, taskId: task.task_key, milestoneId: m.key, reason: "Belongs: renters find items on the map" },
            { boardId: board.id, taskId: nofit.id, milestoneId: null, reason: "Internal tooling; no milestone covers it" },
            { boardId: board.id, taskId: id(), milestoneId: m.key, reason: "Missing task" },
        ], idempotencyKey: id() }, agent);
        expect(result.results.map(r => r.ok ? r.outcome : "error")).toEqual(["suggested", "no_fit", "error"]);
        const queue = await run<{ suggestions: { task_id: string; id: string; stale: boolean }[]; unplaced: { id: string }[] }>("milestones.triage", { show: "all" });
        const mine = queue.suggestions.find(s => s.task_id === task.id)!;
        expect(mine.stale).toBe(false);
        // A planned milestone is open, so the agent's sponsor (an editor) could accept it, and so can the agent.
        const resolved = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.resolve", { items: [{ taskId: task.id, action: "accept", suggestionId: mine.id }], idempotencyKey: id() }, agent);
        expect(resolved.results[0]).toMatchObject({ ok: true, outcome: "placed" });
        expect((await read(task)).data.milestoneId).toBe(m.id);
        // A suggestion for an active milestone must cite a check, and becomes a request.
        await activate(await get(m));
        const late = await make("Map clustering");
        const refused = await run<{ results: { ok: boolean }[] }>("milestones.suggest", { items: [{ boardId: board.id, taskId: late.id, milestoneId: m.key, reason: "Map" }], idempotencyKey: id() }, agent);
        expect(refused.results[0].ok).toBe(false);
        const requested = await run<{ results: { outcome: string }[] }>("milestones.suggest", { items: [{ boardId: board.id, taskId: late.id, milestoneId: m.key, reason: "Map", check: "1" }], idempotencyKey: id() }, agent);
        expect(requested.results[0].outcome).toBe("requested");
        // An agent creating open work with no milestone is asked to suggest one.
        const created = await make("Agent-filed investigation of slow search", {}, agent);
        expect(created.hints?.join(" ")).toContain("milestones.suggest");
    });

    it("reaches a ready milestone, records exceptions when it is not, and takes no new work afterwards", async () => {
        const m = await milestone("Reach launch");
        const task = await make("Final checkout fix", { milestoneId: m.id });
        await activate(await get(m));
        const before = await get(m);
        expect(before.readiness.ready).toBe(false);
        expect((await refusal(run("milestones.reach", { milestoneId: m.key, expectedVersion: before.version, idempotencyKey: id() }))).code).toBe("VALIDATION_ERROR");
        expect((await refusal(run("milestones.check", { milestoneId: m.key, checkId: before.checks[0].id, checked: true, textRevision: 1 }, other))).code).toBe("FORBIDDEN");
        for (const check of before.checks) await run("milestones.check", { milestoneId: m.key, checkId: check.id, checked: true, textRevision: check.text_revision });
        const reached = await run<Milestone>("milestones.reach", { milestoneId: m.key, expectedVersion: before.version, exceptionsReason: "The last fix ships next week", idempotencyKey: id() });
        expect(reached.status).toBe("reached");
        expect(reached.reached_with_exceptions).toMatchObject({ tasks: [{ key: task.task_key }], checks: [] });
        expect((await refusal(make("Too late", { milestoneId: m.id }))).code).toBe("VALIDATION_ERROR");
    });

    it("lets only the owner take work out of an active milestone, and tells the approvers", async () => {
        const m = await milestone("Removal launch");
        const task = await make("Payment receipts", { milestoneId: m.id });
        await activate(await get(m));
        const kept = await save(task, { milestoneId: null }, other);
        expect(kept.data.milestoneId).toBe(m.id);
        expect(kept.hints?.join(" ")).toContain("only its owner");
        const removed = await save(task, { milestoneId: null }, owner);
        expect(removed.data.milestoneId).toBeUndefined();
        await processOutbox(1000);
        const told = (await database().query("SELECT 1 FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.task_removed' AND data->>'taskKey'=$2", [approver.userId, task.task_key])).rowCount;
        expect(told).toBe(1);
    });

    it("adds no work, subtasks included, to a reached or dropped milestone", async () => {
        const m = await milestone("Dropped launch");
        const parent = await make("Old onboarding flow", { milestoneId: m.id });
        const closedWork = await make("Onboarding analytics", { milestoneId: m.id });
        await save(closedWork, { statusId: "done" });
        await run("milestones.drop", { milestoneId: m.key, expectedVersion: (await get(m)).version, reason: "Replaced", idempotencyKey: id() });
        // Its open work goes back to Triage; finished work keeps its history in the milestone.
        expect((await read(parent)).milestone).toBeNull();
        expect((await read(closedWork)).milestone?.key).toBe(m.key);
        expect((await refusal(make("Onboarding copy", { milestoneId: m.id }))).code).toBe("VALIDATION_ERROR");
        expect((await refusal(make("Onboarding copy, again", { parentId: closedWork.id }))).code).toBe("VALIDATION_ERROR");
    });

    it("makes a request stale when the task's wording changes before the last approval", async () => {
        const m = await milestone("Shape launch");
        await activate(m);
        const task = await make("Small retry banner");
        await save(task, { milestoneId: m.id }, other, { scopeRequest: { check: "2", reason: "Retry" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        await vote(request.id, owner);
        await save(task, { title: "Rebuild the whole payments stack" }, other);
        expect((await vote(request.id, approver)).state).toBe("stale");
        expect((await read(task)).data.milestoneId).toBeUndefined();
    });

    it("never leaves an active milestone without approvers, and skips disabled ones", async () => {
        const m = await milestone("Approver launch");
        await activate(m);
        const current = await get(m);
        expect((await refusal(run("milestones.save", { milestoneId: m.id, expectedVersion: current.version, approvers: [], idempotencyKey: id() }))).code).toBe("VALIDATION_ERROR");
        // A disabled approver is not waited for.
        const extra = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id", [`${id()}@synthetic.invalid`])).rows[0];
        const change = await run<Saved>("milestones.save", { milestoneId: m.id, expectedVersion: current.version, approvers: [owner.userId, approver.userId, String(extra.id)], idempotencyKey: id() });
        await vote(change.request!.id, owner); await vote(change.request!.id, approver);
        await database().query("UPDATE users SET disabled=true WHERE id=$1", [extra.id]);
        const task = await make("Card scanner support");
        await save(task, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Faster checkout" } });
        const request = (await get(m)).requests.find(r => r.state === "open" && r.kind === "add_task")!;
        await vote(request.id, owner);
        expect((await vote(request.id, approver)).state).toBe("approved");
    });

    it("keeps keys to their boards: counts, tasks, history and exceptions from other boards stay out", async () => {
        const hidden = await createBoard(admin, { key: `H${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Hidden board", timezone: "UTC", idempotencyKey: id() });
        const m = await milestone("Two-board launch");
        const seen = await make("Visible launch task", { milestoneId: m.id });
        const secret = await run<Task>("tasks.create", { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Secret partner integration", milestoneId: m.id } });
        const keyId = `ms_${id().replaceAll("-", "").slice(0, 16)}`;
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic one-board key',$1,'synthetic-unusable',$2,$3) RETURNING id", [keyId, Number(other.userId), JSON.stringify([board.id])])).rows[0];
        for (const [index, value] of ["tasks:read", "tasks:write"].entries()) await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)", [index + 1, key.id, value]);
        const scoped = { ...other, keyId, scopes: ["tasks:read", "tasks:write"], sectionScopes: [] } as Actor;
        await activate(await get(m));
        await run("milestones.reach", { milestoneId: m.key, expectedVersion: (await get(m)).version, exceptionsReason: "Shipping anyway", idempotencyKey: id() });
        for (const [name, input] of [["milestones.get", { milestoneId: m.key }], ["milestones.list", {}]] as const) {
            const text = JSON.stringify(await run(name, input, scoped));
            expect(text, name).not.toContain(secret.id);
            expect(text, name).not.toContain(secret.task_key);
        }
        const detail = await run<{ tasks: { id: string }[]; readiness: { ready: boolean | null; partial?: boolean }; reached_with_exceptions: { tasks: { key: string }[]; partial?: boolean } }>("milestones.get", { milestoneId: m.key }, scoped);
        // Work left open when it was reached went back to Triage; the exception record names only what this key can see.
        expect(detail.tasks).toEqual([]);
        expect(detail.reached_with_exceptions).toMatchObject({ tasks: [{ key: seen.task_key }], partial: true });
        // A replayed request cannot outlive the grant it was made with.
        const target = await milestone("Replay launch");
        await activate(target);
        const replay = { boardId: hidden.id, taskId: secret.id, milestoneId: target.key, check: "1", reason: "Needed", idempotencyKey: id() };
        await database().query("UPDATE api_keys SET board_ids=$2 WHERE id=$1", [key.id, JSON.stringify([board.id, hidden.id])]);
        await run("milestones.request", replay, scoped);
        await database().query("UPDATE api_keys SET board_ids=$2 WHERE id=$1", [key.id, JSON.stringify([board.id])]);
        expect((await refusal(run("milestones.request", replay, scoped))).code).toBe("NOT_FOUND");
    });

    it("lets a key withdraw only its own requests, and accepts only the suggestion that was read", async () => {
        const m = await milestone("Withdraw launch");
        await activate(m);
        const task = await make("Promo code field");
        await save(task, { milestoneId: m.id }, owner, { scopeRequest: { check: "1", reason: "Owner asked" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        expect((await refusal(run("milestones.withdraw", { requestId: request.id, idempotencyKey: id() }, agent))).code).toBe("FORBIDDEN");
        const planned = await milestone("Suggestion identity launch");
        const candidate = await make("Referral landing page");
        const suggest = () => run("milestones.suggest", { items: [{ boardId: board.id, taskId: candidate.id, milestoneId: planned.key, reason: "Fits" }], idempotencyKey: id() }, agent);
        await suggest();
        const first = (await run<{ suggestions: { task_id: string; id: string }[] }>("milestones.triage", { show: "suggested" })).suggestions.find(x => x.task_id === candidate.id)!;
        await run("milestones.resolve", { items: [{ taskId: candidate.id, action: "dismiss", suggestionId: first.id }], idempotencyKey: id() });
        await suggest();
        const stale = await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.resolve", { items: [{ taskId: candidate.id, action: "accept", suggestionId: first.id }], idempotencyKey: id() });
        expect(stale.results[0]).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT" } });
    });

    it("keeps suggestions current through edits that leave the scope alone, and accepts stale ones only on confirmation", async () => {
        const m = await milestone("Stale suggestion launch");
        const first = await make("Quokka enclosure signage"), second = await make("Zeppelin mooring calculator"), third = await make("Trombone rental agreement");
        await run("milestones.suggest", { items: [first, second, third].map(t => ({ boardId: board.id, taskId: t.id, milestoneId: m.key, reason: "Fits" })), idempotencyKey: id() }, agent);
        type Row = { task_id: string; stale: boolean; task_current_version: number };
        const pending = async () => (await run<{ suggestions: Row[] }>("milestones.triage", { show: "suggested", milestoneId: m.key })).suggestions;
        const edit = async (patch: Record<string, unknown>) => run<Saved>("milestones.save", { milestoneId: m.id, expectedVersion: (await get(m)).version, idempotencyKey: id(), ...patch });
        type Results = { results: { ok: boolean; id?: string; taskId?: string; outcome?: string; error?: { code: string; details?: { stale?: boolean } } }[] };
        // Its name, date, owner and approvers are not what a suggestion was judged on.
        await edit({ title: "Stale suggestion launch, renamed", targetDate: "2027-01-31" });
        await edit({ approvers: [approver.userId] });
        expect((await pending()).map(s => s.stale)).toEqual([false, false, false]);
        // Its rules are. A suggestion that went stale stays stale through a later rename.
        await edit({ belongs: "Needed for the outcome on a phone." });
        await edit({ title: "Stale suggestion launch, renamed again" });
        expect((await pending()).map(s => s.stale)).toEqual([true, true, true]);
        const refused = await run<Results>("milestones.resolve", { milestoneId: m.key, action: "accept", idempotencyKey: id() });
        expect(refused.results).toHaveLength(3);
        for (const r of refused.results) expect(r).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT", details: { stale: true } } });
        // Confirming names the task version that was read, so a task edited again meanwhile is held back once more.
        const rows = await pending();
        await save(third, { title: "Trombone rental agreement and deposit" });
        const confirmed = await run<Results>("milestones.resolve", { items: rows.map(r => ({ taskId: r.task_id, action: "accept", expectedVersion: r.task_current_version })), includeStale: true, idempotencyKey: id() });
        expect(confirmed.results.filter(r => r.ok && r.outcome === "placed").map(r => r.id).sort()).toEqual([first.id, second.id].sort());
        expect(confirmed.results.find(r => !r.ok)).toMatchObject({ taskId: third.id, error: { details: { stale: true } } });
        const rest = await run<Results>("milestones.resolve", { milestoneId: m.key, action: "accept", includeStale: true, idempotencyKey: id() });
        expect(rest.results).toMatchObject([{ ok: true, id: third.id, outcome: "placed" }]);
        expect((await get(m)).tasks).toHaveLength(3);
    });

    it("tells an owner about suggestions their own key filed, but not ones they filed by hand", async () => {
        const m = await milestone("Own key launch");
        const byKey = await make("Marmalade tasting rota"), byHand = await make("Origami workshop bookings");
        const notices = async () => (await database().query("SELECT data FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.suggested' AND data->>'milestoneId'=$2", [owner.userId, m.id])).rows;
        await processOutbox(1000);
        await database().query("UPDATE pact.notifications SET read_at=now(),archived_at=now() WHERE user_id=$1 AND archived_at IS NULL", [owner.userId]);
        await run("milestones.suggest", { items: [{ boardId: board.id, taskId: byHand.id, milestoneId: m.key, reason: "Fits" }], idempotencyKey: id() });
        await processOutbox(1000);
        expect(await notices()).toHaveLength(0);
        await run("milestones.suggest", { items: [{ boardId: board.id, taskId: byKey.id, milestoneId: m.key, reason: "Fits" }], idempotencyKey: id() }, await keyFor(owner));
        await processOutbox(1000);
        expect(await notices()).toMatchObject([{ data: { milestoneKey: m.key } }]);
    });

    it("treats archiving and restoring work in an active milestone as the owner's call", async () => {
        const m = await milestone("Archive launch");
        const task = await make("Checkout analytics", { milestoneId: m.id });
        await activate(await get(m));
        const current = await read(task);
        const held = await run<Task>("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: current.version, idempotencyKey: id(), patch: {}, archived: true }, other);
        expect(held.archived).toBe(false);
        expect(held.hints?.join(" ")).toContain("Only its owner");
        const archived = await run<Task>("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: current.version, idempotencyKey: id(), patch: {}, archived: true }, owner);
        expect(archived.archived).toBe(true);
        expect((await get(m)).history.map(h => h.operation)).toContain("milestone.task_archived");
    });

    it("names as approvers only members who can vote, and lets an administrator recover a milestone nobody can vote for", async () => {
        const reader = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'reader',false) RETURNING id", [`${id()}@synthetic.invalid`])).rows[0];
        expect((await refusal(milestone("Reader approver launch", { approvers: [String(reader.id)] }))).code).toBe("VALIDATION_ERROR");
        const solo = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id", [`${id()}@synthetic.invalid`])).rows[0];
        const m = await milestone("Stranded launch", { approvers: [String(solo.id)] });
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        await vote(request.id, { userId: String(solo.id), role: "editor", scopes: [], sectionScopes: [] } as Actor);
        await database().query("UPDATE users SET disabled=true WHERE id=$1", [solo.id]);
        const stuck = await get(m);
        expect((await refusal(run("milestones.save", { milestoneId: m.id, expectedVersion: stuck.version, approvers: [approver.userId], idempotencyKey: id() }))).code).toBe("FORBIDDEN");
        // A recovery changes only the approvers: a handover in the same save is refused, so it is never left unrecorded.
        expect((await refusal(run("milestones.save", { milestoneId: m.id, expectedVersion: stuck.version, approvers: [owner.userId, approver.userId], ownerId: approver.userId, idempotencyKey: id() }, admin))).code).toBe("VALIDATION_ERROR");
        expect((await get(m)).owner_id).toBe(stuck.owner_id);
        const recovered = await run<Saved>("milestones.save", { milestoneId: m.id, expectedVersion: stuck.version, approvers: [owner.userId, approver.userId], reason: "Previous approver left", idempotencyKey: id() }, admin);
        expect(recovered.milestone.approvers.sort()).toEqual([owner.userId, approver.userId].sort());
        expect((await get(m)).history.map(h => h.operation)).toContain("milestone.approvers_recovered");
    });

    it("refuses a scope request against a check reworded since it was read", async () => {
        const m = await milestone("Revision launch");
        await activate(m);
        const read1 = await get(m);
        const task = await make("Apple Pay button");
        const change = await run<Saved>("milestones.save", { milestoneId: m.id, expectedVersion: read1.version, checks: [{ id: read1.checks[0].id, text: "Checkout succeeds on two real devices" }, { id: read1.checks[1].id, text: read1.checks[1].text }], idempotencyKey: id() });
        await vote(change.request!.id, owner); await vote(change.request!.id, approver);
        const refused = await refusal(run("milestones.request", { boardId: board.id, taskId: task.id, milestoneId: m.key, check: read1.checks[0].id, checkRevision: read1.checks[0].text_revision, reason: "Wallets", idempotencyKey: id() }, agent));
        expect(refused.code).toBe("VERSION_CONFLICT");
    });

    it("counts every Triage queue apart from the page it shows", async () => {
        const queue = await run<{ unplaced: unknown[]; unplacedTotal: number; suggestionsTotal: number; requestsTotal: number }>("milestones.triage", { show: "all", limit: 1 });
        expect(queue.unplaced.length).toBeLessThanOrEqual(1);
        expect(queue.unplacedTotal).toBeGreaterThan(1);
        expect(typeof queue.suggestionsTotal).toBe("number");
        expect(typeof queue.requestsTotal).toBe("number");
        const past = await run<{ unplaced: unknown[]; unplacedTotal: number }>("milestones.triage", { show: "unplaced", limit: 1, offset: 100000 });
        expect(past.unplaced).toHaveLength(0);
        expect(past.unplacedTotal).toBe(queue.unplacedTotal);
    });

    it("folds a person's notices of one kind into one new unread notice", async () => {
        const m = await milestone("Folding launch");
        await processOutbox(1000);
        const suggestOne = async (title: string) => {
            const task = await make(title);
            await run("milestones.suggest", { items: [{ boardId: board.id, taskId: task.id, milestoneId: m.key, reason: "Fits" }], idempotencyKey: id() }, agent);
        };
        await suggestOne("Folding first candidate");
        await processOutbox(1000);
        const first = (await database().query("SELECT id FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.suggested' AND archived_at IS NULL", [owner.userId])).rows;
        await suggestOne("Folding second candidate, unrelated wording");
        await processOutbox(1000);
        const live = (await database().query("SELECT id,data FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.suggested' AND archived_at IS NULL", [owner.userId])).rows;
        expect(live).toHaveLength(1);
        expect(live[0].id).not.toBe(first[0].id);
        expect(live[0].data.count).toBeGreaterThanOrEqual(2);
    });

    it("stores parent IDs in lowercase, and the upgrade lowercases older ones", async () => {
        const parent = await make("Lowercase parent");
        const child = await make("Uppercase child reference", { parentId: parent.id.toUpperCase() });
        expect(child.data.parentId).toBe(parent.id);
        const legacy = await make("Legacy child row");
        await database().query("UPDATE pact.tasks SET data=jsonb_set(data,'{parentId}',to_jsonb($2::text)) WHERE id=$1", [legacy.id, parent.id.toUpperCase()]);
        const migration = (await import("node:fs")).readFileSync("src/modules/migrations/0044-milestones.sql", "utf8");
        const statement = migration.split("\n").find(line => line.startsWith("UPDATE pact.tasks SET data=jsonb_set(data,'{parentId}'"))!;
        await database().query(statement);
        expect((await read(legacy)).data.parentId).toBe(parent.id);
    });

    it("makes an activation stale when a starting task is reworded or archived between votes", async () => {
        const m = await milestone("Snapshot launch");
        const task = await make("Gift card redemption flow", { milestoneId: m.id });
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        await vote(request.id, owner);
        await save(task, { description: "Now it also rebuilds the payment stack" });
        expect((await vote(request.id, approver)).state).toBe("stale");
        expect((await get(m)).status).toBe("planned");
    });

    it("keeps work archived rather than restoring it into a reached milestone", async () => {
        const m = await milestone("Reached restore launch");
        const task = await make("Last open fix", { milestoneId: m.id });
        await activate(await get(m));
        const current = await read(task);
        await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: current.version, idempotencyKey: id(), patch: {}, archived: true }, owner);
        const ready = await get(m);
        for (const check of ready.checks) await run("milestones.check", { milestoneId: m.key, checkId: check.id, checked: true, textRevision: check.text_revision });
        await run("milestones.reach", { milestoneId: m.key, expectedVersion: ready.version, idempotencyKey: id() });
        const archived = await read(task);
        const restored = await run<Task>("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: archived.version, idempotencyKey: id(), patch: {}, archived: false }, owner);
        expect(restored.archived).toBe(true);
        expect(restored.hints?.join(" ")).toContain("reached");
    });

    it("refuses a definition naming one check twice, and a versioned citation by number", async () => {
        const m = await milestone("Duplicate check launch");
        await activate(m);
        const current = await get(m);
        const twice = await refusal(run("milestones.save", { milestoneId: m.id, expectedVersion: current.version, checks: [{ id: current.checks[0].id, text: "One wording" }, { id: current.checks[0].id, text: "Another wording" }], idempotencyKey: id() }));
        expect(twice.code).toBe("VALIDATION_ERROR");
        const task = await make("Saved card management");
        const byNumber = await refusal(run("milestones.request", { boardId: board.id, taskId: task.id, milestoneId: m.key, check: "1", checkRevision: 1, reason: "Cards", idempotencyKey: id() }, agent));
        expect(byNumber.code).toBe("VALIDATION_ERROR");
    });

    it("takes suggestions that name tasks by key", async () => {
        const m = await milestone("Key suggestion launch");
        const task = await make("Wishlist sharing link");
        const result = await run<{ results: { ok: boolean; outcome?: string }[] }>("milestones.suggest", { items: [{ boardId: board.id, taskId: task.task_key.toLowerCase(), milestoneId: m.id.toUpperCase(), reason: "Fits" }], idempotencyKey: id() }, agent);
        expect(result.results[0]).toMatchObject({ ok: true, outcome: "suggested" });
    });

    it("counts a key's coverage on real boards, so repeated or stale grants never look like every board", async () => {
        const hidden = await createBoard(admin, { key: `G${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Grant-count board", timezone: "UTC", idempotencyKey: id() });
        const m = await milestone("Grant count launch");
        const secret = await run<Task>("tasks.create", { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Hidden readiness work", milestoneId: m.id } });
        const total = Number((await database().query("SELECT count(*) FROM pact.boards")).rows[0].count);
        const padded = [board.id, ...Array.from({ length: total }, () => id())];
        const keyId = `ms_${id().replaceAll("-", "").slice(0, 16)}`;
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic padded key',$1,'synthetic-unusable',$2,$3) RETURNING id", [keyId, Number(other.userId), JSON.stringify(padded)])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read')", [key.id]);
        const padKey = { ...other, keyId, scopes: ["tasks:read"], sectionScopes: [] } as Actor;
        const detail = await run<{ readiness: { partial?: boolean } }>("milestones.get", { milestoneId: m.key }, padKey);
        expect(detail.readiness.partial).toBe(true);
        expect(JSON.stringify(detail)).not.toContain(secret.task_key);
    });

    it("does not place work from Triage on an archived board", async () => {
        const archivedBoard = await createBoard(admin, { key: `A${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Soon archived", timezone: "UTC", idempotencyKey: id() });
        const m = await milestone("Archived board launch");
        const task = await run<Task>("tasks.create", { boardId: archivedBoard.id, schemaVersion: archivedBoard.schema_version, idempotencyKey: id(), patch: { title: "Work on a board about to close" } });
        await run("milestones.suggest", { items: [{ boardId: archivedBoard.id, taskId: ` ${task.task_key} `, milestoneId: m.key, reason: "Fits" }], idempotencyKey: id() }, agent);
        const suggestion = (await run<{ suggestions: { task_id: string; id: string }[] }>("milestones.triage", { show: "suggested" })).suggestions.find(s => s.task_id === task.id)!;
        await database().query("UPDATE pact.boards SET archived=true WHERE id=$1", [archivedBoard.id]);
        const result = await run<{ results: { ok: boolean }[] }>("milestones.resolve", { items: [{ taskId: task.id, action: "accept", suggestionId: suggestion.id }], idempotencyKey: id() });
        expect(result.results[0].ok).toBe(false);
        await database().query("UPDATE pact.boards SET archived=false WHERE id=$1", [archivedBoard.id]);
    });

    it("does not restore work archived before activation straight into the active milestone", async () => {
        const m = await milestone("Pre-activation archive launch");
        const task = await make("Loyalty points banner", { milestoneId: m.id });
        const first = await read(task);
        await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: first.version, idempotencyKey: id(), patch: {}, archived: true });
        await activate(await get(m));
        const archived = await read(task);
        const restored = await run<Task>("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: archived.version, idempotencyKey: id(), patch: {}, archived: false }, owner);
        expect(restored.archived).toBe(true);
        expect(restored.hints?.join(" ")).toContain("before");
    });

    it("makes a request stale when the wording was edited and put back between votes", async () => {
        const m = await milestone("Edit and restore launch");
        await activate(m);
        const task = await make("Receipt email layout");
        await save(task, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Receipts" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        await save(task, { title: "Receipt email layout and full redesign" }, other);
        await save(task, { title: "Receipt email layout" }, other);
        expect((await vote(request.id, owner)).state).toBe("stale");
    });

    it("places tasks from Triage quietly, checked against the version read", async () => {
        const m = await milestone("Quiet placement launch");
        const task = await make("Search filters drawer", { assigneeId: approver.userId });
        await processOutbox(1000);
        const before = Number((await database().query("SELECT count(*) FROM pact.notifications WHERE user_id=$1 AND task_id=$2", [approver.userId, task.id])).rows[0].count);
        const stale = await run<{ results: { ok: boolean }[] }>("milestones.place", { milestoneId: m.key, items: [{ boardId: board.id, taskId: task.id, expectedVersion: task.version + 3 }], idempotencyKey: id() });
        expect(stale.results[0].ok).toBe(false);
        const placed = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.place", { milestoneId: m.key, items: [{ boardId: board.id, taskId: task.id, expectedVersion: (await read(task)).version }], idempotencyKey: id() });
        expect(placed.results[0]).toMatchObject({ ok: true, outcome: "placed" });
        await processOutbox(1000);
        expect(Number((await database().query("SELECT count(*) FROM pact.notifications WHERE user_id=$1 AND task_id=$2", [approver.userId, task.id])).rows[0].count)).toBe(before);
        expect((await read(task)).data.milestoneId).toBe(m.id);
    });

    it("refuses a reader as a milestone's owner", async () => {
        const reader = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'reader',false) RETURNING id", [`${id()}@synthetic.invalid`])).rows[0];
        expect((await refusal(milestone("Reader owner launch", { ownerId: String(reader.id) }))).code).toBe("VALIDATION_ERROR");
        const list = await run<{ eligibleMembers: string[] }>("milestones.list", {});
        expect(list.eligibleMembers).toContain(owner.userId);
        expect(list.eligibleMembers).not.toContain(String(reader.id));
    });

    it("lets nobody but an approver close a request, even as stale", async () => {
        const m = await milestone("Non-approver stale launch");
        await activate(m);
        const task = await make("Coupon stacking rules");
        await save(task, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Coupons" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        await save(task, { title: "Coupon stacking rules, rewritten" }, other);
        expect((await refusal(vote(request.id, other))).code).toBe("FORBIDDEN");
        expect((await get(m)).requests.find(r => r.id === request.id)?.state).toBe("open");
    });

    it("does not count the edit made in the same save as the request against it", async () => {
        const m = await milestone("Same save launch");
        await activate(m);
        const task = await make("Address autocomplete");
        await save(task, { milestoneId: m.id, title: "Address autocomplete with postcode lookup" }, other, { scopeRequest: { check: "1", reason: "Faster checkout" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        await vote(request.id, owner);
        expect((await vote(request.id, approver)).state).toBe("approved");
    });

    it("makes an activation stale when a task leaves and comes back between votes", async () => {
        const m = await milestone("Away and back launch");
        const task = await make("Order history page", { milestoneId: m.id });
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        await save(task, { milestoneId: null });
        await save(task, { milestoneId: m.id });
        expect((await vote(request.id, owner)).state).toBe("stale");
    });

    it("makes an activation stale when a starting task is archived and restored between votes", async () => {
        const m = await milestone("Archive round trip launch");
        const task = await make("Push notification opt-in", { milestoneId: m.id });
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        const first = await read(task);
        await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: first.version, idempotencyKey: id(), patch: {}, archived: true });
        const archived = await read(task);
        await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: archived.version, idempotencyKey: id(), patch: {}, archived: false });
        expect((await vote(request.id, owner)).state).toBe("stale");
    });

    it("makes a request stale when its task passes through another milestone by reparenting", async () => {
        const locked = await milestone("Reparent lock launch");
        await activate(locked);
        const planned = await milestone("Reparent planned launch");
        const parent = await make("Planned parent for reparenting", { milestoneId: planned.id });
        const task = await make("Gift wrapping option");
        await save(task, { milestoneId: locked.id }, other, { scopeRequest: { check: "1", reason: "Gifts" } });
        const request = (await get(locked)).requests.find(r => r.state === "open")!;
        await save(task, { parentId: parent.id });
        await save(task, { parentId: null, milestoneId: null });
        expect((await vote(request.id, owner)).state).toBe("stale");
    });

    it("places a task named by an uppercase milestone ID", async () => {
        const m = await milestone("Uppercase ID launch");
        const task = await make("Seller ratings badge", { milestoneId: m.id.toUpperCase() });
        expect(task.data.milestoneId).toBe(m.id);
    });

    it("makes a request stale when existing work is moved under its task between approvals", async () => {
        const m = await milestone("Child set launch");
        await activate(m);
        const parent = await make("Seller onboarding wizard");
        await save(parent, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Sellers" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        await vote(request.id, owner);
        const backlog = await make("Seller tax form upload");
        await save(backlog, { parentId: parent.id });
        expect((await vote(request.id, approver)).state).toBe("stale");
        expect((await read(backlog)).milestone).toBeNull();
    });

    it("makes a request stale when a subtask of its task is reworded between approvals", async () => {
        const m = await milestone("Child wording launch");
        await activate(m);
        const parent = await make("Bulk listing importer");
        const child = await make("CSV column mapping", { parentId: parent.id });
        await save(parent, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Sellers list faster" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        await vote(request.id, owner);
        await save(child, { title: "CSV column mapping and a full spreadsheet editor" });
        expect((await vote(request.id, approver)).state).toBe("stale");
    });

    it("keeps an activation valid when a subtask is added between votes", async () => {
        const m = await milestone("Breakdown launch");
        const parent = await make("Payout schedule settings", { milestoneId: m.id });
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        await vote(request.id, owner);
        await make("Payout schedule copy", { parentId: parent.id });
        expect((await vote(request.id, approver)).state).toBe("approved");
    });

    it("keeps an activation valid when a subtask moves out between votes", async () => {
        const m = await milestone("Subtask move launch");
        const parent = await make("Refund request form", { milestoneId: m.id });
        const child = await make("Refund reason dropdown", { parentId: parent.id });
        const elsewhere = await make("Support inbox tidy-up");
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        await vote(request.id, owner);
        await save(child, { parentId: elsewhere.id });
        expect((await vote(request.id, approver)).state).toBe("approved");
    });

    it("makes a request stale when a subtask is reworded and put back between approvals", async () => {
        const m = await milestone("Child revert launch");
        await activate(m);
        const parent = await make("Shipping label printing");
        const child = await make("Label size presets", { parentId: parent.id });
        await save(parent, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Sellers ship" } });
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        await vote(request.id, owner);
        await save(child, { title: "Label size presets and a label designer" });
        await save(child, { title: "Label size presets" });
        expect((await vote(request.id, approver)).state).toBe("stale");
    });

    it("needs an approver besides the owner, and lets only someone who runs both milestones swap them", async () => {
        const solo = await milestone("Solo approval launch", { approvers: [owner.userId] });
        expect((await refusal(run("milestones.activate", { milestoneId: solo.key, expectedVersion: solo.version, idempotencyKey: id() }))).code).toBe("VALIDATION_ERROR");
        const mine = await milestone("Owner's own launch");
        const theirs = await run<Saved>("milestones.save", { title: "Someone else's launch", ownerId: approver.userId, approvers: [owner.userId], idempotencyKey: id() }, approver);
        const list = await run<{ data: Milestone[] }>("milestones.list", {});
        const order = list.data.map(m => m.id);
        const second = order.indexOf(mine.id) < order.indexOf(theirs.milestone.id) ? theirs.milestone : mine;
        expect((await refusal(run("milestones.move", { milestoneId: mine.key, direction: second.id === mine.id ? "up" : "down", idempotencyKey: id() }))).code).toBe("FORBIDDEN");
        expect((await run<{ moved: boolean }>("milestones.move", { milestoneId: mine.key, direction: second.id === mine.id ? "up" : "down", idempotencyKey: id() }, admin)).moved).toBe(true);
    });

    it("tells requesters and approvers when a request stops applying, and keeps change requests through a rename", async () => {
        const m = await milestone("Stale notice launch");
        await activate(m);
        const current = await get(m);
        const change = await run<Saved>("milestones.save", { milestoneId: m.id, expectedVersion: current.version, belongs: "Needed for checkout to work.", idempotencyKey: id() });
        await vote(change.request!.id, owner);
        await run("milestones.save", { milestoneId: m.id, expectedVersion: (await get(m)).version, title: "Stale notice launch, renamed", targetDate: "2027-01-31", idempotencyKey: id() });
        expect((await vote(change.request!.id, approver)).state).toBe("approved");
        const task = await make("Barcode scanner for returns");
        await save(task, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Gifts" } });
        await run("milestones.drop", { milestoneId: m.key, expectedVersion: (await get(m)).version, reason: "Merged into another launch", idempotencyKey: id() });
        await processOutbox(1000);
        const told = (await database().query("SELECT data FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.request_stale' AND data->>'why'='The milestone was dropped.'", [other.userId])).rows;
        expect(told[0]?.data.why).toBe("The milestone was dropped.");
    });

    it("never lets a handover leave one person owning and solely approving a milestone", async () => {
        // A planned milestone handed to its only other approver while activation waits: the request goes stale.
        const planned = await milestone("Handover launch", { approvers: [approver.userId] });
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: planned.key, expectedVersion: planned.version, idempotencyKey: id() });
        await run("milestones.save", { milestoneId: planned.id, expectedVersion: (await get(planned)).version, ownerId: approver.userId, idempotencyKey: id() });
        expect((await get(planned)).requests.find(r => r.id === request.id)?.state).toBe("stale");
        // An active milestone whose change would leave the new owner as sole approver: the change does not apply.
        const third = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id", [`${id()}@synthetic.invalid`])).rows[0];
        const thirdActor = { userId: String(third.id), role: "editor", scopes: [], sectionScopes: [] } as Actor;
        const active = await milestone("Handover active launch", { approvers: [approver.userId, String(third.id)] });
        const started = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: active.key, expectedVersion: active.version, idempotencyKey: id() });
        await vote(started.request.id, approver); await vote(started.request.id, thirdActor);
        const change = await run<Saved>("milestones.save", { milestoneId: active.id, expectedVersion: (await get(active)).version, approvers: [approver.userId], idempotencyKey: id() });
        await vote(change.request!.id, approver);
        await run("milestones.save", { milestoneId: active.id, expectedVersion: (await get(active)).version, ownerId: approver.userId, idempotencyKey: id() });
        expect((await get(active)).requests.find(r => r.id === change.request!.id)?.state).toBe("stale");
        expect((await get(active)).approvers.sort()).toEqual([approver.userId, String(third.id)].sort());
    });

    it("keeps a change request opened in the same save as a handover", async () => {
        const third = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id", [`${id()}@synthetic.invalid`])).rows[0];
        const thirdActor = { userId: String(third.id), role: "editor", scopes: [], sectionScopes: [] } as Actor;
        const m = await milestone("Combined save launch", { approvers: [approver.userId, String(third.id)] });
        const started = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        await vote(started.request.id, approver); await vote(started.request.id, thirdActor);
        const saved = await run<Saved>("milestones.save", { milestoneId: m.id, expectedVersion: (await get(m)).version, ownerId: approver.userId, outcome: "Checkout works for returning renters too.", idempotencyKey: id() });
        expect((await get(m)).requests.find(r => r.id === saved.request!.id)?.state).toBe("open");
        await vote(saved.request!.id, approver);
        expect((await vote(saved.request!.id, thirdActor)).state).toBe("approved");
        expect((await get(m)).outcome).toBe("Checkout works for returning renters too.");
    });
    it("lets an agent run milestones exactly as its sponsor could, recording sponsor, key and agent", async () => {
        const ownerAgent = await keyFor(owner), adminAgent = await keyFor(admin);
        // Creating: the agent's sponsor owns what it creates.
        const created = (await run<Saved>("milestones.save", { title: "Agent-run launch", outcome: "Agents run it.", approvers: [owner.userId, approver.userId], checks: [{ text: "Agent check one" }], idempotencyKey: id() }, ownerAgent)).milestone;
        expect(created.owner_id).toBe(owner.userId);
        const history = (await database().query("SELECT actor,data FROM pact.events WHERE operation='milestone.created' AND data->>'milestoneId'=$1", [created.id])).rows[0];
        expect(history.data.delegated).toMatchObject({ agent: true, sponsorId: owner.userId, keyId: ownerAgent.keyId });
        // Editing: the owner's agent may; an agent whose sponsor neither owns it nor administers is refused, saying why.
        const edited = await run<Saved>("milestones.save", { milestoneId: created.key, expectedVersion: created.version, title: "Agent-run launch, renamed", idempotencyKey: id() }, ownerAgent);
        expect(edited.milestone.title).toBe("Agent-run launch, renamed");
        const notOwner = await refusal(run("milestones.save", { milestoneId: created.key, expectedVersion: edited.milestone.version, title: "Hijacked", idempotencyKey: id() }, agent));
        expect(notOwner.code).toBe("FORBIDDEN");
        // Placing, moving and unplacing by task key, in bulk.
        const other1 = await milestone("Agent move target");
        const a = await make("Rental deposit refund timer"), b = await make("Courier handoff photo checklist");
        const placed = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.place", { milestoneId: created.key, items: [a, b].map(t => ({ boardId: board.id, taskId: t.task_key, expectedVersion: t.version })), idempotencyKey: id() }, ownerAgent);
        expect(placed.results.map(r => r.outcome)).toEqual(["placed", "placed"]);
        const moved = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.place", { milestoneId: other1.key, items: [{ boardId: board.id, taskId: a.task_key, expectedVersion: (await read(a)).version }], idempotencyKey: id() }, agent);
        expect(moved.results[0]).toMatchObject({ ok: true, outcome: "moved" });
        const unplaced = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.place", { milestoneId: null, items: [{ boardId: board.id, taskId: a.id, expectedVersion: (await read(a)).version }], idempotencyKey: id() }, agent);
        expect(unplaced.results[0]).toMatchObject({ ok: true, outcome: "unplaced" });
        expect((await read(a)).data.milestoneId).toBeUndefined();
        const taskHistory = (await database().query("SELECT data FROM pact.events WHERE task_id=$1 AND operation='milestone.placed' ORDER BY seq", [a.id])).rows;
        expect(taskHistory.every(row => row.data.delegated?.keyId)).toBe(true);
        // Subtasks: a refusal names the parent to place instead, and the milestone lists them with it.
        const child = await make("Checklist photo compression", { parentId: b.id });
        const sub = await run<{ results: { ok: boolean; error?: { message: string } }[] }>("milestones.place", { milestoneId: other1.key, items: [{ boardId: board.id, taskId: child.task_key, expectedVersion: child.version }], idempotencyKey: id() }, ownerAgent);
        expect(sub.results[0].ok).toBe(false);
        expect(sub.results[0].error?.message).toContain(b.task_key);
        const withSub = await run<{ tasks: { id: string; parent_key: string | null }[] }>("milestones.get", { milestoneId: created.key }, ownerAgent);
        expect(withSub.tasks.find(t => t.id === child.id)?.parent_key).toBe(b.task_key);
        // Activating, ticking and voting: the owner's agent records the owner's vote; another agent cannot vote for anyone.
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: created.key, expectedVersion: (await get(created)).version, idempotencyKey: id() }, ownerAgent);
        expect((await refusal(vote(request.id, agent))).message).toContain("sponsor");
        expect((await vote(request.id, ownerAgent)).state).toBe("open");
        const recorded = (await database().query("SELECT user_id,key_id FROM pact.milestone_votes WHERE request_id=$1", [request.id])).rows;
        expect(recorded).toEqual([{ user_id: owner.userId, key_id: ownerAgent.keyId }]);
        expect((await vote(request.id, approver)).state).toBe("approved");
        const votes = (await get(created)).requests.find(r => r.id === request.id) as unknown as { votes: { userId: string; viaAgent: boolean }[] };
        expect(votes.votes.find(v => v.userId === owner.userId)?.viaAgent).toBe(true);
        expect(votes.votes.find(v => v.userId === approver.userId)?.viaAgent).toBe(false);
        // Active scope: only the owner's side takes work out; the other agent's attempt fails alone.
        const out = await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.place", { milestoneId: null, items: [{ boardId: board.id, taskId: b.id, expectedVersion: (await read(b)).version }], idempotencyKey: id() }, agent);
        expect(out.results[0]).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
        const active = await get(created);
        expect((await refusal(run("milestones.check", { milestoneId: created.key, checkId: active.checks[0].id, checked: true, textRevision: active.checks[0].text_revision }, agent))).code).toBe("FORBIDDEN");
        await run("milestones.check", { milestoneId: created.key, checkId: active.checks[0].id, checked: true, textRevision: active.checks[0].text_revision }, ownerAgent);
        // Reordering swaps two milestones, so it needs someone who runs both; an administrator's agent does.
        expect((await run<{ moved: boolean }>("milestones.move", { milestoneId: created.key, direction: "up", idempotencyKey: id() }, adminAgent)).moved).toBe(true);
        // Naming the triage owner is an administrator's call: the admin's agent may, the editor's may not.
        const settings = await run<{ settingsVersion: number }>("milestones.list", {});
        expect((await refusal(run("milestones.configure", { triageOwnerId: owner.userId, expectedVersion: settings.settingsVersion }, ownerAgent))).code).toBe("FORBIDDEN");
        expect((await run<{ triageOwnerId: string }>("milestones.configure", { triageOwnerId: owner.userId, expectedVersion: settings.settingsVersion }, adminAgent)).triageOwnerId).toBe(owner.userId);
        // Reaching with exceptions sends open work back to Triage, recorded as the agent's.
        const reached = await run<Milestone>("milestones.reach", { milestoneId: created.key, expectedVersion: (await get(created)).version, exceptionsReason: "Agent closes it on the owner's word", idempotencyKey: id() }, ownerAgent);
        expect(reached.status).toBe("reached");
        // Automation that acts for nobody gets no milestone rights.
        expect((await refusal(run("milestones.save", { title: "Robot launch", idempotencyKey: id() }, { serviceId: "synthetic", role: "editor", scopes: [], sectionScopes: [] } as Actor))).code).toBe("FORBIDDEN");
    });

    it("lets an agent accept and dismiss suggestions in bulk, as its sponsor", async () => {
        const m = await milestone("Bulk suggestion launch");
        const tasks = [await make("Lender payout export"), await make("Damage claim intake form"), await make("Holiday banner rotation")];
        await run("milestones.suggest", { items: tasks.map(t => ({ boardId: board.id, taskId: t.task_key, milestoneId: m.key, reason: "Fits" })), idempotencyKey: id() }, agent);
        const queue = await run<{ suggestions: { task_id: string; id: string }[] }>("milestones.triage", { show: "suggested", milestoneId: m.key }, agent);
        const items = tasks.map((t, i) => ({ taskId: t.id, suggestionId: queue.suggestions.find(s => s.task_id === t.id)!.id, action: i === 2 ? "dismiss" : "accept" }));
        const result = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.resolve", { items, idempotencyKey: id() }, await keyFor(owner));
        expect(result.results.map(r => r.outcome).sort()).toEqual(["dismissed", "placed", "placed"]);
    });
    it("votes on many requests in one call, each succeeding or failing alone, with one notice per person", async () => {
        const m = await milestone("Bulk vote launch");
        await activate(m);
        const work = [await make("Saved payment methods page"), await make("Refund status emails"), await make("Courier tip at checkout")];
        for (const task of work) await run("milestones.request", { boardId: board.id, taskId: task.task_key, milestoneId: m.key, check: "1", reason: "Checkout", idempotencyKey: id() }, agent);
        const open = (await get(m)).requests.filter(r => r.state === "open");
        expect(open).toHaveLength(3);
        await processOutbox(1000);
        const before = Number((await database().query("SELECT count(*) FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.request_approved' AND archived_at IS NULL", [other.userId])).rows[0].count);
        const ownerAgent = await keyFor(owner);
        // The owner's agent records the owner's approvals on all three, and a decline without a reason fails alone.
        const first = await run<{ results: { ok: boolean; state?: string; error?: { code: string } }[] }>("milestones.vote", { items: [
            ...open.map(r => ({ requestId: r.id, vote: "approve" })), { requestId: id(), vote: "approve" },
        ], idempotencyKey: id() }, ownerAgent);
        expect(first.results.map(r => r.ok ? r.state : r.error?.code)).toEqual(["open", "open", "open", "NOT_FOUND"]);
        const second = await run<{ results: { ok: boolean; state?: string; error?: { code: string } }[] }>("milestones.vote", { items: [
            { requestId: open[0].id, vote: "approve" }, { requestId: open[1].id, vote: "approve" }, { requestId: open[2].id, vote: "decline" },
        ], idempotencyKey: id() }, approver);
        expect(second.results.map(r => r.ok ? r.state : r.error?.code)).toEqual(["approved", "approved", "VALIDATION_ERROR"]);
        const declined = await run<{ results: { ok: boolean; state?: string }[] }>("milestones.vote", { items: [{ requestId: open[2].id, vote: "decline", reason: "Tips wait for the next milestone" }], idempotencyKey: id() }, approver);
        expect(declined.results[0]).toMatchObject({ ok: true, state: "declined" });
        // An agent never votes for anyone else, in a batch as alone.
        expect((await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.vote", { items: [{ requestId: open[2].id, vote: "approve" }], idempotencyKey: id() }, agent)).results[0]).toMatchObject({ ok: false });
        // The requester hears once about the batch of two approvals; scope history lists each request, not the batch.
        await processOutbox(1000);
        const notices = (await database().query("SELECT data FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.request_approved' AND archived_at IS NULL", [other.userId])).rows;
        expect(notices.length).toBe(Math.max(1, before));
        expect(notices.some(n => Number(n.data.count) >= 2)).toBe(true);
        const history = (await get(m)).history.filter(h => h.operation === "milestone.request_approved" && (h as { data?: { kind?: string } }).data?.kind === "add_task");
        expect(history.length).toBe(2);
        for (const r of open.slice(0, 2)) expect((await database().query("SELECT milestone_id FROM pact.tasks WHERE id=$1", [(r as unknown as { task_id: string }).task_id])).rows[0].milestone_id).toBe(m.id);
        // Sending both forms at once is refused.
        expect((await refusal(run("milestones.vote", { requestId: open[0].id, vote: "approve", items: [{ requestId: open[0].id, vote: "approve" }], idempotencyKey: id() }))).code).toBe("VALIDATION_ERROR");
    });

    it("places by task key alone, and skips work that moved underneath instead of taking it", async () => {
        const target = await milestone("Key-only placement launch"), elsewhere = await milestone("Somewhere else launch");
        const a = await make("Lender identity check"), b = await make("Courier route optimizer"), c = await make("Damage photo comparison");
        // c was placed elsewhere after the agent read Triage.
        await run("milestones.place", { milestoneId: elsewhere.key, items: [{ taskId: c.task_key }], idempotencyKey: id() });
        const result = await run<{ results: { ok: boolean; outcome: string; taskKey?: string; error?: { code: string; message: string; details?: { currentMilestone: string } } }[] }>("milestones.place", { milestoneId: target.key, items: [
            { taskId: a.task_key }, { taskId: b.id }, { taskId: c.task_key }, { taskId: "NOPE-999999" },
        ], idempotencyKey: id() }, agent);
        expect(result.results.map(r => r.outcome)).toEqual(["placed", "placed", "skipped", "skipped"]);
        expect(result.results[2].error).toMatchObject({ code: "VERSION_CONFLICT", details: { currentMilestone: elsewhere.key } });
        expect(result.results[2].error?.message).toContain(`from: "${elsewhere.key}"`);
        expect(result.results[3].error?.code).toBe("NOT_FOUND");
        expect((await read(c)).data.milestoneId).toBe(elsewhere.id);
        // Saying where it comes from moves it; a wrong board beside a key is not found.
        const moved = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.place", { milestoneId: target.key, from: elsewhere.key, items: [{ taskId: c.task_key }], idempotencyKey: id() }, agent);
        expect(moved.results[0]).toMatchObject({ ok: true, outcome: "moved" });
        const wrongBoard = await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.place", { milestoneId: null, items: [{ taskId: a.task_key, boardId: id() }], idempotencyKey: id() }, agent);
        expect(wrongBoard.results[0]).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        // An expectedVersion still pins the exact version.
        const pinned = await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.place", { milestoneId: elsewhere.key, items: [{ taskId: a.task_key, expectedVersion: 1 }], idempotencyKey: id() }, agent);
        expect(pinned.results[0]).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT" } });
        // The limit is 500 items per call.
        const { placeInput } = await import("./service");
        expect(placeInput.safeParse({ milestoneId: null, items: Array.from({ length: 500 }, (_, i) => ({ taskId: `X-${i}` })), idempotencyKey: "k" }).success).toBe(true);
        expect(placeInput.safeParse({ milestoneId: null, items: Array.from({ length: 501 }, (_, i) => ({ taskId: `X-${i}` })), idempotencyKey: "k" }).success).toBe(false);
    });

    it("moves work between milestones and back to Triage in bulk, by key, from the milestone it is in", async () => {
        const from = await milestone("Bulk move source launch"), to = await milestone("Bulk move target launch");
        const tasks = [await make("Search synonyms list"), await make("Saved search alerts"), await make("Recently viewed rail")];
        await run("milestones.place", { milestoneId: from.key, items: tasks.map(t => ({ taskId: t.task_key })), idempotencyKey: id() }, agent);
        const moved = await run<{ results: { outcome: string }[] }>("milestones.place", { milestoneId: to.key, from: from.key, items: tasks.slice(0, 2).map(t => ({ taskId: t.task_key })), idempotencyKey: id() }, agent);
        expect(moved.results.map(r => r.outcome)).toEqual(["moved", "moved"]);
        const back = await run<{ results: { outcome: string }[] }>("milestones.place", { milestoneId: null, items: tasks.map(t => ({ taskId: t.task_key })), idempotencyKey: id() }, agent);
        expect(back.results.map(r => r.outcome)).toEqual(["unplaced", "unplaced", "unplaced"]);
        for (const t of tasks) expect((await read(t)).data.milestoneId).toBeUndefined();
        expect((await get(to)).history.map(h => h.operation)).toEqual(expect.arrayContaining(["milestone.task_added", "milestone.task_removed"]));
    });

    it("resolves suggestions by task key alone, or every suggestion for a milestone at once", async () => {
        const m = await milestone("Resolve by milestone launch"), n = await milestone("Resolve by task launch");
        const forM = [await make("Lender calendar sync"), await make("Lender holiday mode"), await make("Lender response timer")];
        const forN = [await make("Borrower deposit hold"), await make("Borrower ID re-check")];
        await run("milestones.suggest", { items: [...forM.map(t => ({ boardId: board.id, taskId: t.task_key, milestoneId: m.key, reason: "Lender side" })), ...forN.map(t => ({ boardId: board.id, taskId: t.task_key, milestoneId: n.key, reason: "Borrower side" }))], idempotencyKey: id() }, agent);
        const byTask = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.resolve", { items: [{ taskId: forN[0].task_key, action: "accept" }, { taskId: forN[1].task_key, action: "dismiss" }], idempotencyKey: id() }, agent);
        expect(byTask.results.map(r => r.outcome).sort()).toEqual(["dismissed", "placed"]);
        const all = await run<{ results: { ok: boolean; outcome: string }[] }>("milestones.resolve", { milestoneId: m.key, action: "accept", idempotencyKey: id() }, await keyFor(owner));
        expect(all.results.map(r => r.outcome)).toEqual(["placed", "placed", "placed"]);
        for (const t of forM) expect((await read(t)).data.milestoneId).toBe(m.id);
        const none = await run<{ results: unknown[] }>("milestones.resolve", { milestoneId: m.key, action: "dismiss", idempotencyKey: id() });
        expect(none.results).toEqual([]);
        expect((await refusal(run("milestones.resolve", { milestoneId: m.key, idempotencyKey: id() }))).code).toBe("VALIDATION_ERROR");
        const missing = await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.resolve", { items: [{ taskId: forN[1].task_key, action: "accept" }], idempotencyKey: id() });
        expect(missing.results[0]).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    });
    /** A key limited to the given boards, sponsored by a member, optionally acting as a registered agent identity. */
    const boardKey = async (sponsor: Actor, boards: string[], agentId?: string): Promise<Actor & { rowId: number }> => {
        const keyId = `ms_${id().replaceAll("-", "").slice(0, 16)}`;
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids,agent_id) VALUES('Synthetic limited key',$1,'synthetic-unusable',$2,$3,$4) RETURNING id", [keyId, Number(sponsor.userId), JSON.stringify(boards), agentId ?? null])).rows[0];
        for (const [index, value] of ["tasks:read", "tasks:write"].entries()) await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)", [index + 1, key.id, value]);
        return { ...sponsor, keyId, ...(agentId ? { agentId } : {}), scopes: ["tasks:read", "tasks:write"], sectionScopes: [], rowId: key.id };
    };
    const hiddenBoard = () => createBoard(admin, { key: `Z${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Board a key cannot reach", timezone: "UTC", idempotencyKey: id() });

    it("keeps a key's votes, withdrawals, activation, reach and drop to the boards it reaches", async () => {
        const hidden = await hiddenBoard();
        const ownerKey = await boardKey(owner, [board.id]), approverKey = await boardKey(approver, [board.id]);
        // Activation approves every task in the milestone, so a key must reach every board that work is on.
        const m = await milestone("Partial reach launch");
        await make("Quarterly tax filing reminder", { milestoneId: m.id });
        const secret = await run<Task>("tasks.create", { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Partner warehouse API keys", milestoneId: m.id } });
        expect((await refusal(run("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() }, ownerKey))).code).toBe("FORBIDDEN");
        const { request } = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        // The activation reaches the hidden board, so the approver's limited key neither sees nor votes on it.
        expect((await refusal(vote(request.id, approverKey))).code).toBe("NOT_FOUND");
        const batch = await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.vote", { items: [{ requestId: request.id, vote: "approve" }], idempotencyKey: id() }, approverKey);
        expect(batch.results[0]).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        expect((await database().query("SELECT count(*)::int AS n FROM pact.milestone_votes WHERE request_id=$1", [request.id])).rows[0].n).toBe(0);
        await vote(request.id, owner); await vote(request.id, approver);
        // A request about a task on the hidden board: not found to the key, even for the milestone's owner.
        const hiddenTask = await run<Task>("tasks.create", { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Hidden add-on" } });
        await run("milestones.request", { boardId: hidden.id, taskId: hiddenTask.id, milestoneId: m.key, check: "1", reason: "Needed", idempotencyKey: id() });
        const asked = (await get(m)).requests.find(r => r.state === "open")!;
        expect((await refusal(run("milestones.withdraw", { requestId: asked.id, idempotencyKey: id() }, ownerKey))).code).toBe("NOT_FOUND");
        // Reaching or dropping would close and name work on the hidden board, so the key is refused without naming it.
        const reach = await refusal(run("milestones.reach", { milestoneId: m.key, expectedVersion: (await get(m)).version, exceptionsReason: "Ship it", idempotencyKey: id() }, ownerKey));
        expect(reach.code).toBe("FORBIDDEN");
        expect(JSON.stringify(reach)).not.toContain(secret.task_key);
        expect((await refusal(run("milestones.drop", { milestoneId: m.key, expectedVersion: (await get(m)).version, reason: "Gone", idempotencyKey: id() }, ownerKey))).code).toBe("FORBIDDEN");
        expect((await get(m)).status).toBe("active");
    });

    it("authorizes before replaying a receipt, and a replay shows only what the key reaches now", async () => {
        const key = await boardKey(owner, [board.id]);
        const target = await milestone("Replay reach launch");
        const task = await make("Replay check work");
        const call = { milestoneId: target.key, items: [{ taskId: task.task_key }], idempotencyKey: id() };
        expect((await run<{ results: { outcome: string }[] }>("milestones.place", call, key)).results[0].outcome).toBe("placed");
        await database().query("UPDATE api_keys SET board_ids='[]' WHERE id=$1", [key.rowId]);
        const replay = await run<{ results: { ok: boolean; error?: { code: string } }[] }>("milestones.place", call, key);
        expect(replay.results[0]).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        // A revoked key gets nothing back, not even a stored result.
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE id=$1", [key.rowId]);
        expect((await refusal(run("milestones.place", call, key))).code).toBe("UNAUTHENTICATED");
        expect((await refusal(run("milestones.resolve", { items: [{ taskId: task.task_key, action: "dismiss" }], idempotencyKey: id() }, key))).code).toBe("UNAUTHENTICATED");
    });

    /** Call a PACT tool the way an agent does, through the MCP server and its handler. */
    const viaMcp = async <T>(actor: Actor, name: string, input: unknown): Promise<T> => {
        const { createMcpServer } = await import("../../mcp/tools");
        const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
        const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
        const server = createMcpServer({} as Parameters<typeof createMcpServer>[0], actor);
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "milestone-batch-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        try {
            const result = await client.callTool({ name, arguments: { input } });
            const text = (result.content as { text: string }[])[0].text;
            if (result.isError) throw Object.assign(new Error(text), JSON.parse(text).error);
            return JSON.parse(text) as T;
        } finally { await client.close(); await server.close(); }
    };

    it("fails only the item whose text Postgres cannot keep, in vote and suggest batches sent through MCP", async () => {
        const m = await milestone("NUL reason launch");
        const first = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: m.key, expectedVersion: m.version, idempotencyKey: id() });
        const n = await milestone("Second NUL reason launch");
        const second = await run<{ request: { id: string } }>("milestones.activate", { milestoneId: n.key, expectedVersion: n.version, idempotencyKey: id() });
        const voted = await viaMcp<{ results: { ok: boolean; state?: string; error?: { code: string; message: string } }[] }>(await keyFor(approver), "milestones.vote", { items: [
            { requestId: first.request.id, vote: "approve" }, { requestId: second.request.id, vote: "decline", reason: "bad\u0000text" },
        ], idempotencyKey: id() });
        expect(voted.results[0]).toMatchObject({ ok: true, state: "open" });
        expect(voted.results[1]).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
        expect(voted.results[1].error?.message).toContain("NUL");
        expect((await database().query("SELECT request_id FROM pact.milestone_votes WHERE request_id=ANY($1::uuid[])", [[first.request.id, second.request.id]])).rows.map(r => r.request_id)).toEqual([first.request.id]);
        const good = await make("Tablet receipt printer driver"), bad = await make("Courier shift swap board");
        const suggested = await viaMcp<{ results: { ok: boolean; outcome?: string; error?: { code: string } }[] }>(agent, "milestones.suggest", { items: [
            { boardId: board.id, taskId: good.task_key, milestoneId: m.key, reason: "Fits" }, { boardId: board.id, taskId: bad.task_key, milestoneId: m.key, reason: "bad\u0000reason" },
        ], idempotencyKey: id() });
        expect(suggested.results.map(r => r.ok ? r.outcome : r.error?.code)).toEqual(["suggested", "VALIDATION_ERROR"]);
    });

    it("tells each requester about only their own requests, keeps every reason through delivery and folding, and shows them", async () => {
        const m = await milestone("Per-recipient launch");
        await activate(m);
        // One request from a registered agent identity sponsored by \`other\`, one from \`approver\` in the browser.
        const agentId = id();
        await database().query("INSERT INTO pact.agents(id,handle,name,sponsor_user_id,created_by) VALUES($1,$2,'Synthetic requester agent',$3,$3)", [agentId, `req-${agentId.slice(0, 8)}`, other.userId]);
        const registered = await boardKey(other, [board.id], agentId);
        const a = await make("Firmware rollout for tablets"), b = await make("Zip code coverage map"), c = await make("Tablet stand procurement");
        await run("milestones.request", { boardId: board.id, taskId: a.task_key, milestoneId: m.key, check: "1", reason: "Payouts", idempotencyKey: id() }, registered);
        await run("milestones.request", { boardId: board.id, taskId: b.task_key, milestoneId: m.key, check: "1", reason: "Receipts", idempotencyKey: id() }, approver);
        await run("milestones.request", { boardId: board.id, taskId: c.task_key, milestoneId: m.key, check: "1", reason: "Stands", idempotencyKey: id() }, registered);
        const open = (await get(m)).requests.filter(r => r.state === "open") as unknown as { id: string; task_id: string; requester_sponsor: string }[];
        expect(open.find(r => r.task_id === a.id)?.requester_sponsor).toBe(other.userId);
        await processOutbox(1000);
        await database().query("UPDATE pact.notifications SET read_at=now() WHERE user_id=ANY($1::text[]) AND read_at IS NULL", [[other.userId, approver.userId]]);
        const long = `Payouts wait for M9. ${"Detail ".repeat(60)}`.trim();
        const reqA = open.find(r => r.task_id === a.id)!, reqB = open.find(r => r.task_id === b.id)!, reqC = open.find(r => r.task_id === c.id)!;
        expect((await run<{ results: { ok: boolean; state?: string }[] }>("milestones.vote", { items: [{ requestId: reqA.id, vote: "decline", reason: long }, { requestId: reqB.id, vote: "decline", reason: "Receipts are already covered" }], idempotencyKey: id() }, owner)).results.every(r => r.ok && r.state === "declined")).toBe(true);
        await processOutbox(1000);
        const batches = (await database().query("SELECT data FROM pact.events WHERE operation='milestone.request_declined' AND data ? 'batch' AND data->>'milestoneId'=$1", [m.id])).rows.map(r => r.data);
        const to = (user: string) => batches.filter(d => (d.notify as string[]).includes(user));
        expect(to(other.userId!)).toHaveLength(1); expect(to(other.userId!)[0]).toMatchObject({ count: 1, reasons: [{ requestId: reqA.id, reason: long }] });
        expect(to(approver.userId!)[0]).toMatchObject({ count: 1, reasons: [{ requestId: reqB.id, reason: "Receipts are already covered" }] });
        expect(batches.some(d => (d.notify as string[]).includes(owner.userId!))).toBe(false);
        // A second batch for the same requester folds into the first notice and keeps both reasons, each whole.
        await run("milestones.vote", { items: [{ requestId: reqC.id, vote: "decline", reason: "Stands come from the venue" }], idempotencyKey: id() }, owner);
        await processOutbox(1000);
        const newest = async (user: string) => (await database().query("SELECT data FROM pact.notifications WHERE user_id=$1 AND data->>'operation'='milestone.request_declined' AND archived_at IS NULL ORDER BY created_at DESC LIMIT 1", [user])).rows[0]?.data;
        const folded = await newest(other.userId!);
        expect(folded.reasons.map((r: { requestId: string }) => r.requestId)).toEqual([reqA.id, reqC.id]);
        expect(folded.reasons[0].reason).toBe(long);
        expect((await newest(approver.userId!)).reasons[0]).toMatchObject({ requestId: reqB.id, milestoneId: m.id, reason: "Receipts are already covered" });
    });

    it("lets a key withdraw what its sponsor filed, and records delegation on task edits that move milestones", async () => {
        const m = await milestone("Sponsor withdraw launch");
        await activate(m);
        const task = await make("Saved filters for lenders");
        await run("milestones.request", { boardId: board.id, taskId: task.task_key, milestoneId: m.key, check: "1", reason: "Lenders asked", idempotencyKey: id() }, other);
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        expect((await run<{ state: string }>("milestones.withdraw", { requestId: request.id, idempotencyKey: id() }, agent)).state).toBe("withdrawn");
        // A planned placement made through tasks.update by a key carries who it acted for.
        const planned = await milestone("Delegated edit launch");
        const moved = await make("Lender onboarding checklist");
        await save(moved, { milestoneId: planned.id }, agent);
        const taskEvent = (await database().query("SELECT data FROM pact.events WHERE task_id=$1 AND operation='tasks.update' ORDER BY seq DESC LIMIT 1", [moved.id])).rows[0];
        expect(taskEvent.data.delegated).toMatchObject({ agent: true, sponsorId: other.userId, keyId: agent.keyId });
        const scope = (await database().query("SELECT data FROM pact.events WHERE operation='milestone.task_added' AND data->>'taskId'=$1", [moved.id])).rows[0];
        expect(scope.data.delegated).toMatchObject({ keyId: agent.keyId });
    });

    it("marks a suggestion stale the same way in both Triage queues", async () => {
        const own = await hiddenBoard();
        const m = await milestone("Stale rule launch");
        const task = await run<Task>("tasks.create", { boardId: own.id, schemaVersion: own.schema_version, idempotencyKey: id(), patch: { title: "Lender damage deposit" } });
        await run("milestones.suggest", { items: [{ boardId: own.id, taskId: task.task_key, milestoneId: m.key, reason: "Deposits" }], idempotencyKey: id() }, agent);
        // Only the milestone changes: its rule is reworded.
        await run("milestones.save", { milestoneId: m.id, expectedVersion: m.version, belongs: "Needed for deposits.", idempotencyKey: id() });
        const queue = await run<{ unplaced: { id: string; suggestion_stale: boolean }[]; suggestions: { task_id: string; stale: boolean }[] }>("milestones.triage", { show: "all", boardId: own.id, limit: 200 });
        expect(queue.unplaced.find(t => t.id === task.id)?.suggestion_stale).toBe(true);
        expect(queue.suggestions.find(s => s.task_id === task.id)?.stale).toBe(true);
    });
    it("counts the boards of a milestone's open requests and suggestions before a key reaches, drops or changes its scope", async () => {
        const hidden = await hiddenBoard();
        const ownerKey = await boardKey(owner, [board.id]);
        // All of the milestone's own work is on a board the key reaches; a pending suggestion is not.
        const planned = await milestone("Suggestion reach launch");
        await make("Courier insurance certificate", { milestoneId: planned.id });
        const suggestedHidden = await run<Task>("tasks.create", { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Warehouse forklift booking" } });
        await run("milestones.suggest", { items: [{ boardId: hidden.id, taskId: suggestedHidden.task_key, milestoneId: planned.key, reason: "Fits" }], idempotencyKey: id() });
        expect((await refusal(run("milestones.drop", { milestoneId: planned.key, expectedVersion: (await get(planned)).version, reason: "Gone", idempotencyKey: id() }, ownerKey))).code).toBe("FORBIDDEN");
        expect((await database().query("SELECT count(*)::int AS n FROM pact.milestone_suggestions WHERE task_id=$1", [suggestedHidden.id])).rows[0].n).toBe(1);
        // An active milestone with an add-task request on the hidden board: reaching would close that request, and a
        // scope change can stale it, so the key can neither reach nor see the change request.
        const active = await milestone("Request reach launch");
        await make("Harbor crane maintenance log", { milestoneId: active.id });
        await activate(await get(active));
        const askedHidden = await run<Task>("tasks.create", { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Pallet scanner firmware" } });
        await run("milestones.request", { boardId: hidden.id, taskId: askedHidden.id, milestoneId: active.key, check: "1", reason: "Needed", idempotencyKey: id() });
        expect((await refusal(run("milestones.reach", { milestoneId: active.key, expectedVersion: (await get(active)).version, exceptionsReason: "Ship it", idempotencyKey: id() }, ownerKey))).code).toBe("FORBIDDEN");
        const current = await get(active);
        const change = await run<Saved>("milestones.save", { milestoneId: active.id, expectedVersion: current.version, checks: [{ id: current.checks[0].id, text: "Reworded check" }, { id: current.checks[1].id, text: current.checks[1].text }], idempotencyKey: id() });
        expect((await refusal(vote(change.request!.id, ownerKey))).code).toBe("NOT_FOUND");
        expect((await get(active)).requests.find(r => r.kind === "add_task" && r.state === "open")).toBeTruthy();
    });

    it("projects write results, conflict details and replays against the key's grants now", async () => {
        const second = await hiddenBoard();
        const key = await boardKey(owner, [board.id, second.id]);
        const m = await milestone("Projected reach launch");
        const seen = await make("Visible exception work", { milestoneId: m.id });
        const later = await run<Task>("tasks.create", { boardId: second.id, schemaVersion: second.schema_version, idempotencyKey: id(), patch: { title: "Second-board exception work", milestoneId: m.id } });
        await activate(await get(m));
        const reachCall = { milestoneId: m.key, expectedVersion: (await get(m)).version, exceptionsReason: "Shipping anyway", idempotencyKey: id() };
        const reached = await run<Milestone>("milestones.reach", reachCall, key);
        expect(JSON.stringify(reached.reached_with_exceptions)).toContain(later.task_key);
        // The second board is taken off the key: a replay and a stale-version conflict no longer name its work.
        await database().query("UPDATE api_keys SET board_ids=$2 WHERE id=$1", [key.rowId, JSON.stringify([board.id])]);
        const replayed = await run<Milestone>("milestones.reach", reachCall, key);
        expect(JSON.stringify(replayed)).not.toContain(later.task_key);
        expect(JSON.stringify(replayed)).toContain(seen.task_key);
        const conflict = await refusal(run("milestones.save", { milestoneId: m.id, expectedVersion: 1, title: "Renamed", idempotencyKey: id() }, key));
        // A stale-version save of the reached milestone returns it as the conflict's current state, projected the same way.
        expect(conflict.code).toBe("VERSION_CONFLICT");
        expect(JSON.stringify(conflict.details)).toContain(seen.task_key);
        expect(JSON.stringify(conflict.details)).not.toContain(later.task_key);
        const planned = await milestone("Projected conflict launch");
        await make("Conflict hidden work", { milestoneId: planned.id });
        const stale = await refusal(run("milestones.activate", { milestoneId: planned.key, expectedVersion: planned.version + 5, idempotencyKey: id() }, key));
        expect(stale.code).toBe("VERSION_CONFLICT");
        // A placement replayed after the board's task prefix changes and its grant is removed is hidden by the board's ID.
        const target = await milestone("Prefix replay launch");
        const moved = await run<Task>("tasks.create", { boardId: second.id, schemaVersion: second.schema_version, idempotencyKey: id(), patch: { title: "Prefix rename replay work" } });
        const wide = await boardKey(owner, [board.id, second.id]);
        const placeCall = { milestoneId: target.key, items: [{ taskId: moved.task_key }], idempotencyKey: id() };
        expect((await run<{ results: { outcome: string }[] }>("milestones.place", placeCall, wide)).results[0].outcome).toBe("placed");
        const fresh = (await run<Board[]>("boards.list", {})).find(b => b.id === second.id)!;
        await run("boards.configure", { boardId: second.id, expectedSchemaVersion: fresh.schema_version, taskPrefix: `Q${id().replaceAll("-", "").slice(0, 6).toUpperCase()}`, idempotencyKey: id() }, admin);
        await database().query("UPDATE api_keys SET board_ids=$2 WHERE id=$1", [wide.rowId, JSON.stringify([board.id])]);
        const replay = await run<{ results: { ok: boolean; taskKey?: string; error?: { code: string } }[] }>("milestones.place", placeCall, wide);
        expect(replay.results[0]).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
        expect(JSON.stringify(replay)).not.toContain("Prefix rename");
    });

    it("decides a request's filer by the member recorded at filing, not by a shared agent identity", async () => {
        const m = await milestone("Shared agent launch");
        await activate(m);
        const agentId = id();
        await database().query("INSERT INTO pact.agents(id,handle,name,sponsor_user_id,created_by) VALUES($1,$2,'Synthetic shared agent',$3,$3)", [agentId, `shared-${agentId.slice(0, 8)}`, other.userId]);
        const othersKey = await boardKey(other, [board.id], agentId), approversKey = await boardKey(approver, [board.id], agentId);
        const task = await make("Locker code rotation");
        await run("milestones.request", { boardId: board.id, taskId: task.task_key, milestoneId: m.key, check: "1", reason: "Lockers", idempotencyKey: id() }, othersKey);
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        // Same agent identity, different sponsor: not the filer, and approver neither owns nor administers the milestone.
        expect((await refusal(run("milestones.withdraw", { requestId: request.id, idempotencyKey: id() }, approversKey))).code).toBe("FORBIDDEN");
        // The filing sponsor, in the browser, may.
        expect((await run<{ state: string }>("milestones.withdraw", { requestId: request.id, idempotencyKey: id() }, other)).state).toBe("withdrawn");
        // The backfill fills in the sponsor only from the filing record; an agent identity alone leaves it empty.
        const legacy = await make("Snowplow route planner"), evidenced = await make("Beekeeping supply inventory");
        const check = (await get(m)).checks[0];
        const insert = (task: Task) => database().query("INSERT INTO pact.milestone_requests(id,milestone_id,kind,task_id,check_id,check_revision,reason,requested_by,milestone_version) VALUES($1,$2,'add_task',$3,$4,$5,'Legacy',$6,1) RETURNING id", [id(), m.id, task.id, check.id, check.text_revision, `agent:${agentId}`]);
        const plain = (await insert(legacy)).rows[0].id, recorded = (await insert(evidenced)).rows[0].id;
        // A bare evidence event, removed again so the shared database keeps every event paired with its outbox row.
        const evidence = id();
        await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,NULL,NULL,$2,'milestone.request_opened',$3)", [evidence, `agent:${agentId}`, JSON.stringify({ requestIds: [recorded], delegated: { sponsorId: other.userId } })]);
        const sql = (await import("node:fs")).readFileSync("src/modules/migrations/0046-milestone-delegation.sql", "utf8");
        try { await database().query(sql.slice(sql.indexOf("UPDATE pact.milestone_requests"))); }
        finally { await database().query("DELETE FROM pact.events WHERE id=$1", [evidence]); }
        const sponsors = (await database().query("SELECT id,requester_sponsor FROM pact.milestone_requests WHERE id=ANY($1::uuid[])", [[plain, recorded]])).rows;
        expect(sponsors.find(r => r.id === plain)?.requester_sponsor).toBeNull();
        expect(sponsors.find(r => r.id === recorded)?.requester_sponsor).toBe(other.userId);
    });

    it("hides a withdrawal's replay once the key no longer reaches the request's board", async () => {
        const second = await hiddenBoard();
        const m = await milestone("Withdraw replay launch");
        await activate(m);
        const key = await boardKey(other, [board.id, second.id]);
        const task = await run<Task>("tasks.create", { boardId: second.id, schemaVersion: second.schema_version, idempotencyKey: id(), patch: { title: "Withdraw replay work" } });
        await run("milestones.request", { boardId: second.id, taskId: task.id, milestoneId: m.key, check: "1", reason: "Replay", idempotencyKey: id() }, other);
        const request = (await get(m)).requests.find(r => r.state === "open")!;
        const call = { requestId: request.id, idempotencyKey: id() };
        expect((await run<{ state: string }>("milestones.withdraw", call, key)).state).toBe("withdrawn");
        await database().query("UPDATE api_keys SET board_ids=$2 WHERE id=$1", [key.rowId, JSON.stringify([board.id])]);
        expect((await refusal(run("milestones.withdraw", call, key))).code).toBe("NOT_FOUND");
    });

    const lock = async (m: { id: string }, locked = true, actor: Actor = owner, reason?: string) => run<Milestone>("milestones.lock", { milestoneId: m.id, locked, expectedVersion: (await get(m)).version, ...(reason ? { reason } : {}), idempotencyKey: id() }, actor);

    it("lets nothing join a locked milestone by any route, and lets it all in again once unlocked", async () => {
        const m = await milestone("Frozen launch"), elsewhere = await milestone("Open launch");
        const inside = await make("Frozen glacier renderer", { milestoneId: m.id });
        const waiting = await make("Quokka habitat mapping"), loose = await make("Tidal lantern procurement");
        await run("milestones.suggest", { items: [{ boardId: board.id, taskId: waiting.id, milestoneId: m.key, reason: "Fits" }], idempotencyKey: id() });
        expect((await refusal(lock(m, true, other))).code).toBe("FORBIDDEN");
        expect((await refusal(run("milestones.lock", { milestoneId: m.id, locked: true, expectedVersion: 999, idempotencyKey: id() }))).code).toBe("VERSION_CONFLICT");
        const locked = await lock(m, true, owner, "Scope is final");
        expect(locked).toMatchObject({ status: "planned", locked_by: `user:${owner.userId}`, locked_reason: "Scope is final" });
        // Directly, in bulk, by suggestion and by accepting one, for the owner and administrators as for anyone.
        for (const actor of [owner, admin, other]) {
            const refused = await refusal(run("milestones.place", { milestoneId: m.key, items: [{ taskId: loose.id }], idempotencyKey: id() }, actor));
            expect(refused.message).toContain("is locked"); expect(refused.message).toContain("Scope is final"); expect(refused.details).toMatchObject({ locked: true });
        }
        const held = await save(loose, { milestoneId: m.id, description: "Saved anyway" });
        expect(held.data).toMatchObject({ description: "Saved anyway" }); expect(held.data.milestoneId).toBeUndefined(); expect(held.hints?.join(" ")).toContain("is locked");
        const created = await make("Marmalade shipping forecast", { milestoneId: m.id });
        expect(created.data.milestoneId).toBeUndefined(); expect(created.hints?.join(" ")).toContain("is locked");
        type Results = { results: { ok: boolean; outcome?: string; error?: { message: string } }[] };
        const suggested = await run<Results>("milestones.suggest", { items: [{ boardId: board.id, taskId: loose.id, milestoneId: m.key, reason: "Fits" }], idempotencyKey: id() });
        expect(suggested.results[0]).toMatchObject({ ok: false, error: { message: expect.stringContaining("is locked") } });
        const accept = () => run<Results>("milestones.resolve", { items: [{ taskId: waiting.id, action: "accept" }], idempotencyKey: id() });
        expect((await accept()).results[0]).toMatchObject({ ok: false, error: { message: expect.stringContaining("is locked") } });
        // Outside work cannot come in as a subtask; breaking down work already there still can, and cannot then be detached into it.
        expect((await refusal(save(loose, { parentId: inside.id }))).message).toContain("is locked");
        const piece = await make("Glacier shading pass", { parentId: inside.id });
        expect((await read(piece)).milestone).toMatchObject({ key: m.key, locked: true, inherited: true });
        expect((await refusal(save(piece, { parentId: null }))).message).toContain("is locked");
        // A refused destination never leaves a detached subtask behind as work of its own, and an archived one stays archived.
        const another = await milestone("Frozen elsewhere"), working = await milestone("Active elsewhere"); await lock(another); await activate(working);
        for (const refusing of [another, working]) {
            const stayed = await save(piece, { parentId: null, milestoneId: refusing.id });
            expect(stayed.data.parentId).toBe(inside.id); expect(stayed.data.milestoneId).toBeUndefined(); expect(stayed.hints?.join(" ")).toContain("stays under its parent");
        }
        expect((await save(piece, {}, other, { archived: true })).archived).toBe(true);
        const still = await save(piece, {}, owner, { archived: false });
        expect(still.archived).toBe(true); expect(still.hints?.join(" ")).toContain("is locked");
        // Only the owner or an administrator takes work out or archives it, and archived work does not come back while locked.
        expect((await save(inside, { milestoneId: elsewhere.id }, other)).data.milestoneId).toBe(m.id);
        expect((await save(inside, {}, other, { archived: true })).archived).toBe(false);
        expect((await save(inside, {}, owner, { archived: true })).archived).toBe(true);
        expect((await save(inside, {}, owner, { archived: false })).archived).toBe(true);
        expect((await get(m)).history.map(h => h.operation)).toContain("milestone.locked");
        // A suggestion that was current when it was locked is still current once unlocked.
        await lock(m, false);
        expect((await accept()).results[0]).toMatchObject({ ok: true, outcome: "placed" });
        expect((await save(inside, {}, owner, { archived: false })).archived).toBe(false);
        expect((await save(loose, { milestoneId: m.id })).data.milestoneId).toBe(m.id);
    });

    it("keeps scope requests waiting while an active milestone is locked, to turn down or approve later", async () => {
        const m = await milestone("Frozen active launch");
        await activate(m);
        const first = await make("Walrus translation layer"), second = await make("Copper kettle telemetry"), third = await make("Origami drone charter");
        for (const task of [first, second]) await run("milestones.request", { boardId: board.id, taskId: task.id, milestoneId: m.key, check: "1", reason: "Needed", idempotencyKey: id() }, other);
        await lock(m);
        const direct = await refusal(run("milestones.place", { milestoneId: m.key, items: [{ taskId: third.id }], idempotencyKey: id() }));
        expect(direct.message).toContain("is locked"); expect(direct.details).toMatchObject({ locked: true });
        expect((await refusal(run("milestones.request", { boardId: board.id, taskId: third.id, milestoneId: m.key, check: "1", reason: "Needed", idempotencyKey: id() }))).message).toContain("is locked");
        const asked = await save(third, { milestoneId: m.id }, other, { scopeRequest: { check: "1", reason: "Needed" } });
        expect(asked.hints?.join(" ")).toContain("no scope request was filed");
        const open = (await get(m)).requests.filter(r => r.state === "open") as (Request & { task_id: string })[];
        expect(open).toHaveLength(2);
        const of = (task: Task) => open.find(r => r.task_id === task.id)!.id;
        expect((await refusal(vote(of(first), approver))).message).toContain("is locked");
        expect((await vote(of(second), approver, "decline", "Not now")).state).toBe("declined");
        await lock(m, false);
        await vote(of(first), owner); expect((await vote(of(first), approver)).state).toBe("approved");
        expect((await read(first)).data.milestoneId).toBe(m.id);
    });

    it("never lets a placement and a lock both win", async () => {
        const m = await milestone("Racing launch"), tasks = await Promise.all(["Saffron ledger", "Velvet anvil", "Pelican ballast", "Cobalt orchard"].map(title => make(title)));
        const version = (await get(m)).version;
        const [locked, ...placed] = await Promise.allSettled([run("milestones.lock", { milestoneId: m.id, locked: true, expectedVersion: version, idempotencyKey: id() }), ...tasks.map(t => run("milestones.place", { milestoneId: m.id, items: [{ taskId: t.id }], idempotencyKey: id() }))]);
        expect(locked.status).toBe("fulfilled");
        expect((await get(m)).tasks).toHaveLength(placed.filter(p => p.status === "fulfilled").length);
        const lockedAt = (await get(m)).locked_at!;
        const late = (await database().query("SELECT 1 FROM pact.events WHERE operation='milestone.task_added' AND data->>'milestoneId'=$1 AND seq>(SELECT max(seq) FROM pact.events WHERE operation='milestone.locked' AND data->>'milestoneId'=$1)", [m.id])).rowCount;
        expect(lockedAt).toBeTruthy(); expect(late).toBe(0);
    });

    it("closes a planned milestone, archives it and brings it back, without changing its record", async () => {
        const m = await milestone("Settled launch");
        const done = await make("Harbor bell restoration", { milestoneId: m.id }); await save(done, { statusId: "done" });
        const left = await make("Lichen survey backlog", { milestoneId: m.id });
        await lock(m);
        const archive = async (archived: boolean, actor: Actor = owner) => run<Milestone>("milestones.archive", { milestoneId: m.id, archived, expectedVersion: (await get(m)).version, idempotencyKey: id() }, actor);
        expect((await refusal(archive(true))).message).toContain("Close it first");
        for (const check of (await get(m)).checks) await run("milestones.check", { milestoneId: m.key, checkId: check.id, checked: true, textRevision: check.text_revision });
        expect((await refusal(run("milestones.reach", { milestoneId: m.key, expectedVersion: (await get(m)).version, idempotencyKey: id() }))).code).toBe("VALIDATION_ERROR");
        const reached = await run<Milestone>("milestones.reach", { milestoneId: m.key, expectedVersion: (await get(m)).version, exceptionsReason: "The survey moves on", idempotencyKey: id() });
        expect(reached).toMatchObject({ status: "reached", locked_at: null, reached_with_exceptions: { tasks: [{ key: left.task_key }] } });
        expect((await read(left)).milestone).toBeNull();
        expect((await refusal(lock(m))).code).toBe("VALIDATION_ERROR");
        expect((await refusal(archive(true, other))).code).toBe("FORBIDDEN");
        const before = await run<{ archivedCount: number }>("milestones.list", {});
        expect((await archive(true)).archived_at).toBeTruthy();
        const listed = await run<{ data: Milestone[]; archivedCount: number }>("milestones.list", {}), all = await run<{ data: Milestone[] }>("milestones.list", { includeArchived: true });
        expect(listed.data.some(x => x.id === m.id)).toBe(false); expect(listed.archivedCount).toBe(before.archivedCount + 1); expect(all.data.some(x => x.id === m.id)).toBe(true);
        // A picker's shorter answer names the same milestones, in the same order, without the numbers.
        const brief = await run<{ summary: boolean; data: Milestone[] }>("milestones.list", { includeArchived: true, summary: true });
        expect(brief.summary).toBe(true); expect(brief.data.map(x => [x.key, x.status, x.locked_at])).toEqual(all.data.map(x => [x.key, x.status, x.locked_at])); expect(brief.data[0]).not.toHaveProperty("progress");
        expect((await read(done)).milestone?.key).toBe(m.key);
        expect((await archive(false)).archived_at).toBeNull();
        expect((await get(m)).history.map(h => h.operation)).toEqual(expect.arrayContaining(["milestone.archived", "milestone.unarchived", "milestone.reached"]));
    });

    it("lets a key lock for its sponsor only, and replays a lock without repeating it", async () => {
        const m = await milestone("Sponsored lock launch");
        const ownerKey = await keyFor(owner), otherKey = await keyFor(other);
        expect((await refusal(lock(m, true, otherKey))).message).toContain("sponsor");
        const call = { milestoneId: m.id, locked: true, expectedVersion: m.version, idempotencyKey: id() };
        const locked = await run<Milestone>("milestones.lock", call, ownerKey);
        expect(await run<Milestone>("milestones.lock", call, ownerKey)).toMatchObject({ version: locked.version });
        const entries = (await database().query("SELECT data FROM pact.events WHERE operation='milestone.locked' AND data->>'milestoneId'=$1", [m.id])).rows;
        expect(entries).toHaveLength(1); expect(entries[0].data.delegated).toMatchObject({ sponsorId: owner.userId, agent: true });
        // The advice on unplaced agent work names milestones that can take it, so a locked one is left out.
        await database().query("UPDATE pact.milestones SET position=-1 WHERE id=$1", [m.id]);
        expect((await make("Agent files a walrus census", {}, ownerKey)).hints?.join(" ") ?? "").not.toContain(m.key);
        await lock(await get(m), false);
        expect((await make("Agent files a puffin ledger", {}, ownerKey)).hints?.join(" ")).toContain(m.key);
    });

    it("keeps a locked milestone's own tasks from being folded away by someone who does not run it", async () => {
        const m = await milestone("Folding guard"), kept = await make("Harbor ledger screen", { milestoneId: m.id }), target = await make("Walnut meter import", { milestoneId: m.id });
        await run("milestones.lock", { milestoneId: m.key, locked: true, expectedVersion: (await get(m)).version, idempotencyKey: id() });
        await expect(save(kept, { parentId: target.id }, other, { archived: true })).rejects.toMatchObject({ message: expect.stringContaining("is locked") });
        await expect(save(kept, { parentId: target.id }, other)).rejects.toMatchObject({ message: expect.stringContaining("is locked") });
        expect(await read(kept)).toMatchObject({ archived: false, data: expect.not.objectContaining({ parentId: target.id }) });
        expect((await save(kept, { parentId: target.id })).data.parentId).toBe(target.id);
    });

    it("tells the approvers when it is locked and unlocked", async () => {
        const m = await milestone("Announced freeze");
        const set = async (locked: boolean) => run("milestones.lock", { milestoneId: m.key, locked, reason: locked ? "Pilot scope is final" : "", expectedVersion: (await get(m)).version, idempotencyKey: id() });
        await set(true); await set(false); await processOutbox(1000);
        const told = (await database().query("SELECT data->>'operation' AS operation FROM pact.notifications WHERE user_id=$1 AND data->>'milestoneId'=$2 ORDER BY 1", [approver.userId, m.id])).rows.map(r => r.operation);
        expect(told).toEqual(expect.arrayContaining(["milestone.locked", "milestone.unlocked"]));
        const actorTold = (await database().query("SELECT 1 FROM pact.notifications WHERE user_id=$1 AND data->>'milestoneId'=$2 AND data->>'operation'='milestone.locked'", [owner.userId, m.id])).rowCount;
        expect(actorTold).toBe(0);
    });

    it("gives a key its own boards' progress, marked partial, and no date read from a board it cannot see", async () => {
        const boardIn = (name: string, timezone: string) => createBoard(admin, { key: `T${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name, timezone, idempotencyKey: id() });
        // More than a day apart, so the two boards are never on the same date.
        const east = await boardIn("Far east board", "Pacific/Kiritimati"), west = await boardIn("Far west board", "Etc/GMT+12");
        const eastToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati" }).format(new Date());
        const m = await milestone("Progress across two boards", { targetDate: eastToday });
        const add = (b: Board, title: string, patch: object) => run<Task>("tasks.create", { boardId: b.id, schemaVersion: b.schema_version, idempotencyKey: id(), patch: { title, milestoneId: m.id, ...patch } });
        await add(east, "Eastern finished piece", { statusId: "done" }); await add(west, "Western piece still open", {});
        const keyId = `ms_${id().replaceAll("-", "").slice(0, 16)}`;
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic eastern key',$1,'synthetic-unusable',$2,$3) RETURNING id", [keyId, Number(other.userId), JSON.stringify([east.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read')", [key.id]);
        const scoped: Actor = { ...other, keyId, scopes: ["tasks:read"], sectionScopes: [] };
        const partly = (await run<{ progress: Progress }>("milestones.get", { milestoneId: m.key }, scoped)).progress;
        expect(partly).toMatchObject({ total: 1, percent: 100, partial: true, daysToTarget: 0, schedule: "unknown", scheduleReasons: ["partial_view"] });
        expect((await run<{ data: (Milestone & { progress: Progress })[] }>("milestones.list", {}, scoped)).data.find(x => x.id === m.id)?.progress).toMatchObject({ partial: true, schedule: "unknown" });
        const whole = (await run<{ progress: Progress }>("milestones.get", { milestoneId: m.key })).progress;
        expect(whole).toMatchObject({ total: 2, percent: 50 }); expect(whole.partial).toBeUndefined(); expect(whole.daysToTarget).toBeGreaterThan(0);
    });

    it("reports progress the list and the milestone agree on", async () => {
        const m = await milestone("Measured launch", { targetDate: "2099-01-01" });
        const parent = await make("Juniper index rebuild", { milestoneId: m.id, dueDate: "2020-01-01" }), child = await make("Juniper index smoke test", { parentId: parent.id });
        await save(child, { statusId: "done" });
        const gone = await make("Abandoned zeppelin idea", { milestoneId: m.id }); await save(gone, { statusId: "canceled" });
        const working = await make("Basalt queue worker", { milestoneId: m.id }); await save(working, { statusId: "in-progress", dueDate: "2099-02-01" });
        type P = { progress: Progress & { trend?: unknown[] }; tasks: { id: string; state: string; overdue: boolean }[] };
        const one = await run<P>("milestones.get", { milestoneId: m.id }), listed = (await run<{ data: ({ id: string } & P)[] }>("milestones.list", {})).data.find(x => x.id === m.id)!;
        expect(one.progress).toMatchObject({ percent: 33, total: 3, remaining: 2, states: { done: 1, working: 1, not_started: 1, canceled: 1 }, due: { overdue: 1, undated: 0, next: "2020-01-01", last: "2099-02-01", afterTarget: 1 }, checks: { done: 0, total: 2 }, schedule: "at_risk" });
        const { trend, ...same } = one.progress;
        expect(trend).toHaveLength(13); expect(listed.progress).toEqual(same);
        expect(one.tasks.find(t => t.id === parent.id)).toMatchObject({ state: "not_started", overdue: true });
        expect(one.tasks.find(t => t.id === working.id)).toMatchObject({ state: "working", overdue: false });
    });
});
