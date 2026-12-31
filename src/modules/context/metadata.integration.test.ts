import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "@/mcp/tools";
import type { WikiBackend } from "@/mcp/backend";
import { changesFromText } from "@/lib/document-changes";
import { comparisonReference } from "@/lib/document-comparisons";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { createKey } from "../credentials/store";
import { createBoard, createTask, getTask } from "../tasks/service";
import { search as searchContext } from "./discovery";
import { archive, capture, comparison, organize, preflight, propose, readContext, rename, renameInput, renamePreflight, setState, vote } from "./service";
import { triage } from "./triage";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("document display metadata", () => {
    let admin: Actor, editor: Actor, reader: Actor;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Use an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString();
        const actors: Actor[] = [];
        for (const role of ["admin", "editor", "reader"] as const) {
            const user = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`titles-${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(user.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, editor, reader] = actors;
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });
    const subject = () => `subject${id().replaceAll("-", "")}`;
    const provenance = { originPath: "synthetic/title.md", type: "test", conversionMethod: "Synthetic text" };
    async function master(name = subject(), version = " v1.3") {
        const recordId = id(), title = name + version;
        const body = `# ${title}\n\nCollect necessary information.\nKeep data for 30 days.\nPeople can request deletion.\n`;
        const source = await capture(admin, { title, body, provenance, duplicate: "new-source", idempotencyKey: id() });
        await database().query("INSERT INTO pact.records(id,slug,title,revision,category) VALUES($1,$2,$3,1,'Policies')", [recordId, `title-${recordId}`, title]);
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,1,$2,$3,'promoted')", [recordId, body, JSON.stringify([{ sourceId: source.id, revision: 1 }])]);
        return { recordId, name, title, body, sourceId: source.id, slug: `title-${recordId}` };
    }
    async function renameArgs(f: Awaited<ReturnType<typeof master>>, title = f.name, expectedMetadataVersion = 1) {
        const input = { recordId: f.recordId, title, expectedMetadataVersion };
        const check = await renamePreflight(admin, input);
        return { ...input, comparedRecords: check.relatedMasters.map(comparisonReference), idempotencyKey: id() };
    }
    async function proposal(f: Awaited<ReturnType<typeof master>>, baseRevision = 1, approvers = [admin.userId!]) {
        const body = (await database().query("SELECT body FROM pact.record_revisions WHERE record_id=$1 AND revision=$2", [f.recordId, baseRevision])).rows[0].body as string;
        return propose(admin, { documentMode: "amend", recordId: f.recordId, slug: f.slug, title: f.title, baseRevision,
            changes: changesFromText(body, body.replace(/(?:30|60) days/, baseRevision === 1 ? "60 days" : "90 days").replace("deletion.", "deletion and export.")),
            sources: [{ sourceId: f.sourceId, revision: 1 }], kind: approvers.length > 1 ? "conflict" : "ordinary", approvers,
            owner: admin.userId!, nextAction: "Review synthetic wording", reviewOn: null, rationale: "Synthetic source requires a longer retention window and export rights.", idempotencyKey: id() });
    }
    async function approve(actor: Actor, p: { id: string; revision: number; policy_revision: number; base_revision: number }) {
        return vote(actor, { proposalId: p.id, revision: p.revision, policyRevision: p.policy_revision, baseRevision: p.base_revision, decision: "approve", reason: "Synthetic approval", idempotencyKey: id() });
    }
    async function evidence(recordId: string) {
        const queries = [
            "SELECT * FROM pact.record_revisions WHERE record_id=$1 ORDER BY revision",
            "SELECT * FROM pact.proposals WHERE record_id=$1 ORDER BY id",
            "SELECT v.* FROM pact.votes v JOIN pact.proposals p ON p.id=v.proposal_id WHERE p.record_id=$1 ORDER BY v.id",
            "SELECT * FROM pact.applications WHERE record_id=$1 ORDER BY id",
            "SELECT s.* FROM pact.sources s WHERE s.id::text IN (SELECT value->>'sourceId' FROM pact.record_revisions v CROSS JOIN LATERAL jsonb_array_elements(v.sources) WHERE record_id=$1) ORDER BY s.id",
            "SELECT d.* FROM pact.task_decisions d JOIN pact.proposals p ON p.id=d.proposal_id WHERE p.record_id=$1 ORDER BY d.task_id,d.proposal_id",
        ];
        return Promise.all(queries.map(async sql => (await database().query(sql, [recordId])).rows));
    }

    it("preserves wording, approval receipts, votes and task links while every current display reads the new title", async () => {
        const f = await master(`Terms of Service ${subject()}`, " v3.1, with patches v3.1.1 and v3.1.2");
        const applied = await proposal(f); await approve(admin, applied);
        const pending = await proposal(f, 2, [admin.userId!, editor.userId!]);
        await approve(admin, pending);
        const board = await createBoard(admin, { key: `T${id().replaceAll("-", "").slice(0, 6).toUpperCase()}`, name: "Synthetic title board", timezone: "UTC", idempotencyKey: id() });
        const task = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, decisions: [{ decision: applied.decision_key, blocking: false }, { decision: pending.decision_key, blocking: true }], patch: { title: "Follow the approved document", statusId: "todo", type: "to-do", priorityId: "normal", contextLinks: [{ kind: "approved", recordId: f.recordId, revision: 2 }] }, idempotencyKey: id() });
        const before = await evidence(f.recordId);
        const beforeTask = await getTask(admin, { boardId: board.id, taskId: task.id });
        const [old] = await readContext(admin, { area: "records", id: f.recordId });
        expect(old.metadata_version).toBe(1); // Content application does not move the metadata token.
        const result = await rename(editor, await renameArgs(f));
        expect(result).toMatchObject({ id: f.recordId, slug: f.slug, title: f.name, revision: 2, metadata_version: 2, category: "Policies", changed: ["title"] });
        expect(await evidence(f.recordId)).toEqual(before);
        const [current] = await readContext(admin, { area: "records", slug: f.slug });
        expect(current).toMatchObject({ title: f.name, body: old.body, classification: "approved", receipt_id: old.receipt_id, sources: old.sources });
        expect(current.body).toContain(f.title); // The old title inside the body is intentionally retained.
        expect(current.metadata_history).toEqual([expect.objectContaining({ actor: `user:${editor.userId}`, created_at: expect.any(Date), data: expect.objectContaining({ before: { title: f.title, metadataVersion: 1 }, after: { title: f.name, metadataVersion: 2 }, userId: editor.userId }) })]);
        const [historical] = await readContext(admin, { area: "records", id: f.recordId, revision: 1 });
        expect(historical).toMatchObject({ title: f.name, body: f.body });
        for (const p of [applied, pending]) expect((await readContext(admin, { area: "review", id: p.id }))[0].title).toBe(f.name);
        expect((await readContext(admin, { area: "changes", id: current.receipt_id }))[0].title).toBe(f.name);
        expect((await readContext(admin, { area: "records", search: f.name, summary: true })).find(r => r.id === f.recordId)?.title).toBe(f.name);
        expect(JSON.stringify(await searchContext(admin, { query: f.name, filter: "knowledge" }))).toContain(f.name);
        const afterTask = await getTask(admin, { boardId: board.id, taskId: task.id });
        expect(afterTask.data).toEqual(beforeTask.data);
        expect(afterTask.version).toBe(beforeTask.version);
        expect(afterTask.pins[0]).toMatchObject({ title: f.name, revision: 2, newerRevision: null });
        expect(afterTask.decisions.map((d: { title: string }) => d.title)).toEqual([f.name, f.name]);
    });

    it("denies readers and keys missing write/documentation grants, and rechecks authorization on replay", async () => {
        const f = await master(), args = await renameArgs(f);
        await expect(rename(reader, args)).rejects.toMatchObject({ code: "FORBIDDEN" });
        const key = await createKey({ name: "Synthetic title key", keyId: id(), secretHash: "synthetic-not-a-live-token", createdBy: Number(editor.userId), scopes: ["wiki:read"], sectionScopes: ["documentation"], agentId: null, boardIds: [], allBoards: false, expiresAt: null });
        const actor: Actor = { ...editor, keyId: key.keyId, scopes: ["wiki:read", "wiki:write"] };
        await expect(rename(actor, args)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query('INSERT INTO api_keys_scopes("order",parent_id,value) VALUES(2,$1,\'wiki:write\')', [key.id]);
        await database().query("DELETE FROM api_keys_section_scopes WHERE parent_id=$1", [key.id]);
        await expect(rename(actor, args)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query('INSERT INTO api_keys_section_scopes("order",parent_id,value) VALUES(1,$1,\'documentation\')', [key.id]);
        const server = createMcpServer({} as WikiBackend, actor), client = new Client({ name: "title-test", version: "0" });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        try {
            const response = await client.callTool({ name: "context.rename", arguments: { input: args } });
            expect(response.isError).not.toBe(true);
            expect(JSON.parse((response.content as { text: string }[])[0].text)).toMatchObject({ title: f.name, metadata_version: 2 });
            const [current] = await readContext(admin, { area: "records", id: f.recordId });
            expect(current.metadata_history[0]).toMatchObject({ actor: `key:${key.keyId}:${editor.userId}`, data: { keyId: key.keyId, userId: editor.userId, agentId: null } });
            await database().query("UPDATE api_keys SET revoked_at=now() WHERE id=$1", [key.id]);
            await expect(rename(actor, args)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        } finally { await client.close(); await server.close(); }
    });

    it("replays exact retries once even after another metadata edit, and rejects changed reuse", async () => {
        const f = await master(), args = await renameArgs(f);
        const first = await rename(admin, args);
        await organize(admin, { recordId: f.recordId, category: "Legal", idempotencyKey: id() });
        expect(await rename(admin, args)).toEqual(first);
        await expect(rename(admin, { ...args, title: `${f.name} revised` })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
        const [current] = await readContext(admin, { area: "records", id: f.recordId });
        expect(current.metadata_version).toBe(3); expect(current.metadata_history).toHaveLength(1);
    });

    it("supports legacy category inputs while sharing stale-write protection with rename and archive", async () => {
        const f = await master(), args = await renameArgs(f);
        const category = await organize(editor, { recordId: f.recordId, category: "Legal", idempotencyKey: id() });
        expect(category).toMatchObject({ metadata_version: 2, title: f.title, revision: 1 });
        await expect(rename(admin, args)).rejects.toMatchObject({ code: "VERSION_CONFLICT", details: { currentMetadataVersion: 2 } });
        await rename(admin, await renameArgs(f, f.name, 2));
        await expect(organize(editor, { recordId: f.recordId, category: null, expectedMetadataVersion: 2, idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        await expect(archive(editor, { recordId: f.recordId, reason: "Synthetic", expectedMetadataVersion: 2, idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const result = await organize(editor, { recordId: f.recordId, category: null, expectedMetadataVersion: 3, idempotencyKey: id() });
        expect(result).toMatchObject({ category: null, title: f.name, metadata_version: 4, revision: 1 });
        const archived = await archive(admin, { recordId: f.recordId, reason: "Synthetic", idempotencyKey: id() });
        expect(archived.metadata_version).toBe(5);
        await expect(rename(admin, { ...args, expectedMetadataVersion: 4 })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    });

    it("serializes concurrent title edits and exact concurrent replays", async () => {
        const f = await master(), args = await renameArgs(f);
        const replay = await Promise.all([rename(admin, args), rename(admin, args)]);
        expect(replay[0]).toEqual(replay[1]);
        const left = await renameArgs(f, subject(), 2), right = await renameArgs(f, subject(), 2);
        const results = await Promise.allSettled([rename(admin, left), rename(editor, right)]);
        expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
        expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
    });

    it("refuses normalized duplicate subjects, including unpublished masters", async () => {
        const target = await master(), f = await master();
        const args = await renameArgs(f, `${target.name} amendment v2.7`);
        await expect(rename(admin, args)).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { preflight: { findings: expect.arrayContaining([expect.objectContaining({ code: "duplicate-subject" })]) } } });
        const pendingTitle = subject(), body = "First synthetic wording", source = await capture(admin, { title: pendingTitle, body, provenance, duplicate: "new-source", idempotencyKey: id() });
        await propose(admin, { documentMode: "new", slug: pendingTitle, title: pendingTitle, baseRevision: 0, body, newDocumentReason: "A separate synthetic subject", sources: [{ sourceId: source.id, revision: 1 }], kind: "ordinary", approvers: [admin.userId!], owner: admin.userId!, nextAction: "Review", reviewOn: null, rationale: "Synthetic first wording", idempotencyKey: id() });
        await expect(rename(admin, await renameArgs(f, pendingTitle))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("requires current separate-subject comparisons and retains sibling-amendment safeguards", async () => {
        const target = await master(), f = await master();
        const input = { recordId: f.recordId, title: `${target.name} architecture`, expectedMetadataVersion: 1 };
        const checked = await renamePreflight(admin, input);
        expect(checked.findings).toContainEqual(expect.objectContaining({ code: "compare-related-masters" }));
        await expect(rename(admin, { ...input, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const comparedRecords = checked.relatedMasters.map(comparisonReference);
        const p = await proposal(target); await approve(admin, p);
        await expect(rename(admin, { ...input, comparedRecords, idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        await expect(rename(admin, await renameArgs(f, `${target.name} engineering amendment`))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await rename(admin, await renameArgs(f, input.title))).title).toBe(input.title);
    });

    it("serializes subject checks with another rename and with new document creation", async () => {
        const a = await master(), b = await master(), title = subject();
        const results = await Promise.allSettled([rename(admin, await renameArgs(a, title)), rename(editor, await renameArgs(b, title))]);
        expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
        expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "VALIDATION_ERROR" } });
        const c = await master(), nextTitle = subject(), body = "Separate synthetic subject.";
        const check = await preflight(admin, { documentMode: "new", title: nextTitle, baseRevision: 0, body, newDocumentReason: "A separate synthetic subject" });
        const race = await Promise.allSettled([rename(admin, await renameArgs(c, nextTitle)), capture(admin, { title: nextTitle, body, provenance, duplicate: "new-source", createDocument: true, newDocumentReason: "A separate synthetic subject", comparedRecords: check.relatedMasters.map(comparisonReference), idempotencyKey: id() })]);
        expect(race.filter(r => r.status === "fulfilled")).toHaveLength(1);
        expect((await database().query("SELECT 1 FROM pact.records WHERE title=$1 AND archived_at IS NULL", [nextTitle])).rowCount).toBe(1);
    });

    async function emptySubject(title: string, states: string[]) {
        const recordId = id();
        await database().query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,0)", [recordId, `empty-${recordId}`, title]);
        for (const state of states) await database().query(`INSERT INTO pact.proposals(id,record_id,base_revision,kind,state,body,sources,approvers,owner,next_action)
            VALUES($1,$2,0,'ordinary',$3,'Retained closed synthetic proposal.','[]','[]',$4,'Synthetic history')`, [id(), recordId, state, admin.userId]);
        return recordId;
    }

    it("ignores empty subjects with only duplicate, dismissed or rejected decisions without deleting their history", async () => {
        const f = await master();
        const closed = await emptySubject(f.name, ["duplicate", "dismissed", "rejected"]);
        const before = (await database().query("SELECT * FROM pact.proposals WHERE record_id=$1 ORDER BY id", [closed])).rows;
        const input = { recordId: f.recordId, title: f.name, expectedMetadataVersion: 1 };
        const checked = await renamePreflight(admin, input);
        expect(checked.allowed).toBe(true);
        expect(checked.relatedMasters.some(master => master.recordId === closed)).toBe(false);
        const withSaved = await renamePreflight(admin, { ...input, comparedRecords: [{ recordId: closed, revision: 0 }] });
        expect(withSaved.allowed).toBe(true);
        expect(withSaved.findings).toContainEqual(expect.objectContaining({ code: "inactive-comparison", blocking: false }));
        expect(withSaved.findings.some(finding => finding.code === "stale-comparison")).toBe(false);
        expect((await comparison(admin, { recordId: closed })).comparison.status).toBe("inactive");
        await rename(admin, { ...input, comparedRecords: [{ recordId: closed, revision: 0 }], idempotencyKey: id() });
        expect((await database().query("SELECT * FROM pact.proposals WHERE record_id=$1 ORDER BY id", [closed])).rows).toEqual(before);
        expect((await database().query("SELECT archived_at,revision FROM pact.records WHERE id=$1", [closed])).rows[0]).toEqual({ archived_at: null, revision: 0 });

        const newTitle = subject(), empty = await emptySubject(newTitle, ["duplicate"]);
        const creation = await preflight(admin, { documentMode: "new", title: newTitle, body: "Distinct synthetic wording.", baseRevision: 0, newDocumentReason: "No current wording exists", comparedRecords: [{ recordId: empty, revision: 0 }] });
        expect(creation.allowed).toBe(true);
        await capture(admin, { title: newTitle, body: creation.body, provenance, duplicate: "new-source", createDocument: true, newDocumentReason: "No current wording exists", comparedRecords: [{ recordId: empty, revision: 0 }], idempotencyKey: id() });
    });

    it("keeps orphan subjects, published history and active or unexpected decisions protected", async () => {
        for (const states of [[], ["duplicate", "draft"], ["dismissed", "open"], ["rejected", "deferred"], ["duplicate", "applied"]]) {
            const f = await master(), other = await emptySubject(f.name, states);
            const check = await renamePreflight(admin, { recordId: f.recordId, title: f.name, expectedMetadataVersion: 1 });
            expect(check.allowed).toBe(false);
            expect(check.relatedMasters.some(master => master.recordId === other)).toBe(true);
            expect(check.findings.some(finding => finding.code === "duplicate-subject")).toBe(true);
        }
        const f = await master(), retained = await emptySubject(f.name, ["duplicate"]);
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,1,'Retained published wording.','[]','promoted')", [retained]);
        expect((await renamePreflight(admin, { recordId: f.recordId, title: f.name, expectedMetadataVersion: 1 })).allowed).toBe(false);
    });

    it("rechecks a closed empty subject if pending wording appears after rename preflight", async () => {
        const f = await master(), closed = await emptySubject(f.name, ["duplicate"]);
        const input = { recordId: f.recordId, title: f.name, expectedMetadataVersion: 1 };
        expect((await renamePreflight(admin, input)).allowed).toBe(true);
        await database().query("UPDATE pact.proposals SET state='draft' WHERE record_id=$1", [closed]);
        await expect(rename(admin, { ...input, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses reactivation through state or triage when another active master now owns the subject", async () => {
        const title = subject(), closed = await emptySubject(title, ["duplicate"]);
        const initial = (await database().query("SELECT * FROM pact.proposals WHERE record_id=$1", [closed])).rows[0];
        const confirmed = await triage(admin, { proposalId: initial.id, expectedRevision: 1, kind: "ordinary", approvers: [admin.userId], owner: admin.userId, reason: "Establish the synthetic policy", nextAction: "Review", reviewOn: null, idempotencyKey: id() });
        const proposal = await setState(admin, { proposalId: confirmed.id, expectedRevision: confirmed.revision, state: "duplicate", reason: "Retire the synthetic first wording", nextAction: "Retain history", reviewOn: null, idempotencyKey: id() });
        await master(title, "");
        const stateArgs = { proposalId: proposal.id, expectedRevision: proposal.revision, reason: "Synthetic reopen", nextAction: "Review", reviewOn: null, idempotencyKey: id() };
        await expect(setState(admin, { ...stateArgs, state: "open" })).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { masters: expect.any(Array) } });
        await expect(setState(admin, { ...stateArgs, idempotencyKey: id(), state: "deferred", reviewOn: "2026-11-01" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(triage(admin, { ...stateArgs, idempotencyKey: id(), kind: "ordinary", approvers: [admin.userId], owner: admin.userId })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await database().query("SELECT state,revision FROM pact.proposals WHERE id=$1", [proposal.id])).rows[0]).toEqual({ state: "duplicate", revision: proposal.revision });
    });

    it("serializes reopening first wording with creation of a new master for that subject", async () => {
        const title = subject(), closed = await emptySubject(title, ["dismissed"]);
        const proposal = (await database().query("SELECT id FROM pact.proposals WHERE record_id=$1", [closed])).rows[0];
        const results = await Promise.allSettled([
            capture(admin, { title, body: "New synthetic master wording.", provenance, duplicate: "new-source", createDocument: true, newDocumentReason: "An empty closed subject has no current wording", idempotencyKey: id() }),
            triage(admin, { proposalId: proposal.id, expectedRevision: 1, kind: "ordinary", approvers: [admin.userId], owner: admin.userId, reason: "Reopen synthetic wording", nextAction: "Review", reviewOn: null, idempotencyKey: id() }),
        ]);
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
        expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "VALIDATION_ERROR" } });
    });

    it("leaves no-op metadata unchanged and tracks older SQL writers without advancing content", async () => {
        const f = await master();
        expect(await rename(admin, await renameArgs(f, f.title))).toMatchObject({ metadata_version: 1, changed: [] });
        expect((await organize(admin, { recordId: f.recordId, category: "Policies", idempotencyKey: id() })).metadata_version).toBe(1);
        await database().query("UPDATE pact.records SET category='Legacy category' WHERE id=$1", [f.recordId]);
        const [current] = await readContext(admin, { area: "records", id: f.recordId });
        expect(current).toMatchObject({ metadata_version: 2, revision: 1 }); expect(current.metadata_history).toHaveLength(0);
        for (const bad of ["", "  ", "x".repeat(501)]) expect(renameInput.safeParse({ recordId: f.recordId, title: bad, expectedMetadataVersion: 2, idempotencyKey: id() }).success).toBe(false);
        expect(renameInput.safeParse({ recordId: f.recordId, title: "Safe", expectedMetadataVersion: 2, body: "Replacement", idempotencyKey: id() }).success).toBe(false);
    });
});
