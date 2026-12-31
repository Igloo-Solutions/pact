/** Shared by delivery jobs, the API and the browser. Preferences affect alerts, not history. */
export const EMAIL_CATEGORIES = ["assigned", "offered", "mentioned", "comments", "updates", "decisions", "digest"] as const;
export const NOTIFICATION_CATEGORIES = [...EMAIL_CATEGORIES, "releases", "intake"] as const;
export type NotificationCategory = typeof NOTIFICATION_CATEGORIES[number];
export type InAppPreferences = { enabled: boolean; popups: boolean; version: number } & Record<NotificationCategory, boolean>;
export const DEFAULT_IN_APP_PREFERENCES: InAppPreferences = {
    enabled: true, popups: true, assigned: true, offered: true, mentioned: true, comments: true,
    updates: true, decisions: true, digest: true, releases: true, intake: true, version: 0,
};
export const NOTIFICATION_CHOICES: { key: NotificationCategory; label: string; help: string }[] = [
    { key: "assigned", label: "Tasks assigned to me", help: "Someone assigns you a task, including a new task created for you or one a review sent back to you." },
    { key: "offered", label: "Work offered to me", help: "A task is made available to you or a team you are on, or someone gives back work you could take." },
    { key: "mentioned", label: "@mentions", help: "Someone mentions you in a comment." },
    { key: "comments", label: "New comments on my tasks", help: "A new comment on a task you are assigned to or follow." },
    { key: "decisions", label: "Decisions that need me", help: "A decision waits on your agreement, a draft needs deciders, someone objects to a decision you own or your task waits on, or a request to add work to a milestone you approve waits on you." },
    { key: "digest", label: "Daily summary", help: "At or after 8 AM in each board's timezone, tasks assigned to you that are due or scheduled for review today or earlier. A task needs a due date or review date; In review status alone does not include it." },
    { key: "updates", label: "Other task changes", help: "Status, priority, dates, attachments and other edits on tasks you are assigned to or follow." },
    { key: "releases", label: "PACT updates", help: "A new PACT version with a link to its changelog. Turning this off keeps release notes in notification history." },
    { key: "intake", label: "Email intake needs attention", help: "Administrators only. Mail that did not become a task: no route, refused as too large, over a sender's hourly limit, or failing to process. At most one alert an hour, with a link to the Email intake page." },
];
export type Notification = {
    id: string; task_id: string | null; category: NotificationCategory;
    created_at: string; read_at: string | null; archived_at: string | null; actorName?: string | null;
    data: { title: string; operation: string; boardId?: string; taskKey?: string; proposalId?: string;
        decisionKey?: string; why?: string; reasons?: { requestId: string; milestoneId: string | null; label: string; reason: string }[]; milestoneId?: string | null; milestoneKey?: string | null; count?: number | null; actor?: string | null; reason?: string; offer?: string; release?: boolean; preview?: string; localDate?: string; version?: string; blockersRemoved?: boolean; messages?: number;
        review?: { outcome: "approved" | "changes_requested"; statement: string } };
};
export type NotificationFilter = "inbox" | "unread" | "archived" | "history";
export type NotificationAction = "read" | "unread" | "archive" | "restore" | "read-all";
export type NotificationPage = {
    data: Notification[]; nextCursor: string | null; unread: number; preferences: InAppPreferences;
};

/** Where in Triage a milestone notice is acted on, or null when it opens the milestone itself. The inbox, email and MCP
 *  all use this, so a notice about suggestions always leads to the queue that accepts them. */
export function milestoneTriageHref(data: { operation?: unknown; milestoneKey?: unknown; milestoneId?: unknown }): string | null {
    if (data.operation === "milestone.triage_needed") return "/milestones/triage?show=suggested";
    if (data.operation === "milestone.triage_owner_named") return "/milestones/triage";
    if (data.operation === "milestone.request_opened" && !data.milestoneId) return "/milestones/triage?show=requests";
    if (data.operation === "milestone.suggested") return `/milestones/triage?${new URLSearchParams({ show: "suggested", ...(data.milestoneKey ? { milestone: String(data.milestoneKey) } : {}) })}`;
    return null;
}
export function notificationHref(notice: Notification): string {
    if (notice.category === "releases" && notice.data.version) return `/changelog?${new URLSearchParams({ version: notice.data.version })}`;
    if (notice.category === "intake") return "/admin/inbound-email#messages";
    const args = new URLSearchParams();
    if (notice.task_id && notice.data.boardId) {
        args.set("boardId", notice.data.boardId); args.set("taskId", notice.task_id);
        return `/tasks?${args}`;
    }
    if (notice.data.proposalId) return `/decisions?${new URLSearchParams({ id: notice.data.proposalId })}`;
    const triage = milestoneTriageHref(notice.data);
    if (triage) return triage;
    if (notice.data.milestoneId) return `/milestones?${new URLSearchParams({ id: notice.data.milestoneId })}`;
    if (notice.data.boardId) return `/tasks?${new URLSearchParams({ boardId: notice.data.boardId, view: "my-open" })}`;
    return "/notifications";
}

export function offerSummary(who: string, data: { taskKey?: string; offer?: string; release?: boolean }) {
    const action = data.release ? who + " gave back " + data.taskKey + "; you can take it" : who + " offered you a task";
    return action + (data.offer ? " (available to " + data.offer + ")" : "");
}

export function notificationSummary(notice: Notification): string {
    if (notice.category === "releases") return `PACT ${notice.data.version || "release"} update`;
    if (notice.category === "intake") return "Email intake needs attention";
    if (notice.data.reason === "offered") return offerSummary(notice.actorName || "Someone", notice.data);
    if (notice.data.blockersRemoved) return `All blockers cleared on ${notice.data.taskKey || "your task"}`;
    const who = notice.actorName || "Someone";
    if (notice.category === "mentioned") return `${who} mentioned you`;
    // A review decision names the person who decided, not only the agent that carried it.
    if (notice.data.review) return notice.data.review.statement;
    if (notice.category === "assigned") return `${who} assigned you a task`;
    if (notice.category === "digest") return "Your daily task summary";
    if (notice.data.operation === "decision.review") return "Your agreement is needed";
    if (notice.data.operation === "decision.drafted") return "A draft needs deciders";
    if (notice.data.operation === "decision.objected") return `${who} objected to a decision`;
    const key = notice.data.milestoneKey || "your milestones", n = notice.data.count ?? 1;
    if (notice.data.operation === "milestone.request_opened") return `${n === 1 ? "A scope request" : `${n} scope requests`} for ${key} ${n === 1 ? "needs" : "need"} your approval`;
    if (notice.data.operation === "milestone.suggested") return `${n === 1 ? "A task was" : `${n} tasks were`} suggested for ${key}`;
    if (notice.data.operation === "milestone.triage_needed") return `${n === 1 ? "A task needs" : `${n} tasks need`} a milestone decision`;
    if (notice.data.operation === "milestone.triage_owner_named") return "You are now the triage owner";
    if (notice.data.operation === "milestone.task_removed") return `${who} took ${notice.data.taskKey || "a task"} out of ${key}`;
    if (notice.data.operation === "milestone.subtask_removed") return `${who} moved subtask ${notice.data.taskKey || ""} out of ${key}`.replace("  ", " ");
    if (notice.data.operation === "milestone.task_archived") return `${who} archived ${notice.data.taskKey || "a task"} in ${key}`;
    if (notice.data.operation === "milestone.task_restored") return `${who} restored ${notice.data.taskKey || "a task"} in ${key}`;
    if (notice.data.operation === "milestone.approvers_recovered") return `${key}'s approvers were replaced`;
    if (notice.data.operation === "milestone.request_approved") return n === 1 ? `A scope request for ${key} was approved` : `${n} scope requests for ${key} were approved`;
    if (notice.data.operation === "milestone.request_declined") return n === 1 ? `A scope request for ${key} was turned down` : `${n} scope requests for ${key} were turned down`;
    if (notice.data.operation === "milestone.request_stale") return `${n === 1 ? "A scope request" : `${n} scope requests`} for ${key} no longer ${n === 1 ? "applies" : "apply"}`;
    if (notice.data.operation === "milestone.request_withdrawn") return `${who} withdrew a scope request for ${key}`;
    if (notice.data.operation === "milestone.locked") return `${who} locked ${key}: no new work can join it`;
    if (notice.data.operation === "milestone.unlocked") return `${who} unlocked ${key}: work can join it again`;
    if (notice.data.operation === "milestone.activated") return `${key} is active: its approvers now decide its scope`;
    if (notice.data.operation === "milestone.reached") return `${key} was reached`;
    if (notice.data.operation === "milestone.dropped") return `${key} was dropped`;
    if (notice.category === "comments") return `${who} commented`;
    if (notice.data.operation === "tasks.comment") return `${who} edited a comment`;
    return `${who} updated ${notice.data.taskKey || "a task"}`;
}
