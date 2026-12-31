import { expect, test, type Page } from "@playwright/test";
import type { Board } from "../../src/modules/tasks/service";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "An isolated seeded database is required");

const signIn = async (page: Page, who = "admin") => { expect((await page.request.post("/api/users/login", { data: { email: `${who}@synthetic.invalid`, password } })).ok()).toBe(true); };
const call = async (page: Page, operation: string, input = {}) => {
    const response = await page.request.post("/api/pact", { headers: { Origin: "http://localhost:4322" }, data: { operation, input } });
    expect(response.ok()).toBe(true);
    return (await response.json()).data;
};
const demo = async (page: Page): Promise<Board> => (await call(page, "boards.list")).find((b: Board) => b.key === "DEMO");
/** Leaves by a link and comes back once the kept lists are old enough to be read again. */
const leaveAndReturn = async (page: Page) => {
    // Groups start open; open Resources if an earlier visit folded it.
    const folded = page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Resources", expanded: false });
    if (await folded.count()) await folded.click();
    await page.getByRole("link", { name: /Activity/ }).first().click();
    await expect(page.locator("main h1").filter({ visible: true })).toHaveText("Activity");
    await page.clock.fastForward(31_000);
    const read = page.waitForResponse(r => r.url().endsWith("/api/pact") && r.request().postDataJSON()?.operation === "boards.list");
    await page.goBack();
    await read;
};

test("the overdue count opens the tasks it counted", async ({ page }) => {
    await signIn(page);
    await page.goto("/");
    const tile = page.locator(".dash-stat").filter({ hasText: "overdue" });
    await expect(tile.locator("strong")).toHaveText(/^\d+$/);
    const count = Number(await tile.locator("strong").textContent());
    await tile.click();
    await expect(page).toHaveURL(/view=overdue/);
    await expect(page.locator(".board-foot p")).toContainText(`of ${count} tasks`);
});

test("Tasks says there is no board instead of loading forever", async ({ page }) => {
    await page.clock.install();
    await signIn(page);
    await page.goto("/tasks");
    await expect(page.locator("#task-list")).toBeVisible();
    await page.route("**/api/pact", route => route.request().postDataJSON().operation === "boards.list" ? route.fulfill({ json: { data: [] } }) : route.continue());
    await leaveAndReturn(page);
    const main = page.locator("main").filter({ visible: true });
    await expect(main.getByText("No board yet.")).toBeVisible();
    await expect(main.locator(".skeleton")).toHaveCount(0);
});

test("a saved view keeps its columns when the lists behind the page arrive late or are read again", async ({ page }) => {
    await page.clock.install();
    await signIn(page);
    const board = await demo(page);
    const columns = ["key", "title", "dueDate", "assigneeId"].map(id => ({ id, width: id === "title" ? 400 : 140, hidden: false }));
    const view = await call(page, "views.save", { boardId: board.id, name: `Columns ${crypto.randomUUID()}`, definition: { query: { view: "all", filters: [], sorts: [], limit: 50 }, columns }, idempotencyKey: crypto.randomUUID() });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/pact", async route => { if (route.request().postDataJSON().operation === "milestones.list") await held; await route.continue().catch(() => {}); });
    await page.goto(`/tasks?boardId=${board.id}&view=all&savedView=${view.id}`);
    const headings = page.locator("main").filter({ visible: true }).locator("#task-list thead th:not(.select-col)");
    const saved = ["ID", "Task", "Due", "Assignee"];
    await expect(headings).toHaveCount(saved.length);
    const first = await headings.allTextContents();
    const late = page.waitForResponse(r => r.request().postDataJSON()?.operation === "milestones.list");
    release(); await late;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await headings.allTextContents()).toEqual(first);
    await leaveAndReturn(page);
    await expect(headings).toHaveText(first);
    // Changing a filter leaves the view but keeps the columns on screen, and Back returns to the view.
    await page.getByLabel("Search tasks").fill("a");
    await expect(page).not.toHaveURL(/savedView=/);
    await expect(headings).toHaveText(first);
    // So does sorting from a column heading.
    await page.goto(`/tasks?boardId=${board.id}&view=all&savedView=${view.id}`);
    await expect(page).toHaveURL(/savedView=/);
    await expect(headings).toHaveText(first);
    await page.locator("main").filter({ visible: true }).locator("#task-list thead").getByRole("button", { name: /^Due/ }).click();
    await expect(page).toHaveURL(/sort=dueDate/);
    await expect.poll(async () => (await headings.allTextContents()).map(text => text.replace(/[↑↓]/g, ""))).toEqual(first);
});

test("a change to a member reaches the other pages and the viewer", async ({ page }) => {
    await signIn(page);
    const reads: string[] = [];
    page.on("request", request => { if (request.url().endsWith("/api/users/me")) reads.push("me"); else if (request.url().endsWith("/api/pact") && request.method() === "POST") reads.push(request.postDataJSON().operation); });
    await page.goto("/admin/members");
    const row = page.getByRole("row").filter({ hasText: "editor@synthetic.invalid" });
    await expect(row).toBeVisible();
    reads.length = 0;
    const member = await page.evaluate(async () => (await (await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "members.list", input: {} }) })).json()).data.docs.find((m: { email: string }) => m.email === "editor@synthetic.invalid"));
    await row.getByRole("button", { name: "Actions for editor@synthetic.invalid" }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const name = `Late Editor ${crypto.randomUUID().slice(0, 4)}`;
    try {
        await page.getByRole("form", { name: "Edit member" }).getByLabel("Display name").fill(name);
        await page.getByRole("button", { name: "Save member" }).click();
        await expect(row).toContainText(name);
        await expect.poll(() => reads).toEqual(expect.arrayContaining(["members.list", "agents.list", "me"]));
    } finally {
        await page.evaluate(async ([id, displayName]) => { await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "members.update", input: { id, data: { displayName } } }) }); }, [member.id, member.displayName] as const);
    }
});

test("a review list that fails on one board does not mark the next one as failed", async ({ page }) => {
    await signIn(page);
    const failing = await demo(page), next: Board = await call(page, "boards.create", { key: `WD${crypto.randomUUID().slice(0, 8).toUpperCase()}`, name: "Another synthetic board", timezone: "UTC", idempotencyKey: crypto.randomUUID() });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/pact", async route => {
        const { operation, input } = route.request().postDataJSON();
        const reviews = operation === "tasks.list" && input.query?.sorts?.[0]?.field === "updatedAt" && input.query.limit === 10;
        if (reviews && input.boardId === failing.id) return route.fulfill({ status: 503, json: { error: { message: "Synthetic review failure" } } });
        if (reviews) await held;
        await route.continue().catch(() => {});
    });
    await page.goto(`/tasks?boardId=${failing.id}&view=all`);
    await expect(page.getByText(/Synthetic review failure/)).toBeVisible();
    await page.locator(`a[href*="boardId=${next.id}"]`).first().click();
    await expect(page.locator(".board-page h1").filter({ visible: true })).toContainText(next.name);
    await expect(page.getByText(/Synthetic review failure/)).toHaveCount(0);
    release();
    await expect(page.locator("#task-list")).toBeVisible();
});

test("Reload reads the shared views another tab saved", async ({ page }) => {
    await signIn(page);
    const board = await demo(page);
    const first = page.waitForResponse(r => r.url().endsWith("/api/pact") && r.request().postDataJSON()?.operation === "views.list");
    await page.goto(`/tasks?boardId=${board.id}&view=all`);
    await first;
    const name = `Elsewhere ${crypto.randomUUID()}`;
    await call(page, "views.save", { boardId: board.id, name, definition: { query: { view: "all", filters: [], sorts: [], limit: 50 }, columns: [{ id: "title", width: 400, hidden: false }] }, idempotencyKey: crypto.randomUUID() });
    const main = page.locator("main").filter({ visible: true });
    const again = page.waitForResponse(r => r.url().endsWith("/api/pact") && r.request().postDataJSON()?.operation === "views.list");
    await main.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Reload" }).click();
    await again;
    await main.getByRole("button", { name: "Views" }).click();
    await expect(page.locator(".view-list").getByRole("button", { name })).toBeVisible();
});

test("an older read of the boards cannot replace a newer one", async ({ page }) => {
    await signIn(page);
    await page.goto("/boards");
    const main = page.locator("main").filter({ visible: true });
    await expect(main.getByRole("button", { name: "New board" })).toBeVisible();
    // The read after the first new board is answered only after the read after the second one.
    let reads = 0, release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/pact", async route => {
        if (route.request().postDataJSON().operation !== "boards.list") return route.continue();
        if (reads++ > 0) return route.continue();
        const response = await route.fetch();
        await held;
        await route.fulfill({ response }).catch(() => {});
    });
    const create = async (name: string) => {
        await main.getByRole("button", { name: "New board" }).click();
        const form = main.getByRole("form", { name: "Create a board" });
        await form.getByPlaceholder("Operations").fill(name);
        await form.getByPlaceholder("OPS").fill(`W${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`);
        await form.getByPlaceholder("America/New_York").fill("UTC");
        await form.getByRole("button", { name: "Create board" }).click();
        await expect(form).toBeHidden();
    };
    const suffix = crypto.randomUUID().slice(0, 8), older = `Older read ${suffix}`, newer = `Newer read ${suffix}`;
    await create(older);
    await create(newer);
    await expect(main.getByText(newer)).toBeVisible();
    const late = page.waitForResponse(r => r.url().endsWith("/api/pact") && r.request().postDataJSON()?.operation === "boards.list");
    release(); await late;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(main.getByText(newer)).toBeVisible();
    await expect(main.getByText(older)).toBeVisible();
});
