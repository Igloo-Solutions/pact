import { comparisonReference } from "../../lib/document-comparisons";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { archive, capture, preflight, propose, update, revise, vote, apply, readContext } from "./service";
import { changesFromText } from "@/lib/document-changes";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("one master and reviewed line amendments", () => {
    let admin: Actor, reviewer: Actor;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Use an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString();
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"] as const) {
            const user = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`amendments-${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(user.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, reviewer] = actors;
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });
    const provenance = { originPath: "synthetic/amendments.md", type: "test", conversionMethod: "Synthetic text" };
    async function master(subject: string, extra = "") {
        const tag = id(), title = `${subject} ${tag}`;
        const body = `# ${title}\n\n## Collection\nOnly collect necessary information.\n\n## Retention\nKeep data for 30 days.\n\n## Rights\nPeople can request deletion.\n\n## Why this design\nThe limits make the design easier to audit.\n${extra}`;
        const source = await capture(admin, { title, body, provenance, duplicate: "new-source", idempotencyKey: id() });
        // Fixture only: a promoted baseline has no invented human approval receipt.
        const recordId = id();
        await database().query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,1)", [recordId, `amendments-${tag}`, title]);
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,1,$2,$3,'promoted')", [recordId, body, JSON.stringify([{ sourceId: source.id, revision: 1 }])]);
        return { recordId, title, body, sourceId: source.id, slug: `amendments-${tag}` };
    }
    const wording = (fixture: Awaited<ReturnType<typeof master>>, replacement = "60 days") => fixture.body.replace("30 days", replacement);
    const amendment = (fixture: Awaited<ReturnType<typeof master>>, body = wording(fixture)) => ({ recordId: fixture.recordId, expectedRevision: 1, changes: changesFromText(fixture.body, body), rationale: "The retention window changes after human review.", provenance, idempotencyKey: id() });
    async function approve(actor: Actor, proposal: { id: string; revision: number; policy_revision: number; base_revision: number }) {
        return vote(actor, { proposalId: proposal.id, revision: proposal.revision, policyRevision: proposal.policy_revision, baseRevision: proposal.base_revision, decision: "approve", reason: "Synthetic acceptance", idempotencyKey: id() });
    }
    it("publishes a complete Privacy amendment on the same master, preserving rationale separately", async () => {
        const fixture = await master("Privacy Policy");
        const proposal = await update(admin, amendment(fixture));
        expect(proposal.body).toBe(wording(fixture));
        expect(proposal.preflight.target.recordId).toBe(fixture.recordId);
        expect(proposal.body).not.toContain(proposal.rationale);
        await approve(admin, proposal);
        const [current] = await readContext(admin, { area: "records", id: fixture.recordId });
        expect(current.revision).toBe(2);
        expect(current.body).toBe(wording(fixture));
        expect(current.body).toContain("## Rights");
        expect(current.body).toContain("## Why this design");
        expect((await database().query("SELECT count(*)::int AS count FROM pact.records WHERE title=$1", [fixture.title])).rows[0].count).toBe(1);
    });
    it("refuses replacement bodies on update, propose and revise, even with valid line edits", async () => {
        const fixture = await master("Terms of Service");
        const memo = "# Patch memo\nReplace section 2 with the new terms.";
        await expect(update(admin, { ...amendment(fixture), body: memo })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(propose(admin, { documentMode: "amend", recordId: fixture.recordId, baseRevision: 1, slug: fixture.slug, title: fixture.title, body: memo, sources: [{ sourceId: fixture.sourceId, revision: 1 }], kind: "ordinary", owner: admin.userId, approvers: [admin.userId], rationale: "Explain separately", nextAction: "Review", reviewOn: null, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const proposal = await update(admin, amendment(fixture));
        await expect(revise(admin, { proposalId: proposal.id, expectedRevision: proposal.revision, baseRevision: 1, body: memo, sources: proposal.sources, owner: admin.userId, nextAction: "Review", reviewOn: null, reason: "Unsafe partial wording", idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const [current] = await readContext(admin, { area: "records", id: fixture.recordId });
        expect(current.body).toBe(fixture.body);
    });
    it("flags a sibling Privacy patch and blocks source promotion as an alternate route", async () => {
        const fixture = await master("Privacy Policy");
        const title = `${fixture.title} amendment`, body = "# Amendment memo\nA retention change.";
        const result = await preflight(admin, { documentMode: "new", title, body, baseRevision: 0, newDocumentReason: "A patch", comparedRecords: [{ recordId: fixture.recordId, revision: 1 }] });
        expect(result.allowed).toBe(false);
        expect(result.findings).toContainEqual(expect.objectContaining({ code: "duplicate-subject" }));
        await expect(capture(admin, { title, body, provenance, duplicate: "new-source", createDocument: true, newDocumentReason: "A patch", comparedRecords: result.relatedMasters.map(comparisonReference), idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await database().query("SELECT 1 FROM pact.records WHERE title=$1", [title])).rowCount).toBe(0);
    });
    it("permits a genuinely separate engineering design after comparing its related master", async () => {
        const fixture = await master("Privacy Policy");
        const input = { documentMode: "new", title: `Privacy storage architecture ${id()}`, body: "# Storage architecture\nAn independent engineering design, with its own implementation decisions.\n## Why\nThis explains the data layout.", baseRevision: 0, newDocumentReason: "The policy states retention obligations; this design describes the independent storage implementation." };
        const check = await preflight(admin, input);
        expect(check.findings).toContainEqual(expect.objectContaining({ code: "compare-related-masters" }));
        const comparedRecords = check.relatedMasters.map(comparisonReference);
        expect(comparedRecords.some(ref => ref.recordId === fixture.recordId)).toBe(true);
        const result = await preflight(admin, { ...input, comparedRecords });
        expect(result.allowed).toBe(true);
    });
    it("cannot revive a second master by restoring an archived subject", async () => {
        const fixture = await master("Restorable Policy");
        await archive(admin, { recordId: fixture.recordId, reason: "Synthetic archive", idempotencyKey: id() });
        const newDocumentReason = "The old master is archived; this is the active document for the subject.";
        const check = await preflight(admin, { documentMode: "new", baseRevision: 0, title: fixture.title, body: fixture.body, newDocumentReason });
        const replacement = await capture(admin, { title: fixture.title, body: fixture.body, provenance, duplicate: "new-source", createDocument: true, newDocumentReason,
            comparedRecords: check.relatedMasters.map(comparisonReference), idempotencyKey: id() });
        expect(replacement.document.id).not.toBe(fixture.recordId);
        await expect(archive(admin, { recordId: fixture.recordId, archived: false, reason: "Synthetic restore", idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await database().query("SELECT count(*)::int AS count FROM pact.records WHERE title=$1 AND archived_at IS NULL", [fixture.title])).rows[0].count).toBe(1);
    });
    it("checks legacy proposals and their stored result before votes and explicit application", async () => {
        const fixture = await master("Terms of Service");
        const proposal = await update(admin, amendment(fixture));
        await database().query("UPDATE pact.proposals SET document_changes=NULL,body='Patch memo only' WHERE id=$1", [proposal.id]);
        const [read] = await readContext(admin, { area: "review", id: proposal.id });
        expect(read.preflight.allowed).toBe(false);
        await expect(approve(admin, proposal)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(apply(admin, { proposalId: proposal.id, expectedRevision: proposal.revision, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await database().query("SELECT 1 FROM pact.votes WHERE proposal_id=$1", [proposal.id])).rowCount).toBe(0);
        const [current] = await readContext(admin, { area: "records", id: fixture.recordId });
        expect(current.body).toBe(fixture.body);
    });
    it("renews approvals and notifies the same deciders when only the document justification changes", async () => {
        const fixture = await master("Justification Policy");
        const changes = changesFromText(fixture.body, wording(fixture));
        const proposal = await propose(admin, { documentMode: "amend", recordId: fixture.recordId, baseRevision: 1, title: fixture.title, slug: fixture.slug,
            changes, removalReason: "Initial explanation", sources: [{ sourceId: fixture.sourceId, revision: 1 }], kind: "ordinary", approvers: [admin.userId, reviewer.userId], owner: admin.userId,
            rationale: "Retain the revised wording", nextAction: "Review", reviewOn: null, idempotencyKey: id() });
        await approve(reviewer, proposal);
        const revised = await revise(admin, { proposalId: proposal.id, expectedRevision: proposal.revision, baseRevision: 1, changes, removalReason: "A materially different explanation for this change",
            sources: proposal.sources, owner: admin.userId, nextAction: "Renew review", reviewOn: null, reason: "Correct the justification", idempotencyKey: id() });
        expect(revised.carriedVotes).toBeUndefined();
        const notices = (await database().query("SELECT data FROM pact.events WHERE operation='decision.review' AND data->>'proposalId'=$1 ORDER BY seq", [proposal.id])).rows;
        expect(notices).toHaveLength(2);
        expect(notices[1].data.notify).toContain(reviewer.userId);
        await approve(admin, revised);
        const [pending] = await readContext(admin, { area: "review", id: proposal.id });
        expect(pending.state).toBe("open");
        await approve(reviewer, revised);
        const [current] = await readContext(admin, { area: "records", id: fixture.recordId });
        expect(current.body).toBe(wording(fixture));
    });

    it("warns on the complete amendment result without refusing or rewriting intentional legal metadata", async () => {
        const fixture = await master("Legal Policy v3.1", "\nVersion 3.1\nEffective Date: October 11, 2026\n## History\nNew. Export rights.\n");
        const body = wording(fixture);
        const check = await preflight(admin, { documentMode: "amend", recordId: fixture.recordId, baseRevision: 1, changes: changesFromText(fixture.body, body) });
        expect(check.allowed).toBe(true);
        expect(check.body).toBe(body);
        expect(check.findings.map(f => f.code)).toEqual(expect.arrayContaining(["document-title-version", "document-body-version", "document-body-history", "document-body-change-marker"]));
        expect(check.findings.every(f => !f.blocking)).toBe(true);
        const versionLine = body.split("\n").indexOf("Version 3.1") + 1;
        expect(check.findings).toContainEqual(expect.objectContaining({ code: "document-body-version", line: versionLine, excerpt: "Version 3.1" }));
        const proposal = await update(admin, amendment(fixture));
        expect(proposal.preflight.allowed).toBe(true);
        await approve(admin, proposal);
        expect((await readContext(admin, { area: "records", id: fixture.recordId }))[0].body).toBe(body);
    });

    it("returns advisory title warnings for a new proposal while retaining independent subject safeguards", async () => {
        const title = `FSD${id().replaceAll("-", "")} V11, with patches V11.1 and V11.2`;
        const body = "Complete synthetic product instructions.";
        const first = await preflight(admin, { documentMode: "new", title, body, baseRevision: 0, newDocumentReason: "A separate synthetic subject" });
        const check = await preflight(admin, { documentMode: "new", title, body, baseRevision: 0, newDocumentReason: "A separate synthetic subject", comparedRecords: first.relatedMasters.map(comparisonReference) });
        expect(check.allowed).toBe(true);
        expect(check.body).toBe(body);
        expect(check.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "document-title-version", blocking: false }), expect.objectContaining({ code: "document-title-patches", blocking: false })]));
        const f = await master("Duplicate metadata subject");
        const duplicate = await preflight(admin, { documentMode: "new", title: f.title, body, baseRevision: 0, newDocumentReason: "Synthetic check" });
        expect(duplicate.allowed).toBe(false);
        expect(duplicate.findings).toContainEqual(expect.objectContaining({ code: "duplicate-subject", blocking: true }));
    });
    it("requires rebasing a conflict after the master moves and renews its approvals", async () => {
        const fixture = await master("Privacy Policy");
        const ordinary = await update(admin, amendment(fixture));
        const conflict = await propose(admin, { documentMode: "amend", recordId: fixture.recordId, baseRevision: 1, title: fixture.title, slug: fixture.slug, changes: changesFromText(fixture.body, wording(fixture, "90 days")), sources: ordinary.sources, kind: "conflict", approvers: [admin.userId, reviewer.userId], owner: admin.userId, rationale: "Competing retention window", nextAction: "Resolve", reviewOn: null, idempotencyKey: id() });
        await approve(reviewer, conflict);
        await approve(admin, ordinary);
        await expect(approve(admin, conflict)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const [stale] = await readContext(admin, { area: "review", id: conflict.id });
        expect(stale.stale).toBe(true);
        const rebased = await revise(admin, { proposalId: conflict.id, expectedRevision: conflict.revision, baseRevision: 2, changes: changesFromText(wording(fixture), wording(fixture, "90 days")), sources: conflict.sources, owner: admin.userId, nextAction: "Renew agreement", reviewOn: null, reason: "Rebased onto the current master", idempotencyKey: id() });
        await approve(admin, rebased);
        const [pending] = await readContext(admin, { area: "review", id: conflict.id });
        expect(pending.state).toBe("open");
        await approve(reviewer, rebased);
        const [current] = await readContext(admin, { area: "records", id: fixture.recordId });
        expect(current.revision).toBe(3);
        expect(current.body).toBe(wording(fixture, "90 days"));
    });
});
