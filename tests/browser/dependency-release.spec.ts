import { expect, test } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "An isolated seeded synthetic database is required");

test("objections pause another decider's UI queue and completion updates the dependent task", async ({ page }) => {
    const login = async (email: string) => {
        await page.goto("/login");
        await page.getByLabel("Email", { exact: true }).fill(email);
        await page.getByLabel("Password", { exact: true }).fill(password!);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await expect(page).toHaveURL("/");
    };
    await login("admin@synthetic.invalid");
    const made = await page.evaluate(async () => {
        const call = async (operation: string, input: unknown): Promise<any> => {
            const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
            const result = await response.json(); if (!response.ok) throw new Error(JSON.stringify(result)); return result.data;
        };
        const people = await call("members.list", {}) as { id: string; email: string }[];
        const admin = people.find(p => p.email === "admin@synthetic.invalid")!, editor = people.find(p => p.email === "editor@synthetic.invalid")!;
        const board = (await call("boards.list", {}) as { id: string; schema_version: number; archived: boolean }[]).find(b => !b.archived)!;
        const title = `Dependency UI regression ${Date.now()}`;
        const source = await call("context.capture", { title: `${title} evidence`, body: "Synthetic only", provenance: { originPath: "synthetic browser fixture", type: "test", conversionMethod: "fixture" }, duplicate: "new-source", idempotencyKey: crypto.randomUUID() });
        const body = `Independent synthetic subject ${Date.now()}.`, newDocumentReason = "An independent synthetic dependency test subject.";
        const preflight = await call("context.preflight", { documentMode: "new", baseRevision: 0, title, body, newDocumentReason });
        const proposal = await call("context.propose", { documentMode: "new", title, slug: title.toLowerCase().replaceAll(" ", "-"), baseRevision: 0, kind: "ordinary", body, newDocumentReason,
            comparedRecords: preflight.relatedMasters.map((r: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: r.recordId, revision: r.revision, ...(r.pending ? { proposalId: r.pending.id, proposalRevision: r.pending.revision } : {}) })),
            sources: [{ sourceId: source.id, revision: 1 }], owner: admin.id, approvers: [admin.id, editor.id], rationale: "Synthetic browser regression", nextAction: "Review", reviewOn: null, idempotencyKey: crypto.randomUUID() });
        await call("context.vote", { proposalId: proposal.id, revision: proposal.revision, policyRevision: proposal.policy_revision, baseRevision: 0, decision: "object", reason: "Needs revised wording", idempotencyKey: crypto.randomUUID() });
        const blocker = await call("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, patch: { title: `Prerequisite ${crypto.randomUUID()}` }, idempotencyKey: crypto.randomUUID() });
        const dependent = await call("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, patch: { title: `Dependent ${crypto.randomUUID()}`, statusId: "blocked", assigneeId: editor.id }, blockedBy: [blocker.id], idempotencyKey: crypto.randomUUID() });
        await call("tasks.update", { boardId: board.id, schemaVersion: board.schema_version, taskId: blocker.id, expectedVersion: blocker.version, patch: { statusId: "done" }, idempotencyKey: crypto.randomUUID() });
        return { title, proposalId: proposal.id, taskId: dependent.id, boardId: board.id };
    });
    await login("editor@synthetic.invalid");
    await page.goto(`/decisions?q=${encodeURIComponent(made.title)}`);
    const row = page.locator("tr.change-row", { hasText: made.title });
    await expect(row).toContainText("Needs revision");
    await expect(row.getByText("Waiting on you", { exact: true })).toHaveCount(0);
    await page.goto(`/decisions?mine=1&q=${encodeURIComponent(made.title)}`);
    await expect(page.locator("tr.change-row", { hasText: made.title })).toHaveCount(0);
    await page.goto("/");
    await expect(page.locator(".dash-list").getByRole("link", { name: made.title, exact: true })).toHaveCount(0);
    const task = await page.evaluate(async made => {
        const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "tasks.get", input: { boardId: made.boardId, taskId: made.taskId } }) });
        return (await response.json()).data;
    }, made);
    expect(task.data.statusId).toBe("todo");
    expect(task.activity.some((e: { data: { blockersRemoved?: boolean } }) => e.data.blockersRemoved)).toBe(true);
});
