import { createHmac } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD, secret = process.env.PACT_INBOUND_EMAIL_SECRET;
test.skip(!password, "Set the isolated synthetic fixture password");
test.skip(process.env.PACT_INBOUND_EMAIL_ENABLED !== "true" || !secret, "Set the synthetic inbound email switch and secret for the server and this run");

async function login(page: Page, email: string) {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
}
/** What a mailbox-side forwarder sends: the raw message, a timestamp and an HMAC over both. */
async function forward(request: APIRequestContext, to: string, subject: string, signWith = secret!) {
    const raw = Buffer.from(["From: Browser Sender <sender@customer.example>", `To: ${to}`, `Subject: ${subject}`, `Message-ID: <${crypto.randomUUID()}@browser.example>`, "Content-Type: text/plain; charset=UTF-8", "", "Sent by the browser scenario.", ""].join("\r\n"));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = `sha256=${createHmac("sha256", signWith).update(`${timestamp}.`).update(raw).digest("hex")}`;
    return request.post("/api/inbound-email", { data: raw, headers: { "Content-Type": "message/rfc822", "X-PACT-Timestamp": timestamp, "X-PACT-Signature": signature, "X-PACT-Transport": "browser-scenario" } });
}

test("an administrator routes an address to a board, mail becomes a task, and unrouted mail stays visible", async ({ page, browser, playwright, baseURL }) => {
    const stamp = Date.now(), address = `intake-${stamp}@intake.example`, routed = `Routed message ${stamp}`, stray = `Stray message ${stamp}`;
    await login(page, "admin@synthetic.invalid");
    await page.goto("/settings");
    await page.getByRole("link", { name: /Email intake/ }).first().click();
    await expect(page).toHaveURL("/admin/inbound-email");
    await expect(page.getByRole("heading", { name: "Email intake", exact: true })).toBeVisible();
    await expect(page.getByText(baseURL + "/api/inbound-email")).toBeVisible();
    // The secret is the operator's: the page says whether one is set and never shows it.
    await expect(page.locator("main").filter({ visible: true })).not.toContainText(secret!);

    await page.getByRole("button", { name: "Add a route" }).click();
    await page.getByRole("group", { name: "New route" }).getByLabel("Recipient address").fill(address);
    const fixture = await page.evaluate(async () => {
        const response = await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "members.list", input: {} }) });
        return (await response.json()).data.docs.find((member: { email: string }) => member.email === "editor@synthetic.invalid");
    });
    expect(fixture.handle).toBeTruthy();
    const editor = page.getByRole("group", { name: address });
    await editor.getByLabel("Board", { exact: true }).selectOption({ label: "Synthetic demonstration" });
    await editor.getByLabel("Type", { exact: true }).selectOption("request");
    await editor.getByLabel("Status", { exact: true }).selectOption("todo");
    await editor.getByRole("group", { name: "Make available to" }).getByRole("checkbox", { name: "@" + fixture.handle, exact: true }).check();
    // The tester answers from the routes being edited, before they are saved: a +tag follows its address.
    await page.getByPlaceholder(/Test an address/).fill(`intake-${stamp}+web@intake.example`);
    await expect(page.getByText(/the part after \+ is ignored/)).toContainText("Synthetic demonstration");
    await page.getByRole("checkbox", { name: "Accept inbound email in this workspace" }).check();
    await expect(page.getByRole("region", { name: "Unsaved email intake changes" })).toBeVisible();
    await page.getByRole("button", { name: "Save email intake" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Email intake settings saved." })).toBeVisible();
    await expect(page.getByRole("region", { name: "Unsaved email intake changes" })).toHaveCount(0);
    await page.reload();
    const saved = page.getByRole("group", { name: address });
    await expect(saved).toContainText("Synthetic demonstration");
    await saved.getByRole("button", { name: "Edit" }).click();
    await expect(saved.getByRole("group", { name: "Make available to" }).getByRole("checkbox", { name: "@" + fixture.handle, exact: true })).toBeChecked();
    await expect(saved.getByLabel("Recipient address")).toHaveValue(address);
    await expect(page.getByRole("checkbox", { name: "Accept inbound email in this workspace" })).toBeChecked();
    await expect(page.getByText("Receiving mail", { exact: true })).toBeVisible();

    // An unsigned caller, and one signing with another secret, are refused without detail.
    const outside = await playwright.request.newContext({ baseURL });
    expect((await outside.post("/api/inbound-email", { data: "x", headers: { "Content-Type": "message/rfc822" } })).status()).toBe(401);
    expect((await forward(outside, address, routed, "not-the-secret-not-the-secret-not-the-secret")).status()).toBe(401);
    const accepted = await forward(outside, address, routed);
    expect(accepted.status()).toBe(202);
    expect((await accepted.json()).data).toMatchObject({ state: "processed", duplicate: false });
    const unrouted = await forward(outside, `nobody-${stamp}@intake.example`, stray);
    expect((await unrouted.json()).data).toMatchObject({ state: "unrouted", reason: "no_route" });
    await outside.dispose();

    await page.reload();
    await page.getByRole("tab", { name: /^Messages/ }).click();
    await expect(page).toHaveURL(/#messages$/);
    const strayRow = page.getByRole("row").filter({ hasText: stray });
    await expect(strayRow).toContainText("No route for this recipient");
    await expect(strayRow).toContainText(`nobody-${stamp}@intake.example`);
    await page.getByRole("group", { name: "Message state" }).getByRole("button", { name: /^Became tasks/ }).click();
    const routedRow = page.getByRole("row").filter({ hasText: routed });
    await expect(routedRow).toContainText("Browser Sender");
    await page.getByRole("searchbox", { name: "Search messages" }).fill(`Stray message ${stamp}`);
    await expect(routedRow).toHaveCount(0);
    await page.getByRole("searchbox", { name: "Search messages" }).fill(routed);
    await routedRow.getByRole("link").click();
    await expect(page).toHaveURL(/\/tasks\?boardId=.+taskId=/);
    await expect(page.getByText(routed).first()).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Assignee", exact: true })).toContainText("Available");

    // The tab is part of the address, so a link straight to the queue opens it.
    await page.goto("/admin/inbound-email#messages");
    await page.getByRole("row").filter({ hasText: stray }).getByRole("button", { name: "Dismiss" }).click();
    await page.getByRole("dialog", { name: "Dismiss this message?" }).getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Message dismissed." })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: stray })).toHaveCount(0);

    // Agents manage the same settings through MCP; the page says which keys can.
    await page.getByRole("tab", { name: /^Agent access/ }).click();
    await expect(page.getByRole("heading", { name: "Agent access" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage keys" })).toHaveAttribute("href", "/admin/mcp");

    // Members who are not administrators reach neither the page's data nor its actions.
    const context = await browser.newContext(), reader = await context.newPage();
    await login(reader, "reader@synthetic.invalid");
    for (const operation of ["inbound_email.settings", "inbound_email.list"]) {
        const refused = await reader.request.post("/api/pact", { data: { operation, input: {} }, headers: { Origin: baseURL! } });
        expect(refused.status()).toBe(403);
    }
    await context.close();
});

test("an administrator's agent key with email:manage reads and changes email intake over MCP, and a key without it is refused", async ({ page }) => {
    await login(page, "admin@synthetic.invalid");
    const result = await page.evaluate(async () => {
        const issue = async (scopes: string[]) => (await fetch("/api/v1/api-keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: `Synthetic intake agent ${crypto.randomUUID().slice(0, 8)}`, scopes, sectionScopes: [], allBoards: true, expiresAt: new Date(Date.now() + 3600000).toISOString() }) }).then(response => response.json())).data;
        const mcp = async (token: string, name: string, input: unknown) => {
            const response = await fetch("/mcp", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { input } } }) });
            const body = await response.json();
            return { status: response.status, isError: !!body.result?.isError, value: JSON.parse(body.result.content[0].text) };
        };
        const plain = await issue(["tasks:read", "tasks:write"]), granted = await issue(["tasks:read", "tasks:write", "email:manage"]);
        try {
            const refused = await mcp(plain.token, "inbound_email.settings", {});
            const settings = await mcp(granted.token, "inbound_email.settings", {});
            // A switch-only change leaves the routes alone; the original switch is then put back.
            const paused = await mcp(granted.token, "inbound_email.configure", { enabled: false, expectedVersion: settings.value.version, idempotencyKey: crypto.randomUUID() });
            const restored = await mcp(granted.token, "inbound_email.configure", { enabled: settings.value.enabled, expectedVersion: paused.value.version, idempotencyKey: crypto.randomUUID() });
            const queue = await mcp(granted.token, "inbound_email.list", { attention: true, limit: 5 });
            return { grantedScopes: granted.key.scopes, refused, settings, paused, restored, queue };
        } finally {
            for (const key of [plain, granted]) await fetch(`/api/v1/api-keys/${key.key.id}`, { method: "DELETE" });
        }
    });
    expect(result.grantedScopes).toContain("email:manage");
    expect(result.refused).toMatchObject({ status: 200, isError: true, value: { error: { code: "FORBIDDEN" } } });
    expect(result.settings.isError).toBe(false);
    expect(result.settings.value.agentAccess).toBeUndefined();
    expect(JSON.stringify(result.settings.value)).not.toContain(secret!);
    expect(result.paused.value).toMatchObject({ enabled: false, definition: result.settings.value.definition });
    expect(result.restored.value).toMatchObject({ enabled: result.settings.value.enabled, definition: result.settings.value.definition });
    expect(result.queue).toMatchObject({ isError: false, value: { data: expect.any(Array) } });
});
