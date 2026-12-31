import { fixtureCapture as capture, fixturePropose as propose } from "@/modules/context/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../modules/db";
import type { Actor } from "../modules/identity";
import { createBoard, createTask, updateTask } from "../modules/tasks/service";
import { comment, notifications } from "../modules/tasks/collaboration";
import { processOutbox } from "./outbox";
import { deliverEmails } from "./email";
import { emailPreferences, saveEmailPreferences } from "../modules/notifications/preferences";

const enabled = !!process.env.PACT_TEST_DATABASE_URL;
type Sent = { to: string; subject: string; html: string; text: string; headers: Record<string, string> };

describe.skipIf(!enabled)("email notifications", () => {
    let admin: Actor, editor: Actor, reader: Actor, board: Awaited<ReturnType<typeof createBoard>>, editorHandle: string, editorEmail: string;
    const sent: Sent[] = [];
    let failNext = false;
    const transport = { sendMail: async (message: Record<string, unknown>) => { if (failNext) { failNext = false; throw new Error("SMTP 451 try again"); } sent.push(message as unknown as Sent); } };
    const queued = async (userId: string) => (await database().query("SELECT d.*,n.data FROM pact.email_deliveries d JOIN pact.notifications n ON n.id=d.notification_id WHERE d.user_id=$1 ORDER BY d.created_at", [userId])).rows;

    const saved = { ...process.env };
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        Object.assign(process.env, { DATABASE_URL: uri.toString(), PACT_SESSION_SECRET: id() + id(), PACT_JOBS_ENABLED: "true", PACT_EMAIL_ENABLED: "true", PACT_EXTERNAL_EFFECTS_ENABLED: "false",
            SMTP_URL: "smtp://synthetic.invalid:2525", SMTP_FROM_ADDRESS: "notifications@synthetic.invalid", SMTP_FROM_NAME: "Synthetic PACT", WIKI_PUBLIC_ORIGIN: "https://pact.synthetic.invalid" });
        // Earlier suites leave queued events behind; this suite reads only what it causes.
        await database().query("UPDATE pact.outbox SET state='skipped' WHERE state='pending'");
        const actors: Actor[] = [];
        for (const role of ["admin", "editor", "reader"]) {
            const row = (await database().query("INSERT INTO users(email,role,disabled,display_name) VALUES($1,$2,false,$3) RETURNING id,email", [`email-${role}-${id()}@synthetic.invalid`, role, `Synthetic ${role}`])).rows[0];
            actors.push({ userId: String(row.id), role, scopes: [], sectionScopes: [] } as Actor);
            if (role === "editor") editorEmail = row.email;
        }
        [admin, editor, reader] = actors;
        editorHandle = `mail-${id().slice(0, 8)}`;
        await database().query("UPDATE users SET handle=$1 WHERE id=$2", [editorHandle, Number(editor.userId)]);
        // Everyone starts with only the daily summary; the editor opts in to the rest.
        await saveEmailPreferences(editor, { assigned: true, mentioned: true, comments: true, decisions: true });
        board = await createBoard(admin, { key: `M${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Email fixture board", timezone: "UTC", idempotencyKey: id() });
    }, 30000);
    afterAll(async () => { for (const key of ["PACT_EMAIL_ENABLED", "SMTP_URL", "SMTP_FROM_ADDRESS", "SMTP_FROM_NAME", "WIKI_PUBLIC_ORIGIN", "PACT_EXTERNAL_EFFECTS_ENABLED"]) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("emails an assignment and a mention, each once, in the branded layout", async () => {
        const task = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Wire the <loading> dock", assigneeId: editor.userId, description: "Check the bay doors." } });
        await comment(admin, { boardId: board.id, taskId: task.id, body: `@${editorHandle} can you take a look?\nThanks`, idempotencyKey: id() });
        await Promise.all([processOutbox(1000), processOutbox(1000)]);
        expect((await queued(editor.userId!)).map(row => row.category).sort()).toEqual(["assigned", "mentioned"]);
        await Promise.all([deliverEmails(50, transport), deliverEmails(50, transport)]);
        // Two workers ran at once, so either email may have gone first.
        const mine = sent.filter(message => message.to === editorEmail).sort((a, b) => a.subject.includes("assigned") ? -1 : b.subject.includes("assigned") ? 1 : 0);
        expect(mine.map(message => message.subject)).toEqual([`${task.task_key} assigned to you: Wire the <loading> dock`, `Synthetic admin mentioned you on ${task.task_key}: Wire the <loading> dock`]);
        expect(mine[0].html).toContain("Wire the &lt;loading&gt; dock");
        expect(mine[0].html).toContain(`https://pact.synthetic.invalid/tasks?boardId=${board.id}&amp;taskId=${task.id}`);
        expect(mine[0].text).toContain("Synthetic admin created this task and assigned it to you.");
        expect(mine[1].text).toContain(`> @${editorHandle} can you take a look?\n> Thanks`);
        expect(mine[1].headers["List-Unsubscribe"]).toBe("<https://pact.synthetic.invalid/account/email>");
        expect((await queued(editor.userId!)).every(row => row.state === "delivered")).toBe(true);
        // The actor is never emailed about their own change.
        expect(sent.some(message => message.subject.includes(task.task_key) && message.to !== editorEmail)).toBe(false);
    });

    it("follows each person's choices, including ones changed after an email was queued", async () => {
        // A key acting for the editor may read their email settings but never change them.
        const keyId = id().slice(0, 12);
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic email key',$1,'not-a-live-key',$2,$3) RETURNING id", [keyId, Number(editor.userId), JSON.stringify([board.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read')", [key.id]);
        expect(await emailPreferences({ ...editor, keyId }, {})).toMatchObject({ mentioned: true });
        await expect(saveEmailPreferences({ ...editor, keyId }, { mentioned: false })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const initial = await emailPreferences(editor, {}) as { version: number; mentioned: boolean; updates: boolean; available: boolean };
        expect(initial).toMatchObject({ mentioned: true, updates: false, available: true });
        const task = await createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Preference fixture", assigneeId: editor.userId } });
        // A status change on your task is an update, which is off by default: in the app only.
        await updateTask(admin, { boardId: board.id, taskId: task.id, schemaVersion: board.schema_version, expectedVersion: task.version, idempotencyKey: id(), patch: { statusId: "in-progress" } });
        await processOutbox(1000);
        expect((await notifications(editor, {})).some(n => n.task_id === task.id && n.data.operation === "tasks.update")).toBe(true);
        expect((await queued(editor.userId!)).some(row => row.data.taskKey === task.task_key)).toBe(false);
        // Mentions off: the next mention is not queued. A comment queued before comments were turned off is not sent.
        await saveEmailPreferences(editor, { mentioned: false, expectedVersion: initial.version });
        await comment(admin, { boardId: board.id, taskId: task.id, body: `@${editorHandle} status?`, idempotencyKey: id() });
        await comment(admin, { boardId: board.id, taskId: task.id, body: "A plain comment", idempotencyKey: id() });
        await processOutbox(1000);
        const rows = (await queued(editor.userId!)).filter(row => row.data.taskKey === task.task_key);
        expect(rows.map(row => row.category)).toEqual(["comments"]);
        await expect(saveEmailPreferences(editor, { comments: false, expectedVersion: initial.version })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        await saveEmailPreferences(editor, { comments: false });
        const before = sent.length;
        expect(await deliverEmails(50, transport)).toMatchObject({ delivered: 0, skipped: 1 });
        expect(sent.length).toBe(before);
        expect((await database().query("SELECT state,last_error FROM pact.email_deliveries WHERE id=$1", [rows[0].id])).rows[0]).toEqual({ state: "skipped", last_error: "Turned off in the person's email settings" });
        await saveEmailPreferences(editor, { mentioned: true, comments: true });
    });

    it("skips what was read in the app first, and retries a refused send with backoff", async () => {
        const task = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Read first fixture", assigneeId: editor.userId } });
        await processOutbox(1000);
        const notice = (await notifications(editor, { unreadOnly: true })).find(n => n.task_id === task.id)!;
        await notifications(editor, { readIds: [notice.id] });
        expect(await deliverEmails(50, transport)).toMatchObject({ delivered: 0, skipped: 1 });
        const retry = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Retry fixture", assigneeId: editor.userId } });
        await processOutbox(1000);
        failNext = true;
        expect(await deliverEmails(50, transport)).toMatchObject({ failed: 1 });
        const row = (await database().query("SELECT d.state,d.attempts,d.last_error,d.available_at>now() AS later FROM pact.email_deliveries d JOIN pact.notifications n ON n.id=d.notification_id WHERE n.task_id=$1", [retry.id])).rows[0];
        expect(row).toEqual({ state: "pending", attempts: 1, last_error: "SMTP 451 try again", later: true });
        await database().query("UPDATE pact.email_deliveries d SET available_at=now() FROM pact.notifications n WHERE n.id=d.notification_id AND n.task_id=$1", [retry.id]);
        expect(await deliverEmails(50, transport)).toMatchObject({ delivered: 1 });
    });

    it("starts with only the daily summary: an assignment reaches the inbox but not email", async () => {
        expect(await emailPreferences(reader, {})).toMatchObject({ enabled: true, digest: true, offered: false, assigned: false, mentioned: false, comments: false, decisions: false, updates: false, version: 0 });
        const task = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Default fixture", assigneeId: reader.userId } });
        await processOutbox(1000);
        expect((await notifications(reader, {})).some(n => n.task_id === task.id)).toBe(true);
        expect(await queued(reader.userId!)).toEqual([]);
    });

    it("tells each decider a decision waits on them, and never emails when email is off", async () => {
        const source = await capture(editor, { title: `Email decision source ${id()}`, body: "Synthetic", provenance: { originPath: `email/${id()}`, type: "test", conversionMethod: "fixture" }, idempotencyKey: id() });
        const decision = await propose(admin, { baseRevision: 0, kind: "ordinary", sources: [{ sourceId: source.id, revision: 1 }], rationale: "The bay needs a second door.", nextAction: "Review", reviewOn: null,
            title: `Email decision ${id()}`, slug: `email-decision-${id()}`, body: "Add a second door.", owner: admin.userId, approvers: [admin.userId, editor.userId], idempotencyKey: id() }) as { id: string; decision_key: string };
        await processOutbox(1000);
        expect((await notifications(editor, {})).find(n => n.data.proposalId === decision.id)).toMatchObject({ task_id: null, data: { operation: "decision.review", reason: "decider" } });
        // The proposer is a decider too, but is never told about their own proposal.
        expect((await notifications(admin, {})).some(n => n.data.proposalId === decision.id && n.data.operation === "decision.review")).toBe(false);
        await deliverEmails(50, transport);
        const email = sent.find(message => message.subject.startsWith("Your decision is needed"))!;
        expect(email.to).toBe(editorEmail);
        expect(email.text).toContain("> The bay needs a second door.");
        expect(email.text).toContain(`https://pact.synthetic.invalid/decisions?id=${decision.id}`);
        // With email off for the installation, notifications still arrive in the app and nothing is queued.
        process.env.PACT_EMAIL_ENABLED = "false";
        try {
            const task = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Email off fixture", assigneeId: reader.userId } });
            await processOutbox(1000);
            expect((await notifications(reader, {})).some(n => n.task_id === task.id)).toBe(true);
            expect(await queued(reader.userId!)).toEqual([]);
            expect(await deliverEmails(50, transport)).toMatchObject({ disabled: true });
        } finally { process.env.PACT_EMAIL_ENABLED = "true"; }
    });

    it("queues offer and assignment emails independently", async () => {
        const create = (patch: { assigneeId?: string; availableTo?: string[] }) => createTask(admin, {
            boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: id(), ...patch },
        });
        const member = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'contributor',false) RETURNING id", [id() + "@synthetic.invalid"])).rows[0];
        const contributor: Actor = { userId: String(member.id), role: "contributor", scopes: [], sectionScopes: [] };
        const pair = async () => {
            await create({ availableTo: [contributor.userId!] });
            await create({ assigneeId: contributor.userId });
            await processOutbox(1000);
            return (await queued(contributor.userId!)).map(row => row.category);
        };
        await saveEmailPreferences(contributor, { assigned: true, offered: false });
        expect(await pair()).toEqual(["assigned"]);
        await saveEmailPreferences(contributor, { assigned: false, offered: true });
        expect(await pair()).toEqual(["assigned", "offered"]);
        await deliverEmails(50, transport);
        expect(sent.some(mail => mail.text.includes("offered you a task"))).toBe(true);
    });
});
