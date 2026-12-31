import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { Pool } from "pg";
import os from "node:os";
import path from "node:path";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { saveAgent } from "../agents";
import { defaults } from "../tasks/contracts";
import { configureBoard, createBoard, getTask } from "../tasks/service";
import { openAttachment } from "../tasks/attachments";
import { MAX_FILE_ATTACHMENT } from "../tasks/attachment-policy";
import { processOutbox } from "../../jobs/outbox";
import { operations } from "../operations";
import { configureInboundEmail, inboundEmailDefinition, inboundEmailSettings } from "./config";
import { receiveInboundEmail, resetSignatureBudget, resetStoreFailures } from "./http";
import { alertAdministrators, ALERT_INTERVAL_MINUTES, listInboundEmails, MAX_ATTACHMENTS, MAX_ATTEMPTS, MAX_FOLLOW_UP_CHAIN, processInboundEmails, processMessage, RAW_RETENTION_DAYS, receiveMessage, recordRefusal, resolveInboundEmail } from "./intake";
import { fixture, message } from "./test-messages";
import { signMessage } from "./transport";

const enabled = !!process.env.PACT_TEST_DATABASE_URL;
const secret = `synthetic-${crypto.randomUUID()}`;

describe.skipIf(!enabled)("inbound email intake", () => {
    let admin: Actor, editor: Actor, web: Awaited<ReturnType<typeof createBoard>>, devices: Awaited<ReturnType<typeof createBoard>>;
    // Fixture Message-IDs are fixed text; a suffix per run keeps a reused test database from seeing them as duplicates.
    const run = id().slice(0, 8);
    const mail = (name: string) => Buffer.from(fixture(name).toString("utf8").replace(/^(Message-ID|In-Reply-To|References): .*$/gm, line => line.replaceAll("@", `-${run}@`)));
    const query = (sql: string, values?: unknown[]) => database().query(sql, values).then(result => result.rows);
    const tasksOn = async (boardId: string, title: string) => query("SELECT id,task_key,data FROM pact.tasks WHERE board_id=$1 AND title=$2", [boardId, title]);
    const stored = async (rowId: string) => (await query("SELECT * FROM pact.inbound_emails WHERE id=$1", [rowId]))[0];
    const routeTo = (board: { id: string }, address: string) => ({ address, boardId: board.id, type: "request", statusId: "todo", priorityId: "normal", customValues: { source: "email" }, fields: { senderAddress: "email", originalRecipient: "received-at" } });
    // Every key is sent, so each configure() replaces the whole definition: keys a caller leaves out keep their saved values.
    const baseDefinition = (): Record<string, unknown> & { routes: unknown[] } => ({
        ...inboundEmailDefinition.parse({}),
        routes: [routeTo(web, "support@intake.example"), routeTo(devices, "help@intake.example"), routeTo(devices, "devices@intake.example")],
        maxPerSenderPerHour: 10000, messageLinkTemplate: "https://mail.example/search?q=rfc822msgid:{messageId}",
    });
    const configure = async (definition: Record<string, unknown> = baseDefinition(), on = true) => {
        const current = await inboundEmailSettings(admin, {});
        return configureInboundEmail(admin, { enabled: on, definition, expectedVersion: current.version, idempotencyKey: id() });
    };

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id(); process.env.WIKI_PUBLIC_ORIGIN = "http://localhost:4322";
        process.env.POC_STORAGE_DRIVER = "local"; process.env.POC_LOCAL_STORAGE_DIR = await mkdtemp(path.join(os.tmpdir(), "pact-inbound-email-")); process.env.POC_ALLOW_LOCAL_PREVIEW = "true";
        process.env.PACT_INBOUND_EMAIL_ENABLED = "true"; process.env.PACT_INBOUND_EMAIL_SECRET = secret; process.env.SMTP_FROM_ADDRESS = "notifications@pact.example";
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"]) { const row = (await query("INSERT INTO public.users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${role}-${id()}@synthetic.invalid`, role]))[0]; actors.push({ userId: String(row.id), role: role as Actor["role"], scopes: ["wiki:read", "wiki:write"], sectionScopes: ["documentation"] }); }
        [admin, editor] = actors;
        const fields = [
            { id: "email", label: "Email", type: "text" as const, required: false, retired: false, options: [] },
            { id: "received-at", label: "Received at", type: "text" as const, required: false, retired: false, options: [] },
            { id: "source", label: "Source", type: "single-select" as const, required: false, retired: false, options: [{ id: "email", label: "Email" }, { id: "form", label: "Form" }] },
        ];
        const board = async (name: string) => {
            const created = await createBoard(admin, { key: `E${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name, timezone: "UTC", idempotencyKey: id() });
            return configureBoard(admin, { boardId: created.id, expectedSchemaVersion: created.schema_version, definition: { ...defaults, fields }, idempotencyKey: id() }) as ReturnType<typeof createBoard>;
        };
        web = await board("Website support"); devices = await board("Device support");
        await configure();
    }, 30000);
    afterEach(() => { vi.restoreAllMocks(); });
    afterAll(async () => {
        const current = (await query("SELECT version FROM pact.inbound_email_settings WHERE id"))[0];
        await configureInboundEmail(admin, { enabled: false, definition: inboundEmailDefinition.parse({}), expectedVersion: current.version, idempotencyKey: id() });
        await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool;
    });

    it("offers tasks to a route's recipients", async () => {
        const subject = "Offer " + id();
        try {
            await configure({ routes: [{ ...routeTo(web, "support@intake.example"), availableTo: [editor.userId] }] });
            await receiveMessage(message({ subject }), "test");
            expect(await tasksOn(web.id, subject)).toMatchObject([{ data: { availableTo: [editor.userId], assigneeId: null } }]);
        } finally { await configure(); }
    });

    it("routes each address to its board by original recipient and records where the task came from", async () => {
        const direct = await receiveMessage(mail("direct-no-original-to"), "test");
        const toHelp = await receiveMessage(mail("help-original-to"), "test");
        const toDevices = await receiveMessage(mail("devices-original-to-html"), "test");
        for (const result of [direct, toHelp, toDevices]) expect(result).toMatchObject({ state: "processed", reason: null, duplicate: false });

        const [supportTask] = await tasksOn(web.id, "Order page shows the wrong total");
        expect(supportTask.data).toMatchObject({ type: "request", statusId: "todo", priorityId: "normal", createdBy: "service:inbound-email", customValues: { source: "email", email: "dana@customer.example", "received-at": "support@intake.example" } });
        expect(supportTask.data.description).toBe([
            "Received by email.", "From: Dana Rivers <dana@customer.example>", "To: support@intake.example", "Sent: 2026-10-13T14:15:00.000Z",
            `Message-ID: <CAF-direct-0001-${run}@mail.customer.example>`, `Original message: https://mail.example/search?q=rfc822msgid:CAF-direct-0001-${run}%40mail.customer.example`,
            "Sender check by the receiving mail server: spf=pass dkim=pass dmarc=pass", "", "Hello,", "", "The order page adds shipping twice when I change the quantity.", "", "Thanks,", "Dana",
        ].join("\n"));
        expect(supportTask.data.externalLinks).toEqual([{ provider: "other", url: `https://mail.example/search?q=rfc822msgid:CAF-direct-0001-${run}%40mail.customer.example`, externalId: expect.stringMatching(/^email:[a-f0-9]{40}$/) }]);

        const [portalTask] = await tasksOn(devices.id, "Portal login fails — reset link expired");
        expect(portalTask.data.customValues).toMatchObject({ email: "lee@partner.example", "received-at": "help@intake.example" });
        expect(portalTask.data.description).toContain("To: help@intake.example (X-Gm-Original-To)");
        const [tabletTask] = await tasksOn(devices.id, "Tablet screen is frozen");
        expect(tabletTask.data.customValues).toMatchObject({ email: "sam@studio.example", "received-at": "devices@intake.example" });
        expect(await tasksOn(web.id, "Tablet screen is frozen")).toHaveLength(0);
        expect(await tasksOn(web.id, "Portal login fails — reset link expired")).toHaveLength(0);

        const row = await stored(direct.id);
        expect(row).toMatchObject({ state: "processed", task_id: supportTask.id, board_id: web.id, raw: null, sender_address: "dana@customer.example", original_recipient: "support@intake.example", recipient_source: "To", transport: "test" });
        expect(row.outcome).toMatchObject({ kind: "task", taskId: supportTask.id });
        // The task is ordinary PACT work: its create event is in the feed, attributed to the intake.
        expect(await query("SELECT actor,operation FROM pact.events WHERE task_id=$1", [supportTask.id])).toEqual([{ actor: "service:inbound-email", operation: "tasks.create" }]);
    });

    it("stores accepted attachments through the task attachment store and names refused ones on the task", async () => {
        const [portalTask] = await tasksOn(devices.id, "Portal login fails — reset link expired");
        const detail = await getTask(admin, { boardId: devices.id, taskId: portalTask.id }) as { attachments: { id: string; name: string; contentType: string; actor: string }[] };
        expect(detail.attachments.map(file => [file.name, file.contentType, file.actor])).toEqual([["note.txt", "text/plain", "service:inbound-email"]]);
        expect((await openAttachment(editor, detail.attachments[0].id)).bytes.toString()).toBe("Steps to reproduce: request a reset, wait, click.");
        expect(portalTask.data.description).toContain("Attachments not stored: tool.exe (application/x-msdownload is not an accepted file type)");

        const big = Buffer.alloc(MAX_FILE_ATTACHMENT + 1, 120), small = Buffer.from("ok");
        const many = Array.from({ length: MAX_ATTACHMENTS + 2 }, (_, index) => ({ name: `file-${index + 1}.txt`, type: "text/plain", bytes: Buffer.from(`file ${index + 1}`) }));
        const subject = `Limits ${id()}`;
        const result = await receiveMessage(message({ subject, attachments: [{ name: "huge.txt", type: "text/plain", bytes: big }, { name: "empty.txt", type: "text/plain", bytes: Buffer.alloc(0) }, { name: "../etc/pass?wd.txt", type: "text/plain", bytes: small }, ...many] }), "test");
        expect(result.state).toBe("processed");
        const [task] = await tasksOn(web.id, subject);
        const files = (await getTask(admin, { boardId: web.id, taskId: task.id }) as { attachments: { name: string }[] }).attachments.map(file => file.name);
        expect(files).toHaveLength(MAX_ATTACHMENTS);
        expect(files[0]).toBe(".._etc_pass_wd.txt");
        expect(files).not.toContain("huge.txt");
        expect(task.data.description).toContain("huge.txt (11 MiB is over the attachment limit)");
        expect(task.data.description).toContain(`file-${MAX_ATTACHMENTS}.txt (more than ${MAX_ATTACHMENTS} attachments)`);
        expect(task.data.description).toContain(`file-${MAX_ATTACHMENTS + 2}.txt (more than ${MAX_ATTACHMENTS} attachments)`);
        expect((await stored(result.id)).outcome.attachments.stored).toBe(MAX_ATTACHMENTS);
    }, 30000);

    it("stores images pasted into the body as attachments and does not attach an image the task already has again", async () => {
        type Detail = { attachments: { id: string; name: string; contentType: string; commentId: string | null }[] };
        const result = await receiveMessage(mail("inline-screenshot"), "test");
        expect(result.state).toBe("processed");
        const [task] = await tasksOn(devices.id, "Tablet shows an error after payment");
        const detail = await getTask(admin, { boardId: devices.id, taskId: task.id }) as Detail;
        expect(detail.attachments.map(file => [file.name, file.contentType, file.commentId])).toEqual([["image.png", "image/png", null], ["inline-image-2.jpg", "image/jpeg", null], ["logo.png", "image/png", null]]);
        expect((await openAttachment(editor, detail.attachments[0].id)).bytes.subarray(1, 4).toString()).toBe("PNG");
        expect(task.data.description).toContain("Attachments not stored: old.bmp (image/bmp is not an accepted file type)");
        expect(task.data.description).not.toContain("inline image");
        expect((await stored(result.id)).outcome.attachments.stored).toBe(3);

        // The reply quotes the first screenshot and repeats the signature logo; only its new screenshot is added.
        const reply = await receiveMessage(mail("inline-reply"), "test");
        expect(reply).toMatchObject({ state: "processed", taskId: task.id });
        const after = (await getTask(admin, { boardId: devices.id, taskId: task.id }) as Detail).attachments;
        expect(after.filter(file => file.commentId === reply.commentId).map(file => file.name)).toEqual(["again.png"]);
        expect(after).toHaveLength(4);
        expect((await stored(reply.id)).outcome.attachments.stored).toBe(1);
    }, 30000);

    it("creates exactly one task however many times the same Message-ID is delivered", async () => {
        const again = await receiveMessage(mail("direct-no-original-to"), "test");
        expect(again).toMatchObject({ state: "processed", duplicate: true });
        expect(await tasksOn(web.id, "Order page shows the wrong total")).toHaveLength(1);
        expect((await stored(again.id)).duplicates).toBe(1);

        // The same Message-ID with a different body, as a relay that rewrites content would send it, is still the same message.
        const subject = `Concurrent ${id()}`, messageId = `<${id()}@synthetic.example>`;
        const raw = message({ subject, messageId }), altered = message({ subject, messageId: messageId.toUpperCase(), body: "Altered in transit." });
        const results = await Promise.all(Array.from({ length: 12 }, (_, index) => receiveMessage(index % 3 === 2 ? altered : raw, "test")));
        expect(results.filter(result => !result.duplicate)).toHaveLength(1);
        expect(new Set(results.map(result => result.id)).size).toBe(1);
        expect(await tasksOn(web.id, subject)).toHaveLength(1);
        const row = await stored(results[0].id);
        expect(row).toMatchObject({ state: "processed", duplicates: 11 });
        expect(await query("SELECT count(*)::int AS n FROM pact.receipts WHERE actor='service:inbound-email' AND operation='inbound_email.deliver' AND result->>'taskId'=$1", [row.task_id])).toEqual([{ n: 1 }]);
        // Processing the stored row again, as an overlapping worker pass would, changes nothing.
        await Promise.all([processMessage(row.id), processMessage(row.id), processMessage(row.id, true)]);
        expect(await tasksOn(web.id, subject)).toHaveLength(1);
        expect(await query("SELECT count(*)::int AS n FROM pact.events WHERE task_id=$1", [row.task_id])).toEqual([{ n: 1 }]);
    });

    it("gives a message without a Message-ID one task per distinct message", async () => {
        const subject = `No identifier ${id()}`, raw = message({ subject, messageId: null });
        const [first, second] = [await receiveMessage(raw, "test"), await receiveMessage(Buffer.from(raw), "test")];
        expect(first.duplicate).toBe(false); expect(second).toMatchObject({ duplicate: true, id: first.id });
        expect(await tasksOn(web.id, subject)).toHaveLength(1);
    });

    it("adds a reply in a known thread as a comment on the original task, and never notifies people it names", async () => {
        const [original] = await tasksOn(web.id, "Order page shows the wrong total");
        // Someone the reply tries to mention by handle.
        await query("UPDATE users SET handle=$2 WHERE id::text=$1", [editor.userId, `everyone${run}`]);
        const raw = Buffer.from(mail("reply-in-thread").toString("utf8").replace("@everyone", `@everyone${run}`));
        const result = await receiveMessage(raw, "test");
        expect(result).toMatchObject({ state: "processed", taskId: original.id });
        expect(result.commentId).toBeTruthy();
        expect(await tasksOn(web.id, "Re: Order page shows the wrong total")).toHaveLength(0);
        const [comment] = await query("SELECT actor,body,mentions FROM pact.comments WHERE id=$1", [result.commentId]);
        expect(comment).toEqual({ actor: "service:inbound-email", mentions: [], body: `Email reply from Dana Rivers <dana@customer.example>\nMessage-ID: <CAF-direct-0004-${run}@mail.customer.example>\n\nIt also happens on the cart page. @everyone${run} please look.` });
        expect((await stored(result.id)).outcome).toMatchObject({ kind: "comment", taskId: original.id });
        process.env.PACT_JOBS_ENABLED = "true";
        try { await processOutbox(1000); } finally { process.env.PACT_JOBS_ENABLED = "false"; }
        expect(await query("SELECT 1 FROM pact.notifications WHERE task_id=$1 AND user_id=$2", [original.id, editor.userId])).toHaveLength(0);

        // With threading off, or when the original task is archived, a reply is a task of its own.
        await query("UPDATE pact.tasks SET archived=true WHERE id=$1", [original.id]);
        const later = await receiveMessage(message({ subject: `Re: later ${run}`, headers: { "In-Reply-To": `<CAF-direct-0001-${run}@mail.customer.example>` } }), "test");
        expect(later).toMatchObject({ state: "processed", commentId: null });
        expect(await tasksOn(web.id, `Re: later ${run}`)).toHaveLength(1);
        await query("UPDATE pact.tasks SET archived=false WHERE id=$1", [original.id]);
        await configure({ ...baseDefinition(), threadReplies: false });
        const unthreaded = await receiveMessage(message({ subject: `Re: unthreaded ${run}`, headers: { "In-Reply-To": `<CAF-direct-0001-${run}@mail.customer.example>` } }), "test");
        expect(unthreaded.commentId).toBeNull();
        expect(await tasksOn(web.id, `Re: unthreaded ${run}`)).toHaveLength(1);
        await configure();
    });

    it("keeps unrouted mail visible to an administrator until a route exists, then creates its task on retry", async () => {
        const subject = `Unrouted ${id()}`;
        const result = await receiveMessage(message({ subject, to: "billing@intake.example" }), "test");
        expect(result).toMatchObject({ state: "unrouted", reason: "no_route", duplicate: false });
        expect(await query("SELECT 1 FROM pact.tasks WHERE title=$1", [subject])).toHaveLength(0);
        const row = await stored(result.id);
        expect(row.raw).toBeInstanceOf(Buffer); expect(row.original_recipient).toBe("billing@intake.example");
        const queue = await listInboundEmails(admin, { state: "unrouted" });
        expect(queue.data.find(entry => entry.id === result.id)).toMatchObject({ state: "unrouted", reason: "no_route", subject, originalRecipient: "billing@intake.example", senderAddress: "casey@customer.example", retryable: true, taskKey: null });
        expect(JSON.stringify(queue)).not.toContain("Synthetic body");
        expect((await inboundEmailSettings(admin, {})).counts.unrouted).toBeGreaterThan(0);
        // Retrying without fixing anything leaves it where it was. The worker does not retry it on its own.
        expect(await resolveInboundEmail(admin, { id: result.id, action: "retry" })).toMatchObject({ state: "unrouted" });
        process.env.PACT_JOBS_ENABLED = "true";
        try { await processInboundEmails(); } finally { process.env.PACT_JOBS_ENABLED = "false"; }
        expect((await stored(result.id)).state).toBe("unrouted");

        await configure({ ...baseDefinition(), routes: [...baseDefinition().routes, routeTo(devices, "billing@intake.example")] });
        expect(await resolveInboundEmail(admin, { id: result.id, action: "retry" })).toMatchObject({ state: "processed" });
        expect(await tasksOn(devices.id, subject)).toHaveLength(1);
        await expect(resolveInboundEmail(admin, { id: result.id, action: "retry" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

        // A fallback route takes mail no address route claims, and plus-addressed mail follows its mailbox.
        await configure({ ...baseDefinition(), fallback: { boardId: web.id, type: "to-do", statusId: "backlog", priorityId: "low" } });
        const caught = `Fallback ${id()}`, plus = `Plus ${id()}`;
        expect((await receiveMessage(message({ subject: caught, to: "anything@intake.example" }), "test")).state).toBe("processed");
        expect((await tasksOn(web.id, caught))[0].data).toMatchObject({ type: "to-do", statusId: "backlog", priorityId: "low" });
        expect((await receiveMessage(message({ subject: plus, to: "help+orders@intake.example" }), "test")).state).toBe("processed");
        expect(await tasksOn(devices.id, plus)).toHaveLength(1);
        await configure();
    });

    it("ignores loops and automated mail without dropping them, and lets an administrator accept one", async () => {
        const subject = `Out of office ${id()}`;
        const auto = await receiveMessage(message({ subject, headers: { "Auto-Submitted": "auto-replied" } }), "test");
        expect(auto).toMatchObject({ state: "ignored", reason: "auto_submitted" });
        const bounce = await receiveMessage(message({ subject: `Undeliverable ${id()}`, from: "MAILER-DAEMON@mx.example" }), "test");
        expect(bounce).toMatchObject({ state: "ignored", reason: "bounce" });
        const own = await receiveMessage(message({ subject: `Own ${id()}`, from: "PACT <notifications@pact.example>" }), "test");
        expect(own).toMatchObject({ state: "ignored", reason: "own_address" });
        const list = await receiveMessage(message({ subject: `Digest ${id()}`, headers: { "List-Id": "<news.list.example>" } }), "test");
        expect(list).toMatchObject({ state: "ignored", reason: "mailing_list" });
        expect(await query("SELECT 1 FROM pact.tasks WHERE title=$1", [subject])).toHaveLength(0);
        expect((await listInboundEmails(admin, { attention: true, limit: 200 })).data.map(entry => entry.id)).toEqual(expect.arrayContaining([auto.id, bounce.id, own.id, list.id]));
        // Not retried by the worker, and "retry" is not how an ignored message is revived.
        await expect(resolveInboundEmail(admin, { id: auto.id, action: "retry" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect(await resolveInboundEmail(admin, { id: auto.id, action: "accept" })).toMatchObject({ state: "processed" });
        expect(await tasksOn(web.id, subject)).toHaveLength(1);
        expect(await resolveInboundEmail(admin, { id: bounce.id, action: "dismiss" })).toMatchObject({ state: "dismissed" });
        expect(await stored(bounce.id)).toMatchObject({ state: "dismissed", raw: null });
        // A dismissed message is not revived by the forwarder sending it again.
        expect(await query("SELECT count(*)::int AS n FROM pact.events WHERE operation='inbound_email.resolve' AND data->>'id'=ANY($1::text[])", [[auto.id, bounce.id]])).toEqual([{ n: 2 }]);
    });

    it("accepts a website form that sends as the mailbox once the instance trusts it, and records who to answer", async () => {
        const subject = `Contact form ${id()}`;
        const form = message({ subject, from: "Site form <support@intake.example>", headers: { "Reply-To": "Visitor <visitor@customer.example>", "Auto-Submitted": "auto-generated" } });
        const first = await receiveMessage(form, "test");
        expect(first).toMatchObject({ state: "ignored", reason: "routed_address" });
        const routes = baseDefinition().routes as { address: string; fields: Record<string, string> }[];
        await configure({ ...baseDefinition(), trustedSenders: ["support@intake.example"], routes: routes.map(entry => entry.address === "support@intake.example" ? { ...entry, fields: { replyAddress: "email", originalRecipient: "received-at" } } : entry) });
        expect(await resolveInboundEmail(admin, { id: first.id, action: "retry" }).catch(error => error.code)).toBe("VALIDATION_ERROR");
        // Mail that arrives after the sender is trusted needs nobody; the earlier one is accepted by hand.
        const later = `Contact form ${id()}`;
        expect((await receiveMessage(message({ subject: later, from: "Site form <support@intake.example>", headers: { "Reply-To": "visitor@customer.example", "Auto-Submitted": "auto-generated" } }), "test")).state).toBe("processed");
        expect(await resolveInboundEmail(admin, { id: first.id, action: "accept" })).toMatchObject({ state: "processed" });
        for (const title of [subject, later]) {
            const [task] = await tasksOn(web.id, title);
            expect(task.data.customValues).toMatchObject({ email: "visitor@customer.example", source: "email" });
            expect(task.data.description).toContain("From: Site form <support@intake.example>\nReply-To: visitor@customer.example\nTo: support@intake.example");
        }
        await configure();
    });

    it("limits how many tasks one sender can create in an hour", async () => {
        const sender = `flood-${id()}@customer.example`;
        await configure({ ...baseDefinition(), maxPerSenderPerHour: 2 });
        const states = [];
        for (let index = 0; index < 4; index++) states.push((await receiveMessage(message({ from: sender, subject: `Flood ${run} ${index}` }), "test")));
        expect(states.map(result => [result.state, result.reason])).toEqual([["processed", null], ["processed", null], ["ignored", "sender_rate_limit"], ["ignored", "sender_rate_limit"]]);
        await configure({ ...baseDefinition(), maxPerSenderPerHour: 2, trustedSenders: [sender] });
        expect((await receiveMessage(message({ from: sender, subject: `Flood ${run} trusted` }), "test")).state).toBe("processed");
        await configure();
    });

    it("keeps a message that cannot become a task, retries it with backoff and stops after the attempt limit", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const subject = `Archived board ${id()}`;
        await configureBoard(admin, { boardId: devices.id, expectedSchemaVersion: devices.schema_version, archived: true, idempotencyKey: id() });
        const result = await receiveMessage(message({ subject, to: "help@intake.example" }), "test");
        expect(result).toMatchObject({ state: "failed", reason: "board_unavailable" });
        let row = await stored(result.id);
        expect(row.attempts).toBe(1); expect(row.raw).toBeInstanceOf(Buffer);
        expect(new Date(row.available_at).getTime()).toBeGreaterThan(Date.now() + 30_000);
        process.env.PACT_JOBS_ENABLED = "true";
        try {
            // Not due yet: the worker leaves it alone.
            await processInboundEmails(1000);
            expect((await stored(result.id)).attempts).toBe(1);
            await query("UPDATE pact.inbound_emails SET available_at=now()-interval '1 second' WHERE id=$1", [result.id]);
            await processInboundEmails(1000);
            row = await stored(result.id);
            expect(row).toMatchObject({ state: "failed", attempts: 2 });
            await query("UPDATE pact.inbound_emails SET attempts=$2,available_at=now()-interval '1 second' WHERE id=$1", [result.id, MAX_ATTEMPTS]);
            await processInboundEmails(1000);
            expect((await stored(result.id)).attempts).toBe(MAX_ATTEMPTS);
            // The administrator fixes the cause and retries by hand.
            await query("UPDATE pact.boards SET archived=false WHERE id=$1", [devices.id]);
            expect(await resolveInboundEmail(admin, { id: result.id, action: "retry" })).toMatchObject({ state: "processed" });
            expect(await tasksOn(devices.id, subject)).toHaveLength(1);

            // A message left as received by a process that stopped is finished by the worker.
            const orphan = `Orphan ${id()}`;
            const parsedRow = await receiveMessage(message({ subject: orphan }), "test");
            const [task] = await tasksOn(web.id, orphan);
            await query("DELETE FROM pact.receipts WHERE actor='service:inbound-email' AND result->>'taskId'=$1", [task.id]);
            await query("UPDATE pact.inbound_emails SET state='received',task_id=NULL,raw=$2,available_at=now()-interval '1 second' WHERE id=$1", [parsedRow.id, message({ subject: `${orphan} again`, messageId: (await stored(parsedRow.id)).message_id })]);
            expect(await processInboundEmails(1000)).toMatchObject({ processed: 1 });
            expect(await tasksOn(web.id, `${orphan} again`)).toHaveLength(1);
        } finally { process.env.PACT_JOBS_ENABLED = "false"; }
        expect(await processInboundEmails()).toEqual({ disabled: true });
    });

    it("keeps creating tasks when the administrator who saved the routes is disabled or loses the administrator role", async () => {
        const [saver] = await query("INSERT INTO public.users(email,role,disabled) VALUES($1,'admin',false) RETURNING id", [`saver-${id()}@synthetic.invalid`]);
        const saverActor: Actor = { ...admin, userId: String(saver.id) };
        const current = await inboundEmailSettings(admin, {});
        expect((await configureInboundEmail(saverActor, { enabled: true, definition: baseDefinition(), expectedVersion: current.version, idempotencyKey: id() })).savedByUserId).toBe(String(saver.id));
        for (const change of ["UPDATE users SET disabled=true WHERE id=$1", "UPDATE users SET disabled=false,role='reader' WHERE id=$1", "DELETE FROM users WHERE id=$1"]) {
            await query(change, [saver.id]);
            const subject = `Saver gone ${id()}`;
            const result = await receiveMessage(message({ subject }), "test");
            expect(result).toMatchObject({ state: "processed", reason: null });
            const [task] = await tasksOn(web.id, subject);
            expect(task.data).toMatchObject({ createdBy: "service:inbound-email", updatedBy: "service:inbound-email" });
            expect(await query("SELECT actor FROM pact.events WHERE task_id=$1", [task.id])).toEqual([{ actor: "service:inbound-email" }]);
        }
        // The settings say who saved them, and the person who left cannot change them; another administrator can.
        expect((await inboundEmailSettings(admin, {})).savedBy).toBeNull();
        await expect(configureInboundEmail(saverActor, { enabled: false, definition: baseDefinition(), expectedVersion: (await inboundEmailSettings(admin, {})).version, idempotencyKey: id() })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await configure();
        expect((await inboundEmailSettings(admin, {})).savedBy).toMatchObject({ id: admin.userId, disabled: false });

    });

    it("stores an unparseable message as failed instead of refusing it", async () => {
        const raw = Buffer.concat([Buffer.from(`Subject: ${"x".repeat(600 * 1024)}\r\n`), message({})]);
        const result = await receiveMessage(raw, "test");
        expect(result).toMatchObject({ state: "failed", reason: "unparseable", duplicate: false });
        expect(await stored(result.id)).toMatchObject({ attempts: MAX_ATTEMPTS, raw_bytes: raw.length, message_key: expect.stringMatching(/^sha256:/) });
        expect((await receiveMessage(raw, "test")).duplicate).toBe(true);
    });

    it("stores and threads a message whose References, In-Reply-To or From carry a NUL, instead of failing to store it", async () => {
        const subject = `Nul thread ${id()}`, root = `nul-root-${id()}@customer.example`;
        const first = await receiveMessage(message({ subject, messageId: `<${root}>` }), "test");
        expect(first.state).toBe("processed");
        const [task] = await tasksOn(web.id, subject);
        // PostgreSQL refuses a NUL in text and in JSON; the reply would have failed to store before it was removed.
        const reply = await receiveMessage(message({
            subject: `Re: ${subject}`, from: "\"Nul\u0000 Sender\" <nul\u0000.sender@customer.example>",
            headers: { "In-Reply-To": `<${root.replace("@", "\u0000@")}>`, "References": `<ear\u0000lier-${run}@customer.example> <${root.replace("@", "\u0000@")}>` },
        }), "test");
        expect(reply).toMatchObject({ state: "processed", taskId: task.id, duplicate: false });
        expect(await stored(reply.id)).toMatchObject({ sender_address: "nul.sender@customer.example", sender_name: "Nul Sender", reference_keys: [root, `earlier-${run}@customer.example`] });
    });

    it("validates routes against their boards and lets only an administrator configure or read the queue", async () => {
        const save = (definition: Record<string, unknown>, actor: Actor = admin, expectedVersion?: number) => inboundEmailSettings(admin, {}).then(current => configureInboundEmail(actor, { enabled: true, definition, expectedVersion: expectedVersion ?? current.version, idempotencyKey: id() }));
        const route = routeTo(web, "support@intake.example");
        await expect(save({ routes: [{ ...route, statusId: "nonexistent" }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/^support@intake.example: Invalid statusId "nonexistent". This board's statuses are: /) });
        await expect(save({ routes: [{ ...route, fields: { senderAddress: "source" } }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(save({ routes: [{ ...route, customValues: { source: "carrier-pigeon" } }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(save({ routes: [{ ...route, boardId: id() }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(save({ routes: [route, { ...route, address: "Support@Intake.example" }] })).rejects.toThrow();
        await expect(save({ routes: [{ ...route, address: "not-an-address" }] })).rejects.toThrow();
        await expect(save({ routes: [route], messageLinkTemplate: "http://mail.example/{messageId}" })).rejects.toThrow();
        await expect(save({ routes: [] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(save(baseDefinition(), admin, 1_000_000)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        const key: Actor = { ...admin, keyId: "nokeyid" };
        for (const actor of [editor, key]) {
            await expect(save(baseDefinition(), actor)).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHENTICATED/) });
            await expect(inboundEmailSettings(actor, {})).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHENTICATED/) });
            await expect(listInboundEmails(actor, {})).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHENTICATED/) });
            await expect(resolveInboundEmail(actor, { id: id(), action: "dismiss" })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHENTICATED/) });
        }
        for (const name of ["inbound_email.settings", "inbound_email.configure", "inbound_email.list", "inbound_email.resolve"]) expect(Object.hasOwn(operations, name)).toBe(true);
        const settings = await inboundEmailSettings(admin, {});
        expect(settings).toMatchObject({ enabled: true, savedByUserId: admin.userId, transport: { endpoint: "http://localhost:4322/api/inbound-email", switchedOn: true, secretConfigured: true } });
        expect(JSON.stringify(settings)).not.toContain(secret);
        expect(settings.definition.routes.map(entry => entry.address)).toEqual(["support@intake.example", "help@intake.example", "devices@intake.example"]);
    });

    it("lets a key sponsored by an administrator with email:manage, task scopes and every board administer intake, and no other key", async () => {
        const issued: string[] = [];
        const makeKey = async (sponsor: Actor, scopes: string[], allBoards = true, agentId: string | null = null) => {
            const keyId = id().slice(0, 12);
            issued.push(keyId);
            const row = (await query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids,all_boards,agent_id) VALUES($1,$2,'not-a-live-key',$3,$4,$5,$6) RETURNING id",
                [`Intake key ${keyId}`, keyId, Number(sponsor.userId), JSON.stringify(allBoards ? [] : [web.id]), allBoards, agentId]))[0];
            for (const [index, scope] of scopes.entries()) await query('INSERT INTO api_keys_scopes("order",parent_id,value) VALUES($1,$2,$3)', [index + 1, row.id, scope]);
            return { actor: { ...sponsor, keyId, ...(agentId ? { agentId } : {}) } as Actor, name: `Intake key ${keyId}` };
        };
        const refused = async (actor: Actor) => {
            await expect(inboundEmailSettings(actor, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
            await expect(listInboundEmails(actor, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
            await expect(configureInboundEmail(actor, { enabled: true, expectedVersion: 1, idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
            await expect(resolveInboundEmail(actor, { id: id(), action: "dismiss" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        };
        // Without the grant a key is refused, as every key was before the grant existed.
        await refused((await makeKey(admin, ["tasks:read", "tasks:write"])).actor);
        // The grant never substitutes for the administrator role, task scopes or every board.
        const editors = await makeKey(editor, ["tasks:read", "tasks:write", "email:manage"]);
        await refused(editors.actor);
        await refused((await makeKey(admin, ["wiki:read", "wiki:write", "email:manage"])).actor);
        const someBoards = await makeKey(admin, ["tasks:read", "tasks:write", "email:manage"], false);
        await expect(inboundEmailSettings(someBoards.actor, {})).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("every board") });
        await refused(someBoards.actor);
        // tasks:read with the grant reads settings and the queue; changing anything needs tasks:write.
        const reader = await makeKey(admin, ["tasks:read", "email:manage"]);
        const current = await inboundEmailSettings(reader.actor, {});
        expect(current.agentAccess).toBeUndefined();
        expect(JSON.stringify(current)).not.toContain(secret);
        await expect(listInboundEmails(reader.actor, { attention: true })).resolves.toMatchObject({ data: expect.any(Array) });
        await expect(configureInboundEmail(reader.actor, { enabled: true, expectedVersion: current.version, idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(resolveInboundEmail(reader.actor, { id: id(), action: "dismiss" })).rejects.toMatchObject({ code: "FORBIDDEN" });

        // An agent's key with the grant changes routes and the switch through the same operations as the page.
        const agent = await saveAgent(admin, { handle: `intake-${run}`, name: "Intake agent", sponsorUserId: admin.userId, idempotencyKey: id() }) as { id: string; handle: string };
        const manager = await makeKey(admin, ["tasks:read", "tasks:write", "email:manage"], true, agent.id);
        const before = await inboundEmailSettings(manager.actor, {});
        const saved = await configureInboundEmail(manager.actor, { definition: { ...before.definition, routes: [...before.definition.routes, routeTo(web, `agent-${run}@intake.example`)] }, expectedVersion: before.version, idempotencyKey: id() });
        expect(saved).toMatchObject({ enabled: before.enabled, version: before.version + 1, savedByUserId: admin.userId });
        expect(saved.definition.routes.map(entry => entry.address)).toContain(`agent-${run}@intake.example`);
        // A switch-only change keeps the definition, so pausing intake cannot drop the routes.
        const paused = await configureInboundEmail(manager.actor, { enabled: false, expectedVersion: saved.version, idempotencyKey: id() });
        expect(paused.enabled).toBe(false); expect(paused.definition).toEqual(saved.definition);
        const resumed = await configureInboundEmail(manager.actor, { enabled: true, expectedVersion: paused.version, idempotencyKey: id() });
        expect(resumed).toMatchObject({ enabled: true, definition: saved.definition });
        await expect(configureInboundEmail(manager.actor, { expectedVersion: resumed.version, idempotencyKey: id() })).rejects.toThrow();
        await expect(configureInboundEmail(manager.actor, { enabled: true, expectedVersion: before.version, idempotencyKey: id() })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
        // A definition naming only some keys changes only those; routes, the link and every other key keep their values.
        const trusted = await configureInboundEmail(manager.actor, { definition: { trustedSenders: [`forms-${run}@intake.example`] }, expectedVersion: resumed.version, idempotencyKey: id() });
        expect(trusted.definition).toEqual({ ...saved.definition, trustedSenders: [`forms-${run}@intake.example`] });
        // A route that stopped fitting its board never blocks a pause or a screening change, only switching intake on.
        const spare = await createBoard(admin, { key: `E${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Spare intake board", timezone: "UTC", idempotencyKey: id() });
        const withSpare = await configureInboundEmail(manager.actor, { definition: { routes: [...trusted.definition.routes, { address: `spare-${run}@intake.example`, boardId: spare.id, type: "to-do", statusId: "todo", priorityId: "normal" }] }, expectedVersion: trusted.version, idempotencyKey: id() });
        await configureBoard(admin, { boardId: spare.id, expectedSchemaVersion: spare.schema_version, archived: true, idempotencyKey: id() });
        const pausedStale = await configureInboundEmail(manager.actor, { enabled: false, expectedVersion: withSpare.version, idempotencyKey: id() });
        const screened = await configureInboundEmail(manager.actor, { definition: { blockedSenders: [`spam-${run}@intake.example`] }, expectedVersion: pausedStale.version, idempotencyKey: id() });
        expect(screened).toMatchObject({ enabled: false, definition: { blockedSenders: [`spam-${run}@intake.example`] } });
        await expect(configureInboundEmail(manager.actor, { enabled: true, expectedVersion: screened.version, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining(`spare-${run}@intake.example`) });
        const restored = await configureInboundEmail(manager.actor, { enabled: true, definition: { routes: saved.definition.routes, blockedSenders: [], trustedSenders: [] }, expectedVersion: screened.version, idempotencyKey: id() });
        expect(restored).toMatchObject({ enabled: true, definition: saved.definition });
        // The page names the agent behind the last save, lists the keys that hold the grant, and shows what was changed.
        const page = await inboundEmailSettings(admin, {});
        expect(page).toMatchObject({ savedByUserId: admin.userId, savedThrough: { handle: agent.handle, name: "Intake agent" }, savedAt: expect.anything() });
        expect(page.history?.slice(0, 3)).toEqual([
            expect.objectContaining({ operation: "inbound_email.configure", actorKind: "agent", actorName: `@${agent.handle}`, enabled: true, changed: ["routes", "trustedSenders", "blockedSenders"] }),
            expect.objectContaining({ actorName: `@${agent.handle}`, enabled: null, changed: ["blockedSenders"] }),
            expect.objectContaining({ actorName: `@${agent.handle}`, enabled: false, changed: [] }),
        ]);
        // History says which settings changed, never their values.
        expect(JSON.stringify(page.history)).not.toContain("forms-");
        expect(page.agentAccess).toEqual(expect.arrayContaining([
            expect.objectContaining({ handle: agent.handle, allBoards: true, canRead: true, canChange: true }),
            expect.objectContaining({ name: someBoards.name, allBoards: false }),
            expect.objectContaining({ name: reader.name, canRead: true, canChange: false }),
        ]));
        expect(page.agentAccess?.some(entry => entry.name === editors.name)).toBe(false);

        // It works the queue: search narrows the list, and a dismissal is recorded as the agent's.
        const subject = `Agent queue ${id()}`;
        const stray = await receiveMessage(message({ subject, to: `nobody-${run}@intake.example` }), "test");
        expect(stray.state).toBe("unrouted");
        expect((await listInboundEmails(manager.actor, { attention: true, search: subject.slice(-12).toUpperCase() })).data.map(entry => entry.id)).toEqual([stray.id]);
        expect((await listInboundEmails(manager.actor, { search: `%${subject.slice(-12)}` })).data).toEqual([]);
        expect(await resolveInboundEmail(manager.actor, { id: stray.id, action: "dismiss" })).toMatchObject({ state: "dismissed" });
        const [resolved] = await query("SELECT actor FROM pact.events WHERE operation='inbound_email.resolve' AND data->>'id'=$1", [stray.id]);
        expect(resolved.actor).toBe(`agent:${agent.id}`);
        expect((await inboundEmailSettings(admin, {})).history?.[0]).toMatchObject({ operation: "inbound_email.resolve", actorKind: "agent", action: "dismiss", from: "unrouted" });
        // A reused test database keeps its keys; these are revoked so later runs list only their own.
        await query("UPDATE api_keys SET revoked_at=now() WHERE key_id=ANY($1::text[])", [issued]);
        await configure();
    });

    it("grants email:manage on upgrade only to live keys an administrator already trusted to manage boards", async () => {
        const sql = (await readFile(new URL("../migrations/0041-email-grant.sql", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
        const key = async (sponsor: Actor, scopes: string[], revoked = false) => {
            const row = (await query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,revoked_at) VALUES('Upgrade fixture',$1,'not-a-live-key',$2,$3) RETURNING id", [id().slice(0, 12), Number(sponsor.userId), revoked ? new Date() : null]))[0];
            for (const [index, scope] of scopes.entries()) await query('INSERT INTO api_keys_scopes("order",parent_id,value) VALUES($1,$2,$3)', [index + 1, row.id, scope]);
            return row.id as number;
        };
        const trusted = await key(admin, ["tasks:read", "tasks:write", "boards:manage"]);
        const narrow = await key(admin, ["tasks:read", "tasks:write"]);
        const editors = await key(editor, ["tasks:read", "tasks:write", "boards:manage"]);
        const revoked = await key(admin, ["tasks:read", "tasks:write", "boards:manage"], true);
        const scopes = async (keyId: number) => (await query('SELECT value::text AS value FROM api_keys_scopes WHERE parent_id=$1 ORDER BY "order"', [keyId])).map(row => row.value);
        await query(sql);
        await query(sql);
        expect(await scopes(trusted)).toEqual(["tasks:read", "tasks:write", "boards:manage", "email:manage"]);
        for (const other of [narrow, editors, revoked]) expect(await scopes(other)).not.toContain("email:manage");
        await query("UPDATE api_keys SET revoked_at=now() WHERE id=ANY($1::int[])", [[trusted, narrow, editors]]);
    });

    it("accepts a signed message over HTTP once, acknowledges a repeat, and refuses when switched off or over the rate", async () => {
        const logs: string[] = [];
        vi.spyOn(console, "log").mockImplementation(entry => { logs.push(String(entry)); });
        vi.spyOn(console, "warn").mockImplementation(entry => { logs.push(String(entry)); });
        const subject = `Signed ${id()}`, raw = message({ subject, body: "A private sentence nobody should log." });
        const post = (body: Buffer, sign = secret) => {
            const stamp = String(Math.floor(Date.now() / 1000));
            return receiveInboundEmail(new Request("http://localhost:4322/api/inbound-email", { method: "POST", body: new Uint8Array(body), headers: { "content-type": "message/rfc822", "x-pact-timestamp": stamp, "x-pact-signature": signMessage(sign, stamp, body), "x-pact-transport": "Gmail-Apps-Script" } }));
        };
        await query("DELETE FROM pact.rate_limits WHERE actor='service:inbound-email'");
        const first = await post(raw);
        expect(first.status).toBe(202);
        const accepted = (await first.json()).data;
        expect(accepted).toMatchObject({ state: "processed", duplicate: false });
        expect((await stored(accepted.id)).transport).toBe("gmail-apps-script");
        const repeat = await post(raw);
        expect(repeat.status).toBe(200);
        expect((await repeat.json()).data).toMatchObject({ id: accepted.id, duplicate: true });
        expect(await tasksOn(web.id, subject)).toHaveLength(1);
        expect((await post(raw, "wrong-secret-wrong-secret-wrong-secret")).status).toBe(401);
        expect(logs.join("\n")).toContain("inbound_email.received");
        expect(logs.join("\n")).not.toMatch(/private sentence|casey@|Signed /);

        process.env.PACT_INBOUND_EMAIL_RATE_PER_MINUTE = "2";
        try {
            await query("DELETE FROM pact.rate_limits WHERE actor='service:inbound-email'");
            const limited = [];
            for (let index = 0; index < 4; index++) limited.push((await post(message({ subject: `Rate ${run} ${index}` }))).status);
            // A minute boundary may fall inside the loop, so the refusals are at least one and only at the end.
            expect(limited.slice(0, 2)).toEqual([202, 202]); expect(limited).toContain(429);
            expect(await query("SELECT 1 FROM pact.tasks WHERE title=$1", [`Rate ${run} 3`])).toHaveLength(limited[3] === 429 ? 0 : 1);
        } finally { delete process.env.PACT_INBOUND_EMAIL_RATE_PER_MINUTE; await query("DELETE FROM pact.rate_limits WHERE actor='service:inbound-email'"); }

        // Switched off in the workspace: nothing is stored, and the forwarder is told to keep the message.
        await configure(baseDefinition(), false);
        const off = `Off ${id()}`;
        const refused = await post(message({ subject: off }));
        expect(refused.status).toBe(503);
        expect(await query("SELECT 1 FROM pact.inbound_emails WHERE subject=$1", [off])).toHaveLength(0);
        await expect(receiveMessage(message({ subject: off }), "test")).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
        await configure();
    });

    it("answers 500 for a message the database refuses while it answers, so other mail goes on, and 503 while PACT cannot store any", async () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const post = (body: Buffer) => {
            const stamp = String(Math.floor(Date.now() / 1000));
            return receiveInboundEmail(new Request("http://localhost:4322/api/inbound-email", { method: "POST", body: new Uint8Array(body), headers: { host: "localhost:4322", "content-type": "message/rfc822", "x-pact-timestamp": stamp, "x-pact-signature": signMessage(secret, stamp, body) } }));
        };
        await query("DELETE FROM pact.rate_limits WHERE actor LIKE 'service:inbound-email%'");
        // The database refuses one message's row with the error code its subject names, as a statement timeout on a
        // very large message would.
        await query(`CREATE OR REPLACE FUNCTION pact.test_refuse_inbound_email() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN IF NEW.subject LIKE 'Store refused %' THEN RAISE EXCEPTION 'synthetic store failure' USING ERRCODE = split_part(NEW.subject, ' ', 3); END IF; RETURN NEW; END $$`);
        await query("CREATE TRIGGER test_refuse_inbound_email BEFORE INSERT ON pact.inbound_emails FOR EACH ROW EXECUTE FUNCTION pact.test_refuse_inbound_email()");
        resetStoreFailures();
        try {
            const subject = `Store refused 57014 ${id()}`;
            const own = await post(message({ subject }));
            expect(own.status).toBe(500);
            expect((await own.json()).error).toEqual({ code: "STORE_FAILED", message: "This message could not be stored; send it again later" });
            expect(await query("SELECT 1 FROM pact.inbound_emails WHERE subject=$1", [subject])).toHaveLength(0);
            const other = `Stored meanwhile ${id()}`;
            expect((await post(message({ subject: other }))).status).toBe(202);
            expect(await tasksOn(web.id, other)).toHaveLength(1);
            // A missing table is PACT's fault, not the message's, although the database answers.
            expect((await post(message({ subject: `Store refused 42P01 ${id()}` }))).status).toBe(503);
        } finally {
            await query("DROP TRIGGER IF EXISTS test_refuse_inbound_email ON pact.inbound_emails");
            await query("DROP FUNCTION IF EXISTS pact.test_refuse_inbound_email()");
            await query("DELETE FROM pact.rate_limits WHERE actor LIKE 'service:inbound-email%'");
            resetStoreFailures();
        }
        // With the database unreachable, nothing can be stored: 503, and the forwarder keeps every message.
        const holder = globalThis as typeof globalThis & { pactPool?: Pool }, live = holder.pactPool;
        holder.pactPool = new Pool({ connectionString: "postgresql://synthetic:none@127.0.0.1:9/unreachable_test", connectionTimeoutMillis: 1000 });
        try {
            const down = await post(message({ subject: `Database down ${id()}` }));
            expect(down.status).toBe(503);
            expect((await down.json()).error.code).toBe("DEPENDENCY_UNAVAILABLE");
        } finally { await holder.pactPool.end(); holder.pactPool = live; }
    });

    const close = (taskId: string, statusId: string) => query("UPDATE pact.tasks SET data=jsonb_set(data,'{statusId}',to_jsonb($2::text)) WHERE id=$1", [taskId, statusId]);
    const commentsOn = (taskId: string) => query("SELECT actor,body FROM pact.comments WHERE task_id=$1 ORDER BY created_at,id", [taskId]);
    const runJobs = async <T>(work: () => Promise<T>) => { process.env.PACT_JOBS_ENABLED = "true"; try { return await work(); } finally { process.env.PACT_JOBS_ENABLED = "false"; } };

    for (const [statusId, label] of [["done", "Done"], ["canceled", "Canceled"]] as const) {
        it(`turns a reply to a ${label} task into a new task that links back, tells the closed task, and keeps the thread together`, async () => {
            const subject = `Closed ${statusId} ${id()}`, originalId = `<${id()}@customer.example>`;
            const first = await receiveMessage(message({ subject, messageId: originalId, to: "help@intake.example" }), "test");
            const [original] = await tasksOn(devices.id, subject);
            expect(first).toMatchObject({ state: "processed", taskId: original.id });
            await close(original.id, statusId);

            const replyId = `<${id()}@customer.example>`;
            const reply = await receiveMessage(message({ subject: `Re: ${subject}`, messageId: replyId, to: "help@intake.example", body: "It broke again.", headers: { "In-Reply-To": originalId, References: originalId } }), "test");
            expect(reply).toMatchObject({ state: "processed", commentId: null });
            expect(reply.taskId).not.toBe(original.id);
            const [followUp] = await query("SELECT id,task_key,board_id,data FROM pact.tasks WHERE id=$1", [reply.taskId]);
            expect(followUp.board_id).toBe(devices.id);
            expect(followUp.data).toMatchObject({ title: `Re: ${subject}`, statusId: "todo", createdBy: "service:inbound-email" });
            const link = `http://localhost:4322/tasks?boardId=${devices.id}&taskId=${original.id}`;
            expect(followUp.data.description).toContain(`Received by email.\nReply to ${original.task_key}, which was ${label} when this arrived: ${link}\n`);
            expect(followUp.data.description).toContain("It broke again.");
            expect(followUp.data.externalLinks).toContainEqual({ provider: "other", url: link, externalId: `follow-up-of:${original.task_key}` });
            // The closed task keeps its status, and the people on it hear of the reply through one comment.
            const [after] = await query("SELECT data FROM pact.tasks WHERE id=$1", [original.id]);
            expect(after.data.statusId).toBe(statusId);
            expect(await commentsOn(original.id)).toEqual([{ actor: "service:inbound-email", body: `Email reply from Casey Sender <casey@customer.example> arrived after this task was ${label}. It is now ${followUp.task_key}: http://localhost:4322/tasks?boardId=${devices.id}&taskId=${followUp.id}` }]);
            expect(await stored(reply.id)).toMatchObject({ follow_up_of: original.id, task_id: followUp.id });
            expect((await stored(reply.id)).outcome).toMatchObject({ kind: "task", taskId: followUp.id, taskKey: followUp.task_key, followUpOf: { taskId: original.id, taskKey: original.task_key, status: label } });
            const subscriber = editor.userId!;
            await query("INSERT INTO pact.subscriptions(task_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [original.id, subscriber]);

            // A second late reply to the closed task, answering the original rather than the first reply,
            // joins the task the first one started instead of opening another.
            const again = await receiveMessage(message({ subject: `Re: ${subject}`, to: "help@intake.example", body: "Still broken.", headers: { "In-Reply-To": originalId, References: originalId } }), "test");
            expect(again).toMatchObject({ state: "processed", taskId: followUp.id });
            expect(again.commentId).toBeTruthy();
            // A reply in the follow-up's own thread joins it too: the nearest open task in the thread wins.
            const nested = await receiveMessage(message({ subject: `Re: ${subject}`, to: "help@intake.example", headers: { "In-Reply-To": replyId, References: `${originalId} ${replyId}` } }), "test");
            expect(nested).toMatchObject({ state: "processed", taskId: followUp.id });
            expect(await query("SELECT 1 FROM pact.tasks WHERE title=$1", [`Re: ${subject}`])).toHaveLength(1);

            // Once the follow-up is closed as well, the next reply opens a new task pointing at the nearest closed one.
            await close(followUp.id, statusId);
            const third = await receiveMessage(message({ subject: `Re: ${subject}`, to: "help@intake.example", headers: { "In-Reply-To": replyId, References: `${originalId} ${replyId}` } }), "test");
            expect(third.taskId).not.toBe(followUp.id); expect(third.taskId).not.toBe(original.id);
            expect(await stored(third.id)).toMatchObject({ follow_up_of: followUp.id });

            // Reopening the original sends the next reply straight back to it.
            await close(original.id, "in-progress");
            const reopened = await receiveMessage(message({ subject: `Re: ${subject}`, to: "help@intake.example", headers: { "In-Reply-To": originalId } }), "test");
            expect(reopened).toMatchObject({ taskId: original.id });
            expect(reopened.commentId).toBeTruthy();

            // The notice on the closed task reaches its followers like any other comment.
            await runJobs(() => processOutbox(1000));
            expect(await query("SELECT category FROM pact.notifications WHERE task_id=$1 AND user_id=$2 AND data->>'operation'='tasks.comment'", [original.id, subscriber])).toContainEqual({ category: "comments" });
        });
    }

    it("keeps late replies to a closed task together: concurrent replies start one follow-up, and a chain of closed follow-ups leads to the open one", async () => {
        const subject = `Closed chain ${id()}`, originalId = `<${id()}@customer.example>`;
        await receiveMessage(message({ subject, messageId: originalId }), "test");
        const [a] = await tasksOn(web.id, subject);
        await close(a.id, "done");
        const late = (body: string) => message({ subject: `Re: ${subject}`, body, headers: { "In-Reply-To": originalId } });
        const replies = await Promise.all([late("one"), late("two"), late("three"), late("four")].map(raw => receiveMessage(raw, "test")));
        const followUps = await query("SELECT id FROM pact.tasks WHERE title=$1", [`Re: ${subject}`]);
        expect(followUps).toHaveLength(1);
        expect(replies.every(result => result.state === "processed" && result.taskId === followUps[0].id)).toBe(true);
        expect(replies.filter(result => result.commentId)).toHaveLength(3);
        expect(await commentsOn(a.id)).toHaveLength(1);
        // A → B closed; the next reply to A alone starts C, pointing at B; another reply to A alone joins C.
        const b = followUps[0].id;
        await close(b, "canceled");
        const third = await receiveMessage(late("five"), "test");
        expect(await stored(third.id)).toMatchObject({ follow_up_of: b });
        const c = third.taskId!;
        const fourth = await receiveMessage(late("six"), "test");
        expect(fourth).toMatchObject({ taskId: c });
        expect(fourth.commentId).toBeTruthy();
        expect(await query("SELECT 1 FROM pact.tasks WHERE title=$1", [`Re: ${subject}`])).toHaveLength(2);
    });

    it("does not guess past a chain of follow-ups longer than it follows, and leaves the reply failed for an administrator", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const subject = `Long chain ${id()}`, originalId = `<${id()}@customer.example>`;
        await receiveMessage(message({ subject, messageId: originalId }), "test");
        const [a] = await tasksOn(web.id, subject);
        await close(a.id, "done");
        // A synthetic chain of closed follow-ups one longer than the limit, each recorded as a processed late reply.
        const chain = await query(`INSERT INTO pact.tasks(id,board_id,data) SELECT gen_random_uuid(),board_id,jsonb_set(data,'{title}',to_jsonb('Chain '||n)) FROM pact.tasks, generate_series(1,$2::int) n WHERE id=$1 RETURNING id`, [a.id, MAX_FOLLOW_UP_CHAIN + 1]);
        let previous = a.id;
        for (const [index, task] of chain.entries()) {
            await query("INSERT INTO pact.inbound_emails(id,message_key,transport,state,raw_bytes,raw_sha256,task_id,follow_up_of,processed_at) VALUES($1,$2,'test','processed',1,$3,$4,$5,now()+make_interval(secs=>$6))", [id(), `<chain-${index}-${id()}@synthetic.invalid>`, "0".repeat(64), task.id, previous, index]);
            previous = task.id;
        }
        const reply = await receiveMessage(message({ subject: `Re: ${subject}`, headers: { "In-Reply-To": originalId } }), "test");
        expect(reply).toMatchObject({ state: "failed", reason: "thread_too_long" });
        expect(await query("SELECT 1 FROM pact.tasks WHERE title=$1", [`Re: ${subject}`])).toHaveLength(0);
        // Exactly at the limit, the chain is followed to its end: the reply starts a follow-up of the last task.
        await query("DELETE FROM pact.inbound_emails WHERE task_id=$1", [chain[chain.length - 1].id]);
        const atLimit = await receiveMessage(message({ subject: `Re: ${subject}`, headers: { "In-Reply-To": originalId } }), "test");
        expect(await stored(atLimit.id)).toMatchObject({ state: "processed", follow_up_of: chain[chain.length - 2].id });
        // Reopening the original sends a reply to it whatever its history.
        await close(a.id, "in-progress");
        const reopened = await receiveMessage(message({ subject: `Re: ${subject}`, headers: { "In-Reply-To": originalId } }), "test");
        expect(reopened).toMatchObject({ state: "processed", taskId: a.id });
    });

    it("leaves a late reply unrouted when its address has no route, rather than adding it quietly to the closed task", async () => {
        const subject = `Closed unrouted ${id()}`, originalId = `<${id()}@customer.example>`;
        await configure({ ...baseDefinition(), routes: [...baseDefinition().routes, routeTo(web, "sales@intake.example")] });
        await receiveMessage(message({ subject, messageId: originalId, to: "sales@intake.example" }), "test");
        const [original] = await tasksOn(web.id, subject);
        await close(original.id, "done");
        await configure();
        const reply = await receiveMessage(message({ subject: `Re: ${subject}`, to: "sales@intake.example", headers: { "In-Reply-To": originalId } }), "test");
        expect(reply).toMatchObject({ state: "unrouted", reason: "no_route" });
        expect(await commentsOn(original.id)).toEqual([]);
        // With a route again, a retry makes it the follow-up.
        await configure({ ...baseDefinition(), routes: [...baseDefinition().routes, routeTo(web, "sales@intake.example")] });
        const retried = await resolveInboundEmail(admin, { id: reply.id, action: "retry" });
        expect(retried.state).toBe("processed");
        expect(await stored(reply.id)).toMatchObject({ follow_up_of: original.id });
        await configure();
    });

    it("alerts every active administrator, at most once an hour, about mail that needs attention, and nobody else", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        // Start from a quiet queue: whatever earlier tests left has been seen.
        await query("UPDATE pact.inbound_emails SET alerted_at=now() WHERE alerted_at IS NULL");
        await query("UPDATE pact.inbound_email_settings SET last_alert_at=NULL WHERE id");
        const [other] = await query("INSERT INTO public.users(email,role,disabled) VALUES($1,'admin',false) RETURNING id", [`second-admin-${id()}@synthetic.invalid`]);
        const [gone] = await query("INSERT INTO public.users(email,role,disabled) VALUES($1,'admin',true) RETURNING id", [`disabled-admin-${id()}@synthetic.invalid`]);
        expect(await alertAdministrators()).toBe(0);

        const unrouted = await receiveMessage(message({ subject: `Alert unrouted ${id()}`, to: "nobody@intake.example" }), "test");
        await receiveMessage(message({ subject: `Alert auto ${id()}`, headers: { "Auto-Submitted": "auto-replied" } }), "test");
        await configure({ ...baseDefinition(), maxPerSenderPerHour: 1 });
        const sender = `alert-flood-${id()}@customer.example`;
        await receiveMessage(message({ from: sender, subject: `Alert flood ${id()}` }), "test");
        const limited = await receiveMessage(message({ from: sender, subject: `Alert flood ${id()}` }), "test");
        expect(limited).toMatchObject({ state: "ignored", reason: "sender_rate_limit" });
        await configure();
        await configureBoard(admin, { boardId: devices.id, expectedSchemaVersion: (await query("SELECT schema_version FROM pact.boards WHERE id=$1", [devices.id]))[0].schema_version, archived: true, idempotencyKey: id() });
        const failing = await receiveMessage(message({ subject: `Alert failing ${id()}`, to: "help@intake.example" }), "test");
        await query("UPDATE pact.boards SET archived=false WHERE id=$1", [devices.id]);
        expect(failing).toMatchObject({ state: "failed", reason: "board_unavailable" });
        // One failure may be a passing fault that the next retry clears; a second one is alerted.
        expect(await alertAdministrators()).toBe(2);
        await query("UPDATE pact.inbound_emails SET attempts=2 WHERE id=$1", [failing.id]);

        const events = await query("SELECT id,actor,data FROM pact.events WHERE operation='inbound_email.attention' ORDER BY seq DESC LIMIT 1");
        expect(events[0]).toMatchObject({ actor: "service:inbound-email", data: { messages: 2, counts: { unrouted: 1, rate: 1 }, title: "2 emails need attention on the Email intake page", preview: "1 with no route, 1 over a sender's hourly limit." } });
        expect(JSON.stringify(events[0].data)).not.toMatch(/Alert|customer\.example|nobody@/);
        await runJobs(() => processOutbox(1000));
        const notified = await query("SELECT user_id,category,task_id,data FROM pact.notifications WHERE event_id=$1 ORDER BY user_id", [events[0].id]);
        const admins = (await query("SELECT id::text AS id FROM users WHERE role='admin' AND NOT COALESCE(disabled,false) ORDER BY id")).map(row => row.id);
        expect(notified.map(row => row.user_id).sort()).toEqual([...admins].sort());
        expect(notified.map(row => row.user_id)).toContain(String(other.id));
        expect(notified.map(row => row.user_id)).not.toContain(String(gone.id));
        expect(notified.map(row => row.user_id)).not.toContain(editor.userId);
        expect(notified[0]).toMatchObject({ category: "intake", task_id: null, data: { operation: "inbound_email.attention", messages: 2, title: "2 emails need attention on the Email intake page" } });
        expect(await query("SELECT 1 FROM pact.email_deliveries d JOIN pact.notifications n ON n.id=d.notification_id WHERE n.event_id=$1", [events[0].id])).toHaveLength(0);

        // Within the hour nothing more is sent; what arrives meanwhile joins the next alert.
        const refusedHead = Buffer.from(message({ subject: `Alert refused ${id()}` }).toString("utf8").split("\r\n\r\n")[0] + "\r\n\r\n");
        await recordRefusal(refusedHead, 40 * 1024 * 1024, "a".repeat(64), "test", "too_large");
        expect(await alertAdministrators()).toBe(0);
        await query("UPDATE pact.inbound_email_settings SET last_alert_at=now()-make_interval(mins=>$1) WHERE id", [ALERT_INTERVAL_MINUTES + 1]);
        expect(await alertAdministrators()).toBe(2);
        const [next] = await query("SELECT data FROM pact.events WHERE operation='inbound_email.attention' ORDER BY seq DESC LIMIT 1");
        expect(next.data).toMatchObject({ messages: 2, counts: { failed: 1, refused: 1 }, title: "2 emails need attention on the Email intake page", preview: "1 refused as too large, 1 failing to become a task." });
        // Each message is alerted once.
        await query("UPDATE pact.inbound_email_settings SET last_alert_at=NULL WHERE id");
        expect(await alertAdministrators()).toBe(0);
        expect((await stored(unrouted.id)).alerted_at).toBeTruthy();
        // The alert pass runs with the worker, and only with jobs enabled.
        expect(await processInboundEmails()).toEqual({ disabled: true });
        expect(await runJobs(() => processInboundEmails(1000))).toMatchObject({ alerted: 0 });
        await query("UPDATE users SET disabled=true WHERE id=$1", [other.id]);
    });

    it("clears raw copies of unrouted, ignored and exhausted failed mail after the retention period, and keeps mail still being retried", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const unrouted = await receiveMessage(message({ subject: `Keep unrouted ${id()}`, to: "nobody@intake.example" }), "test");
        const ignored = await receiveMessage(message({ subject: `Keep ignored ${id()}`, headers: { "List-Id": "<x.list.example>" } }), "test");
        const exhausted = await receiveMessage(message({ subject: `Keep exhausted ${id()}`, to: "nobody@intake.example" }), "test");
        const retrying = await receiveMessage(message({ subject: `Keep retrying ${id()}`, to: "nobody@intake.example" }), "test");
        const recent = await receiveMessage(message({ subject: `Keep recent ${id()}`, to: "nobody@intake.example" }), "test");
        await query("UPDATE pact.inbound_emails SET state='failed',reason='board_unavailable',attempts=$2,available_at=now()+interval '1 day' WHERE id=$1", [exhausted.id, MAX_ATTEMPTS]);
        await query("UPDATE pact.inbound_emails SET state='failed',reason='board_unavailable',attempts=1,available_at=now()+interval '1 day' WHERE id=$1", [retrying.id]);
        await query("UPDATE pact.inbound_emails SET updated_at=now()-make_interval(days=>$2) WHERE id=ANY($1::uuid[])", [[unrouted.id, ignored.id, exhausted.id, retrying.id], RAW_RETENTION_DAYS + 1]);
        await query("UPDATE pact.inbound_emails SET updated_at=now()-make_interval(days=>$2) WHERE id=$1", [recent.id, RAW_RETENTION_DAYS - 1]);
        const result = await runJobs(() => processInboundEmails(1000));
        expect(result.expired).toBeGreaterThanOrEqual(3);
        for (const row of [unrouted, ignored, exhausted]) expect(await stored(row.id)).toMatchObject({ raw: null });
        for (const row of [retrying, recent]) expect((await stored(row.id)).raw).toBeInstanceOf(Buffer);
        // The row stays: it is listed, is not retryable, can be dismissed, and still recognises a repeat.
        expect((await listInboundEmails(admin, { state: "unrouted", limit: 200 })).data.find(entry => entry.id === unrouted.id)).toMatchObject({ retryable: false });
        await expect(resolveInboundEmail(admin, { id: unrouted.id, action: "retry" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect(await resolveInboundEmail(admin, { id: unrouted.id, action: "dismiss" })).toMatchObject({ state: "dismissed" });
        expect((await receiveMessage(message({ subject: "again", messageId: (await stored(exhausted.id)).message_id }), "test")).duplicate).toBe(true);
    });

    it("clears a message's link to a removed comment, task or board instead of refusing the removal", async () => {
        const constraints = await query(`SELECT conname,confdeltype FROM pg_constraint WHERE conrelid='pact.inbound_emails'::regclass AND contype='f' ORDER BY conname`);
        expect(constraints).toEqual([
            { conname: "inbound_emails_board_id_fkey", confdeltype: "n" }, { conname: "inbound_emails_comment_id_fkey", confdeltype: "n" },
            { conname: "inbound_emails_follow_up_of_fkey", confdeltype: "n" }, { conname: "inbound_emails_task_id_fkey", confdeltype: "n" },
        ]);
        const subject = `Removed ${id()}`, originalId = `<${id()}@customer.example>`;
        await receiveMessage(message({ subject, messageId: originalId }), "test");
        const reply = await receiveMessage(message({ subject: `Re: ${subject}`, headers: { "In-Reply-To": originalId } }), "test");
        expect(reply.commentId).toBeTruthy();
        await query("DELETE FROM pact.comments WHERE id=$1", [reply.commentId]);
        expect(await stored(reply.id)).toMatchObject({ comment_id: null, state: "processed" });
    });

    it("records a verified message that is too large as refused, without its body, and processes it if it later arrives whole", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "log").mockImplementation(() => {});
        const post = (body: Buffer, sign = secret) => {
            const stamp = String(Math.floor(Date.now() / 1000));
            return receiveInboundEmail(new Request("http://localhost:4322/api/inbound-email", { method: "POST", body: new Uint8Array(body), headers: { host: "localhost:4322", "content-type": "message/rfc822", "x-pact-timestamp": stamp, "x-pact-signature": signMessage(sign, stamp, body) } }));
        };
        const subject = `Too large ${id()}`, messageId = `<${id()}@customer.example>`;
        const raw = message({ subject, messageId, to: "help@intake.example", body: `Private body ${"x".repeat(8000)}` });
        await query("DELETE FROM pact.rate_limits WHERE actor LIKE 'service:inbound-email%'");
        process.env.PACT_INBOUND_EMAIL_MAX_BYTES = "4096";
        try {
            const refused = await post(raw);
            expect(refused.status).toBe(413);
            expect((await refused.json()).error).toMatchObject({ permanent: true });
            const [row] = await query("SELECT * FROM pact.inbound_emails WHERE message_id=$1", [messageId]);
            expect(row).toMatchObject({ state: "refused", reason: "too_large", raw: null, raw_bytes: raw.length, subject, sender_address: "casey@customer.example", original_recipient: "help@intake.example", task_id: null });
            expect(row.raw_sha256).toMatch(/^[a-f0-9]{64}$/);
            expect((await listInboundEmails(admin, { attention: true, limit: 200 })).data.find(entry => entry.id === row.id)).toMatchObject({ state: "refused", retryable: false });
            expect((await inboundEmailSettings(admin, {})).counts.refused).toBeGreaterThan(0);
            expect((await post(raw)).status).toBe(413);
            expect((await stored(row.id)).duplicates).toBe(1);
            // Unsigned, it is refused without a record.
            const forged = message({ subject: `Forged ${id()}`, body: "y".repeat(8000) });
            expect((await post(forged, "wrong-secret-wrong-secret-wrong-secret")).status).toBe(401);
            expect(await query("SELECT 1 FROM pact.inbound_emails WHERE subject LIKE 'Forged%'")).toHaveLength(0);
            await expect(resolveInboundEmail(admin, { id: row.id, action: "retry" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        } finally { delete process.env.PACT_INBOUND_EMAIL_MAX_BYTES; }
        // The limit is raised and the message is sent again: it takes over its row and becomes a task.
        const whole = await post(raw);
        expect(whole.status).toBe(202);
        expect((await whole.json()).data).toMatchObject({ state: "processed", duplicate: false });
        expect(await tasksOn(devices.id, subject)).toHaveLength(1);
        await query("DELETE FROM pact.rate_limits WHERE actor LIKE 'service:inbound-email%'");
    });

    it("refuses requests unread once a minute has seen too many wrong signatures", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        await query("DELETE FROM pact.rate_limits WHERE actor LIKE 'service:inbound-email%'");
        process.env.PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE = "2"; resetSignatureBudget();
        const send = (sign: string) => {
            const body = message({ subject: `Budget ${id()}` }), stamp = String(Math.floor(Date.now() / 1000));
            return receiveInboundEmail(new Request("http://localhost:4322/api/inbound-email", { method: "POST", body: new Uint8Array(body), headers: { host: "localhost:4322", "content-type": "message/rfc822", "x-pact-timestamp": stamp, "x-pact-signature": signMessage(sign, stamp, body) } }));
        };
        try {
            const wrong = "wrong-secret-wrong-secret-wrong-secret";
            const statuses = [(await send(wrong)).status, (await send(wrong)).status, (await send(wrong)).status, (await send(secret)).status];
            // A minute boundary may fall inside the loop and reset the budget.
            expect(statuses.slice(0, 2)).toEqual([401, 401]);
            if (statuses[2] === 429) expect(statuses[3]).toBe(429);
            // Refused unread: nothing was stored for the correctly signed one either.
            if (statuses[3] === 429) expect(await query("SELECT 1 FROM pact.inbound_emails WHERE subject LIKE 'Budget%' ")).toHaveLength(0);
        } finally { delete process.env.PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE; resetSignatureBudget(); await query("DELETE FROM pact.rate_limits WHERE actor LIKE 'service:inbound-email%'"); }
    });
});
