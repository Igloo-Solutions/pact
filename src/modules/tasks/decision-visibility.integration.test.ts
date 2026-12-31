import { publicOrigin } from "../../lib/env";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { operations } from "../operations";
import { createBoard, type Board, type Task } from "./service";
import { fixtureCapture as capture, fixturePropose as propose } from "../context/test-fixtures";
import { processOutbox } from "../../jobs/outbox";
import { deliverWebhooks } from "../../jobs/webhooks";
import { readContext, vote } from "../context/service";

/** A key without documentation access works the board but cannot read knowledge. It must not learn which decision a
 *  task waits on, what was said about it, or be able to drop a decision link it never saw. */
describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("decision links and keys without documentation access", () => {
    let admin: Actor, editor: Actor, blind: Actor, blindAgent: Actor, agentId: string, reader: Actor, board: Board, source: { id: string };
    const run = (name: string, input: unknown, actor: Actor) => operations[name](actor, input);
    const refusal = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { return error as { code: string; message: string; details?: unknown }; } throw new Error("expected a refusal"); };
    const key = async (owner: Actor, sections: string[], scopes = ["tasks:read", "tasks:write"], agentId?: string) => {
        const keyId = `vis_${id().replaceAll("-", "").slice(0, 16)}`;
        const row = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,all_boards,agent_id) VALUES('Synthetic visibility key',$1,'synthetic-unusable',$2,true,$3) RETURNING id", [keyId, Number(owner.userId), agentId ?? null])).rows[0];
        for (const [index, value] of [...scopes, ...(sections.length ? ["wiki:read"] : [])].entries()) await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)", [index + 1, row.id, value]);
        for (const [index, value] of sections.entries()) await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)", [index + 1, row.id, value]);
        return { ...owner, keyId, ...(agentId ? { agentId } : {}), scopes: [...scopes, ...(sections.length ? ["wiki:read"] : [])], sectionScopes: sections } as Actor;
    };
    const decision = () => propose(admin, { title: `Visibility ruling ${id()}`, slug: `visibility-${id()}`, baseRevision: 0, kind: "ordinary", body: `Synthetic ruling ${id()}.`, sources: [{ sourceId: source.id, revision: 1 }], owner: admin.userId, approvers: [admin.userId], rationale: "Synthetic visibility regression", nextAction: "Review", reviewOn: null, idempotencyKey: id() }) as Promise<{ id: string; decision_key: string; revision: number; policy_revision: number; base_revision: number }>;
    const make = (title: string, decisions?: { decision: string; blocking: boolean }[]) =>
        run("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title }, decisions }, editor) as Promise<Task>;

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Isolated local *_test database required");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id(); process.env.PACT_JOBS_ENABLED = "true";
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"] as const) {
            const row = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(row.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, editor] = actors;
        blind = await key(editor, []);
        reader = await key(editor, ["documentation"]);
        agentId = id();
        await database().query("INSERT INTO pact.agents(id,handle,name,sponsor_user_id,created_by,webhook_url) VALUES($1,$2,'Synthetic blind agent',$3,$3,'https://example.invalid/hook')", [agentId, `blind-${agentId.slice(0, 8)}`, editor.userId]);
        blindAgent = await key(editor, [], ["tasks:read", "tasks:write"], agentId);
        board = await createBoard(admin, { key: `V${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Decision visibility", timezone: "UTC", idempotencyKey: id() });
        source = await capture(editor, { title: `Visibility evidence ${id()}`, body: "Synthetic source only", provenance: { originPath: `test/${id()}`, type: "test", conversionMethod: "fixture" }, idempotencyKey: id() });
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("keeps private decisions out of overview and checks the key's own task grant", async () => {
        const ruling = await decision();
        const task = await run("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(),
            patch: { title: "Assigned work", assigneeId: editor.userId }, decisions: [{ decision: ruling.decision_key, blocking: true }] }, editor) as Task;
        const input = { boardIds: [board.id] };
        const result = JSON.stringify(await run("tasks.overview", input, blind));
        expect(result).toContain(task.task_key);
        expect(result).not.toContain(ruling.decision_key);
        expect(result).not.toContain(ruling.id);
        await expect(run("tasks.overview", input, await key(editor, ["documentation"], []))).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("shows a key without documentation access that a task waits on a decision, never which one", async () => {
        const ruling = await decision();
        const task = await make("Waits on a hidden ruling", [{ decision: ruling.decision_key, blocking: true }]);
        const listed = await run("tasks.list", { boardId: board.id, query: { filters: [{ field: "key", op: "eq", value: task.task_key }] } }, blind) as { data: Task[] };
        const row = JSON.stringify(listed.data[0]);
        expect(listed.data[0].decisions).toEqual([{ unavailable: true, blocking: true, open: true }]);
        expect(row).not.toContain(ruling.decision_key);
        expect(row).not.toContain(ruling.id);
        const read = JSON.stringify(await run("tasks.get", { boardId: board.id, taskId: task.id }, blind));
        expect(read).not.toContain(ruling.decision_key);
        expect(read).not.toContain(ruling.id);
        expect(read).not.toContain("/decisions?");
        expect(row).not.toContain("/decisions?");
        const webUrl = publicOrigin() + "/t/" + task.task_key;
        expect(listed.data[0]).toMatchObject({ webUrl });
        expect(JSON.parse(read)).toMatchObject({ webUrl });
        // A reader with documentation access still sees the decision.
        const full = await run("tasks.get", { boardId: board.id, taskId: task.id }, reader) as Task;
        expect(full.decisions?.[0]).toMatchObject({ decisionKey: ruling.decision_key, blocking: true, webUrl: publicOrigin() + "/decisions?id=" + ruling.id });
    });

    it("refuses a named decision filter but answers whether work waits on any decision", async () => {
        const ruling = await decision();
        const task = await make("Filter target", [{ decision: ruling.decision_key, blocking: true }]);
        const named = await refusal(run("tasks.list", { boardId: board.id, query: { filters: [{ field: "decisions", op: "eq", value: ruling.decision_key }] } }, blind));
        expect(named.code).toBe("FORBIDDEN");
        const free = await run("tasks.list", { boardId: board.id, query: { filters: [{ field: "decisions", op: "empty" }, { field: "key", op: "eq", value: task.task_key }] } }, blind) as { data: Task[] };
        expect(free.data).toHaveLength(0);
    });

    it("hides objections and decision moves from task activity, events and notifications", async () => {
        const ruling = await decision();
        const task = await make("Waits on a ruling that draws an objection", [{ decision: ruling.decision_key, blocking: true }]);
        await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: task.version, idempotencyKey: id(), patch: { assigneeId: agentId } }, editor);
        await vote(admin, { proposalId: ruling.id, revision: ruling.revision, policyRevision: ruling.policy_revision, baseRevision: ruling.base_revision, decision: "object", reason: "Secret objection wording", idempotencyKey: id() });
        await processOutbox(1000);
        for (const [name, input] of [["tasks.get", { boardId: board.id, taskId: task.id }], ["tasks.events", { boardId: board.id, taskId: task.id }], ["tasks.history", { boardId: board.id, taskId: task.id, kind: "activity" }], ["notifications.list", {}]] as const) {
            const text = JSON.stringify(await run(name, input, name.startsWith("notifications") ? blindAgent : blind));
            expect(text, name).not.toContain("Secret objection wording");
            expect(text, name).not.toContain(ruling.decision_key);
        }
        expect(JSON.stringify(await run("tasks.events", { boardId: board.id, taskId: task.id }, reader))).toContain("Secret objection wording");
        const notices = await run("notifications.list", {}, blindAgent) as { data?: { data: { operation: string } }[] } | { data: { operation: string } }[];
        expect(JSON.stringify(notices)).toContain("decision.objected");
        // The webhook payload leaves PACT, so it is cut before it is written for an agent whose keys cannot read documents.
        const hooks = (await database().query("SELECT payload FROM pact.webhook_deliveries WHERE agent_id=$1", [agentId])).rows.map(row => JSON.stringify(row.payload));
        expect(hooks.some(hook => hook.includes("decision.objected"))).toBe(true);
        for (const hook of hooks) expect(hook).not.toContain(ruling.decision_key);
    });

    it("refuses decision writes from a key without documentation access, and keeps the links it cannot see", async () => {
        const ruling = await decision();
        const task = await make("Keeps its hidden link", [{ decision: ruling.decision_key, blocking: true }]);
        const base = { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: task.version };
        expect((await refusal(run("tasks.update", { ...base, idempotencyKey: id(), patch: {}, decisions: [] }, blind))).code).toBe("FORBIDDEN");
        expect((await refusal(run("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Sneaks a link in", externalLinks: [{ provider: "other", url: "https://example.invalid/d", externalId: `change:${ruling.id}` }] } }, blind))).code).toBe("FORBIDDEN");
        // An ordinary links edit from that key replaces only the links it can see.
        const edited = await run("tasks.update", { ...base, idempotencyKey: id(), patch: { externalLinks: [{ provider: "other", url: "https://example.invalid/spec" }] } }, blind) as Task;
        expect(edited.data.externalLinks).toEqual([{ provider: "other", url: "https://example.invalid/spec" }]);
        const after = await run("tasks.get", { boardId: board.id, taskId: task.id }, reader) as Task;
        expect(after.decisions?.map(d => d.proposalId)).toEqual([ruling.id]);
        expect(after.data.externalLinks?.map(link => link.externalId ?? link.url)).toEqual(["https://example.invalid/spec", `change:${ruling.id}`]);
    });

    it("cuts conflict details and replayed receipts down to what the key may read", async () => {
        const ruling = await decision();
        const task = await make("Conflict target", [{ decision: ruling.decision_key, blocking: true }]);
        const stale = await refusal(run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: task.version + 5, idempotencyKey: id(), patch: { title: "Too late" } }, blind));
        expect(stale.code).toBe("VERSION_CONFLICT");
        expect(JSON.stringify(stale.details)).not.toContain(ruling.id);
        // The documentation reader writes; the same receipt replayed for the blind key is not possible (receipts are per
        // actor), so check the blind key's own replay instead.
        const input = { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: task.version, idempotencyKey: id(), patch: { title: "Renamed by the blind key" } };
        const first = JSON.stringify(await run("tasks.update", input, blind));
        const replay = JSON.stringify(await run("tasks.update", input, blind));
        for (const text of [first, replay]) { expect(text).not.toContain(ruling.id); expect(text).not.toContain(ruling.decision_key); }
    });

    it("leaves the decision link out of a CSV export", async () => {
        const ruling = await decision();
        const task = await make("Quarterly CSV extract for finance", [{ decision: ruling.decision_key, blocking: true }]);
        const csv = await run("tasks.export", { boardId: board.id, format: "csv", query: { filters: [{ field: "key", op: "eq", value: task.task_key }] } }, blind) as { content: string };
        expect(csv.content).toContain(task.task_key);
        expect(csv.content).not.toContain(ruling.id);
    });

    it("does not let a person filter on the change feed name who objected", async () => {
        const ruling = await decision();
        const task = await make("Objected to by a named approver", [{ decision: ruling.decision_key, blocking: true }]);
        await vote(admin, { proposalId: ruling.id, revision: ruling.revision, policyRevision: ruling.policy_revision, baseRevision: ruling.base_revision, decision: "object", reason: "Another objection", idempotencyKey: id() });
        const filtered = await run("tasks.events", { boardId: board.id, taskId: task.id, people: [admin.userId] }, blind) as { data: { operation: string }[] };
        expect(filtered.data.map(e => e.operation)).not.toContain("decision.objected");
        const all = await run("tasks.events", { boardId: board.id, taskId: task.id }, blind) as { data: { operation: string; actor: string | null }[] };
        expect(all.data.find(e => e.operation === "decision.objected")?.actor).toBeNull();
    });

    it("refuses context reads and receipt-linked actions once the key's effective grant lacks documentation", async () => {
        // The stored key keeps the documentation section, but its sponsor no longer has it.
        const ruling = await decision();
        expect(await readContext(reader, { area: "review", id: ruling.id })).toBeTruthy();
        await database().query("INSERT INTO users_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'overview')", [Number(editor.userId)]);
        try { expect((await refusal(readContext(reader, { area: "review", id: ruling.id }))).code).toBe("FORBIDDEN"); }
        finally { await database().query("DELETE FROM users_section_scopes WHERE parent_id=$1", [Number(editor.userId)]); }
        const task = await make("Pending action target");
        expect((await refusal(run("context.queue_task", { applicationId: id(), boardId: board.id, taskId: task.id, expectedVersion: task.version, schemaVersion: board.schema_version, patch: { title: "x" }, idempotencyKey: id() }, blind))).code).toBe("FORBIDDEN");
    });

    it("cuts a webhook queued with decision details when the agent cannot read documents at send time", async () => {
        const ruling = await decision();
        await database().query("UPDATE pact.agents SET webhook_secret='synthetic-secret' WHERE id=$1", [agentId]);
        const eventId = id();
        await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,NULL,NULL,'user:1','decision.applied','{}')", [eventId]);
        await database().query("INSERT INTO pact.outbox(id,payload,state) VALUES($1,'{}','done')", [eventId]);
        await database().query("INSERT INTO pact.webhook_deliveries(id,agent_id,event_id,payload) VALUES($1,$2,$3,$4)", [id(), agentId, eventId, JSON.stringify({ operation: "decision.applied", decisionKey: ruling.decision_key })]);
        const taskEvent = id();
        await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,NULL,NULL,'user:1','decision.objected','{}')", [taskEvent]);
        await database().query("INSERT INTO pact.outbox(id,payload,state) VALUES($1,'{}','done')", [taskEvent]);
        await database().query("INSERT INTO pact.webhook_deliveries(id,agent_id,event_id,payload) VALUES($1,$2,$3,$4)", [id(), agentId, taskEvent, JSON.stringify({ operation: "decision.objected", taskKey: "X-1", title: "Task", decisionKey: ruling.decision_key, proposalId: ruling.id })]);
        const sent: string[] = [];
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED = "true";
        try { await deliverWebhooks(50, async (_url, init) => { sent.push(String(init.body)); return new Response("ok"); }); }
        finally { delete process.env.PACT_EXTERNAL_EFFECTS_ENABLED; }
        const mine = sent.filter(body => body.includes("X-1") || body.includes("decision.applied"));
        expect(mine).toHaveLength(1);
        expect(mine[0]).not.toContain(ruling.decision_key);
        expect((await database().query("SELECT state FROM pact.webhook_deliveries WHERE event_id=$1", [eventId])).rows[0].state).toBe("skipped");
    });

    it("checks an agent's documentation access again before each webhook it sends", async () => {
        const reading = id();
        await database().query("INSERT INTO pact.agents(id,handle,name,sponsor_user_id,created_by,webhook_url,webhook_secret) VALUES($1,$2,'Synthetic reading agent',$3,$3,'https://example.invalid/reader','synthetic-secret')", [reading, `reader-${reading.slice(0, 8)}`, editor.userId]);
        const readerKey = await key(editor, ["documentation"], ["tasks:read"], reading);
        const queued: string[] = [];
        for (const operation of ["decision.applied", "record.published"]) {
            const eventId = id(); queued.push(eventId);
            await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,NULL,NULL,'user:1',$2,'{}')", [eventId, operation]);
            await database().query("INSERT INTO pact.outbox(id,payload,state) VALUES($1,'{}','done')", [eventId]);
            await database().query("INSERT INTO pact.webhook_deliveries(id,agent_id,event_id,payload,available_at) VALUES($1,$2,$3,$4,now()-interval '1 second')", [id(), reading, eventId, JSON.stringify({ operation, decisionKey: "PACT-DECI-SECRET" })]);
        }
        const sent: string[] = [];
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED = "true";
        try {
            await deliverWebhooks(50, async (url, init) => {
                if (url.includes("/reader")) { sent.push(String(init.body)); await database().query("UPDATE api_keys SET revoked_at=now() WHERE key_id=$1", [readerKey.keyId]); }
                return new Response("ok");
            });
        } finally { delete process.env.PACT_EXTERNAL_EFFECTS_ENABLED; }
        // The first went while the agent could read documents; the access was revoked during that send, so the second is not sent.
        expect(sent).toHaveLength(1);
        const states = (await database().query("SELECT state FROM pact.webhook_deliveries WHERE event_id=ANY($1::uuid[]) ORDER BY state", [queued])).rows.map(r => r.state);
        expect(states).toEqual(["delivered", "skipped"]);
    });

    it("refuses naming deciders through a key whose sponsor lost documentation access", async () => {
        const decider = await key(admin, ["documentation"], ["wiki:write", "wiki:decide"]);
        const ruling = await decision();
        const triage = { proposalId: ruling.id, expectedRevision: ruling.revision, kind: "ordinary", approvers: [admin.userId], owner: admin.userId, nextAction: "Agree", reviewOn: null, reason: "Synthetic", idempotencyKey: id() };
        await database().query("INSERT INTO users_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'overview')", [Number(admin.userId)]);
        try { expect((await refusal(run("context.triage", triage, decider))).code).toBe("FORBIDDEN"); }
        finally { await database().query("DELETE FROM users_section_scopes WHERE parent_id=$1", [Number(admin.userId)]); }
    });

    it("shows a saved view's named decision filter as unavailable and will not let that key save over it", async () => {
        const ruling = await decision();
        const view = await run("views.save", { boardId: board.id, name: "Payments review queue", definition: { query: { filters: [{ field: "decisions", op: "eq", value: ruling.decision_key }] }, columns: [] }, idempotencyKey: id() }, editor) as { id: string; version: number };
        const listed = JSON.stringify(await run("views.list", { boardId: board.id }, blind));
        expect(listed).toContain('"value":"unavailable"');
        expect(listed).not.toContain(`"value":"${ruling.decision_key}"`);
        const overwrite = await refusal(run("views.save", { boardId: board.id, viewId: view.id, expectedVersion: view.version, name: "Renamed", definition: { query: { filters: [] }, columns: [] }, idempotencyKey: id() }, blind));
        expect(overwrite.code).toBe("FORBIDDEN");
    });

    it("honours a grant removed after the request was authenticated, for reads and for writes", async () => {
        const ruling = await decision();
        const task = await make("Grant removed mid-request", [{ decision: ruling.decision_key, blocking: true }]);
        // The principal was built while the sponsor still had documentation access; it is removed before the call runs.
        await database().query("INSERT INTO users_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'overview')", [Number(editor.userId)]);
        try {
            const text = JSON.stringify(await run("tasks.get", { boardId: board.id, taskId: task.id }, reader));
            expect(text).not.toContain(ruling.decision_key);
            const current = await run("tasks.get", { boardId: board.id, taskId: task.id }, editor) as Task;
            await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: current.version, idempotencyKey: id(), patch: { externalLinks: [{ provider: "other", url: "https://example.invalid/only" }] } }, reader);
        } finally { await database().query("DELETE FROM users_section_scopes WHERE parent_id=$1", [Number(editor.userId)]); }
        const after = await run("tasks.get", { boardId: board.id, taskId: task.id }, editor) as Task;
        expect(after.decisions?.map(d => d.proposalId)).toEqual([ruling.id]);
    });

    it("narrows a principal whose sponsor lost access before filtering or exporting", async () => {
        const ruling = await decision();
        await make("Filter after revocation", [{ decision: ruling.decision_key, blocking: true }]);
        await database().query("INSERT INTO users_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'overview')", [Number(editor.userId)]);
        try {
            expect((await refusal(run("tasks.list", { boardId: board.id, query: { filters: [{ field: "decisions", op: "eq", value: ruling.decision_key }] } }, reader))).code).toBe("FORBIDDEN");
            const csv = await run("tasks.export", { boardId: board.id, format: "csv" }, reader) as { content: string };
            expect(csv.content).not.toContain(ruling.id);
        } finally { await database().query("DELETE FROM users_section_scopes WHERE parent_id=$1", [Number(editor.userId)]); }
    });

    it("tells tracking tasks apart by the decision they track", async () => {
        const first = await decision(), second = await decision();
        const track = (ruling: { decision_key: string }) => run("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Get the linked decision agreed" }, decisions: [{ decision: ruling.decision_key, blocking: true }] }, editor);
        await track(first);
        expect(await track(second)).toBeTruthy();
        expect((await refusal(track(first))).code).toBe("POSSIBLE_DUPLICATE");
    });

    it("judges an export's size on what the reader receives, not on hidden decision text", async () => {
        const ruling = await decision();
        const task = await make("Size-checked export target", [{ decision: ruling.decision_key, blocking: true }]);
        await vote(admin, { proposalId: ruling.id, revision: ruling.revision, policyRevision: ruling.policy_revision, baseRevision: ruling.base_revision, decision: "object", reason: "x".repeat(1900), idempotencyKey: id() });
        const input = { boardId: board.id, format: "json", history: true, query: { filters: [{ field: "key", op: "eq", value: task.task_key }] } };
        const visible = Buffer.byteLength(JSON.stringify(await run("tasks.export", input, blind)));
        process.env.PACT_EXPORT_BYTES_LIMIT = String(visible + 200);
        try { expect(await run("tasks.export", input, blind)).toBeTruthy(); }
        finally { delete process.env.PACT_EXPORT_BYTES_LIMIT; }
    });

    it("lets a write-only documentation key capture a source without wiki:read", async () => {
        const keyId = `vis_${id().replaceAll("-", "").slice(0, 16)}`;
        const row = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,all_boards) VALUES('Synthetic ingest key',$1,'synthetic-unusable',$2,true) RETURNING id", [keyId, Number(editor.userId)])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:write')", [row.id]);
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')", [row.id]);
        const ingest = { ...editor, keyId, scopes: ["wiki:write"], sectionScopes: ["documentation"] } as Actor;
        const captured = await capture(ingest, { title: `Ingested evidence ${id()}`, body: "Synthetic source only", provenance: { originPath: `test/${id()}`, type: "test", conversionMethod: "fixture" }, idempotencyKey: id() });
        expect(captured.id).toBeTruthy();
        expect((await refusal(readContext(ingest, { area: "sources", id: captured.id }))).code).toBe("FORBIDDEN");
    });

    it("rewrites tasks made by the old decision forms to the generic wording on upgrade", async () => {
        // Tasks exactly as the old form created them, then edited the ways people do.
        const address = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
        const generated = (n: number) => `A change to the wiki is waiting for a decision. Open it: https://x/decisions?id=${address(n)} Why: private rationale ${n}`;
        // Written as the previous release left them: this release stores form-shaped text in the generic wording, so the
        // old rows and their history are written directly. Each is linked to a decision first, through the normal path.
        const asCreated = async (title: string, description: string) => {
            const task = await make(`Old form placeholder ${id()}`);
            await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: task.id, expectedVersion: task.version, idempotencyKey: id(), patch: {}, decisions: [{ decision: (await decision()).decision_key, blocking: true }] }, editor);
            await database().query("UPDATE pact.events SET data=jsonb_set(jsonb_set(data,'{after,title}',to_jsonb($2::text)),'{after,description}',to_jsonb($3::text)) WHERE task_id=$1 AND operation='tasks.create'", [task.id, title, description]);
            await database().query("UPDATE pact.tasks SET data=data||jsonb_build_object('title',$2::text,'description',$3::text) WHERE id=$1", [task.id, title, description]);
            return task;
        };
        const old = (n: number) => asCreated(`Decide: ${["", "Refund policy wording", "Shipping zones table", "Seller fees schedule", "Privacy notice update", "Cookie banner text", "Dispute window length", "Returns label wording", "Store credit rules", "Gift card expiry"][n]}`, generated(n));
        // A person's edit under the previous release, with its history event.
        const edit = async (task: Task, patch: Record<string, unknown>) => {
            const before = (await database().query("SELECT data,version FROM pact.tasks WHERE id=$1", [task.id])).rows[0];
            const after = { ...before.data, ...patch };
            await database().query("UPDATE pact.tasks SET data=$2,version=version+1,updated_at=now() WHERE id=$1", [task.id, JSON.stringify(after)]);
            const eventId = id();
            await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,$2,$3,$4,'tasks.update',$5)", [eventId, board.id, task.id, `user:${editor.userId}`, JSON.stringify({ before: before.data, after, version: before.version + 1 })]);
            await database().query("INSERT INTO pact.outbox(id,payload,state) VALUES($1,'{}','done')", [eventId]);
        };
        const untouched = await old(1), renamed = await old(2), rewritten = await old(3), noted = await old(4), prefaced = await old(5), reworded = await old(6), linked = await old(7);
        // A note added after the generated text that links the decision again.
        const relinked = await old(9);
        await edit(relinked, { description: `${generated(9)}

My note: compare with https://x/decisions?id=${address(9)} later` });
        await edit(prefaced, { description: `Context first: legal asked for this.

${generated(5)}` });
        // Trimmed inside the block: the opening sentence goes, the address and rationale stay.
        await edit(reworded, { description: generated(6).replace("A change to the wiki is waiting for a decision. Open it: ", "") });
        // Trimmed, with the address turned into a Markdown link.
        await edit(linked, { description: generated(7).replace(`A change to the wiki is waiting for a decision. Open it: https://x/decisions?id=${address(7)}`, `[the decision](https://x/decisions?id=${address(7)})`) });
        await edit(renamed, { title: "Agree the refund wording" });
        await edit(rewritten, { description: "Owner will chase legal on Monday." });
        await edit(noted, { description: `${generated(4)}\n\nHandoff: Sam owns this now.` });
        // A suffix added to the generated title, and a preparation task trimmed to instructions that still name the proposal.
        const suffixed = await old(8);
        await edit(suffixed, { title: "Decide: Store credit rules [urgent]" });
        const proposalId = id();
        const prep = await asCreated("Prepare decision review: Store credit rules", `Prepare a review brief for DECI-9: Store credit rules.
Decision: https://x/decisions?id=${proposalId}
1. Read context.review_brief with {"proposalId":"${proposalId}"}. Private prep rationale.`);
        await edit(prep, { description: `1. Read context.review_brief with {"proposalId":"${proposalId}"}. Private prep rationale.` });
        const migration = (await import("node:fs")).readFileSync("src/modules/migrations/0043-decision-visibility.sql", "utf8");
        // The upgrade happens now, after the rows above were written.
        await database().query("DELETE FROM pact.decision_form_upgrade");
        await database().query(migration.slice(migration.indexOf("CREATE TABLE IF NOT EXISTS pact.decision_form_upgrade")));
        // Each rewrite is in the task's history, written by the upgrade; a second run changes nothing and records nothing.
        const upgrades = async () => (await database().query("SELECT task_id::text,count(*)::int AS n FROM pact.events WHERE actor='service:upgrade' GROUP BY task_id")).rows as { task_id: string; n: number }[];
        const versions = async () => (await database().query("SELECT id::text,version FROM pact.tasks WHERE board_id=$1 ORDER BY id", [board.id])).rows;
        const firstRun = await upgrades(), firstVersions = await versions();
        expect(firstRun.find(r => r.task_id === untouched.id)?.n).toBe(1);
        expect(firstRun.some(r => r.task_id === rewritten.id)).toBe(true);
        expect(firstRun.find(r => r.task_id === relinked.id)?.n).toBe(1);
        expect((await database().query("SELECT data FROM pact.tasks WHERE id=$1", [relinked.id])).rows[0].data.description).toContain("was replaced");
        await database().query(migration.slice(migration.indexOf("CREATE TABLE IF NOT EXISTS pact.decision_form_upgrade")));
        expect(await upgrades()).toEqual(firstRun);
        expect((await database().query("SELECT count(*)::int AS n FROM pact.events e WHERE e.actor='service:upgrade' AND NOT EXISTS (SELECT 1 FROM pact.outbox o WHERE o.id=e.id AND o.state='done')")).rows[0].n).toBe(0);
        expect(await versions()).toEqual(firstVersions);
        expect(JSON.stringify(await run("tasks.history", { boardId: board.id, taskId: untouched.id, kind: "activity" }, reader))).toContain("Refund policy wording");
        expect(JSON.stringify(await run("tasks.history", { boardId: board.id, taskId: untouched.id, kind: "activity" }, blind))).not.toContain("Refund policy wording");
        const read = async (task: Task) => (await run("tasks.get", { boardId: board.id, taskId: task.id }, editor) as Task).data;
        expect(await read(untouched)).toMatchObject({ title: "Get the linked decision agreed", description: expect.stringContaining("linked to this task") });
        expect(await read(renamed)).toMatchObject({ title: "Agree the refund wording", description: expect.stringContaining("linked to this task") });
        expect(await read(rewritten)).toMatchObject({ title: "Get the linked decision agreed", description: "Owner will chase legal on Monday." });
        const kept = await read(noted);
        expect(kept.description).toContain("Handoff: Sam owns this now.");
        expect(kept.description).not.toContain("private rationale");
        // The rewritten task's history still stores its old title beside the new description; a restricted reader sees it generically.
        const history = JSON.stringify(await run("tasks.history", { boardId: board.id, taskId: rewritten.id, kind: "activity" }, blind));
        expect(history).not.toContain("Seller fees schedule");
        expect(history).toContain("Owner will chase legal on Monday.");
        // A page loaded before the upgrade still submits the old text; it is stored in the current wording.
        const ruling = await decision();
        const late = await run("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), decisions: [{ decision: ruling.decision_key, blocking: true }], patch: { title: "Decide: Warranty terms", description: generated(9) } }, editor) as Task;
        expect(late.data.title).toBe("Get the linked decision agreed");
        expect((await run("tasks.list", { boardId: board.id, query: { search: "Warranty terms" } }, blind) as { data: Task[] }).data).toHaveLength(0);
        const preface = await read(prefaced);
        expect(preface.description).toContain("Context first: legal asked for this.");
        expect(preface.description).not.toContain("private rationale");
        expect((await read(reworded)).description).not.toContain("private rationale");
        const rewordedHistory = JSON.stringify(await run("tasks.history", { boardId: board.id, taskId: reworded.id, kind: "activity" }, blind));
        expect(rewordedHistory).not.toContain("private rationale");
        expect(JSON.stringify(await run("tasks.history", { boardId: board.id, taskId: linked.id, kind: "activity" }, blind))).not.toContain("private rationale");
        expect((await read(suffixed)).title).toBe("Get the linked decision agreed [urgent]");
        expect(JSON.stringify(await run("tasks.history", { boardId: board.id, taskId: suffixed.id, kind: "activity" }, blind))).not.toContain("Store credit rules");
        expect((await read(prep)).description).not.toContain("Private prep rationale");
        // A webhook queued before the upgrade, carrying an edited old title, is projected before it is sent.
        await database().query("UPDATE pact.agents SET webhook_secret='synthetic-secret' WHERE id=$1", [agentId]);
        const queuedEvent = id();
        await database().query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,NULL,NULL,'user:1','tasks.update','{}')", [queuedEvent]);
        await database().query("INSERT INTO pact.outbox(id,payload,state) VALUES($1,'{}','done')", [queuedEvent]);
        await database().query("INSERT INTO pact.webhook_deliveries(id,agent_id,event_id,payload,available_at,created_at) VALUES($1,$2,$3,$4,now()-interval '1 second',now()-interval '1 day')", [id(), agentId, queuedEvent, JSON.stringify({ operation: "tasks.update", taskKey: suffixed.task_key, title: "[urgent] Decide: Store credit rules" })]);
        const sent: string[] = [];
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED = "true";
        try { await deliverWebhooks(50, async (_url, init) => { sent.push(String(init.body)); return new Response("ok"); }); }
        finally { delete process.env.PACT_EXTERNAL_EFFECTS_ENABLED; }
        const queuedBody = sent.find(body => body.includes(suffixed.task_key));
        expect(queuedBody).toBeTruthy();
        expect(queuedBody).not.toContain("Decide: Store credit rules");
        expect(JSON.stringify(await run("tasks.history", { boardId: board.id, taskId: prep.id, kind: "activity" }, blind))).not.toContain("Private prep rationale");
        // A saved view echoes what its caller wrote, even text shaped like a pre-upgrade history row, without matching it.
        const crafted = { created_at: "2000-01-01T00:00:00Z", operation: "tasks.update", taskKey: suffixed.task_key, title: "Decide: Store credit rules" };
        const savedView = await run("views.save", { boardId: board.id, name: `Guess ${id()}`, definition: { query: { filters: [{ field: "title", op: "eq", value: crafted }] }, columns: [] }, idempotencyKey: id() }, blind);
        expect(JSON.stringify(savedView)).toContain("Decide: Store credit rules");
        // After the upgrade a task's text is what everyone sees, and nothing written now is matched against the record:
        // a restricted key that writes a recorded title gets back what it wrote, in the result, the task and its history.
        const guessed = await run("tasks.get", { boardId: board.id, taskId: suffixed.id }, blind) as Task;
        const written = await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: suffixed.id, expectedVersion: guessed.version, idempotencyKey: id(), patch: { title: "Decide: Store credit rules", description: "Ordinary notes." } }, blind) as Task;
        expect(written.data.title).toBe("Decide: Store credit rules");
        expect((await run("tasks.get", { boardId: board.id, taskId: suffixed.id }, blind) as Task).data.title).toBe("Decide: Store credit rules");
        const recent = await run("tasks.history", { boardId: board.id, taskId: suffixed.id, kind: "activity" }, blind);
        expect(JSON.stringify(recent)).toContain("Decide: Store credit rules");
        // Search, duplicate checks and pull requests match the same stored text for every reader.
        const repository = id();
        await database().query("INSERT INTO pact.repositories(id,repository_id,installation_id,full_name,owner_id) VALUES($1,$2,'1','synthetic/visibility',$3)", [repository, id(), editor.userId]);
        await database().query(`INSERT INTO pact.pull_requests(repository_id,number,data,provider_updated_at) VALUES($1,1,'{"number":1,"state":"open"}',now())`, [repository]);
        await database().query("INSERT INTO pact.development_links(task_id,repository_id,number,relationship,linked_by) VALUES($1,$2,1,'implements','user:1')", [suffixed.id, repository]);
        expect(JSON.stringify(await run("pull_requests.list", { boardId: board.id, repositoryId: repository }, blind))).toContain("Decide: Store credit rules");
        // The browser suite runs on this database afterwards and expects no repository left connected.
        await database().query("UPDATE pact.repositories SET enabled=false WHERE id=$1", [repository]);
        await make("Copy of Decide: Shipping zones table");
        for (const actor of [blind, reader]) expect((await refusal(run("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Copy of Decide: Shipping zones tables" } }, actor))).code).toBe("POSSIBLE_DUPLICATE");
        const keys = async (actor: Actor, query: unknown) => (await run("tasks.list", { boardId: board.id, query }, actor) as { data: Task[] }).data.map(t => t.task_key).sort();
        for (const query of [{ search: "Shipping zones" }, { search: "Store credit" }, { filters: [{ field: "title", op: "contains", value: "Decide" }] }]) expect(await keys(blind, query)).toEqual(await keys(reader, query));
        const feed = async (actor: Actor) => (await run("tasks.events", { boardId: board.id, search: "Shipping zones" }, actor) as { data: { id: string }[] }).data.map(e => e.id).sort();
        expect(await feed(blind)).toEqual(await feed(reader));
        // The pair an old form wrote, saved now by anyone, is stored in the generic wording.
        const shaped = await run("tasks.get", { boardId: board.id, taskId: suffixed.id }, editor) as Task;
        await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: suffixed.id, expectedVersion: shaped.version, idempotencyKey: id(), patch: { title: "Decide: Unrecorded vendor terms", description: "A change to the wiki is waiting for a decision. Open it: https://x/decisions?id=99 Why: vendor secret" } }, editor);
        expect((await database().query("SELECT data FROM pact.tasks WHERE id=$1", [suffixed.id])).rows[0].data).toMatchObject({ title: "Get the linked decision agreed", description: expect.stringContaining("linked to this task") });
        for (const actor of [blind, reader]) expect(await keys(actor, { search: "vendor secret" })).toEqual([]);
        // An ordinary note that mentions one of those decisions is a person's text, exported as written.
        const note = await make("Ordinary task pointing at a decision");
        await run("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: note.id, expectedVersion: note.version, idempotencyKey: id(), patch: { description: `See https://x/decisions?id=${address(1)} for context.` } }, editor);
        const csv = await run("tasks.export", { boardId: board.id, format: "csv" }, blind) as { content: string };
        expect(csv.content.startsWith(`"id","key"`)).toBe(true);
        expect(csv.content).toContain(address(1));
        expect(csv.content).not.toContain("private rationale");
        for (const n of [1, 2, 4, 5, 6]) {
            const search = await run("tasks.list", { boardId: board.id, query: { search: `private rationale ${n}` } }, blind) as { data: Task[] };
            expect(search.data).toHaveLength(0);
        }
    });
});
