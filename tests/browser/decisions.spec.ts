import { expect, test } from "@playwright/test";
const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "PACT_FIXTURE_PASSWORD and a seeded synthetic database are required");

/** A named decider approves from the Decisions row itself; the row shows who has agreed and who is still waiting. */
test("a decider approves a change from its row, and the filters live in the address", async ({ page }) => {
    const login = async (email: string) => { await page.goto("/login"); await page.getByLabel("Email", { exact: true }).fill(email); await page.getByLabel("Password", { exact: true }).fill(password!); await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL("/", { timeout: 20000 }); };
    await login("admin@synthetic.invalid");
    const title = `Synthetic row decision ${Date.now()}`;
    const proposal = await page.evaluate(async title => {
        const call = async (operation: string, input: unknown) => {
            // Synthetic first-wording fixtures explicitly compare the subjects already in this test instance.
            const content = input as Record<string, unknown>;
            if ((operation === "context.propose" && !content.recordId) || (operation === "context.capture" && content.createDocument === true)) {
                const newDocumentReason = "This is an independent synthetic browser test subject, separate from the other fixtures.";
                const checked = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.preflight", input: { documentMode: "new", baseRevision: 0, title: content.title, body: content.body, newDocumentReason } }) }).then(response => response.json());
                if (checked.error) throw new Error(checked.error.message);
                input = { ...content, ...(operation === "context.propose" ? { documentMode: "new" } : {}), newDocumentReason, comparedRecords: checked.data.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })) };
            }
 const r = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) }); const body = await r.json(); if (!r.ok) throw new Error(JSON.stringify(body)); return body.data; };
        const members = await call("members.list", {}) as { id: string; email: string }[];
        const admin = members.find(m => m.email === "admin@synthetic.invalid")!, editor = members.find(m => m.email === "editor@synthetic.invalid")!;
        const source = await call("context.capture", { title: `Row decision source ${Date.now()}`, body: "Synthetic test only.", provenance: { originPath: "playwright synthetic fixture", type: "spec", conversionMethod: "Synthetic test text" }, duplicate: "new-source", idempotencyKey: crypto.randomUUID() });
        return call("context.propose", { title, slug: title.toLowerCase().replaceAll(" ", "-"), baseRevision: 0, kind: "ordinary", body: "# Synthetic\n\nExact reviewed wording.", sources: [{ sourceId: source.id, revision: source.revision }], owner: admin.id, rationale:"Synthetic reason: the fixture says so",nextAction: "Agree in the browser", reviewOn: null, approvers: [admin.id, editor.id], idempotencyKey: crypto.randomUUID() }) as Promise<{ id: string }>;
    }, title);
    await page.goto("/decisions");
    const row = page.locator("tr.change-row", { hasText: title });
    await expect(row).toBeVisible();
    await expect(row.getByText("0 of 2 agreed", { exact: true })).toBeVisible();
    await expect(row.getByText("New document", { exact: true })).toBeVisible();
    // The row says this reader is waited on, and never takes the vote: approving means opening the decision
    // and reading the wording it would put in.
    await expect(row.getByText("Waiting on you", { exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: "I approve", exact: true })).toHaveCount(0);
    await expect(row.locator(".change-when").first()).toContainText("Raised");
    await row.locator(".change-title").click();
    await expect(page).toHaveURL(`/decisions?id=${proposal.id}`);
    await page.getByRole("button", { name: "I approve", exact: true }).click();
    await expect(page.locator(".vote-chip.is-approved").first()).toBeVisible();
    await page.goto("/decisions");
    await expect(page.locator("tr.change-row", { hasText: title }).getByText("1 of 2 agreed", { exact: true })).toBeVisible();
    await expect(page.locator("tr.change-row", { hasText: title }).getByText("You approved", { exact: true })).toBeVisible();
    // Only cases still waiting on this reader remain when "Needs my decision" is on, and the filter is in the address.
    await page.getByRole("button", { name: "People", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Needs my decision" }).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/mine=1/);
    await expect(page.locator("tr.change-row", { hasText: title })).toHaveCount(0);
    // The editor is still waited on, and the admin's agreement is already marked.
    await login("editor@synthetic.invalid");
    await page.goto("/decisions?mine=1");
    const theirs = page.locator("tr.change-row", { hasText: title });
    await expect(theirs.getByText("Waiting on you", { exact: true })).toBeVisible();
    await expect(theirs.locator("li.is-approved", { hasText: "admin" })).toBeVisible();
    await expect(theirs.getByRole("link", { name: title, exact: true })).toHaveAttribute("href", `/decisions?id=${proposal.id}`);
});

/** A decision says what work it is holding up, in its own column and on the decision itself, and a task
 *  linked for reading is told apart from one that is blocked. */
test("the Decisions table names the work a decision blocks, and links to it", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/", { timeout: 20000 });
    const title = `Synthetic blocking decision ${Date.now()}`;
    const made = await page.evaluate(async title => {
        const call = async (operation: string, input: unknown) => {
            // Synthetic first-wording fixtures explicitly compare the subjects already in this test instance.
            const content = input as Record<string, unknown>;
            if ((operation === "context.propose" && !content.recordId) || (operation === "context.capture" && content.createDocument === true)) {
                const newDocumentReason = "This is an independent synthetic browser test subject, separate from the other fixtures.";
                const checked = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.preflight", input: { documentMode: "new", baseRevision: 0, title: content.title, body: content.body, newDocumentReason } }) }).then(response => response.json());
                if (checked.error) throw new Error(checked.error.message);
                input = { ...content, ...(operation === "context.propose" ? { documentMode: "new" } : {}), newDocumentReason, comparedRecords: checked.data.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })) };
            }
 const r = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) }); const body = await r.json(); if (!r.ok) throw new Error(JSON.stringify(body)); return body.data; };
        const members = await call("members.list", {}) as { id: string; email: string }[];
        const admin = members.find(m => m.email === "admin@synthetic.invalid")!;
        const board = (await call("boards.list", {}) as { id: string; schema_version: number; archived: boolean }[]).find(b => !b.archived)!;
        const source = await call("context.capture", { title: `Blocking source ${Date.now()}`, body: "Synthetic test only.", provenance: { originPath: "playwright synthetic fixture", type: "spec", conversionMethod: "Synthetic test text" }, duplicate: "new-source", idempotencyKey: crypto.randomUUID() });
        const decision = await call("context.propose", { title, slug: title.toLowerCase().replaceAll(" ", "-"), baseRevision: 0, kind: "ordinary", body: "# Synthetic\n\nExact reviewed wording.", sources: [{ sourceId: source.id, revision: source.revision }], owner: admin.id, rationale: "Synthetic reason: the fixture says so", nextAction: "Rule on it", reviewOn: null, approvers: [admin.id], idempotencyKey: crypto.randomUUID() }) as { id: string; decision_key: string };
        const tasks = [];
        for (const [name, blocking, priorityId] of [["Blocked by the decision", true, "urgent"], ["Reads against the decision", false, "low"]] as const)
            tasks.push(await call("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: crypto.randomUUID(), decisions: [{ decision: decision.decision_key, blocking }], patch: { title: `${name} ${Date.now()}`, priorityId } }) as { task_key: string });
        return { decision, blocked: tasks[0].task_key, reading: tasks[1].task_key };
    }, title);
    await page.goto("/decisions");
    const row = page.locator("tr.change-row", { hasText: title });
    await expect(row).toBeVisible();
    // The key people say out loud, the count of work stopped, and a link to each task.
    await expect(row.getByText(made.decision.decision_key, { exact: true })).toBeVisible();
    await expect(row.locator(".col-blocking")).toContainText("1 task blocked");
    await expect(row.locator(".col-blocking").getByRole("link", { name: made.blocked, exact: true })).toBeVisible();
    // A task linked for reading is listed but marked apart, and never counted as blocked.
    const reading = row.locator(".col-blocking").getByRole("link", { name: made.reading, exact: true });
    await expect(reading).toHaveClass(/is-reading/);
    // The chip carries the task's own urgency, so an urgent task stands out from an ordinary one.
    await expect(row.locator(".col-blocking").getByRole("link", { name: made.blocked, exact: true })).toHaveAttribute("style", /--chip-bg/);
    await expect(row.locator(".col-blocking").getByRole("link", { name: made.blocked, exact: true })).toHaveAttribute("title", /Urgent priority/);
    await expect(row.locator(".col-blocking")).not.toContainText("2 tasks blocked");
    // The link opens that task on its board.
    await expect(row.locator(".col-blocking").getByRole("link", { name: made.blocked, exact: true })).toHaveAttribute("href", /\/tasks\?boardId=.+&taskId=.+/);
    // The decision itself names the same work above its wording.
    await row.locator(".change-title").click();
    await expect(page.locator(".blocked-work")).toContainText("1 task blocked");
    await expect(page.locator(".blocked-work")).toContainText(made.blocked);
    await expect(page.locator(".blocked-work")).toContainText("not blocked");
    // Once it is agreed and applied nothing waits on it, so the same tasks read as linked work.
    await page.getByRole("button", { name: "I approve", exact: true }).click();
    await expect(page.locator(".blocked-work")).toContainText("Linked work");
    await expect(page.locator(".blocked-work")).toContainText(made.blocked);
    await expect(page.locator(".blocked-work")).not.toContainText("blocked");
});

/** The change itself reads as a document with the edits marked, or as a source diff, and a facilitator
 *  can keep part of it: the changes left out stay as the document reads today. */
test("a change reads as a redlined document, as a source diff, and can be accepted in part", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/", { timeout: 20000 });
    const proposal = await page.evaluate(async () => {
        const call = async (operation: string, input: unknown) => {
            // Synthetic first-wording fixtures explicitly compare the subjects already in this test instance.
            const content = input as Record<string, unknown>;
            if ((operation === "context.propose" && !content.recordId) || (operation === "context.capture" && content.createDocument === true)) {
                const newDocumentReason = "This is an independent synthetic browser test subject, separate from the other fixtures.";
                const checked = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.preflight", input: { documentMode: "new", baseRevision: 0, title: content.title, body: content.body, newDocumentReason } }) }).then(response => response.json());
                if (checked.error) throw new Error(checked.error.message);
                input = { ...content, ...(operation === "context.propose" ? { documentMode: "new" } : {}), newDocumentReason, comparedRecords: checked.data.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })) };
            }
 const r = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) }); const body = await r.json(); if (!r.ok) throw new Error(JSON.stringify(body)); return body.data; };
        const stamp = Date.now();
        const before = `# Support standards ${stamp}\n\n## Response time\n\nFirst reply within 4 business hours.\nEscalations go to the duty lead.\n\n## Channels\n\nEmail and the in-app widget are supported.\nPhone support is not offered.\n\n## Tone\n\nWrite plainly.`;
        const captured = await call("context.capture", { title: `Support standards ${stamp}`, body: before, provenance: { originPath: "playwright synthetic fixture", type: "spec", conversionMethod: "Synthetic test text" }, createDocument: true, duplicate: "new-source", idempotencyKey: crypto.randomUUID() }) as { document: { id: string } };
        const change = await call("context.update", { recordId: captured.document.id, expectedRevision: 1, changes: [{ startLine: 5, removed: ["First reply within 4 business hours."], added: ["First reply within 2 business hours."] }, { startLine: 11, removed: ["Phone support is not offered."], added: ["Phone support runs 9am to 5pm."] }], rationale:"Synthetic reason: a newer fixture arrived\n\n### Contested point\n\n- shorter reply window\n- phone hours added",provenance: { originPath: "playwright synthetic fixture v2", type: "spec", conversionMethod: "Synthetic test text" }, idempotencyKey: crypto.randomUUID() }) as { id: string };
        return change.id;
    });
    await page.goto(`/decisions?id=${proposal}`);
    await expect(page.locator(".review-why")).toContainText("Synthetic reason: a newer fixture arrived");
    // The reason is written in markdown and reads as formatted text, never as raw markup.
    await expect(page.locator(".review-why-body h3")).toHaveText("Contested point");
    await expect(page.locator(".review-why-body li")).toHaveCount(2);
    await expect(page.locator(".review-why")).not.toContainText("###");
    // Tracking it as a task puts the task in Waiting on decision until the wording is agreed.
    await page.getByText("Track this decision as a task", { exact: true }).click();
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    await expect(page.getByText(/^Created [A-Z0-9]+-\d+\.$/)).toBeVisible();
    await expect(page.locator(".change-tasks a", { hasText: "waiting on this decision" })).toBeVisible();
    // Numbered line changes are the default; the redline remains available.
    await expect(page.locator(".diff-table tr.diff-remove", { hasText: "Phone support is not offered." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Unified", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Redlined document", exact: true }).first().click();
    // The redline reads as the document: the old words are struck, the new words arrive in place.
    const redline = page.locator(".change-diff-body.is-redline");
    await expect(redline.locator("del").first()).toHaveText("4");
    await expect(redline.locator("ins").first()).toHaveText("2");
    // The source diff is one click away, and the chosen view is in the address.
    await page.getByRole("button", { name: "Unified" }).click();
    await expect(page).not.toHaveURL(/diff=/);
    await expect(page.locator(".diff-table tr.diff-remove", { hasText: "Phone support is not offered." })).toBeVisible();
    // Keep the first change only; the phone wording stays as the document reads today.
    await page.getByRole("button", { name: "Accept only some of it" }).click();
    const picks = page.locator(".hunk-pick input");
    await expect(picks).toHaveCount(2);
    await picks.nth(1).uncheck();
    await page.getByRole("textbox", { name: "Why these and not the others" }).fill("Phone hours are not agreed yet.");
    await page.locator(".pick-accept").getByRole("button", { name: "Review line changes", exact: true }).click();
    await page.getByRole("button", { name: "Send the kept changes back for agreement" }).click();
    await expect(page.locator(".diff-table tr.diff-remove", { hasText: "Phone support is not offered." })).toHaveCount(0);
    await expect(page.locator(".diff-table tr.diff-add", { hasText: "First reply within 2 business hours." })).toBeVisible();
    await page.getByText("Rewrite, defer or reject", { exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Revised wording", exact: true })).toHaveValue(/Phone support is not offered\./);
    await expect(page.getByRole("textbox", { name: "Revised wording", exact: true })).not.toHaveValue(/Phone support runs 9am/);
});

/** The section is named Decisions everywhere a reader looks, and every link saved when it was
 *  called Changes or Review still opens the same page with its filters intact. */
test("old Changes and Review links land on Decisions, and the workspace names the section", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/", { timeout: 20000 });
    // The overview names the section and links to it.
    await expect(page.getByRole("heading", { name: "Decisions", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "All decisions" })).toBeVisible();
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Decisions", exact: true }).click();
    await expect(page).toHaveURL("/decisions");
    await expect(page.getByRole("heading", { name: "Decisions", level: 1 })).toBeVisible();
    // Saved links keep working, and the filters they carry survive the redirect.
    await page.goto("/changes?state=applied");
    await expect(page).toHaveURL("/decisions?state=applied");
    await page.goto("/review");
    await expect(page).toHaveURL("/decisions");
});
