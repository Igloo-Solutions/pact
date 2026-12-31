import { expect, test } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Use an isolated seeded synthetic database");

test("an amendment reviews numbered lines and publishes on the same master", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    const fixture = await page.evaluate(async () => {
        const call = async (operation: string, input: unknown) => {
            const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
            const result = await response.json();
            if (!response.ok) throw new Error(JSON.stringify(result));
            return result.data;
        };
        const title = `Privacy policy ${crypto.randomUUID()} v3.1`;
        const body = `# ${title}\n\n## Collection\nCollect necessary data only.\n\n## Retention\nKeep data for 30 days.\n\n## Rights\nPeople can request deletion.\n\n## Why this design\nThe limits support an auditable system.\n\n## History\nChanged. Synthetic baseline.\n`;
        const newDocumentReason = "Independent synthetic policy fixture for the browser amendment test.";
        const check = await call("context.preflight", { documentMode: "new", baseRevision: 0, title, body, newDocumentReason });
        const source = await call("context.capture", { title, body, duplicate: "new-source", createDocument: true, newDocumentReason,
            comparedRecords: check.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })),
            provenance: { originPath: "synthetic/browser/privacy.md", type: "test", conversionMethod: "Synthetic fixture" }, idempotencyKey: crypto.randomUUID() });
        return { recordId: source.document.id as string, title, body };
    });
    await page.goto(`/knowledge?id=${fixture.recordId}`);
    await page.getByText("Update this document", { exact: true }).click();
    const editor = page.getByRole("textbox", { name: "Edit the master document", exact: true });
    const send = page.getByRole("button", { name: "Send to review", exact: true });
    await expect(editor).toHaveValue(fixture.body);
    await expect(send).toBeDisabled();
    await editor.fill("# Patch memo\nReplace section 2 with shorter retention.");
    await page.getByRole("button", { name: "Review line changes", exact: true }).click();
    await expect(page.getByText(/These edits replace most or all of the master/)).toBeVisible();
    await expect(send).toBeDisabled();
    const result = fixture.body.replace("30 days", "60 days");
    await editor.fill(result);
    await page.getByRole("textbox", { name: "Where the update came from", exact: true }).fill("Synthetic retention review");
    await page.getByRole("textbox", { name: "Why this update", exact: true }).fill("The approved operating window needs a longer retention period.");
    await page.getByRole("button", { name: "Review line changes", exact: true }).click();
    await expect(send).toBeEnabled();
    await expect(page.locator('[data-finding-key="document-title-version"]')).toContainText("Advisory");
    await expect(page.locator('[data-finding-key^="document-body-history:"]')).toBeVisible();
    await expect(page.locator('[data-finding-key^="document-body-change-marker:"]')).toBeVisible();
    await expect(page.locator(".document-preflight .diff-table tr.diff-remove", { hasText: "30 days" })).toBeVisible();
    await expect(page.locator(".document-preflight .diff-table tr.diff-add", { hasText: "60 days" })).toBeVisible();
    await send.click();
    await page.getByRole("link", { name: "Open the decision", exact: true }).click();
    await expect(page.getByRole("button", { name: "Unified", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".review-target")).toContainText("baseline revision 1");
    await expect(page.locator(".review-why")).toContainText("The approved operating window");
    await page.getByText("Complete resulting document", { exact: true }).click();
    const complete = page.locator(".review-diff > details .wiki-prose");
    await expect(complete).toContainText("People can request deletion.");
    await expect(complete).toContainText("Why this design");
    await expect(complete).not.toContainText("The approved operating window");
    await page.getByRole("button", { name: "I approve", exact: true }).click();
    await expect(page.getByText("This wording was agreed and applied.", { exact: true })).toBeVisible();
    const approved = page.getByRole("link", { name: "Read the approved wording", exact: true });
    await expect(approved).toHaveAttribute("href", `/knowledge?id=${fixture.recordId}&revision=2`);
    await approved.click();
    await expect(page.locator(".context-body")).toContainText("Keep data for 60 days.");
});
