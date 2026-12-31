import { expect, test, type Page } from "@playwright/test";
const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

/** Records everything the page's script policy stops, from the first byte. */
const watch = (page: Page) => page.addInitScript(() => {
    const blocked: string[] = []; (window as unknown as { blocked: string[] }).blocked = blocked;
    document.addEventListener("securitypolicyviolation", event => blocked.push(`${event.effectiveDirective} ${event.blockedURI || "inline"}`));
});
const blocked = (page: Page) => page.evaluate(() => (window as unknown as { blocked: string[] }).blocked);

test("a form sent before the page is ready keeps what was typed out of the address", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false }), page = await context.newPage();
    const sent: string[] = []; page.on("request", request => sent.push(`${request.method()} ${request.url()}`));
    await page.goto(`${baseURL}/login`);
    await page.getByLabel("Email", { exact: true }).fill("person@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill("Typed-too-early-1");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.poll(() => sent.some(line => line.startsWith("POST "))).toBe(true);
    await page.goto(`${baseURL}/admin/forgot`);
    expect(await page.locator("form").getAttribute("method")).toBe("post");
    expect(sent.join("\n")).not.toMatch(/person|Typed-too-early/);
    await context.close();
});

test("every page runs under a policy that allows its own scripts and nothing injected into it", async ({ page }) => {
    await watch(page);
    const first = await page.goto("/login"), second = await page.request.get("/login");
    const nonce = (policy: string | undefined) => /'nonce-([^']+)'/.exec(policy ?? "")?.[1];
    expect(nonce(first!.headers()["content-security-policy"])).toBeTruthy();
    expect(nonce(first!.headers()["content-security-policy"])).not.toBe(nonce(second.headers()["content-security-policy"]));
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    for (const path of ["/", "/about", "/activity", "/architecture", "/boards", "/changelog", "/code", "/context-guide", "/decisions", "/explore", "/knowledge", "/learn", "/milestones", "/notifications", "/pocs", "/search", "/settings", "/sources", "/tasks", "/account/email", "/account/notifications", "/admin/github", "/admin/inbound-email", "/admin/mcp", "/admin/members", "/admin/settings", "/admin/teams"]) {
        await page.goto(path);
        // React and the theme script both ran, so the policy let the page through. An open activity stream keeps the network busy, so this does not wait for quiet.
        await page.waitForFunction(() => [document.body, ...document.body.children].some(node => Object.keys(node).some(key => key.startsWith("__react"))));
        await expect(page.locator("html"), path).toHaveClass(/dark/);
        await page.waitForTimeout(300);
        expect(await blocked(page), path).toEqual([]);
    }
    // Moving between pages inside the app loads more scripts.
    await page.goto("/"); await page.getByRole("link", { name: "Milestones", exact: true }).first().click(); await expect(page).toHaveURL(/\/milestones/);
    expect(await blocked(page)).toEqual([]);
    // Markup that reached a page, however it got there, cannot run.
    await page.route("**/about", async route => {
        const response = await route.fetch(), body = await response.text();
        await route.fulfill({ response, body: body.replace(/<body[^>]*>/, opening => `${opening}<script>window.injected="script"</script><img src="/no-such-picture" onerror="window.injected='handler'"><a id="planted" href="javascript:void(window.injected='link')">open</a>`) });
    });
    await page.goto("/about");
    await page.waitForFunction(() => (window as unknown as { blocked: string[] }).blocked.length >= 2);
    await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#planted")?.click());
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { injected?: string }).injected ?? null)).toBeNull();
});
