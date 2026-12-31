import type { Board } from "@/modules/tasks/service";
import type { InboundEmailDefinition, MappedValue, Target } from "@/modules/inbound-email/config";

/** What the Email intake page reads and edits. Types mirror inbound_email.settings and inbound_email.list. */
export type Route = Target & { address?: string };
export type AgentAccess = { name: string; handle: string | null; sponsor: string; allBoards: boolean; canRead: boolean; canChange: boolean; expiresAt: string | null; lastUsedAt: string | null };
/** A save, retry, acceptance or dismissal, with who made it. A save lists the settings it changed. */
export type HistoryEntry = { id: string; operation: string; at: string; actorKind: "agent" | "key" | "member" | "other"; actorName: string; changed?: string[]; enabled?: boolean | null; action?: string | null; from?: string | null };
export type Settings = {
    enabled: boolean; definition: InboundEmailDefinition; version: number; savedByUserId: string | null;
    savedBy: { email: string; displayName: string | null; disabled: boolean; role: string } | null;
    savedThrough: { handle: string; name: string } | null; savedAt: string | null;
    transport: { endpoint: string; switchedOn: boolean; secretConfigured: boolean; previousSecretAccepted: boolean; maxMessageBytes: number; ratePerMinute: number };
    counts: Record<string, number>;
    agentAccess?: AgentAccess[];
    history?: HistoryEntry[];
};
export type Message = { id: string; state: string; reason: string | null; attempts: number; duplicates: number; senderAddress: string | null; senderName: string | null; originalRecipient: string | null; recipientSource: string | null; subject: string | null; retryable: boolean; boardId: string | null; taskId: string | null; taskKey: string | null; boardName: string | null; receivedAt: string };
/** Someone a task can be assigned to, or a person field can name. Agents can be assignees but not person values. */
export type Assignable = { id: string; label: string; kind: "person" | "agent" };
export type Problem = { text: string; blocking: boolean };

export const MAPPED: { name: MappedValue; label: string; hint: string }[] = [
    { name: "senderAddress", label: "Sender address", hint: "From" },
    { name: "replyAddress", label: "Address to answer", hint: "Reply-To, else the sender" },
    { name: "senderName", label: "Sender name", hint: "From display name" },
    { name: "originalRecipient", label: "Original recipient", hint: "The address it was sent to" },
    { name: "subject", label: "Subject", hint: "Also the task title" },
    { name: "messageId", label: "Message-ID", hint: "Also in the description" },
];
export const REASONS: Record<string, string> = {
    no_route: "No route for this recipient", auto_submitted: "Automated or auto-reply", bounce: "Bounce or delivery report", mailing_list: "Mailing list or bulk mail",
    own_address: "Sent from this workspace's own notification address", routed_address: "Sent from a routed address; trust the sender to accept such mail", blocked_sender: "Blocked sender", sender_rate_limit: "Sender is over the hourly limit", owner_unavailable: "Failed under an earlier version that needed the saving administrator's account; retry it",
    too_large: "Larger than this workspace accepts; PACT did not keep it. Handle it from the mailbox",
    thread_too_long: "Its conversation has more follow-up tasks than PACT follows; dismiss it and handle it from the newest task",
    board_unavailable: "The route's board is archived or gone", unparseable: "The message could not be read", raw_expired: "PACT no longer holds this message", unexpected: "Unexpected error; it will be retried",
};
/** Message states as the page names them, with the queue filter each one selects. */
export const FILTERS = [
    { id: "attention", label: "Needs attention", states: ["received", "ignored", "unrouted", "failed", "refused"] },
    { id: "unrouted", label: "Unrouted", states: ["unrouted"] },
    { id: "failed", label: "Failed", states: ["failed"] },
    { id: "refused", label: "Refused", states: ["refused"] },
    { id: "ignored", label: "Screened out", states: ["ignored"] },
    { id: "processed", label: "Became tasks", states: ["processed"] },
    { id: "dismissed", label: "Dismissed", states: ["dismissed"] },
    { id: "all", label: "All", states: ["received", "processed", "ignored", "unrouted", "failed", "refused", "dismissed"] },
] as const;
export type FilterId = (typeof FILTERS)[number]["id"];
export const filterCount = (counts: Record<string, number>, id: FilterId) => FILTERS.find(entry => entry.id === id)!.states.reduce((sum, state) => sum + (counts[state] ?? 0), 0);

/** The same shapes the server accepts (config.ts), so a typo is shown before saving rather than refused after. */
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/, SENDER = /^(?:[^\s@<>,;"]+)?@[^\s@<>,;"]+\.[^\s@<>,;"]+$/, HEADER = /^[A-Za-z0-9-]{1,80}$/;
export const normalized = (value: string) => value.trim().toLowerCase();
export const lines = (value: string) => value.split(/[\n,]/).map(entry => entry.trim()).filter(Boolean);
export const validAddress = (value: string) => normalized(value).length <= 320 && ADDRESS.test(normalized(value));
export const invalidSenders = (patterns: string[]) => patterns.filter(pattern => normalized(pattern).length > 320 || !SENDER.test(normalized(pattern)));
export function validLinkTemplate(value: string | null) {
    if (value === null) return true;
    try { return value.length <= 500 && value.includes("{messageId}") && new URL(value.replaceAll("{messageId}", "x")).protocol === "https:"; } catch { return false; }
}
export const blank = (): Route => ({ boardId: "", type: "", statusId: "", priorityId: "", assigneeId: null, availableTo: [], customValues: {}, fields: {} });
/** JSON with sorted keys, so reordered but equal settings do not read as unsaved changes. */
export function stable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`).join(",")}}`;
    return JSON.stringify(value);
}

/** Which route mail to an address takes, as the intake decides it: the exact address, then the address
 *  without its +tag, then the fallback. Mirrors routeFor in the inbound-email module. */
export function routeForAddress(definition: InboundEmailDefinition, input: string): { route: Route | null; how: "exact" | "plus" | "fallback" | "none" } {
    const exact = normalized(input).replace(/^<|>$/g, "");
    if (exact.includes("@")) {
        const at = exact.lastIndexOf("@"), base = `${exact.slice(0, at).split("+")[0]}${exact.slice(at)}`;
        const found = definition.routes.find(entry => normalized(entry.address) === exact);
        if (found) return { route: found, how: "exact" };
        const plus = definition.routes.find(entry => normalized(entry.address) === base);
        if (plus) return { route: plus, how: "plus" };
    }
    return definition.fallback ? { route: definition.fallback, how: "fallback" } : { route: null, how: "none" };
}

const OPTION_LISTS = [["type", "types", "type"], ["statusId", "statuses", "status"], ["priorityId", "priorities", "priority"]] as const;
/** What is wrong with one route, before the server checks it against its board. Blocking problems are the
 *  ones the server would certainly refuse; the rest are shown and left for the save to confirm. */
export function routeProblems(route: Route, boards: Board[], routes: Route[], index: number | null): Problem[] {
    const problems: Problem[] = [];
    if (route.address !== undefined) {
        const address = normalized(route.address);
        if (!address) problems.push({ text: "Enter the address this mail is sent to", blocking: true });
        else if (!validAddress(address)) problems.push({ text: `${route.address.trim()} is not a full email address`, blocking: true });
        else if (routes.some((other, at) => at !== index && normalized(other.address ?? "") === address)) problems.push({ text: `Another route already takes mail to ${address}`, blocking: true });
    }
    const board = boards.find(entry => entry.id === route.boardId);
    if (!route.boardId) { problems.push({ text: "Choose the board its tasks go to", blocking: true }); return problems; }
    if (!board) { problems.push({ text: "Its board no longer exists", blocking: false }); return problems; }
    if (board.archived) problems.push({ text: `${board.name} is archived; choose another board`, blocking: false });
    for (const [key, list, label] of OPTION_LISTS) {
        const option = board.definition[list].find(entry => entry.id === route[key]);
        if (!option) problems.push({ text: `Choose a ${label}`, blocking: false });
        else if (option.retired) problems.push({ text: `The ${label} ${option.label} is retired on ${board.name}`, blocking: false });
    }
    const mapped = new Set(Object.values(route.fields ?? {}).filter(Boolean));
    for (const [name, id] of Object.entries(route.fields ?? {})) {
        if (!id) continue;
        const field = board.definition.fields.find(entry => entry.id === id);
        if (!field || field.retired || !["text", "long-text"].includes(field.type)) problems.push({ text: `${MAPPED.find(entry => entry.name === name)?.label ?? name} goes to a field that is not an active text field`, blocking: false });
    }
    for (const field of board.definition.fields.filter(entry => !entry.retired && entry.required))
        if (!mapped.has(field.id) && route.customValues?.[field.id] == null && field.default === undefined) problems.push({ text: `${field.label} is required on ${board.name}: set a value or fill it from the message`, blocking: false });
    for (const key of Object.keys(route.customValues ?? {}))
        if (!board.definition.fields.some(field => field.id === key && !field.retired)) problems.push({ text: `A fixed value is set for ${key}, which ${board.name} no longer has; remove it`, blocking: false });
    for (const field of board.definition.fields.filter(entry => !entry.retired && entry.type.endsWith("select"))) {
        const value = route.customValues?.[field.id], values = Array.isArray(value) ? value : value == null ? [] : [value];
        const retired = values.filter(id => !field.options.some(option => option.id === id && !option.retired));
        if (retired.length) problems.push({ text: `${field.label}: ${retired.map(id => field.options.find(option => option.id === id)?.label ?? String(id)).join(", ")} ${retired.length === 1 ? "is" : "are"} no longer a choice on ${board.name}`, blocking: false });
    }
    return problems;
}

/** Problems with the screening settings and the switch, using the server's own rules. */
export function settingsProblems(definition: InboundEmailDefinition, enabled: boolean): Problem[] {
    const problems: Problem[] = [];
    if (enabled && !definition.routes.length && !definition.fallback) problems.push({ text: "Add a route or a fallback route before accepting mail", blocking: true });
    for (const [list, label] of [[definition.trustedSenders, "Trusted senders"], [definition.blockedSenders, "Blocked senders"]] as const) {
        const wrong = invalidSenders(list);
        if (wrong.length) problems.push({ text: `${label}: ${wrong.join(", ")} ${wrong.length === 1 ? "is not" : "are not"} an address or @domain`, blocking: true });
        if (list.length > 200) problems.push({ text: `${label}: at most 200 entries`, blocking: true });
    }
    const headers = definition.recipientHeaders.filter(header => !HEADER.test(header));
    if (headers.length) problems.push({ text: `Original-recipient headers: ${headers.join(", ")} ${headers.length === 1 ? "is not a header name" : "are not header names"}`, blocking: true });
    if (definition.recipientHeaders.length > 10) problems.push({ text: "Original-recipient headers: at most 10", blocking: true });
    if (!Number.isInteger(definition.maxPerSenderPerHour) || definition.maxPerSenderPerHour < 1 || definition.maxPerSenderPerHour > 10000) problems.push({ text: "Tasks one sender may create in an hour: a whole number from 1 to 10,000", blocking: true });
    if (!validLinkTemplate(definition.messageLinkTemplate)) problems.push({ text: "Link to the original: use an https address containing {messageId}", blocking: true });
    if (definition.routes.length > 100) problems.push({ text: "At most 100 routes", blocking: true });
    return problems;
}

export const personName = (savedBy: Settings["savedBy"]) => savedBy ? savedBy.displayName || savedBy.email : null;

const SETTING_LABELS: Record<string, string> = {
    routes: "routes", fallback: "the fallback route", recipientHeaders: "original-recipient headers", threadReplies: "reply threading", ignoreAutoSubmitted: "auto-reply screening",
    ignoreBounces: "bounce screening", ignoreMailingLists: "mailing-list screening", trustedSenders: "trusted senders", blockedSenders: "blocked senders", maxPerSenderPerHour: "the per-sender limit", messageLinkTemplate: "the message link",
};
const STATE_NAMES: Record<string, string> = { received: "waiting", processed: "processed", ignored: "screened-out", unrouted: "unrouted", failed: "failed", refused: "refused", dismissed: "dismissed" };
/** What one history entry did, in words: "Turned intake off and changed routes", "Dismissed an unrouted message". */
export function describeChange(entry: HistoryEntry): string {
    if (entry.operation === "inbound_email.resolve") {
        const state = STATE_NAMES[entry.from ?? ""] ?? entry.from ?? "a", verb = entry.action === "retry" ? "Retried" : entry.action === "accept" ? "Accepted" : "Dismissed";
        return `${verb} ${/^[aeiou]/.test(state) ? "an" : "a"} ${state} message`;
    }
    const changed = (entry.changed ?? []).map(key => SETTING_LABELS[key] ?? key);
    const list = changed.length > 1 ? `${changed.slice(0, -1).join(", ")} and ${changed[changed.length - 1]}` : changed[0];
    const switched = entry.enabled === true ? "Turned intake on" : entry.enabled === false ? "Turned intake off" : null;
    return switched ? list ? `${switched} and changed ${list}` : switched : list ? `Changed ${list}` : "Saved without changes";
}
export const megabytes = (bytes: number) => `${Math.floor(bytes / 1048576)} MiB`;
