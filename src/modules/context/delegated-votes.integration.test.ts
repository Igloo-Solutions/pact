import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../../mcp/tools";
import type { WikiBackend } from "../../mcp/backend";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { saveAgent } from "../agents";
import { createKey, updateKeyApproval } from "../credentials/store";
import { fixturePropose } from "./test-fixtures";
import { capture, vote } from "./service";
import { triage } from "./triage";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("delegated decision votes", () => {
    let admin: Actor, reader: Actor, editor: Actor, agentId: string;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Use an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString();
        const actors: Actor[] = [];
        for (const role of ["admin", "reader", "editor"] as const) {
            const user = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`delegation-${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(user.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, reader, editor] = actors;
        agentId = (await saveAgent(admin, { handle: `delegate-${id().slice(0, 8)}`, name: "Synthetic delegate", sponsorUserId: reader.userId!, idempotencyKey: id() })).id;
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    async function key(owner = reader, identity: string | null = agentId) {
        const stored = await createKey({ name: "Synthetic approval key", keyId: id(), secretHash: "synthetic-not-a-live-token", createdBy: Number(owner.userId), scopes: ["wiki:read"], sectionScopes: ["documentation"], agentId: identity, boardIds: [], allBoards: false, expiresAt: null });
        return { stored, actor: { ...owner, keyId: stored.keyId, ...(identity ? { agentId: identity } : {}) } as Actor };
    }
    async function proposal(approvers = [reader.userId!, admin.userId!]) {
        const recordId = id(), body = "# Synthetic requirement\n\nReview the complete proposal before agreement.";
        await database().query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,1)", [recordId, `delegation-${recordId}`, `Delegation ${recordId}`]);
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,1,$2,'[]','promoted')", [recordId, body]);
        const source = await capture(admin, { title: "Synthetic approval evidence", body: "The synthetic requirement needs an explicit source citation.", provenance: { originPath: "synthetic/delegation", type: "test", conversionMethod: "Synthetic text" }, duplicate: "new-source", idempotencyKey: id() });
        return fixturePropose(admin, { recordId, baseRevision: 1, body: body.replace("agreement.", "agreement and cite the source."), title: `Delegation ${recordId}`, slug: `delegation-${recordId}`, sources: [{ sourceId: source.id, revision: 1 }], kind: approvers.length > 1 ? "conflict" : "ordinary", approvers, owner: admin.userId, rationale: "Evidence requires a citation in the existing requirement.", nextAction: "Review the synthetic wording", reviewOn: null, idempotencyKey: id() });
    }
    type Proposal = Awaited<ReturnType<typeof proposal>>;
    const input = (p: Proposal, decision = "approve") => ({ proposalId: p.id, revision: p.revision, policyRevision: p.policy_revision, baseRevision: p.base_revision, decision, reason: "The sponsor instructed this synthetic decision.", idempotencyKey: id() });
    async function mcp(actor: Actor) {
        const server = createMcpServer({} as WikiBackend, actor), client = new Client({ name: "delegated-vote-test", version: "0" });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        return { client, close: async () => { await client.close(); await server.close(); } };
    }

    it("refuses existing write grants and cached approval claims until the sponsor opts in", async () => {
        const k = await key(editor, null), p = await proposal([editor.userId!]);
        await database().query('INSERT INTO api_keys_scopes("order",parent_id,value) VALUES(2,$1,\'wiki:write\')', [k.stored.id]);
        await expect(vote({ ...k.actor, scopes: ["wiki:approve"] }, input(p))).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect((await database().query("SELECT count(*)::int AS n FROM pact.votes WHERE proposal_id=$1", [p.id])).rows[0].n).toBe(0);
        const updated = await updateKeyApproval(k.stored.id, true, editor);
        expect(updated?.secretHash).toBe(k.stored.secretHash); expect(updated?.scopes).toContain("wiki:approve");
        expect((await database().query("SELECT actor,data FROM pact.context_activity WHERE operation='credentials.approval_access' AND data->>'keyId'=$1", [k.stored.keyId])).rows).toEqual([expect.objectContaining({ actor: `user:${editor.userId}`, data: { keyId: k.stored.keyId, enabled: true } })]);
    });

    it("records approvals over MCP for a reader sponsor, counts one person across keys, and applies exactly once", async () => {
        const first = await key(), second = await key(), p = await proposal();
        await updateKeyApproval(first.stored.id, true, reader); await updateKeyApproval(second.stored.id, true, reader);
        const connection = await mcp(first.actor);
        try {
            const args = input(p);
            const response = await connection.client.callTool({ name: "context.vote", arguments: { input: args } });
            expect(response.isError).not.toBe(true);
            const result = JSON.parse((response.content as { text: string }[])[0].text);
            expect(result).toMatchObject({ user_id: reader.userId, key_id: first.stored.keyId, agent_id: agentId, decision: "approve" });
            expect(result.applied).toBeUndefined();
            const replay = await connection.client.callTool({ name: "context.vote", arguments: { input: args } });
            expect(JSON.parse((replay.content as { text: string }[])[0].text)).toEqual(result);
            await vote(second.actor, input(p));
            expect((await database().query("SELECT state FROM pact.proposals WHERE id=$1", [p.id])).rows[0].state).toBe("open");
            const finalArgs = input(p), final = await vote(admin, finalArgs);
            expect(final.applied.evidence.votes).toEqual(expect.arrayContaining([expect.objectContaining({ user_id: reader.userId, key_id: second.stored.keyId, agent_id: agentId })]));
            await vote(admin, finalArgs);
            expect((await database().query("SELECT count(*)::int AS n FROM pact.applications WHERE proposal_id=$1", [p.id])).rows[0].n).toBe(1);
        } finally { await connection.close(); }
    });

    it("records an attributed objection and retains it when unchanged wording carries votes to a new policy", async () => {
        const k = await key(), p = await proposal();
        await updateKeyApproval(k.stored.id, true, reader);
        const result = await vote(k.actor, input(p, "object"));
        expect(result.notified.owner).toBe(admin.userId); expect(result.applied).toBeUndefined();
        const changed = await triage(admin, { proposalId: p.id, expectedRevision: p.revision, kind: "conflict", approvers: [reader.userId!, admin.userId!, editor.userId!], owner: admin.userId!, nextAction: "Review the objection", reviewOn: null, reason: "Include the affected editor", idempotencyKey: id() });
        const carried = (await database().query("SELECT * FROM pact.votes WHERE proposal_id=$1 AND revision=$2", [p.id, changed.revision])).rows;
        expect(carried).toEqual([expect.objectContaining({ user_id: reader.userId, key_id: k.stored.keyId, agent_id: agentId, decision: "object" })]);
        await expect(vote(k.actor, input(p))).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    });

    it("separates receipts by sponsor when two sponsors use the same agent and idempotency key", async () => {
        const first = await key(), second = await key(editor, agentId), p = await proposal([reader.userId!, editor.userId!]);
        await updateKeyApproval(first.stored.id, true, reader); await updateKeyApproval(second.stored.id, true, editor);
        const args = input(p);
        const a = await vote(first.actor, args), b = await vote(second.actor, args);
        expect(a.user_id).toBe(reader.userId); expect(b.user_id).toBe(editor.userId);
        expect(a.id).not.toBe(b.id); expect(b.applied).toBeDefined();
    });

    it("refuses another reviewer, spoofed sponsor identity and caller-supplied voter fields", async () => {
        const k = await key(), p = await proposal([admin.userId!]);
        await updateKeyApproval(k.stored.id, true, reader);
        await expect(vote(k.actor, input(p))).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(vote({ ...k.actor, userId: admin.userId }, input(p))).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await expect(vote(k.actor, { ...input(p), userId: admin.userId })).rejects.toThrow();
        await expect(vote({ ...reader, serviceId: "scheduler" }, input(p))).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("rechecks delegation, expiry, revocation, sponsor and agent status before even replaying a vote", async () => {
        const k = await key(), p = await proposal(), args = input(p);
        await updateKeyApproval(k.stored.id, true, reader); await vote(k.actor, args);
        await updateKeyApproval(k.stored.id, false, reader);
        await expect(vote(k.actor, args)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await updateKeyApproval(k.stored.id, true, reader);
        for (const [deny, restore] of [
            ["UPDATE api_keys SET expires_at=now()-interval '1 hour' WHERE id=$1", "UPDATE api_keys SET expires_at=NULL WHERE id=$1"],
            ["UPDATE api_keys SET revoked_at=now() WHERE id=$1", "UPDATE api_keys SET revoked_at=NULL WHERE id=$1"],
        ]) {
            await database().query(deny, [k.stored.id]);
            await expect(vote(k.actor, args)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
            await database().query(restore, [k.stored.id]);
        }
        for (const [table, identifier] of [["users", reader.userId!], ["pact.agents", agentId]]) {
            await database().query(`UPDATE ${table} SET disabled=true WHERE id=$1`, [identifier]);
            await expect(vote(k.actor, args)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
            await database().query(`UPDATE ${table} SET disabled=false WHERE id=$1`, [identifier]);
        }
    });

    it("only lets the sponsor grant approval; keys cannot enable themselves and an administrator may remove it", async () => {
        const k = await key();
        await expect(updateKeyApproval(k.stored.id, true, admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(updateKeyApproval(k.stored.id, true, k.actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await updateKeyApproval(k.stored.id, true, reader);
        expect((await updateKeyApproval(k.stored.id, false, admin))?.scopes).not.toContain("wiki:approve");
        await expect(createKey({ name: "Invalid delegation", keyId: id(), secretHash: "synthetic", createdBy: Number(reader.userId), scopes: ["wiki:read", "wiki:approve"], sectionScopes: ["documentation"], agentId: null, boardIds: [], allBoards: false, expiresAt: null, approvalDelegatedBy: admin.userId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("orders permission removal before a pending vote and refuses moved document baselines", async () => {
        const k = await key(), p = await proposal();
        await updateKeyApproval(k.stored.id, true, reader);
        const lock = await database().connect();
        try {
            await lock.query("BEGIN");
            await lock.query("UPDATE api_keys SET updated_at=now() WHERE id=$1", [k.stored.id]);
            await lock.query("DELETE FROM api_keys_scopes WHERE parent_id=$1 AND value='wiki:approve'", [k.stored.id]);
            const pending = vote(k.actor, input(p)).then(() => "unexpected success", error => error.code);
            await lock.query("COMMIT");
            expect(await pending).toBe("FORBIDDEN");
        } finally { await lock.query("ROLLBACK"); lock.release(); }
        await updateKeyApproval(k.stored.id, true, reader);
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) SELECT record_id,2,body,sources,'promoted' FROM pact.record_revisions WHERE record_id=$1 AND revision=1", [p.record_id]);
        await database().query("UPDATE pact.records SET revision=2 WHERE id=$1", [p.record_id]);
        await expect(vote(k.actor, input(p))).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    });

    it("rechecks the sponsor's current documentation permission instead of trusting cached claims", async () => {
        const k = await key(), p = await proposal();
        await updateKeyApproval(k.stored.id, true, reader);
        const row = (await database().query('INSERT INTO users_section_scopes("order",parent_id,value) VALUES(1,$1,\'overview\') RETURNING id', [Number(reader.userId)])).rows[0];
        try {
            await expect(vote({ ...k.actor, sectionScopes: ["documentation"] }, input(p))).rejects.toMatchObject({ code: "FORBIDDEN" });
            await expect(updateKeyApproval(k.stored.id, true, reader)).rejects.toMatchObject({ code: "FORBIDDEN" });
        } finally { await database().query("DELETE FROM users_section_scopes WHERE id=$1", [row.id]); }
        expect((await vote(k.actor, input(p))).user_id).toBe(reader.userId);
    });
});
