import { test, expect } from "@playwright/test";
const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "An isolated synthetic instance is required");

test("task histories load older pages and unsuccessful saves preserve drafts", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("editor@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    const fixture = await page.evaluate(async () => {
        const call = async (operation: string, input: Record<string, unknown> = {}) => {
            const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
            if (!response.ok) throw new Error(`Fixture operation ${operation} failed`);
            return (await response.json()).data;
        };
        const board = (await call("boards.list")).find((board: { key: string }) => board.key === "DEMO");
        const task = await call("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, patch: {
            title: `Synthetic paged history ${Date.now()}`,
            description: "## Review steps\n\n1. Open the **draft**.\n2. Check the changes.\n\n## Feedback\n\n3. Leave a comment.",
        }, idempotencyKey: crypto.randomUUID() });
        for (let index = 1; index <= 55; index++) await call("tasks.comment", { boardId: board.id, taskId: task.id, body: `History comment ${String(index).padStart(2, "0")}`, idempotencyKey: crypto.randomUUID() });
        return { boardId: board.id, taskId: task.id };
    });
    await page.goto(`/tasks?boardId=${fixture.boardId}&taskId=${fixture.taskId}&view=all`);
    const drawer = page.getByRole("region", { name: "Task details", exact: true });
    const description = drawer.getByRole("region", { name: "Description", exact: true });
    await expect(drawer.getByRole("tab", { name: /Conversation/, selected: true })).toBeVisible();
    await expect(description.getByRole("heading", { name: "Review steps" })).toBeVisible();
    await expect(description.locator("ol > li")).toHaveText(["Open the draft.", "Check the changes.", "Leave a comment."]);
    await expect(description.locator("ol").last()).toHaveAttribute("start", "3");
    await expect(description.locator("strong")).toHaveText("draft");
    await expect(drawer.getByText("History comment 55", { exact: true })).toBeVisible();
    await expect(drawer.getByText("History comment 01", { exact: true })).toHaveCount(0);
    await drawer.getByRole("button", { name: "Load older comments", exact: true }).click();
    await expect(drawer.getByText("History comment 01", { exact: true })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Load older comments", exact: true })).toHaveCount(0);
    await drawer.getByRole("tab", { name: "History", exact: true }).click();
    await expect(drawer.getByRole("button", { name: "Load older activity", exact: true })).toBeVisible();
    await drawer.getByRole("button", { name: "Load older activity", exact: true }).click();
    await expect(drawer.getByText(/created this task/)).toBeVisible();
    await drawer.locator(".drawer-head").scrollIntoViewIfNeeded();
    await page.screenshot({ path: ".scratch/history-desktop.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    const bounds=await drawer.evaluate(panel=>{const wrapper=panel.closest(".pact-page")!;return {width:panel.getBoundingClientRect().width,available:wrapper.clientWidth};});
    expect(bounds.width).toBeLessThanOrEqual(bounds.available);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await drawer.locator(".drawer-head").scrollIntoViewIfNeeded();
    await page.screenshot({ path: ".scratch/history-mobile.png" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await description.getByRole("button", { name: "Edit description" }).click();
    await drawer.getByRole("textbox", { name: "Description", exact: true }).fill("Unsaved description survives a comment");
    await drawer.getByRole("tab", { name: /Conversation/ }).click();
    await drawer.getByLabel("New comment", { exact: true }).fill("Refresh while retaining another draft");
    await drawer.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(drawer.getByText("Refresh while retaining another draft", { exact: true })).toBeVisible();
    await expect(drawer.getByRole("textbox", { name: "Description", exact: true })).toHaveValue("Unsaved description survives a comment");
    let failures=0;
    await page.route("**/api/pact", route => route.request().postDataJSON().operation === "tasks.update"
        ? route.fulfill({ status: 503, json: { error: { code: "DEPENDENCY_UNAVAILABLE", message: `Synthetic save unavailable ${++failures}` } } }) : route.continue());
    await drawer.getByRole("tab", { name: "Details", exact: true }).click();
    await drawer.getByLabel("Checklist item", { exact: true }).fill("Keep this checklist draft");
    await drawer.getByRole("button", { name: "Add item", exact: true }).click();
    await expect(drawer.getByRole("alert")).toHaveText("Synthetic save unavailable 1");
    await expect(drawer.getByLabel("Checklist item", { exact: true })).toHaveValue("Keep this checklist draft");
    await drawer.getByLabel("External URL", { exact: true }).fill("https://example.invalid/draft");
    await drawer.getByRole("button", { name: "Add link", exact: true }).click();
    await expect(drawer.getByRole("alert")).toHaveText("Synthetic save unavailable 2");
    await expect(drawer.getByLabel("External URL", { exact: true })).toHaveValue("https://example.invalid/draft");
    await drawer.getByLabel("Decision key", { exact: true }).fill("DECI-1");
    await drawer.getByRole("button", { name: "Link decision", exact: true }).click();
    await expect(drawer.getByRole("alert")).toHaveText("Synthetic save unavailable 3");
    await expect(drawer.getByLabel("Decision key", { exact: true })).toHaveValue("DECI-1");
    await description.getByRole("button", { name: "Save description" }).click();
    await expect(drawer.getByRole("alert")).toHaveText("Synthetic save unavailable 4");
    await expect(description.getByRole("textbox")).toHaveValue("Unsaved description survives a comment");
    await description.getByRole("button", { name: "Cancel" }).click();
    await expect(description.getByRole("heading", { name: "Review steps" })).toBeVisible();
    await description.getByRole("button", { name: "Edit description" }).click();
    await expect(description.getByRole("textbox")).toHaveValue(/Open the \*\*draft\*\*/);
});
