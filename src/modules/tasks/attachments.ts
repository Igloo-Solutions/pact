import { z } from "zod";
import { DomainError, fail, id, receipt, transaction, type Transaction } from "../db";
import { actorId, authorize, type Actor } from "../identity";
import { getFile, putFile, storageReady } from "../pocs/storage";
import { digest } from "../pocs/archive";
import { event, getBoard } from "./service";
import { attachmentType, attachmentLimit, attachmentLimitMessage, MAX_FILE_ATTACHMENT, MAX_ZIP_ATTACHMENT } from "./attachment-policy";

/** Files on tasks and comments: a screenshot beside the question it belongs to. Bytes travel over HTTP,
 *  never through MCP arguments; they are stored content-addressed in the same private object store as
 *  POC files; metadata lives in `pact.attachments`. Access follows the task's board permissions.
 *  Attachments have no versions or replacement. The uploader or an administrator may remove one: the row
 *  becomes a tombstone that is no longer listed or served, and the task history records the removal. */
export const allowedType = (type: string) => /^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(type) || type === "application/pdf" || /^text\/(plain|markdown|csv)$/.test(type) || type === "application/json" || type === "application/zip";

export type Attachment = { id: string; taskId: string; commentId: string | null; name: string; contentType: string; bytes: number; sha256: string; actor: string; createdAt: string; url: string };
const row = (record: Record<string, unknown>): Attachment => ({
    id: String(record.id), taskId: String(record.task_id), commentId: (record.comment_id as string | null) ?? null, name: String(record.name), contentType: String(record.content_type),
    bytes: Number(record.bytes), sha256: String(record.sha256), actor: String(record.actor), createdAt: new Date(String(record.created_at)).toISOString(), url: `/api/attachments/${record.id}`,
});

export async function listAttachments(tx: Transaction, taskId: string): Promise<Attachment[]> {
    return (await tx.query("SELECT * FROM pact.attachments WHERE task_id=$1 AND removed_at IS NULL ORDER BY created_at,id", [taskId])).rows.map(row);
}

export const uploadContract = (origin: string, boardId: string, taskId: string) => ({
    method: "POST", url: `${origin}/api/tasks/${boardId}/${taskId}/attachments`,
    headers: { "Content-Type": "the file's own type (image/png, image/jpeg, image/gif, image/webp, image/svg+xml, application/pdf, text/plain, text/markdown, text/csv, application/json, application/zip)", "X-File-Name": "the file name", "Idempotency-Key": "a new random key per upload" },
    query: { commentId: "optional: attach to one of this task's comments" }, body: "the raw file bytes; multipart is refused. ZIPs are stored and downloaded without extraction.", limits: { bytes: MAX_ZIP_ATTACHMENT, zipBytes: MAX_ZIP_ATTACHMENT, otherFileBytes: MAX_FILE_ATTACHMENT },
    remove: { method: "DELETE", url: `${origin}/api/attachments/{attachmentId}`, headers: { "X-Removal-Reason": "required when removing a file someone else uploaded (administrator browser sessions only)" }, effect: "the uploader, or an administrator in the browser, removes the file; the task history records who removed it and its name; repeating the call returns the same removal" },
});

/** Path separators, shell-significant characters and control characters cannot travel in a file name. */
export const safeAttachmentName = (name: string) => [...name].map(character => character.charCodeAt(0) < 32 || "\\/:*?\"<>|".includes(character) ? "_" : character).join("");

/** Write the metadata row and activity event for bytes already in the object store. The caller has
 *  checked the type, the size and the actor's access to the board, inside this transaction. */
export async function recordAttachment(tx: Transaction, actor: Actor, file: { boardId: string; taskId: string; commentId: string | null; name: string; contentType: string; bytes: number; sha256: string }): Promise<Attachment> {
    // The wall clock, not the transaction's start: several files recorded in one transaction keep the order they were given in.
    const stored = (await tx.query("INSERT INTO pact.attachments(id,board_id,task_id,comment_id,name,content_type,bytes,sha256,actor,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp()) RETURNING *",
        [id(), file.boardId, file.taskId, file.commentId, file.name, file.contentType, file.bytes, file.sha256, actorId(actor)])).rows[0];
    const attachment = row(stored);
    await event(tx, actor, file.boardId, file.taskId, "tasks.attach", { attachment: { ...attachment, url: undefined }, commentId: file.commentId });
    return attachment;
}

export async function attach(actor: Actor, input: { boardId: string; taskId: string; commentId?: string | null; name: string; contentType: string; bytes: Buffer; idempotencyKey: string }): Promise<Attachment> {
    const { bytes, ...metadata } = input;
    const args = z.object({ boardId: z.string().uuid(), taskId: z.string().uuid(), commentId: z.string().uuid().nullable().optional(), name: z.string().trim().min(1).max(200), contentType: z.string().trim().min(1).max(120), idempotencyKey: z.string().min(1).max(200) }).strict().parse(metadata);
    const type = attachmentType(args.contentType, args.name);
    if (!allowedType(type)) fail("VALIDATION_ERROR", "Attach an image, PDF, text, Markdown, CSV, JSON or ZIP file");
    if (!bytes.length) fail("VALIDATION_ERROR", "The file is empty");
    if (bytes.length > attachmentLimit(type)) fail("VALIDATION_ERROR", attachmentLimitMessage(type));
    if (!storageReady()) fail("DEPENDENCY_UNAVAILABLE", "File storage is not configured for this installation");
    const sha256 = digest(bytes);
    const name = safeAttachmentName(args.name);
    return transaction(async tx => {
        await getBoard(tx, actor, args.boardId, true);
        const task = (await tx.query("SELECT id FROM pact.tasks WHERE id=$1 AND board_id=$2", [args.taskId, args.boardId])).rows[0];
        if (!task) fail("NOT_FOUND", "Task not found");
        if (args.commentId && !(await tx.query("SELECT 1 FROM pact.comments WHERE id=$1 AND task_id=$2 AND NOT deleted", [args.commentId, args.taskId])).rowCount) fail("NOT_FOUND", "Comment not found on this task");
        return receipt(tx, actorId(actor), "tasks.attach", args.idempotencyKey, { ...args, sha256, bytes: bytes.length }, async () => {
            await putFile(sha256, bytes, attachmentLimit(type));
            return recordAttachment(tx, actor, { boardId: args.boardId, taskId: args.taskId, commentId: args.commentId ?? null, name, contentType: type, bytes: bytes.length, sha256 });
        });
    });
}

/** Read an attachment's metadata and bytes after rechecking the caller's access to its board. */
export async function openAttachment(actor: Actor, attachmentId: string): Promise<{ attachment: Attachment; bytes: Buffer }> {
    if (!z.string().uuid().safeParse(attachmentId).success) fail("NOT_FOUND", "Attachment not found");
    const attachment = await transaction(async tx => {
        const stored = (await tx.query("SELECT * FROM pact.attachments WHERE id=$1", [attachmentId])).rows[0];
        if (!stored) fail("NOT_FOUND", "Attachment not found");
        if (stored.removed_at) { await getBoard(tx, actor, String(stored.board_id)); fail("NOT_FOUND", "This file was removed from the task"); }
        await getBoard(tx, actor, String(stored.board_id));
        return row(stored);
    });
    return { attachment, bytes: await getFile(attachment.sha256, attachmentLimit(attachment.contentType)) };
}

export type RemovedAttachment = Omit<Attachment, "url"> & { removed: true; removedAt: string; removedBy: string; reason: string | null };
const removedRow = (record: Record<string, unknown>): RemovedAttachment => {
    const { url: _url, ...attachment } = row(record);
    return { ...attachment, removed: true, removedAt: new Date(String(record.removed_at)).toISOString(), removedBy: String(record.removed_by), reason: (record.removal_reason as string | null) ?? null };
};
export const removeAttachmentInput = z.object({ attachmentId: z.string().uuid(), reason: z.string().trim().max(5000).optional() }).strict();

/** Remove a task or comment attachment. Board write access is required. The uploader may remove their own
 *  file; anyone else needs an administrator session and a reason, the same rule as comment moderation, so an
 *  agent key removes only what it uploaded. The row is kept as a tombstone and the content-addressed object is
 *  left in place, because other attachments or POC versions may share it (see docs/R2-STORAGE.md). Removing
 *  a removed file returns the same removal and records nothing new. */
export async function removeAttachment(actor: Actor, input: unknown): Promise<RemovedAttachment> {
    const parsed = removeAttachmentInput.safeParse(input);
    if (!parsed.success) {
        if (parsed.error.issues.some(issue => issue.path[0] === "attachmentId")) fail("NOT_FOUND", "Attachment not found");
        fail("VALIDATION_ERROR", "A removal reason is at most 5000 characters");
    }
    const args = parsed.data;
    return transaction(async tx => {
        const located = (await tx.query("SELECT board_id FROM pact.attachments WHERE id=$1", [args.attachmentId])).rows[0];
        if (!located) fail("NOT_FOUND", "Attachment not found");
        await getBoard(tx, actor, String(located.board_id), true);
        const stored = (await tx.query("SELECT * FROM pact.attachments WHERE id=$1 FOR UPDATE", [args.attachmentId])).rows[0];
        // The same permission applies to a repeat, so only someone who could remove the file learns how it was removed.
        const own = stored.actor === actorId(actor);
        if (!own) await authorize(tx, actor, true, String(stored.board_id), true).catch(error => {
            if (error instanceof DomainError && error.code === "FORBIDDEN") fail("FORBIDDEN", "Only the uploader or an administrator in the browser can remove this file");
            throw error;
        });
        if (stored.removed_at) return removedRow(stored);
        if (!own && !args.reason) fail("VALIDATION_ERROR", "Removing someone else's file requires a reason");
        const removed = (await tx.query("UPDATE pact.attachments SET removed_at=now(),removed_by=$2,removal_reason=$3 WHERE id=$1 RETURNING *", [args.attachmentId, actorId(actor), args.reason || null])).rows[0];
        const result = removedRow(removed);
        await event(tx, actor, String(stored.board_id), String(stored.task_id), "tasks.detach", { attachment: { id: result.id, name: result.name, contentType: result.contentType, bytes: result.bytes, sha256: result.sha256, actor: result.actor, createdAt: result.createdAt }, commentId: result.commentId, reason: result.reason });
        return result;
    });
}
