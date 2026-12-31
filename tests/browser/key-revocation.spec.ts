import { expect, test } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

test("key revocation commits before success and rejects later requests during concurrent use", async ({ page, browser }, testInfo) => {
    await page.request.post("/api/users/login", { data: { email: "admin@synthetic.invalid", password } });
    const reader = await browser.newContext();
    await reader.request.post("http://localhost:4322/api/users/login", { data: { email: "reader@synthetic.invalid", password } });
    const origin = { Origin: "http://localhost:4322" };
    let lastName = "";
    try {
        for (let round = 0; round < 4; round++) {
            lastName = `Concurrent revocation ${Date.now()}-${round}`;
            const created = await page.request.post("/api/v1/api-keys", { headers: origin, data: { name: lastName, scopes: ["wiki:read"], sectionScopes: [], boardIds: [] } });
            expect(created.status()).toBe(200);
            const { key, token } = (await created.json()).data;
            const endpoint = `/api/v1/api-keys/${key.id}`;
            const read = () => page.request.post("/mcp", { headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" }, data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
            expect((await read()).status()).toBe(200);
            if (round === 0) {
                expect((await reader.request.delete(`http://localhost:4322${endpoint}`, { headers: origin })).status()).toBe(403);
                expect((await page.request.delete(endpoint, { headers: { Origin: "https://untrusted.invalid" } })).status()).toBe(403);
                expect((await read()).status()).toBe(200);
            }
            const concurrent = Promise.all(Array.from({ length: 6 }, read));
            expect((await page.request.delete(endpoint, { headers: origin })).status()).toBe(204);
            for (const response of await Promise.all(Array.from({ length: 4 }, read))) expect(response.status()).toBe(401);
            await concurrent;
            expect((await page.request.delete(endpoint, { headers: origin })).status()).toBe(204);
        }
        expect((await page.request.delete("/api/v1/api-keys/invalid", { headers: origin })).status()).toBe(404);
        expect((await page.request.delete("/api/v1/api-keys/2147483647", { headers: origin })).status()).toBe(404);
        await page.goto("/admin/mcp?tab=all");
        await page.locator(".revoked-keys summary").click();
        const card = page.locator(".key-row").filter({ hasText: lastName });
        await expect(card.locator(".key-state")).toHaveText("Revoked");
        await card.screenshot({ path: testInfo.outputPath("revoked-key.png") });
    } finally {
        await reader.close();
    }
});
