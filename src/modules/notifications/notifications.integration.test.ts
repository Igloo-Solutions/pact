import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { database, id } from "../db";
import { createBoard, createTask, updateTask } from "../tasks/service";
import { comment } from "../tasks/collaboration";
import { saveAgent } from "../agents";
import type { Actor } from "../identity";
import { processOutbox } from "../../jobs/outbox";
import { dailyDigest } from "../../jobs/digest";
import { notificationFeed, notificationTotals, notifications, updateNotifications } from "./service";
import { inAppPreferences, saveInAppPreferences } from "./in-app-preferences";
import { emailPreferences } from "./preferences";
import type { NotificationCategory } from "./contracts";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("personal web notifications", () => {
    let admin: Actor, board: Awaited<ReturnType<typeof createBoard>>;
    const saved = { ...process.env };
    const person = async (role = "reader"): Promise<Actor> => {
        const row = (await database().query("INSERT INTO users(email,role,disabled,display_name) VALUES($1,$2,false,'Synthetic member') RETURNING id", [`notifications-${id()}@synthetic.invalid`, role])).rows[0];
        return { userId: String(row.id), role, scopes: [], sectionScopes: [] } as Actor;
    };
    const seed = async (actor: Actor, category: NotificationCategory = "updates", at?: string) => {
        const notificationId = id();
        await database().query(`INSERT INTO pact.notifications(id,event_id,user_id,category,data,created_at) VALUES($1,$1,$2,$3,$4,COALESCE($5::timestamptz,clock_timestamp()))`,
            [notificationId, actor.agentId ? `agent:${actor.agentId}` : actor.userId, category, JSON.stringify({ title: "Synthetic update", operation: "tasks.update", boardId: board.id, actor: `user:${admin.userId}` }), at ?? null]);
        return notificationId;
    };
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Notifications require an isolated local *_test database");
        Object.assign(process.env, { DATABASE_URL: uri.toString(), PACT_JOBS_ENABLED: "true", PACT_EMAIL_ENABLED: "false", PACT_EXTERNAL_EFFECTS_ENABLED: "false" });
        admin = await person("admin");
        board = await createBoard(admin, { key: `N${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Synthetic notifications", timezone: "UTC", idempotencyKey: id() });
    });
    afterAll(async () => {
        for (const name of ["PACT_JOBS_ENABLED", "PACT_EMAIL_ENABLED", "PACT_EXTERNAL_EFFECTS_ENABLED"]) {
            if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
        }
        await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool;
    });
    it("isolates read/unread/archive/restore state, including administrator attempts on another inbox", async () => {
        const mine = await person(), other = await person();
        const first = await seed(mine), second = await seed(mine), foreign = await seed(other);
        expect(await updateNotifications(mine, { action: "read", ids: [first, foreign] })).toEqual({ updated: 1 });
        const readAt = (await notifications(mine, {})).find(n => n.id === first).read_at;
        await updateNotifications(mine, { action: "read", ids: [first] });
        expect((await notifications(mine, {})).find(n => n.id === first).read_at).toEqual(readAt);
        expect(await updateNotifications(admin, { action: "archive", ids: [foreign] })).toEqual({ updated: 0 });
        await updateNotifications(mine, { action: "archive", ids: [second] });
        expect(await notificationTotals(mine, {})).toEqual({ unread: 0 });
        expect((await notificationFeed(mine, { filter: "archived" })).data.map(n => n.id)).toEqual([second]);
        await updateNotifications(mine, { action: "restore", ids: [second] });
        await updateNotifications(mine, { action: "unread", ids: [first] });
        expect(await notificationTotals(mine, {})).toEqual({ unread: 2 });
        expect((await notifications(other, {}))[0]).toMatchObject({ id: foreign, read_at: null, archived_at: null });
        await expect(updateNotifications(mine, { action: "read-all", ids: [first] })).rejects.toThrow();
        await expect(updateNotifications(mine, { action: "read" })).rejects.toThrow();
    });
    it("paginates tied microsecond timestamps without duplicates or omissions", async () => {
        const mine = await person();
        const ids = await Promise.all(Array.from({ length: 9 }, () => seed(mine, "mentioned", "2026-10-09T11:00:00.123456Z")));
        await seed(mine, "comments", "2026-10-09T11:00:00.123457Z");
        const found: string[] = []; let cursor: string | undefined;
        do {
            const page = await notificationFeed(mine, { limit: 2, category: "mentioned", cursor });
            found.push(...page.data.map(n => n.id)); cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(found).toEqual([...ids].sort().reverse());
        await expect(notificationFeed(mine, { cursor: "not-a-cursor" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });
    it("marks the complete active inbox read beyond the old 200-row limit", async () => {
        const mine = await person();
        await database().query(`INSERT INTO pact.notifications(id,event_id,user_id,category,data)
            SELECT gen_random_uuid(),gen_random_uuid(),$1,'updates','{"title":"Synthetic bulk update","operation":"tasks.update"}'::jsonb FROM generate_series(1,225)`, [mine.userId]);
        expect((await notificationFeed(mine, { limit: 5 })).unread).toBe(225);
        expect(await updateNotifications(mine, { action: "read-all" })).toEqual({ updated: 225 });
        expect(await notificationTotals(mine, {})).toEqual({ unread: 0 });
        const later = await seed(mine);
        expect((await notificationFeed(mine, { filter: "unread" })).data.map(n => n.id)).toEqual([later]);
    });
    it("mutes assignments and offers independently", async () => {
        const mine = await person(), offer = await seed(mine, "offered"), assignment = await seed(mine, "assigned");
        expect(await inAppPreferences(mine, {})).toMatchObject({ offered: true, assigned: true });
        await saveInAppPreferences(mine, { offered: false, expectedVersion: 0 });
        expect((await notificationFeed(mine, {})).data.map(n => n.id)).toEqual([assignment]);
        await saveInAppPreferences(mine, { offered: true, assigned: false, expectedVersion: 1 });
        expect((await notificationFeed(mine, {})).data.map(n => n.id)).toEqual([offer]);
    });
    it("persists independent personal preferences and retains muted and archived history", async () => {
        const mine = await person(), other = await person();
        const muted = await seed(mine, "mentioned"), active = await seed(mine, "assigned"), archived = await seed(mine, "comments");
        await updateNotifications(mine, { action: "archive", ids: [archived] });
        const emails = await emailPreferences(mine, {});
        const initial = await inAppPreferences(mine, {});
        expect(initial).toMatchObject({ enabled: true, popups: true, mentioned: true, version: 0 });
        const next = await saveInAppPreferences(mine, { mentioned: false, popups: false, expectedVersion: 0 });
        expect(next).toMatchObject({ mentioned: false, popups: false, version: 1 });
        expect((await notificationFeed(mine, {})).data.map(n => n.id)).toEqual([active]);
        expect(await notificationTotals(mine, {})).toEqual({ unread: 1 });
        await updateNotifications(mine, { action: "read-all" });
        expect((await notifications(mine, {})).find(n => n.id === muted).read_at).toBeNull();
        expect((await notificationFeed(mine, { filter: "history" })).data).toHaveLength(3);
        expect(await emailPreferences(mine, {})).toEqual(emails);
        expect(await inAppPreferences(other, {})).toMatchObject({ mentioned: true, version: 0 });
        await expect(saveInAppPreferences(mine, { mentioned: true, expectedVersion: 0 })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const off = await saveInAppPreferences(mine, { enabled: false, expectedVersion: next.version });
        expect((await notificationFeed(mine, {})).data).toEqual([]);
        expect((await notificationFeed(mine, { filter: "history" })).data).toHaveLength(3);
        await saveInAppPreferences(mine, { enabled: true, expectedVersion: off.version });
        expect(await inAppPreferences(mine, {})).toMatchObject({ mentioned: false, popups: false });
        await expect(saveInAppPreferences(mine, { userId: other.userId, mentioned: false, expectedVersion: off.version + 1 })).rejects.toThrow();
    });
    it("refuses one of two simultaneous preference writes on the same revision", async () => {
        const mine = await person();
        const results = await Promise.allSettled([
            saveInAppPreferences(mine, { assigned: false, expectedVersion: 0 }),
            saveInAppPreferences(mine, { popups: false, expectedVersion: 0 }),
        ]);
        expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
        expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
    });
    it("checks an agent's live boards, identity and credential for reads and state changes", async () => {
        const bot = await saveAgent(admin, { handle: `notify-${id().slice(0, 8)}`, name: "Synthetic notification agent", sponsorUserId: admin.userId, idempotencyKey: id() });
        const keyId = id().slice(0, 12);
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids,agent_id) VALUES('Synthetic notification key',$1,'not-a-live-key',$2,$3,$4) RETURNING id", [keyId, Number(admin.userId), JSON.stringify([board.id]), bot.id])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read')", [key.id]);
        const actor = { ...admin, keyId, agentId: bot.id };
        const mine = await seed(actor);
        expect((await notifications(actor, {})).map(n => n.id)).toEqual([mine]);
        await expect(inAppPreferences(actor, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(saveInAppPreferences(actor, { enabled: false, expectedVersion: 0 })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("UPDATE api_keys SET board_ids='[]' WHERE id=$1", [key.id]);
        expect((await notificationFeed(actor, {})).data).toEqual([]);
        expect(await notificationTotals(actor, {})).toEqual({ unread: 0 });
        expect(await updateNotifications(actor, { action: "read", ids: [mine] })).toEqual({ updated: 0 });
        await notifications(actor, { readIds: [mine] });
        expect((await database().query("SELECT read_at FROM pact.notifications WHERE id=$1", [mine])).rows[0].read_at).toBeNull();
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE id=$1", [key.id]);
        await expect(notificationFeed(actor, {})).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await expect(updateNotifications(actor, { action: "archive", ids: [mine] })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    });
    it("categorizes real worker deliveries once and suppresses the actor's own changes", async () => {
        const mine = await person("editor");
        const handle = `member-${id().slice(0, 8)}`;
        await database().query("UPDATE users SET handle=$1 WHERE id::text=$2", [handle, mine.userId]);
        const task = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Synthetic notified task", assigneeId: mine.userId, dueDate: "2020-01-01" } });
        await comment(admin, { boardId: board.id, taskId: task.id, body: `@${handle} please review`, idempotencyKey: id() });
        await comment(admin, { boardId: board.id, taskId: task.id, body: "A plain comment", idempotencyKey: id() });
        await updateTask(admin, { boardId: board.id, taskId: task.id, schemaVersion: board.schema_version, expectedVersion: task.version, idempotencyKey: id(), patch: { statusId: "in-progress" } });
        await Promise.all([processOutbox(1000), processOutbox(1000)]);
        const feed = await notificationFeed(mine, {});
        expect(feed.data.map(n => n.category).sort()).toEqual(["assigned", "comments", "mentioned", "updates"]);
        expect(feed.data.find(n => n.category === "mentioned")).toMatchObject({ actorName: "Synthetic member", data: { preview: `@${handle} please review` } });
        expect((await notifications(admin, {})).some(n => n.task_id === task.id)).toBe(false);
        await processOutbox(1000); expect((await notificationFeed(mine, {})).data).toHaveLength(4);
        await dailyDigest(Temporal.Instant.from("2026-10-09T09:00:00Z"));
        expect((await notificationFeed(mine, { category: "digest" })).data[0]).toMatchObject({ category: "digest", data: { boardId: board.id } });
        await database().query("UPDATE users SET disabled=true WHERE id::text=$1", [mine.userId]);
        await expect(notificationFeed(mine, {})).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    });
});
