import { expect, test } from "@playwright/test";
import type { Board, Task } from "../../src/modules/tasks/service";
import { personName } from "../../src/components/pact/Avatar";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

test("preview a teammate's open work and return to my offers", async ({ page, baseURL }) => {
    const call = async (operation: string, input = {}) => {
        const response = await page.request.post("/api/pact", { headers: { Origin: baseURL! }, data: { operation, input } });
        expect(response.ok(), await response.text()).toBe(true);
        return (await response.json()).data;
    };
    const email = "admin@synthetic.invalid";
    await page.request.post("/api/users/login", { data: { email, password } });
    const members = await call("members.list");
    const admin = members.find((m: { email: string }) => m.email === email);
    const editor = members.find((m: { handle: string }) => /^@editor[\w-]*$/.test("@" + m.handle));
    const name = personName(editor);
    const suffix = crypto.randomUUID().slice(0, 8);
    const team = await call("teams.save", { name: "Studio", handle: "studio-" + suffix, members: [admin.id, editor.id], idempotencyKey: crypto.randomUUID() });
    const board: Board = await call("boards.create", { key: "W" + suffix.toUpperCase(), name: "Design studio", timezone: "UTC", idempotencyKey: crypto.randomUUID() });
    const create = (title: string, patch: object): Promise<Task> => call("tasks.create", {
        boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: crypto.randomUUID(), patch: { title, ...patch },
    });
    const offer = await create("Review the new color palette", { availableTo: ["team:" + team.id], dueDate: "2026-01-01" });
    await create("Prepare the design handoff", { assigneeId: editor.id });
    await page.setViewportSize({ width: 1600, height: 1050 });
    await page.goto(`/tasks?boardId=${board.id}&view=all`);
    await page.getByRole("button", { name: /^People/ }).click();
    const preview = page.getByRole("menuitem", { name: "See their open work: " + name, exact: true });
    await expect(preview).toBeVisible();
    await page.screenshot({ animations: "disabled", path: test.info().outputPath("people.png") });
    await preview.click();
    await expect(page.getByText(`Previewing ${name}'s open work`, { exact: true })).toBeVisible();
    await expect(page.getByText("Available to " + name, { exact: true })).toBeVisible();
    await expect(page.getByText("Prepare the design handoff")).toBeVisible();
    const row = page.getByRole("row").filter({ hasText: offer.task_key });
    await expect(row).toBeVisible();
    await expect(page.getByRole("button", { name: /^Take / })).toHaveCount(0);
    await page.screenshot({ animations: "disabled", path: test.info().outputPath("preview.png") });
    await page.getByRole("button", { name: "Add task", exact: true }).click();
    // The form says who a task added during a preview goes to.
    await expect(page.getByText("Assigned to " + name, { exact: true })).toBeVisible();
    await page.getByLabel("New task title").fill("Arrange a design review");
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    await expect(page.getByText("Arrange a design review", { exact: true })).toBeVisible();
    // Your own review queue is not mixed into someone else's work.
    await expect(page.getByText(/Waiting for your review/)).toHaveCount(0);
    // The task page keeps the banner, which explains why Take is missing there too.
    await row.getByRole("link", { name: "Open task " + offer.task_key, exact: true }).click();
    await expect(page.getByText(`Previewing ${name}'s open work`, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Take this task/ })).toHaveCount(0);
    await page.goBack();
    await page.getByRole("button", { name: "Back to mine" }).click();
    await expect(page).not.toHaveURL(/[?&]as=/);
    await expect(row.getByRole("button", { name: "Take " + offer.task_key })).toBeVisible();
    // A preview of yourself is just your own view.
    await page.goto(`/tasks?boardId=${board.id}&view=my-open&as=${admin.id}`);
    await expect(page.getByRole("button", { name: "Back to mine" })).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Take " + offer.task_key })).toBeVisible();
    await page.goto(`/tasks?boardId=${board.id}&view=my`);
    await expect(page.getByText("Available to you", { exact: true })).toBeVisible();
    await expect(row).toBeVisible();
    await page.goto("/");
    // Other fixtures may fill all four offer slots. The overflow link must still reach this board.
    const offers = page.locator(".dash-tasks").last();
    const link = offers.getByRole("link").filter({ hasText: offer.task_key });
    await expect(link.or(page.locator(`.dash-more a[href*="${board.id}"][href*="view=available"]`))).toBeVisible();
    if (await link.count()) {
        await expect(link).toHaveAttribute("href", new RegExp(board.id));
        await expect(link).toContainText(board.name);
    }
    await page.screenshot({ animations: "disabled", path: test.info().outputPath("overview.png") });
});
