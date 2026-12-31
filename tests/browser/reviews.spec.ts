import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { Board, Task } from "../../src/modules/tasks/service";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

const call = async (page: Page, operation: string, input = {}) => {
    const response = await page.request.post("/api/pact", { headers: { Origin: "http://localhost:4322" }, data: { operation, input } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).data;
};
/** Signs in as the administrator with a board of their own, so the queue holds only this test's work. */
async function setUp(page: Page) {
    await page.request.post("/api/users/login", { data: { email: "admin@synthetic.invalid", password } });
    const people: { id: string; email: string; displayName?: string; handle?: string }[] = await call(page, "members.list");
    const me = people.find(p => p.email === "admin@synthetic.invalid")!, builder = people.find(p => p.email === "editor@synthetic.invalid") ?? people.find(p => p.id !== me.id)!;
    const key = `V${crypto.randomUUID().replaceAll("-", "").slice(0, 9).toUpperCase()}`;
    const board: Board = await call(page, "boards.create", { key, name: `Reviews ${key}`, timezone: "UTC", idempotencyKey: crypto.randomUUID() });
    const submit = async (title: string, description = "") => {
        const task: Task = await call(page, "tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: crypto.randomUUID(), patch: { title, description, statusId: "in-progress", assigneeId: builder.id } });
        await call(page, "tasks.comment", { boardId: board.id, taskId: task.id, body: "Ready on the test site. **Check the total on the last step.**", idempotencyKey: crypto.randomUUID() });
        return await call(page, "tasks.update", { boardId: board.id, taskId: task.id, schemaVersion: board.schema_version, expectedVersion: task.version, idempotencyKey: crypto.randomUUID(), patch: { statusId: "in-review", assigneeId: me.id } }) as Task;
    };
    const read = (taskId: string): Promise<Task & { comments: { body: string }[] }> => call(page, "tasks.get", { boardId: board.id, taskId });
    return { board, me, builder, submit, read };
}
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

for (const [label, size] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
    test(`a reviewer clears the queue without opening a task, by keyboard, at ${label} width`, async ({ page }) => {
        await page.setViewportSize(size);
        const { board, builder, submit, read } = await setUp(page);
        const first = await submit("Show the delivery total at checkout", "The total must include delivery."), second = await submit("Let renters change the pickup time"), third = await submit("Explain why a card was refused");
        await page.goto(`/tasks?boardId=${board.id}`);
        const queue = page.getByRole("region", { name: /Waiting for your review/ });
        await expect(queue.getByRole("listitem")).toHaveCount(3);
        await queue.getByRole("button", { name: `Show details of ${first.task_key}` }).click();
        await expect(queue.getByText("Check the total on the last step.")).toBeVisible();
        await expect(queue.getByText("The total must include delivery.")).toBeVisible();
        expect((await new AxeBuilder({ page }).include(".review-queue").withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
        await noSidewaysScroll(page);
        await page.screenshot({ path: `.scratch/review-shots/queue-${label}.png` });
        await queue.getByRole("button", { name: `Hide details of ${first.task_key}` }).click();

        // Approve with the keyboard. Focus moves to the next task rather than being lost with the row.
        await queue.getByRole("button", { name: `Approve ${first.task_key}` }).focus(); await page.keyboard.press("Enter");
        await expect(queue.getByRole("status")).toHaveText(`${first.task_key} approved.`);
        await expect(queue.getByRole("listitem")).toHaveCount(2);
        await expect(queue.getByRole("link", { name: second.task_key })).toBeFocused();
        expect((await read(first.id)).data.statusId).toBe("done");

        // Request changes: Escape closes the form and gives focus back; the builder is filled in from the history.
        const changes = queue.getByRole("button", { name: `Request changes on ${second.task_key}` });
        await changes.focus(); await page.keyboard.press("Enter");
        const reason = queue.getByLabel("What has to change?");
        await expect(reason).toBeFocused(); await page.keyboard.press("Escape"); await expect(changes).toBeFocused();
        await page.keyboard.press("Enter"); await page.keyboard.type("The old time is still shown after saving.");
        await expect(queue.getByLabel("Goes back to")).toHaveValue(builder.id);
        expect((await new AxeBuilder({ page }).include(".review-queue").withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
        await noSidewaysScroll(page);
        await page.screenshot({ path: `.scratch/review-shots/queue-changes-${label}.png` });
        await page.keyboard.press("Control+Enter");
        await expect(queue.getByRole("status")).toContainText(`${second.task_key} sent back to`);
        const returned = await read(second.id);
        expect(returned.data).toMatchObject({ statusId: "todo", assigneeId: builder.id }); expect(returned.comments.at(-1)?.body).toContain("The old time is still shown after saving.");
        await queue.getByRole("button", { name: `Approve ${third.task_key}` }).click();
        await expect(queue.getByText("That was the last one.")).toBeVisible();
    });

    test(`a task's page shows the review and its last decision at ${label} width`, async ({ page }) => {
        await page.setViewportSize(size);
        const { board, builder, submit } = await setUp(page);
        const task = await submit("Keep the cart after signing in");
        await page.goto(`/tasks?boardId=${board.id}&taskId=${task.id}`);
        const review = page.getByRole("region", { name: "Review", exact: true });
        await expect(review).toContainText("This review is waiting for you");
        await review.scrollIntoViewIfNeeded(); await page.screenshot({ path: `.scratch/review-shots/task-${label}.png` });
        await review.getByRole("button", { name: `Request changes on ${task.task_key}` }).click();
        await expect(review.getByLabel("Goes back to")).toHaveValue(builder.id);
        await review.getByLabel("What has to change?").fill("The cart is empty after signing in with Google.");
        await page.screenshot({ path: `.scratch/review-shots/task-changes-${label}.png` });
        await review.getByRole("button", { name: "Send back" }).click();
        await expect(review).toContainText(/Changes requested by/); await expect(review.getByRole("button")).toHaveCount(0); await expect(review).toBeFocused();
        await expect(page.getByRole("region", { name: "Conversation" })).toContainText("The cart is empty after signing in with Google.");
        expect((await new AxeBuilder({ page }).include(".review-panel").withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
        await noSidewaysScroll(page);
        await page.screenshot({ path: `.scratch/review-shots/task-decided-${label}.png` });
    });
}

test("deciding somebody else's review has to be confirmed and is recorded as the person who pressed", async ({ page }) => {
    const { board, builder, submit, read } = await setUp(page);
    const task = await submit("Show opening hours");
    await call(page, "tasks.update", { boardId: board.id, taskId: task.id, schemaVersion: board.schema_version, expectedVersion: task.version, idempotencyKey: crypto.randomUUID(), patch: { assigneeId: builder.id } });
    await page.goto(`/tasks?boardId=${board.id}&taskId=${task.id}`);
    const review = page.getByRole("region", { name: "Review", exact: true });
    await review.getByRole("button", { name: `Approve ${task.task_key}` }).click();
    await expect(review).toContainText("Your decision is recorded as yours, in their place.");
    expect((await read(task.id)).data.statusId).toBe("in-review");
    await review.getByRole("button", { name: /^Approve in place of/ }).click();
    await expect(review).toContainText(/Approved by .*, in place of /);
});

test("a task edited in the table can still be approved from the queue", async ({ page }) => {
    const { board, submit, read } = await setUp(page);
    const task = await submit("Raise the priority before approving");
    await page.goto(`/tasks?boardId=${board.id}&view=all`);
    const queue = page.getByRole("region", { name: /Waiting for your review/ });
    await expect(queue.getByRole("listitem")).toHaveCount(1);
    const row = page.getByRole("region", { name: "Task list" }).getByRole("row").filter({ hasText: task.data.title! });
    await row.getByRole("button", { name: "Edit Priority: normal", exact: true }).click();
    await page.getByRole("option", { name: "High", exact: true }).click();
    await expect(row.getByRole("button", { name: "Edit Priority: high", exact: true })).toBeVisible();
    // The queue's own read is held back, so approving relies on the version the table save handed it.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/pact", async route => {
        const { operation, input } = route.request().postDataJSON();
        if (operation === "tasks.list" && input.query?.filters?.some((f: { field: string; op: string }) => f.field === "statusId" && f.op === "in")) await held;
        await route.continue().catch(() => {});
    });
    await row.getByRole("button", { name: "Edit Priority: high", exact: true }).click();
    await page.getByRole("option", { name: "Urgent", exact: true }).click();
    await expect(row.getByRole("button", { name: "Edit Priority: urgent", exact: true })).toBeVisible();
    await queue.getByRole("button", { name: `Approve ${task.task_key}` }).click();
    await expect(queue.getByRole("status")).toHaveText(`${task.task_key} approved.`);
    release();
    expect((await read(task.id)).data.priorityId).toBe("urgent");
});

test("a review approved in another tab leaves the queue when the open task is closed", async ({ page }) => {
    const { board, submit } = await setUp(page);
    const open = await submit("Open this one first");
    const other = await submit("Approved somewhere else");
    await page.goto(`/tasks?boardId=${board.id}&view=all`);
    const queue = page.getByRole("region", { name: /Waiting for your review/ });
    await expect(queue.getByRole("listitem")).toHaveCount(2);
    await queue.getByRole("link", { name: `${open.task_key} ${open.data.title}` }).click();
    await expect(page).toHaveURL(/taskId=/);
    await expect(page.getByRole("heading", { level: 1, name: open.data.title! })).toBeVisible();
    await call(page, "tasks.approve", { boardId: board.id, taskId: other.id, expectedVersion: other.version, idempotencyKey: crypto.randomUUID() });
    await page.goBack();
    await expect(queue.getByRole("listitem")).toHaveCount(1);
    await expect(queue.getByRole("listitem")).toContainText(open.task_key);
});

test("a decision that finishes after Show all keeps every remaining review shown", async ({ page }) => {
    const { board, submit } = await setUp(page);
    const tasks: Task[] = [];
    for (const title of ["Invoice totals round wrong", "Payroll export misses overtime", "Receipt email lacks logo", "Onboarding skips welcome step", "Refund button stays grey", "Shipping quote ignores zones", "Tax rate cache expires early", "Nightly backup alert silent", "Search ranks archived first", "CSV dates use wrong zone", "Billing page flickers on load", "Large uploads time out"]) tasks.push(await submit(title));
    await page.goto(`/tasks?boardId=${board.id}&view=all`);
    const queue = page.getByRole("region", { name: /Waiting for your review/ });
    await expect(queue.getByRole("listitem")).toHaveCount(5);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/pact", async route => { if (route.request().postDataJSON().operation === "tasks.approve") await held; await route.continue().catch(() => {}); });
    const first = await queue.getByRole("listitem").first().locator(".task-key").textContent();
    await queue.getByRole("button", { name: `Approve ${first}` }).click();
    await queue.getByRole("button", { name: "Show all 12" }).click();
    await expect(queue.getByRole("listitem")).toHaveCount(12);
    const approved = page.waitForResponse(r => r.request().postDataJSON()?.operation === "tasks.approve");
    release(); await approved;
    await expect(queue.getByRole("status")).toHaveText(`${first} approved.`);
    await expect(queue.getByRole("listitem")).toHaveCount(11);
    await page.waitForTimeout(500);
    await expect(queue.getByRole("listitem")).toHaveCount(11);
});
