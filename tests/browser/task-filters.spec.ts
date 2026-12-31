import { test, expect } from "@playwright/test";
import type { Board, Task } from "../../src/modules/tasks/service";
import type { TaskQuery } from "../../src/modules/tasks/contracts";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

test("filtered links never request unfiltered rows and late responses cannot replace the current view", async ({ page }) => {
    await page.request.post("/api/users/login", { data: { email: "reader@synthetic.invalid", password } });
    const call = async (operation: string, input = {}) => {
        const response = await page.request.post("/api/pact", { headers: { Origin: "http://localhost:4322" }, data: { operation, input } });
        expect(response.ok()).toBe(true);
        return (await response.json()).data;
    };
    const board: Board = (await call("boards.list")).find((item: Board) => item.key === "DEMO");
    const task: Task = (await call("tasks.list", { boardId: board.id, query: { limit: 1 } })).data[0];
    const status = board.definition.statuses[0].id;
    let releaseFirst!: () => void, releaseOld!: () => void;
    const heldFirst = new Promise<void>(resolve => { releaseFirst = resolve; });
    const heldOld = new Promise<void>(resolve => { releaseOld = resolve; });
    const queries: TaskQuery[] = [];
    await page.route("**/api/pact", async route => {
        const { operation, input } = route.request().postDataJSON();
        if (operation !== "tasks.list") { await route.continue(); return; }
        queries.push(input.query);
        if (!input.query.search) await heldFirst;
        if (input.query.search === "older") await heldOld;
        const title = input.query.search || "Initially filtered task";
        await route.fulfill({ json: { data: { data: [{ ...task, data: { ...task.data, title } }], total: 1, nextCursor: null } } });
    });
    await page.goto(`/tasks?boardId=${board.id}&status=${status}&assignee=unassigned`);
    await expect(page.getByRole("status").filter({ hasText: "Loading tasks" })).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    releaseFirst();
    await expect(page.getByRole("row").filter({ hasText: "Initially filtered task" })).toBeVisible();
    for (const query of queries) expect(query.filters).toEqual(expect.arrayContaining([
        { field: "statusId", op: "in", value: [status] },
        { field: "assigneeId", op: "in", value: ["unassigned"] },
    ]));
    await page.getByLabel("Search tasks").fill("older");
    await expect.poll(() => queries.some(query => query.search === "older")).toBe(true);
    await expect(page.getByRole("row").filter({ hasText: "Initially filtered task" })).toHaveCount(0);
    await expect(page.getByText("No tasks match this view.")).toHaveCount(0);
    await page.getByLabel("Search tasks").fill("newer");
    await expect(page.getByRole("row").filter({ hasText: "newer" })).toBeVisible();
    await page.evaluate(() => {
        const seen: string[] = [];
        Object.assign(window, { seenTaskRows: seen });
        new MutationObserver(() => seen.push(document.querySelector(".board-table-wrap")?.textContent ?? "")).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    const oldResponse = page.waitForResponse(response => response.url().endsWith("/api/pact") && response.request().postDataJSON()?.input?.query?.search === "older");
    releaseOld(); await oldResponse;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole("row").filter({ hasText: "newer" })).toBeVisible();
    await page.getByLabel("Search tasks").fill("latest");
    await expect(page.getByRole("row").filter({ hasText: "latest" })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "older" })).toHaveCount(0);
    expect(await page.evaluate(() => (window as Window & { seenTaskRows?: string[] }).seenTaskRows?.some(text => text.includes("older")))).toBe(false);
});

test("a task finishing creation refreshes the search changed while it was saving", async ({ page }, testInfo) => {
    await page.request.post("/api/users/login", { data: { email: "admin@synthetic.invalid", password } });
    const title = `Creation during search ${Date.now()}`;
    let releaseCreate!: () => void;
    const heldCreate = new Promise<void>(resolve => { releaseCreate = resolve; });
    let createStarted = false;
    await page.route("**/api/pact", async route => {
        if (route.request().postDataJSON().operation === "tasks.create") {
            createStarted = true;
            await heldCreate;
        }
        await route.continue();
    });
    try {
        await page.goto("/tasks?view=all");
        await page.getByRole("button", { name: "Add task", exact: true }).click();
        await page.getByLabel("New task title").fill(title);
        await page.getByRole("button", { name: "Create task", exact: true }).click();
        await expect.poll(() => createStarted).toBe(true);
        // Dismiss the popover while its request is held, then change the view.
        await page.keyboard.press("Escape");
        await page.getByLabel("Search tasks").fill(title);
        await expect(page.getByText("No tasks match this view.")).toBeVisible();
        releaseCreate();
        await expect(page.getByRole("row").filter({ hasText: title })).toBeVisible();
        await expect(page.getByLabel("Search tasks")).toHaveValue(title);
        await page.screenshot({ path: testInfo.outputPath("created-task-current-search.png"), fullPage: true });
    } finally {
        releaseCreate();
    }
});
