import { z } from "zod";
import { DomainError, fail, type Transaction } from "../db";
import type { Actor } from "../identity";
import type { TaskData } from "../tasks/contracts";
import { fileTaskRequest, readMilestone, taskLeft, lockMilestones, runsMilestone, delegation, guarded, lockedText } from "./service";
import { event } from "../tasks/service";

/** Asking to add a task to an active milestone from a task write: the check it serves (its ID, or its number), the
 *  wording revision the caller read, and why. */
export const scopeRequestInput = z.object({ check: z.string().trim().min(1).max(100), checkRevision: z.number().int().positive().optional(), reason: z.string().trim().min(1).max(2000) }).strict();
export type ScopeRequestInput = z.infer<typeof scopeRequestInput>;

/** What a task write did to milestone placement, settled before the task is written and recorded after it. */
export type Placement = { from: string | null; to: string | null; held?: { milestoneId: string; key: string; request?: ScopeRequestInput }; hints: string[]; subtaskOf?: string | null; wasSubtask?: boolean };

async function parentMilestone(tx: Transaction, parentId: string): Promise<string | null> {
    return (await tx.query("SELECT milestone_id FROM pact.tasks WHERE id=$1::uuid", [parentId])).rows[0]?.milestone_id ?? null;
}

/**
 * Settle data.milestoneId before a task is written, the same way for the browser, agents, imports, email and schedules.
 * Every change in a task's effective milestone passes here, under locks on both milestones taken in ID order after the
 * caller's board lock:
 * - a subtask stores none and follows its parent; a detached subtask keeps the milestone it had;
 * - nothing joins a reached or dropped milestone;
 * - nothing joins a locked one either: the task saves with its old placement and the reply says so. New subtasks under
 *   its work are breakdown and still join; making an existing task a subtask there, or detaching a subtask so that it
 *   becomes top-level work of its own there, is refused, and only its owner (or an administrator) folds a task
 *   already in it into another;
 * - only an active or locked milestone's owner (or an administrator) takes work out of it;
 * - joining an active milestone is held, never refused: the task saves with its old placement, and a scope request is
 *   filed when the caller names the check the task serves. New subtasks under its work are breakdown and join directly;
 *   making an existing task a subtask there is refused, because it would join without a request.
 */
export async function settlePlacement(tx: Transaction, actor: Actor, data: TaskData, previous: TaskData | undefined, explicit: boolean, request?: ScopeRequestInput): Promise<Placement> {
    const hints: string[] = [];
    const before = previous ? (previous.parentId ? await parentMilestone(tx, previous.parentId) : previous.milestoneId ?? null) : null;
    let to: string | null, subtaskOf: string | null = null;
    if (data.parentId) {
        if (explicit && data.milestoneId) hints.push("A subtask follows its parent's milestone, so milestoneId was not saved. Place the parent task instead.");
        delete data.milestoneId;
        subtaskOf = data.parentId;
        to = await parentMilestone(tx, data.parentId);
    } else {
        if (data.milestoneId) data.milestoneId = data.milestoneId.toLowerCase();
        // A subtask detached from its parent keeps the milestone it was in, unless the same write names another.
        if (previous?.parentId && !explicit) data.milestoneId = before ?? undefined;
        if (data.milestoneId === null) delete data.milestoneId;
        to = data.milestoneId ?? null;
    }
    if (to === before && before && previous?.parentId && !data.parentId) {
        const stays = (await lockMilestones(tx, [before])).get(before);
        if (stays?.locked_at) fail("VALIDATION_ERROR", `Detaching this subtask would add it to ${stays.key} as work of its own, and ${stays.key} is locked. Keep it under its parent, or ask ${stays.key}'s owner or an administrator to move it out or unlock ${stays.key}.`);
    }
    // Put under another task, it would no longer be work of its own, which anyone may then archive.
    if (to === before && before && previous && !previous.parentId && data.parentId) {
        const stays = (await lockMilestones(tx, [before])).get(before);
        if (stays?.locked_at && !(await runsMilestone(tx, actor, stays))) fail("VALIDATION_ERROR", `${stays.key} is locked, so only its owner or an administrator can fold its tasks into one another. Keep this one on its own, or ask them.`);
    }
    if (to === before) return { from: before, to, hints, subtaskOf, wasSubtask: !!previous?.parentId };
    const locked = await lockMilestones(tx, [before, to]);
    const source = before ? locked.get(before) : undefined, target = to ? locked.get(to) : undefined;
    if (to && !target) fail("VALIDATION_ERROR", "That milestone does not exist. Read milestones.list for current milestones.");
    // A subtask being detached out of an active or locked milestone goes back under its parent when the destination
    // refuses it: left detached, it would become work of its own there.
    const keep = () => {
        if (data.parentId) return;
        if (source && guarded(source) && previous?.parentId) { data.parentId = previous.parentId; delete data.milestoneId; hints.push("It stays under its parent task."); }
        else if (before) data.milestoneId = before; else delete data.milestoneId;
    };
    if (source && guarded(source) && !(await runsMilestone(tx, actor, source))) {
        const why = source.status === "active" ? "active" : "locked";
        if (data.parentId || previous?.parentId) fail("VALIDATION_ERROR", `This would take the task out of ${source.key}, which is ${why}. Only ${source.key}'s owner or an administrator can take work out of it.`);
        keep();
        hints.push(`${source.key} is ${why}, and only its owner or an administrator can take work out of it, so the task stays in ${source.key}. Ask the owner if it no longer belongs there.`);
        return { from: before, to: before, hints };
    }
    if (target && (target.status === "reached" || target.status === "dropped")) fail("VALIDATION_ERROR", `${target.key} is ${target.status}, so no work can be added to it.`);
    if (target?.locked_at) {
        if (subtaskOf) {
            if (previous) fail("VALIDATION_ERROR", `That parent is in ${target.key}, which is locked, so making this task its subtask would add work to ${target.key}. Choose a parent outside ${target.key}, or ask its owner or an administrator to unlock it.`);
            return { from: before, to, hints, subtaskOf, wasSubtask: false };
        }
        keep();
        hints.push(`${lockedText(target)} The rest of the edit was saved${request ? ", and no scope request was filed" : ""}.`);
        return { from: before, to: before, hints };
    }
    if (target?.status === "active") {
        if (subtaskOf) {
            if (previous) fail("VALIDATION_ERROR", `That parent is in ${target.key}, which is active, so its approvers decide its scope. Making this task its subtask would add it to ${target.key}. File a scope request for this task (milestones.request) and make it a subtask once approved, or choose a parent outside ${target.key}.`);
            return { from: before, to, hints, subtaskOf, wasSubtask: false };
        }
        keep();
        hints.push(request
            ? `${target.key} is active, so its approvers decide its scope. The task keeps its current milestone and a scope request citing check ${request.check} waits for every approver.`
            : `${target.key} is active, so its approvers decide its scope and the task was not added. To ask, send scopeRequest {check, reason} naming the "Reached when" check the task serves (its number or ID), or call milestones.request. The approvers decide.`);
        return { from: before, to: before, held: { milestoneId: target.id, key: target.key, request }, hints };
    }
    return { from: before, to, hints, subtaskOf, wasSubtask: !!previous?.parentId };
}

/**
 * Archiving a task takes it out of its milestone's open work, and restoring it puts it back. On an active milestone
 * both change scope, so only its owner or an administrator does either; anyone else keeps the task as it was and is
 * told why. Returns the archived state to write and, when it changes active scope, what to record.
 */
export async function settleArchive(tx: Transaction, actor: Actor, task: { id?: string; archived: boolean; data: TaskData }, wanted: boolean): Promise<{ archived: boolean; hints: string[]; record?: { milestoneId: string; archived: boolean; planned?: boolean } }> {
    if (wanted === task.archived) return { archived: wanted, hints: [] };
    const effective = task.data.parentId ? await parentMilestone(tx, task.data.parentId) : task.data.milestoneId ?? null;
    if (!effective) return { archived: wanted, hints: [] };
    const milestone = (await lockMilestones(tx, [effective])).get(effective);
    if (!milestone) return { archived: wanted, hints: [] };
    // On a planned milestone anyone may archive or restore, but it is still recorded: an activation waiting on approvers
    // was asked about the scope as it was, and a task leaving and coming back between votes makes it stale.
    // Only top-level work is part of what an activation approves, so a subtask's archive is not recorded against it.
    // A locked one takes nothing back, and only its owner or an administrator puts its top-level work away.
    if (milestone.locked_at) {
        if (!wanted) return { archived: true, hints: [`The task is in ${milestone.key}, which is locked, so it stays archived: restoring it would add work. ${await runsMilestone(tx, actor, milestone) ? `${task.data.parentId ? "Restore it under a parent elsewhere" : "Restore it with another milestone or none"}, or unlock ${milestone.key}.` : `Ask ${milestone.key}'s owner or an administrator to unlock it.`}`] };
        if (!task.data.parentId && !(await runsMilestone(tx, actor, milestone))) return { archived: task.archived, hints: [`The task is in ${milestone.key}, which is locked. Only its owner or an administrator can archive work in it, so the task was left as it was.`] };
    }
    if (milestone.status === "planned") return { archived: wanted, hints: [], ...(task.data.parentId ? {} : { record: { milestoneId: milestone.id, archived: wanted, planned: true } }) };
    // Restoring work into a reached or dropped milestone would reopen it without a recorded exception.
    if (milestone.status !== "active") {
        if (wanted) return { archived: wanted, hints: [] };
        return { archived: task.archived, hints: [`The task is in ${milestone.key}, which is ${milestone.status}, so it stays archived. Move it to another milestone, or out of milestones, in the same edit to restore it.`] };
    }
    // Work archived before activation was not part of the scope the approvers approved; restoring it into the active
    // milestone would add it without them. Only work archived from the active milestone comes back directly.
    if (!wanted && task.id && !(await tx.query("SELECT 1 FROM pact.events WHERE board_id IS NULL AND operation='milestone.task_archived' AND data->>'milestoneId'=$1 AND data->>'taskId'=$2 LIMIT 1", [milestone.id, task.id])).rowCount)
        return { archived: true, hints: [task.data.parentId ? `The task was archived before ${milestone.key} became active, so it is not part of the scope its approvers approved. Restore it under a parent outside ${milestone.key}, or ask for its parent's scope to cover it.` : `The task was archived before ${milestone.key} became active, so it is not part of the scope its approvers approved. Restore it with no milestone, then ask to add it with a scope request.`] };
    if (!(await runsMilestone(tx, actor, milestone))) return { archived: task.archived, hints: [`The task is in ${milestone.key}, which is active. Only its owner or an administrator can ${wanted ? "archive" : "restore"} work in it, so the task was left ${task.archived ? "archived" : "as it was"}.`] };
    return { archived: wanted, hints: [], record: { milestoneId: milestone.id, archived: wanted } };
}
export async function recordArchive(tx: Transaction, actor: Actor, task: { id: string; task_key: string; board_id: string }, record: { milestoneId: string; archived: boolean; planned?: boolean }) {
    const milestone = await readMilestone(tx, record.milestoneId);
    // Planned changes have their own names: only an archive recorded while active lets work be restored into it.
    if (record.planned) { await event(tx, actor, null, null, record.archived ? "milestone.planned_task_archived" : "milestone.planned_task_restored", { milestoneId: milestone.id, milestoneKey: milestone.key, title: milestone.title, taskId: task.id, taskKey: task.task_key, boardId: task.board_id, ...delegation(actor), notify: [] }); return; }
    await event(tx, actor, null, null, record.archived ? "milestone.task_archived" : "milestone.task_restored", { milestoneId: milestone.id, milestoneKey: milestone.key, title: milestone.title, taskId: task.id, taskKey: task.task_key, boardId: task.board_id, ...delegation(actor),
        notify: [milestone.owner_id, ...milestone.approvers].filter(r => r !== (actor.keyId ? null : actor.userId)) });
}

/** After the task is written: record a placement change in the milestone's scope history, tell an active milestone's
 *  owner and approvers that work left it, and file the scope request a held placement asked for. A request that cannot
 *  be filed (no such check, one already open) is reported as a hint; the task edit itself still saves. */
export async function recordPlacement(tx: Transaction, actor: Actor, task: { id: string; task_key: string; board_id: string; milestone_id?: string | null; data: TaskData }, placement: Placement) {
    if (placement.held?.request) {
        await tx.query("SAVEPOINT scope_request");
        try {
            const milestone = await readMilestone(tx, placement.held.milestoneId, "share");
            await fileTaskRequest(tx, actor, task, milestone, placement.held.request.check, placement.held.request.reason, true, placement.held.request.checkRevision);
            await tx.query("RELEASE SAVEPOINT scope_request");
        } catch (error) {
            await tx.query("ROLLBACK TO SAVEPOINT scope_request");
            if (!(error instanceof DomainError)) throw error;
            placement.hints.splice(0, placement.hints.length, `The scope request for ${placement.held.key} was not filed: ${error.message} The rest of the edit was saved.`);
        }
    }
    if (placement.from === placement.to) return;
    if (placement.from) await taskLeft(tx, actor, placement.from, task, !!placement.wasSubtask);
    if (placement.to) {
        const to = await readMilestone(tx, placement.to);
        await event(tx, actor, null, null, placement.subtaskOf ? "milestone.subtask_added" : "milestone.task_added", { milestoneId: to.id, milestoneKey: to.key, title: to.title, taskId: task.id, taskKey: task.task_key, boardId: task.board_id, ...delegation(actor), notify: [] });
    }
}
