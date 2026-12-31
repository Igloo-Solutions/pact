import { test, expect } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");
const origin = { Origin: "http://localhost:4322" };

test("enables approval on an existing key and records decisions without a browser session", async ({ page, browser }) => {
    await page.request.post("/api/users/login", { data: { email: "admin@synthetic.invalid", password } });
    const call = async (operation: string, input: unknown) => {
        const response = await page.request.post("/api/pact", { headers: origin, data: { operation, input } });
        expect(response.ok()).toBe(true); return (await response.json()).data;
    };
    const members = await call("members.list", {}) as { id: string; email: string }[];
    const admin = members.find(member => member.email === "admin@synthetic.invalid")!;
    const title = `Delegated decision ${Date.now()}`, body = "# Synthetic agreement\n\nRead the evidence before deciding.";
    const source = await call("context.capture", { title, body, duplicate: "new-source", provenance: { originPath: "synthetic delegated approval", type: "test", conversionMethod: "Synthetic text" }, idempotencyKey: crypto.randomUUID() });
    const newDocumentReason = "A separate synthetic subject used only for the delegated approval contract.";
    const checked = await call("context.preflight", { documentMode: "new", title, body, baseRevision: 0, newDocumentReason });
    const p = await call("context.propose", { documentMode: "new", title, body, slug: title.toLowerCase().replaceAll(" ", "-"), baseRevision: 0, newDocumentReason,
        comparedRecords: checked.relatedMasters.map((record: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: record.recordId, revision: record.revision, ...(record.pending ? { proposalId: record.pending.id, proposalRevision: record.pending.revision } : {}) })),
        sources: [{ sourceId: source.id, revision: 1 }], kind: "ordinary", approvers: [admin.id], owner: admin.id, rationale: "Verify explicit sponsor delegation with synthetic evidence.", nextAction: "Review through MCP", reviewOn: null, idempotencyKey: crypto.randomUUID() });
    const name = `Delegated key ${Date.now()}`;
    const made = await page.request.post("/api/v1/api-keys", { headers: origin, data: { name, agentId: null, scopes: ["wiki:read"], sectionScopes: ["documentation"] } });
    expect(made.ok()).toBe(true);
    const { key, token } = (await made.json()).data;
    const agent = await browser.newContext(); // No member session, only the bearer credential.
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" };
    const args = { proposalId: p.id, revision: p.revision, policyRevision: p.policy_revision, baseRevision: p.base_revision, decision: "object", reason: "The sponsor requested a clarification.", idempotencyKey: crypto.randomUUID() };
    const mcp = async (input: unknown) => {
        const response = await agent.request.post("http://localhost:4322/mcp", { headers, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context.vote", arguments: { input } } } });
        expect(response.status()).toBe(200); return (await response.json()).result;
    };
    try {
        expect((await mcp(args)).isError).toBe(true);
        await page.goto("/admin/mcp?tab=keys");
        const card = page.locator(".key-row").filter({ hasText: name }), sheet = page.locator(".key-form");
        const approval = sheet.locator('input[name="scopes"][value="wiki:approve"]'), save = sheet.getByRole("button", { name: "Save changes", exact: true });
        await card.getByRole("button", { name, exact: true }).click();
        await approval.check();
        await expect(sheet).toContainText("this key can record agreement in your name");
        await save.click();
        await expect(sheet).toHaveCount(0);
        await expect(card.locator(".key-access dd")).toHaveAttribute("title", /wiki:approve/);
        const objected = await mcp(args);
        expect(objected.isError).not.toBe(true);
        expect(JSON.parse(objected.content[0].text)).toMatchObject({ user_id: admin.id, key_id: key.keyId, decision: "object" });
        const approvedArgs = { ...args, decision: "approve", reason: "The sponsor accepts the exact synthetic wording.", idempotencyKey: crypto.randomUUID() };
        const approved = await agent.request.post("http://localhost:4322/api/pact", { headers, data: { operation: "context.vote", input: approvedArgs } });
        expect(approved.ok()).toBe(true);
        const result = (await approved.json()).data;
        expect(result.applied).toBeDefined();
        const replay = await agent.request.post("http://localhost:4322/api/pact", { headers, data: { operation: "context.vote", input: approvedArgs } });
        expect((await replay.json()).data.id).toBe(result.id);
        await page.goto(`/decisions?id=${p.id}`);
        await page.getByText("Every response, including earlier wordings", { exact: true }).click();
        await expect(page.locator(".vote-history")).toContainText("via MCP key");
        await page.goto("/admin/mcp?tab=keys");
        await card.getByRole("button", { name, exact: true }).click();
        await approval.uncheck();
        await save.click();
        await expect(sheet).toHaveCount(0);
        await expect(card.locator(".key-access dd")).not.toHaveAttribute("title", /wiki:approve/);
        expect((await mcp(approvedArgs)).isError).toBe(true);
    } finally {
        await agent.close();
        await page.request.delete(`/api/v1/api-keys/${key.id}`, { headers: origin });
    }
});

test("an administrator cannot delegate another member's vote and a key cannot upgrade itself", async ({ page, browser }) => {
    await page.request.post("/api/users/login", { data: { email: "admin@synthetic.invalid", password } });
    const members = (await (await page.request.post("/api/pact", { headers: origin, data: { operation: "members.list", input: {} } })).json()).data as { id: string; email: string }[];
    const sponsorId = members.find(member => member.email === "reader@synthetic.invalid")!.id;
    const denied = await page.request.post("/api/v1/api-keys", { headers: origin, data: { name: "Forbidden third-party consent", sponsorId, scopes: ["wiki:read", "wiki:approve"], sectionScopes: ["documentation"] } });
    expect(denied.status()).toBe(403);
    const made = await page.request.post("/api/v1/api-keys", { headers: origin, data: { name: "Synthetic other sponsor", sponsorId, scopes: ["wiki:read"], sectionScopes: ["documentation"] } });
    expect(made.ok()).toBe(true);
    const { key, token } = (await made.json()).data;
    const agent = await browser.newContext();
    try {
        expect((await page.request.patch(`/api/v1/api-keys/${key.id}`, { headers: origin, data: { approvalEnabled: true } })).status()).toBe(403);
        expect((await agent.request.patch(`http://localhost:4322/api/v1/api-keys/${key.id}`, { headers: { Authorization: `Bearer ${token}` }, data: { approvalEnabled: true } })).status()).toBe(403);
        expect((await page.request.post("/api/v1/api-keys", { headers: origin, data: { name: "Invalid missing read grant", scopes: ["wiki:approve"], sectionScopes: ["documentation"] } })).status()).toBe(422);
    } finally { await agent.close(); await page.request.delete(`/api/v1/api-keys/${key.id}`, { headers: origin }); }
});
