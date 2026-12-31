import { comparisonReference } from "../../src/lib/document-comparisons";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { Pool } from "pg";
import { personName, type Member, type Proposal } from "../../src/components/pact/people";
import type { DocumentPreflight } from "../../src/modules/context/preflight";
import type { Board } from "../../src/modules/tasks/service";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password || !process.env.PACT_TEST_DATABASE_URL, "Use an isolated seeded synthetic database");
let pool: Pool;
test.beforeAll(() => {
    const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
    if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test") || process.env.PACT_SYNTHETIC_FIXTURE !== "true") throw new Error("Use an isolated local synthetic *_test database");
    pool = new Pool({ connectionString: uri.toString() });
});
test.afterAll(async () => { await pool?.end(); });

async function login(page: Page, role: "admin" | "editor" | "reader") {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(`${role}@synthetic.invalid`);
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
}
async function call<T>(page: Page, operation: string, input: unknown = {}): Promise<T> {
    const response = await page.request.post("/api/pact", { headers: { Origin: new URL(page.url()).origin }, data: { operation, input } });
    const result = await response.json();
    expect(response.ok(), JSON.stringify(result)).toBe(true);
    return result.data;
}
async function master(page: Page, title: string) {
    const body = `# ${title}\n\n## Rules\nSynthetic comparison wording.\n\n## Limits\nKeep the remaining sections.\n\n## Evidence\nThis is a synthetic fixture only.`;
    const newDocumentReason = "Independent synthetic comparison fixture.";
    const checked = await call<DocumentPreflight>(page, "context.preflight", { documentMode: "new", baseRevision: 0, title, body, newDocumentReason });
    const captured = await call<{ document: { id: string } }>(page, "context.capture", { title, body, newDocumentReason, duplicate: "new-source", createDocument: true,
        comparedRecords: checked.relatedMasters.map(comparisonReference),
        provenance: { originPath: "synthetic/browser-comparisons.md", type: "test", conversionMethod: "Synthetic text" }, idempotencyKey: crypto.randomUUID() });
    return { recordId: captured.document.id, title };
}
async function advance(recordId: string) {
    // Fixture-only revisions retain promoted classification and create no approval receipts.
    await pool.query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) SELECT id,revision+1,'Synthetic current wording at revision '||(revision+1), '[]','promoted' FROM pact.records WHERE id=$1", [recordId]);
    await pool.query("UPDATE pact.records SET revision=revision+1 WHERE id=$1", [recordId]);
}
async function fixture(page: Page, draft = false) {
    await login(page, "admin");
    const topic = `Topic${crypto.randomUUID().replaceAll("-", "")}`;
    const related = await master(page, `${topic} Rules`);
    const members = await call<Member[]>(page, "members.list");
    const admin = members.find(member => member.email === "admin@synthetic.invalid")!.id;
    const editor = members.find(member => member.email === "editor@synthetic.invalid")!.id;
    const title = `${topic} Blueprint${crypto.randomUUID().replaceAll("-", "")}`, body = `# ${title}\n\nKeep this exact proposed wording.\n\n## Details\nThe blueprint describes an independent design.`;
    const source = await call<{ id: string }>(page, "context.capture", { title, body, duplicate: "new-source", provenance: { originPath: "synthetic/browser-comparisons.md", type: "test", conversionMethod: "Synthetic text" }, idempotencyKey: crypto.randomUUID() });
    const newDocumentReason = "The rules describe obligations; this distinct blueprint describes the design.";
    const checked = await call<DocumentPreflight>(page, "context.preflight", { documentMode: "new", title, body, baseRevision: 0, newDocumentReason });
    if (draft) await login(page, "editor");
    const { id } = await call<{ id: string }>(page, "context.propose", { documentMode: "new", title, body, baseRevision: 0, slug: `comparison-${crypto.randomUUID()}`,
        newDocumentReason, comparedRecords: checked.relatedMasters.map(comparisonReference),
        sources: [{ sourceId: source.id, revision: 1 }], kind: "ordinary", owner: draft ? editor : admin, approvers: draft ? [] : [admin, editor],
        rationale: "Keep the evidence rationale separate from the wording.", applicability: { scope: "prototype", components: ["Comparison fixture"] }, nextAction: "Read before approval", reviewOn: null, idempotencyKey: crypto.randomUUID() });
    const [proposal] = await call<Proposal[]>(page, "context.read", { area: "review", id });
    return { proposal, related, topic, members };
}
async function manualReview(page: Page) {
    const details = page.locator(".manual-document-review");
    if (!await details.evaluate(element => (element as HTMLDetailsElement).open)) await details.getByText("Review documents yourself", { exact: true }).click();
}
async function submitBrief(page: Page, proposal: Proposal, humanChoices: string[] = []) {
    const brief = await call<{ proposal: Proposal; documents: { reference: { recordId: string; revision: number; proposalId?: string; proposalRevision?: number } }[] }>(page, "context.review_brief", { proposalId: proposal.id });
    return call(page, "context.review_report", { proposalId: proposal.id, expectedRevision: brief.proposal.revision,
        summary: "The blueprint describes the design. The related rules govern operational obligations.",
        recommendation: humanChoices.length ? "Resolve the operational contradiction before approving this proposal." : "Keep the blueprint separate and review its proposed design instructions.", humanChoices,
        comparisons: brief.documents.map(document => ({ reference: document.reference, outcome: humanChoices.length ? "conflict" : "separate",
            explanation: humanChoices.length ? "The two drafts propose different operational obligations." : "The design instructions cover a separate subject from the operational rules." })), idempotencyKey: crypto.randomUUID() });
}
async function confirmCurrent(page: Page, recovery: Locator, record: { recordId: string; title: string }, revision: number) {
    const row = recovery.locator(`[data-comparison-id="${record.recordId}"]`);
    await expect(row.getByRole("checkbox")).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Confirm separate subject" })).toHaveCount(0);
    const link = row.getByRole("link", { name: "Read current document", exact: true });
    await expect(link).toHaveAttribute("href", `/knowledge?id=${record.recordId}&revision=${revision}`);
    await row.getByRole("button", { name: /Review document/ }).click();
    await expect(row.getByRole("region", { name: "Document wording for subject comparison" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Confirm separate subject" })).toBeEnabled();
    await row.getByRole("button", { name: "Confirm separate subject" }).click();
    await expect(row).toContainText("Comparison is current.");
}

test("comparison recovery identifies every document, removes obsolete references and renews human review", async ({ page }) => {
    const { proposal, related, topic } = await fixture(page);
    await page.goto(`/decisions?id=${proposal.id}`);
    await page.getByRole("button", { name: "I approve", exact: true }).click();
    await expect(page.getByText("1 of 2 agreed.", { exact: false })).toBeVisible();
    const archived = await master(page, `Old${crypto.randomUUID().replaceAll("-", "")} Reference`);
    await call(page, "context.archive", { recordId: archived.recordId, reason: "Synthetic obsolete reference", idempotencyKey: crypto.randomUUID() });
    const obsolete = await master(page, `Extra${crypto.randomUUID().replaceAll("-", "")} Reference`);
    const unavailable = crypto.randomUUID();
    const justification = { ...proposal.document_justification, comparedRecords: [...proposal.document_justification!.comparedRecords!, { recordId: archived.recordId, revision: 1 }, { recordId: unavailable, revision: 7 }, { recordId: obsolete.recordId, revision: 1 }] };
    await pool.query("UPDATE pact.proposals SET document_justification=$2 WHERE id=$1", [proposal.id, JSON.stringify(justification)]);
    await advance(related.recordId);
    const newlyRequired = await master(page, `${topic} Operations`);
    await page.reload();
    const warnings = page.locator(".manual-document-review [data-finding-key]");
    await expect(warnings).toHaveCount(4);
    const keys = await warnings.evaluateAll(elements => elements.map(element => element.getAttribute("data-finding-key")));
    expect(new Set(keys).size).toBe(4);
    await expect(page.locator(".manual-document-review")).toContainText(related.title);
    await expect(page.locator(".manual-document-review")).toContainText(archived.title);
    await expect(page.locator(".manual-document-review")).toContainText(unavailable);
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes", exact: true }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    const save = recovery.getByRole("button", { name: "Save document review" });
    await expect(save).toBeDisabled();
    await expect(recovery).toContainText("Saved comparison revision 1. Current revision 2.");
    await expect(recovery).toContainText("Archived at revision 1.");
    await expect(recovery).toContainText("Saved comparison revision 7. The document is unavailable.");
    await confirmCurrent(page, recovery, related, 2);
    await recovery.getByRole("button", { name: "Recheck documents", exact: true }).click();
    await expect(recovery).toContainText("Saved comparison revision 1. Current revision 2.");
    await confirmCurrent(page, recovery, newlyRequired, 1);
    const requiredRow = recovery.locator(`[data-comparison-id="${related.recordId}"]`);
    await expect(requiredRow.getByRole("button", { name: /Stop using/ })).toHaveCount(0);
    await recovery.getByRole("button", { name: `Stop using reference to ${archived.title}`, exact: true }).click();
    await recovery.getByRole("button", { name: `Stop using reference to Unavailable document`, exact: true }).click();
    await recovery.getByText(/^Already current and additional references/).click();
    await recovery.getByRole("button", { name: `Stop using reference to ${obsolete.title}`, exact: true }).click();
    await expect(save).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await save.click();
    await expect(recovery).toHaveCount(0);
    await expect(page.getByText("Document review needed before approval.")).toHaveCount(0);
    await expect(page.getByText("0 of 2 agreed.", { exact: false })).toBeVisible();
    const [revised] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    for (const field of ["body", "sources", "applicability", "rationale", "owner", "next_action", "review_on", "approvers", "policy_revision"] as const) expect(revised[field]).toEqual(proposal[field]);
    expect(revised.document_justification?.newDocumentReason).toBe(proposal.document_justification?.newDocumentReason);
    expect(revised.document_justification?.comparedRecords).toEqual(expect.arrayContaining([{ recordId: related.recordId, revision: 2 }, { recordId: newlyRequired.recordId, revision: 1 }]));
    expect(revised.document_justification?.comparedRecords).toHaveLength(2);
    expect(revised.votes.some(vote => vote.revision === proposal.revision && vote.decision === "approve")).toBe(true);
});

test("a draft facilitator renews comparisons and the decision stays a draft", async ({ page }) => {
    const { proposal, related } = await fixture(page, true);
    await advance(related.recordId);
    await page.goto(`/decisions?id=${proposal.id}`);
    await expect(page.getByText("Rewrite, defer or reject", { exact: true })).toBeVisible();
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes", exact: true }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    await confirmCurrent(page, recovery, related, 2);
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery).toHaveCount(0);
    const [revised] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    expect(revised.state).toBe("draft");
    expect(revised.approvers).toEqual([]);
    await expect(page.getByRole("button", { name: "I approve", exact: true })).toHaveCount(0);
});

test("other editors and readers see the resolver and cannot edit comparisons or wording", async ({ page }) => {
    const { proposal, related, members } = await fixture(page);
    await advance(related.recordId);
    for (const role of ["editor", "reader"] as const) {
        await login(page, role);
        await page.goto(`/decisions?id=${proposal.id}`);
        await expect(page.locator(".review-stale")).toContainText(`The facilitator, ${personName({ members, agents: [] }, proposal.owner)}, or an administrator saves the prepared comparison evidence`);
        await expect(page.getByRole("button", { name: "Review document changes", exact: true })).toHaveCount(0);
        await expect(page.getByText("Rewrite, defer or reject", { exact: true })).toHaveCount(0);
    }
    const readerId = (await pool.query("SELECT id FROM users WHERE email='reader@synthetic.invalid'")).rows[0].id;
    await pool.query("UPDATE pact.proposals SET owner=$2 WHERE id=$1", [proposal.id, String(readerId)]);
    await page.reload();
    await expect(page.locator(".review-stale")).toContainText(`The facilitator, ${personName({ members, agents: [] }, String(readerId))}, or an administrator saves the prepared comparison evidence`);
    await expect(page.getByRole("button", { name: "Review document changes", exact: true })).toHaveCount(0);
    await login(page, "admin");
    await page.goto(`/decisions?id=${proposal.id}`);
    await manualReview(page);
    await expect(page.getByRole("button", { name: "Review document changes", exact: true })).toBeVisible();
});

test("a document changing during save names the new revision and permits another review", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    await advance(related.recordId);
    await page.goto(`/decisions?id=${proposal.id}`);
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes", exact: true }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    await confirmCurrent(page, recovery, related, 2);
    let raced = false;
    await page.route("**/api/pact", async route => {
        if (route.request().postDataJSON()?.operation === "context.revise" && !raced) { raced = true; await advance(related.recordId); }
        await route.continue();
    });
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery.getByRole("alert")).toContainText("A document changed while saving.");
    await expect(recovery).toContainText("Current revision 3.");
    await expect(recovery.getByRole("button", { name: "Save document review" })).toBeDisabled();
    expect((await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id }))[0].revision).toBe(proposal.revision);
    await confirmCurrent(page, recovery, related, 3);
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery).toHaveCount(0);
    const [revised] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    expect(revised.document_justification?.comparedRecords).toContainEqual({ recordId: related.recordId, revision: 3 });
    expect(revised.body).toBe(proposal.body);
});

test("the final recheck discovers a new required comparison before attempting to save", async ({ page }) => {
    const { proposal, related, topic } = await fixture(page);
    await advance(related.recordId);
    await page.goto(`/decisions?id=${proposal.id}`);
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes", exact: true }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    await confirmCurrent(page, recovery, related, 2);
    const added = await master(page, `${topic} Operations`);
    let writes = 0;
    page.on("request", request => { if (request.url().endsWith("/api/pact") && request.postDataJSON()?.operation === "context.revise") writes++; });
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery.getByRole("alert")).toContainText("Documents need another review.");
    await expect(recovery).toContainText(added.title);
    expect(writes).toBe(0);
    await confirmCurrent(page, recovery, added, 1);
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery).toHaveCount(0);
    expect(writes).toBe(1);
});

test("a concurrent decision correction requires a refresh and preserves the newer wording", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    await advance(related.recordId);
    await page.goto(`/decisions?id=${proposal.id}`);
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes", exact: true }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    await confirmCurrent(page, recovery, related, 2);
    const newerBody = `${proposal.body}\n\nKeep the concurrent author's correction.`;
    await pool.query("UPDATE pact.proposals SET body=$2,revision=revision+1 WHERE id=$1", [proposal.id, newerBody]);
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery.getByRole("alert")).toContainText("This decision changed while you were reviewing.");
    await expect(recovery.getByRole("button", { name: "Save document review" })).toBeDisabled();
    await recovery.getByRole("button", { name: "Refresh decision" }).click();
    await expect(recovery.getByRole("alert")).toHaveCount(0);
    await confirmCurrent(page, recovery, related, 2);
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery).toHaveCount(0);
    expect((await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id }))[0].body).toBe(newerBody);
});

test("pending first wording is readable and renewed at its exact decision revision", async ({ page }) => {
    const { proposal, topic, members } = await fixture(page);
    const title = `${topic} Handbook${crypto.randomUUID().replaceAll("-", "")}`, body = `# ${title}\n\nA separate, readable pending handbook.`;
    const source = await call<{ id: string }>(page, "context.capture", { title, body, duplicate: "new-source", provenance: { originPath: "synthetic/pending-browser.md", type: "test", conversionMethod: "Synthetic text" }, idempotencyKey: crypto.randomUUID() });
    const newDocumentReason = "The handbook describes operations; the blueprint defines an independent design.";
    const checked = await call<DocumentPreflight>(page, "context.preflight", { documentMode: "new", title, body, baseRevision: 0, newDocumentReason });
    const peer = await call<Proposal>(page, "context.propose", { documentMode: "new", title, body, baseRevision: 0, slug: `handbook-${crypto.randomUUID()}`,
        newDocumentReason, comparedRecords: checked.relatedMasters.map(comparisonReference), sources: [{ sourceId: source.id, revision: 1 }], kind: "ordinary", owner: proposal.owner,
        approvers: [proposal.owner, members.find(member => member.email === "editor@synthetic.invalid")!.id], rationale: "Synthetic evidence for separate operations.", nextAction: "Prepare review", reviewOn: null, idempotencyKey: crypto.randomUUID() });
    await page.goto(`/decisions?id=${proposal.id}`);
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes", exact: true }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    const row = recovery.locator(`[data-comparison-id="${peer.record_id}"]`);
    await expect(row).toContainText(`Pending decision ${peer.decision_key}, revision 1.`);
    await expect(row.getByRole("link", { name: "Open pending decision" })).toHaveAttribute("href", `/decisions?id=${peer.id}`);
    await row.getByRole("button", { name: "Review document", exact: true }).click();
    await expect(row).toContainText("A separate, readable pending handbook.");
    await row.getByLabel("Comparison result, optional").fill("The handbook covers operations, separately from this design.");
    await row.getByRole("button", { name: "Confirm separate subject" }).click();
    let raced = false;
    await page.route("**/api/pact", async route => {
        if (route.request().postDataJSON()?.operation === "context.revise" && !raced) {
            raced = true;
            await call(page, "context.revise", { proposalId: peer.id, expectedRevision: peer.revision, baseRevision: 0, body: `${body}\n\nA newer operating expectation.`,
                ...peer.document_justification, sources: peer.sources, owner: peer.owner, nextAction: peer.next_action, reviewOn: peer.review_on, reason: "Synthetic concurrent pending wording", idempotencyKey: crypto.randomUUID() });
        }
        await route.continue();
    });
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery.getByRole("alert")).toContainText("A document changed while saving.");
    await expect(row).toContainText(`Pending decision ${peer.decision_key}, revision 2.`);
    await expect(row.getByRole("button", { name: "Confirm separate subject" })).toHaveCount(0);
    await row.getByRole("button", { name: "Review document", exact: true }).click();
    await expect(row).toContainText("A newer operating expectation.");
    await row.getByLabel("Comparison result, optional").fill("Read the new operating expectation; the subjects remain separate.");
    await row.getByRole("button", { name: "Confirm separate subject" }).click();
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery).toHaveCount(0);
    const [saved] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    expect(saved.document_justification?.comparedRecords).toContainEqual({ recordId: peer.record_id, revision: 0, proposalId: peer.id, proposalRevision: 2, explanation: "Read the new operating expectation; the subjects remain separate." });
    expect(saved.body).toBe(proposal.body);
});

test("an assigned preparation task is nonblocking and visible to readers without approving the decision", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    const agent = await call<{ id: string }>(page, "agents.save", { handle: `review-${crypto.randomUUID().slice(0, 8)}`, name: "Synthetic document reviewer", sponsorUserId: proposal.owner, idempotencyKey: crypto.randomUUID() });
    const board = await call<Board>(page, "boards.create", { key: `PR${crypto.randomUUID().slice(0, 8).toUpperCase()}`, name: "Synthetic review preparation", timezone: "UTC", idempotencyKey: crypto.randomUUID() });
    const active = board.definition.statuses.find(status => status.category === "active")!;
    await call(page, "boards.configure", { boardId: board.id, expectedSchemaVersion: board.schema_version, definition: { ...board.definition,
        statuses: [...board.definition.statuses.map(status => ["backlog", "active"].includes(status.category) ? { ...status, retired: true } : status), { ...active, id: "preparation-ready", label: "Ready to prepare", retired: false }] }, idempotencyKey: crypto.randomUUID() });
    await advance(related.recordId);
    await page.goto(`/decisions?id=${proposal.id}`);
    await page.getByRole("button", { name: "Assign preparation task" }).click();
    const request = page.getByRole("region", { name: "Request document review preparation" });
    await expect(request).toContainText("Choose who will prepare the review");
    await expect(request.getByRole("button", { name: "Create preparation task" })).toBeDisabled();
    await request.getByLabel("Preparation board").selectOption(board.id);
    await request.getByLabel("Preparation assignee").selectOption(agent.id);
    await request.getByRole("button", { name: "Create preparation task" }).click();
    await expect(page.locator(".review-preparation")).toContainText("Preparation requested.");
    const [unchanged] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    const tasks = unchanged.tasks?.filter(task => task.title.startsWith("Prepare decision review")) ?? [];
    expect(tasks).toHaveLength(1);
    expect(tasks[0].assigneeId).toBe(agent.id);
    expect(tasks[0].blocking).toBe(false);
    expect(tasks[0].statusId).not.toBe("waiting-on-decision");
    expect(tasks[0].statusId).toBe("preparation-ready");
    expect(unchanged.revision).toBe(proposal.revision);
    expect(unchanged.state).toBe("open");
    expect(unchanged.votes).toHaveLength(0);
    await login(page, "reader");
    await page.goto(`/decisions?id=${proposal.id}`);
    await expect(page.locator(".review-preparation")).toContainText("Synthetic document reviewer (agent)");
    await expect(page.locator(".review-preparation")).toContainText(tasks[0].task_key);
    await expect(page.getByRole("button", { name: "Assign preparation task" })).toHaveCount(0);
});

test("a changed document or failed read cannot unlock confirmation and offers recheck and retry", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    await advance(related.recordId);
    await page.goto(`/decisions?id=${proposal.id}`);
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes" }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    const row = recovery.locator(`[data-comparison-id="${related.recordId}"]`);
    let reads = 0;
    await page.route("**/api/pact", async route => {
        if (route.request().postDataJSON()?.operation === "context.comparison") {
            reads++;
            if (reads === 1) { await route.fulfill({ status: 503, json: { error: { code: "DEPENDENCY_UNAVAILABLE", message: "Synthetic read failure. Review again." } } }); return; }
            if (reads === 2) await advance(related.recordId);
        }
        await route.continue();
    });
    await row.getByRole("button", { name: "Review document", exact: true }).click();
    await expect(row.getByRole("alert")).toContainText("Synthetic read failure.");
    await expect(row.getByRole("button", { name: "Confirm separate subject" })).toHaveCount(0);
    await row.getByRole("button", { name: "Review document again", exact: true }).click();
    await expect(row.getByRole("alert")).toContainText("This document changed again.");
    await expect(row.getByRole("button", { name: "Confirm separate subject" })).toHaveCount(0);
    await row.getByRole("button", { name: "Recheck documents", exact: true }).click();
    await expect(row).toContainText("Current revision 3.");
    await confirmCurrent(page, recovery, related, 3);
    await recovery.getByRole("button", { name: "Save document review" }).click();
    await expect(recovery).toHaveCount(0);
});

test("wording corrections open the editor and retain completed comparisons", async ({ page }) => {
    const { proposal, related, topic } = await fixture(page);
    await advance(related.recordId);
    const another = await master(page, `${topic} Operations`);
    await page.goto(`/decisions?id=${proposal.id}`);
    await manualReview(page);    await page.getByRole("button", { name: "Review document changes" }).click();
    const recovery = page.getByRole("region", { name: "Review related documents" });
    await confirmCurrent(page, recovery, related, 2);
    const row = recovery.locator(`[data-comparison-id="${another.recordId}"]`);
    await row.getByRole("button", { name: "Review document", exact: true }).click();
    await row.getByRole("button", { name: "Edit proposed wording" }).click();
    await expect(recovery).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Revised wording", exact: true })).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Revised wording", exact: true })).toHaveValue(proposal.body);
    await page.getByRole("button", { name: "Review line changes", exact: true }).click();
    const confirmed = page.locator(`[data-comparison-id="${related.recordId}"]`);
    await expect(confirmed).toContainText("Comparison is current.");
    expect((await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id }))[0].revision).toBe(proposal.revision);
    const editor = page.getByRole("region", { name: "Review proposed document changes" });
    await confirmCurrent(page, editor, another, 1);
    await page.getByRole("textbox", { name: "Reason, recorded with whatever you do here", exact: true }).fill("Prepared the comparisons before submitting revised wording.");
    await page.getByRole("button", { name: "Review line changes", exact: true }).click();
    await page.getByRole("button", { name: "Submit revised wording", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Revised wording", exact: true })).not.toBeVisible();
    const [saved] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    expect(saved.revision).toBe(proposal.revision + 1);
    expect(saved.document_justification?.comparedRecords).toEqual(expect.arrayContaining([{ recordId: related.recordId, revision: 2 }, { recordId: another.recordId, revision: 1 }]));
    await page.getByText("Rewrite, defer or reject", { exact: true }).click();
    await page.getByRole("button", { name: "Review line changes", exact: true }).click();
    await expect(page.locator(`[data-comparison-id="${another.recordId}"]`)).toContainText("Comparison is current.");
});

test("local agent handoff replaces the default comparison checklist without changing the decision", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    await advance(related.recordId);
    await page.goto(`/decisions?id=${proposal.id}`);
    const preparation = page.getByRole("region", { name: "Agent review brief" });
    await expect(preparation.getByRole("heading", { name: "Ask your agent to prepare this review" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Review document changes", exact: true })).not.toBeVisible();
    await preparation.getByRole("button", { name: "Copy agent instructions" }).click();
    const request = preparation.getByRole("textbox", { name: "Agent instructions" });
    await expect(request).toHaveValue(new RegExp(`proposalId.*${proposal.id}`));
    await expect(request).toHaveValue(/context\.review_brief/);
    await expect(request).toHaveValue(/context\.review_report/);
    const [unchanged] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    expect(unchanged.revision).toBe(proposal.revision);
    expect(unchanged.prepared_review).toBeNull();
    expect(unchanged.votes).toHaveLength(0);
});

test("a readable brief renews all prepared comparisons together while retaining human approval", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    await page.goto(`/decisions?id=${proposal.id}`);
    await page.getByRole("button", { name: "I approve", exact: true }).click();
    await advance(related.recordId);
    await submitBrief(page, proposal);
    await page.reload();
    const preparation = page.getByRole("region", { name: "Agent review brief" });
    await expect(preparation).toContainText("The blueprint describes the design.");
    await expect(preparation).toContainText("Keep the blueprint separate");
    await preparation.getByRole("button", { name: "Use prepared review" }).click();
    await expect(preparation).toContainText("Preparation saved.");
    const [saved] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    expect(saved.preflight?.allowed).toBe(true);
    expect(saved.revision).toBe(proposal.revision + 1);
    expect(saved.body).toBe(proposal.body);
    expect(saved.prepared_review).toMatchObject({ current: true, used: true });
    expect(saved.votes.filter(vote => vote.revision === saved.revision)).toHaveLength(0);
    await expect(page.getByRole("button", { name: "I approve", exact: true })).toBeEnabled();
});

test("human choices and changed evidence require an updated brief", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    await advance(related.recordId);
    await submitBrief(page, proposal, ["Choose which operational obligation should govern."]);
    await page.goto(`/decisions?id=${proposal.id}`);
    const preparation = page.getByRole("region", { name: "Agent review brief" });
    await expect(preparation).toContainText("Choices for you");
    await expect(preparation).toContainText("Choose which operational obligation should govern.");
    await expect(preparation.getByRole("button", { name: "Use prepared review" })).toHaveCount(0);
    await preparation.getByRole("button", { name: "Edit proposed wording" }).click();
    await expect(page.getByRole("textbox", { name: "Revised wording", exact: true })).toBeFocused();
    await advance(related.recordId);
    await page.reload();
    await expect(preparation).toContainText("Needs an updated brief.");
    await expect(preparation.getByRole("button", { name: "Ask agent to update brief" })).toBeEnabled();
    await expect(preparation.getByRole("button", { name: "Use prepared review" })).toHaveCount(0);
});

test("an evidence change during one-action preparation is rejected and can be refreshed", async ({ page }) => {
    const { proposal, related } = await fixture(page);
    await advance(related.recordId);
    await submitBrief(page, proposal);
    await page.goto(`/decisions?id=${proposal.id}`);
    let changed = false;
    await page.route("**/api/pact", async route => {
        if (!changed && route.request().postDataJSON()?.operation === "context.revise") { changed = true; await advance(related.recordId); }
        await route.continue();
    });
    const preparation = page.getByRole("region", { name: "Agent review brief" });
    await preparation.getByRole("button", { name: "Use prepared review" }).click();
    await expect(preparation.getByRole("alert")).toContainText("needs an update");
    await preparation.getByRole("button", { name: "Refresh brief" }).click();
    await expect(preparation).toContainText("Needs an updated brief.");
    const [unchanged] = await call<Proposal[]>(page, "context.read", { area: "review", id: proposal.id });
    expect(unchanged.revision).toBe(proposal.revision);
});
