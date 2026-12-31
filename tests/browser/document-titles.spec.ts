import { expect, test, type Page } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Use an isolated seeded synthetic database");
async function login(page: Page, role = "admin") {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(`${role}@synthetic.invalid`);
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
}
async function fixture(page: Page) {
    return page.evaluate(async () => {
        const call = async (operation: string, input: unknown) => {
            const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
            const result = await response.json(); if (!response.ok) throw new Error(JSON.stringify(result)); return result.data;
        };
        const name = `Numbers register ${crypto.randomUUID()}`, title = `${name} v1.3`, body = `# ${title}\n\nKeep the current numbers in this register.\nRetain the source of each number.\n`;
        const newDocumentReason = "An independent synthetic browser fixture.";
        const check = await call("context.preflight", { documentMode: "new", title, body, baseRevision: 0, newDocumentReason });
        const source = await call("context.capture", { title, body, provenance: { originPath: "synthetic/title-browser.md", type: "test", conversionMethod: "Synthetic text" }, duplicate: "new-source", createDocument: true, newDocumentReason,
            comparedRecords: check.relatedMasters.map((m: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: m.recordId, revision: m.revision, ...(m.pending ? { proposalId: m.pending.id, proposalRevision: m.pending.revision } : {}) })), idempotencyKey: crypto.randomUUID() });
        const document = source.document;
        const user = (await (await fetch("/api/users/me")).json()).user;
        const proposal = await call("context.propose", { documentMode: "amend", recordId: document.id, title, slug: document.slug, baseRevision: 1,
            changes: [{ startLine: 3, removed: ["Keep the current numbers in this register."], added: ["Keep the verified numbers in this register."] }],
            sources: [{ sourceId: source.id, revision: 1 }], kind: "ordinary", approvers: [String(user.id)], owner: String(user.id), nextAction: "Review synthetic wording", reviewOn: null, rationale: "The register requires verified numbers.", idempotencyKey: crypto.randomUUID() });
        return { recordId: document.id as string, slug: document.slug as string, proposalId: proposal.id as string, name, title, body };
    });
}
test("renames a document in the browser and keeps its decision, wording and revision links", async ({ page }) => {
    await login(page); const f = await fixture(page);
    const closed = await page.evaluate(async f => {
        const call = async (operation: string, input: unknown) => {
            const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
            const result = await response.json(); if (!response.ok) throw new Error(JSON.stringify(result)); return result.data;
        };
        const title = `${f.name} abandoned question`, body = "Retained synthetic first wording.";
        const source = await call("context.capture", { title, body, provenance: { originPath: "synthetic/closed-subject.md", type: "test", conversionMethod: "Synthetic text" }, duplicate: "new-source", idempotencyKey: crypto.randomUUID() });
        const check = await call("context.preflight", { documentMode: "new", title, body, baseRevision: 0, newDocumentReason: "A synthetic abandoned question" });
        const user = (await (await fetch("/api/users/me")).json()).user;
        const proposal = await call("context.propose", { documentMode: "new", title, slug: `closed-${crypto.randomUUID()}`, body, baseRevision: 0, newDocumentReason: "A synthetic abandoned question",
            comparedRecords: check.relatedMasters.map((m: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: m.recordId, revision: m.revision, ...(m.pending ? { proposalId: m.pending.id, proposalRevision: m.pending.revision } : {}) })),
            sources: [{ sourceId: source.id, revision: 1 }], kind: "ordinary", approvers: [String(user.id)], owner: String(user.id), nextAction: "Review", reviewOn: null, rationale: "Synthetic closure regression", idempotencyKey: crypto.randomUUID() });
        await call("context.state", { proposalId: proposal.id, expectedRevision: proposal.revision, state: "duplicate", reason: "The question is abandoned", reviewOn: null, nextAction: "Retain history", idempotencyKey: crypto.randomUUID() });
        return { recordId: proposal.record_id as string, proposalId: proposal.id as string };
    }, f);
    await page.goto(`/knowledge?id=${f.recordId}`);
    await page.getByText("Rename this document", { exact: true }).click();
    await page.getByLabel("Document title", { exact: true }).fill(f.name);
    const newTitle = f.name;
    await page.getByLabel("Document title", { exact: true }).fill(newTitle);
    const checked = page.waitForResponse(response => response.request().postDataJSON()?.operation === "context.rename_preflight");
    await page.getByRole("button", { name: "Check title", exact: true }).click();
    await checked;
    await expect(page.locator(".document-update:has(summary:text-is('Rename this document')) .document-preflight")).toBeAttached();
    const comparisons = page.locator(".document-update:has(summary:text-is('Rename this document')) .document-comparisons > ul > li");
    await expect(page.locator(`[data-comparison-id="${closed.recordId}"]`)).toHaveCount(0);
    for (const row of await comparisons.all()) {
        await row.getByRole("button", { name: "Review document", exact: true }).click();
        // Two fixtures' random IDs can share a fragment, so another document may be listed too: expect wording, not which.
        await expect(row.locator(".comparison-reading")).toContainText(/Keep the|Review the complete wording below\.\s*\S/);
        await row.getByRole("textbox", { name: "Comparison result, optional", exact: true }).fill("These synthetic registers use different fixture subjects.");
        await row.getByRole("button", { name: "Confirm separate subject", exact: true }).click();
    }
    if (await comparisons.count()) await page.getByRole("button", { name: "Check title", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save title", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Save title", exact: true }).click();
    await expect(page.getByRole("heading", { name: newTitle, exact: true })).toBeVisible();
    await expect(page.locator(".context-body")).toContainText(f.title);
    await page.getByText("Title history", { exact: true }).click();
    await expect(page.locator("details:has(summary:text-is('Title history'))")).toContainText(f.title);
    await expect(page.locator("details:has(summary:text-is('Title history'))")).toContainText(newTitle);
    const saved = await page.evaluate(async ({ recordId, slug }) => {
        const call = async (input: unknown) => (await (await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.read", input }) })).json()).data;
        return { record: (await call({ area: "records", slug }))[0], decision: (await call({ area: "review", search: "", history: true })).find((p: { record_id: string }) => p.record_id === recordId) };
    }, f);
    expect(saved.record).toMatchObject({ id: f.recordId, slug: f.slug, revision: 1, metadata_version: 2, body: f.body });
    expect(saved.decision).toMatchObject({ id: f.proposalId, title: newTitle, revision: 1, votes: [] });
    await page.goto(`/decisions?id=${f.proposalId}`);
    await expect(page.getByRole("heading", { name: newTitle, exact: true })).toBeVisible();
    await page.goto(`/knowledge?q=${newTitle}`);
    const link = page.locator(`a[href='/knowledge?id=${f.recordId}']`);
    await expect(link).toBeVisible();
    await expect(link.getByRole("heading", { name: newTitle, exact: true })).toBeVisible();
    await page.goto(`/knowledge?id=${f.recordId}&revision=1`);
    await expect(page.getByRole("heading", { name: newTitle, exact: true })).toBeVisible();
});

test("rejects a stale title after a legacy category save and offers recovery", async ({ page }) => {
    await login(page); const f = await fixture(page);
    await page.goto(`/knowledge?id=${f.recordId}`);
    await page.getByText("Rename this document", { exact: true }).click();
    await page.getByLabel("Document title", { exact: true }).fill(`stable${f.recordId.replaceAll("-", "")}`);
    await page.getByRole("button", { name: "Check title", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save title", exact: true })).toBeEnabled();
    await page.evaluate(async recordId => {
        const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.organize", input: { recordId, category: "Synthetic legal", idempotencyKey: crypto.randomUUID() } }) });
        if (!response.ok) throw new Error("Category save failed");
    }, f.recordId);
    await page.getByRole("button", { name: "Save title", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Document metadata changed" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save title", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Reload document", exact: true }).click();
    await expect(page.getByLabel("Document title", { exact: true })).toHaveValue(f.title);
    await expect(page.getByLabel("Category", { exact: true })).toHaveValue("Synthetic legal");
});

test("rejects duplicate subjects and hides rename controls from readers", async ({ page }) => {
    await login(page); const f = await fixture(page);
    const other = await fixture(page);
    await page.goto(`/knowledge?id=${other.recordId}`);
    await page.getByText("Rename this document", { exact: true }).click();
    await page.getByLabel("Document title", { exact: true }).fill(f.name);
    await page.getByRole("button", { name: "Check title", exact: true }).click();
    await expect(page.getByText(/An existing master already owns this subject/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Save title", exact: true })).toBeDisabled();
    await page.context().clearCookies(); await login(page, "reader");
    await page.goto(`/knowledge?id=${f.recordId}`);
    await expect(page.locator(".knowledge-document > h1")).toHaveText(f.title);
    await expect(page.getByText("Rename this document", { exact: true })).toHaveCount(0);
    const denied = await page.evaluate(async recordId => {
        const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.rename", input: { recordId, title: "Denied rename", expectedMetadataVersion: 1, idempotencyKey: crypto.randomUUID() } }) });
        return { status: response.status, body: await response.json() };
    }, f.recordId);
    expect(denied).toMatchObject({ status: 403, body: { error: { code: "FORBIDDEN" } } });
});
