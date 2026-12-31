import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import yazl from "yazl";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");
async function zip(payload: number) {
    const archive = new yazl.ZipFile(), chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => { archive.outputStream.on("data", chunk => chunks.push(chunk)); archive.outputStream.on("end", () => resolve(Buffer.concat(chunks))); archive.outputStream.on("error", reject); });
    archive.addBuffer(Buffer.alloc(payload, 42), "fixture.bin", { compress: false, mtime: new Date("2000-01-01T00:00:00Z") }); archive.end(); return done;
}
test("uploads and downloads a 50 MiB task ZIP through the browser and refuses larger files", async ({ page, request }) => {
    test.setTimeout(120000);
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL("/");
    const task = await page.evaluate(async () => {
        const call = async (operation: string, input: Record<string, unknown> = {}) => { const r = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) }); if (!r.ok) throw new Error(await r.text()); return (await r.json()).data; };
        const board = await call("boards.create", { key: "ZIP" + crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase(), name: "ZIP browser fixture", timezone: "UTC", idempotencyKey: crypto.randomUUID() });
        return call("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: crypto.randomUUID(), patch: { title: "ZIP attachment fixture" } });
    });
    await page.goto(`/tasks?boardId=${task.board_id}&taskId=${task.id}`);
    const files = page.getByRole("region", { name: "Task details" }).getByLabel("Attach a file", { exact: true });
    await expect(files).toHaveAttribute("accept", /\.zip/);
    const limit = 50 * 1024 * 1024, overhead = (await zip(0)).length, bytes = await zip(limit - overhead);
    expect(bytes.length).toBe(limit);
    const dir = await mkdtemp(path.join(os.tmpdir(), "pact-zip-browser-")), zipPath = path.join(dir, "bundle.zip"), largePath = path.join(dir, "too-large.zip");
    await writeFile(zipPath, bytes); await writeFile(largePath, Buffer.alloc(limit + 1));
    try {
        const upload = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/attachments"));
        await files.setInputFiles(zipPath); const response = await upload;
        expect(response.status()).toBe(200);
        await expect(page.getByRole("link", { name: "bundle.zip", exact: true })).toBeVisible();
        const attachment = await page.evaluate(async task => {
            const r = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "tasks.get", input: { boardId: task.board_id, taskId: task.id } }) });
            if (!r.ok) throw new Error(await r.text());
            return (await r.json()).data.attachments.find((file: { name: string }) => file.name === "bundle.zip");
        }, task);
        expect(attachment.bytes).toBe(limit); expect(attachment.contentType).toBe("application/zip");
        const downloaded = await page.request.get(attachment.url);
        expect(downloaded.status()).toBe(200); expect(downloaded.headers()["content-disposition"]).toContain("attachment;");
        expect(createHash("sha256").update(await downloaded.body()).digest("hex")).toBe(createHash("sha256").update(bytes).digest("hex"));
        expect((await request.get(attachment.url)).status()).toBe(401);
        await files.setInputFiles(largePath);
        await expect(page.getByRole("region", { name: "Task details" }).getByRole("alert")).toHaveText("ZIP attachments are limited to 50 MiB");
        await expect(page.getByRole("link", { name: "too-large.zip", exact: true })).toHaveCount(0);
    } finally { await unlink(zipPath); await unlink(largePath); await rmdir(dir); }
});
test("lets the uploader remove a screenshot from a removed comment and records it in the task history", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL("/");
    const task = await page.evaluate(async () => {
        const call = async (operation: string, input: Record<string, unknown> = {}) => { const r = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) }); if (!r.ok) throw new Error(await r.text()); return (await r.json()).data; };
        const board = await call("boards.create", { key: "RM" + crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase(), name: "Attachment removal fixture", timezone: "UTC", idempotencyKey: crypto.randomUUID() });
        const created = await call("tasks.create", { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: crypto.randomUUID(), patch: { title: "Removal fixture" } });
        const comment = await call("tasks.comment", { boardId: board.id, taskId: created.id, body: "Screenshot below", idempotencyKey: crypto.randomUUID() });
        // A 1x1 PNG, uploaded the way an agent would: raw bytes over HTTP with the comment as its target.
        const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));
        const upload = await fetch(`/api/tasks/${board.id}/${created.id}/attachments?commentId=${comment.id}`, { method: "POST", headers: { "Content-Type": "image/png", "X-File-Name": "stale-shot.png", "Idempotency-Key": crypto.randomUUID() }, body: png });
        if (!upload.ok) throw new Error(await upload.text());
        // Removing the comment first must still leave its file removable.
        await call("tasks.comment", { boardId: board.id, taskId: created.id, commentId: comment.id, expectedVersion: comment.version, body: comment.body, deleted: true, idempotencyKey: crypto.randomUUID() });
        return { ...created, attachment: (await upload.json()).data };
    });
    await page.goto(`/tasks?boardId=${task.board_id}&taskId=${task.id}`);
    const panel = page.getByRole("region", { name: "Task details" });
    await expect(panel.locator(".attachment-name", { hasText: "stale-shot.png" })).toBeVisible();
    await expect(panel.getByText("Attach a file to this comment")).toHaveCount(0);
    await panel.getByRole("button", { name: "Remove stale-shot.png", exact: true }).click();
    const confirm = panel.getByRole("group", { name: "Remove stale-shot.png" });
    await expect(confirm.getByLabel("Moderation reason")).toHaveCount(0);
    const removal = page.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith(`/api/attachments/${task.attachment.id}`));
    await confirm.getByRole("button", { name: "Remove file", exact: true }).click();
    expect((await removal).status()).toBe(200);
    await expect(panel.getByRole("link", { name: "stale-shot.png", exact: true })).toHaveCount(0);
    expect((await page.request.get(task.attachment.url)).status()).toBe(404);
    await panel.getByRole("tab", { name: "History" }).click();
    await expect(panel.getByText("removed a file · stale-shot.png")).toBeVisible();
});
