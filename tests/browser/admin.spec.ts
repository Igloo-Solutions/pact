import { expect, test, type Page } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

async function login(page: Page, email: string) {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
}
const origin = { Origin: "http://localhost:4322" };

test("administration pages manage members and branding; readers are turned away", async ({ page, browser }) => {
    await login(page, "admin@synthetic.invalid");
    const stamp = Date.now();

    // Members: create, protected-field rules, unlock, recovery link, disable, delete.
    await page.goto("/admin/members");
    await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add a member" }).click();
    const email = `admin-spec-${stamp}@synthetic.invalid`;
    const form = page.locator(".side-form form");
    await form.getByLabel("Email").fill(email);
    await form.getByLabel("Display name").fill("Admin Spec Member");
    const handle = form.locator('input[name="handle"]');
    await handle.fill("admin_spec");
    await form.getByLabel("Role").selectOption("reader");
    await form.locator('input[name="password"]').fill(password!);
    await form.getByRole("button", { name: "Create member" }).click();
    // A refused save marks the field it names, explains beneath it and moves focus there.
    await expect(handle).toHaveAttribute("aria-invalid", "true");
    await expect(handle).toBeFocused();
    await expect(form.locator("#member-handle-error")).toHaveText(/^Handle: use lowercase letters/);
    const errorColor = await form.locator("#member-handle-error").evaluate(element => getComputedStyle(element).color);
    await expect(handle).toHaveCSS("border-top-color", errorColor);
    await expect(form.locator('input[name="email"]')).not.toHaveCSS("border-top-color", errorColor);
    await expect(form.locator('input[name="password"]')).not.toHaveAttribute("aria-invalid", "true");
    // Typing an @ and capitals is fine: the handle is stored as its lowercase form.
    await handle.fill(`@Admin-Spec-${stamp}`);
    await expect(handle).not.toHaveAttribute("aria-invalid", "true");
    await expect(form.locator("#member-handle-error")).toHaveCount(0);
    await form.getByRole("button", { name: "Create member" }).click();
    const row = page.getByRole("row").filter({ hasText: email });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Reader");
    await expect(row).toContainText(`@admin-spec-${stamp}`);
    const created = await page.request.get(`/api/users?limit=500`).then(response => response.json()) as { docs: { id: number; email: string }[] };
    const member = created.docs.find(doc => doc.email === email)!;
    expect(member).toBeTruthy();

    // A reader session cannot elevate itself or touch members; protected fields are refused whole.
    const reader = await browser.newContext();
    expect((await reader.request.post("http://localhost:4322/api/users/login", { data: { email, password } })).ok()).toBe(true);
    expect((await reader.request.patch(`http://localhost:4322/api/users/${member.id}`, { headers: origin, data: { role: "admin" } })).status()).toBe(403);
    expect((await reader.request.patch(`http://localhost:4322/api/users/${member.id}`, { headers: origin, data: { displayName: "Renamed by self" } })).status()).toBe(200);
    // Another site cannot use the session, and a new password needs the current one.
    expect((await reader.request.patch(`http://localhost:4322/api/users/${member.id}`, { headers: { Origin: "https://untrusted.invalid" }, data: { displayName: "Renamed elsewhere" } })).status()).toBe(403);
    expect((await reader.request.patch(`http://localhost:4322/api/users/${member.id}`, { headers: origin, data: { password: "Taken-over-password-1" } })).status()).toBe(400);
    expect((await reader.request.post("http://localhost:4322/api/admin", { headers: origin, data: { operation: "members.list" } })).status()).toBe(403);
    expect((await reader.request.get("http://localhost:4322/api/users")).status()).toBe(403);
    const readerPage = await reader.newPage();
    await readerPage.goto("/admin/members");
    await expect(readerPage).toHaveURL("/");
    await readerPage.close();

    // Repeated wrong passwords hold this browser back until an administrator lets it try again.
    for (let attempt = 0; attempt < 5; attempt++) expect((await reader.request.post("http://localhost:4322/api/users/login", { data: { email, password: "Wrong-password-1" } })).status()).toBe(401);
    expect((await reader.request.post("http://localhost:4322/api/users/login", { data: { email, password } })).status()).toBe(429);
    await page.reload();
    await expect(row.locator(".member-state")).toContainText("Paused");
    await row.getByRole("button", { name: `Actions for ${email}` }).click();
    await page.getByRole("menuitem", { name: "Allow sign-in now" }).click();
    await expect(row.locator(".member-state")).toHaveText("On");
    expect((await reader.request.post("http://localhost:4322/api/users/login", { data: { email, password } })).ok()).toBe(true);

    // A recovery link works once and signs the member in with the new password.
    const link = await page.request.post("/api/admin", { headers: origin, data: { operation: "members.reset_link", input: { id: member.id } } }).then(response => response.json()) as { data: { link: string } };
    const token = new URL(link.data.link).pathname.split("/").pop()!;
    const resetPage = await browser.newPage();
    await resetPage.goto(`/admin/reset/${token}`);
    await resetPage.getByLabel("New password", { exact: true }).fill("Replacement-password-9");
    await resetPage.getByLabel("Repeat the new password").fill("Replacement-password-9");
    await resetPage.getByRole("button", { name: "Show new password", exact: true }).click();
    await expect(resetPage.getByLabel("New password", { exact: true })).toHaveAttribute("type", "text");
    await expect(resetPage.getByLabel("Repeat the new password")).toHaveAttribute("type", "password");
    await resetPage.getByRole("button", { name: "Show repeated password", exact: true }).click();
    await expect(resetPage.getByLabel("Repeat the new password")).toHaveAttribute("type", "text");
    await resetPage.getByRole("button", { name: "Hide new password", exact: true }).click();
    await expect(resetPage.getByLabel("New password", { exact: true })).toHaveAttribute("type", "password");
    await resetPage.getByRole("button", { name: "Save password" }).click();
    await expect(resetPage).toHaveURL("/");
    await resetPage.close();
    expect((await reader.request.post("http://localhost:4322/api/users/login", { data: { email, password: "Replacement-password-9" } })).ok()).toBe(true);
    expect((await reader.request.post("http://localhost:4322/api/users/reset-password", { data: { token, password: "Another-password-9" } })).status()).toBe(403);

    // Disabling ends the reader's sessions at once.
    await row.getByRole("button", { name: `Actions for ${email}` }).click();
    await page.getByRole("menuitem", { name: "Turn off" }).click();
    await expect(row.locator(".member-state")).toHaveText("Off");
    expect((await reader.request.get("http://localhost:4322/api/users/me").then(response => response.json())).user).toBeNull();
    await reader.close();

    // Branding: the saved name is the first step of every breadcrumb.
    await page.goto("/admin/settings");
    const settings = await page.request.post("/api/admin", { headers: origin, data: { operation: "globals.get", input: { global: "site-settings" } } }).then(response => response.json()) as { data: { doc: { siteName: string; shortName: string } } };
    const site = page.locator("main form").filter({ hasText: "Project name" });
    await site.getByLabel("Project name").fill(`Spec Project ${stamp}`);
    await site.getByRole("button", { name: "Save identity" }).click();
    await expect(page.getByRole("status").filter({ hasText: "saved" })).toBeVisible();
    await page.reload();
    await expect(site.getByLabel("Project name")).toHaveValue(`Spec Project ${stamp}`);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: `Spec Project ${stamp}` })).toHaveAttribute("href", "/");
    await page.request.post("/api/admin", { headers: origin, data: { operation: "globals.save", input: { global: "site-settings", data: { siteName: settings.data.doc.siteName, shortName: settings.data.doc.shortName } } } });

    // Clean up the fixture member and document.
    await page.goto("/admin/members");
    await page.getByRole("row").filter({ hasText: email }).getByRole("button", { name: `Actions for ${email}` }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const deletion = page.getByRole("dialog");
    await deletion.getByRole("textbox").fill("someone-else@synthetic.invalid");
    await expect(deletion.getByRole("button", { name: "Delete member" })).toBeDisabled();
    await deletion.getByRole("textbox").fill(email);
    await deletion.getByRole("button", { name: "Delete member" }).click();
    await expect(page.getByRole("row").filter({ hasText: email })).toHaveCount(0);
});

test("boards are created and configured from their own pages, and Settings is project-wide", async ({ page }) => {
    await login(page, "admin@synthetic.invalid");
    const stamp = Date.now();

    // Settings is the project-wide hub; board configuration is not on it.
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "General", exact: true })).toBeVisible();
    // Boards has its own place in the menu, so Settings does not repeat it.
    await expect(page.locator("main.settings-page a[href=\"/boards\"]")).toHaveCount(0);
    await expect(page.locator("main.settings-page").first()).not.toContainText("Custom fields");
    await expect(page.locator("main.settings-page").first()).not.toContainText("Imported content");

    // Every board is listed, and each one opens its own settings.
    await page.goto("/boards");
    await expect(page.locator(".board-card").first()).toBeVisible();
    await page.getByRole("button", { name: "New board" }).click();
    const key = `SPEC${String(stamp).slice(-6)}`;
    const form = page.getByRole("form", { name: "Create a board" });
    await form.getByLabel("Name").fill(`Spec board ${stamp}`);
    await form.getByLabel("Board key").fill(key);
    await form.getByRole("button", { name: "Create board" }).click();
    const card = page.locator(".board-card").filter({ hasText: `Spec board ${stamp}` });
    await expect(card).toBeVisible();
    await expect(card).toContainText(key);

    // The gear opens board-only settings, including an editable timezone.
    await card.locator(".board-card-gear").click();
    await expect(page.getByRole("heading", { name: `Spec board ${stamp} settings` })).toBeVisible();
    await expect(page.locator(".fact-list")).toContainText(key);
    const timezoneForm = page.getByRole("form", { name: "Board timezone", exact: true });
    await timezoneForm.getByLabel("Timezone").fill("Invalid/Timezone");
    await timezoneForm.getByRole("button", { name: "Save timezone" }).click();
    await expect(page.locator(".save-status").getByRole("alert")).toContainText("Invalid IANA timezone");
    await timezoneForm.getByLabel("Timezone").fill("America/Chicago");
    await timezoneForm.getByRole("button", { name: "Save timezone" }).click();
    await expect(page.locator(".save-status")).toContainText("Timezone saved");
    await page.reload();
    await expect(timezoneForm.getByLabel("Timezone")).toHaveValue("America/Chicago");
    await expect(page.locator(".fact-list")).toContainText("America/Chicago");
    await page.getByText("Add a field", { exact: true }).click();
    const fieldForm = page.getByRole("form", { name: "Add a custom field" });
    await fieldForm.getByLabel("Field name").fill("Spec field");
    await fieldForm.getByRole("button", { name: "Add field" }).click();
    await expect(page.locator(".save-status")).toContainText("Added field Spec field");
    // The board is renamed in place, and its statuses can grow.
    const nameForm = page.getByRole("form", { name: "Board name", exact: true });
    await nameForm.getByLabel("Name").fill(`Spec board ${stamp} renamed`);
    await nameForm.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByRole("heading", { name: `Spec board ${stamp} renamed settings` })).toBeVisible();
    await expect(page.locator(".fact-list")).toContainText(key);
    const statusForm = page.getByRole("form", { name: "Add a status" });
    await statusForm.getByLabel("New status name").fill("Spec status");
    await statusForm.getByLabel("Category").selectOption("review");
    await statusForm.getByRole("button", { name: "Add status" }).click();
    await expect(page.locator(".save-status")).toContainText("Added status Spec status");
    await expect(page.getByLabel("Statuses Spec status")).toHaveValue("Spec status");

    // Archiving is reversible and reported on the boards list.
    await page.getByRole("button", { name: "Archive board" }).click();
    await expect(page.locator(".fact-list")).toContainText("Archived");
    await page.goto("/boards");
    await expect(page.getByRole("heading", { name: "Archived boards" })).toBeVisible();
});
