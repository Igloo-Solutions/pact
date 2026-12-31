import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

test("signing in before the page has loaded keeps the password out of the address", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false }), page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("early@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill("not-a-real-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
    expect(page.url()).not.toContain("early");
    await context.close();
});

test("login theme, reduced motion, password control and mobile accessibility", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Think together. Remember together." })).toBeVisible();
    await expect(page.locator(".login-story").getByRole("img", { name: "PACT", exact: true })).toBeVisible();
    await expect(page.locator('.synapse-cloud[data-state="still"] canvas, .synapse-cloud[data-state="fallback"] .team-network')).toBeVisible();
    expect(await page.locator(".login-page").evaluate(root => root.getAnimations({ subtree: true }).length)).toBe(0);
    await expect(page.getByRole("button", { name: "Pause background animation" })).toBeHidden();
    const input = page.getByLabel("Password", { exact: true });
    await input.fill("Synthetic-visibility-test");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(input).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Hide password" }).click();
    await expect(input).toHaveAttribute("type", "password");
    for (const theme of ["light", "dark"]) {
        if (!(await page.locator("html").getAttribute("class"))?.includes(theme)) await page.getByRole("button", { name: "Toggle color theme" }).click();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        const audit = await new AxeBuilder({ page }).include(".login-page").withTags(["wcag2a", "wcag2aa"]).analyze();
        expect(audit.violations).toEqual([]);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("sign-in animation pauses and resumes, and the phone picture has its own space", async ({ page }) => {
    await page.goto("/login");
    const story = page.locator(".login-story");
    const cloud = page.locator(".synapse-cloud");
    await expect(cloud).toHaveAttribute("data-state", /^(running|fallback)$/);
    const fallback = await cloud.getAttribute("data-state") === "fallback";
    const state = () => fallback
        ? cloud.evaluate(root => root.getAnimations({ subtree: true }).some(a => a.playState === "running") ? "running" : "paused")
        : cloud.getAttribute("data-state");
    await expect.poll(state).toBe("running");
    await page.getByRole("button", { name: "Pause background animation" }).click();
    await expect.poll(state).toBe("paused");
    await page.getByRole("button", { name: "Play background animation" }).click();
    await expect.poll(state).toBe("running");
    await page.setViewportSize({ width: 390, height: 844 });
    const [heading, panel] = await Promise.all([story.locator(".login-story-copy").boundingBox(), page.locator(".login-panel").boundingBox()]);
    expect(panel!.y).toBeGreaterThan(heading!.y + heading!.height);
    await expect(cloud).toHaveCSS("position", "fixed");
    expect(await cloud.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeInViewport({ ratio: 1 });
});

test("workspace search, theme persistence, reading outline and mobile navigation", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/", { timeout: 30000 });
    await expect(page.locator(".dash-page[data-ready=true]").filter({ visible: true })).toBeVisible();
    const dialog = page.getByRole("dialog");
    // A slow page may still be hydrating, so the shortcut is pressed until it is heard.
    await expect(async () => { await page.keyboard.press("Control+k"); await expect(dialog).toBeVisible({ timeout: 1000 }); }).toPass();
    await dialog.getByRole("textbox", { name: "Search knowledge and sources" }).fill(crypto.randomUUID().replaceAll("-", ""));
    await expect(dialog.getByText(/No matches for/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Search knowledge and sources" })).toBeFocused();
    for (const theme of ["light", "dark"]) {
        if (!(await page.locator("html").getAttribute("class"))?.includes(theme)) await page.getByRole("button", { name: "Toggle color theme" }).click();
        await page.reload();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect(page.locator(".dash-page[data-ready=true]").filter({ visible: true })).toBeVisible();
        const audit = await new AxeBuilder({ page }).include(".app-shell").withTags(["wcag2a", "wcag2aa"]).analyze();
        expect(audit.violations).toEqual([]);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.route("**/api/pact", async route => {
        const body = route.request().postDataJSON();
        if (!["context.read", "context.search"].includes(body.operation)) return route.continue();
        const records = [{ id: "1c813898-de37-48ac-9cff-e3b01c367f91", title: "Synthetic reading example", revision: 1, selected_revision: 1, classification: "legacy", body: "## Capture evidence\nSynthetic source text.\n\n## Review changes\nSynthetic review text.\n<img src=x onerror=\"window.__pactUnsafe=true\">", conflicted: false }];
        if ((body.input.search ?? body.input.query) === "another" || body.input.id === "2c813898-de37-48ac-9cff-e3b01c367f91") records[0] = { ...records[0], id: "2c813898-de37-48ac-9cff-e3b01c367f91", title: "Another reading example", body: "## Updated document\nThe newly selected record.\n\n## Next section\nSynthetic content.\n\n```json\n{ \"example\": true }\n```" };
        return route.fulfill({ json: { data: body.operation === "context.search" ? { data: records.map(r => ({ ...r, kind: "record", href: `/knowledge?id=${r.id}&revision=${r.revision}` })), hasMore: false, nextOffset: null } : body.input.area === "records" ? records : [] } });
    });
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").getByRole("textbox").fill("reading");
    await page.getByRole("dialog").getByRole("link", { name: /Synthetic reading example/ }).click();
    await expect(page).toHaveURL(/\/knowledge\?id=/);
    const outline = page.getByRole("navigation", { name: "On this page" });
    await expect(outline.getByRole("link", { name: "Review changes" })).toBeVisible();
    await outline.getByRole("link", { name: "Review changes" }).click();
    await expect(page).toHaveURL(/#pact-section-2$/);
    expect(await page.evaluate(() => "__pactUnsafe" in window)).toBe(false);
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").getByRole("textbox").fill("another");
    await page.getByRole("dialog").getByRole("link", { name: /Another reading example/ }).click();
    await expect(page.getByRole("heading", { name: "Updated document" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Capture evidence" })).toHaveCount(0);
    for (const theme of ["light", "dark"]) {
        if (!(await page.locator("html").getAttribute("class"))?.includes(theme)) await page.getByRole("button", { name: "Toggle color theme" }).click();
        const audit = await new AxeBuilder({ page }).include("#workspace-content").withTags(["wcag2a", "wcag2aa"]).analyze();
        expect(audit.violations).toEqual([]);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("dialog").getByRole("link", { name: "Sources", exact: true }).click();
    await expect(page).toHaveURL("/sources");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("the menu is compact, every group folds, and the menu remembers it", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/", { timeout: 30000 });
    const menu = page.getByRole("navigation", { name: "Primary" }).first();
    await page.evaluate(() => localStorage.removeItem("pact.nav.folded"));
    await page.reload();
    for (const group of ["Workspace", "Knowledge", "Resources"]) await expect(menu.getByRole("button", { name: group })).toHaveAttribute("aria-expanded", "true");
    // Each row takes 32px with its margins, so a project with a few boards fits a 768px screen. Shared test databases hold many boards, so the menu height itself is not asserted.
    expect(await menu.getByRole("link", { name: "Overview" }).evaluate(link => link.getBoundingClientRect().height + parseFloat(getComputedStyle(link).marginTop) * 2)).toBeLessThanOrEqual(32);
    const knowledge = menu.getByRole("button", { name: "Knowledge" });
    await expect(async () => { if (await knowledge.getAttribute("aria-expanded") === "true") await knowledge.click(); await expect(menu.getByRole("link", { name: "Wiki" })).toHaveCount(0, { timeout: 1000 }); }).toPass();
    await page.reload();
    await expect(menu.getByRole("button", { name: "Knowledge" })).toHaveAttribute("aria-expanded", "false");
    await expect(menu.getByRole("link", { name: "Activity" })).toBeVisible();
    await page.goto("/knowledge");
    // A folded group opens on its own pages, so the current page is always in view.
    await expect(menu.getByRole("link", { name: "Wiki" })).toHaveAttribute("aria-current", "page");
    await page.evaluate(() => localStorage.removeItem("pact.nav.folded"));
});
