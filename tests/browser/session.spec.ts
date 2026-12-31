import { test, expect } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");
const headers = { Origin: "http://localhost:4322" };

test("month-long cookies renew during activity, survive reopening, and stay revoked after sign-out", async ({ page, browser }) => {
    await page.clock.install();
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("reader@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    const renewed = page.waitForResponse(response => response.url().endsWith("/api/users/refresh-token") && response.status() === 200);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await renewed;
    const cookie = (await page.context().cookies()).find(item => item.name === "payload-token")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.expires - Date.now() / 1000).toBeGreaterThan(29 * 24 * 3600);
    expect(cookie.expires - Date.now() / 1000).toBeLessThanOrEqual(30 * 24 * 3600);
    // Reopening the browser with its existing cookie must not ask for another login.
    const reopened = await browser.newContext({ storageState: await page.context().storageState() });
    const secondTab = await reopened.newPage(); await secondTab.goto("/tasks");
    await expect(secondTab.locator(".board-page h1").filter({ visible: true })).toBeVisible();
    await reopened.close();
    await page.clock.setSystemTime(Date.now() + 2 * 3600_000);
    const activeRenewal = page.waitForResponse(response => response.url().endsWith("/api/users/refresh-token") && response.status() === 200);
    await page.keyboard.press("Tab"); await activeRenewal;
    const crossSite = await page.request.post("/api/users/refresh-token", { headers: { Origin: "https://untrusted.invalid" } });
    expect(crossSite.status()).toBe(403);
    let reached!: () => void, release!: () => void;
    const refreshing = new Promise<void>(resolve => { reached = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    let logoutRequests = 0;
    page.on("request", request => { if (request.url().endsWith("/api/users/logout")) logoutRequests++; });
    await page.route("**/api/users/refresh-token", async route => { reached(); await held; await route.continue(); });
    await page.clock.setSystemTime(Date.now() + 4 * 3600_000);
    await page.keyboard.press("Tab"); await refreshing;
    await page.locator(".user-menu summary").click();
    await page.getByRole("button", { name: "Log out", exact: true }).click();
    expect(logoutRequests).toBe(0); // Sign-out waits for the in-flight renewal before revoking it.
    release();
    await expect(page).toHaveURL(/\/login/);
    // Even the still-unexpired pre-logout token cannot revive the removed server session.
    const stale = await browser.newContext();
    await stale.addCookies([cookie]);
    expect((await stale.request.get("http://localhost:4322/api/users/me").then(response => response.json())).user).toBeNull();
    expect((await stale.request.post("http://localhost:4322/api/users/refresh-token", { headers: { Origin: "http://localhost:4322" } })).status()).toBe(403);
    await stale.close();
});

test("disabled accounts cannot renew an existing session", async ({ browser, request }) => {
    await request.post("/api/users/login", { data: { email: "admin@synthetic.invalid", password } });
    const response = await request.post("/api/users", { headers, data: { email: `session-${Date.now()}@synthetic.invalid`, password, role: "reader" } });
    expect(response.ok()).toBe(true);
    const user = (await response.json()).doc;
    const context = await browser.newContext();
    try {
        expect((await context.request.post("http://localhost:4322/api/users/login", { data: { email: user.email, password } })).ok()).toBe(true);
        expect((await request.patch(`/api/users/${user.id}`, { headers, data: { disabled: true } })).ok()).toBe(true);
        const refresh = await context.request.post("http://localhost:4322/api/users/refresh-token", { headers: { Origin: "http://localhost:4322" } });
        expect(refresh.status()).toBe(403);
        expect(refresh.headers()["set-cookie"]).toBeUndefined();
    } finally {
        await context.close();
        await request.delete(`/api/users/${user.id}`, { headers });
    }
});

test("concurrent renewal keeps authenticated reads and separate logins intact", async ({ browser, request }) => {
    await request.post("/api/users/login", { data: { email: "admin@synthetic.invalid", password } });
    const created = await request.post("/api/users", { headers, data: { email: `parallel-session-${Date.now()}@synthetic.invalid`, password, role: "reader", displayName: "Session fixture" } });
    expect(created.ok()).toBe(true);
    const user = (await created.json()).doc;
    const first = await browser.newContext(), second = await browser.newContext();
    try {
        for (const context of [first, second]) expect((await context.request.post("http://localhost:4322/api/users/login", { data: { email: user.email, password } })).ok()).toBe(true);
        for (let round = 0; round < 5; round++) {
            const renewals = Array.from({ length: 4 }, () => first.request.post("http://localhost:4322/api/users/refresh-token", { headers: { Origin: "http://localhost:4322" } }));
            const reads = Array.from({ length: 4 }, () => second.request.get("http://localhost:4322/api/users/me"));
            for (const response of await Promise.all(renewals)) {
                expect(response.status()).toBe(200);
                const result = await response.json();
                expect(result.user).toMatchObject({ id: user.id, collection: "users" });
                expect(result).not.toHaveProperty("refreshedToken");
                expect(result.user).not.toHaveProperty("hash");
                expect(result.user).not.toHaveProperty("salt");
            }
            for (const response of await Promise.all(reads)) expect((await response.json()).user).toMatchObject({ id: user.id, displayName: "Session fixture" });
        }
        expect((await first.request.post("http://localhost:4322/api/users/logout", { headers: { Origin: "http://localhost:4322" } })).ok()).toBe(true);
        expect((await first.request.post("http://localhost:4322/api/users/refresh-token", { headers: { Origin: "http://localhost:4322" } })).status()).toBe(403);
        expect((await second.request.get("http://localhost:4322/api/users/me").then(response => response.json())).user.id).toBe(user.id);
        expect((await first.request.post("http://localhost:4322/api/users/login", { data: { email: user.email, password } })).ok()).toBe(true);
        const [saved, renewed] = await Promise.all([
            request.patch(`/api/users/${user.id}`, { headers, data: { displayName: "Updated during renewal" } }),
            second.request.post("http://localhost:4322/api/users/refresh-token", { headers: { Origin: "http://localhost:4322" } }),
        ]);
        expect(saved.ok()).toBe(true); expect(renewed.ok()).toBe(true);
        expect((await first.request.get("http://localhost:4322/api/users/me").then(response => response.json())).user.displayName).toBe("Updated during renewal");
        expect((await second.request.post("http://localhost:4322/api/users/logout?allSessions=true", { headers: { Origin: "http://localhost:4322" } })).ok()).toBe(true);
        expect((await first.request.get("http://localhost:4322/api/users/me").then(response => response.json())).user).toBeNull();
    } finally {
        await first.close(); await second.close();
        await request.delete(`/api/users/${user.id}`, { headers });
    }
});
