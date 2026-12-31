import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { CURRENT_VERSION } from "../../src/modules/releases/catalog";

const password = process.env.PACT_FIXTURE_PASSWORD, uri = process.env.PACT_TEST_DATABASE_URL;
test.skip(!password || !uri, "Set the isolated synthetic fixture password and local *_test database");
let pool: Pool, userId: string, adminId: string, boardId: string, taskId: string;
const add = async (title: string, category = "assigned") => {
    const id = randomUUID();
    await pool.query("INSERT INTO pact.notifications(id,event_id,user_id,task_id,category,data) VALUES($1,$1,$2,$3,$4,$5)", [id, userId, taskId, category,
        JSON.stringify({ title, operation: category === "mentioned" || category === "comments" ? "tasks.comment" : "tasks.update", actor: `user:${adminId}`, boardId, taskKey: "DEMO-1", preview: category === "mentioned" ? "Please review this task." : undefined })]);
    return id;
};
const signIn = async (page: Page) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("reader@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("button", { name: "Notifications, 3 unread", exact: true })).toBeVisible();
};
test.beforeAll(async () => {
    const url = new URL(uri!);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.pathname.endsWith("_test") || process.env.PACT_SYNTHETIC_FIXTURE !== "true") throw new Error("Browser notifications require an isolated synthetic database");
    pool = new Pool({ connectionString: uri });
    const people = (await pool.query("SELECT id,email FROM users WHERE email IN ('reader@synthetic.invalid','admin@synthetic.invalid')")).rows;
    userId = String(people.find(p => p.email === "reader@synthetic.invalid").id);
    adminId = String(people.find(p => p.email === "admin@synthetic.invalid").id);
    const task = (await pool.query("SELECT id,board_id FROM pact.tasks ORDER BY created_at LIMIT 1")).rows[0];
    taskId = task.id; boardId = task.board_id;
});
test.beforeEach(async () => {
    await pool.query("DELETE FROM pact.notifications WHERE user_id=$1", [userId]);
    await pool.query("DELETE FROM pact.in_app_preferences WHERE user_id=$1", [userId]);
    await add("Notification assignment fixture"); await add("Notification mention fixture", "mentioned"); await add("Notification comment fixture", "comments");
});
test.afterAll(async () => { await pool?.end(); });

test("bell, personal state, history, deep links and cross-tab updates", async ({ page, context }) => {
    await signIn(page);
    await expect(page.locator(".notification-toast")).toHaveCount(0);
    await page.getByRole("button", { name: "Notifications, 3 unread", exact: true }).click();
    const popover = page.getByRole("dialog", { name: "Notifications", exact: true });
    await expect(popover.getByRole("link", { name: "Notification assignment fixture", exact: true })).toBeVisible();
    await popover.getByRole("button", { name: "Mark read: Notification assignment fixture", exact: true }).click();
    await expect(page.getByRole("button", { name: "Notifications, 2 unread", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Notifications, 2 unread", exact: true })).toBeFocused();
    await page.goto("/notifications");
    const otherTab = await context.newPage(); await otherTab.goto("/notifications");
    await expect(otherTab.getByRole("button", { name: "Notifications, 2 unread", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Mark unread: Notification assignment fixture", exact: true }).click();
    await expect(otherTab.getByRole("button", { name: "Notifications, 3 unread", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Archive: Notification mention fixture", exact: true }).click();
    await expect(page.getByRole("button", { name: "Notifications, 2 unread", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Archived", exact: true }).click();
    await page.getByRole("button", { name: "Restore: Notification mention fixture", exact: true }).click();
    await expect(page.getByText("No archived notifications")).toBeVisible();
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
    await page.getByRole("button", { name: "Mark all read", exact: true }).click();
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Unread", exact: true }).click();
    await expect(page.getByText("You're all caught up")).toBeVisible();
    await page.getByRole("button", { name: "All history", exact: true }).click();
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(3);
    await page.getByRole("link", { name: "Notification assignment fixture", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`taskId=${taskId}`));
    await expect(page.getByRole("region", { name: "Task details", exact: true })).toBeVisible();
    await otherTab.close();
});

test("settings keep muted history, persist across reloads, and leave email independent", async ({ page }) => {
    await signIn(page); await page.goto("/account/notifications");
    const inApp = page.getByRole("group", { name: "Which in-app notifications you get", exact: true });
    await inApp.getByRole("checkbox", { name: /@mentions/ }).uncheck();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await page.reload();
    await expect(inApp.getByRole("checkbox", { name: /@mentions/ })).not.toBeChecked();
    await expect(page.getByRole("group", { name: "Which emails you get", exact: true }).getByRole("checkbox", { name: /@mentions/ })).not.toBeChecked();
    await page.getByRole("switch", { name: /^In-app alerts/ }).uncheck();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await page.goto("/notifications");
    await expect(page.getByText("In-app alerts are paused.", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "All history", exact: true }).click();
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(3);
    await page.goto("/account/notifications");
    await page.getByRole("switch", { name: /^In-app alerts/ }).check();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await expect(inApp.getByRole("checkbox", { name: /@mentions/ })).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Notifications, 2 unread", exact: true })).toBeVisible();
    const accessibility = await new AxeBuilder({ page }).include("main").analyze();
    expect(accessibility.violations).toEqual([]);
});

test("new arrivals show dismissible pop-ups, and turning them off keeps the bell", async ({ page }) => {
    await signIn(page); await expect(page.locator(".notification-toast")).toHaveCount(0);
    const fresh = await add("Fresh mention fixture", "mentioned");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator(".notification-toast")).toContainText("Fresh mention fixture");
    await page.getByRole("button", { name: "Dismiss notification: Fresh mention fixture", exact: true }).click();
    await expect(page.locator(".notification-toast")).toHaveCount(0);
    expect((await pool.query("SELECT read_at FROM pact.notifications WHERE id=$1", [fresh])).rows[0].read_at).toBeNull();
    await page.goto("/account/notifications");
    await page.getByRole("switch", { name: /^Pop-up alerts/ }).uncheck();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    // Wait for a fresh initial feed; the save-triggered refresh can overlap the next focus event.
    await page.reload();
    await expect(page.getByRole("switch", { name: /^Pop-up alerts/ })).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Notifications, 4 unread", exact: true })).toBeVisible();
    await add("Quiet new mention fixture", "mentioned");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("button", { name: "Notifications, 5 unread", exact: true })).toBeVisible();
    await expect(page.locator(".notification-toast")).toHaveCount(0);
});

test("a second tab reads for itself, and the first tab shows the pop-up for what it found", async ({ page, context }) => {
    await signIn(page);
    const title = "Found by the second tab", id = await add(title);
    const second = await context.newPage(); await second.goto("/notifications");
    // Both well inside the 20 seconds between checks.
    await expect(second.getByRole("link", { name: title })).toBeVisible({ timeout: 8000 });
    await expect(page.getByRole("region", { name: "New notifications" }).getByText(title)).toBeVisible({ timeout: 8000 });
    await expect(second.getByRole("region", { name: "New notifications" }).getByText(title)).toHaveCount(0);
    await second.close();
    await pool.query("DELETE FROM pact.notifications WHERE id=$1", [id]);
});
test("mobile notifications fit the viewport and expose accessible controls", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page); await page.goto("/notifications");
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const accessibility = await new AxeBuilder({ page }).include("main").analyze();
    expect(accessibility.violations).toEqual([]);
    await page.getByRole("button", { name: "Notifications, 3 unread", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Notifications", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.keyboard.press("Escape");
    for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        for (const name of ["Notifications, 3 unread", "Toggle color theme", "Search knowledge and sources", "Open navigation"]) {
            await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
        }
        await expect(page.getByLabel("Account menu for reader@synthetic.invalid", { exact: true })).toBeInViewport({ ratio: 1 });
    }
});

test("private routes and notification operations require a session", async ({ page, request }) => {
    for (const path of ["/notifications", "/account/notifications", "/changelog"]) {
        await page.goto(path); await expect(page).toHaveURL(/\/login\?returnTo=/);
    }
    const response = await request.post("/api/pact", { headers: { Origin: "http://localhost:4322" }, data: { operation: "notifications.feed", input: {} } });
    expect(response.status()).toBe(401);
    const releases = await request.post("/api/pact", { headers: { Origin: "http://localhost:4322" }, data: { operation: "releases.list", input: {} } });
    expect(releases.status()).toBe(401);
});

test("release notices open their versioned notes and obey the PACT updates preference", async ({ page }) => {
    await signIn(page);
    const release = (await pool.query("SELECT id,title FROM pact.releases WHERE version=$1", [CURRENT_VERSION])).rows[0];
    const title = `PACT ${CURRENT_VERSION}: ${release.title}`;
    await pool.query("INSERT INTO pact.notifications(id,event_id,user_id,category,data) VALUES($1,$2,$3,'releases',$4)",
        [randomUUID(), release.id, userId, JSON.stringify({ title, operation: "release.published", version: CURRENT_VERSION, reason: "release" })]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("button", { name: "Notifications, 4 unread", exact: true })).toBeVisible();
    await page.goto("/notifications");
    await page.getByRole("link", { name: title, exact: true }).click();
    await expect(page).toHaveURL(`/changelog?version=${CURRENT_VERSION}`);
    await expect(page.getByRole("heading", { name: "Changelog", exact: true })).toBeVisible();
    await expect(page.getByText(`v${CURRENT_VERSION}`, { exact: true })).toBeVisible();
    await expect(page.getByText("Current version", { exact: true })).toBeVisible();
    await expect(page.getByText("First observed on this workspace", { exact: false })).toBeVisible();
    expect((await new AxeBuilder({ page }).include("main").analyze()).violations).toEqual([]);
    await page.goto("/account/notifications");
    await page.getByRole("group", { name: "Which in-app notifications you get", exact: true }).getByRole("checkbox", { name: /^PACT updates/ }).uncheck();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await page.goto("/notifications?category=releases");
    await expect(page.getByText("No notifications here yet", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "All history", exact: true }).click();
    await expect(page.getByRole("link", { name: title, exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "All history", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("combobox", { name: "Notification category", exact: true })).toHaveValue("releases");
});

test("notification paging preserves URL state and refreshes older entries across tabs", async ({ page, context }) => {
    for (let n = 0; n < 205; n++) await add(`Paged notification ${n}`);
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("reader@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.goto("/notifications?category=assigned");
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(100);
    await page.getByRole("button", { name: "Older notifications", exact: true }).click();
    await expect(page).toHaveURL(/cursor=/);
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(100);
    await page.getByRole("button", { name: "Older notifications", exact: true }).click();
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(6);
    await page.reload();
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(6);
    const olderTab = await context.newPage(); await olderTab.goto(page.url());
    await olderTab.getByRole("button", { name: "Mark read: Notification assignment fixture", exact: true }).click();
    await expect(page.getByRole("button", { name: "Mark unread: Notification assignment fixture", exact: true })).toBeVisible();
    await olderTab.getByRole("button", { name: "Archive: Notification assignment fixture", exact: true }).click();
    await expect(page.getByRole("link", { name: "Notification assignment fixture", exact: true })).toHaveCount(0);
    await olderTab.close();
    await page.goBack();
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(100);
    await page.goBack();
    await expect(page).toHaveURL("/notifications?category=assigned");
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(100);
    // The bell keeps fewer than this list shows, so news it brings must not shorten the list.
    await page.goto("/notifications");
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(100);
    await add("Arrived while the list was open");
    const newsTab = await context.newPage(); await newsTab.goto("/notifications");
    await expect(page.locator(".notification-page-list").getByRole("link", { name: "Arrived while the list was open", exact: true })).toBeVisible({ timeout: 8000 });
    await expect(page.locator(".notification-page-list .notification-item")).toHaveCount(100);
    await newsTab.close();
});

test("a failed initial bell refresh reports the error and retries without a false empty state", async ({ page }) => {
    await signIn(page);
    let unavailable = true;
    await page.route("**/api/pact", async route => {
        if (unavailable && route.request().postDataJSON()?.operation === "notifications.feed") await route.fulfill({ status: 503, json: { error: { code: "DEPENDENCY_UNAVAILABLE", message: "Synthetic notification refresh unavailable" } } });
        else await route.continue();
    });
    await page.reload();
    await page.getByRole("button", { name: "Notifications, refresh unavailable", exact: true }).click();
    const popover = page.getByRole("dialog", { name: "Notifications", exact: true });
    await expect(popover.getByRole("alert")).toContainText("Synthetic notification refresh unavailable");
    await expect(popover.getByText("You're all caught up", { exact: true })).toHaveCount(0);
    unavailable = false;
    await popover.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("button", { name: "Notifications, 3 unread", exact: true })).toBeVisible();
    await expect(popover.getByRole("link", { name: "Notification assignment fixture", exact: true })).toBeVisible();
});

test("failed preference writes roll back, and stale writes require loading the saved revision", async ({ page, context }) => {
    await signIn(page); await page.goto("/account/notifications");
    const inApp = page.getByRole("group", { name: "Which in-app notifications you get", exact: true });
    const mentions = inApp.getByRole("checkbox", { name: /@mentions/ });
    await expect(mentions).toBeChecked();
    await page.route("**/api/pact", async route => {
        if (route.request().postDataJSON()?.operation === "notifications.configure_in_app") await route.fulfill({ status: 503, json: { error: { code: "DEPENDENCY_UNAVAILABLE", message: "Synthetic preference write unavailable" } } });
        else await route.continue();
    });
    await mentions.click();
    await expect(page.locator("main").getByRole("alert")).toContainText("Synthetic preference write unavailable");
    await expect(mentions).toBeChecked();
    expect((await pool.query("SELECT count(*)::int AS count FROM pact.in_app_preferences WHERE user_id=$1", [userId])).rows[0].count).toBe(0);
    await page.unroute("**/api/pact");
    await pool.query("INSERT INTO pact.in_app_preferences(user_id,mentioned,version) VALUES($1,false,3)", [userId]);
    await mentions.click();
    await expect(page.locator("main").getByRole("alert")).toContainText("Your notification settings changed elsewhere");
    await page.getByRole("button", { name: "Reload settings", exact: true }).click();
    await expect(mentions).not.toBeChecked();
    await mentions.check();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    expect((await pool.query("SELECT mentioned,version FROM pact.in_app_preferences WHERE user_id=$1", [userId])).rows[0]).toEqual({ mentioned: true, version: 4 });
    await pool.query("DELETE FROM pact.notifications WHERE user_id=$1", [userId]);
    const emptyTab = await context.newPage(); await emptyTab.goto("/notifications");
    await expect(emptyTab.getByText("No notifications here yet", { exact: true })).toBeVisible();
    await page.getByRole("switch", { name: /^In-app alerts/ }).uncheck();
    await expect(emptyTab.getByText("In-app alerts are paused.", { exact: false })).toBeVisible();
    await page.getByRole("switch", { name: /^In-app alerts/ }).check();
    await expect(emptyTab.getByText("In-app alerts are paused.", { exact: false })).toHaveCount(0);
    await emptyTab.close();
});
