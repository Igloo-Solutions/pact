import { test, expect, type Page } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

/** Revoke a live key from its row menu and wait for it to move under Revoked. */
async function revoke(page: Page, name: string) {
    await page.locator(".key-row").filter({ hasText: name }).getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Revoke", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Revoke key", exact: true }).click();
    await expect(page.locator(".key-row:not(.is-revoked)").filter({ hasText: name })).toHaveCount(0);
}

test("MCP setup creates a scoped key, authenticates separately and keeps setup text secret-free", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Show password", exact: true }).click();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Hide password", exact: true }).click();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.goto("/admin/mcp?tab=keys");
    await page.getByRole("button", { name: "Create key", exact: true }).first().click();
    const form = page.locator(".key-form");
    const permission = (scope: string) => form.locator(`input[name="scopes"][value="${scope}"]`);
    const name = `Synthetic install check ${Date.now()}`;
    await form.getByLabel("Name", { exact: true }).fill(name);
    // Select all, then Clear: one click each way, and a key without any permission is refused.
    await form.getByRole("button", { name: "Select all", exact: true }).click();
    await expect(form.locator('input[name="scopes"]:not(:checked)')).toHaveCount(0);
    await form.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(form.locator('input[name="scopes"]:checked')).toHaveCount(0);
    await form.getByRole("button", { name: "Create key", exact: true }).click();
    await expect(form.getByRole("alert")).toHaveText("Give the key at least one permission.");
    await permission("wiki:read").check();
    await permission("tasks:read").check();
    await form.locator('input[name="sectionScopes"][value="documentation"]').check();
    // New keys default to every board; this key is limited to one so the board check below proves the limit.
    await form.getByRole("radio", { name: "Only some", exact: true }).check();
    await form.getByRole("checkbox", { name: /^Synthetic demonstration/ }).check();
    await form.getByRole("button", { name: "Create key", exact: true }).click();
    await expect(page.locator(".new-key .key-token code")).toBeVisible();

    const token = await page.locator(".new-key .key-token code").innerText();
    await page.getByRole("button", { name: "Set up an agent with it", exact: true }).click();
    try {
        const installPrompt = await page.locator(".code-block").filter({ hasText: "Install prompt for any agent" }).locator("pre").innerText();
        expect(installPrompt.includes(token)).toBe(false);
        expect(installPrompt).toContain("separate visible terminal");
        expect(installPrompt).toContain("user scope");
        // Local scope is only ever removed, so an old local entry cannot outrank the new key; PACT is never added there.
        expect(installPrompt).not.toMatch(/mcp add[^\n]*--scope local/);
        expect(installPrompt).toContain("explicitly enabled wiki:approve grant");
        const more = page.getByRole("region", { name: "Set up one client yourself", exact: true });
        const setupText = await more.innerText();
        await more.getByRole("radio", { name: "Cursor", exact: true }).check();
        const configText = await more.locator(".code-block").filter({ hasText: "Cursor configuration" }).locator("pre").innerText();
        const config = JSON.parse(configText).mcpServers.pact;
        // Assert booleans so a failed assertion cannot print the secret.
        expect(config.headers.Authorization.includes(token)).toBe(false);
        expect(config.headers.Authorization).toBe("Bearer paste_key_in_private_client_config");
        expect(setupText.includes(token)).toBe(false);
        expect(setupText).toContain("--scope user");
        // Local scope is only ever removed, so an old local entry cannot outrank the new key; PACT is never added there.
        expect(setupText).not.toMatch(/mcp add[^\n]*--scope local/);
        await page.getByText("Agent instructions only, without the key").click();
        const prompt = await page.locator("details").filter({ hasText: "Agent instructions only" }).locator(".code-block pre").innerText();
        expect(prompt.includes(token)).toBe(false);
        expect(prompt).not.toContain("Authorization:");
        expect(prompt).toContain("explicitly enabled wiki:approve grant");
        const outcomes = await page.evaluate(async ({ url, headers }) => {
            const call = async (name: string, input: unknown) => {
                const response = await fetch(url, {
                    method: "POST",
                    headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
                    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { input } } }),
                });
                const body = await response.json();
                return { status: response.status, result: body.result };
            };
            const boards = await call("boards.list", {});
            const records = await call("context.read", { area: "records", limit: 1 });
            const pocs = await call("pocs.list", {});
            return {
                boardKeys: JSON.parse(boards.result.content[0].text).map((board: { key: string }) => board.key),
                recordsOk: records.status === 200 && !records.result.isError,
                pocsDenied: pocs.result.isError === true,
            };
        }, { url: config.url, headers: { Authorization: `Bearer ${token}` } });
        expect(outcomes).toEqual({ boardKeys: ["DEMO"], recordsOk: true, pocsDenied: true });
    } finally {
        await page.goto("/admin/mcp?tab=keys");
        await revoke(page, name);
    }
});

test("a member who is not an administrator connects an agent and gets an identity for it", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("editor@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.locator(".workspace-sidebar").getByRole("link", { name: "Connect an agent", exact: true }).click();
    await expect(page).toHaveURL("/admin/mcp");
    await expect(page.getByRole("tab")).toHaveText(["Install", "My keys"]);
    await expect(page.locator(".settings-nav")).toHaveCount(0);
    await page.goto("/admin/mcp?tab=keys");
    await page.getByRole("button", { name: "Create key", exact: true }).first().click();
    const form = page.locator(".key-form");
    const name = `Synthetic member agent ${Date.now()}`;
    await form.getByLabel("Name", { exact: true }).fill(name);
    await form.getByRole("button", { name: "Create key", exact: true }).click();
    await expect(page.locator(".new-key .key-token code")).toBeVisible();
    await page.goto("/admin/mcp?tab=keys");
    const card = page.locator(".key-row").filter({ hasText: name });
    try {
        await expect(card.locator(".agent-handle")).toHaveText(/^@editor[\w-]*-agent[\w-]*$/);
        const handle = await card.locator(".agent-handle").innerText();
        // The next key defaults to the same identity rather than creating another.
        await page.getByRole("button", { name: "Create key", exact: true }).first().click();
        await expect(form.getByLabel("Works as").locator("option").first()).toHaveText(handle);
        await form.getByRole("button", { name: "Cancel", exact: true }).click();
    } finally {
        await revoke(page, name);
    }
});

test("an administrator links the team setup guide that every member then sees on the Install tab", async ({ page, browser, baseURL }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.goto("/admin/mcp");
    await expect(page.getByRole("link", { name: "Open the team setup guide" })).toHaveCount(0);
    await expect(page.locator(".install").filter({ visible: true })).toContainText("Have your own guide for people who are not developers?");
    const prompt = await page.locator(".code-block").filter({ hasText: "Install prompt for any agent", visible: true }).locator("pre").innerText();
    expect(prompt).toContain("System Settings > Privacy & Security > Automation");
    await page.getByText("If the terminal does not open", { exact: false }).filter({ visible: true }).click();
    await expect(page.locator(".install").filter({ visible: true })).toContainText("Not authorized to send Apple events to Terminal");
    const powershell = await page.locator(".code-block").filter({ hasText: "Claude Code, PowerShell", visible: true }).locator("pre").innerText();
    expect(powershell.split("\n")[0]).toBe("& {");

    const guide = page.getByRole("form", { name: "Agent setup guide" });
    const save = async (value: string) => {
        await page.goto("/admin/settings");
        await guide.getByLabel("Guide address").fill(value);
        await guide.getByRole("button", { name: "Save setup guide" }).click();
    };
    try {
        await save("javascript:alert(1)");
        await expect(page.locator("main").filter({ visible: true }).locator("p[role=alert]")).toContainText("setupGuideUrl must be an http or https address");
        await save("/knowledge?id=synthetic-guide");
        await expect(page.getByRole("status").filter({ hasText: "Setup guide saved." })).toBeVisible();
        const member = await browser.newPage({ baseURL });
        try {
            await member.goto("/login");
            await member.getByLabel("Email", { exact: true }).fill("editor@synthetic.invalid");
            await member.getByLabel("Password", { exact: true }).fill(password!);
            await member.getByRole("button", { name: "Sign in", exact: true }).click();
            await expect(member).toHaveURL("/");
            await member.goto("/admin/mcp");
            const link = member.locator(".callout").filter({ visible: true }).getByRole("link", { name: "Open the team setup guide" });
            await expect(link).toHaveAttribute("href", "/knowledge?id=synthetic-guide");
            await expect(link).toHaveAttribute("rel", "noopener noreferrer");
        } finally { await member.close(); }
    } finally {
        await save("");
        await expect(page.getByRole("status").filter({ hasText: "Setup guide saved." })).toBeVisible();
    }
});
