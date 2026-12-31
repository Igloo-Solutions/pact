import { comparisonReference } from "../../lib/document-comparisons";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { archive, capture, comparison, preflight, propose, readContext, revise, reviewBrief, reviewReport, update, vote } from "./service";
import { preparedReferences } from "../../lib/decision-review";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("document comparison recovery", () => {
    let admin: Actor, editor: Actor, contributor: Actor, reader: Actor;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Use an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString();
        const actors: Actor[] = [];
        for (const role of ["admin", "editor", "contributor", "reader"] as const) {
            const user = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`comparison-${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(user.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, editor, contributor, reader] = actors;
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    async function master(title: string) {
        const recordId = id(), body = `# ${title}\n\nSynthetic wording for comparison.`;
        // Synthetic, unreviewed baseline only. No human approval receipt is fabricated.
        await database().query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,1)", [recordId, `comparison-${recordId}`, title]);
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,1,$2,'[]','promoted')", [recordId, body]);
        return { recordId, title, body, revision: 1 };
    }
    async function advance(recordId: string) {
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) SELECT id,revision+1,'A later synthetic revision.','[]','promoted' FROM pact.records WHERE id=$1", [recordId]);
        await database().query("UPDATE pact.records SET revision=revision+1 WHERE id=$1", [recordId]);
    }
    async function fixture(actor = admin, owner = actor) {
        const topic = `Subject${id().replaceAll("-", "")}`;
        const related = await master(`${topic} Rules`);
        const obsolete = await master(`Obsolete${id().replaceAll("-", "")} Reference`);
        const title = `${topic} Blueprint${id().replaceAll("-", "")}`, body = `# ${title}\n\nKeep this proposed wording exactly.\n\n## Details\nIndependent design instructions.`;
        const newDocumentReason = "The rules state obligations; this separate blueprint describes the design.";
        const source = await capture(admin, { title, body, duplicate: "new-source", provenance: { originPath: "synthetic/comparisons.md", type: "test", conversionMethod: "Synthetic text" }, idempotencyKey: id() });
        const check = await preflight(actor, { documentMode: "new", baseRevision: 0, title, body, newDocumentReason });
        const comparedRecords = [...check.relatedMasters.map(comparisonReference), { recordId: obsolete.recordId, revision: 1 }];
        const proposal = await propose(actor, { documentMode: "new", baseRevision: 0, title, slug: `blueprint-${id()}`, body, newDocumentReason, comparedRecords,
            sources: [{ sourceId: source.id, revision: 1 }], applicability: { scope: "prototype", components: ["Synthetic component"] }, rationale: "Keep the evidence rationale separate.",
            kind: "ordinary", approvers: actor.role === "admin" ? [admin.userId, editor.userId] : [], owner: owner.userId, nextAction: "Read before agreement", reviewOn: "2026-11-01", idempotencyKey: id() });
        return { topic, related, obsolete, proposal };
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const correction = (p: Fixture["proposal"], comparedRecords: { recordId: string; revision: number }[]) => ({
        proposalId: p.id, expectedRevision: p.revision, baseRevision: p.base_revision, body: p.body, ...p.document_justification, comparedRecords,
        sources: p.sources, owner: p.owner, nextAction: p.next_action, reviewOn: p.review_on, reason: "Renew comparisons only", idempotencyKey: id(),
    });
    const check = (p: Fixture["proposal"]) => preflight(admin, { documentMode: "new", recordId: p.record_id, title: p.title, body: p.body, baseRevision: 0, ...p.document_justification });
    const approve = (actor: Actor, p: Fixture["proposal"]) => vote(actor, { proposalId: p.id, revision: p.revision, policyRevision: p.policy_revision, baseRevision: p.base_revision, decision: "approve", reason: "Synthetic human fixture", idempotencyKey: id() });

    it("identifies changed, archived and unavailable documents once with stable keys and revisions", async () => {
        const { proposal, related, obsolete } = await fixture();
        await advance(related.recordId);
        await archive(admin, { recordId: obsolete.recordId, reason: "Obsolete synthetic reference", idempotencyKey: id() });
        const unavailable = id();
        proposal.document_justification.comparedRecords.push({ recordId: unavailable, revision: 7 }, { recordId: unavailable, revision: 7 });
        const result = await check(proposal);
        expect(result.findings).toHaveLength(3);
        expect(new Set(result.findings.map(finding => finding.key)).size).toBe(3);
        expect((await check(proposal)).findings.map(finding => finding.key)).toEqual(result.findings.map(finding => finding.key));
        expect(result.comparisons).toEqual(expect.arrayContaining([
            expect.objectContaining({ recordId: related.recordId, title: related.title, savedRevision: 1, currentRevision: 2, status: "active", required: true }),
            { recordId: obsolete.recordId, title: obsolete.title, savedRevision: 1, currentRevision: 1, status: "archived", required: false },
            { recordId: unavailable, title: null, savedRevision: 7, currentRevision: null, status: "unavailable", required: false },
        ]));
        expect(result.findings.map(finding => finding.message).join(" ")).toContain(related.title);
        expect(result.findings.map(finding => finding.message).join(" ")).toContain("Remove this obsolete reference");
        expect(result.findings.some(finding => finding.code === "compare-related-masters")).toBe(false);
    });

    it("removes obsolete references, preserves required comparisons and keeps the proposed content", async () => {
        const { proposal, related, obsolete } = await fixture();
        await advance(related.recordId);
        await archive(admin, { recordId: obsolete.recordId, reason: "Obsolete fixture", idempotencyKey: id() });
        const unavailable = id();
        proposal.document_justification.comparedRecords.push({ recordId: unavailable, revision: 3 });
        await database().query("UPDATE pact.proposals SET document_justification=$2 WHERE id=$1", [proposal.id, JSON.stringify(proposal.document_justification)]);
        await expect(revise(admin, correction(proposal, []))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const refs = (await check(proposal)).comparisons.filter(comparison => comparison.required).map(comparison => ({ recordId: comparison.recordId, revision: comparison.currentRevision! }));
        const revised = await revise(admin, correction(proposal, refs));
        expect(revised.preflight.allowed).toBe(true);
        for (const field of ["body", "sources", "applicability", "rationale", "next_action", "review_on", "owner", "approvers", "policy_revision"]) expect(revised[field]).toEqual(proposal[field]);
        expect(revised.document_justification).toEqual({ ...proposal.document_justification, comparedRecords: refs });
        expect(revised.state).toBe("open");
    });

    it("discovers a newly required master before saving and refuses omission", async () => {
        const { proposal, topic } = await fixture();
        expect((await check(proposal)).allowed).toBe(true);
        const added = await master(`${topic} Operations`);
        const result = await check(proposal);
        expect(result.findings).toContainEqual(expect.objectContaining({ key: `compare-related-masters:${added.recordId}`, comparison: expect.objectContaining({ savedRevision: null, currentRevision: 1, required: true }) }));
        await expect(revise(admin, correction(proposal, proposal.document_justification.comparedRecords))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const revised = await revise(admin, correction(proposal, [...proposal.document_justification.comparedRecords, { recordId: added.recordId, revision: 1 }]));
        expect(revised.preflight.allowed).toBe(true);
    });

    it("recovers drafts for their facilitator or an administrator without opening or assigning approvals", async () => {
        const { proposal, related } = await fixture(editor, contributor);
        await advance(related.recordId);
        const refs = proposal.document_justification.comparedRecords.map((ref: { recordId: string; revision: number }) => ref.recordId === related.recordId ? { ...ref, revision: 2 } : ref);
        const revised = await revise(contributor, correction(proposal, refs));
        expect(revised.state).toBe("draft");
        expect(revised.approvers).toEqual([]);
        expect(revised.policy_revision).toBe(proposal.policy_revision);
        const revisedByAdmin = await revise(admin, correction(revised, refs));
        expect(revisedByAdmin.state).toBe("draft");
    });

    it("enforces the facilitator and write permissions, including readers named as facilitators", async () => {
        const { proposal } = await fixture();
        await expect(revise(editor, correction(proposal, proposal.document_justification.comparedRecords))).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(revise(reader, correction(proposal, proposal.document_justification.comparedRecords))).rejects.toMatchObject({ code: "FORBIDDEN" });
        const { proposal: readerOwned } = await fixture(admin, reader);
        await expect(revise(reader, correction(readerOwned, readerOwned.document_justification.comparedRecords))).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect((await readContext(admin, { area: "review", id: proposal.id }))[0].revision).toBe(proposal.revision);
    });

    it("rejects a revision changed after preflight with an actionable conflict and allows another review", async () => {
        const { proposal, related } = await fixture();
        expect((await check(proposal)).allowed).toBe(true);
        await advance(related.recordId);
        await expect(revise(admin, correction(proposal, proposal.document_justification.comparedRecords))).rejects.toMatchObject({ code: "VERSION_CONFLICT", details: { preflight: { comparisons: expect.arrayContaining([expect.objectContaining({ recordId: related.recordId, savedRevision: 1, currentRevision: 2 })]) } } });
        const reviewed = await check(proposal);
        const refs = reviewed.comparisons.map(comparison => ({ recordId: comparison.recordId, revision: comparison.currentRevision! }));
        expect((await revise(admin, correction(proposal, refs))).preflight.allowed).toBe(true);
    });

    it("invalidates previous approvals and requires every named human to approve the correction", async () => {
        const { proposal, related } = await fixture();
        await approve(editor, proposal);
        await advance(related.recordId);
        await expect(approve(admin, proposal)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const refs = (await check(proposal)).comparisons.map(comparison => ({ recordId: comparison.recordId, revision: comparison.currentRevision! }));
        const revised = await revise(admin, correction(proposal, refs));
        expect(revised.carriedVotes).toBeUndefined();
        expect(revised.approvers).toEqual(proposal.approvers);
        expect(revised.policy_revision).toBe(proposal.policy_revision);
        await expect(approve({ ...admin, serviceId: "synthetic-agent" }, revised)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(approve(editor, proposal)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        await approve(admin, revised);
        expect((await readContext(admin, { area: "review", id: proposal.id }))[0].state).toBe("open");
        await approve(editor, revised);
        expect((await readContext(admin, { area: "review", id: proposal.id }))[0].state).toBe("applied");
        const notices = (await database().query("SELECT data FROM pact.events WHERE operation='decision.review' AND data->>'proposalId'=$1 ORDER BY seq", [proposal.id])).rows;
        expect(notices.at(-1)!.data.notify).toContain(editor.userId);
    });

    it("still refuses a duplicate subject even with current comparisons", async () => {
        const { proposal, related } = await fixture();
        const result = await preflight(admin, { documentMode: "new", title: related.title, body: proposal.body, baseRevision: 0, ...proposal.document_justification });
        expect(result.allowed).toBe(false);
        expect(result.findings).toContainEqual(expect.objectContaining({ code: "duplicate-subject" }));
    });

    const reportFrom = (brief: Awaited<ReturnType<typeof reviewBrief>>) => ({
        proposalId: brief.proposal.id, expectedRevision: brief.proposal.revision,
        summary: "The proposal describes a design. The related rules describe obligations.",
        recommendation: "Keep the design and rules as separate documents, then review the design wording.", humanChoices: [],
        comparisons: brief.documents.map(document => ({ reference: document.reference, outcome: "separate" as const, explanation: "Read the complete wording; the design and operational obligations cover separate subjects." })),
        idempotencyKey: id(),
    });

    it("prepares a complete review bundle and saves attributed recommendations without editing or approving policy", async () => {
        const { proposal, related } = await fixture();
        await advance(related.recordId);
        const brief = await reviewBrief(reader, { proposalId: proposal.id });
        expect(brief.proposal.body).toBe(proposal.body);
        expect(brief.evidence[0].body).toBe(proposal.body);
        expect(brief.documents.find(document => document.recordId === related.recordId)).toMatchObject({ currentBody: "A later synthetic revision.", previousBody: related.body });
        const input = reportFrom(brief);
        await expect(reviewReport(reader, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
        const report = await reviewReport({ ...editor, agentId: id() }, input);
        expect(report).toMatchObject({ current: true, ready: true, used: false, actor: expect.stringMatching(/^agent:/) });
        expect((await reviewReport({ ...editor, agentId: report!.actor.slice(6) }, input))!.id).toBe(report!.id);
        const [unchanged] = await readContext(reader, { area: "review", id: proposal.id });
        expect(unchanged.prepared_review.id).toBe(report!.id);
        expect(unchanged.revision).toBe(proposal.revision);
        expect(unchanged.body).toBe(proposal.body);
        expect(unchanged.votes).toHaveLength(0);
        expect(unchanged.preflight.allowed).toBe(false);
    });

    it("uses all prepared comparisons in one guarded revision and renews human review", async () => {
        const { proposal, related } = await fixture();
        await approve(editor, proposal);
        await advance(related.recordId);
        const report = (await reviewReport(editor, reportFrom(await reviewBrief(editor, { proposalId: proposal.id }))))!;
        const input = { ...correction(proposal, preparedReferences(report)), reviewReportId: report.id };
        await expect(revise(editor, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(revise(admin, { ...input, body: `${proposal.body}\nAnother change.`, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const revised = await revise(admin, input);
        expect(revised.preflight.allowed).toBe(true);
        expect(revised.body).toBe(proposal.body);
        expect(revised.carriedVotes).toBeUndefined();
        const [read] = await readContext(admin, { area: "review", id: proposal.id });
        expect(read.prepared_review).toMatchObject({ id: report.id, current: true, used: true });
        expect(read.state).toBe("open");
        expect(read.votes.filter((v: { revision: number }) => v.revision === revised.revision)).toHaveLength(0);
    });

    it("keeps contradictions and human choices unresolved and rejects incomplete or stale reports", async () => {
        const { proposal, related } = await fixture();
        const brief = await reviewBrief(admin, { proposalId: proposal.id });
        const input = reportFrom(brief);
        await expect(reviewReport(editor, { ...input, comparisons: [] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(reviewReport(editor, { ...input, comparisons: input.comparisons.map(item => ({ ...item, outcome: "remove" })) })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const disputed = { ...input, comparisons: input.comparisons.map(item => ({ ...item, outcome: "conflict" })), humanChoices: ["Choose which operational obligation should govern."], idempotencyKey: id() };
        const report = (await reviewReport(editor, disputed))!;
        expect(report.ready).toBe(false);
        await expect(revise(admin, { ...correction(proposal, preparedReferences(report)), reviewReportId: report.id })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        await advance(related.recordId);
        await expect(reviewReport(editor, { ...input, idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const [read] = await readContext(reader, { area: "review", id: proposal.id });
        expect(read.prepared_review.current).toBe(false);
        expect(read.prepared_review.staleReasons.join(" ")).toContain(related.title);
    });

    it("invalidates a prepared brief when a new related document appears or the proposal changes", async () => {
        const { proposal, topic } = await fixture();
        const report = (await reviewReport(editor, reportFrom(await reviewBrief(editor, { proposalId: proposal.id }))))!;
        const additional = await master(`${topic} Operations`);
        const [read] = await readContext(admin, { area: "review", id: proposal.id });
        expect(read.prepared_review).toMatchObject({ current: false, ready: false });
        expect(read.prepared_review.staleReasons.join(" ")).toContain(additional.title);
        await expect(revise(admin, { ...correction(proposal, preparedReferences(report)), reviewReportId: report.id })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const nextReport = reportFrom(await reviewBrief(admin, { proposalId: proposal.id }));
        await database().query("UPDATE pact.proposals SET revision=revision+1 WHERE id=$1", [proposal.id]);
        await expect(reviewReport(editor, nextReport)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    });

    it("enforces live read, write and documentation grants on preparation keys and rejects revoked credentials", async () => {
        const { proposal } = await fixture();
        const keyId = id();
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id) VALUES('Synthetic review preparer',$1,'synthetic-unusable',$2) RETURNING id", [keyId, editor.userId])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:read')", [key.id]);
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')", [key.id]);
        const actor: Actor = { ...editor, keyId, scopes: ["wiki:read", "wiki:write"], sectionScopes: ["documentation"] };
        const input = reportFrom(await reviewBrief(actor, { proposalId: proposal.id }));
        await expect(reviewReport(actor, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(2,$1,'wiki:write')", [key.id]);
        expect(await reviewReport(actor, input)).toMatchObject({ actor: `key:${keyId}:${editor.userId}` });
        await database().query("DELETE FROM api_keys_scopes WHERE parent_id=$1 AND value='wiki:read'", [key.id]);
        await expect(reviewBrief(actor, { proposalId: proposal.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(reviewReport(actor, { ...input, idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:read')", [key.id]);
        await database().query("DELETE FROM api_keys_section_scopes WHERE parent_id=$1", [key.id]);
        await expect(reviewBrief(actor, { proposalId: proposal.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(reviewReport(actor, { ...input, idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE id=$1", [key.id]);
        await expect(reviewBrief(actor, { proposalId: proposal.id })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await expect(reviewReport(actor, { ...input, idempotencyKey: id() })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    });

    it("returns exact readable changes, keeps archived history and allows readers to inspect without editing", async () => {
        const { proposal, related, obsolete } = await fixture();
        await advance(related.recordId);
        const read = await comparison(reader, { recordId: related.recordId, saved: { recordId: related.recordId, revision: 1 } });
        expect(read.currentBody).toBe("A later synthetic revision.");
        expect(read.previousBody).toBe(related.body);
        expect(read.previousUnavailable).toBe(false);
        expect(read.comparison.currentRevision).toBe(2);
        await archive(admin, { recordId: obsolete.recordId, reason: "Synthetic obsolete reference", idempotencyKey: id() });
        expect((await comparison(reader, { recordId: obsolete.recordId })).comparison.status).toBe("archived");
        await expect(comparison(reader, { recordId: id() })).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(comparison(reader, { recordId: related.recordId, saved: { recordId: obsolete.recordId, revision: 1 } })).rejects.toThrow();
        await expect(revise(reader, correction(proposal, proposal.document_justification.comparedRecords))).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("invalidates comparisons after uploaded draft replacement and retains exact wording history, including legacy update audits", async () => {
        const { proposal, topic } = await fixture(editor);
        const input = { documentMode: "new", baseRevision: 0, title: `${topic} Handbook${id().replaceAll("-", "")}`, body: "Independent operating instructions.", newDocumentReason: "Operating instructions cover a different subject from the blueprint." };
        const refs = (await preflight(admin, input)).relatedMasters.map(comparisonReference);
        expect((await preflight(admin, { ...input, comparedRecords: refs })).allowed).toBe(true);
        const correction = { recordId: proposal.record_id, expectedRevision: 0, ...proposal.document_justification, replaceProposalId: proposal.id,
            rationale: proposal.rationale, provenance: { originPath: "synthetic/replaced-draft.md", type: "test", conversionMethod: "Synthetic wording" }, idempotencyKey: id() };
        const replaced = await update(editor, { ...correction, body: `${proposal.body}\n\nAn updated design constraint.` });
        const changed = await preflight(admin, { ...input, comparedRecords: refs });
        expect(changed.findings).toContainEqual(expect.objectContaining({ code: "stale-comparison", comparison: expect.objectContaining({ pending: expect.objectContaining({ revision: 2, wordingRevision: 2 }) }) }));
        const saved = refs.find(ref => ref.recordId === proposal.record_id)!;
        const read = await comparison(admin, { recordId: proposal.record_id, saved });
        expect(read.previousBody).toBe(proposal.body);
        expect(read.currentBody).toBe(replaced.body);
        const renewed = changed.relatedMasters.map(comparisonReference);
        await update(editor, { ...correction, body: replaced.body, idempotencyKey: id() });
        expect((await preflight(admin, { ...input, comparedRecords: renewed })).allowed).toBe(true);
        // Older update audits retained only the replaced revision, without full before/after text.
        await database().query("UPDATE pact.context_activity SET data=data-'before'-'after' WHERE proposal_id=$1 AND operation='context.update' AND data->'after'->>'revision'='2'", [proposal.id]);
        expect((await preflight(admin, { ...input, comparedRecords: refs })).findings).toContainEqual(expect.objectContaining({ code: "stale-comparison" }));
        expect((await preflight(admin, { ...input, comparedRecords: renewed })).allowed).toBe(true);
    });

    it("pins pending wording, rejects revision-zero attestations and detects changed draft wording without comparison renewal loops", async () => {
        const { proposal, topic } = await fixture();
        const title = `${topic} Handbook${id().replaceAll("-", "")}`, body = `# ${title}\n\nA separate synthetic operating handbook.`;
        const source = await capture(admin, { title, body, duplicate: "new-source", provenance: { originPath: "synthetic/pending-comparison.md", type: "test", conversionMethod: "Synthetic text" }, idempotencyKey: id() });
        const newDocumentReason = "This handbook describes operations rather than the separate design.";
        const checked = await preflight(admin, { documentMode: "new", baseRevision: 0, title, body, newDocumentReason });
        const pending = await propose(admin, { documentMode: "new", baseRevision: 0, title, body, slug: `pending-${id()}`, newDocumentReason,
            comparedRecords: checked.relatedMasters.map(comparisonReference), sources: [{ sourceId: source.id, revision: 1 }], rationale: "Synthetic evidence for another subject.",
            kind: "ordinary", approvers: [admin.userId, editor.userId], owner: admin.userId, nextAction: "Prepare human review", reviewOn: null, idempotencyKey: id() });
        const legacy = [...proposal.document_justification.comparedRecords, { recordId: pending.record_id, revision: 0 }];
        await expect(revise(admin, correction(proposal, legacy))).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const result = await check(proposal);
        const peer = result.comparisons.find(row => row.recordId === pending.record_id)!;
        expect(peer.pending).toMatchObject({ id: pending.id, revision: 1, wordingRevision: 1 });
        const pins = result.comparisons.map(row => comparisonReference({ recordId: row.recordId, revision: row.currentRevision!, pending: row.pending }));
        const renewed = await revise(admin, correction(proposal, pins));
        // Comparison-only corrections on one case do not require endless reciprocal corrections on the other.
        expect((await check(pending)).allowed).toBe(true);
        const changed = await revise(admin, { ...correction(pending, pending.document_justification.comparedRecords), body: `${body}\n\nA changed operating expectation.` });
        const after = await check(renewed);
        expect(after.findings).toContainEqual(expect.objectContaining({ code: "stale-comparison", comparison: expect.objectContaining({ pending: expect.objectContaining({ revision: changed.revision, wordingRevision: changed.revision }) }) }));
        await expect(approve(admin, renewed)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const reference = renewed.document_justification.comparedRecords.find((ref: { recordId: string }) => ref.recordId === pending.record_id);
        const read = await comparison(admin, { recordId: pending.record_id, saved: reference });
        expect(read.currentBody).toBe(changed.body);
        expect(read.previousBody).toBe(body);
        const nextPins = after.comparisons.map(row => ({ ...comparisonReference({ recordId: row.recordId, revision: row.currentRevision!, pending: row.pending }), explanation: "Read the changed wording; the subjects remain separate." }));
        const corrected = await revise(admin, correction(renewed, nextPins));
        expect(corrected.preflight.allowed).toBe(true);
        expect(corrected.body).toBe(proposal.body);
        expect(corrected.document_justification.comparedRecords).toEqual(nextPins);
        expect((await check(changed)).allowed).toBe(true);
    });
});
