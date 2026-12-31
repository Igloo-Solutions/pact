import { expect, test } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "An isolated seeded database is required");
test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("editor@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
});

for (const [path, operation, area] of [["/tasks", "tasks.list", undefined], ["/decisions", "context.read", "review"], ["/knowledge", "context.read", "records"], ["/pocs", "pocs.list", undefined]] as const) {
    test(`${path} reserves its content structure while data loads`, async ({ page }) => {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await page.route("**/api/pact", async route => {
            const body = route.request().postDataJSON();
            if (body.operation === operation && (!area || body.input.area === area)) await held;
            await route.continue();
        });
        try {
            await page.goto(path);
            await expect(page.locator("main .skeleton").first()).toBeVisible();
            await expect(page.locator("main .empty-state")).toHaveCount(0);
            if (path === "/tasks" || path === "/decisions") {
                await expect(page.locator("main:visible thead")).toBeVisible();
                await expect(page.locator("main:visible .skeleton-row")).toHaveCount(8);
                await expect(page.locator(".skeleton-row :is(button,input,a)")).toHaveCount(0);
            }
            await page.emulateMedia({ reducedMotion: "reduce" });
            await expect(page.locator("main .skeleton").first()).toHaveCSS("animation-name", "none");
            if (path === "/tasks") await page.screenshot({ path: ".scratch/task-loading.png", fullPage: true });
        } finally { release(); }
        await expect(page.locator("main .skeleton")).toHaveCount(0);
    });
}

test("source searches keep the newest result and show errors separately from empty results", async ({ page }) => {
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    await page.route("**/api/pact", async route => {
        const body = route.request().postDataJSON();
        if (body.operation !== "context.read" || body.input.area !== "sources") return route.continue();
        const search = body.input.search;
        if (search === "old") { entered(); await held; }
        if (search === "failure") return route.fulfill({ status: 503, json: { error: { message: "Synthetic read failure" } } });
        const data = search ? [{ id: search, revision: 1, current_revision: 1, title: `${search} result`, body: "Synthetic", provenance: { originPath: "fixture" }, documents: [] }] : [];
        await route.fulfill({ json: { data } }).catch(() => {}); // An aborted old request need not receive a response.
    });
    await page.goto("/sources");
    const search = page.getByRole("searchbox", { name: "Search", exact: true });
    try {
        await search.fill("old"); await started;
        await search.fill("new");
        await expect(page.getByRole("link", { name: "new result", exact: true })).toBeVisible();
    } finally { release(); }
    await expect(page.getByRole("link", { name: "old result", exact: true })).toHaveCount(0);
    await search.fill("failure");
    await expect(page.getByRole("alert").filter({ hasText: "Synthetic read failure" })).toBeVisible();
    await expect(page.getByText("No sources match.", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
});

test("the browser API rejects opening an editor's untriaged decision", async ({ page }) => {
    const result = await page.evaluate(async () => {
        const call = async (operation: string, input: unknown) => {
            // Synthetic first-wording fixtures explicitly compare the subjects already in this test instance.
            const content = input as Record<string, unknown>;
            if ((operation === "context.propose" && !content.recordId) || (operation === "context.capture" && content.createDocument === true)) {
                const newDocumentReason = "This is an independent synthetic browser test subject, separate from the other fixtures.";
                const checked = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.preflight", input: { documentMode: "new", baseRevision: 0, title: content.title, body: content.body, newDocumentReason } }) }).then(response => response.json());
                if (checked.error) throw new Error(checked.error.message);
                input = { ...content, ...(operation === "context.propose" ? { documentMode: "new" } : {}), newDocumentReason, comparedRecords: checked.data.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })) };
            }

            const response = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
            return { status: response.status, ...await response.json() };
        };
        const me = (await fetch("/api/users/me").then(r => r.json())).user;
        const source = (await call("context.capture", { title: "Browser security regression", body: "Synthetic evidence", provenance: { originPath: "security-test", type: "test", conversionMethod: "fixture" }, duplicate: "new-source", idempotencyKey: crypto.randomUUID() })).data;
        const proposal = (await call("context.propose", { title: `Untriaged browser draft ${crypto.randomUUID()}`, slug: `security-${crypto.randomUUID()}`, baseRevision: 0, kind: "ordinary", body: "Unapproved", rationale: "Test missing approval policy", sources: [{ sourceId: source.id, revision: 1 }], approvers: [], owner: String(me.id), nextAction: "Review", reviewOn: null, idempotencyKey: crypto.randomUUID() })).data;
        return call("context.state", { proposalId: proposal.id, expectedRevision: proposal.revision, state: "open", reason: "Attempt bypass", nextAction: "Apply", reviewOn: null, idempotencyKey: crypto.randomUUID() });
    });
    expect(result.status).toBe(403);
    expect(result.error.code).toBe("FORBIDDEN");
});

test("overview hydrates when the browser and server use different timezones", async ({ browser }) => {
    const context = await browser.newContext({ baseURL: "http://localhost:4322", timezoneId: "Pacific/Kiritimati" });
    try {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto("/login");
        await page.getByLabel("Email", { exact: true }).fill("editor@synthetic.invalid");
        await page.getByLabel("Password", { exact: true }).fill(password!);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await expect(page).toHaveURL("/");
        await expect(page.locator(".dash-stats").filter({ visible: true })).toBeVisible();
        await expect(page.locator("main h1").filter({ visible: true })).toContainText("Good");
        expect(errors).toEqual([]);
    } finally { await context.close(); }
});
