import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import pg from "pg";

const password = process.env.PACT_FIXTURE_PASSWORD, url = process.env.DATABASE_URL;
test.skip(!password || !url || !new URL(url).pathname.endsWith("_test"), "Requires a synthetic password and an isolated *_test database");
const pool = url ? new pg.Pool({ connectionString: url }) : null!;
const agents = [randomUUID(), randomUUID()], suffix = randomUUID().slice(0, 8), handles = [`writer-${suffix}`, `helper-${suffix}`];
const olderKey = `old-${suffix}`;
let task: { id: string; board_id: string; task_key: string };

test.beforeAll(async () => {
    const admin = String((await pool.query("SELECT id FROM users WHERE email='admin@synthetic.invalid'")).rows[0].id);
    task = (await pool.query("SELECT id::text,board_id::text,task_key FROM pact.tasks ORDER BY task_number LIMIT 1")).rows[0];
    for (const [i, handle] of handles.entries()) await pool.query("INSERT INTO pact.agents(id,handle,name,sponsor_user_id,created_by) VALUES($1,$2,$3,$4,$5)", [agents[i], handle, handle, admin, `user:${admin}`]);
    const start = Number((await pool.query("SELECT COALESCE(max(seq),0) AS seq FROM pact.agent_messages")).rows[0].seq);
    for (let n = 1; n <= 75; n++) {
        const id = randomUUID();
        await pool.query(`INSERT INTO pact.agent_messages(id,seq,sender_agent_id,sender_key_id,sender_sponsor_id,audience,about_kind,about_id,about_board_id,about_label,body,expires_at)
            VALUES($1,$2,$3,'fixture',$4,'direct','task',$5,$6,$7,$8,now()+interval '1 day')`, [id, start + n, agents[0], admin, task.id, task.board_id, task.task_key, `Fixture message ${n}`]);
        await pool.query("INSERT INTO pact.agent_message_recipients(message_id,agent_id) VALUES($1,$2)", [id, agents[1]]);
    }
});
test.afterAll(async () => {
    // Later specs share this member and expect them to start with no key and no agent.
    const linked = (await pool.query("DELETE FROM api_keys WHERE key_id=$1 RETURNING agent_id", [olderKey])).rows[0]?.agent_id as string | undefined;
    if (linked) {
        await pool.query("DELETE FROM pact.agent_messaging_settings WHERE agent_id=$1", [linked]);
        await pool.query("DELETE FROM pact.agents WHERE id=$1", [linked]);
    }
    await pool.end();
});

test("agent messages opens on the latest few, adds older ones and links to the task", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.goto(`/agent-messages?agent=${agents[0]}`);
    const main = page.locator("main:visible"), rows = main.locator(".message-row");
    await expect(rows).toHaveCount(20);
    await expect(rows.first()).toContainText("Fixture message 75");
    await expect(rows.first()).toContainText(`@${handles[0]} to @${handles[1]}`);
    expect((await new AxeBuilder({ page }).include("main").analyze()).violations).toEqual([]);
    await main.getByRole("button", { name: "Show older messages", exact: true }).click();
    await expect(rows).toHaveCount(70);
    await expect(rows.first()).toContainText("Fixture message 75");
    await expect(page).toHaveURL(/show=70/);
    await page.reload();
    await expect(rows).toHaveCount(70);
    await main.getByRole("button", { name: "Show older messages", exact: true }).click();
    await expect(rows).toHaveCount(75);
    await expect(main.getByRole("button", { name: "Show older messages", exact: true })).toHaveCount(0);
    await main.getByLabel("Find messages about", { exact: true }).fill("NO-SUCH-ITEM");
    await expect(main.getByText("Nothing matches these filters.", { exact: true })).toBeVisible();
    await main.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(page).toHaveURL("/agent-messages");
    await page.goto(`/agent-messages?agent=${agents[0]}`);
    await rows.first().getByRole("link", { name: task.task_key, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`taskId=${task.id}`));
    await page.goto("/agent-messages");
    await main.getByRole("tab", { name: "Your agent", exact: true }).click();
    await expect(page).toHaveURL(/tab=settings/);
});

test("an older key with no agent shows a switch that links it, and the whole agent can be turned off", async ({ page }) => {
    const reader = String((await pool.query("SELECT id FROM users WHERE email='editor@synthetic.invalid'")).rows[0].id), name = `Older laptop ${suffix}`;
    await pool.query("INSERT INTO api_keys(name,key_id,secret_hash,board_ids,all_boards,created_by_id) VALUES($1,$2,'synthetic','[]',true,$3)", [name, olderKey, reader]);
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("editor@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.goto("/agent-messages?tab=settings");
    const main = page.locator("main:visible"), older = main.getByRole("switch", { name: new RegExp(name) });
    await expect(older).not.toBeChecked();
    await older.click();
    await expect(older).toBeChecked();
    expect((await pool.query("SELECT a.sponsor_user_id FROM api_keys k JOIN pact.agents a ON a.id::text=k.agent_id WHERE k.key_id=$1", [olderKey])).rows[0]?.sponsor_user_id).toBe(reader);
    const whole = main.getByRole("switch", { name: /^Agent messages/ }).first();
    await expect(whole).toBeChecked();
    expect((await new AxeBuilder({ page }).include("main").analyze()).violations).toEqual([]);
    if (process.env.PACT_SHOT_DIR) for (const width of [1280, 390]) { await page.setViewportSize({ width, height: 800 }); await page.screenshot({ path: `${process.env.PACT_SHOT_DIR}/agent-${width}.png` }); }
    await whole.click();
    await expect(whole).not.toBeChecked();
    await expect(older).toHaveCount(0);
    await page.reload();
    await expect(whole).not.toBeChecked();
    await whole.click();
    await expect(older).toBeChecked();
});
