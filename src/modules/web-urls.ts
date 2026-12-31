import { publicOrigin } from "../lib/env";
import type { Task } from "./tasks/service";
import { milestoneTriageHref } from "./notifications/contracts";

type Row = Record<string, unknown>;

function compact(task: Task) {
    const { title, statusId, priorityId, assigneeId, availableTo, dueDate } = task.data;
    return {
        id: task.id, key: task.task_key, version: task.version, title, statusId, priorityId: priorityId ?? null,
        assigneeId: assigneeId ?? null, availableTo: availableTo ?? [], dueDate: dueDate ?? null,
        parentKey: task.parent_key ?? null, ...(task.milestone ? { milestoneKey: task.milestone.key } : {}),
        // A parent shown only because a subtask matched says so, and a row with children says how many.
        ...(task.subtasks ? { subtasks: task.subtasks } : {}), ...(task.context ? { context: true } : {}),
    };
}

// Only descend through result containers. Never reinterpret arbitrary custom fields, patches,
// comment bodies, event snapshots or saved view definitions as entities.
const containers = new Set([
    "assigned", "offered", "result", "results", "tasks", "task", "parent", "subtasks", "nestedSubtasks", "blockedBy", "blocks",
    "decisions", "pins", "milestone", "milestones", "requests", "suggestions", "unplaced", "readiness",
    "openTasks", "reached_with_exceptions", "proposal", "proposals", "documents", "record", "records",
    "related", "pinned", "relevant", "updates", "review", "nodes", "architecture", "preflight",
    "followUpOf", "messages", "notifications", "about", "document", "comparison", "comparisons", "relatedMasters", "target", "pending", "applied",
]);

/** Decorate only the authorized response, never the handler's receipt or pending-action result. */
export function withWebUrls(operation: string, value: unknown): unknown {
    const origin = publicOrigin();
    const summary = operation === "tasks.list" && (value as Row)?.summary === true;
    const context = operation.startsWith("context.") && !["context.queue_task", "context.retry_task", "context.rebase_task", "context.pending_tasks"].includes(operation);
    const milestones = operation.startsWith("milestones.");
    const notifications = operation === "notifications.list" || operation === "notifications.feed";
    // A relative page address the result already gives (discovery items carry one, pinned to the revision they show).
    const relative = (href: unknown) => typeof href === "string" && href.startsWith("/") && !href.startsWith("//") ? origin + href : undefined;

    const page = (path: string, id: unknown) => typeof id === "string" && id ? origin + path + encodeURIComponent(id) : undefined;
    const task = (key: unknown) => page("/t/", key);

    function visit(item: unknown, field: string): unknown {
        if (Array.isArray(item)) return item.map(entry => visit(entry, field));
        if (!item || typeof item !== "object" || Object.getPrototypeOf(item) !== Object.prototype) return item;
        const row = item as Row;
        if (summary && (field === "data" || field === "nestedSubtasks")) {
            return { ...compact(item as Task), webUrl: task(row.task_key) };
        }

        const result = { ...row };
        for (const key of Object.keys(row)) {
            if (containers.has(key) || (key === "data" && field === "" && Array.isArray(row.data))) {
                result[key] = visit(row[key], key);
            }
        }
        let webUrl: string | undefined;
        if (notifications && row.id && row.category) {
            // The notice links to what it is about: a decision notice to the decision, otherwise the task, then the inbox.
            const data = (row.data ?? {}) as Row;
            const decision = page("/decisions?id=", data.proposalId), milestone = (triage => triage ? origin + triage : page("/milestones?id=", data.milestoneId))(milestoneTriageHref(data));
            webUrl = (row.category === "decisions" ? decision ?? task(data.taskKey) : task(data.taskKey) ?? decision) ?? milestone ?? origin + "/notifications";
        } else if (milestones && (field === "requests" || field === "suggestions")) {
            // A scope request or suggestion is decided on its milestone, not on the task it names.
            webUrl = page("/milestones?id=", row.milestone_id ?? row.milestoneId);
        } else if (context && row.href && relative(row.href)) {
            webUrl = relative(row.href);
        } else if (row.task_key || row.taskKey) {
            webUrl = task(row.task_key ?? row.taskKey);
        } else if (field === "blockedBy" || field === "blocks" || (field === "tasks" && row.boardId)) {
            webUrl = task(row.key);
        } else if (context && row.proposal_id) {
            webUrl = page("/decisions?id=", row.proposal_id);
        } else if (field === "decisions" || (context && (row.decision_key || row.kind === "proposal" || field === "pending")) || (field === "about" && row.kind === "decision")) {
            webUrl = page("/decisions?id=", row.proposalId ?? row.id);
        } else if (field === "pins" || (context && (row.kind === "record" || row.slug || (row.recordId && row.title))) || (field === "about" && row.kind === "document")) {
            // A pin, or a record read at a chosen revision, opens that revision rather than the current wording.
            const revision = field === "pins" ? row.revision : row.selected_revision;
            const base = page("/knowledge?id=", row.recordId ?? row.id);
            webUrl = base && typeof revision === "number" ? base + "&revision=" + revision : base;
        } else if (field === "milestone" || (milestones && row.key && row.status) || (field === "about" && row.kind === "milestone")) {
            webUrl = page("/milestones?id=", row.id);
        } else if (operation.startsWith("pocs.") || (field === "about" && row.kind === "poc")) {
            webUrl = page("/pocs?poc=", row.pocId ?? row.id);
        } else if (field === "about" && row.kind === "task") {
            webUrl = task(row.label);
        }
        if (operation === "milestones.suggest" && field === "" && Array.isArray(row.results)) {
            // Where the batch is decided: Triage's suggestions, or its scope requests when that is all it filed.
            const outcomes = (row.results as Row[]).filter(r => r.ok).map(r => r.outcome);
            if (outcomes.length) webUrl = `${origin}/milestones/triage?show=${outcomes.every(o => o === "requested") ? "requests" : "suggested"}`;
        }
        if (webUrl) result.webUrl = webUrl;
        return result;
    }
    return visit(value, "");
}
