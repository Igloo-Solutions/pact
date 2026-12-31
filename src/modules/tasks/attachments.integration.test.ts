import { fixtureCapture as capture, fixturePropose as propose, fixtureRevise as revise, fixtureUpdate as update } from "@/modules/context/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { createBoard,createTask,getTask } from "./service";
import { comment } from "./collaboration";
import { attach, openAttachment, removeAttachment } from "./attachments";
import { agentChanges, listAgentChanges } from "../agent-changes";
import { readContext } from "../context/service";
import { MAX_ZIP_ATTACHMENT, MAX_FILE_ATTACHMENT } from "./attachment-policy";
import { getFile, putFile } from "../pocs/storage";

const enabled = !!process.env.PACT_TEST_DATABASE_URL;

describe.skipIf(!enabled)("task attachments, draft correction and the change feed", () => {
    let admin: Actor, editor: Actor, reader: Actor, other: Actor, board: Awaited<ReturnType<typeof createBoard>>;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id(); process.env.WIKI_PUBLIC_ORIGIN = "http://localhost:4322";
        process.env.POC_STORAGE_DRIVER = "local"; process.env.POC_LOCAL_STORAGE_DIR = await mkdtemp(path.join(os.tmpdir(), "pact-attachments-")); process.env.POC_ALLOW_LOCAL_PREVIEW = "true";
        const actors: Actor[] = [];
        for (const role of ["admin", "editor", "reader", "editor"]) { const row = (await database().query("INSERT INTO public.users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${role}-${id()}@synthetic.invalid`, role])).rows[0]; actors.push({ userId: String(row.id), role: role as Actor["role"], scopes: ["wiki:read", "wiki:write"], sectionScopes: ["documentation"] }); }
        [admin, editor, reader, other] = actors;
        board = await createBoard(admin, { key: `A${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Attachment board", timezone: "UTC", idempotencyKey: id() });
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("attaches files to tasks and comments, lists them on the task, and serves them only to board members", async () => {
        const task = await createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Needs a screenshot" } });
        const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
        const key = id();
        const first = await attach(editor, { boardId: board.id, taskId: task.id, name: "question.png", contentType: "image/png", bytes: png, idempotencyKey: key });
        expect(first).toMatchObject({ taskId: task.id, commentId: null, name: "question.png", contentType: "image/png", bytes: png.length });
        expect(first.url).toBe(`/api/attachments/${first.id}`);
        const replay = await attach(editor, { boardId: board.id, taskId: task.id, name: "question.png", contentType: "image/png", bytes: png, idempotencyKey: key });
        expect(replay.id).toBe(first.id);
        const posted = await comment(editor, { boardId: board.id, taskId: task.id, body: "Which block is this?", idempotencyKey: id() }) as { id: string };
        const second = await attach(editor, { boardId: board.id, taskId: task.id, commentId: posted.id, name: "detail/../shot?.png", contentType: "image/png; charset=binary", bytes: png, idempotencyKey: id() });
        expect(second.commentId).toBe(posted.id); expect(second.name).toBe("detail_.._shot_.png"); expect(second.contentType).toBe("image/png");
        await expect(attach(editor, { boardId: board.id, taskId: task.id, name: "run.exe", contentType: "application/x-msdownload", bytes: png, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(attach(editor, { boardId: board.id, taskId: task.id, name: "empty.txt", contentType: "text/plain", bytes: Buffer.alloc(0), idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(attach(editor, { boardId: board.id, taskId: task.id, commentId: id(), name: "x.png", contentType: "image/png", bytes: png, idempotencyKey: id() })).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(attach(reader, { boardId: board.id, taskId: task.id, name: "x.png", contentType: "image/png", bytes: png, idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const detail = await getTask(editor, { boardId: board.id, taskId: task.id }) as { attachments: { id: string; commentId: string | null }[]; attach: { url: string; method: string } };
        expect(detail.attachments.map(entry => [entry.id, entry.commentId])).toEqual([[first.id, null], [second.id, posted.id]]);
        expect(detail.attach.url).toBe(`http://localhost:4322/api/tasks/${board.id}/${task.id}/attachments`);
        const opened = await openAttachment(reader, first.id);
        expect(opened.bytes.equals(png)).toBe(true); expect(opened.attachment.sha256).toBe(first.sha256);
        const outsider: Actor = { ...reader, keyId: "nokeyid" };
        await expect(openAttachment(outsider, first.id)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await expect(openAttachment(reader, id())).rejects.toMatchObject({ code: "NOT_FOUND" });
        const events = (await database().query("SELECT operation FROM pact.events WHERE task_id=$1 AND operation='tasks.attach'", [task.id])).rowCount;
        expect(events).toBe(2);
    });

    it("lets the uploader or an administrator remove a file, records it in history and stops serving it", async () => {
        const task = await createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Superseded plan" } });
        const v1 = Buffer.from(`plan v1 ${id()}`), v2 = Buffer.from(`plan v2 ${id()}`);
        const old = await attach(editor, { boardId: board.id, taskId: task.id, name: "plan.md", contentType: "text/markdown", bytes: v1, idempotencyKey: id() });
        const kept = await attach(editor, { boardId: board.id, taskId: task.id, name: "plan-v2.md", contentType: "text/markdown", bytes: v2, idempotencyKey: id() });
        const duplicate = await attach(other, { boardId: board.id, taskId: task.id, name: "copy.md", contentType: "text/markdown", bytes: v1, idempotencyKey: id() });
        // A reader cannot write, another editor is not the uploader, and an outsider learns nothing.
        await expect(removeAttachment(reader, { attachmentId: old.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(removeAttachment(other, { attachmentId: old.id, reason: "tidy" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(removeAttachment({ ...admin, keyId: "nokeyid" }, { attachmentId: old.id, reason: "tidy" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        await expect(removeAttachment(editor, { attachmentId: id() })).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(removeAttachment(editor, { attachmentId: "not-a-uuid" })).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(removeAttachment(editor, { attachmentId: old.id, reason: "x".repeat(5001) })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const removed = await removeAttachment(editor, { attachmentId: old.id });
        expect(removed).toMatchObject({ id: old.id, name: "plan.md", removed: true, removedBy: `user:${editor.userId}`, reason: null, commentId: null });
        expect(removed).not.toHaveProperty("url");
        // Repeating the removal returns the same tombstone and records nothing new.
        const again = await removeAttachment(editor, { attachmentId: old.id });
        expect(again).toEqual(removed);
        // A repeat needs the same permission as the removal: another editor learns nothing about it.
        await expect(removeAttachment(other, { attachmentId: old.id, reason: "tidy" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await removeAttachment(admin, { attachmentId: old.id })).toEqual(removed);
        const detail = await getTask(editor, { boardId: board.id, taskId: task.id }) as { attachments: { id: string }[]; attach: { remove: { method: string; url: string } } };
        expect(detail.attachments.map(entry => entry.id)).toEqual([kept.id, duplicate.id]);
        expect(detail.attach.remove).toMatchObject({ method: "DELETE", url: "http://localhost:4322/api/attachments/{attachmentId}" });
        await expect(openAttachment(reader, old.id)).rejects.toMatchObject({ code: "NOT_FOUND", message: "This file was removed from the task" });
        // The content-addressed object is shared with another attachment and stays readable through it.
        expect((await openAttachment(reader, duplicate.id)).bytes.equals(v1)).toBe(true);
        const history = await database().query("SELECT actor,operation,data,created_at FROM pact.events WHERE task_id=$1 AND operation='tasks.detach'", [task.id]);
        expect(history.rowCount).toBe(1);
        expect(history.rows[0]).toMatchObject({ actor: `user:${editor.userId}`, data: { attachment: { id: old.id, name: "plan.md", sha256: old.sha256 }, commentId: null, reason: null } });
        const activity = (await getTask(editor, { boardId: board.id, taskId: task.id }) as { activity: { operation: string; actor: string }[] }).activity;
        expect(activity.filter(entry => entry.operation === "tasks.detach").map(entry => entry.actor)).toEqual([`user:${editor.userId}`]);
        // An administrator moderates someone else's comment file only with a reason.
        const posted = await comment(other, { boardId: board.id, taskId: task.id, body: "Screenshot", idempotencyKey: id() }) as { id: string };
        const shot = await attach(other, { boardId: board.id, taskId: task.id, commentId: posted.id, name: "shot.png", contentType: "image/png", bytes: Buffer.from(`png ${id()}`), idempotencyKey: id() });
        await expect(removeAttachment(admin, { attachmentId: shot.id })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(removeAttachment(admin, { attachmentId: shot.id, reason: "   " })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const moderated = await removeAttachment(admin, { attachmentId: shot.id, reason: "Contains a private address" });
        expect(moderated).toMatchObject({ commentId: posted.id, removedBy: `user:${admin.userId}`, actor: `user:${other.userId}`, reason: "Contains a private address" });
        const events = (await database().query("SELECT count(*)::int n FROM pact.events WHERE task_id=$1 AND operation='tasks.detach'", [task.id])).rows[0].n;
        expect(events).toBe(2);
    });

    it("lets a key remove only the files it uploaded, even when an administrator sponsors it", async () => {
        const task = await createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Agent screenshots" } });
        const keyId = id().slice(0, 12);
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids,all_boards) VALUES('Synthetic attachment key',$1,'not-a-live-key',$2,'[]',true) RETURNING id", [keyId, Number(admin.userId)])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'tasks:write')", [key.id]);
        const agentKey: Actor = { ...admin, keyId };
        const mine = await attach(agentKey, { boardId: board.id, taskId: task.id, name: "agent.png", contentType: "image/png", bytes: Buffer.from(`agent ${id()}`), idempotencyKey: id() });
        const theirs = await attach(editor, { boardId: board.id, taskId: task.id, name: "person.png", contentType: "image/png", bytes: Buffer.from(`person ${id()}`), idempotencyKey: id() });
        await expect(removeAttachment(agentKey, { attachmentId: theirs.id, reason: "Superseded" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(removeAttachment(admin, { attachmentId: mine.id })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await database().query("DELETE FROM api_keys_scopes WHERE parent_id=$1 AND value='tasks:write'", [key.id]);
        await expect(removeAttachment(agentKey, { attachmentId: mine.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(3,$1,'tasks:write')", [key.id]);
        expect(await removeAttachment(agentKey, { attachmentId: mine.id })).toMatchObject({ id: mine.id, removed: true, removedBy: `key:${keyId}:${admin.userId}` });
        await expect(removeAttachment(agentKey, { attachmentId: theirs.id, reason: "Superseded" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await removeAttachment(editor, { attachmentId: theirs.id });
        await expect(removeAttachment(agentKey, { attachmentId: theirs.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await database().query("DELETE FROM api_keys_scopes WHERE parent_id=$1", [key.id]);
        await database().query("DELETE FROM api_keys WHERE id=$1", [key.id]);
    });

    it("round-trips 50 MiB ZIP attachments while retaining other file and POC limits", async () => {
        const task = await createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "ZIP transfer fixture" } });
        const bytes = Buffer.alloc(MAX_ZIP_ATTACHMENT, 42);
        const input = { boardId: board.id, taskId: task.id, name: "bundle.zip", contentType: "application/x-zip-compressed", bytes, idempotencyKey: id() };
        const saved = await attach(editor, input);
        expect(saved).toMatchObject({ contentType: "application/zip", bytes: MAX_ZIP_ATTACHMENT });
        expect((await openAttachment(reader, saved.id)).bytes.equals(bytes)).toBe(true);
        expect((await attach(editor, input)).id).toBe(saved.id);
        await expect(attach(editor, { ...input, bytes: Buffer.alloc(MAX_ZIP_ATTACHMENT + 1), idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "ZIP attachments are limited to 50 MiB" });
        await expect(attach(editor, { ...input, name: "large.pdf", contentType: "application/pdf", bytes: bytes.subarray(0, MAX_FILE_ATTACHMENT + 1), idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Other attachments are limited to 10 MiB" });
        await expect(attach(reader, { ...input, idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(getFile(saved.sha256)).rejects.toThrow("checksum mismatch");
        await expect(putFile(saved.sha256, bytes)).rejects.toThrow("checksum mismatch");
        const posted = await comment(editor, { boardId: board.id, taskId: task.id, body: "ZIP on a comment", idempotencyKey: id() }) as { id: string };
        const onComment = await attach(editor, { ...input, name: "bundle.ZIP", contentType: "application/octet-stream", commentId: posted.id, idempotencyKey: id() });
        expect(onComment).toMatchObject({ commentId: posted.id, contentType: "application/zip" });
        const detail = await getTask(editor, { boardId: board.id, taskId: task.id });
        expect(detail.attach.limits).toEqual({ bytes: MAX_ZIP_ATTACHMENT, zipBytes: MAX_ZIP_ATTACHMENT, otherFileBytes: MAX_FILE_ATTACHMENT });
    });

    it("lets a sender correct a first-wording draft and keeps bodies byte for byte on every route", async () => {
        const source = await capture(editor, { title: `Source ${id()}`, body: `Original evidence ${id()}\n`, provenance: { originPath: `synthetic-${id()}.md`, type: "notes", conversionMethod: "verbatim" }, idempotencyKey: id() }) as { id: string; revision: number };
        const slug = `draft-${id().slice(0, 8)}`;
        const draft = await propose(editor, { title: "First wording", slug, baseRevision: 0, kind: "ordinary", body: "First wording with a typo.\n", rationale: "Synthetic", sources: [{ sourceId: source.id, revision: source.revision }], owner: editor.userId!, nextAction: "Review", reviewOn: null, idempotencyKey: id() }) as { id: string; revision: number; state: string; record_id: string; body: string };
        expect(draft.state).toBe("draft"); expect(draft.body).toBe("First wording with a typo.\n");
        await expect(revise(reader, { proposalId: draft.id, expectedRevision: draft.revision, baseRevision: 0, body: "Hijacked\n", sources: [{ sourceId: source.id, revision: source.revision }], owner: editor.userId!, nextAction: "Review", reviewOn: null, reason: "no", idempotencyKey: id() })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(revise(admin, { proposalId: draft.id, expectedRevision: draft.revision, baseRevision: 0, body: "x\n", sources: [{ sourceId: source.id, revision: source.revision }], owner: editor.userId!, nextAction: "Review", reviewOn: null, reason: "policy", approvers: [admin.userId!], idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const corrected = await revise(editor, { proposalId: draft.id, expectedRevision: draft.revision, baseRevision: 0, body: "First wording, corrected.\n", sources: [{ sourceId: source.id, revision: source.revision }], owner: editor.userId!, nextAction: "Review", reviewOn: null, reason: "Fixed the typo before triage", idempotencyKey: id() }) as { revision: number; state: string; body: string };
        expect(corrected.state).toBe("draft"); expect(corrected.revision).toBe(draft.revision + 1); expect(corrected.body).toBe("First wording, corrected.\n");
        // context.update with replaceProposalId also corrects a first wording whose document has no version yet.
        const replaced = await update(editor, { recordId: draft.record_id, body: "First wording, corrected twice.\n", rationale: "Synthetic", provenance: { originPath: "synthetic.md", type: "notes", conversionMethod: "verbatim" }, replaceProposalId: draft.id, idempotencyKey: id() }) as { revision: number; body: string };
        expect(replaced.revision).toBe(corrected.revision + 1); expect(replaced.body).toBe("First wording, corrected twice.\n");
        const read = await readContext(editor, { area: "review", id: draft.id }) as { data: { body: string }[] } | { body: string }[];
        const body = Array.isArray(read) ? read[0]?.body : read.data?.[0]?.body;
        expect(body).toBe("First wording, corrected twice.\n");
        await expect(update(editor, { recordId: draft.record_id, body: "No draft named\n", rationale: "Synthetic", provenance: { originPath: "synthetic.md", type: "notes", conversionMethod: "verbatim" }, idempotencyKey: id() })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("includes same-day entries when since is given", async () => {
        const latest = agentChanges[0].date;
        const result = await listAgentChanges(editor, { since: latest }) as { changes: { date: string }[] };
        expect(result.changes.length).toBeGreaterThan(0);
        expect(result.changes.every(entry => entry.date >= latest)).toBe(true);
        expect((await listAgentChanges(editor, { since: "2099-01-01" }) as { changes: unknown[] }).changes).toEqual([]);
    });
});
