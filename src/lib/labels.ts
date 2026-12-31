/** Human wording for values stored as database enums. Pages must never print
 *  a raw classification, status or kind to a reader. Unknown values fall back
 *  to a capitalized, de-hyphenated form so a new enum never renders as code. */
const humanize = (value: string) => value.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const lookup = (map: Record<string, string>, defaultFallback = "Unclassified") => (value?: string | null, fallback = defaultFallback) =>
    value ? (map[value] ?? humanize(value)) : fallback;

/** PACT record and discovery classifications. */
export const classificationLabel = lookup({
    approved: "Approved",
    legacy: "Imported",
    promoted: "From source",
    "under review": "Under review",
    archived: "Archived",
    evidence: "Source",
    proposal: "Proposed change",
    "unresolved conflict": "Unresolved conflict",
    "derived code analysis": "Code analysis",
    task: "Task",
    "archived task": "Archived task",
});
export const classificationHint = lookup({
    approved: "Reviewed and agreed. This is the current wording to rely on.",
    legacy: "Imported as written when this project started. Kept as received; not re-approved through PACT review.",
    promoted: "Created from a captured source as written. Not yet reviewed; propose a change to have it reviewed.",
    "under review": "A change to this document is waiting for review.",
    evidence: "The original as captured. A source never changes; updates go to the document built from it.",
    proposal: "A change under review. Not yet approved.",
    "unresolved conflict": "Two positions are recorded and no resolution has been agreed.",
    "derived code analysis": "Generated from a code snapshot. Not proof of implementation.",
}, "");

/** Review proposal kinds and states. */
export const proposalKindLabel = lookup({ ordinary: "Proposed change", conflict: "Conflict resolution" });
export const proposalStateLabel = lookup({
    draft: "Draft", open: "Open for review", deferred: "Deferred", rejected: "Rejected", dismissed: "Dismissed", duplicate: "Duplicate", applied: "Applied",
});

/** A task status read away from its board, where that board's own labels are not loaded. */
export const taskStatusLabel = lookup({}, "No status");
/** Default task priorities, for the same case. A board that renamed them shows its own labels on the board itself. */
export const taskPriorityLabel = lookup({ low: "Low", normal: "Medium", high: "High", urgent: "Urgent" }, "No");

/** Project library (imported CMS) enums. */
export const pageSectionLabel = lookup({ canon: "Reference", product: "Product", sources: "Sources", records: "Records" });
export const pageStatusLabel = lookup({ living: "Living document", record: "Dated record", canon: "Reference" });
export const contentStatusLabel = lookup({
    current: "Current", partial: "Partial", planned: "Planned", conflicted: "Conflicted",
    archived: "Archived", "awaiting-kit": "Awaiting brand kit", inferred: "Inferred, unverified",
});
export const sourceTypeLabel = lookup({
    document: "Document", pdf: "PDF extract", transcript: "Transcript", conversation: "Conversation",
    notes: "Notes", spec: "Specification", fsd: "Feature spec", poc: "Proof of concept",
    code: "Code", progress: "Progress update", walkthrough: "Walkthrough", other: "Other",
});
export const sourceAuthorityLabel = lookup({ source: "Source material", canon: "Controlling reference", historical: "Historical" });
export const amendmentStateLabel = lookup({ open: "Open", declined: "Declined", deferred: "Deferred" });
export const amendmentKindLabel = lookup({ token: "Design token", component: "Component", rule: "Rule", spec: "Specification" });

/** Notification operations arrive as internal names such as "tasks.update". */
export const operationLabel = lookup({
    "tasks.create": "Task created", "tasks.update": "Task updated", "tasks.comment": "New comment", "tasks.assign": "Assigned to you", "tasks.attach": "File attached", "tasks.detach": "File removed",
    "context.apply": "Decision applied", "context.propose": "Decision opened", "context.vote": "Decision response recorded",
    "context.queue_task": "Task updated from a decision", "decision.drafted": "Draft decision needs deciders", "decision.review": "Decision waiting on you", "decision.objected": "Objection to a decision", "pocs.checkin": "POC version checked in",
}, "Update");

/** Dates are shown as a readable day; times only when the reader needs them. */
export function formatDate(value?: string | Date | null, withTime = false): string {
    if (!value) return "";
    // A calendar date such as a due date has no time or zone. Read as UTC midnight it shows the day before west of UTC.
    const day = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
    const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : typeof value === "string" ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}) });
}

/** Revision wording used on cards and document headers. */
export function revisionLabel(selected: number, current: number): string {
    if (!selected) return "No published version";
    return selected === current ? `Current version ${selected}` : `Earlier version ${selected} of ${current}`;
}
